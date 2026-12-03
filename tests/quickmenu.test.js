// Unit tests for quickmenu.js: node --test tests/quickmenu.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const { menuOf } = require('../quickmenu.js');

test('a one-question item: its options, each sending the Answer button\'s record', () => {
  const it = { kind: 'question', status: 'open', title: 'Which step?', options: [{ label: 'Small', detail: 'safer' }, { label: 'Large' }] };
  const [g] = menuOf(it);
  assert.deepEqual(g.entries.map((e) => [e.label, e.detail]), [['Small', 'safer'], ['Large', '']]);
  assert.deepEqual(g.entries[0].body, { kind: 'answer', text: '', choice: 'Small',
    answers: [{ question: 0, asked: 'Which step?', choice: 'Small', text: '' }] });
});

test('a batch: one group per question with options, titled by the question; no top-level choice', () => {
  const it = { kind: 'question', status: 'open', questions: [
    { text: 'Q1?', options: [{ label: 'A' }, { label: 'B' }] }, { text: 'Free text?', options: [] }, { text: 'Q3?', options: ['X'] }] };
  const groups = menuOf(it);
  assert.deepEqual(groups.map((g) => g.title), ['Q1?', 'Q3?']);
  assert.deepEqual(groups[1].entries[0].body, { kind: 'answer', text: '', answers: [{ question: 2, asked: 'Q3?', choice: 'X', text: '' }] });
});

test('a bundle: Approve / Changes for each PR row without a verdict yet', () => {
  const it = { kind: 'review', status: 'open', bundle: { prs: [{ repo: 'CUF', pr: 472 }, { repo: 'CA', pr: 750 }] } };
  const groups = menuOf(it, { 'CA#750': { verdict: 'approve' } });
  assert.deepEqual(groups.map((g) => g.title), ['CUF #472']);
  assert.deepEqual(groups[0].entries[1].body, { kind: 'answer', text: '', prs: [{ repo: 'CUF', pr: 472, verdict: 'changes', text: '' }] });
});

test('a permission prompt: Approve / Deny as its own buttons send them', () => {
  const it = { kind: 'question', status: 'open', tags: ['permission'], title: 'Allow Edit?', options: [] };
  assert.deepEqual(menuOf(it)[0].entries[0].body, { kind: 'answer', text: '', choice: 'Approve',
    answers: [{ question: 0, asked: 'Allow Edit?', choice: 'Approve', text: '' }] });
});

test('nothing to pick: free text, content, collab, or an item no longer open', () => {
  assert.deepEqual(menuOf({ kind: 'question', status: 'open', title: 'Why?', options: [] }), []);
  assert.deepEqual(menuOf({ kind: 'review', status: 'open', category: 'content' }), []);
  assert.deepEqual(menuOf({ kind: 'question', status: 'answered', title: 'x', options: [{ label: 'A' }] }), []);
});
