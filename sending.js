// Sending: whether an item waits on its session to respond to what Finbar sent. Loaded in the browser
// (window.LoopSending) and by Node (tests/sending.test.js).
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.LoopSending = api;
})(typeof self !== 'undefined' ? self : this, function () {
  // row: the index row (`responded`, and `ledgerSending`: the ledger's own answer, which leaves out choices that are
  // recorded but never delivered, such as "Update content"). open: the item is open. sent: when Finbar last sent a
  // file on it (ms). generated: when the index was written (ms). A send the index has already seen takes the ledger's
  // answer; one from the index's second or later (just sent from this app) counts as sending until the ledger reads it.
  function sendingOf(row, { open, sent, generated }) {
    if (!row.responded || (!open && row.section !== 'answered')) return false;
    if (!(sent > Date.parse(row.responded))) return false;
    return sent < generated ? !!row.ledgerSending : true;   // same second as the index: not seen yet
  }
  // A collab entry goes to Sending only once Finbar has sent its links (Finbar, 2026-12-04): of its answers, only his
  // "Links sent" counts, which the app names <time>-sent.json. Every other item's answers all count.
  const LINKS_SENT = '-sent.json';
  const countsAsSent = (row, name) => !row.collab || name.endsWith(LINKS_SENT);
  return { sendingOf, countsAsSent, LINKS_SENT };
});
