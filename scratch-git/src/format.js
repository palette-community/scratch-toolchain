/**
 * palette-sb v1 — the on-disk format of a role's `<name>.sb` file.
 *
 * A file has two layers:
 *
 *   1. a human-readable scratchblocks projection (ordinary block syntax);
 *   2. one `// @block <keyJson> <blockJson>` payload comment per entry of the
 *      target's sb3 `blocks` map, carrying that block verbatim.
 *
 * The payloads are the authority for export: they are the exact JSON objects
 * produced by `parse-sb3-blocks`' `projectToFullText`, so an untouched tree
 * rebuilds a byte-identical `project.json`. The readable layer is what git
 * diffs, merges and humans edit; `syncEditedBlocks` folds edits made there
 * back into the payloads while preserving ids, shadows, coordinates,
 * mutations, comments, dead blocks and shared blocks.
 *
 * @module format
 */
import { parseScratchblocks, toSB3, toScratchblocks } from 'parse-sb3-blocks';

export const PALETTE_SB_VERSION = 1;
export const PALETTE_SB_HEADER = '// palette-sb/1';
export const PAYLOAD_PREFIX = '// @block ';

/** Locate the space between two concatenated JSON values on a payload line. */
function jsonBoundary(payload) {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < payload.length; i++) {
    const ch = payload[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{' || ch === '[') depth++;
    else if (ch === '}' || ch === ']') depth--;
    else if (ch === ' ' && depth === 0) return i;
  }
  return -1;
}

/**
 * Split a palette-sb file into its readable projection and verbatim payloads.
 *
 * @param {string} text
 * @returns {{ keys: string[], blocks: object[], readable: string[], payloadLines: number[] }}
 */
export function parseSbFile(text) {
  const keys = [];
  const blocks = [];
  const readable = [];
  const payloadLines = [];
  String(text || '')
    .split('\n')
    .forEach((line, index) => {
      if (line.startsWith(PAYLOAD_PREFIX)) {
        const payload = line.slice(PAYLOAD_PREFIX.length);
        const boundary = jsonBoundary(payload);
        if (boundary < 0) {
          throw new Error(`palette-sb: malformed payload on line ${index + 1}`);
        }
        keys.push(JSON.parse(payload.slice(0, boundary)));
        blocks.push(JSON.parse(payload.slice(boundary + 1)));
        payloadLines.push(index);
        return;
      }
      const trimmed = line.trim();
      // Header / directives and blank lines are not part of the projection.
      if (!trimmed || trimmed.startsWith('//')) return;
      readable.push(line);
    });
  return { keys, blocks, readable, payloadLines };
}

/**
 * Render one target's blocks as a palette-sb file.
 *
 * @param {object} blocks - The target's sb3 `blocks` map (verbatim).
 * @param {object} comments - The target's `comments` map.
 * @param {object} [options]
 * @param {string} [options.locale='en']
 * @returns {string}
 */
export function renderSbFile(blocks, comments = {}, { locale = 'en' } = {}) {
  const opts = { tab: '    ', variableStyle: 'none' };
  const lines = [PALETTE_SB_HEADER];
  // `toScratchblocks` annotates blocks with an `id` field in place. Render
  // from a clone so the verbatim payloads below never gain that field.
  const renderBlocks = structuredClone(blocks || {});
  for (const key of Object.keys(blocks || {})) {
    const block = blocks[key];
    if (block && typeof block === 'object' && block.topLevel) {
      let text = '';
      try {
        text = toScratchblocks(key, renderBlocks, locale, opts, comments);
      } catch {
        text = '';
      }
      if (text && text.trim()) {
        text.split('\n').forEach((line) => {
          if (line.trim()) lines.push(line);
        });
      } else {
        lines.push(`// unrenderable: ${block && block.opcode ? block.opcode : '<unknown>'} @ ${key}`);
      }
    }
    lines.push(`${PAYLOAD_PREFIX}${JSON.stringify(key)} ${JSON.stringify(block)}`);
  }
  return lines.join('\n') + '\n';
}

/**
 * Restore a target's `blocks` map from palette-sb payloads.
 *
 * @param {string} text
 * @returns {object}
 */
export function blocksFromSbFile(text) {
  const { keys, blocks } = parseSbFile(text);
  const result = {};
  keys.forEach((key, i) => {
    result[key] = blocks[i];
  });
  return result;
}

/* ------------------------------------------------------------ edit folding */

/**
 * Detect and fold manual edits made to the readable layer into the payloads.
 *
 * Strategy: render the current payloads; if the readable text is unchanged,
 * return the payloads verbatim (zero diff). Otherwise parse the edited text,
 * rebuild blocks, and splice the rebuilt top-level stacks onto the original
 * ids/positions. Blocks that are not reachable from a top-level stack — dead
 * blocks, shared blocks, shadow defaults — keep their original payloads.
 *
 * @param {string} text - The (possibly edited) palette-sb file.
 * @param {object} [options]
 * @param {string} [options.locale='en']
 * @returns {{ blocks: object, edited: boolean }}
 */
export function syncEditedBlocks(text, { locale = 'en' } = {}) {
  const parsed = parseSbFile(text);
  const original = blocksFromSbFile(text);
  const expected = renderReadable(original, {}, locale);
  const actual = parsed.readable.join('\n');
  if (actual === expected) return { blocks: original, edited: false };

  // Unresolved git conflict markers are not an edit: folding them into blocks
  // would silently pick one side and corrupt the other. Keep the payloads.
  if (/^(<<<<<<<|=======|>>>>>>>)/m.test(actual)) {
    console.warn('palette-sb: unresolved merge markers in readable layer; keeping original payloads');
    return { blocks: original, edited: false };
  }

  // A failed reverse parse must NEVER destroy payloads. Warn clearly and keep
  // every original block verbatim so the export stays byte-faithful.
  let rebuilt;
  try {
    const scripts = parseScratchblocks(actual, { locale, tab: '    ' });
    if (!scripts.length || scripts.some((script) => !script || !script.length)) {
      throw new Error('no complete scripts');
    }
    rebuilt = toSB3(scripts);
    if (!rebuilt || !rebuilt.blocks) throw new Error('reverse serialization produced no blocks');
  } catch (err) {
    console.warn(`palette-sb: edited text could not be folded back (${err.message}); keeping original payloads`);
    return { blocks: original, edited: false };
  }
  const originalTop = Object.keys(original).filter(
    (id) => original[id] && original[id].topLevel && !original[id].parent,
  );
  const blocks = { ...original };
  const idMap = new Map();

  const pair = (rebId, origId) => {
    if (!rebId || !origId || idMap.has(rebId) || !rebuilt.blocks[rebId] || !original[origId]) return;
    const rb = rebuilt.blocks[rebId];
    const ob = original[origId];
    if (rb.opcode !== ob.opcode) return;
    idMap.set(rebId, origId);
    for (const key of Object.keys(rb.inputs || {})) {
      const rv = rb.inputs[key];
      const ov = ob.inputs && ob.inputs[key];
      if (
        Array.isArray(rv) &&
        Array.isArray(ov) &&
        typeof rv[1] === 'string' &&
        typeof ov[1] === 'string'
      ) {
        pair(rv[1], ov[1]);
      }
    }
    if (rb.next && ob.next) pair(rb.next, ob.next);
  };

  (rebuilt.scriptStarts || []).forEach((start, i) => {
    if (i < originalTop.length) pair(start, originalTop[i]);
  });

  // Apply the rebuilt blocks with original identities. Dead/shared blocks that
  // were not part of any edited stack stay verbatim in `blocks`.
  for (const rebId of Object.keys(rebuilt.blocks)) {
    const targetId = idMap.get(rebId) || rebId;
    const rb = rebuilt.blocks[rebId];
    const ob = original[targetId];
    const b = { ...rb };
    delete b.id;
    if (b.next && idMap.has(b.next)) b.next = idMap.get(b.next);
    if (b.parent && idMap.has(b.parent)) b.parent = idMap.get(b.parent);
    for (const key of Object.keys(b.inputs || {})) {
      const v = b.inputs[key];
      if (Array.isArray(v) && typeof v[1] === 'string' && idMap.has(v[1])) {
        b.inputs[key] = [v[0], idMap.get(v[1])];
      }
    }
    if (ob) {
      if (ob.shadow !== undefined) b.shadow = ob.shadow;
      if (ob.mutation && !b.mutation) b.mutation = ob.mutation;
      if (ob.comment && !b.comment) b.comment = ob.comment;
      if (ob.topLevel && ob.x !== undefined) {
        b.x = ob.x;
        b.y = ob.y;
      }
    }
    blocks[targetId] = b;
  }

  return { blocks, edited: true };
}

/** Render only the readable projection of a blocks map (no payload lines). */
export function renderReadable(blocks, comments, locale) {
  const lines = [];
  const opts = { tab: '    ', variableStyle: 'none' };
  const renderBlocks = structuredClone(blocks || {});
  for (const key of Object.keys(blocks || {})) {
    const block = blocks[key];
    if (!block || typeof block !== 'object' || !block.topLevel) continue;
    try {
      const text = toScratchblocks(key, renderBlocks, locale, opts, comments);
      if (text && text.trim()) {
        text.split('\n').forEach((line) => {
          if (line.trim()) lines.push(line);
        });
      }
    } catch {
      /* unrenderable blocks have no readable line */
    }
  }
  return lines.join('\n');
}
