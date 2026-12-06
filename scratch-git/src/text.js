/**
 * Rendering each target's blocks as a `.sb` text file: nothing but the
 * blocks, in scratchblocks form. We delegate the whole conversion to
 * `parse-sb3-blocks`, which also auto-loads extension blocks (via
 * scratch-sandbox) so custom extensions render correctly instead of falling
 * back to hex placeholders.
 *
 * Adapted from git-sb3's `textconv.js` (MPL-2.0); now extension-aware.
 *
 * @deprecated The palette-sb format (`format.js` / `convert.js`) is now the
 *   authoritative path. This module is kept only as a compatibility layer for
 *   older callers and tests; it does not carry the metadata needed for a
 *   byte-identical round trip.
 *
 * @module text
 */
import { projectToSnippets } from 'parse-sb3-blocks';

/**
 * Render a full project's blocks into per-target scratchblocks snippets.
 *
 * `projectToSnippets` splits every target into `scripts` (connected stacks)
 * and `orphans` (floating top-level blocks), and loads any JS extensions
 * declared in `project.extensions` so extension opcodes get real labels.
 *
 * Both `targets` and `positions` are **index-aligned to `json.targets`** (same
 * order) — never keyed by target name. Identically-named sprites are allowed
 * in Scratch and used to collide (and drop one sprite's blocks) when keyed by
 * name.
 *
 * `positions[i]` is `{ pos, order }`, both in TEXT order (scripts then orphans):
 *   - `pos`   : top-level (x, y) to restore coordinates on repack;
 *   - `order` : the original top-level block id at each text position, so the
 *               reverse path can reuse the original ids (lossless round-trip).
 *
 * @param {object} json - Parsed project.json.
 * @param {object} [options]
 * @param {string} [options.language='en'] - Block language for labels.
 * @returns {Promise<object>} `{ targets: [{name, isStage, scripts, orphans}], positions: [{pos, order}] }`.
 */
export async function sbTextForProject(json, { language = 'en' } = {}) {
  try {
    // projectToSnippets mutates the input (it annotates blocks with `id`),
    // so render from a clone to keep the authoritative json untouched.
    const { targets, positions } = await projectToSnippets(structuredClone(json), {
      locale: language,
    });
    return { targets, positions };
  } catch (err) {
    // A parser/extension hiccup must never sink the whole unpack; callers
    // fall back to empty .sb files for the affected targets.
    process.stderr.write(`git-palette: warning: .sb rendering failed: ${err.message}\n`);
    return { targets: {}, positions: {} };
  }
}

/**
 * Flatten one target's snippet map into the `.sb` file content (blocks only).
 *
 * @param {{ scripts?: string[], orphans?: string[] } | undefined} snippet
 * @returns {string}
 */
export function snippetsToText(snippet) {
  const parts = [...(snippet?.scripts ?? []), ...(snippet?.orphans ?? [])];
  return parts.length ? parts.join('\n\n') + '\n' : '';
}
