// Unit tests for blobcache.js (files beside items, one load per version): node --test tests/blobcache.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const B = require('../blobcache.js');

function setup() {
  const shas = new Map([['items/R-0522/speedup_main.png', 'sha1']]);
  const loads = [];
  const revoked = [];
  const cache = B.create({
    load: async (p) => { loads.push(p); return { file: p, url: `blob:${loads.length}` }; },
    version: (p) => shas.get(p),
    revoke: (u) => revoked.push(u),
  });
  return { shas, loads, revoked, cache };
}
const P = 'items/R-0522/speedup_main.png';

test('an unchanged file is loaded once', async () => {
  const { loads, cache } = setup();
  assert.equal((await cache.get(P)).url, 'blob:1');
  assert.equal((await cache.get(P)).url, 'blob:1');
  assert.equal(cache.ready(P).url, 'blob:1');
  assert.equal(loads.length, 1);
});

test('a figure replaced under the same name is loaded again and the old URL revoked', async () => {
  const { shas, loads, revoked, cache } = setup();
  await cache.get(P);
  shas.set(P, 'sha2');                          // a newer tree: `loop update` replaced speedup_main.png
  assert.equal(cache.ready(P), undefined);      // the old picture is not offered as ready
  assert.equal((await cache.get(P)).url, 'blob:2');
  assert.deepEqual(revoked, ['blob:1']);
  assert.equal(loads.length, 2);
});

test('a file the tree does not list keeps its loaded copy; drop forgets it', async () => {
  const { shas, loads, cache } = setup();
  await cache.get(P);
  shas.delete(P);
  await cache.get(P);
  assert.equal(loads.length, 1);
  cache.drop(P);
  await cache.get(P);
  assert.equal(loads.length, 2);
});
