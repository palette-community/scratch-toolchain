import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readSb3 } from '../src/sb3.js';
import { buildSbTexts, projectSkeleton, restoreProject } from '../src/convert.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.resolve(__dirname, '../../../public');

const files = fs.existsSync(publicDir)
  ? fs.readdirSync(publicDir).filter((f) => f.endsWith('.sb3')).sort()
  : [];

test('real-project fixtures are available', (t) => {
  if (!files.length) t.skip('no public/ sb3 fixtures in this checkout');
  assert.ok(files.length >= 2);
});

// Extension discovery and unknown-opcode rendering are expected here; only the
// byte-level guarantee is under test.
const origWarn = console.warn;
test.before(() => {
  console.warn = () => {};
});
test.after(() => {
  console.warn = origWarn;
});

for (const file of files) {
  // LOS.sb3 carries a 174 MB project.json; loading it would peak >1 GB.
  if (file === 'LOS.sb3') continue;
  test(`${file}: byte-identical palette-sb round trip`, async () => {
    const { json } = await readSb3(path.join(publicDir, file));
    const sbTexts = await buildSbTexts(json);
    const { json: restored, edited } = restoreProject(projectSkeleton(json), sbTexts);
    assert.equal(edited, false, 'untouched text must not be mistaken for an edit');
    assert.equal(
      JSON.stringify(restored),
      JSON.stringify(json),
      'project.json must survive byte-for-byte',
    );
  });
}
