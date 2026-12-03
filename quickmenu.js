// Quick answer (Finbar, 2026-12-04): right-click (long-press on a phone) an entry in a list for a menu of its answer
// options; picking one sends the same answer the item page's Answer button does. Loaded in the browser
// (window.LoopQuickMenu) and by Node (tests/quickmenu.test.js).
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.LoopQuickMenu = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const label = (o) => (typeof o === 'string' ? o : o.label);
  const detail = (o) => (typeof o === 'string' ? '' : o.detail || '');

  function questionsOf(it) {
    if (it.questions && it.questions.length) return it.questions;
    return it.kind === 'question' ? [{ text: it.title, options: it.options || [] }] : [];
  }

  // The menu for an item (its item.json): [{title, entries: [{label, detail, body}]}], where body is the answer to
  // send. given: a bundle's verdicts already sent ({"<repo>#<pr>": {verdict}}); rows with one are left out. Only an
  // open item has answers to offer; every menu ends with Open (added by the app).
  function menuOf(it, given = {}) {
    if (it.status !== 'open') return [];
    if ((it.tags || []).includes('permission')) {
      const asked = questionsOf(it)[0].text;
      return [{ title: '', entries: ['Approve', 'Deny'].map((choice) => ({ label: choice, detail: '',
        body: { kind: 'answer', text: '', choice, answers: [{ question: 0, asked, choice, text: '' }] } })) }];
    }
    if (it.bundle) {
      return (it.bundle.prs || []).filter((p) => !given[`${p.repo}#${p.pr}`]).map((p) => ({
        title: `${p.repo} #${p.pr}`,
        entries: [['approve', 'Approve'], ['changes', 'Changes']].map(([verdict, l]) => ({ label: l, detail: '',
          body: { kind: 'answer', text: '', prs: [{ repo: p.repo, pr: p.pr, verdict, text: '' }] } })),
      }));
    }
    if (it.kind !== 'question') return [];
    const qs = questionsOf(it);
    return qs.map((q, i) => ({
      title: qs.length > 1 ? q.text : '',
      entries: (q.options || []).map((o) => ({ label: label(o), detail: detail(o), body: {
        kind: 'answer', text: '', answers: [{ question: i, asked: q.text, choice: label(o), text: '' }],
        ...(qs.length === 1 ? { choice: label(o) } : {}) } })),
    })).filter((g) => g.entries.length);
  }
  return { menuOf };
});
