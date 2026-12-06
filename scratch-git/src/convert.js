/**
 * Single conversion layer between a Scratch project and the palette tree.
 *
 * The old design kept blocks in TWO places — `.palette/project.json` (pretty
 * JSON) and `roles/<name>/<name>.sb` (scratchblocks text) — and used a sidecar
 * `block-positions.json` plus heuristic id pairing to keep them in sync. That
 * was fragile: any text edit that changed the block count desynchronised the
 * pairing and silently regenerated every id.
 *
 * Here the `.sb` payloads are the ONLY source of blocks. `.palette/project.json`
 * stores the project with every target's `blocks` emptied, so it stays small,
 * readable and free of block-level merge conflicts. Export rebuilds the full
 * project from the payloads verbatim, giving byte-identical `project.json`
 * when nothing was edited.
 *
 * @module convert
 */
import { registerCachedExtensions } from 'extension-git';
import { PALETTE_DIR, assignTargetDirs, ROLES_DIR, PROJECT_FILE } from './tree.js';
import { renderSbFile, syncEditedBlocks } from './format.js';
import { promises as fs } from 'node:fs';
import path from 'node:path';

/**
 * The non-block part of a project (used as `.palette/project.json`).
 *
 * @param {object} json
 * @returns {object}
 */
export function projectSkeleton(json) {
  return {
    ...json,
    targets: (json && json.targets || []).map((target) => ({
      ...target,
      blocks: {},
    })),
  };
}

/**
 * Render every target's palette-sb text. Extensions are registered from the
 * local cache first so readable labels stay stable offline.
 *
 * @param {object} json - Full project.
 * @param {object} [options]
 * @param {string} [options.locale='en']
 * @param {string} [options.paletteDir] - `.palette` dir for cached extensions.
 * @returns {Promise<string[]>} index-aligned to `json.targets`
 */
export async function buildSbTexts(json, { locale = 'en', paletteDir } = {}) {
  if (paletteDir) {
    try {
      await registerCachedExtensions(paletteDir);
    } catch {
      /* readable labels degrade to placeholders; payloads are unaffected */
    }
  }
  return (json && json.targets || []).map((target) =>
    renderSbFile(target && target.blocks || {}, target && target.comments || {}, { locale }),
  );
}

/**
 * Rebuild a full project from the tree skeleton + per-target `.sb` payloads.
 *
 * @param {object} skeleton - `.palette/project.json` (blocks emptied).
 * @param {string[]} sbTexts - index-aligned palette-sb texts.
 * @param {object} [options]
 * @param {string} [options.locale='en']
 * @returns {{ json: object, edited: boolean }}
 */
export function restoreProject(skeleton, sbTexts, { locale = 'en' } = {}) {
  const json = structuredClone(skeleton);
  let edited = false;
  (json.targets || []).forEach((target, index) => {
    const text = sbTexts[index];
    if (typeof text !== 'string' || !text.trim()) {
      target.blocks = {};
      return;
    }
    const result = syncEditedBlocks(text, { locale });
    target.blocks = result.blocks;
    edited = edited || result.edited;
  });
  return { json, edited };
}

/**
 * Read the tree skeleton and all role `.sb` texts from disk.
 *
 * @param {string} root
 * @returns {Promise<{ skeleton: object, sbTexts: string[] }>}
 */
export async function readTreeConversionInputs(root) {
  const skeleton = JSON.parse(
    await fs.readFile(path.join(root, PALETTE_DIR, PROJECT_FILE), 'utf8'),
  );
  const dirs = assignTargetDirs(skeleton);
  const sbTexts = [];
  for (const target of skeleton.targets || []) {
    const dir = dirs.get(target);
    const rel = path.join(root, ROLES_DIR, dir, `${dir}.sb`);
    let text = '';
    try {
      text = await fs.readFile(rel, 'utf8');
    } catch {
      text = '';
    }
    sbTexts.push(text);
  }
  return { skeleton, sbTexts };
}
