// Unit tests for quickmenu.js: node --test tests/quickmenu.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const { menuOf, reviewChoices } = require('../quickmenu.js');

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

test('a content entry: the Your review choices; Have questions opens the entry instead of sending', () => {
  const [g] = menuOf({ kind: 'review', status: 'open', category: 'content' });
  assert.deepEqual(g.entries.map((e) => e.label),
    ["Understood, don't message the agent", 'Understood', 'Have questions (in the comments)…', 'Not now']);
  assert.deepEqual(g.entries[0].body, { kind: 'answer', text: '', choice: 'Understood (no send)' });
  assert.deepEqual([g.entries[2].open, g.entries[2].body], ['Have questions (in the comments)', undefined]);
});

test('a PR review and a collab entry: their page choices, comment-needing ones opening the entry', () => {
  const [pr] = menuOf({ kind: 'review', status: 'open', category: 'pr' });
  assert.deepEqual(pr.entries.map((e) => e.open || e.body.choice), ['Reviewed: fine', 'Needs changes', 'Not now']);
  assert.equal(pr.entries[1].open, 'Needs changes');
  const [c] = menuOf({ kind: 'review', status: 'open', category: 'content', collab: {} });
  assert.deepEqual(c.entries.map((e) => e.open || e.body.choice), ['Update content', 'Send follow-up', 'Accept and close', 'Accept and take down']);
  assert.deepEqual(c.entries.filter((e) => e.open).map((e) => e.open), ['Send follow-up', 'Accept and take down']);
});

test('every review kind: the menu offers each choice its page shows (reviewChoices), in order', () => {
  for (const it of [{ category: 'content' }, { category: 'pr' }, { category: 'content', collab: {} }]) {
    const { choices, more } = reviewChoices(it);
    const [g] = menuOf({ kind: 'review', status: 'open', ...it });
    assert.deepEqual(g.entries.map((e) => e.open || e.body.choice), [...choices, ...more].map((c) => c.value));
  }
});

test('nothing to pick: free text, or an item no longer open', () => {
  assert.deepEqual(menuOf({ kind: 'question', status: 'open', title: 'Why?', options: [] }), []);
  assert.deepEqual(menuOf({ kind: 'review', status: 'answered', category: 'content' }), []);
  assert.deepEqual(menuOf({ kind: 'question', status: 'answered', title: 'x', options: [{ label: 'A' }] }), []);
});
