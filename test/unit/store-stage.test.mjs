// Tests for stageRun, the run record every preview writes (package S4-15; DESIGN.md 4.14 `stageRun`, 4.17 `RunFolder`
// and `previewToken`, section 3 run-folder row, 4.12 `held`, `userOwned`, `written` and the build's draft loads, 5.2
// `plan-preview --folder-clash same-name`, 5.3 "preview", 7.5 step 7 and H-EX-6 (a consented custom exercise); [SYN]
// 2.5 steps 2 and 3, 2.7, 2.3.10; 8.1 change 118 (d)). The world and its readings are in store-fake-harness.test.mjs.
//
// Readings of points the design leaves open (listed in the package's test report):
// - 4.17 lists the fields of preview.json; a field the run has no value for is still present (null, [] or {}), so
//   every field is checked by presence and the values given to stageRun by equality.
// - The name-clash answer is recorded as the clashing folder ids (5.2); their order is the implementation's, so the
//   ids are compared as a set.
// - The token covers the run record: any edit of preview.json after the preview gives TOKEN_MISMATCH at apply (4.17),
//   checked here for each field `apply` reads to re-validate or commit (held, routines, userOwned, written,
//   draftLoads, folderClash).

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { contentHash } from '../../engine/util/canonical.mjs';
import {
  DB,
  PLAN_ID,
  PREVIEW_AT,
  RESOLUTION,
  assertRefused,
  buildDraftLoads,
  buildVersion,
  calibrated,
  committedBuild,
  stageNext,
  world,
} from './store-fake-harness.test.mjs';

const RUN_FIELDS = [
  'schema',
  'planId',
  'runId',
  'createdAt',
  'source',
  'kind',
  'mode',
  'validationMode',
  'fromVersion',
  'headHash',
  'entries',
  'requests',
  'manual',
  'staged',
  'held',
  'routines',
  'userOwned',
  'written',
  'draftLoads',
  'account',
  'retiredCount',
  'refreshNotes',
  'folderClash',
  'questions',
  'token',
];
const REQUEST_FIELDS = ['method', 'path', 'routineId', 'entryId', 'title', 'body', 'fill', 'trackKeys', 'preUpdatedAt', 'preHash', 'pushed'];

const previewFile = (w, runId) => path.join(w.ts.planDir(PLAN_ID), 'runs', runId, 'preview.json');
const readPreview = (w, runId) => JSON.parse(fs.readFileSync(previewFile(w, runId), 'utf8'));
const idsOf = (head) => Object.fromEntries(head.prescription.sessions.map((s) => [s.key, head.hevy.bindings[s.key].routineId]));

/** The NoteWritten measure (4.18) of every managed note of a session, as a preview computes it from the routines it reads. */
function writtenFor(plan, sessionKey, over = {}) {
  const session = plan.prescription.sessions.find((s) => s.key === sessionKey);
  return Object.fromEntries(session.slots.map((slot, i) => [slot.key, { capped: false, hasStop: i === 0, withStop: 300 + i, ...(over[slot.key] ?? {}) }]));
}

describe('stageRun writes the RunFolder of DESIGN.md 4.17', () => {
  test("a build preview: every field of 4.17 and of each request, the build's values, the staged plan as given, and the token it prints", async (t) => {
    const w = await world(t, 'stage-build-record');
    const staged = w.stageBuild('run-0001');
    const preview = readPreview(w, 'run-0001');
    for (const field of RUN_FIELDS) assert.ok(Object.hasOwn(preview, field), `preview.json has ${field}`);
    assert.equal(preview.schema, 'preview/1');
    assert.equal(preview.planId, PLAN_ID);
    assert.equal(preview.runId, 'run-0001');
    assert.equal(preview.createdAt, PREVIEW_AT);
    assert.equal(preview.source, 'build');
    assert.equal(preview.kind, 'create');
    assert.equal(preview.mode, 'hevy');
    assert.equal(preview.validationMode, 'build');
    assert.equal(preview.fromVersion, null, 'a build starts from no version');
    assert.equal(preview.headHash, null);
    assert.deepEqual(preview.staged, buildVersion(), 'the staged plan as validated and stamped');
    assert.deepEqual(preview.questions, []);
    assert.match(staged.token ?? '', /^[0-9a-f]{16}$/);
    assert.equal(preview.token, staged.token, 'the token the preview prints');
    assert.deepEqual(staged.preview, preview, 'stageRun returns what it wrote');
    assert.equal(staged.file, `plans/${PLAN_ID}/runs/run-0001/preview.json`);
    assert.equal(preview.entries.length, preview.requests.length, 'one request per write-plan entry');
    for (const [i, request] of preview.requests.entries()) {
      for (const field of REQUEST_FIELDS) assert.ok(Object.hasOwn(request, field), `request ${i} has ${field}`);
    }
  });

  test("a build preview records the draft's per-slot week-one note instructions it was validated with (draftLoads, 4.12)", async (t) => {
    const w = await world(t, 'stage-build-loads');
    w.stageBuild('run-0001');
    const loads = buildDraftLoads();
    assert.ok(loads.length > 0, 'test setup: the toy draft has loads');
    assert.deepEqual(readPreview(w, 'run-0001').draftLoads, loads);
  });

  test("the name-clash question's \"Use same name\" answer is recorded with the clashing folder ids, so the token covers it (5.2 --folder-clash same-name)", async (t) => {
    const w = await world(t, 'stage-folder-clash');
    const without = w.stageBuild('run-0001');
    const withClash = w.stageBuild('run-0002', { folderClash: { choice: 'same-name', folderIds: [9002, 9001] } });
    const clash = readPreview(w, 'run-0002').folderClash;
    assert.equal(clash?.choice, 'same-name', JSON.stringify(clash));
    assert.deepEqual([...new Set(clash.folderIds)].sort((a, b) => a - b), [9001, 9002], 'the clashing folders the user accepted');
    assert.equal(readPreview(w, 'run-0001').folderClash, null, 'no answer, no record');
    assert.notEqual(withClash.token, without.token);
  });

  test('a preview with open questions is staged with them and prints no token; the stamp and the token wait for the answers (5.3; 8.1 change 118 d)', async (t) => {
    const w = await world(t, 'stage-questions');
    const question = { id: 'q-name-clash', kind: 'name-clash', header: 'Name clash', text: 'A folder has this name.', options: [{ id: 'rename', label: 'Rename plan' }, { id: 'same-name', label: 'Use same name' }], recommended: 'rename' };
    const staged = w.stageBuild('run-0001', { questions: [question] });
    assert.equal(staged.token ?? null, null);
    const preview = readPreview(w, 'run-0001');
    assert.deepEqual(preview.questions, [question], 'the next preview of the run answers them from the answers file');
    assert.equal(preview.token ?? null, null);
  });
});

describe('a recalculation preview records held, routines, userOwned and written for apply (DESIGN.md 4.12, 4.14, 4.17; [SYN] 2.5 steps 2 and 3)', () => {
  async function recalcWorld(t, label) {
    const w = await world(t, label);
    const { head } = await committedBuild(w);
    return { w, head, next: calibrated(head), ids: idsOf(head) };
  }

  test("held and routines are recorded as given, and no request is planned for a held or a skipped session; the token is issued (a rebase's skipped routine never blocks it)", async (t) => {
    const { w, head, next, ids } = await recalcWorld(t, 'stage-held');
    const routines = [
      { session: 'A', routineId: ids.A, status: 'resolved', layout: 'plan' },
      { session: 'B', routineId: ids.B, status: 'resolved', layout: 'plan' },
      { session: 'C', routineId: ids.C, status: 'skipped', questions: ['q-0123456789ab'] },
    ];
    const staged = await stageNext(w, head, next, 'run-0002', { held: ['B'], routines });
    const preview = readPreview(w, 'run-0002');
    assert.deepEqual(preview.held, ['B']);
    assert.deepEqual(preview.routines, routines);
    assert.deepEqual(preview.entries.map((e) => e.session), ['A'], 'only A is written');
    assert.deepEqual(preview.requests.map((r) => r.routineId), [ids.A]);
    assert.match(staged.token ?? '', /^[0-9a-f]{16}$/);
    assert.deepEqual(preview.staged, next, 'the staged plan as given');
  });

  test('userOwned and written are recorded as the preview computed them, for every managed note (4.18 NoteWritten)', async (t) => {
    const { w, head, next } = await recalcWorld(t, 'stage-written');
    const written = { A: writtenFor(next, 'A', { A0: { capped: true, hasStop: true, withStop: 9990 } }), B: writtenFor(next, 'B'), C: writtenFor(next, 'C') };
    const userOwned = { A: { A1: ['HOW'] }, C: { C2: ['SWAP'] } };
    await stageNext(w, head, next, 'run-0002', { written, userOwned });
    const preview = readPreview(w, 'run-0002');
    assert.deepEqual(preview.written, written);
    assert.deepEqual(preview.userOwned, userOwned);
  });
});

describe('the token covers the run record: an edit after the preview is TOKEN_MISMATCH at apply (DESIGN.md 4.17)', () => {
  const edits = {
    held: (p) => {
      p.held = ['A'];
    },
    routines: (p) => {
      p.routines = [{ session: 'A', routineId: 'r-a', status: 'skipped', questions: ['q-0123456789ab'] }];
    },
    userOwned: (p) => {
      p.userOwned = { A: { A0: ['HOW'] } };
    },
    written: (p) => {
      p.written = { A: { A0: { capped: true, hasStop: false, withStop: 10_050 } } };
    },
    draftLoads: (p) => {
      p.draftLoads = [];
    },
    folderClash: (p) => {
      p.folderClash = { choice: 'same-name', folderIds: [9001] };
    },
  };

  for (const [field, edit] of Object.entries(edits)) {
    test(`an edited ${field}`, async (t) => {
      const w = await world(t, `stage-edit-${field}`);
      const { token } = w.stageBuild('run-0001');
      const preview = readPreview(w, 'run-0001');
      edit(preview);
      fs.writeFileSync(previewFile(w, 'run-0001'), `${JSON.stringify(preview, null, 2)}\n`, 'utf8');
      await assertRefused(w, () => w.apply({ token }), 'TOKEN_MISMATCH', 5);
    });
  }

  test('a preview copied into another run folder never matches the token it printed', async (t) => {
    const w = await world(t, 'stage-copied');
    const { token } = w.stageBuild('run-0001');
    const target = previewFile(w, 'run-0002');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(previewFile(w, 'run-0001'), target);
    await assertRefused(w, () => w.apply({ runId: 'run-0002', token }), 'TOKEN_MISMATCH', 5);
  });
});

describe('a consented custom exercise is staged with its template POST first and a placeholder the apply fills (DESIGN.md 4.14 stageRun, 5.3, 7.5 step 7; H-EX-6; S415-R05)', () => {
  const CUSTOM = 'lat_raise_custom';

  /** The toy database with one custom exercise that Hevy has no template for (unresolved, [TAX] T13). */
  function customDb() {
    const entry = structuredClone(DB.entries.get('lat_raise_cable'));
    entry.id = CUSTOM;
    entry.hevy = { ...entry.hevy, status: 'unresolved', templateId: null, customTitle: 'Lateral Raise Custom (Cable)' };
    const entries = new Map(DB.entries);
    entries.set(CUSTOM, entry);
    return { ...DB, entries };
  }

  /** Version 1 with C3 replaced by the consented custom exercise, its slot holding `custom:<entryId>` (4.11 buildPool, 4.14). */
  function customVersion() {
    const plan = buildVersion();
    plan.profile.consents.customExercises = [CUSTOM];
    const slot = plan.prescription.sessions[2].slots[3];
    slot.entryId = CUSTOM;
    slot.templateId = `custom:${CUSTOM}`;
    const track = plan.prescription.tracks[slot.trackId];
    track.entryId = CUSTOM;
    track.templateId = `custom:${CUSTOM}`;
    plan.header.contentHash = contentHash(plan.prescription);
    return plan;
  }

  test('the template POST comes first, then the folder, then the routines; routine C carries custom:<entryId> with a fill', async (t) => {
    const w = await world(t, 'stage-custom');
    const resolution = structuredClone(RESOLUTION);
    resolution.entries[CUSTOM] = { status: 'unavailable', via: null, templateId: null, reason: 'not_found', titleDrift: null, candidates: [], keptBy: null };
    const { preview } = w.stageBuild('run-0001', { staged: customVersion(), db: customDb(), resolution });
    const requests = preview.requests;
    assert.deepEqual(requests.slice(0, 2).map((r) => `${r.method} ${r.path}`), ['POST /v1/exercise_templates', 'POST /v1/routine_folders']);
    assert.equal(requests[0].entryId, CUSTOM);
    assert.equal(requests[0].body.exercise.title, 'Lateral Raise Custom (Cable)', 'the custom title of the entry ([TAX] T13)');
    const c = requests.find((r) => r.body?.routine?.title === 'C - Full Body');
    assert.equal(c.body.routine.exercises[3].exercise_template_id, `custom:${CUSTOM}`, 'the placeholder until the template POST returns its id');
    assert.ok(c.fill !== null && c.fill !== undefined, 'the request records what the apply fills in');
    for (const r of requests.filter((x) => x.body?.routine && x !== c)) {
      assert.ok(r.body.routine.exercises.every((e) => !String(e.exercise_template_id).startsWith('custom:')), 'no other routine holds a placeholder');
    }
  });
});
