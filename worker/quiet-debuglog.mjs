import util from 'node:util';

// Cloudflare Workers' `node:util` `debuglog` currently sets `enabled = true` unconditionally even
// when `NODE_DEBUG` is unset. `google-gax -> duplexify -> readable-stream@3.6.2` calls
// `util.debuglog('stream')`, emitting ~35-65 `STREAM: ...` console lines per Firestore RPC and
// exhausting the Workers Logs quota. Keep `debuglog` silent unless `NODE_DEBUG` explicitly opts in.
const originalDebuglog = util.debuglog;

function isSectionEnabled(section) {
  const raw = typeof process !== 'undefined' ? process.env?.NODE_DEBUG : '';
  if (!raw) return false;
  const target = String(section).toUpperCase();
  return raw
    .split(/[\s,]+/)
    .filter(Boolean)
    .some((pattern) => {
      const escaped = pattern
        .toUpperCase()
        .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
        .replace(/\*/g, '.*');
      return new RegExp(`^${escaped}$`).test(target);
    });
}

function createDisabledLogger(callback) {
  const noop = () => {};
  Object.defineProperty(noop, 'enabled', { value: false, enumerable: true, configurable: true });
  if (typeof callback !== 'function') {
    return noop;
  }
  let replaced = false;
  const lazy = () => {
    if (!replaced) {
      replaced = true;
      callback(noop);
    }
  };
  Object.defineProperty(lazy, 'enabled', { value: false, enumerable: true, configurable: true });
  return lazy;
}

function quietDebuglog(section, callback) {
  if (isSectionEnabled(section)) {
    return originalDebuglog.call(util, section, callback);
  }
  return createDisabledLogger(callback);
}

util.debuglog = quietDebuglog;
if (typeof util.debug === 'function') {
  util.debug = quietDebuglog;
}
