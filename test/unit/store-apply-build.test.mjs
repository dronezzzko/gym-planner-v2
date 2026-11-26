// Tests for a confirmed build apply against the local fake (package S4-15; DESIGN.md 4.14 applyRun, 5.2 "apply", 6c
// plan file, 7.4, 7.5 steps 1 to 7, 13.3 build-dry-run and verification; [SYN] 2.6, 2.7, 4.4, E19; REQUIREMENTS
// R-07-155, R-09-090, R-09-091), and of a build with a consented custom exercise (DESIGN.md 4.11 buildPool, 4.14
// stageRun and applyRun, 5.3 "Apply dry run", 7.5 steps 4, 5 and 7; [TAX] T4, T13; PLATFORM-FACTS H-EX-6). The world
// (fake, client, toy plan) and its readings are in store-fake-harness.test.mjs.
//
// Readings of points the design leaves open (listed in the package's test report):
// - The journal is read through SYN 4.4's top-level fields (`runId`, `fromVersion`, `toVersion`, `staged`, `entries`);
//   an entry holds its payload as one of its own values (SYN 4.4 calls it `payload`), and an id is "recorded" when it
//   appears anywhere in the journal file.
// - A folder has no read-back (7.5 step 6 verifies routines), so its write status is `written` or `verified`; so has a
//   custom template.
// - `runtime.pushed[<session>].payloadHash` (6c) is contentHash (4.1) of the body sent.
// - The fake's `dropOneSet` variant drops the last set of a routine's first exercise with sets (12.1), so the mismatch
//   names `ex0.sets.length`, 4.4's writeDiffs path.
// - The consented custom exercise is the toy plan's C3 entry (the dumbbell lateral raise) copied as an unresolved entry
//   with its own custom title ([TAX] T13), so routine C's estimate and grid stay as validated; version 1 is stamped by
//   the validator against that database and a resolution in which the entry is unavailable with reason not_found
//   (4.11 buildPool). A same-title template the user makes in the Hevy app after the preview is created through the
//   fake's API (12.1 has no control operation for it) and its request is dropped from the record; the apply's inputs
//   still hold the preview's resolution, as the cached catalog does until the next sync.
// - At apply, the account's custom templates of the entry's exact title count as [TAX] T4 counts them (NFC, trimmed,
//   case-sensitive): exactly one of the entry's type is its template (title_custom) and is used; one of another type
//   (type_mismatch) or several (ambiguous_title) leave the entry unavailable, which consent never creates (4.11), so its
//   template write fails and nothing is bound to them. The design names no code for that refusal: the tests read the
//   codes applyRun reports, CUSTOM_TEMPLATE_CLASH on the template's write and DEPENDENCY_FAILED on the routine write
//   that needed its id.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { loadLinks } from '../../engine/catalog/links.mjs';
import { validatePlan } from '../../engine/plan/validate.mjs';
import { contentHash } from '../../engine/util/canonical.mjs';
import { validateJson } from '../../engine/util/json-schema.mjs';
import { REPO } from './store-harness.test.mjs';
import {
  DB,
  PLAN_ID,
  PLAN_NAME,
  RESOLUTION,
  buildDraftLoads,
  buildVersion,
  inputs,
  journalHolds,
  postsTitled,
  stringsIn,
  validationContext,
  world,
} from './store-fake-harness.test.mjs';

const PLAN_SCHEMA = JSON.parse(fs.readFileSync(path.join(REPO, 'schemas', 'plan.schema.json'), 'utf8'));
const PLAN = buildVersion();
const SESSIONS = PLAN.prescription.sessions;
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

/** A clean build, applied after its dry run, with the ids the fake gave. */
async function appliedBuild(t, label, opts) {
  const w = await world(t, label, opts);
  const staged = w.stageBuild('run-0001');
  const dry = await w.apply({ token: staged.token, confirm: false });
  const clientsAfterDryRun = w.writeEnabledClients();
  const result = await w.apply({ token: staged.token });
  const snap = w.fake.control.snapshot();
  const folderId = snap.folders.length === 1 ? snap.folders[0].id : null;
  const idOf = (title) => snap.routines.find((r) => r.title === title)?.id ?? null;
  return { w, staged, dry, result, snap, folderId, idOf, clientsAfterDryRun, head: w.head() };
}

/** A body with the routine's folder id blanked, to compare a payload pinned before the folder existed. */
function unfilled(body) {
  return body?.routine ? { routine: { ...body.routine, folder_id: null } } : body;
}

/** Whether some own value of `entry` deep-equals `value`. */
function holdsValue(entry, value) {
  return Object.values(entry ?? {}).some((v) => {
    try {
      assert.deepEqual(unfilled(v), unfilled(value));
      return true;
    } catch {
      return false;
    }
  });
}

describe('a confirmed build against the fake (DESIGN.md 7.5; [SYN] 2.6, 2.7)', () => {
  test('writes the journal before the first request: one entry per write holding its payload, and the staged version', async (t) => {
    const { w } = await appliedBuild(t, 'build-journal-first');
    const first = w.writeSnapshots[0];
    assert.equal(`${first.method} ${first.path}`, 'POST /v1/routine_folders');
    const j = first.journal;
    assert.ok(j !== null, 'journal.json is on disk when the first write leaves (7.5 step 2)');
    assert.equal(j.runId, 'run-0001');
    assert.equal(j.fromVersion ?? null, null, 'a build starts from no version');
    assert.equal(j.toVersion, 1);
    assert.equal(j.staged?.header?.contentHash, PLAN.header.contentHash, 'the staged next plan.json');
    assert.deepEqual(j.staged?.prescription, PLAN.prescription);
    const sent = w.writes();
    assert.equal(j.entries.length, sent.length, 'one entry per write');
    for (const [i, r] of sent.entries()) assert.ok(holdsValue(j.entries[i], r.body), `entry ${i} pins the payload of ${r.method} ${r.path}`);
  });

  test('records each id Hevy returns before the next write: the folder id before the first routine POST, each routine id before the next', async (t) => {
    const { w, folderId, idOf } = await appliedBuild(t, 'build-ids');
    const snaps = w.writeSnapshots;
    assert.deepEqual(snaps.map((s) => `${s.method} ${s.path}`), ['POST /v1/routine_folders', ...SESSIONS.map(() => 'POST /v1/routines')]);
    assert.ok(journalHolds(snaps[1].journal, folderId), 'the folder id is in the journal before the first routine POST (7.5 step 4)');
    for (let i = 1; i < SESSIONS.length; i += 1) {
      const previous = idOf(SESSIONS[i - 1].title);
      assert.ok(journalHolds(snaps[i + 1].journal, previous), `routine ${SESSIONS[i - 1].key}'s id is in the journal before routine ${SESSIONS[i].key} is sent`);
    }
  });

  test('sends the folder POST, then one routine POST per session in session order, each read back before the next write', async (t) => {
    const { w, folderId, idOf } = await appliedBuild(t, 'build-order');
    const writes = w.writes();
    assert.deepEqual(writes.map((r) => r.body.routine_folder?.title ?? r.body.routine?.title), [PLAN_NAME, ...SESSIONS.map((s) => s.title)]);
    for (const r of writes.slice(1)) assert.equal(r.body.routine.folder_id, folderId, 'into the plan folder');
    const requests = w.fake.requests;
    for (const s of SESSIONS) {
      const id = idOf(s.title);
      const at = requests.findIndex((r) => r.method === 'POST' && r.body?.routine?.title === s.title);
      const next = requests.findIndex((r, k) => k > at && r.method !== 'GET');
      const until = next === -1 ? requests.length : next;
      assert.ok(
        requests.slice(at + 1, until).some((r) => r.method === 'GET' && r.path === `/v1/routines/${id}`),
        `routine ${s.key} is read back before the next write (7.5 step 6)`,
      );
    }
    assert.equal(writes.length, 1 + SESSIONS.length, 'nothing else is written');
  });

  test('commits version 1 with the Hevy ids, one active binding per session and the read-back as baseline; the journal deleted, plan.md written', async (t) => {
    const { w, head, folderId, idOf } = await appliedBuild(t, 'build-commit');
    assert.equal(head.header.version, 1);
    assert.match(head.header.appliedAt ?? '', ISO_INSTANT, 'appliedAt set');
    assert.equal(head.header.verification, 'verified');
    assert.equal(head.header.contentHash, PLAN.header.contentHash, 'the staged prescription, unchanged');
    assert.deepEqual(head.prescription, PLAN.prescription);
    assert.equal(head.hevy.mode, 'hevy');
    assert.equal(head.hevy.folderId, folderId, 'the folder id Hevy returned');
    assert.equal(head.hevy.folderTitle, PLAN_NAME);
    const sent = w.writes();
    for (const s of SESSIONS) {
      const id = idOf(s.title);
      assert.ok(typeof id === 'string' && id !== '', `routine ${s.key} exists in the fake`);
      assert.deepEqual(head.hevy.bindings[s.key], { routineId: id, routineIdHistory: [], status: 'active' }, `binding of ${s.key}`);
      const pushed = head.runtime.pushed[s.key];
      const body = sent.find((r) => r.body?.routine?.title === s.title).body;
      assert.equal(pushed.payloadHash, contentHash(body), `${s.key}: the payload sent`);
      assert.equal(pushed.baseline.title, s.title, `${s.key}: the read-back is the baseline`);
      assert.equal(pushed.baseline.folderId, folderId);
      assert.deepEqual(pushed.baseline.exercises.map((e) => e.templateId), s.slots.map((slot) => slot.templateId));
      assert.deepEqual(pushed.baseline.exercises.map((e) => e.sets.length), body.routine.exercises.map((e) => e.sets.length));
      assert.equal(pushed.verification.status, 'verified', `${s.key} verified`);
      assert.equal(pushed.verification.routineNote, 'not_readable', 'the routine note cannot be read back (H-RT-9, R-07-155)');
    }
    assert.equal(w.journal(), null, 'the journal is deleted at the commit');
    const md = fs.readFileSync(path.join(w.ts.planDir(PLAN_ID), 'plan.md'), 'utf8');
    assert.ok(md.includes(PLAN_NAME), 'plan.md, the readable twin, names the plan');
  });

  test('returns the summary of 5.2: version 1, verified, every write with its id, routineNote not_readable, nothing retired, not partial', async (t) => {
    const { result, folderId, idOf } = await appliedBuild(t, 'build-result');
    assert.equal(result.applied, true);
    assert.equal(result.version, 1);
    assert.equal(result.verification, 'verified');
    assert.deepEqual(result.retired, []);
    assert.equal(result.partial, false);
    assert.equal(result.writes.length, 1 + SESSIONS.length);
    const [folder, ...routines] = result.writes;
    assert.equal(folder.op, 'POST');
    assert.equal(folder.title, PLAN_NAME);
    assert.ok(['written', 'verified'].includes(folder.status), `the folder was written: ${folder.status}`);
    assert.equal(String(folder.id), String(folderId));
    assert.deepEqual(
      routines.map((x) => ({ op: x.op, title: x.title, status: x.status, id: x.id, routineNote: x.routineNote })),
      SESSIONS.map((s) => ({ op: 'POST', title: s.title, status: 'verified', id: idOf(s.title), routineNote: 'not_readable' })),
    );
  });

  test('the committed plan is a valid plan file (schemas/plan.schema.json)', async (t) => {
    const { head } = await appliedBuild(t, 'build-schema');
    assert.deepEqual(validateJson(PLAN_SCHEMA, head), []);
  });

  test('the fake holds exactly the planned folder and routines, with the planned exercises and the routine note', async (t) => {
    const { snap, folderId, w } = await appliedBuild(t, 'build-fake');
    assert.deepEqual(snap.folders.map((f) => f.title), [PLAN_NAME]);
    assert.deepEqual(snap.routines.map((r) => r.title).sort(), SESSIONS.map((s) => s.title).sort(), 'one routine per session, no duplicate');
    for (const s of SESSIONS) {
      const r = snap.routines.find((x) => x.title === s.title);
      assert.equal(r.folder_id, folderId);
      assert.deepEqual(r.exercises.map((e) => e.exercise_template_id), s.slots.map((slot) => slot.templateId));
      const sent = w.writes().find((x) => x.body?.routine?.title === s.title).body.routine;
      assert.equal(r.notes, sent.notes, 'the routine note sent is stored');
      assert.ok(r.notes.startsWith(`${PLAN_NAME} v1.`), 'its first line names the plan and the version (10.3)');
    }
  });

  test('a write-enabled client is made only by the confirmed apply, never by its dry run (7.5 step 1)', async (t) => {
    const { w, clientsAfterDryRun } = await appliedBuild(t, 'build-client');
    assert.equal(clientsAfterDryRun, 0, 'the dry run made no write-enabled client');
    assert.ok(w.writeEnabledClients() >= 1, 'the confirmed apply made one');
  });

  test('server-filled reps on ranged sets still verify, and the read-back with them becomes the baseline ([SYN] E19; variant fillRangedReps)', async (t) => {
    const { result, head } = await appliedBuild(t, 'build-filled-reps', { variants: { fillRangedReps: 'start' } });
    assert.equal(result.verification, 'verified');
    assert.ok(result.writes.slice(1).every((x) => x.status === 'verified'), JSON.stringify(result.writes));
    const ranged = head.runtime.pushed.A.baseline.exercises.flatMap((e) => e.sets).filter((s) => s.repRange);
    assert.ok(ranged.length > 0, 'test setup: routine A has ranged sets');
    for (const s of ranged) assert.equal(s.reps, s.repRange.start, 'the baseline holds what Hevy holds');
  });

  test('a read-back that lost a set is mismatch with the fields named; it is still the baseline; the version is unverified (7.5 step 6; variant dropOneSet)', async (t) => {
    const { result, head, w } = await appliedBuild(t, 'build-drop-set', { variants: { dropOneSet: true } });
    assert.equal(result.applied, true, 'the write happened, so the version is committed');
    assert.equal(result.verification, 'unverified');
    assert.equal(head.header.verification, 'unverified', 'reported until a later write verifies (R-09-091)');
    assert.equal(result.partial, false, 'nothing was skipped, refused or left unwritten');
    for (const [i, s] of SESSIONS.entries()) {
      const write = result.writes[i + 1];
      assert.equal(write.status, 'mismatch', `${s.key}: ${JSON.stringify(write)}`);
      assert.ok(Array.isArray(write.fields) && write.fields.includes('ex0.sets.length'), `${s.key}: the set count of the first exercise, as a writeDiffs path (4.4): ${JSON.stringify(write.fields)}`);
      const pushed = head.runtime.pushed[s.key];
      assert.equal(pushed.verification.status, 'mismatch');
      assert.ok(pushed.verification.fields.includes('ex0.sets.length'), `${s.key}: the stored verification names it too`);
      const sent = w.writes().find((x) => x.body?.routine?.title === s.title).body.routine;
      const sentSets = sent.exercises.reduce((n, e) => n + e.sets.length, 0);
      const keptSets = pushed.baseline.exercises.reduce((n, e) => n + e.sets.length, 0);
      assert.equal(keptSets, sentSets - 1, `${s.key}: the baseline is the read-back, one set short`);
    }
  });
});

describe('a consented custom exercise at a confirmed build: created once, or a same-title one used or refused (DESIGN.md 4.11, 4.14, 7.5; [TAX] T4, T13; H-EX-6; S415-R04, S415-R05)', () => {
  const CUSTOM = 'lat_raise_custom';
  const TITLE = 'Lateral Raise Custom (Dumbbell)';
  const C = SESSIONS.find((s) => s.key === 'C');
  const AT = 3;

  const CUSTOM_DB = (() => {
    const entry = structuredClone(DB.entries.get('lat_raise_db'));
    entry.id = CUSTOM;
    entry.hevy = { status: 'unresolved', customTitle: TITLE, type: 'weight_reps', reason: 'not in the catalog' };
    const entries = new Map(DB.entries);
    entries.set(CUSTOM, entry);
    return { ...DB, entries };
  })();
  const CUSTOM_RESOLUTION = (() => {
    const resolution = structuredClone(RESOLUTION);
    resolution.entries[CUSTOM] = { status: 'unavailable', via: null, templateId: null, reason: 'not_found', titleDrift: null, candidates: [], keptBy: null };
    return resolution;
  })();

  /** Version 1 with C3 the consented custom exercise, its slot and track holding custom:<entryId> (4.11), stamped. */
  function customVersion() {
    const plan = buildVersion();
    plan.profile.consents.customExercises = [CUSTOM];
    const slot = plan.prescription.sessions.find((s) => s.key === 'C').slots[AT];
    for (const holder of [slot, plan.prescription.tracks[slot.trackId]]) {
      holder.entryId = CUSTOM;
      holder.templateId = `custom:${CUSTOM}`;
    }
    plan.header.contentHash = contentHash(plan.prescription);
    const ctx = validationContext(plan, null, 'build', { db: CUSTOM_DB, resolution: CUSTOM_RESOLUTION });
    const result = validatePlan({ ...plan, draft: { loads: buildDraftLoads() } }, ctx);
    assert.equal(result.passed, true, `test setup: the custom version passes the validator: ${JSON.stringify(result.blocking)}`);
    plan.validation = result.stamp;
    return plan;
  }

  const customIds = (w) => w.fake.control.snapshot().templates.filter((x) => x.is_custom === true).map((x) => x.id);

  /** A custom template the user makes in the Hevy app, through the fake's API; returns its id. */
  async function userTemplate(w, { title = TITLE, type }) {
    const before = new Set(customIds(w));
    const response = await fetch(`${w.fake.url}/v1/exercise_templates`, {
      method: 'POST',
      headers: { 'api-key': w.fake.key, 'content-type': 'application/json' },
      body: JSON.stringify({ exercise: { title, exercise_type: type, equipment_category: 'dumbbell', muscle_group: 'shoulders', other_muscles: [] } }),
    });
    const text = await response.text();
    assert.equal(response.status, 200, `test setup: the fake made the template: ${text}`);
    const made = customIds(w).filter((id) => !before.has(id));
    assert.equal(made.length, 1, 'test setup: one template made');
    return made[0];
  }

  /**
   * The build previewed with the custom exercise, then the account given the `existing` templates (made in the app
   * after the preview), then the dry run and the confirmed apply. `custom` lists the account's custom templates of
   * the entry's exact title after the apply.
   */
  async function customBuild(t, label, existing = []) {
    const w = await world(t, label);
    const staged = w.stageBuild('run-0001', { staged: customVersion(), db: CUSTOM_DB, resolution: CUSTOM_RESOLUTION });
    const existingIds = [];
    for (const template of existing) existingIds.push(await userTemplate(w, template));
    w.fake.requests.length = 0;
    await w.apply({ token: staged.token, confirm: false, inputs: inputs({ db: CUSTOM_DB, resolution: CUSTOM_RESOLUTION }) });
    const writePlan = JSON.parse(fs.readFileSync(path.join(w.ts.planDir(PLAN_ID), 'runs', 'run-0001', 'writeplan.json'), 'utf8'));
    const result = await w.apply({ token: staged.token, inputs: inputs({ db: CUSTOM_DB, resolution: CUSTOM_RESOLUTION }) });
    const custom = w.fake.control.snapshot().templates.filter((x) => x.is_custom === true && x.title === TITLE);
    return { w, staged, writePlan, result, head: w.head(), existingIds, custom, links: loadLinks(w.ts.paths) };
  }

  const writeLines = (w) => w.writes().map((r) => `${r.method} ${r.path}`);
  const sentStrings = (w) => stringsIn(w.writes().map((r) => r.body));
  const templateOfC = (w) => postsTitled(w, C.title)[0]?.body.routine.exercises[AT].exercise_template_id;

  test('none of that title in the account: the template POST goes first, its id is found by re-listing and sent in place of custom:<entryId>, and the commit records it in hevy.customTemplates and links.entries', async (t) => {
    const { w, staged, writePlan, result, head, custom, links } = await customBuild(t, 'build-custom-new');
    const plannedC = writePlan.requests.find((r) => r.body?.routine?.title === C.title);
    assert.equal(plannedC.body.routine.exercises[AT].exercise_template_id, `custom:${CUSTOM}`, 'the dry run plans the placeholder (5.3)');
    assert.ok((plannedC.fills ?? []).some((f) => f.startsWith(`routine.exercises[${AT}].exercise_template_id`)), `with its fill: ${JSON.stringify(plannedC.fills)}`);

    assert.deepEqual(writeLines(w), ['POST /v1/exercise_templates', 'POST /v1/routine_folders', ...SESSIONS.map(() => 'POST /v1/routines')], 'the custom template first (7.5 step 7)');
    assert.deepEqual(w.writes()[0].body, staged.preview.requests[0].body, 'the template POST the preview staged ([TAX] T13)');
    const all = w.lines();
    const post = all.indexOf('POST /v1/exercise_templates');
    assert.ok(all.slice(0, post).includes('GET /v1/exercise_templates'), 'the account is checked for that title before the POST (H-EX-6)');
    assert.ok(all.slice(post + 1, all.indexOf('POST /v1/routine_folders')).includes('GET /v1/exercise_templates'), 'and re-listed after it, before the next write (7.5 step 5)');
    assert.equal(custom.length, 1, 'one custom template of that title: the one created');
    const createdId = custom[0].id;
    assert.ok(journalHolds(w.writeSnapshots[1].journal, createdId), 'its id is in the journal before the next write (7.5 step 4)');
    assert.equal(postsTitled(w, C.title).length, 1);
    assert.equal(templateOfC(w), createdId, 'the listed id replaces custom:<entryId> before routine C is sent (4.14 stageRun)');
    assert.ok(!sentStrings(w).some((s) => s.startsWith('custom:')), 'no placeholder reaches Hevy');

    assert.equal(result.partial, false);
    assert.equal(result.writes[0].kind, 'template');
    assert.ok(['written', 'verified'].includes(result.writes[0].status), JSON.stringify(result.writes[0]));
    assert.equal(String(result.writes[0].id), createdId);
    assert.deepEqual(head.hevy.customTemplates, { [CUSTOM]: createdId }, 'hevy.customTemplates (4.11, 6c)');
    assert.equal(links.entries[CUSTOM], createdId, 'links.entries (4.11; [TAX] T13)');
    assert.equal(head.runtime.pushed.C.baseline.exercises[AT].templateId, createdId, "routine C's read-back holds it");
    assert.deepEqual(Object.keys(head.hevy.bindings).sort(), ['A', 'B', 'C']);
  });

  test('a same-title custom template of the same type, made in the app after the preview, is used: no template POST and no duplicate; its id is sent and recorded ([TAX] T4 title_custom)', async (t) => {
    const { w, result, head, existingIds, custom, links } = await customBuild(t, 'build-custom-same-type', [{ type: 'weight_reps' }]);
    const [existingId] = existingIds;
    assert.deepEqual(writeLines(w), ['POST /v1/routine_folders', ...SESSIONS.map(() => 'POST /v1/routines')], 'no template POST');
    assert.ok(w.lines().includes('GET /v1/exercise_templates'), 'the account was checked for that title (H-EX-6)');
    assert.deepEqual(custom.map((x) => x.id), [existingId], 'no duplicate, which the API could never delete (H-EX-6)');
    assert.equal(templateOfC(w), existingId, "routine C is sent with the user's template");
    assert.equal(result.partial, false);
    assert.ok(['written', 'verified'].includes(result.writes[0].status), JSON.stringify(result.writes[0]));
    assert.equal(String(result.writes[0].id), existingId);
    assert.deepEqual(head.hevy.customTemplates, { [CUSTOM]: existingId });
    assert.equal(links.entries[CUSTOM], existingId);
    assert.equal(head.runtime.pushed.C.baseline.exercises[AT].templateId, existingId);
  });

  /** The entry left unavailable: nothing bound to or made of that title, routine C not sent, the commit partial. */
  function assertTemplateRefused({ w, result, head, existingIds, custom, links }) {
    assert.deepEqual(writeLines(w), ['POST /v1/routine_folders', 'POST /v1/routines', 'POST /v1/routines'], 'no template POST: the folder, then A and B');
    assert.deepEqual(w.writes().slice(1).map((r) => r.body.routine.title), SESSIONS.filter((s) => s.key !== 'C').map((s) => s.title));
    assert.deepEqual(postsTitled(w, C.title), [], 'routine C is not sent');
    for (const id of existingIds) assert.ok(!sentStrings(w).includes(id), `template ${id} is bound to nothing`);
    assert.deepEqual(custom.map((x) => x.id).sort(), [...existingIds].sort(), 'and no other template of that title is made');
    const [template, ...rest] = result.writes;
    assert.equal(template.kind, 'template');
    assert.equal(template.status, 'failed');
    assert.equal(template.error?.code, 'CUSTOM_TEMPLATE_CLASH');
    assert.ok(template.error.message.includes(TITLE), `the message names the exercise: ${template.error.message}`);
    const routineC = rest.find((x) => x.title === C.title);
    assert.equal(routineC?.status, 'failed');
    assert.equal(routineC.error?.code, 'DEPENDENCY_FAILED');
    for (const x of rest.filter((y) => y !== routineC)) assert.ok(['written', 'verified'].includes(x.status), JSON.stringify(x));
    assert.equal(result.partial, true);
    assert.equal(head.header.version, 1, 'the writes that happened are committed');
    assert.deepEqual(Object.keys(head.hevy.bindings).sort(), ['A', 'B']);
    assert.equal(head.runtime.pushed.C, undefined);
    assert.deepEqual(head.runtime.sync.pendingWrites, ['C'], 'routine C waits for the next run ([SYN] 2.7)');
    assert.deepEqual(head.hevy.customTemplates, {});
    assert.equal(links.entries[CUSTOM], undefined);
    assert.equal(w.journal(), null, 'the journal is deleted at the commit');
  }

  test('a same-title custom template of another type is neither used nor duplicated: its write fails (CUSTOM_TEMPLATE_CLASH), routine C is not sent (DEPENDENCY_FAILED), A and B are written and the commit is partial with C pending ([TAX] T4 type_mismatch)', async (t) => {
    assertTemplateRefused(await customBuild(t, 'build-custom-other-type', [{ type: 'reps_only' }]));
  });

  test('several custom templates of that exact title, even of the same type, are refused the same way ([TAX] T4 ambiguous_title)', async (t) => {
    assertTemplateRefused(await customBuild(t, 'build-custom-several', [{ type: 'weight_reps' }, { type: 'weight_reps' }]));
  });

  test('the title is matched exactly, case included ([TAX] T4): a template whose title differs only in case is no clash, and the new one is found by its exact title', async (t) => {
    const { w, result, head, existingIds, custom } = await customBuild(t, 'build-custom-case', [{ title: TITLE.toLowerCase(), type: 'reps_only' }]);
    assert.equal(writeLines(w)[0], 'POST /v1/exercise_templates', 'the template is created');
    assert.equal(custom.length, 1);
    const createdId = custom[0].id;
    assert.ok(!existingIds.includes(createdId));
    assert.equal(templateOfC(w), createdId);
    assert.deepEqual(head.hevy.customTemplates, { [CUSTOM]: createdId });
    assert.equal(result.partial, false);
  });
});
