// The `open-in-apps` block: one click opens the page's study in the CUFLynx window and its model in the PhLynx window
// that are already open on this computer. The CUFLynx server on 127.0.0.1 is the relay: it takes the request here,
// hands the model to PhLynx, and says how each window got on.
// OpenInApps.block(b) -> element. b: {title, working_dir, workflow, phlynx}; the paths are on Finbar's computer.
(function () {
  'use strict';
  const { el } = window.LoopRender;

  const PORTS = [8787, 8788, 8789, 8790, 8791];   // also in index.html's connect-src
  const REFUSED_MS = 500;                         // a port with nothing on it refuses sooner than this
  const POLL_MS = 1000;
  const POLL_FOR_MS = 60000;
  const APPS = { cuflynx: 'CUFLynx', phlynx: 'PhLynx' };
  const NO_WINDOW = {
    cuflynx: 'no open window: open CUFLynx in the browser',
    phlynx: 'no open window: open PhLynx and turn on "Follow CUFLynx" in its settings',
  };
  const ASKING = { cuflynx: 'press Load in CUFLynx', phlynx: 'answer the question in PhLynx' };
  const STATES = {
    waiting: 'waiting for its window', loading: 'loading', loaded: 'loaded',
    refused: 'not opened: the answer in its window was no', failed: 'failed', replaced: 'replaced by a later click',
  };
  const ACTIVE = ['waiting', 'asking', 'loading'];
  const FINAL = ['not-asked', 'loaded', 'refused', 'failed', 'replaced'];
  const TONE = { loaded: 'ok', refused: 'bad', failed: 'bad', 'no-window': 'bad' };

  const phone = () => /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)
    || (/Mac/.test(navigator.platform) && navigator.maxTouchPoints > 1);     // an iPad says it is a Mac
  const short = (t) => (String(t).length > 300 ? `${String(t).slice(0, 300)}…` : String(t));    // text from the server
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // Chrome's permission for a public page to reach this computer: 'granted', 'prompt', 'denied', or null when the
  // browser has no such permission.
  async function permission() {
    for (const name of ['loopback-network', 'local-network-access']) {
      try { return (await navigator.permissions.query({ name })).state; } catch (e) { /* not this browser's name */ }
    }
    return null;
  }

  async function call(url, opts, ms) {
    const c = new AbortController();
    const t = setTimeout(() => c.abort(), ms);
    try {
      const r = await fetch(url, { ...opts, signal: c.signal, cache: 'no-store', credentials: 'omit' });
      return { status: r.status, body: await r.json().catch(() => ({})) };
    } finally { clearTimeout(t); }
  }

  // The first CUFLynx that takes review requests: {base}, or {error}. A port with nothing on it refuses at once, without
  // a question. One with a server raises the browser's permission question: the long wait leaves time to answer it, and
  // once it is closed without an answer no other port is tried, since each would ask again.
  async function findServer() {
    let old = false;
    for (const port of PORTS) {
      const asks = (await permission()) === 'prompt';
      const start = performance.now();
      const base = `http://127.0.0.1:${port}`;
      try {
        const { body } = await call(`${base}/api/health`, {}, asks ? 60000 : 2000);
        if (body.app === 'CUFLynx' && body.review === 1) return { base };
        if (body.app === 'CUFLynx') old = true;
      } catch (e) {                              // nothing there, or the question was closed
        if (asks && performance.now() - start > REFUSED_MS && (await permission()) === 'prompt') break;
      }
    }
    const allowed = await permission();
    if (allowed === 'denied') {
      return { error: 'The browser blocks this page from reaching apps on this computer. Allow it in the site settings (the icon left of the address).' };
    }
    if (old) return { error: 'The CUFLynx that is running is too old to open studies from here. Update it.' };
    const ports = `(ports ${PORTS[0]} to ${PORTS[PORTS.length - 1]})`;
    return { error: allowed === 'prompt'         // the browser's question was closed without an answer
      ? `CUFLynx is not running on this computer ${ports}, or the browser was not allowed to reach it: press Try again and choose Allow.`
      : `CUFLynx is not running on this computer ${ports}.` };
  }

  // One state per block content, outside the page's elements: the app redraws a page while a request is under way.
  const runs = new Map();
  function runOf(b) {
    const key = JSON.stringify([b.title, b.working_dir, b.workflow, b.phlynx]);
    if (!runs.has(key)) runs.set(key, { busy: false, error: '', report: null, note: '', turn: 0, paint() {}, shown: () => true });
    return runs.get(key);
  }

  // Asks how the windows got on until both are finished. It gives up after a minute in which every unfinished one is
  // closed: an open window may be asking Finbar, or loading, for as long as that takes. It asks nothing while the
  // block is not on the page, and goes on when it is drawn again.
  async function poll(run, turn) {
    const set = (o) => { if (run.turn === turn) { Object.assign(run, o); run.paint(); } };
    let end = Date.now() + POLL_FOR_MS;
    let missed = 0;
    set({ busy: true, note: '', error: '' });
    while (run.turn === turn && Date.now() < end) {
      if (!run.shown()) {
        end = Date.now() + POLL_FOR_MS;
        await sleep(POLL_MS);
        continue;
      }
      try {
        const { status, body } = await call(`${run.base}/api/review?id=${encodeURIComponent(run.id)}`, {}, 5000);
        if (status !== 200) throw new Error(body.detail || `status ${status}`);
        missed = 0;
        set({ report: body });
        if (Object.keys(APPS).some((a) => ACTIVE.includes((body[a] || {}).state))) end = Date.now() + POLL_FOR_MS;
        if (Object.keys(APPS).every((a) => FINAL.includes((body[a] || {}).state))) return set({ busy: false });
      } catch (e) {
        if (++missed >= 3) return set({ busy: false, note: 'CUFLynx stopped answering.' });
      }
      await sleep(POLL_MS);
    }
    set({ busy: false, note: 'No open window took it within a minute.' });
  }

  function stop(run) {
    run.turn++;
    Object.assign(run, { busy: false, note: 'Stopped checking.' });
    run.paint();
  }

  async function open(b, run) {
    const turn = ++run.turn;
    const set = (o) => { if (run.turn === turn) { Object.assign(run, o); run.paint(); } };
    set({ busy: true, error: '', note: '', report: null, id: null });
    const found = await findServer();
    if (found.error) return set({ busy: false, error: found.error });
    const body = {};
    for (const k of ['title', 'working_dir', 'workflow', 'phlynx']) if (b[k]) body[k] = b[k];
    try {
      const r = await call(`${found.base}/api/review`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, 15000);
      if (r.status !== 200 || !r.body.id) {
        const why = typeof r.body.detail === 'string' ? short(r.body.detail) : `status ${r.status}`;
        return set({ busy: false, error: `CUFLynx did not take it: ${why}` });
      }
      set({ base: found.base, id: r.body.id });
    } catch (e) {
      return set({ busy: false, error: 'CUFLynx did not answer the request.' });
    }
    return poll(run, turn);
  }

  // On drawing: look for the server only when that cannot raise the browser's permission question.
  async function lookAhead(run) {
    if (run.busy || run.id || (await permission()) !== 'granted') return;
    const turn = run.turn;
    const { error } = await findServer();
    if (run.turn === turn) { run.error = error || ''; run.paint(); }
  }

  const line = (app, name, s, text) => el('div', { class: `oaapp ${TONE[s.state] || ''}`, 'data-app': app, 'data-state': s.state },
    el('strong', {}, name), `: ${text}`);

  function block(b) {
    const run = runOf(b);
    const names = [b.phlynx && 'PhLynx', b.working_dir && 'CUFLynx'].filter(Boolean).join(' and ');
    const button = el('button', { class: 'primary', type: 'button', onclick: () => open(b, run) }, `Open in ${names}`);
    const out = el('div', { class: 'oastate', role: 'status' });
    const onPhone = phone();
    run.shown = () => out.isConnected;
    run.paint = () => {
      button.disabled = onPhone || run.busy || !!run.error;
      const again = (label, fn) => el('button', { class: 'ghost', type: 'button', onclick: fn }, label);
      const rows = Object.entries(APPS).map(([a, name]) => {
        const s = (run.report || {})[a];
        if (!s || s.state === 'not-asked') return null;
        if (s.state === 'waiting' && s.detail) return line(a, name, s, short(s.detail));
        const what = s.state === 'no-window' ? NO_WINDOW[a] : s.state === 'asking' ? ASKING[a] : STATES[s.state] || short(s.state);
        return line(a, name, s, `${what}${s.detail ? ` (${short(s.detail)})` : ''}`);
      }).filter(Boolean);
      out.replaceChildren(...(onPhone ? [el('div', {}, 'Only on the computer where PhLynx and CUFLynx are open.')] : [
        ...rows,
        run.busy && !rows.length ? el('div', {}, 'Looking for CUFLynx on this computer. If the browser asks, allow it.') : null,
        run.busy && run.id ? again('Stop checking', () => stop(run)) : null,
        run.error ? el('div', { class: 'oaapp bad' }, run.error, ' ', again('Try again', () => open(b, run))) : null,
        run.note ? el('div', { class: 'oaapp bad' }, run.note, ' ', again('Check again', () => poll(run, ++run.turn))) : null,
      ].filter(Boolean)));
    };
    run.paint();
    if (!onPhone) lookAhead(run);
    const path = (label, p) => (p ? el('div', {}, `${label} `, el('code', {}, p)) : null);
    return el('section', { class: 'openapps' }, el('h4', {}, b.title), button, out,
      el('details', {}, el('summary', {}, 'What it opens'),
        path('CUFLynx folder', b.working_dir), path('Workflow', b.workflow), path('PhLynx model', b.phlynx)));
  }

  window.OpenInApps = { block };
})();
