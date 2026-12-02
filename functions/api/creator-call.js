// Cloudflare Pages Function: /api/creator-call
//
// POST  saves one answer set from creator-call.html into the CREATOR_CALLS KV
//       namespace. Every submission is kept, including creators who are sent to
//       booking but never book, and creators told "no call yet" (no clean phone).
// GET   shows the saved answers for Antoine, one card per creator, newest first;
//       ?id=<key> shows one creator (the link carried by their Cal.com booking).
//       Protected by HTTP Basic auth: any username, password = the ADMIN_TOKEN secret.
//
// Setup (Cloudflare dashboard, once): create a KV namespace, bind it to this
// Pages project as CREATOR_CALLS, and add an encrypted variable ADMIN_TOKEN.
//
// Responses from Functions don't get the site's _headers, so they set their own.

const MAX_BODY = 12000;
const LIMITS = { name: 200, email: 200, handle: 200, booking: 100 };
const MAX_ANSWERS = 30;
const MAX_ANSWER_LEN = 1200;

const BASE_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Robots-Tag': 'noindex, nofollow',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

function json(body, status) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...BASE_HEADERS, 'Content-Type': 'application/json' },
  });
}

// One email to Antoine per submission, through the creator-alerts Worker
// (service binding CREATOR_ALERTS). Never blocks or fails the save.
async function sendAlert(env, key, entry, origin) {
  if (!env.CREATOR_ALERTS) return;
  const noCall = entry.booking.startsWith('No call');
  const subject = `Creator form: ${entry.name}${entry.handle ? ' (' + entry.handle + ')' : ''} · ${noCall ? 'no call yet (needs a clean phone)' : 'went to booking'}`;
  const lines = (entry.answers || []).map(([q, a]) => `${q}: ${a.replace(/\n/g, ', ')}`);
  const text = [
    `${entry.name} filled in the creator call form.`,
    noCall
      ? 'They have no clean phone to post from, so they were NOT sent to booking. Message them on Sideshift.'
      : 'They were sent to the booking page. Cal.com emails you separately if they book.',
    '',
    `Email: ${entry.email}`,
    ...lines,
    '',
    `Their card: ${origin}/api/creator-call?id=${encodeURIComponent(key)}`,
    `All creators: ${origin}/api/creator-call`,
  ].join('\n');
  try {
    await env.CREATOR_ALERTS.fetch('https://creator-alerts/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ subject, text }),
    });
  } catch { /* an alert failure must never lose a submission */ }
}

export async function onRequestPost({ request, env, waitUntil }) {
  if (!env.CREATOR_CALLS) return json({ ok: false, error: 'storage not configured' }, 503);

  const type = request.headers.get('Content-Type') || '';
  if (!type.includes('application/json')) return json({ ok: false }, 415);

  const raw = await request.text();
  if (raw.length > MAX_BODY) return json({ ok: false }, 413);

  let data;
  try { data = JSON.parse(raw); } catch { return json({ ok: false }, 400); }
  if (!data || typeof data !== 'object') return json({ ok: false }, 400);

  // Honeypot: a hidden field people never see. Bots fill it; pretend success.
  if (data.website) return json({ ok: true }, 200);

  const entry = {};
  for (const [key, max] of Object.entries(LIMITS)) {
    const v = typeof data[key] === 'string' ? data[key].trim() : '';
    if (v.length > max) return json({ ok: false }, 400);
    entry[key] = v;
  }
  if (!entry.name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(entry.email)) return json({ ok: false }, 400);

  // Answers arrive as [question, answer] pairs, in form order.
  if (!Array.isArray(data.answers) || data.answers.length > MAX_ANSWERS) return json({ ok: false }, 400);
  entry.answers = [];
  for (const pair of data.answers) {
    if (!Array.isArray(pair) || pair.length !== 2) return json({ ok: false }, 400);
    const [q, a] = pair.map((v) => (typeof v === 'string' ? v.trim() : ''));
    if (!q || q.length > 100 || a.length > MAX_ANSWER_LEN) return json({ ok: false }, 400);
    entry.answers.push([q, a]);
  }

  const now = new Date();
  entry.submitted_at = now.toISOString();
  entry.country = (request.cf && request.cf.country) || '';

  // Reverse-time prefix so KV's lexicographic list() returns newest first.
  const rev = String(9999999999999 - now.getTime()).padStart(13, '0');
  const key = `${rev}-${crypto.randomUUID().slice(0, 8)}`;
  await env.CREATOR_CALLS.put(key, JSON.stringify(entry));
  const alert = sendAlert(env, key, entry, new URL(request.url).origin);
  if (waitUntil) waitUntil(alert); else await alert;
  return json({ ok: true, id: key }, 200);
}

function authorized(request, env) {
  if (!env.ADMIN_TOKEN) return false;
  const header = request.headers.get('Authorization') || '';
  if (!header.startsWith('Basic ')) return false;
  let decoded = '';
  try { decoded = atob(header.slice(6)); } catch { return false; }
  const password = decoded.slice(decoded.indexOf(':') + 1);
  // Length-independent comparison.
  const a = new TextEncoder().encode(password);
  const b = new TextEncoder().encode(env.ADMIN_TOKEN);
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a[i] || 0) ^ (b[i] || 0);
  return diff === 0;
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Escape first, then turn plain http(s) links into clickable ones.
const linkify = (s) => esc(s).replace(/https?:\/\/[^\s<]+/g, (u) => `<a href="${u}" target="_blank" rel="noopener noreferrer">${u}</a>`).replace(/\n/g, '<br>');

function card(key, e, single) {
  const when = new Date(e.submitted_at).toLocaleString('en-GB', { timeZone: 'Europe/Paris', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const noCall = (e.booking || '').startsWith('No call');
  // Older entries stored one notes string instead of pairs.
  const rows = Array.isArray(e.answers)
    ? e.answers.map(([q, a]) => `<dt>${esc(q)}</dt><dd>${linkify(a)}</dd>`).join('')
    : `<dt>Answers</dt><dd>${linkify(e.notes || '')}</dd>`;
  const title = single ? esc(e.name) : `<a href="?id=${encodeURIComponent(key)}">${esc(e.name)}</a>`;
  return `<article>
    <header>
      <div><h2>${title}</h2><p class="meta">${esc(e.handle)} · <a href="mailto:${esc(e.email)}">${esc(e.email)}</a></p></div>
      <div class="side"><span class="pill ${noCall ? 'no' : 'yes'}">${noCall ? 'No call yet: needs a clean phone' : 'Sent to booking'}</span><p class="meta">${esc(when)} Paris${e.country ? ' · ' + esc(e.country) : ''}</p></div>
    </header>
    <dl>${rows}</dl>
  </article>`;
}

function page(title, body) {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title>
<style>
body{font:15px/1.5 -apple-system,BlinkMacSystemFont,sans-serif;background:#FFF8EF;color:#102354;max-width:820px;margin:0 auto;padding:28px 18px 60px}
h1{font-size:26px;margin:0 0 4px}.sub{color:#8F8178;margin:0 0 18px}.sub a{color:#D94F5F}
article{background:#FFFCF7;border:2px solid #EFDCCB;border-radius:18px;box-shadow:0 3px 0 #EFDCCB;padding:16px 18px;margin:16px 0}
header{display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap;border-bottom:1px dashed #EFDCCB;padding-bottom:10px;margin-bottom:10px}
h2{margin:0;font-size:19px}h2 a{color:#102354;text-decoration:none}h2 a:hover{text-decoration:underline}
.meta{margin:2px 0 0;color:#8F8178;font-size:13px}.meta a{color:#4A5470}.side{text-align:right}
.pill{display:inline-block;font-size:12px;font-weight:700;padding:3px 10px;border-radius:999px}
.pill.yes{background:#E3F5EF;color:#2E7D68}.pill.no{background:#FFF1F2;color:#D94F5F}
dl{display:grid;grid-template-columns:minmax(140px,210px) 1fr;gap:6px 14px;margin:0}
dt{color:#8F8178;font-size:13px;padding-top:1px}dd{margin:0;color:#102354;word-break:break-word}dd a{color:#D94F5F}
@media(max-width:560px){dl{grid-template-columns:1fr}dd{margin-bottom:6px}.side{text-align:left}}
</style></head><body>${body}</body></html>`;
}

export async function onRequestGet({ request, env }) {
  if (!authorized(request, env)) {
    return new Response('Sign in to see creator answers.', {
      status: 401,
      headers: { ...BASE_HEADERS, 'WWW-Authenticate': 'Basic realm="GymCrush creators", charset="UTF-8"' },
    });
  }
  if (!env.CREATOR_CALLS) return new Response('Storage not configured.', { status: 503, headers: BASE_HEADERS });

  const id = new URL(request.url).searchParams.get('id');
  let html;
  if (id) {
    const e = await env.CREATOR_CALLS.get(id, 'json');
    html = page(e ? e.name : 'Not found', e
      ? `<p class="sub"><a href="/api/creator-call">← All creators</a></p>${card(id, e, true)}`
      : '<h1>Not found</h1><p class="sub"><a href="/api/creator-call">← All creators</a></p>');
  } else {
    const list = await env.CREATOR_CALLS.list({ limit: 200 });
    const entries = await Promise.all(list.keys.map(async (k) => [k.name, await env.CREATOR_CALLS.get(k.name, 'json')]));
    const cards = entries.filter(([, e]) => e).map(([k, e]) => card(k, e, false)).join('');
    html = page('Creator answers', `<h1>Creator answers</h1><p class="sub">${entries.length} so far, newest first. Click a name for a link to that creator alone.</p>${cards || '<p>No answers yet.</p>'}`);
  }

  return new Response(html, {
    headers: {
      ...BASE_HEADERS,
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
    },
  });
}
