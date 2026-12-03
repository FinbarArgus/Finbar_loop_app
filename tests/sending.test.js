// Unit tests for sending.js: node --test tests/sending.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const { sendingOf, countsAsSent } = require('../sending.js');

test('a collab entry counts only its "Links sent" answers; other items count every answer', () => {
  const collab = { collab: { page: 'p' } };
  assert.equal(countsAsSent(collab, '20261203T181733Z.json'), false);       // Update content, a follow-up
  assert.equal(countsAsSent(collab, '20261204T001500Z-sent.json'), true);   // Links sent
  assert.equal(countsAsSent({}, '20261203T181733Z.json'), true);
});

const responded = '2026-12-04T06:20:27+13:00';          // 2026-12-03T17:20:27Z
const ms = (s) => Date.parse(s);
const sent = ms('2026-12-03T18:17:33Z');                 // after the response
const generated = ms('2026-12-04T11:14:14+13:00');       // index written after the send

test('a send the index has seen takes the ledger\'s answer (an "Update content" tap is not sending)', () => {
  const row = { responded, section: 'content' };
  assert.equal(sendingOf({ ...row, ledgerSending: false }, { open: true, sent, generated }), false);
  assert.equal(sendingOf({ ...row, ledgerSending: true }, { open: true, sent, generated }), true);
});

test('a send newer than the index is sending at once', () => {
  const row = { responded, section: 'content', ledgerSending: false };
  assert.equal(sendingOf(row, { open: true, sent, generated: sent - 1000 }), true);
  assert.equal(sendingOf(row, { open: true, sent, generated: sent }), true);        // same second: not seen yet
});

test('nothing sent since the response, or a closed item, is not sending', () => {
  assert.equal(sendingOf({ responded, section: 'content', ledgerSending: true }, { open: true, sent: ms(responded) - 1, generated }), false);
  assert.equal(sendingOf({ responded, section: 'closed', ledgerSending: true }, { open: false, sent, generated }), false);
  assert.equal(sendingOf({ section: 'content', ledgerSending: true }, { open: true, sent, generated }), false);
});
