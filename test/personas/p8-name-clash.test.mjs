// Persona P8 (DESIGN.md 13.3, 8.15; BRIEF §7 "If a plan with that name already exists, ask whether to replace it (by
// updating its routines in place), version it or rename it"): each answer to a plan-name clash, against one account.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

import { activeSessions, checkRoutineBody } from './driver/design.mjs';
import { PersonaRun, assertNoProblems, loadScript } from './driver/harness.mjs';

const script = loadScript('p8-name-clash');
const NAME = script.profile.planName;

describe('persona P8: plan-name clash (replace, version, rename)', () => {
  let run;
  let first;

  before(async () => {
    run = await PersonaRun.start(script);
  });
  after(async () => {
    if (run) await run.close();
  });

  const folders = () => run.fake.control.snapshot().folders;
  const routines = () => run.fake.control.snapshot().routines;

  /** The clash plan-new reports for the plan's name (5.2: no plan is created, the choices are offered). */
  async function clashFor(profile) {
    run.writeProfile(profile);
    const out = await run.planNew();
    assert.notEqual(out.created, true, `plan-new with a taken name creates nothing: ${JSON.stringify(out)}`);
    assert.equal(out.clash?.planId, first.plan.planId, 'the clash names the existing plan');
    assert.deepEqual([...out.choices].sort(), ['rename', 'replace', 'version'], 'replace, version or rename (BRIEF §7)');
    return out;
  }

  test('the first build saves the plan', async () => {
    first = await run.build();
    assert.equal(first.plan.name, NAME);
    assert.equal(folders().filter((f) => f.title === NAME).length, 1);
  });

  test('replace: the existing routines are updated in place, no new folder or routine', async () => {
    assert.ok(first, 'the first build ran');
    run.setClock('2026-11-24T08:00:00Z');
    const profile = run.profileFrom(run.historySummary, { ...script.profile, ...script.replace });
    await clashFor(profile);
    const staged = await run.planNew(['--on-clash', 'replace']);
    assert.equal(staged.planId ?? first.plan.planId, first.plan.planId, 'replace keeps the plan id');
    run.planId = first.plan.planId;
    await run.generate();
    const foldersBefore = folders().length;
    const routinesBefore = routines().length;
    const out = await run.previewAndApply({ label: 'replace' });
    assert.ok(out.applied, `replace preview issued no token: ${JSON.stringify(out.preview.questions)}`);
    assert.equal(out.preview.kind, 'replace', 'preview kind replace (5.3)');
    const problems = [];
    for (const w of out.writes) if (w.method !== 'PUT') problems.push(`${w.method} ${w.path}: a replace only updates in place`);
    const plan = run.recordPlan('replace');
    assert.equal(plan.header.source, 'rebuild', 'a rebuild version of the existing plan (8.15)');
    assert.equal(plan.header.version, 2);
    assert.equal(plan.profile.sessionCapMin, script.replace.sessionCapMin);
    assert.equal(plan.hevy.folderId, first.plan.hevy.folderId, 'the same folder');
    for (const session of activeSessions(plan)) {
      const old = first.plan.hevy.bindings[session.key]?.routineId;
      if (old && plan.hevy.bindings[session.key].routineId !== old) problems.push(`${session.key}: rebound from ${old}`);
      const put = out.writes.find((w) => w.path === `/v1/routines/${plan.hevy.bindings[session.key].routineId}`);
      if (!put) {
        problems.push(`${session.key}: no PUT`);
        continue;
      }
      problems.push(...checkRoutineBody(plan, session.key, put.body, { folderId: plan.hevy.folderId, noteVersion: plan.header.noteVersion }).map((x) => `${session.key}: ${x}`));
    }
    assertNoProblems('P8 replace', problems);
    assert.equal(folders().length, foldersBefore, 'no folder created');
    assert.equal(routines().length, routinesBefore, 'no routine created');
    run.checkPlan(plan, { label: 'replace' });
  });

  test('version: a new plan "<name> (2)" in a new folder, created after the preview', async () => {
    run.setClock('2026-11-25T08:00:00Z');
    await clashFor(run.profileFrom(run.historySummary, script.profile));
    const staged = await run.planNew(['--on-clash', 'version']);
    assert.equal(staged.name, `${NAME} (2)`, 'the first free n from 2 (8.15)');
    assert.notEqual(staged.planId, first.plan.planId, 'a new plan id');
    run.planId = staged.planId;
    run.profile.planName = staged.name;
    await run.generate();
    const out = await run.previewAndApply({ label: 'version' });
    assert.ok(out.applied, `version preview issued no token: ${JSON.stringify(out.preview.questions)}`);
    assert.equal(out.preview.kind, 'create');
    assert.ok(out.preview.writes.every((w) => w.permanent === true), 'the creates are listed as permanent before consent (8.15)');
    assert.deepEqual(out.writes[0].body, { routine_folder: { title: `${NAME} (2)` } });
    const plan = run.recordPlan('version');
    assert.equal(plan.header.version, 1);
    assert.notEqual(plan.hevy.folderId, first.plan.hevy.folderId, 'a new folder');
    assert.equal(folders().filter((f) => f.title === `${NAME} (2)`).length, 1);
    assert.equal(run.readPlan(first.plan.planId).header.version, 2, 'the original plan is untouched');
  });

  test('rename: a new name, a new plan id and folder', async () => {
    run.setClock('2026-11-26T08:00:00Z');
    run.writeProfile(run.profileFrom(run.historySummary, { ...script.profile, planName: script.rename }));
    const created = await run.planNew();
    assert.equal(created.created, true, 'a free name creates the plan');
    assert.equal(created.name, script.rename);
    await run.generate();
    const out = await run.previewAndApply({ label: 'rename' });
    assert.ok(out.applied);
    assert.deepEqual(out.writes[0].body, { routine_folder: { title: script.rename } });
    const plan = run.recordPlan('rename');
    assert.equal(plan.name, script.rename);
    assert.equal(folders().filter((f) => f.title === script.rename).length, 1);
  });

  test('a saved plan cannot be re-staged under another name (PLAN_IN_HEVY)', async () => {
    run.writeProfile(run.profileFrom(run.historySummary, { ...script.profile, planName: 'Another Name 4x' }));
    const out = await run.cli(['plan-new', '--profile', 'plans/_inbox/profile.json', '--plan', first.plan.planId], { code: 2 });
    assert.equal(out.error.code, 'PLAN_IN_HEVY', '8.15: a folder title cannot be renamed');
    assert.equal(run.readPlan(first.plan.planId).name, NAME, 'the saved plan keeps its name');
  });
});
