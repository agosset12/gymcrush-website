// Creator call form (creator-call.html).
// On submit the answers are POSTed to /api/creator-call (functions/api/creator-call.js,
// stored in Cloudflare KV). Then, unless the creator has no clean phone to post
// from, they go to the Cal.com booking page with only their name and email
// filled in, plus a hidden field linking to their answers for Antoine.
// The site CSP has form-action 'none', so the form must never submit natively.

// Antoine's Cal.com 15-minute event (Creator calls schedule: Mon-Fri 16:00-21:00 Paris).
var BOOKING_URL = 'https://cal.com/antoine-gymcrush/creator-call';

(function () {
    var form = document.getElementById('cc-form');
    if (!form) return;
    var STORE = 'gc-creator-call';

    function val(name) {
        var el = form.elements[name];
        if (!el) return '';
        if (el instanceof RadioNodeList) return el.value || '';
        if (el.type === 'checkbox') return el.checked;
        return (el.value || '').trim();
    }

    function show(id, on) { document.getElementById(id).hidden = !on; }

    function crowded(name) { var v = val(name); return v === '3' || v === 'More than 3'; }
    function phoneCrowded() { return crowded('tiktok-accounts') || crowded('ig-accounts'); }
    // No clean phone: answers are still sent, but no call is booked yet.
    function noCleanPhone() { return phoneCrowded() && val('borrow') === 'No' && val('buy') === 'No'; }

    function refresh() {
        var noIphone = val('iphone') === 'No';
        show('no-iphone', noIphone);
        show('after-iphone', !noIphone);
        show('low-volume', val('perweek') === 'Fewer than 5');
        show('others-which-wrap', val('others') === 'Yes');
        show('borrow-wrap', phoneCrowded());
        show('buy-wrap', phoneCrowded() && val('borrow') === 'No');
        var sendOnly = noCleanPhone();
        document.getElementById('cc-submit').textContent = sendOnly ? 'Send my answers' : 'Pick a time for our call';
        show('fine-book', !sendOnly);
        show('fine-send', sendOnly);
    }

    function fieldValid(wrap) {
        if (wrap.closest('[hidden]')) return true;
        var inputs = wrap.querySelectorAll('input, textarea');
        var radioNames = {};
        for (var i = 0; i < inputs.length; i++) {
            var el = inputs[i];
            if (el.type === 'radio') { radioNames[el.name] = true; continue; }
            if (el.type === 'checkbox') { if (!el.checked) return false; continue; }
            var v = el.value.trim();
            if (!v) { if (wrap.hasAttribute('data-optional')) continue; return false; }
            if (el.type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) return false;
            if (el.type === 'url' && !/^https?:\/\/\S+\.\S+/i.test(v)) return false;
        }
        for (var n in radioNames) { if (!val(n)) return false; }
        return true;
    }

    // Up to two extra video links, added with the + button.
    var MAX_EXTRA = 2;
    var more = document.getElementById('more-videos');
    var addBtn = document.getElementById('add-video');

    function addVideo(value) {
        var n = more.children.length + 2;
        if (n > MAX_EXTRA + 1) return null;
        var wrap = document.createElement('div');
        wrap.className = 'cc-field';
        wrap.setAttribute('data-req', '');
        wrap.setAttribute('data-optional', '');
        wrap.innerHTML =
            '<label class="sr-only" for="video' + n + '">Another video link</label>' +
            '<div class="cc-extra">' +
            '<input type="url" id="video' + n + '" name="video' + n + '" inputmode="url" autocapitalize="off" placeholder="https://…">' +
            '<button type="button" class="cc-remove" aria-label="Remove this link">×</button>' +
            '</div>' +
            '<p class="cc-error">Paste a full link, starting with https://, or remove it.</p>';
        more.appendChild(wrap);
        var input = wrap.querySelector('input');
        if (value) input.value = value;
        wrap.querySelector('.cc-remove').addEventListener('click', function () {
            more.removeChild(wrap);
            renumber();
            save();
            addBtn.focus();
        });
        addBtn.hidden = more.children.length >= MAX_EXTRA;
        return input;
    }

    function renumber() {
        for (var i = 0; i < more.children.length; i++) {
            var n = i + 2, input = more.children[i].querySelector('input');
            input.id = input.name = 'video' + n;
            more.children[i].querySelector('label').htmlFor = 'video' + n;
        }
        addBtn.hidden = more.children.length >= MAX_EXTRA;
    }

    addBtn.addEventListener('click', function () {
        var input = addVideo();
        if (input) input.focus();
    });

    function save() {
        var data = {};
        for (var i = 0; i < form.elements.length; i++) {
            var el = form.elements[i];
            if (!el.name) continue;
            if (el.type === 'radio') { if (el.checked) data[el.name] = el.value; }
            else if (el.type === 'checkbox') data[el.name] = el.checked;
            else data[el.name] = el.value;
        }
        try { sessionStorage.setItem(STORE, JSON.stringify(data)); } catch (e) { /* private mode */ }
    }

    function restore() {
        var data;
        try { data = JSON.parse(sessionStorage.getItem(STORE) || 'null'); } catch (e) { data = null; }
        if (!data) return;
        for (var k = 2; k <= MAX_EXTRA + 1; k++) { if (data['video' + k] !== undefined) addVideo(); }
        for (var i = 0; i < form.elements.length; i++) {
            var el = form.elements[i];
            if (!el.name || !(el.name in data)) continue;
            if (el.type === 'radio') el.checked = data[el.name] === el.value;
            else if (el.type === 'checkbox') el.checked = !!data[el.name];
            else el.value = data[el.name];
        }
    }

    // Every answer as [question, answer], in form order. This is what the
    // answers page shows; notes() flattens it only as a booking fallback.
    function answers() {
        var videos = [val('video')];
        for (var k = 2; k <= MAX_EXTRA + 1; k++) { if (val('video' + k)) videos.push(val('video' + k)); }
        var list = [
            ['Sideshift / handle', val('handle')],
            ['Videos', videos.join('\n')],
            ['First video', val('format')],
            ['Content ideas', val('ideas') || '-'],
            ['Styles they dislike', val('nogo') || '-'],
            ['iPhone', val('iphone')],
            ['Partner / friend pics', val('partner')],
            ['Videos a week', val('perweek')],
            ['Can start', val('start')],
            ['Other apps now', val('others') === 'Yes' ? 'Yes: ' + val('others-which') : 'No'],
            ['TikTok accounts on phone', val('tiktok-accounts')],
            ['Instagram accounts on phone', val('ig-accounts')]
        ];
        if (phoneCrowded()) list.push(['Can borrow another iPhone', val('borrow')]);
        if (phoneCrowded() && val('borrow') === 'No') list.push(['Would get a cheaper iPhone', val('buy')]);
        list.push(['Ticked', '18+ and in the US, new accounts, pay rule']);
        return list;
    }

    function notes() {
        return answers().map(function (p) { return p[0] + ': ' + p[1].replace(/\n/g, ' , '); }).join('\n');
    }

    form.addEventListener('input', function (e) {
        var wrap = e.target.closest('[data-req]');
        if (wrap && wrap.classList.contains('cc-invalid') && fieldValid(wrap)) wrap.classList.remove('cc-invalid');
    });
    form.addEventListener('change', function (e) {
        refresh();
        save();
        var wrap = e.target.closest('[data-req]');
        if (wrap && fieldValid(wrap)) wrap.classList.remove('cc-invalid');
    });
    form.addEventListener('input', save);

    form.addEventListener('submit', function (e) {
        e.preventDefault();
        if (val('iphone') === 'No') return;
        var wraps = form.querySelectorAll('[data-req]');
        var first = null;
        for (var i = 0; i < wraps.length; i++) {
            var ok = fieldValid(wraps[i]);
            wraps[i].classList.toggle('cc-invalid', !ok);
            if (!ok && !first) first = wraps[i];
        }
        if (first) {
            first.scrollIntoView({ behavior: 'smooth', block: 'center' });
            var focusable = first.querySelector('input, textarea');
            if (focusable) focusable.focus({ preventScroll: true });
            return;
        }
        var sendOnly = noCleanPhone();
        var btn = document.getElementById('cc-submit');
        var payload = {
            name: val('name'), email: val('email'), handle: val('handle'),
            booking: sendOnly ? 'No call: needs a clean phone first' : 'Sent to booking',
            answers: answers(),
            website: form.elements.website ? form.elements.website.value : ''
        };
        btn.disabled = true;
        show('send-failed', false);
        fetch('/api/creator-call', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
            keepalive: true
        }).then(function (r) {
            if (!r.ok) throw new Error('HTTP ' + r.status);
            return r.json();
        }).catch(function () { return null; }).then(function (saved) {
            if (!sendOnly) {
                var params = new URLSearchParams({ name: val('name'), email: val('email') });
                if (saved && saved.id) {
                    // Hidden Cal.com field: a link to this creator's answers, for Antoine only.
                    params.set('answers', location.origin + '/api/creator-call?id=' + encodeURIComponent(saved.id));
                } else {
                    // The save failed: carry the answers in the booking so nothing is lost.
                    params.set('notes', notes());
                }
                window.location.href = BOOKING_URL + '?' + params.toString();
                return;
            }
            btn.disabled = false;
            if (!saved) { show('send-failed', true); return; }
            try { sessionStorage.removeItem(STORE); } catch (e) { /* ignore */ }
            form.hidden = true;
            var done = document.getElementById('cc-done');
            done.hidden = false;
            done.scrollIntoView({ block: 'center' });
            done.focus({ preventScroll: true });
        });
    });

    restore();
    refresh();
})();
