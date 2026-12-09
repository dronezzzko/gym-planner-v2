// Tests that recalc-preview tells the skill when a check-in swap request changed nothing, and why (R-09-042; BRIEF §9
// "when no suitable substitute exists, the skill says so instead of changing it"; DESIGN.md 8.17, 5.3 preview
// `suggestions`; [PRO 2.22] step 6). The engine records `NO_ELIGIBLE_SWAP` (with its cause) and `SWAP_ENTRY_BLOCKED`
// among the run's suggestions; the preview prints them with the exercise's Hevy title, on a preview that changes
// something and on one that changes nothing (kind `none`), so no request disappears in silence. The CLI runs against
// the local fake only (the recalculation harness's world, synthetic data, D-010).

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

import { suggestionsOf } from '../../engine/commands/recalc-preview.mjs';
import { LIST_CAPS } from '../../engine/commands/_output.mjs';
import { buildPlan, loadEntries, openWorld, recalcPreview, recalcSync } from '../e2e/recalc-harness.test.mjs';
import { DB, RESOLUTION, buildVersion } from './store-fake-harness.test.mjs';

const I = { db: DB, resolution: RESOLUTION };

describe('suggestionsOf: the run\'s suggestions with the names the skill says (R-09-042)', () => {
  const head = buildVersion();
  const slots = head.prescription.sessions.filter((s) => s.status === 'active').flatMap((s) => s.slots);
  const [first, second] = slots;
  const trackSlot = slots.find((s) => typeof s.trackId === 'string');
  const title = (entryId) => DB.entries.get(entryId).hevy.title;
  const other = [...DB.entries.values()].find((e) => !slots.some((s) => s.entryId === e.id));

  test('a swap the validator blocks names the slot\'s exercise and the exercise the user picked', () => {
    const suggestions = [
      { code: 'SWAP_ENTRY_BLOCKED', params: { slot: first.key, entryId: other.id, blockedBy: 'C14' } },
      { code: 'NO_ELIGIBLE_SWAP', params: { slot: first.key, cause: 'C14' } },
    ];
    const truncated = {};
    assert.deepEqual(suggestionsOf(suggestions, head, I, truncated), [
      { code: 'SWAP_ENTRY_BLOCKED', params: { slot: first.key, entryId: other.id, blockedBy: 'C14' }, name: title(first.entryId), entryName: title(other.id) },
      { code: 'NO_ELIGIBLE_SWAP', params: { slot: first.key, cause: 'C14' }, name: title(first.entryId) },
    ]);
    assert.deepEqual(truncated, {});
  });

  test('a slot the plan does not hold has no name; a track names its exercise; other suggestions pass as they are', () => {
    const rows = suggestionsOf([
      { code: 'NO_ELIGIBLE_SWAP', params: { slot: 'Z9', cause: 'slot_not_found' } },
      { code: 'NO_ELIGIBLE_SWAP', params: { trackId: trackSlot.trackId, proposalId: 'pr-000000000001' } },
      { code: 'PLANNED_EASY_WEEK_DUE' },
      { code: 'NO_ELIGIBLE_SWAP', params: { slot: second.key, cause: 'harsher', entryId: 'not_an_entry' } },
      { params: { slot: first.key } },
    ], head, I, {});
    assert.deepEqual(rows, [
      { code: 'NO_ELIGIBLE_SWAP', params: { slot: 'Z9', cause: 'slot_not_found' } },
      { code: 'NO_ELIGIBLE_SWAP', params: { trackId: trackSlot.trackId, proposalId: 'pr-000000000001' }, name: title(trackSlot.entryId) },
      { code: 'PLANNED_EASY_WEEK_DUE', params: {} },
      { code: 'NO_ELIGIBLE_SWAP', params: { slot: second.key, cause: 'harsher', entryId: 'not_an_entry' }, name: title(second.entryId) },
    ], 'a suggestion without a code is not one');
  });

  test('the list is capped like the preview\'s other lists, and truncated counts the rest', () => {
    const many = Array.from({ length: LIST_CAPS.findings + 7 }, (_, i) => ({ code: 'ANSWER_UNKNOWN', params: { questionId: `q${i}` } }));
    const truncated = {};
    const rows = suggestionsOf(many, head, I, truncated);
    assert.equal(rows.length, LIST_CAPS.findings);
    assert.deepEqual(truncated, { suggestions: 7 });
  });
});

describe('recalc-preview prints a swap request that changed nothing, with its cause (R-09-042)', { concurrency: false }, () => {
  let world;
  let built;
  let runId;
  let names;
  let entries;

  before(async () => {
    world = await openWorld('cli-swap-requests');
    built = await buildPlan(world);
    const sync = await recalcSync(world, built.planId);
    runId = sync.runId;
    const shown = await world.ok(['plan-show', '--plan', built.planId]);
    names = new Map(shown.sessions.flatMap((s) => s.exercises).map((e) => [e.slot, e]));
    entries = loadEntries();
  });
  after(async () => {
    await world?.close();
  });

  // An exercise of the database that shares no primary muscle with the slot's: for pain, never "no harsher" (6a).
  function unrelatedTo(entryId) {
    const own = new Set(entries.get(entryId).muscles.primary);
    const pick = [...entries.values()].find((e) => e.status === 'active' && e.hevy?.status === 'resolved' && e.muscles.primary.every((m) => !own.has(m)) && ![...names.values()].some((x) => x.entryId === e.id));
    assert.ok(pick, `the database has an exercise unrelated to ${entryId}`);
    return pick;
  }

  test('nothing else new: kind none, and each request that changed nothing is listed with its cause and names', async () => {
    const [slot, exercise] = [...names.entries()][0];
    const picked = unrelatedTo(exercise.entryId);
    const data = await recalcPreview(world, built.planId, runId, {
      requests: [
        { kind: 'SWAP', slot: 'Z9', reason: 'dislike' },
        { kind: 'SWAP', slot, reason: 'pain', entryId: picked.id },
      ],
    });
    assert.equal(data.kind, 'none');
    assert.equal(data.token, undefined, 'nothing to save');
    assert.deepEqual(data.changes, []);
    assert.deepEqual(data.suggestions, [
      { code: 'NO_ELIGIBLE_SWAP', params: { slot: 'Z9', cause: 'slot_not_found' } },
      { code: 'NO_ELIGIBLE_SWAP', params: { slot, cause: 'harsher', entryId: picked.id }, name: exercise.name, entryName: picked.hevy.title },
    ]);
  });

  test('a preview that changes something still lists the request it could not carry out', async () => {
    const [slot, exercise] = [...names.entries()].find(([, e]) => e.managed !== false);
    const data = await recalcPreview(world, built.planId, runId, {
      requests: [
        { kind: 'SWAP', slot, reason: 'dislike' },
        { kind: 'SWAP', slot: 'Z9', reason: 'equipment' },
      ],
    });
    assert.equal(data.kind, 'prescription');
    assert.ok(data.changes.some((c) => c.slot === slot && c.kind === 'SWAP' && c.reason === 'USER_REQUEST' && c.from?.entryId === exercise.entryId && c.to?.entryId !== exercise.entryId), `the ${exercise.name} swap is in the diff: ${JSON.stringify(data.changes)}`);
    assert.deepEqual(data.suggestions, [{ code: 'NO_ELIGIBLE_SWAP', params: { slot: 'Z9', cause: 'slot_not_found' } }], 'the request it could not carry out, and only that one');
  });
});
