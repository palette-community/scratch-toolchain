/**
 * Block-level three-way merge for palette-sb v1 files.
 *
 * Git's text merge works on the readable projection but can create conflict
 * markers inside a payload comment. This module merges the authoritative
 * payloads keyed by block id instead: a block is only conflicting when all
 * three sides have a different payload.
 *
 * @module merge
 */
import {blocksFromSbFile, renderSbFile, PALETTE_SB_HEADER} from './format.js';

const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Merge three palette-sb files.
 *
 * @param {string} baseText
 * @param {string} oursText
 * @param {string} theirsText
 * @returns {{text: string, conflicts: Array<{key: string, ours: object, theirs: object}>, merged: number}}
 */
export function mergeSbFiles(baseText, oursText, theirsText) {
  const base = blocksFromSbFile(baseText);
  const ours = blocksFromSbFile(oursText);
  const theirs = blocksFromSbFile(theirsText);
  const keys = new Set([...Object.keys(base), ...Object.keys(ours), ...Object.keys(theirs)]);
  const result = {};
  const conflicts = [];
  let merged = 0;

  for (const key of keys) {
    const b = base[key];
    const o = ours[key];
    const t = theirs[key];
    const haveB = Object.hasOwn(base, key);
    const haveO = Object.hasOwn(ours, key);
    const haveT = Object.hasOwn(theirs, key);

    if (haveO && haveT && equal(o, t)) {
      result[key] = o;
      continue;
    }
    if (haveO && haveB && equal(o, b)) {
      if (haveT) result[key] = t;
      merged++;
      continue;
    }
    if (haveT && haveB && equal(t, b)) {
      if (haveO) result[key] = o;
      merged++;
      continue;
    }
    if (haveO && !haveT && !haveB) {
      result[key] = o;
      merged++;
      continue;
    }
    if (haveT && !haveO && !haveB) {
      result[key] = t;
      merged++;
      continue;
    }

    if (haveO && haveT) {
      result[key] = o; // keep ours as a safe placeholder
      conflicts.push({key, ours: o, theirs: t});
    } else if (haveO) {
      result[key] = o;
      conflicts.push({key, ours: o, theirs: null});
    } else if (haveT) {
      result[key] = t;
      conflicts.push({key, ours: null, theirs: t});
    }
  }

  let text = renderSbFile(result);
  if (conflicts.length) {
    const markers = conflicts
      .map((c) => `// ===== palette-sb conflict: ${JSON.stringify(c.key)}`)
      .join('\n');
    text = text.replace(PALETTE_SB_HEADER, `${PALETTE_SB_HEADER}\n${markers}`);
  }
  return {text, conflicts, merged};
}
