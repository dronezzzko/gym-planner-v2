// Tests for recalc-preview's generator adapter (package S4-16; DESIGN.md 4.15 GeneratorApi `restructure`, 5.3 preview
// `proposals`; generator.md 4.1 `restructure`; progression design 2.13 "Restructuring to the logged pace") through the
// real generator, never a stub: the layouts RESTRUCTURE_SHORTER offers when sessions run long (Stage 6 findings
// p3-advanced/last/N8 and N16; BRIEF §1 the cap is a hard constraint, §6 Time budget, §9 "propose restructuring to fit
// real life"). On the store harness's toy plan (synthetic, D-010): three full-body sessions, a 45-minute cap.
//
// - The restructure modes reach the generator: at a logged pace the layout is fitted to that pace, holding the volume.
// - Holding the volume pins each continuing exercise's current working-set count (`overrides.setsDelta`).
// - "Fewer exercises" is built from the continuing exercises, and every layout names the exercises it removes.
// - A layout that changes nothing, or that another option already gives, is not offered.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { generatorApi } from '../../engine/commands/recalc-preview.mjs';
import { DB, PREVIEW_AT, RESOLUTION, RULES, TAXONOMY, buildVersion, inputs } from './store-fake-harness.test.mjs';

const I = { ...inputs(), R: RULES, local: false, mode: 'hevy' };
const PACE = 1.5;

const activeSessions = (plan) => plan.prescription.sessions.filter((s) => s.status === 'active');

/** The continuing managed slots `recalculate` pins (`pinnedSlots`): every managed database exercise of the plan. */
function pinnedOf(plan) {
  return activeSessions(plan).flatMap((s) => s.slots.filter((slot) => slot.managed !== false && typeof slot.entryId === 'string').map((slot) => ({ session: s.key, slot: slot.key, entryId: slot.entryId })));
}

/** RESTRUCTURE_SHORTER's layouts as `recalculate` asks for them (`callRestructure`), at `pace` when one is given. */
function shorter(plan, pace) {
  return generatorApi(I, {}).restructure({
    kind: 'RESTRUCTURE_SHORTER', plan, head: plan, profile: plan.profile, reason: 'RESTRUCTURE_SHORTER', failing: [], pinned: pinnedOf(plan),
    exclude: [], orders: [], profileEffects: true, runAt: PREVIEW_AT, db: DB, rules: RULES, resolution: RESOLUTION, taxonomy: TAXONOMY,
    ...(pace === undefined ? {} : { restructure: { holdVolume: true, pace } }),
  });
}

/** Per session key, the database exercises of a prescription's sessions with their working sets. */
function exercises(prescription) {
  const out = {};
  for (const s of prescription.sessions.filter((x) => x.status !== 'retired')) {
    out[s.key] = new Map(s.slots.filter((slot) => slot.managed !== false && typeof slot.entryId === 'string').map((slot) => [slot.entryId, prescription.tracks[slot.trackId].rx.sets]));
  }
  return out;
}

/** The exercises each session of `plan` holds that the layout's session of that key does not, in plan order. */
function removedFrom(plan, layout) {
  const after = exercises(layout);
  return activeSessions(plan).flatMap((s) => [...exercises(plan.prescription)[s.key].keys()].filter((id) => !(after[s.key]?.has(id))).map((entryId) => ({ session: s.key, entryId })));
}

function withSupersets(value) {
  const plan = buildVersion();
  plan.profile.supersets = value;
  return plan;
}

describe('RESTRUCTURE_SHORTER through the real generator adapter (p3 N8, N16)', () => {
  test('at a logged pace the modes reach the generator: the superset layout drops what that pace needs, keeps the rest as it is, and names what goes', () => {
    const plan = buildVersion();
    const { options, recommended } = shorter(plan, PACE);
    const supersets = options.find((o) => o.id === 'SUPERSETS');
    assert.ok(supersets, `the profile allows supersets if needed: ${JSON.stringify(options.map((o) => [o.id, o.blockedBy]))}`);
    assert.equal(supersets.validatorOk, true);
    assert.equal(recommended, 'SUPERSETS');
    const gone = removedFrom(plan, supersets.prescription);
    assert.ok(gone.length > 0, 'sessions estimated within the cap still run long at the lifter\'s pace, so the layout takes exercises out');
    assert.deepEqual(supersets.effect.removed.map(({ session, entryId }) => ({ session, entryId })), gone, 'it names every exercise it takes out of a session, and no other');
    for (const r of supersets.effect.removed) assert.equal(r.name, DB.entries.get(r.entryId).hevy.title, `${r.entryId}: named by its Hevy title`);
    const before = exercises(plan.prescription);
    for (const [key, kept] of Object.entries(exercises(supersets.prescription))) {
      for (const [entryId, sets] of kept) {
        assert.ok(before[key].has(entryId), `${key}: ${entryId} is an exercise the session already holds (the continuing exercises are pinned)`);
        assert.ok(sets <= before[key].get(entryId), `${key}: ${entryId} gains no set (${before[key].get(entryId)} -> ${sets})`);
      }
    }
  });

  test('holding the volume keeps each continuing exercise at its current working sets, a count the user set included', () => {
    const plan = buildVersion();
    const slot = activeSessions(plan).find((s) => s.key === 'B').slots.find((x) => x.entryId === 'lat_pulldown');
    assert.ok(slot, 'the toy plan pulls down in session B');
    const track = plan.prescription.tracks[slot.trackId];
    track.rx.sets += 1;
    track.base.sets += 1;
    const supersets = shorter(plan, PACE).options.find((o) => o.id === 'SUPERSETS');
    assert.ok(supersets?.validatorOk, JSON.stringify(supersets));
    const kept = exercises(supersets.prescription).B;
    assert.ok(kept.has('lat_pulldown'), 'the layout keeps the pulldown');
    assert.equal(kept.get('lat_pulldown'), track.rx.sets, 'with the plan\'s current count, not the count a fresh layout would give it');
  });

  test('"Fewer exercises" keeps the continuing exercises in their sessions and names the ones it removes', () => {
    const plan = withSupersets('preferred');
    const { options } = shorter(plan, PACE);
    assert.deepEqual(options.map((o) => o.id), ['FEWER_EXERCISES'], 'supersets already preferred: the shorter layout is fewer exercises');
    const [fewer] = options;
    assert.equal(fewer.validatorOk, true, JSON.stringify(fewer.blockedBy));
    const gone = removedFrom(plan, fewer.prescription);
    assert.ok(gone.length > 0, 'it removes exercises');
    assert.deepEqual(fewer.effect.removed.map(({ session, entryId }) => ({ session, entryId })), gone);
    const before = exercises(plan.prescription);
    for (const [key, kept] of Object.entries(exercises(fewer.prescription))) {
      for (const entryId of kept.keys()) assert.ok(before[key].has(entryId), `${key}: ${entryId} continues; no exercise is laid out afresh`);
    }
  });

  test('a layout that would leave every session as it is shortens nothing, so none is offered', () => {
    for (const value of ['if_needed', 'preferred']) {
      const { options, recommended } = shorter(withSupersets(value), 1);
      assert.deepEqual(options.map((o) => o.id), [], `supersets ${value}: the plan already fits its cap by the estimate, the only measure at pace 1`);
      assert.equal(recommended, null);
    }
  });

  test('no two options lay the plan out the same way', () => {
    for (const value of ['if_needed', 'preferred', 'no']) {
      const { options } = shorter(withSupersets(value), PACE);
      const layouts = options.map((o) => JSON.stringify(Object.entries(exercises(o.prescription)).map(([k, m]) => [k, [...m]])));
      assert.equal(new Set(layouts).size, layouts.length, `supersets ${value}: ${JSON.stringify(options.map((o) => o.id))}`);
    }
  });
});
