import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderSbFile, parseSbFile, blocksFromSbFile, syncEditedBlocks } from '../src/format.js';
import { projectSkeleton, restoreProject, buildSbTexts } from '../src/convert.js';

/** A project exercising every structure ordinary scratchblocks cannot carry. */
const project = {
  targets: [
    {
      isStage: false,
      name: 'Cat',
      variables: { v1: ['score', 7] },
      blocks: {
        hat: {
          opcode: 'event_whenflagclicked',
          next: 'mv',
          parent: null,
          inputs: {},
          fields: {},
          shadow: false,
          topLevel: true,
          x: 48,
          y: 64,
        },
        mv: {
          opcode: 'motion_movesteps',
          next: null,
          parent: 'hat',
          inputs: { STEPS: [1, [4, '10']] },
          fields: {},
          shadow: false,
          topLevel: false,
        },
        // shadow default behind an inserted block (the `[shadowId, blockId]` form)
        shadowDefault: {
          opcode: 'math_number',
          next: null,
          parent: 'unknownExt',
          inputs: {},
          fields: { NUM: ['42', null] },
          shadow: true,
          topLevel: false,
        },
        unknownExt: {
          opcode: 'some_unregistered_extension_block',
          next: null,
          parent: null,
          inputs: { NUM1: [3, 'shadowDefault', 'mv'] },
          fields: {},
          shadow: false,
          topLevel: false,
        },
        // unreachable ("dead") block
        dead: {
          opcode: 'data_setvariableto',
          next: null,
          parent: null,
          inputs: { VALUE: [1, [10, 'orphan']] },
          fields: { VARIABLE: ['score', 'v1'] },
          shadow: false,
          topLevel: false,
        },
        // shared block referenced from two parents
        shared: {
          opcode: 'looks_say',
          next: null,
          parent: null,
          inputs: {},
          fields: {},
          shadow: false,
          topLevel: false,
        },
        'weird-entry': null,
      },
      comments: {
        c1: { blockId: 'hat', text: 'hello\nworld', x: 1, y: 2, width: 100, height: 50, minimized: true },
      },
    },
  ],
  extensions: ['pen'],
  monitors: [],
};

test('palette-sb payloads rebuild a byte-identical project.json', async () => {
  const texts = await buildSbTexts(project);
  const { json, edited } = restoreProject(projectSkeleton(project), texts);
  assert.equal(edited, false, 'untouched text must not be treated as an edit');
  assert.equal(JSON.stringify(json), JSON.stringify(project));
});

test('every blocks-map entry is emitted, including shadows, dead and shared blocks', () => {
  const text = renderSbFile(project.targets[0].blocks, {});
  const { keys, blocks } = parseSbFile(text);
  assert.deepEqual(keys, Object.keys(project.targets[0].blocks));
  assert.deepEqual(blocksFromSbFile(text), project.targets[0].blocks);
  assert.ok(text.includes('// palette-sb/1'));
  assert.match(text, /^when @greenFlag clicked$/m);
  assert.match(text, /^move \(10\) steps$/m);
});

test('manual scratchblocks edits fold back without touching unrelated blocks', () => {
  const text = renderSbFile(project.targets[0].blocks, {});
  const editedText = text.replace('move (10) steps', 'move (25) steps');
  assert.notEqual(editedText, text);
  const { blocks, edited } = syncEditedBlocks(editedText);
  assert.equal(edited, true);
  assert.equal(blocks.mv.inputs.STEPS[1][1], '25');
  assert.equal(blocks.hat.x, 48);
  assert.equal(blocks.hat.y, 64);
  assert.equal('id' in blocks.hat, false, 'no non-standard id field may leak into sb3');
  // Unrelated payloads survive verbatim.
  assert.deepEqual(blocks.shadowDefault, project.targets[0].blocks.shadowDefault);
  assert.deepEqual(blocks.unknownExt, project.targets[0].blocks.unknownExt);
  assert.deepEqual(blocks.dead, project.targets[0].blocks.dead);
  assert.deepEqual(blocks.shared, project.targets[0].blocks.shared);
  assert.deepEqual(blocks['weird-entry'], null);
});

test('unrenderable opcodes keep their payload and stay in the tree', () => {
  const text = renderSbFile(project.targets[0].blocks, {});
  const blocks = blocksFromSbFile(text);
  assert.equal(blocks.unknownExt.opcode, 'some_unregistered_extension_block');
  // Only the two top-level blocks get readable lines; the rest live in payloads.
  assert.equal(parseSbFile(text).readable.length, 2);
});

/* ------------------------------------------------------- edit edge cases */

const simpleBlocks = () => ({
  hat: {
    opcode: 'event_whenflagclicked',
    next: 'mv',
    parent: null,
    inputs: {},
    fields: {},
    shadow: false,
    topLevel: true,
    x: 48,
    y: 64,
  },
  mv: {
    opcode: 'motion_movesteps',
    next: null,
    parent: 'hat',
    inputs: { STEPS: [1, [4, '10']] },
    fields: {},
    shadow: false,
    topLevel: false,
  },
});

const simpleText = () => renderSbFile(simpleBlocks(), {});

test('deleting a readable line keeps the payload as an unreachable block', () => {
  const text = simpleText().replace('move (10) steps\n', '');
  const { blocks, edited } = syncEditedBlocks(text);
  assert.equal(edited, true);
  // The payload is authoritative and is never silently dropped.
  assert.deepEqual(blocks.mv, simpleBlocks().mv);
  assert.equal(blocks.hat.x, 48);
  assert.equal(blocks.hat.y, 64);
  assert.equal(blocks.hat.next, null, 'the removed step is no longer linked');
});

test('inserting a valid scratchblocks line adds a new block without rewriting the old ones', () => {
  const withTurn = {
    hat: { ...simpleBlocks().hat, next: null },
    turn: {
      opcode: 'motion_turnright',
      next: null,
      parent: null,
      inputs: { DEGREES: [1, [4, '15']] },
      fields: {},
      shadow: false,
      topLevel: true,
    },
  };
  const turnLine = parseSbFile(renderSbFile(withTurn, {})).readable[1];
  assert.ok(turnLine.includes('15'), 'rendered turn line carries the edited value');
  const text = simpleText().replace('move (10) steps\n', `move (10) steps\n${turnLine}\n`);
  const { blocks, edited } = syncEditedBlocks(text);
  assert.equal(edited, true);
  const addedId = Object.keys(blocks).find((k) => blocks[k] && blocks[k].opcode === 'motion_turnright');
  assert.ok(addedId, 'new block was folded back');
  assert.equal(blocks.hat.x, 48);
  assert.equal(blocks.hat.y, 64);
  assert.equal(blocks.mv.inputs.STEPS[1][1], '10', 'edited stack keeps the original input value');
  assert.equal(blocks.mv.next, addedId, 'new block is linked after the existing step');
});

test('unresolved merge markers never fold into blocks', () => {
  const text = simpleText().replace(
    'move (10) steps\n',
    '<<<<<<< HEAD\nmove (10) steps\n=======\nmove (20) steps\n>>>>>>> other\n',
  );
  const savedWarn = console.warn;
  const warnings = [];
  console.warn = (...args) => warnings.push(args.join(' '));
  let result;
  try {
    result = syncEditedBlocks(text);
  } finally {
    console.warn = savedWarn;
  }
  assert.equal(result.edited, false);
  assert.deepEqual(result.blocks, simpleBlocks());
  assert.ok(warnings.some((w) => w.includes('unresolved merge markers')));
});

test('an unparseable edit keeps every payload verbatim', () => {
  const text = simpleText()
    .replace('when @greenFlag clicked', 'not a scratchblocks statement @@@')
    .replace('move (10) steps', 'more invalid text @@@');
  const savedWarn = console.warn;
  const warnings = [];
  console.warn = (...args) => warnings.push(args.join(' '));
  let result;
  try {
    result = syncEditedBlocks(text);
  } finally {
    console.warn = savedWarn;
  }
  assert.equal(result.edited, false);
  assert.deepEqual(result.blocks, simpleBlocks());
  assert.ok(warnings.some((w) => w.includes('could not be folded back')));
});
