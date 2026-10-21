/**
 * Built-in extension library loaded from a cloned source repository.
 *
 * Some extensions (notably TurboWarp's `tw`) appear in a project's
 * `project.extensions` as a bare id with **no URL and no embedded source**
 * (they are baked into the editor). The only way to render their blocks is to
 * read their canonical source from a cloned copy of the editor's extension
 * library and register the block definitions.
 *
 * This module reads from the `extensions/turbowarp` git submodule (TurboWarp's
 * `scratch-vm` repo, sparse-checked-out to `src/extensions`), evaluates each
 * built-in extension's `getInfo()` with a tiny CommonJS shim, and registers the
 * result via `registerExtensionInfo`. It is intentionally I/O-light: it only
 * touches files inside the checked-out submodule, never the network.
 *
 * @module builtins
 */
import { promises as fs, readFileSync, existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { registerExtensionInfo } from 'parse-sb3-blocks';

const fsSync = { readFileSync, existsSync, readdirSync };
const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** Marker that identifies a checked-out TurboWarp extension library. */
const SUBMODULE_MARKER = path.join('extensions', 'turbowarp', 'src', 'extensions');
/** How far up the tree to look for the submodule before giving up. */
const MAX_UPWARD_DEPTH = 8;

/**
 * Walk upward from `startDir` looking for `marker` under some ancestor.
 * @returns {string|null} the ancestor containing the marker, or null.
 */
function findUpward(startDir, marker) {
  let dir = startDir;
  for (let depth = 0; depth < MAX_UPWARD_DEPTH; depth++) {
    try {
      if (fsSync.existsSync(path.join(dir, marker))) return dir;
    } catch {
      /* keep looking */
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

/**
 * Locate the checked-out TurboWarp extension library, in priority order:
 *   1. `GIT_PALETTE_TW_LIB` env var (explicit override)
 *   2. walk upward from this module — works in the source tree, under
 *      node_modules, and in palette-git's vendored tools/scratch-toolchain
 *   3. process.cwd()/extensions/turbowarp (legacy: repo root as cwd)
 * @returns {string|null} submodule root, or null when absent.
 */
export function findTurbowarpLib() {
  const override = process.env.GIT_PALETTE_TW_LIB;
  if (override && fsSync.existsSync(path.join(override, 'src', 'extensions'))) {
    return override;
  }
  const ancestor = findUpward(__dirname, SUBMODULE_MARKER);
  if (ancestor) {
    return path.join(ancestor, 'extensions', 'turbowarp');
  }
  const cwdCandidate = path.resolve(process.cwd(), 'extensions', 'turbowarp');
  if (fsSync.existsSync(path.join(cwdCandidate, 'src', 'extensions'))) {
    return cwdCandidate;
  }
  return null;
}

/**
 * Register every built-in extension found under the submodule's
 * `src/extensions/<dir>/index.js`. Each is evaluated in isolation; failures are
 * swallowed (one bad extension must not sink the rest).
 *
 * @returns {string[]} extension ids that were successfully registered.
 */
export function registerTurbowarpBuiltins() {
  const repo = findTurbowarpLib();
  if (!repo) return [];
  const extDir = path.join(repo, 'src', 'extensions');
  const registered = [];
  let entries;
  try {
    entries = fsSync.readdirSync(extDir, { withFileTypes: true });
  } catch {
    return [];
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const indexFile = path.join(extDir, entry.name, 'index.js');
    if (!fsSync.existsSync(indexFile)) continue;
    try {
      const mod = withNoopTimers(() => loadExtension(indexFile, repo));
      const info = withNoopTimers(() => extractInfo(mod));
      if (!info || !info.id || !Array.isArray(info.blocks)) continue;
      registerExtensionInfo(info, { url: `builtin:turbowarp/${info.id}` });
      registered.push(info.id);
    } catch (e) {
      // best-effort: skip extensions whose source can't be evaluated standalone
      continue;
    }
  }
  return registered;
}

/**
 * Run `fn` with the global timer functions temporarily swapped for no-ops.
 * Extension sources are evaluated only to read their static `getInfo()`
 * descriptor; any `setTimeout`/`setInterval` they schedule at load time must
 * NOT be left dangling in the host event loop (that would keep this one-shot
 * CLI from exiting). Timers are restored afterwards.
 */
function withNoopTimers(fn) {
  const saved = {
    setTimeout: globalThis.setTimeout,
    setInterval: globalThis.setInterval,
    setImmediate: globalThis.setImmediate,
    clearTimeout: globalThis.clearTimeout,
    clearInterval: globalThis.clearInterval,
  };
  globalThis.setTimeout = (() => 0);
  globalThis.setInterval = (() => 0);
  globalThis.setImmediate = (() => 0);
  globalThis.clearTimeout = (() => {});
  globalThis.clearInterval = (() => {});
  try {
    return fn();
  } finally {
    Object.assign(globalThis, saved);
  }
}

/** @param {string} file @param {string} repo @returns {any} module.exports */
function loadExtension(file, repo) {
  const code = fsSync.readFileSync(file, 'utf8');
  const module = { exports: {} };
  // eslint-disable-next-line no-new-func
  const fn = new Function('require', 'module', 'exports', code);
  const req = (reqPath) => {
    if (reqPath === 'format-message') {
      return (o) => (typeof o === 'string' ? o : o && o.default !== undefined ? o.default : o);
    }
    if (/cast(\.js)?$/.test(reqPath)) return {};
    const resolved = reqPath.startsWith('.')
      ? path.resolve(path.dirname(file), reqPath)
      : path.resolve(repo, 'src', reqPath);
    const f = /\.js$/.test(resolved) ? resolved : `${resolved}.js`;
    return loadFile(f, repo);
  };
  fn(req, module, module.exports);
  return module.exports;
}

const fileCache = new Map();
function loadFile(absPath, repo) {
  if (fileCache.has(absPath)) return fileCache.get(absPath);
  const code = fsSync.readFileSync(absPath, 'utf8');
  const module = { exports: {} };
  // eslint-disable-next-line no-new-func
  const fn = new Function('require', 'module', 'exports', code);
  fn(req2(repo, absPath), module, module.exports);
  fileCache.set(absPath, module.exports);
  return module.exports;
}
function req2(repo, fromFile) {
  return (reqPath) => {
    if (reqPath === 'format-message') {
      return (o) => (typeof o === 'string' ? o : o && o.default !== undefined ? o.default : o);
    }
    if (/cast(\.js)?$/.test(reqPath)) return {};
    const resolved = reqPath.startsWith('.')
      ? path.resolve(path.dirname(fromFile), reqPath)
      : path.resolve(repo, 'src', reqPath);
    const f = /\.js$/.test(resolved) ? resolved : `${resolved}.js`;
    return loadFile(f, repo);
  };
}

/** @param {any} mod @returns {object|null} a getInfo descriptor */
function extractInfo(mod) {
  if (!mod) return null;
  try {
    if (typeof mod === 'function') {
      const inst = new mod({});
      return inst && inst.getInfo ? inst.getInfo() : null;
    }
    if (mod && typeof mod.getInfo === 'function') return mod.getInfo();
    if (mod && mod.id && Array.isArray(mod.blocks)) return mod;
  } catch {
    return null;
  }
  return null;
}
