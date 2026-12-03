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

  // A review entry's choices, for its page's "Your review" box and for the menu: {value, label, detail, open}. value is
  // what is recorded; `open` marks a choice that needs a comment (or is destructive): the menu opens the entry with it
  // picked and the comment box ready instead of sending it. QUIET is recorded without messaging the agent (`loop` QUIET);
  // the collab choices are `loop` COLLAB_*. `more` sits under the page's More.
  const QUIET = 'Understood (no send)';
  const ch = (value, l, d, open) => ({ value, label: l || value, detail: d || '', open: !!open });
  const CONTENT = [
    ch(QUIET, "Understood, don't message the agent", 'Recorded when you press Send review; the agent gets no message (a comment is still sent).'),
    ch('Understood'), ch('Have questions (in the comments)', '', '', true), ch('Not now')];
  const PR = [ch('Reviewed: fine'), ch('Needs changes', '', '', true), ch('Not now')];
  const COLLAB = [
    ch('Update content', '', 'Publishes this version to the shared page, at the same link, within two minutes.'),
    ch('Send follow-up', '', 'Your comment goes to the agent that wrote the page; the entry stays open.', true),
    ch('Accept and close', '', 'Recipients can still read the page, but it takes no new entries.')];
  const COLLAB_MORE = [ch('Accept and take down', '', 'Closes the entry and deletes the shared page: the link stops working.', true)];
  function reviewChoices(it) {
    if (it.collab) return { choices: COLLAB, more: COLLAB_MORE };
    return { choices: it.category === 'content' ? CONTENT : PR, more: [] };
  }

  function questionsOf(it) {
    if (it.questions && it.questions.length) return it.questions;
    return it.kind === 'question' ? [{ text: it.title, options: it.options || [] }] : [];
  }

  // The menu for an item (its item.json): [{title, entries: [{label, detail, body | open}]}], where body is the answer
  // to send and open the review choice to pick on the entry's page instead. given: a bundle's verdicts already sent ({"<repo>#<pr>": {verdict}}); rows with one are left out. Only an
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
    if (it.kind === 'review') {
      const { choices, more } = reviewChoices(it);
      return [{ title: '', entries: [...choices, ...more].map((c) => (c.open
        ? { label: `${c.label}…`, detail: c.detail || 'Opens the entry with this picked: add your comment, then Send review.', open: c.value }
        : { label: c.label, detail: c.detail, body: { kind: 'answer', text: '', choice: c.value } })) }];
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
  return { menuOf, reviewChoices, QUIET };
});
