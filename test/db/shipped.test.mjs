// The shipped database passes the §5 validation script (DESIGN.md 4.16 and 6a, 13.1 "shipped.test.mjs: the real
// database passes db-validate in consistency mode"; REQUIREMENTS R-05-079, R-05-080, R-12-005). This file reads the
// real data/ files and the real rules file, so it fails until the whole database, data/rules.json, data/notes/en.json
// and the CLI exist (S3-12, Stage 2B, S4-12, S4-16); the workflow excludes it from convergence until then.

import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadDatabase, loadTaxonomy } from '../../engine/db/load.mjs';
import { validateDatabase } from '../../engine/db/validate.mjs';
import { readJson } from '../../engine/util/fsx.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const readJsonFile = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const ALL_CHECKS = Array.from({ length: 12 }, (_, i) => `V${i + 1}`);
const show = (value) => JSON.stringify(value)?.slice(0, 4000);

let STATE = '';
before(() => {
  STATE = fs.mkdtempSync(path.join(os.tmpdir(), 'gym-planner-shipped-'));
});
after(() => {
  if (STATE) fs.rmSync(STATE, { recursive: true, force: true });
});

/** The statePaths shape (DESIGN.md 4.1): the real repository root, the state folders in a temporary folder. */
function realPaths() {
  return {
    root: REPO,
    plans: path.join(STATE, 'plans'),
    inbox: path.join(STATE, 'plans', '_inbox'),
    cache: path.join(STATE, '.cache'),
    secrets: path.join(STATE, '.secrets'),
    tmp: path.join(STATE, '.tmp'),
  };
}

describe('the shipped database', () => {
  test('passes every check, V1 to V12, in consistency mode', async () => {
    const { loadRules } = await import('../../engine/rules/load.mjs');
    const paths = realPaths();
    const taxonomy = await loadTaxonomy(paths);
    const db = await loadDatabase(paths, taxonomy);
    const manifest = readJsonFile(path.join(REPO, 'data', 'exercises', 'manifest.json'));
    const report = await validateDatabase({
      db,
      manifest,
      taxonomy,
      rules: await loadRules(paths),
      rulesRaw: readJson(path.join(REPO, 'data', 'rules.json')),
      registry: readJsonFile(path.join(REPO, 'data', 'evidence', 'registry.json')),
      notesEn: readJsonFile(path.join(REPO, 'data', 'notes', 'en.json')),
    });
    assert.deepEqual(report.errors, [], show(report.errors));
    assert.equal(report.pass, true);
    assert.deepEqual([...report.ran].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1))), ALL_CHECKS);
    assert.equal(db.hash, manifest.contentHash);
    assert.equal(manifest.releases.at(-1).contentHash, db.hash);
    assert.equal(report.coverage.pass, true);
    assert.equal(report.coverage.units.length, 46);
    assert.deepEqual(report.coverage.units.filter((u) => !u.pass).map((u) => u.unit), []);
  });

  test('node engine/cli.mjs db-validate exits 0 with a passing report (R-05-079, R-12-005)', () => {
    const env = { ...process.env, GYM_PLANNER_STATE_DIR: STATE };
    delete env.HEVY_API_KEY;
    const child = spawnSync(process.execPath, ['engine/cli.mjs', 'db-validate'], { cwd: REPO, env, encoding: 'utf8', timeout: 120000 });
    assert.equal(child.status, 0, `exit ${child.status}; stdout: ${child.stdout?.slice(0, 4000)}; stderr: ${child.stderr?.slice(0, 2000)}`);
    const output = JSON.parse(child.stdout);
    assert.equal(output.ok, true);
    assert.equal(output.command, 'db-validate');
    assert.equal(output.data.pass, true);
    assert.deepEqual(output.data.errors, []);
  });
});

describe('the shipped database: evidence rules of BRIEF §3 and the mapping report of §5', () => {
  const registry = readJsonFile(path.join(REPO, 'data', 'evidence', 'registry.json'));
  const entries = () => {
    const paths = realPaths();
    return [...loadDatabase(paths, loadTaxonomy(paths)).entries.values()];
  };

  // R-03-021: "An expert's 'never do this exercise' becomes a caution tag with a rationale and a confidence level, not an
  // automatic ban". The registry words each such view as "Caution, <exercise>: ..."; wherever the database cites one,
  // a caution cites it too (in its sources or its dissent), so the view is never kept only as a tier's dissent.
  test('every expert "never do this" claim the database cites is carried by a caution with its rationale and confidence (R-03-021)', () => {
    const never = registry.sources.filter((s) => s.expert !== null).flatMap((s) => s.claims).filter((c) => /^Caution,/.test(c.claim)).map((c) => c.id);
    assert.ok(never.length > 0, 'the registry words never-do views as "Caution, ..."');
    const list = entries();
    const citedAnywhere = new Set(list.flatMap((e) => [
      ...['hypertrophy', 'strength'].flatMap((g) => [...e.tiers[g].sources, ...(e.tiers[g].dissent?.sources ?? [])]),
      ...e.cautions.flatMap((c) => [...c.sources, ...(c.dissent?.sources ?? [])]),
    ]));
    const carriers = (id) => list.flatMap((e) => e.cautions.filter((c) => c.sources.includes(id) || (c.dissent?.sources ?? []).includes(id)));
    const missing = never.filter((id) => citedAnywhere.has(id) && carriers(id).length === 0);
    assert.deepEqual(missing, [], 'cited only outside cautions');
    for (const id of never.filter((x) => citedAnywhere.has(x))) {
      for (const c of carriers(id)) {
        assert.ok(typeof c.why === 'string' && c.why.length > 0, `${c.id} gives its rationale`);
        assert.ok(['high', 'moderate', 'low'].includes(c.confidence), `${c.id} gives its confidence`);
      }
    }
  });

  test('db-validate prints the mapping report counts (R-05-067)', () => {
    const env = { ...process.env, GYM_PLANNER_STATE_DIR: STATE };
    delete env.HEVY_API_KEY;
    const child = spawnSync(process.execPath, ['engine/cli.mjs', 'db-validate'], { cwd: REPO, env, encoding: 'utf8', timeout: 120000 });
    assert.equal(child.status, 0, `exit ${child.status}; stdout: ${child.stdout?.slice(0, 2000)}`);
    const list = entries();
    const flagged = list.filter((e) => e.hevy.status === 'unresolved').length;
    assert.deepEqual(JSON.parse(child.stdout).data.counts.mapping, {
      mode: 'consistency',
      catalogFetchedAt: null,
      catalogTemplates: null,
      catalogBuiltins: null,
      resolved: list.filter((e) => e.hevy.status === 'resolved').length,
      flaggedUnresolved: flagged,
      matchedById: null,
      matchedByTitle: null,
      unresolved: flagged,
    });
  });
});
