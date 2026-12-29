// The loop app: reads items from the private loop repo through the GitHub API and writes answers and
// detail requests back as new files. No server: the token and repo name stay in this browser.
(function () {
  'use strict';
  const { el, inline } = window.LoopRender;
  const API = 'https://api.github.com';
  const $ = (s) => document.querySelector(s);
  const main = () => $('#main');

  const cfg = {
    get token() { return safeGet('loop.token'); },
    get repo() { return safeGet('loop.repo'); },
    get branch() { return safeGet('loop.branch') || 'main'; },
  };
  function safeGet(k) { try { return localStorage.getItem(k) || ''; } catch (e) { return ''; } }
  function safeSet(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch (e) { /* private mode */ } }

  // ------------------------------------------------------------ GitHub

  async function gh(path, opts = {}) {
    const r = await fetch(API + path, {
      cache: 'no-cache',               // revalidate with the ETag: unchanged files cost no rate limit
      ...opts,
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        Accept: opts.raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json',
        ...(opts.headers || {}),
      },
    });
    if (!r.ok) {
      const err = new Error(`${r.status} ${r.statusText} for ${path}`);
      err.status = r.status;
      throw err;
    }
    return r;
  }
  const repoPath = (p) => `/repos/${cfg.repo}/contents/${p.split('/').map(encodeURIComponent).join('/')}?ref=${cfg.branch}`;
  // JSON files are cached by their blob sha in the last loaded tree: an unchanged file costs no request.
  const jsonCache = new Map();
  // fresh: skip the cache, for code that polls a file without reloading the tree.
  async function getJSON(p, { fresh } = {}) {
    const sha = tree.sha.get(p);
    const c = jsonCache.get(p);
    if (!fresh && sha && c && c.sha === sha) return JSON.parse(c.text);
    const text = await (await gh(repoPath(p), { raw: true })).text();
    if (sha) jsonCache.set(p, { sha, text });
    return JSON.parse(text);
  }

  // A blob gets its file's type from the name (GitHub serves raw files untyped), so a PDF opens as a PDF.
  // Types that run script when opened (html, svg) are left untyped.
  const FILE_TYPES = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
    webp: 'image/webp', txt: 'text/plain', csv: 'text/csv', json: 'application/json' };
  const fileType = (p) => FILE_TYPES[(p.split('.').pop() || '').toLowerCase()] || 'application/octet-stream';
  // Loaded once per blob sha: a figure `loop update` replaced under the same name is loaded again.
  const blobs = window.LoopBlobs.create({
    load: (p) => gh(repoPath(p), { raw: true }).then((r) => r.blob()).then((b) => {
      const file = new File([b], p.split('/').pop(), { type: fileType(p) });
      return { file, url: URL.createObjectURL(file) };
    }),
    version: (p) => tree.sha.get(p),
    revoke: (u) => URL.revokeObjectURL(u),
  });
  const fileBlob = (p) => blobs.get(p);
  async function fileUrl(p) {
    return (await fileBlob(p)).url;
  }

  let tree = { paths: new Set(), sha: new Map(), at: 0, root: null };
  async function loadTree() {
    const t = await (await gh(`/repos/${cfg.repo}/git/trees/${cfg.branch}?recursive=1`)).json();
    const blobs = t.tree.filter((x) => x.type === 'blob');
    tree = { paths: new Set(blobs.map((x) => x.path)), sha: new Map(blobs.map((x) => [x.path, x.sha])), at: Date.now(), root: t.sha };
    if (tree.paths.has('state/priorities.json')) priorities = await getJSON('state/priorities.json').catch(() => priorities);
    usePriorities();
    return tree;
  }

  // Session priorities (state/priorities.json {name: {priority, set_at, set_by}}): the order everywhere (LOOP,
  // IMPLEMENT, then high, med, low), the anthome lights and sizes. Finbar sets one in the Status tab: it is saved as
  // priority_requests/<stamp>.json and the ledger applies it within two minutes. Until then it is kept on this device
  // (across reloads) and shown as if applied, marked "sent".
  let priorities = {};
  const PRIO_KEY = 'loop.priority.sent';
  const prioSent = new Map(Object.entries((() => { try { return JSON.parse(localStorage.getItem(PRIO_KEY) || '{}'); } catch (e) { return {}; } })()));
  // Applied once the store has an entry for the session set at or after the send (his choice, or a later one).
  const prioApplied = (name) => priorities[name] && Date.parse(priorities[name].set_at) >= Date.parse(prioSent.get(name).at);
  function usePriorities() {
    for (const name of [...prioSent.keys()]) if (prioApplied(name)) prioSent.delete(name);
    safeSet(PRIO_KEY, JSON.stringify(Object.fromEntries(prioSent)));
    H.setPriorities({ ...priorities, ...Object.fromEntries([...prioSent].map(([n, x]) => [n, { priority: x.priority }])) });
  }
  // Views draw from a tree loaded in the last 5 min; route() then reloads it in the background and redraws if
  // the repo changed. A tree marked stale (after a write) is drawn from too, and reloaded behind at once, so a redraw
  // that is not a route (a saved Manual entry) still picks up what the ledger wrote. Polls call loadTree() themselves.
  let treeWasCached = false;
  async function useTree() {
    if (tree.at && Date.now() - tree.at < 300_000) {
      treeWasCached = true;
      if (tree.stale) revalidate(location.hash);
      return tree;
    }
    return loadTree();
  }
  // The .json file names directly in a folder, sorted. The tree's paths are grouped by folder once per tree
  // (the board calls this several times per item); dropTreeDirs() after adding or deleting a path.
  let treeDirs = null;
  const dropTreeDirs = () => { treeDirs = null; };
  function filesIn(dir) {
    if (!treeDirs || treeDirs.paths !== tree.paths) {
      const map = new Map();
      for (const p of tree.paths) {
        if (!p.endsWith('.json')) continue;
        const k = p.lastIndexOf('/');
        const d = p.slice(0, Math.max(k, 0));
        if (!map.has(d)) map.set(d, []);
        map.get(d).push(p.slice(k + 1));
      }
      map.forEach((names) => names.sort());
      treeDirs = { paths: tree.paths, map };
    }
    return (treeDirs.map.get(dir) || []).slice();
  }

  function b64(bytes) {
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  }
  // Resolves true once GitHub has the file, false if the write failed (callers that must know check it).
  async function put(path, bytes, message) {
    const ok = await gh(`/repos/${cfg.repo}/contents/${path.split('/').map(encodeURIComponent).join('/')}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message, content: b64(bytes), branch: cfg.branch, sha: tree.sha.get(path) }),
    }).then((r) => r.json()).then((j) => {
      if (!j || !j.content || !j.content.sha) { tree.sha.delete(path); return true; }
      tree.sha.set(path, j.content.sha);
      if (path.endsWith('.json')) jsonCache.set(path, { sha: j.content.sha, text: new TextDecoder().decode(bytes) });
      return true;
    }).catch(() => false);
    tree.paths.add(path);
    dropTreeDirs();
    tree.stale = true;                   // the next view draws from this tree (it has the write) and reloads it behind
    return ok;
  }
  const stamp = () => new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
    + '-' + Math.random().toString(36).slice(2, 5);

  // What Finbar attaches goes beside the JSON that names it (in `images`): a picture as <stamp>-<k>.<ext>, any other file
  // as <stamp>-<k>-<its name>. A .json file gets .txt added: every .json there is read as an answer or request.
  const safeName = (n) => n.replace(/[^\w.\-]+/g, '_').slice(-80) || 'file';
  const attachName = (ts, k, im) => (im.name ? `${ts}-${k}-${safeName(im.name).replace(/\.json$/i, '$&.txt')}` : `${ts}-${k}.${im.ext}`);
  const ATTACHED_FILE = /^\d{8}T\d{6}Z-\w{1,3}(?:-sent)?-\d+-/;
  // Save attachments first, then the JSON that names them, so LOOP never sees a JSON before its files.
  // `tail` ends the file name before .json: "-sent" names a collab entry's Links sent (sending.js LINKS_SENT).
  async function send(dir, id, body, images, tail = '') {
    const ts = stamp() + tail;
    const names = [];
    for (let k = 0; k < images.length; k++) {
      const name = attachName(ts, k, images[k]);
      if (!await putRetrying(`${dir}/${id}/${name}`, images[k].bytes, `${id}: attachment for ${dir}`)) throw new Error(`${images[k].name || 'an image'} did not reach GitHub. Try again.`);
      names.push(name);
    }
    const doc = { id, ...body, images: names, at: new Date().toISOString(), device: matchMedia('(max-width: 700px)').matches ? 'phone' : 'computer' };
    const ok = await put(`${dir}/${id}/${ts}.json`, new TextEncoder().encode(JSON.stringify(doc, null, 1)),
      `${id}: ${{ answers: 'answer', messages: 'message' }[dir] || 'detail request'}`);
    if (!ok) throw new Error('GitHub refused the write. Try again.');
    return `${ts}.json`;
  }

  // Send review / Send answer (Finbar, Q-0447): the item shows as sent at once and the write runs behind. Each file is
  // tried SEND_TRIES times (a try whose reply was lost but whose file landed counts as done). If it still fails, the
  // sent file leaves the tree, undo() puts the reply back on the item, and a banner on any page links to it.
  const SEND_TRIES = 3;
  async function putRetrying(path, bytes, message) {
    for (let k = 0; k < SEND_TRIES; k++) {
      if (k) await new Promise((r) => setTimeout(r, 1000 * k));
      if (await put(path, bytes, message)) return true;
      if (await gh(repoPath(path)).then(() => true, () => false)) return true;
    }
    return false;
  }
  function sendAtOnce(dir, id, body, images, undo) {
    const ts = stamp();
    const names = images.map((im, k) => attachName(ts, k, im));
    const doc = { id, ...body, images: names, at: new Date().toISOString(), device: matchMedia('(max-width: 700px)').matches ? 'phone' : 'computer' };
    const path = `${dir}/${id}/${ts}.json`;
    tree.paths.add(path);
    dropTreeDirs();
    const files = images.filter((im) => im.name);
    const wait = files.length ? el('div', { class: 'sendwait', role: 'status' },
      `Sending ${files.map((f) => `${f.name} (${megabytes(f.bytes.length)})`).join(', ')}. Keep the app open until this message goes.`) : null;
    if (wait) document.body.append(wait);
    (async () => {
      for (let k = 0; k < images.length; k++) {
        if (!await putRetrying(`${dir}/${id}/${names[k]}`, images[k].bytes, `${id}: attachment for ${dir}`)) return false;
      }
      return putRetrying(path, new TextEncoder().encode(JSON.stringify(doc, null, 1)), `${id}: answer`);
    })().then((ok) => {
      if (wait) wait.remove();
      if (ok) return;
      tree.paths.delete(path);
      dropTreeDirs();
      undo();
      sendFailed(id);
    });
  }
  function sendFailed(id) {
    const bar = el('div', { class: 'sendfail', role: 'alert' },
      el('span', {}, `Not sent: your reply on ${id} did not reach GitHub after ${SEND_TRIES} tries. It is back on the item. `),
      el('a', { href: `#/item/${id}`, onclick: () => bar.remove() }, `Open ${id}`),
      el('button', { class: 'link', 'aria-label': 'Dismiss', onclick: () => bar.remove() }, '×'));
    document.body.append(bar);
    if (location.hash === `#/item/${id}`) route({ quiet: true });
  }

  // ------------------------------------------------------------ images and files from the reader

  const MAX_FILE = 25e6;               // bytes; GitHub takes the file base64-coded, a third larger
  const megabytes = (n) => (n < 1e5 ? `${Math.max(1, Math.round(n / 1000))} kB` : `${(n / 1e6).toFixed(1)} MB`);
  async function toImage(file) {
    const MAX = 1600;
    let bmp;
    try { bmp = await createImageBitmap(file); } catch (e) { bmp = null; }
    if (!bmp || (file.size < 700_000 && Math.max(bmp.width, bmp.height) <= MAX && /png|jpe?g|gif|webp/.test(file.type))) {
      return { ext: (file.type.split('/')[1] || 'png').replace('jpeg', 'jpg'), bytes: new Uint8Array(await file.arrayBuffer()), file };
    }
    const s = Math.min(1, MAX / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * s);
    c.height = Math.round(bmp.height * s);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    const blob = await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.85));
    return { ext: 'jpg', bytes: new Uint8Array(await blob.arrayBuffer()), file: blob };
  }

  // Unsent text, kept in localStorage per box (`draft`: e.g. "item.R-0012.answer", "agent.HIGH-x.message") so a
  // redraw (a poll, coming back to the tab, leaving and reopening a view) never loses it. Cleared on a successful send.
  const DRAFT = 'loop.draft.';
  const { QUIET } = LoopQuickMenu;        // the content choice `loop` records without messaging the agent
  const COLLAB_VIEWER = 'https://finbarargus.github.io/Finbar_loop_app/collab.html';
  // The open link asks for a name; a named person's own link (`loop` collab_link) adds their token after the key.
  const collabLink = (c, person) => (c && c.page && c.key
    ? `${COLLAB_VIEWER}#${c.page}.${c.key}${person ? `.${person.token}` : ''}` : null);

  // A collab entry's sharing state, its links (one per named person, and the open one), adding people, and what
  // recipients sent back, under each person's name.
  function collabBox(it) {
    const c = it.collab;
    const people = c.people || [];
    const link = collabLink(c);
    const live = link && !c.take_down;
    const state = c.closed ? (c.take_down ? 'Taken down: the link no longer works.' : 'Closed: readable, takes no new entries.')
      : link ? `Shared, version ${c.version || 1}${c.published ? `, published ${age(c.published)} ago` : ''}.`
        : c.publish_requested || c.people_changed ? 'Publishing: the links appear here within two minutes.'
          : 'Not shared yet: choose Update content and press Send review, or add people below.';
    const linkRow = (label, url, cls, button) => {
      const status = el('span', { class: 'who' });
      const copy = el('button', { class: 'ghost collab-copy', onclick: async () => {
        try { await navigator.clipboard.writeText(url); status.textContent = ' Link copied.'; }
        catch { status.textContent = ' Copy failed: select the link below.'; }
      } }, button);
      return el('div', { class: cls },
        el('div', { class: 'brow' }, el('b', {}, label), el('span', { class: 'grow' }), copy, status),
        el('code', {}, url));
    };
    const links = live ? [
      ...people.map((p) => linkRow(p.name, collabLink(c, p), 'collab-person', `Copy ${p.name}'s link`)),
      linkRow(people.length ? 'Anyone (asks for a name)' : 'Link', link, 'collab-link', people.length ? 'Copy open link' : 'Copy link'),
    ] : people.length && !c.closed ? [el('div', { class: 'who collab-people' }, `For ${people.map((p) => p.name).join(', ')}: their links appear once it is shared.`)] : [];
    // Links sent: once Finbar has sent these links himself, the entry moves to Sending (sending.js).
    let linksSent = null;
    if (live && !c.closed) {
      const last = filesIn(`answers/${it.id}`).filter((n) => n.endsWith(LoopSending.LINKS_SENT)).pop();
      const m = last && last.match(SENT_NAME);
      if (m) {
        const at = new Date(Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6])).toISOString();
        linksSent = el('div', { class: 'who collab-sent' }, `You sent the links ${age(at)} ago: in Sending until ${it.from.name} responds.`);
      } else {
        const said = el('span', { class: 'who' });
        const go = el('button', { class: 'ghost collab-links-sent', onclick: async () => {
          go.disabled = true;
          try {
            await send('answers', it.id, { kind: 'answer', text: '', choice: 'Links sent' }, [], '-sent');
            await redraw();
          } catch (e) {
            said.textContent = ` Not recorded: ${e.message}`;
            go.disabled = false;
          }
        } }, 'Links sent');
        linksSent = el('div', { class: 'collab-sent-box' },
          el('div', { class: 'who' }, 'Press once you have sent these links: the entry then moves to Sending.'),
          el('div', { class: 'brow' }, go, said));
      }
    }
    let add = null;
    if (!c.closed) {
      const names = el('input', { class: 'collab-add-names', type: 'text', placeholder: 'Names, separated by commas' });
      const said = el('span', { class: 'who' });
      const go = el('button', { class: 'ghost collab-add', onclick: async () => {
        const list = names.value.split(',').map((n) => n.trim()).filter(Boolean);
        if (!list.length) { said.textContent = ' Type a name first.'; return; }
        go.disabled = true;
        try {
          await send('answers', it.id, { kind: 'answer', text: '', choice: 'Add people', people: list }, []);
          names.value = '';
          await redraw();             // the sent answer shows below; their links appear here within two minutes
        } catch (e) {
          said.textContent = ` Not added: ${e.message}`;
        } finally {
          go.disabled = false;
        }
      } }, 'Add');
      add = el('div', { class: 'collab-add-box' },
        el('div', { class: 'who' }, 'Share with named people: each gets their own link, and what they send back is kept under their name. Adding people shares the page.'),
        el('div', { class: 'brow' }, names, go), said);
    }
    // What was sent back shows under its section (sectionThreads); here only how many sends came from each person:
    // named people in the order they were added, then the open link's, by the name typed.
    const fb = c.feedback || [];
    const counts = new Map(people.map((p) => [p.name, 0]));
    fb.forEach((f) => { const k = f.person || f.name; counts.set(k, (counts.get(k) || 0) + 1); });
    return el('div', { class: 'collab-box' },
      el('div', { class: 'brow' }, el('b', {}, 'Collab'), el('span', { class: 'who collab-state' }, ` ${state}`)),
      ...links, linksSent, add,
      el('h4', {}, fb.length ? `Sent back (${fb.length})` : 'Nothing sent back yet'),
      fb.length ? el('div', { class: 'who collab-counts' },
        [...counts].map(([name, n]) => el('span', { class: 'collab-count', 'data-person': name }, `${name} (${n})`)),
        ' · each shows under its section.') : null);
  }

  // A content entry's section threads: what each person sent back (collab entries) and what Finbar wrote under each
  // section, oldest first. Feedback for no section (or a section no longer in the page) and Finbar's general comments
  // given with Update content (those the shared page shows; the rest were for the agent) form the General thread.
  // answers: the entry's answer files' contents.
  function sectionThreads(it, answers, titles) {
    const msgs = [];
    for (const a of answers) {
      (a.sections || []).forEach((x) => msgs.push({ section: x.section, name: 'You', at: a.at, text: x.text, finbar: true }));
      if (it.collab && a.choice === 'Update content' && (a.text || '').trim()) msgs.push({ section: '', name: 'You', at: a.at, text: a.text, finbar: true });
    }
    for (const f of (it.collab && it.collab.feedback) || []) {
      f.entries.forEach((x) => msgs.push({ section: x.section, name: f.name, at: f.at, text: x.text }));
    }
    return window.LoopRender.threads(msgs, titles);
  }
  const draftGet = (key) => (key ? safeGet(DRAFT + key) : '');
  const draftSet = (key, v) => { if (key) safeSet(DRAFT + key, v ? v : null); };

  // What is attached in each box and not sent yet, by draft key, kept while the app is open: a redraw (coming back from
  // the phone's file picker makes one) must not lose it. paint(note) draws it in the box now on the page; `adding`
  // resolves when the files picked have been read.
  const attached = new Map();
  function attachedTo(draft) {
    if (!draft) return { list: [], paint: () => {}, adding: Promise.resolve() };
    if (!attached.has(draft)) attached.set(draft, { list: [], paint: () => {}, adding: Promise.resolve() });
    return attached.get(draft);
  }
  async function addFiles(att, files) {
    for (const f of files) {
      let note = '';
      if (f.type.startsWith('image/')) att.list.push(await toImage(f));
      else if (f.size > MAX_FILE) note = `Not attached: ${f.name} is ${megabytes(f.size)}, over the limit of ${megabytes(MAX_FILE)}.`;
      else {
        try {
          att.list.push({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) });
        } catch (e) { note = `Not attached: ${f.name} could not be read.`; }
      }
      att.paint(note);
    }
  }

  // A text box that takes images and files (attach, paste, drop). onSend(text, attachments) -> Promise. draft: its draft key.
  // urgent: while the usage hold is on, show an "Urgent: deliver now" tick; onSend gets {urgent} as its third argument.
  // empty: the status shown when Send is pressed with nothing to send.
  function composer({ placeholder, onSend, enterSends, sendLabel, extra, draft, urgent, empty }) {
    const att = attachedTo(draft);
    const tick = el('input', { type: 'checkbox', class: 'urgent' });
    const urgentRow = urgent && heldNow ? el('label', { class: 'wstate urgentrow' }, tick, 'Urgent: deliver now, despite the usage hold') : null;
    // autocomplete off: the browser must not restore form text into a redrawn page, where it can land in another box.
    const ta = el('textarea', { rows: 2, placeholder, autocomplete: 'off' });
    ta.value = draftGet(draft);
    ta.addEventListener('input', () => draftSet(draft, ta.value));
    const thumbs = el('div', { class: 'thumbs' });
    const status = el('div', { class: 'status' });
    const pick = el('input', { type: 'file', multiple: true, hidden: true });
    att.paint = (note = '') => {
      thumbs.replaceChildren(...att.list.map((im) => el('span', { class: im.name ? 'thumb attfile' : 'thumb' },
        im.name ? `${im.name} · ${megabytes(im.bytes.length)}` : el('img', { src: im.url || (im.url = URL.createObjectURL(im.file)), alt: '' }),
        el('button', { class: 'x', title: 'remove', 'aria-label': 'Remove', onclick: () => { att.list = att.list.filter((x) => x !== im); att.paint(); } }, '×'))));
      status.textContent = note;
    };
    if (att.list.length) att.paint();
    const add = (files) => { const picked = [...files]; att.adding = att.adding.then(() => addFiles(att, picked)); };
    pick.addEventListener('change', () => { add(pick.files); pick.value = ''; });
    ta.addEventListener('paste', (e) => {
      const files = [...(e.clipboardData || {}).files || []];
      if (files.length) { e.preventDefault(); add(files); }
    });
    const box = el('div', { class: 'composer' });
    box.addEventListener('dragover', (e) => { e.preventDefault(); box.classList.add('drag'); });
    box.addEventListener('dragleave', () => box.classList.remove('drag'));
    box.addEventListener('drop', (e) => { e.preventDefault(); box.classList.remove('drag'); add(e.dataTransfer.files); });
    let busy = false;
    const go = async () => {
      const text = ta.value.trim();
      const ready = extra ? extra.ready() : true;
      if (busy) return;
      busy = true;
      await att.adding;
      busy = false;
      if (!text && !att.list.length && !(extra && extra.value())) {
        status.textContent = empty || 'Nothing to send: type a message first.';
        return;
      }
      if (!ready) return;
      busy = true;
      // The box, its draft and its attachments empty as the send starts, so a redraw during onSend never shows the sent text
      // again; they come back only if the send fails. onSend throws only when nothing was sent.
      const typed = ta.value;
      draftSet(draft, null);
      ta.value = '';
      ta.dispatchEvent(new Event('change'));
      const sending = att.list;
      att.list = [];
      att.paint('Sending…');
      try {
        await onSend(text, sending, { urgent: !!(urgentRow && tick.checked) });
        tick.checked = false;
        status.textContent = 'Sent. LOOP picks it up within about a minute.';
      } catch (e) {
        ta.value = typed;
        draftSet(draft, typed);
        ta.dispatchEvent(new Event('change'));
        att.list = [...sending, ...att.list];
        att.paint(`Not sent: ${e.message}`);
      }
      busy = false;
    };
    ta.addEventListener('keydown', (e) => {
      if (enterSends && e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); go(); }
    });
    box.append(extra ? extra.el : '', ta, urgentRow || '', thumbs,
      el('div', { class: 'row' },
        el('button', { class: 'ghost', title: 'Attach images or files, e.g. a PDF (or paste / drop them)', onclick: () => pick.click() }, '+ image or file'),
        pick, el('span', { class: 'grow' }), el('button', { class: 'primary', onclick: go }, sendLabel || 'Send')),
      status);
    return box;
  }

  // ------------------------------------------------------------ views

  let index = { items: [] };
  let poller = null;
  let refreshItem = null;            // redraws the open item's thread and answers in place
  let drawSeq = 0;                   // counts routes: a draw started before the latest one drops its result
  // After a send: a failed redraw is left to the next poll, so it never reads as a failed send.
  const redraw = async () => { try { if (refreshItem) await refreshItem(); } catch (e) { console.warn('redraw', e); } };
  let justSent = null;               // id of the item whose answer was just sent (shows Next)
  // Two tabs: Questions, and Review for every review entry (the index's content and pr sections).
  const SECTIONS = [['question', 'Questions'], ['review', 'Review']];
  const tabOf = (s) => (s === 'content' || s === 'pr' ? 'review' : s);
  // Filters inside a tab, the chosen one kept per tab on this device; an item can match several (a ready entry that
  // blocks is under Blocking and Ready).
  const FILTERS = {
    blocking: ['Blocking', (x) => x.blocking_now],
    soon: ['Soon blocking', (x) => x.soon_blocking],
    'in-progress': ['In progress', (x) => x.stage === 'in-progress'],
    ready: ['Ready', (x) => x.stage === 'ready'],
    prs: ['PRs', (x) => hasPR(x)],
    collab: ['Collab', (x) => !!x.collab],
    all: ['All', () => true],
  };
  const TAB_FILTERS = { question: ['blocking', 'soon', 'all'], review: ['blocking', 'soon', 'in-progress', 'ready', 'prs', 'collab', 'all'] };
  const filterOf = (tab) => { const f = safeGet(`loop.filter.${tab}`); return TAB_FILTERS[tab].includes(f) ? f : 'all'; };

  function age(iso) {
    const h = (Date.now() - Date.parse(iso)) / 3.6e6;
    return h < 1 ? `${Math.max(1, Math.round(h * 60))} min` : h < 48 ? `${Math.round(h)} h` : `${Math.round(h / 24)} d`;
  }

  // Where an item sits: LOOP's index decides (a batch answered in part stays on the board).
  function sectionOf(it) {
    return tabOf(it.section);
  }
  // A review entry's labels: "content" when it has blocks, "PR" when it has PR rows (a bundle) or PR links.
  const hasContent = (it) => (it.n_blocks != null ? it.n_blocks > 0 : (it.blocks ? it.blocks.length > 0 : it.category === 'content'));
  const hasPR = (it) => !!(it.n_prs || it.bundle || it.category === 'pr'
    || (it.links || []).some((u) => /\/pull\/\d+/.test(u)));
  const kindChips = (it) => it.kind !== 'review' ? [] : [
    hasContent(it) ? el('span', { class: 'badge kind content' }, 'content') : null,
    hasPR(it) ? el('span', { class: 'badge kind pr' }, 'PR') : null];
  const isHistory = (it) => (it.section === 'answered' || it.section === 'closed')
    && !String(it.closed_reason || '').startsWith('grouped into');

  async function refreshIndex() {
    await useTree();
    index = await getJSON('index.json');
    halveItems();
  }
  // Each item's half of the board: Now, Sending (it waits on its session) or Later (set aside). An item in Sending
  // never blocks: its agent has Finbar's reply (the ledger says so too once it reads the send).
  function halveItems() {
    index.items.forEach((x) => {
      if (!('ledgerSending' in x)) x.ledgerSending = !!x.sending;   // the ledger's answer, before it is overwritten
      x.later = laterIn(x);
      x.sending = sendingIn(x);
      if (x.sending) { x.blocking_now = false; x.soon_blocking = false; }
    });
  }
  const halfOf = (x) => (x.sending ? 'sending' : x.later ? 'later' : 'now');

  // Now / Later: Finbar sets an open item aside for later. Each toggle writes labels/<id>/<stamp>-later.json or
  // -now.json; the newest file wins (the ledger reads it the same way and drops it when the item closes).
  // The tree is read here, not the index's `later`, so a toggle shows before the ledger rewrites the index.
  const isOpen = (x) => SECTIONS.some(([k]) => k === sectionOf(x));
  // A toggle being saved, by item id: it counts until a reloaded tree has its file (a poll may reload first).
  const pendingLabels = new Map();
  function laterIn(x) {
    const p = pendingLabels.get(x.id);
    if (p && !tree.paths.has(p.path)) return isOpen(x) && p.on;
    const names = filesIn(`labels/${x.id}`);
    return isOpen(x) && names.length > 0 && names[names.length - 1].endsWith('-later.json');
  }
  // Sending: Finbar sent something on the item (an answer, verdicts, a comment, a detail request or a revisit) and
  // waits for its session to respond. Its newest answers/ or requests/ file, named by UTC time, is newer than the
  // index's `responded` (a new version, a detail answered, a reopen). put() adds a sent file to the tree at once, so a
  // send moves the item straight away. An answered item is in Sending only while a request it was sent waits.
  const SENT_NAME = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z/;
  function sentAt(dir, counts = () => true) {
    const m = filesIn(dir).filter(counts).map((n) => n.match(SENT_NAME)).filter(Boolean).pop();
    return m ? Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : 0;
  }
  function sendingIn(x) {
    const open = isOpen(x);
    const sent = Math.max(sentAt(`requests/${x.id}`),
      open ? sentAt(`answers/${x.id}`, (n) => LoopSending.countsAsSent(x, n)) : 0);
    return LoopSending.sendingOf(x, { open, sent, generated: Date.parse(index.generated) });
  }
  // A Sending card's line: what Finbar sent last, when, and the session it waits on.
  function sentLine(it) {
    const line = el('div', { class: 'sentline' }, `Waiting on ${it.from.name}`);
    const last = [...filesIn(`answers/${it.id}`).map((n) => ['answers', n]), ...filesIn(`requests/${it.id}`).map((n) => ['requests', n])]
      .filter(([, n]) => SENT_NAME.test(n)).sort((a, b) => a[1].localeCompare(b[1])).pop();
    if (last) {
      getJSON(`${last[0]}/${it.id}/${last[1]}`).then((a) => {
        const prs = (a.prs || []).length;
        const what = a.kind === 'revisit' ? 'a revisit' : last[0] === 'requests' ? 'a detail request'
          : prs ? `${prs} verdict${prs > 1 ? 's' : ''}` : (a.answers || []).length > 1 ? `${a.answers.length} answers`
            : a.choice ? `"${a.choice}"` : 'a comment';
        const text = (a.text || '').trim();
        line.replaceChildren(`You sent ${what}${text ? `: “${text.length > 90 ? text.slice(0, 90) + '…' : text}”` : ''}`,
          ` · ${age(a.at || new Date().toISOString())} ago · waiting on ${it.from.name}`);
      }).catch(() => {});
    }
    return line;
  }
  // Moves the item at once and saves in the background. Resolves false (the move undone) if the save failed.
  function setLater(row, on) {
    const at = new Date().toISOString();
    const body = { id: row.id, later: on, at, device: matchMedia('(max-width: 700px)').matches ? 'phone' : 'computer' };
    // Named to the millisecond, so two taps in one second still sort in the order made.
    const path = `labels/${row.id}/${at.replace(/[-:]/g, '')}-${on ? 'later' : 'now'}.json`;
    const mine = { path, on };
    pendingLabels.set(row.id, mine);
    row.later = on;
    return put(path, new TextEncoder().encode(JSON.stringify(body, null, 1)), `${row.id}: ${on ? 'later' : 'now'}`).then((ok) => {
      if (ok) return true;
      tree.paths.delete(path);
      dropTreeDirs();
      if (pendingLabels.get(row.id) === mine) pendingLabels.delete(row.id);
      row.later = laterIn(row);
      return false;
    });
  }
  // The toggle on an open item's card and page. It stops the click reaching a card's link, relabels itself at once,
  // and calls after() to redraw (a list redraws from memory, with no reload).
  function laterButton(row, after) {
    const b = el('button', { class: 'laterbtn' });
    const label = () => {
      b.classList.toggle('on', !!row.later);
      b.title = row.later ? 'Move it back to Now' : 'Set it aside in the Later tab';
      b.textContent = row.later ? 'Move to Now' : 'Later';
    };
    label();
    b.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const saved = setLater(row, !row.later);
      label();
      if (after) after();
      saved.then((ok) => {
        if (ok) return;
        label();
        if (after) after();
        notice(`Not saved: ${row.id} is back in ${row.later ? 'Later' : 'Now'}. Check the connection and try again.`);
      });
    });
    return b;
  }
  // A short message at the bottom of the screen (a save that failed).
  function notice(text, kind) {
    const n = el('div', { class: `notice${kind ? ' ' + kind : ''}`, role: kind === 'ok' ? 'status' : 'alert' }, text);
    document.body.append(n);
    setTimeout(() => n.remove(), 6000);
  }

  // Pair requests: drag one card onto another (a mouse drag, or on a phone a press of PAIR_HOLD ms, then drag). A
  // window asks what to do with the two; the choice goes to LOOP as pairs/<time>.json (the ledger's README).
  // Dropping a card on itself or on empty space does nothing.
  const PAIR_HOLD = 450;
  function pairDrag(list) {
    let drag = null;                     // { card, ghost, dx, dy, over }
    let press = null;                    // a mouse button down on a card, not yet a drag
    let timer = null;                    // a touch held still, before it becomes a drag
    let suppress = false;                // the click that ends a drag does not open the card
    const rowOf = (id) => index.items.find((x) => x.id === id);
    const start = (card, x, y) => {
      const r = card.getBoundingClientRect();
      const ghost = card.cloneNode(true);
      ghost.classList.add('dragghost');
      Object.assign(ghost.style, { width: `${r.width}px`, left: `${r.left}px`, top: `${r.top}px` });
      document.body.append(ghost);
      card.classList.add('dragging');
      drag = { card, ghost, dx: x - r.left, dy: y - r.top, over: null, x0: x, y0: y, moved: false };
    };
    const move = (x, y) => {
      if (Math.hypot(x - drag.x0, y - drag.y0) > 10) drag.moved = true;
      drag.ghost.style.left = `${x - drag.dx}px`;
      drag.ghost.style.top = `${y - drag.dy}px`;
      const hit = document.elementFromPoint(x, y);
      const t = hit && hit.closest('.cards .card');
      const over = t && t !== drag.card ? t : null;
      if (over === drag.over) return;
      if (drag.over) drag.over.classList.remove('droptarget');
      if (over) over.classList.add('droptarget');
      drag.over = over;
    };
    const end = (drop) => {
      const d = drag;
      drag = null;
      d.ghost.remove();
      d.card.classList.remove('dragging');
      if (d.over) d.over.classList.remove('droptarget');
      suppress = true;
      setTimeout(() => { suppress = false; }, 0);
      if (drop && d.over) pairDialog(rowOf(d.card.dataset.id), rowOf(d.over.dataset.id));
    };
    list.addEventListener('click', (e) => { if (suppress) { e.preventDefault(); e.stopPropagation(); } }, true);
    list.addEventListener('dragstart', (e) => e.preventDefault());      // not the browser's own link drag
    list.addEventListener('pointerdown', (e) => {
      if (e.pointerType !== 'mouse' || e.button !== 0 || e.target.closest('button')) return;
      const card = e.target.closest('.card');
      if (card) press = { card, x: e.clientX, y: e.clientY, id: e.pointerId };
    });
    list.addEventListener('pointermove', (e) => {
      if (!press || e.pointerId !== press.id) return;
      if (!drag && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 6) {
        start(press.card, press.x, press.y);
        list.setPointerCapture(e.pointerId);
      }
      if (drag) move(e.clientX, e.clientY);
    });
    const release = (drop) => (e) => {
      if (!press || e.pointerId !== press.id) return;
      press = null;
      if (drag) end(drop);
    };
    list.addEventListener('pointerup', release(true));
    list.addEventListener('pointercancel', release(false));
    list.addEventListener('touchstart', (e) => {
      if (e.touches.length !== 1 || e.target.closest('button')) return;
      const card = e.target.closest('.card');
      if (!card) return;
      const p = e.touches[0];
      const at = { x: p.clientX, y: p.clientY };
      clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        start(card, at.x, at.y);
        if (navigator.vibrate) navigator.vibrate(15);
      }, PAIR_HOLD);
    }, { passive: true });
    list.addEventListener('touchmove', (e) => {
      const p = e.touches[0];
      if (drag) { e.preventDefault(); move(p.clientX, p.clientY); return; }
      if (timer) { clearTimeout(timer); timer = null; }          // moved before the hold: a scroll
    }, { passive: false });
    // A hold released without moving opens the quick-answer menu; a hold then drag pairs two cards.
    list.addEventListener('touchend', (e) => {
      clearTimeout(timer); timer = null;
      if (!drag) return;
      if (drag.moved) { end(true); return; }
      const { card, x0, y0 } = drag;
      e.preventDefault();
      end(false);
      quickMenu(card.dataset.id, x0, y0);
    });
    list.addEventListener('touchcancel', () => { clearTimeout(timer); timer = null; if (drag) end(false); });
    list.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const card = e.target.closest('.card');
      if (!drag && card) quickMenu(card.dataset.id, e.clientX, e.clientY);
    });
  }

  // Quick answer (Finbar, 2026-12-04): a right-click (long-press on a phone) on a card opens a menu of its answer
  // options (quickmenu.js); picking one sends what the item page's Answer button would. Open goes to the item.
  let focusComment = null;               // an item opened from the menu at its comment box (focused once drawn)
  async function quickMenu(id, x, y) {
    document.querySelectorAll('.quickmenu').forEach((m) => m.remove());
    barSelected = id;                    // the message bar's context follows the entry selected
    drawBar();
    const menu = el('div', { class: 'quickmenu', role: 'menu', 'data-id': id }, el('div', { class: 'who' }, 'Loading…'));
    const close = () => { menu.remove(); document.removeEventListener('keydown', esc); document.removeEventListener('pointerdown', away, true); };
    const esc = (e) => { if (e.key === 'Escape') close(); };
    const away = (e) => { if (!menu.contains(e.target)) close(); };
    document.body.append(menu);
    const place = () => {
      const r = menu.getBoundingClientRect();
      menu.style.left = `${Math.max(4, Math.min(x, innerWidth - r.width - 4))}px`;
      menu.style.top = `${Math.max(4, Math.min(y, innerHeight - r.height - 4))}px`;
    };
    place();
    document.addEventListener('keydown', esc);
    setTimeout(() => document.addEventListener('pointerdown', away, true), 0);
    let it;
    try { it = await getJSON(`items/${id}/item.json`); } catch (e) { menu.replaceChildren(el('div', { class: 'who' }, `Not loaded: ${e.message || e}`)); return; }
    const groups = LoopQuickMenu.menuOf(it, it.bundle ? await bundleGiven(it) : {});
    const status = el('div', { class: 'who qm-status' });
    const pick = (g, e) => async () => {
      if (e.open) {                       // needs a comment: open the entry with the choice picked, at its comment box
        store(id).set('choice', e.open);
        focusComment = id;
        close();
        location.hash = `#/item/${id}`;
        return;
      }
      menu.querySelectorAll('button').forEach((b) => { b.disabled = true; });
      status.textContent = 'Sending…';
      try {
        await send('answers', id, e.body, []);
        if (it.kind === 'review' && !it.bundle) store(id).set('choice', null);   // the page's pick, as Send review clears it
        justSent = id;
        close();
        notice(`Sent ${id}: ${g.title ? `${g.title}: ` : ''}${e.label}.`, 'ok');
        route();
      } catch (err) {
        status.textContent = `Not sent: ${err.message || err}`;
        menu.querySelectorAll('button').forEach((b) => { b.disabled = false; });
      }
    };
    menu.replaceChildren(...[
      el('div', { class: 'qm-head' }, el('span', { class: 'id' }, id), el('span', { class: 'qm-title', html: inline(it.title) })),
      ...groups.map((g) => el('div', { class: 'qm-group' }, g.title ? el('div', { class: 'qm-q', html: inline(g.title) }) : null,
        ...g.entries.map((e) => el('button', { class: 'qm-opt', role: 'menuitem', title: e.detail || null, onclick: pick(g, e) }, e.label)))),
      groups.length ? null : el('div', { class: 'who' }, it.status === 'open' ? 'No options to pick here: open it to answer.' : 'Already answered.'),
      el('a', { class: 'qm-open', role: 'menuitem', href: `#/item/${id}`, onclick: close }, 'Open'), status].filter(Boolean));
    place();
  }

  // The window for a pair: names both entries, offers the two choices (Finbar, C-0098) and a note, and sends it to LOOP.
  const PAIR_CHOICES = [
    ['one', 'Investigate if they could be one review', () => 'The agents check whether the two belong in one entry, and combine them if so.'],
    ['consistency', 'Check consistency and update each', () => 'The agents compare the two and update each one that is out of step.']];
  function pairDialog(a, b) {
    if (!a || !b || a.id === b.id) return;
    let choice = null;
    const btns = PAIR_CHOICES.map(([k, label, detail]) => el('button', { class: 'choice-btn', 'data-choice': k, onclick: () => {
      choice = choice === k ? null : k;
      btns.forEach((x) => x.classList.toggle('on', x.dataset.choice === choice));
    } }, el('b', {}, label), el('span', {}, detail(a, b))));
    const ta = el('textarea', { rows: 3, placeholder: 'Tell LOOP what to do with these two' });
    const status = el('div', { class: 'status' });
    const esc = (e) => { if (e.key === 'Escape') close(); };
    const close = () => { wrap.remove(); document.removeEventListener('keydown', esc); };
    const sendBtn = el('button', { class: 'primary', onclick: async () => {
      const text = ta.value.trim();
      if (!choice && !text) { status.textContent = 'Choose what to do above, or tell LOOP in the box.'; return; }
      sendBtn.disabled = true;
      status.textContent = 'Sending…';
      const at = new Date().toISOString();
      const body = { a: a.id, b: b.id, choice, text, at, device: matchMedia('(max-width: 700px)').matches ? 'phone' : 'computer' };
      const ok = await put(`pairs/${at.replace(/[-:]/g, '')}-${a.id}-${b.id}.json`, new TextEncoder().encode(JSON.stringify(body, null, 1)),
        `pair ${a.id} + ${b.id}: ${choice || 'note'}`);
      if (!ok) { sendBtn.disabled = false; status.textContent = 'Not sent: check the connection and try again.'; return; }
      close();
      notice(`Sent to LOOP: ${a.id} + ${b.id}. LOOP picks it up within about a minute.`, 'ok');
    } }, 'Send');
    const entry = (x, role) => el('div', { class: 'pairrow' }, el('span', { class: 'prole' }, role),
      el('span', { class: 'id' }, x.id), el('span', { class: 'ptitle', html: inline(x.title) }));
    const box = el('div', { class: 'pairbox', role: 'dialog', 'aria-modal': 'true', 'aria-label': `${a.id} and ${b.id}` },
      el('h3', {}, 'What should happen with these two?'), entry(a, 'Dragged'), entry(b, 'Onto'),
      el('div', { class: 'choices' }, btns), ta, status,
      el('div', { class: 'row' }, el('button', { class: 'ghost', onclick: close }, 'Cancel'), el('span', { class: 'grow' }), sendBtn));
    const wrap = el('div', { class: 'pairmodal', onclick: (e) => { if (e.target === wrap) close(); } }, box);
    document.body.append(wrap);
    document.addEventListener('keydown', esc);
  }

  // A redraw rebuilds the boxes, so a tick waits while Finbar is typing in one (a focused box with text in it; the text
  // is kept as a draft too). An empty focused box, such as one just sent from, does not hold up the poll.
  const typing = () => { const a = document.activeElement; return !!(a && a.matches('textarea, input[type=text], input:not([type])') && a.value.trim()); };
  function setPoll(fn, ms) {
    clearInterval(poller);
    poller = setInterval(() => { if (!document.hidden && !typing()) fn().catch(() => {}); }, ms);
  }

  // An answered item that `loop update --reopen` opened again: its answers are for an older version.
  const reopened = (it) => it.status === 'open' && it.reopened
    ? el('span', { class: 'badge reopened' }, 'new version since your answer') : null;

  // `loop update --ai-review WHY`: agents are still checking an open review, so Finbar should not open it yet.
  const underAiReview = (it) => it.status === 'open' && it.ai_review
    ? el('span', { class: 'badge ai-review' }, 'under-ai-review') : null;
  const aiReviewWhy = (it) => it.status === 'open' && it.ai_review
    ? el('div', { class: 'ai-why' }, `Not ready to review: ${it.ai_review.why}`) : null;

  function card(it, after) {
    const sent = !it.reopened && filesIn(`answers/${it.id}`).length;
    const partial = it.n_questions > 1 && it.n_answered > 0 && it.n_answered < it.n_questions;
    return el('a', { class: `card imp-${it.importance}`, href: `#/item/${it.id}`, 'data-id': it.id },
      el('div', { class: 'top' }, el('span', { class: 'id' }, it.id), el('span', { class: 'imp' }, it.importance),
        ...kindChips(it),
        underAiReview(it),
        it.blocking_now ? el('span', { class: 'badge block' }, 'blocking') : null,
        it.soon_blocking ? el('span', { class: 'badge soon' }, 'soon blocking') : null,
        it.stage ? el('span', { class: `badge stage ${it.stage}` }, it.stage === 'in-progress' ? 'in progress' : 'ready') : null,
        it.stage === 'in-progress' && it.versions > 1 ? el('span', { class: 'badge' }, `updated ${age(it.updated)} ago`) : null,
        reopened(it),
        it.n_questions > 1 ? el('span', { class: 'badge' }, `${it.n_questions} questions`) : null,
        partial ? el('span', { class: 'badge wait' }, `${it.n_answered} of ${it.n_questions} answered`) : null,
        isPermission(it) ? el('span', { class: 'badge perm' }, 'permission') : null,
        it.requests_open ? el('span', { class: 'badge wait' }, 'detail requested') : null,
        it.n_details ? el('span', { class: 'badge' }, `${it.n_details} detail`) : null,
        sent && !partial && !it.sending ? el('span', { class: 'badge ok' }, 'sent to LOOP') : null,
        el('span', { class: 'grow' }), el('span', { class: 'age' }, age(it.created))),
      el('div', { class: 'title', html: inline(it.title) }),
      aiReviewWhy(it),
      it.sending ? sentLine(it) : null,
      el('div', { class: 'from' }, roleDot(it.from.name), it.from.name, it.holds_up ? ` · holds up: ${it.holds_up}` : '',
        after && !it.sending ? laterButton(it, after) : null));
  }

  // A permission prompt (posted by the PermissionRequest hook): Approve/Deny in one tap; the loop types it into
  // the session's dialog within seconds.
  const isPermission = (it) => (it.tags || []).includes('permission');

  function permissionBar(it, refresh) {
    const sent = filesIn(`answers/${it.id}`).length > 0;
    const msg = el('div', { class: 'status' }, sent ? 'Sent: the loop types it into the session within seconds.' : '');
    const pick = (choice) => async () => {
      [...btns.children].forEach((b) => { b.disabled = true; });
      msg.textContent = 'Sending…';
      try {
        await send('answers', it.id, { kind: 'answer', text: '', choice,
          answers: [{ question: 0, asked: questionsOf(it)[0].text, choice, text: '' }] }, []);
        justSent = it.id;
        msg.textContent = `${choice === 'Approve' ? 'Approved' : 'Denied'}: the loop types it into the session within seconds.`;
        await refresh();
      } catch (e) {
        msg.textContent = `Not sent: ${e.message || e}`;
        [...btns.children].forEach((b) => { b.disabled = false; });
      }
    };
    const btns = el('div', { class: 'permbtns' },
      el('button', { class: 'perm-yes', disabled: sent || it.status !== 'open', onclick: pick('Approve') }, 'Approve'),
      el('button', { class: 'perm-no', disabled: sent || it.status !== 'open', onclick: pick('Deny') }, 'Deny'));
    return el('section', { class: 'permbar' }, btns, msg,
      el('div', { class: 'who' }, 'Approve is the dialog\'s plain "Yes" (this once). Deny is its "No".'));
  }

  // Status: every permission decision, auto ones too, from state/permissions.json (newest first).
  const PERM_LABEL = { allow: 'auto-approved', deny: 'auto-denied', asked: 'asked you', approved: 'you approved',
    denied: 'you denied', gone: 'answered in the session' };
  function permissionsCard(log) {
    const rows = (log && log.entries) || [];
    const row = (e) => el('div', { class: `permrow ${e.decision}` },
      el('div', { class: 'arow' }, el('span', { class: `badge pd ${e.decision}` }, PERM_LABEL[e.decision] || e.decision),
        roleDot(e.session), el('b', {}, e.session), el('span', { class: 'who' }, ` · ${e.tool}`),
        el('span', { class: 'grow' }), el('span', { class: 'who' }, `${age(e.at)} ago`)),
      el('code', { class: 'ptarget' }, e.target.length > 300 ? e.target.slice(0, 300) + '…' : e.target),
      el('div', { class: 'who' }, e.reason, e.item ? ' · ' : '', e.item ? el('a', { href: `#/item/${e.item}` }, e.item) : ''));
    const first = rows.slice(0, 12);
    const rest = rows.slice(12);
    return el('section', { class: 'status-card perms' }, el('h3', {}, 'Permissions ', el('span', { class: 'n' }, String(rows.length))),
      rows.length ? first.map(row) : el('p', { class: 'empty' }, 'No permission prompts yet.'),
      rest.length ? el('details', { class: 'pmore' }, el('summary', {}, `Older (${rest.length})`), rest.map(row)) : null);
  }

  // A session's role colour (the anthome lights: IMPLEMENT blue; high priority red, med amber, low green).
  const roleDot = (name) => {
    const role = H.roleOf({ name });
    return el('i', { class: 'rdot', style: `background:${H.LIGHTS[role]}`, title: role === 'loop' ? 'LOOP' : H.ROLE_TEXT[role] });
  };

  // The board's items by tab, each in board order: the Now half (the default), Sending or Later. Sending also holds
  // answered items waiting on a revisit, under their home tab.
  function boardGroups(half = 'now') {
    const groups = Object.fromEntries(SECTIONS.map(([k]) => [k, []]));
    index.items.forEach((it) => {
      const s = it.sending ? tabOf(isOpen(it) ? it.section : it.home || 'question') : sectionOf(it);
      if (groups[s] && halfOf(it) === half) groups[s].push(it);
    });
    Object.values(groups).forEach((g) => g.sort(byRole));
    return groups;
  }
  const nblockIn = (groups, k) => groups[k].filter((x) => x.blocking_now).length;

  // The Agents tab row: Permission (sessions waiting on an approval, "Perm" on a phone), then the board's sections.
  function boardTabs(tab, groups, nPerm) {
    const perm = el('a', { href: '#/permission', class: 'tperm' + (tab === 'permission' ? ' on' : ''), title: 'Permission' },
      el('span', { class: 'wide' }, 'Permission'), el('span', { class: 'narrow' }, 'Perm'),
      nPerm ? el('span', { class: 'nb', title: 'waiting for an approval' }, String(nPerm)) : el('span', { class: 'n' }, '0'));
    return el('nav', { class: 'tabs' }, perm, ...SECTIONS.map(([k, label]) => el('a', {
      href: `#/list/${k}`, class: k === tab ? 'on' : '',
    }, label, el('span', { class: 'n' }, String(groups[k].length)),
    nblockIn(groups, k) ? el('span', { class: 'nb', title: 'blocking' }, String(nblockIn(groups, k))) : null)),
    issuesTab(tab), researchTab(tab));
  }

  // A tab's Now / Sending / Later row. Later shows how many of its items block, so nothing blocking is set aside
  // unseen; Sending items wait on their sessions, so they never count as blocking.
  function halfTabs(tab, half, groups, laterGroups, sendingGroups) {
    const nb = nblockIn(laterGroups, tab);
    return el('nav', { class: 'halves' },
      el('a', { href: `#/list/${tab}`, class: half === 'now' ? 'on' : '' }, 'Now', el('span', { class: 'n' }, String(groups[tab].length))),
      el('a', { href: `#/list/${tab}/sending`, class: half === 'sending' ? 'on' : '', title: 'You sent something; waiting on its session' },
        'Sending', el('span', { class: 'n' }, String(sendingGroups[tab].length))),
      el('a', { href: `#/list/${tab}/later`, class: half === 'later' ? 'on' : '' }, 'Later',
        el('span', { class: 'n' }, String(laterGroups[tab].length)),
        nb ? el('span', { class: 'nb', title: 'blocking: its agent waits on it' }, String(nb)) : null));
  }

  const HALF_NAMES = { later: 'Later', sending: 'Sending' };
  let lastWaiting = null;               // the Permission tab's count from the last full draw
  async function showList(tab, half, { local } = {}) {
    if (local) halveItems();
    else await refreshIndex();
    const groups = boardGroups();
    const laterGroups = boardGroups('later');
    const sendingGroups = boardGroups('sending');
    const nblock = (k) => nblockIn(groups, k);
    tab = tabOf(tab);                  // old links: #/list/content, #/list/pr
    tab = SECTIONS.some(([k]) => k === tab) ? tab
      : SECTIONS.map(([k]) => k).find((k) => nblock(k)) || SECTIONS.map(([k]) => k).find((k) => groups[k].length)
        || SECTIONS.map(([k]) => k).find((k) => laterGroups[k].length) || 'question';
    half = ['later', 'sending'].includes(half) ? half : 'now';
    const here = { now: groups, later: laterGroups, sending: sendingGroups }[half];
    if (!local) {
      await useTree();
      [lastWaiting] = await Promise.all([permissionWaiting().catch(() => null), loadIssues(), loadResearch()]);
    }
    const waiting = lastWaiting;
    const label = SECTIONS.find(([k]) => k === tab)[1];
    barBoard = { tab, half };
    backTo = half === 'now' ? { hash: `#/list/${tab}`, label } : { hash: `#/list/${tab}/${half}`, label: `${label}: ${HALF_NAMES[half]}` };
    const tabs = boardTabs(tab, groups, waiting ? waiting.n : 0);
    const names = TAB_FILTERS[tab];
    const filter = filterOf(tab);
    const sw = el('div', { class: 'switch wrap' }, names.map((f) =>
      el('button', { class: f === filter ? 'on' : '', onclick: () => { safeSet(`loop.filter.${tab}`, f); showList(tab, half); } },
        `${FILTERS[f][0]} (${here[tab].filter(FILTERS[f][1]).length})`)));
    const shown = here[tab].filter(FILTERS[filter][1]);
    const list = el('div', { class: 'cards' });
    if (!shown.length) {
      list.append(el('p', { class: 'empty' }, filter !== 'all' ? `Nothing ${FILTERS[filter][0].toLowerCase()} here.`
        : half === 'later' ? 'Nothing set aside. Tap Later on an item to move it here.'
          : half === 'sending' ? 'Nothing waiting on an agent. What you send on an item waits here until its agent responds.'
            : 'Nothing here.'));
    }
    const cards = (rows) => rows.map((it) => card(it, () => showList(tab, half, { local: true })));
    const topics = byTopic(tab);
    if (topics) {
      topicGroups(shown).forEach(([name, rows]) => list.append(
        el('h3', { class: 'topic' }, name, el('span', { class: 'n' }, String(rows.length))), ...cards(rows)));
    } else list.append(...cards(shown));
    const view = el('div', { class: 'switch view', role: 'group', 'aria-label': 'Order of the entries' },
      [['priority', 'By priority'], ['topic', 'By topic']].map(([v, text]) => el('button', {
        class: (v === 'topic') === topics ? 'on' : '', 'aria-pressed': String((v === 'topic') === topics),
        onclick: () => { safeSet(`loop.view.${tab}`, v); showList(tab, half, { local: true }); },
      }, text)));
    pairDrag(list);
    main().replaceChildren(tabs, halfTabs(tab, half, groups, laterGroups, sendingGroups), sw, view, list, historyBox(tab),
      el('p', { class: 'foot' }, `Updated ${new Date(index.generated).toLocaleString()}`));
    setPoll(async () => {
      const before = index.generated + tree.paths.size;
      await loadTree();
      await refreshIndex();
      if (index.generated + tree.paths.size !== before) showList(tab, half);
    }, 60_000);
  }

  // History: answered and closed items, newest first, grouped by day. Each entry loads its questions and
  // answers only when opened; "Revisit" sends a request about that one item, which LOOP passes to the
  // session that asked it (agents read only that item, never the history).
  function historyBox(tab) {
    const label = (SECTIONS.find(([k]) => k === tab) || [, ''])[1];
    const past = index.items.filter((x) => isHistory(x) && tabOf(x.home || 'question') === tab)
      .sort((a, b) => (b.updated || b.created).localeCompare(a.updated || a.created));
    const box = el('details', { class: 'history' }, el('summary', {}, `${label} history (${past.length})`));
    let day = null;
    for (const it of past) {
      const d = new Date(it.updated || it.created).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
      if (d !== day) { box.append(el('div', { class: 'hday' }, d)); day = d; }
      const body = el('div', { class: 'hbody' });
      const entry = el('details', { class: 'hentry' },
        el('summary', {}, el('span', { class: 'id' }, it.id), ' ',
          el('span', { class: 'htitle', html: inline(it.title) }),
          el('span', { class: 'hstatus' }, it.section === 'closed' ? 'closed' : 'answered')),
        body);
      entry.addEventListener('toggle', () => { if (entry.open && !body.childElementCount) fillHistory(body, it); }, { once: false });
      box.append(entry);
    }
    if (!past.length) box.append(el('p', { class: 'empty' }, 'Nothing answered yet.'));
    return box;
  }

  async function fillHistory(body, row) {
    body.append(el('p', { class: 'empty' }, 'Loading…'));
    const it = await getJSON(`items/${row.id}/item.json`);
    window.LoopRender.setMacros(it.macros);
    const qs = questionsOf(it);
    const answers = [];
    for (const name of filesIn(`answers/${it.id}`)) {
      const a = await getJSON(`answers/${it.id}/${name}`).catch(() => null);
      if (a) answers.push(a);
    }
    const out = [el('div', { class: 'from' }, `From ${it.from.name}`, it.closed_reason ? ` · ${it.closed_reason}` : '')];
    qs.forEach((q, i) => {
      const given = answers.flatMap((a) => (a.answers || (i === 0 ? [{ question: 0, choice: a.choice, text: a.text }] : []))
        .filter((x) => x.question === i && (x.choice || x.text)));
      out.push(el('div', { class: 'hq' },
        qs.length > 1 || q.text !== it.title ? el('div', { class: 'hqt', html: `${qs.length > 1 ? `${i + 1}. ` : ''}${inline(q.text)}` }) : null,
        given.length ? given.map((x) => el('div', { class: 'ha' }, x.choice || '', x.choice && x.text ? ' — ' : '', x.text || ''))
          : el('div', { class: 'ha none' }, 'no answer')));
    });
    answers.filter((a) => (a.answers && a.text) || a.kind === 'answer' && !qs.length && (a.choice || a.text)).forEach((a) => {
      out.push(el('div', { class: 'ha' }, a.choice ? `${a.choice}${a.text ? ' — ' : ''}` : '', a.text || ''));
    });
    out.push(el('div', { class: 'row' }, el('a', { href: `#/item/${it.id}` }, 'Open the full item')));
    out.push(revisitBox(it.id));
    body.replaceChildren(...out);
  }

  function revisitBox(id) {
    return el('details', { class: 'detail revisit', open: draftGet(`item.${id}.revisit`) ? true : null },
      el('summary', {}, 'Revisit with the agent'),
      composer({
        placeholder: 'What should the agent look at again? Only this item is sent to it. Enter sends.',
        enterSends: true,
        draft: `item.${id}.revisit`,
        sendLabel: 'Send',
        onSend: async (text, imgs) => { await send('requests', id, { kind: 'revisit', text }, imgs); },
      }));
  }

  function store(id) {
    const k = `loop.item.${id}`;
    let data = {};
    try { data = JSON.parse(localStorage.getItem(k) || '{}'); } catch (e) { data = {}; }
    return { get: (n) => data[n], set: (n, v) => { data[n] = v; safeSet(k, JSON.stringify(data)); } };
  }

  // The questions of an item: a batch, or one question (older items keep it in title + options).
  function questionsOf(it) {
    if (it.questions && it.questions.length) return it.questions;
    if (it.kind === 'question') return [{ text: it.title, options: it.options || [], blocks: [] }];
    return [];
  }

  // Board order within a tab: reviews under AI review last, then the poster (LOOP, IMPLEMENT, then high, med, low priority), then the index's order
  // (the item's importance, blocking, ...). The sort is stable, so the index's order holds within a role.
  const byRole = (a, b) => !!a.ai_review - !!b.ai_review
    || H.roleRank({ name: a.from && a.from.name }) - H.roleRank({ name: b.from && b.from.name });

  // A tab's topic view: one heading per project, chosen per tab and kept on this device. An entry's project is what its title
  // starts with ("CA #994: ..." is CA), or its PR's repo when the title names none. A name that starts with another
  // one's words belongs to it ("CUFLynx release" to CUFLynx). The names come from the review entries: a question whose title
  // starts with anything else is under Other.
  const byTopic = (tab) => safeGet(`loop.view.${tab}`) === 'topic';
  const NO_TOPIC = 'Other';
  const TOPIC_ALIAS = { 'circulatory autogen': 'ca', libcuflynx: 'ca', cam: 'physiome-modules' };
  const topicKey = (name) => { const k = name.replace(/[_\s]+/g, ' ').trim().toLowerCase(); return TOPIC_ALIAS[k] || k; };
  const titleTopic = (it) => ((/^([^:]{1,60}):\s/.exec(it.title) || [])[1] || '').replace(/\s*[#(].*/, '').trim();
  const repoTopics = (it) => (it.links || []).map((l) => (/github\.com\/[^/]+\/([^/]+)/.exec(l) || [])[1]).filter(Boolean);
  let topicNames = { of: null };        // the index's topics {key: {spelling: times used}}, read once per index
  function topicOf(it) {
    if (topicNames.of !== index) {
      const names = new Map();
      const add = (name, n) => {
        const k = topicKey(name);
        if (!k) return;
        if (!names.has(k)) names.set(k, new Map());
        if (!(name.toLowerCase() in TOPIC_ALIAS)) names.get(k).set(name, (names.get(k).get(name) || 0) + n);
      };
      index.items.filter((x) => x.kind !== 'question').forEach((x) => { add(titleTopic(x), 1); repoTopics(x).forEach((r) => add(r, 0)); });
      topicNames = { of: index, names };
    }
    const { names } = topicNames;
    const words = topicKey(titleTopic(it) || repoTopics(it)[0] || '').split(' ');
    const key = words.map((_, i) => topicKey(words.slice(0, i + 1).join(' '))).find((k) => names.has(k));
    if (!key) return NO_TOPIC;
    const spelt = [...names.get(key)].sort((a, b) => b[1] - a[1])[0];
    return spelt ? spelt[0] : key;
  }
  // Entries in priority order, as [topic, its entries]: the topic with the highest total first (high 3, med 2, low 1,
  // not yet ready to review 0), equal ones in the order of their first entries.
  const TOPIC_WEIGHT = { high: 3, med: 2, low: 1 };
  function topicGroups(rows) {
    const groups = new Map();
    rows.forEach((it) => { const t = topicOf(it); groups.set(t, [...(groups.get(t) || []), it]); });
    const total = (g) => g.reduce((n, it) => n + (it.ai_review ? 0 : TOPIC_WEIGHT[it.importance] || 0), 0);
    return [...groups].sort((a, b) => total(b[1]) - total(a[1]));
  }

  // The open items that pass `keep`, in board order, for Next.
  function boardOrder(keep) {
    const tabRows = (k) => index.items.filter((x) => sectionOf(x) === k && keep(x)).sort(byRole);
    return SECTIONS.flatMap(([k]) => byTopic(k) ? topicGroups(tabRows(k)).flatMap(([, g]) => g) : tabRows(k));
  }
  function nextAfter(id) {
    const row = index.items.find((x) => x.id === id);
    // Next stays in the half the item was opened from (after a send from Now, the item itself is in Sending) and, opened
    // from a tab, in what each tab's filter shows. An item that is no longer listed still holds its place in the order.
    const listed = backTo && backTo.hash.startsWith('#/list/');
    const from = listed ? backTo.hash.split('/')[3] || 'now' : row && halfOf(row);
    const shows = (x) => (!row || halfOf(x) === from) && (!listed || FILTERS[filterOf(sectionOf(x))][1](x));
    const order = boardOrder((x) => x.id === id || shows(x));
    const k = order.findIndex((x) => x.id === id);
    const list = order.filter(shows);
    return { next: order[k + 1] || (k > 0 ? order[0] : null), pos: list.findIndex((x) => x.id === id) + 1 || null, total: list.length };
  }
  // Where an item page's back links go: the last view shown that is not an item (a board tab, Permission, Status, Manual,
  // the Tree), set by route() and showList(). An item opened straight from a link goes back to its own board tab.
  let backTo = null;
  const VIEW_NAMES = { permission: 'Permission', issues: 'Issues', research: 'Research', status: 'Status', manual: 'Manual', tree: 'Tree' };
  function backOf(row) {
    if (backTo) return backTo;
    const tab = SECTIONS.find(([k]) => k === sectionOf(row));
    if (tab && halfOf(row) !== 'now') return { hash: `#/list/${tab[0]}/${halfOf(row)}`, label: `${tab[1]}: ${HALF_NAMES[halfOf(row)]}` };
    return tab ? { hash: `#/list/${tab[0]}`, label: tab[1] } : { hash: '#/list', label: 'Board' };
  }

  const backLink = (id) => {
    const b = backOf(index.items.find((x) => x.id === id) || {});
    return el('a', { href: b.hash }, `Back to ${b.label}`);
  };

  function nextLink(id, label) {
    const { next } = nextAfter(id);
    return next ? el('a', { class: 'next', href: `#/item/${next.id}` }, `${label} → ${next.id}`) : null;
  }

  // A question's links to the entries it is about (`about`, set by the posting session), and an entry's links
  // back to the questions about it, each with its title and state, from the index.
  const entryLink = (r) => {
    const x = index.items.find((y) => y.id === r);
    return el('a', { href: `#/item/${r}`, class: 'aboutlink' }, el('b', {}, r), ' ',
      el('span', { html: inline(x ? x.title : '(not found)') }),
      x && x.kind === 'question' ? el('span', { class: 'badge' }, x.status) : null);
  };
  const aboutBox = (it) => (it.about || []).length ? el('div', { class: 'about-box' },
    el('div', { class: 'about-h' }, it.about.length > 1 ? 'About these entries' : 'About'), ...it.about.map(entryLink)) : null;
  const askedAbout = (id) => index.items.filter((x) => (x.about || []).includes(id)).map((x) => x.id);
  const askedBox = (id) => {
    const qs = askedAbout(id);
    return qs.length ? el('section', { class: 'about-box asked' },
      el('div', { class: 'about-h' }, qs.length > 1 ? 'Questions about this entry' : 'A question about this entry'), ...qs.map(entryLink)) : null;
  };

  // Long content: a contents list of its top-level sections, with open all / close all. Returns the sections.
  function contentsList(body) {
    const secs = [...body.querySelectorAll(':scope > details.section')];
    if (secs.length >= 3) {
      secs.forEach((d, k) => { if (!d.id) d.id = `s${k + 1}`; });
      const toggle = el('button', { class: 'link', onclick: () => {
        const open = !secs.every((d) => d.open);
        secs.forEach((d) => { d.open = open; });
        toggle.textContent = open ? 'Close all' : 'Open all';
      } }, secs.every((d) => d.open) ? 'Close all' : 'Open all');
      body.prepend(el('nav', { class: 'toc' },
        el('div', { class: 'row' }, el('b', {}, `Contents · ${secs.length} sections`), toggle),
        el('ol', {}, secs.map((d) => el('li', {}, el('a', { href: '#', onclick: (e) => {
          e.preventDefault();
          d.open = true;
          d.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }, html: d.querySelector('.stitle').innerHTML }))))));
    }
    return secs;
  }

  async function showItem(id) {
    const seq = drawSeq;
    const [it] = await Promise.all([getJSON(`items/${id}/item.json`), refreshIndex()]);
    if ((it.topics || []).length && !researchDoc) await loadResearch();
    if (seq !== drawSeq) return;           // a later route drew the page while this one waited: it would paint over it
    window.LoopRender.setMacros(it.macros);
    const st = store(id);
    const qs = questionsOf(it);
    const single = qs.length === 1 && qs[0].text === it.title;
    const ctx = {
      store: st,
      fileUrl: (name) => fileUrl(`items/${id}/${name}`),
      detailBox: ({ quiz, label }) => detailBox(id, { quiz }, label),
    };
    const { pos, total } = nextAfter(id);
    const row = index.items.find((x) => x.id === id) || {};
    // Sending, blocking or soon blocking; redrawn after a send and when the session responds (item.json's `responded`).
    const state = el('span', { class: 'hstate' });
    const paintState = () => {
      const sending = !!row.id && sendingIn({ ...row, responded: it.responded || row.responded });
      state.replaceChildren(sending ? el('span', { class: 'badge sending' }, `sending: waiting on ${it.from.name}`)
        : row.blocking_now ? el('span', { class: 'badge block' }, 'blocking')
          : it.blocking && !it.ai_review ? el('span', { class: 'badge soon' }, 'soon blocking: the agent needs it before ' + (it.holds_up || 'a later step')) : '');
    };
    const head = el('header', { class: 'item-head' },
      el('div', { class: 'navrow' }, el('a', { href: backOf(row).hash, class: 'back' }, `← ${backOf(row).label}`),
        el('span', { class: 'grow' }), pos ? el('span', { class: 'pos' }, `${pos} of ${total}`) : null,
        nextLink(id, 'Next')),
      aboutBox(it),
      topicsBox(it),
      el('div', { class: 'top' }, el('span', { class: 'id' }, it.id), el('span', { class: 'imp' }, it.importance),
        state,
        qs.length > 1 ? el('span', { class: 'badge' }, `${qs.length} questions`) : null,
        ...kindChips(it),
        underAiReview(it),
        row.stage ? el('span', { class: `badge stage ${row.stage}` }, row.stage === 'in-progress' ? 'in progress' : 'ready') : null,
        (it.versions || 1) > 1 ? el('span', { class: 'badge' }, `version ${it.versions}, updated ${age(it.updated)} ago`) : null,
        reopened(it),
        el('span', { class: 'badge' }, it.status), el('span', { class: 'grow' }),
        isOpen(row) && row.id ? laterButton(row) : null,
        el('span', { class: 'age' }, age(it.created))),
      el('h2', { html: inline(it.title) }),
      el('div', { class: 'from' }, roleDot(it.from.name), `From ${it.from.name}`, it.source === 'harvested' ? ' (found by the sweep)' : ''),
      aiReviewWhy(it),
      it.holds_up ? el('div', { class: 'holds' }, `Holds up: ${it.holds_up}`) : null,
      it.links && it.links.length ? el('div', { class: 'links' }, it.links.map((u) => el('a', { href: u, target: '_blank', rel: 'noopener' }, u.replace(/^https?:\/\//, '')))) : null);
    const body = el('div', { class: 'blocks' });
    window.LoopRender.blocks(body, it.blocks, ctx);
    if (it.kind === 'review' && !(it.blocks || []).length) {
      body.append(el('p', { class: 'empty no-content' }, hasPR(it)
        ? 'No content posted for this PR entry yet: review the PRs below, or ask for detail.' : 'No content posted.'));
    }
    const secs = contentsList(body);
    // Content entries: a comment box under each top-level section, kept in the item's store until Send review,
    // which sends them as the answer's `sections`. What he sent before shows above each box (drawAnswers).
    if (it.kind === 'review' && it.category === 'content') {
      const typed = st.get('sections') || {};
      secs.forEach((d) => {
        const title = d.querySelector('summary .stitle').textContent.trim();
        const t = el('textarea', { class: 'section-note', rows: 2, autocomplete: 'off', 'data-section': title,
          placeholder: `Your comment on "${title}" (optional)` });
        t.value = typed[title] || '';
        t.addEventListener('input', () => st.set('sections', { ...(st.get('sections') || {}), [title]: t.value }));
        d.querySelector('.sbody').append(el('div', { class: 'section-given', 'data-section': title }), t);
      });
    }

    // One card per question: its content, options, answer box, detail box and detail thread.
    const picks = st.get('picks') || {};
    const notes = st.get('notes') || {};
    const threads = [];
    const cards = qs.map((q, i) => {
      const thread = el('div', { class: 'qthread' });
      threads.push(thread);
      const opts = el('div', { class: 'choices' }, (q.options || []).map((o) => {
        const b = el('button', { class: 'choice-btn' + (picks[i] === o.label ? ' on' : ''), onclick: () => {
          picks[i] = picks[i] === o.label ? null : o.label;
          st.set('picks', picks);
          [...opts.children].forEach((c) => c.classList.toggle('on', c === b && !!picks[i]));
        } }, el('b', {}, o.label), o.detail ? el('span', {}, o.detail) : null);
        return b;
      }));
      const note = el('textarea', { rows: 2, class: 'qnote', placeholder: (q.options || []).length ? 'Add to your choice, or answer in your own words' : 'Your answer' });
      note.value = notes[i] || '';
      note.addEventListener('input', () => { notes[i] = note.value; st.set('notes', notes); });
      const qb = el('div', { class: 'qblocks' });
      window.LoopRender.blocks(qb, q.blocks || [], ctx);
      return el('section', { class: 'question' },
        single ? null : el('h3', { class: 'qtitle', html: `<span class="qn">${i + 1}</span> ` + inline(q.text) }),
        qb, isPermission(it) ? null : opts, note, thread,
        detailBox(id, { question: i, open: qs.length === 1 }, qs.length === 1 ? 'More detail before you answer?' : 'More detail on this question'));
    });
    const thread = el('section', { class: 'thread' });
    const answerPanel = el('section', { class: 'answer' });
    const bundlePanel = it.bundle ? el('section', { class: 'bundle' }) : null;
    const redraw = async () => {
      await drawThread(thread, it, ctx, (x) => x.question == null);
      for (let i = 0; i < threads.length; i++) await drawThread(threads[i], it, ctx, (x) => x.question === i);
      const counted = await drawAnswers(answerPanel, it, qs, picks, notes, st, body);
      if (bundlePanel) drawBundle(bundlePanel, it, st, await bundleGiven(it), body, counted);
      paintState();
    };
    await redraw();
    const generalBox = !['open'].includes(it.status) ? revisitBox(id)
      : qs.length ? null : detailBox(id, {}, 'More detail before you review?');
    const perm = isPermission(it) ? permissionBar(it, async () => { if (refreshItem) await refreshItem(); }) : null;
    // Content first; the PR rows to approve sit at the bottom, just above the overall verdict.
    // The same way back (and Next) at the bottom, so a long page needs no scroll back up.
    const foot = el('div', { class: 'navrow footnav' }, el('a', { href: backOf(row).hash, class: 'back' }, `← ${backOf(row).label}`),
      el('span', { class: 'grow' }), nextLink(id, 'Next'));
    main().replaceChildren(head, body, ...(perm ? [cards[0], perm, ...cards.slice(1)] : cards), thread, generalBox || '',
      ...(bundlePanel ? [bundlePanel] : []), askedBox(id) || '', answerPanel, foot);
    requestAnimationFrame(() => window.LoopRender.fitWide(main()));
    let sig = JSON.stringify([it.details, it.forwarded, it.auto_verdicts, it.carried]) + [...tree.paths].filter((p) => p.includes(`/${id}/`)).join();
    const check = async (force) => {
      if (!force) await loadTree();
      const fresh = await getJSON(`items/${id}/item.json`);
      const s = JSON.stringify([fresh.details, fresh.forwarded, fresh.auto_verdicts, fresh.carried]) + [...tree.paths].filter((p) => p.includes(`/${id}/`)).join();
      if (force || s !== sig) {
        sig = s;
        Object.assign(it, fresh);
        await redraw();
      }
      schedule();
    };
    // Every 5 s while a detail request waits for its reply, otherwise every 20 s.
    const schedule = () => {
      const waiting = filesIn(`requests/${id}`).some((r) => !(it.details || []).some((d) => d.request === r));
      setPoll(() => check(false), waiting ? 5_000 : 20_000);
    };
    refreshItem = () => check(true);
    schedule();
    // Next opens at once: its item.json is fetched now, cached by its blob sha.
    const after = nextAfter(id).next;
    if (after) getJSON(`items/${after.id}/item.json`).catch(() => {});
  }

  // Detail requests (from the reader) and the detail added for each, in time order. keep(x) picks which
  // requests and details belong in this box (by question).
  async function drawThread(box, it, ctx, keep) {
    const reqs = filesIn(`requests/${it.id}`);
    const details = (it.details || []).filter((d) => keep({ question: d.question ?? (d.asked || {}).question ?? null }));
    const byReq = new Map(details.map((d) => [d.request, d]));
    const parts = [];
    for (const name of reqs) {
      const r = await getJSON(`requests/${it.id}/${name}`).catch(() => null);
      if (!r || !keep({ question: r.question ?? null })) continue;
      const d = byReq.get(name);
      byReq.delete(name);
      const ask = el('div', { class: 'ask' },
        el('div', { class: 'who' }, 'You asked', r.quiz != null ? ` (quiz question ${r.quiz + 1})` : '', ` · ${age(r.at)} ago`),
        r.text ? el('div', { html: inline(r.text) }) : null,
        el('div', { class: 'thumbs' }, (r.images || []).map((n) => attachment(`requests/${it.id}`, n))));
      const reply = el('div', { class: 'reply' });
      if (d) {
        reply.append(el('div', { class: 'who' }, `Detail added · ${age(d.at)} ago`));
        window.LoopRender.blocks(reply, d.blocks, ctx);
      } else {
        const fwd = (it.forwarded || []).includes(name);
        reply.append(el('div', { class: 'who pending' }, fwd
          ? `LOOP passed this to ${it.from.name}; waiting for the reply… (checking every 5 s)`
          : 'Sent; waiting for LOOP to pick it up… (checking every 5 s)'));
      }
      parts.push(el('div', { class: 'exchange' }, ask, reply));
    }
    for (const d of byReq.values()) {          // detail added without a request
      const reply = el('div', { class: 'reply' }, el('div', { class: 'who' }, `Detail added · ${age(d.at)} ago`));
      window.LoopRender.blocks(reply, d.blocks, ctx);
      parts.push(el('div', { class: 'exchange' }, reply));
    }
    box.replaceChildren(...parts);
  }

  function detailBox(id, where, label) {
    const draft = `item.${id}.detail.${where.quiz != null ? `quiz${where.quiz}` : where.question != null ? `q${where.question}` : 'item'}`;
    return el('details', { class: 'detail', open: (where.open ?? where.quiz == null) || draftGet(draft) ? true : null },
      el('summary', {}, label),
      composer({
        placeholder: 'What do you want to know before answering? Enter sends; Shift+Enter for a new line. Paste or attach images and files.',
        enterSends: true,
        draft,
        sendLabel: 'Ask',
        onSend: async (text, imgs) => {
          await send('requests', id, { kind: 'detail', quiz: where.quiz ?? null, question: where.question ?? null, text }, imgs);
          await redraw();
        },
      }));
  }

  // ------------------------------------------------------------ PR-review bundles: a verdict per PR

  const prKey = (p) => `${p.repo}#${p.pr}`;
  // Each bundled PR's verdict: the latest over the answers sent, else the automatic one the ledger recorded once a
  // review agent passed the row (auto: the agent), while the row keeps the head it passed.
  // {key: {verdict, text, at, auto}}.
  async function bundleGiven(it) {
    const out = {};
    for (const r of it.auto_verdicts || []) {
      const p = (it.bundle.prs || []).find((x) => prKey(x) === prKey(r));
      if (p && p.head && (r.head.startsWith(p.head) || p.head.startsWith(r.head))) {
        out[prKey(r)] = { verdict: r.verdict, text: r.text || '', at: r.at, auto: r.by };
      }
    }
    for (const name of filesIn(`answers/${it.id}`)) {
      const a = await getJSON(`answers/${it.id}/${name}`).catch(() => null);
      for (const r of (a && a.prs) || []) if (r.verdict) out[prKey(r)] = { verdict: r.verdict, text: r.text || '', at: a.at };
    }
    return out;
  }

  // Why your approval of a row still holds at a later commit (`loop carry-approval`), for each commit it was kept at.
  const KEPT = { merge: 'it only merges the base branch or approved PRs', fix: 'a small fix a reviewer asked for' };
  const keptApprovals = (it, p, g) => (it.carried || [])
    .filter((c) => g && !g.auto && g.verdict === 'approve' && prKey(c) === prKey(p) && c.approved_at === g.at)
    .map((c) => el('div', { class: 'bkept' }, `Your approval was kept at the new commit ${c.head.slice(0, 8)}: ${KEPT[c.kind]}, passed by ${c.reviewer} — ${c.text} · ${age(c.at)} ago`));

  // The rows of a bundle, below its content: each PR's class, why, the verdict sent, Approve / Changes with a note,
  // and a link down to the section that reviews it. Verdicts chosen and not yet sent are kept in the item's
  // store ('prs') until "Send review" sends them. after() updates the answer panel's count.
  function drawBundle(box, it, st, given, body, after) {
    const pend = st.get('prs') || {};
    const save = () => { st.set('prs', pend); after(); };
    const prs = it.bundle.prs || [];
    const lows = prs.filter((p) => p.class === 'low' && !given[prKey(p)]);
    const rows = prs.map((p) => {
      const k = prKey(p), g = given[k], cur = pend[k] || {};
      const note = el('textarea', { rows: 1, class: 'qnote', placeholder: 'Note (what to change)' });
      note.value = cur.text || '';
      note.addEventListener('input', () => { pend[k] = { ...(pend[k] || {}), text: note.value }; st.set('prs', pend); });
      const btn = (v, label) => el('button', { class: `choice-btn v-${v}` + (cur.verdict === v ? ' on' : '') + (g && !g.auto && g.verdict === v ? ' sent' : ''), onclick: () => {
        pend[k] = { ...(pend[k] || {}), verdict: (pend[k] || {}).verdict === v ? null : v };
        save();
        drawBundle(box, it, st, given, body, after);
      } }, el('b', {}, label));
      const sec = p.review_section ? body.querySelector(`details.section[id="${CSS.escape(p.review_section)}"]`) : null;
      return el('div', { class: `bpr cls-${p.class}`, 'data-pr': k },
        el('div', { class: 'brow' }, el('span', { class: `badge cls ${p.class}` }, p.class),
          el('a', { href: p.url, target: '_blank', rel: 'noopener' }, el('b', {}, `${p.repo} #${p.pr}`)),
          el('span', { class: 'grow' }),
          sec ? el('a', { href: '#', class: 'bsec', onclick: (e) => {
            e.preventDefault();
            sec.open = true;
            sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
          } }, 'Review ↑') : null),
        el('div', { class: 'bwhy', html: inline(p.why || '') }),
        g ? el('div', { class: `bgiven ${g.verdict}` }, g.auto ? `Auto-approved by ${g.auto}` : `You sent: ${g.verdict === 'approve' ? 'approve' : 'changes'}`,
          g.text ? ` — ${g.text}` : '', g.at ? ` · ${age(g.at)} ago` : '') : null,
        keptApprovals(it, p, g),
        el('div', { class: 'choices bverdict' }, btn('approve', 'Approve'), btn('changes', 'Changes')),
        note);
    });
    const autos = prs.filter((p) => (given[prKey(p)] || {}).auto).length;
    const done = prs.filter((p) => given[prKey(p)]).length - autos;
    box.replaceChildren(
      el('div', { class: 'brow' }, el('h3', {}, `Bundle ${it.bundle.title || it.bundle.id}`),
        el('span', { class: 'n' }, ` ${done} of ${prs.length} with your verdict${autos ? `, ${autos} auto-approved` : ''}`), el('span', { class: 'grow' }),
        lows.length ? el('button', { class: 'ghost bapprove-low', onclick: () => {
          lows.forEach((p) => { pend[prKey(p)] = { ...(pend[prKey(p)] || {}), verdict: 'approve' }; });
          save();
          drawBundle(box, it, st, given, body, after);
        } }, `Approve all low (${lows.length})`) : null),
      ...rows);
    after();
  }

  // Returns a function that updates the line over the send button (a bundle's count of verdicts chosen).
  // body: the entry's rendered blocks, where each section shows the comments sent on it.
  async function drawAnswers(box, it, qs, picks, notes, st, body) {
    const prev = filesIn(`answers/${it.id}`);
    const shown = [];
    const answers = [];
    for (const name of prev) {
      const a = await getJSON(`answers/${it.id}/${name}`).catch(() => null);
      if (!a) continue;
      answers.push(a);
      const rows = (a.answers || []).filter((x) => x.choice || x.text).map((x) => el('div', { class: 'choice' },
        qs.length > 1 ? `${x.question + 1}. ` : '', x.choice || '', x.choice && x.text ? ' — ' : '', x.text || ''));
      shown.push(el('div', { class: 'given' }, el('div', { class: 'who' }, `Your answer · ${age(a.at)} ago`),
        ...rows, ...(a.sections || []).map((x) => el('div', { class: 'choice' }, el('b', {}, `${x.section}: `), x.text)),
        ...(a.prs || []).map((r) => el('div', { class: 'choice' }, `${r.repo} #${r.pr}: ${r.verdict}`, r.text ? ` — ${r.text}` : '')),
        // A one-question answer keeps its pick in a.choice too (for loop): show it once.
        a.choice && !(a.answers || []).some((x) => x.choice === a.choice)
          ? el('div', { class: 'choice' }, a.choice, a.people ? `: ${a.people.join(', ')}` : '') : null,
        a.text ? el('div', { html: inline(a.text) }) : null,
        el('div', { class: 'thumbs' }, (a.images || []).map((n) => attachment(`answers/${it.id}`, n)))));
    }
    if (it.collab) shown.unshift(collabBox(it));
    // Each section's thread above its comment box; the General thread above the comment box at the bottom.
    const givens = [...body.querySelectorAll('.section-given')];
    const threads = sectionThreads(it, answers, givens.map((g) => g.dataset.section));
    const ago = (at) => `${age(at)} ago`;
    givens.forEach((g) => g.replaceChildren(...window.LoopRender.thread(threads[g.dataset.section], ago)));
    const general = it.collab && threads[''] ? el('div', { class: 'section-given general-thread' },
      el('h4', {}, 'General'), ...window.LoopRender.thread(threads[''], ago)) : null;
    const sectionRows = () => Object.entries(st.get('sections') || {})
      .map(([section, text]) => ({ section, text: (text || '').trim() })).filter((x) => x.text);
    const done = el('div', { class: 'status' });
    let counted = () => {};
    let reviewChoice = null;
    let extra = null;
    const quietWarn = el('div', { class: 'status warn quiet-warn', hidden: true },
      'The text in the comment box will be sent, and the agent messaged. Clear it to send nothing.');
    let quietCheck = () => {};
    if (it.bundle) {
      const pend = () => Object.entries(st.get('prs') || {}).filter(([, v]) => v && v.verdict);
      counted = () => {
        const n = pend().length;
        done.textContent = n ? `${n} verdict${n > 1 ? 's' : ''} chosen above, sent with your review.` : 'Choose Approve or Changes for each PR above.';
      };
      counted();
      extra = { el: done, value: () => pend().length > 0, ready: () => true };
    } else if (it.kind === 'review') {
      // The choice is kept in the item's store, so a redraw (a poll, a new version) never drops it before Send.
      // The choices are quickmenu.js reviewChoices, shared with the list's quick-answer menu.
      const { choices, more } = LoopQuickMenu.reviewChoices(it);
      const all = [...choices, ...more];
      const labelOf = (v) => (all.find((c) => c.value === v) || { label: v }).label;
      reviewChoice = all.some((c) => c.value === st.get('choice')) ? st.get('choice') : null;
      const btns = [];
      const btn = ({ value, label, detail }) => {
        const b = el('button', { class: 'choice-btn' + (reviewChoice === value ? ' on' : ''), 'data-choice': value, onclick: () => {
          reviewChoice = reviewChoice === value ? null : value;
          st.set('choice', reviewChoice);
          btns.forEach((c) => c.classList.toggle('on', c === b && !!reviewChoice));
          compStatus.textContent = reviewChoice ? `Press Send review to record "${labelOf(reviewChoice)}".` : '';
          quietCheck();
        } }, el('b', {}, label || value), detail ? el('span', {}, detail) : null);
        btns.push(b);
        return b;
      };
      const opts = el('div', { class: 'choices' }, choices.map(btn));
      const moreBox = more.length ? el('details', { class: 'collab-more', open: more.some((c) => c.value === reviewChoice) ? true : null },
        el('summary', {}, 'More'), el('div', { class: 'choices' }, more.map(btn))) : null;
      extra = { el: moreBox ? el('div', {}, opts, moreBox) : opts, value: () => reviewChoice || sectionRows().length > 0, ready: () => true };
    } else {
      const count = () => qs.filter((q, i) => picks[i] || (notes[i] || '').trim()).length;
      extra = { el: done, value: () => count() > 0, ready: () => true };
      done.textContent = qs.length > 1 ? 'Answer each question above, then send them together.' : '';
    }
    const sent = el('div', { class: 'after' });
    if (justSent === it.id) {
      sent.append(el('span', {}, 'Sent. '), nextLink(it.id, 'Next item') || backLink(it.id));
      const asked = askedAbout(it.id);
      if (asked.length) sent.append(el('div', { class: 'asked-after' }, 'Questions about this: ', ...asked.map(entryLink)));
    }
    const comp = composer({
      placeholder: it.kind === 'review' ? 'Comments for the agent (optional). Images and files (e.g. a PDF) welcome.'
        : qs.length > 1 ? 'Anything for all the questions (optional). Images and files (e.g. a PDF) welcome.' : 'Anything else (optional). Images and files (e.g. a PDF) welcome.',
      enterSends: false,
      draft: `item.${it.id}.answer`,
      sendLabel: it.kind === 'review' ? 'Send review' : prev.length ? 'Send follow-up' : qs.length > 1 ? 'Send answers' : 'Send answer',
      extra,
      empty: it.kind === 'review' ? 'Nothing sent: choose an option above or type a comment, then press Send review.'
        : 'Nothing sent: choose an option or type an answer first.',
      onSend: async (text, imgs) => {
        const body = { kind: 'answer', text };
        if (it.bundle) {
          const pend = st.get('prs') || {};
          body.prs = (it.bundle.prs || []).filter((p) => pend[prKey(p)] && pend[prKey(p)].verdict)
            .map((p) => ({ repo: p.repo, pr: p.pr, verdict: pend[prKey(p)].verdict, text: (pend[prKey(p)].text || '').trim() }));
        } else if (it.kind === 'review') {
          body.choice = reviewChoice;
          if (sectionRows().length) body.sections = sectionRows();
        } else {
          // Only the questions answered get a row; text typed only in the general box answers a one-question item.
          const rows = qs.map((q, i) => ({ question: i, asked: q.text, choice: picks[i] || null, text: (notes[i] || '').trim() }))
            .filter((r) => r.choice || r.text);
          if (!rows.length && qs.length === 1 && (text || '').trim()) rows.push({ question: 0, asked: qs[0].text, choice: null, text: text.trim() });
          if (rows.length) body.answers = rows;
          if (qs.length === 1) body.choice = picks[0] || null;
        }
        const kept = { prs: st.get('prs'), choice: st.get('choice'), sections: st.get('sections'), notes: { ...notes }, picks: { ...picks } };
        sendAtOnce('answers', it.id, body, imgs, () => {
          const s2 = store(it.id);
          Object.entries(kept).forEach(([k, v]) => s2.set(k, v));
          if (text) draftSet(`item.${it.id}.answer`, text);
          const att = attachedTo(`item.${it.id}.answer`);
          att.list = [...imgs, ...att.list];
          if (justSent === it.id) justSent = null;
        });
        if (it.bundle) st.set('prs', {});
        else if (it.kind === 'review') {
          st.set('choice', null);
          st.set('sections', {});
          document.querySelectorAll('#main .section-note').forEach((n) => { n.value = ''; });
        } else {          // sent: the questions' drafts (notes and picks) start empty again
          qs.forEach((q, i) => { delete notes[i]; delete picks[i]; });
          st.set('notes', notes);
          st.set('picks', picks);
          document.querySelectorAll('#main .question .qnote').forEach((n) => { n.value = ''; });
          document.querySelectorAll('#main .question .choice-btn.on').forEach((b) => b.classList.remove('on'));
        }
        justSent = it.id;
        await redraw();
      },
    });
    // "Understood (no send)" with text in the comment box: say that the text will still go to the agent.
    const commentBox = comp.querySelector('textarea');
    quietCheck = () => { quietWarn.hidden = !(reviewChoice === QUIET && commentBox.value.trim()); };
    commentBox.addEventListener('input', quietCheck);
    commentBox.addEventListener('change', quietCheck);
    quietCheck();                                  // a choice and a draft both restored from before a redraw
    const compStatus = comp.querySelector('.status');   // the composer's own line, before the warning joins it
    compStatus.before(quietWarn);
    box.replaceChildren(el('h3', {}, it.kind === 'review' ? 'Your review' : qs.length > 1 ? 'Send your answers' : 'Your answer'), ...shown, ...(general ? [general] : []), comp, sent);
    return counted;
  }

  // ------------------------------------------------------------ Status: usage and each agent's state

  function bar(pct) {
    const level = pct >= 90 ? 'hi' : pct >= 70 ? 'mid' : 'lo';
    return el('div', { class: 'ubar' }, el('div', { class: `ufill ${level}`, style: `width:${Math.min(100, pct)}%` }));
  }

  // Agent classes (Finbar, Q-0448; state/agents.json from the ledger): each session's class, the one session (or
  // Finbar) that orders its queue, an implementer's repo, and what to send it, so managers know whom to send work.
  // Edit saves agent_requests/<stamp>.json; the ledger applies it within two minutes, and until then the row shows the
  // edit marked "sent" (kept on this device). A row LOOP guessed for a new session is marked and links its question.
  const AGENT_KEY = 'loop.agent.sent';
  const agentSent = new Map(Object.entries((() => { try { return JSON.parse(localStorage.getItem(AGENT_KEY) || '{}'); } catch (e) { return {}; } })()));
  function agentsCard(t) {
    if (!t || !(t.agents || []).length) return '';
    for (const [n, x] of [...agentSent]) {
      const r = t.agents.find((a) => a.name === n);
      if (r && r.set_at && Date.parse(r.set_at) >= Date.parse(x.at)) agentSent.delete(n);
    }
    safeSet(AGENT_KEY, JSON.stringify(Object.fromEntries(agentSent)));
    const rows = t.agents.map((r) => (agentSent.has(r.name) ? { ...r, ...agentSent.get(r.name), sent: true } : r));
    const classes = Object.keys(t.classes || {});
    const groups = classes.map((c) => [c, rows.filter((r) => r.class === c)]);
    const other = rows.filter((r) => !classes.includes(r.class));
    if (other.length) groups.push(['Other', other]);
    const row = (r) => el('div', { class: 'agrow', 'data-agent': r.name },
      el('div', { class: 'arow' }, roleDot(r.name), el('b', {}, r.name),
        r.guessed ? el('a', { class: 'badge guess', href: r.question ? `#/item/${r.question}` : null, title: 'LOOP\'s guess until Finbar answers' }, `guessed${r.question ? ' · ' + r.question : ''}`) : null,
        r.sent ? el('span', { class: 'who' }, ' sent: the ledger applies it within two minutes') : null,
        el('span', { class: 'grow' }), el('span', { class: 'who' }, `owner `, el('b', {}, r.owner || '?'))),
      r.repo ? el('div', { class: 'who' }, 'repo ', el('code', {}, r.repo)) : null,
      r.send_it ? el('div', { class: 'asend' }, el('span', { class: 'who' }, 'Send it: '), r.send_it) : null,
      agentEdit(r, classes));
    return el('section', { class: 'status-card agents' },
      el('h3', {}, 'Agent classes ', el('span', { class: 'n' }, String(rows.length))),
      el('div', { class: 'who' }, 'The owner orders an agent\'s queue when several sessions want it; anyone can still send it work. Managers read this before sending an implementer a job.'),
      groups.filter(([, g]) => g.length).map(([c, g]) => el('details', { class: 'aclass', 'data-class': c, open: true },
        el('summary', {}, el('b', {}, c), ` (${g.length}) `, el('span', { class: 'who' }, (t.classes || {})[c] || '')),
        g.map(row))));
  }

  function agentEdit(r, classes) {
    const cls = el('select', { name: 'class' }, classes.map((c) => el('option', { value: c, selected: c === r.class ? true : null }, c)));
    const field = (name, value, ph) => el('input', { name, value: value || '', placeholder: ph });
    const owner = field('owner', r.owner, 'Finbar, LOOP or a session'), repo = field('repo', r.repo, 'repo (implementers)');
    const send = field('send_it', r.send_it, 'what to send it, one line');
    const msg = el('span', { class: 'who' });
    const save = el('button', {
      onclick: async () => {
        save.disabled = true;
        msg.textContent = 'Sending…';
        const at = new Date().toISOString();
        const edit = { class: cls.value, owner: owner.value.trim(), send_it: send.value.trim(), repo: repo.value.trim() };
        const ok = await put(`agent_requests/${stamp()}.json`,
          new TextEncoder().encode(JSON.stringify({ name: r.name, ...edit, at }, null, 1)), `agent ${r.name}`);
        if (!ok) { msg.textContent = 'Not sent: GitHub refused the write. Try again.'; save.disabled = false; return; }
        agentSent.set(r.name, { ...edit, at });
        safeSet(AGENT_KEY, JSON.stringify(Object.fromEntries(agentSent)));
        if (location.hash.startsWith('#/status')) await showStatus();
      },
    }, 'Save');
    return el('details', { class: 'aedit' }, el('summary', {}, 'Edit'),
      el('div', { class: 'aform' }, el('label', {}, 'Class ', cls), el('label', {}, 'Owner ', owner),
        el('label', {}, 'Send it ', send), el('label', {}, 'Repo ', repo), el('div', {}, save, ' ', msg)));
  }

  // PR-review bundles: per triage class, how often the reviewer's predicted verdict matched yours (your first
  // verdict on each PR), from the shadow log's summary (state/pr_triage.json, written by `loop`).
  function triageCard(t) {
    const cls = Object.entries((t && t.classes) || {});
    if (!cls.length) return '';
    const pct = (x) => (x == null ? '–' : `${Math.round(x * 100)}%`);
    return el('section', { class: 'status-card triage' }, el('h3', {}, 'Triage accuracy'),
      el('div', { class: 'tablewrap' }, el('table', { class: 'ttable' },
        el('thead', {}, el('tr', {}, ['Class', 'PRs', 'Answered', 'Changes asked', 'Prediction right'].map((h) => el('th', {}, h)))),
        el('tbody', {}, cls.map(([name, c]) => el('tr', { 'data-class': name },
          el('td', {}, el('span', { class: `badge cls ${name}` }, name)), el('td', {}, String(c.reviews)),
          el('td', {}, String(c.answered)), el('td', {}, String(c.change_requests)),
          el('td', {}, `${pct(c.agreement)}${c.answered ? ` (${c.agreed}/${c.answered})` : ''}`)))))),
      el('div', { class: 'who' }, 'The reviewer predicts each bundled PR\'s verdict before you answer; nothing is accepted for you.'));
  }

  // "Message <agent>": typed into its session by the loop. Used on Status and in the Tree tab (an anthome's info).
  // Its draft is keyed by the agent's name, so one half-written message shows in both places.
  function messageBox(r, open) {
    return el('details', { class: 'detail amsg', 'data-agent': r.name, open: open || draftGet(`agent.${r.name}.message`) ? true : null },
      el('summary', {}, `Message ${r.name}`),
      composer({
        placeholder: 'Guide this agent. It is typed into its session within seconds (or restarts it). Images and files (e.g. a PDF) welcome.',
        enterSends: false,
        sendLabel: 'Send',
        urgent: true,
        draft: `agent.${r.name}.message`,
        onSend: async (text, imgs, o) => { await send('messages', r.job, { kind: 'message', to: r.name, text, ...(o.urgent ? { urgent: true } : {}) }, imgs); },
      }));
  }

  async function showStatus() {
    await useTree();
    const [st, plog, triage, , agents] = await Promise.all([getJSON('state/status.json'),
      tree.paths.has('state/permissions.json') ? getJSON('state/permissions.json').catch(() => null) : null,
      tree.paths.has('state/pr_triage.json') ? getJSON('state/pr_triage.json').catch(() => null) : null,
      index.items.length ? null : refreshIndex(),
      tree.paths.has('state/agents.json') ? getJSON('state/agents.json').catch(() => null) : null]);
    lastStatus = st;
    const titles = new Map(index.items.map((x) => [x.id, x.title]));
    const u = st.usage || {};
    const usage = el('section', { class: 'status-card' }, el('h3', {}, 'Claude usage'),
      ...(u.limits || []).map((l) => el('div', { class: 'ulimit' },
        el('div', { class: 'urow' }, el('b', {}, l.name), el('span', { class: 'grow' }), el('span', {}, `${l.pct}%`)),
        bar(l.pct), el('div', { class: 'who' }, `resets ${l.resets}`))),
      (u.tips || []).length ? el('details', { class: 'utips' }, el('summary', {}, 'What uses it'),
        el('ul', {}, u.tips.map((t) => el('li', {}, el('b', {}, `${t.pct}% `), t.text, el('span', { class: 'who' }, ` · ${t.period}`))))) : null,
      el('div', { class: 'who' }, `measured ${u.at ? age(u.at) + ' ago' : 'never'}`));
    const groups = { blocked: [], working: [], stalled: [] };
    (st.agents || []).forEach((r) => (groups[r.state] || groups.stalled).push(r));
    Object.values(groups).forEach((g) => g.sort((a, b) => H.roleRank(a) - H.roleRank(b)));   // LOOP, IMPLEMENT, high, med, low
    const label = { blocked: 'Blocked', working: 'Working', stalled: 'Stalled' };
    const sections = Object.keys(groups).map((k) => el('section', { class: 'status-card' },
      el('h3', {}, `${label[k]} `, el('span', { class: 'n' }, String(groups[k].length))),
      groups[k].length ? groups[k].map((r) => el('div', { class: `agent ${r.state}` },
        el('div', { class: 'arow' },
          el('span', { class: `dot ${r.running ? 'on' : 'off'}`, title: r.running ? 'running' : 'not running' }),
          roleDot(r.name), el('b', {}, r.name), r.loop ? el('span', { class: 'badge' }, 'LOOP') : null,
          (r.idle_with_work || []).length ? el('span', { class: 'badge idle', title: `idle with work: ${r.idle_with_work.join(', ')}` }, '! idle with work') : null,
          el('span', { class: 'grow' }),
          r.context_tokens ? el('span', { class: 'who' }, `${Math.round(r.context_tokens / 1000)}k ctx`) : null,
          r.model ? el('span', { class: 'who' }, ` · ${r.model}`) : null),
        r.loop ? null : priorityBox(r),
        r.items && r.items.length ? el('div', { class: 'alinks' }, r.state === 'blocked' ? 'Waiting on: ' : 'Will need (soon blocking): ', r.items.map((id) =>
          el('a', { href: `#/item/${id}`, class: 'alink' }, el('b', {}, id), titles.has(id) ? ` ${titles.get(id).slice(0, 70)}` : ''))) : null,
        r.why && !(r.items && r.items.length) ? el('div', { class: 'awhy' }, r.why) : null,
        r.permission ? el('a', { href: '#/permission', class: 'alink permlink' }, 'Approve or deny it in Permission →') : null,
        r.working_on ? el('div', { class: 'adetail' }, el('span', { class: 'who' }, r.state === 'working' ? 'Working on: ' : 'Last: '), r.working_on) : null,
        el('div', { class: 'who' }, r.running ? '' : 'not running · ', r.updated ? `last active ${age(r.updated)} ago` : ''),
        (r.recent || []).length ? el('details', { class: 'arecent' }, el('summary', {}, `Its entries (${r.recent.length})`),
          el('div', { class: 'alinks' }, r.recent.map((x) => el('a', { href: `#/item/${x.id}`, class: 'alink' + (x.blocking_now ? ' blocking' : '') },
            el('b', {}, x.id), ` ${x.title.slice(0, 70)} `,
            el('span', { class: 'who' }, `${{ question: 'question', content: 'review', pr: 'review' }[x.tab] || x.tab}${['answered', 'closed'].includes(x.status) ? ' · ' + x.status : ''}`))))) : null,
        messageBox(r)))
        : el('p', { class: 'empty' }, 'None.')));
    await loadMine().catch(() => {});
    main().replaceChildren(deadlinesCard(), usage, ...sections, agentsCard(agents), permissionsCard(plog), triageCard(triage),
      el('p', { class: 'foot' }, `Updated ${new Date(st.generated).toLocaleString()} · refreshed every 2 min by the loop`));
    setPoll(async () => { await loadTree(); if (location.hash.startsWith('#/status') && !document.querySelector('.aedit[open]')) await showStatus(); }, 60_000);
  }

  // A session's priority: high, med or low; a tap sends it (see usePriorities).
  function priorityBox(r) {
    const sent = prioSent.has(r.name);
    const cur = H.priorityOf(r);
    const msg = el('span', { class: 'who' }, sent ? 'sent: the ledger applies it within two minutes' : '');
    const btns = el('span', { class: 'switch prio' }, ['high', 'med', 'low'].map((p) => el('button', {
      class: p === cur ? 'on' : '', 'data-p': p,
      onclick: async () => {
        if (p === cur && !sent) return;
        [...btns.children].forEach((b) => { b.disabled = true; });
        msg.textContent = 'Sending…';
        const at = new Date().toISOString();
        const ok = await put(`priority_requests/${stamp()}.json`,
          new TextEncoder().encode(JSON.stringify({ session: r.name, priority: p, at }, null, 1)), `priority ${r.name} ${p}`);
        if (!ok) {
          msg.textContent = 'Not sent: GitHub refused the write. Try again.';
          [...btns.children].forEach((b) => { b.disabled = false; });
          return;
        }
        prioSent.set(r.name, { priority: p, at });
        usePriorities();
        if (location.hash.startsWith('#/status')) await showStatus();
      },
    }, p)));
    return el('div', { class: 'aprio', 'data-agent': r.name }, el('span', { class: 'who' }, 'Priority '), btns, ' ', msg);
  }

  // Permission: every session waiting on an approval. Hook prompts are `permission` items (Approve/Deny typed into
  // the dialog); a usage-guard denial (status row permission.kind 'guard') is approved by sending the session
  // "approve", which the guard counts as the approval, and the session retries the call; other dialogs are
  // answered in the session.
  function guardCard(r) {
    const p = r.permission;
    const msg = el('div', { class: 'status' });
    const pick = (text, done) => async () => {
      [...btns.children].forEach((b) => { b.disabled = true; });
      msg.textContent = 'Sending…';
      try {
        await send('messages', r.job, { kind: 'message', to: r.name, text, urgent: true }, []);
        msg.textContent = `${done}: sent to ${r.name}, typed into its session within seconds.`;
      } catch (e) {
        msg.textContent = `Not sent: ${e.message || e}`;
        [...btns.children].forEach((b) => { b.disabled = false; });
      }
    };
    const btns = el('div', { class: 'permbtns' },
      el('button', { class: 'perm-yes', onclick: pick('approve', 'Approved') }, 'Approve'),
      el('button', { class: 'perm-no', onclick: pick(`deny: do not run that ${p.tool} call; go on without it, or ask in LOOP.`, 'Denied') }, 'Deny'));
    return el('section', { class: 'status-card permwait', 'data-agent': r.name },
      el('div', { class: 'arow' }, el('span', { class: 'badge perm' }, 'usage guard'), roleDot(r.name), el('b', {}, r.name),
        el('span', { class: 'who' }, ` · ${p.tool}`), el('span', { class: 'grow' }), el('span', { class: 'who' }, p.since ? `waiting ${age(p.since)}` : '')),
      el('code', { class: 'ptarget' }, p.target.length > 600 ? p.target.slice(0, 600) + '…' : p.target),
      el('div', { class: 'awhy' }, p.why), btns, msg);
  }

  // Who waits on an approval: hook prompts (open `permission` items), usage-guard denials, and other dialogs.
  async function permissionWaiting() {
    const st = await getJSON('state/status.json');
    const asks = await Promise.all(index.items.filter((x) => isPermission(x) && x.status === 'open')
      .map((x) => getJSON(`items/${x.id}/item.json`).catch(() => null)));
    const items = asks.filter(Boolean);
    const rows = (st.agents || []).filter((r) => r.permission);
    const asked = (r) => items.some((it) => it.from.job === r.job || it.from.name === r.name);
    const dialogs = rows.filter((r) => r.permission.kind === 'dialog' && !asked(r));
    const guards = rows.filter((r) => r.permission.kind === 'guard');
    return { st, items, guards, dialogs, n: items.length + guards.length + dialogs.length };
  }

  // ------------------------------------------------------------ Research tab
  // One page per topic, holding the research done on it (research/<topic>/page.json, written with `loop research`), to
  // read at any time. state/research.json lists them, with the entries posted on the topic and not yet merged in.
  let researchDoc = null;
  async function loadResearch() {
    if (!tree.paths.has('state/research.json')) { researchDoc = null; return; }
    researchDoc = await getJSON('state/research.json').catch(() => researchDoc);
  }
  const researchPages = () => (researchDoc && researchDoc.pages) || [];
  function researchTab(tab) {
    if (!researchPages().length && tab !== 'research') return null;
    return el('a', { href: '#/research', class: 'tresearch' + (tab === 'research' ? ' on' : '') }, 'Research',
      el('span', { class: 'n' }, String(researchPages().length)));
  }
  // An entry's research pages, linked at its top.
  const topicsBox = (it) => (it.topics || []).length ? el('div', { class: 'about-box topics' },
    el('div', { class: 'about-h' }, it.topics.length > 1 ? 'Research pages' : 'Research page'),
    ...it.topics.map((t) => el('a', { href: `#/research/${t}`, class: 'aboutlink' },
      (researchPages().find((r) => r.topic === t) || { title: t }).title))) : null;
  const researchPoll = (hash, draw) => setPoll(async () => {
    const before = tree.root;
    await loadTree();
    if (tree.root !== before && location.hash === hash) await draw();
  }, 60_000);

  async function showResearch() {
    const seq = drawSeq;
    await Promise.all([useTree(), refreshIndex()]);
    await Promise.all([loadIssues(), loadResearch()]);
    if (seq !== drawSeq) return;
    const cards = researchPages().map((r) => el('a', { class: 'card research', href: `#/research/${r.topic}`, 'data-topic': r.topic },
      el('div', { class: 'rtitle', html: inline(r.title) }),
      r.summary ? el('div', { class: 'rsum', html: inline(r.summary) }) : null,
      el('div', { class: 'who' }, [`updated ${age(r.updated)} ago`, `${Math.max(1, Math.round(r.words / 200))} min read`,
        `${r.merged.length} ${r.merged.length === 1 ? 'entry' : 'entries'}`,
        r.unmerged.length ? `${r.unmerged.length} not merged in yet` : null].filter(Boolean).join(' · '))));
    main().replaceChildren(boardTabs('research', boardGroups(), lastWaiting ? lastWaiting.n : 0),
      el('div', { class: 'cards' }, cards.length ? cards : el('p', { class: 'empty' }, 'No research pages yet: a session starts one with loop research add.')));
    researchPoll('#/research', showResearch);
  }

  // A page that has not changed is left as it is, so a refresh never closes the sections being read.
  async function showResearchPage(topic) {
    const seq = drawSeq;
    const hash = `#/research/${topic}`;
    const path = `research/${topic}/page.json`;
    await Promise.all([useTree(), refreshIndex()]);
    await loadResearch();
    const pg = tree.paths.has(path) ? await getJSON(path) : null;
    if (seq !== drawSeq) return;
    const back = () => el('a', { href: '#/research', class: 'back' }, '← Research');
    if (!pg) { main().replaceChildren(back(), el('p', { class: 'empty' }, `No research page called ${topic}.`)); return; }
    const row = researchPages().find((r) => r.topic === topic) || { merged: [], unmerged: [] };
    const sig = JSON.stringify([topic, pg.version, row.merged, row.unmerged]);
    const shown = main().querySelector(':scope > .research-page');
    if (!shown || shown.dataset.sig !== sig) {
      const titleOf = (d) => d.querySelector('summary .stitle').textContent;
      const open = new Map(shown && shown.dataset.topic === topic      // section title -> open, as he left them
        ? [...shown.querySelectorAll('details.section')].map((d) => [titleOf(d), d.open]) : []);
      const body = el('div', { class: 'blocks' });
      window.LoopRender.setMacros(pg.macros);
      window.LoopRender.blocks(body, pg.blocks, { store: store(`research-${topic}`), fileUrl: (n) => fileUrl(`research/${topic}/${n}`) });
      body.querySelectorAll('details.section').forEach((d) => { if (open.has(titleOf(d))) d.open = open.get(titleOf(d)); });
      contentsList(body);
      if (!pg.blocks.length) body.append(el('p', { class: 'empty' }, 'Nothing written on this page yet.'));
      const list = (cls, title, ids) => ids.length ? el('section', { class: `about-box ${cls}` }, el('div', { class: 'about-h' }, title), ...ids.map(entryLink)) : null;
      main().replaceChildren(el('div', { class: 'research-page', 'data-sig': sig, 'data-topic': topic },
        el('header', { class: 'item-head' }, el('div', { class: 'navrow' }, back()),
          el('h2', { html: inline(pg.title) }),
          pg.summary ? el('p', { class: 'rsum', html: inline(pg.summary) }) : '',
          el('div', { class: 'from' }, `Version ${pg.version}, updated ${age(pg.updated)} ago by ${pg.by}`)),
        list('unmerged', 'Posted on this topic, not merged in yet', row.unmerged) || '',
        body,
        list('merged', 'Made from these entries', row.merged) || '',
        el('div', { class: 'navrow footnav' }, back())));
      requestAnimationFrame(() => window.LoopRender.fitWide(main()));
    }
    researchPoll(hash, () => showResearchPage(topic));
  }

  // ------------------------------------------------------------ Issues tab
  // GitHub issues of the repos the triage owl watches (state/issues.json, written by `loop issues sync`): each triaged as
  // next release, later or a version, with easy and needs-review flags. Needs-review issues count red, like blocking
  // items. Finbar's choice on an issue (a version, Reviewed, a note) is saved as issue_requests/<stamp>.json; the ledger
  // applies it within two minutes and tells the owl. Until then the issue shows "sent" and no longer counts red.
  let issuesDoc = null;
  async function loadIssues() {
    if (!tree.paths.has('state/issues.json')) { issuesDoc = null; return null; }
    issuesDoc = await getJSON('state/issues.json').catch(() => issuesDoc);
    return issuesDoc;
  }
  // issue key -> {at}: sent from this device, not yet applied by the ledger; kept across reloads.
  const SENT_KEY = 'loop.issues.sent';
  const issueSent = new Map(Object.entries((() => { try { return JSON.parse(localStorage.getItem(SENT_KEY) || '{}'); } catch (e) { return {}; } })()));
  const saveSent = () => safeSet(SENT_KEY, JSON.stringify(Object.fromEntries(issueSent)));
  const issuePending = (r) => issueSent.has(r.key) && !(r.decided_by === 'Finbar' && Date.parse(issuesDoc.generated) >= Date.parse(issueSent.get(r.key).at));
  // Sent: Finbar's choice or note waits for the owl's answer (a `loop issues set` after it, which makes the owl the
  // last to decide), or for the ledger to apply it. Closed issues leave the list.
  const issueWaiting = (r) => issuePending(r) || r.decided_by === 'Finbar';
  // An issue assigned to someone is theirs: it shows only under Assigned (and All), never red.
  const issueMine = (r) => !(r.assignees && r.assignees.length);
  const issueRed = (r) => issueMine(r) && r.needs_review && !issueWaiting(r);
  const issueOpen = (r) => issueMine(r) && !issueWaiting(r);
  function issuesTab(tab) {
    const rows = (issuesDoc && issuesDoc.issues) || null;
    if (!rows && tab !== 'issues') return null;
    const nr = (rows || []).filter(issueRed).length;
    return el('a', { href: '#/issues', class: 'tissues' + (tab === 'issues' ? ' on' : '') }, 'Issues',
      el('span', { class: 'n' }, String((rows || []).length)),
      nr ? el('span', { class: 'nb', title: 'need your review' }, String(nr)) : null);
  }
  const TRIAGE_TEXT = (t) => (t == null ? 'untriaged' : t === 'next' ? 'next release' : t);
  const ISSUE_FILTERS = {
    review: ['Needs review', issueRed],
    untriaged: ['Untriaged', (r) => issueOpen(r) && r.triage == null],
    next: ['Next release', (r) => issueOpen(r) && r.triage === 'next'],
    later: ['Later', (r) => issueOpen(r) && r.triage != null && r.triage !== 'next'],
    easy: ['Easy', (r) => issueOpen(r) && r.easy],
    sent: ['Sent', (r) => issueMine(r) && issueWaiting(r)],
    assigned: ['Assigned', (r) => !issueMine(r)],
    all: ['All', () => true],
  };
  async function showIssues(filter) {
    await Promise.all([useTree(), refreshIndex()]);
    await Promise.all([loadIssues(), loadResearch()]);
    const rows = (issuesDoc && issuesDoc.issues) || [];
    for (const r of rows) if (issueSent.has(r.key) && !issuePending(r)) issueSent.delete(r.key);
    saveSent();
    filter = ISSUE_FILTERS[filter] ? filter : rows.some(issueRed) ? 'review' : 'all';
    backTo = { hash: `#/issues/${filter}`, label: 'Issues' };
    const sw = el('div', { class: 'switch wrap' }, Object.entries(ISSUE_FILTERS).map(([k, [label, fn]]) =>
      el('button', { class: k === filter ? 'on' : '', onclick: () => { location.hash = `#/issues/${k}`; } },
        `${label} (${rows.filter(fn).length})`)));
    const shown = rows.filter(ISSUE_FILTERS[filter][1]);
    const list = el('div', { class: 'cards issues' });
    for (const repo of [...new Set(shown.map((r) => r.repo))]) {
      const mine = shown.filter((r) => r.repo === repo);
      list.append(el('h3', { class: 'irepo' }, repo, ' ', el('span', { class: 'n' }, String(mine.length))));
      mine.forEach((r) => list.append(issueCard(r)));
    }
    if (!shown.length) {
      list.append(el('p', { class: 'empty' }, rows.length ? `No issues: ${ISSUE_FILTERS[filter][0].toLowerCase()}.`
        : 'No issues synced yet: the triage owl writes them with loop issues sync.'));
    }
    main().replaceChildren(boardTabs('issues', boardGroups(), lastWaiting ? lastWaiting.n : 0), sw, list,
      issuesDoc ? el('p', { class: 'foot' }, `From GitHub ${new Date(issuesDoc.fetched || issuesDoc.generated).toLocaleString()}`) : null);
    setPoll(async () => {
      const before = tree.root;
      await loadTree();
      if (tree.root !== before && location.hash.startsWith('#/issues')) await showIssues(filter);
    }, 60_000);
  }
  // One issue: its title (a link to GitHub), triage, flags and the owl's note; "Decide…" opens the choices.
  function issueCard(r) {
    const sent = issueMine(r) && issueWaiting(r);
    const box = el('div', { class: 'idecide', hidden: !draftGet(`issue.${r.key}`) });
    fillDecide(box, r);
    return el('section', { class: 'card issue' + (issueRed(r) ? ' blocking' : ''), 'data-issue': r.key },
      el('div', { class: 'arow' }, el('span', { class: 'id' }, `#${r.number}`),
        el('span', { class: `badge itriage t-${r.triage == null ? 'none' : r.triage === 'next' ? 'next' : 'later'}` }, TRIAGE_TEXT(r.triage)),
        issueRed(r) ? el('span', { class: 'badge block' }, 'needs review') : null,
        r.easy ? el('span', { class: 'badge kind' }, 'easy') : null,
        issueMine(r) ? null : el('span', { class: 'badge iassigned' }, `assigned: ${r.assignees.join(', ')}`),
        sent ? el('span', { class: 'badge kind' }, 'sent') : null,
        el('span', { class: 'grow' }), el('span', { class: 'who' }, `${r.author} · ${age(r.created)}`)),
      el('a', { href: r.url, target: '_blank', rel: 'noopener', class: 'ititle' }, r.title),
      r.note ? el('div', { class: 'awhy' }, r.note) : null,
      r.finbar_note ? el('div', { class: 'who' }, `You: ${r.finbar_note}`) : null,
      el('div', { class: 'row' }, el('button', { class: 'ghost', onclick: () => { box.hidden = !box.hidden; } }, 'Decide…')),
      box);
  }
  // Next release, a later version (the versions in use in this repo, plus Later), or Reviewed; a note for the owl.
  function fillDecide(box, r) {
    const versions = [...new Set(((issuesDoc && issuesDoc.issues) || []).filter((x) => x.repo === r.repo)
      .map((x) => x.triage).filter((t) => t && t !== 'next' && t !== 'later'))].sort();
    let pick = null;
    const msg = el('div', { class: 'status' });
    const opts = el('div', { class: 'switch wrap' }, [['next', 'Next release'], ...versions.map((v) => [v, v]), ['later', 'Later'],
      ['reviewed', 'Reviewed, keep as is']].map(([v, label]) => el('button', {
      class: v === r.triage ? 'cur' : '', 'data-v': v,
      onclick: (e) => { pick = v; [...opts.children].forEach((b) => b.classList.toggle('on', b === e.currentTarget)); },
    }, label)));
    const text = el('textarea', { rows: 2, autocomplete: 'off', placeholder: 'A note for the owl (optional): "do it now", "close it", "ask Mohammad".' });
    text.value = draftGet(`issue.${r.key}`);
    text.addEventListener('input', () => draftSet(`issue.${r.key}`, text.value));
    const go = el('button', { class: 'isend', onclick: async () => {
      if (!pick && !text.value.trim()) { msg.textContent = 'Choose an option or write a note first.'; return; }
      go.disabled = true;
      msg.textContent = 'Sending…';
      const at = new Date().toISOString();
      const body = { issue: r.key, url: r.url, at, ...(pick && pick !== 'reviewed' ? { triage: pick } : {}),
        ...(pick ? { reviewed: true } : {}), ...(text.value.trim() ? { text: text.value.trim() } : {}) };
      const ok = await put(`issue_requests/${stamp()}.json`, new TextEncoder().encode(JSON.stringify(body, null, 1)), `issue ${r.key}`);
      if (!ok) { msg.textContent = 'Not sent: GitHub refused the write. Try again.'; go.disabled = false; return; }
      issueSent.set(r.key, { at });
      saveSent();
      draftSet(`issue.${r.key}`, null);
      msg.textContent = 'Sent: the ledger applies it within two minutes and tells the owl.';
      setTimeout(() => { if (location.hash.startsWith('#/issues')) showIssues(location.hash.split('/')[2]); }, 1200);
    } }, 'Send');
    box.append(opts, text, el('div', { class: 'row' }, go), msg);
  }

  async function showPermission() {
    await Promise.all([useTree(), refreshIndex()]);
    await Promise.all([loadIssues(), loadResearch()]);
    const { st, items, guards, dialogs } = await permissionWaiting();
    const itemCard = (it) => el('section', { class: 'status-card permwait', 'data-item': it.id },
      el('div', { class: 'arow' }, el('span', { class: 'badge perm' }, 'prompt'), roleDot(it.from.name), el('b', {}, it.from.name),
        el('span', { class: 'who' }, ` · ${it.permission.tool}`), el('span', { class: 'grow' }), el('span', { class: 'who' }, `waiting ${age(it.created)}`)),
      el('code', { class: 'ptarget' }, it.permission.target),
      el('div', { class: 'awhy' }, `Flagged because: ${it.permission.reason}`, el('a', { href: `#/item/${it.id}`, class: 'alink' }, ` ${it.id}`)),
      permissionBar(it, showPermission));
    const dialogCard = (r) => el('section', { class: 'status-card permwait', 'data-agent': r.name },
      el('div', { class: 'arow' }, el('span', { class: 'badge perm' }, 'dialog'), roleDot(r.name), el('b', {}, r.name),
        el('span', { class: 'grow' }), el('span', { class: 'who' }, r.updated ? `waiting ${age(r.updated)}` : '')),
      el('div', { class: 'awhy' }, 'At a permission prompt the loop did not post: answer it in the session.'));
    const cards = [...items.map(itemCard), ...guards.map(guardCard), ...dialogs.map(dialogCard)];
    main().replaceChildren(boardTabs('permission', boardGroups(), cards.length),
      el('h2', { class: 'permh' }, 'Waiting for permission ', el('span', { class: 'n' }, String(cards.length))),
      ...(cards.length ? cards : [el('p', { class: 'empty' }, 'No session is waiting for an approval.')]),
      el('p', { class: 'foot' }, `Status updated ${new Date(st.generated).toLocaleString()}`));
    setPoll(async () => { await loadTree(); if (location.hash.startsWith('#/permission')) await showPermission(); }, 60_000);
  }

  // ------------------------------------------------------------ Tasks: the ledger's task list
  // state/tasks.json (`loop task`): what each session has been given to do, grouped under each agent's live state
  // (state/status.json: working now, blocked, idle), agents in role order. todo reads as "queued". Filters: all,
  // doing, waiting on Finbar (only open, unanswered loop items: LoopTasks.waitOf); done tasks (shown for
  // TASK_DONE_DAYS) are collapsed at the foot.
  const T = window.LoopTasks;
  const TASK_DONE_DAYS = 7;
  const TASK_FILTERS = [['all', 'All'], ['doing', 'Doing'], ['waiting', 'Waiting on me']];
  function taskSource(src, titles) {
    if (!src) return null;
    if (/^[QRC]-\d+$/.test(src)) return el('a', { href: `#/item/${src}`, class: 'alink', title: titles.get(src) || '' }, src);
    const pr = /github\.com\/[^/]+\/([^/]+)\/pull\/(\d+)/.exec(src);
    return el('a', { href: src, target: '_blank', rel: 'noopener', class: 'alink' }, pr ? `${pr[1]} #${pr[2]}` : 'link');
  }
  // A jump to another task's row on this tab (opening the done list if it is there).
  const taskJump = (id) => el('a', { href: '#/tasks', class: 'alink', onclick: (ev) => {
    ev.preventDefault();
    const row = document.querySelector(`.trow[data-task="${id}"]`);
    if (!row) return;
    if (row.closest('details')) row.closest('details').open = true;
    row.scrollIntoView({ block: 'center' });
  } }, id);
  // The waiting chip: "waiting on" an item, a PR (Finbar's review item if one covers it, else "not reviewed": an approved
  // PR has a merge task), a task (the PR it merges, or its owner), or text.
  function waitChip(w, titles) {
    const parts = w.kind === 'none' ? ['waiting']
      : w.kind === 'item' ? ['waiting on ', taskSource(w.on, titles), w.answered ? ' (answered)' : '']
      : w.kind === 'pr' ? ['waiting on ', taskSource(w.on, titles), ...(w.review ? [' (Finbar\'s review ', taskSource(w.review, titles), ')'] : [' (not reviewed)'])]
      : w.kind === 'task' ? ['waiting on ', taskJump(w.on), w.merge ? ` (merge ${w.merge})` : w.owner ? ` (${w.owner})` : '']
      : ['waiting on ', w.on];
    return el('span', { class: `tchip waiting${w.finbar ? ' finbar' : ''}`, 'data-wait': w.kind }, ...parts);
  }
  function taskRow(t, ctx, withName) {
    const chip = t.status === 'waiting' ? waitChip(T.waitOf(t, ctx.items, ctx.tasks), ctx.titles)
      : el('span', { class: `tchip ${t.status}` }, T.STATUS_LABEL[t.status] || t.status);
    return el('div', { class: 'trow', 'data-task': t.id },
      el('div', { class: 'arow' }, chip, withName ? el('b', {}, t.for) : null, el('span', { class: 'ttitle' }, t.title)),
      el('div', { class: 'who' }, `${t.id} · ${t.status === 'done' ? 'done' : 'updated'} ${age(t.updated)} ago · by ${t.by}`,
        t.source ? ' · ' : '', taskSource(t.source, ctx.titles),
        // The content page showing the work (`loop task done --content`).
        t.content ? el('span', { class: 'tcontent' }, ' · content ', taskSource(t.content, ctx.titles)) : null,
        t.note ? ` · ${t.note}` : ''));
  }
  async function showTasks() {
    await Promise.all([useTree(), refreshIndex()]);
    const has = (p) => tree.paths.has(p);
    const [tasks, st] = await Promise.all([has('state/tasks.json') ? getJSON('state/tasks.json').catch(() => []) : [],
      has('state/status.json') ? getJSON('state/status.json').catch(() => null) : null]);
    const ctx = { tasks, items: index.items, titles: new Map(index.items.map((x) => [x.id, x.title])) };
    const rows = (st && st.agents) || [];
    const filter = TASK_FILTERS.some(([k]) => k === safeGet('loop.tasks.filter')) ? safeGet('loop.tasks.filter') : 'all';
    const open = tasks.filter((t) => t.status !== 'done');
    const done = tasks.filter((t) => t.status === 'done' && (Date.now() - Date.parse(t.updated)) / 864e5 <= TASK_DONE_DAYS)
      .sort((a, b) => b.updated.localeCompare(a.updated));
    const inFilter = (t, k) => k === 'all' || (k === 'waiting' ? t.status === 'waiting' && T.waitOf(t, ctx.items, tasks).finbar : t.status === k);
    const shown = open.filter((t) => inFilter(t, filter));
    const sw = el('div', { class: 'switch' }, TASK_FILTERS.map(([k, label]) => el('button', { class: k === filter ? 'on' : '',
      onclick: () => { safeSet('loop.tasks.filter', k); showTasks(); } }, `${label} (${open.filter((t) => inFilter(t, k)).length})`)));
    const ORDER = ['doing', 'waiting', 'todo'];
    const names = [...new Set(shown.map((t) => t.for))].sort((a, b) => H.roleRank({ name: a }) - H.roleRank({ name: b }) || a.localeCompare(b));
    const states = new Map(names.map((n) => [n, T.agentState(n, rows)]));
    const card = (n) => {
      const state = states.get(n);
      const ts = shown.filter((t) => t.for === n).sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status) || a.id.localeCompare(b.id));
      return el('section', { class: 'status-card tgroup', 'data-agent': n, 'data-state': state.key },
        el('h3', {}, roleDot(n), ` ${n} `, el('span', { class: 'n' }, String(ts.length)), el('span', { class: 'grow' }),
          el('span', { class: `tstate ${state.key}` }, state.label)), ...ts.map((t) => taskRow(t, ctx, false)));
    };
    const sections = T.GROUPS.flatMap(([key, label]) => {
      const ns = names.filter((n) => states.get(n).key === key);
      return ns.length ? [el('h3', { class: 'tsection', 'data-state': key }, `${label} `, el('span', { class: 'n' }, String(ns.length))),
        ...ns.map(card)] : [];
    });
    main().replaceChildren(
      el('h2', { class: 'permh' }, 'Tasks ', el('span', { class: 'n' }, String(open.length))),
      el('p', { class: 'who' }, 'What each agent has been given to do, under what it is doing now. Queued tasks wait their turn behind the one under way; the food pile on the Tree tab is the tasks queued or under way.'),
      sw,
      ...(sections.length ? sections : [el('p', { class: 'empty' }, tasks.length ? 'Nothing here.' : 'No tasks yet.')]),
      done.length ? el('details', { class: 'tdone' }, el('summary', {}, `Done in the last ${TASK_DONE_DAYS} days (${done.length})`),
        ...done.map((t) => taskRow(t, ctx, true))) : null);
    setPoll(async () => { await loadTree(); if (location.hash.startsWith('#/tasks')) await showTasks(); }, 60_000);
  }

  // ------------------------------------------------------------ Manual: Read, Write, Students, Other
  // Finbar's own entries: personal/<id>/entry.json plus the files dropped with it. The app writes them;
  // loop-cron saves papers to Zotero and writes personal/<id>/zotero.json.

  const MINE_TABS = [['read', 'Read'], ['write', 'Write'], ['student', 'Students'], ['other', 'Other']];
  const PRIOS = [['high', 'High'], ['med', 'Medium'], ['low', 'Low']];
  let mine = { entries: [], deleting: [], zotero: {}, people: [], collections: [] };
  let mineLoaded = false;
  // personal/tree.json ({seed, creatures: {<write entry id>: {name, animal}}}) and state/citations.json.
  let growthDocs = { tree: {}, cites: {} };

  const today = () => new Date(new Date().toDateString());
  function dueInfo(d) {
    if (!d) return null;
    const days = Math.round((new Date(d + 'T00:00:00') - today()) / 864e5);
    const when = new Date(d + 'T00:00:00').toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
    const rel = days < 0 ? `${-days} d overdue` : days === 0 ? 'today' : days === 1 ? 'tomorrow' : `in ${days} d`;
    return { days, text: `Due ${when} (${rel})`, level: days < 0 ? 'over' : days <= 3 ? 'soon' : 'later' };
  }

  async function loadMine() {
    await useTree();
    const ids = [...tree.paths].filter((p) => /^personal\/[^/]+\/entry\.json$/.test(p)).map((p) => p.split('/')[1]);
    const [entries, people, cols, treeDoc, cites] = await Promise.all([
      Promise.all(ids.map((id) => getJSON(`personal/${id}/entry.json`).catch(() => null))),
      getJSON('state/people.json').catch(() => ({ students: [] })),
      getJSON('state/zotero_collections.json').catch(() => ({ collections: [] })),
      tree.paths.has('personal/tree.json') ? getJSON('personal/tree.json').catch(() => ({})) : {},
      tree.paths.has('state/citations.json') ? getJSON('state/citations.json').catch(() => ({})) : {},
    ]);
    growthDocs = { tree: treeDoc || {}, cites: cites || {} };
    mineLoaded = true;
    const zot = {};
    await Promise.all(ids.filter((id) => tree.paths.has(`personal/${id}/zotero.json`)).map(async (id) => {
      zot[id] = await getJSON(`personal/${id}/zotero.json`).catch(() => null);
    }));
    // Entries with a delete asked for (delete_requests/<id>.json) are left out everywhere, tree included, and listed
    // as "Deleting" until the loop has removed them; <id>.waiting says why it waits.
    const asked = {};
    await Promise.all(ids.filter((id) => tree.paths.has(`delete_requests/${id}.json`)).map(async (id) => {
      const w = `delete_requests/${id}.waiting`;
      asked[id] = tree.paths.has(w) ? ((await getJSON(w).catch(() => null)) || {}).why || '' : '';
    }));
    const all = entries.filter(Boolean);
    mine = { entries: all.filter((e) => !(e.id in asked)), deleting: all.filter((e) => e.id in asked).map((e) => ({ e, why: asked[e.id] })),
      zotero: zot, people: people.students || [], collections: cols.collections || [] };
    return mine;
  }

  async function saveEntry(e, message) {
    e.updated = new Date().toISOString();
    await put(`personal/${e.id}/entry.json`, new TextEncoder().encode(JSON.stringify(e, null, 1)), message || `${e.id}: update`);
  }

  async function createEntry(kind, fields, files) {
    const id = `${kind}-${stamp()}`;
    const names = [];
    for (const f of files || []) {
      const name = safeName(f.name);
      await put(`personal/${id}/${name}`, new Uint8Array(await f.arrayBuffer()), `${id}: ${name}`);
      names.push(name);
    }
    const e = { id, kind, priority: 'med', deadline: null, done: false, created: new Date().toISOString(), files: names, ...fields };
    await saveEntry(e, `${id}: new ${kind}`);
    return e;
  }

  // Drop zone: drag files onto it, or tap to pick (the phone's file picker).
  function dropZone(label, onFiles, accept) {
    const pick = el('input', { type: 'file', multiple: true, hidden: true, accept: accept || null });
    const zone = el('div', { class: 'dropzone', tabindex: 0, onclick: () => pick.click() }, el('span', {}, label), pick);
    pick.addEventListener('change', () => { if (pick.files.length) onFiles([...pick.files]); pick.value = ''; });
    zone.addEventListener('dragover', (ev) => { ev.preventDefault(); zone.classList.add('drag'); });
    zone.addEventListener('dragleave', () => zone.classList.remove('drag'));
    zone.addEventListener('drop', (ev) => { ev.preventDefault(); zone.classList.remove('drag'); if (ev.dataTransfer.files.length) onFiles([...ev.dataTransfer.files]); });
    return zone;
  }

  function deadlineChip(e, redraw) {
    const info = dueInfo(e.deadline);
    const input = el('input', { type: 'date', value: e.deadline || '', class: 'datein' });
    const chip = el('button', { class: 'due ' + (info ? info.level : 'none'), onclick: (ev) => {
      ev.stopPropagation(); chip.replaceWith(input); input.focus(); try { input.showPicker(); } catch (x) { /* older browsers */ }
    } }, info ? info.text : '+ deadline');
    input.addEventListener('change', async () => { e.deadline = input.value || null; await saveEntry(e, `${e.id}: deadline`); redraw(); });
    input.addEventListener('blur', () => setTimeout(() => { if (input.isConnected && (input.value || null) === (e.deadline || null)) redraw(); }, 200));
    return chip;
  }

  // The line under a saved paper's heading (its key title, authorYEARFirstWord, set by the loop from the record):
  // "journal · full title", either part left out when missing, the title when it is the heading already. null if empty.
  function paperSub(e) {
    const full = e.full_title && e.full_title !== e.title ? e.full_title : null;
    const parts = [e.journal, full].filter(Boolean);
    return parts.length ? el('div', { class: 'msub' }, parts.join(' · ')) : null;
  }

  // A file link opens the file in the tap itself, since browsers only open windows (and share sheets) from a tap.
  // In a browser tab: a blank tab opens at once and goes to the file when it has loaded. In the installed app
  // (standalone, which can't show blob: URLs): the share sheet, with the file, so it opens in a PDF viewer; if
  // the file was still loading, the link says "tap again to open" and the next tap shares it.
  const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  function shareFile(f, a) {
    if (navigator.canShare && navigator.canShare({ files: [f.file] })) {
      navigator.share({ files: [f.file], title: f.file.name }).catch(() => {});
    } else {
      const d = el('a', { href: f.url, download: f.file.name });
      document.body.append(d);
      d.click();
      d.remove();
    }
    a.textContent = f.file.name;
    a.classList.remove('loading', 'ready');
  }
  const fileLinks = (e) => (e.files || []).map((n) => fileLink(`personal/${e.id}/${n}`, n));
  // Something Finbar sent with an answer or a request: a picture, or a link that opens the file.
  function attachment(dir, name) {
    if (ATTACHED_FILE.test(name)) return fileLink(`${dir}/${name}`, name.replace(ATTACHED_FILE, ''));
    const img = el('img', { alt: '' });
    fileUrl(`${dir}/${name}`).then((u) => { img.src = u; });
    return img;
  }
  function fileLink(p, n) {
    const a = el('a', { href: '#', class: 'flink', onpointerdown: () => { fileBlob(p).catch(() => {}); }, onclick: async (ev) => {
      ev.preventDefault();
      const ready = blobs.ready(p);
      if (ready && standalone()) return shareFile(ready, a);
      if (ready) return void window.open(ready.url, '_blank');
      const w = standalone() ? null : window.open('', '_blank');
      a.classList.add('loading');
      a.textContent = `${n} (loading…)`;
      let f;
      try {
        f = await fileBlob(p);
      } catch {
        blobs.drop(p);
        if (w) w.close();
        a.classList.remove('loading');
        a.textContent = `${n} (couldn't load: tap to retry)`;
        return;
      }
      a.classList.remove('loading');
      if (w) {
        w.location.href = f.url;
        a.textContent = n;
      } else if (standalone() && !(navigator.userActivation && !navigator.userActivation.isActive)) {
        shareFile(f, a);
      } else {
        a.classList.add('ready');
        a.textContent = `${n}: tap again to open`;
      }
    } }, n);
    return a;
  }

  // `done_at` dates the tick for the growth tree. A Read entry needs a note before it is ticked done: ticking
  // it without one opens its Notes and asks for one instead.
  function entryRow(e, redraw, extra) {
    const pex = e.kind === 'read' ? paperExtras(e) : null;
    const done = el('input', { type: 'checkbox', title: 'done', onchange: async () => {
      if (done.checked && pex && !(await pex.hasNote())) {
        done.checked = false;
        pex.askNote();
        return;
      }
      e.done = done.checked;
      e.done_at = e.done ? new Date().toISOString() : null;
      await saveEntry(e, `${e.id}: ${e.done ? 'done' : 'not done'}`);
      redraw();
    } });
    done.checked = !!e.done;
    const prio = el('select', { class: 'prio', title: 'priority', onchange: async () => { e.priority = prio.value; await saveEntry(e, `${e.id}: priority`); redraw(); } },
      PRIOS.map(([k, l]) => el('option', { value: k, selected: e.priority === k ? true : null }, l)));
    const z = mine.zotero[e.id];
    const zb = e.kind === 'read' && e.zotero ? el('span', { class: `badge z ${z ? z.status : 'waiting'}`, title: (z && z.why) || '' },
      z && z.status === 'saved' ? `in Zotero: ${e.zotero.name || ''}` : z && z.status === 'error' ? 'Zotero: error' : `to Zotero: ${e.zotero.name || ''} (waiting)`) : null;
    const plibs = e.kind === 'read' && z && z.status === 'saved' && z.key ? paperLibs(e, z, redraw) : null;
    const isWrite = e.kind === 'write';
    return el('div', { class: 'mrow' + (e.done ? ' done' : '') },
      isWrite ? null : el('label', { class: 'mcheck' }, done),
      el('div', { class: 'mmain' },
        el('div', { class: 'mtitle' }, e.link ? el('a', { href: e.link, target: '_blank', rel: 'noopener' }, e.title || e.link) : (e.title || (e.files || [])[0] || 'note')),
        paperSub(e),
        e.title_warning ? el('div', { class: 'mwarn', title: 'The loop found no author and year for this paper; the summary or a later lookup fixes it.' }, `⚠ ${e.title_warning}`) : null,
        e.note ? el('div', { class: 'mnote', html: inline(e.note) }) : null,
        isWrite ? writeStates(e, redraw) : null,
        el('div', { class: 'mmeta' }, ...fileLinks(e), zb, ...(plibs ? plibs.chips : []), plibs ? plibs.button : null, extra || null, deadlineChip(e, redraw), prio,
          e.kind === 'read' || isWrite ? deleteButton(e, z, redraw) : null),
        plibs ? plibs.picker : null,
        pex ? pex.el : null));
  }

  // Delete (Read and Write entries), after a confirm step: writes delete_requests/<id>.json. The loop moves a saved
  // paper's Zotero item to Zotero's trash (it can be restored there), removes the entry with its PDF, notes, summary
  // and its branch or animal on the tree, and logs the delete.
  function deleteButton(e, z, redraw) {
    const box = el('span', { class: 'mdel' });
    const ask = el('button', { class: 'ghost mdelbtn', onclick: () => box.replaceChildren(confirm) }, 'Delete');
    const what = e.kind === 'read'
      ? `Delete this paper, its PDF, notes and summary?${z && z.status === 'saved' ? " Its Zotero item goes to Zotero's trash, where you can restore it." : ''}`
      : `Delete this writing entry?${e.submitted ? ' Its animal leaves the tree.' : ''}`;
    const yes = el('button', { class: 'mdelyes', onclick: async () => {
      yes.disabled = true;
      await put(`delete_requests/${e.id}.json`, new TextEncoder().encode(JSON.stringify({ entry: e.id, kind: e.kind, title: e.title || '', at: new Date().toISOString() })),
        `${e.id}: delete`);
      redraw();
    } }, 'Delete');
    const confirm = el('span', { class: 'mdelask' }, el('span', {}, what), yes,
      el('button', { class: 'ghost', onclick: () => box.replaceChildren(ask) }, 'Cancel'));
    box.append(ask);
    return box;
  }

  // "Add to paper lib": a paper saved to Zotero (its item key known) can be put in paper libraries, the Zotero
  // collections under _work / papers and _work / my_papers, and taken out of them. The picker ticks the ones it
  // is in (zotero.json work, read from Zotero by the loop). Saving writes zotero_requests/<t>.json {kind: work,
  // entry, add, remove, new}; the loop changes the item's collections in one PATCH, so the paper keeps its topic
  // collection and is not copied. A new library is made as _work / papers / <lower_snake_case>.
  const LIB_ROOTS = ['_work / papers / ', '_work / my_papers / '];
  const isLib = (c) => LIB_ROOTS.some((r) => c.name.startsWith(r));
  const snake = (t) => t.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  function paperLibs(e, z, redraw) {
    const byKey = new Map(mine.collections.map((c) => [c.key, c]));
    const work = z.work || [];
    const chips = work.filter((k) => byKey.has(k)).map((k) => el('span', { class: 'badge plib', title: byKey.get(k).name },
      byKey.get(k).name.replace(/^_work \/ /, '').replace(/ \/ /g, '/')));
    const picker = el('div', { class: 'plibpick', hidden: true });
    const st = el('div', { class: 'status' });
    const newNames = [];
    const ticked = new Set(work);              // kept across redraws of the picker
    const draw = () => {
      const libs = mine.collections.filter(isLib).sort((x, y) => x.name.toLowerCase().localeCompare(y.name.toLowerCase()));
      const boxes = libs.map((c) => {
        const b = el('input', { type: 'checkbox', value: c.key, onchange: () => { if (b.checked) ticked.add(c.key); else ticked.delete(c.key); } });
        b.checked = ticked.has(c.key);
        return el('label', { class: 'plibopt' }, b, c.name.replace(/^_work \/ /, ''));
      });
      const news = newNames.map((n) => el('label', { class: 'plibopt new' }, el('input', { type: 'checkbox', checked: true, disabled: true }), `papers / ${n} (new)`));
      const name = el('input', { type: 'text', placeholder: 'New paper lib name' });
      const addNew = () => {
        const n = snake(name.value);
        if (!n) { st.textContent = 'Give it a name.'; return; }
        if (libs.some((c) => c.name === `_work / papers / ${n}`) || newNames.includes(n)) { st.textContent = `papers / ${n} exists already: tick it.`; return; }
        newNames.push(n);
        st.textContent = '';
        draw();
      };
      name.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); addNew(); } });
      const save = el('button', { class: 'primary', onclick: async () => {
        const req = { kind: 'work', entry: e.id, add: [...ticked].filter((k) => !work.includes(k)),
          remove: work.filter((k) => byKey.has(k) && isLib(byKey.get(k)) && !ticked.has(k)), new: [...newNames] };
        if (!req.add.length && !req.remove.length && !req.new.length) { st.textContent = 'Nothing changed.'; return; }
        const id = stamp();
        save.disabled = true;
        try {
          await put(`zotero_requests/${id}.json`, new TextEncoder().encode(JSON.stringify(req)), `${e.id}: paper libraries`);
        } catch (err) { st.textContent = `Not saved: ${err.message}`; save.disabled = false; return; }
        st.textContent = 'Zotero is updated within about a minute (by the scheduled script)…';
        const t0 = Date.now();
        const timer = setInterval(async () => {
          if (Date.now() - t0 > 600_000) { clearInterval(timer); st.textContent = 'Still waiting for the scheduled script: check back later.'; return; }
          const res = await getJSON(`zotero_requests/${id}.result.json`, { fresh: true }).catch(() => null);
          if (!res) return;
          clearInterval(timer);
          if (res.status !== 'done') { st.textContent = `Zotero not changed: ${res.why || res.status}`; save.disabled = false; return; }
          tree.stale = true;                       // the loop wrote zotero.json work with the result
          redraw();
        }, 5000);
      } }, 'Save');
      picker.replaceChildren(
        el('div', { class: 'who' }, 'Paper libraries (Zotero _work collections). The paper stays in its topic collection.'),
        libs.length || news.length ? el('div', { class: 'plibopts' }, ...boxes, ...news) : el('p', { class: 'empty' }, 'No paper libraries in Zotero yet: make one below.'),
        el('div', { class: 'row' }, name, el('button', { class: 'ghost', onclick: addNew }, 'New paper lib…'), el('span', { class: 'grow' }), save),
        st);
    };
    const button = el('button', { class: 'ghost plibbtn', onclick: () => {
      picker.hidden = !picker.hidden;
      if (!picker.hidden) draw();
    } }, 'Add to paper lib');
    return { chips, button, picker };
  }

  // A Write entry's states (Q-0027), in place of one done tick: a draft version (▲ steps v1, v2, …), submitted
  // (the tree's animal arrives) and published (also done, so it moves to Done), and its DOI. The loop looks up
  // citations once it is published or has a DOI.
  function writeStates(e, redraw) {
    const now = () => new Date().toISOString();
    const save = async (what) => { await saveEntry(e, `${e.id}: ${what}`); redraw(); };
    const box = (label, checked, onchange, title) => {
      const c = el('input', { type: 'checkbox', title: title || label });
      c.checked = !!checked;
      c.addEventListener('change', () => onchange(c.checked));
      return el('label', { class: 'wstate' }, c, label);
    };
    const draft = box('Draft', e.draft, (on) => { e.draft = on ? (e.draft || 1) : null; save(on ? `draft v${e.draft}` : 'no draft'); }, 'a draft exists');
    const ver = el('span', { class: 'wver' }, e.draft ? `v${e.draft}` : '');
    const up = el('button', { class: 'ghost wup', title: 'next draft version', onclick: () => { e.draft = (e.draft || 0) + 1; save(`draft v${e.draft}`); } }, '▲');
    const sub = box('Submitted', e.submitted, (on) => {
      e.submitted = on; e.submitted_at = on ? now() : null;
      if (!on) { e.published = false; e.published_at = null; e.done = false; e.done_at = null; }
      save(on ? 'submitted' : 'not submitted');
    });
    const pub = box('Published', e.published, (on) => {
      const t = now();
      e.published = on; e.published_at = on ? t : null; e.done = on; e.done_at = on ? t : null;
      if (on && !e.submitted) { e.submitted = true; e.submitted_at = t; }   // published implies submitted
      save(on ? 'published' : 'not published');
    });
    const doi = el('input', { type: 'text', class: 'wdoi', placeholder: 'DOI', value: e.doi || '' });
    doi.addEventListener('change', () => {
      e.doi = doi.value.trim().replace(/^https?:\/\/(dx\.)?doi\.org\//i, '').replace(/^doi:\s*/i, '') || null;
      save(e.doi ? 'DOI' : 'no DOI');
    });
    const n = e.doi ? ((growthDocs.cites.dois || {})[e.doi.toLowerCase()] || {}).count : undefined;
    return el('div', { class: 'wstates' }, draft, ver, up, sub, pub, doi,
      Number.isFinite(n) ? el('span', { class: 'badge', title: 'citations (OpenAlex)' }, `${n} citation${n === 1 ? '' : 's'}`) : null);
  }

  // A paper's Notes (saved as you type; the loop writes them into the notes repo under the paper's \\cite,
  // one \\item per line) and its Summary (written by the paper_summary agent).
  function paperExtras(e) {
    const notesPath = `personal/${e.id}/notes.md`;
    const ta = el('textarea', { rows: 4, class: 'pnotes', placeholder: 'One note per line: each becomes an \\item under the paper\'s \\cite in your notes.' });
    const st = el('div', { class: 'status' });
    let loaded = false, timer = null;
    const where = (e.zotero && e.zotero.name ? e.zotero.name : 'Unsorted');
    const leaf = where.split(' / ').pop();
    const notes = el('details', { class: 'pextra' }, el('summary', {}, 'Notes'),
      el('div', { class: 'who' }, `Goes to ${where.split(' / ').join('/')}/${leaf}.tex in your notes repo`), ta, st);
    const load = async () => {
      if (loaded) return;
      loaded = true;
      if (tree.paths.has(notesPath)) ta.value = await (await gh(repoPath(notesPath), { raw: true })).text();
    };
    notes.addEventListener('toggle', () => { if (notes.open) load(); });
    ta.addEventListener('input', () => {
      clearTimeout(timer);
      st.textContent = 'Not saved yet…';
      timer = setTimeout(async () => {
        try { await put(notesPath, new TextEncoder().encode(ta.value), `${e.id}: notes`); st.textContent = 'Saved; the loop adds it to your notes repo within a minute.'; }
        catch (err) { st.textContent = `Not saved: ${err.message}`; }
      }, 1500);
    });
    const sumPath = `personal/${e.id}/summary.json`;
    const sbody = el('div', { class: 'blocks' });
    const has = tree.paths.has(sumPath);
    const summary = el('details', { class: 'pextra' }, el('summary', {}, has ? 'Summary' : 'Summary (not yet)'), sbody);
    summary.addEventListener('toggle', async () => {
      if (!summary.open || sbody.childElementCount) return;
      if (!has) { sbody.append(el('p', { class: 'empty' }, 'The paper_summary agent has not summarised this paper yet. It is sent each new paper; the summary appears here.')); return; }
      const s = await getJSON(sumPath);
      window.LoopRender.blocks(sbody, s.blocks || [], { store: store(e.id), fileUrl: (n) => fileUrl(`personal/${e.id}/${n}`) });
      sbody.append(el('div', { class: 'who' }, `by ${s.by || 'paper_summary'}, ${age(s.at)} ago`));
    });
    return {
      el: el('div', { class: 'pextras' }, summary, notes),
      hasNote: async () => { await load(); return !!ta.value.trim(); },
      askNote: () => {
        notes.open = true;
        st.textContent = 'Add a note first (what you took from it), then tick it done.';
        st.classList.add('ask-note');
        ta.focus();
      },
    };
  }

  // A new Zotero collection: written as zotero_requests/<t>.json; the loop creates it (web API) and adds it
  // to state/zotero_collections.json. onMade(collection) runs when it appears.
  function newCollectionForm(parentKey, onMade) {
    const name = el('input', { type: 'text', placeholder: 'New collection name' });
    const parent = el('select', {}, el('option', { value: '' }, 'Top level'),
      mine.collections.filter((c) => !c.pending).map((c) => el('option', { value: c.key, selected: c.key === parentKey ? true : null }, c.name)));
    const st = el('div', { class: 'status' });
    let timer = null;
    const box = el('details', { class: 'addlink newcol' }, el('summary', {}, '+ New Zotero collection'),
      el('div', { class: 'newentry' }, el('label', {}, 'Name', name), el('label', {}, 'Inside', parent),
        el('div', { class: 'row' }, el('span', { class: 'grow' }), el('button', { class: 'primary', onclick: async () => {
          const n = name.value.trim();
          if (!n) { st.textContent = 'Give it a name.'; return; }
          const p = mine.collections.find((c) => c.key === parent.value);
          const path = p ? `${p.name} / ${n}` : n;
          await put(`zotero_requests/${stamp()}.json`, new TextEncoder().encode(JSON.stringify({ name: n, parent_key: p ? p.key : null, parent_name: p ? p.name : null })), `new Zotero collection: ${path}`);
          st.textContent = `"${path}" will be made in Zotero within about a minute (by the scheduled script)…`;
          clearInterval(timer);
          timer = setInterval(async () => {
            const cols = (await getJSON('state/zotero_collections.json', { fresh: true }).catch(() => ({}))).collections || [];
            const made = cols.find((c) => c.name === path);
            if (made) { clearInterval(timer); mine.collections = cols; st.textContent = `Made "${path}" in Zotero.`; if (onMade) onMade(made); }
          }, 5000);
        } }, 'Create')), st));
    box.setParent = (key) => { if ([...parent.options].some((o) => o.value === key)) parent.value = key; };
    return box;
  }

  // A link (Overleaf or any other) as an entry, e.g. a student's draft.
  function linkForm(kind, preset, redraw, label) {
    const t = el('input', { type: 'text', placeholder: 'Title (optional)' });
    const link = el('input', { type: 'url', placeholder: 'Paste a link (Overleaf, Google Doc, …)' });
    const due = el('input', { type: 'date' });
    const st = el('div', { class: 'status' });
    return el('details', { class: 'addlink' }, el('summary', {}, label || '+ Add a link'),
      el('div', { class: 'newentry' }, link, t, el('div', { class: 'row' }, el('label', {}, 'Deadline', due), el('span', { class: 'grow' }),
        el('button', { class: 'primary', onclick: async () => {
          const u = link.value.trim();
          if (!/^https?:\/\//.test(u)) { st.textContent = 'Paste the link.'; return; }
          await createEntry(kind, { title: t.value.trim() || u.replace(/^https?:\/\//, '').slice(0, 60), link: u, deadline: due.value || null, ...preset }, []);
          redraw();
        } }, 'Add')), st));
  }

  // "+ Add a student": appends a name to state/people.json (the Students tab's list) and selects it.
  function studentForm(redraw) {
    const name = el('input', { type: 'text', placeholder: 'Name' });
    const st = el('div', { class: 'status' });
    return el('details', { class: 'addlink addstudent' }, el('summary', {}, '+ Add a student'),
      el('div', { class: 'newentry' }, el('div', { class: 'row' }, name, el('span', { class: 'grow' }),
        el('button', { class: 'primary', onclick: async () => {
          const n = name.value.trim().replace(/\s+/g, ' ');
          if (!n) { st.textContent = 'Type a name.'; return; }
          const doc = await getJSON('state/people.json', { fresh: true }).catch(() => ({}));
          const students = doc.students || [];
          if (students.some((s) => s.toLowerCase() === n.toLowerCase())) { st.textContent = `${n} is already listed.`; return; }
          const text = JSON.stringify({ ...doc, students: [...students, n] }, null, 1) + '\n';
          if (!await put('state/people.json', new TextEncoder().encode(text), `people: add student ${n}`)) {
            st.textContent = 'Not saved: reload and try again.'; return;
          }
          safeSet('loop.mine.student', n);
          redraw();
        } }, 'Add')), st));
  }

  // The short form shown after a drop: title, Zotero collection (Read), deadline. A paper has no title box: the
  // loop titles it from its record (DOI/CrossRef, arXiv or its summary); its file's name stands in until then.
  function newEntryForm(kind, files, preset, redraw) {
    const title = el('input', { type: 'text', value: files.length === 1 ? files[0].name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ') : '', placeholder: 'Title' });
    const due = el('input', { type: 'date' });
    let colSel = null;
    const parts = [el('div', { class: 'who' }, files.map((f) => f.name).join(', ')),
      kind === 'read' ? el('div', { class: 'who autotitle' }, 'Title: set by the loop from the paper\'s record (DOI, arXiv or its summary).')
        : el('label', {}, 'Title', title)];
    if (kind === 'read') {
      const filter = el('input', { type: 'search', placeholder: `Filter ${mine.collections.length} Zotero collections…` });
      colSel = el('select', { size: 6, class: 'colsel' }, mine.collections.map((c) => el('option', { value: c.key }, c.name)));
      filter.addEventListener('input', () => {
        const q = filter.value.toLowerCase();
        [...colSel.options].forEach((o) => { o.hidden = q && !o.textContent.toLowerCase().includes(q); });
      });
      parts.push(el('label', {}, 'Save to Zotero collection', filter, colSel));
      // "Inside" (where a new collection goes) follows the collection picked above.
      const nc = newCollectionForm(null, (c) => {
        if (![...colSel.options].some((o) => o.value === c.key)) colSel.append(el('option', { value: c.key }, c.name));
        colSel.value = c.key;
      });
      colSel.addEventListener('change', () => nc.setParent(colSel.value));
      parts.push(nc);
    }
    parts.push(el('label', {}, 'Deadline (optional)', due));
    const status = el('div', { class: 'status' });
    const box = el('div', { class: 'newentry dropped' }, ...parts, el('div', { class: 'row' },
      el('button', { class: 'ghost', onclick: () => box.remove() }, 'Cancel'), el('span', { class: 'grow' }),
      el('button', { class: 'primary', onclick: async () => {
        const c = colSel && mine.collections.find((x) => x.key === colSel.value);
        if (kind === 'read' && !c) { status.textContent = 'Pick a Zotero collection.'; return; }
        status.textContent = 'Saving…';
        try {
          await createEntry(kind, { title: title.value.trim(), deadline: due.value || null, ...preset,
            ...(c ? { zotero: { collection: c.key, collection_id: c.id, name: c.name } } : {}) }, files);
          box.remove();
          redraw();
        } catch (err) { status.textContent = `Not saved: ${err.message}`; }
      } }, 'Save')), status);
    return box;
  }

  async function showMine(tab) {
    tab = MINE_TABS.some(([k]) => k === tab) ? tab : 'read';
    await loadMine();
    const redraw = () => showMine(tab);
    const all = mine.entries.filter((e) => e.kind === tab);
    const open = all.filter((e) => !e.done);
    const byPrio = (list) => [...list].sort((a, b) => (dueInfo(a.deadline)?.days ?? 1e9) - (dueInfo(b.deadline)?.days ?? 1e9));
    const tabs = el('nav', { class: 'tabs' }, MINE_TABS.map(([k, l]) => el('a', { href: `#/manual/${k}`, class: k === tab ? 'on' : '' },
      l, el('span', { class: 'n' }, String(mine.entries.filter((e) => e.kind === k && !e.done).length)))));
    const body = el('div', { class: 'mine' });
    // Puts a dropped file's form in its card, found by key: a redraw while the file picker is open replaces the card.
    const place = (root, key, box) => {
      const card = root && [...root.children].find((c) => c.dataset.card === key);
      if (card) card.insertBefore(box, card.children[2] || null);
    };
    if (tab === 'student') {
      const who = safeGet('loop.mine.student') || 'all';
      body.append(el('div', { class: 'switch wrap' }, ['all', ...mine.people].map((p) => el('button', {
        class: p === who ? 'on' : '', onclick: () => { safeSet('loop.mine.student', p); redraw(); } },
      p === 'all' ? `All (${open.length})` : `${p} (${open.filter((e) => e.student === p).length})`))),
      studentForm(redraw));
      (who === 'all' ? mine.people : [who]).forEach((p) => {
        const mineP = byPrio(open.filter((e) => e.student === p));
        const card = el('section', { class: 'mgroup', 'data-card': `${tab}:${p}` }, el('h3', {}, p, el('span', { class: 'n' }, ` ${mineP.length}`)));
        card.append(dropZone(`Drop files to review for ${p}`, (files) => place(main().querySelector('.mine'), card.dataset.card, newEntryForm('student', files, { student: p }, redraw))),
          linkForm('student', { student: p }, redraw, `+ Add a link for ${p} (Overleaf, …)`));
        mineP.forEach((e) => card.append(entryRow(e, redraw)));
        body.append(card);
      });
    } else {
      if (tab === 'write') {
        const t = el('input', { type: 'text', placeholder: 'Title' });
        const link = el('input', { type: 'url', placeholder: 'Overleaf link (paste)' });
        const pr = el('select', {}, PRIOS.map(([k, l]) => el('option', { value: k, selected: k === 'med' ? true : null }, l)));
        const due = el('input', { type: 'date' });
        const status = el('div', { class: 'status' });
        body.append(el('section', { class: 'newentry' }, el('h3', {}, 'Add writing'), el('label', {}, 'Title', t), el('label', {}, 'Overleaf link', link),
          el('div', { class: 'row' }, el('label', {}, 'Priority', pr), el('label', {}, 'Deadline', due), el('span', { class: 'grow' }),
            el('button', { class: 'primary', onclick: async () => {
              if (!/^https?:\/\//.test(link.value.trim())) { status.textContent = 'Paste the Overleaf link.'; return; }
              await createEntry('write', { title: t.value.trim() || link.value.trim(), link: link.value.trim(), priority: pr.value, deadline: due.value || null }, []);
              redraw();
            } }, 'Add')), status));
      }
      if (tab === 'other') {
        const note = el('textarea', { rows: 2, placeholder: 'A note (optional), then Add, or drop files below' });
        const pr = el('select', {}, PRIOS.map(([k, l]) => el('option', { value: k, selected: k === 'med' ? true : null }, l)));
        body.append(el('section', { class: 'newentry' }, el('h3', {}, 'Add a note'), note, el('div', { class: 'row' }, el('label', {}, 'Priority', pr), el('span', { class: 'grow' }),
          el('button', { class: 'primary', onclick: async () => {
            if (!note.value.trim()) return;
            await createEntry('other', { title: note.value.trim().split('\n')[0].slice(0, 80), note: note.value.trim(), priority: pr.value }, []);
            redraw();
          } }, 'Add'))));
      }
      if (tab === 'read') body.append(newCollectionForm(null, null));
      PRIOS.forEach(([p, label]) => {
        const list = byPrio(open.filter((e) => (e.priority || 'med') === p));
        const card = el('section', { class: `mgroup prio-${p}`, 'data-card': `${tab}:${p}` }, el('h3', {}, label, el('span', { class: 'n' }, ` ${list.length}`)));
        if (tab === 'read') card.append(dropZone(`Drop papers (PDF) here: ${label.toLowerCase()} priority`, (files) => place(main().querySelector('.mine'), card.dataset.card, newEntryForm('read', files, { priority: p }, redraw)), '.pdf,application/pdf'));
        if (tab === 'other') card.append(dropZone(`Drop files here: ${label.toLowerCase()} priority`, (files) => place(main().querySelector('.mine'), card.dataset.card, newEntryForm('other', files, { priority: p }, redraw))));
        list.forEach((e) => card.append(entryRow(e, redraw, tab === 'student' ? el('span', { class: 'badge' }, e.student) : null)));
        body.append(card);
      });
    }
    const done = all.filter((e) => e.done).sort((a, b) => (b.updated || '').localeCompare(a.updated || ''));
    const hist = el('details', { class: 'history' }, el('summary', {}, `Done (${done.length})`), ...done.map((e) => entryRow(e, redraw)));
    const gone = mine.deleting.filter((x) => x.e.kind === tab);
    const deleting = gone.length ? el('section', { class: 'mdeleting' }, el('h3', {}, 'Deleting'), ...gone.map(({ e, why }) =>
      el('div', { class: 'mrow' }, el('div', { class: 'mmain' }, el('div', { class: 'mtitle' }, e.title || (e.files || [])[0] || 'note'),
        el('div', { class: 'status' }, why ? `Waiting: ${why}` : 'Deleted within about a minute (by the scheduled script)…'))))) : null;
    // The open forms of dropped files move to the new page: only they hold the files.
    main().querySelectorAll('.mgroup > .newentry.dropped').forEach((box) => place(body, box.parentElement.dataset.card, box));
    main().replaceChildren(tabs, ...(deleting ? [deleting] : []), body, hist);
    drawSide().catch(() => {});
    const watched = () => [...tree.sha].filter(([x]) => x.startsWith('personal/') || x.startsWith('delete_requests/')).join();
    setPoll(async () => {
      const before = watched();
      await loadTree();
      if (watched() !== before && !main().querySelector('.newentry input:focus, .newentry textarea:focus, .datein')) redraw();
    }, 30_000);
  }

  // ------------------------------------------------------------ Tree: the growth tree (growth.js)
  // Read papers ticked done grow their Zotero collection's branch, deadlines met grow leaves, submitted Write
  // entries bring animals. The tree is derived from Manual every time; only names and animals are stored.

  const G = window.LoopGrowth;
  const growthState = () => G.derive(mine.entries, growthDocs.tree, growthDocs.cites, new Date());
  const dayText = (d) => new Date(d + 'T00:00:00').toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  const collName = (b) => (b === 'trunk' ? 'no collection (the trunk)' : b);
  const metres = (h) => (h < 1 ? `${Math.round(h * 100)} cm` : `${h < 10 ? h.toFixed(1) : Math.round(h)} m`);

  // The trunk: what has been read, by topic (G.topicStats); the branches name the papers.
  function trunkInfo(state) {
    const st = G.topicStats(state.papers, state.today);
    if (!st.total) return el('div', {}, el('b', {}, 'The trunk'), el('div', { class: 'who' }, 'No papers read yet: tick a Read paper done.'));
    const short = (d) => new Date(d + 'T00:00:00').toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
    const named = st.topics.filter((t) => t.name !== null).length;
    return el('div', {}, el('b', {}, 'The trunk: what you have read'),
      el('div', { class: 'who' }, `${st.total} paper${st.total === 1 ? '' : 's'} in ${named} topic${named === 1 ? '' : 's'} · ${st.recent} in the last ${st.days} days`),
      el('ol', { class: 'gtopics' }, st.topics.map((t) => {
        const pct = Math.round(100 * t.share);
        const subs = t.subs.slice(0, 4).map(([n, c]) => `${n} ${c}`).join(' · ') + (t.subs.length > 4 ? ` · ${t.subs.length - 4} more` : '');
        return el('li', {}, el('i', { class: 'gbar', style: `width:${pct}%` }),
          el('b', {}, t.name === null ? 'No collection' : t.name), ` ${t.n} (${pct}%)`,
          el('span', { class: 'who' }, ` · ${t.recent} in ${st.days} d · last ${short(t.last)}`),
          subs ? el('div', { class: 'who' }, subs) : null);
      })),
      el('div', { class: 'who' }, 'Each branch names its papers: tap or hover one.'));
  }

  // What a tapped or hovered part of the tree is: the trunk (topics read), a paper's segment on a branch, a
  // collection's stub, or an animal.
  function growthInfo(state, k, id, b) {
    if ((k === 'seg' && b === 'trunk') || (k === 'branch' && id === 'trunk')) return trunkInfo(state);
    if (k === 'seg') {
      const p = state.papers.find((x) => x.id === id);
      if (!p) return null;
      return el('div', {}, el('b', {}, p.title || 'untitled paper'), paperSub(p),
        el('div', {}, `Collection: ${collName(p.branch)}`),
        b && b !== p.branch ? el('div', { class: 'who' }, `This segment is the length it added to ${b}, a collection above its own.`) : null,
        el('div', { class: 'who' }, `Read ${dayText(p.day)} · ${p.mult.toFixed(1)}x`));
    }
    if (k === 'branch') return el('div', {}, el('b', {}, id), el('div', { class: 'who' }, 'A collection with papers only in its subcollections so far.'));
    if (k === 'bird') {
      const bd = (state.birds || []).find((x) => x.id === id);
      if (!bd) return null;
      const due = dueInfo(bd.deadline);
      return el('div', {}, el('b', {}, bd.title || 'untitled'), el('div', {}, due.text),
        el('div', { class: 'who' }, bd.evil ? 'Its deadline passed: the crow sits in the tree and saddens the animals near it until the entry is done.'
          : 'A deadline flying in: it comes closer and grows as the day nears, and lands at the end of the dashed line.'),
        bd.kind ? el('a', { href: `#/manual/${bd.kind}` }, 'Open in Manual') : null);
    }
    if (k === 'creature') {
      const c = state.creatures.find((x) => x.id === id);
      if (!c) return null;
      return el('div', {}, el('b', {}, `${c.name || `An unnamed ${c.animal}`}`, el('span', { class: 'who' }, ` · ${c.animal}`)),
        el('div', {}, c.title || 'untitled'),
        el('div', { class: 'who' }, `Submitted ${dayText(c.day)}`, c.published ? ' · published' : '',
          c.doi ? ` · doi ${c.doi}` : '', c.citations != null ? ` · ${c.citations} citation${c.citations === 1 ? '' : 's'}` : c.doi ? ' · citations not counted yet' : ''));
    }
    return null;
  }

  function growthEvent(ev) {
    const t = `“${ev.title || 'untitled'}”`;
    const text = ev.kind === 'paper' ? `Read ${t}: ${collName(ev.branch)} grew${ev.mult > 1 ? ` (${ev.mult.toFixed(1)}x)` : ''}`
      : ev.kind === 'leaf' ? `${t} done by its deadline: a leaf${ev.mult > 1 ? ` (${ev.mult.toFixed(1)}x)` : ''}`
        : ev.kind === 'passed' ? `${t}'s deadline passed: the streak breaks`
          : `${t} submitted: a ${ev.animal} arrived`;
    return el('li', { class: `gev ${ev.kind}` }, text);
  }

  async function saveTreeDoc() {
    const doc = { seed: growthDocs.tree.seed || G.DEFAULT_SEED, creatures: growthDocs.tree.creatures || {} };
    growthDocs.tree = doc;
    await put('personal/tree.json', new TextEncoder().encode(JSON.stringify(doc, null, 1)), 'tree: creature names');
  }

  function creatureBox(c, redraw) {
    const name = el('input', { type: 'text', placeholder: `Name the ${c.animal}`, value: c.name || '' });
    const animal = el('select', {}, G.ANIMALS.map(([a]) => el('option', { value: a, selected: a === c.animal ? true : null }, a)));
    const st = el('div', { class: 'status' });
    return el('div', { class: 'gcreature', 'data-i': c.id },
      el('div', { class: 'who' }, c.title || 'untitled'),
      el('div', { class: 'row' }, name, animal, el('button', { class: 'primary', onclick: async () => {
        const cs = { ...(growthDocs.tree.creatures || {}) };
        cs[c.id] = { name: name.value.trim() || null, animal: animal.value };
        growthDocs.tree = { ...growthDocs.tree, creatures: cs };
        st.textContent = 'Saving…';
        try { await saveTreeDoc(); redraw(); } catch (err) { st.textContent = `Not saved: ${err.message}`; }
      } }, 'Save')), st);
  }

  // ------------------------------------------------------------ The ant farm (anthills.js), drawn under the tree
  // From state/status.json, a cross-section of the ground: LOOP the fruit pile on the surface, every other session an
  // anthill with its own anthome below, sized by its tokens since the weekly reset and lit in its role's colour; a
  // rock on a blocked anthill, ants on a working one, dark lights when stalled. Hover (tap on a phone) an anthome
  // for its usage, the food inside it for its current focus, a tunnel for its messages. Ants move with
  // requestAnimationFrame (about 20 frames a second, only while the tab shows), and stand still for people who ask
  // for reduced motion.

  const H = window.LoopHills;
  let lastStatus = null;
  const MOOD_TEXT = { working: 'working', blocked: 'blocked: waiting on you', quiet: 'stalled or stopped' };

  const fmtTok = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(Math.round(n)));

  // An agent's token usage since the weekly reset (status.json agents[].week_tokens, usage.week_start).
  function usageInfo(hl, L) {
    const u = hl.agent.week_tokens, since = (lastStatus && lastStatus.usage || {}).week_start;
    const all = L.hills.reduce((s, h) => s + Number((h.agent.week_tokens || {}).total || 0), 0);
    if (!u || !Number.isFinite(Number(u.total))) return el('div', { class: 'husage who' }, 'No token figures for this session yet.');
    const parts = [['output', u.output], ['input', u.input], ['cache writes', u.cache_write], ['cache reads', u.cache_read]]
      .filter(([, v]) => Number(v) > 0).map(([k, v]) => `${k} ${fmtTok(Number(v))}`);
    return el('div', { class: 'husage' },
      el('div', {}, el('b', {}, `${fmtTok(Number(u.total))} tokens`), ' since the weekly reset',
        all > 0 ? el('span', { class: 'who' }, ` · ${Math.round(100 * Number(u.total) / all)}% of all sessions'`) : null),
      parts.length ? el('div', { class: 'who' }, parts.join(' · ')) : null,
      el('div', { class: 'who' }, [hl.agent.context_tokens ? `context now ${fmtTok(hl.agent.context_tokens)}` : null,
        hl.agent.model ? `model ${hl.agent.model}` : null, since ? `reset ${new Date(since).toLocaleString()}` : null].filter(Boolean).join(' · ')));
  }

  // The food in an anthome: what the agent is focused on now.
  function focusInfo(hl) {
    const a = hl.agent;
    const focus = a.working_on || a.detail || a.why;
    return el('div', {},
      el('div', { class: 'arow' }, el('b', {}, `${a.name}: current focus`), el('span', { class: `badge hmood ${hl.mood}` }, MOOD_TEXT[hl.mood])),
      el('div', { class: 'adetail hfocus' }, focus || 'Nothing reported yet.'),
      a.why && a.why !== focus ? el('div', { class: 'awhy' }, a.why) : null,
      a.updated ? el('div', { class: 'who' }, `last active ${age(a.updated)} ago`) : null);
  }

  // The sky's usage figure (state/usage.json with `stale` added, see scene.js skyOf) and LOOP's pile, the tasks queued
  // for the agents (status.json usage.food: {total, per_session}), set by showTree.
  let skyUsage = null, food = null;
  const skyFigure = (u) => (u && u.pct != null ? { ...u, stale: Date.now() / 1000 - u.at > 2 * 3600 } : null);
  const sessionOf = (st) => ((st && st.usage && st.usage.limits) || []).find((l) => /session|5.?h/i.test(l.name || '')) || null;
  // Escape closes the Tree tab's pinned info line (treeEscape, set by showTree).
  let treeEscape = null;
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && treeEscape && location.hash.startsWith('#/tree')) treeEscape();
  });
  // Idle with work (status.json idle_with_work): its tasks, and when the maintainer was told.
  let taskTitles = new Map(), allTasks = [];
  const hhmm = (iso) => new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  const idleLine = (a) => (!(a.idle_with_work || []).length ? null : el('div', { class: 'idlework' },
    el('b', {}, '! Idle with work: '), a.idle_with_work.map((id) => `${id} ${taskTitles.get(id) || ''}`.trim()).join('; '),
    el('div', { class: 'who' }, a.maintenance_alerted ? `Maintenance alerted at ${hhmm(a.maintenance_alerted)}` : 'Maintenance not alerted yet',
      ' · ', el('a', { href: '#/tasks' }, 'The task list'))));
  // The maintainer's dung beetle (anthills.js L.beetle, from status.json usage.maintainer): who it is working with, why,
  // since when and how the ledger knows, and its tasks under way.
  const BEETLE_SOURCE = { said: 'it said so (loop maintenance at)', message: 'its last message', task: 'the last task it added',
    alert: 'the last idle alert it was sent', default: 'nothing recent: it waits at LOOP' };
  function beetleInfo(bt) {
    const a = bt.agent, doing = allTasks.filter((t) => t.for === a.name && t.status === 'doing');
    return el('div', {},
      el('div', { class: 'arow' }, el('b', {}, a.name), a.state ? el('span', { class: `badge hmood ${H.moodOf(a)}` }, MOOD_TEXT[H.moodOf(a)]) : null,
        el('span', { class: 'who' }, ' · the maintainer, a dung beetle')),
      el('div', { class: 'adetail beetleat' }, `Working with ${bt.at || 'LOOP'}`, bt.why ? `: ${bt.why}` : ''),
      el('div', { class: 'who' }, `From ${BEETLE_SOURCE[bt.source] || 'the ledger'}`, bt.since ? `, ${age(bt.since)} ago` : ''),
      doing.length ? el('div', { class: 'alinks' }, 'Doing: ', doing.map((t) => `${t.id} ${t.title}`).join('; ')) : null,
      a.why ? el('div', { class: 'awhy' }, a.why) : null);
  }
  // GOD's badger (anthills.js L.badger): what it is, its latest profile, its open questions and other open entries
  // (H.godEntries over index.json) and its tasks under way.
  function badgerInfo(bd) {
    const a = bd.agent, g = H.godEntries(index.items, a.name), doing = allTasks.filter((t) => t.for === a.name && t.status === 'doing');
    const link = (it) => el('a', { href: `#/item/${it.id}`, class: 'alink' + (it.blocking_now ? ' blocking' : '') }, el('b', {}, it.id), ` ${(it.title || '').slice(0, 80)}`);
    return el('div', {},
      el('div', { class: 'arow' }, el('b', {}, a.name), a.state ? el('span', { class: `badge hmood ${H.moodOf(a)}` }, MOOD_TEXT[H.moodOf(a)]) : null,
        el('span', { class: 'who' }, ' · GOD, a badger: profiles the agent setup and asks two ideas a day')),
      el('div', { class: 'alinks badgerprofile' }, 'Latest profile: ', g.profile ? link(g.profile) : 'none posted yet'),
      el('div', { class: 'alinks badgerqs' }, g.questions.length ? ['Open questions: ', ...g.questions.map(link)] : 'No open questions'),
      g.open.length ? el('div', { class: 'alinks' }, 'Also open: ', ...g.open.map(link)) : null,
      doing.length ? el('div', { class: 'alinks' }, 'Doing: ', doing.map((t) => `${t.id} ${t.title}`).join('; ')) : null,
      a.updated ? el('div', { class: 'who' }, `last active ${age(a.updated)} ago`) : null);
  }
  // The triage owl (anthills.js L.owl): what it is, the Issues tab's counts, its open entries and tasks under way.
  function owlInfo(ow) {
    const a = ow.agent, c = (issuesDoc && issuesDoc.counts) || {};
    const doing = allTasks.filter((t) => t.for === a.name && t.status === 'doing');
    const mine = index.items.filter((it) => it.from && it.from.name === a.name && isOpen(it));
    const link = (it) => el('a', { href: `#/item/${it.id}`, class: 'alink' + (it.blocking_now ? ' blocking' : '') }, el('b', {}, it.id), ` ${(it.title || '').slice(0, 80)}`);
    return el('div', {},
      el('div', { class: 'arow' }, el('b', {}, a.name), a.state ? el('span', { class: `badge hmood ${H.moodOf(a)}` }, MOOD_TEXT[H.moodOf(a)]) : null,
        el('span', { class: 'who' }, ' · the triage owl: sorts GitHub issues into the next release or a later version')),
      el('div', { class: 'alinks owlissues' }, el('a', { href: '#/issues', class: 'alink' + (c.needs_review ? ' blocking' : '') },
        issuesDoc ? `${c.needs_review || 0} need your review, ${c.untriaged || 0} untriaged, ${c.open || 0} open` : 'No issues synced yet'), ' · Issues tab'),
      mine.length ? el('div', { class: 'alinks' }, 'Open entries: ', ...mine.map(link)) : null,
      doing.length ? el('div', { class: 'alinks' }, 'Doing: ', doing.map((t) => `${t.id} ${t.title}`).join('; ')) : null,
      a.updated ? el('div', { class: 'who' }, `last active ${age(a.updated)} ago`) : null);
  }
  // When the beetle has moved to another session since this device last drew it (loop.tree.beetle: {at, x}), it
  // walks along the gallery from there (4 blocks a second, facing its way).
  function walkBeetle(view) {
    const g = view.querySelector('.beetle');
    if (!g) return;
    const { at, x, y, s } = { at: g.dataset.at, x: +g.dataset.x, y: +g.dataset.y, s: +g.dataset.s };
    let from = null;
    try { from = JSON.parse(safeGet('loop.tree.beetle') || 'null'); } catch (e) { /* unreadable: no walk */ }
    safeSet('loop.tree.beetle', JSON.stringify({ at, x }));
    if (!from || from.at === at || !Number.isFinite(from.x) || Math.abs(from.x - x) < 0.5
      || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const dir = x < from.x ? -1 : 1;
    const pose = (bx) => `translate(${bx}px, ${y}px) scale(${dir * s}, ${s})`;
    g.style.transform = pose(from.x);
    g.getBoundingClientRect();                       // start from there before the transition
    g.style.transition = `transform ${Math.min(12, Math.max(2, Math.abs(x - from.x) / 4)).toFixed(1)}s linear`;
    g.style.transform = pose(x);
    g.addEventListener('transitionend', () => { g.style.transition = ''; g.style.transform = ''; }, { once: true });
  }
  const foodLine = (fd) => el('div', { class: 'ausage food' },
    fd && fd.total ? `${fd.total} task${fd.total === 1 ? '' : 's'} queued for the agents (${Object.entries(fd.per_session || {}).map(([n, k]) => `${n} ${k}`).join(', ')})`
      : 'Nothing queued: give them something to do',
    el('div', { class: 'who' }, 'The pile is the food ready for the agents: their tasks to do or under way. ',
      el('a', { href: '#/tasks' }, 'The task list')));
  const resetsText = (r) => String(r || '').replace(/\s*\(.*\)$/, '').replace(',', '');
  // The sun's (by night the moon's or the lamp's) panel: every usage figure the loop has.
  function skyInfo() {
    const u = skyUsage, sk = SC.skyOf(u);
    if (!u) return el('div', {}, el('b', {}, 'Usage'), el('div', { class: 'who' }, 'No weekly figure from the usage guard yet.'));
    const limits = ((lastStatus && lastStatus.usage && lastStatus.usage.limits) || []);
    const row = (k, v, cls) => el('div', { class: 'srow' + (cls ? ` ${cls}` : '') }, el('span', { class: 'who' }, k), ' ', v);
    return el('div', { class: 'skyinfo' },
      el('div', { class: 'ausage' + (u.stale ? ' stale' : '') },
        u.stale ? `Weekly usage unknown (last ${Math.round(u.pct)}%, ${age(new Date(u.at * 1000).toISOString())} ago)` : `Weekly usage ${Math.round(u.pct)}%`,
        u.resets ? ` · resets ${resetsText(u.resets)}` : ''),
      limits.length ? el('div', { class: 'slimits' }, limits.map((l) => row(l.name, `${l.pct}%${l.resets ? ` · resets ${resetsText(l.resets)}` : ''}`, 'session'))) : null,
      row('Hold', u.held ? 'on: messages, answers and papers wait for the reset (Urgent ones still go)' : `off (it starts at ${SC.SUN_PCT}%)`),
      row('Guard', u.override ? 'overridden (usage-guard off): sessions run past the limit' : 'on'),
      row('Woken by Urgent messages', (u.woken || []).length ? u.woken.join(', ') : 'none'),
      el('div', { class: 'who' }, sk.night ? (sk.lamp ? 'Night, with a lamp lit: the guard is overridden or an Urgent message went out.' : 'Night: usage is held until the weekly reset.')
        : `The sun rises at 0% on the left and sets at ${SC.SUN_PCT}% on the right; night after that. The cloud is the 5-hour usage: `
          + 'beside the sun at 0%, covering it at 100%, the sky darker as it fills.'));
  }
  function hillInfo(hl, L, tapped) {
    const a = hl.agent;
    const titles = new Map(index.items.map((x) => [x.id, x.title]));
    const link = (id, title) => el('a', { href: `#/item/${id}`, class: 'alink' }, el('b', {}, id), title ? ` ${String(title).slice(0, 80)}` : '');
    return el('div', {},
      el('div', { class: 'arow' }, el('b', {}, a.name), el('span', { class: `badge hmood ${hl.mood}` }, MOOD_TEXT[hl.mood]),
        el('span', { class: 'who' }, hl.kind === 'food' ? ' · the food source (LOOP)' : ` · ${H.ROLE_TEXT[hl.role]} anthome`)),
      hl.asleep != null ? el('div', { class: 'who hsleep' }, hl.asleep ? 'Asleep: the usage hold is on until the reset.'
        : 'Awake: woken by an urgent message, while its session works.') : null,
      hl.kind === 'food' ? foodLine(food) : null,
      idleLine(a),
      L ? usageInfo(hl, L) : null,
      a.items && a.items.length ? el('div', { class: 'alinks' }, hl.mood === 'blocked' ? 'Waiting on: ' : 'Will need: ',
        a.items.map((id) => link(id, titles.get(id)))) : null,
      a.why && !(a.items && a.items.length) ? el('div', { class: 'awhy' }, a.why) : null,
      a.working_on ? el('div', { class: 'adetail' }, el('span', { class: 'who' }, hl.mood === 'working' ? 'Working on: ' : 'Last: '), a.working_on) : null,
      (a.recent || []).length ? el('details', { class: 'arecent' }, el('summary', {}, `Its entries (${a.recent.length})`),
        el('div', { class: 'alinks' }, a.recent.map((x) => link(x.id, x.title)))) : null,
      el('div', { class: 'who' }, a.updated ? `last active ${age(a.updated)} ago` : ''),
      a.job ? messageBox(a, tapped) : null);
  }

  // A path's messages, newest first, one at a time: ◀ steps back to older ones, ▶ forward again.
  function pathInfo(pa) {
    const box = el('div', {});
    let k = 0;
    const draw = () => {
      const m = pa.msgs[k];
      const older = el('button', { class: 'ghost hnav', title: 'older message', disabled: k >= pa.msgs.length - 1 ? true : null, onclick: () => { k++; draw(); } }, '◀ older');
      const newer = el('button', { class: 'ghost hnav', title: 'newer message', disabled: k === 0 ? true : null, onclick: () => { k--; draw(); } }, 'newer ▶');
      box.replaceChildren(
        el('div', { class: 'arow' }, el('b', {}, `${pa.a} ↔ ${pa.b}`),
          el('span', { class: 'who' }, ` · ${pa.count} of the last 50 messages (${pa.ab} from ${pa.a}, ${pa.ba} from ${pa.b})`)),
        m ? el('div', { class: 'hmsg' },
          el('div', { class: 'who' }, `${m.from} → ${m.to} · ${new Date(m.at).toLocaleString()} (${age(m.at)} ago)`),
          el('div', { class: 'hmsgtext' }, m.text || '(no text)')) : el('p', { class: 'who' }, 'No messages to show.'),
        pa.msgs.length > 1 ? el('div', { class: 'row hmsgnav' }, older, el('span', { class: 'who' }, `${k + 1} of ${pa.msgs.length}`), newer) : null);
    };
    draw();
    return box;
  }

  let hillsFrame = 0;
  function animateAnts(view, hills, paths) {
    cancelAnimationFrame(hillsFrame);
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const ants = [...view.querySelectorAll('.ant:not([data-still])')].map((g) => ({ g, hl: g.dataset.p != null ? paths[+g.dataset.p] : hills[+g.dataset.h], k: +g.dataset.a }));
    if (!ants.length) return;
    let last = 0;
    const step = (now) => {
      if (!view.isConnected) return;
      hillsFrame = requestAnimationFrame(step);
      if (now - last < 50 || document.hidden) return;
      last = now;
      for (const a of ants) a.g.setAttribute('transform', H.antPose(H.antAt(a.hl, a.k, now / 1000)));
    };
    hillsFrame = requestAnimationFrame(step);
  }

  // ------------------------------------------------------------ Tree: the growth tree on the ant farm (scene.js)
  // One drawing: the tree stands in a gap on the surface between LOOP's fruit pile and the first anthill to its right,
  // the sessions' anthills around them, their shafts down to the anthomes. The view is a camera over it (sceneCam, in farm blocks; kept across
  // redraws until Reset): Ctrl+wheel or a trackpad pinch zooms toward the pointer, a mouse drag pans, Shift+wheel
  // (or a sideways swipe) pans sideways; on a phone two fingers pinch and pan, and one finger scrolls the page.
  // It opens on the anthills and the trunk's foot; the tree is above, a drag (or "Whole tree") away.

  const SC = window.LoopScene;
  let treePinnedAgent = null;                   // the agent whose anthome was tapped last (kept across redraws)
  let sceneCam = null, sceneDraw = null;
  let sdrag = null, sdragged = false;           // a mouse drag in progress, and whether the last one moved
  window.addEventListener('pointermove', (ev) => {
    if (!sdrag) return;
    if (Math.abs(ev.clientX - sdrag.x0) + Math.abs(ev.clientY - sdrag.y0) > 4) sdrag.moved = true;
    sdrag.pan(ev.clientX - sdrag.x, ev.clientY - sdrag.y);
    sdrag.x = ev.clientX; sdrag.y = ev.clientY;
  });
  window.addEventListener('pointerup', () => { sdragged = !!(sdrag && sdrag.moved); sdrag = null; });
  window.addEventListener('resize', () => { if (sceneDraw) sceneDraw(); });

  function sceneViewer(sc, show) {
    const view = el('div', { class: 'gview scene' });
    view.innerHTML = sc.svg;
    const svgEl = view.querySelector('svg');
    svgEl.setAttribute('preserveAspectRatio', 'xMidYMid meet');
    const size = () => ({ W: view.clientWidth || 1, H: view.clientHeight || 1 });
    const sprout = svgEl.querySelector('.sprout');
    // The closest zoom: 12 blocks across, or a small (young) tree's own frame, so it can be seen up close.
    const narrowest = () => Math.min(12, 0.9 * (sc.tree.x1 - sc.tree.x0));
    const widest = () => { const { W, H } = size(); return 1.1 * Math.max(sc.box.x1 - sc.box.x0, (sc.box.y1 - sc.box.y0) * W / H); };
    // A box shown whole: centred across, its foot at the view's foot.
    const frame = (b) => {
      const { W, H } = size();
      const w = Math.min(widest(), Math.max(b.x1 - b.x0, (b.y1 - b.y0) * W / H));
      return { x: (b.x0 + b.x1) / 2 - w / 2, y: b.y1 - w * H / W, w };
    };
    const draw = () => {
      if (!view.isConnected) return;
      const { W, H } = size(), b = sc.box, c = sceneCam;
      c.w = Math.max(narrowest(), Math.min(widest(), c.w));
      const h = c.w * H / W;
      // Across: inside the scene, or centred on it when wider. Up and down: never below the farm's floor, and the
      // top no higher than the tree's unless the view is taller than the scene.
      c.x = c.w >= b.x1 - b.x0 ? (b.x0 + b.x1 - c.w) / 2 : Math.max(b.x0, Math.min(b.x1 - c.w, c.x));
      c.y = Math.max(Math.min(b.y0, b.y1 - h), Math.min(b.y1 - h, c.y));
      svgEl.setAttribute('viewBox', [c.x, c.y, c.w, h].map((v) => Math.round(v * 100) / 100).join(' '));
      // A young tree's marker ("tree: 7 cm ↓", ~12 blocks wide) points it out in the farm view; zoomed in, the tree is seen.
      if (sprout) sprout.style.display = c.w < 20 ? 'none' : '';
    };
    const zoomAt = (k, px, py) => {               // k > 1 zooms in, about the point (px, py) of the view
      const { W, H } = size(), c = sceneCam;
      if (px == null) { px = W / 2; py = H / 2; }
      const u = c.w / W, wx = c.x + px * u, wy = c.y + py * u;
      c.w = Math.max(narrowest(), Math.min(widest(), c.w / k));
      c.x = wx - px * c.w / W; c.y = wy - py * c.w / W;
      draw();
    };
    const pan = (dx, dy) => { const u = sceneCam.w / size().W; sceneCam.x -= dx * u; sceneCam.y -= dy * u; draw(); };
    const at = (ev) => { const r = view.getBoundingClientRect(); return [ev.clientX - r.left, ev.clientY - r.top]; };
    view.addEventListener('wheel', (ev) => {
      const px = ev.deltaMode === 1 ? 40 : ev.deltaMode === 2 ? 400 : 1;
      if (ev.ctrlKey) { ev.preventDefault(); zoomAt(Math.exp(-ev.deltaY * px * 0.0025), ...at(ev)); }
      else if (ev.shiftKey) { ev.preventDefault(); pan(-(ev.deltaX || ev.deltaY) * px, 0); }
      else if (Math.abs(ev.deltaX) > Math.abs(ev.deltaY)) { ev.preventDefault(); pan(-ev.deltaX * px, 0); }
    }, { passive: false });
    view.addEventListener('pointerdown', (ev) => {
      if (ev.pointerType !== 'mouse' || ev.button !== 0) return;
      sdrag = { x0: ev.clientX, y0: ev.clientY, x: ev.clientX, y: ev.clientY, moved: false, pan };
    });
    let pinch = null;                              // two fingers: their midpoint and spread on the last move
    const fingers = (ev) => {
      const r = view.getBoundingClientRect(), [a, b] = ev.touches;
      return { x: (a.clientX + b.clientX) / 2 - r.left, y: (a.clientY + b.clientY) / 2 - r.top,
        d: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) || 1 };
    };
    const touch = (ev) => {
      if (ev.touches.length !== 2) { pinch = null; return; }
      ev.preventDefault();
      const p = fingers(ev);
      if (pinch) { zoomAt(p.d / pinch.d, p.x, p.y); pan(p.x - pinch.x, p.y - pinch.y); }
      pinch = p;
    };
    for (const t of ['touchstart', 'touchmove', 'touchend', 'touchcancel']) view.addEventListener(t, touch, { passive: false });
    // A young tree's papers are a few pixels wide on screen: the nearest tree target within REACH px (a finger's or
    // a pointer's width) is picked, over the farm's and the sky's (the sun's tap box, with its cloud, can reach the
    // tree's side). The young tree's marker keeps its own tap (it zooms to the tree).
    const pick = (ev) => {
      const direct = ev.target.closest('[data-k]');
      if (direct && (direct.dataset.k === 'sprout' || direct.closest('.tree'))) return direct;
      const reach = ev.pointerType === 'mouse' ? 12 : 22;
      let best = null, bd = reach;
      svgEl.querySelectorAll('.tree .hits [data-k]').forEach((n) => {
        const b = n.getBoundingClientRect();
        const d = Math.hypot(Math.max(b.left - ev.clientX, 0, ev.clientX - b.right), Math.max(b.top - ev.clientY, 0, ev.clientY - b.bottom));
        if (d <= bd) { best = n; bd = d; }
      });
      return best || direct;
    };
    svgEl.addEventListener('pointermove', (ev) => { if (ev.pointerType === 'mouse') show(pick(ev)); });
    svgEl.addEventListener('click', (ev) => {
      if (sdragged) { sdragged = false; return; }
      const t = pick(ev);
      if (t && t.dataset.k === 'sprout') { goto(sc.tree); return; }     // a young tree's marker: zoom to the tree
      show(t, true);
    });
    const goto = (b) => { sceneCam = frame(b); draw(); };
    const zoom = el('div', { class: 'gzoom' },
      el('button', { class: 'ghost', title: 'zoom in', onclick: () => zoomAt(1.5) }, '+'),
      el('button', { class: 'ghost', title: 'zoom out', onclick: () => zoomAt(1 / 1.5) }, '−'),
      el('button', { class: 'ghost', title: 'the whole tree', onclick: () => goto(sc.tree) }, 'Whole tree'),
      el('button', { class: 'ghost', title: 'back to the anthills and the trunk', onclick: () => goto(sc.home) }, 'Reset'));
    // The view fills the screen below its top (at least 260 px); the camera starts on the anthills.
    const start = () => {
      const top = view.getBoundingClientRect().top + window.scrollY;
      view.style.height = `${Math.max(260, Math.round(window.innerHeight - top - 10))}px`;
      if (!sceneCam) sceneCam = frame(sc.home);
      draw();
    };
    sceneDraw = start;
    return { el: el('div', { class: 'gwrap' }, view, zoom), view, start };
  }

  async function showTree() {
    await useTree();
    const has = (p) => tree.paths.has(p);
    const [st, msgs, gu] = await Promise.all([has('state/status.json') ? getJSON('state/status.json').catch(() => null) : null,
      has('state/messages.json') ? getJSON('state/messages.json').catch(() => null) : null,
      has('state/usage.json') ? getJSON('state/usage.json').catch(() => null) : null,
      index.items.length ? null : refreshIndex(), loadMine(), loadIssues()]);
    lastStatus = st;
    const agents = (st && st.agents) || [];
    const state = growthState();
    const redraw = () => showTree();
    const hint = 'Tap or hover the sun or moon (usage), the trunk (the topics you have read), a branch (its papers), an animal, a bird (a deadline), an anthome (its usage), the food in it (its focus) or a tunnel (its messages).';
    const info = el('div', { class: 'ginfo hinfo' }, el('span', { class: 'who' }, hint));
    const names = safeGet('loop.tree.names') === '1';
    // The sky is the weekly usage (the usage guard's figure, published by `loop status`; faded when over 2 h old): the sun
    // by day, night while held or past 95%, a lamp when the guard is overridden or an Urgent message woke a session.
    skyUsage = skyFigure(gu);
    const sky = SC.skyOf(skyUsage), night = sky.night;
    if (tree.paths.has('state/tasks.json')) {
      allTasks = await getJSON('state/tasks.json').catch(() => []);
      taskTitles = new Map(allTasks.map((t) => [t.id, t.title]));
    }
    // LOOP's food pile is the tasks queued for the agents (the ledger's task list, published by `loop status`).
    food = (st && st.usage && st.usage.food) || null;
    // The 5-hour usage (status.json usage.limits "Session") is a cloud over the sun; the sky turns overcast as it fills.
    const session = sessionOf(st);
    const sc = SC.scene(state, agents, { messages: msgs, branchNames: names, t: performance.now() / 1000, usage: skyUsage, food, session,
      maintainer: (st && st.usage && st.usage.maintainer) || null });
    const L = sc.L;
    // Hover or tap: the info line. Every segment of the same paper lights up. A tap pins it, so the mouse can cross
    // the scene to its buttons; a tap on open ground unpins it.
    let shown = null, pinned = false;
    const show = (t, tapped) => {
      if (pinned && !tapped) return;
      if (tapped) treePinnedAgent = t && t.dataset.k === 'hill' ? (L.hills[+t.dataset.i] || {}).agent?.name || null : null;
      if (!t && tapped) {                           // a tap on open ground clears the info line
        shown = null; pinned = false;
        viewer.view.querySelectorAll('.hits .on').forEach((n) => n.classList.remove('on'));
        info.classList.remove('on');
        info.replaceChildren(el('span', { class: 'who' }, hint));
        return;
      }
      if (!t || (t === shown && !tapped)) return;
      const k = t.dataset.k, i = t.dataset.i;
      const tree_ = ['seg', 'branch', 'creature', 'bird'].includes(k);
      const body = k === 'sky' ? skyInfo() : tree_ ? growthInfo(state, k, i, t.dataset.b)
        : k === 'path' ? pathInfo(L.paths[+i]) : k === 'beetle' ? beetleInfo(L.beetle) : k === 'badger' ? badgerInfo(L.badger) : k === 'owl' ? owlInfo(L.owl) : k === 'food' ? focusInfo(L.hills[+i]) : k === 'hill' ? hillInfo(L.hills[+i], L, !!tapped) : null;
      if (!body) return;
      shown = t; pinned = !!tapped;
      viewer.view.querySelectorAll('.hits .on').forEach((n) => n.classList.remove('on'));
      const lit = t.dataset.b === 'trunk' && (k === 'seg' || k === 'branch') ? '.hits [data-b="trunk"]'      // the whole trunk
        : k === 'seg' ? `.hits [data-k="seg"][data-i="${CSS.escape(i)}"]:not([data-b="trunk"])` : null;   // the paper, on the branches
      (lit ? viewer.view.querySelectorAll(lit) : [t]).forEach((n) => n.classList.add('on'));
      info.replaceChildren(body);
      info.classList.add('on');
    };
    const viewer = sceneViewer(sc, show);
    treeEscape = () => show(null, true);
    const box = el('input', { type: 'checkbox' });
    box.checked = names;
    box.addEventListener('change', () => { safeSet('loop.tree.names', box.checked ? '1' : null); redraw(); });
    const stat = (k, v) => el('div', { class: 'gstat' }, el('b', {}, v), el('span', {}, k));
    const moods = ['blocked', 'working', 'quiet'].map((m) => [m, agents.filter((a) => H.moodOf(a) === m).length]);
    const head = el('section', { class: 'ghead' },
      stat('stage', state.stage), stat('tall', metres(state.height)),
      stat(`day${state.streak === 1 ? '' : 's'} in a row`, String(state.streak)),
      stat('multiplier now', `${state.mult.toFixed(1)}x`),
      stat('papers', String(state.papers.length)), stat('leaves', String(state.leaves.length)),
      ...(agents.length ? moods.map(([m, n]) => stat(m === 'quiet' ? 'stalled' : m, String(n))) : []));
    const legend = el('div', { class: 'hlegend' },
      el('span', {}, el('b', {}, 'Lights'), ' ', ...H.ROLE_ORDER.filter((r) => r !== 'loop').map((r) =>
        el('span', { class: 'hlight' }, el('i', { style: `background:${H.LIGHTS[r]}` }), H.ROLE_TEXT[r]))),
      el('span', {}, el('b', {}, 'Size'), ' tokens since the weekly reset'), el('span', {}, el('b', {}, 'Rock'), ' blocked on you'),
      el('span', {}, el('b', {}, 'Ants'), ' working'), el('span', {}, el('b', {}, 'Dark'), ' stalled'),
      el('span', {}, el('b', {}, 'Fruit'), ' LOOP\'s pile at the tree\'s foot: the tasks queued for the agents; in a home, its focus'),
      el('span', {}, el('b', {}, 'Tunnels'), ' messages between them (last 50)'),
      el('span', {}, el('b', {}, '!'), ' idle with work: a task to do, neither working nor blocked (the maintainer is told)'),
      L.beetle ? el('span', {}, el('b', {}, 'Beetle'), ' the maintainer, underground at the session it is working with') : null,
      L.badger ? el('span', {}, el('b', {}, 'Badger'), ' GOD, at the left: its profile of the agent setup and its questions') : null,
      L.owl ? el('span', {}, el('b', {}, 'Owl'), ' the issue triage agent, at the right: GitHub issues to triage and those needing your review') : null,
      el('span', {}, el('b', {}, 'Birds'), ' deadlines: nearer and bigger as they come due; a passed one is a crow in the tree'),
      el('span', {}, el('b', {}, 'Sun'), ` weekly usage, rising at 0% on the left and setting at ${SC.SUN_PCT}% on the right`),
      night ? el('span', {}, el('b', {}, 'Night'), sky.held ? ' usage held until the reset: z\'s asleep; an urgent message wakes its agent'
        : ` over ${SC.SUN_PCT}% of the weekly usage`) : null,
      sky.lamp ? el('span', {}, el('b', {}, 'Lamp'), ' the guard is overridden or an Urgent message went out') : null);
    const log = el('ol', { class: 'glog' }, state.events.slice(0, 40).map(growthEvent));
    const more = state.events.length > 40 ? el('button', { class: 'link', onclick: () => {
      log.replaceChildren(...state.events.map(growthEvent)); more.remove();
    } }, `Show all ${state.events.length}`) : null;
    const animals = state.creatures.length
      ? el('details', { class: 'pextra ganimals', open: state.creatures.some((c) => !c.name) ? true : null },
        el('summary', {}, `Animals (${state.creatures.length})`), ...state.creatures.map((c) => creatureBox(c, redraw)))
      : el('p', { class: 'who' }, 'Animals arrive when a Write entry is ticked Submitted.');
    main().replaceChildren(head,
      el('div', { class: 'row gtools' }, el('label', { class: 'wstate' }, box, 'Show branch names'), el('span', { class: 'grow' }),
        el('span', { class: 'who' }, 'Drag to move, Ctrl+wheel or pinch to zoom (two fingers on a phone).')),
      viewer.el, info, legend,
      el('p', { class: 'who' }, 'A good day: a paper read and no deadline passed. Each good day in a row adds 0.2x, up to 2x.'),
      animals,
      el('section', { class: 'gloghead' }, el('h3', {}, 'Growth'), state.events.length ? log : el('p', { class: 'empty' }, 'Nothing has grown yet: tick a Read paper done.'), more),
      st ? el('p', { class: 'foot' }, `Agents as of ${new Date(st.generated).toLocaleString()} · refreshed every 2 min by the loop`) : null);
    viewer.start();
    // An anthome tapped before this redraw (a poll, coming back to the tab) stays open, with its message box.
    const again = treePinnedAgent ? L.hills.findIndex((h) => h.agent && h.agent.name === treePinnedAgent) : -1;
    if (again >= 0) show(viewer.view.querySelector(`.hits [data-k="hill"][data-i="${again}"]`), true);
    animateAnts(viewer.view, L.hills, L.paths);
    walkBeetle(viewer.view);
    const key = () => [...tree.sha].filter(([x]) => x.startsWith('personal/') || ['state/citations.json', 'state/status.json', 'state/messages.json', 'state/usage.json'].includes(x)).join();
    const before = key();
    setPoll(async () => {
      await loadTree();
      if (key() !== before && location.hash.startsWith('#/tree') && !main().querySelector('.gcreature input:focus')
        && !info.querySelector('details[open], .hmsg')) redraw();
    }, 60_000);
  }

  // Wide screens: the tree, small, in a right-hand panel on every page, scrolled to its foot.
  const wide = () => matchMedia('(min-width: 1100px)').matches;
  async function drawSide() {
    const side = $('#gside');
    if (!wide() || !cfg.token || /^#\/(tree|hills|settings)/.test(location.hash)) {
      side.hidden = true;
      document.body.classList.remove('with-side');
      if (cfg.token && !mineLoaded) await loadMine();        // so the first Mine, Tree or Hills opens at once
      return;
    }
    if (!mineLoaded) await loadMine();
    const state = growthState();
    const pic = el('a', { class: 'gmini', href: '#/tree', title: 'Open the tree' });
    pic.innerHTML = G.svg(state, { mini: true });
    side.replaceChildren(el('div', { class: 'gsidehead' }, el('a', { href: '#/tree' }, 'Tree'),
      el('span', { class: 'who' }, ` ${state.stage} · ${metres(state.height)}`,
        state.streak ? ` · ${state.streak} d · ${state.mult.toFixed(1)}x` : '')), pic);
    side.style.top = `${$('header.bar').offsetHeight}px`;
    side.hidden = false;
    document.body.classList.add('with-side');
    pic.scrollTop = pic.scrollHeight;
  }

  // Status: upcoming deadlines from Manual (open entries due within 14 days, or overdue).
  function deadlinesCard() {
    const soon = mine.entries.filter((e) => !e.done && e.deadline).map((e) => ({ e, d: dueInfo(e.deadline) }))
      .filter((x) => x.d.days <= 14).sort((a, b) => a.d.days - b.d.days);
    const label = Object.fromEntries(MINE_TABS);
    return el('section', { class: 'status-card deadlines' }, el('h3', {}, 'Upcoming deadlines ', el('span', { class: 'n' }, String(soon.length))),
      soon.length ? soon.map(({ e, d }) => el('a', { class: `dline ${d.level}`, href: `#/manual/${e.kind}` },
        el('b', {}, d.text), ' ', e.title || (e.files || [])[0] || 'note',
        el('span', { class: 'who' }, ` · ${label[e.kind]}${e.student ? ' · ' + e.student : ''}`)))
        : el('p', { class: 'empty' }, 'Nothing due in the next 14 days.'));
  }

  function showSettings(msg) {
    clearInterval(poller);
    const token = el('input', { type: 'password', autocomplete: 'off', placeholder: 'github_pat_…', value: cfg.token });
    const repo = el('input', { type: 'text', placeholder: 'owner/name', value: cfg.repo });
    const branch = el('input', { type: 'text', value: cfg.branch });
    main().replaceChildren(el('section', { class: 'settings' },
      el('h2', {}, 'Sign in'),
      msg ? el('p', { class: 'warn' }, msg) : null,
      el('p', {}, 'A fine-grained GitHub token with access to the loop repo only (Contents: read and write). ',
        'It stays in this browser.'),
      el('label', {}, 'Token', token), el('label', {}, 'Repository', repo), el('label', {}, 'Branch', branch),
      el('div', { class: 'row' },
        el('button', { class: 'primary', onclick: () => {
          safeSet('loop.token', token.value.trim());
          safeSet('loop.repo', repo.value.trim());
          safeSet('loop.branch', branch.value.trim() || 'main');
          location.hash = '#/list';
          route();
        } }, 'Save'),
        el('button', { class: 'ghost', onclick: () => { ['loop.token', 'loop.repo', 'loop.branch'].forEach((k) => safeSet(k, null)); showSettings('Signed out.'); } }, 'Sign out'))));
  }

  // quiet: a redraw after the background tree reload, which keeps the scroll position.
  // Over the weekly limit (the usage guard tripped; state/usage.json "held"): a banner on every tab. What Finbar sends
  // is still saved; the loop delivers it after the reset. Send buttons stay enabled.
  let heldNow = false;
  async function drawHeld() {
    const box = $('#held');
    const u = tree.paths.has('state/usage.json') ? await getJSON('state/usage.json').catch(() => null) : null;
    const was = heldNow;
    heldNow = !!(u && u.held);
    box.hidden = !heldNow;
    if (was !== heldNow && location.hash.startsWith('#/status')) route({ quiet: true });   // show or hide the Urgent ticks
    if (u && u.held) {
      box.textContent = `Weekly usage at ${Math.round(u.pct)}%: messages, answers and papers are saved and reach the agents `
        + `after the reset${u.resets ? ` (${String(u.resets).replace(/\s*\(.*\)$/, '')})` : ''}.`;
    }
    // The header's sun (moon at night) and cloud, on every tab; a tap opens the same usage panel as the Tree's sky.
    const st = tree.paths.has('state/status.json') ? await getJSON('state/status.json').catch(() => null) : null;
    if (st) lastStatus = st;
    skyUsage = skyFigure(u);
    const svg = SC.barSky(skyUsage, sessionOf(lastStatus), NARROW.matches);
    const btn = $('#barsky');
    btn.hidden = !svg;
    btn.innerHTML = svg;
    if (!$('#skypop').hidden) $('#skypop').replaceChildren(skyInfo());
  }
  function toggleSkyPop(open) {
    const pop = $('#skypop'), btn = $('#barsky');
    open = open ?? pop.hidden;
    if (open) {
      pop.replaceChildren(skyInfo());
      pop.style.top = `${$('header.bar').getBoundingClientRect().bottom}px`;
    }
    pop.hidden = !open;
    btn.setAttribute('aria-expanded', String(open));
  }
  // A phone's bar (style.css max-width 480px) gets the compact sky: its two figures one above the other.
  const NARROW = window.matchMedia('(max-width: 480px)');
  NARROW.addEventListener('change', () => {
    const svg = SC.barSky(skyUsage, sessionOf(lastStatus), NARROW.matches);
    if (svg) $('#barsky').innerHTML = svg;
  });
  $('#barsky').addEventListener('click', (e) => { e.stopPropagation(); toggleSkyPop(); });
  document.addEventListener('click', (e) => { if (!$('#skypop').hidden && !e.target.closest('#skypop')) toggleSkyPop(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#skypop').hidden) toggleSkyPop(false); });
  window.addEventListener('hashchange', () => toggleSkyPop(false));

  // ------------------------------------------------------------ message bar (msgbar.js)
  // Under the header on every screen but Settings. To LOOP by default, or a running session; the screen's context goes
  // with it as a chip (removed with its ×, back on the next screen). The last message's state comes from its receipt.
  let barBoard = null;                   // the board tab and half the list drew
  let barSelected = null;                // the entry last selected on a list (its quick menu)
  let barEl = null;
  const BAR_SENT = 'loop.bar.sent';
  const BAR_DRAFT = 'bar.message';

  function barContext() {
    const h = location.hash.replace(/^#\/?/, '').split('/');
    if (h[0] === 'research' && h[1]) return LoopMsgBar.contextOf(location.hash, barBoard, { id: h[1] });
    const id = h[0] === 'item' ? h[1] : ['', 'list'].includes(h[0]) ? barSelected : null;
    const row = id ? index.items.find((x) => x.id === id) : null;
    return LoopMsgBar.contextOf(location.hash, barBoard, id ? { id, title: row && row.title, section: row && row.section } : null);
  }

  function buildBar(host) {
    const to = el('select', { class: 'mb-to', title: 'Send to', 'aria-label': 'Send to' });
    const ta = el('textarea', { class: 'mb-text', rows: 1, autocomplete: 'off', 'aria-label': 'Message' });
    const grow = () => { ta.style.height = 'auto'; ta.style.height = `${Math.min(ta.scrollHeight + 2, 140)}px`; };
    ta.value = draftGet(BAR_DRAFT);
    ta.addEventListener('input', () => { draftSet(BAR_DRAFT, ta.value); grow(); });
    const sendBtn = el('button', { class: 'primary', onclick: () => go() }, 'Send');
    const meta = el('div', { class: 'mb-meta' });
    const tick = el('input', { type: 'checkbox' });
    const urgent = el('label', { class: 'mb-urgent', title: 'Deliver now, despite the usage hold' }, tick, 'Urgent');
    const status = el('span', { class: 'mb-status', 'aria-live': 'polite' });
    let rows = [];
    let ctx = null;
    let dropped = null;                  // the chip text removed for this screen
    let timer = null;
    const sent = () => { try { return JSON.parse(localStorage.getItem(BAR_SENT) || 'null'); } catch (e) { return null; } };

    async function receipt() {
      const s = sent();
      if (!s) return null;
      const p = 'state/message_receipts.json';
      const rec = tree.paths.has(p) ? await getJSON(p).catch(() => null) : null;
      return { ...LoopMsgBar.receiptOf(s, rec && rec.receipts), at: s.at };
    }
    // Watched every 15 s (a fresh tree) until delivered or failed, for at most an hour.
    async function watch() {
      clearTimeout(timer);
      const r = await receipt();
      drawMeta(r);
      if (r && r.state === 'sent' && Date.now() - Date.parse(r.at) < 3600e3) {
        timer = setTimeout(async () => { await loadTree().catch(() => {}); watch(); }, 15_000);
      }
    }
    function drawMeta(r) {
      const text = LoopMsgBar.chipText(ctx);
      const chip = ctx && text !== dropped ? el('span', { class: 'mb-chip', title: 'Sent with the message' },
        el('span', {}, text),
        el('button', { title: 'Send without it', 'aria-label': 'Remove context', onclick: () => { dropped = text; drawMeta(r); } }, '×')) : null;
      // A delivered message's line stays 10 min; one on its way or failed stays until the next send.
      const shown = r && !(r.state === 'delivered' && Date.now() - Date.parse(r.at) > 600_000);
      if (shown) { status.textContent = r.text; status.dataset.state = r.state; }
      meta.replaceChildren(...[chip, heldNow ? urgent : null, shown ? status : null].filter(Boolean));
    }
    function say(text, state) {
      status.textContent = text;
      status.dataset.state = state;
      if (!status.isConnected) meta.append(status);
    }
    async function go() {
      const text = ta.value.trim();
      const r = rows.find((x) => x.name === to.value);
      if (!text || !r) { say(text ? 'No session to send to.' : 'Type a message first.', 'failed'); return; }
      const c = ctx && LoopMsgBar.chipText(ctx) !== dropped ? ctx : null;
      sendBtn.disabled = true;
      say('Sending…', 'sent');
      const typed = ta.value;
      ta.value = '';
      draftSet(BAR_DRAFT, null);
      grow();
      try {
        const name = await send('messages', r.job, { kind: 'message', to: r.name, text, ...(c ? { context: c } : {}),
          ...(heldNow && tick.checked ? { urgent: true } : {}) }, []);
        safeSet(BAR_SENT, JSON.stringify({ file: `messages/${r.job}/${name}`, to: r.name, at: new Date().toISOString() }));
        tick.checked = false;
        await watch();
      } catch (e) {
        ta.value = typed;
        draftSet(BAR_DRAFT, typed);
        grow();
        say(`Not sent: ${e.message || e}`, 'failed');
      }
      sendBtn.disabled = false;
    }
    // Enter sends on a computer (Shift+Enter: a new line); on a touch screen Enter is a new line and Send sends.
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !matchMedia('(pointer: coarse)').matches) { e.preventDefault(); go(); }
    });
    to.addEventListener('change', () => { ta.placeholder = `Message ${to.value}…`; });
    host.replaceChildren(el('div', { class: 'mb-row' }, to, ta, sendBtn), meta);

    return {
      async update() {
        const st = tree.paths.has('state/status.json') ? await getJSON('state/status.json').catch(() => null) : null;
        if (st) {
          rows = LoopMsgBar.recipients(st.agents, H.roleRank);
          const keep = to.value || 'LOOP';
          to.replaceChildren(...(rows.length ? rows.map((r) => el('option', { value: r.name, selected: r.name === keep ? true : null }, r.name))
            : [el('option', { value: '' }, 'No session')]));
          if (!rows.some((r) => r.name === keep) && rows.length) to.value = rows[0].name;
          ta.placeholder = `Message ${to.value || 'LOOP'}…`;
        }
        const next = barContext();
        if (LoopMsgBar.chipText(next) !== LoopMsgBar.chipText(ctx)) dropped = null;   // a new screen: its chip is back
        ctx = next;
        grow();
        await watch();
      },
    };
  }

  // Shown (and built) before a view draws, so views that fill the screen below them (the Tree) measure it in place;
  // its recipients, chip and state are filled in after.
  function placeBar() {
    const host = $('#msgbar');
    host.hidden = location.hash.startsWith('#/settings') || !cfg.token;
    if (!host.hidden && !barEl) barEl = buildBar(host);
  }
  async function drawBar() {
    placeBar();
    if (!$('#msgbar').hidden) await barEl.update();
  }

  async function route(opts) {
    if (!cfg.token || !cfg.repo) { $('#msgbar').hidden = true; return showSettings(); }
    const quiet = !!(opts && opts.quiet);
    const hash = location.hash;
    const h = hash.replace(/^#\/?/, '').split('/');
    if (h[0] === 'mine') { location.replace(`#/manual${h[1] ? '/' + h[1] : ''}`); return; }   // the tab's old name
    if (h[0] === 'hills') { location.replace('#/tree'); return; }                               // the farm is under the tree
    refreshItem = null;
    drawSeq += 1;
    if (!quiet) { justSent = null; barSelected = null; }
    treeWasCached = false;
    placeBar();
    try {
      const meta = ['status', 'manual', 'tree', 'tasks'].includes(h[0]) ? h[0] : 'work';     // Permission is a tab under Agents
      document.querySelectorAll('.meta a').forEach((a) => a.classList.toggle('on', a.dataset.meta === meta));
      if (VIEW_NAMES[h[0]]) backTo = { hash, label: VIEW_NAMES[h[0]] };
      if (h[0] === 'item' && h[1]) {
        await showItem(h[1]);
        if (focusComment === h[1]) {
          focusComment = null;
          const box = main().querySelector('section.answer .composer textarea');
          if (box) { box.scrollIntoView({ block: 'center' }); box.focus({ preventScroll: true }); }
        }
      } else if (h[0] === 'status') await showStatus();
      else if (h[0] === 'tasks') await showTasks();
      else if (h[0] === 'permission') await showPermission();
      else if (h[0] === 'issues') await showIssues(h[1]);
      else if (h[0] === 'research') await (h[1] ? showResearchPage(h[1]) : showResearch());
      else if (h[0] === 'manual') await showMine(h[1]);
      else if (h[0] === 'tree') await showTree();
      else if (h[0] === 'settings') showSettings();
      else await showList(h[0] === 'list' ? h[1] : null, h[0] === 'list' ? h[2] : null);
      if (!quiet) window.scrollTo(0, 0);
      drawSide().catch(() => {});
      drawHeld().catch(() => {}).then(drawBar).catch(() => {});   // after drawHeld: the bar's Urgent tick follows the hold
      if (treeWasCached && !quiet) revalidate(hash);
    } catch (e) {
      if (e.status === 401 || e.status === 403 || e.status === 404) showSettings(`GitHub said ${e.message}. Check the token and repository.`);
      else main().replaceChildren(el('p', { class: 'warn' }, `Could not load: ${e.message}`), el('button', { class: 'ghost', onclick: route }, 'Try again'));
    }
  }

  // One tree reload at a time: a route's revalidate and a stale tree's share it.
  let reloading = null;
  async function revalidate(hash) {
    const root = tree.root;
    if (!reloading) reloading = loadTree().finally(() => { reloading = null; });
    try { await reloading; } catch (e) { return; }
    const typing = document.activeElement && document.activeElement.closest('#main') && /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName);
    if (tree.root !== root && location.hash === hash && !typing) route({ quiet: true });
  }

  window.addEventListener('hashchange', route);
  let resizeTimer = null;
  window.addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => drawSide().catch(() => {}), 300); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && tree.at && Date.now() - tree.at > 20_000) route({ quiet: true }); });
  $('#refresh').addEventListener('click', () => { tree.at = 0; route(); });
  route();
  window.LoopApp = { route, refresh: () => refreshItem && refreshItem() };
})();
