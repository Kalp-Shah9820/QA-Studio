/**
 * The committed samples in samples/ must:
 *  - round-trip: ingest returns exactly what the generator wrote (ids, fields, steps, refs);
 *  - be stable: ingesting twice gives byte-identical JSON, equal to the committed golden file;
 *  - match the generator: regenerating gives byte-identical files.
 * Update goldens after an intended change with:  $env:UPDATE_GOLDEN=1; npm test -w @qa-studio/engine
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, test } from 'node:test';
import { buildBrd, buildSheet, SAMPLES } from '../samples/index.js';
import { BRD_SUFFIX, ingestFiles, serialiseIngest, SHEET_SUFFIX } from '../src/ingest/ingest.js';
import { SAMPLES_DIR } from '../src/paths.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const GOLDEN_DIR = path.join(here, 'golden');
const update = process.env.UPDATE_GOLDEN === '1';

for (const spec of SAMPLES) {
  const brdPath = path.join(SAMPLES_DIR, `${spec.id}${BRD_SUFFIX}`);
  const sheetPath = path.join(SAMPLES_DIR, `${spec.id}${SHEET_SUFFIX}`);

  describe(`sample ${spec.id}`, () => {
    test('committed files match the generator byte for byte', async () => {
      assert.ok(existsSync(brdPath) && existsSync(sheetPath), 'run `npm run samples` first');
      assert.ok((await buildBrd(spec)).equals(await readFile(brdPath)), 'BRD differs: run `npm run samples`');
      assert.ok((await buildSheet(spec)).equals(await readFile(sheetPath)), 'sheet differs: run `npm run samples`');
    });

    test('ingest round-trips the generator content', async () => {
      const r = await ingestFiles(brdPath, sheetPath);
      assert.equal(r.itemId, spec.id);
      assert.equal(r.ticket, spec.ticket);
      assert.equal(r.title, spec.title);
      assert.equal(r.kind, spec.brd.fields?.length ? 'form' : 'page');
      assert.equal(r.page.path, new URL(spec.brd.pageUrl).pathname);
      assert.deepEqual(r.warnings, []);

      assert.deepEqual(
        r.brd.requirements.map((x) => [x.id, x.text, x.priority]),
        spec.brd.requirements.map((x) => [x.id, x.text, x.priority.toLowerCase()]),
      );
      assert.deepEqual(r.brd.nonFunctional.map((x) => x.id), spec.brd.nonFunctional.map((x) => x.id));
      assert.deepEqual(
        r.brd.acceptanceCriteria.map((a) => [a.id, a.given, a.when, a.then]),
        spec.brd.acceptanceCriteria.map((a) => [a.id, a.given, a.when, a.then]),
      );
      assert.deepEqual(r.brd.fields.map((f) => f.name), (spec.brd.fields ?? []).map((f) => f.field));
      assert.equal(r.brd.components.length, spec.brd.components?.length ?? 0);
      assert.deepEqual(r.brd.scope, { in: spec.brd.scopeIn, out: spec.brd.scopeOut });
      for (const l of spec.brd.links) assert.ok(r.brd.links.some((x) => x.href === l.href), `link ${l.href}`);

      assert.ok(r.testCases.length >= 15 && r.testCases.length <= 30, '15 to 30 test cases');
      assert.deepEqual(
        r.testCases.map((t) => [t.id, t.module, t.scenario, t.steps, t.expected, t.priority, t.type]),
        spec.sheet.testCases.map((t) => [t.id, t.module, t.scenario, t.steps, t.expected, t.priority.toLowerCase(), t.type]),
      );
      spec.sheet.testCases.forEach((t, i) => {
        const expectedRefs = (t.refs ?? '').split(',').map((s) => s.trim()).filter(Boolean);
        assert.deepEqual(r.testCases[i]?.refs, expectedRefs, `${t.id} refs`);
      });
      assert.equal(r.dataEvents.length, spec.sheet.dataEvents?.length ?? 0);
      assert.deepEqual(r.regressionUrls.map((u) => u.url), spec.sheet.regression.map((u) => u.url));
    });

    test('ingest is stable and matches the golden file', async () => {
      const first = serialiseIngest(await ingestFiles(brdPath, sheetPath));
      const second = serialiseIngest(await ingestFiles(brdPath, sheetPath));
      assert.equal(first, second, 'two ingests of the same files differ');
      const golden = path.join(GOLDEN_DIR, `${spec.id}.ingest.json`);
      if (update || !existsSync(golden)) {
        await mkdir(GOLDEN_DIR, { recursive: true });
        await writeFile(golden, first, 'utf8');
      }
      // Tolerate a CRLF checkout (core.autocrlf) even if .gitattributes is missing.
      const expected = (await readFile(golden, 'utf8')).replace(/\r\n/g, '\n');
      assert.equal(first, expected, 'ingest output changed: review, then UPDATE_GOLDEN=1');
    });
  });
}

describe('samples as a set', () => {
  test('five items, the expected ids, some test cases that need a person', async () => {
    assert.deepEqual(SAMPLES.map((s) => s.id), [
      'NHS-001_contact-us',
      'NHS-002_service-enquiry',
      'NHS-003_booking-multistep',
      'NHS-004_events-page',
      'NHS-005_video-banner',
    ]);
    for (const s of SAMPLES) {
      const humanOnly = s.sheet.testCases.filter((t) => /figma|cms|crm|sms|mailbox|storyboard|voice-over|brand|scheduling/i.test(`${t.scenario} ${t.steps.join(' ')}`));
      assert.ok(humanOnly.length >= 2, `${s.id} should include test cases a browser cannot verify`);
    }
  });
});
