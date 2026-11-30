"""Time the Later button against a fake GitHub API with a delay per request and a longer one per write.

    python tests/later_speed.py --loop <data repo>/bin/loop [--delay 0.15] [--put-delay 1.0] [--shots DIR]

Uses app_check's fixture repo. Prints the time from a click on Later (and then Move to Now) to the card leaving
the list, and the API requests made in that time. With --shots, saves the Later button at rest and hovered.
"""
import argparse
import asyncio
import os
import sys
import tempfile
import time
from pathlib import Path

from playwright.async_api import async_playwright

sys.path.insert(0, str(Path(__file__).resolve().parent))
from app_check import APP, CHROME, fake_github, make_fixture, serve  # noqa: E402


async def run(loop_bin, delay, put_delay, shots, width):
    with tempfile.TemporaryDirectory(dir=os.environ.get('TMPDIR')) as t:
        repo = make_fixture(loop_bin, Path(t), None)
        srv = serve(APP)
        base = f'http://127.0.0.1:{srv.server_address[1]}/index.html'
        fake = fake_github(repo)
        count = [0]

        async def slow(route):
            count[0] += 1
            await asyncio.sleep(put_delay if route.request.method == 'PUT' else delay)
            await fake(route)

        async with async_playwright() as p:
            browser = await p.chromium.launch(executable_path=CHROME if Path(CHROME).exists() else None)
            ctx = await browser.new_context(viewport={'width': width, 'height': 900})
            await ctx.add_init_script("localStorage.setItem('loop.token','test-token');localStorage.setItem('loop.repo','me/loop');")
            await ctx.route('https://api.github.com/**', slow)
            page = await ctx.new_page()
            await page.goto(base + '#/list/question')
            await page.wait_for_selector('.card .laterbtn')
            await page.wait_for_timeout(1500)
            btn = page.locator('.card', has_text='A low one').locator('.laterbtn')
            if shots:
                card = page.locator('.card', has_text='A low one')
                await page.mouse.move(0, 0)
                await card.screenshot(path=f'{shots}/later-rest.png')
                await btn.hover()
                await page.wait_for_timeout(300)
                await card.screenshot(path=f'{shots}/later-hover.png')
            rows = []
            for name, href in (('Later', '#/list/question'), ('Move to Now', '#/list/question/later')):
                await page.goto(base + href)
                await page.wait_for_selector('.card:has-text("A low one") .laterbtn')
                await page.wait_for_timeout(1500)
                count[0] = 0
                t0 = time.perf_counter()
                await page.locator('.card', has_text='A low one').locator('.laterbtn').click()
                await page.wait_for_selector('.card:has-text("A low one")', state='detached')
                ms = (time.perf_counter() - t0) * 1000
                rows.append((name, ms, count[0]))
                print(f'{name:12s} {ms:7.0f} ms  {count[0]:3d} requests before it moved')
                await page.wait_for_timeout(put_delay * 1000 + 1500)       # let the save finish
            await browser.close()
        srv.shutdown()
        return rows


if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    ap.add_argument('--loop', required=True)
    ap.add_argument('--delay', type=float, default=0.15, help='seconds per GET')
    ap.add_argument('--put-delay', type=float, default=1.0, help='seconds per write (a GitHub contents PUT)')
    ap.add_argument('--shots')
    ap.add_argument('--width', type=int, default=390)
    a = ap.parse_args()
    asyncio.run(run(a.loop, a.delay, a.put_delay, a.shots, a.width))
