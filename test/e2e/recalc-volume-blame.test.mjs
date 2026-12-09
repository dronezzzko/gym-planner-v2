// End-to-end: a weekly-volume plan check blames only the app edits that can move that muscle (DESIGN.md 4.13
// `validatorQuestions`, 4.9 `vectorFor`; [SYN] 2.4; Stage 6 finding p9 R-02). In one run the user removes sets from an
// exercise in the app, which takes one of its muscles below the plan's weekly floor, and swaps an unrelated exercise for
// one that trains the same muscles as it did. recalc-preview passes the validator's volume context to the question
// step, so the floor's question lists the removed sets alone: the swap trains neither the muscle nor anything that
// counts toward it, and keeping it is never offered as the way back to the floor (13.3 keeps a deliberate swap).
//
// The scenario is chosen from what the build holds, so a regenerated plan keeps its meaning: the muscle closest above
// its floor that a straight-set exercise of its own can take below it by removing sets (plan-generate's weekly sets,
// 5.3), and a swap between two exercises of one movement pattern and type, neither of which trains that muscle.

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { loadSeed } from '../fake-hevy/server.mjs';
import { buildPlan, loadEntries, openWorld, recalcPreview, recalcSync, RecalcModel } from './recalc-harness.test.mjs';

let world;
let built;
let model;
const entries = loadEntries();
const catalog = new Set(loadSeed('empty').templates.map((t) => t.id));
const trains = (entry, muscle) => entry.muscles.primary.includes(muscle) || entry.muscles.secondary.includes(muscle);

before(async () => {
  world = await openWorld('e2e-recalc-volume-blame');
  built = await buildPlan(world);
  model = new RecalcModel(built);
});

after(async () => {
  await world?.close();
});

/** The removal: a straight-set exercise of one slot, the muscle it takes below its floor and how many sets it removes. */
function pickRemoval() {
  const options = [];
  for (const session of model.sessionKeys) {
    const posts = built.posts[session].routine.exercises;
    model.slotsOf(session).forEach((slotKey, i) => {
      const track = model.trackOf(slotKey);
      if (posts[i].superset_id !== null || track.slots.length !== 1) return;
      for (const muscle of entries.get(track.entryId).muscles.primary) {
        const week = built.summary.weekly[muscle];
        if (!Number.isFinite(week?.floor) || week.sets < week.floor) continue;
        const remove = Math.floor(week.sets - week.floor) + 1;
        if (remove <= track.sets - 1) options.push({ session, slotKey, index: i, muscle, remove, margin: week.sets - week.floor });
      }
    });
  }
  options.sort((a, b) => a.margin - b.margin || a.remove - b.remove);
  assert.ok(options.length > 0, 'the plan holds a straight-set exercise that can take a muscle below its floor');
  return options[0];
}

/** The swap: a straight-set exercise for another exercise of the plan of its pattern and type, neither training `muscle`. */
function pickSwap(removal) {
  const used = new Map();
  for (const session of model.sessionKeys) for (const slotKey of model.slotsOf(session)) used.set(model.trackOf(slotKey).entryId, session);
  for (const session of model.sessionKeys) {
    const posts = built.posts[session].routine.exercises;
    const here = new Set(model.slotsOf(session).map((k) => model.trackOf(k).entryId));
    for (const [i, slotKey] of model.slotsOf(session).entries()) {
      if (slotKey === removal.slotKey || posts[i].superset_id !== null) continue;
      const from = entries.get(model.trackOf(slotKey).entryId);
      if (trains(from, removal.muscle)) continue;
      const to = [...used.keys()].map((id) => entries.get(id)).find((e) => !here.has(e.id) && e.movementPattern === from.movementPattern
        && e.hevy.type === from.hevy.type && catalog.has(e.hevy.templateId) && !trains(e, removal.muscle));
      if (to) return { session, slotKey, index: i, from, to };
    }
  }
  assert.fail(`the plan holds no exercise to swap for another of its pattern that leaves ${removal.muscle} alone`);
}

test('a set removal under the floor and an unrelated swap in one run: only the removal is asked about (p9 R-02)', async () => {
  const removal = pickRemoval();
  const swap = pickSwap(removal);
  world.at('2026-11-27T12:00:00.000Z');
  const removeOps = Array.from({ length: removal.remove }, (_, n) => ({ op: 'removeSet', exercise: removal.index, set: model.trackOf(removal.slotKey).sets - 1 - n }));
  world.fake.control.appEdit(built.routineIds[removal.session], removeOps);
  world.fake.control.appEdit(built.routineIds[swap.session], [{ op: 'swap', exercise: swap.index, templateId: swap.to.hevy.templateId }]);
  world.at('2026-11-28T08:00:00.000Z');

  const report = await recalcSync(world, built.planId);
  assert.deepEqual(report.questions, [], 'a set removal and a swap ask nothing at the sync ([SYN] 2.4)');
  // The run folder's whole report holds each item's id (stdout cuts items to kind, key and class, 5.2).
  const full = world.state.readJson(`plans/${built.planId}/runs/${report.runId}/reconcile.json`);
  const items = full.routines.flatMap((r) => (r.items ?? []).map((item) => ({ ...item, session: r.session })));
  const removed = items.filter((item) => item.kind === 'setRemoved' && item.session === removal.session).map((item) => item.id);
  const swapped = items.filter((item) => item.kind === 'swap' && item.session === swap.session).map((item) => item.id);
  assert.equal(removed.length, removal.remove, `one item per set removed from ${removal.slotKey}`);
  assert.equal(swapped.length, 1, `the swap of ${swap.from.id} for ${swap.to.id} is one item`);

  const preview = await recalcPreview(world, built.planId, report.runId);
  assert.ok(preview.questions.length > 0, `the removal takes ${removal.muscle} below its floor and is asked about`);
  for (const q of preview.questions) {
    assert.deepEqual((q.items ?? []).filter((id) => swapped.includes(id)), [], `${q.id}: the swap trains no muscle the question is about, so it is not blamed`);
  }
  const floor = preview.questions.find((q) => q.session === removal.session && q.findings.some((f) => f.code === 'VOLUME_BELOW_FLOOR' && f.scope.muscle === removal.muscle));
  assert.ok(floor, `a question in ${removal.session} about ${removal.muscle}'s weekly floor: ${JSON.stringify(preview.questions.map((q) => [q.session, q.findings]))}`);
  assert.equal(floor.kind, 'validator');
  assert.deepEqual([...floor.items].sort(), [...removed].sort(), 'the floor\'s question lists the removed sets');
});
