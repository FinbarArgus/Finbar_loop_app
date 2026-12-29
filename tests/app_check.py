"""Headless check of the loop app against a fake GitHub API backed by a fixture loop repo.

    python tests/app_check.py --loop <data repo>/bin/loop [--graph provenance_graph.json] [--shots DIR]

The fixture repo is made with `loop post` (LOOP_NO_GIT=1); api.github.com is served from it by
Playwright route interception, so answers, detail requests and images are really written. Checks, at
phone and computer width: the board, a question with figure, maths, table and file excerpt; option +
answer; a detail request with an image (Enter sends); the added detail (figure + text) shown in place;
a review with provenance, quiz (marking, reason, score, start again) and checklist; no console errors
and no sideways scrolling.
"""
import datetime as dt
import argparse
import zlib
import struct
import base64
import hashlib
import http.server
import json
import re
import os
import shutil
import socketserver
import subprocess
import sys
import tempfile
import threading
import time
import zipfile
from pathlib import Path
from urllib.parse import unquote, urlparse

from playwright.sync_api import sync_playwright

APP = Path(__file__).resolve().parent.parent
PNG = base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAEAAAAAgCAIAAAAt/+nTAAAAJklEQVR4nO3BAQ0AAADCoPdPbQ8HFAAAAAAAAAAAAAAAAAAAAPwZQCAAAQ7Nm1cAAAAASUVORK5CYII=')
CHROME = os.environ.get('CHROME', '/usr/bin/google-chrome')


USAGE = """Current session: 43% used · resets Nov 23, 1:19pm (Pacific/Auckland)
Current week (all models): 57% used · resets Nov 26, 7am (Pacific/Auckland)
Current week (Fable): 92% used · resets Nov 26, 7am (Pacific/Auckland)

Last 24h · 663 requests · 17 sessions
  77%  Start fresh when you switch tasks · run /clear
"""


def loop(loop_bin, repo, *args, **extra):
    env = dict(os.environ, LOOP_REPO=str(repo), LOOP_NO_GIT='1', LOOP_JOBS_DIR=str(repo / 'nojobs'),
               LOOP_QUEUE=str(repo / 'noqueue.json'), LOOP_PROJECTS_DIR=str(repo / 'noprojects'),
               LOOP_FAKE_USAGE=USAGE, **extra)
    r = subprocess.run([sys.executable, str(loop_bin), *args], env=env, capture_output=True, text=True)
    assert r.returncode == 0, r.stderr
    return r.stdout.strip()


def make_fixture(loop_bin, tmp, graph):
    repo = tmp / 'repo'
    repo.mkdir()
    (tmp / 'fig.png').write_bytes(PNG)
    q = {'title': 'Which step size for the run?', 'blocks': [
        {'type': 'text', 'md': 'The run uses $\\lambda \\in [10^{-3}, 10^{1}]$.\n\n$$\nE = \\frac{\\|x - \\hat x\\|}{\\|x\\|}\n$$\n\n'
                               '| step | error |\n|---|---|\n| 1e1 | 0.65 |\n| 1e3 | 0.71 |\n\n- **small** step\n- *large* step'},
        {'type': 'figure', 'src': 'fig.png', 'caption': 'Error by step size'},
        {'type': 'file', 'ref': 'src/solver/step.py:120', 'code': 'def fit(x):\n    return solve(x)\n', 'highlight': [121]}]}
    (tmp / 'q.json').write_text(json.dumps(q))
    loop(loop_bin, repo, 'post', 'question', '--from', 'HIGH-session-a', '--blocking',
         '--holds-up', 'the run', 'Which step size for the run?', '--option', 'Small step', '--option', 'Large step', '--spec', str(tmp / 'q.json'))
    show = [{'type': 'file', 'ref': 'a.py:3', 'code': 'x = 1\n'}]
    quiz = {'type': 'quiz', 'questions': [
        {'q': f'Question {k}?', 'show': show, 'options': [f'opt {c}{k}' for c in 'abcd'], 'correct': k,
         'why': f'reason {k}', 'ref': f'a.py:{k + 3}'} for k in range(4)]}
    blocks = [{'type': 'outside_workflow', 'steps': [
        {'step': 'Convolves the spikes', 'file': 'scripts/convolve.py:40', 'check': '`test_convolve.py`'},
        {'step': 'Picks the fit window', 'file': 'scripts/window.py', 'check': 'nothing'}]}]
    if graph:
        (tmp / 'graph.json').write_text(Path(graph).read_text())
        blocks.append({'type': 'provenance', 'graph': 'graph.json'})
    else:
        blocks.append({'type': 'provenance', 'output_dir': 'out/run1', 'commit': 'abc123', 'steps': [
            {'name': 'Model source', 'mark': 'inherited', 'does': 'BG model'},
            {'name': 'Fit k', 'mark': 'calibrated', 'does': 'fits k to obs A'},
            {'name': 'Set g', 'mark': 'set_by_hand', 'detail': 'g = 2, because the data lack it'}]})
    blocks += [{'type': 'text', 'md': 'What the PR does.'},
               {'type': 'steps', 'kind': 'check', 'title': 'How to check it', 'steps': [
                   {'do': 'Open the PR build and load the demo folder.', 'see': 'The Progress tab shows the cost falling.'}]},
               {'type': 'diagram', 'title': 'What changed', 'nodes': [
                   {'id': 'a', 'title': 'workflow.json', 'mark': 'changed', 'lines': ['steps own their ids']},
                   {'id': 'b', 'title': 'run()', 'mark': 'added'},
                   {'id': 'c', 'title': 'old loader', 'mark': 'removed'}],
                'edges': [{'from': 'a', 'to': 'b', 'label': 'read by'}, {'from': 'a', 'to': 'c'}]},
               quiz,
               {'type': 'checklist', 'items': ['merge #1 first', 'CI green']}]
    (tmp / 'r.json').write_text(json.dumps({'title': 'PR 12 review guide', 'page': 'result', 'blocks': blocks}))
    loop(loop_bin, repo, 'post', 'review', '--from', 'HIGH-session-b', '--importance', 'med', '--spec', str(tmp / 'r.json'),
         '--link', 'https://github.com/org/repo/pull/12', '--category', 'pr')    # a result page filed as a PR review
    loop(loop_bin, repo, 'post', 'question', 'A low one', '--from', 'LOW-x')
    loop(loop_bin, repo, 'post', 'review', 'Run under way', '--from', 'LOW-x', '--importance', 'low',
         '--stage', 'in-progress', '--link', 'https://example.org/run')
    batch = {'title': 'Two set-up choices', 'questions': [
        {'text': 'Which mesh?', 'options': ['coarse', {'label': 'fine', 'detail': 'slower'}]},
        {'text': 'Which solver?', 'options': ['implicit', 'explicit'],
         'blocks': [{'type': 'figure', 'src': 'fig.png', 'caption': 'cost'}]}]}
    (tmp / 'batch.json').write_text(json.dumps(batch))
    loop(loop_bin, repo, 'post', 'question', '--from', 'MED-y', '--spec', str(tmp / 'batch.json'))
    (repo / 'nojobs/aaaa0001').mkdir(parents=True)
    (repo / 'nojobs/aaaa0001/state.json').write_text(json.dumps({
        'name': 'HIGH-session-a', 'state': 'blocked', 'tempo': 'blocked', 'updatedAt': '2026-11-23T00:00:00Z',
        'detail': 'waiting on LOOP Q-0001 after drafting the run plan'}))
    loop(loop_bin, repo, 'status', '--force')
    (repo / 'state/people.json').write_text(json.dumps({'students': ['Ana', 'Ben', 'Cal']}))
    (repo / 'state/zotero_collections.json').write_text(json.dumps({'collections': [
        {'key': 'AAAA1111', 'id': 1, 'name': 'ROM'}, {'key': 'BBBB2222', 'id': 2, 'name': 'ROM / OpInf'}]}))
    return repo


def serve(directory):
    handler = lambda *a: http.server.SimpleHTTPRequestHandler(*a, directory=str(directory))
    srv = socketserver.TCPServer(('127.0.0.1', 0), handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


def blob_sha(data):
    return hashlib.sha1(b'blob %d\0' % len(data) + data).hexdigest()


def fake_github(repo):
    def handle(route):
        req = route.request
        u = urlparse(req.url)
        parts = [unquote(p) for p in u.path.split('/')]
        if req.headers.get('authorization') != 'Bearer test-token':
            return route.fulfill(status=401, body='{}')
        if '/git/trees/' in u.path:
            files = sorted(p for p in repo.rglob('*') if p.is_file() and '.loop' not in p.parts)
            blobs = [{'path': str(p.relative_to(repo)), 'type': 'blob', 'sha': blob_sha(p.read_bytes())} for p in files]
            root = hashlib.sha1(json.dumps(blobs).encode()).hexdigest()
            return route.fulfill(status=200, content_type='application/json', body=json.dumps({'sha': root, 'tree': blobs}))
        if parts[4] == 'contents' if len(parts) > 4 else False:
            rel = '/'.join(parts[5:])
            f = repo / rel
            if req.method == 'PUT':
                body = json.loads(req.post_data)
                f.parent.mkdir(parents=True, exist_ok=True)
                f.write_bytes(base64.b64decode(body['content']))
                return route.fulfill(status=201, content_type='application/json',
                                     body=json.dumps({'content': {'path': rel, 'sha': blob_sha(f.read_bytes())}}))
            if not f.is_file():
                return route.fulfill(status=404, body='{}')
            return route.fulfill(status=200, body=f.read_bytes(),
                                 content_type='image/png' if f.suffix == '.png' else 'application/json')
        return route.fulfill(status=404, body='{}')
    return handle


def check(page, cond, what, failures):
    ok = bool(cond)
    print(('ok   ' if ok else 'FAIL ') + what)
    if not ok:
        failures.append(what)

# An interactive block's file: reports what it could do. The network call is spelt so loop check-spec's static scan
# misses it: the frame's own policy must block it at run time.
INTERACTIVE_HTML = """<!doctype html><html><body><p id="out">waiting</p><div style="height: 1000px"></div><script>
const r = ['ran'];
try { parent.document.title; r.push('parent open'); } catch (e) { r.push('parent blocked'); }
try { localStorage.length; r.push('storage open'); } catch (e) { r.push('storage blocked'); }
window['fe' + 'tch']('frame.html').then(() => 'network open', () => 'network blocked').then((f) => {
  r.push(f); const o = document.getElementById('out'); o.textContent = r.join('; '); o.dataset.done = '1'; });
</script></body></html>"""

PDF = b'%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n'

# Records window.open and navigator.share instead of opening anything; `act` sets navigator.userActivation.isActive.
FILE_STUBS = """
window.__opens = []; window.__shared = []; window.__act = true;
window.open = (u) => { const r = { u, href: null }; window.__opens.push(r);
  return { close() { r.closed = true; }, location: { set href(v) { r.href = v; } } }; };
navigator.canShare = () => true;
navigator.share = async (d) => { window.__shared.push(d.files.map((f) => ({ name: f.name, type: f.type, size: f.size }))); };
Object.defineProperty(navigator, 'userActivation', { get: () => ({ isActive: window.__act }) });
"""
STANDALONE = """
const mm = window.matchMedia.bind(window);
window.matchMedia = (q) => q.includes('display-mode: standalone') ? { matches: true, media: q, addEventListener() {}, removeEventListener() {} } : mm(q);
"""


def check_file_links(browser, base, repo, vp, label, failures):
    """A Read entry's PDF opens from the tap that asked for it, typed application/pdf, while the download is slow:
    a browser tab opens a blank tab at once and points it at the file; the installed app shares the file."""
    (repo / 'personal' / 'read-pdf').mkdir(parents=True, exist_ok=True)
    (repo / 'personal' / 'read-pdf' / 'paper.pdf').write_bytes(PDF)
    (repo / 'personal' / 'read-pdf' / 'entry.json').write_text(json.dumps({
        'id': 'read-pdf', 'kind': 'read', 'title': 'PDF paper', 'priority': 'low', 'deadline': None, 'done': False,
        'created': '2026-01-01T00:00:00Z', 'files': ['paper.pdf']}))
    gh = fake_github(repo)

    # A slow PDF download. While `hold` is set, PDF requests wait in `held` until the test fulfils them, so a check that the
    # tap opened the tab before the download ended can't race it (a sleep here runs on the test's thread, inside click()).
    held, hold = [], [False]

    def slow(route):
        if urlparse(route.request.url).path.endswith('.pdf'):
            if hold[0]:
                held.append(route)
                return None
            time.sleep(0.8)
        return gh(route)

    def poll(page, js, timeout=5):
        end = time.time() + timeout
        while time.time() < end:
            v = page.evaluate(js)
            if v:
                return v
            time.sleep(0.05)
        return page.evaluate(js)

    for mode in ('tab', 'app'):
        ctx = browser.new_context(viewport=vp)
        ctx.add_init_script("localStorage.setItem('loop.token','test-token');localStorage.setItem('loop.repo','me/loop');")
        ctx.add_init_script(FILE_STUBS + (STANDALONE if mode == 'app' else ''))
        ctx.route('https://api.github.com/**', slow)
        page = ctx.new_page()
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.goto(base + '#/manual/read')
        link = page.locator('.mrow', has_text='PDF paper').locator('a.flink')
        link.wait_for()
        if mode == 'tab':
            hold[0] = True
            link.click()
            first = page.evaluate('window.__opens.slice()')
            check(page, len(first) == 1 and first[0]['u'] == '' and first[0]['href'] is None,
                  f'{label} PDF link: a tab opens in the tap, before the slow download ends {first}', failures)
            hold[0] = False
            while held:
                gh(held.pop())
            href = poll(page, 'window.__opens[0] && window.__opens[0].href')
            typ = page.evaluate('(u) => fetch(u).then((r) => r.blob()).then((b) => [b.type, b.size])', href) if href else None
            check(page, href and href.startswith('blob:') and typ == ['application/pdf', len(PDF)],
                  f'{label} PDF link: the tab goes to the file, typed application/pdf {href} {typ}', failures)
            link.click()
            again = page.evaluate('window.__opens.slice()')
            check(page, len(again) == 2 and again[1]['u'] == href, f'{label} PDF link: a loaded file opens straight away {again}', failures)
        else:
            link.click()
            shared = poll(page, 'window.__shared.length && window.__shared')
            check(page, page.evaluate('window.__opens.length') == 0 and shared == [[{'name': 'paper.pdf', 'type': 'application/pdf', 'size': len(PDF)}]],
                  f'{label} PDF link (installed app): shares the file, no blob: window {shared}', failures)
            # The tap's activation ran out while the file loaded: the link asks for a second tap, which shares.
            page.reload()
            link.wait_for()
            page.evaluate('window.__act = false')
            link.click()
            poll(page, "document.querySelector('a.flink.ready')")
            check(page, link.inner_text() == 'paper.pdf: tap again to open' and page.evaluate('window.__shared.length') == 0,
                  f'{label} PDF link (installed app): "tap again" once the tap has expired {link.inner_text()!r}', failures)
            page.evaluate('window.__act = true')
            link.click()
            check(page, page.evaluate('window.__shared.length') == 1 and link.inner_text() == 'paper.pdf',
                  f'{label} PDF link (installed app): the second tap shares it', failures)
        check(page, not errors, f'{label} PDF link ({mode}): no page errors {errors}', failures)
        ctx.close()


RELAY = 'https://relay.test.workers.dev'


def check_collab(page, ctx, base, loop_bin, repo, tmp, label, shots, failures):
    """A collab entry: the Content tab's Collab filter; its choices (take-down under More); Update content publishes it
    (`loop collab-sync`); the link opens the shared page (collab.html), which decrypts it and sends entries back through
    the relay; the feedback shows on the entry; Accept and close leaves the shared page read-only."""
    remote = tmp / 'remote'
    env = {'LOOP_COLLAB_REMOTE': str(remote), 'LOOP_COLLAB_RELAY': RELAY}
    spec = {'title': 'Lecture 3 notes', 'page': 'content', 'blocks': [
        {'type': 'text', 'md': 'Read before Friday: $E = mc^2$.'},
        {'type': 'section', 'title': 'Part 1', 'blocks': [{'type': 'figure', 'src': 'fig.png', 'caption': 'Error'}]},
        {'type': 'section', 'title': 'Part 2', 'blocks': [{'type': 'text', 'md': 'More.'}]}]}
    (tmp / 'collab.json').write_text(json.dumps(spec))
    cid = loop(loop_bin, repo, 'post', 'review', '--from', 'HIGH-a', '--importance', 'med', '--collab',
               '--spec', str(tmp / 'collab.json'), '--figure', str(tmp / 'fig.png'))
    item = lambda: json.loads((repo / 'items' / cid / 'item.json').read_text())
    page.goto(base + '#/list/review')
    page.reload()
    page.locator('.switch button', has_text='Collab').click()
    page.wait_for_selector('.switch button.on >> text=Collab')
    ids = page.locator('.cards .card .id').all_inner_texts()
    check(page, ids == [cid], f'Review: the Collab filter shows only collab entries {ids}', failures)

    page.goto(base + f'#/item/{cid}')
    page.wait_for_selector('.collab-box')
    choices = page.locator('.answer .choice-btn').evaluate_all('(bs) => bs.filter((b) => !b.closest(".collab-more")).map((b) => b.dataset.choice)')
    more = page.locator('.collab-more .choice-btn').evaluate_all('(bs) => bs.map((b) => b.dataset.choice)')
    check(page, choices == ['Update content', 'Send follow-up', 'Accept and close'] and more == ['Accept and take down']
          and not page.locator('.collab-more').evaluate('(d) => d.open'),
          f'Collab entry: Update content, Send follow-up, Accept and close; take-down under More {choices} {more}', failures)
    check(page, 'Not shared yet' in page.locator('.collab-state').inner_text() and page.locator('.collab-copy').count() == 0,
          'Collab entry: not shared yet, no link to copy', failures)
    page.locator('.choice-btn[data-choice="Update content"]').click()
    page.locator('.answer button.primary').click()
    page.wait_for_selector('.given')
    ans = [json.loads(f.read_text()) for f in sorted((repo / 'answers' / cid).glob('*.json'))]
    check(page, ans and ans[-1].get('choice') == 'Update content', 'Collab entry: Update content is sent as the choice', failures)
    loop(loop_bin, repo, 'pull')
    out = loop(loop_bin, repo, 'collab-sync', **env)
    c = item()['collab']
    link = f"https://finbarargus.github.io/Finbar_loop_app/collab.html#{c.get('page')}.{c.get('key')}"
    page.reload()
    page.wait_for_selector('.collab-copy')
    check(page, 'published' in out and page.locator('.collab-link code').inner_text() == link
          and 'Shared, version 1' in page.locator('.collab-state').inner_text(),
          f'Collab entry: published, its link shown with Copy link {out!r}', failures)

    # The shared page, served from the published files; the relay writes to the inbox as the Worker does.
    pub = remote / 'Finbar_loop_app'
    sent = []

    def pages(route):
        rel = urlparse(route.request.url).path.lstrip('/')
        f = pub / rel
        return route.fulfill(status=200, body=f.read_bytes()) if f.is_file() else route.fulfill(status=404, body='')

    def relay(route):
        cors = {'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type'}
        if route.request.method == 'OPTIONS':
            return route.fulfill(status=204, headers=cors)
        body = json.loads(route.request.post_data)
        sent.append(body)
        f = remote / 'loop-collab-inbox' / 'feedback' / body['page'] / f'{len(sent)}.json'
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_text(json.dumps(body))
        return route.fulfill(status=200, content_type='application/json', headers=cors, body='{"ok": true}')
    v = ctx.new_page()
    verr = []
    v.on('console', lambda m: verr.append(m.text) if m.type == 'error' else None)
    v.on('pageerror', lambda e: verr.append(str(e)))
    v.route('**/collab/*/*', pages)
    v.route(RELAY + '/**', relay)
    viewer = base.replace('index.html', 'collab.html') + link.split('collab.html', 1)[1]
    v.goto(viewer)
    v.wait_for_selector('.collab-send')
    check(v, v.locator('h2').inner_text() == 'Lecture 3 notes' and v.locator('.katex').count() > 0
          and v.locator('img').first.get_attribute('src').startswith('blob:'),
          'Shared page: decrypted in the browser, with maths and its figure', failures)
    boxes = v.locator('textarea.collab-entry').evaluate_all('(ts) => ts.map((t) => t.dataset.section)')
    check(v, boxes == ['Part 1', 'Part 2', ''], f'Shared page: an entry box per section and one for anything else {boxes}', failures)
    v.locator('.collab-send').click()
    check(v, 'Nothing to send' in v.locator('.collab-send-box .status').inner_text() and not sent,
          'Shared page: an empty Send back sends nothing', failures)
    check(v, v.locator('details.section', has_text='Part 1').evaluate('(d) => d.open'),
          'Shared page: a section holding a figure is drawn open', failures)
    v.locator('textarea[data-section="Part 1"]').fill('Typo in the caption.')
    v.locator('.collab-name').fill('Sam')
    check(v, v.evaluate('document.documentElement.scrollWidth <= innerWidth + 1'), 'Shared page: no sideways scroll', failures)
    if shots:
        v.screenshot(path=f'{shots}/{label}-collab-page.png', full_page=True)
    v.locator('.collab-send').click()
    v.wait_for_selector('.collab-send-box .status >> text=Sent back')
    check(v, sent == [{'page': c['page'], 'name': 'Sam', 'entries': [{'section': 'Part 1', 'text': 'Typo in the caption.'}]}]
          and v.locator('textarea[data-section="Part 1"]').input_value() == '',
          f'Shared page: Send back posts the entries to the relay {sent}', failures)
    loop(loop_bin, repo, 'collab-sync', **env)
    page.reload()
    page.wait_for_selector('.section-given .tmsg', state='attached')
    # T-0544: what was sent back shows under its section, as a thread with Finbar's replies; the Collab box counts.
    thread = lambda sel: page.locator(sel).evaluate_all(
        '(ms) => ms.map((m) => [m.querySelector(".who").textContent.split(" · ")[0], m.querySelector(".ttext").textContent])')
    part = lambda t: thread(f'.section-given[data-section="{t}"] .tmsg')
    fb = page.locator('.collab-box').inner_text()
    check(page, 'Sent back (1)' in fb and 'Sam (1)' in fb and 'Typo' not in fb and part('Part 1') == [['Sam', 'Typo in the caption.']],
          f'Collab entry: what recipients sent back shows under its section, the Collab box counts it {part("Part 1")}', failures)
    page.locator('details.section', has_text='Part 1').evaluate('(d) => { d.open = true; }')
    page.locator('textarea.section-note[data-section="Part 1"]').fill('Fixed, thanks.')
    page.locator('.answer .composer textarea').fill('Thanks Sam')
    page.locator('.choice-btn[data-choice="Update content"]').click()
    page.locator('.answer button.primary').click()
    page.wait_for_selector('.section-given[data-section="Part 1"] .tmsg.finbar', state='attached')
    check(page, part('Part 1') == [['Sam', 'Typo in the caption.'], ['You', 'Fixed, thanks.']]
          and thread('.general-thread .tmsg') == [['You', 'Thanks Sam']]
          and page.locator('.general-thread + .composer').count() == 1,
          f'Collab entry: a reply under a section joins its thread, oldest first; the general comment forms the General thread by the comment box {part("Part 1")}', failures)
    if shots:
        page.screenshot(path=f'{shots}/{label}-collab-entry.png', full_page=True)
    loop(loop_bin, repo, 'pull')
    loop(loop_bin, repo, 'collab-sync', **env)
    v.reload()
    v.wait_for_selector('.collab-general .tmsg')
    vthread = lambda sel: v.locator(sel).evaluate_all(
        '(ms) => ms.map((m) => [m.querySelector(".who").textContent.split(" · ")[0], m.querySelector(".ttext").textContent])')
    p1 = vthread('details.section .collab-thread[data-section="Part 1"] .tmsg')
    check(v, p1 == [['Sam', 'Typo in the caption.'], ['Finbar', 'Fixed, thanks.']]
          and vthread('.collab-general .tmsg') == [['Finbar', 'Thanks Sam']]
          and v.locator('details.section .collab-thread[data-section="Part 1"] + textarea.collab-entry').count() == 1,
          f'Shared page: each section shows its thread above the reply box, Finbar\'s replies by name {p1}', failures)
    if shots:
        v.locator('details.section', has_text='Part 1').evaluate('(d) => { d.open = true; }')
        v.screenshot(path=f'{shots}/{label}-collab-page-threads.png', full_page=True)

    v.goto(viewer.rsplit('.', 1)[0] + '.' + 'A' * 43)
    v.reload()                                         # only the #fragment changed
    v.wait_for_selector('.empty >> text=does not open')
    check(v, v.locator('.collab-send').count() == 0, 'Shared page: a wrong key opens nothing', failures)

    # T-0461: named people. Add Jarrah and Hugh in the app: each gets their own link; Jarrah's page greets him, sends his
    # link's token, and what he sends is kept under his name, apart from the open link's.
    version = item()['collab']['version']
    page.locator('.collab-add-names').fill('Jarrah, Hugh')
    page.locator('.collab-add').click()
    page.wait_for_selector('.given >> text=Add people: Jarrah, Hugh')
    ans = [json.loads(f.read_text()) for f in sorted((repo / 'answers' / cid).glob('*.json'))]
    check(page, ans[-1].get('choice') == 'Add people' and ans[-1].get('people') == ['Jarrah', 'Hugh'],
          f'Collab entry: Add sends the names {ans[-1]}', failures)
    loop(loop_bin, repo, 'pull')
    out = loop(loop_bin, repo, 'collab-sync', **env)
    people = item()['collab']['people']
    links = dict(x.split(': ', 1) for x in loop(loop_bin, repo, 'collab-links', cid).splitlines())
    page.reload()
    page.wait_for_selector('.collab-person')
    rows = page.locator('.collab-person').evaluate_all('(rs) => rs.map((r) => [r.querySelector("b").textContent, r.querySelector("code").textContent])')
    check(page, 'published for Jarrah, Hugh' in out and item()['collab']['version'] == version
          and rows == [['Jarrah', links['Jarrah']], ['Hugh', links['Hugh']]]
          and page.locator('.collab-link code').inner_text() == link,
          f'Collab entry: a link per person, the open link kept, same version {rows} {out!r}', failures)
    v.goto(viewer + '.' + people[0]['token'])
    v.reload()
    v.wait_for_selector('.collab-for')
    check(v, 'For Jarrah' in v.locator('.collab-for').inner_text() and not v.locator('.collab-name').is_visible(),
          'Shared page: a person\'s link greets them by name and asks for no name', failures)
    v.locator('details.section', has_text='Part 2').locator('summary').click()
    v.locator('textarea[data-section="Part 2"]').fill('Default values per BC?')
    v.locator('textarea[data-section=""]').fill('Looks good overall.')
    if shots:
        v.screenshot(path=f'{shots}/{label}-collab-person-page.png', full_page=True)
    v.locator('.collab-send').click()
    v.wait_for_selector('.collab-send-box .status >> text=Sent back')
    check(v, sent[-1] == {'page': c['page'], 'name': 'Jarrah', 'who': people[0]['token'],
                          'entries': [{'section': 'Part 2', 'text': 'Default values per BC?'}, {'section': '', 'text': 'Looks good overall.'}]},
          f'Shared page: a person\'s Send back carries their token {sent[-1]}', failures)
    loop(loop_bin, repo, 'collab-sync', **env)
    page.reload()
    page.wait_for_selector('.section-given[data-section="Part 2"] .tmsg', state='attached')
    counts = page.locator('.collab-count').all_inner_texts()
    check(page, counts == ['Jarrah (1)', 'Hugh (0)', 'Sam (1)'] and part('Part 2') == [['Jarrah', 'Default values per BC?']]
          and thread('.general-thread .tmsg') == [['You', 'Thanks Sam'], ['Jarrah', 'Looks good overall.']],
          f'Collab entry: each person\'s sends counted; their messages in the section threads and General, in time order {counts}', failures)
    if shots:
        page.screenshot(path=f'{shots}/{label}-collab-people.png', full_page=True)

    page.locator('.choice-btn[data-choice="Accept and close"]').click()
    page.locator('.answer button.primary').click()
    page.locator('.given >> text=Accept and close').first.wait_for()
    loop(loop_bin, repo, 'pull')
    loop(loop_bin, repo, 'collab-sync', **env)
    v.goto(viewer)
    v.reload()
    v.wait_for_selector('.callout >> text=closed')
    check(v, v.locator('textarea').count() == 0 and v.locator('.collab-send').count() == 0,
          'Shared page: closed after Accept and close, read-only', failures)
    check(v, not verr, f'Shared page: no console errors {verr}', failures)
    page.reload()
    page.wait_for_selector('.collab-state')
    check(page, 'Closed' in page.locator('.collab-state').inner_text() and item()['status'] == 'answered',
          'Collab entry: answered and shown closed', failures)
    v.close()


def check_sending(browser, base, loop_bin, tmp, vp, label, shots, failures):
    """T-0304: what Finbar sends on an item moves it from Now to Sending at once, with what he sent, when and the session
    it waits on; it no longer counts as blocking. A response (a detail added, a new version) moves it back to Now;
    closing it takes it out of Sending for good. The ledger agrees (index `sending`, `loop sweep`)."""
    (tmp / 'sending').mkdir()
    repo = make_fixture(loop_bin, tmp / 'sending', None)
    ctx = browser.new_context(viewport=vp, has_touch=label == 'phone')
    ctx.add_init_script("try { localStorage.setItem('loop.token','test-token');localStorage.setItem('loop.repo','me/loop'); } catch (e) {}")
    ctx.route('https://api.github.com/**', fake_github(repo))
    page = ctx.new_page()
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    halves = lambda: page.locator('.halves a').all_inner_texts()
    blocking = lambda: page.locator('.tabs a', has_text='Questions').locator('.nb').all_inner_texts()

    def show(half, want):                 # the half's own row, then poll until the counts settle
        page.goto(base + '#/list/question' + (f'/{half}' if half != 'now' else ''))
        page.evaluate('window.LoopApp.route()')
        page.wait_for_selector(f'.halves a.on >> text={half.capitalize()}')
        end = time.time() + 10
        while halves() != want and time.time() < end:
            page.wait_for_timeout(200)
        return halves()

    def ask(qid, text):                   # a detail request from the item page (Enter sends)
        page.goto(base + f'#/item/{qid}')
        page.evaluate('window.LoopApp.route()')
        page.wait_for_selector(f'.item-head .id >> text={qid}')
        box = page.locator('details.detail').last
        box.locator('textarea').fill(text)
        box.locator('textarea').press('Enter')
        page.wait_for_selector('.exchange .who.pending')

    got = show('now', ['Now3', 'Sending0', 'Later0'])
    check(page, got == ['Now3', 'Sending0', 'Later0'] and blocking() == ['1'],
          f'Sending: Now / Sending / Later row, the blocking question counted {got} {blocking()}', failures)
    t0 = time.time()
    ask('Q-0001', 'Which runs failed?')
    check(page, page.locator('.item-head .badge.sending', has_text='waiting on HIGH-session-a').count() == 1,
          'Sending: the item page says it waits on its session', failures)
    got = show('now', ['Now2', 'Sending1', 'Later0'])
    check(page, got == ['Now2', 'Sending1', 'Later0'] and blocking() == [] and page.locator('.card[data-id="Q-0001"]').count() == 0,
          f'Sending: a detail request moves the item out of Now at once, and it stops counting as blocking {got} {blocking()}', failures)
    show('sending', ['Now2', 'Sending1', 'Later0'])
    card = page.locator('.card[data-id="Q-0001"]')
    page.wait_for_selector('.card .sentline >> text=You sent')
    line = card.locator('.sentline').inner_text()
    check(page, 'You sent a detail request: “Which runs failed?”' in line and 'waiting on HIGH-session-a' in line
          and card.locator('.badge.block').count() == 0 and card.locator('.laterbtn').count() == 0
          and page.locator('.halves .nb').count() == 0,
          f'Sending card: what was sent, when, who it waits on; no blocking badge ({line!r})', failures)
    check(page, page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1'), 'Sending tab: no sideways scroll', failures)
    if shots:
        page.screenshot(path=f'{shots}/{label}-sending.png', full_page=True)
    loop(loop_bin, repo, 'pull')
    row = {r['id']: r for r in json.loads((repo / 'index.json').read_text())['items']}['Q-0001']
    check(page, row['sending'] and not row['blocking_now'] and 'sending: 1 (waiting on their sessions)' in loop(loop_bin, repo, 'sweep'),
          'Sending: the ledger agrees (index, loop sweep)', failures)

    while time.time() - t0 < 1.2:          # the response comes after the send, to the second
        time.sleep(0.1)
    loop(loop_bin, repo, 'add-detail', 'Q-0001', '--text', 'Runs 3 and 7.')
    got = show('now', ['Now3', 'Sending0', 'Later0'])
    check(page, got == ['Now3', 'Sending0', 'Later0'] and blocking() == ['1'] and page.locator('.card[data-id="Q-0001"]').count() == 1,
          f'Sending: the response moves it back to Now, blocking again {got} {blocking()}', failures)

    ask('Q-0002', 'Is this still needed?')
    got = show('sending', ['Now2', 'Sending1', 'Later0'])
    check(page, got == ['Now2', 'Sending1', 'Later0'] and page.locator('.card[data-id="Q-0002"]').count() == 1,
          f'Sending: a second item sent on {got}', failures)
    loop(loop_bin, repo, 'close', 'Q-0002', '--reason', 'not needed')
    got = show('sending', ['Now2', 'Sending0', 'Later0'])
    check(page, got == ['Now2', 'Sending0', 'Later0'] and page.locator('.card').count() == 0,
          f'Sending: closing it takes it out for good {got}', failures)

    # An "Update content" tap on a collab entry is recorded, never delivered: once the ledger has read it, not Sending.
    (tmp / 'sending' / 'c.json').write_text(json.dumps({'title': 'Shared page', 'blocks': [{'type': 'text', 'md': 'x'}]}))
    cid = loop(loop_bin, repo, 'post', 'review', '--from', 'HIGH-session-a', '--importance', 'low', '--collab',
               '--spec', str(tmp / 'sending' / 'c.json')).strip()
    time.sleep(1.1)
    stamp = time.strftime('%Y%m%dT%H%M%SZ', time.gmtime())
    (repo / 'answers' / cid).mkdir(parents=True, exist_ok=True)
    (repo / 'answers' / cid / f'{stamp}-upd.json').write_text(json.dumps({'id': cid, 'kind': 'answer', 'choice': 'Update content', 'text': ''}))
    time.sleep(1.1)                       # the ledger reads it a second or more later
    loop(loop_bin, repo, 'pull')
    row = {r['id']: r for r in json.loads((repo / 'index.json').read_text())['items']}[cid]
    page.goto(base + f'#/item/{cid}')
    page.evaluate('window.LoopApp.route()')
    page.wait_for_selector(f'.item-head .id >> text={cid}')
    check(page, not row['sending'] and page.locator('.item-head .badge.sending').count() == 0,
          f'Sending: an Update content tap the ledger has read is not Sending (index {row["sending"]})', failures)

    # Once shared, its links show with a Links sent button; only pressing it moves the entry to Sending (Finbar, 4 Dec).
    ip = repo / 'items' / cid / 'item.json'
    it = json.loads(ip.read_text())
    it['collab'].update(page='pg1', key='k1', version=1, published=it['collab']['since'])   # as collab-sync publishes
    ip.write_text(json.dumps(it))
    loop(loop_bin, repo, 'pull')
    page.goto(base + f'#/item/{cid}')
    page.evaluate('window.LoopApp.route()')
    page.wait_for_selector('.collab-links-sent')
    check(page, page.locator('.collab-link').count() == 1 and page.locator('.item-head .badge.sending').count() == 0,
          'Sending: a shared collab entry shows its link and a Links sent button, and is not Sending', failures)
    page.locator('.collab-links-sent').click()
    page.wait_for_selector('.collab-sent')
    check(page, page.locator('.item-head .badge.sending', has_text='waiting on HIGH-session-a').count() == 1,
          'Sending: Links sent moves it to Sending at once', failures)
    time.sleep(1.1)
    loop(loop_bin, repo, 'pull')
    row = {r['id']: r for r in json.loads((repo / 'index.json').read_text())['items']}[cid]
    check(page, row['sending'] and json.loads(ip.read_text())['collab'].get('links_sent'),
          'Sending: the ledger agrees after Links sent (index sending, collab.links_sent)', failures)
    check(page, not errors, f'Sending: no page errors {errors}', failures)
    ctx.close()


def check_send_at_once(browser, base, loop_bin, tmp, vp, label, shots, failures):
    """Send review shows Sent and Next at once while the write runs behind (Finbar, Q-0447). A write that fails is
    tried again (three tries); if all fail, a banner links to the item and the reply is back on it."""
    (tmp / 'send-at-once').mkdir()
    repo = make_fixture(loop_bin, tmp / 'send-at-once', None)
    ids = [loop(loop_bin, repo, 'post', 'review', f'Fit results {k}', '--from', 'HIGH-fit', '--importance', 'med',
                '--link', f'https://example.org/fit{k}').strip()
           for k in range(3)]
    fail = {'n': 0}                                 # answers/ writes still to refuse
    fake = fake_github(repo)

    def handle(route):
        if route.request.method == 'PUT' and '/contents/answers/' in route.request.url and fail['n'] > 0:
            fail['n'] -= 1
            return route.fulfill(status=500, body='{}')
        return fake(route)
    ctx = browser.new_context(viewport=vp, has_touch=label == 'phone')
    ctx.add_init_script("try { localStorage.setItem('loop.token','test-token');localStorage.setItem('loop.repo','me/loop'); } catch (e) {}")
    ctx.add_init_script("""(() => {
      const f = window.fetch;
      window.fetch = (u, o) => window.__slowPut && o && o.method === 'PUT' ? new Promise((r) => setTimeout(r, 3000)).then(() => f(u, o)) : f(u, o);
    })()""")
    ctx.route('https://api.github.com/**', handle)
    page = ctx.new_page()
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.goto(base + '#/list/review')
    page.wait_for_selector('.card')

    def review(cid, comment):
        page.evaluate(f"location.hash = '#/item/{cid}'")
        page.wait_for_selector(f'.item-head .id >> text={cid}')
        page.locator('section.answer .choice-btn[data-choice="Understood"]').click()
        page.locator('section.answer textarea').fill(comment)
        t0 = time.time()
        page.locator('section.answer button.primary').click()
        page.wait_for_selector('section.answer .after >> text=Sent.')
        return time.time() - t0

    page.evaluate('window.__slowPut = true')
    took = review(ids[0], 'slow write')
    check(page, took < 1.0 and page.locator('section.answer .after a.next').count() == 1,
          f'Send at once: Sent and Next shown {took:.2f} s after the click, the write held back 3 s', failures)
    page.evaluate('window.__slowPut = false')
    end = time.time() + 10
    while not list((repo / 'answers' / ids[0]).glob('*.json')) and time.time() < end:
        page.wait_for_timeout(200)
    check(page, len(list((repo / 'answers' / ids[0]).glob('*.json'))) == 1, 'Send at once: the slow write landed', failures)

    fail['n'] = 2
    review(ids[1], 'fails twice')
    end = time.time() + 10
    while not list((repo / 'answers' / ids[1]).glob('*.json')) and time.time() < end:
        page.wait_for_timeout(200)
    check(page, len(list((repo / 'answers' / ids[1]).glob('*.json'))) == 1 and page.locator('.sendfail').count() == 0,
          'Send at once: a write refused twice is sent on its third try, no banner', failures)

    fail['n'] = 99
    review(ids[2], 'never lands')
    page.evaluate("location.hash = '#/list/review'")
    page.wait_for_selector('.sendfail', timeout=15000)
    bar = page.locator('.sendfail').inner_text()
    check(page, ids[2] in bar and 'Not sent' in bar and not (repo / 'answers' / ids[2]).exists(),
          f'Send at once: after three refused tries a banner names the item on another page ({bar!r})', failures)
    if shots:
        page.screenshot(path=f'{shots}/{label}-send-failed.png')
    fail['n'] = 0
    page.locator('.sendfail a').click()
    page.wait_for_selector(f'.item-head .id >> text={ids[2]}')
    box = page.locator('section.answer textarea').input_value()
    on = page.locator('section.answer .choice-btn.on').get_attribute('data-choice') if page.locator('section.answer .choice-btn.on').count() else None
    check(page, box == 'never lands' and on == 'Understood' and page.locator('.sendfail').count() == 0,
          f'Send at once: the failed reply is back on the item (comment {box!r}, choice {on!r}), banner gone', failures)
    check(page, not errors, f'Send at once: no page errors {errors}', failures)
    ctx.close()


def check_send_next(browser, base, loop_bin, tmp, vp, label, shots, failures):
    """Next after a send opens without waiting on GitHub: the write is already in the loaded tree (no tree reload
    before the page draws) and the next item's item.json was fetched while the sent item was open."""
    (tmp / 'send-next').mkdir()
    repo = make_fixture(loop_bin, tmp / 'send-next', None)
    ctx = browser.new_context(viewport=vp, has_touch=label == 'phone')
    ctx.add_init_script("try { localStorage.setItem('loop.token','test-token');localStorage.setItem('loop.repo','me/loop'); } catch (e) {}")
    ctx.add_init_script("""(() => {
      const f = window.fetch; window.__fetches = [];
      window.fetch = (u, o) => {
        window.__fetches.push({ u: String(u), t: performance.now() });
        return window.__slowTree && String(u).includes('/git/trees/') ? new Promise((r) => setTimeout(r, 2000)).then(() => f(u, o)) : f(u, o);
      };
    })()""")
    ctx.route('https://api.github.com/**', fake_github(repo))
    page = ctx.new_page()
    page.goto(base + '#/list/question')
    page.wait_for_selector('.card')
    page.evaluate("location.hash = '#/item/Q-0001'")
    page.wait_for_selector('.item-head .id >> text=Q-0001')
    page.locator('.question .choice-btn').first.click()
    page.locator('section.answer button.primary').click()
    nxt = page.locator('section.answer .after a.next')
    nxt.wait_for()
    target = nxt.get_attribute('href').split('/')[-1]
    page.wait_for_timeout(500)                      # the prefetch of the next item has had time to finish
    page.evaluate("""(id) => {
      window.__fetches = []; window.__drawn = null; window.__slowTree = true; window.__clicked = performance.now();
      new MutationObserver((ms, o) => {
        const x = document.querySelector('.item-head .id');
        if (x && x.textContent === id) { window.__drawn = performance.now(); o.disconnect(); }
      }).observe(document.getElementById('main'), { childList: true, subtree: true });
    }""", target)
    nxt.click()
    page.wait_for_selector(f'.item-head .id >> text={target}')
    ms = page.evaluate("window.__drawn - window.__clicked")
    before = page.evaluate("window.__fetches.filter(x => x.t <= window.__drawn).map(x => x.u)")
    check(page, ms < 1000, f'Next after a send draws {target} without waiting on a tree reload (2 s here): {ms:.0f} ms', failures)
    check(page, not [u for u in before if f'/items/{target}/item.json' in u],
          f'Next after a send: {target}\'s item.json was fetched before the click {before}', failures)
    ctx.close()


def check_quick_answer(browser, base, loop_bin, tmp, vp, label, shots, failures):
    """Quick answer (Finbar, 2026-12-04): a right-click on a card (on a phone a long-press released without moving)
    opens a menu of the entry's options; picking one sends the Answer button's record, which the ledger reads."""
    (tmp / 'quick').mkdir()
    repo = make_fixture(loop_bin, tmp / 'quick', None)
    ctx = browser.new_context(viewport=vp, has_touch=label == 'phone')
    ctx.add_init_script("try { localStorage.setItem('loop.token','test-token');localStorage.setItem('loop.repo','me/loop'); } catch (e) {}")
    ctx.route('https://api.github.com/**', fake_github(repo))
    page = ctx.new_page()
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.goto(base + '#/list/question')
    page.evaluate('window.LoopApp.route()')
    card = page.locator('.card[data-id="Q-0001"]')
    card.wait_for()
    box = card.bounding_box()
    x, y = box['x'] + box['width'] / 2, box['y'] + 12
    if label == 'phone':                       # a real touch held past the pair-drag delay, released in place
        cdp = ctx.new_cdp_session(page)
        cdp.send('Input.dispatchTouchEvent', {'type': 'touchStart', 'touchPoints': [{'x': x, 'y': y}]})
        page.wait_for_timeout(700)
        cdp.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []})
    else:
        card.click(button='right', position={'x': box['width'] / 2, 'y': 12})
    page.wait_for_selector('.quickmenu .qm-opt')
    opts = page.locator('.quickmenu .qm-opt').all_inner_texts()
    check(page, opts == ['Small step', 'Large step'] and page.locator('.quickmenu .qm-open').count() == 1
          and page.locator('.dragghost').count() == 0 and 'null' not in page.locator('.quickmenu').inner_text(),
          f'Quick answer: the menu lists the options and Open ({"long-press" if label == "phone" else "right-click"}) {opts}', failures)
    if shots:
        page.screenshot(path=f'{shots}/{label}-quick-answer.png')
    page.locator('.quickmenu .qm-opt', has_text='Large step').click()
    page.wait_for_selector('.notice', state='attached')
    names = sorted(p.name for p in (repo / 'answers' / 'Q-0001').glob('*.json'))
    a = json.loads((repo / 'answers' / 'Q-0001' / names[-1]).read_text()) if names else {}
    check(page, page.locator('.quickmenu').count() == 0 and a.get('choice') == 'Large step'
          and a.get('answers') == [{'question': 0, 'asked': 'Which step size for the run?', 'choice': 'Large step', 'text': ''}],
          f'Quick answer: picking an option sends the Answer button\'s record {a}', failures)
    loop(loop_bin, repo, 'pull')
    item = json.loads((repo / 'items/Q-0001/item.json').read_text())
    check(page, item['status'] == 'answered', f'Quick answer: the ledger records it ({item["status"]})', failures)

    # T-0529: every entry kind with answer choices on its page offers the same choices in the menu (a content entry,
    # a PR review, a collab entry, a batch question); those needing a comment end in "…" and open the page instead.
    (tmp / 'quick' / 'c.json').write_text(json.dumps({'title': 'Calibration results', 'blocks': [{'type': 'text', 'md': 'Fit.'}]}))
    content = loop(loop_bin, repo, 'post', 'review', '--from', 'HIGH-session-a', '--importance', 'med',
                   '--spec', str(tmp / 'quick' / 'c.json')).strip()
    collab = loop(loop_bin, repo, 'post', 'review', '--from', 'HIGH-session-a', '--importance', 'low', '--collab',
                  '--spec', str(tmp / 'quick' / 'c.json')).strip()
    rows = json.loads((repo / 'index.json').read_text())['items']
    pr = next(r['id'] for r in rows if r.get('category') == 'pr' and r['status'] == 'open')
    batch = next(r['id'] for r in rows if r['title'] == 'Two set-up choices')

    def menu_for(iid, tab):
        page.goto(base + f'#/list/{tab}')
        page.evaluate('window.LoopApp.route()')
        c = page.locator(f'.card[data-id="{iid}"]')
        c.wait_for()
        c.click(button='right', position={'x': 20, 'y': 12})
        page.wait_for_selector(f'.quickmenu[data-id="{iid}"] .qm-opt')
        return page.locator('.quickmenu .qm-opt').all_inner_texts()

    for iid, tab in ((content, 'review'), (pr, 'review'), (collab, 'review'), (batch, 'question')):
        page.goto(base + f'#/item/{iid}')
        page.evaluate('window.LoopApp.route()')
        page.wait_for_selector('#main .choice-btn')
        on_page = [t.strip() for t in page.locator('#main .choice-btn b').all_text_contents()]   # More's are hidden
        in_menu = [t.removesuffix('…') for t in menu_for(iid, tab)]
        check(page, in_menu == on_page, f'Quick answer: {iid}\'s menu matches its page\'s choices: menu {in_menu}, page {on_page}', failures)
        if iid == content and shots:
            page.screenshot(path=f'{shots}/{label}-quick-review.png')
        page.keyboard.press('Escape')

    # A choice that needs a comment opens the entry with it picked, at the comment box, and sends nothing.
    menu_for(content, 'review')
    page.locator('.quickmenu .qm-opt', has_text='Have questions').click()
    page.wait_for_selector('.choice-btn.on')
    focused = page.evaluate("document.activeElement && document.activeElement.closest('section.answer') !== null")
    check(page, location_hash(page) == f'#/item/{content}' and page.locator('.choice-btn.on b').inner_text() == 'Have questions (in the comments)'
          and focused and not (repo / 'answers' / content).exists(),
          f'Quick answer: Have questions opens {content} with it picked, comment box focused, nothing sent', failures)
    # A plain choice is sent as Send review records it.
    menu_for(content, 'review')
    page.locator('.quickmenu .qm-opt', has_text="don't message").click()
    page.wait_for_selector('.notice', state='attached')
    sent = [json.loads(p.read_text()) for p in sorted((repo / 'answers' / content).glob('*.json'))]
    check(page, [a.get('choice') for a in sent] == ['Understood (no send)'] and sent[0].get('text') == '',
          f'Quick answer: "Understood, don\'t message the agent" records the quiet choice {sent}', failures)
    check(page, not errors, f'Quick answer: no page errors {errors}', failures)
    ctx.close()


def location_hash(page):
    return page.evaluate('location.hash')


def check_about(browser, base, loop_bin, tmp, vp, label, shots, failures):
    """T-0309: a question posted --about an entry links it at the very top of the question page; the entry links back
    to the question (with its state) at the bottom, above Your review, before and after Finbar sends his review."""
    (tmp / 'about').mkdir()
    repo = make_fixture(loop_bin, tmp / 'about', None)
    (tmp / 'about' / 'c.json').write_text(json.dumps({'title': 'Oxy calibration results', 'blocks': [{'type': 'text', 'md': 'Fit.'}]}))
    cid = loop(loop_bin, repo, 'post', 'review', '--from', 'HIGH-oxy', '--importance', 'high',
               '--spec', str(tmp / 'about' / 'c.json')).strip()
    qid = loop(loop_bin, repo, 'post', 'question', 'Which fit do we keep?', '--from', 'HIGH-oxy', '--about', cid).strip()
    ctx = browser.new_context(viewport=vp, has_touch=label == 'phone')
    ctx.add_init_script("try { localStorage.setItem('loop.token','test-token');localStorage.setItem('loop.repo','me/loop'); } catch (e) {}")
    ctx.route('https://api.github.com/**', fake_github(repo))
    page = ctx.new_page()
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.goto(base + f'#/item/{qid}')
    page.evaluate('window.LoopApp.route()')
    page.wait_for_selector(f'.item-head .id >> text={qid}')
    top = page.locator('.item-head .about-box')
    first = page.evaluate("[...document.querySelector('.item-head').children].findIndex((c) => c.classList.contains('about-box'))")
    check(page, top.count() == 1 and cid in top.inner_text() and 'Oxy calibration results' in top.inner_text() and first == 1,
          f'About: the question links its entry at the top, under the back row (position {first})', failures)
    if shots:
        page.screenshot(path=f'{shots}/{label}-about-question.png')
    top.locator('a.aboutlink').click()
    page.wait_for_selector(f'.item-head .id >> text={cid}')
    asked = page.locator('section.about-box.asked')
    order = page.evaluate("(() => { const b = document.querySelector('section.about-box.asked'); const a = document.querySelector('section.answer');"
                          " return !!(b && a && b.compareDocumentPosition(a) & Node.DOCUMENT_POSITION_FOLLOWING); })()")
    check(page, asked.count() == 1 and qid in asked.inner_text() and 'Which fit do we keep?' in asked.inner_text()
          and 'open' in asked.inner_text() and order,
          'About: the entry links back to the question, with its state, just above Your review', failures)
    page.locator('section.answer .choice-btn[data-choice="Understood"]').click()
    page.locator('section.answer button.primary').click()
    page.wait_for_selector('section.answer .after >> text=Sent.')
    after = page.locator('section.answer .asked-after a.aboutlink')
    check(page, asked.count() == 1 and after.count() == 1 and qid in after.inner_text(),
          'About: after Send review the question is still linked, also beside "Sent."', failures)
    if shots:
        page.screenshot(path=f'{shots}/{label}-about-entry.png', full_page=True)
    after.click()
    page.wait_for_selector(f'.item-head .id >> text={qid}')
    check(page, page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1'), 'About: no sideways scroll', failures)
    check(page, not errors, f'About: no page errors {errors}', failures)
    ctx.close()


def check_ai_review(browser, base, loop_bin, tmp, vp, label, shots, failures):
    """T-1568: a review marked --ai-review says under-ai-review and why, on its card and page, and sorts last until cleared."""
    (tmp / 'ai').mkdir()
    repo = make_fixture(loop_bin, tmp / 'ai', None)
    rid = loop(loop_bin, repo, 'post', 'review', 'PR 931', '--from', 'LOOP', '--importance', 'high', '--blocking',
               '--link', 'https://github.com/org/repo/pull/931', '--ai-review', 'the fixes are being retested').strip()
    ctx = browser.new_context(viewport=vp, has_touch=label == 'phone')
    ctx.add_init_script("try { localStorage.setItem('loop.token','test-token');localStorage.setItem('loop.repo','me/loop'); } catch (e) {}")
    ctx.route('https://api.github.com/**', fake_github(repo))
    page = ctx.new_page()
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.goto(base + '#/list/review')
    page.evaluate('window.LoopApp.route()')
    card = page.locator(f'.card[data-id="{rid}"]')
    card.wait_for()
    check(page, card.locator('.badge.ai-review').inner_text() == 'under-ai-review'
          and 'the fixes are being retested' in card.inner_text() and card.locator('.badge.block').count() == 0,
          f'AI review: the card says under-ai-review and why {card.inner_text()!r}', failures)
    check(page, page.locator('.cards .card').last.get_attribute('data-id') == rid, 'AI review: the marked entry is last', failures)
    if shots:
        page.screenshot(path=f'{shots}/{label}-ai-review-list.png')
    card.locator('.title').click()
    page.wait_for_selector(f'.item-head .id >> text={rid}')
    head = page.locator('.item-head')
    check(page, head.locator('.badge.ai-review').count() == 1 and 'the fixes are being retested' in head.inner_text()
          and head.locator('.badge.soon').count() == 0, 'AI review: the page says it at the top', failures)
    check(page, page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1'), 'AI review: no sideways scroll', failures)
    if shots:
        page.screenshot(path=f'{shots}/{label}-ai-review-entry.png')
    loop(loop_bin, repo, 'update', rid, '--ai-review', '')
    page.goto(base + '#/list/review')
    page.reload()
    card.wait_for()
    try:
        card.locator('.badge.ai-review').wait_for(state='detached', timeout=8000)
    except Exception:
        pass
    check(page, card.locator('.badge.ai-review').count() == 0 and page.locator('.cards .card').first.get_attribute('data-id') == rid,
          'AI review: cleared, the label goes and the entry is first again', failures)
    check(page, not errors, f'AI review: no page errors {errors}', failures)
    ctx.close()


def check_topic_view(browser, base, loop_bin, tmp, vp, label, shots, failures):
    """T-2532: Review and Questions by topic: a heading per project, the highest total first, priority order inside, kept on reload."""
    (tmp / 'topic').mkdir()
    repo = make_fixture(loop_bin, tmp / 'topic', None)
    for f in (repo / 'items').glob('[CQR]-*'):      # only this check's entries
        loop(loop_bin, repo, 'close', f.name, '--reason', 'not in this check')
    asked = [loop(loop_bin, repo, 'post', 'question', t, '--from', 'LOOP', '--importance', i).strip().split()[0] for t, i in (
        ('Alpha: which step?', 'high'), ('CA #7: which solver?', 'med'), ('Go on: with what?', 'med'), ('CA mesh: how fine?', 'med'))]
    def post(title, imp, *more, pr=None):
        link = ('--link', f'https://github.com/org/{pr}/pull/{abs(hash(title)) % 900 + 1}') if pr else ()
        return loop(loop_bin, repo, 'post', 'review', title, '--from', 'LOOP', '--importance', imp, *link, *more).strip().split()[0]
    solo = post('Alpha: the one high entry', 'high', pr='alpha')
    ca = [post('CA #12: a low fix', 'low', pr='circulatory_autogen'), post('CA release: notes', 'med', pr='circulatory_autogen'),
          post('Fix the solver', 'med', pr='circulatory_autogen')]
    held = [post(f'Held #{n}: not ready', 'high', '--ai-review', 'being retested', pr='held') for n in (1, 2)]
    ctx = browser.new_context(viewport=vp, has_touch=label == 'phone')
    ctx.add_init_script("try { localStorage.setItem('loop.token','test-token');localStorage.setItem('loop.repo','me/loop'); } catch (e) {}")
    ctx.route('https://api.github.com/**', fake_github(repo))
    page = ctx.new_page()
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.goto(base + '#/list/review')
    page.evaluate('window.LoopApp.route()')
    page.locator(f'.card[data-id="{solo}"]').wait_for()
    rows = lambda: page.locator('.cards > *').evaluate_all(
        "els => els.map((e) => e.dataset.id || [...e.childNodes].map((n) => n.textContent).join(' '))")
    by_priority = [solo, ca[1], ca[2], ca[0], *held]
    check(page, rows() == by_priority, f'Topic view: priority order is the default {rows()}', failures)
    page.locator('.switch.view button', has_text='By topic').click()
    page.locator('.cards .topic').first.wait_for()
    want = ['CA 3', ca[1], ca[2], ca[0], 'Alpha 1', solo, 'Held 2', *held]
    check(page, rows() == want, f'Topic view: projects by total priority, entries in priority order {rows()}', failures)
    check(page, page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1'), 'Topic view: no sideways scroll', failures)
    if shots:
        page.screenshot(path=f'{shots}/{label}-topic-view.png')
    page.reload()
    page.locator('.cards .topic').first.wait_for()
    check(page, rows() == want, f'Topic view: kept after a reload {rows()}', failures)
    page.locator(f'.card[data-id="{ca[0]}"] .title').click()
    page.wait_for_selector(f'.item-head .id >> text={ca[0]}')
    check(page, solo in page.locator('a.next').first.inner_text(), 'Topic view: Next goes on to the next heading', failures)
    page.goto(base + '#/list/question')
    page.locator(f'.card[data-id="{asked[0]}"]').wait_for()
    check(page, rows() == asked, f'Topic view: Questions keeps its own order, by priority at first {rows()}', failures)
    page.locator('.switch.view button', has_text='By topic').click()
    page.locator('.cards .topic').first.wait_for()
    want_q = ['CA 2', asked[1], asked[3], 'Alpha 1', asked[0], 'Other 1', asked[2]]
    check(page, rows() == want_q, f'Topic view: questions by project, one with no known project under Other {rows()}', failures)
    if shots:
        page.screenshot(path=f'{shots}/{label}-topic-view-questions.png')
    page.reload()
    page.locator('.cards .topic').first.wait_for()
    check(page, rows() == want_q, f'Topic view: Questions kept after a reload {rows()}', failures)
    page.goto(base + '#/list/review')
    page.locator('.switch.view button', has_text='By priority').click()
    page.locator('.cards .topic').first.wait_for(state='detached')
    check(page, rows() == by_priority, f'Topic view: back to priority order {rows()}', failures)
    check(page, not errors, f'Topic view: no page errors {errors}', failures)
    ctx.close()


def check_next_filter(browser, base, loop_bin, tmp, vp, label, shots, failures):
    """T-2537: Next and "n of m" follow the filter chosen in the tab the entry was opened from, by priority and by topic;
    an entry set aside while it is open keeps its place; one opened from a link has no filter."""
    (tmp / 'next-filter').mkdir()
    repo = make_fixture(loop_bin, tmp / 'next-filter', None)
    for f in (repo / 'items').glob('[CQR]-*'):      # only this check's reviews
        loop(loop_bin, repo, 'close', f.name, '--reason', 'not in this check')
    def post(title, stage):
        return loop(loop_bin, repo, 'post', 'review', title, '--from', 'LOOP', '--importance', 'med', '--stage', stage,
                    '--link', 'https://example.org/run').strip().split()[0]
    a, b, c, d, e = [post(f'{t}: entry', s) for t, s in (('Alpha', 'in-progress'), ('Beta', 'ready'), ('Beta', 'in-progress'),
                                                         ('Alpha', 'in-progress'), ('Alpha', 'ready'))]
    ctx = browser.new_context(viewport=vp, has_touch=label == 'phone')
    ctx.add_init_script("try { localStorage.setItem('loop.token','test-token');localStorage.setItem('loop.repo','me/loop'); } catch (e) {}")
    ctx.route('https://api.github.com/**', fake_github(repo))
    page = ctx.new_page()
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    listed = lambda: page.locator('.cards .card').evaluate_all('els => els.map((e) => e.dataset.id)')
    shown = lambda i: page.wait_for_selector(f'.item-head .id >> text={i}')
    nxt = lambda: page.locator('.item-head a.next')
    def walk(start):                    # the entries Next opens from `start`, until it is back there
        page.locator(f'.card[data-id="{start}"] .title').click()
        shown(start)
        seen, pos = [start], [page.locator('.item-head .pos').inner_text()]
        while nxt().count() and len(seen) < 7:
            i = nxt().get_attribute('href').split('/')[-1]
            if i == start:
                break
            nxt().click()
            shown(i)
            seen.append(i)
            pos.append(page.locator('.item-head .pos').inner_text())
        return seen, pos
    for view in ('By priority', 'By topic'):
        page.goto(base + '#/list/review')
        page.evaluate('window.LoopApp.route()')
        page.locator('.switch.view button', has_text=view).click()
        page.locator('.switch:not(.view) button', has_text='In progress').click()
        page.locator(f'.card[data-id="{b}"]').wait_for(state='detached')
        want = listed()
        seen, pos = walk(want[0])
        check(page, want == ([a, d, c] if view == 'By topic' else [a, c, d]) and seen == want and pos == ['1 of 3', '2 of 3', '3 of 3'],
              f'Next, {view}, In progress: opens the listed entries in order {want} {seen} {pos}', failures)
    page.goto(base + '#/list/review')
    page.locator('.switch.view button', has_text='By priority').click()
    page.locator('.cards .topic').first.wait_for(state='detached')
    want = listed()
    page.locator(f'.card[data-id="{want[1]}"] .title').click()
    shown(want[1])
    page.locator('.item-head .laterbtn', has_text='Later').click()
    page.wait_for_selector('.item-head .laterbtn.on >> text=Move to Now')
    page.evaluate('window.LoopApp.route()')
    page.locator('.item-head .pos').wait_for(state='detached')
    check(page, want[2] in nxt().inner_text(), f'Next: an entry set aside goes on to the one after it {want}', failures)
    page.goto('about:blank')
    page.goto(base + f'#/item/{b}')
    shown(b)
    check(page, page.locator('.item-head .pos').inner_text().endswith('of 4'), 'Next: opened from a link, no filter applies', failures)
    # Questions: its own filter and order, whatever Review's are.
    q = [loop(loop_bin, repo, 'post', 'question', f'{t}: which one?', '--from', 's', '--importance', 'med',
              *(('--blocking', '--holds-up', 'the run') if blocks else ())).strip().split()[0]
         for t, blocks in (('Alpha', True), ('Beta', True), ('Alpha', False), ('Alpha', True))]
    page.goto(base + '#/list/question')
    page.locator('#refresh').click()
    page.locator(f'.card[data-id="{q[3]}"]').wait_for()
    page.locator('.switch.view button', has_text='By topic').click()
    page.locator('.switch:not(.view) button', has_text='Blocking').first.click()
    page.locator(f'.card[data-id="{q[2]}"]').wait_for(state='detached')
    want = listed()
    seen, pos = walk(want[0])
    check(page, want == [q[0], q[3], q[1]] and seen[:3] == want and [x.split()[0] for x in pos[:3]] == ['1', '2', '3'],
          f'Next, Questions by topic, Blocking: opens the listed questions in order {want} {seen} {pos}', failures)
    check(page, not errors, f'Next with a filter: no page errors {errors}', failures)
    ctx.close()


def check_attach_files(browser, base, loop_bin, tmp, vp, label, shots, failures):
    """T-2680 (Finbar, Q-0823): an answer takes any file, e.g. a PDF from a phone. It survives a redraw, a failed send gives
    it back, a too big one is refused, and it lands beside the answer, where the ledger reads its path."""
    d = tmp / 'attach'
    d.mkdir()
    repo = make_fixture(loop_bin, d, None)
    pdf = b'%PDF-1.4\n' + bytes(range(256)) * 1200 + b'%%EOF'
    (d / 'Guth 1990 (final).pdf').write_bytes(pdf)
    (d / 'fits.json').write_text('{"choice": "Large step"}')
    (d / 'huge.pdf').write_bytes(b'0' * 25_100_000)
    fail, fake = {'n': 0}, fake_github(repo)

    def handle(route):
        if route.request.method == 'PUT' and '/contents/answers/' in route.request.url:
            if fail['n'] > 0:
                fail['n'] -= 1
                return route.fulfill(status=500, body='{}')
        return fake(route)
    ctx = browser.new_context(viewport=vp, has_touch=label == 'phone')
    ctx.add_init_script("try { localStorage.setItem('loop.token','test-token');localStorage.setItem('loop.repo','me/loop'); } catch (e) {}")
    ctx.add_init_script("""(() => {
      const f = window.fetch;
      window.fetch = (u, o) => window.__slowPut && o && o.method === 'PUT' ? new Promise((r) => setTimeout(r, 1200)).then(() => f(u, o)) : f(u, o);
    })()""")
    ctx.route('https://api.github.com/**', handle)
    page = ctx.new_page()
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.goto(base + '#/item/Q-0001')
    page.wait_for_selector('.item-head .id >> text=Q-0001')
    box = page.locator('section.answer .composer')
    thumbs = lambda: [t.replace('\u00d7', '').strip() for t in box.locator('.thumb').all_inner_texts()]
    check(page, box.locator('input[type=file]').get_attribute('accept') is None, 'Attach: the picker offers every file', failures)
    box.locator('input[type=file]').set_input_files(str(d / 'huge.pdf'))
    page.wait_for_selector('section.answer .composer .status >> text=Not attached: huge.pdf is 25.1 MB')
    check(page, thumbs() == [], f'Attach: a file over the limit is refused with its size {thumbs()}', failures)
    box.locator('input[type=file]').set_input_files([str(d / 'Guth 1990 (final).pdf'), str(d / 'fits.json')])
    page.wait_for_selector('.thumb.attfile >> text=fits.json')
    want = ['Guth 1990 (final).pdf \u00b7 0.3 MB', 'fits.json \u00b7 1 kB']
    check(page, thumbs() == want, f'Attach: the files show by name and size {thumbs()}', failures)
    check(page, page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1'), 'Attach: no sideways scroll', failures)
    if shots:
        box.scroll_into_view_if_needed()
        page.screenshot(path=f'{shots}/{label}-attach.png')
    page.evaluate("window.__old = document.querySelector('section.answer .composer'); window.LoopApp.route()")
    page.wait_for_function("!window.__old.isConnected && document.querySelector('section.answer .composer')")
    check(page, thumbs() == want, f'Attach: kept when the page is drawn again {thumbs()}', failures)
    # The picker was opened before a redraw: what it returns goes to the box now on the page.
    page.evaluate("""() => { const t = new DataTransfer(); t.items.add(new File(['late'], 'late.txt', { type: 'text/plain' }));
      const i = window.__old.querySelector('input[type=file]'); i.files = t.files; i.dispatchEvent(new Event('change')); }""")
    page.wait_for_selector('section.answer .thumb.attfile >> text=late.txt')
    page.locator('.thumb.attfile', has_text='late.txt').locator('.x').click()
    check(page, thumbs() == want, f'Attach: a file is removed with its cross {thumbs()}', failures)

    fail['n'] = 3
    box.locator('button.primary').click()
    page.wait_for_selector('.sendfail', timeout=15000)
    page.wait_for_selector('.thumb.attfile >> text=Guth')
    check(page, thumbs() == want and page.locator('.sendwait').count() == 0, f'Attach: a failed send gives the files back {thumbs()}', failures)
    page.locator('.sendfail button').click()

    page.evaluate('window.__slowPut = true')
    box.locator('button.primary').click()
    page.wait_for_selector('.sendwait >> text=Guth 1990 (final).pdf (0.3 MB)')
    if shots:
        page.screenshot(path=f'{shots}/{label}-attach-sending.png')
    page.locator('.sendwait').wait_for(state='detached', timeout=15000)
    page.evaluate('window.__slowPut = false')
    ans = [json.loads(p.read_text()) for p in (repo / 'answers/Q-0001').glob('*Z-???.json')]
    names = ans[0]['images'] if len(ans) == 1 else []
    check(page, len(names) == 2 and names[0].endswith('-0-Guth_1990_final_.pdf') and names[1].endswith('-1-fits.json.txt'),
          f'Attach: one answer names both files, a .json one as text {names}', failures)
    check(page, bool(names) and (repo / 'answers/Q-0001' / names[0]).read_bytes() == pdf, 'Attach: the PDF lands unchanged', failures)
    check(page, bool(names) and names[0] in loop(loop_bin, repo, 'show', 'Q-0001'), 'Attach: loop show names it', failures)
    page.evaluate('window.LoopApp.route()')
    link = page.locator('.given .thumbs a.flink').first
    link.wait_for()
    check(page, link.inner_text() == 'Guth_1990_final_.pdf' and thumbs() == [], 'Attach: the sent answer links to the file, and the box is empty', failures)
    if shots:
        link.scroll_into_view_if_needed()
        page.screenshot(path=f'{shots}/{label}-attach-sent.png')
    check(page, not errors, f'Attach: no page errors {errors}', failures)
    ctx.close()


def png(w, h):
    """A blank w x h RGB PNG."""
    chunk = lambda t, d: struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d))
    raw = b''.join(b'\0' + b'\0' * 3 * w for _ in range(h))
    return (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0))
            + chunk(b'IDAT', zlib.compress(raw)) + chunk(b'IEND', b''))


CUFLYNX_PORTS = re.compile(r'http://127\.0\.0\.1:(878[789]|879[01])/')


def check_open_in_apps(browser, base, loop_bin, tmp, vp, label, shots, failures):
    """T-1471: the open-in-apps block sends the page's paths to CUFLynx on this computer and shows how each window got
    on, through a redraw; it says why it can't when CUFLynx is not running, too old or refuses; a phone never asks.
    The five ports are answered here, so a CUFLynx running on this machine is never reached."""
    d = tmp / 'openapps'
    (d / 'study').mkdir(parents=True)
    with zipfile.ZipFile(d / 'study/m.omex', 'w') as z:
        z.writestr('manifest.xml', '<x/>')
    repo = make_fixture(loop_bin, d, None)
    block = {'type': 'open-in-apps', 'title': 'AXON CAP fit', 'working_dir': str(d / 'study'), 'phlynx': str(d / 'study/m.omex')}
    (d / 'o.json').write_text(json.dumps({'title': 'Fit results', 'blocks': [block]}))
    cid = loop(loop_bin, repo, 'post', 'review', '--from', 'HIGH-oxy', '--importance', 'high', '--spec', str(d / 'o.json'),
               LOOP_TEMP_DIRS='/nonexistent').strip()
    phone = label == 'phone'
    ctx = browser.new_context(viewport=vp, has_touch=phone, **({'user_agent': 'Mozilla/5.0 (iPhone) Mobile/15E148'} if phone else {}))
    ctx.add_init_script("try { localStorage.setItem('loop.token','test-token');localStorage.setItem('loop.repo','me/loop'); } catch (e) {}")
    ctx.route('https://api.github.com/**', fake_github(repo))
    server = {'health': None, 'port': 8788, 'post': (200, {'id': 'r1'}), 'cuflynx': 'waiting', 'phlynx': 'no-window', 'detail': '', 'question': {}}
    calls, posted = [], []

    def cuflynx(route):
        u = urlparse(route.request.url)
        calls.append(u.port)
        time.sleep(server['question'].get(u.port, 0))               # the browser's question is open this long
        if u.port != server['port'] or server['health'] is None:
            return route.abort('connectionrefused')
        status, body = 200, server['health']
        if u.path == '/api/review' and route.request.method == 'POST':
            posted.append(json.loads(route.request.post_data))
            status, body = server['post']
        elif u.path == '/api/review':
            body = {'id': 'r1', 'cuflynx': {'state': server['cuflynx'], 'detail': ''},
                    'phlynx': {'state': server['phlynx'], 'detail': server['detail']}}
        route.fulfill(status=status, content_type='application/json', headers={'Access-Control-Allow-Origin': '*'}, body=json.dumps(body))
    ctx.route(CUFLYNX_PORTS, cuflynx)
    page = ctx.new_page()
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.clock.install()
    page.goto(base + f'#/item/{cid}')
    page.evaluate('window.LoopApp.route()')
    box = page.locator('.openapps')
    box.wait_for()
    button = box.locator('button.primary')
    shot = lambda name: shots and box.screenshot(path=f'{shots}/{label}-openapps-{name}.png')
    if phone:
        page.wait_for_timeout(500)
        check(page, button.is_disabled() and 'Only on the computer' in box.inner_text() and not calls,
              'Open in apps: unavailable on a phone, with the reason, and nothing is asked', failures)
        shot('phone')
    else:
        text = lambda t: box.locator('.oastate').get_by_text(t).wait_for(timeout=10000)
        check(page, button.inner_text() == 'Open in PhLynx and CUFLynx' and button.is_enabled(), 'Open in apps: the button names both apps', failures)
        chrome_says = lambda s: page.evaluate('(s) => { navigator.permissions.query = async () => ({ state: s }); }', s)
        chrome_says('prompt')
        button.click()
        text('choose Allow')
        n, server['question'] = len(calls), {8788: 0.8}
        page.evaluate('''() => { window.shown = [];             // the text is gone in 0.8 s: keep all that were shown
            new MutationObserver(() => window.shown.push(document.querySelector('.oastate').innerText))
                .observe(document.querySelector('.oastate'), { childList: true, subtree: true }); }''')
        box.get_by_role('button', name='Try again').click()
        text('choose Allow')
        shown = page.evaluate('window.shown')
        check(page, any('Looking for CUFLynx' in t for t in shown), f'Open in apps: says it is looking while it does {shown}', failures)
        check(page, calls[n:] == [8787, 8788], f'Open in apps: no more ports once the question is closed {calls[n:]}', failures)
        server.update(health={'app': 'CUFLynx'}, question={8788: 2.5})
        box.get_by_role('button', name='Try again').click()
        text('too old')
        check(page, True, 'Open in apps: a question on a later port can be answered after more than 2 s', failures)
        server.update(health=None, question={})
        chrome_says('granted')
        box.get_by_role('button', name='Try again').click()
        text(re.compile(r'CUFLynx is not running on this computer \(ports 8787 to 8791\)\.'))
        check(page, 'choose Allow' not in box.inner_text(), 'Open in apps: Allow is suggested only while the browser\'s question is unanswered', failures)
        check(page, button.is_disabled() and calls[-5:] == [8787, 8788, 8789, 8790, 8791], f'Open in apps: not running, after all five ports {calls}', failures)
        shot('not-running')
        again = box.get_by_role('button', name='Try again')
        server['health'] = {'app': 'CUFLynx'}
        again.click()
        text('too old')
        server.update(health={'app': 'CUFLynx', 'review': 1}, post=(422, {'detail': 'No folder /x'}))
        again.click()
        text('No folder /x')
        server['post'] = (200, {'id': 'r1'})
        posted.clear()
        again.click()
        text('no open window')
        want = {k: block[k] for k in ('title', 'working_dir', 'phlynx')}
        check(page, posted == [want], f'Open in apps: one request, with the block\'s fields {posted}', failures)
        shot('waiting')
        server.update(cuflynx='asking', phlynx='waiting', detail='waiting for the answer in CUFLynx')
        text('press Load in CUFLynx')
        check(page, 'PhLynx: waiting for the answer in CUFLynx' in box.locator('[data-app=phlynx]').inner_text(),
              'Open in apps: while CUFLynx asks, the page says to press Load there', failures)
        shot('asking')
        server['cuflynx'] = 'not-asked'                             # a block for PhLynx only: CUFLynx still asks first
        for _ in range(70):                                         # 70 s by the page's clock, one check a second
            n, late = len(calls), time.time() + 3
            page.clock.run_for(1000)
            while len(calls) == n and time.time() < late:
                page.wait_for_timeout(10)
        check(page, len(calls) > n and 'within a minute' not in box.inner_text(),
              'Open in apps: it keeps checking past a minute while CUFLynx asks', failures)
        box.get_by_role('button', name='Stop checking').click()
        page.wait_for_timeout(300)
        n = len(calls)
        page.clock.run_for(3000)
        page.wait_for_timeout(300)
        check(page, len(calls) == n and button.is_enabled() and 'Stopped checking' in box.inner_text(),
              'Open in apps: Stop checking ends the questions and frees the button', failures)
        box.get_by_role('button', name='Check again').click()
        box.get_by_role('button', name='Stop checking').wait_for()
        page.evaluate("location.hash = '#/status'")
        box.wait_for(state='detached')
        page.wait_for_timeout(300)
        n = len(calls)
        page.clock.run_for(70000)
        page.wait_for_timeout(300)
        check(page, len(calls) == n, f'Open in apps: nothing is asked while the entry is left {len(calls) - n}', failures)
        page.evaluate(f"location.hash = '#/item/{cid}'")
        box.wait_for()
        page.clock.run_for(2000)
        page.wait_for_timeout(300)
        check(page, len(calls) > n and box.get_by_role('button', name='Stop checking').is_visible(),
              'Open in apps: it goes on when the entry is opened again', failures)
        page.evaluate('window.LoopApp.route({ quiet: true })')
        page.wait_for_timeout(300)
        server['detail'] = 'x' * 3000
        box.locator('[data-app=phlynx]', has_text='xxx').wait_for(timeout=10000)
        check(page, len(box.locator('[data-app=phlynx]').inner_text()) < 340, 'Open in apps: a long server text is cut', failures)
        server.update(phlynx='y' * 3000, detail='')
        box.locator('[data-app=phlynx]', has_text='yyy').wait_for(timeout=10000)
        check(page, len(box.locator('[data-app=phlynx]').inner_text()) < 340, 'Open in apps: a long unknown state is cut', failures)
        server.update(cuflynx='loaded', phlynx='failed', detail='<b>not a model</b>')
        box.locator('[data-app=cuflynx][data-state=loaded]').wait_for(timeout=10000)
        ph = box.locator('[data-app=phlynx][data-state=failed]')
        check(page, '<b>not a model</b>' in ph.inner_text() and button.is_enabled(),
              'Open in apps: each window\'s result shows after a redraw, its detail as plain text', failures)
        n = len(calls)
        page.wait_for_timeout(2500)
        check(page, len(calls) == n, 'Open in apps: no more questions once both windows are finished', failures)
        shot('done')
    check(page, page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1'), 'Open in apps: no sideways scroll', failures)
    check(page, not errors, f'Open in apps: no page errors {errors}', failures)
    ctx.close()


def check_figure_update(browser, base, loop_bin, tmp, vp, label, failures):
    """T-1193: a figure `loop update --figure` replaces under the same name shows its new picture once the app
    reloads the tree (here the refresh button), not the copy it loaded before (R-0522's speedup_main.png)."""
    d = tmp / 'figupdate'
    d.mkdir()
    repo = make_fixture(loop_bin, d, None)
    (d / 'c.json').write_text(json.dumps({'title': 'Speed-up', 'blocks': [{'type': 'figure', 'src': 'fig.png', 'caption': 'v'}]}))
    cid = loop(loop_bin, repo, 'post', 'review', '--from', 'HIGH-oxy', '--importance', 'low', '--spec', str(d / 'c.json')).strip()
    ctx = browser.new_context(viewport=vp, has_touch=label == 'phone')
    ctx.add_init_script("try { localStorage.setItem('loop.token','test-token');localStorage.setItem('loop.repo','me/loop'); } catch (e) {}")
    ctx.route('https://api.github.com/**', fake_github(repo))
    page = ctx.new_page()
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.goto(base + f'#/item/{cid}')
    page.evaluate('window.LoopApp.route()')
    width = "(() => { const i = document.querySelector('figure img, .figure img, img[alt]'); return i && i.complete ? i.naturalWidth : 0; })()"

    def wait_width(want, secs=10):                       # polled here: the app's CSP forbids wait_for_function's eval
        end = time.time() + secs
        while page.evaluate(width) != want and time.time() < end:
            page.wait_for_timeout(100)
        return page.evaluate(width) == want
    check(page, wait_width(64), 'Figure update: the posted fig.png shows', failures)
    (d / 'new').mkdir()
    (d / 'new' / 'fig.png').write_bytes(png(32, 16))
    loop(loop_bin, repo, 'update', cid, '--figure', str(d / 'new' / 'fig.png'))
    page.click('#refresh')
    check(page, wait_width(32), f'Figure update: the replaced fig.png shows its new picture (width {page.evaluate(width)}, want 32)', failures)
    check(page, not errors, f'Figure update: no page errors {errors}', failures)
    ctx.close()


def check_section_comments(browser, base, loop_bin, tmp, vp, label, shots, failures):
    """T-0460: a content entry has a comment box under each top-level section. What he types there is kept across a
    reload, sent with Send review as `sections` (also with only the no-send choice, or with nothing else), and then
    shown under its section while the boxes start empty again."""
    (tmp / 'sections').mkdir()
    repo = make_fixture(loop_bin, tmp / 'sections', None)
    spec = {'title': 'Drift review', 'page': 'content', 'blocks': [
        {'type': 'callout', 'tone': 'note', 'md': 'Two parts.'},
        {'type': 'section', 'title': 'Parsers', 'open': True, 'blocks': [{'type': 'text', 'md': 'Parsers drift.'}]},
        {'type': 'section', 'title': 'Exports', 'blocks': [{'type': 'text', 'md': 'Exports drift.'}]},
        {'type': 'section', 'title': 'Shots', 'blocks': [{'type': 'section', 'title': 'Before and after',
                                                           'blocks': [{'type': 'figure', 'src': 'fig.png'}]}]}]}
    (tmp / 'sections' / 'c.json').write_text(json.dumps(spec))
    cid = loop(loop_bin, repo, 'post', 'review', '--from', 'HIGH-a', '--importance', 'med',
               '--spec', str(tmp / 'sections' / 'c.json')).strip()
    ctx = browser.new_context(viewport=vp, has_touch=label == 'phone')
    ctx.add_init_script("try { localStorage.setItem('loop.token','test-token');localStorage.setItem('loop.repo','me/loop'); } catch (e) {}")
    ctx.route('https://api.github.com/**', fake_github(repo))
    page = ctx.new_page()
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.goto(base + f'#/item/{cid}')
    page.evaluate('window.LoopApp.route()')
    page.wait_for_selector(f'.item-head .id >> text={cid}')
    boxes = page.locator('details.section > .sbody > textarea.section-note')
    check(page, boxes.evaluate_all('(ts) => ts.map((t) => t.dataset.section)') == ['Parsers', 'Exports', 'Shots'],
          'Sections: a comment box under each section', failures)
    opened = page.locator('details.section').evaluate_all('(ds) => ds.map((d) => d.open)')
    check(page, opened == [True, False, True, True],
          f'Sections: open when the spec says so or when a figure is inside (also nested), else closed {opened}', failures)
    boxes.nth(0).fill('Show a file before and after.')
    page.reload()
    page.wait_for_selector('textarea.section-note')
    check(page, boxes.nth(0).input_value() == 'Show a file before and after.', 'Sections: a typed comment survives a reload', failures)
    page.locator('details.section').nth(1).evaluate('(d) => { d.open = true; }')
    boxes.nth(1).fill('Fine.')
    page.locator('section.answer .choice-btn[data-choice="Understood (no send)"]').click()
    if shots:
        page.screenshot(path=f'{shots}/{label}-section-comments.png', full_page=True)
    page.locator('section.answer button.primary').click()
    page.wait_for_selector('section.answer .after >> text=Sent.')
    ans = [json.loads(f.read_text()) for f in sorted((repo / 'answers' / cid).glob('*.json'))]
    got = ans[-1].get('sections') if ans else None
    check(page, got == [{'section': 'Parsers', 'text': 'Show a file before and after.'}, {'section': 'Exports', 'text': 'Fine.'}],
          f'Sections: sent as the answer\'s sections {got}', failures)
    given = page.locator('details.section .section-given').evaluate_all('(gs) => gs.map((g) => g.textContent)')
    check(page, len(given) == 3 and 'Show a file before and after.' in given[0] and 'Fine.' in given[1] and not given[2]
          and all(v == '' for v in boxes.evaluate_all('(ts) => ts.map((t) => t.value)')),
          f'Sections: each sent comment shows under its section and the boxes are empty again {given}', failures)
    boxes.nth(1).fill('One more on exports.')        # section text alone is enough to send
    page.locator('section.answer button.primary').click()
    page.wait_for_selector('details.section .section-given .tmsg >> text=One more on exports.')
    check(page, page.locator('details.section .section-given .tmsg').count() == 3,
          'Sections: a second send adds to what shows under the section', failures)
    if shots:
        page.screenshot(path=f'{shots}/{label}-section-comments-sent.png', full_page=True)
    check(page, page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1'), 'Sections: no sideways scroll', failures)
    check(page, not errors, f'Sections: no page errors {errors}', failures)
    ctx.close()


def check_research(browser, base, loop_bin, tmp, vp, label, shots, failures):
    """The Research tab right of Issues: one page per topic, its sections, figure and entries; an entry posted on the
    topic shows as not merged in, and links the page; a reload of the ledger keeps the sections being read open."""
    (tmp / 'research').mkdir()
    repo = make_fixture(loop_bin, tmp / 'research', None)
    png = tmp / 'research' / 'curve.png'
    png.write_bytes(bytes.fromhex('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c636000'
                                  '0002000154a24f5d0000000049454e44ae426082'))
    section = lambda title, *blocks: {'type': 'section', 'title': title, 'summary': f'About {title}', 'blocks': list(blocks)}
    text = lambda md: {'type': 'text', 'md': md}
    path = '/home/someone/Documents/git_projects/a_repository/state/research/' + 'oxyhaemoglobin_' * 4 + 'notes.json'
    spec = tmp / 'research' / 'page.json'
    spec.write_text(json.dumps({'title': 'Oxyhaemoglobin', 'summary': 'How $O_2$ binds to haemoglobin.', 'blocks': [
        text('What is known so far.'), section('Binding', text('The curve is $S = p^n/(p^n + p_{50}^n)$.'), {'type': 'figure', 'src': 'curve.png', 'caption': 'The curve'}),
        section('Bohr effect', text('It shifts right.')), section('Sources', text('Two papers.'))]}))
    entry = tmp / 'research' / 'entry.json'
    entry.write_text(json.dumps({'title': f'Blood: a new fit {path}', 'summary': path, 'blocks': [
        text(f'### In {path}\n\nFrom {path}'), {'type': 'callout', 'title': path, 'md': path}, section(path, text(path)), section('Fit', text('Good.')),
        section('Data', {'type': 'steps', 'title': path, 'steps': [{'title': path, 'what': path}]}, {'type': 'defs', 'title': path, 'items': [{'term': path, 'def': path}, {'term': 'p50', 'def': 'The pressure at which half of the haemoglobin holds oxygen.'}]}),
        {'type': 'diagram', 'title': 'Files', 'nodes': [{'id': n, 'title': n} for n in 'abc'], 'edges': [
            {'from': 'a', 'to': 'b', 'label': path}, {'from': 'b', 'to': 'c', 'label': 'a label of many short words that is longer than one line on a phone'}]},
        {'type': 'quiz', 'questions': [{'q': f'Where is {path}?', 'options': [path, f'`{path}`', 'Nowhere', 'Elsewhere'], 'correct': 0, 'why': path, 'ref': 'notes.md:1', 'show': [text('The notes.')]}]},
        {'type': 'checklist', 'items': [f'`{path}`', {'text': path, 'detail': path}, '$$T = ' + ' + '.join(f'a_{k}' for k in range(20)) + '$$']},
        text('| ' + ' | '.join(f'column{k}' for k in range(8)) + ' |\n|' + '---|' * 8 + '\n| ' + ' | '.join(f'$x_{k}$' for k in range(8)) + ' |')]}))
    post = ('post', 'review', '--from', 's', '--importance', 'low', '--spec', str(entry))
    old = loop(loop_bin, repo, *post)
    loop(loop_bin, repo, 'research', 'add', 'oxyhaemoglobin', '--spec', str(spec), '--with', old, '--from', 's')
    new = loop(loop_bin, repo, *post, '--topic', 'oxyhaemoglobin')
    asked = tmp / 'research' / 'ask.json'
    asked.write_text(json.dumps({'title': 'A question', 'questions': [{'text': f'Run {path}?', 'options': [{'label': path, 'detail': path}, {'label': 'No', 'detail': path}],
        'blocks': [text(f'```\ncat {path} {path}\n```\n\nin `{path}`, see https://example.org{path}')]}]}))
    ask = loop(loop_bin, repo, 'post', 'question', '--from', 's', '--spec', str(asked))
    (repo / 'state' / 'issues.json').write_text(json.dumps({'generated': '2026-12-01T10:00:00+13:00', 'counts': {}, 'issues': []}))
    ctx = browser.new_context(viewport=vp, has_touch=label == 'phone')
    ctx.add_init_script("try { localStorage.setItem('loop.token','test-token');localStorage.setItem('loop.repo','me/loop'); } catch (e) {}")
    ctx.route('https://api.github.com/**', fake_github(repo))
    page = ctx.new_page()
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.goto(base + '#/list/question')
    page.wait_for_selector('.tabs a.tresearch')
    names = page.evaluate("[...document.querySelectorAll('nav.tabs > a')].map((a) => a.className.split(' ')[0] || a.getAttribute('href'))")
    rights = page.evaluate("[...document.querySelectorAll('nav.tabs > a')].map((a) => Math.round(a.getBoundingClientRect().right))")
    check(page, names[-2:] == ['tissues', 'tresearch']
          and page.evaluate("document.querySelector('.tabs a.tresearch').getBoundingClientRect().right <= innerWidth"),
          f'Research: the tab right of Issues, on screen ({names}, right edges {rights})', failures)
    page.locator('.tabs a.tresearch').click()
    page.wait_for_selector('.card.research')
    card = page.locator('.card.research').inner_text()
    check(page, page.locator('.card.research').count() == 1 and 'Oxyhaemoglobin' in card and '1 entry' in card and '1 not merged in yet' in card,
          f'Research: a card per page with its entries and what is not merged in ({card!r})', failures)
    if shots:
        page.screenshot(path=f'{shots}/{label}-research.png', full_page=True)
    page.locator('.card.research').click()
    page.wait_for_selector('.research-page .toc')
    check(page, page.locator('.research-page .toc li').count() == 3 and page.locator('.about-box.unmerged a').get_attribute('href') == f'#/item/{new}'
          and page.locator('.about-box.merged a').get_attribute('href') == f'#/item/{old}',
          'Research: a page lists its sections, the entry to merge at the top and the one it holds at the bottom', failures)
    page.wait_for_selector('.research-page details.section[open] img')      # a section with a figure starts open
    page.locator('.research-page details.section summary').first.click()    # he closes it and reads the second
    page.locator('.research-page details.section summary').nth(1).click()
    mark = page.evaluate('''() => [...document.querySelectorAll('.research-page details.section > summary')].map((s) => {
        const m = getComputedStyle(s, '::before'), t = s.querySelector('.stitle').getBoundingClientRect(), b = s.getBoundingClientRect();
        return [parseFloat(m.width), Math.round(t.top - b.top), Math.round(t.left - b.left)]; })''')
    check(page, len(mark) == 3 and all(w < 20 and top < 20 and left >= w + 14 for w, top, left in mark),
          f'Sections: the open/close mark is beside the heading (its width, the heading from top and left: {mark})', failures)
    opened = lambda: page.evaluate("[...document.querySelectorAll('.research-page details.section')].map((d) => d.open)")
    check(page, page.locator('.research-page .katex').count() >= 2, 'Research: the page draws its maths and figure', failures)
    if shots:
        page.screenshot(path=f'{shots}/{label}-research-page.png', full_page=True)
    loop(loop_bin, repo, 'research', 'update', 'oxyhaemoglobin', '--with', new, '--from', 's')
    page.locator('#refresh').click()
    page.wait_for_selector('.about-box.unmerged', state='detached')
    check(page, page.locator('.about-box.merged a').count() == 2 and opened() == [False, True, False],
          'Research: a new version shows at once and keeps the sections as he left them', failures)
    check(page, page.locator('#msgbar').inner_text().count('Research · oxyhaemoglobin') == 1, 'Research: a message names the page it is about', failures)
    check(page, page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1'), 'Research: no sideways scroll', failures)
    page.goto(base + f'#/item/{new}')
    page.wait_for_selector('.about-box.topics a')
    link = page.locator('.about-box.topics a')
    check(page, link.inner_text() == 'Oxyhaemoglobin' and link.get_attribute('href') == '#/research/oxyhaemoglobin',
          'Research: an entry links its research page', failures)
    page.evaluate("document.querySelectorAll('details.section').forEach((d) => { d.open = true; })")
    wide = lambda: page.evaluate('''() => document.documentElement.scrollWidth <= innerWidth + 1 ? []
        : [...document.querySelectorAll('main *')].filter((e) => e.getBoundingClientRect().right > innerWidth + 1)
            .map((e) => `${e.tagName}.${e.className}`)''')
    check(page, not wide(), f'A long path in a title, heading or text: no sideways scroll on the entry {wide()}', failures)
    widths = page.evaluate("[...document.querySelectorAll('.defs dd')].map((e) => Math.round(e.getBoundingClientRect().width))")
    check(page, len(widths) == 2 and min(widths) > 250, f'A long path as a term leaves its definition readable {widths}', failures)
    if shots:
        page.screenshot(path=f'{shots}/{label}-long-path.png', full_page=True)
    over = page.evaluate('''() => [...document.querySelectorAll('.diagram .arrow span')].filter((e) => {
        const r = e.getBoundingClientRect(), next = e.parentElement.nextElementSibling.getBoundingClientRect();
        return r.bottom > next.top + 1 || r.right > next.right + 1; }).map((e) => e.textContent)''')
    check(page, page.locator('.diagram .arrow span').count() == 2 and not over, f'A long arrow label stays above the next box {over}', failures)
    page.goto(base + f'#/item/{ask}')
    page.wait_for_selector('.question details.detail', state='attached')
    page.evaluate("document.querySelectorAll('details').forEach((d) => { d.open = true; })")
    check(page, not wide(), f'A long command, path or link in a question: no sideways scroll {wide()}', failures)
    if shots:
        page.screenshot(path=f'{shots}/{label}-long-question.png', full_page=True)
    f = repo / 'items' / old / 'item.json'
    f.write_text(json.dumps({**json.loads(f.read_text()), 'blocking': True, 'holds_up': path, 'bundle': {'id': 'b', 'title': path, 'prs': [
        {'repo': 'me/' + 'a_long_repository_name_' * 3, 'pr': 1, 'class': 'low', 'why': path, 'head': 'abc1234', 'url': 'https://example.org'}]}}))
    page.goto(base + f'#/item/{old}')
    page.locator('#refresh').click()
    page.wait_for_selector('.bundle .bpr')
    page.wait_for_selector('.badge.soon')
    check(page, not wide(), f'A long repository name in a bundle, a long soon-blocking label: no sideways scroll {wide()}', failures)
    page.goto(base + '#/list/review')
    page.wait_for_selector('.card')
    check(page, not wide(), f'A long path in a title: no sideways scroll on its card {wide()}', failures)
    shell = loop(loop_bin, repo, 'post', 'question', '--from', 's', 'A long start of a title, so that its maths begins past the edge: D=$HOME' + '/tmp/a_folder' * 4 + ';p="$D/x"?')
    loop(loop_bin, repo, 'close', shell)
    (repo / 'state' / 'pr_triage.json').write_text(json.dumps({'classes': {'high': {
        'reviews': 275, 'answered': 257, 'change_requests': 25, 'agreed': 231, 'agreement': 0.9}}, 'recent': []}))
    cols = repo / 'state' / 'zotero_collections.json'
    made = json.loads(cols.read_text())
    made['collections'].append({**made['collections'][0], 'key': 'LONG0001', 'name': 'a long collection name ' * 4})
    cols.write_text(json.dumps(made))
    (repo / 'personal' / 'read-long').mkdir(parents=True)
    (repo / 'personal' / 'read-long' / 'entry.json').write_text(json.dumps({
        'id': 'read-long', 'kind': 'read', 'title': 'A paper', 'priority': 'low', 'deadline': None, 'done': False,
        'created': '2026-01-01T00:00:00Z', 'files': [], 'zotero': {'name': 'reduction_and_ml / model_reduction_of_large_models'}}))
    for tab, shows in (('list/question', '.htitle .katex'), (f'item/{shell}', '.item-head h2 .katex'), ('status', '.ttable'), ('manual', '.newcol option[value=LONG0001]'), ('manual/read', '.pextra .who')):
        page.goto(base + f'#/{tab}')
        page.reload()
        page.wait_for_selector(shows, state='attached')
        width = page.evaluate('''() => { document.querySelectorAll('details').forEach((d) => { d.open = true; });
            return document.documentElement.scrollWidth - innerWidth; }''')      # in one step: a redraw closes the folds
        check(page, width <= 1, f'{tab} with every fold open: no sideways scroll ({width} px too wide)', failures)
    root = r'$\sqrt{' + '+'.join(f'x_{{{k}}}' for k in range(14)) + '}$'      # one piece: too wide for a phone, not for a phone on its side
    maths = tmp / 'research' / 'maths.json'
    maths.write_text(json.dumps({'title': 'Maths', 'blocks': [text(f'**In bold {root}**'), {'type': 'defs', 'items': [{'term': 'root', 'def': root}]}]}))
    page.goto(base + f"#/item/{loop(loop_bin, repo, 'post', 'review', '--from', 's', '--importance', 'low', '--spec', str(maths))}")
    page.reload()
    page.wait_for_selector('.defs .katex')
    size = lambda w, h: lambda: page.set_viewport_size({'width': w, 'height': h})
    late_font = lambda: page.evaluate("""() => { document.querySelectorAll('.katex.wide').forEach((k) => k.classList.remove('wide'));
        const f = new FontFace('late', 'url(vendor/katex/fonts/KaTeX_Main-Regular.woff2)'); document.fonts.add(f); return f.load().then(() => 0); }""")
    for name, act, n in (('on its side', size(844, 390), 0), ('turned upright', size(390, 844), 2), ('narrower', size(320, 844), 2),
                         ('once a font has loaded', late_font, 2), ('back on its side', size(844, 390), 0)):
        act()
        for _ in range(30):                               # polled: the page's CSP refuses wait_for_function
            got = page.evaluate("[document.querySelectorAll('.katex.wide').length, document.documentElement.scrollWidth - innerWidth]")
            if got[0] == n and got[1] <= 1:
                break
            page.wait_for_timeout(100)
        check(page, got[0] == n and got[1] <= 1, f'A long formula in bold and one in a definition, {name}: {n} scroll on their own, the page does not {got}', failures)
        if name == 'turned upright' and label == 'phone':
            slides = []
            for act in (lambda k: page.set_viewport_size({'width': 390, 'height': 844 - k % 2 * 56}),      # the address bar shows or hides
                        lambda k: page.evaluate('window.LoopRender.fitWide()')):
                x, y = page.evaluate('''() => { const k = document.querySelector('.katex.wide'); k.scrollLeft = 0; k.scrollIntoView({block: 'center'});
                    const r = k.getBoundingClientRect(); return [r.right - 40, r.top + r.height / 2]; }''')
                cdp = ctx.new_cdp_session(page)
                touch = lambda kind, *at: cdp.send('Input.dispatchTouchEvent', {'type': kind, 'touchPoints': [dict(zip('xy', at))] if at else []})
                touch('touchStart', x, y)
                for k in range(1, 21):
                    touch('touchMove', x - 10 * k, y)
                    if k % 4 == 0:
                        act(k // 4)
                    page.wait_for_timeout(16)
                touch('touchEnd')
                page.wait_for_timeout(100)
                slides.append(page.evaluate("document.querySelector('.katex.wide').scrollLeft"))
                size(390, 844)()
            check(page, min(slides) > 150, f'A finger slides a long formula 200 px while the window changes height, and while formulas are measured {slides}', failures)
    page.set_viewport_size(vp)
    page.goto(base + '#/research/nothing')
    page.wait_for_selector('text=No research page called nothing')
    check(page, not errors, f'Research: no console errors {errors}', failures)
    ctx.close()


def check_issues(browser, base, loop_bin, tmp, vp, label, shots, failures):
    """The Issues tab beside Questions and Review: needs-review issues count red on the tab and come first; a choice is
    saved as issue_requests/<stamp>.json and the issue stops counting red. The triage owl sits at the Tree's right edge
    and its tap shows the counts with a link to the tab."""
    (tmp / 'issues').mkdir()
    repo = make_fixture(loop_bin, tmp / 'issues', None)
    owl = 'issue-triage-owl-rhs-tree'
    row = lambda repo_, n, title, triage, nr=False, easy=False, note=None, assignees=(), by=None: {
        'key': f'{repo_}#{n}', 'repo': repo_, 'gh': f'o/{repo_}', 'number': n, 'title': title,
        'url': f'https://github.com/o/{repo_}/issues/{n}', 'author': 'someone', 'created': '2026-11-20T00:00:00Z',
        'updated': '2026-11-21T00:00:00Z', 'comments': 0, 'labels': [], 'triage': triage, 'needs_review': nr, 'easy': easy,
        'note': note, 'finbar_note': 'look at it' if by == 'Finbar' else None, 'decided_by': by,
        'assignees': list(assignees)}
    rows = [row('CA', 600, 'Remove the pulmonary circuit added when the heart has one output', 'v1.0.0', nr=True,
                note='Changes existing models: your call'),
            row('CA', 514, 'Invalid escape sequence', 'next', easy=True, note='One-character fix'),
            row('CUFLynx', 435, 'Update all uses of actions in workflows', 'next', easy=True),
            row('CUFLynx', 406, 'Create an MCP server', 'v2.0.0'),
            row('CUFLynx', 999, 'A brand new issue', None, nr=True),
            row('CUFLynx', 482, 'Someone else is on it', None, nr=True, assignees=['jmdowrick']),
            row('CA', 601, 'Finbar wrote, the owl has not answered', 'next', by='Finbar')]
    (repo / 'state').mkdir(exist_ok=True)
    (repo / 'state' / 'issues.json').write_text(json.dumps({
        'generated': '2026-12-01T10:00:00+13:00', 'fetched': '2026-12-01T10:00:00+13:00', 'owner': owl,
        'repos': {'CA': 'o/CA', 'CUFLynx': 'o/CUFLynx'},
        'counts': {'open': 7, 'needs_review': 2, 'untriaged': 1, 'next': 2, 'later': 2, 'easy': 2, 'assigned': 1},
        'issues': rows}))
    stp = repo / 'state' / 'status.json'
    st = json.loads(stp.read_text()) if stp.exists() else {'generated': '2026-12-01T10:00:00+13:00', 'usage': {}, 'agents': []}
    st['agents'] = [*st.get('agents', []), {'name': owl, 'job': 'owl1', 'state': 'working', 'running': True, 'items': 0,
                                            'updated': '2026-12-01T09:00:00+13:00'}]
    stp.write_text(json.dumps(st))
    ctx = browser.new_context(viewport=vp, has_touch=label == 'phone')
    ctx.add_init_script("try { localStorage.setItem('loop.token','test-token');localStorage.setItem('loop.repo','me/loop'); } catch (e) {}")
    ctx.route('https://api.github.com/**', fake_github(repo))
    page = ctx.new_page()
    page.clock.install()
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.goto(base + '#/list/question')
    page.evaluate('window.LoopApp.route()')
    page.wait_for_selector('.tabs a.tissues')
    tab = page.locator('.tabs a.tissues')
    names = page.evaluate("[...document.querySelectorAll('nav.tabs > a')].map((a) => a.className.split(' ')[0] || a.getAttribute('href'))")
    check(page, tab.locator('.nb').inner_text() == '2' and tab.locator('.n').text_content() == '7' and names[-1] == 'tissues'      # no Research tab without pages
          and page.evaluate("document.querySelector('.tabs a.tissues').getBoundingClientRect().right <= innerWidth"),
          f'Issues: a tab after Questions and Review, 7 open with 2 in red (not the assigned or sent ones), all on screen ({names})',
          failures)
    tab.click()
    page.wait_for_selector('section.card.issue')
    keys = page.evaluate("[...document.querySelectorAll('section.card.issue')].map((c) => c.dataset.issue)")
    check(page, keys == ['CA#600', 'CUFLynx#999'] and page.locator('.switch button.on').inner_text().startswith('Needs review'),
          f'Issues: opens on Needs review, those two only ({keys})', failures)
    card = page.locator('section.card.issue[data-issue="CA#600"]')
    check(page, 'v1.0.0' in card.inner_text() and 'your call' in card.inner_text()
          and card.locator('a.ititle').get_attribute('href') == 'https://github.com/o/CA/issues/600',
          'Issues: a card shows the triage, the owl\'s note and links the GitHub issue', failures)
    if shots:
        page.screenshot(path=f'{shots}/{label}-issues.png', full_page=True)
    card.locator('button >> text=Decide…').click()
    card.locator('.idecide button[data-v="next"]').click()
    card.locator('.idecide textarea').fill('do it in 0.8.1')
    # The note is a draft: a redraw (as a refresh does) and a reload keep it, with its box open.
    page.evaluate('window.LoopApp.route()')
    page.wait_for_selector('section.card.issue[data-issue="CA#600"] .idecide:not([hidden]) textarea')
    kept = card.locator('.idecide textarea').input_value()
    page.reload()
    page.wait_for_selector('section.card.issue[data-issue="CA#600"] .idecide:not([hidden]) textarea')
    check(page, kept == 'do it in 0.8.1' and card.locator('.idecide textarea').input_value() == 'do it in 0.8.1',
          f'Issues: a typed note survives a redraw and a reload ({kept!r})', failures)
    # While a box has focus, the poll does not redraw the page (a changed ledger would); once it is left, it does.
    marked = "(() => { const c = document.querySelector('section.card.issue[data-issue=\"CA#600\"]'); return c && c.dataset.mark; })()"
    card.locator('.idecide textarea').focus()
    page.evaluate("document.querySelector('section.card.issue[data-issue=\"CA#600\"]').dataset.mark = 'same'")
    (repo / 'state' / 'ping.json').write_text('{"n": 1}')
    page.clock.run_for(61_000)
    page.wait_for_timeout(500)
    kept_focus = page.evaluate(marked) == 'same' and page.evaluate("document.activeElement.tagName") == 'TEXTAREA'
    page.evaluate('document.activeElement.blur()')
    (repo / 'state' / 'ping.json').write_text('{"n": 2}')
    page.clock.run_for(61_000)
    for _ in range(50):                                   # wait_for_function evaluates a string, which the CSP refuses
        if not page.evaluate(marked):
            break
        page.wait_for_timeout(100)
    check(page, kept_focus and not page.evaluate(marked),
          'Issues: the poll waits while Finbar types, and redraws once he leaves the box', failures)
    card.locator('.idecide button[data-v="next"]').click()
    card.locator('.idecide button.isend').click()
    page.wait_for_selector('.tabs a.tissues .nb >> text=1')
    sent = [json.loads(f.read_text()) for f in sorted((repo / 'issue_requests').glob('*.json'))]
    check(page, len(sent) == 1 and sent[0]['issue'] == 'CA#600' and sent[0]['triage'] == 'next' and sent[0]['reviewed']
          and sent[0]['text'] == 'do it in 0.8.1',
          f'Issues: Send saves the choice for the ledger and the red count drops to 1 ({sent})', failures)
    # Sent: what Finbar sent waits there for the owl's answer, also after a reload; it leaves Next release.
    page.goto(base + '#/issues/sent')
    page.wait_for_selector('section.card.issue')
    sent_keys = lambda: page.evaluate("[...document.querySelectorAll('section.card.issue')].map((c) => c.dataset.issue)")
    first = sent_keys()
    page.reload()
    page.wait_for_selector('section.card.issue')
    second = sent_keys()
    nxt = page.locator('.switch').first.locator('button', has_text='Next release').inner_text()
    check(page, sorted(first) == ['CA#600', 'CA#601'] and sorted(second) == sorted(first) and nxt == 'Next release (2)'
          and page.locator('section.card.issue.blocking').count() == 0,
          f'Issues: Sent holds what was sent and what the owl has not answered, after a reload too ({first}, {second}, {nxt})',
          failures)
    if shots:
        page.screenshot(path=f'{shots}/{label}-issues-sent.png', full_page=True)
    page.goto(base + '#/issues/all')
    page.wait_for_selector('h3.irepo')
    check(page, page.locator('section.card.issue').count() == 7 and page.locator('h3.irepo').count() == 2,
          'Issues: All lists every issue, grouped by repo', failures)
    page.goto(base + '#/issues/assigned')
    page.wait_for_selector('section.card.issue')
    keys = page.evaluate("[...document.querySelectorAll('section.card.issue')].map((c) => c.dataset.issue)")
    badge = page.locator('section.card.issue .badge.iassigned').inner_text()
    untri = page.locator('.switch button', has_text='Untriaged').inner_text()
    check(page, keys == ['CUFLynx#482'] and badge == 'assigned: jmdowrick' and untri == 'Untriaged (1)'
          and page.locator('section.card.issue.blocking').count() == 0,
          f'Issues: Assigned holds only the assigned issue, not red, and it is out of Untriaged ({keys}, {badge}, {untri})',
          failures)
    if shots:
        page.screenshot(path=f'{shots}/{label}-issues-assigned.png', full_page=True)
    check(page, page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1'), 'Issues: no sideways scroll', failures)
    page.goto(base + '#/tree')
    page.wait_for_selector('svg .owl')
    box = page.evaluate("(() => { const o = document.querySelector('svg .owl').getBoundingClientRect();"
                        " const hits = [...document.querySelectorAll('[data-k=hill], [data-k=food]')].map((h) => h.getBoundingClientRect().right);"
                        " return {o: o.left, farm: Math.max(...hits)}; })()")
    check(page, box['o'] >= box['farm'], f'Tree: the owl stands right of every anthill and the food ({box})', failures)
    page.locator('[data-k="owl"]').dispatch_event('click')
    page.wait_for_selector('.owlissues')
    info = page.locator('.owlissues').inner_text()
    check(page, '2 need your review' in info or '1 need your review' in info, f'Tree: the owl\'s tap shows the counts ({info})', failures)
    if shots:
        page.screenshot(path=f'{shots}/{label}-tree-owl.png')
    check(page, not errors, f'Issues: no page errors {errors}', failures)
    ctx.close()


def check_message_bar(browser, base, loop_bin, tmp, vp, label, shots, failures):
    """T-0526 (Finbar, 2026-12-04): a message bar on every screen but Settings. It sends to LOOP by default, or to a
    running session; the screen's context (tab, entry) goes with it as a chip, which can be removed; the bar shows the
    message sent, then delivered once state/message_receipts.json (written by `loop deliver-messages`) says so."""
    (tmp / 'bar').mkdir()
    repo = make_fixture(loop_bin, tmp / 'bar', None)
    stp = repo / 'state' / 'status.json'
    st = json.loads(stp.read_text())
    row = lambda name, **x: {'name': name, 'job': name.lower()[:8], 'state': 'working', 'running': True, 'items': [],
                             'updated': '2026-12-03T09:00:00+13:00', **x}
    st['agents'] = [row('LOW-b'), row('HIGH-a'), row('stopped-c', running=False), row('LOOP', loop=True)]
    stp.write_text(json.dumps(st))
    cid = next(r['id'] for r in json.loads((repo / 'index.json').read_text())['items'] if r['title'] == 'Run under way')
    ctx = browser.new_context(viewport=vp, has_touch=label == 'phone')
    ctx.add_init_script("try { localStorage.setItem('loop.token','test-token');localStorage.setItem('loop.repo','me/loop'); } catch (e) {}")
    ctx.route('https://api.github.com/**', fake_github(repo))
    page = ctx.new_page()
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    sent = lambda job: [json.loads(p.read_text()) for p in sorted((repo / 'messages' / job).glob('*.json'))] if (repo / 'messages' / job).exists() else []

    page.goto(base + f'#/item/{cid}')
    page.wait_for_selector('#msgbar .mb-chip')
    names = page.locator('#msgbar .mb-to option').all_inner_texts()
    chip = page.locator('#msgbar .mb-chip span').inner_text()
    check(page, names == ['LOOP', 'HIGH-a', 'LOW-b'] and chip == f'Review · {cid} Run under way' and page.locator('#msgbar').is_visible(),
          f'Message bar: LOOP first, then running sessions by priority {names}; the chip names the entry "{chip}"', failures)
    page.locator('#msgbar .mb-text').fill('Why is this run slow?')
    if shots:
        page.screenshot(path=f'{shots}/{label}-message-bar.png')
    page.locator('#msgbar button.primary').click()
    page.locator('#msgbar .mb-status', has_text='Sent to LOOP').wait_for()
    got = sent('loop')
    check(page, len(got) == 1 and got[0]['to'] == 'LOOP' and got[0]['text'] == 'Why is this run slow?'
          and got[0]['context'] == {'tab': 'Review', 'id': cid, 'title': 'Run under way'} and 'urgent' not in got[0]
          and page.locator('#msgbar .mb-text').input_value() == '',
          f'Message bar: the message goes to LOOP with its context {got}', failures)
    if label == 'computer':              # the bar rereads the receipts every 15 s while a message is on its way
        name = sorted(p.name for p in (repo / 'messages' / 'loop').glob('*.json'))[0]
        (repo / 'state' / 'message_receipts.json').write_text(json.dumps(
            {'receipts': {f'messages/loop/{name}': {'state': 'delivered', 'at': '2026-12-04T00:00:00Z'}}}))
        page.locator('#msgbar .mb-status[data-state=delivered]', has_text='Delivered to LOOP').wait_for(timeout=25_000)
        if shots:
            page.screenshot(path=f'{shots}/{label}-message-bar-delivered.png')

    # Another screen: its own chip. Removed, the message goes without context; another session can be picked.
    page.goto(base + '#/status')
    page.wait_for_selector('.aprio')
    page.locator('#msgbar .mb-chip span', has_text='Status').wait_for()
    page.locator('#msgbar .mb-chip button').click()
    page.locator('#msgbar .mb-to').select_option('HIGH-a')
    page.locator('#msgbar .mb-text').fill('Do test 15 first.')
    page.locator('#msgbar button.primary').click()
    page.locator('#msgbar .mb-status', has_text='Sent to HIGH-a').wait_for()
    got = sent('high-a')
    check(page, len(got) == 1 and got[0]['to'] == 'HIGH-a' and 'context' not in got[0] and page.locator('#msgbar .mb-chip').count() == 0,
          f'Message bar: chip removed, sent to the session picked without context {got}', failures)
    page.goto(base + '#/list/question')
    page.locator('#msgbar .mb-chip span', has_text='Questions').wait_for()
    check(page, page.locator('#msgbar .mb-to').input_value() == 'HIGH-a', 'Message bar: the chip is back on the next screen; the recipient stays', failures)
    page.goto(base + '#/settings')
    page.wait_for_selector('.settings')
    check(page, not page.locator('#msgbar').is_visible(), 'Message bar: hidden on Settings', failures)
    check(page, not errors, f'Message bar: no page errors {errors}', failures)
    ctx.close()


def check_priorities(browser, base, loop_bin, tmp, vp, label, shots, failures):
    """The Status tab: each session (not LOOP) has a high / med / low control showing its priority (the store's, else
    its name's prefix). A tap saves priority_requests/<stamp>.json, shows at once (the choice, "sent", the new order)
    and keeps showing after a reload; once the ledger's store has it, "sent" goes."""
    (tmp / 'prio').mkdir()
    repo = make_fixture(loop_bin, tmp / 'prio', None)
    (repo / 'state').mkdir(exist_ok=True)
    (repo / 'state' / 'priorities.json').write_text(json.dumps(
        {'cam-x': {'priority': 'high', 'set_at': '2026-12-03T00:00:00Z', 'set_by': 'LOOP'}}))
    stp = repo / 'state' / 'status.json'
    st = json.loads(stp.read_text()) if stp.exists() else {'generated': '2026-12-03T10:00:00+13:00', 'usage': {}}
    row = lambda name, **x: {'name': name, 'job': name.lower()[:8], 'state': 'working', 'running': True, 'items': [],
                             'updated': '2026-12-03T09:00:00+13:00', **x}
    st['agents'] = [row('HIGH-a'), row('IMPLEMENT-z'), row('LOW-b'), row('cam-x'), row('LOOP', loop=True)]
    stp.write_text(json.dumps(st))
    ctx = browser.new_context(viewport=vp, has_touch=label == 'phone')
    ctx.add_init_script("try { localStorage.setItem('loop.token','test-token');localStorage.setItem('loop.repo','me/loop'); } catch (e) {}")
    ctx.route('https://api.github.com/**', fake_github(repo))
    page = ctx.new_page()
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.goto(base + '#/status')
    page.wait_for_selector('.aprio')
    order = lambda: page.evaluate("[...document.querySelectorAll('.agent.working .aprio')].map((d) => d.dataset.agent)")
    on = lambda name: page.evaluate(f"(document.querySelector('.aprio[data-agent=\"{name}\"] button.on') || {{}}).textContent")
    first = order()
    check(page, first == ['IMPLEMENT-z', 'HIGH-a', 'cam-x', 'LOW-b'] and on('cam-x') == 'high' and on('HIGH-a') == 'high'
          and on('LOW-b') == 'low' and page.locator('.agent.working').count() == 5,
          f'Priorities: a control per session but LOOP, showing the stored priority or the name\'s; IMPLEMENT first ({first})',
          failures)
    if shots:
        page.screenshot(path=f'{shots}/{label}-status-priorities.png', full_page=True)
    page.locator('.aprio[data-agent="HIGH-a"] button[data-p="low"]').click()
    page.wait_for_selector('.aprio[data-agent="HIGH-a"] button.on[data-p="low"]')
    sent = [json.loads(f.read_text()) for f in sorted((repo / 'priority_requests').glob('*.json'))]
    text = page.locator('.aprio[data-agent="HIGH-a"]').inner_text()
    check(page, len(sent) == 1 and sent[0]['session'] == 'HIGH-a' and sent[0]['priority'] == 'low' and 'sent' in text
          and order() == ['IMPLEMENT-z', 'cam-x', 'HIGH-a', 'LOW-b'],
          f'Priorities: a tap saves the request and shows at once, marked sent, in the new order ({sent}, {order()})', failures)
    if shots:
        page.screenshot(path=f'{shots}/{label}-status-priority-sent.png', full_page=True)
    page.reload()
    page.wait_for_selector('.aprio[data-agent="HIGH-a"]')
    check(page, on('HIGH-a') == 'low' and 'sent' in page.locator('.aprio[data-agent="HIGH-a"]').inner_text(),
          'Priorities: the sent choice survives a reload', failures)
    # The ledger applies it (loop status): the store has it, the request is gone.
    (repo / 'state' / 'priorities.json').write_text(json.dumps(
        {'cam-x': {'priority': 'high', 'set_at': '2026-12-03T00:00:00Z', 'set_by': 'LOOP'},
         'HIGH-a': {'priority': 'low', 'set_at': sent[0]['at'], 'set_by': 'Finbar'}}))
    for f in (repo / 'priority_requests').glob('*.json'):
        f.unlink()
    page.reload()
    page.wait_for_selector('.aprio[data-agent="HIGH-a"]')
    check(page, on('HIGH-a') == 'low' and 'sent' not in page.locator('.aprio[data-agent="HIGH-a"]').inner_text()
          and order() == ['IMPLEMENT-z', 'cam-x', 'HIGH-a', 'LOW-b'],
          'Priorities: once applied, "sent" goes and the order stays', failures)
    check(page, page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1'), 'Priorities: no sideways scroll', failures)
    check(page, not errors, f'Priorities: no page errors {errors}', failures)
    ctx.close()

def check_agents(browser, base, loop_bin, tmp, vp, label, shots, failures):
    """The Status tab's agent classes (state/agents.json): rows grouped by class in the legend's order, each with its
    owner, repo and what to send it; a guessed row is marked and links its question. Edit saves
    agent_requests/<stamp>.json and shows the edit at once, marked sent, until the ledger's row is newer."""
    (tmp / 'agents').mkdir()
    repo = make_fixture(loop_bin, tmp / 'agents', None)
    (repo / 'state').mkdir(exist_ok=True)
    table = {'classes': {'Director': 'asks Finbar', 'Implementer': 'builds what managers send it', 'Manager': 'owns a workstream'},
             'agents': [{'name': 'LOOP', 'class': 'Director', 'owner': 'Finbar', 'send_it': 'questions for Finbar'},
                        {'name': 'IMPLEMENT-ca', 'class': 'Implementer', 'owner': 'LOOP', 'repo': 'physiomelinks/circulatory_autogen',
                         'send_it': 'libcuflynx features and fixes', 'set_at': '2026-12-14T00:00:00Z'},
                        {'name': 'paper-x', 'class': 'Manager', 'owner': 'Finbar', 'guessed': True, 'question': 'Q-0009'}]}
    (repo / 'state' / 'agents.json').write_text(json.dumps(table))
    ctx = browser.new_context(viewport=vp, has_touch=label == 'phone')
    ctx.add_init_script("try { localStorage.setItem('loop.token','test-token');localStorage.setItem('loop.repo','me/loop'); } catch (e) {}")
    ctx.route('https://api.github.com/**', fake_github(repo))
    page = ctx.new_page()
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.goto(base + '#/status')
    page.wait_for_selector('.agents .agrow')
    groups = page.evaluate("[...document.querySelectorAll('.agents .aclass')].map((d) => [d.dataset.class, d.querySelectorAll('.agrow').length])")
    imp = page.locator('.agrow[data-agent="IMPLEMENT-ca"]').inner_text()
    guess = page.locator('.agrow[data-agent="paper-x"] a.badge.guess')
    check(page, groups == [['Director', 1], ['Implementer', 1], ['Manager', 1]] and 'LOOP' in imp
          and 'physiomelinks/circulatory_autogen' in imp and 'libcuflynx features and fixes' in imp
          and guess.count() == 1 and guess.get_attribute('href') == '#/item/Q-0009',
          f'Agents: grouped by class with owner, repo and what to send it; the guess links its question ({groups})', failures)
    if shots:
        page.locator('.agents').screenshot(path=f'{shots}/{label}-status-agents.png')
    row = page.locator('.agrow[data-agent="IMPLEMENT-ca"]')
    row.locator('.aedit > summary').click()
    row.locator('input[name="send_it"]').fill('CA work: CellML generation, calibration')
    row.locator('select[name="class"]').select_option('Manager')
    row.locator('.aform button').click()
    page.wait_for_selector('.aclass[data-class="Manager"] .agrow[data-agent="IMPLEMENT-ca"]')
    sent = [json.loads(f.read_text()) for f in sorted((repo / 'agent_requests').glob('*.json'))]
    text = page.locator('.agrow[data-agent="IMPLEMENT-ca"]').inner_text()
    check(page, len(sent) == 1 and sent[0]['name'] == 'IMPLEMENT-ca' and sent[0]['class'] == 'Manager'
          and sent[0]['send_it'] == 'CA work: CellML generation, calibration' and 'sent' in text and 'CA work' in text,
          f'Agents: Edit saves the request and shows it at once, marked sent ({sent})', failures)
    table['agents'][1].update({'class': 'Manager', 'send_it': sent[0]['send_it'], 'set_at': sent[0]['at']})
    (repo / 'state' / 'agents.json').write_text(json.dumps(table))
    for f in (repo / 'agent_requests').glob('*.json'):
        f.unlink()
    page.reload()
    page.wait_for_selector('.aclass[data-class="Manager"] .agrow[data-agent="IMPLEMENT-ca"]')
    check(page, 'sent' not in page.locator('.agrow[data-agent="IMPLEMENT-ca"]').inner_text(),
          'Agents: once the ledger has the edit, "sent" goes', failures)
    check(page, page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1'), 'Agents: no sideways scroll', failures)
    check(page, not errors, f'Agents: no page errors {errors}', failures)
    ctx.close()


def run(loop_bin, graph, shots):
    failures = []
    with tempfile.TemporaryDirectory(dir=os.environ.get('TMPDIR')) as t:
        tmp = Path(t)
        srv = serve(APP)
        base = f'http://127.0.0.1:{srv.server_address[1]}/index.html'
        with sync_playwright() as p:
            browser = p.chromium.launch(executable_path=CHROME if Path(CHROME).exists() else None)
            for label, vp in (('phone', {'width': 390, 'height': 844}), ('computer', {'width': 1280, 'height': 900})):
                print(f'--- {label}')
                (tmp / label).mkdir()
                repo = make_fixture(loop_bin, tmp / label, graph)
                tmp_l = tmp / label
                ctx = browser.new_context(viewport=vp, has_touch=label == 'phone')
                # try: init scripts also run in sandboxed frames (interactive blocks), which have no storage.
                ctx.add_init_script("try { localStorage.setItem('loop.token','test-token');localStorage.setItem('loop.repo','me/loop'); } catch (e) {}")
                ctx.route('https://api.github.com/**', fake_github(repo))
                page = ctx.new_page()
                errors = []
                page.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)
                page.on('pageerror', lambda e: errors.append(str(e)))
                narrow = lambda: page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1')

                page.goto(base + '#/list')
                page.wait_for_selector('.card')
                tabs = page.locator('.tabs a').all_inner_texts()
                perm_label = 'Perm' if label == 'phone' else 'Permission'
                check(page, [t.rstrip('0123456789') for t in tabs[:1]] == [perm_label] and [t[:4] for t in tabs[1:]] == ['Ques', 'Revi']
                      and tabs[1].endswith('31') and page.locator('.meta a[data-meta="permission"]').count() == 0,
                      f'Agents tabs: {perm_label} left of Questions/Review (blocking count), not in the header {tabs}', failures)
                if shots:
                    page.locator('.tabs').screenshot(path=f'{shots}/{label}-agents-tabs.png')
                check(page, page.locator('.card .id').first.inner_text() == 'Q-0001', 'blocking question listed first', failures)
                page.locator('.switch button', has_text=re.compile(r'^Blocking')).click()
                page.wait_for_selector('.switch button.on >> text=Blocking')
                check(page, page.locator('.card').count() == 1, 'Blocking switch shows only blocking items', failures)
                page.locator('.switch button', has_text='All').click()
                page.wait_for_selector('.switch button.on >> text=All')
                check(page, narrow(), 'board: no sideways scroll', failures)
                if shots:
                    page.screenshot(path=f'{shots}/{label}-board.png', full_page=True)

                # Now / Later (T-0280): Later on a card moves it to the Later half; the ledger reads the label.
                halves = lambda: page.locator('.halves a').all_inner_texts()

                def wait_halves(want, timeout=10):
                    end = time.time() + timeout
                    while halves() != want and time.time() < end:
                        page.wait_for_timeout(200)
                    return halves()
                check(page, halves() == ['Now3', 'Sending0', 'Later0'] and page.locator('.halves a.on').inner_text() == 'Now3',
                      f'Now / Later row, Now open first {halves()}', failures)
                page.locator('.card', has_text='A low one').locator('.laterbtn').click()
                got = wait_halves(['Now2', 'Sending0', 'Later1'])
                lab = sorted((repo / 'labels/Q-0002').glob('*-later.json'))
                check(page, got == ['Now2', 'Sending0', 'Later1'] and lab and json.loads(lab[-1].read_text())['later'] is True,
                      f'Later on a card: label written, counts move {got}', failures)
                check(page, 'LATER A low one' in loop(loop_bin, repo, 'list'), 'loop list prints LATER', failures)
                # A blocking item set aside from its page: Later's red count says it still blocks.
                page.goto(base + '#/item/Q-0001')
                page.locator('.item-head .laterbtn', has_text='Later').click()
                page.wait_for_selector('.item-head .laterbtn.on >> text=Move to Now')
                check(page, page.locator('.item-head .navrow .back').inner_text() == '← Questions', 'its page goes back to the list it came from', failures)
                page.goto(base + '#/list/question/later')
                page.wait_for_selector('.halves a.on >> text=Later')
                check(page, halves() == ['Now1', 'Sending0', 'Later21'] and page.locator('.halves .nb').inner_text() == '1'
                      and page.locator('.card').count() == 2, f'Later tab: both items, red blocking count {halves()}', failures)
                check(page, narrow(), 'Later tab: no sideways scroll', failures)
                if shots:
                    page.screenshot(path=f'{shots}/{label}-later.png', full_page=True)
                    page.goto(base + '#/list/question')
                    page.wait_for_selector('.halves a.on >> text=Now')
                    page.screenshot(path=f'{shots}/{label}-now.png', full_page=True)
                    page.goto(base + '#/list/question/later')
                    page.wait_for_selector('.halves a.on >> text=Later')
                page.locator('.card', has_text='Which step size').locator('.laterbtn').click()
                got = wait_halves(['Now2', 'Sending0', 'Later1'])
                check(page, got == ['Now2', 'Sending0', 'Later1'] and page.locator('.card').count() == 1,
                      f'Move to Now takes it out of Later {got}', failures)
                page.locator('.card', has_text='A low one').locator('.laterbtn').click()      # back as it was
                check(page, wait_halves(['Now3', 'Sending0', 'Later0']) == ['Now3', 'Sending0', 'Later0'], 'Later tab empty again', failures)

                # T-0284: the item moves at once while the save is still on its way; a failed save moves it back.
                page.goto(base + '#/list/question')
                page.wait_for_selector('.halves a.on >> text=Now')
                fake, held = fake_github(repo), []
                page.route('**/contents/labels/**', lambda route: held.append(route))
                btn = page.locator('.card', has_text='A low one').locator('.laterbtn')
                style = lambda: btn.evaluate('(b) => { const s = getComputedStyle(b); return [s.cursor, s.backgroundColor, s.borderColor, s.color]; }')
                page.mouse.move(0, 0)
                rest = style()
                btn.hover()
                page.wait_for_timeout(250)                       # the colour transition
                hover = style()
                check(page, hover[0] == 'pointer' and hover[1:] != rest[1:], f'Later button: pointer, highlighted on hover {rest} -> {hover}', failures)
                page.mouse.move(0, 0)
                btn.focus()
                page.keyboard.press('Shift+Tab')
                page.keyboard.press('Tab')                       # keyboard focus (focus-visible)
                page.wait_for_timeout(250)
                check(page, style()[1:] == hover[1:], 'Later button: same highlight on keyboard focus', failures)
                btn.click()
                got = wait_halves(['Now2', 'Sending0', 'Later1'], timeout=1)
                check(page, got == ['Now2', 'Sending0', 'Later1'] and len(held) == 1 and len(list((repo / 'labels/Q-0002').glob('*.json'))) == 2,
                      f'Later moves the item before the save returns {got}', failures)
                fake(held.pop())
                check(page, len(list((repo / 'labels/Q-0002').glob('*-later.json'))) == 2, 'the held save then lands', failures)
                page.goto(base + '#/list/question/later')
                page.wait_for_selector('.halves a.on >> text=Later')
                page.locator('.card', has_text='A low one').locator('.laterbtn').click()
                got = wait_halves(['Now3', 'Sending0', 'Later0'], timeout=1)
                held.pop().fulfill(status=500, body='{}')
                back = wait_halves(['Now2', 'Sending0', 'Later1'])
                check(page, got == ['Now3', 'Sending0', 'Later0'] and back == ['Now2', 'Sending0', 'Later1'] and page.locator('.card', has_text='A low one').count() == 1
                      and 'Not saved: Q-0002 is back in Later' in page.locator('.notice').inner_text(),
                      f'a failed save moves it back and says so {got} -> {back}', failures)
                page.unroute('**/contents/labels/**')
                page.locator('.card', has_text='A low one').locator('.laterbtn').click()
                check(page, wait_halves(['Now3', 'Sending0', 'Later0']) == ['Now3', 'Sending0', 'Later0'], 'Later tab empty again after the retry', failures)

                # T-0288: the Later / Move to Now button sits at the bottom right of every card kind (a blocking question
                # whose long holds-up line wraps, a batch, a PR, work in progress), in Now and in Later.
                gaps = lambda: page.locator('.card').evaluate_all(
                    '(cs) => cs.map((c) => { const a = c.getBoundingClientRect(), b = c.querySelector(".laterbtn").getBoundingClientRect();'
                    ' return [c.querySelector(".id").textContent, Math.round(a.right - b.right), Math.round(a.bottom - b.bottom)]; })')

                def open_half(href):             # wait for that half's own row and cards, not the last view's
                    page.goto(base + href)
                    page.wait_for_selector(f'.halves a.on >> text={"Later" if href.endswith("/later") else "Now"}')
                    page.wait_for_selector('.card .laterbtn')

                def move_all(href):              # every card in this half to the other one, one tap each
                    open_half(href)
                    for _ in range(20):
                        n = page.locator('.card').count()
                        if not n:
                            break
                        page.locator('.card .laterbtn').first.click()
                        end = time.time() + 5
                        while page.locator('.card').count() == n and time.time() < end:
                            page.wait_for_timeout(50)

                for tab in ('question', 'review'):
                    for half in ('', '/later'):
                        open_half(f'#/list/{tab}{half}')
                        g = gaps()
                        check(page, len(g) >= 2 and len({(x[1], x[2]) for x in g}) == 1,
                              f'{tab}{half or " now"}: Later button at the same bottom-right spot on every card {g}', failures)
                        if not half:
                            move_all(f'#/list/{tab}')
                    move_all(f'#/list/{tab}/later')                 # back as it was

                # T-0289: drag one card onto another; a window asks what to do with the two and sends it to LOOP.
                open_half('#/list/question')
                center = lambda cid: (lambda b: (b['x'] + b['width'] / 2, b['y'] + b['height'] / 3))(
                    page.locator(f'.card[data-id="{cid}"]').bounding_box())
                pairs = lambda: sorted((repo / 'pairs').glob('*.json')) if (repo / 'pairs').exists() else []

                def mouse_drag(a, b, via=None):
                    (ax, ay), (bx, by) = center(a), center(b)
                    page.mouse.move(ax, ay)
                    page.mouse.down()
                    if via:                                        # out to another card first, then to b
                        vx, vy = center(via)
                        for k in range(1, 5):
                            page.mouse.move(ax + (vx - ax) * k / 4, ay + (vy - ay) * k / 4)
                        ax, ay = vx, vy
                    for k in range(1, 9):
                        page.mouse.move(ax + (bx - ax) * k / 8, ay + (by - ay) * k / 8)
                    lit = page.locator('.card.droptarget').get_attribute('data-id') if page.locator('.card.droptarget').count() else None
                    page.mouse.up()
                    return lit

                lit = mouse_drag('Q-0002', 'Q-0003')
                page.wait_for_selector('.pairmodal')
                box_text = page.locator('.pairbox').inner_text()
                check(page, lit == 'Q-0003' and 'Q-0002' in box_text and 'A low one' in box_text and 'Q-0003' in box_text
                      and 'Two set-up choices' in box_text and [t.split('\n')[0] for t in page.locator('.pairbox .choice-btn').all_inner_texts()]
                      == ['Investigate if they could be one review', 'Check consistency and update each'],
                      f'drag onto a card: target lit ({lit}), the window names both entries and offers the two choices', failures)
                check(page, narrow(), 'pair window: no sideways scroll', failures)
                if shots:
                    page.locator('.pairbox .choice-btn[data-choice="one"]').click()
                    page.locator('.pairbox textarea').fill('Same run: answer them together.')
                    page.screenshot(path=f'{shots}/{label}-pair.png')
                page.locator('.pairbox button', has_text='Cancel').click()
                check(page, page.locator('.pairmodal').count() == 0 and not pairs() and page.url.endswith('#/list/question'),
                      'Cancel closes the window and sends nothing', failures)
                mouse_drag('Q-0002', 'Q-0002', via='Q-0003')       # out and back onto itself: nothing, and it does not open
                page.wait_for_timeout(300)
                check(page, page.locator('.pairmodal').count() == 0 and page.url.endswith('#/list/question'),
                      'a drop on itself does nothing', failures)
                mouse_drag('Q-0002', 'Q-0003')
                page.locator('.pairbox .choice-btn[data-choice="consistency"]').click()
                page.locator('.pairbox textarea').fill('Same run: answer them together.')
                page.locator('.pairbox button.primary').click()
                page.wait_for_selector('.notice.ok')
                sent = json.loads(pairs()[-1].read_text()) if pairs() else {}
                check(page, page.locator('.pairmodal').count() == 0 and 'Sent to LOOP: Q-0002 + Q-0003' in page.locator('.notice.ok').inner_text()
                      and (sent.get('a'), sent.get('b'), sent.get('choice'), sent.get('text')) == ('Q-0002', 'Q-0003', 'consistency', 'Same run: answer them together.'),
                      f'Send writes the pair request and says so {sent}', failures)
                check(page, 'pair Q-0002+Q-0003' in loop(loop_bin, repo, 'pull'), 'loop pull picks the pair request up', failures)
                if label == 'phone':                               # a press held still, then a drag
                    (ax, ay), (bx, by) = center('Q-0001'), center('Q-0003')
                    touch = ('([kind, x, y]) => { const t = window.__tt || document.elementFromPoint(x, y); window.__tt = t;'
                             ' const p = new Touch({identifier: 1, target: t, clientX: x, clientY: y});'
                             ' const live = kind === "touchend" ? [] : [p];'
                             ' t.dispatchEvent(new TouchEvent(kind, {touches: live, targetTouches: live, changedTouches: [p], bubbles: true, cancelable: true}));'
                             ' if (kind === "touchend") window.__tt = null; }')
                    page.evaluate(touch, ['touchstart', ax, ay])
                    page.wait_for_timeout(700)
                    for k in range(1, 7):
                        page.evaluate(touch, ['touchmove', ax + (bx - ax) * k / 6, ay + (by - ay) * k / 6])
                    page.evaluate(touch, ['touchend', bx, by])
                    page.wait_for_selector('.pairmodal')
                    check(page, 'Q-0001' in page.locator('.pairbox').inner_text() and 'Q-0003' in page.locator('.pairbox').inner_text(),
                          'phone: press, hold and drag opens the window', failures)
                    page.locator('.pairbox button', has_text='Cancel').click()
                page.locator('.card[data-id="Q-0002"] .laterbtn').click()          # the Later button still works
                check(page, wait_halves(['Now2', 'Sending0', 'Later1']) == ['Now2', 'Sending0', 'Later1'], 'Later button still moves a card beside the drag', failures)
                page.locator('.card[data-id="Q-0003"]').wait_for()
                open_half('#/list/question/later')
                page.locator('.card[data-id="Q-0002"] .laterbtn').click()
                wait_halves(['Now3', 'Sending0', 'Later0'])

                page.goto(base + '#/item/Q-0001')
                page.wait_for_selector('.figure img[src^="blob:"]')
                for _ in range(100):                                # page.evaluate: the app's CSP blocks wait_for_function's eval
                    if page.evaluate("document.querySelector('.figure img').naturalWidth > 0"):
                        break
                    page.wait_for_timeout(100)
                check(page, page.locator('.katex').count() >= 2, 'maths rendered', failures)
                check(page, page.locator('table td').count() == 4, 'table rendered', failures)
                check(page, page.locator('.ln.hl').count() == 1, 'file excerpt with highlighted line', failures)
                check(page, 'the run' in page.locator('.holds').inner_text(), 'holds-up shown', failures)

                # More detail: text + image, Enter sends.
                box = page.locator('details.detail').last
                box.locator('input[type=file]').set_input_files(str(tmp_l / 'fig.png'))
                page.wait_for_selector('details.detail .thumb img')
                box.locator('textarea').fill(f'Show the errors ({label})')
                box.locator('textarea').press('Enter')
                page.wait_for_selector('.exchange .who.pending')
                reqs = sorted((repo / 'requests/Q-0001').glob('*.json'))
                imgs = sorted((repo / 'requests/Q-0001').glob('*.png'))
                check(page, reqs and json.loads(reqs[-1].read_text())['text'] == f'Show the errors ({label})',
                      'detail request written', failures)
                check(page, imgs and json.loads(reqs[-1].read_text())['images'] == [imgs[-1].name],
                      'detail request image written and named', failures)

                # The owning session adds detail; the page shows it in place.
                (tmp_l / 'resid.png').write_bytes(PNG)
                loop(loop_bin, repo, 'add-detail', 'Q-0001', '--request', reqs[-1].name,
                     '--text', f'Errors for {label} are below.', '--figure', str(tmp_l / 'resid.png'))
                page.evaluate('window.LoopApp.refresh()')
                page.wait_for_selector('.exchange .reply .figure img[src^="blob:"]')
                check(page, f'Errors for {label}' in page.locator('.exchange').last.inner_text(),
                      'added detail shown under the request', failures)

                # Answer: option + text.
                page.locator('.choice-btn', has_text='Large step').click()
                page.locator('.answer textarea').fill('Large, and note the error term.')
                page.locator('.answer button.primary').click()
                page.wait_for_selector('.given .choice')
                ans = sorted((repo / 'answers/Q-0001').glob('*.json'))
                a = json.loads(ans[-1].read_text()) if ans else {}
                check(page, a.get('choice') == 'Large step' and 'error term' in a.get('text', ''), 'answer written', failures)
                check(page, page.locator('.given .choice', has_text='Large step').count() == 1,
                      'answer: the choice is shown once', failures)
                check(page, narrow(), 'question: no sideways scroll', failures)
                if shots:
                    page.screenshot(path=f'{shots}/{label}-question.png', full_page=True)

                page.goto(base + '#/item/R-0001')
                page.wait_for_selector('.pbox')
                if graph:
                    n = len(json.loads(Path(graph).read_text())['nodes'])
                    page.wait_for_function(f"document.querySelectorAll('.prov:not(.diagram) .pbox').length === {n}")
                    check(page, True, f'provenance graph: {n} boxes', failures)
                else:
                    check(page, page.locator('.prov:not(.diagram) .pbox').count() == 3, 'provenance steps', failures)
                    check(page, page.locator('.prov:not(.diagram) .pbox.set_by_hand').count() == 1, 'set-by-hand box marked', failures)
                check(page, page.locator('.pmeta code').count() >= 1, 'provenance names output/commit', failures)
                red = page.locator('.blocks > :first-child')
                check(page, red.evaluate("(n) => n.matches('aside.outside:not(.none)') && !n.closest('details')")
                      and red.locator('li').count() == 2 and 'scripts/window.py' in red.inner_text(),
                      'the outside-workflow block opens the page, with every step shown', failures)
                check(page, red.evaluate("(n) => { const [r, g, b] = getComputedStyle(n).borderTopColor.match(/\\d+/g).map(Number); return r > g + 50 && r > b + 50; }"),
                      'the outside-workflow block is red', failures)
                chk = page.locator('.stepsblock').first
                text = chk.inner_text().lower()                     # labels are drawn in capitals
                check(page, 'you should see' in text and 'done' in chk.locator('.stick').inner_text().lower()
                      and 'understand' not in text and '0 of 1 done' in text,
                      'check steps: do / you should see, Done tick', failures)
                chk.locator('.stick input').check()
                check(page, '1 of 1 done' in chk.inner_text(), 'check step ticked done', failures)
                q0 = page.locator('.qcard').first
                q0.locator('.opt').nth(1).click()
                check(page, 'reason 0' in q0.locator('.why').inner_text() and 'a.py:3' in q0.locator('.why').inner_text(),
                      'quiz reason and ref shown', failures)
                check(page, q0.locator('.opt.right').count() == 1 and q0.locator('.opt.wrong').count() == 1,
                      'quiz marks right and wrong', failures)
                page.locator('.qcard').nth(1).locator('.opt').nth(1).click()
                check(page, page.locator('.score').inner_text().startswith('Score: 1 / 2'), 'running score', failures)
                page.locator('.score button').click()
                check(page, page.locator('.score').inner_text().startswith('Score: 0 / 0'), 'start again', failures)
                check(page, page.locator('.qcard details.detail').count() == 4, 'a detail box per quiz question', failures)
                qd = page.locator('.qcard details.detail').nth(2)
                qd.locator('summary').click()
                qd.locator('textarea').fill('Why C?')
                qd.locator('textarea').press('Enter')
                page.wait_for_selector('.exchange')
                rq = [json.loads(f.read_text()) for f in (repo / 'requests/R-0001').glob('*.json')]
                check(page, any(r.get('quiz') == 2 and r['text'] == 'Why C?' for r in rq), 'quiz detail request names its question', failures)
                page.locator('.choice-btn', has_text='Needs changes').click()
                page.locator('.answer button.primary').click()
                page.wait_for_selector('.given .choice')
                check(page, page.locator('.checklist input').count() == 2, 'checklist', failures)
                check(page, narrow(), 'review: no sideways scroll', failures)
                if shots:
                    page.screenshot(path=f'{shots}/{label}-review.png', full_page=True)

                # Content offers the no-send choice first, labelled as not messaging the agent and saying it needs
                # Send review; the answer records "Understood (no send)", the value `loop` matches.
                cid = re.findall(r'C-\d{4}', loop(loop_bin, repo, 'post', 'review', 'Routine run done', '--from', 'LOW-x',
                                                  '--importance', 'low', '--link', 'https://example.org/run2'))[-1]
                page.goto(base + f'#/item/{cid}')
                page.locator('.answer .choice-btn[data-choice="Understood (no send)"]').wait_for()
                quiet = page.locator('.answer .choice-btn').first
                qt = quiet.inner_text()
                check(page, qt.startswith("Understood, don't message the agent") and 'no message' in qt
                      and 'Send review' in qt, f'content: the no-send choice first, with its detail {qt!r}', failures)
                # A detail request whose redraw fails: it was sent, so its box and draft are empty and it says Sent.
                fail = {'n': 0}
                def flaky(route):
                    if route.request.method == 'PUT' and '/contents/requests/' in route.request.url:
                        fail['n'] = 3
                    elif fail['n'] and route.request.method == 'GET':
                        fail['n'] -= 1
                        return route.fulfill(status=500, body='{"message": "server error"}')
                    route.fallback()
                page.route('https://api.github.com/**', flaky)
                det = page.locator('details.detail', has_text='More detail before you review')
                if det.get_attribute('open') is None:
                    det.locator('summary').click()
                det.locator('textarea').fill('Is each figure also in the slides?')
                det.locator('textarea').press('Enter')
                page.locator('details.detail .status', has_text=re.compile('Sent|Not sent')).first.wait_for()
                page.unroute('https://api.github.com/**', flaky)
                errors[:] = [x for x in errors if '500' not in x]
                st_ = page.eval_on_selector_all('details.detail .status', 'xs => xs.map(x => x.textContent)')
                drafts = page.evaluate("Object.keys(localStorage).filter(k => k.startsWith('loop.draft.item.' + %r))" % cid)
                check(page, (repo / f'requests/{cid}').exists() and st_[0].startswith('Sent')
                      and page.eval_on_selector_all('textarea', 'xs => xs.every(x => !x.value)') and not drafts,
                      f'detail request sent though its redraw failed: Sent, box and draft empty {st_} {drafts}', failures)
                page.reload()
                page.locator('.answer .choice-btn[data-choice="Understood (no send)"]').wait_for()
                check(page, page.locator('.answer textarea').input_value() == '', 'the sent detail text is not in the comment box', failures)
                # Send review with nothing chosen and no comment says so, and sends nothing.
                page.locator('.answer button.primary').click()
                st_ = page.locator('.answer .composer .status:not(.quiet-warn)').inner_text()
                check(page, st_.startswith('Nothing sent') and not (repo / f'answers/{cid}').exists(),
                      f'content: Send with nothing chosen says so and sends nothing {st_!r}', failures)
                # "Understood (no send)" with text in the comment box warns that the text will be sent.
                quiet.click()
                st_ = page.locator('.answer .composer .status:not(.quiet-warn)').inner_text()
                check(page, 'Press Send review' in st_, f'content: a choice says to press Send review {st_!r}', failures)
                warn = page.locator('.answer .quiet-warn')
                check(page, warn.is_hidden(), 'no-send: no warning with an empty comment box', failures)
                page.locator('.answer textarea').fill('a comment')
                check(page, warn.is_visible() and 'will be sent' in warn.inner_text(), 'no-send: warning with text in the comment box', failures)
                if shots:
                    page.locator('.answer').screenshot(path=f'{shots}/{label}-no-send-warning.png')
                page.locator('.answer textarea').fill('')
                check(page, warn.is_hidden(), 'no-send: warning gone once the box is cleared', failures)
                # A redraw (here a reload) between the choice and Send keeps the choice (C-0076 was lost this way).
                page.reload()
                quiet.wait_for()
                check(page, 'on' in (quiet.get_attribute('class') or '').split(), 'content: the choice survives a redraw', failures)
                if shots:
                    page.locator('.answer').screenshot(path=f'{shots}/{label}-content-no-send.png')
                page.locator('.answer button.primary').click()
                page.wait_for_selector('.given .choice')
                qa = [json.loads(f.read_text()) for f in (repo / f'answers/{cid}').glob('*.json')]
                check(page, [a.get('choice') for a in qa] == ['Understood (no send)'], 'content: no-send choice saved', failures)

                # An interactive block: the file's scripts run in a sandboxed frame that cannot reach the app, its
                # storage or the network; the frame takes the app's theme and grows to the content.
                (tmp_l / 'live.html').write_text(INTERACTIVE_HTML)
                (tmp_l / 'live.json').write_text(json.dumps({'title': 'Live figure', 'page': 'content', 'blocks': [
                    {'type': 'interactive', 'src': 'live.html', 'aspect': 0.5, 'title': 'Drag it', 'caption': 'A live one'}]}))
                iid = re.findall(r'C-\d{4}', loop(loop_bin, repo, 'post', 'review', '--from', 'LOW-x', '--importance', 'low',
                                                  '--spec', str(tmp_l / 'live.json')))[-1]
                page.goto(base + f'#/item/{iid}')
                fr = page.locator('iframe.iframe-fig')
                fr.wait_for()
                inner = page.frame_locator('iframe.iframe-fig')
                inner.locator('#out[data-done]').wait_for()
                got = inner.locator('#out').inner_text()
                check(page, fr.get_attribute('sandbox') == 'allow-scripts', 'interactive: frame sandboxed to scripts only', failures)
                check(page, got == 'ran; parent blocked; storage blocked; network blocked',
                      f'interactive: its script runs, cannot reach the app, storage or network {got!r}', failures)
                theme = inner.locator('html').get_attribute('data-theme')
                check(page, theme in ('light', 'dark'), f'interactive: theme set on the frame {theme!r}', failures)
                page.wait_for_function("document.querySelector('iframe.iframe-fig').getBoundingClientRect().height > 900")
                check(page, 'Drag it' in page.locator('.figure.interactive').inner_text()
                      and 'A live one' in page.locator('.figure.interactive figcaption').inner_text(), 'interactive: title and caption', failures)
                check(page, narrow(), 'interactive: no sideways scroll', failures)
                if shots:
                    page.locator('.figure.interactive').screenshot(path=f'{shots}/{label}-interactive.png')
                # Answered, so the later list checks see the content they expect; the blocked call's console errors are wanted.
                page.locator('.answer .choice-btn[data-choice="Understood (no send)"]').click()
                page.locator('.answer button.primary').click()
                page.wait_for_selector('.given .choice')
                errors[:] = [x for x in errors if 'Content Security Policy' not in x]

                # The review's diagram: three boxes with change marks, the removed one struck.
                page.goto(base + '#/item/R-0001')
                page.wait_for_selector('.diagram .pbox')
                check(page, page.locator('.diagram .pbox').count() == 3, 'diagram boxes', failures)
                check(page, page.locator('.diagram .pbox.removed.struck').count() == 1
                      and page.locator('.diagram .legend .mark').count() == 3, 'diagram change marks and legend', failures)
                check(page, 'old loader' in page.locator('.diagram .pbox').first.inner_text(), 'diagram lists edges to non-neighbours', failures)

                # A draw left behind does not paint over the page: R-0001 opened (its item.json slow, nothing cached
                # after the reload), then Q-0003 at once; Q-0003 stays once R-0001's file arrives.
                page.goto(base + '#/list')
                page.reload()
                page.wait_for_selector('.card')
                page.evaluate("""() => { const f = window.fetch; window.__unslow = () => { window.fetch = f; };
                  window.fetch = (u, o) => String(u).includes('/contents/items/R-0001/')
                    ? new Promise((r) => setTimeout(r, 2000)).then(() => f(u, o)) : f(u, o); }""")
                page.evaluate("location.hash = '#/item/R-0001'")
                page.evaluate("location.hash = '#/item/Q-0003'")
                page.wait_for_selector('.question .qtitle')
                page.wait_for_timeout(2500)
                check(page, page.locator('.item-head .id').inner_text() == 'Q-0003' and page.locator('.question .qtitle').count() == 2,
                      'a slow draw of an item left behind does not paint over the item opened after it', failures)
                page.evaluate('window.__unslow()')

                # A batch: one card per question, picks per question, a detail asked on question 2
                # answered inside its card, one send, then Next.
                page.goto(base + '#/item/Q-0003')
                page.wait_for_selector('.question .qtitle')
                cards = page.locator('.question')
                check(page, cards.count() == 2, 'batch: a card per question', failures)
                check(page, page.locator('.item-head .navrow a.next').count() == 1, 'Next in the header', failures)
                cards.nth(0).locator('.qnote').fill('coarse is fine for the test')
                cards.nth(1).locator('.choice-btn', has_text='explicit').click()
                check(page, page.locator('.question details.detail[open]').count() == 0, 'batch: detail boxes start closed', failures)
                cards.nth(1).locator('details.detail summary').click()
                cards.nth(1).locator('details.detail textarea').fill('Why is explicit cheaper here?')
                cards.nth(1).locator('details.detail textarea').press('Enter')
                page.wait_for_selector('.question >> nth=1 >> .exchange .who.pending')
                rq = [(f, json.loads(f.read_text())) for f in sorted((repo / 'requests/Q-0003').glob('*.json'))]
                check(page, rq and rq[-1][1].get('question') == 1, 'batch: detail request names its question', failures)
                loop(loop_bin, repo, 'add-detail', 'Q-0003', '--request', rq[-1][0].name, '--question', '1',
                     '--text', 'Explicit needs no Jacobian.')
                page.evaluate('window.LoopApp.refresh()')
                page.wait_for_selector('.question >> nth=1 >> .exchange .reply >> text=no Jacobian')
                check(page, cards.nth(0).locator('.exchange').count() == 0, 'batch: the reply sits under its own question', failures)
                check(page, cards.nth(1).locator('.choice-btn.on').count() == 1, 'batch: pick kept across the refresh', failures)
                page.locator('.answer button.primary').click()
                page.wait_for_selector('.after a')
                ans = [json.loads(f.read_text()) for f in sorted((repo / 'answers/Q-0003').glob('*.json'))]
                got = ans[-1]['answers'] if ans else []
                check(page, len(got) == 2 and got[0]['text'] == 'coarse is fine for the test' and got[0]['choice'] is None
                      and got[1]['choice'] == 'explicit', f'batch: one answer file with both answers {got}', failures)
                nxt = page.locator('.after a').get_attribute('href')
                page.locator('.after a').click()
                page.wait_for_function(f"location.hash === '{nxt}'")
                page.wait_for_selector('.item-head h2')
                check(page, nxt.startswith('#/item/') and nxt != '#/item/Q-0003', f'Next after sending goes to {nxt}', failures)
                check(page, narrow(), 'batch: no sideways scroll', failures)
                if shots:
                    page.goto(base + '#/item/Q-0003')
                    page.wait_for_selector('.question .qtitle')
                    page.screenshot(path=f'{shots}/{label}-batch.png', full_page=True)

                # LOOP takes the answers: fully answered items move to History; it opens on demand and
                # sends a revisit request about one item.
                loop(loop_bin, repo, 'pull')
                page.goto(base + '#/list')
                page.wait_for_selector('details.history')
                # The list draws from the cached tree first, then redraws once the background reload sees the pull.
                try:
                    page.locator('details.history > summary', has_text='Questions history (2)').wait_for(timeout=5000)
                except Exception:
                    pass
                check(page, 'Questions history (2)' in page.locator('details.history > summary').inner_text(),
                      f'answered questions move to the Questions history {page.locator("details.history > summary").inner_text()!r} {page.url.split("#")[-1]}', failures)
                check(page, page.locator('.tabs a').count() == 3, 'three tabs (Permission, Questions, Review), history below', failures)
                page.goto(base + '#/list/content')            # an old link lands on Review
                page.wait_for_selector('.switch.wrap button >> text=In progress')
                labels = page.locator('.switch.wrap button').all_inner_texts()
                check(page, [x.split(' (')[0] for x in labels] == ['Blocking', 'Soon blocking', 'In progress', 'Ready', 'PRs', 'Collab', 'All']
                      and page.locator('.tabs a.on').inner_text().startswith('Review'),
                      f'Review filters, and #/list/content opens Review {labels}', failures)
                page.locator('.switch button', has_text='In progress').click()
                page.wait_for_selector('.switch button.on >> text=In progress')
                check(page, page.locator('.card').count() == 1 and 'in progress' in page.locator('.card').inner_text(),
                      'In progress shows the in-progress entry', failures)
                page.locator('.switch button', has_text='Ready').click()
                page.wait_for_selector('.switch button.on >> text=Ready')
                check(page, page.locator('.card').count() == 0, 'Ready excludes it', failures)
                page.locator('.switch button', has_text='All').click()
                page.goto(base + '#/list/question')
                page.wait_for_selector('.switch button')
                page.goto(base + '#/list/pr')
                page.wait_for_selector('details.history > summary >> text=Review history')
                hist = page.locator('details.history > summary').inner_text()
                check(page, 'Review history (3)' in hist, f'Review history holds both content and PR entries {hist}', failures)
                page.goto(base + '#/list/question')
                page.wait_for_selector('details.history')
                page.locator('details.history > summary').click()
                page.locator('details.hentry', has_text='Q-0003').locator('summary').click()
                page.wait_for_selector('details.hentry[open] .hq')
                h = page.locator('details.hentry[open]').inner_text()
                check(page, 'Which solver?' in h and 'explicit' in h and 'coarse is fine' in h,
                      'history entry shows each question and its answer', failures)
                rv = page.locator('details.hentry[open] details.revisit')
                rv.locator('summary').click()
                rv.locator('textarea').fill('Was explicit right after all?')
                rv.locator('textarea').press('Enter')
                page.wait_for_selector('details.hentry[open] details.revisit .status >> text=Sent')
                rq = [json.loads(f.read_text()) for f in (repo / 'requests/Q-0003').glob('*.json')]
                check(page, any(r.get('kind') == 'revisit' and r['text'] == 'Was explicit right after all?' for r in rq),
                      'revisit request written for that item', failures)
                # Back from an item goes to the view it was opened from (its board tab, Status), not the default tab; an item
                # opened straight from a link goes back to its own board tab.
                def back():
                    page.wait_for_selector('.item-head .navrow a.back')
                    b = page.locator('.item-head .navrow a.back')
                    return b.inner_text(), b.get_attribute('href')
                page.goto(base + '#/list/review')
                page.locator('.cards .card').first.click()
                got = back()
                content_item = page.url
                page.locator('.item-head .navrow a.back').click()
                page.wait_for_selector('.tabs a.on')
                check(page, got == ('← Review', '#/list/review') and page.locator('.tabs a.on').inner_text().startswith('Review'),
                      f'Back from a Review entry returns to Review {got}', failures)
                # T-0292: the same Back (and Next) at the bottom of the page, after the answer box.
                page.goto(content_item)
                foot = page.locator('#main .footnav a.back')
                foot.wait_for()
                last = page.locator('#main > *').last.get_attribute('class')
                bottom = (foot.inner_text(), foot.get_attribute('href'))
                foot.click()
                page.wait_for_selector('.tabs a.on')
                check(page, bottom == got and 'footnav' in (last or '') and page.locator('.tabs a.on').inner_text().startswith('Review'),
                      f'Back at the bottom too, after the answer box, and it returns to Review {bottom} {last!r}', failures)
                page.goto(base + '#/status')
                page.locator('.agent', has_text='HIGH-session-a').locator('.alinks a', has_text='Q-0001').first.click()
                got = back()
                check(page, got == ('← Status', '#/status'), f'Back from an item opened on Status returns to Status {got}', failures)
                page.goto(content_item)
                page.reload()
                got = back()
                check(page, got == ('← Review', '#/list/review'), f'Back from an item opened by link goes to its own tab {got}', failures)
                # Tasks: the ledger's task list by agent in role order, each with its status chip, age and source; filters;
                # done ones collapsed at the foot.
                import datetime as _dtt
                ago = lambda h: (_dtt.datetime.now(_dtt.timezone.utc) - _dtt.timedelta(hours=h)).isoformat()
                T = lambda i, title, who, status, **kw: {'id': i, 'title': title, 'for': who, 'by': 'LOOP', 'source': None, 'status': status,
                                                        'waiting_on': None, 'created': ago(30), 'updated': ago(2), 'note': None, **kw}
                open_q = next(i['id'] for i in json.loads((repo / 'index.json').read_text())['items'] if i['section'] == 'question')
                content_id = next(i['id'] for i in json.loads((repo / 'index.json').read_text())['items'] if i['id'].startswith('C-'))
                (repo / 'state/tasks.json').write_text(json.dumps([
                    T('T-0001', 'Write the methods section', 'MED-y', 'todo'),
                    T('T-0002', 'Fix the parser', 'IMPLEMENT-app', 'doing', source='https://github.com/o/Finbar_loop_app/pull/36'),
                    T('T-0003', 'Run the fit', 'HIGH-paper', 'waiting', waiting_on='Q-0001', source='Q-0001'),
                    T('T-0004', 'Draft the figure', 'HIGH-paper', 'doing'),
                    T('T-0005', 'Old work', 'HIGH-paper', 'done', updated=ago(24), content=content_id),
                    T('T-0006', 'Ancient work', 'LOW-x', 'done', updated=ago(24 * 9)),
                    T('T-0007', 'Post the bundle', 'MED-y', 'waiting', waiting_on='T-0001'),
                    T('T-0008', 'Merge main in', 'MED-y', 'waiting', waiting_on='https://github.com/o/CUFLynx/pull/386'),
                    T('T-0009', 'Undraft', 'MED-y', 'waiting', waiting_on='CI on #388'),
                    T('T-0010', 'Merge CAM #89', 'HIGH-merge-coordination-3', 'waiting', waiting_on='CI on #89', pr='https://github.com/o/CAM/pull/89'),
                    T('T-0011', 'Release', 'MED-y', 'waiting', waiting_on='T-0010'),
                    T('T-0012', 'Pick the mesh', 'HIGH-paper', 'waiting', waiting_on=open_q)]))
                # Each agent's tasks sit under its live state (status.json): working now, blocked, idle.
                st_saved = (repo / 'state/status.json').read_text()
                st = json.loads(st_saved)
                st['agents'] = [r for r in st['agents'] if r['name'] not in ('HIGH-paper', 'IMPLEMENT-app', 'MED-y')] + [
                    {**st['agents'][0], 'name': 'HIGH-paper', 'state': 'working', 'why': '', 'items': []},
                    {**st['agents'][0], 'name': 'IMPLEMENT-app', 'state': 'blocked', 'why': 'waiting on Finbar', 'items': ['Q-0001']},
                    {**st['agents'][0], 'name': 'MED-y', 'state': 'stalled', 'why': 'idle: parked until asked', 'items': []}]
                (repo / 'state/status.json').write_text(json.dumps(st))
                page.goto(base + '#/tasks')
                page.reload()
                page.wait_for_selector('.tgroup')
                page.locator('.switch button', has_text='All').click()
                page.wait_for_selector('.switch button.on >> text=All')
                grp = page.locator('.tgroup').evaluate_all("(gs) => gs.map((g) => [g.dataset.agent, [...g.querySelectorAll('.trow')].map((r) => r.dataset.task + ' ' + r.querySelector('.tchip').textContent)])")
                check(page, page.locator('.meta a.on').inner_text() == 'Tasks' and grp == [
                    ['HIGH-paper', ['T-0004 doing', 'T-0003 waiting on Q-0001 (answered)', f'T-0012 waiting on {open_q}']],
                    ['IMPLEMENT-app', ['T-0002 doing']], ['HIGH-merge-coordination-3', ['T-0010 waiting on CI on #89']],
                    ['MED-y', ['T-0007 waiting on T-0001 (MED-y)', 'T-0008 waiting on CUFLynx #386 (not reviewed)', 'T-0009 waiting on CI on #388',
                               'T-0011 waiting on T-0010 (merge CAM #89)', 'T-0001 queued']]],
                      f'Tasks: grouped by live state, then role order, doing first, todo as queued, with chips {grp}', failures)
                secs = page.locator('.tsection').all_inner_texts()
                states = page.locator('.tgroup').evaluate_all("(gs) => gs.map((g) => g.querySelector('.tstate').textContent)")
                check(page, secs == ['Working now 1', 'Blocked 1', 'Idle 2'] and states == [
                    'working now', 'blocked on Q-0001', 'idle: not seen recently', 'idle: parked until asked'],
                      f'Tasks: sections by live state, each agent with its state {secs} {states}', failures)
                row = page.locator('.trow[data-task="T-0002"]').inner_text()
                check(page, 'Fix the parser' in row and 'Finbar_loop_app #36' in row and 'updated 2 h ago' in row
                      and page.locator('.trow[data-task="T-0003"] .tchip a[href="#/item/Q-0001"]').count() == 1,
                      f'Tasks: a task shows its age and links its source and the item it waits on {row!r}', failures)
                # A task waiting on another task, a PR or free text never links to a loop item (which would 404).
                chips = {i: page.locator(f'.trow[data-task="{i}"] .tchip a').evaluate_all("(as) => as.map((a) => a.getAttribute('href'))")
                         for i in ('T-0007', 'T-0008', 'T-0009')}
                check(page, chips == {'T-0007': ['#/tasks'], 'T-0008': ['https://github.com/o/CUFLynx/pull/386'], 'T-0009': []},
                      f'Tasks: what a task waits on links to the task, the PR or nothing {chips}', failures)
                page.locator('.trow[data-task="T-0007"] .tchip a').click()
                check(page, page.url.endswith('#/tasks') and 'GitHub said 404' not in page.locator('#main').inner_text()
                      and page.locator('.trow[data-task="T-0001"]').is_visible(),
                      'Tasks: clicking the task another one waits on stays on the Tasks tab', failures)
                done = page.locator('details.tdone')
                check(page, done.count() == 1 and done.get_attribute('open') is None and 'Done in the last 7 days (1)' in done.inner_text(),
                      'Tasks: done ones collapsed, only the last 7 days', failures)
                link = page.locator(f'.trow[data-task="T-0005"] .tcontent a[href="#/item/{content_id}"]')
                check(page, link.count() == 1 and page.locator('.trow[data-task="T-0005"] .tcontent').text_content() == f' · content {content_id}',
                      f'Tasks: a done task links its content page ({content_id})', failures)
                page.locator('.switch button', has_text='Waiting on me').click()
                page.wait_for_selector('.switch button.on >> text=Waiting on me')
                check(page, [r.get_attribute('data-task') for r in page.locator('.tgroup .trow').all()] == ['T-0012'],
                      'Tasks: "Waiting on me" is only open, unanswered items (T-0003 waits on an answered one)', failures)
                check(page, narrow(), 'Tasks: no sideways scroll', failures)
                if shots:
                    page.screenshot(path=f'{shots}/{label}-tasks.png', full_page=True)
                page.locator('.switch button', has_text='All').click()
                (repo / 'state/status.json').write_text(st_saved)
                # The Manual tab was called Mine: old links redirect.
                meta = page.locator('.meta a').all_inner_texts()
                check(page, meta[:3] == ['Agents', 'Tasks', 'Manual'], f'header tabs Agents, Tasks and Manual {meta}', failures)
                page.goto(base + '#/mine/write')
                page.wait_for_url('**#/manual/write')
                page.wait_for_selector('.tabs a.on[href="#/manual/write"]')
                check(page, page.locator('.meta a.on').inner_text() == 'Manual', 'an old #/mine/write link opens Manual > Write', failures)
                # Manual: drop a paper under High, pick its Zotero collection, set a deadline, tick it done.
                import datetime as _dt
                page.goto(base + '#/manual/read')
                page.wait_for_selector('.mgroup.prio-high .dropzone')
                check(page, page.locator('.mgroup').count() == 3, 'Read: High / Medium / Low groups', failures)
                (tmp_l / 'A_paper_to_read.png').write_bytes(PNG)
                page.locator('.mgroup.prio-high input[type=file]').set_input_files(str(tmp_l / 'A_paper_to_read.png'))
                form = page.locator('.mgroup > .newentry')
                form.locator('.colsel').wait_for()
                check(page, form.locator(':scope > label > input[type=text]').count() == 0 and form.locator('.autotitle').count() == 1,
                      'Read: no title box for a paper (the loop titles it from its record)', failures)
                form.locator('input[type=search]').fill('opinf')
                check(page, form.locator('.colsel option:not([hidden])').count() == 1, 'collection filter', failures)
                # a new collection from the form: requested, then selected once the loop has made it
                nc = form.locator('details.newcol')
                form.locator('.colsel').select_option('BBBB2222')
                nc.locator('summary').click()
                check(page, nc.locator('select').input_value() == 'BBBB2222', '"Inside" defaults to the chosen collection', failures)
                nc.locator('input[type=text]').fill('Beat maps')
                nc.locator('select').select_option('AAAA1111')
                nc.locator('button.primary').click()
                nc.locator('.status >> text=/will be made in Zotero within about a minute/').wait_for()
                reqs = [json.loads(f.read_text()) for f in (repo / 'zotero_requests').glob('*.json')]
                check(page, reqs and reqs[0] == {'name': 'Beat maps', 'parent_key': 'AAAA1111', 'parent_name': 'ROM'},
                      f'new collection requested {reqs}', failures)
                cols = json.loads((repo / 'state/zotero_collections.json').read_text())
                cols['collections'].append({'key': 'NEWC0001', 'id': None, 'name': 'ROM / Beat maps', 'pending': True})
                (repo / 'state/zotero_collections.json').write_text(json.dumps(cols))
                nc.locator('.status >> text=/^Made "ROM \\/ Beat maps" in Zotero/').wait_for(timeout=15000)
                check(page, form.locator('.colsel').input_value() == 'NEWC0001', 'new collection selected', failures)
                form.locator('.colsel').select_option('BBBB2222')
                form.locator(':scope > .row button.primary').click()
                page.wait_for_selector('.mrow >> text=A paper to read')
                ents = [json.loads(f.read_text()) for f in (repo / 'personal').glob('read-*/entry.json')]
                check(page, ents and ents[0]['priority'] == 'high' and ents[0]['zotero']['collection_id'] == 2
                      and ents[0]['title'] == 'A paper to read'
                      and ents[0]['files'] == ['A_paper_to_read.png'] and (repo / 'personal' / ents[0]['id'] / 'A_paper_to_read.png').exists(),
                      f'Read entry written with its file and collection {ents[:1]}', failures)
                check(page, 'to Zotero: ROM / OpInf' in page.locator('.mrow').first.inner_text(), 'Zotero badge', failures)
                soon = (_dt.date.today() + _dt.timedelta(days=2)).isoformat()
                page.locator('.mrow .due').first.click()
                page.locator('.mrow .datein').fill(soon)
                page.wait_for_selector('.mrow .due.soon')
                check(page, json.loads((repo / 'personal' / ents[0]['id'] / 'entry.json').read_text())['deadline'] == soon,
                      'deadline saved', failures)
                # a paper's Notes save as you type; its Summary shows what paper_summary attached
                row = page.locator('.mrow', has_text='A paper to read')
                row.locator('details.pextra', has_text='Notes').locator('summary').click()
                row.locator('textarea.pnotes').fill('uses a return map\nerror grows like k eta')
                page.wait_for_selector('.mrow .status >> text=/^Saved;/')
                check(page, (repo / 'personal' / ents[0]['id'] / 'notes.md').read_text() == 'uses a return map\nerror grows like k eta',
                      'paper notes saved', failures)
                (tmp_l / 'sum.json').write_text(json.dumps({'blocks': [{'type': 'callout', 'tone': 'note', 'md': 'It builds a beat map.'}]}))
                loop(loop_bin, repo, 'summary', ents[0]['id'], '--spec', str(tmp_l / 'sum.json'))
                page.goto(base + '#/manual/write')
                page.goto(base + '#/manual/read')
                page.wait_for_selector('.mrow details.pextra >> text=Summary')
                row = page.locator('.mrow', has_text='A paper to read')
                row.locator('details.pextra', has_text='Summary').locator('summary').click()
                page.wait_for_selector('.mrow .pextra aside.callout')
                check(page, 'It builds a beat map.' in row.inner_text(), 'paper summary shown', failures)
                page.goto(base + '#/manual/write')
                page.wait_for_selector('.newentry input[type=url]')
                page.locator('.mine > .newentry input[type=text]').fill('Paper 1 draft')
                page.locator('.mine > .newentry input[type=url]').fill('https://www.overleaf.com/project/abc')
                page.locator('.mine > .newentry button.primary').click()
                page.wait_for_selector('.mrow a[href="https://www.overleaf.com/project/abc"]')
                check(page, True, 'Write: Overleaf link added', failures)
                page.goto(base + '#/manual/student')
                page.wait_for_selector('.switch button >> text=Ben')
                page.locator('.switch button', has_text='Ben').click()
                page.wait_for_selector('.switch button.on >> text=Ben')
                page.wait_for_function("document.querySelectorAll('.mgroup').length === 1")
                page.locator('.mgroup details.addlink summary').click()
                page.locator('.mgroup details.addlink input[type=url]').fill('https://www.overleaf.com/project/thesis')
                page.locator('.mgroup details.addlink button.primary').click()
                page.wait_for_selector('.mrow a[href="https://www.overleaf.com/project/thesis"]')
                lk = [json.loads(f.read_text()) for f in (repo / 'personal').glob('student-*/entry.json')]
                check(page, lk and lk[0]['student'] == 'Ben' and lk[0]['link'].endswith('/thesis'), 'Students: a link for Ben', failures)
                page.locator('.mgroup input[type=file]').set_input_files(str(tmp_l / 'fig.png'))
                # Finbar leaves the app and comes back later: the file he dropped is still there to save
                page.evaluate('''() => { const now = Date.now; Date.now = () => now() + 60_000;
                    document.dispatchEvent(new Event('visibilitychange')); Date.now = now; }''')
                page.wait_for_timeout(1500)
                check(page, page.locator('.mgroup > .newentry').count() == 1, 'Students: a dropped file survives coming back to the app', failures)
                page.locator('.mgroup > .newentry button.ghost').first.click()
                # the page redraws while the file picker is open: the picked file goes to the card now on the page
                page.evaluate("window.oldPick = document.querySelector('.mgroup input[type=file]')")
                page.evaluate('() => window.LoopApp.route({ quiet: true })')
                page.evaluate('''() => { const d = new DataTransfer(); d.items.add(new File(['x'], 'fig.png', { type: 'image/png' }));
                    window.oldPick.files = d.files; window.oldPick.dispatchEvent(new Event('change')); }''')
                check(page, page.locator('.mgroup > .newentry').count() == 1, 'Students: a file picked while the page redraws is kept', failures)
                page.locator('.mgroup > .newentry button.primary').click(timeout=5000)
                page.locator('.mrow').nth(1).wait_for()
                st = [json.loads(f.read_text()) for f in sorted((repo / 'personal').glob('student-*/entry.json'))]
                st = [x for x in st if x.get('files')]
                check(page, st and st[0]['student'] == 'Ben', 'Students: file filed under Ben', failures)
                page.locator('.mrow', has_text='fig').locator('input[type=checkbox]').check()
                page.wait_for_selector('details.history >> text=Done (1)')
                check(page, json.loads((repo / 'personal' / st[0]['id'] / 'entry.json').read_text())['done'], 'ticked done', failures)
                page.locator('details.addstudent summary').click()
                page.locator('details.addstudent input[type=text]').fill('ben')
                page.locator('details.addstudent button.primary').click()
                page.wait_for_selector('details.addstudent .status >> text=already listed')
                if shots:
                    page.screenshot(path=f'{shots}/{label}-add-student.png', full_page=True)
                page.locator('details.addstudent input[type=text]').fill('  Dee ')
                page.locator('details.addstudent button.primary').click()
                page.wait_for_selector('.switch button.on >> text=Dee')
                ppl = json.loads((repo / 'state/people.json').read_text())['students']
                check(page, ppl == ['Ana', 'Ben', 'Cal', 'Dee'], f'Students: Dee added and selected ({ppl})', failures)
                check(page, narrow(), 'Manual: no sideways scroll', failures)
                if shots:
                    page.goto(base + '#/manual/read')
                    page.wait_for_selector('.mrow')
                    page.screenshot(path=f'{shots}/{label}-mine.png', full_page=True)

                # Read: ticking done without a note asks for one; with a note it ticks and dates the tick.
                rj = lambda i: json.loads((repo / 'personal' / i / 'entry.json').read_text())
                def seed(eid, **kw):
                    (repo / 'personal' / eid).mkdir(parents=True, exist_ok=True)
                    e = {'id': eid, 'kind': 'read', 'priority': 'low', 'deadline': None, 'done': False,
                         'created': '2026-01-01T00:00:00Z', 'files': [], **kw}
                    (repo / 'personal' / eid / 'entry.json').write_text(json.dumps(e))
                seed('read-nonote', title='Unnoted paper', zotero={'name': 'ROM / OpInf'})
                # A saved paper: its key title as the heading, "journal · full title" below it in smaller text.
                seed('read-key', title='Smith2026Hopfit', title_from='record', key_title='Smith2026Hopfit', journal='J Clin Monit Comput',
                     full_title='HOPFIT: A neuro-cardiovascular monitoring framework')
                seed('read-typed', title='My own title', key_title='Smith2025Atlas', journal='Physiol Rep', full_title='An atlas')
                seed('read-norec', title='2011.03959v1', files=['2011.03959v1.pdf'], title_warning='no bibliographic record: title from file name')
                page.goto(base + '#/manual/read')
                page.reload()
                krow = page.locator('.mrow', has_text='Smith2026Hopfit')
                krow.wait_for()
                sub = krow.locator('.msub')
                small = page.evaluate("(r) => [parseFloat(getComputedStyle(r.querySelector('.mtitle')).fontSize), parseFloat(getComputedStyle(r.querySelector('.msub')).fontSize)]",
                                      krow.element_handle())
                check(page, krow.locator('.mtitle').inner_text() == 'Smith2026Hopfit'
                      and sub.inner_text() == 'J Clin Monit Comput · HOPFIT: A neuro-cardiovascular monitoring framework' and small[1] < small[0],
                      f'Read: key title as the heading, "journal · full title" below in smaller text {small}', failures)
                trow = page.locator('.mrow', has_text='My own title')
                check(page, trow.locator('.mtitle').inner_text() == 'My own title' and trow.locator('.msub').inner_text() == 'Physiol Rep · An atlas',
                      'Read: a typed title stays the heading', failures)
                check(page, page.locator('.mrow', has_text='Unnoted paper').locator('.msub').count() == 0, 'Read: no subtitle without a record', failures)
                wrow = page.locator('.mrow', has_text='2011.03959v1')
                check(page, wrow.locator('.mwarn').inner_text() == '⚠ no bibliographic record: title from file name'
                      and page.locator('.mrow', has_text='Smith2026Hopfit').locator('.mwarn').count() == 0,
                      'Read: a paper with no bibliographic record shows the warning', failures)
                if shots:
                    krow.screenshot(path=f'{shots}/{label}-read-key-title.png')

                # Add to paper lib: a paper saved to Zotero (item key known) gets a picker of the _work paper libraries,
                # its current ones ticked; saving writes one zotero_requests file; the loop's result updates the chips.
                cols_f = repo / 'state/zotero_collections.json'
                cols_f.write_text(json.dumps({'collections': json.loads(cols_f.read_text())['collections'] + [
                    {'key': 'WORK0000', 'id': None, 'name': '_work'}, {'key': 'WPAP0000', 'id': None, 'name': '_work / papers'},
                    {'key': 'WORKA000', 'id': None, 'name': '_work / papers / paper_a'},
                    {'key': 'WORKJ000', 'id': None, 'name': '_work / my_papers / journal'},
                    {'key': 'GRANT000', 'id': None, 'name': '_work / grants / amrf'}]}))
                seed('read-lib', title='Lib paper', zotero={'collection': 'BBBB2222', 'name': 'ROM / OpInf'})
                (repo / 'personal/read-lib/zotero.json').write_text(json.dumps({'status': 'saved', 'key': 'ITEM0001', 'work': ['WORKA000']}))
                seed('read-desk', title='Desktop paper', zotero={'collection': 'BBBB2222', 'name': 'ROM / OpInf'})
                (repo / 'personal/read-desk/zotero.json').write_text(json.dumps({'status': 'saved', 'via': 'desktop'}))
                page.reload()
                lrow = page.locator('.mrow', has_text='Lib paper')
                lrow.locator('.plibbtn').wait_for()
                check(page, lrow.locator('.badge.plib').all_inner_texts() == ['papers/paper_a'], 'Paper lib: chip for the library it is in', failures)
                check(page, page.locator('.mrow', has_text='Desktop paper').locator('.plibbtn').count() == 0,
                      'Paper lib: no button without a Zotero item key', failures)
                lrow.locator('.plibbtn').click()
                opts = lrow.locator('.plibopt')
                check(page, opts.all_inner_texts() == ['my_papers / journal', 'papers / paper_a']
                      and [o.locator('input').is_checked() for o in opts.all()] == [False, True],
                      f'Paper lib: picker lists papers and my_papers libraries, current one ticked {opts.all_inner_texts()}', failures)
                opts.nth(0).locator('input').check()
                opts.nth(1).locator('input').uncheck()
                lrow.locator('.plibpick input[type=text]').fill('Paper Three!')
                lrow.locator('.plibpick button', has_text='New paper lib').click()
                lrow.locator('.plibopt.new', has_text='papers / paper_three (new)').wait_for()
                check(page, narrow(), 'Paper lib: picker has no sideways scroll', failures)
                if shots:
                    lrow.screenshot(path=f'{shots}/{label}-paper-lib-picker.png')
                lrow.locator('.plibpick button.primary').click()
                lrow.locator('.plibpick .status', has_text='within about a minute').wait_for()
                reqs = [(f, json.loads(f.read_text())) for f in (repo / 'zotero_requests').glob('*.json')] if (repo / 'zotero_requests').exists() else []
                reqs = [(f, r) for f, r in reqs if r.get('kind') == 'work']
                check(page, [r for _, r in reqs] == [{'kind': 'work', 'entry': 'read-lib', 'add': ['WORKJ000'], 'remove': ['WORKA000'], 'new': ['paper_three']}],
                      f'Paper lib: one request: add, remove, new (lower_snake_case) {[r for _, r in reqs]}', failures)
                if reqs:
                    reqs[0][0].with_suffix('.result.json').write_text(json.dumps({'status': 'done', 'entry': 'read-lib', 'work': ['WORKJ000', 'NEWC0001']}))
                    (repo / 'personal/read-lib/zotero.json').write_text(json.dumps({'status': 'saved', 'key': 'ITEM0001', 'work': ['WORKJ000', 'NEWC0001']}))
                    cols_f.write_text(json.dumps({'collections': json.loads(cols_f.read_text())['collections'] + [
                        {'key': 'NEWC0001', 'id': None, 'name': '_work / papers / paper_three', 'pending': True}]}))
                    page.locator('.mrow', has_text='Lib paper').locator('.badge.plib', has_text='paper_three').wait_for(timeout=15000)
                    chips = page.locator('.mrow', has_text='Lib paper').locator('.badge.plib').all_inner_texts()
                    check(page, chips == ['my_papers/journal', 'papers/paper_three'], f'Paper lib: chips follow the loop result {chips}', failures)
                row = page.locator('.mrow', has_text='Unnoted paper')
                row.locator('.mcheck input').click()       # the app un-ticks it and asks for a note
                row.locator('.status.ask-note').wait_for()
                check(page, not rj('read-nonote')['done'] and not row.locator('.mcheck input').is_checked()
                      and row.locator('details.pextra', has_text='Notes').get_attribute('open') is not None,
                      'Read: ticking without a note opens Notes and does not tick', failures)
                row.locator('textarea.pnotes').fill('a note')
                page.wait_for_selector('.mrow .status >> text=/^Saved;/')
                row.locator('.mcheck input').check()
                page.wait_for_selector('details.history .mrow >> text=Unnoted paper', state='attached')
                check(page, rj('read-nonote')['done'] and rj('read-nonote').get('done_at'), 'Read: ticked with a note, done_at set', failures)

                # Write: draft v1 -> v2, submitted, DOI (normalised), citations shown, published moves it to Done.
                wid = [json.loads(f.read_text()) for f in (repo / 'personal').glob('write-*/entry.json')][0]['id']
                page.goto(base + '#/manual/write')
                row = page.locator('.mrow', has_text='Paper 1 draft')
                check(page, row.locator('.mcheck').count() == 0, 'Write: no single done tick', failures)
                row.locator('.wstate', has_text='Draft').locator('input').check()
                page.wait_for_selector('.mrow .wver >> text=v1')
                page.locator('.mrow', has_text='Paper 1 draft').locator('.wup').click()
                page.wait_for_selector('.mrow .wver >> text=v2')
                page.locator('.mrow', has_text='Paper 1 draft').locator('.wstate', has_text='Submitted').locator('input').check()
                page.locator('.mrow', has_text='Paper 1 draft').locator('.wstate', has_text='Submitted').locator('input:checked').wait_for()
                # The DOI goes in once nothing is in flight: a redraw landing while it is typed would swap the box. The
                # reload also reads citations.json, written here as the loop would (in real use the next poll shows it).
                for _ in range(50):
                    if rj(wid).get('submitted'):
                        break
                    page.wait_for_timeout(100)
                doi = '10.1016/j.cmpb.2026.109528'
                (repo / 'state' / 'citations.json').write_text(json.dumps({'dois': {doi: {'count': 12, 'status': 'ok'}}}))
                page.reload()
                d = page.locator('.mrow', has_text='Paper 1 draft').locator('.wdoi')
                d.fill('https://doi.org/' + doi)
                d.dispatch_event('change')
                page.wait_for_selector('.mrow .badge >> text=12 citations')
                w = rj(wid)
                check(page, w['draft'] == 2 and w['submitted'] and w.get('submitted_at') and w['doi'] == doi and not w['done'],
                      f'Write: draft v2, submitted, DOI saved {w}', failures)
                page.locator('.mrow', has_text='Paper 1 draft').locator('.wstate', has_text='Published').locator('input').check()
                page.wait_for_selector('details.history >> text=Done (1)')
                w = rj(wid)
                check(page, w['published'] and w.get('published_at') and w['done'] and w.get('done_at'), 'Write: published is done', failures)

                # Delete (requests 6, 7): a confirm step (Cancel goes back), then delete_requests/<id>.json; the entry leaves
                # the lists at once and shows under Deleting (with the loop's reason while it waits) until the loop removes it.
                page.goto(base + '#/manual/read')
                drow = page.locator('.mrow', has_text='Desktop paper')
                drow.locator('.mdelbtn').click()
                ask = drow.locator('.mdelask')
                check(page, "Zotero's trash" in ask.inner_text() and not (repo / 'delete_requests/read-desk.json').exists(),
                      f'Delete: a paper in Zotero asks first, naming the trash: {ask.inner_text()!r}', failures)
                if shots:
                    drow.screenshot(path=f'{shots}/{label}-delete-confirm.png')
                ask.locator('button', has_text='Cancel').click()
                check(page, drow.locator('.mdelbtn').count() == 1 and drow.locator('.mdelask').count() == 0, 'Delete: Cancel goes back', failures)
                drow.locator('.mdelbtn').click()
                drow.locator('.mdelyes').click()
                page.locator('.mdeleting .mrow', has_text='Desktop paper').wait_for()
                req = json.loads((repo / 'delete_requests/read-desk.json').read_text())
                check(page, req['entry'] == 'read-desk' and req['kind'] == 'read'
                      and page.locator('.mgroup .mrow', has_text='Desktop paper').count() == 0,
                      f'Delete: request written, the paper leaves the list {req}', failures)
                (repo / 'delete_requests/read-desk.waiting').write_text(json.dumps({'status': 'waiting', 'why': 'Zotero unreachable'}))
                page.reload()
                page.locator('.mdeleting .status', has_text='Waiting: Zotero unreachable').wait_for()
                if shots:
                    page.locator('.mdeleting').screenshot(path=f'{shots}/{label}-deleting.png')
                shutil.rmtree(repo / 'personal/read-desk')                 # what `loop delete` does
                shutil.rmtree(repo / 'delete_requests')
                page.reload()
                page.locator('.mrow', has_text='Lib paper').wait_for()
                check(page, page.locator('.mdeleting').count() == 0 and page.locator('.mrow', has_text='Desktop paper').count() == 0,
                      'Delete: gone once the loop removed it', failures)
                seed('write-old', kind='write', title='Old essay', submitted=True)
                page.goto(base + '#/manual/write')
                orow = page.locator('.mrow', has_text='Old essay')
                orow.locator('.mdelbtn').click()
                check(page, 'animal leaves the tree' in orow.locator('.mdelask').inner_text(), 'Delete: a submitted Write entry says its animal leaves', failures)
                orow.locator('.mdelyes').click()
                page.locator('.mdeleting .mrow', has_text='Old essay').wait_for()
                check(page, json.loads((repo / 'delete_requests/write-old.json').read_text())['kind'] == 'write',
                      'Delete: a Write entry is deleted the same way', failures)
                shutil.rmtree(repo / 'personal/write-old')
                shutil.rmtree(repo / 'delete_requests')

                # A young tree (one paper so far, Q-0036): a few centimetres tall beside the fruit pile. The default view shows
                # a marker with its height over the trunk's foot; tapping it zooms onto the tree, its wood seen up close.
                page.goto(base + '#/tree')
                page.reload()
                page.wait_for_selector('.gview .sprout text')
                mk = page.locator('.gview .sprout text').text_content()
                check(page, re.fullmatch(r'tree: \d+ cm ↓', mk) is not None and 'cm' in page.locator('.ghead').inner_text(),
                      f'Young tree: a marker with its height in cm {mk!r}', failures)
                if shots:
                    page.screenshot(path=f'{shots}/{label}-young-tree.png')
                # Zoomed onto the whole tree: the tree's drawing (wood, height scale, animal) inside the view and filling it
                # across or up, as far as it can be zoomed without cutting part of it off. Measured as a share of the view, since
                # a phone's narrow view fits the drawing's width and a computer's its height. The frame's margins leave it ~80% of the
                # view; before the tap it fills ~2%.
                fill = """() => { const v = document.querySelector('.gview').getBoundingClientRect();
                    const t = document.querySelector('.gview .tree').getBoundingClientRect();
                    const r = [...document.querySelectorAll('.gview .tree .hits [data-k="seg"]')].map((n) => n.getBoundingClientRect());
                    return { across: (t.right - t.left) / v.width, up: (t.bottom - t.top) / v.height, wood: r.length > 0,
                      inside: [t, ...r].every((b) => b.left >= v.left - 1 && b.right <= v.right + 1 && b.top >= v.top - 1 && b.bottom <= v.bottom + 1) }; }"""
                before = page.evaluate(fill)
                page.locator('.gview .hits [data-k="sprout"]').dispatch_event('click')
                vy = [float(x) for x in page.locator('.gview svg').first.get_attribute('viewBox').split()]
                wood = page.evaluate(fill)
                check(page, not page.locator('.gview .sprout text').is_visible(), 'Young tree: zoomed in, the marker is hidden', failures)
                check(page, max(before['across'], before['up']) < 0.2 and vy[2] < 12 and wood['wood'] and wood['inside']
                      and max(wood['across'], wood['up']) >= 0.6,
                      f'Young tree: tapping the marker zooms onto the whole tree {vy} {before} {wood}', failures)
                if shots:
                    page.screenshot(path=f'{shots}/{label}-young-tree-zoom.png')
                page.locator('.gzoom button', has_text='Reset').click()
                page.goto(base + '#/list')
                # Tree: papers read on past days in two collections, one met deadline (a leaf), the animal.
                import datetime as _dt2
                for k, (name, days) in enumerate([('ROM / OpInf', 3), ('ROM / OpInf', 2), ('ROM / Beat maps', 2),
                                                  ('Physiology', 1), ('ROM', 1), (None, 0)]):
                    at = (_dt2.datetime.now() - _dt2.timedelta(days=days)).replace(hour=10).astimezone().isoformat()
                    dl = (_dt2.date.today() - _dt2.timedelta(days=days - 1)).isoformat() if k == 0 else None
                    seed(f'read-tree{k}', title=f'Tree paper {k}', done=True, done_at=at, deadline=dl,
                         **({'zotero': {'name': name}} if name else {}))
                # Deadline birds: one open (a gull flying in), one passed ten days ago and not done (a crow on the tree).
                seed('bird-soon', kind='other', title='Grant report', deadline=(_dt2.date.today() + _dt2.timedelta(days=5)).isoformat())
                seed('bird-late', kind='other', title='Referee report', deadline=(_dt2.date.today() - _dt2.timedelta(days=10)).isoformat())
                page.goto(base + '#/tree')
                # The tree draws from the cached repo tree first, then redraws once the background reload sees the
                # papers seeded above: wait for a seeded paper's segment, so the tap lands on the final drawing.
                page.wait_for_selector('.gview svg .hits [data-k="seg"][data-i="read-tree2"]', state='attached')
                check(page, page.locator('.meta a.on').inner_text() == 'Tree', 'Tree tab in the header', failures)
                head = page.locator('.ghead').inner_text()
                check(page, 'seedling' in head and 'papers' in head and 'days in a row' in head, f'Tree: stage, streak and counts {head!r}', failures)
                page.locator('.hits [data-k="seg"][data-i="read-tree2"]:not([data-b="trunk"])').first.dispatch_event('click')
                info = page.locator('.ginfo').inner_text()
                check(page, 'Tree paper 2' in info and 'ROM / Beat maps' in info and '1.2x' in info,
                      f'Tree: tapping a branch segment shows its paper and collection {info!r}', failures)
                check(page, page.locator('.hits .on').count() >= 1 and page.locator('.hits .on[data-b="trunk"]').count() == 0,
                      'Tree: the tapped paper lights up on its branches', failures)
                # The trunk (a paper's rise, or the paper in no collection) shows the topics read, not one paper.
                page.locator('.hits [data-k="seg"][data-i="read-tree2"][data-b="trunk"]').first.dispatch_event('click')
                info = page.locator('.ginfo').inner_text()
                topics = page.locator('.ginfo .gtopics li').all_inner_texts()
                check(page, 'what you have read' in info and 'Tree paper' not in info and len(topics) == 3
                      and topics[0].startswith('ROM 5 (71%)') and 'OpInf 3 · Beat maps 1' in topics[0]
                      and topics[1].startswith('Physiology 1') and topics[2].startswith('No collection 1'),
                      f'Tree: tapping the trunk shows the topics read {topics!r}', failures)
                check(page, page.locator('.hits .on').count() == page.locator('.hits [data-b="trunk"]').count(),
                      'Tree: the whole trunk lights up', failures)
                if shots:
                    page.locator('.ginfo').screenshot(path=f'{shots}/{label}-trunk-topics.png')
                page.locator(f'.hits [data-k="creature"][data-i="{wid}"]').dispatch_event('click')
                info = page.locator('.ginfo').inner_text()
                check(page, 'Paper 1 draft' in info and '12 citations' in info, f'Tree: tapping the animal shows its paper {info!r}', failures)
                log = page.locator('.glog').inner_text()
                check(page, 'Tree paper 0' in log and 'a leaf' in log and 'arrived' in log, 'Tree: growth log', failures)
                birds = page.evaluate("""() => ({
                  gull: !!document.querySelector('.gview .birds .bird[data-i="bird-soon"] line[stroke-dasharray]'),
                  above: (() => { const l = document.querySelector('.gview .birds .bird[data-i="bird-soon"] line');
                    return !!l && +l.getAttribute('y1') < +l.getAttribute('y2'); })(),
                  crowFlies: !!document.querySelector('.gview .birds .bird[data-i="bird-late"]'),
                  crow: !!document.querySelector('.gview .tree .hits [data-k="bird"][data-i="bird-late"]'),
                  legend: [...document.querySelectorAll('.hlegend span')].some((x) => x.textContent.startsWith('Birds')) })""")
                check(page, birds == {'gull': True, 'above': True, 'crowFlies': False, 'crow': True, 'legend': True},
                      f'Birds: an open deadline flies down to its crown node along a dashed line, a passed one perches on the tree {birds}', failures)
                page.locator('.gview .hits [data-k="bird"][data-i="bird-soon"]').dispatch_event('click')
                info = page.locator('.ginfo').inner_text()
                check(page, 'Grant report' in info and 'in 5 d' in info and 'flying in' in info, f'Birds: tapping a bird shows its deadline {info!r}', failures)
                page.locator('.gview .tree .hits [data-k="bird"][data-i="bird-late"]').dispatch_event('click')
                info = page.locator('.ginfo').inner_text()
                check(page, 'Referee report' in info and '10 d overdue' in info and 'crow' in info, f'Birds: tapping the crow shows the passed deadline {info!r}', failures)
                if shots:
                    page.screenshot(path=f'{shots}/{label}-birds.png')
                # Real pointers on the young tree in the default view (Finbar's 1.9 m tree is ~4 px a paper on a phone): a tap (phone)
                # or a hover (computer) on each paper's own spot on a branch selects it, on the trunk selects the trunk, and a
                # point a finger's width off the tree still picks the tree, not the farm or nothing.
                page.locator('.gzoom button', has_text='Reset').click()
                segw = lambda: page.evaluate("""() => Math.max(...[...document.querySelectorAll('.gview .tree .hits [data-k="seg"]')]
                    .map((n) => n.getBoundingClientRect().width))""")
                page.evaluate("document.querySelectorAll('.gview .tree .hits [data-k=creature], .gview .tree .hits [data-k=bird]').forEach((n) => n.remove())")  # they cover this tree
                page.evaluate('window.scrollTo(0, 0)')   # an element screenshot may have scrolled the view under the header
                v = page.locator('.gview').bounding_box()
                if label == 'computer':
                    page.mouse.click(v['x'] + 3, v['y'] + 3)                                 # open ground: unpin
                segs = page.evaluate("""() => [...document.querySelectorAll('.gview .tree .hits [data-k="seg"]')].map((n) => {
                    const b = n.getBoundingClientRect(), x = (b.left + b.right) / 2, y = (b.top + b.bottom) / 2;
                    const t = document.elementFromPoint(x, y); const h = t && t.closest('[data-k]');
                    return { i: n.dataset.i, b: n.dataset.b, x, y, own: !!h && h.dataset.i === n.dataset.i, l: b.left, r: b.right, top: b.top, bottom: b.bottom }; })""")
                def point(x, y, tap=label == 'phone'):
                    if tap:
                        page.touchscreen.tap(x, y) if label == 'phone' else page.mouse.click(x, y)
                    else:
                        page.mouse.move(x, y)
                    on = page.evaluate("[...document.querySelectorAll('.gview .hits .on')].map((n) => n.dataset.k + ':' + (n.dataset.b === 'trunk' ? 'trunk' : n.dataset.i))")
                    return on[0] if on else None
                spots = {(s['i'], s['b']): s for s in segs if s['own']}
                got = {(i, b) for (i, b), s in spots.items() if point(s['x'], s['y']) in ((f'seg:{i}',) if b != 'trunk' else ('seg:trunk', 'branch:trunk'))}
                off = 12 if label == 'phone' else 7
                edge = max(segs, key=lambda s: s['r'])
                near = point(edge['r'] + off, (edge['top'] + edge['bottom']) / 2, tap=True)   # a click: hover never clears
                check(page, len(spots) >= 2 and got == set(spots) and near and near.split(':')[0] in ('seg', 'branch'),
                      f'Tree: each paper ({segw():.0f} px wide) is picked by a real {"tap" if label == "phone" else "hover"},'
                      f' and the tree {off} px off it {len(spots)} {sorted(set(spots) - got)} {near}', failures)
                page.locator('.gzoom button', has_text='Reset').click()                          # redraws, the animal back
                cr = page.locator(f'.gcreature[data-i="{wid}"]')
                cr.locator('input').fill('Hopper')
                cr.locator('select').select_option('owl')
                cr.locator('button.primary').click()
                page.wait_for_selector('.gview svg text >> text=Hopper')
                td = json.loads((repo / 'personal' / 'tree.json').read_text())
                check(page, td['creatures'][wid] == {'name': 'Hopper', 'animal': 'owl'} and td['seed'],
                      f'Tree: animal named, personal/tree.json written {td}', failures)
                page.locator('.gtools .wstate input').check()
                page.wait_for_selector('.gview svg text >> text=Beat maps')
                check(page, True, 'Tree: branch names shown', failures)
                page.locator('.gtools .wstate input').uncheck()
                page.wait_for_selector('.gview svg .hits')
                vb = lambda: page.evaluate("(() => { const b = document.querySelector('.gview svg').viewBox.baseVal; return [b.x, b.y, b.width, b.height]; })()")
                v0 = vb()
                page.locator('.gzoom button', has_text='+').click()
                check(page, vb()[2] < v0[2] * 0.75, f'Tree: zoom in {v0} -> {vb()}', failures)
                page.locator('.gzoom button', has_text='Reset').click()
                check(page, all(abs(a - b) < 0.05 for a, b in zip(vb(), v0)), f'Tree: Reset goes back to the first view {v0} {vb()}', failures)
                check(page, narrow(), 'Tree: no sideways scroll', failures)
                if shots:
                    page.locator('.gzoom button', has_text='Whole tree').click()
                    page.screenshot(path=f'{shots}/{label}-tree.png', full_page=True)
                    page.locator('.gzoom button', has_text='Reset').click()
                page.goto(base + '#/list')
                page.wait_for_selector('.card')
                if label == 'computer':
                    page.wait_for_selector('#gside .gmini svg')
                    check(page, 'seedling' in page.locator('#gside').inner_text(), 'wide screen: the tree in the side panel', failures)
                    if shots:
                        page.screenshot(path=f'{shots}/{label}-side.png')
                else:
                    check(page, not page.locator('#gside').is_visible(), 'phone: no side panel', failures)
                check(page, narrow(), 'board with the side panel: no sideways scroll', failures)

                # Status: usage, each agent with what it does, its entries, and a message box.
                page.goto(base + '#/status')
                page.wait_for_selector('.status-card .ulimit')
                check(page, 'A paper to read' in page.locator('.deadlines').inner_text()
                      and page.locator('.deadlines .dline.soon').count() == 1, 'Status warns of the upcoming deadline', failures)
                check(page, page.locator('.ulimit').count() == 3 and page.locator('.ufill.hi').count() == 1,
                      'usage bars (one near its limit)', failures)
                agent = page.locator('.agent', has_text='HIGH-session-a')
                check(page, 'Blocked' in page.locator('.status-card', has=agent).locator('h3').inner_text(),
                      'blocked agent under Blocked', failures)
                check(page, agent.locator('.alinks a', has_text='Q-0001').count() >= 1, 'blocked agent links its question', failures)
                check(page, 'drafting the run plan' in agent.inner_text(), 'what the agent is doing', failures)
                agent.locator('details.arecent summary').click()
                check(page, agent.locator('details.arecent a', has_text='Q-0001').count() == 1, "the agent's entries", failures)
                agent.locator('details.amsg summary').click()
                agent.locator('details.amsg textarea').fill('Do test 15 first.')
                agent.locator('details.amsg button.primary').click()
                page.wait_for_selector('details.amsg .status >> text=Sent')
                msgs = [json.loads(f.read_text()) for f in (repo / 'messages/aaaa0001').glob('*.json')]
                check(page, msgs and msgs[0]['text'] == 'Do test 15 first.' and msgs[0]['to'] == 'HIGH-session-a',
                      'message to the agent written', failures)
                check(page, narrow(), 'status: no sideways scroll', failures)
                if shots:
                    page.screenshot(path=f'{shots}/{label}-status.png', full_page=True)
                # Permission prompts: a `permission` item gets a badge and one-tap Approve/Deny; Status lists every decision.
                pid = loop(loop_bin, repo, 'post', 'question', '--from', 'HIGH-session-a', '--blocking',
                           'HIGH-session-a asks to run **Bash**. Flagged because: push to main/master.',
                           '--option', 'Approve', '--option', 'Deny')
                ip = repo / f'items/{pid}/item.json'
                it = json.loads(ip.read_text())
                it['title'] = 'Permission: Bash for HIGH-session-a: git push origin main'
                it['tags'] = ['permission']
                it['permission'] = {'request': 'r1', 'tool': 'Bash', 'target': 'git push origin main', 'cwd': '/w', 'reason': 'push to main/master'}
                it['questions'][0]['blocks'] = [{'type': 'text', 'md': '```\ngit push origin main\n```'}]
                ip.write_text(json.dumps(it))
                idx = json.loads((repo / 'index.json').read_text())
                for r in idx['items']:
                    if r['id'] == pid:
                        r['tags'], r['title'] = ['permission'], it['title']
                (repo / 'index.json').write_text(json.dumps(idx))
                (repo / 'state/permissions.json').write_text(json.dumps({'entries': [
                    {'id': 'r1', 'at': '2026-11-24T01:00:00Z', 'session': 'HIGH-session-a', 'tool': 'Bash', 'target': 'git push origin main',
                     'cwd': '/w', 'decision': 'asked', 'reason': 'push to main/master', 'by': 'rule'},
                    {'id': 'r0', 'at': '2026-11-24T00:59:00Z', 'session': 'LOW-x', 'tool': 'Read', 'target': '/w/' + 'long/' * 80 + 'a.py',
                     'cwd': '/w', 'decision': 'allow', 'reason': 'reads files', 'by': 'rule'}]
                    + [{'id': f'o{k}', 'at': '2026-11-23T00:00:00Z', 'session': 'MED-y', 'tool': 'Read', 'target': f'/w/{k}.py',
                        'cwd': '/w', 'decision': 'allow', 'reason': 'reads files', 'by': 'rule'} for k in range(12)]}))
                page.goto(base + '#/list/question')
                page.reload()
                page.locator('.card', has_text=pid).wait_for()
                check(page, page.locator('.card', has_text=pid).locator('.badge.perm').count() == 1, 'Permission: badge on its card', failures)
                page.goto(base + f'#/item/{pid}')
                page.wait_for_selector('.permbar .perm-yes')
                check(page, 'git push origin main' in page.locator('.question pre').first.inner_text(), 'Permission: the exact command shown', failures)
                page.locator('.permbar .perm-yes').dispatch_event('click')
                page.wait_for_selector('.permbar .status >> text=Approved')
                ans = [json.loads(f.read_text()) for f in (repo / f'answers/{pid}').glob('*.json')]
                check(page, len(ans) == 1 and ans[0]['choice'] == 'Approve' and ans[0]['answers'][0]['choice'] == 'Approve',
                      f'Permission: one tap writes the Approve answer {ans}', failures)
                check(page, page.locator('.permbar .perm-no').is_disabled(), 'Permission: no second answer after sending', failures)
                check(page, narrow(), 'permission item: no sideways scroll', failures)
                if shots:
                    page.screenshot(path=f'{shots}/{label}-permission.png', full_page=True)
                page.goto(base + '#/status')
                page.reload()
                page.wait_for_selector('.perms .permrow')
                rows = page.locator('.perms > .permrow')
                check(page, rows.count() == 12 and page.locator('.perms details.pmore .permrow').count() == 2,
                      f'Status: the latest 12 permission decisions, older folded ({rows.count()})', failures)
                check(page, 'asked you' in rows.nth(0).inner_text() and 'git push origin main' in rows.nth(0).inner_text()
                      and 'auto-approved' in rows.nth(1).inner_text(), 'Status: permission decisions newest first, labelled', failures)
                check(page, narrow(), 'status with permissions: no sideways scroll', failures)
                if shots:
                    page.locator('.perms').screenshot(path=f'{shots}/{label}-permissions.png')
                # The Permission view (ledger: status rows carry `permission`; patched in for the installed loop): hook
                # prompts, usage-guard denials (Approve sends the session an urgent "approve") and other dialogs.
                stp = repo / 'state/status.json'
                st = json.loads(stp.read_text())
                for r in st['agents']:
                    if r['name'] == 'HIGH-session-a':
                        r['permission'] = {'kind': 'dialog'}          # covered by its permission item: listed once
                guard = {'kind': 'guard', 'tool': 'Bash', 'target': 'python run_calibration.py --seeds 5',
                         'why': "USAGE GUARD: weekly usage is at 96%. Running a command needs the user's approval until the weekly reset.",
                         'since': '2026-11-24T00:00:00Z'}
                st['agents'] += [
                    {'name': 'MED-guarded', 'job': 'bbbb0002', 'state': 'blocked', 'why': 'waiting for approval: Bash python run_calibration.py --seeds 5',
                     'running': True, 'items': [], 'recent': [], 'updated': '2026-11-24T00:00:00Z', 'permission': guard},
                    {'name': 'LOW-dialog', 'job': 'bbbb0003', 'state': 'blocked', 'why': 'permission prompt in the session',
                     'running': True, 'items': [], 'recent': [], 'updated': '2026-11-24T00:00:00Z', 'permission': {'kind': 'dialog'}}]
                stp.write_text(json.dumps(st))
                page.reload()
                page.locator('.agent', has_text='MED-guarded').locator('a.permlink').click()
                page.wait_for_selector('.permwait')
                check(page, page.locator('.meta a.on').get_attribute('data-meta') == 'work' and page.locator('.tabs a.on').get_attribute('href') == '#/permission'
                      and page.locator('.tabs a.on .nb').inner_text() == '3',
                      'Permission: a tab under Agents, with its count, reached from a blocked Status row', failures)
                check(page, page.locator(f'.permwait[data-item="{pid}"]').count() == 1
                      and page.locator('.permwait[data-agent="HIGH-session-a"]').count() == 0,
                      'Permission: a hook prompt is listed once, as its item', failures)
                g = page.locator('.permwait[data-agent="MED-guarded"]')
                check(page, 'python run_calibration.py --seeds 5' in g.inner_text() and 'weekly usage is at 96%' in g.inner_text()
                      and 'usage guard' in g.inner_text(), 'Permission: a guard denial shows the session, the call and why', failures)
                check(page, 'answer it in the session' in page.locator('.permwait[data-agent="LOW-dialog"]').inner_text(),
                      'Permission: another dialog says to answer it in the session', failures)
                check(page, narrow(), 'permission view: no sideways scroll', failures)
                if shots:
                    page.screenshot(path=f'{shots}/{label}-permission-view.png', full_page=True)
                g.locator('.perm-yes').click()
                g.locator('.status', has_text='Approved').wait_for()
                sent = [json.loads(f.read_text()) for f in (repo / 'messages/bbbb0002').glob('*.json')]
                check(page, len(sent) == 1 and sent[0]['text'] == 'approve' and sent[0]['urgent'] is True and sent[0]['to'] == 'MED-guarded',
                      f'Permission: Approve sends the session an urgent "approve" {sent}', failures)
                # A PR-review bundle (ledger: spec "bundle"; the installed loop may predate it, so it is patched in): a row per PR
                # with its class and why, Approve all low, Changes with a note, sent as per-PR verdicts; Status shows triage accuracy.
                sec = lambda k: {'type': 'section', 'id': f'ca-{k}', 'title': f'CA #{k}', 'summary': f'what #{k} does',
                                 'blocks': [{'type': 'text', 'md': f'Review of #{k}.'}]}
                (repo.parent / 'bundle.json').write_text(json.dumps({'title': 'Bundle CA-3a',
                    'blocks': [{'type': 'text', 'md': 'Three PRs.'}] + [sec(k) for k in (650, 651, 652)]}))
                bid = loop(loop_bin, repo, 'post', 'review', '--from', 'HIGH-merge-coordination-3', '--category', 'pr',
                           '--spec', str(repo.parent / 'bundle.json'))
                bp = repo / f'items/{bid}/item.json'
                it = json.loads(bp.read_text())
                mkpr = lambda k, cls, why: {'repo': 'CA', 'pr': k, 'head': 'abc', 'url': f'https://github.com/org/ca/pull/{k}',
                                            'class': cls, 'why': why, 'class_facts': [], 'predicted_verdict': 'approve',
                                            'predicted_reason': 'r', 'author_session': 'IMPLEMENT-ca', 'review_section': f'ca-{k}'}
                it['bundle'] = {'id': 'CA-3a', 'title': 'CA-3a', 'prs': [mkpr(650, 'high', 'changes the solver API'),
                                                                         mkpr(651, 'low', 'docs only'), mkpr(652, 'low', 'a test only')]}
                it['page'] = 'pr-review'
                bp.write_text(json.dumps(it))
                # One list of content and PR entries, each labelled by what it has (C-0001: no blocks, a plain link).
                page.goto(base + '#/list/review')
                page.reload()
                page.locator('.switch button', has_text='All').click()
                page.wait_for_selector(f'.cards .card >> text={bid}')
                ids = page.locator('.cards .card .id').all_inner_texts()
                chips = {c.locator('.id').inner_text(): c.locator('.badge.kind').all_inner_texts() for c in page.locator('.cards .card').all()}
                check(page, 'C-0001' in ids and chips.get(bid) == ['content', 'PR'] and chips.get('C-0001') == [] and narrow(),
                      f'Review: one list of C- and R- entries with content / PR chips, no sideways scroll {chips}', failures)
                if shots:
                    page.screenshot(path=f'{shots}/{label}-review-tab.png', full_page=True)
                page.locator('.switch button', has_text='PRs').click()
                page.wait_for_selector('.switch button.on >> text=PRs')
                prs = page.locator('.cards .card .id').all_inner_texts()
                check(page, prs == [bid], f'Review: the PRs filter shows the PR entries {prs}', failures)
                page.locator('.switch button', has_text='All').click()
                page.goto(base + f'#/item/{bid}')
                page.reload()
                page.wait_for_selector('.bundle .bpr')
                rows = page.locator('.bundle .bpr')
                check(page, rows.count() == 3 and page.locator('.bundle .bpr.cls-high').count() == 1
                      and 'changes the solver API' in rows.nth(0).inner_text() and '0 of 3' in page.locator('.bundle').inner_text(),
                      'Bundle: a row per PR with its class and why', failures)
                order = page.evaluate('''() => [...document.querySelectorAll('#main > *')].map((e) => e.className.split(' ')[0])''')
                check(page, order.index('blocks') < order.index('bundle') < order.index('answer')
                      and page.locator('.item-head .badge.kind').all_inner_texts() == ['content', 'PR'],
                      f'Bundle: content first, the PR rows at the bottom above Your review; chips content and PR {order}', failures)
                if shots:
                    page.screenshot(path=f'{shots}/{label}-review-bundle.png', full_page=True)
                if label == 'computer':          # a PR entry with no content still renders, and says so
                    bare = loop(loop_bin, repo, 'post', 'review', 'PR 77', '--from', 'LOW-x', '--category', 'pr',
                                '--link', 'https://github.com/org/repo/pull/77')
                    page.goto(base + f'#/item/{bare}')
                    page.reload()
                    page.wait_for_selector('.no-content')
                    check(page, page.locator('.item-head .badge.kind').all_inner_texts() == ['PR']
                          and page.locator('.answer .choice-btn', has_text='Reviewed: fine').count() == 1,
                          'A PR entry with no blocks renders: a note, the PR chip and its verdict', failures)
                    loop(loop_bin, repo, 'close', bare)
                    page.goto(base + f'#/item/{bid}')
                    page.reload()
                    page.wait_for_selector('.bundle .bpr')
                page.locator('.bundle .bapprove-low').click()
                check(page, page.locator('.bundle .bpr.cls-low .v-approve.on').count() == 2
                      and page.locator('.bundle .bpr.cls-high .v-approve.on').count() == 0
                      and '2 verdicts chosen' in page.locator('.answer').inner_text(), 'Bundle: Approve all low marks only the low rows', failures)
                page.locator('.answer textarea').fill('Thanks.')
                page.locator('.bundle .bpr.cls-high .v-changes').click()
                page.locator('.bundle .bpr.cls-high textarea').fill('add a test')
                check(page, page.locator('.answer textarea').input_value() == 'Thanks.' and '3 verdicts chosen' in page.locator('.answer').inner_text(),
                      'Bundle: choosing a verdict keeps the comment typed', failures)
                page.locator('.bundle .bpr.cls-high .bsec').click()
                check(page, page.locator('details.section#ca-650').get_attribute('open') is not None
                      and page.locator('details.section#ca-651').get_attribute('open') is None, 'Bundle: Review ↑ opens its section', failures)
                page.locator('.answer button.primary').click()
                page.wait_for_selector('.bundle >> text=3 of 3 with your verdict')
                ans = [json.loads(f.read_text()) for f in (repo / f'answers/{bid}').glob('*.json')]
                check(page, len(ans) == 1 and ans[0]['text'] == 'Thanks.' and ans[0]['prs'] == [
                    {'repo': 'CA', 'pr': 650, 'verdict': 'changes', 'text': 'add a test'},
                    {'repo': 'CA', 'pr': 651, 'verdict': 'approve', 'text': ''},
                    {'repo': 'CA', 'pr': 652, 'verdict': 'approve', 'text': ''}], f'Bundle: one answer with a verdict per PR {ans}', failures)
                check(page, 'You sent: changes — add a test' in rows.nth(0).inner_text() and not page.locator('.bundle .bapprove-low').count(),
                      'Bundle: sent verdicts shown on their rows', failures)
                check(page, narrow(), 'bundle: no sideways scroll', failures)
                if shots:
                    page.screenshot(path=f'{shots}/{label}-bundle.png', full_page=True)
                # A row its review agent passed (`loop auto-approve`, kept in the item's auto_verdicts) says who approved it and is
                # not one of Finbar's verdicts; one recorded at another head than the row's does not count.
                aid = loop(loop_bin, repo, 'post', 'review', '--from', 'HIGH-merge-coordination-3', '--category', 'pr',
                           '--spec', str(repo.parent / 'bundle.json'))
                ap = repo / f'items/{aid}/item.json'
                auto = lambda k, head: {'repo': 'CA', 'pr': k, 'url': f'https://github.com/org/repo/pull/{k}',
                                        'verdict': 'approve', 'by': 'review-backend', 'head': head,
                                        'at': '2026-12-23T10:00:00+13:00', 'text': 'Built the docs; the links work'}
                ap.write_text(json.dumps({**json.loads(ap.read_text()), 'page': 'pr-review', 'bundle': it['bundle'],
                                          'auto_verdicts': [auto(651, 'abc1234'), auto(652, 'fff1234')]}))
                page.goto(base + f'#/item/{aid}')
                page.reload()
                page.wait_for_selector('.bundle .bgiven')
                given = page.locator('.bundle .bgiven').all_inner_texts()
                check(page, len(given) == 1 and given[0].startswith('Auto-approved by review-backend — Built the docs; the links work')
                      and '0 of 3 with your verdict, 1 auto-approved' in page.locator('.bundle').inner_text()
                      and page.locator('.bundle .bapprove-low').inner_text() == 'Approve all low (1)'
                      and not page.locator('.bundle .v-approve.sent').count() and narrow(),
                      f'Bundle: an auto-approved row names its reviewer; one at an old head does not count {given}', failures)
                if shots:
                    page.locator('.bundle').screenshot(path=f'{shots}/{label}-bundle-auto.png')
                # An approval kept at a later commit (`loop carry-approval`) says why on its row; one from before Finbar's
                # latest verdict does not show.
                kept = lambda k, at, text: {'repo': 'CA', 'pr': k, 'approved_at': at, 'head': 'beef5678' + '0' * 32, 'kind': 'merge',
                                            'reviewer': 'review-backend', 'at': '2026-12-23T11:00:00+13:00', 'text': text}
                (repo / f'answers/{aid}').mkdir(parents=True, exist_ok=True)
                (repo / f'answers/{aid}/a.json').write_text(json.dumps({'kind': 'answer', 'text': '', 'at': '2026-12-22T21:00:00Z', 'prs': [
                    {'repo': 'CA', 'pr': k, 'verdict': 'approve', 'text': ''} for k in (650, 652)]}))
                ap.write_text(json.dumps({**json.loads(ap.read_text()), 'carried': [
                    kept(650, '2026-12-22T21:00:00Z', 'Merges master for #649: https://github.com/physiomelinks/circulatory_autogen/actions/runs/20451234567/job/58765432109'), kept(652, '2026-12-21T21:00:00Z', 'old')]}))
                page.reload()
                page.wait_for_selector('.bundle .bkept')
                said = page.locator('.bundle .bkept').all_inner_texts()
                check(page, len(said) == 1 and said[0].startswith('Your approval was kept at the new commit beef5678: it only merges the base '
                                                                  'branch or approved PRs, passed by review-backend — Merges master for #649')
                      and page.locator('.bundle .bpr.cls-high .bkept').count() == 1 and narrow(),
                      f'Bundle: an approval kept at a later commit says why {said}', failures)
                if shots:
                    page.locator('.bundle').screenshot(path=f'{shots}/{label}-bundle-kept.png')
                loop(loop_bin, repo, 'close', aid)
                (repo / 'state/pr_triage.json').write_text(json.dumps({'classes': {
                    'high': {'reviews': 1, 'answered': 1, 'change_requests': 1, 'agreed': 0, 'agreement': 0.0},
                    'low': {'reviews': 2, 'answered': 2, 'change_requests': 0, 'agreed': 2, 'agreement': 1.0}}, 'recent': []}))
                page.goto(base + '#/status')
                page.reload()
                page.wait_for_selector('.triage tr[data-class="low"]')
                check(page, page.locator('.triage tr[data-class="low"]').inner_text().split('\t')[-1].strip() == '100% (2/2)'
                      and '0% (0/1)' in page.locator('.triage tr[data-class="high"]').inner_text(), 'Status: triage accuracy per class', failures)
                # Drafts (Finbar 2026-11-24): unsent text survives a redraw by the item's poll, coming back to the tab after
                # 20 s (a full redraw), and leaving the view and coming back; a successful send clears it.
                def back_to_tab():
                    page.evaluate("() => { const real = Date.now; Date.now = () => real() + 60_000; document.dispatchEvent(new Event('visibilitychange')); Date.now = real; }")
                    page.wait_for_timeout(600)
                did = loop(loop_bin, repo, 'post', 'question', 'Which mesh for the draft test?', '--from', 'MED-y', '--option', 'coarse', '--option', 'fine')
                page.goto(base + f'#/item/{did}')
                page.reload()
                page.wait_for_selector('.answer textarea')
                page.locator('.answer textarea').fill('half a reply')
                page.locator('.question details.detail textarea').fill('half a detail request')
                page.locator('.question .qnote').fill('half a note')
                page.evaluate('window.LoopApp.refresh()')
                page.wait_for_timeout(400)
                back_to_tab()
                page.goto(base + '#/list')
                page.wait_for_selector('.card')
                page.goto(base + f'#/item/{did}')
                page.wait_for_selector('.answer textarea')
                kept = [page.locator('.answer textarea').input_value(), page.locator('.question details.detail textarea').input_value(),
                        page.locator('.question .qnote').input_value()]
                check(page, kept == ['half a reply', 'half a detail request', 'half a note'],
                      f'Drafts: an item\'s reply, detail request and note survive redraws and leaving the item {kept}', failures)
                page.locator('.answer button.primary').click()
                page.wait_for_selector('.answer .given')
                page.goto(base + '#/list')
                page.wait_for_selector('.card')
                page.goto(base + f'#/item/{did}')
                page.wait_for_selector('.answer .given')
                left = [page.locator('.answer textarea').input_value(), page.locator('.question .qnote').input_value(),
                        page.locator('.question details.detail textarea').input_value()]
                check(page, left == ['', '', 'half a detail request'],
                      f'Drafts: sending the answer clears its drafts, not the unsent detail request {left}', failures)
                # T-0167: an answered item that `loop update --reopen` opens again says its answer is for an older version.
                loop(loop_bin, repo, 'pull')
                (tmp_l / 'v2.json').write_text(json.dumps({'blocks': [{'type': 'text', 'md': 'A finer mesh is now possible.'}]}))
                loop(loop_bin, repo, 'update', did, '--spec', str(tmp_l / 'v2.json'), '--reopen')
                page.goto(base + '#/list')
                page.reload()
                card = page.locator('.card', has_text='Which mesh for the draft test?')
                card.wait_for()
                check(page, card.locator('.badge.reopened').inner_text() == 'new version since your answer'
                      and card.locator('.badge.ok').count() == 0, 'Reopened: the card says new version since your answer', failures)
                if shots:
                    card.screenshot(path=f'{shots}/{label}-reopened-card.png')
                page.goto(base + f'#/item/{did}')
                page.wait_for_selector('.item-head')
                check(page, page.locator('.item-head .badge.reopened').count() == 1, 'Reopened: the item page says so too', failures)
                if shots:
                    page.locator('.item-head').screenshot(path=f'{shots}/{label}-reopened-item.png')
                page.goto(base + '#/status')
                page.wait_for_selector('details.amsg')
                agent = page.locator('.agent', has_text='HIGH-session-a').first
                agent.locator('details.amsg summary').click()
                agent.locator('details.amsg textarea').fill('a message half written')
                page.locator('.foot').click()                       # clicks off it
                back_to_tab()
                page.goto(base + '#/list')
                page.wait_for_selector('.card')
                page.goto(base + '#/status')
                page.wait_for_selector('details.amsg')
                agent = page.locator('.agent', has_text='HIGH-session-a').first
                check(page, agent.locator('details.amsg').get_attribute('open') is not None
                      and agent.locator('details.amsg textarea').input_value() == 'a message half written',
                      'Drafts: a message to an agent is kept (its box reopens) after clicking off, redraws and leaving Status', failures)
                agent.locator('details.amsg button.primary').click()
                page.wait_for_selector('details.amsg .status >> text=Sent')
                check(page, page.evaluate("() => localStorage.getItem('loop.draft.agent.HIGH-session-a.message')") is None,
                      'Drafts: sending the message clears its draft', failures)
                # The ant farm under the tree (LOOP the fruit pile at the trunk's foot, an anthome per session sized by
                # tokens, lights by role, a rock when blocked, ants when working, tunnels for messages).
                st = json.loads((repo / 'state/status.json').read_text())
                mk = lambda name, state, **kw: {'name': name, 'job': name[:8], 'state': state, 'running': state != 'stalled',
                                                'why': '', 'working_on': f'{name} at work', 'recent': [], 'items': [], **kw}
                st['agents'] = [mk('LOOP', 'working', loop=True), mk('HIGH-session-a', 'blocked', items=['Q-0001'], why='waiting on Finbar',
                                recent=[{'id': 'Q-0001', 'title': 'Which step size for the run?', 'tab': 'question', 'status': 'question', 'blocking_now': True}]),
                                mk('HIGH-paper', 'working'), mk('MED-y', 'stalled', idle_with_work=['T-0001'], maintenance_alerted='2026-11-27T03:05:00Z'), mk('LOW-x', 'working'), mk('IMPLEMENT-app', 'working')]
                for a, tok in zip(st['agents'], [9e6, 4e6, 2.5e7, 3e5, 1e6, 1.2e7]):
                    a['week_tokens'] = {'total': tok, 'output': tok * 0.01, 'input': tok * 0.002, 'cache_write': tok * 0.1, 'cache_read': tok * 0.888}
                st.setdefault('usage', {})['week_start'] = '2026-11-19T07:00:00+13:00'
                (repo / 'state/status.json').write_text(json.dumps(st))
                msgs = [{'at': f'2026-11-23T0{k}:00:00Z', 'from': fr, 'to': to, 'text': f'fixture message {k}'}
                        for k, (fr, to) in enumerate([('LOOP', 'HIGH-paper'), ('HIGH-paper', 'LOOP'), ('LOOP', 'HIGH-paper'),
                                                      ('IMPLEMENT-app', 'LOOP'), ('old-session', 'LOW-x')])]
                (repo / 'state/messages.json').write_text(json.dumps({'messages': msgs, 'pairs': [
                    {'a': 'HIGH-paper', 'b': 'LOOP', 'count': 3, 'last': msgs[2]['at']},
                    {'a': 'IMPLEMENT-app', 'b': 'LOOP', 'count': 1, 'last': msgs[3]['at']},
                    {'a': 'LOW-x', 'b': 'old-session', 'count': 1, 'last': msgs[4]['at']}]}))
                page.goto(base + '#/status')
                page.reload()
                page.locator('.agent', has_text='IMPLEMENT-app').wait_for()
                names = page.locator('.agent.working .arow b').all_inner_texts()
                check(page, names == ['LOOP', 'IMPLEMENT-app', 'HIGH-paper', 'LOW-x'], f'Status: sessions by role, IMPLEMENT after LOOP, then high, low {names}', failures)
                dot = page.locator('.agent', has_text='IMPLEMENT-app').locator('.rdot').evaluate('(n) => getComputedStyle(n).backgroundColor')
                check(page, dot == 'rgb(63, 143, 224)', f'Status: IMPLEMENT has the blue of its anthome lights {dot}', failures)
                page.goto(base + '#/list')
                page.locator('.card .from .rdot').first.wait_for()
                who = page.locator('.card .from').first.inner_text()
                dot = page.locator('.card .from .rdot').first.evaluate('(n) => getComputedStyle(n).backgroundColor')
                want = {'HIGH': 'rgb(224, 72, 47)', 'IMPLEMENT': 'rgb(63, 143, 224)', 'MED': 'rgb(240, 169, 42)', 'LOW': 'rgb(95, 176, 74)'}
                check(page, dot == want.get(who.split('-')[0], want['MED']), f'Agents: a card shows its session in its role colour {who!r} {dot}', failures)
                # Board order: the poster first (LOOP, IMPLEMENT, then high, med, low priority), then the item's importance.
                # The index here is in importance order only, so the app's own sort puts a low IMPLEMENT item above HIGH.
                iid = loop(loop_bin, repo, 'post', 'question', 'An IMPLEMENT question', '--from', 'IMPLEMENT-app', '--importance', 'low')
                mid = loop(loop_bin, repo, 'post', 'question', 'A MED question', '--from', 'MED-q', '--importance', 'high')
                hid = loop(loop_bin, repo, 'post', 'question', 'A low HIGH question', '--from', 'HIGH-q', '--importance', 'low')
                idx = json.loads((repo / 'index.json').read_text())
                imp = {'high': 0, 'med': 1, 'low': 2}
                idx['items'].sort(key=lambda r: imp.get(r.get('importance'), 1))
                (repo / 'index.json').write_text(json.dumps(idx))
                page.goto(base + '#/list/question')
                page.reload()
                page.locator('.switch button', has_text='All').click()
                page.locator('.card', has_text=iid).wait_for()
                rank = ['LOOP', 'IMPLEMENT', 'HIGH', 'MED', 'LOW']
                froms = [t.split(' · ')[0].strip() for t in page.locator('.card .from').all_inner_texts()]
                ranks = [rank.index(f.split('-')[0]) if f.split('-')[0] in rank else 3 for f in froms]
                ids = [t.strip() for t in page.locator('.card .top .id').all_inner_texts()]
                check(page, ranks == sorted(ranks) and ids.index(iid) < ids.index(hid) < ids.index(mid),
                      f'Board: cards by poster (LOOP, IMPLEMENT, high, med, low), a low IMPLEMENT item above a low HIGH one, a high MED one below {froms}', failures)
                check(page, page.locator('.card', has_text=iid).locator('.imp').text_content() == 'low', 'Board: the item keeps its own importance label', failures)
                # The ant farm under the tree: #/hills opens the Tree tab, whose scene holds the farm.
                page.goto(base + '#/hills')
                page.wait_for_selector('.gview .farm .hits [data-k="hill"]')
                check(page, page.evaluate('location.hash') == '#/tree' and page.locator('.meta a.on').inner_text() == 'Tree'
                      and page.locator('.meta a', has_text='Hills').count() == 0, '#/hills opens the Tree tab; no Hills tab', failures)
                F = '.gview .farm'
                check(page, page.locator(f'{F} [data-k="hill"]').count() == 7, 'Farm: one hill per agent, and one for an agent only in the messages', failures)
                # Idle with work (a task to do, neither working nor blocked): a "!" over MED-y's anthill; tapped, its tasks and
                # when the maintainer was told.
                bang = page.evaluate("[...document.querySelectorAll('.gview .idlebang')].map((g) => +g.dataset.h)")
                check(page, len(bang) == 1, f'Idle with work: one "!" over an anthill {bang}', failures)
                page.locator(f'{F} .hits g[data-k="hill"][data-i="{bang[0]}"] rect').first.dispatch_event('click')
                idle = page.locator('.hinfo .idlework').inner_text()
                check(page, 'MED-y' in page.locator('.hinfo').inner_text() and 'T-0001 Write the methods section' in idle
                      and 'Maintenance alerted at' in idle, f'Idle with work: tapping it shows its tasks and the alert {idle!r}', failures)
                if shots:
                    page.screenshot(path=f'{shots}/{label}-idle-badge.png')
                # LOOP's food pile is the tasks queued for the agents (status.json usage.food, from the ledger's task list);
                # tapped, it names them per session and links to the Tasks tab; with none it is gone.
                fruit = lambda: page.evaluate("""() => [...document.querySelectorAll('.gview .farm rect')]
                    .filter((r) => ['#c8553d', '#e39a3b', '#9a3d2c'].includes(r.getAttribute('fill'))).length""")
                def food_is(total, per):
                    stf = json.loads((repo / 'state/status.json').read_text())
                    stf['usage']['food'] = {'total': total, 'per_session': per}
                    (repo / 'state/status.json').write_text(json.dumps(stf))
                def sky_at(age_s=0, **u):
                    (repo / 'state/usage.json').write_text(json.dumps({'resets': 'Nov 26, 7am (Pacific/Auckland)', 'at': int(time.time()) - age_s, **u}))
                    page.reload()
                    page.wait_for_selector('.gview .farm .hits [data-k="hill"]')
                food_is(5, {'HIGH-paper': 3, 'IMPLEMENT-app': 2})
                sky_at(pct=26, held=False, override=False)
                page.locator(f'{F} .hits g[data-k="hill"][data-i="0"] rect').last.dispatch_event('click')
                lab = page.locator('.hinfo .ausage.food').inner_text()
                check(page, lab.startswith('5 tasks queued for the agents (HIGH-paper 3, IMPLEMENT-app 2)') and fruit() > 0
                      and page.locator('.hinfo .ausage.food a[href="#/tasks"]').count() == 1,
                      f'Farm: the food pile is the tasks queued for the agents, linked to the task list {lab!r}', failures)
                food_is(0, {})
                sky_at(pct=26, held=False, override=False)
                page.locator(f'{F} .hits g[data-k="hill"][data-i="0"] rect').last.dispatch_event('click')
                lab = page.locator('.hinfo .ausage.food').inner_text()
                check(page, fruit() == 0 and lab.startswith('Nothing queued: give them something to do'), f'Farm: nothing queued, no pile {lab!r}', failures)
                # The maintainer (status.json usage.maintainer) is a dung beetle underground under the hill it works with;
                # tapped, who it works with and why; when it moves, it walks there along the gallery.
                def beetle_at(at):
                    stf = json.loads((repo / 'state/status.json').read_text())
                    stf['usage']['maintainer'] = {'name': 'Maintenance-Dung-Beetle', 'at': at, 'why': 'restarting it',
                                                  'since': dt.datetime.now(dt.timezone.utc).isoformat(), 'source': 'said'}
                    (repo / 'state/status.json').write_text(json.dumps(stf))
                beetle_at('MED-y')
                sky_at(pct=26, held=False, override=False)
                bx = page.evaluate("+document.querySelector('.gview .beetle').dataset.x")
                page.locator(f'{F} .hits [data-k="beetle"]').dispatch_event('click')
                bi = page.locator('.hinfo').inner_text()
                check(page, page.locator('.gview .beetle').count() == 1 and 'Working with MED-y: restarting it' in bi and 'it said so' in bi
                      and 'the maintainer, a dung beetle' in bi, f'Beetle: under the hill it works with; tapped, who and why {bi!r}', failures)
                page.keyboard.press('Escape')
                beetle_at('HIGH-paper')
                sky_at(pct=26, held=False, override=False)
                walk = page.evaluate("""() => { const g = document.querySelector('.gview .beetle');
                  return [g.dataset.at, +g.dataset.x, g.style.transition, g.style.transform]; }""")
                check(page, walk[0] == 'HIGH-paper' and walk[1] != bx and 'transform' in walk[2] and float(walk[3][10:].split('px')[0]) == walk[1],
                      f'Beetle: it walks from MED-y to its new hill {walk}', failures)
                if shots:
                    page.screenshot(path=f'{shots}/{label}-beetle.png')
                sky_at(pct=26, held=False, override=False)
                walk = page.evaluate("() => document.querySelector('.gview .beetle').style.transition")
                check(page, walk == '', f'Beetle: no walk while it stays put {walk!r}', failures)
                # GOD (named GOD or god-...) is a badger with a notepad at the farm's left edge, not an anthill; tapped, its
                # latest profile and its open questions (items from GOD in index.json).
                pq = loop(loop_bin, repo, 'post', 'question', 'Trial a cheaper model for specified work?', '--from', 'GOD')
                pc = loop(loop_bin, repo, 'post', 'review', 'Agent setup profile: where the tokens go', '--from', 'GOD', '--importance', 'med',
                          '--link', 'https://example.org/profile')
                pq, pc = (re.search(r'[QCR]-\d{4}', x).group(0) for x in (pq, pc))
                stf = json.loads((repo / 'state/status.json').read_text())
                stf['agents'].append(mk('god-agent-efficiency-profiling', 'stalled'))
                (repo / 'state/status.json').write_text(json.dumps(stf))
                sky_at(pct=26, held=False, override=False)
                page.locator(f'{F} .hits [data-k="badger"]').dispatch_event('click')
                gi = page.locator('.hinfo').inner_text()
                hills = page.evaluate("() => [...document.querySelectorAll('.gview .farm text')].map((t) => t.textContent)")
                check(page, page.locator('.gview .badger').count() == 1 and not any('god-agent' in h for h in hills)
                      and re.search(rf'Latest profile:\s*{pc}', gi) and re.search(rf'Open questions:\s*{pq}', gi)
                      and page.locator(f'.hinfo a[href="#/item/{pc}"]').count() == 1,
                      f'Badger: GOD at the left edge, no anthill; tapped, its profile and open questions {gi!r}', failures)
                if shots:
                    page.screenshot(path=f'{shots}/{label}-badger.png', full_page=True)
                page.keyboard.press('Escape')
                stf['agents'] = [a for a in stf['agents'] if a['name'] != 'god-agent-efficiency-profiling']
                (repo / 'state/status.json').write_text(json.dumps(stf))
                food_is(5, {'HIGH-paper': 3, 'IMPLEMENT-app': 2})
                sky_at(pct=26, held=False, override=False)
                # Day: a sun with the weekly percentage above it; tapped (a phone) or hovered (a computer), every usage figure.
                sun = page.evaluate("""() => { const s = document.querySelector('.gview svg .sun circle'), l = document.querySelector('.gview svg .sunlabel');
                  return { sun: !!s, label: l && l.textContent, night: !!document.querySelector('.gview svg.scene.night') }; }""")
                check(page, sun == {'sun': True, 'label': '26%', 'night': False}, f'Sky: a sun labelled with the weekly usage {sun}', failures)
                # The 5-hour usage (status.json usage.limits "Session", 43%) is a cloud over the sun; the sky turns overcast.
                cl = page.evaluate("""() => { const l = document.querySelector('.gview svg .cloud .cloudlabel');
                  return { label: l && l.textContent, sky: document.querySelector('.gview svg.scene > rect').getAttribute('fill') }; }""")
                check(page, cl['label'] == '5h 43%' and cl['sky'] not in ('#f3f2ea', None), f'Sky: a cloud with the 5-hour usage over the sun, the sky greyer {cl}', failures)
                page.locator('.gzoom button', has_text='Reset').click()
                page.keyboard.press('Escape')                                            # unpin the food's info: a hover never replaces a pinned one
                b = page.locator('.gview .hits [data-k="sky"]').bounding_box()
                if label == 'phone':
                    page.touchscreen.tap(b['x'] + b['width'] / 2, b['y'] + b['height'] / 2)
                else:
                    page.mouse.move(b['x'] + b['width'] / 2, b['y'] + b['height'] / 2)
                page.wait_for_selector('.ginfo .skyinfo')
                info = page.locator('.ginfo').inner_text()
                check(page, all(x in info for x in ('Weekly usage 26% · resets Nov 26 7am', '43%', 'resets Nov 23', 'Hold off', 'Guard on',
                                                    'Woken by Urgent messages none')),
                      f'Sky: {"tapping" if label == "phone" else "hovering"} the sun shows every usage figure {info!r}', failures)
                if shots:
                    page.locator('.ginfo').screenshot(path=f'{shots}/{label}-sky-info.png')
                page.locator('.gview .hits [data-k="sky"]').dispatch_event('click')     # pinned
                page.keyboard.press('Escape')
                check(page, page.locator('.ginfo .skyinfo').count() == 0, 'Sky: Escape closes the usage panel', failures)
                # T-0545: the header bar's sun and cloud, on every tab; a tap opens the same usage panel.
                bar = lambda: page.evaluate("""() => { const b = document.querySelector('#barsky');
                  return { shown: !!b && !b.hidden && b.getBoundingClientRect().width > 0, sun: !!b.querySelector('.barsun'),
                    moon: !!b.querySelector('.barmoon'), cloud: !!b.querySelector('.barcloud'),
                    text: [...b.querySelectorAll('text')].map((t) => t.textContent),
                    inBar: !!b.closest('header.bar'), right: b.getBoundingClientRect().right <= innerWidth }; }""")
                hb = bar()
                check(page, hb == {'shown': True, 'sun': True, 'moon': False, 'cloud': True, 'text': ['26%', '43%'], 'inBar': True, 'right': True},
                      f'Header sky: the sun with the weekly usage and the cloud with the 5-hour usage in the top bar {hb}', failures)
                if shots:
                    page.locator('header.bar').screenshot(path=f'{shots}/{label}-header-sky.png')
                page.locator('#barsky').click()
                page.wait_for_selector('#skypop:not([hidden]) .skyinfo')
                pop = page.locator('#skypop').inner_text()
                check(page, 'Weekly usage 26%' in pop and '43%' in pop, f'Header sky: a tap opens the usage panel {pop!r}', failures)
                if shots:
                    page.screenshot(path=f'{shots}/{label}-header-sky-open.png')
                page.keyboard.press('Escape')
                check(page, page.locator('#skypop').is_hidden(), 'Header sky: Escape closes the panel', failures)
                for tab in ('#/list', '#/tasks', '#/status'):
                    page.evaluate(f"location.hash = '{tab}'")
                    page.wait_for_function("() => { const b = document.querySelector('#barsky'); return b && !b.hidden && b.querySelector('text'); }")
                    hb = bar()
                    check(page, hb['shown'] and hb['sun'] and hb['text'] == ['26%', '43%'] and hb['right'],
                          f'Header sky: shown on {tab} {hb}', failures)
                page.locator('#barsky').click()
                page.wait_for_selector('#skypop:not([hidden])')
                page.locator('main').click(position={'x': 5, 'y': 5})
                check(page, page.locator('#skypop').is_hidden(), 'Header sky: a tap elsewhere closes the panel', failures)
                page.evaluate("location.hash = '#/tree'")
                page.wait_for_selector('.gview .farm .hits [data-k="hill"]')
                # Over 95% with the guard overridden (`usage-guard off`: not held): night with a lamp, nobody asleep.
                sky_at(pct=97, held=False, override=True)
                lit = page.evaluate("""() => ({ night: !!document.querySelector('.gview svg.scene.night'), lamp: !!document.querySelector('.gview svg .lamp'),
                  moon: !!document.querySelector('.gview svg .moon'), sun: !!document.querySelector('.gview svg .sun'), zz: document.querySelectorAll('.gview .zz').length })""")
                check(page, lit == {'night': True, 'lamp': True, 'moon': True, 'sun': False, 'zz': 0}, f'Sky: overridden past 95%, night with a lamp {lit}', failures)
                page.wait_for_function("() => document.querySelector('#barsky .barmoon')")
                hb = bar()
                check(page, hb['moon'] and not hb['sun'] and hb['text'][0] == '97%', f'Header sky: the moon at night {hb}', failures)
                if shots:
                    page.locator('header.bar').screenshot(path=f'{shots}/{label}-header-moon.png')
                page.locator('.gview .hits [data-k="sky"]').first.dispatch_event('click')
                info = page.locator('.ginfo').inner_text()
                check(page, 'Weekly usage 97%' in info and 'Guard overridden' in info and 'lamp lit' in info, f'Sky: the moon\'s panel says the guard is overridden {info!r}', failures)
                if shots:
                    page.screenshot(path=f'{shots}/{label}-lamp.png')
                # Held (the usage guard tripped): a banner on every tab; send buttons stay enabled.
                (repo / 'state/usage.json').write_text(json.dumps({'pct': 95, 'resets': 'Nov 26, 7am (Pacific/Auckland)', 'at': int(time.time()), 'held': True}))
                hb = []
                for where in ('#/list', '#/status'):
                    page.goto(base + where)
                    page.reload()
                    page.wait_for_selector('#held:not([hidden])')
                    hb.append(page.locator('#held').inner_text())
                check(page, all(t == 'Weekly usage at 95%: messages, answers and papers are saved and reach the agents after the reset (Nov 26, 7am).' for t in hb)
                      and page.locator('details.amsg button.primary').first.is_enabled(), f'Held: the banner on every tab, sending still on {hb}', failures)
                ag = page.locator('.agent', has_text='HIGH-paper').first
                ag.locator('details.amsg summary').click()
                ag.locator('details.amsg textarea').fill('urgent one')
                ag.locator('details.amsg input.urgent').check()
                jb = next(x['job'] for x in json.loads((repo / 'state/status.json').read_text())['agents'] if x['name'] == 'HIGH-paper')
                old = set((repo / 'messages' / jb).glob('*.json')) if (repo / 'messages' / jb).exists() else set()
                ag.locator('details.amsg button.primary').click()
                ag.locator('details.amsg .status', has_text='Sent').wait_for()
                new = [json.loads(f.read_text()) for f in set((repo / 'messages' / jb).glob('*.json')) - old]
                check(page, len(new) == 1 and new[0].get('urgent') is True and new[0]['text'] == 'urgent one',
                      f'Held: a message ticked Urgent is saved as urgent {new}', failures)
                # Night while held: z's from every anthill, ants still; an urgent message woke HIGH-paper (working), so its
                # z's stop and its ants move. A woken session that is idle sleeps again (scene.test.js).
                (repo / 'state/usage.json').write_text(json.dumps({'pct': 95, 'resets': 'Nov 26, 7am (Pacific/Auckland)', 'at': int(time.time()),
                                                                   'held': True, 'woken': ['HIGH-paper']}))
                page.goto(base + '#/tree')
                page.reload()
                page.wait_for_selector('.gview svg.scene.night .zz')
                night = page.evaluate("""async () => {
                  const hills = [...document.querySelectorAll('.gview .farm .hits g[data-k="hill"]')].length;
                  const zz = [...document.querySelectorAll('.gview .zz')].map((g) => +g.dataset.h);
                  const pose = () => Object.fromEntries([...document.querySelectorAll('.gview .ant[data-h]')]
                    .map((g) => [`${g.dataset.h}.${g.dataset.a}`, g.getAttribute('transform')]));
                  const a = pose();
                  await new Promise((r) => setTimeout(r, 400));
                  const b = pose();
                  const moved = [...new Set(Object.keys(a).filter((k) => a[k] !== b[k]).map((k) => +k.split('.')[0]))];
                  const ants = [...new Set(Object.keys(a).map((k) => +k.split('.')[0]))];
                  return { hills, zz, moved, ants, legend: [...document.querySelectorAll('.hlegend span')].some((x) => x.textContent.startsWith('Night')) };
                }""")
                awake = [i for i in range(night['hills']) if i not in night['zz']]
                check(page, len(awake) == 1 and night['moved'] == awake and len(night['ants']) > 1 and night['legend'],
                      f'Night: z\'s from every anthill but the woken one, whose ants alone move {night}', failures)
                page.locator(f'.gview .farm .hits g[data-k="hill"][data-i="{awake[0]}"] rect').last.dispatch_event('click')
                txt = page.locator('.hinfo').inner_text()
                check(page, 'HIGH-paper' in txt and 'Awake: woken by an urgent message' in txt, f'Night: the woken anthill is HIGH-paper, awake {txt[:120]!r}', failures)
                page.locator(f'.gview .farm .hits g[data-k="hill"][data-i="{night["zz"][-1]}"] rect').last.dispatch_event('click')
                check(page, 'Asleep: the usage hold is on' in page.locator('.hinfo').inner_text(), 'Night: an asleep anthill says so', failures)
                if shots:
                    page.screenshot(path=f'{shots}/{label}-night.png')
                (repo / 'state/usage.json').write_text(json.dumps({'pct': 50, 'resets': 'x', 'at': int(time.time()), 'held': False}))
                page.reload()
                page.wait_for_timeout(500)
                page.goto(base + '#/status')
                page.wait_for_selector('details.amsg')
                page.wait_for_timeout(500)
                check(page, page.locator('#held').is_hidden() and page.locator('input.urgent').count() == 0,
                      'Held: no banner and no Urgent tick when not held', failures)
                page.goto(base + '#/tree')
                page.wait_for_selector('.gview .farm .hits [data-k="hill"]')
                check(page, page.locator('.gview svg.scene.night, .gview .zz, .gview .ant[data-still]').count() == 0,
                      'Day again once the hold lifts: no night, no z\'s, no still ants', failures)
                sky_at(age_s=3 * 3600, pct=50, held=False)
                page.locator('.gview .hits [data-k="sky"]').dispatch_event('click')
                lab = page.locator('.ginfo .ausage').first.inner_text()
                check(page, page.locator('.gview svg .sunlabel').text_content() == '50%?' and lab.startswith('Weekly usage unknown (last 50%, 3 h ago)'),
                      f'Sky: a usage figure over 2 h old is a faded sun, "unknown" {lab!r}', failures)
                if shots:
                    page.screenshot(path=f'{shots}/{label}-sun.png')
                (repo / 'state/usage.json').unlink()
                page.reload()
                page.wait_for_selector('.gview .farm .hits [data-k="hill"]')
                # It opens on the farm: every hill, home and path inside the view, the view inside the screen.
                out = page.evaluate("""() => { scrollTo(0, 0);
                    const v = document.querySelector('.gview').getBoundingClientRect();
                    const bad = [...document.querySelectorAll('.gview .farm [data-k]')].map((n) => {
                      const r = n.getBoundingClientRect();
                      return [n.dataset.k, n.dataset.i, Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom)];
                    }).filter(([, , l, t, r, b]) => l < v.left - 1 || t < v.top - 1 || r > v.right + 1 || b > v.bottom + 1);
                    if (v.bottom > innerHeight + 1) bad.push(['view', Math.round(v.bottom), innerHeight]);
                    return bad; }""")
                check(page, not out, f'Farm: every hill and path in the first view, the view on one screen {out}', failures)
                if shots:
                    page.screenshot(path=f'{shots}/{label}-scene-screen.png')
                ys = page.evaluate(f"Object.fromEntries([...document.querySelectorAll('{F} text')].map((t) => [t.textContent, t.getBoundingClientRect().top]))")
                check(page, all(ys['LOOP'] < y for n, y in ys.items() if n != 'LOOP'), f'Farm: LOOP the food on the surface, the homes below {ys}', failures)
                # The tree stands beside LOOP's fruit pile, in the gap before the first anthill to its right, on the surface.
                foot = page.evaluate("""() => {
                    const segs = [...document.querySelectorAll('.gview .tree .hits [data-k="branch"], .gview .tree .hits [data-k="seg"]')].map((n) => n.getBoundingClientRect());
                    const low = segs.reduce((a, r) => (r.bottom > a.bottom ? r : a));
                    const loop = document.querySelector('.gview .farm .hits g[data-k="hill"][data-i="0"] rect').getBoundingClientRect();
                    const next = Math.min(...[...document.querySelectorAll('.gview .farm .hits g[data-k="hill"]:not([data-i="0"])')]
                      .map((g) => g.getBoundingClientRect().left).filter((x) => x > loop.right));
                    return { x: (low.left + low.right) / 2, y: low.bottom, l: loop.left, r: loop.right, next, b: loop.bottom, h: loop.height }; }""")
                clear = 0.15 * (foot['r'] - foot['l'])
                check(page, foot['r'] + clear < foot['x'] < foot['next'] - clear and abs(foot['y'] - foot['b']) < 0.15 * foot['h'],
                      f'Scene: the trunk stands beside the fruit pile, before the next anthill {foot}', failures)
                glows = page.evaluate(f"[...document.querySelectorAll('{F} .glow')].map((c) => [c.dataset.role, c.getAttribute('fill')])")
                roles = {r: c for r, c in glows}
                check(page, roles.get('high') == '#e0482f' and roles.get('implement') == '#3f8fe0' and roles.get('low') == '#5fb04a' and 'med' not in roles,
                      f'Farm: lights in the role colour, off when stalled {roles}', failures)
                widths = page.evaluate(f"Object.fromEntries([...document.querySelectorAll('{F} .hits g[data-k=hill]')].map((g) => [g.dataset.i, g.lastElementChild.getBoundingClientRect().width]))")
                names = page.evaluate(f"[...document.querySelectorAll('{F} text')].map((t) => t.textContent)")
                wd = {names[int(i)]: w for i, w in widths.items()}
                check(page, wd['HIGH-paper'] > wd['IMPLEMENT-app'] > wd['HIGH-session-a'] > wd['LOW-x'] > wd['MED-y'],
                      f'Farm: anthomes sized by tokens since the weekly reset {wd}', failures)
                # Hover (tap on a phone) an anthome for its usage, the food inside it for its focus.
                hp = names.index('HIGH-paper')
                home = page.locator(f'{F} .hits g[data-k="hill"][data-i="{hp}"] rect').last
                food = page.locator(f'{F} .hits [data-k="food"][data-i="{hp}"]')
                if label == 'computer':
                    home.hover(position={'x': 2, 'y': 2}, force=True)
                else:
                    home.dispatch_event('click')
                info = page.locator('.hinfo').inner_text()
                check(page, 'HIGH-paper' in info and '25M tokens' in info and 'since the weekly reset' in info and 'cache reads' in info,
                      f'Farm: {"hovering" if label == "computer" else "tapping"} an anthome shows its usage {info!r}', failures)
                if label == 'computer':
                    food.hover(force=True)
                else:
                    food.dispatch_event('click')
                info = page.locator('.hinfo').inner_text()
                check(page, 'current focus' in info and 'HIGH-paper at work' in info,
                      f'Farm: {"hovering" if label == "computer" else "tapping"} the food shows its focus {info!r}', failures)
                if shots:
                    page.locator('.hinfo').scroll_into_view_if_needed()
                    page.screenshot(path=f'{shots}/{label}-scene-focus.png')
                    page.evaluate('scrollTo(0, 0)')
                n_ants = page.locator(f'{F} .ant[data-h]').count()
                check(page, n_ants == 6 + 5 + 2 + 5, f'Farm: ants on the working hills only ({n_ants})', failures)   # LOOP, HIGH, LOW, IMPLEMENT (large)
                check(page, page.locator(f'{F} [data-k="path"]').count() == 3 and page.locator(f'{F} .ant[data-p]').count() == 3 + 1 + 1,
                      'Farm: a path per pair that messaged, ants on them', failures)
                page.locator(f'{F} [data-k="path"][data-i="0"]').dispatch_event('click')
                info = page.locator('.hinfo').inner_text()
                check(page, 'HIGH-paper ↔ LOOP' in info and 'fixture message 2' in info and '1 of 3' in info,
                      f'Farm: tapping a path shows its latest message {info!r}', failures)
                if label == 'computer':
                    home.hover(position={'x': 2, 'y': 2}, force=True)
                    check(page, 'fixture message 2' in page.locator('.hinfo').inner_text(), 'Farm: a tapped tunnel stays while the mouse crosses other hills', failures)
                page.locator('.hinfo button', has_text='older').click()
                check(page, 'fixture message 1' in page.locator('.hinfo').inner_text(), 'Farm: ◀ older', failures)
                page.locator('.hinfo button', has_text='newer').click()
                check(page, 'fixture message 2' in page.locator('.hinfo').inner_text(), 'Farm: newer ▶', failures)
                if shots:
                    page.locator('.hinfo').scroll_into_view_if_needed()
                    page.screenshot(path=f'{shots}/{label}-scene-path.png')
                    page.evaluate('scrollTo(0, 0)')
                # Tapping an anthome opens "Message <agent>" (Finbar 2026-11-24): the Status box, its send and its draft (shared
                # with Status by the agent's name). Zoom, pan and redraws keep it open with the text; send reaches that agent.
                ha = names.index('HIGH-session-a')
                ha_job = next(a['job'] for a in json.loads((repo / 'state/status.json').read_text())['agents'] if a['name'] == 'HIGH-session-a')
                page.locator(f'{F} .hits g[data-k="hill"][data-i="{ha}"] rect').last.dispatch_event('click')
                mb = page.locator('.hinfo details.amsg[data-agent="HIGH-session-a"]')
                check(page, mb.count() == 1 and mb.get_attribute('open') is not None and 'Message HIGH-session-a' in mb.inner_text(),
                      'Farm: tapping an anthome opens a message box for that agent', failures)
                mb.locator('textarea').fill('from the tree')
                page.locator('.gzoom button', has_text='+').click()
                page.evaluate("""() => document.querySelector('.gview').dispatchEvent(new WheelEvent('wheel',
                    { deltaY: 120, shiftKey: true, bubbles: true, cancelable: true }))""")
                page.evaluate('window.LoopApp.route({ quiet: true })')
                page.wait_for_selector('.hinfo details.amsg[data-agent="HIGH-session-a"] textarea')
                mb = page.locator('.hinfo details.amsg[data-agent="HIGH-session-a"]')
                fits = page.evaluate("""() => { const r = document.querySelector('.hinfo details.amsg').getBoundingClientRect();
                    return r.left >= 0 && r.right <= innerWidth && document.documentElement.scrollWidth <= innerWidth; }""")
                check(page, mb.get_attribute('open') is not None and mb.locator('textarea').input_value() == 'from the tree' and fits,
                      'Farm: the message box stays open with its text through zoom, pan and a redraw, and fits the screen', failures)
                if shots:
                    page.locator('.hinfo').scroll_into_view_if_needed()
                    page.screenshot(path=f'{shots}/{label}-scene-message.png')
                    page.evaluate('scrollTo(0, 0)')
                page.goto(base + '#/status')
                page.wait_for_selector('details.amsg[data-agent="HIGH-session-a"] textarea')
                check(page, page.locator('details.amsg[data-agent="HIGH-session-a"] textarea').input_value() == 'from the tree',
                      'Farm: the draft is shared with the Status tab', failures)
                page.goto(base + '#/tree')
                page.wait_for_selector('.hinfo details.amsg[data-agent="HIGH-session-a"] textarea')
                before_msgs = set((repo / 'messages' / ha_job).glob('*.json')) if (repo / 'messages' / ha_job).exists() else set()
                page.locator('.hinfo details.amsg button.primary').click()
                page.wait_for_selector('.hinfo details.amsg .status >> text=Sent')
                sent = [json.loads(f.read_text()) for f in set((repo / 'messages' / ha_job).glob('*.json')) - before_msgs]
                check(page, len(sent) == 1 and sent[0]['to'] == 'HIGH-session-a' and sent[0]['text'] == 'from the tree',
                      f'Farm: Send from the anthome delivers to that agent {sent}', failures)
                page.locator('.gview svg').first.dispatch_event('click')          # open ground: unpin
                page.locator('.gzoom button', has_text='Reset').click()
                check(page, page.locator(f'{F} rect[fill="#686a66"]').count() > 0, 'Farm: a rock on the blocked hill', failures)
                t0 = page.locator(f'{F} .ant').first.get_attribute('transform')
                page.wait_for_timeout(400)
                check(page, page.locator(f'{F} .ant').first.get_attribute('transform') != t0, 'Farm: the ants move', failures)
                # Zoom and pan. The page itself never zooms: the view takes Ctrl+wheel (a trackpad pinch) and two fingers.
                box = page.locator('.gview').bounding_box()
                wheel = lambda x, y: page.evaluate(f"""() => {{ const v = document.querySelector('.gview');
                    const ev = new WheelEvent('wheel', {{ deltaY: -200, ctrlKey: true, clientX: {x}, clientY: {y}, bubbles: true, cancelable: true }});
                    v.dispatchEvent(ev); return ev.defaultPrevented; }}""")
                # First zoom until the view is shorter than the scene: a view taller than the scene keeps its foot on the
                # farm's floor, so a zoom there moves the view up and down by design.
                vh = vb()                                                                     # the opening view
                mid = lambda v: v[1] + v[3] / 2
                for _ in range(6):                     # until shorter than the scene: a zoom then keeps the centre still
                    a = vb()
                    wheel(box['x'] + box['width'] / 2, box['y'] + box['height'] / 2)
                    if abs(mid(vb()) - mid(a)) < 0.3 or vb()[2] < 40:
                        break
                v0 = vb()
                cx, cy = box['x'] + box['width'] * 0.3, box['y'] + box['height'] * 0.8      # a point in the farm
                world = lambda v: (v[0] + (cx - box['x']) * v[2] / box['width'], v[1] + (cy - box['y']) * v[2] / box['width'])
                took = wheel(cx, cy)
                v1 = vb()
                w0, w1 = world(v0), world(v1)
                check(page, took and v1[2] < v0[2] * 0.8 and abs(w0[0] - w1[0]) < 0.3 and abs(w0[1] - w1[1]) < 0.3,
                      f'Scene: Ctrl+wheel zooms toward the pointer, not the page {v0} -> {v1}', failures)
                took = page.evaluate("""() => { const v = document.querySelector('.gview');
                    const ev = new WheelEvent('wheel', { deltaY: 120, shiftKey: true, bubbles: true, cancelable: true });
                    v.dispatchEvent(ev); return ev.defaultPrevented; }""")
                v2 = vb()
                check(page, took and v2[0] > v1[0] and v2[1] == v1[1] and v2[2] == v1[2], f'Scene: Shift+wheel pans sideways {v1} -> {v2}', failures)
                if label == 'computer':
                    before = page.locator('.hinfo').inner_text()
                    page.mouse.move(cx, cy)
                    page.mouse.down()
                    page.mouse.move(cx + 10, cy + 60, steps=4)
                    page.mouse.up()
                    v3 = vb()
                    check(page, v3[1] < v2[1] and v3[0] < v2[0], f'Scene: a mouse drag pans (down shows what is above) {v2} -> {v3}', failures)
                    check(page, page.locator('.hinfo').inner_text() == before, 'Scene: a drag is not a tap', failures)
                else:
                    # Two fingers spreading apart: the view zooms in about their midpoint and the page does not.
                    took = page.evaluate(f"""() => {{ const v = document.querySelector('.gview'), r = v.getBoundingClientRect();
                        const t = (id, x) => new Touch({{ identifier: id, target: v, clientX: r.left + x, clientY: r.top + 100 }});
                        let prevented = true;
                        for (const [type, d] of [['touchstart', 40], ['touchmove', 60], ['touchmove', 90]]) {{
                          const ev = new TouchEvent(type, {{ touches: [t(1, 150 - d), t(2, 150 + d)], bubbles: true, cancelable: true }});
                          v.dispatchEvent(ev); prevented = prevented && ev.defaultPrevented; }}
                        v.dispatchEvent(new TouchEvent('touchend', {{ touches: [], bubbles: true, cancelable: true }}));
                        return prevented; }}""")
                    v3 = vb()
                    check(page, took and v3[2] < v2[2] * 0.6, f'Scene: two fingers pinch-zoom the view, not the page {v2} -> {v3}', failures)
                page.locator('.gzoom button', has_text='Whole tree').click()
                vt = vb()
                check(page, vt[1] < v0[1], f'Scene: "Whole tree" frames the tree above the farm {v0} -> {vt}', failures)
                page.locator('.gzoom button', has_text='Reset').click()
                check(page, all(abs(a - b) < 0.05 for a, b in zip(vb(), vh)), f'Scene: Reset goes back to the farm {vb()}', failures)
                blocked = page.evaluate(f"[...document.querySelectorAll('{F} text')].findIndex((t) => t.textContent.startsWith('HIGH-session'))")
                page.locator(f'{F} [data-k="hill"][data-i="{blocked}"]').dispatch_event('click')
                info = page.locator('.hinfo').inner_text()
                check(page, 'HIGH-session-a' in info and 'blocked' in info and 'Waiting on' in info, f'Farm: tap a blocked hill {info!r}', failures)
                check(page, narrow(), 'Scene: no sideways scroll', failures)
                if shots:
                    page.screenshot(path=f'{shots}/{label}-scene.png', full_page=True)
                if label == 'computer':
                    check(page, not page.locator('#gside').is_visible(), 'Scene: no side panel (the tree is on the page)', failures)
                page.locator('.hinfo a', has_text='Q-0001').first.click()
                page.wait_for_selector('.item-head h2')
                check(page, 'Which step size' in page.locator('.item-head h2').inner_text(), 'Farm: the item it waits on opens', failures)
                # An answer typed only in the general box: no empty per-question rows; it answers a one-question item.
                out = loop(loop_bin, repo, 'post', 'question', 'Plain question for the general box?', '--from', 'HIGH-a')
                qid = re.search(r'Q-\d{4}', out).group(0)
                page.goto(base + f'#/item/{qid}')
                page.reload()
                page.wait_for_selector('.answer textarea')
                page.locator('.answer textarea').fill('Only the general box.')
                page.locator('.answer button.primary').click()
                page.wait_for_selector('.given')
                ans = [json.loads(f.read_text()) for f in sorted((repo / 'answers' / qid).glob('*.json'))]
                got = ans[-1].get('answers') if ans else None
                check(page, got == [{'question': 0, 'asked': 'Plain question for the general box?', 'choice': None, 'text': 'Only the general box.'}],
                      f'answer from the general box only: one row for the question, no empty rows {got}', failures)
                loop(loop_bin, repo, 'pull')
                check(page, json.loads((repo / 'items' / qid / 'item.json').read_text())['status'] == 'answered',
                      'answer from the general box counts as answered', failures)
                check_collab(page, ctx, base, loop_bin, repo, tmp_l, label, shots, failures)
                check(page, not errors, f'no console errors {errors}', failures)
                ctx.close()
                check_file_links(browser, base, repo, vp, label, failures)
                check_sending(browser, base, loop_bin, tmp_l, vp, label, shots, failures)
                check_quick_answer(browser, base, loop_bin, tmp_l, vp, label, shots, failures)
                check_send_next(browser, base, loop_bin, tmp_l, vp, label, shots, failures)
                check_send_at_once(browser, base, loop_bin, tmp_l, vp, label, shots, failures)
                check_about(browser, base, loop_bin, tmp_l, vp, label, shots, failures)
                check_ai_review(browser, base, loop_bin, tmp_l, vp, label, shots, failures)
                check_topic_view(browser, base, loop_bin, tmp_l, vp, label, shots, failures)
                check_next_filter(browser, base, loop_bin, tmp_l, vp, label, shots, failures)
                check_attach_files(browser, base, loop_bin, tmp_l, vp, label, shots, failures)
                check_open_in_apps(browser, base, loop_bin, tmp_l, vp, label, shots, failures)
                check_figure_update(browser, base, loop_bin, tmp_l, vp, label, failures)
                check_section_comments(browser, base, loop_bin, tmp_l, vp, label, shots, failures)
                check_issues(browser, base, loop_bin, tmp_l, vp, label, shots, failures)
                check_research(browser, base, loop_bin, tmp_l, vp, label, shots, failures)
                check_priorities(browser, base, loop_bin, tmp_l, vp, label, shots, failures)
                check_agents(browser, base, loop_bin, tmp_l, vp, label, shots, failures)
                check_message_bar(browser, base, loop_bin, tmp_l, vp, label, shots, failures)

            ctx = browser.new_context()
            page = ctx.new_page()
            page.goto(base)
            page.wait_for_selector('.settings')
            check(page, page.locator('.settings input').count() == 3, 'no token: sign-in shown', failures)
            browser.close()
        srv.shutdown()
    print(f'{len(failures)} failure(s)')
    return 1 if failures else 0


if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    ap.add_argument('--loop', required=True)
    ap.add_argument('--graph')
    ap.add_argument('--shots')
    a = ap.parse_args()
    if a.shots:
        os.makedirs(a.shots, exist_ok=True)
    sys.exit(run(Path(a.loop).resolve(), a.graph, a.shots))
