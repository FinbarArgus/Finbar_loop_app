// Message bar (Finbar, 2026-12-04): on every screen, a message to LOOP or to a live session, carrying the screen it
// was typed on (tab, and the entry open or selected) as a removable chip. It is saved as messages/<job>/<stamp>.json;
// `loop deliver-messages` types it into the session ("Finbar (app, <context>): ...") and records its receipt in
// state/message_receipts.json. Loaded in the browser (window.LoopMsgBar) and by Node (tests/msgbar.test.js).
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.LoopMsgBar = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const VIEWS = { status: 'Status', tasks: 'Tasks', manual: 'Manual', tree: 'Tree', permission: 'Permission', issues: 'Issues', research: 'Research' };
  const BOARD = { question: 'Questions', review: 'Review' };
  const HALVES = { later: 'Later', sending: 'Sending' };

  // The screen's context: {tab, id?, title?}, or null on Settings. hash: location.hash; board: the board tab and half
  // the list drew ({tab, half}); entry: the entry open or selected ({id, title, section}), if any.
  function contextOf(hash, board, entry) {
    const h = String(hash || '').replace(/^#\/?/, '').split('/');
    if (h[0] === 'settings') return null;
    const boardName = (b) => (b && BOARD[b.tab] ? BOARD[b.tab] + (HALVES[b.half] ? ` (${HALVES[b.half]})` : '') : 'Board');
    let tab;
    if (h[0] === 'item') tab = entry && entry.section ? BOARD[entry.section === 'question' ? 'question' : 'review'] : 'Entry';
    else tab = VIEWS[h[0]] || boardName(board);
    const ctx = { tab };
    if (entry && entry.id) {
      ctx.id = entry.id;
      if (entry.title) ctx.title = entry.title;
    }
    return ctx;
  }

  // The chip's text: "Review · R-0012 Calibration results".
  const chipText = (c) => (c ? [c.tab, [c.id, c.title].filter(Boolean).join(' ')].filter(Boolean).join(' · ') : '');

  // Who a message can go to: LOOP first, then every running session in the order given by `rank` (LOOP, IMPLEMENT,
  // then high, med, low). rows: state/status.json "agents". Each is {name, job}.
  function recipients(rows, rank = () => 0) {
    const live = (rows || []).filter((r) => r.job && (r.loop || r.running));
    const loop = live.filter((r) => r.loop);
    const rest = live.filter((r) => !r.loop).sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
    return [...loop, ...rest].map((r) => ({ name: r.name, job: r.job }));
  }

  // A sent message's state from the receipts ({file: {state, at|why}}): {state: sent|delivered|failed, text}.
  function receiptOf(sent, receipts) {
    const r = (receipts || {})[sent.file];
    if (r && r.state === 'delivered') return { state: 'delivered', text: `Delivered to ${sent.to}.` };
    if (r && r.state === 'failed') return { state: 'failed', text: `Not delivered to ${sent.to} (${r.why || 'error'}): LOOP has it in its inbox.` };
    return { state: 'sent', text: `Sent to ${sent.to}: delivered within a minute.` };
  }

  return { contextOf, chipText, recipients, receiptOf };
});
