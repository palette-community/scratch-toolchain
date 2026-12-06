/**
 * Rebuild a `.sb3` project from the palette tree.
 *
 * All block data comes from the `// @block` payloads in `roles/<name>/<name>.sb`
 * (see {@link module:format}). `.palette/project.json` is the non-block
 * skeleton. No positional sidecar, heuristic id pairing or extension-aware
 * reverse parsing is needed: the payloads are verbatim sb3 JSON, so an
 * untouched tree produces a byte-identical `project.json`.
 *
 * @module repack
 */
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { registerCachedExtensions, registerTurbowarpBuiltins } from 'extension-git';
import { readTree, PALETTE_DIR, ROLES_DIR, assignTargetDirs } from './tree.js';
import { restoreProject } from './convert.js';
import { syncEditedBlocks } from './format.js';

/**
 * Rebuild one target's blocks from its palette-sb text.
 * Kept as a named export for callers/tests that use the old signature.
 *
 * @param {string} sbText
 * @param {Array|object} [_posInfo] ignored (kept for compatibility)
 * @param {object} [_varMaps] ignored (kept for compatibility)
 * @param {object} [_originalBlocks] ignored (kept for compatibility)
 * @returns {{ blocks: object, comments: object, topCount: number }}
 */
export function repackTargetBlocks(sbText, _posInfo = [], _varMaps = {}, _originalBlocks = {}) {
  void _posInfo;
  void _varMaps;
  void _originalBlocks;
  const { blocks } = syncEditedBlocks(sbText);
  return {
    blocks,
    comments: {},
    topCount: Object.values(blocks).filter((b) => b && b.topLevel).length,
  };
}

/**
 * Read the tree and rebuild every target's blocks from palette-sb payloads.
 *
 * @param {string} root - Repo root holding `.palette/` and `roles/`.
 * @returns {Promise<{ json: object, assets: Map<string, Uint8Array>, warnings: string[] }>}
 */
export async function repackProject(root) {
  const { json: skeleton, assets, warnings } = await readTree(root);

  // Extensions are only needed to render readable labels. The payloads carry
  // raw opcodes, so a missing cache can never lose a block on export.
  try {
    await registerCachedExtensions(path.join(root, PALETTE_DIR));
  } catch {
    /* best effort */
  }
  try {
    registerTurbowarpBuiltins();
  } catch {
    /* best effort */
  }

  const dirs = assignTargetDirs(skeleton);
  const sbTexts = [];
  for (const target of skeleton.targets || []) {
    const dir = dirs.get(target);
    const rel = path.join(root, ROLES_DIR, dir, `${dir}.sb`);
    let text = '';
    try {
      text = await fs.readFile(rel, 'utf8');
    } catch {
      warnings.push(`role "${target.name}": no .sb payload found; blocks will be empty`);
    }
    sbTexts.push(text);
  }

  const { json, edited } = restoreProject(skeleton, sbTexts);
  if (edited) {
    warnings.push('palette-sb: readable text was edited; affected stacks were rebuilt from parsed scratchblocks');
  }
  return { json, assets, warnings };
}

/**
 * Kept for API compatibility. Variable ids live in the payloads verbatim, so
 * no name→id map is needed on the export path.
 *
 * @returns {{ variables: object, lists: object, broadcasts: object }}
 */
export function buildVarMaps() {
  return { variables: {}, lists: {}, broadcasts: {} };
}
