/**
 * The palette tree: the on-disk, git-stored representation of a project.
 *
 * Mapping rules (see PLAN.md §2):
 *
 * - `.palette/project.json` — authoritative data, pretty-printed, key order
 *   preserved from the source so diffs stay tight.
 * - `roles/<name>/{<name>.sb, costumes/*, sounds/*}` — one folder per target;
 *   the stage always lives in `roles/stage/`.
 * - Assets use **readable names** (`costume.name` + the md5ext suffix), with
 *   `-2/-3` disambiguation on collisions; `.palette/assets.json` maps every
 *   `md5ext` back to its tree file so export stays lossless.
 *
 * @module tree
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { snippetsToText } from './text.js';

/** Top-level directory holding all targets. */
export const ROLES_DIR = 'roles';
/** Palette metadata directory. */
export const PALETTE_DIR = '.palette';
/** Stage target folder name. */
export const STAGE_NAME = 'stage';
export const COSTUME_DIR = 'costumes';
export const SOUND_DIR = 'sounds';

export const TYPE_FILE = 'type.json';
export const META_FILE = 'meta.json';
export const PROJECT_FILE = 'project.json';
export const ASSET_MAP_FILE = 'assets.json';
export const POSITIONS_FILE = 'block-positions.json';
export const DEPS_FILE = '.scratchdeps';

/**
 * One generated tree file.
 *
 * @typedef {object} TreeFile
 * @property {string} rel - Path relative to the repo root (uses `/`).
 * @property {string | Uint8Array} content - Text content or asset bytes.
 */

/**
 * Build the full palette tree for a project. Every file the tree needs is
 * returned here; callers write them to disk (repo root) or a temp dir.
 *
 * @param {object} json - Parsed project.json.
 * @param {Map<string, Uint8Array>} assets - sb3 assets keyed by md5ext.
 * @param {object} [options]
 * @param {string} [options.name] - Project name (for meta.json).
 * @param {string} [options.source] - Origin of the sb3 (for meta.json).
 * @param {string} [options.depsText] - Pre-rendered `.scratchdeps` content.
 * @param {string} [options.language='en'] - Block language for .sb files.
 * @param {object} [options.sbTexts] - Per-target palette-sb texts (ARRAY,
 *   index-aligned to `json.targets`). These payloads are the ONLY source of
 *   blocks on export; `project.json` stores the non-block skeleton.
 * @param {object} [options.sbSnippets] - Legacy per-target scratchblocks
 *   snippets, used only when `sbTexts` is absent.
 * @returns {TreeFile[]}
 */
export function buildTree(
  json,
  assets,
  { name = 'untitled', source = '', depsText = '', language = 'en', sbTexts, sbSnippets } = {},
) {
  const files = [];
  const assetMap = {};

  files.push({
    rel: fileInPalette(TYPE_FILE),
    content: JSON.stringify({ type: 'project' }) + '\n',
  });
  files.push({
    rel: fileInPalette(META_FILE),
    content:
      JSON.stringify(
        {
          name,
          source,
          importedAt: new Date().toISOString(),
          tool: 'git-palette',
        },
        null,
        2,
      ) + '\n',
  });
  // Blocks live exclusively in the `.sb` payloads. Keeping them out of
  // project.json avoids duplicate sources of truth and block-level JSON merge
  // conflicts; export restores them verbatim from the payloads.
  files.push({
    rel: fileInPalette(PROJECT_FILE),
    content: prettyJson({
      ...json,
      targets: (json.targets || []).map((target) => ({ ...target, blocks: {} })),
    }),
  });

  // Assign folder names for every target (stage first, then layer order).
  const dirs = assignTargetDirs(json);

  const usedNames = new Set(); // `${targetDir}/${kind}/${name}` — per folder.
  ((json && json.targets) || []).forEach((target, targetIndex) => {
    const dir = dirs.get(target);
    // Index-aligned lookup: never keyed by name (identically-named sprites
    // would otherwise clobber each other and lose one sprite's blocks).
    const sbText =
      typeof sbTexts?.[targetIndex] === 'string'
        ? sbTexts[targetIndex]
        : snippetsToText(sbSnippets?.[targetIndex]);
    files.push({
      rel: [ROLES_DIR, dir, `${dir}.sb`].join('/'),
      content: sbText,
    });

    for (const asset of target.costumes || []) {
      const entry = addAsset(
        assetMap,
        usedNames,
        dir,
        'costume',
        asset.md5ext,
        asset.name,
        assets.get(asset.md5ext),
      );
      if (entry)
        files.push({
          rel: entry.rel,
          content: entry.bytes,
        });
    }
    for (const asset of target.sounds || []) {
      const entry = addAsset(
        assetMap,
        usedNames,
        dir,
        'sound',
        asset.md5ext,
        asset.name,
        assets.get(asset.md5ext),
      );
      if (entry)
        files.push({
          rel: entry.rel,
          content: entry.bytes,
        });
    }
  });

  files.push({
    rel: fileInPalette(ASSET_MAP_FILE),
    content: prettyJson(assetMap),
  });
  if (depsText) files.push({ rel: DEPS_FILE, content: depsText });

  return files;
}

/**
 * Read the palette tree back into {json, assets} ready for zipping into an
 * sb3. Validates that every referenced asset exists and that its content
 * still matches the md5ext (content-addressing guarantee).
 *
 * @param {string} treeRoot - Directory holding `.palette/` and `roles/`.
 * @param {object} [options]
 * @param {boolean} [options.requireDeps=true] - Require `.scratchdeps` when
 *   the project declares extensions.
 * @returns {Promise<{ json: object, assets: Map<string, Uint8Array>, warnings: string[] }>}
 */
export async function readTree(treeRoot, { requireDeps = true } = {}) {
  const warnings = [];
  const jsonPath = path.join(treeRoot, PALETTE_DIR, PROJECT_FILE);
  const mapPath = path.join(treeRoot, PALETTE_DIR, ASSET_MAP_FILE);

  let jsonText;
  let mapText;
  try {
    [jsonText, mapText] = await Promise.all([
      fs.readFile(jsonPath, 'utf8'),
      fs.readFile(mapPath, 'utf8'),
    ]);
  } catch (err) {
    throw new Error(
      `Not a palette tree: missing ${mapPath} or ${jsonPath} (${err.message})`,
    );
  }
  const json = JSON.parse(jsonText);
  const assetMap = JSON.parse(mapText);
  if (json === null || typeof json !== 'object' || !Array.isArray(json.targets)) {
    throw new Error(
      `Malformed ${PALETTE_DIR}/${PROJECT_FILE}: expected an object with a "targets" array`,
    );
  }

  const assets = new Map();
  for (const target of json.targets) {
    for (const asset of target.costumes || []) {
      await loadAsset(target, asset, 'costume', assetMap, treeRoot, assets, warnings);
    }
    for (const asset of target.sounds || []) {
      await loadAsset(target, asset, 'sound', assetMap, treeRoot, assets, warnings);
    }
  }

  // Warn about tree files that nothing references (things the pack omits).
  // Entries are validated through safeAssetRel: a hand-edited asset map that
  // escapes the tree fails here instead of silently pointing the scan (and
  // the exporter) outside the repository.
  const referenced = new Set(
    Object.values(assetMap).map((e) => safeAssetRel(e)),
  );
  warnings.push(
    ...(await collectUnreferenced(treeRoot, referenced)),
  );

  return { json, assets, warnings };
}

/* ----------------------------------------------------------------- helpers */

/**
 * Resolve and load a single asset entry from the tree.
 *
 * @param {object} target
 * @param {object} asset - A costume/sound entry (has name + md5ext).
 * @param {'costume' | 'sound'} kind
 * @param {object} assetMap
 * @param {string} treeRoot
 * @param {Map<string, Uint8Array>} assets
 * @param {string[]} warnings
 */
async function loadAsset(
  target,
  asset,
  kind,
  assetMap,
  treeRoot,
  assets,
  warnings,
) {
  const { md5ext, name } = asset;
  if (!md5ext) {
    warnings.push(
      `role "${target.name}": asset "${name}" has no md5ext — skipped`,
    );
    return;
  }
  const entry = assetMap[md5ext];
  if (!entry) {
    throw new Error(
      `Asset ${md5ext} ("${name}" in ${kind} of ${target.name}) is not in ` +
        `${PALETTE_DIR}/${ASSET_MAP_FILE}. Did someone edit the tree by hand? ` +
        `Re-import the project to rebuild the mapping.`,
    );
  }
  const rel = safeAssetRel(entry);
  const filePath = path.join(treeRoot, rel);
  let bytes;
  try {
    bytes = await fs.readFile(filePath);
  } catch {
    throw new Error(
      `Missing asset file for ${md5ext}: ${rel}. ` +
        `Pack the project again after re-importing.`,
    );
  }
  const digest = createHash('md5').update(bytes).digest('hex');
  const expected = md5ext.split('.')[0];
  if (expected && /^[0-9a-f]{32}$/.test(expected)) {
    if (digest !== expected) {
      throw new Error(
        `Content mismatch for ${rel}: file md5 ${digest} ≠ ${expected} ` +
          `(md5ext of "${name}"). The asset was modified; re-import to fix.`,
      );
    }
  } else {
    warnings.push(
      `asset "${name}": md5ext "${md5ext}" has no verifiable 32-hex prefix — content not checked`,
    );
  }
  assets.set(md5ext, bytes);
}

/**
 * Build the `roles/<target>/<kind>/<name>` relative path for an assetMap
 * entry, refusing anything that would escape the tree.
 *
 * `.palette/assets.json` is plain data a user (or a merge) can edit; without
 * this validation an entry like {target: "../../..", name: "x"} made the
 * exporter read files OUTSIDE the repo and pack them into the .sb3.
 *
 * @param {object} entry - An assetMap value ({target, kind, name}).
 * @returns {string} the validated relative path
 */
function safeAssetRel(entry) {
  const target = sanitizeName(entry.target ?? '');
  const name = String(entry.name ?? '');
  // The name must be a plain file name: no path separators, no . / ..
  if (!name || name !== path.basename(name) || name === '.' || name === '..') {
    throw new Error(
      `asset map entry has an unsafe file name ${JSON.stringify(entry.name)} — ` +
        're-import the project to rebuild it',
    );
  }
  const rel = pathKey({ ...entry, target });
  const normalized = path.posix.normalize(rel);
  if (
    !normalized.startsWith(`${ROLES_DIR}/`) ||
    normalized.split('/').includes('..')
  ) {
    throw new Error(
      `asset map entry escapes the tree: ${JSON.stringify(entry)} — ` +
        're-import the project to rebuild it',
    );
  }
  return normalized;
}

/** @param {object} assetMapEntry @returns {string} */
function pathKey(assetMapEntry) {
  return `${ROLES_DIR}/${assetMapEntry.target}/${kindDir(assetMapEntry.kind)}/${assetMapEntry.name}`;
}

function kindDir(kind) {
  return kind === 'sound' ? SOUND_DIR : COSTUME_DIR;
}

/**
 * Scan the tree for asset files that are not referenced by assetMap and flag
 * them (they will not be packed).
 *
 * @param {string} treeRoot
 * @param {Set<string>} referenced - Relative paths registered in assetMap.
 * @returns {Promise<string[]>}
 */
async function collectUnreferenced(treeRoot, referenced) {
  const warnings = [];
  const roles = path.join(treeRoot, ROLES_DIR);
  let dirs = [];
  try {
    dirs = await fs.readdir(roles, { withFileTypes: true });
  } catch {
    return warnings;
  }
  for (const dir of dirs) {
    if (!dir.isDirectory()) continue;
    for (const kind of [COSTUME_DIR, SOUND_DIR]) {
      const kindPath = path.join(roles, dir.name, kind);
      let names = [];
      try {
        names = await fs.readdir(kindPath);
      } catch {
        continue;
      }
      for (const n of names) {
        const rel = `${ROLES_DIR}/${dir.name}/${kind}/${n}`;
        if (!referenced.has(rel)) {
          warnings.push(`unreferenced tree file (not packed): ${rel}`);
        }
      }
    }
  }
  return warnings;
}

/**
 * Deterministically assign each target a folder name: the stage is `stage`,
 * sprites use their sanitised name, and collisions (a sprite literally named
 * "stage", or duplicate sprite names) get `-2`, `-3`...
 *
 * @param {object} json
 * @returns {Map<object, string>}
 */
export function assignTargetDirs(json) {
  const dirs = new Map();
  const used = new Set();
  for (const target of (json && json.targets) || []) {
    const base = target.isStage ? STAGE_NAME : sanitizeName(target.name);
    let dir = base;
    let i = 2;
    while (used.has(dir)) dir = `${base}-${i++}`;
    used.add(dir);
    dirs.set(target, dir);
  }
  return dirs;
}

/**
 * Add one asset to the tree: pick a collision-free readable filename, register
 * it in assetMap, and return the file to write.
 *
 * @param {object} assetMap - Being built.
 * @param {Set<string>} usedNames - `${targetDir}/${kind}/${name}` keys.
 * @param {string} targetDir
 * @param {'costume' | 'sound'} kind
 * @param {string} md5ext
 * @param {string} rawName - The `name` field from project.json.
 * @param {Uint8Array | undefined} bytes
 * @returns {{ rel: string, bytes: Uint8Array } | null}
 */
function addAsset(assetMap, usedNames, targetDir, kind, md5ext, rawName, bytes) {
  if (!md5ext) return null;
  if (!bytes)
    throw new Error(
      `sb3 is missing asset ${md5ext} (${rawName}) referenced by project.json`,
    );

  const ext = md5ext.split('.').slice(1).join('.') || 'bin';
  let stem = sanitizeName(String(rawName ?? 'asset'));
  if (stem.toLowerCase().endsWith('.' + ext.toLowerCase())) {
    stem = stem.slice(0, -(ext.length + 1));
  }
  if (!stem) stem = 'asset';

  let name = `${stem}.${ext}`;
  let n = 2;
  while (usedNames.has(`${targetDir}/${kind}/${name}`)) {
    name = `${stem}-${n++}.${ext}`;
  }
  usedNames.add(`${targetDir}/${kind}/${name}`);
  assetMap[md5ext] = { target: targetDir, kind, name };
  return { rel: [ROLES_DIR, targetDir, kindDir(kind), name].join('/'), bytes };
}

/**
 * Make a name safe for use as a directory or file name.
 *
 * Besides the illegal characters, this rejects names that would ESCAPE the
 * roles/ directory (`.` / `..`) and Windows-hostile names (trailing dots and
 * spaces, reserved device names) — without these, a project.json with a
 * target named ".." writes assets to <repoRoot>/costumes/, where the
 * pre-commit hook's `git add .palette roles .scratchdeps` never sees them
 * (silent asset loss).
 *
 * @param {string} name
 * @returns {string}
 */
export function sanitizeName(name) {
  const cleaned = String(name)
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, '_')
    // Windows: trailing dots/spaces are stripped by the OS, which would make
    // the on-disk name differ from the git-indexed name.
    .replace(/[. ]+$/, '')
    .trim();
  if (cleaned === '' || cleaned === '.' || cleaned === '..') return 'unnamed';
  // Windows reserved device names cannot be used as directory names.
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(cleaned)) {
    return `_${cleaned}`;
  }
  return cleaned;
}

/** @param {object} json @returns {string} stable 2-space pretty JSON. */
export function prettyJson(json) {
  return JSON.stringify(json, null, 2) + '\n';
}

/** @param {string} file @returns {string} `.palette/file` path. */
function fileInPalette(file) {
  return `${PALETTE_DIR}/${file}`;
}