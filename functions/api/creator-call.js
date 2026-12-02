// Cloudflare Pages Function: /api/creator-call
//
// POST  saves one answer set from creator-call.html into the CREATOR_CALLS KV
//       namespace. Every submission is kept, including creators who are sent to
//       booking but never book, and creators told "no call yet" (no clean phone).
// GET   lists the saved answers as a plain page for Antoine. Protected by HTTP
//       Basic auth: any username, password = the ADMIN_TOKEN secret.
//
// Setup (Cloudflare dashboard, once): create a KV namespace, bind it to this
// Pages project as CREATOR_CALLS, and add an encrypted variable ADMIN_TOKEN.
//
// Responses from Functions don't get the site's _headers, so they set their own.

const MAX_BODY = 12000;
const LIMITS = { name: 200, email: 200, handle: 200, booking: 100, notes: 6000 };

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

export async function onRequestPost({ request, env }) {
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

  const now = new Date();
  entry.submitted_at = now.toISOString();
  entry.country = (request.cf && request.cf.country) || '';

  // Reverse-time prefix so KV's lexicographic list() returns newest first.
  const rev = String(9999999999999 - now.getTime()).padStart(13, '0');
  const key = `${rev}-${crypto.randomUUID().slice(0, 8)}`;
  await env.CREATOR_CALLS.put(key, JSON.stringify(entry));
  return json({ ok: true }, 200);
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

export async function onRequestGet({ request, env }) {
  if (!authorized(request, env)) {
    return new Response('Sign in to see creator answers.', {
      status: 401,
      headers: { ...BASE_HEADERS, 'WWW-Authenticate': 'Basic realm="GymCrush creators", charset="UTF-8"' },
    });
  }
  if (!env.CREATOR_CALLS) return new Response('Storage not configured.', { status: 503, headers: BASE_HEADERS });

  const list = await env.CREATOR_CALLS.list({ limit: 200 });
  const entries = await Promise.all(list.keys.map((k) => env.CREATOR_CALLS.get(k.name, 'json')));
  const rows = entries.filter(Boolean).map((e) => `
    <article>
      <h2>${esc(e.name)} <small>${esc(e.handle)}</small></h2>
      <p class="meta">${esc(e.email)} · ${esc(e.submitted_at.replace('T', ' ').slice(0, 16))} UTC · ${esc(e.country)} · <b>${esc(e.booking)}</b></p>
      <pre>${esc(e.notes)}</pre>
    </article>`).join('');

  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Creator answers</title>
<style>body{font:15px/1.5 -apple-system,sans-serif;background:#FFF8EF;color:#102354;max-width:760px;margin:0 auto;padding:24px}
article{background:#fff;border:2px solid #EFDCCB;border-radius:16px;padding:14px 16px;margin:14px 0}
h2{margin:0;font-size:18px}small{color:#8F8178;font-weight:400}.meta{margin:4px 0 8px;color:#4A5470;font-size:13px}
pre{white-space:pre-wrap;font:inherit;margin:0;color:#4A5470}</style></head>
<body><h1>Creator answers (${entries.length})</h1>${rows || '<p>No answers yet.</p>'}</body></html>`;

  return new Response(html, {
    headers: {
      ...BASE_HEADERS,
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
    },
  });
}
