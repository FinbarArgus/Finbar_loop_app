// Unit tests for msgbar.js: node --test tests/msgbar.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const { contextOf, chipText, recipients, receiptOf } = require('../msgbar.js');

test('the board: its tab and half, plus the entry selected there', () => {
  assert.deepEqual(contextOf('#/list/review', { tab: 'review', half: 'now' }), { tab: 'Review' });
  assert.deepEqual(contextOf('#/list/question/later', { tab: 'question', half: 'later' }), { tab: 'Questions (Later)' });
  assert.deepEqual(contextOf('#/list', { tab: 'review', half: 'now' }, { id: 'R-0012', title: 'Results', section: 'review' }),
    { tab: 'Review', id: 'R-0012', title: 'Results' });
});

test('an open entry: the tab it belongs to, its id and title', () => {
  assert.deepEqual(contextOf('#/item/Q-0003', null, { id: 'Q-0003', title: 'Which step?', section: 'question' }),
    { tab: 'Questions', id: 'Q-0003', title: 'Which step?' });
  assert.deepEqual(contextOf('#/item/C-0001', null, { id: 'C-0001', title: 'Run', section: 'content' }).tab, 'Review');
  assert.deepEqual(contextOf('#/item/C-0009', null, null), { tab: 'Entry' });
});

test('other views by name; none on Settings', () => {
  assert.deepEqual(contextOf('#/status'), { tab: 'Status' });
  assert.deepEqual(contextOf('#/tasks'), { tab: 'Tasks' });
  assert.equal(contextOf('#/settings'), null);
});

test('the chip names the tab and the entry', () => {
  assert.equal(chipText({ tab: 'Review', id: 'R-0012', title: 'Results' }), 'Review · R-0012 Results');
  assert.equal(chipText({ tab: 'Status' }), 'Status');
  assert.equal(chipText(null), '');
});

test('recipients: LOOP first, then running sessions by rank; stopped ones left out', () => {
  const rows = [{ name: 'b-low', job: 'j2', running: true }, { name: 'IMPLEMENT-x', job: 'j3', running: true },
    { name: 'off', job: 'j4', running: false }, { name: 'LOOP', job: 'j1', loop: true, running: false }];
  const rank = (r) => (r.name.startsWith('IMPLEMENT') ? 0 : 1);
  assert.deepEqual(recipients(rows, rank).map((r) => r.name), ['LOOP', 'IMPLEMENT-x', 'b-low']);
  assert.deepEqual(recipients(rows, rank)[0], { name: 'LOOP', job: 'j1' });
});

test('a sent message: sent until its receipt says delivered or failed', () => {
  const sent = { file: 'messages/j1/a.json', to: 'LOOP' };
  assert.equal(receiptOf(sent, {}).state, 'sent');
  assert.equal(receiptOf(sent, { 'messages/j1/a.json': { state: 'delivered', at: 'x' } }).text, 'Delivered to LOOP.');
  const f = receiptOf(sent, { 'messages/j1/a.json': { state: 'failed', why: 'a permission prompt is open' } });
  assert.equal(f.state, 'failed');
  assert.match(f.text, /permission prompt.*inbox/);
});
