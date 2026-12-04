// The shared page of a collab entry (collab.html#<page>.<key>, or #<page>.<key>.<token>: a named person's own link).
// `loop collab-sync` publishes the entry as collab/<page>/page.bin: a 12-byte nonce, then the AES-GCM ciphertext of
// {title, blocks, macros, files, closed, relay, people, threads}. The key is only in the link's #fragment, which the browser
// never sends to a server. Recipients write an entry under each section and Send back; the relay saves it for the
// loop. `people` maps a token's hash to its person's name: their page greets them and sends their token (`who`), so
// what they send is kept under their name. `threads` (section title -> messages {name, at, text, finbar}) is what
// people sent back and Finbar's replies when it was published: each section shows its thread above its box, and
// '' (or a section no longer in the page) the General one above "Anything else". A closed page is read-only.
(function () {
  'use strict';
  const R = window.LoopRender;
  const { el } = R;
  const main = document.getElementById('main');
  const fail = (msg) => main.replaceChildren(el('p', { class: 'empty' }, msg));

  const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  const unb64url = (s) => unb64(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));
  const TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', svg: 'image/svg+xml',
    webp: 'image/webp', html: 'text/html', json: 'application/json', txt: 'text/plain', csv: 'text/csv' };

  async function open(page, key) {
    const r = await fetch(`collab/${page}/page.bin`, { cache: 'no-store' });
    if (!r.ok) throw new Error(r.status === 404 ? 'This page has been taken down, or the link is incomplete.' : `Could not load the page (${r.status}).`);
    const blob = new Uint8Array(await r.arrayBuffer());
    const k = await crypto.subtle.importKey('raw', unb64url(key), 'AES-GCM', false, ['decrypt']);
    let plain;
    try {
      plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: blob.slice(0, 12) }, k, blob.slice(12));
    } catch {
      throw new Error('This link\'s key does not open the page: copy the whole link, including the part after #.');
    }
    return JSON.parse(new TextDecoder().decode(plain));
  }

  // The first 16 hex digits of the token's SHA-256 (`loop` token_id).
  async function tokenId(token) {
    const h = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)));
    return Array.from(h.slice(0, 8), (x) => x.toString(16).padStart(2, '0')).join('');
  }

  // Remembered per page and person in this browser, so a reload keeps what was typed.
  const store = (page, token) => {
    const k = `loop.collab.${page}${token ? `.${token}` : ''}`;
    const all = () => { try { return JSON.parse(localStorage.getItem(k)) || {}; } catch { return {}; } };
    return {
      get: (n) => all()[n],
      set: (n, v) => { try { localStorage.setItem(k, JSON.stringify({ ...all(), [n]: v })); } catch { /* private mode */ } },
    };
  }

  function draw(page, token, person, b) {
    document.title = b.title;
    R.setMacros(b.macros);
    const urls = {};
    const fileUrl = async (name) => {
      if (!(name in (b.files || {}))) throw new Error(`no file ${name}`);
      if (!urls[name]) {
        const type = TYPES[(name.split('.').pop() || '').toLowerCase()] || 'application/octet-stream';
        urls[name] = URL.createObjectURL(new Blob([unb64(b.files[name])], { type }));
      }
      return urls[name];
    };
    const st = store(page, token);
    const ctx = { fileUrl, store: { get: (n) => st.get(`r.${n}`), set: (n, v) => st.set(`r.${n}`, v) } };
    const body = el('div', { class: 'blocks' });
    R.blocks(body, b.blocks, ctx);
    const boxes = [];
    const entryBox = (section, label) => {
      const t = el('textarea', { class: 'collab-entry', rows: 3, placeholder: label, 'data-section': section });
      t.value = (st.get('entries') || {})[section] || '';
      t.addEventListener('input', () => st.set('entries', { ...(st.get('entries') || {}), [section]: t.value }));
      boxes.push(t);
      return t;
    };
    const secs = [...body.querySelectorAll(':scope > details.section')]
      .map((d) => [d, d.querySelector('summary .stitle').textContent.trim()]);
    const msgs = Object.entries(b.threads || {}).flatMap(([section, xs]) => xs.map((m) => ({ ...m, section })));
    const threads = R.threads(msgs, secs.map(([, title]) => title));
    const when = (at) => new Date(at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
    const threadBox = (section) => (threads[section] ? el('div', { class: 'collab-thread', 'data-section': section },
      ...R.thread(threads[section], when)) : null);
    secs.forEach(([d, title]) => {
      d.querySelector('.sbody').append(...[threadBox(title),
        b.closed ? null : entryBox(title, `Your comments on "${title}" (optional)`)].filter(Boolean));
    });
    const general = threads[''] ? el('section', { class: 'collab-general' }, el('h3', {}, 'General'), threadBox('')) : null;
    const head = [el('h2', { html: R.inline(b.title) }),
      el('div', { class: 'who' }, `Version ${b.version || 1}${b.at ? `, ${new Date(b.at).toLocaleDateString()}` : ''}`),
      person ? el('div', { class: 'who collab-for' }, `For ${person}: what you send back is kept under your name.`) : null];
    if (b.closed) {
      main.replaceChildren(...head, el('div', { class: 'callout' }, 'This page is closed, thanks: it takes no new entries.'),
        body, ...(general ? [general] : []));
      R.fitWide(main);
      return;
    }
    const name = el('input', { class: 'collab-name', type: 'text', placeholder: 'Your name', maxlength: 100, hidden: !!person });
    name.value = person || st.get('name') || '';
    name.addEventListener('input', () => st.set('name', name.value));
    const status = el('div', { class: 'status' });
    const send = el('button', { class: 'primary collab-send', onclick: async () => {
      const entries = boxes.map((t) => ({ section: t.dataset.section, text: t.value.trim() })).filter((x) => x.text);
      if (!entries.length) { status.textContent = 'Nothing to send: write in a box first.'; return; }
      if (!b.relay) { status.textContent = 'Sending is not set up yet; please try again later.'; return; }
      send.disabled = true;
      status.textContent = 'Sending…';
      try {
        const r = await fetch(b.relay, { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ page, name: name.value.trim(), ...(token ? { who: token } : {}), entries }) });
        const res = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(res.error || `error ${r.status}`);
        boxes.forEach((t) => { t.value = ''; });
        st.set('entries', {});
        status.textContent = 'Sent back, thank you.';
      } catch (e) {
        status.textContent = `Not sent: ${e.message}`;
      } finally {
        send.disabled = false;
      }
    } }, 'Send back');
    main.replaceChildren(...head, body, ...(general ? [general] : []),
      el('section', { class: 'collab-send-box' }, el('h3', {}, 'Send back'),
        entryBox('', 'Anything else (optional)'), name, send, status));
    R.fitWide(main);
  }

  const [page, key, token] = location.hash.slice(1).split('.');
  if (!page || !key) fail('This link is incomplete: copy the whole link, including the part after #.');
  else {
    open(page, key)
      .then(async (b) => draw(page, token, token ? (b.people || {})[await tokenId(token)] || null : null, b))
      .catch((e) => fail(e.message));
  }
})();
