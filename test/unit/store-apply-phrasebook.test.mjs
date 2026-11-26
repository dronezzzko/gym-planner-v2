// Tests for the phrasebook a translated plan is applied with (package S4-15; DESIGN.md 4.14 applyRun and stageRun,
// 4.17 RunFolder, 5.2 plan-preview, recalc-preview and rollback-preview, 10.4; review findings REG-01 and CLI-06). The
// world and its readings are in store-fake-harness.test.mjs.
//
// Readings of points the design leaves open (listed in the package's test report):
// - Every preview keeps the phrasebook it validated and stamped the staged plan with in its run folder
//   (`runs/<run>/phrasebook.json`, none for English) and writes it before `stageRun`, which records its content hash
//   in preview.json (`phrasebookHash`), so the token covers it. `apply` re-checks with that copy, never with the plan's
//   own `plans/<id>/phrasebook.json`, which a preview leaves as the head has it (5.2: a preview writes only its run
//   folder).
// - A run copy that differs from the hash the preview recorded (edited, planted or removed after the preview) is
//   TOKEN_MISMATCH (exit 5, `details.reason: "phrasebook"`), before any request.
// - The commit installs the run's phrasebook as the plan's (`plans/<id>/phrasebook.json`), and removes the plan's when
//   the run has none, so the next preview reads the phrasebook of the committed head.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { validatePlan } from '../../engine/plan/validate.mjs';
import { contentHash } from '../../engine/util/canonical.mjs';
import { engineError } from './store-harness.test.mjs';
import {
  PLAN_ID,
  assertRefused,
  buildDraftLoads,
  buildVersion,
  calibrated,
  committedBuild,
  inputs,
  readJsonOrNull,
  stageNext,
  validationContext,
  world,
} from './store-fake-harness.test.mjs';

const PAIN_DE = 'Schmerz: leicht und gleichbleibend ist in Ordnung; stechend, zunehmend oder anhaltend heißt aufhören und tauschen.';
const DISCLAIMER_DE = 'Allgemeine Hinweise, keine medizinische Beratung.';
const german = (pain = PAIN_DE) => ({ schema: 'phrasebook/1', lang: 'de', phrases: { 'routine.pain': pain, 'routine.disclaimer': DISCLAIMER_DE } });

const runFile = (w, runId, name) => path.join(w.ts.planDir(PLAN_ID), 'runs', runId, name);
const planPhrasebookFile = (w) => path.join(w.ts.planDir(PLAN_ID), 'phrasebook.json');
const writeJson = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
};

/** The current inputs without a phrasebook, so `applyRun` takes the run's as the CLI does. */
function inputsFromState() {
  const given = inputs();
  delete given.phrasebook;
  return given;
}

/** `plan` stamped by the validator with `phrasebook` (the stamp's inputs hash names it), as a preview stamps it. */
function stampedWith(plan, head, mode, phrasebook, draftLoads = []) {
  const ctx = validationContext(plan, head, mode, { phrasebook });
  const toCheck = draftLoads.length > 0 ? { ...plan, draft: { loads: draftLoads } } : plan;
  const result = validatePlan(toCheck, ctx);
  assert.equal(result.passed, true, `test setup: the plan passes with the phrasebook: ${JSON.stringify(result.blocking)}`);
  plan.validation = result.stamp;
  plan.versions.phrasebook = phrasebook === null ? null : { lang: phrasebook.lang, hash: contentHash(phrasebook) };
  plan.notes.phrasebookHash = phrasebook === null ? null : contentHash(phrasebook);
  return plan;
}

/** The build preview of a German version 1, its phrasebook kept in the run folder before staging, as plan-preview does. */
function stageGermanBuild(w, phrasebook = german()) {
  const staged = stampedWith(buildVersion(), null, 'build', phrasebook, buildDraftLoads());
  writeJson(runFile(w, 'run-0001', 'phrasebook.json'), phrasebook);
  return w.stageBuild('run-0001', { staged, phrasebook });
}

/** A committed German version 1 and a German version 2 (a calibration) staged as run-0002 with `phrasebook`. */
async function stagedGermanRecalc(t, label, phrasebook) {
  const w = await world(t, label);
  const first = stageGermanBuild(w);
  const applied = await w.apply({ token: first.token, inputs: inputsFromState() });
  assert.equal(applied.applied, true, `test setup: version 1 applies: ${JSON.stringify(applied)}`);
  const head = w.head();
  const next = stampedWith(calibrated(head), head, 'recalc', phrasebook);
  if (phrasebook !== null) writeJson(runFile(w, 'run-0002', 'phrasebook.json'), phrasebook);
  const staged = await stageNext(w, head, next, 'run-0002', { phrasebook });
  w.fake.requests.length = 0;
  return { w, head, token: staged.token, apply: (over = {}) => w.apply({ runId: 'run-0002', token: staged.token, inputs: inputsFromState(), ...over }) };
}

describe('a translated plan is applied with the phrasebook its preview staged in the run folder (REG-01, CLI-06)', () => {
  test('stageRun records the content hash of the run folder phrasebook in preview.json, null for a run without one', async (t) => {
    const w = await world(t, 'pb-record');
    const phrasebook = german();
    stageGermanBuild(w, phrasebook);
    assert.equal(readJsonOrNull(runFile(w, 'run-0001', 'preview.json')).phrasebookHash, contentHash(phrasebook));
    const w2 = await world(t, 'pb-record-en');
    w2.stageBuild('run-0001');
    assert.equal(readJsonOrNull(runFile(w2, 'run-0001', 'preview.json')).phrasebookHash, null);
  });

  test('a German build applies (no VALIDATION_STAMP_MISSING) and its phrasebook becomes the plan\'s', async (t) => {
    const w = await world(t, 'pb-build');
    const phrasebook = german();
    const { token } = stageGermanBuild(w, phrasebook);
    assert.equal(fs.existsSync(planPhrasebookFile(w)), false, 'test setup: the preview left no phrasebook outside its run folder');
    const result = await w.apply({ token, inputs: inputsFromState() });
    assert.equal(result.applied, true, JSON.stringify(result));
    assert.deepEqual(readJsonOrNull(planPhrasebookFile(w)), phrasebook, 'the commit installs the run phrasebook as the plan\'s');
    const head = w.head();
    assert.equal(head.header.version, 1);
    assert.equal(head.notes.phrasebookHash, contentHash(phrasebook));
  });

  test('a dry run of a German build passes the same checks and leaves the plan\'s phrasebook alone', async (t) => {
    const w = await world(t, 'pb-build-dry');
    const { token } = stageGermanBuild(w);
    const result = await w.apply({ token, confirm: false, inputs: inputsFromState() });
    assert.equal(result.dryRun, true, JSON.stringify(result));
    assert.equal(fs.existsSync(planPhrasebookFile(w)), false);
    assert.deepEqual(w.writes(), []);
  });

  test('a recalculation with a new phrasebook applies with the run\'s copy, not the plan\'s, and commits it', async (t) => {
    const changed = german('Schmerz: leicht ist in Ordnung; stechend oder zunehmend heißt aufhören und tauschen.');
    const { w, apply } = await stagedGermanRecalc(t, 'pb-recalc', changed);
    assert.deepEqual(readJsonOrNull(planPhrasebookFile(w)), german(), 'test setup: the plan still holds the phrasebook of version 1');
    const result = await apply();
    assert.equal(result.applied, true, JSON.stringify(result));
    assert.equal(w.head().header.version, 2);
    assert.deepEqual(readJsonOrNull(planPhrasebookFile(w)), changed, 'the commit installs the run phrasebook');
  });

  test('a recalculation of a German plan staged without a phrasebook (English) removes the plan\'s at the commit', async (t) => {
    const { w, apply } = await stagedGermanRecalc(t, 'pb-recalc-en', null);
    assert.ok(fs.existsSync(planPhrasebookFile(w)), 'test setup: the plan holds the German phrasebook');
    const result = await apply();
    assert.equal(result.applied, true, JSON.stringify(result));
    assert.equal(fs.existsSync(planPhrasebookFile(w)), false, 'the committed head has no phrasebook');
  });
});

describe('the run folder phrasebook is pinned by the token (DESIGN.md 4.17: an edited run folder never applies)', () => {
  const phrasebookEdited = (error) => {
    engineError('TOKEN_MISMATCH', 5)(error);
    assert.equal(error.details?.reason, 'phrasebook', JSON.stringify(error.details));
    return true;
  };

  test('a run phrasebook edited after the preview is TOKEN_MISMATCH (exit 5): nothing sent, no journal, the plan folder unchanged', async (t) => {
    const w = await world(t, 'pb-edited');
    const { token } = stageGermanBuild(w);
    writeJson(runFile(w, 'run-0001', 'phrasebook.json'), german('Schmerz ist egal, weiter so.'));
    await assertRefused(w, () => w.apply({ token, inputs: inputsFromState() }), 'TOKEN_MISMATCH', 5);
    await assert.rejects(() => w.apply({ token, inputs: inputsFromState() }), phrasebookEdited);
  });

  test('a phrasebook planted in the folder of a run staged without one is TOKEN_MISMATCH (exit 5), also for a dry run', async (t) => {
    const w = await world(t, 'pb-planted');
    const { token } = w.stageBuild('run-0001');
    writeJson(runFile(w, 'run-0001', 'phrasebook.json'), german());
    await assertRefused(w, () => w.apply({ token, inputs: inputsFromState() }), 'TOKEN_MISMATCH', 5);
    await assert.rejects(() => w.apply({ token, confirm: false, inputs: inputsFromState() }), phrasebookEdited);
    assert.equal(fs.existsSync(runFile(w, 'run-0001', 'writeplan.json')), false, 'no writeplan.json');
  });

  test('a run phrasebook removed after the preview is TOKEN_MISMATCH (exit 5)', async (t) => {
    const w = await world(t, 'pb-removed');
    const { token } = stageGermanBuild(w);
    fs.rmSync(runFile(w, 'run-0001', 'phrasebook.json'));
    await assertRefused(w, () => w.apply({ token, inputs: inputsFromState() }), 'TOKEN_MISMATCH', 5);
  });

  test('a recalculation\'s run phrasebook edited after the preview is TOKEN_MISMATCH (exit 5) and the head stays', async (t) => {
    const { w, apply } = await stagedGermanRecalc(t, 'pb-recalc-edited', german('Schmerz: leicht ist in Ordnung.'));
    writeJson(runFile(w, 'run-0002', 'phrasebook.json'), german('Schmerz: immer weiter.'));
    await assertRefused(w, () => apply(), 'TOKEN_MISMATCH', 5);
    assert.equal(w.head().header.version, 1);
  });
});
