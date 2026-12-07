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
// - "Fewer sets" (D-083, p3 N17) keeps every exercise and pair where it is and trims sets evenly, never below sets.min.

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

  // The user's extra set is on B's barbell overhead press (the pulldown's before D-091, which changed the toy plan's
  // layout). Under D-091 the pulldown, B's pull anchor, is linear and pairs with the plank, B's only abs exercise; held
  // at 3 sets it can no longer pair with the plank's 2 (the member with fewer sets would come second, `keepsRest`) nor
  // with B's other compounds (a beginner pairs compounds only as a push and a pull, and the barbell press is a
  // database-main barbell lift), so even without the machine calf raise B's continuing exercises take 660 + 318 + 417 +
  // 477 + 447 + 225 = 2,544 s at the low rests (2,748 s with the calf raise paired with the pulldown), over the 2,520 s
  // budget of the cap itself, and that superset layout is CAP_TOO_SHORT.
  test('holding the volume keeps each continuing exercise at its current working sets, a count the user set included', () => {
    const plan = buildVersion();
    const slot = activeSessions(plan).find((s) => s.key === 'B').slots.find((x) => x.entryId === 'ohp_bb');
    assert.ok(slot, 'the toy plan presses overhead in session B');
    const track = plan.prescription.tracks[slot.trackId];
    track.rx.sets += 1;
    track.base.sets += 1;
    const supersets = shorter(plan, PACE).options.find((o) => o.id === 'SUPERSETS');
    assert.ok(supersets?.validatorOk, JSON.stringify(supersets));
    const kept = exercises(supersets.prescription).B;
    assert.ok(kept.has('ohp_bb'), 'the layout keeps the overhead press');
    assert.equal(kept.get('ohp_bb'), track.rx.sets, 'with the plan\'s current count, not the count a fresh layout would give it');
  });

  test('"Fewer exercises" keeps the continuing exercises in their sessions and names the ones it removes', () => {
    const plan = withSupersets('preferred');
    const { options } = shorter(plan, PACE);
    assert.deepEqual(options.map((o) => o.id), ['FEWER_SETS', 'FEWER_EXERCISES'], 'supersets already preferred: the shorter layouts are fewer sets, then fewer exercises (D-083)');
    const fewer = options.find((o) => o.id === 'FEWER_EXERCISES');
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

/** Per session key, the plan's superset pairs: each pair's two database exercises, sorted, as `a|b`. */
function pairsOf(prescription) {
  const out = {};
  for (const s of prescription.sessions.filter((x) => x.status !== 'retired')) {
    const groups = new Map();
    for (const slot of s.slots) {
      if (!Number.isInteger(slot.supersetGroup) || typeof slot.entryId !== 'string') continue;
      groups.set(slot.supersetGroup, [...(groups.get(slot.supersetGroup) ?? []), slot.entryId]);
    }
    out[s.key] = [...groups.values()].map((ids) => [...ids].sort().join('|')).sort();
  }
  return out;
}

// D-083 (Stage 6 finding p3-advanced/closeout/N17; BRIEF §6 Time budget "supersets, fewer sets, fewer exercises", §6
// Frequency and Balance): sessions that run long are also offered "Fewer sets", a layout that keeps every exercise where
// it is and trims working sets evenly across each session until it fits at the lifter's pace, never below sets.min
// and never adding one; it carries `removed` (empty) like the other layouts. Before D-083 only supersets and fewer
// exercises were laid out, so every kept exercise held its full sets while whole exercises left.
describe('"Fewer sets" through the real generator adapter (D-083, p3 N17)', () => {
  const setsMin = RULES.get('sets.min');

  test('it is offered in §6\'s order, between supersets and fewer exercises, and passes the validator', () => {
    for (const value of ['if_needed', 'preferred']) {
      const ids = shorter(withSupersets(value), PACE).options.map((o) => o.id);
      assert.ok(ids.includes('FEWER_SETS'), `supersets ${value}: ${JSON.stringify(ids)}`);
      const order = ['SUPERSETS', 'FEWER_SETS', 'FEWER_EXERCISES'].filter((id) => ids.includes(id));
      assert.deepEqual(ids.filter((id) => order.includes(id)), order, `supersets ${value}: §6's time-budget order`);
      const fewer = shorter(withSupersets(value), PACE).options.find((o) => o.id === 'FEWER_SETS');
      assert.equal(fewer.validatorOk, true, `supersets ${value}: ${fewer.blockedBy}`);
    }
  });

  test('it keeps every exercise in its session, gives none a set, takes none below sets.min, and names nothing removed', () => {
    for (const value of ['if_needed', 'preferred']) {
      const plan = withSupersets(value);
      const fewer = shorter(plan, PACE).options.find((o) => o.id === 'FEWER_SETS');
      assert.deepEqual(fewer.effect.removed, [], `supersets ${value}: a layout that keeps every exercise names none as removed`);
      assert.deepEqual(removedFrom(plan, fewer.prescription), [], `supersets ${value}: every exercise stays in its session`);
      const before = exercises(plan.prescription);
      const after = exercises(fewer.prescription);
      let trimmed = 0;
      for (const [key, kept] of Object.entries(before)) {
        assert.deepEqual([...after[key].keys()].sort(), [...kept.keys()].sort(), `${value} ${key}: the same exercises, none added`);
        for (const [entryId, sets] of kept) {
          const now = after[key].get(entryId);
          assert.ok(now <= sets, `${value} ${key} ${entryId}: no set added (${sets} -> ${now})`);
          assert.ok(now >= Math.min(sets, setsMin), `${value} ${key} ${entryId}: never below sets.min ${setsMin} (${sets} -> ${now})`);
          if (now < sets) trimmed += 1;
        }
      }
      assert.ok(trimmed > 0, `supersets ${value}: sessions that run long at pace ${PACE} lose sets`);
    }
  });

  test('the cut is even: an exercise that lost a set holds at most one set fewer than any other in its session', () => {
    const plan = withSupersets('if_needed');
    const fewer = shorter(plan, PACE).options.find((o) => o.id === 'FEWER_SETS');
    const before = exercises(plan.prescription);
    for (const [key, kept] of Object.entries(exercises(fewer.prescription))) {
      const most = Math.max(...kept.values());
      for (const [entryId, sets] of kept) {
        if (sets < before[key].get(entryId)) assert.ok(sets >= most - 1, `${key} ${entryId}: trimmed to ${sets} while another holds ${most}`);
      }
    }
  });

  test('it keeps the plan\'s superset pairs and makes none of its own', () => {
    for (const value of ['if_needed', 'preferred']) {
      const plan = withSupersets(value);
      const fewer = shorter(plan, PACE).options.find((o) => o.id === 'FEWER_SETS');
      assert.deepEqual(pairsOf(fewer.prescription), pairsOf(plan.prescription), `supersets ${value}`);
    }
  });

  test('each session fits the cap at the pace, or every exercise in it is at sets.min (the closest it comes)', () => {
    const plan = withSupersets('if_needed');
    const cap = plan.profile.sessionCapMin;
    const fewer = shorter(plan, PACE).options.find((o) => o.id === 'FEWER_SETS');
    const before = exercises(plan.prescription);
    for (const [key, kept] of Object.entries(exercises(fewer.prescription))) {
      const floor = [...kept].every(([entryId, sets]) => sets === Math.min(before[key].get(entryId), setsMin));
      assert.ok(floor || fewer.effect.minutes[key] * PACE <= cap, `${key}: ${fewer.effect.minutes[key]} min x ${PACE} within ${cap}, or nothing left to trim`);
    }
  });
});
