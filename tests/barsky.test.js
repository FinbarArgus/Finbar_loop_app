// Unit tests for scene.js barSky (the header bar's sun, moon and cloud): node --test tests/barsky.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../scene.js');

test('the header bar\'s sky: the sun with the weekly %, the moon at night, faded with "?" when stale, the cloud with the 5-hour %', () => {
  assert.equal(S.barSky(null, null), '');
  assert.equal(S.barSky({ pct: null }, { pct: null }), '');
  const day = S.barSky({ pct: 62.4 }, { pct: 40 });
  assert.match(day, /class="barsun"/);
  assert.doesNotMatch(day, /barmoon|opacity/);
  assert.match(day, />62%</);
  assert.match(day, /class="barcloud"/);
  assert.match(day, />40%</);
  assert.match(day, /aria-label="weekly usage 62%, 5-hour usage 40%"/);
  const night = S.barSky({ pct: 97 }, null);
  assert.match(night, /class="barmoon"/);
  assert.doesNotMatch(night, /barsun|barcloud/);
  assert.match(S.barSky({ pct: 20, held: true }, null), /class="barmoon"/);
  const stale = S.barSky({ pct: 50, stale: true }, null);
  assert.match(stale, /class="barsun" opacity="0.5"/);
  assert.match(stale, />50%\?</);
  const cloudOnly = S.barSky(null, { pct: 12 });
  assert.match(cloudOnly, /barcloud/);
  assert.doesNotMatch(cloudOnly, /barsun|barmoon/);
  const width = (svg) => +svg.match(/width="([\d.]+)"/)[1];
  assert.ok(width(day) > width(night) && width(day) < 120, String(width(day)));
  // A phone's bar: the same figures one above the other, narrow enough to fit beside the tabs.
  const phone = S.barSky({ pct: 62.4 }, { pct: 100 }, true);
  assert.match(phone, /barsun/);
  assert.match(phone, /barcloud/);
  assert.match(phone, />62%</);
  assert.match(phone, />100%</);
  const ys = [...phone.matchAll(/<text[^>]* y="([\d.]+)"/g)].map((m) => +m[1]);
  assert.ok(ys.length === 2 && ys[1] - ys[0] >= 10, String(ys));
  assert.ok(width(phone) <= 40, String(width(phone)));
});
