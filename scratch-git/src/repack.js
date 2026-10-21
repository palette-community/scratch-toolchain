/**
 * Repack the palette tree back into a `.sb3` by treating each target's `.sb`
 * scratchblocks text as the authoritative source of its block structure, while
 * `project.json` stays authoritative for everything else (targets, variables,
 * lists, broadcasts, monitors, comments schema, extension declarations).
 *
 * The forward (unpack) side already preserves two pieces of metadata needed for
 * a lossless round-trip:
 *   - `.palette/block-positions.json` — per-target top-level (x, y), in the same
 *     order the text is emitted (scripts first, then orphans);
 *   - the extensions registered in `.palette/cache/` (re-registered offline here).
 *
 * Vanilla blocks are supported 100%. Extension blocks are only included when
 * they parse (i.e. the extension was registered, so its opcode template is
 * known); blocks that cannot be resolved are simply dropped, matching the
 * "best-effort for extensions" rule.
 *
 * @module repack
 */
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { parseScratchblocks, toSB3 } from 'parse-sb3-blocks';
import { registerCachedExtensions, registerTurbowarpBuiltins } from 'extension-git';
import {
  readTree,
  assignTargetDirs,
  PALETTE_DIR,
  ROLES_DIR,
  POSITIONS_FILE,
} from './tree.js';

/**
 * Rebuild one target's `blocks` (and `comments`) from its `.sb` text.
 *
 * @param {string} sbText - scratchblocks text for the target.
 * @param {Array<[number, number]>} positions - top-level (x, y) in text order.
 * @param {{ variables?: object, lists?: object }} varMaps - name->id maps so
 *   reversed variable/list references keep the original pointer form.
 * @returns {{ blocks: object, comments: object, topCount: number }}
 */
/**
 * Restore the original block ids onto a `toSB3` rebuild, and strip the
 * non-standard `id` field so the result is a valid sb3 `blocks` map.
 *
 * `toSB3` assigns synthetic ids (`b0`, `b1`, ...) and stores a redundant `id`
 * inside each block; neither matches a real sb3 project. We zip the rebuilt
 * top-level stacks (in text order, `rebuiltTopOrder`) onto the stored original
 * top-level ids (also text order, `origTopOrder`), then walk each stack in
 * parallel — pairing input children by KEY and following `next` — to reuse the
 * original id for every block. Blocks that cannot be paired (e.g. after a `.sb`
 * edit that added/removed blocks) keep their synthetic id, which is still a
 * valid, faithful sb3.
 *
 * @param {object} rebuilt - `toSB3` blocks map (synthetic ids, with `id` field).
 * @param {string[]} rebuiltTopOrder - Rebuilt top-level ids in text order.
 * @param {object} original - Original target.blocks map.
 * @param {string[]} origTopOrder - Original top-level ids in text order.
 * @returns {{ blocks: object, idMap: Map<string,string> }}
 */
function remapToOriginalIds(rebuilt, rebuiltTopOrder, original, origTopOrder) {
  const idMap = new Map();
  const canPair =
    Array.isArray(origTopOrder) &&
    Array.isArray(rebuiltTopOrder) &&
    origTopOrder.length === rebuiltTopOrder.length &&
    origTopOrder.every((id) => original[id]);

  if (canPair) {
    const pair = (rebId, origId) => {
      if (!rebId || !origId || idMap.has(rebId) || !rebuilt[rebId] || !original[origId]) {
        return;
      }
      // Never pair blocks of DIFFERENT opcodes. Reusing an original id on a
      // differently-typed block would silently corrupt it (e.g. toSB3 names a
      // costume dropdown shadow `looks_switchcostumeto_menu` where the source
      // used `looks_costume`). Leaving it unpaired keeps a synthetic id — a
      // valid, faithful sb3 — which is strictly safer than a wrong id.
      if (rebuilt[rebId].opcode !== original[origId].opcode) {
        return;
      }
      idMap.set(rebId, origId);
      const rb = rebuilt[rebId];
      const ob = original[origId];
      // Pair input children by key (robust to input ordering).
      for (const k of Object.keys(rb.inputs || {})) {
        const rv = rb.inputs[k];
        const ov = ob.inputs ? ob.inputs[k] : undefined;
        if (
          Array.isArray(rv) &&
          Array.isArray(ov) &&
          typeof rv[1] === 'string' &&
          typeof ov[1] === 'string' &&
          rebuilt[rv[1]] &&
          original[ov[1]]
        ) {
          pair(rv[1], ov[1]);
        }
      }
      // Follow the `next` chain.
      if (rb.next && ob.next && rebuilt[rb.next] && original[ob.next]) {
        pair(rb.next, ob.next);
      }
    };
    for (let i = 0; i < rebuiltTopOrder.length; i++) {
      pair(rebuiltTopOrder[i], origTopOrder[i]);
    }
  }

  const blocks = {};
  for (const rebId of Object.keys(rebuilt)) {
    const origId = idMap.get(rebId) || rebId;
    const b = { ...rebuilt[rebId] };
    delete b.id; // sb3 blocks are keyed by id; they never carry an `id` field.
    if (b.next && idMap.has(b.next)) b.next = idMap.get(b.next);
    if (b.parent && idMap.has(b.parent)) b.parent = idMap.get(b.parent);
    for (const k of Object.keys(b.inputs || {})) {
      const v = b.inputs[k];
      if (Array.isArray(v) && typeof v[1] === 'string' && idMap.has(v[1])) {
        b.inputs[k] = [v[0], idMap.get(v[1])];
      }
    }
    blocks[origId] = b;
  }
  return { blocks, idMap };
}

export function repackTargetBlocks(sbText, posInfo = [], varMaps = {}, originalBlocks = {}) {
  const scripts = parseScratchblocks(sbText, { locale: 'en' });
  const opts = {
    variables: varMaps.variables || {},
    lists: varMaps.lists || {},
    broadcasts: varMaps.broadcasts || {},
  };
  let result = toSB3(scripts, opts);
  // Safety: if the reverse parse dropped blocks (e.g. an extension opcode that
  // could not be registered), the top-level count would desync from the stored
  // order and pairing could assign wrong ids. Fall back to a structure-only
  // rebuild (fresh ids) which is always a valid, faithful sb3.
  const origTop = Object.keys(originalBlocks || {}).filter(
    (id) => originalBlocks[id] && originalBlocks[id].topLevel && !originalBlocks[id].parent,
  ).length;
  const rebTop = Object.keys(result.blocks).filter(
    (id) => result.blocks[id].topLevel && !result.blocks[id].parent,
  ).length;
  if (origTop > 0 && rebTop !== origTop) {
    result = toSB3(scripts, { ...opts });
  }

  // posInfo is `{ pos, order }` (lossless) or a legacy bare `[[x, y], ...]`.
  const pos = Array.isArray(posInfo) ? posInfo : posInfo.pos || [];
  const order = Array.isArray(posInfo) ? [] : posInfo.order || [];

  const { blocks, idMap } = remapToOriginalIds(
    result.blocks,
    result.scriptStarts || [],
    originalBlocks || {},
    order,
  );

  // Restore coordinates (top-level x/y) in text order. `blocks` was built in
  // pairing (== text) order, so the top-level ids line up with `pos`.
  const topIds = Object.keys(blocks).filter(
    (id) => blocks[id].topLevel && !blocks[id].parent,
  );
  for (let i = 0; i < topIds.length; i++) {
    const p = i < pos.length ? pos[i] : [0, 0];
    blocks[topIds[i]].x = Number(p[0]) || 0;
    blocks[topIds[i]].y = Number(p[1]) || 0;
  }

  // Remap comment block references to restored ids (comment ids stay synthetic;
  // comments are best-effort on the reverse path).
  const comments = {};
  for (const [cid, c] of Object.entries(result.comments || {})) {
    const nc = { ...c };
    if (nc.blockId && idMap.has(nc.blockId)) nc.blockId = idMap.get(nc.blockId);
    comments[cid] = nc;
  }

  return { blocks, comments, topCount: topIds.length };
}

/**
 * Read the palette tree and rebuild every target's blocks from its `.sb` text.
 * Falls back to the `project.json` blocks for any target that lacks a `.sb`
 * text or a positions file (so older trees still pack).
 *
 * @param {string} root - Repo root holding `.palette/` and `roles/`.
 * @returns {Promise<{ json: object, assets: Map<string, Uint8Array>, warnings: string[] }>}
 */
export async function repackProject(root) {
  const { json, assets, warnings } = await readTree(root);

  // Register extensions offline so reverse parsing can resolve extension
  // opcodes (same set used during unpack).
  try {
    await registerCachedExtensions(path.join(root, PALETTE_DIR));
  } catch {
    /* no cache; extension blocks will be best-effort */
  }
  try {
    registerTurbowarpBuiltins();
  } catch {
    /* builtins unavailable */
  }

  let positions = [];
  try {
    positions = JSON.parse(
      await fs.readFile(path.join(root, PALETTE_DIR, POSITIONS_FILE), 'utf8'),
    );
  } catch {
    // No positions file: keep original blocks (older tree).
    return { json, assets, warnings };
  }

  const dirs = assignTargetDirs(json);
  const stage = (json.targets || []).find((t) => t.isStage);
  for (const [targetIndex, target] of (json.targets || []).entries()) {
    const dir = dirs.get(target);
    const sbPath = path.join(root, ROLES_DIR, dir, `${dir}.sb`);
    let sbText;
    try {
      sbText = await fs.readFile(sbPath, 'utf8');
    } catch {
      warnings.push(
        `role "${target.name}": no .sb text found; kept original blocks`,
      );
      continue;
    }
    if (!sbText.trim()) {
      warnings.push(`role "${target.name}": empty .sb text; kept original blocks`);
      continue;
    }
    // Index-aligned lookup: positions is an array in json.targets order, never
    // keyed by name (identically-named sprites would otherwise clobber). Each
    // entry is `{ pos, order }` (or `[]` for an older tree without it).
    const posInfo = positions[targetIndex] || [];
    const varMaps = buildVarMaps(json, target, stage);
    try {
      // Pass the target's original blocks + stored positions so
      // repackTargetBlocks can restore the original block ids and coordinates
      // via structural pairing. It falls back to a structure-only rebuild
      // automatically if blocks were
      // dropped (e.g. an unregistered extension), so this is always safe.
      const { blocks, comments } = repackTargetBlocks(sbText, posInfo, varMaps, target.blocks);
      target.blocks = blocks;
      // Only touch `comments` when there is something to write, or the target
      // already had the key. A target with no comments and no `comments` key
      // (common in hand-written/minimal projects) must not gain an empty `{}`
      // just because we rebuilt it — that would break a lossless round-trip.
      if (Object.keys(comments).length || 'comments' in target) {
        target.comments = comments;
      }
    } catch (e) {
      warnings.push(
        `role "${target.name}": repack failed (${e.message}); kept original blocks`,
      );
    }
  }

  return { json, assets, warnings };
}

/**
 * Build name->id maps for variables and lists, merging the owning target with
 * the Stage (Stage variables are visible to every sprite; the target's own
 * definitions win on name collisions).
 *
 * @param {object} json - Full project json.
 * @param {object} target - The target being repacked.
 * @param {object} [stage] - The Stage target, if any.
 * @returns {{ variables: object, lists: object }}
 */
export function buildVarMaps(json, target, stage) {
    const maps = { variables: {}, lists: {}, broadcasts: {} };
    const add = (t) => {
        for (const id of Object.keys(t.variables || {})) {
            const v = t.variables[id];
            if (!v) continue;
            const name = Array.isArray(v) ? v[0] : v.name;
            if (name) maps.variables[name] = id;
        }
        for (const id of Object.keys(t.lists || {})) {
            const l = t.lists[id];
            if (!l) continue;
            const name = Array.isArray(l) ? l[0] : l.name;
            if (name) maps.lists[name] = id;
        }
    };
    // Broadcasts are global (stage-owned); merge into the broadcast name->id map.
    for (const id of Object.keys(json.broadcasts || {})) {
        const name = json.broadcasts[id];
        if (name) maps.broadcasts[name] = id;
    }
    if (stage) add(stage);
    add(target);
    return maps;
}
