import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { loadSb3, writeSb3Data } from '../src/sb3.js';
import { buildTree, readTree, sanitizeName, ROLES_DIR, PALETTE_DIR } from '../src/tree.js';
import { sbTextForProject, snippetsToText } from '../src/text.js';
import { buildSbTexts } from '../src/convert.js';
import { repackProject } from '../src/repack.js';

const require = createRequire(import.meta.url);
const JSZip = require('@turbowarp/jszip');

/** Content byte set `n`; md5ext matches its real content hash. */
const bytes = (n) => new Uint8Array([n, n, n]);
const md5ext = (b, ext) => createHash('md5').update(b).digest('hex') + '.' + ext;

const BACKDROP = md5ext(bytes(1), 'svg');
const COSTUME = md5ext(bytes(2), 'svg');
const COSTUME2 = md5ext(bytes(3), 'svg');
const JUMP = md5ext(bytes(4), 'wav');

/** Build a project.json with a stage + one scripted sprite. */
function sampleProject({ dupCostumes = false } = {}) {
  return {
    targets: [
      {
        isStage: true,
        name: 'Stage',
        variables: {},
        lists: {},
        broadcasts: {},
        blocks: {},
        costumes: [
          {
            assetId: 'a1',
            name: 'backdrop1',
            bitmapResolution: 1,
            md5ext: BACKDROP,
            dataFormat: 'svg',
            rotationCenterX: 240,
            rotationCenterY: 180,
          },
        ],
        sounds: [],
        layerOrder: 0,
      },
      {
        isStage: false,
        name: 'Cat',
        variables: { 'v:cat:score': ['score', 0] },
        lists: {},
        broadcasts: { 'b:jump': ['jump'] },
        blocks: {
          hat: {
            opcode: 'event_whenflagclicked',
            next: 'mv',
            parent: null,
            inputs: {},
            fields: {},
            shadow: false,
            topLevel: true,
            x: 0,
            y: 0,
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
        },
        costumes: dupCostumes
          ? [
              {
                assetId: 'c1',
                name: 'costume1',
                bitmapResolution: 1,
                md5ext: COSTUME,
                dataFormat: 'svg',
                rotationCenterX: 48,
                rotationCenterY: 50,
              },
              {
                assetId: 'c2',
                name: 'costume1',
                bitmapResolution: 1,
                md5ext: COSTUME2,
                dataFormat: 'svg',
                rotationCenterX: 48,
                rotationCenterY: 50,
              },
            ]
          : [
              {
                assetId: 'c1',
                name: 'costume1',
                bitmapResolution: 1,
                md5ext: COSTUME,
                dataFormat: 'svg',
                rotationCenterX: 48,
                rotationCenterY: 50,
              },
            ],
        sounds: [
          {
            assetId: 's1',
            name: 'jump',
            md5ext: JUMP,
            dataFormat: 'wav',
            rate: 44100,
            sampleCount: 200,
          },
        ],
        layerOrder: 1,
      },
    ],
    monitors: [],
    extensions: ['pen'],
    meta: { semver: '3.0.0', vm: '0.2.0', agent: 'git-palette-test' },
  };
}

function sampleAssets() {
  return new Map([
    [BACKDROP, bytes(1)],
    [COSTUME, bytes(2)],
    [COSTUME2, bytes(3)],
    [JUMP, bytes(4)],
  ]);
}

async function tmpDir() {
  return fs.mkdtemp(path.join(os.tmpdir(), 'git-palette-test-'));
}

/** Write files (from buildTree) into a directory. */
async function writeFiles(dir, files) {
  for (const f of files) {
    const target = path.join(dir, f.rel);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, f.content);
  }
}

test('sanitizeName: rejects directory escape and Windows-hostile names', () => {
  // `.` / `..` would escape roles/ (assets silently lost outside the repo).
  assert.equal(sanitizeName('..'), 'unnamed');
  assert.equal(sanitizeName('.'), 'unnamed');
  assert.equal(sanitizeName(''), 'unnamed');
  // Trailing dots/spaces are stripped by Windows (name would diverge from git).
  assert.equal(sanitizeName('sprite.'), 'sprite');
  assert.equal(sanitizeName('sprite   '), 'sprite');
  // Reserved device names get a prefix.
  assert.equal(sanitizeName('CON'), '_CON');
  assert.equal(sanitizeName('com1'), '_com1');
  // Ordinary names pass through; inner dots are kept.
  assert.equal(sanitizeName('Cat'), 'Cat');
  assert.equal(sanitizeName('my.sprite'), 'my.sprite');
  // Illegal characters still become underscores.
  assert.equal(sanitizeName('a/b\\c'), 'a_b_c');
});

test('readTree: asset map entries escaping the tree are refused', async () => {
  const dir = await tmpDir();
  const json = sampleProject();
  const assets = sampleAssets();
  const files = buildTree(json, assets, { depsText: 'pen: builtin\n' });
  await writeFiles(dir, files);

  // Hand-edit the asset map so one entry points outside the tree. The entry
  // must never make the exporter read a file outside `dir`; sanitizeName
  // neutralizes the target (".." → ".._.._") and the read then fails closed.
  const mapPath = path.join(dir, PALETTE_DIR, 'assets.json');
  const map = JSON.parse(await fs.readFile(mapPath, 'utf8'));
  const md5 = Object.keys(map)[0];
  map[md5] = { ...map[md5], target: '../../..', name: 'passwd' };
  await fs.writeFile(mapPath, JSON.stringify(map, null, 2));

  await assert.rejects(() => readTree(dir), /Missing asset file|escapes the tree|unsafe file name/);
});

test('readTree: asset map entries with path-like names are refused', async () => {
  const dir = await tmpDir();
  const json = sampleProject();
  const assets = sampleAssets();
  const files = buildTree(json, assets, { depsText: 'pen: builtin\n' });
  await writeFiles(dir, files);

  const mapPath = path.join(dir, PALETTE_DIR, 'assets.json');
  const map = JSON.parse(await fs.readFile(mapPath, 'utf8'));
  const md5 = Object.keys(map)[0];
  map[md5] = { ...map[md5], name: '../../../etc/passwd' };
  await fs.writeFile(mapPath, JSON.stringify(map, null, 2));

  await assert.rejects(() => readTree(dir), /unsafe file name|escapes the tree|Missing asset file/);
});

test('buildTree: tree layout matches the palette contract', () => {
  const files = buildTree(sampleProject(), sampleAssets(), { depsText: 'pen: builtin\n' });
  const rels = files.map((f) => f.rel).sort();
  assert.ok(rels.includes(`${PALETTE_DIR}/type.json`));
  assert.ok(rels.includes(`${PALETTE_DIR}/project.json`));
  assert.ok(rels.includes(`${PALETTE_DIR}/assets.json`));
  assert.ok(rels.includes(`${ROLES_DIR}/stage/stage.sb`));
  assert.ok(rels.includes(`${ROLES_DIR}/stage/costumes/backdrop1.svg`));
  assert.ok(rels.includes(`${ROLES_DIR}/Cat/Cat.sb`));
  assert.ok(rels.includes(`${ROLES_DIR}/Cat/costumes/costume1.svg`));
  assert.ok(rels.includes(`${ROLES_DIR}/Cat/sounds/jump.wav`));
  assert.ok(rels.includes('.scratchdeps'));
});

test('buildTree: duplicate costume names get -2 disambiguation', () => {
  const files = buildTree(
    sampleProject({ dupCostumes: true }),
    sampleAssets(),
  );
  const names = files
    .filter((f) => f.rel.startsWith(`${ROLES_DIR}/Cat/costumes/`))
    .map((f) => f.rel);
  assert.deepEqual(names.sort(), [
    `${ROLES_DIR}/Cat/costumes/costume1-2.svg`,
    `${ROLES_DIR}/Cat/costumes/costume1.svg`,
  ]);
});

test('buildTree: stage assets live under costumes (not backdrops)', () => {
  const files = buildTree(sampleProject(), sampleAssets());
  assert.ok(files.some((f) => f.rel === `${ROLES_DIR}/stage/costumes/backdrop1.svg`));
  assert.ok(!files.some((f) => /[一-鿿]/.test(f.rel)));
});

test('sb text: scripts only — no headings, stable order', async () => {
  const project = sampleProject();
  const snippets = await sbTextForProject(project, { language: 'en' });
  // sbTextForProject returns { targets, positions }; `targets` is an ARRAY
  // index-aligned to the project's targets (Stage = 0, Cat = 1), never keyed
  // by name — so identically-named sprites can't clobber each other.
  const text = snippetsToText(snippets.targets[1]);
  assert.equal(text.includes('#'), false, '.sb must not contain headings');
  assert.equal(text.includes('variables'), false, '.sb must not contain sections');
  assert.match(text, /^when @greenFlag clicked\nmove \(10\) steps\n$/);
});

test('roundtrip: tree → sb3 → tree preserves JSON and assets', async () => {
  const dir = await tmpDir();
  const json = sampleProject();
  const assets = sampleAssets();
  const sbTexts = await buildSbTexts(json);
  const files = buildTree(json, assets, { depsText: 'pen: builtin\n', sbTexts });
  await writeFiles(dir, files);

  const { assets: treeAssets, warnings } = await readTree(dir);
  assert.equal(warnings.length, 0);

  // Blocks come from the .sb payloads; the rebuilt project must be byte-identical.
  const { json: treeJson } = await repackProject(dir);
  assert.equal(JSON.stringify(treeJson), JSON.stringify(json));

  // tree is a valid sb3 source: rezip it.
  const zipBytes = await writeSb3Data(treeJson, treeAssets);
  const { json: reJson, assets: reAssets } = await loadSb3(zipBytes);

  assert.equal(reJson.targets.length, 2);
  assert.equal(reJson.targets[1].blocks.mv.inputs.STEPS[1][1], '10');
  assert.deepEqual([...reAssets.get(COSTUME)], [2, 2, 2]);
  assert.deepEqual([...reAssets.get(JUMP)], [4, 4, 4]);
});

test('roundtrip: project.json keeps order; extensions survive', async () => {
  const dir = await tmpDir();
  const files = buildTree(sampleProject(), sampleAssets());
  await writeFiles(dir, files);
  const raw = await fs.readFile(path.join(dir, '.palette/project.json'), 'utf8');
  assert.ok(
    raw.indexOf('"isStage"') < raw.indexOf('"name"'),
    'key order of first target preserved',
  );

  const { json } = await readTree(dir);
  assert.deepEqual(json.extensions, ['pen']);
});

test('readTree: content mismatch (md5 check) is rejected', async () => {
  const dir = await tmpDir();
  await writeFiles(dir, buildTree(sampleProject(), sampleAssets()));
  const tampered = path.join(
    dir,
    ROLES_DIR,
    'Cat',
    'costumes',
    'costume1.svg',
  );
  await fs.writeFile(tampered, new Uint8Array([9, 9, 9]));
  await assert.rejects(() => readTree(dir), /Content mismatch/);
});

test('readTree: missing referenced asset is rejected', async () => {
  const dir = await tmpDir();
  await writeFiles(dir, buildTree(sampleProject(), sampleAssets()));
  await fs.rm(path.join(dir, ROLES_DIR, 'Cat', 'sounds', 'jump.wav'));
  await assert.rejects(() => readTree(dir), /Missing asset file/);
});

test('readTree: warns on unreferenced tree files', async () => {
  const dir = await tmpDir();
  await writeFiles(dir, buildTree(sampleProject(), sampleAssets()));
  await fs.writeFile(
    path.join(dir, ROLES_DIR, 'Cat', 'costumes', 'stray.png'),
    'x',
  );
  const { warnings } = await readTree(dir);
  assert.ok(warnings.some((w) => w.includes('stray.png')));
});

test('buildTree: identically-named sprites do not clobber each other', async () => {
  // Scratch allows two sprites to share a name. Keying snippets by name used to
  // drop one sprite's blocks from disk; they must now be distinct and complete.
  const catA = {
    isStage: false,
    name: 'Cat',
    variables: {},
    lists: {},
    broadcasts: {},
    sounds: [],
    costumes: [],
    blocks: {
      a: { opcode: 'motion_movesteps', next: null, parent: null, topLevel: true, x: 10, y: 20, inputs: { STEPS: [1, [4, '10']] }, fields: {} },
    },
  };
  const catB = {
    isStage: false,
    name: 'Cat',
    variables: {},
    lists: {},
    broadcasts: {},
    sounds: [],
    costumes: [],
    blocks: {
      b: { opcode: 'motion_turnright', next: null, parent: null, topLevel: true, x: 30, y: 40, inputs: { DEGREES: [1, [4, '15']] }, fields: {} },
    },
  };
  const project = {
    targets: [{ isStage: true, name: 'Stage', variables: {}, lists: {}, broadcasts: {}, sounds: [], costumes: [], blocks: {} }, catA, catB],
  };

  const snippets = await sbTextForProject(project, { language: 'en' });
  assert.equal(snippets.targets.length, 3, 'one snippet per target, never collapsed by name');
  assert.equal(snippets.targets[1].name, 'Cat');
  assert.equal(snippets.targets[2].name, 'Cat');
  const textA = snippetsToText(snippets.targets[1]);
  const textB = snippetsToText(snippets.targets[2]);
  assert.ok(textA.includes('move'), 'cat A blocks present');
  assert.ok(textB.includes('turn'), 'cat B blocks present');
  assert.notEqual(textA, textB, 'the two same-named sprites keep distinct blocks');

  // On disk: two distinct .sb files, both non-empty.
  const files = buildTree(project, new Map(), { sbSnippets: snippets.targets });
  const sbFiles = files.filter((f) => f.rel.endsWith('.sb'));
  assert.equal(sbFiles.length, 3, 'stage + two cats each get their own .sb');
  const catSb = sbFiles.filter((f) => f.rel !== `${ROLES_DIR}/stage/stage.sb`);
  assert.equal(catSb.length, 2, 'two distinct cat folders');
  for (const f of catSb) {
    assert.ok(f.content.trim().length > 0, `non-empty .sb at ${f.rel}`);
  }
});
