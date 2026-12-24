// Block templates for loop items: text, figure, file, provenance, quiz, checklist.
// LoopRender.blocks(container, blocks, ctx) renders a list of blocks into container.
// ctx.fileUrl(name) -> Promise<url> resolves a file stored beside the item.
// ctx.detailBox(opts) -> element: a "More detail" box (used per quiz question).
// ctx.store: a namespace for remembered per-item state (quiz picks, checklist ticks).
(function () {
  'use strict';

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function el(tag, attrs, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') e.className = v;
      else if (k === 'html') e.innerHTML = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) {
      if (kid == null || kid === false) continue;
      e.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
    }
    return e;
  }

  // ------------------------------------------------------------ markdown (a small, escaping subset)

  let MACROS = {};
  function math(tex, display) {
    try {
      return window.katex.renderToString(tex, { displayMode: display, throwOnError: false, macros: { ...MACROS } });
    } catch (e) {
      return `<code>${esc(tex)}</code>`;
    }
  }

  function inline(s) {
    const keep = [];
    const stash = (html) => `\u0000${keep.push(html) - 1}\u0000`;
    s = s.replace(/`([^`]+)`/g, (_, c) => stash(`<code>${esc(c)}</code>`));
    s = s.replace(/\$\$([^$]+)\$\$/g, (_, t) => stash(math(t, true)));
    s = s.replace(/(^|[^\\\w])\$([^$\s](?:[^$]*[^$\s])?)\$/g, (_, pre, t) => pre + stash(math(t, false)));
    s = esc(s);
    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g,
      (_, t, u) => `<a href="${u}" target="_blank" rel="noopener">${t}</a>`);
    s = s.replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g,
      (_, pre, u) => `${pre}<a href="${u}" target="_blank" rel="noopener">${u}</a>`);
    s = s.replace(/\{\{(?:(ok|paper|assume|warn|bad|info)\|)?([^}|]+)\}\}/g,
      (_, tone, t) => `<span class="pill ${tone || 'info'}">${t}</span>`);
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/(^|[^*\w])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>');
    return s.replace(/\u0000(\d+)\u0000/g, (_, i) => keep[+i]);
  }

  function md(text) {
    const lines = String(text ?? '').replace(/\r/g, '').split('\n');
    const out = [];
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      if (/^```/.test(line)) {
        const buf = [];
        for (i++; i < lines.length && !/^```/.test(lines[i]); i++) buf.push(lines[i]);
        i++;
        out.push(`<pre><code>${esc(buf.join('\n'))}</code></pre>`);
      } else if (/^\$\$\s*$/.test(line)) {
        const buf = [];
        for (i++; i < lines.length && !/^\$\$\s*$/.test(lines[i]); i++) buf.push(lines[i]);
        i++;
        out.push(`<div class="math mathscroll">${math(buf.join('\n'), true)}</div>`);
      } else if (/^#{1,4}\s/.test(line)) {
        const n = line.match(/^#+/)[0].length;
        out.push(`<h${n + 2}>${inline(line.replace(/^#+\s*/, ''))}</h${n + 2}>`);
        i++;
      } else if (/^\s*\|.*\|\s*$/.test(line)) {
        const rows = [];
        for (; i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i]); i++) rows.push(lines[i]);
        const cells = (r) => r.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
        const head = cells(rows[0]);
        const body = rows.slice(/^[\s|:-]+$/.test(rows[1] || '') ? 2 : 1).map(cells);
        out.push('<div class="tablewrap"><table><thead><tr>' + head.map((c) => `<th>${inline(c)}</th>`).join('')
          + '</tr></thead><tbody>' + body.map((r) => '<tr>' + r.map((c) => `<td>${inline(c)}</td>`).join('')
          + '</tr>').join('') + '</tbody></table></div>');
      } else if (/^\s*([-*]|\d+\.)\s/.test(line)) {
        const ordered = /^\s*\d+\./.test(line);
        const items = [];
        for (; i < lines.length && /^\s*([-*]|\d+\.)\s|^\s{2,}\S/.test(lines[i]); i++) {
          if (/^\s*([-*]|\d+\.)\s/.test(lines[i])) items.push(lines[i].replace(/^\s*([-*]|\d+\.)\s/, ''));
          else items[items.length - 1] += ' ' + lines[i].trim();
        }
        const tag = ordered ? 'ol' : 'ul';
        out.push(`<${tag}>${items.map((t) => `<li>${inline(t)}</li>`).join('')}</${tag}>`);
      } else if (/^>\s?/.test(line)) {
        const buf = [];
        for (; i < lines.length && /^>\s?/.test(lines[i]); i++) buf.push(lines[i].replace(/^>\s?/, ''));
        out.push(`<blockquote>${md(buf.join('\n'))}</blockquote>`);
      } else if (!line.trim()) {
        i++;
      } else {
        const buf = [];
        for (; i < lines.length && lines[i].trim() && !/^(```|#{1,4}\s|\s*\||\s*([-*]|\d+\.)\s|>|\$\$\s*$)/.test(lines[i]); i++) {
          buf.push(lines[i]);
        }
        if (!buf.length) { buf.push(lines[i]); i++; }
        out.push(`<p>${inline(buf.join(' '))}</p>`);
      }
    }
    return out.join('\n');
  }

  // ------------------------------------------------------------ blocks

  const MARK_LABEL = {
    calibrated: 'calibrated', measured: 'measured', derived: 'derived', inherited: 'inherited',
    set_by_hand: 'set by hand', unclassified: 'unclassified',
    added: 'added', changed: 'changed', removed: 'removed', unchanged: 'unchanged',
  };

  // A schematic of what changed: boxes (files, functions, data, steps) in dependency order, marked
  // added / changed / removed / unchanged. Edges between neighbours are drawn as labelled arrows;
  // other edges are listed in the box they leave from.
  function diagram(b) {
    const nodes = b.nodes || [];
    const edges = b.edges || [];
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const order = topo(nodes, edges);
    const wrap = el('section', { class: 'prov diagram' }, b.title ? el('h3', {}, b.title) : null);
    const flow = el('div', { class: 'flow' });
    order.forEach((n, k) => {
      const prev = order[k - 1];
      const link = prev && edges.find((e) => e.from === prev.id && e.to === n.id);
      if (k) flow.append(el('div', { class: 'arrow' + (link ? '' : ' gap'), 'aria-hidden': 'true' }, link && link.label ? el('span', {}, link.label) : null));
      const others = edges.filter((e) => e.from === n.id && !(order[k + 1] && e.to === order[k + 1].id))
        .map((e) => `→ ${(byId.get(e.to) || {}).title || e.to}${e.label ? ` (${e.label})` : ''}`);
      flow.append(provBox(n.title || n.id, n.mark, (n.lines || []).concat(others), n.mark === 'removed' ? 'struck' : ''));
    });
    wrap.append(flow);
    const used = [...new Set(nodes.map((n) => n.mark).filter(Boolean))];
    if (used.length) wrap.append(el('div', { class: 'legend' }, used.map((m) => el('span', { class: `mark ${m}` }, MARK_LABEL[m] || m))));
    if (b.caption) wrap.append(el('div', { class: 'pmeta', html: inline(b.caption) }));
    return wrap;
  }

  function figure(b, ctx) {
    const img = el('img', { alt: b.alt || b.caption || '', loading: 'lazy' });
    const box = el('figure', { class: 'figure' }, img, b.caption ? el('figcaption', { html: inline(b.caption) }) : null);
    ctx.fileUrl(b.src).then((u) => {
      img.src = u;
      img.addEventListener('click', () => window.open(u, '_blank'));
    }).catch(() => box.append(el('p', { class: 'warn' }, `Could not load ${b.src}`)));
    return box;
  }

  // An interactive figure: a self-contained HTML file run in frame.html, sandboxed (scripts only, opaque origin).
  // Height is width x aspect until the frame reports the content's height (a number of pixels, clamped).
  const darkNow = () => (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  function interactive(b, ctx) {
    const frame = el('iframe', { class: 'iframe-fig', sandbox: 'allow-scripts', src: 'frame.html', title: b.title || b.caption || 'interactive figure' });
    const aspect = typeof b.aspect === 'number' && b.aspect >= 0.1 && b.aspect <= 5 ? b.aspect : 0.75;
    frame.style.aspectRatio = `1 / ${aspect}`;
    const html = ctx.fileUrl(b.src).then((u) => fetch(u)).then((r) => r.text());
    frame.onFrameMessage = (data) => {
      if (data === 'loop-frame-ready') html.then((h) => frame.contentWindow.postMessage({ html: h, theme: darkNow() }, '*'));
      else if (typeof data === 'number' && Number.isFinite(data)) {
        frame.style.aspectRatio = 'auto';
        frame.style.height = `${Math.round(Math.min(4000, Math.max(80, data)))}px`;
      }
    };
    const box = el('figure', { class: 'figure interactive' },
      b.title ? el('div', { class: 'ftitle', html: inline(b.title) }) : null, frame,
      b.caption ? el('figcaption', { html: inline(b.caption) }) : null);
    html.catch(() => box.append(el('p', { class: 'warn' }, `Could not load ${b.src}`)));
    return box;
  }
  // One listener for every interactive frame: a message counts only from a frame's own window.
  addEventListener('message', (e) => {
    const f = [...document.querySelectorAll('iframe.iframe-fig')].find((x) => x.contentWindow === e.source);
    if (f && f.onFrameMessage) f.onFrameMessage(e.data);
  });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    document.querySelectorAll('iframe.iframe-fig').forEach((f) => f.contentWindow && f.contentWindow.postMessage({ theme: darkNow() }, '*'));
  });

  function fileBlock(b) {
    const start = +(b.start || (String(b.ref).match(/:(\d+)/) || [])[1] || 1);
    const lines = String(b.code).replace(/\n$/, '').split('\n');
    const hl = new Set((b.highlight || []).map(Number));
    const pre = el('pre', { class: 'code' });
    lines.forEach((l, k) => {
      const n = start + k;
      pre.append(el('span', { class: 'ln' + (hl.has(n) ? ' hl' : '') }, el('i', {}, String(n)), l + '\n'));
    });
    return el('div', { class: 'file' }, el('div', { class: 'ref' }, b.ref), pre,
      b.note ? el('div', { class: 'note', html: inline(b.note) }) : null);
  }

  function provBox(title, mark, lines, kind) {
    const more = lines.length > 4;
    const ul = el('ul', {}, lines.slice(0, 4).map((l) => el('li', { html: inline(l) })));
    const box = el('div', { class: `pbox ${mark || 'none'} ${kind || ''}` },
      el('div', { class: 'ptitle' }, el('span', {}, title),
        mark ? el('span', { class: `mark ${mark}` }, MARK_LABEL[mark] || mark) : null),
      ul);
    if (more) {
      const btn = el('button', { class: 'link', onclick: () => {
        ul.replaceChildren(...lines.map((l) => el('li', { html: inline(l) })));
        btn.remove();
      } }, `show all ${lines.length} lines`);
      box.append(btn);
    }
    return box;
  }

  function topo(nodes, edges) {
    const indeg = new Map(nodes.map((n) => [n.id, 0]));
    edges.forEach((e) => indeg.set(e.to, (indeg.get(e.to) || 0) + 1));
    const order = [];
    const ready = nodes.filter((n) => !indeg.get(n.id));
    const byId = new Map(nodes.map((n) => [n.id, n]));
    while (ready.length) {
      const n = ready.shift();
      order.push(n);
      edges.filter((e) => e.from === n.id).forEach((e) => {
        indeg.set(e.to, indeg.get(e.to) - 1);
        if (!indeg.get(e.to) && byId.has(e.to)) ready.push(byId.get(e.to));
      });
    }
    nodes.forEach((n) => { if (!order.includes(n)) order.push(n); });
    return order;
  }

  function provenance(b, ctx) {
    const wrap = el('section', { class: 'prov' }, el('h3', {}, b.title || 'How this result was produced'));
    const flow = el('div', { class: 'flow' });
    wrap.append(flow);
    const draw = (steps, meta) => {
      steps.forEach((s, k) => {
        if (k) flow.append(el('div', { class: 'arrow', 'aria-hidden': 'true' }, s.via ? el('span', {}, s.via) : null));
        flow.append(provBox(s.title, s.mark, s.lines, s.kind));
      });
      wrap.append(el('div', { class: 'pmeta' },
        meta.output_dir ? el('div', {}, 'Output: ', el('code', {}, meta.output_dir)) : null,
        meta.commit ? el('div', {}, 'Commit: ', el('code', {}, meta.commit)) : null));
      wrap.append(el('div', { class: 'legend' }, Object.keys(MARK_LABEL).map((m) => el('span', { class: `mark ${m}` }, MARK_LABEL[m]))));
    };
    if (b.graph) {
      ctx.fileUrl(b.graph).then((u) => fetch(u)).then((r) => r.json()).then((g) => {
        const ins = new Map();
        (g.edges || []).forEach((e) => { if (e.label) ins.set(e.to, e.label); });
        const steps = topo(g.nodes || [], g.edges || []).map((n) => ({
          title: n.title, mark: n.mark, lines: n.lines || [], kind: n.kind, via: ins.get(n.id),
        }));
        const code = g.code || {};
        draw(steps, {
          output_dir: b.output_dir || (g.workflow || {}).output_dir,
          commit: b.commit || [(code.libcuflynx_git || {}).commit && `libcuflynx ${code.libcuflynx_git.commit.slice(0, 10)}`,
            (code.project_git || {}).commit && `project ${code.project_git.commit.slice(0, 10)}`].filter(Boolean).join(', '),
        });
      }).catch(() => wrap.append(el('p', { class: 'warn' }, `Could not load ${b.graph}`)));
    } else {
      draw((b.steps || []).map((s) => ({
        title: s.name, mark: s.mark, kind: s.kind,
        lines: [s.does, s.detail].concat(s.lines || []).filter(Boolean),
      })), b);
    }
    return wrap;
  }

  function quiz(b, ctx) {
    const qs = b.questions || [];
    const key = 'quiz';
    const picks = ctx.store.get(key) || {};
    const score = el('div', { class: 'score' });
    const wrap = el('section', { class: 'quiz' });
    const update = () => {
      const done = Object.keys(picks).length;
      const right = Object.entries(picks).filter(([j, p]) => qs[j] && qs[j].correct === p).length;
      score.replaceChildren(`Score: ${right} / ${done} answered (of ${qs.length})`,
        el('button', { class: 'link', onclick: () => {
          for (const k of Object.keys(picks)) delete picks[k];
          ctx.store.set(key, picks);
          render();
        } }, 'start again'));
    };
    const render = () => {
      wrap.replaceChildren(el('div', { class: 'qhead' }, el('h3', {}, b.title || 'Check your understanding'), score));
      qs.forEach((q, j) => {
        const card = el('div', { class: 'qcard' });
        card.append(el('div', { class: 'qtext', html: `<b>${j + 1}.</b> ` + inline(q.q) }));
        if (q.show && q.show.length) {
          const show = el('div', { class: 'show' });
          LoopRender.blocks(show, q.show, ctx);
          card.append(show);
        }
        const opts = el('div', { class: 'opts' });
        const why = el('div', { class: 'why' });
        const reveal = (p) => {
          [...opts.children].forEach((btn, k) => {
            btn.disabled = true;
            btn.classList.toggle('right', k === q.correct);
            btn.classList.toggle('wrong', k === p && p !== q.correct);
          });
          why.innerHTML = `<b>${p === q.correct ? 'Right.' : 'Not quite.'}</b> ${inline(q.why)}`
            + (q.ref ? ` <span class="ref">${esc(q.ref)}</span>` : '');
        };
        q.options.forEach((o, k) => opts.append(el('button', {
          class: 'opt', onclick: () => { picks[j] = k; ctx.store.set(key, picks); reveal(k); update(); },
        }, el('b', {}, 'ABCD'[k] + '. '), el('span', { html: inline(o) }))));
        card.append(opts, why);
        if (ctx.detailBox) card.append(ctx.detailBox({ quiz: j, label: 'More detail on this question' }));
        if (picks[j] != null) reveal(picks[j]);
        wrap.append(card);
      });
      update();
    };
    render();
    return wrap;
  }

  function checklist(b, ctx) {
    const ticks = ctx.store.get('checklist') || {};
    return el('section', { class: 'checklist' }, (b.title ?? 'Before you merge') ? el('h3', { html: inline(b.title ?? 'Before you merge') }) : null,
      el('ul', {}, (b.items || []).map((t, k) => {
        const cb = el('input', { type: 'checkbox', onchange: () => { ticks[k] = cb.checked; ctx.store.set('checklist', ticks); li.classList.toggle('done', cb.checked); } });
        cb.checked = !!ticks[k];
        const item = typeof t === 'string' ? { text: t } : t;
        const li = el('li', { class: cb.checked ? 'done' : '' }, el('label', {}, cb, el('span', { class: 'ctext' },
          el('span', { class: 'cwhat', html: inline(item.text) }),
          item.detail ? el('span', { class: 'cdetail', html: inline(item.detail) }) : null)));
        return li;
      })));
  }

  // Does any block, or any block nested in it, show a figure?
  const hasFigure = (bs) => (bs || []).some((x) => x && (['figure', 'image'].includes(x.type) || hasFigure(x.blocks)));

  // A folding section: its title, an optional one-line summary, then its blocks. Open when b.open, or when it holds a
  // figure, so a screenshot is never hidden.
  function section(b, ctx) {
    const box = el('details', { class: 'section', id: b.id || null, open: b.open || hasFigure(b.blocks) ? true : null },
      el('summary', {}, el('span', { class: 'stitle', html: inline(b.title || '') }),
        b.summary ? el('span', { class: 'ssum', html: inline(b.summary) }) : null));
    const body = el('div', { class: 'sbody' });
    LoopRender.blocks(body, b.blocks || [], ctx);
    box.append(body);
    return box;
  }

  // Numbered steps: a derivation (maths, labelled fields, an "I understand this step" tick) or, with "kind": "check",
  // how to check a PR in an app (what to do, what you should see, a "Done" tick).
  const STEP_KINDS = {
    proof: { fields: [['what', 'What happens'], ['why', 'Why it is allowed'], ['ref', 'Where'], ['lean', 'Lean']],
             tick: ' I understand this step', count: 'understood' },
    check: { fields: [['do', 'Do'], ['see', 'You should see'], ['ref', 'Where']], tick: ' Done', count: 'done' },
  };
  function steps(b, ctx) {
    const kind = STEP_KINDS[b.kind] || STEP_KINDS.proof;
    const key = 'steps:' + (b.id || b.title || '') + ':' + (b.steps || []).length;
    const ticks = ctx.store.get(key) || {};
    const count = el('span', { class: 'who' });
    const update = () => { count.textContent = `${Object.values(ticks).filter(Boolean).length} of ${(b.steps || []).length} ${kind.count}`; };
    const list = el('ol', { class: 'steps' }, (b.steps || []).map((st, k) => {
      const cb = el('input', { type: 'checkbox', onchange: () => { ticks[k] = cb.checked; ctx.store.set(key, ticks); card.classList.toggle('done', cb.checked); update(); } });
      cb.checked = !!ticks[k];
      const card = el('li', { class: 'step' + (cb.checked ? ' done' : '') },
        el('div', { class: 'snum' }, `Step ${k + 1}`, st.label ? el('span', { html: ' · ' + inline(st.label) }) : null),
        st.math ? el('div', { class: 'math mathscroll', html: math(st.math, true) }) : null,
        ...kind.fields.filter(([f]) => st[f]).map(([f, label]) => el('div', { class: 'sfield' },
          el('div', { class: 'slabel' }, label), el('div', { class: 'md', html: md(st[f]) }))),
        el('label', { class: 'stick' }, cb, kind.tick));
      return card;
    }));
    update();
    return el('section', { class: 'stepsblock' },
      el('div', { class: 'qhead' }, b.title ? el('h3', { html: inline(b.title) }) : el('span'), count), list);
  }

  // Symbols or a glossary: term and meaning side by side.
  function defs(b) {
    return el('section', { class: 'defs' }, b.title ? el('h4', { html: inline(b.title) }) : null,
      el('dl', {}, (b.items || []).flatMap((x) => [el('dt', { html: inline(x.term) }), el('dd', { html: inline(x.def) })])));
  }

  // A highlighted box: a claim, a numerical check, a paper proof, a question for the reviewer, a note.
  const TONES = { claim: 'Claim', check: 'Check', paper: 'On paper', ask: 'For the reviewer', note: 'Note', warn: 'Caution', result: 'Result' };
  function callout(b, ctx) {
    const box = el('aside', { class: `callout ${b.tone || 'note'}` },
      el('div', { class: 'clabel', html: inline(b.title || TONES[b.tone] || '') }));
    if (b.md) box.append(el('div', { class: 'md', html: md(b.md) }));
    LoopRender.blocks(box, b.blocks || [], ctx);
    return box;
  }

  // Opens a page about a model, simulation or calibration: the steps that tested CUFLynx code did not run (red), or
  // `none`, saying what ran them all (green). Never collapsed.
  function outsideWorkflow(b) {
    const field = (label, v) => el('div', { class: 'ofield' }, el('span', { class: 'slabel' }, label), ' ', el('span', { html: inline(v) }));
    return el('aside', { class: `outside${b.none ? ' none' : ''}` },
      el('h3', {}, 'Outside the tested CUFLynx workflow'),
      b.none ? el('div', { class: 'md', html: md(`**None.** ${b.none}`) })
        : el('ul', {}, (b.steps || []).map((s) => el('li', {}, el('div', { class: 'ostep', html: inline(s.step) }),
          el('div', { class: 'ofield' }, el('span', { class: 'slabel' }, 'Done by'), ' ', el('code', {}, s.file)),
          field('Checked by', s.check)))));
  }

  const LoopRender = {
    esc, el, md, inline,
    setMacros(m) { MACROS = m && typeof m === 'object' ? m : {}; },
    block(b, ctx) {
      switch (b.type) {
        case 'text': return el('div', { class: 'md', html: md(b.md) });
        case 'figure': case 'image': return figure(b, ctx);
        case 'interactive': return interactive(b, ctx);
        case 'file': return fileBlock(b);
        case 'provenance': return provenance(b, ctx);
        case 'diagram': return diagram(b);
        case 'section': return section(b, ctx);
        case 'steps': return steps(b, ctx);
        case 'defs': return defs(b);
        case 'callout': return callout(b, ctx);
        case 'outside_workflow': return outsideWorkflow(b);
        case 'open-in-apps':             // openapps.js: only in the app; a shared page leaves the block out
          return window.OpenInApps ? window.OpenInApps.block(b) : el('div', { hidden: true });
        case 'quiz': return quiz(b, ctx);
        case 'checklist': return checklist(b, ctx);
        default: return el('p', { class: 'warn' }, `Unknown block ${b.type}`);
      }
    },
    blocks(container, blocks, ctx) {
      for (const b of blocks || []) container.append(LoopRender.block(b, ctx));
    },
  };
  // Section threads on a collab entry, in the app and on its shared page. msgs: {section, name, at, text, finbar}.
  // threads() groups them by section title, oldest first; a message for no section, or for a title not in
  // `titles` (the page's sections now), goes in the General thread (key '').
  LoopRender.threads = function (msgs, titles) {
    const have = new Set(titles);
    const out = {};
    [...msgs].sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).forEach((m) => {
      const k = have.has(m.section) ? m.section : '';
      (out[k] = out[k] || []).push(m);
    });
    return out;
  };
  // One thread's messages, each under its writer's name and time (when(iso) writes the time).
  LoopRender.thread = function (msgs, when) {
    return (msgs || []).map((m) => el('div', { class: `tmsg${m.finbar ? ' finbar' : ''}` },
      el('div', { class: 'who' }, `${m.name} · ${when(m.at)}`), el('div', { class: 'ttext', html: inline(m.text) })));
  };
  // Inline maths wider than its text gets a sideways scroll instead of running off the screen, and loses it when it
  // fits again. Run after a render, and whenever a section opens (a closed one has no width to measure), a font has
  // loaded or the window changes size.
  LoopRender.fitWide = function (root) {
    (root || document).querySelectorAll('.mathscroll, .katex-display').forEach((m) => {
      m.classList.toggle('scrolls', m.scrollWidth > m.clientWidth + 2);
    });
    // Read every width, then change the classes: one layout. The drawn formula inside .katex has the same width with
    // and without the scroll, so the scroll stays on while measuring: taking it off would stop a finger sliding it.
    const wide = [...(root || document).querySelectorAll('.md .katex, .defs .katex, .item-head h2 .katex')].map((k) => {
      if (k.closest('.katex-display')) return [k, false];
      let box = k.parentElement;
      while (box && getComputedStyle(box).display === 'inline') box = box.parentElement;      // bold text has no width of its own
      return [k, !!(box && box.clientWidth) && k.querySelector('.katex-html').getBoundingClientRect().width > box.clientWidth + 1];
    });
    wide.forEach(([k, on]) => k.classList.toggle('wide', on));
  };
  const fitAll = () => requestAnimationFrame(() => LoopRender.fitWide());
  // A phone also resizes the window, in height only, whenever its address bar hides or shows
  let width = document.documentElement.clientWidth;
  window.addEventListener('resize', () => {
    const now = document.documentElement.clientWidth;
    if (now !== width) { width = now; fitAll(); }
  });
  document.fonts.addEventListener('loadingdone', fitAll);
  document.addEventListener('toggle', (e) => {
    if (e.target.matches && e.target.matches('details') && e.target.open) LoopRender.fitWide(e.target);
  }, true);
  window.LoopRender = LoopRender;
})();
