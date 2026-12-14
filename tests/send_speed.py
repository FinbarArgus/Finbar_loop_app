"""Time Send review and Next on a ledger-sized repo, against a fake GitHub API with a delay per request.

    python tests/send_speed.py --ledger <data repo checkout> --tree tree.json --index index.json [--cpu 4]

tree.json and index.json are the live ledger's (gh api repos/<repo>/git/trees/main?recursive=1, and index.json raw),
so the tree and index are the real size; files are read from the checkout, and writes stay in memory. A request
costs --delay s plus its size at --bw bytes/s; a write costs --put-delay s. --cpu slows the page's CPU (a phone is
about 4x). Prints, for Send review (click to "Sent.") and for Next (click to the next item's header), the time,
the requests in order with their start times, and the main-thread script time.
"""
import argparse
import asyncio
import base64
import hashlib
import json
import sys
import time
from pathlib import Path
from urllib.parse import unquote, urlparse

from playwright.async_api import async_playwright

sys.path.insert(0, str(Path(__file__).resolve().parent))
from app_check import APP, CHROME, blob_sha, serve  # noqa: E402


def fake_ledger(ledger, tree, index_text, delay, bw, put_delay, log):
    written = {}
    blobs = {b['path']: b for b in tree['tree'] if b['type'] == 'blob'}

    def tree_body():
        return json.dumps({'sha': hashlib.sha1(str(sorted(written)).encode()).hexdigest(), 'tree': list(blobs.values())})

    async def handle(route):
        req = route.request
        u = urlparse(req.url)
        parts = [unquote(p) for p in u.path.split('/')]
        t0 = time.perf_counter()
        if '/git/trees/' in u.path:
            body, status = tree_body().encode(), 200
        elif len(parts) > 4 and parts[4] == 'contents':
            rel = '/'.join(parts[5:])
            if req.method == 'PUT':
                data = base64.b64decode(json.loads(req.post_data)['content'])
                written[rel] = data
                blobs[rel] = {'path': rel, 'type': 'blob', 'sha': blob_sha(data)}
                await asyncio.sleep(put_delay)
                log.append((t0, 'PUT', rel, len(data)))
                return await route.fulfill(status=201, content_type='application/json',
                                           body=json.dumps({'content': {'path': rel, 'sha': blob_sha(data)}}))
            if rel == 'index.json':
                body = index_text.encode()
            elif rel in written:
                body = written[rel]
            elif (ledger / rel).is_file():
                body = (ledger / rel).read_bytes()
            else:
                body = None
            status = 200 if body is not None else 404
            body = body if body is not None else b'{}'
        else:
            body, status = b'{}', 404
        await asyncio.sleep(delay + len(body) / bw)
        log.append((t0, req.method, u.path.split('/contents/')[-1].split('/git/')[-1][:70], len(body)))
        await route.fulfill(status=status, body=body, content_type='application/json')
    return handle


async def script_ms(cdp):
    m = {x['name']: x['value'] for x in (await cdp.send('Performance.getMetrics'))['metrics']}
    return m['ScriptDuration'] * 1000


def print_profile(prof, top=12):
    """The functions with the most self time (ms), from a CDP CPU profile."""
    nodes = {n['id']: n for n in prof['nodes']}
    dt = dict.fromkeys(nodes, 0)
    for sid, d in zip(prof['samples'], prof['timeDeltas']):
        dt[sid] += d / 1000
    by = {}
    for i, n in nodes.items():
        f = n['callFrame']
        k = f"{f['functionName'] or '(anon)'} {f['url'].split('/')[-1]}:{f['lineNumber'] + 1}"
        by[k] = by.get(k, 0) + dt[i]
    for k, v in sorted(by.items(), key=lambda x: -x[1])[:top]:
        print(f'    {v:7.0f} ms  {k}')


async def run(a):
    tree = json.loads(Path(a.tree).read_text())
    index_text = Path(a.index).read_text()
    index = json.loads(index_text)
    item = a.item or next(x['id'] for x in index['items'] if x.get('kind') == 'review' and x.get('status') == 'open'
                          and not x.get('bundle') and (Path(a.ledger) / 'items' / x['id'] / 'item.json').is_file())
    srv = serve(APP)
    base = f'http://127.0.0.1:{srv.server_address[1]}/index.html'
    log = []
    async with async_playwright() as p:
        browser = await p.chromium.launch(executable_path=CHROME if Path(CHROME).exists() else None)
        ctx = await browser.new_context(viewport={'width': a.width, 'height': 900})
        await ctx.add_init_script("localStorage.setItem('loop.token','test-token');localStorage.setItem('loop.repo','me/loop');")
        await ctx.route('https://api.github.com/**', fake_ledger(Path(a.ledger), tree, index_text, a.delay, a.bw, a.put_delay, log))
        page = await ctx.new_page()
        cdp = await ctx.new_cdp_session(page)
        await cdp.send('Performance.enable')
        await cdp.send('Emulation.setCPUThrottlingRate', {'rate': a.cpu})
        await page.goto(base + '#/list')             # opened from the list, as Finbar does: the tree is loaded first
        await page.wait_for_selector('.card')
        await page.evaluate(f"location.hash = '#/item/{item}'")
        await page.wait_for_selector(f'.item-head .id >> text={item}')
        await page.wait_for_timeout(3000)

        async def timed(name, act, done):
            log.clear()
            if a.profile:
                await cdp.send('Profiler.enable')
                await cdp.send('Profiler.start')
            s0 = await script_ms(cdp)
            t0 = time.perf_counter()
            await act()
            await done()
            ms = (time.perf_counter() - t0) * 1000
            s1 = await script_ms(cdp)
            if a.profile:
                print_profile((await cdp.send('Profiler.stop'))['profile'])
            print(f'\n{name}: {ms:.0f} ms, script {s1 - s0:.0f} ms, {len(log)} requests')
            for t, m, path, n in sorted(log):
                print(f'  +{(t - t0) * 1000:6.0f} ms {m:4s} {path} ({n // 1024} KB)')
            await page.wait_for_timeout(3000)

        async def send():
            await page.locator('section.answer .choices button').first.click()
            await page.locator('section.answer button.primary', has_text='Send review').click()
        await timed(f'Send review on {item}', send, lambda: page.wait_for_selector('section.answer .after >> text=Sent.'))
        nxt = await page.locator('section.answer .after a.next').get_attribute('href')
        target = nxt.split('/')[-1]
        await timed(f'Next ({target})', lambda: page.locator('section.answer .after a.next').click(),
                    lambda: page.wait_for_selector(f'.item-head .id >> text={target}'))
        await browser.close()
    srv.shutdown()


if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    ap.add_argument('--ledger', required=True)
    ap.add_argument('--tree', required=True)
    ap.add_argument('--index', required=True)
    ap.add_argument('--item')
    ap.add_argument('--delay', type=float, default=0.12)
    ap.add_argument('--bw', type=float, default=3e6)
    ap.add_argument('--put-delay', type=float, default=1.0)
    ap.add_argument('--cpu', type=float, default=4)
    ap.add_argument('--width', type=int, default=400)
    ap.add_argument('--profile', action='store_true', help='print the functions with the most self time')
    asyncio.run(run(ap.parse_args()))
