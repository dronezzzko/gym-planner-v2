// Tests for the exercise type the commands give for a custom exercise (R-04-040; package S4-16; DESIGN.md 5.2
// `catalog-sync` and `exercise-search`, 5.3 preview `writes`; PLATFORM-FACTS H-EX-2 and H-EX-6; D-015), on the store
// harness's toy database (synthetic, D-010). A custom exercise is created with an exercise type that can never be
// edited afterwards, so the skill names it when it asks for consent: `customTypeOf` gives the type a database entry
// would be created with, only for an entry the plan may create (unresolved, and unavailable with reason `not_found`),
// in Hevy's create-side names; a recalculation's or rollback's preview (`previewResult`) gives a custom-exercise write
// its title and the type its staged POST body sends. The end-to-end form, through the CLI, is
// test/e2e/build-custom-exercise-type.test.mjs.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { customTypeOf, customWriteType } from '../../engine/commands/_view.mjs';
import { notesAndMerge, previewResult } from '../../engine/commands/recalc-preview.mjs';
import { buildCustomTemplateBody } from '../../engine/hevy/payload.mjs';
import { planWrites } from '../../engine/store/writeplan.mjs';
import { contentHash } from '../../engine/util/canonical.mjs';
import { DB, RESOLUTION, RULES, TAXONOMY, buildVersion, inputs } from './store-fake-harness.test.mjs';

const CUSTOM = 'lat_raise_custom';
const NOT_FOUND = Object.freeze({ status: 'unavailable', via: null, templateId: null, reason: 'not_found', titleDrift: null, candidates: [], keptBy: null });

/** A toy entry without a Hevy template of its own ([TAX] T13), of the given read-side type. */
function customEntry(type = 'weight_reps') {
  const entry = structuredClone(DB.entries.get('lat_raise_cable'));
  entry.id = CUSTOM;
  entry.hevy = { ...entry.hevy, status: 'unresolved', templateId: null, customTitle: 'Lateral Raise Custom (Cable)', type };
  return entry;
}

describe('customTypeOf: the type a custom exercise of a database entry would be created with (R-04-040)', () => {
  test('an unresolved entry the account lacks (not_found) gives its type, as the POST body creates it', () => {
    const entry = customEntry();
    assert.equal(customTypeOf(entry, NOT_FOUND, TAXONOMY), 'weight_reps');
    assert.equal(customTypeOf(entry, NOT_FOUND, TAXONOMY), buildCustomTemplateBody(entry, TAXONOMY).exercise.exercise_type);
  });

  test('in Hevy\'s create-side names (D-015): weighted and assisted bodyweight are created as bodyweight_reps and bodyweight_assisted_reps', () => {
    assert.equal(customTypeOf(customEntry('bodyweight_weighted'), NOT_FOUND, TAXONOMY), 'bodyweight_reps');
    assert.equal(customTypeOf(customEntry('bodyweight_assisted'), NOT_FOUND, TAXONOMY), 'bodyweight_assisted_reps');
    for (const type of ['reps_only', 'duration', 'distance_duration', 'short_distance_weight']) assert.equal(customTypeOf(customEntry(type), NOT_FOUND, TAXONOMY), type);
  });

  test('none for an entry the plan cannot create: one with a Hevy template, one the account holds or cannot resolve for another reason, a type Hevy cannot create', () => {
    const resolved = structuredClone(DB.entries.get('lat_raise_cable'));
    assert.equal(resolved.hevy.status, 'resolved');
    assert.equal(customTypeOf(resolved, NOT_FOUND, TAXONOMY), null, 'a built-in the account lacks is not created');
    const entry = customEntry();
    assert.equal(customTypeOf(entry, { ...NOT_FOUND, status: 'available', via: 'title_custom', templateId: 'u-1', reason: null }, TAXONOMY), null, 'already in the account');
    for (const reason of ['no_catalog', 'ambiguous_title', 'type_mismatch', 'duplicate_template', 'type_changed']) {
      assert.equal(customTypeOf(entry, { ...NOT_FOUND, reason }, TAXONOMY), null, reason);
    }
    assert.equal(customTypeOf(entry, undefined, TAXONOMY), null, 'no resolution record');
    assert.equal(customTypeOf(customEntry('floors_duration'), NOT_FOUND, TAXONOMY), null, 'a read-side-only type');
  });
});

describe('a recalculation\'s preview names a custom-exercise write and the type it creates (R-04-040)', () => {
  const db = { ...DB, entries: new Map([...DB.entries, [CUSTOM, customEntry()]]) };
  const resolution = { ...structuredClone(RESOLUTION), entries: { ...structuredClone(RESOLUTION.entries), [CUSTOM]: { ...NOT_FOUND } } };
  const I = { ...inputs(), db, resolution, R: RULES, local: false, mode: 'hevy' };

  /** Version 1 in Hevy, and version 2 with the consented custom exercise in place of C's dumbbell lateral raise. */
  function versions() {
    const head = buildVersion();
    head.hevy = { ...head.hevy, folderId: 1001, folderTitle: head.name, bindings: Object.fromEntries(head.prescription.sessions.map((s) => [s.key, { routineId: `rt-${s.key.toLowerCase()}`, status: 'active' }])) };
    const staged = structuredClone(head);
    staged.header = { ...staged.header, version: 2, parentVersion: 1 };
    staged.profile.consents.customExercises = [CUSTOM];
    const slot = staged.prescription.sessions.find((s) => s.key === 'C').slots.find((x) => x.entryId === 'lat_raise_db');
    assert.ok(slot, 'the fixture: session C holds the dumbbell lateral raise');
    slot.entryId = CUSTOM;
    slot.templateId = `custom:${CUSTOM}`;
    const track = staged.prescription.tracks[slot.trackId];
    track.entryId = CUSTOM;
    track.templateId = `custom:${CUSTOM}`;
    staged.header.contentHash = contentHash(staged.prescription);
    return { head, staged };
  }

  test('the template write carries the custom title and its POST body\'s type; the routine writes are as before, without a type', () => {
    const { head, staged } = versions();
    const entries = planWrites(head, staged, [], { mode: 'hevy', rules: RULES, resolution, isPro: true });
    assert.deepEqual(entries.filter((e) => e.kind === 'template'), [{ op: 'POST', kind: 'template', entryId: CUSTOM }], 'the fixture: the run creates the custom exercise');
    const body = buildCustomTemplateBody(db.entries.get(CUSTOM), TAXONOMY);
    const requests = entries.map((e) => (e.kind === 'template'
      ? { method: 'POST', path: '/v1/exercise_templates', routineId: null, entryId: e.entryId, title: body.exercise.title, body }
      : { method: e.op, path: '/v1/routines/{id}', routineId: e.routineId ?? null, entryId: null, title: null, body: { routine: {} } }));
    const step = notesAndMerge({
      plan: staged, head, I, report: { routines: [] }, rebased: { routines: [], adopted: [], adoptedSlots: [] }, answers: {}, refreshNotes: false, mode: 'recalc', draftLoads: [],
    });
    const { data } = previewResult({
      staging: { preview: { runId: 'run-0002', kind: 'prescription', requests }, token: null },
      staged, head, I, step, entries, held: [], heldTracks: [], questions: [], warnings: [], result: { passed: true, blocking: [] },
      candidate: { proposals: [], suggestions: [] }, notesOutdated: 0, recalc: true,
    });
    const template = data.writes.filter((w) => w.kind === 'template');
    assert.deepEqual(template, [{ op: 'POST', kind: 'template', title: 'Lateral Raise Custom (Cable)', permanent: true, type: 'weight_reps' }]);
    assert.equal(template[0].type, customWriteType(requests.find((r) => r.entryId === CUSTOM)));
    const routines = data.writes.filter((w) => w.kind !== 'template');
    assert.ok(routines.length > 0, 'the routine holding the exercise is written');
    for (const w of routines) {
      assert.ok(!Object.hasOwn(w, 'type'), JSON.stringify(w));
      const title = staged.prescription.sessions.find((s) => s.key === w.session)?.title;
      assert.equal(w.title, title, `${w.session}: the routine's title`);
    }
  });
});
