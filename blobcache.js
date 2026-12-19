// Files beside items (figures, PDFs, attachments), loaded once per version. A file is kept under the blob sha it had
// in the tree when it was loaded; once a newer tree gives it another sha (`loop update` replaced the figure under the
// same name), the next get() loads it again and revokes the old object URL. Loaded in the browser (window.LoopBlobs)
// and by Node (tests/blobcache.test.js).
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.LoopBlobs = api;
})(typeof self !== 'undefined' ? self : this, function () {
  // load(p) -> Promise<{ file, url }>; version(p) -> the file's blob sha in the current tree, or undefined when the
  // tree does not list it (then a loaded copy is kept); revoke(url) frees an object URL.
  function create({ load, version, revoke }) {
    const cache = new Map();   // path -> { v, promise, ready }
    const current = (p) => {
      const c = cache.get(p);
      const v = version(p);
      return c && (v === undefined || c.v === v) ? c : null;
    };
    function get(p) {
      const c = current(p);
      if (c) return c.promise;
      const old = cache.get(p);
      if (old && old.ready) revoke(old.ready.url);
      const e = { v: version(p) };
      e.promise = load(p).then((f) => { e.ready = f; return f; });
      cache.set(p, e);
      return e.promise;
    }
    // The loaded { file, url } of the file's current version, without waiting (a tap opens it at once).
    const ready = (p) => (current(p) || {}).ready;
    const drop = (p) => { cache.delete(p); };
    return { get, ready, drop };
  }
  return { create };
});
