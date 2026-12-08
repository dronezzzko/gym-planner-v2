// assembleDraft (DESIGN.md 4.11 as revised: the DraftPlan shape, the validator's build-mode run and stamp, the optional
// resolution and account; 8.4, 8.5, 8.16; 6c Slot (restSource, supersetSource), Track and prescription; section 10
// notes; C1's consented custom exercise, C6's agreed counts; progression-and-
// versions.md 2.1, 2.2 top(L), 2.3 T1 and T2, 4.1; strength-and-starting-load.md 4.2 and K3 for the StartingLoadResult
// shape). The baselines come from generatePlan on the Appendix A fixture; starting-load results are written here in the
// 4.2 shape, keyed by slot. Expected values are hand calculations: top(L) as
//   need = ceil((E(harder(L)) x (30 + lo + r) - E(L) x (30 + r)) / E(L)), r = rirMin; top = max(hi, need), at most cap;
// note lines from 10.1's templates; ramp loads from 8.5 step 2 on the rules' default grids (barbell kg: 20 kg bar,
// 2.5 kg steps; barbell lb: 45 lb bar, 5 lb steps; machine kg 5 kg, lb 10 lb steps).
// Readings of shapes the design leaves open: `grids` is a map from load class to the Grid of engine/load/grid.mjs's
// gridFor in the profile's unit; `phrasebook` is data/notes/en.json when it exists, else null; the stamp, when the
// draft passes, is found wherever the draft keeps `planSha256`; the rendered notes, the STOP placement, the routine
// notes and the ramp loads of 8.16 step 4 are read from `draft.notes[session][slot]`, `draft.stop[session]`,
// `draft.routineNotes[session]` and `draft.warmupLoads[slot]` (assembleDraft's documented draft section; 4.11 names only
// draft.loads and draft.findings); the validator's context for an English plan has `phrasebook: null` (6c: the plan's
// phrasebook is null in English); a pound load arrives as the 4.2 display value in lb with `weightKg` its kg equivalent.
// Design readings now settled in the text: slots share a track only when they prescribe one template the same way,
// the whole base prescription included (DESIGN.md 4.11, 6c, 8.16 step 1); 8.16 step 2's empty load is a loaded
// type's, so a reps_only track (load none) is PROGRESSING at [lo, cap] (PRO 2.10, 2.2); 10.1's SWAP rule names the
// first available joint_friendlier swap other than the first, else the next available swap, and every option it
// names is no harsher than the entry (6a "Swap reasons", 8.1 change 122).

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { contentHash } from '../../engine/util/canonical.mjs';
import { validateJson } from '../../engine/util/json-schema.mjs';
import { indexTaxonomy, loadClassFor, loadSchema } from '../../engine/db/load.mjs';
import { gridFor } from '../../engine/load/grid.mjs';
import { renderRoutineNote } from '../../engine/notes/render.mjs';
import { stampMatches, validatePlan } from '../../engine/plan/validate.mjs';
import {
  AS_OF,
  FIXTURE_ENTRIES,
  GRIDS_KG,
  PHRASEBOOK,
  RULES,
  TAXONOMY,
  accepted,
  canonical,
  compareIds,
  deepValues,
  entriesWith,
  entryOf,
  fn,
  generate,
  gridsIn,
  makeDb,
  makeProfile,
  makeResolution,
  loadResult,
  poolReasons,
  rangeOf,
  rulesWith,
  scopeOf,
  sessionOf,
  toyEntry,
  workingSetsOf,
} from './generator-harness.test.mjs';

const PLAN_SCHEMA = loadSchema('plan');
const validDef = (def, value) => validateJson({ $defs: PLAN_SCHEMA.$defs, $ref: `#/$defs/${def}` }, value, { rootPath: def });
const LB_PER_KG = RULES.get('startingLoad.lbPerKg');

// Persona 1 (generator.md 6.11) at 51 minutes, its 45 plus the 6 that the routine note's ramp sets take in each of its
// full-body sessions (D-062, Stage 6 P8-03), so the plan is 6.11's as generator-golden recomputes it.
const P1 = { level: 'beginner', goals: ['mass'], days: 3, planType: 'full_body', cap: 51 };
// Persona 1 at an agreed count of six: the six-exercise layout of 6.11 that generator-golden keeps as P1_SIX. The Stage 7
// final round (R-06-009: a floor short for want of sets while a session has the time takes an exercise beyond the
// engine-chosen count) gives P1's A a seventh exercise, the biceps floor's dumbbell curl, and with it A's hack squat 2 x 8
// at 120 s and the face pull and cable crunch unpaired; an agreed count is the user's, so no floor goes beyond it, and
// this layout keeps A's hack squat at 3 x 8 and 150 s, the face pull paired with the cable crunch 4 x 10-15, and the
// hack squat on two tracks (A 3 sets, C 2).
const P1_SIX = { ...P1, count: 6 };
// Persona 1 at the intermediate level, whose accessory anchors keep double progression (D-091 is the beginners' rule).
const P1_INTERMEDIATE = { ...P1, level: 'intermediate' };
// Persona 1 with its floors accepted (biceps, side delts, triceps; generator-golden's recomputed 6.11 before R-06-009,
// whose one floor decision is now triceps, the biceps and side delts reaching their floors).
const P1_OK ={ ...P1, acceptedDecisions: ['biceps', 'side_delts', 'triceps'].map((muscle) => accepted('VOLUME_BELOW_FLOOR', { muscle })) };
const P2 = {
  level: 'intermediate',
  goals: ['mass', 'strength'],
  focus: { kind: 'performance', entryId: 'bench_bb' },
  injuries: [{ region: 'shoulder', severity: 'moderate', tags: ['overhead_press'] }],
  days: 4,
  planType: 'balanced',
  cap: 75,
  warmupSets: true,
};
// Persona 3 (6.15) at 64 minutes, a budget 3 minutes above 6.15's for the described ramp sets of each session (D-062).
const P3 = { level: 'advanced', goals: ['lean'], days: 5, planType: 'balanced', cap: 64, injuries: [{ region: 'knee', severity: 'moderate', tags: ['deep_knee_flexion'] }] };

/**
 * A [STR 4.2] result for one exercise: `spec` is a kg number, or {value, unit, confidence, instruction} for a load in
 * the display unit (weightKg its kg equivalent), another confidence or a K3 note instruction; null leaves it empty.
 */
function resultFor(x, spec) {
  if (spec === null || spec === undefined) return loadResult(x);
  if (typeof spec === 'number') return loadResult(x, spec);
  const kg = spec.unit === 'lb' ? spec.value / LB_PER_KG : spec.value;
  const r = loadResult(x, kg);
  r.start.display = { value: spec.value, unit: spec.unit ?? 'kg', field: 'load', routineValue: spec.value };
  if (spec.confidence) r.start.confidence = spec.confidence;
  if (spec.instruction) r.start.noteInstruction = spec.instruction;
  return r;
}

/** Persona 1 on a kg account whose history logs the chest press in lb (profile units.perEntry, DESIGN.md 8.4). */
function makeMixedProfile() {
  return makeProfile({ ...P1, raw: (p) => { p.units.perEntry = { chest_press_m: 'lb' }; } });
}

function assemble(out, loadsByEntry = {}, { grids = GRIDS_KG } = {}) {
  const loads = out.plan.sessions.flatMap((s) => s.exercises.map((x) => resultFor(x, loadsByEntry[x.entryId] ?? null)));
  return fn('assembleDraft')({
    baseline: out.plan,
    loads,
    profile: out.profile,
    db: out.db,
    rules: out.rules,
    taxonomy: TAXONOMY,
    grids,
    phrasebook: PHRASEBOOK,
    asOf: AS_OF,
    resolution: out.resolution,
  });
}

const slotsOf = (draft) => draft.prescription.sessions.flatMap((s) => s.slots.map((slot) => ({ ...slot, session: s.key })));
const findingsOfDraft = (draft, code) => draft.draft.findings.filter((f) => f.code === code);
/** The shared validator's context for a build (DESIGN.md 4.11: phrasebook null for an English plan). */
const validatorCtx = (out) => ({ profile: out.profile, db: out.db, rules: out.rules, taxonomy: TAXONOMY, resolution: out.resolution, phrasebook: null, mode: 'build' });
const trackOf = (draft, slot) => draft.prescription.tracks[slot.trackId];
const trackFor = (draft, entryId) => trackOf(draft, slotsOf(draft).find((s) => s.entryId === entryId));

/** A baseline exercise's base prescription: what one track holds once for all its slots (PRO 4.1 `base`). */
const baseOf = (x) => ({
  sets: workingSetsOf(x),
  range: x.templateType === 'duration' ? rangeOf(x.durationSec) : rangeOf(x.repRange),
  rir: rangeOf(x.rir),
});
/** Slot-key groups as a comparable list: each group sorted, groups by their first key. */
const partition = (groups) => groups.map((keys) => [...keys].sort(compareIds)).sort((a, b) => compareIds(a[0], b[0]));

/** top(L) of a reps_only track [PRO 2.2]: the entry's repsCap within C18's limit for its rep class ([TAX] volume tier). */
function repsOnlyCap(e) {
  const smallIsolation =
    ['isolation', 'trunk'].includes(TAXONOMY.pattern(e.movementPattern).kind) && e.muscles.primary.every((m) => TAXONOMY.muscle(m).volumeTier === 'small');
  return Math.min(e.repsCap, RULES.get(smallIsolation ? 'loadReps.smallIsolationMaxReps' : 'loadReps.maxReps'));
}

describe('8.16 step 1: slots from the baseline', () => {
  test('one session per baseline session, slots in order, every field of the 6c Slot, rests the plan\'s own', () => {
    const out = generate(P1);
    const draft = assemble(out);
    assert.deepEqual(draft.prescription.sessions.map((s) => [s.key, s.title, s.kind, s.status]), out.plan.sessions.map((s) => [s.key, s.title, s.kind, 'active']));
    for (const [i, s] of draft.prescription.sessions.entries()) {
      assert.deepEqual(validDef('session', s), [], `session ${s.key}`);
      assert.deepEqual(s.userRoutineLines, []);
      const base = out.plan.sessions[i].exercises;
      assert.deepEqual(s.slots.map((x) => x.key), base.map((x) => x.key));
      for (const [k, slot] of s.slots.entries()) {
        const x = base[k];
        assert.deepEqual(validDef('slot', slot), [], `slot ${slot.key}`);
        assert.equal(slot.entryId, x.entryId);
        assert.equal(slot.templateId, x.templateId);
        assert.equal(slot.templateType, x.templateType);
        assert.equal(slot.scheme, x.scheme);
        assert.equal(slot.restSeconds, x.restSeconds);
        assert.equal(slot.restSource, 'plan');
        assert.equal(slot.supersetGroup, x.supersetGroup);
        assert.equal(slot.supersetSource, 'plan', 'the plan formed every pair, and plan on every slot outside a pair (6c, C17)');
        assert.equal(slot.managed, true);
        assert.equal(slot.noteMode, 'generated');
        assert.equal(slot.extraRir, x.extraRir);
        assert.deepEqual(slot.cautionIds, x.modifications);
        assert.deepEqual(slot.alternatives, x.alternatives);
        assert.equal(slot.because, x.because);
        assert.deepEqual(slot.clearedRegions, []);
        assert.equal(slot.origin.slotType, x.slot.type);
      }
    }
  });

  // R-06-009 (Stage 7 final round) changed the count (6, 6, 6 before): the biceps floor takes a dumbbell curl beyond the
  // beginner's count of 6 in A, and each session keeps its own count (generator.md 2.6 "You decide", C6).
  test('every session\'s agreedCount is the engine-chosen count for "you decide" (7, 6 and 6 in persona 1)', () => {
    const draft = assemble(generate(P1));
    assert.deepEqual(draft.prescription.sessions.map((s) => s.agreedCount), [7, 6, 6]);
  });

  test('an agreed count is carried as agreedCount', () => {
    const out = generate({ ...P1, count: 6 });
    assert.deepEqual(assemble(out).prescription.sessions.map((s) => s.agreedCount), [6, 6, 6]);
  });
});

describe('8.16 step 1: tracks shared by the slots that prescribe one template the same way (6c, PRO 2.1)', () => {
  // R-06-009 (Stage 7 final round) changed the plan this test reads (persona 1's engine-chosen count before): A's seventh
  // exercise left its hack squat 2 x 8 like C's, so the two-track case is persona 1 at an agreed count of six.
  test('persona 1 at an agreed count of six has 15 tracks for 18 slots: the barbell RDL, chest press and row each serve A and C; the hack squat is A 3 sets and C 2, two tracks', () => {
    const draft = assemble(generate(P1_SIX));
    const tracks = Object.values(draft.prescription.tracks);
    assert.equal(slotsOf(draft).length, 18);
    assert.equal(tracks.length, 15);
    for (const id of ['rdl_bb', 'chest_press_m', 'cs_row_db']) {
      const t = trackFor(draft, id);
      assert.deepEqual([...t.slots].sort(), slotsOf(draft).filter((s) => s.entryId === id).map((s) => s.key).sort(), id);
      assert.equal(t.slots.length, 2, id);
    }
    const hack = slotsOf(draft).filter((s) => s.entryId === 'hack_squat');
    assert.deepEqual(
      hack.map((s) => [s.session, trackOf(draft, s).slots, trackOf(draft, s).base.sets]),
      [['A', [hack[0].key], 3], ['C', [hack[1].key], 2]],
      'a slot has no set count of its own (6c), so one track for both would give C 3 sets: 189 s more, 3,062 s against its 2,880 s budget',
    );
  });

  test('persona 1 has 15 tracks for 19 slots (R-06-009: A\'s seventh, the curl): the hack squat is 2 x 8 in A at 120 s and in C at 150 s, one track, since a rest is the slot\'s own (6c)', () => {
    const draft = assemble(generate(P1));
    assert.equal(slotsOf(draft).length, 19);
    assert.equal(Object.values(draft.prescription.tracks).length, 15);
    const hack = slotsOf(draft).filter((s) => s.entryId === 'hack_squat');
    assert.deepEqual(hack.map((s) => [s.session, s.restSeconds]), [['A', 120], ['C', 150]]);
    assert.equal(hack[0].trackId, hack[1].trackId);
    assert.deepEqual(trackOf(draft, hack[0]).slots, hack.map((s) => s.key));
    assert.equal(trackOf(draft, hack[0]).base.sets, 2);
  });

  test('every track holds each of its slots\' baseline prescription unchanged (generator.md 2.7), and slots prescribed alike share one', () => {
    for (const o of [P1, P2]) {
      const out = generate(o);
      const draft = assemble(out);
      const byKey = new Map(out.plan.sessions.flatMap((s) => s.exercises.map((x) => [x.key, x])));
      const alike = new Map();
      for (const x of byKey.values()) {
        const way = canonical([x.templateId, x.scheme, baseOf(x)]);
        alike.set(way, [...(alike.get(way) ?? []), x.key]);
      }
      const tracks = Object.values(draft.prescription.tracks);
      assert.deepEqual(partition(tracks.map((t) => t.slots)), partition([...alike.values()]), o.planType);
      for (const t of tracks) {
        for (const key of t.slots) {
          const x = byKey.get(key);
          const { sets, range, rir } = baseOf(x);
          assert.equal(t.base.sets, sets, `${t.trackId} ${key} sets`);
          if (x.templateType !== 'duration') assert.deepEqual(t.base.repRange, range, `${t.trackId} ${key} range`);
          if (rir !== null) assert.deepEqual([t.base.effort.rirMin, t.base.effort.rirMax], rir, `${t.trackId} ${key} effort`);
        }
      }
    }
  });

  test('track ids are tr-<templateId>-<n>; every slot references a track that lists it', () => {
    const draft = assemble(generate(P1));
    for (const [id, t] of Object.entries(draft.prescription.tracks)) {
      assert.equal(t.trackId, id);
      assert.match(id, new RegExp(`^tr-${t.templateId}-[1-9][0-9]*$`));
      assert.deepEqual(validDef('track', t), [], id);
    }
    for (const slot of slotsOf(draft)) {
      const t = trackOf(draft, slot);
      assert.ok(t, `${slot.key} references ${slot.trackId}`);
      assert.ok(t.slots.includes(slot.key), `${slot.trackId} lists ${slot.key}`);
      assert.equal(t.templateId, slot.templateId);
      assert.equal(t.method, slot.scheme);
    }
  });

  test('a heavy and a light day are two tracks: persona 2\'s heavy bench (top set) and volume bench (double)', () => {
    const draft = assemble(generate(P2));
    const bench = slotsOf(draft).filter((s) => s.entryId === 'bench_bb');
    assert.equal(bench.length, 2);
    assert.notEqual(bench[0].trackId, bench[1].trackId);
    assert.deepEqual(bench.map((s) => s.trackId).sort(), ['tr-79D0BB3A-1', 'tr-79D0BB3A-2']);
    assert.deepEqual(bench.map((s) => trackOf(draft, s).method).sort(), ['double', 'top_backoff']);
  });
});

describe('8.16 step 2: track creation (progression T1, T2; top(L) for double tracks only)', () => {
  test('without a load every loaded track is CALIBRATING with an empty load and its base range [lo, hi]; reps_only has none to find: [lo, cap]', () => {
    const out = generate(P1);
    const draft = assemble(out);
    const tracks = Object.values(draft.prescription.tracks);
    const repsOnly = (t) => entryOf(t.entryId).hevy.type === 'reps_only';
    assert.deepEqual(tracks.filter(repsOnly).map((t) => t.entryId), ['dead_bug']);
    for (const t of tracks) {
      assert.equal(t.rx.load, null, t.trackId);
      if (repsOnly(t)) {
        assert.equal(t.state, 'PROGRESSING', `${t.trackId}: CALIBRATING is "find your working weight" (PRO 2.3); reps_only carries no load (PRO 2.10)`);
        assert.deepEqual(t.rx.repRange, [t.base.repRange[0], repsOnlyCap(entryOf(t.entryId))], `${t.trackId}: reps_only shows [lo, cap] (PRO 2.10, 2.2)`);
      } else {
        assert.equal(t.state, 'CALIBRATING', t.trackId);
        assert.deepEqual(t.rx.repRange, t.base.repRange, `${t.trackId}: shown range is the base range while the load is empty`);
      }
    }
    // Dead bug 3 x 10-15: trunk work whose one primary (abs) is a small muscle, so small isolation; repsCap 30 -> 10-30.
    assert.deepEqual(trackFor(draft, 'dead_bug').rx.repRange, [10, 30]);
    // D-091: the hack squat, A's knee anchor, is a beginner's compound anchor lift, so linear at 8 fixed reps like the
    // barbell RDL (8-12 double before). R-06-009 (Stage 7 final round) changed its sets (A 3 and C 2 on two tracks
    // before): A, with the biceps floor's curl as its seventh exercise, holds it 2 x 8 like C, so one track serves both.
    const hack = trackFor(draft, 'hack_squat');
    assert.deepEqual(hack.base, { sets: 2, repRange: [8, 8], effort: { rirMin: 2, rirMax: 3 } }, 'A\'s and C\'s one prescription (2 x 8)');
    assert.equal(hack.method, 'linear');
    assert.deepEqual(trackFor(draft, 'rdl_bb').base.repRange, [8, 8]);
    assert.equal(trackFor(draft, 'rdl_bb').method, 'linear');
  });

  test('track fields come from the entry and the profile: role, unilateral, unit, repsCap within the rep class', () => {
    const draft = assemble(generate(P1));
    for (const t of Object.values(draft.prescription.tracks)) {
      const e = entryOf(t.entryId);
      assert.equal(t.role, e.role, t.trackId);
      assert.equal(t.unilateral, e.unilateral, t.trackId);
      assert.equal(t.unit, 'kg', t.trackId);
      assert.equal(t.templateType, e.hevy.type, t.trackId);
      const kind = TAXONOMY.pattern(e.movementPattern).kind;
      assert.ok(t.repsCap <= (kind === 'compound' ? 15 : 30) && t.repsCap <= e.repsCap, `${t.trackId}: repsCap ${t.repsCap}`);
    }
  });

  // D-091 made every loaded compound of persona 1 a linear anchor lift, so the double compound is persona 1's leg press
  // at the intermediate level (6.8's leg press accessory: double 6-10, RIR 1-2, the machine grid's 5 kg steps; the chest
  // press was the beginner's double 8-12 before).
  test('with a load the track is PROGRESSING and the double range is [lo, top(L)]: an intermediate\'s leg press at 50 kg gives 6-10', () => {
    const draft = assemble(generate(P1_INTERMEDIATE), { leg_press: 50 });
    const t = trackFor(draft, 'leg_press');
    assert.deepEqual([t.method, t.base.repRange, t.rx.effort.rirMin], ['double', [6, 10], 1], 'test setup: a double compound track');
    assert.equal(t.state, 'PROGRESSING');
    assert.equal(t.rx.load, 5000, 'C: hundredths of a kilogram');
    // need = ceil((55 x 37 - 50 x 31) / 50) = ceil(9.7) = 10; top = max(10, 10) = 10.
    assert.deepEqual(t.rx.repRange, [6, 10]);
  });

  test('a light machine load widens the range, capped at C18\'s limit for the rep class: an intermediate\'s leg press at 20 kg gives 6-15', () => {
    // need = ceil((25 x 37 - 20 x 31) / 20) = ceil(15.25) = 16 > cap 15 (compound) -> 15.
    assert.deepEqual(trackFor(assemble(generate(P1_INTERMEDIATE), { leg_press: 20 }), 'leg_press').rx.repRange, [6, 15]);
  });

  test('small isolation may widen to 30: the cable lateral raise at 10 kg gives 12-30', () => {
    // need = ceil((15 x 44 - 10 x 32) / 10) = ceil(34) = 34 > cap 30 (small isolation) -> 30.
    assert.deepEqual(trackFor(assemble(generate(P1), { lat_raise_cable: 10 }), 'lat_raise_cable').rx.repRange, [12, 30]);
  });

  test('linear tracks keep [R, R] whatever the load: the barbell RDL at 60 kg stays 8-8', () => {
    const t = trackFor(assemble(generate(P1), { rdl_bb: 60 }), 'rdl_bb');
    assert.equal(t.state, 'PROGRESSING');
    assert.equal(t.rx.load, 6000);
    assert.deepEqual(t.rx.repRange, [8, 8]);
  });

  test('a top-set track keeps its own ranges: persona 2\'s heavy bench is top 3-5 with back-off 5-6', () => {
    const draft = assemble(generate(P2), { bench_bb: 80 });
    const heavy = Object.values(draft.prescription.tracks).find((t) => t.entryId === 'bench_bb' && t.method === 'top_backoff');
    assert.deepEqual(heavy.rx.topSet.repRange, [3, 5]);
    assert.deepEqual(heavy.rx.backoff.repRange, [5, 6]);
    assert.equal(heavy.rx.load, 8000);
  });

  test('the grid is the load class\'s grid in the profile\'s unit, and every non-empty load lies on it', () => {
    const draft = assemble(generate(P1), { chest_press_m: 50, rdl_bb: 60, lat_raise_cable: 10 });
    assert.deepEqual(trackFor(draft, 'chest_press_m').grid, GRIDS_KG.machine);
    assert.deepEqual(trackFor(draft, 'rdl_bb').grid, GRIDS_KG.barbell);
    assert.equal(trackFor(draft, 'dead_bug').grid, null, 'reps_only has load class none');
  });
});

describe('8.16 steps 3 and 4: the rendered draft', () => {
  test('warm-up ramps are carried per slot: persona 2\'s heavy bench has 8, 5 and 3 reps at 50, 70 and 85 %', () => {
    const out = generate(P2);
    const draft = assemble(out);
    const a0 = draft.prescription.sessions[0].slots[0];
    assert.equal(a0.entryId, 'bench_bb');
    assert.deepEqual(a0.warmups, [{ reps: 8, loadPct: 50 }, { reps: 5, loadPct: 70 }, { reps: 3, loadPct: 85 }]);
    assert.deepEqual(a0.cautionIds, ['moderate_grip_controlled_lowering']);
    assert.equal(a0.extraRir, 1);
    assert.equal(workingSetsOf(out.plan.sessions[0].exercises[0]), trackOf(draft, a0).base.sets);
  });

  test('draft.loads lists every slot once with its track\'s load, unit and state and the starting-load status; draft.findings holds every baseline finding', () => {
    const out = generate(P1);
    const draft = assemble(out, { chest_press_m: 50 });
    const loads = draft.draft.loads;
    assert.ok(Array.isArray(loads), 'draft.loads is a list');
    assert.deepEqual(loads.map((l) => l.slot).sort(compareIds), slotsOf(draft).map((s) => s.key).sort(compareIds));
    for (const l of loads) {
      const slot = slotsOf(draft).find((s) => s.key === l.slot);
      const track = trackOf(draft, slot);
      assert.equal(l.trackId, slot.trackId, l.slot);
      assert.equal(l.load, track.rx.load, l.slot);
      assert.equal(l.unit, track.unit, l.slot);
      assert.equal(l.state, track.state, l.slot);
      assert.equal(l.status, slot.entryId === 'chest_press_m' ? 'ok' : 'no_history', l.slot);
    }
    assert.deepEqual(loads.filter((l) => l.load !== null).map((l) => [slotsOf(draft).find((s) => s.key === l.slot).entryId, l.load]), [['chest_press_m', 5000], ['chest_press_m', 5000]]);
    const key = (f) => `${f.code}|${canonical(scopeOf(f))}`;
    const inDraft = new Set(draft.draft.findings.map(key));
    for (const f of out.plan.findings) assert.ok(inDraft.has(key(f)), `${key(f)} carried into draft.findings`);
  });

  test('a draft that passes the validator carries a stamp bound to its prescription (section 9: planSha256 = contentHash(prescription))', () => {
    const draft = assemble(generate(P1_OK));
    const stamps = deepValues(draft, 'planSha256');
    assert.equal(stamps.length, 1, 'one stamp');
    assert.equal(stamps[0], contentHash(draft.prescription));
  });

  test('a draft with an open decision gets no stamp (only a passing draft is stamped, section 9)', () => {
    const draft = assemble(generate(P1));
    assert.deepEqual(deepValues(draft, 'planSha256'), []);
  });

  test('assembling does not change the baseline it is given', () => {
    const out = generate(P1);
    const before = JSON.stringify(out.plan);
    assemble(out, { chest_press_m: 50 });
    assert.equal(JSON.stringify(out.plan), before);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// 8.16 step 4: exercise notes, the STOP line and routine notes (DESIGN.md 10.1 to 10.3)

const LABELS = ['DO', 'HOW', 'PROGRESS', 'SWAP'];
// D-088: the STOP line points pain to the SWAP line's gentler option 2, or to skipping the exercise when there is none.
const STOP_LINE = 'STOP: sharp, rising or lingering pain -> stop; take the gentler swap or skip it today.';
const SWAP_NONE = 'SWAP: none as gentle here; if pain says stop, skip it today.';
const NONE_GENTLER = 'none gentler; if pain says stop, skip it today.';
const noteOf = (draft, session, slot) => {
  const note = draft.draft.notes?.[session]?.[slot];
  if (!note) assert.fail(`draft.notes has no note for ${session} ${slot}`);
  return note;
};
const linesOf = (note) => note.text.split('\n');
const lineOf = (note, label) => linesOf(note).find((l) => l.startsWith(`${label}:`));
const labelsOf = (note) => linesOf(note).map((l) => l.slice(0, l.indexOf(':')));

/**
 * DESIGN.md 6a "Swap reasons": `t` is no harsher than `e` when one of its primary muscles is one of e's (and its sets
 * are hard sets whenever e's are) and no joint region of t is above e's.
 */
function noHarsher(t, e) {
  const shares = t.muscles.primary.some((m) => e.muscles.primary.includes(m)) && (e.hardSets === false || t.hardSets !== false);
  return shares && Object.keys({ ...t.joints, ...e.joints }).every((r) => (t.joints[r] ?? 0) <= (e.joints[r] ?? 0));
}

/**
 * 10.1's SWAP line for one baseline exercise by D-088 (BRIEF §8 "SWAP: <option 1> / <joint-friendly option 2>",
 * amending 8.1 change 122). "Available" = passing the pool for the profile (every G1 test of generator.md 2.2, the
 * beginner skill test and its must-include exception included: 10.1 "passing the pool", whose parenthetical traces
 * R-08-033's filters and leaves out the type test too), not already in the session and never an exercise the entry
 * lists only as harder (D-071). Option 2, the joint-friendly one and the only swap for pain, is no harsher than the
 * entry: its first such swap with reason joint_friendlier, else its first such swap, else the slot's first such
 * alternative. Option 1, for a busy or missing station, is any other available swap: its first with reason
 * same_stimulus_other_equipment, else its first, else the slot's first other available alternative. The line reads
 * "A / B" when option 1 is itself no harsher, "A / gentler: B" when it may be harsher, "A / none gentler; if pain says
 * stop, skip it today." without an option 2, "B" without an option 1, and the none line only with neither.
 * `harsher` counts the available swaps that are harsher than the entry (never option 2).
 */
function expectedSwap(out, session, x) {
  const inSession = new Set(session.exercises.map((y) => y.entryId));
  const own = entryOf(x.entryId, out.db);
  // D-071 (Stage 6 P7-04): an exercise the entry lists only as harder is never named, from its swaps or the alternatives.
  const harderOnly = new Set(own.swaps.filter((w) => w.reasons.length > 0 && w.reasons.every((r) => r === 'harder')).map((w) => w.entryId));
  const available = (id) => !inSession.has(id) && !harderOnly.has(id) && poolReasons(entryOf(id, out.db), out.profile, out.resolution).length === 0;
  const gentle = (id) => available(id) && noHarsher(entryOf(id, out.db), own);
  const swaps = own.swaps.filter((w) => available(w.entryId));
  const gentleSwaps = swaps.filter((w) => gentle(w.entryId));
  const second = (gentleSwaps.find((w) => w.reasons.includes('joint_friendlier')) ?? gentleSwaps[0])?.entryId
    ?? x.alternatives.find(gentle) ?? null;
  const others = swaps.filter((w) => w.entryId !== second);
  const first = (others.find((w) => w.reasons.includes('same_stimulus_other_equipment')) ?? others[0])?.entryId
    ?? x.alternatives.find((id) => available(id) && id !== second) ?? null;
  const firstGentle = first !== null && noHarsher(entryOf(first, out.db), own);
  const title = (id) => entryOf(id, out.db).hevy.title;
  let line = SWAP_NONE;
  if (first === null && second !== null) line = `SWAP: ${title(second)}`;
  else if (first !== null && second === null) line = firstGentle ? `SWAP: ${title(first)}` : `SWAP: ${title(first)} / ${NONE_GENTLER}`;
  else if (first !== null) line = `SWAP: ${title(first)} / ${firstGentle ? '' : 'gentler: '}${title(second)}`;
  const names = [first, second].filter((id) => id !== null);
  const filled = names.filter((id) => !own.swaps.some((w) => w.entryId === id));
  const skipped = own.swaps.some((w) => inSession.has(w.entryId));
  const harsher = swaps.filter((w) => !gentle(w.entryId)).length;
  return { line, names, first, second, firstGentle, filled, skipped, harsher };
}

describe('8.16 step 4: the exercise notes (DESIGN.md 10.1, 10.2)', () => {
  const personas = [P1, P2, P3];

  test('every note holds exactly DO, HOW, PROGRESS and SWAP in that order, STOP last on one note per routine, within the 400-character budget', () => {
    const budget = RULES.get('notes.exerciseBudgetChars');
    for (const o of personas) {
      const out = generate(o);
      const draft = assemble(out);
      for (const s of out.plan.sessions) {
        const placed = draft.draft.stop?.[s.key]?.slot;
        assert.ok(s.exercises.some((x) => x.key === placed), `${s.key}: draft.stop names one of its slots`);
        for (const x of s.exercises) {
          const note = noteOf(draft, s.key, x.key);
          const where = `${o.planType} ${s.key} ${x.key} ${x.entryId}`;
          assert.deepEqual(labelsOf(note), x.key === placed ? [...LABELS, 'STOP'] : LABELS, where);
          assert.equal(note.length, note.text.length, where);
          assert.ok(note.text.length <= budget && note.overBudget === false, `${where}: ${note.text.length} characters`);
          assert.ok(!note.text.includes('@') && !note.text.includes('synthetic test injury'), `${where}: no "@" and no profile text (H-LM-5, D-012)`);
        }
      }
    }
  });

  test('the STOP line sits on each routine\'s first exercise, whose note has room for it (10.1 step 1), and nowhere else', () => {
    for (const o of personas) {
      const out = generate(o);
      const draft = assemble(out);
      for (const s of out.plan.sessions) {
        const first = s.exercises[0].key;
        assert.equal(draft.draft.stop[s.key].slot, first, `${o.planType} ${s.key}`);
        assert.equal(linesOf(noteOf(draft, s.key, first)).at(-1), STOP_LINE, `${o.planType} ${s.key}`);
        for (const x of s.exercises.slice(1)) assert.ok(!noteOf(draft, s.key, x.key).text.includes('STOP:'), `${s.key} ${x.key}`);
      }
    }
  });

  test('DO: sets x reps, the effort phrase, the rest always stated, and with an empty load the find-your-weight extra of the starting-load instruction', () => {
    // R-06-009 (Stage 7 final round) changed the plan this test reads (persona 1's engine-chosen count before, whose A now
    // holds the hack squat 2 x 8 at 120 s and the face pull and cable crunch unpaired): the lines below are the six-exercise
    // layout's, which an agreed count of six still gives (generator-golden's P1_SIX).
    const out = generate(P1_SIX);
    const draft = assemble(out, { chest_press_m: 50 });
    // 6.11's six-exercise layout as generator-golden recomputes it under D-091 and D-092 (time mode 4, the low rests): A0
    // the barbell RDL, linear 2 x 8, RIR 2-3, at its low rest 120; no load: instruction reps floor((8 + 8) / 2) = 8, RIR 3.
    assert.equal(lineOf(noteOf(draft, 'A', 'A0'), 'DO'), 'DO: 2 x 8, stop 2-3 reps before failure. Rest 2 min. Start light: find a weight for about 8 reps with 3 left.');
    // A1: the hack squat, A's knee anchor, linear 3 x 8 (D-091), its rest restored to 150 by the relax pass.
    assert.equal(lineOf(noteOf(draft, 'A', 'A1'), 'DO'), 'DO: 3 x 8, stop 2-3 reps before failure. Rest 2 min 30 s. Start light: find a weight for about 8 reps with 3 left.');
    // The chest press (linear 3 x 8, D-091) with its 50 kg load leads its pair with the row: no extra; its rest is the
    // first member's 0 s, said as going straight to the partner (Stage 6 P5R-07, S4-12's phrasebook), and the row's the
    // pair's round rest of 65 s.
    const press = sessionOf(out.plan, 'A').exercises.find((x) => x.entryId === 'chest_press_m');
    assert.equal(lineOf(noteOf(draft, 'A', press.key), 'DO'), `DO: ${workingSetsOf(press)} x 8, stop 2-3 reps before failure. Rest 0 s, go straight to the superset partner.`);
    assert.equal(press.restSeconds, 0);
    assert.equal(sessionOf(out.plan, 'A').exercises.find((x) => x.entryId === 'cs_row_db').restSeconds, 65);
    // A double range: A5, the cable crunch, 4 x 10-15 (trunk, RIR 2-3) after the face pull in their pair, at the pair's
    // round rest of 60 s; no load: instruction reps floor((10 + 15) / 2) = 12.
    assert.equal(lineOf(noteOf(draft, 'A', 'A5'), 'DO'), 'DO: 4 x 10-15, stop 2-3 reps before failure. Rest 1 min. Start light: find a weight for about 12 reps with 3 left.');
  });

  test('DO for a top set with back-off sets and for a duration: 10.1\'s top-set and seconds forms', () => {
    const draft = assemble(generate(P2), { bench_bb: 80 });
    const heavy = draft.prescription.sessions[0].slots[0];
    const line = lineOf(noteOf(draft, 'A', heavy.key), 'DO');
    assert.ok(line.startsWith('DO: 1 x 3-5 top set, then 3 x 5-6 lighter, stop '), line);
    assert.ok(line.endsWith(' Rest 3 min.'), line);
    // The plank (duration, no load): no starting-load result, so no find-your-weight extra (STR K3 gives one only for
    // an empty weight). 10.1 prints the trunk range "30-45 s" while PRO 2.10 makes a duration track's time per set
    // fixed (the low end, +5 s per success): either form is accepted here (a design conflict, reported).
    const out = generate({ level: 'intermediate', goals: ['mass'], days: 1, planType: 'full_body', cap: 120, supersets: 'no', mustInclude: ['plank'] });
    const plank = out.plan.sessions[0].exercises.find((x) => x.entryId === 'plank');
    const loads = out.plan.sessions.flatMap((s) => s.exercises.filter((x) => x.entryId !== 'plank').map((x) => resultFor(x, null)));
    const plankDraft = fn('assembleDraft')({ baseline: out.plan, loads, profile: out.profile, db: out.db, rules: out.rules, taxonomy: TAXONOMY, grids: GRIDS_KG, phrasebook: PHRASEBOOK, asOf: AS_OF, resolution: out.resolution });
    const doLine = lineOf(noteOf(plankDraft, 'A', plank.key), 'DO');
    assert.match(doLine, new RegExp(`^DO: ${workingSetsOf(plank)} x (30-45|30) s\\. Rest 1 min\\.$`));
  });

  test('HOW: the entry\'s setup and cues; at a reported region the entry\'s caution comes first (P2\'s barbell bench at shoulder stress 2)', () => {
    const p1 = assemble(generate(P1));
    const rdl = entryOf('rdl_bb');
    assert.equal(lineOf(noteOf(p1, 'A', 'A0'), 'HOW'), `HOW: ${rdl.note.setup}. ${rdl.note.cues.join('. ')}.`);
    const p2 = assemble(generate(P2));
    const bench = entryOf('bench_bb');
    const how = lineOf(noteOf(p2, 'A', p2.prescription.sessions[0].slots[0].key), 'HOW');
    const caution = bench.cautions.find((c) => c.region === 'shoulder').noteText;
    assert.ok(how.startsWith(`HOW: ${caution}`), how);
    assert.ok(how.endsWith(`${bench.note.setup}. ${bench.note.cues.join('. ')}.`), how);
  });

  test('PROGRESS: the track\'s real next step in the exercise\'s unit (double, linear, week-one calibration)', () => {
    const out = generate(P1);
    const press = sessionOf(out.plan, 'A').exercises.find((x) => x.entryId === 'chest_press_m').key;
    const facePull = sessionOf(out.plan, 'A').exercises.find((x) => x.entryId === 'face_pull').key;
    // D-091 made the chest press linear, so the double example is the face pull (small isolation 12-20, RIR 2-3) at 40 kg
    // on the machine grid (5 kg steps): need = ceil((45 x 44 - 40 x 32) / 40) = ceil(17.5) = 18, top = max(20, 18) = 20;
    // high confidence: the double line.
    const high = assemble(out, { chest_press_m: 50, rdl_bb: 60, face_pull: 40 });
    assert.equal(lineOf(noteOf(high, 'A', facePull), 'PROGRESS'), 'PROGRESS: all sets at 20 -> add 5 kg, restart at 12.');
    // The chest press at 50 kg, linear at 8 fixed reps (D-091; one 5 kg step), and the barbell RDL at 60 kg (one 2.5 kg step).
    assert.equal(lineOf(noteOf(high, 'A', press), 'PROGRESS'), 'PROGRESS: all sets at 8 -> add 5 kg next time.');
    assert.equal(lineOf(noteOf(high, 'A', 'A0'), 'PROGRESS'), 'PROGRESS: all sets at 8 -> add 2.5 kg next time.');
    // Medium confidence with the K3 calibrate instruction (its range 8-8 on the linear track): the week-one calibration line.
    const instruction = { kind: 'calibrate', upIfRepsAbove: 8, downIfRepsBelow: 8, rir: 3, step: 5 };
    const medium = assemble(out, { chest_press_m: { value: 50, unit: 'kg', confidence: 'medium', instruction } });
    assert.equal(lineOf(noteOf(medium, 'A', press), 'PROGRESS'), 'PROGRESS: week 1 = calibration: set 1 over 8 -> add 5 kg; under 8 -> drop 5 kg.');
    assert.deepEqual(medium.draft.loads.find((l) => l.slot === press).instruction, instruction, 'draft.loads carries the instruction');
  });

  test('SWAP: D-088\'s option 1 and joint-friendly option 2 by 10.1\'s rule, a swap already in the session skipped, a harsher one only ever option 1 with option 2 marked gentler or "none gentler", the alternatives filling in, one name or none', () => {
    const seen = { skipped: 0, harsherFirst: 0, noneGentler: 0, filled: 0, one: 0, checked: 0 };
    for (const o of personas) {
      const out = generate(o);
      const draft = assemble(out);
      for (const s of out.plan.sessions) {
        for (const x of s.exercises) {
          const want = expectedSwap(out, s, x);
          const where = `${o.planType} ${s.key} ${x.key} ${x.entryId}`;
          seen.checked += 1;
          if (want.skipped) seen.skipped += 1;
          if (want.first !== null && !want.firstGentle) seen.harsherFirst += 1;
          if (want.first !== null && want.second === null && !want.firstGentle) seen.noneGentler += 1;
          if (want.filled.length > 0) seen.filled += 1;
          if (want.second !== null) assert.ok(noHarsher(entryOf(want.second, out.db), entryOf(x.entryId, out.db)), `${where}: option 2 ${want.second}, the pain route, is no harsher`);
          if (want.names.length === 1) seen.one += 1;
          const info = draft.draft.findings.filter((f) => f.code === 'SWAP_NONE' && scopeOf(f).slot === x.key && scopeOf(f).session === s.key);
          assert.equal(info.length, want.names.length === 0 ? 1 : 0, `${where}: SWAP_NONE, an info finding, only for a line naming no swap at all`);
          assert.equal(lineOf(noteOf(draft, s.key, x.key), 'SWAP'), want.line, where);
        }
      }
    }
    for (const [kind, n] of Object.entries(seen)) assert.ok(n > 0, `the personas exercise the case "${kind}" (${JSON.stringify(seen)})`);
  });

  test('SWAP: an available swap passes every G1 test, the beginner skill test included (10.1 "passing the pool", R-08-033; generator.md 2.2 test 8): a beginner\'s line leaves off a no-harsher high-skill swap, and a must-included high-skill entry, which the pool keeps, is named again', () => {
    // A copy of the fixture whose dumbbell RDL needs high skill. It is the barbell RDL's first swap (same stimulus on
    // other equipment, joint friendlier) and no harsher (hamstrings, the same joints), so only the beginner skill test
    // can take it off the barbell RDL's line, where it is otherwise the joint-friendly option 2 (D-088).
    const db = makeDb(entriesWith((entries, byId) => {
      byId('rdl_db').skill = 'high';
    }));
    assert.equal(entryOf('rdl_bb', db).swaps[0].entryId, 'rdl_db');
    assert.ok(noHarsher(entryOf('rdl_db', db), entryOf('rdl_bb', db)));
    const DUMBBELL_RDL = 'Romanian Deadlift (Dumbbell)';
    const rdlLines = (out) => {
      const draft = assemble(out);
      for (const s of out.plan.sessions) for (const x of s.exercises) assert.equal(lineOf(noteOf(draft, s.key, x.key), 'SWAP'), expectedSwap(out, s, x).line, `${s.key} ${x.key} ${x.entryId}`);
      const lines = out.plan.sessions
        .filter((s) => !s.exercises.some((x) => x.entryId === 'rdl_db'))
        .flatMap((s) => s.exercises.filter((x) => x.entryId === 'rdl_bb').map((x) => [s.key, lineOf(noteOf(draft, s.key, x.key), 'SWAP')]));
      assert.ok(lines.length > 0, 'a session holds the barbell RDL without the dumbbell RDL');
      return lines;
    };
    const highSkillKept = (out) => out.plan.findings.filter((f) => f.code === 'HIGH_SKILL_KEPT').map((f) => [f.severity, scopeOf(f).entryId]);

    const beginner = generate(P1, { db });
    assert.deepEqual(poolReasons(entryOf('rdl_db', db), beginner.profile, beginner.resolution), ['beginner_skill']);
    for (const [key, line] of rdlLines(beginner)) assert.ok(!line.includes(DUMBBELL_RDL), `${key}: a beginner is never pointed to a high-skill exercise (${line})`);

    const kept = generate({ ...P1, mustInclude: ['rdl_db'] }, { db });
    assert.deepEqual(highSkillKept(kept), [['info', 'rdl_db']], 'the must-include keeps it in the pool, with an info finding');
    // D-088: the dumbbell RDL, joint friendlier and no harsher, is the barbell RDL's joint-friendly option 2.
    for (const [key, line] of rdlLines(kept)) assert.ok(line.endsWith(` ${DUMBBELL_RDL}`), `${key}: the kept entry is named again, as option 2 (${line})`);

    const intermediate = generate({ ...P1, level: 'intermediate' }, { db });
    assert.deepEqual(highSkillKept(intermediate), []);
    for (const [key, line] of rdlLines(intermediate)) assert.ok(line.endsWith(` ${DUMBBELL_RDL}`), `${key}: the skill test applies to beginners only (${line})`);
  });
});

describe('8.16 step 4: the routine notes (DESIGN.md 10.3)', () => {
  const tail = ['Pain: mild and steady is OK; sharp, rising or lingering means stop and swap.', 'General guidance, not medical advice.'];
  // D-093 (R-05-063): every routine note carries the range line, after the warm-up line and before the missed-day rule.
  const RANGE = 'Range: full, but only as far as you control without pain.';

  // DESIGN.md 8.5 and 10.3 (D-074; Stage 6 P1L-01, P1F-04, P4L-01): without written ramp sets the warm-up line names
  // the lifts the session estimate times ramp sets before, in the session's order: the first compound of each region
  // (upper: push or pull side; lower: knee or hip side) whose Hevy type carries a load (weight_reps or
  // bodyweight_weighted), by its Hevy title; and it states the ramp sets per region the estimate counts, 2, or 1 at a
  // plan cap of 30 minutes or less. Worked out here from the taxonomy and the entries, not from the engine's helper.
  const IX = indexTaxonomy(TAXONOMY);
  const LOADED = new Set(['weight_reps', 'bodyweight_weighted']);
  const regionOf = (entry) => {
    const pattern = IX.patterns.get(entry?.movementPattern);
    if (pattern?.kind !== 'compound') return null;
    return ['push', 'pull'].includes(pattern.side) ? 'upper' : ['knee', 'hip'].includes(pattern.side) ? 'lower' : null;
  };
  function expectedWarmup(session, db, sets, minutes = 5) {
    const done = new Set();
    const names = [];
    for (const slot of session.slots) {
      const entry = db.entries.get(slot.entryId);
      const region = regionOf(entry);
      if (region === null || done.has(region) || !LOADED.has(entry.hevy.type)) continue;
      done.add(region);
      names.push(entry.hevy.title);
    }
    if (names.length === 0) return `Warm-up: ${minutes} min easy.`;
    return `Warm-up: ${minutes} min easy, then ${sets} light ramp set${sets === 1 ? '' : 's'} before ${names.join(' and before ')}.`;
  }

  test('a full-body plan without warm-up sets: the plan name and version, the warm-up line naming the session\'s ramp lifts, "Just do the next session."', () => {
    const out = generate(P1);
    const draft = assemble(out);
    let named = 0;
    for (const s of draft.prescription.sessions) {
      const note = draft.draft.routineNotes[s.key];
      const warmup = expectedWarmup(s, out.db, 2);
      named += warmup.includes(' and before ') ? 2 : warmup.includes(' before ') ? 1 : 0;
      assert.deepEqual(note.lines, ['Test Plan v1.', warmup, RANGE, 'Missed a day? Just do the next session.', ...tail], s.key);
      assert.equal(note.text, note.lines.join('\n'));
      assert.ok(note.text.length <= RULES.get('notes.routineBudgetChars') && note.overBudget === false);
    }
    assert.equal(named, 6, 'each of the three full-body sessions names an upper-body and a lower-body lift');
  });

  test('P4L-01: at a 30-minute cap the routine note says 1 light ramp set per region, the number every session estimate counts (D-074)', () => {
    const out = generate({ ...P1, cap: 30 });
    const draft = assemble(out);
    for (const s of draft.prescription.sessions) {
      const line = draft.draft.routineNotes[s.key].lines[1];
      assert.equal(line, expectedWarmup(s, out.db, 1), s.key);
      assert.match(line, /\b1 light ramp set before /, s.key);
      const described = fn('describedRampSets')({ warmupSets: false, R: out.rules, taxonomy: TAXONOMY, profile: out.profile }, s.slots.map((slot) => out.db.entries.get(slot.entryId)));
      assert.ok(described.every((n) => n === 0 || n === 1), `${s.key}: the estimate counts 1 per region`);
    }
  });

  test('P1L-01 and P1F-04: an isolation lift or an unloaded compound leading a session takes no ramp; the line names the loaded compound after it', () => {
    const out = generate(P1);
    const draft = assemble(out);
    const session = structuredClone(draft.prescription.sessions[0]);
    const firstLoaded = (region) => session.slots.findIndex((slot) => {
      const entry = out.db.entries.get(slot.entryId);
      return regionOf(entry) === region && LOADED.has(entry.hevy.type);
    });
    const upper = firstLoaded('upper');
    assert.ok(upper >= 0, 'session A has a loaded upper-body compound');
    const isolation = toyEntry('chest_press_m', { id: 'toy_lateral_raise_db', templateId: 'F00000C1', title: 'Toy Lateral Raise', type: 'weight_reps' }, (e) => {
      e.movementPattern = 'shoulder_abduction';
    });
    const hinge = toyEntry('rdl_bb', { id: 'toy_back_extension_bw', templateId: 'F00000C2', title: 'Toy Back Extension', type: 'reps_only' }, (e) => {
      e.equipment = { class: 'bodyweight', requires: [], loadClass: null };
    });
    const db = makeDb([...out.db.entries.values(), isolation, hinge]);
    const slot = (entry, key) => ({ ...structuredClone(session.slots[upper]), key, entryId: entry.id, templateId: entry.hevy.templateId, templateType: entry.hevy.type });
    session.slots.unshift(slot(isolation, 'A90'), slot(hinge, 'A91'));
    const note = renderRoutineNote(session, { planName: 'Test Plan', noteVersion: 1, fullBodyPlan: true, warmupSets: false, phrasebook: PHRASEBOOK, R: out.rules, profile: out.profile, taxonomy: TAXONOMY, db });
    assert.equal(note.lines[1], expectedWarmup(session, db, 2));
    assert.doesNotMatch(note.lines[1], /Toy Lateral Raise|Toy Back Extension/);
  });

  test('a split with warm-up sets in the routine: "ramp sets are in the routine" and "Do the next session in order."', () => {
    // A plan name sharing no word with the profile's own text (10.7), so the first line is the name.
    const draft = assemble(generate({ ...P2, planName: 'Bench Block' }));
    for (const key of ['A', 'B', 'C', 'D']) {
      assert.deepEqual(draft.draft.routineNotes[key].lines, ['Bench Block v1.', 'Warm-up: 5 min easy; ramp sets are in the routine.', RANGE, 'Missed a day? Do the next session in order.', ...tail], key);
    }
  });

  // D-097 (R-06-001, R-06-003): the warm-up's easy minutes are time.generalWarmupSec, which every session estimate
  // counts, so a rules change alone moves the note and the estimate together. Persona 1 at a 120-minute cap, where a
  // longer warm-up changes nothing else in the plan (generator-properties' general warm-up case): each estimate moves
  // by exactly the warm-up's difference from the fixture's 300 s, and each note states the new minutes.
  test('D-097: a rules change to time.generalWarmupSec changes every routine note with the estimate; at 0 the line names the ramp sets alone', () => {
    const o = { ...P1, cap: 120 };
    const base = generate(o);
    for (const sec of [0, 120, 300, 600]) {
      const out = sec === 300 ? base : generate(o, { rules: rulesWith({ 'time.generalWarmupSec': sec }) });
      assert.deepEqual(out.plan.sessions.map((s) => s.estimatedSec - sec), base.plan.sessions.map((s) => s.estimatedSec - 300), `${sec} s: the estimates move by the warm-up alone`);
      const draft = assemble(out);
      for (const s of draft.prescription.sessions) {
        const expected = expectedWarmup(s, out.db, 2, sec / 60);
        const line = sec === 0 ? expected.replace('0 min easy, then 2', '2') : expected;
        assert.equal(draft.draft.routineNotes[s.key].lines[1], line, `${sec} s, ${s.key}`);
        assert.equal(draft.draft.routineNotes[s.key].lines[2], RANGE, `${sec} s, ${s.key}`);
      }
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------
// 8.16 step 4 and 8.5: warm-up loads; 8.4: units

const benchSlots = (draft) => {
  const slots = draft.prescription.sessions.flatMap((s) => s.slots).filter((x) => x.entryId === 'bench_bb');
  return { heavy: slots.find((x) => x.scheme === 'top_backoff'), volume: slots.find((x) => x.scheme === 'double') };
};
const rampsOf = (draft, slot) => {
  const ramps = draft.draft.warmupLoads?.[slot.key];
  if (!Array.isArray(ramps)) assert.fail(`draft.warmupLoads has no ramp list for ${slot.key}`);
  return ramps.map((w) => [w.reps, w.loadPct, w.load]);
};

describe('warm-up loads (DESIGN.md 8.5)', () => {
  test('ramp loads are floorG(grid, pct x working load): the heavy bench at 80 kg ramps 40, 55 and 67.5 kg; the volume bench 40 and 55 kg', () => {
    // 50 % of 80 = 40 -> 40; 70 % = 56 -> 55 (20 + 2.5 x 14); 85 % = 68 -> 67.5 (20 + 2.5 x 19). Loads in C.
    const draft = assemble(generate(P2), { bench_bb: 80 });
    const { heavy, volume } = benchSlots(draft);
    assert.deepEqual(rampsOf(draft, heavy), [[8, 50, 4000], [5, 70, 5500], [3, 85, 6750]]);
    assert.deepEqual(rampsOf(draft, volume), [[8, 50, 4000], [5, 70, 5500]]);
  });

  test('below the grid minimum a ramp takes the minimum (the empty bar), and ramps that round to one load merge into the first', () => {
    // 25 kg: 12.5 -> 20 (the bar), 17.5 -> 20 (merged), 21.25 -> 20 (merged); 20 < 25, so the one ramp stays.
    const { heavy } = benchSlots(assemble(generate(P2), { bench_bb: 25 }));
    assert.deepEqual(rampsOf(assemble(generate(P2), { bench_bb: 25 }), heavy), [[8, 50, 2000]]);
  });

  test('a ramp load equal to the working load is dropped: a 20 kg bench (the bar) has no ramp left', () => {
    const draft = assemble(generate(P2), { bench_bb: 20 });
    assert.deepEqual(rampsOf(draft, benchSlots(draft).heavy), []);
  });

  test('a calibrating track (no working load) keeps its ramp sets with an empty load', () => {
    const out = generate(P2);
    const draft = assemble(out);
    let seen = 0;
    for (const slot of draft.prescription.sessions.flatMap((s) => s.slots)) {
      if (slot.warmups.length === 0) continue;
      seen += 1;
      assert.deepEqual(rampsOf(draft, slot), slot.warmups.map((w) => [w.reps, w.loadPct, null]), slot.key);
    }
    assert.ok(seen >= 2, 'persona 2 has warm-up sets');
  });

  test('every ramp load lies on the track\'s grid and below its working load', () => {
    const draft = assemble(generate(P2), { bench_bb: 82.5, squat_bb: 100, deadlift_bb: 140, rdl_bb: 90 });
    for (const slot of draft.prescription.sessions.flatMap((s) => s.slots)) {
      if (slot.warmups.length === 0) continue;
      const track = trackOf(draft, slot);
      for (const [, , load] of rampsOf(draft, slot)) {
        if (load === null) continue;
        assert.ok(load < track.rx.load, `${slot.key}: ${load} below ${track.rx.load}`);
        assert.equal((load - track.grid.base) % track.grid.step, 0, `${slot.key}: ${load} on the grid`);
      }
    }
  });
});

describe('units (DESIGN.md 8.4): a pound plan and a mixed-unit plan', () => {
  test('a pound profile: tracks in lb on the pound grids; the heavy bench at 185 lb ramps 90, 125 and 155 lb', () => {
    // 50 % of 185 = 92.5 -> 90 (45 + 5 x 9); 70 % = 129.5 -> 125; 85 % = 157.25 -> 155. C = hundredths of a pound.
    const out = generate({ ...P2, unit: 'lb' });
    const draft = assemble(out, { bench_bb: { value: 185, unit: 'lb' } }, { grids: gridsIn('lb') });
    const { heavy } = benchSlots(draft);
    const track = trackOf(draft, heavy);
    assert.equal(track.unit, 'lb');
    assert.deepEqual(track.grid, gridFor('barbell', 'lb', null, RULES));
    assert.equal(track.rx.load, 18500);
    assert.deepEqual(rampsOf(draft, heavy), [[8, 50, 9000], [5, 70, 12500], [3, 85, 15500]]);
    for (const t of Object.values(draft.prescription.tracks)) assert.equal(t.unit, 'lb', t.trackId);
  });

  test('a pound profile: the chest press at 110 lb (10 lb steps) shows 8-8 and progresses by 10 lb', () => {
    // D-091: the chest press, a beginner's push anchor, is linear at 8 fixed reps whatever its load (8-12 double before).
    const out = generate({ ...P1, unit: 'lb' });
    const draft = assemble(out, { chest_press_m: { value: 110, unit: 'lb' } }, { grids: gridsIn('lb') });
    const press = sessionOf(out.plan, 'A').exercises.find((x) => x.entryId === 'chest_press_m').key;
    const track = trackFor(draft, 'chest_press_m');
    assert.deepEqual([track.unit, track.rx.load, track.rx.repRange], ['lb', 11000, [8, 8]]);
    assert.equal(lineOf(noteOf(draft, 'A', press), 'PROGRESS'), 'PROGRESS: all sets at 8 -> add 10 lb next time.');
    assert.equal(draft.draft.loads.find((l) => l.slot === press).unit, 'lb');
  });

  test('a kg account with one exercise logged in lb: that exercise\'s tracks are in lb on the pound grid, every other in kg', () => {
    const profile = makeMixedProfile();
    const out = generate({ profile });
    const draft = assemble(out, { chest_press_m: { value: 110, unit: 'lb' }, rdl_bb: 60 });
    for (const t of Object.values(draft.prescription.tracks)) assert.equal(t.unit, t.entryId === 'chest_press_m' ? 'lb' : 'kg', t.trackId);
    const press = trackFor(draft, 'chest_press_m');
    assert.deepEqual(press.grid, gridFor('machine', 'lb', null, RULES));
    assert.equal(press.rx.load, 11000);
    const rdl = trackFor(draft, 'rdl_bb');
    assert.deepEqual([rdl.unit, rdl.rx.load], ['kg', 6000]);
    const a = sessionOf(out.plan, 'A');
    const pressKey = a.exercises.find((x) => x.entryId === 'chest_press_m').key;
    // Both linear (D-091 for the chest press): each steps by its own grid's unit.
    assert.equal(lineOf(noteOf(draft, 'A', pressKey), 'PROGRESS'), 'PROGRESS: all sets at 8 -> add 10 lb next time.');
    assert.equal(lineOf(noteOf(draft, 'A', 'A0'), 'PROGRESS'), 'PROGRESS: all sets at 8 -> add 2.5 kg next time.');
  });
});

describe('the exercise\'s unit (DESIGN.md 8.4, STR J2): the equipment answer\'s unit for its load class, else the history vote, else the account\'s (S4-10 review R07)', () => {
  test('a kg account with a machine answer in lb and history votes for two entries: machine tracks in lb, the barbell RDL in lb by its vote, the rest in kg', () => {
    // The chest press votes kg (units.perEntry), but its load class has an answer in lb, which comes first; the barbell
    // RDL's class has no answer, so its lb vote decides; every other entry takes the account's kg.
    const answers = { machine: { unit: 'lb', min: 10, step: 10 } };
    const profile = makeProfile({ ...P1_OK, raw: (p) => { p.equipment.grids = structuredClone(answers); p.units.perEntry = { rdl_bb: 'lb', chest_press_m: 'kg' }; } });
    const out = generate({ profile });
    const ix = indexTaxonomy(TAXONOMY);
    const expectedUnit = (e) => answers[loadClassFor(e, ix) ?? 'none']?.unit ?? profile.units.perEntry[e.id] ?? profile.units.weight;
    const grids = { ...GRIDS_KG, machine: gridFor('machine', 'lb', answers, RULES) };
    const draft = assemble(out, { chest_press_m: { value: 110, unit: 'lb' }, rdl_bb: { value: 135, unit: 'lb' } }, { grids });
    const classes = new Set();
    for (const t of Object.values(draft.prescription.tracks)) {
      const e = entryOf(t.entryId);
      classes.add(loadClassFor(e, ix));
      assert.equal(t.unit, expectedUnit(e), `${t.trackId} ${t.entryId}`);
      if (t.grid) assert.equal(t.grid.unit, t.unit, `${t.trackId}: its grid is in its unit (C15)`);
    }
    assert.ok(classes.has('machine') && classes.has('barbell') && classes.has('dumbbell'), [...classes].join(', '));
    const press = trackFor(draft, 'chest_press_m');
    assert.deepEqual([press.unit, press.rx.load, press.grid], ['lb', 11000, gridFor('machine', 'lb', answers, RULES)]);
    const rdl = trackFor(draft, 'rdl_bb');
    assert.deepEqual([rdl.unit, rdl.rx.load, rdl.grid], ['lb', 13500, gridFor('barbell', 'lb', null, RULES)]);
    assert.equal(trackFor(draft, 'cs_row_db').unit, 'kg');
    const pressKey = sessionOf(out.plan, 'A').exercises.find((x) => x.entryId === 'chest_press_m').key;
    // The chest press is linear at 8 fixed reps (D-091) and steps by the lb machine grid's 10 lb.
    assert.equal(lineOf(noteOf(draft, 'A', pressKey), 'PROGRESS'), 'PROGRESS: all sets at 8 -> add 10 lb next time.');
  });
});

describe('the added-load grid follows what the entry can carry from the closed inventory (DESIGN.md 4.7 gridFor, 4.11, 4.16 addedLoadKit, 8.4, 8.1 change 125)', () => {
  // A toy weighted crunch like the database's: bodyweight_weighted, requires [["floor"], ["weight_plates",
  // "dumbbells"]], must-included in persona 1's plan. 4.7: with no added_load answer, plates give the default step grid,
  // a held dumbbell the dumbbell grid with 0 first, and an added_load answer wins over every kit; 8.4: such a dumbbell
  // exercise takes the dumbbell answer's unit. `grids.added_load` is never read.
  const crunch = toyEntry('push_up', { id: 'toy_weighted_crunch', templateId: 'F00000C1', title: 'Toy Weighted Crunch', type: 'bodyweight_weighted' }, (e) => {
    e.equipment = { class: 'bodyweight', requires: [['floor'], ['weight_plates', 'dumbbells']], loadClass: null };
  });
  const db = makeDb([...FIXTURE_ENTRIES, crunch]);
  const DUMBBELLS_ONLY = { location: 'home_gym', items: ['dumbbells', 'flat_bench'] };
  const draftFor = (o, { grids = GRIDS_KG, raw = null } = {}) => {
    const profile = makeProfile({ ...P1, mustInclude: [crunch.id], ...o, raw: raw ?? undefined });
    const out = generate({ profile }, { db });
    const draft = assemble(out, {}, { grids });
    return trackFor(draft, crunch.id);
  };

  test('in the commercial gym (plates standard) the kit is plates: the default added-load step grid, 1.25 kg', () => {
    const track = draftFor({});
    assert.equal(track.unit, 'kg');
    assert.deepEqual(track.grid, gridFor('added_load', 'kg', null, RULES, 'plates'));
    assert.deepEqual([track.grid.kind, track.grid.base, track.grid.step], ['linear', 0, 125]);
  });

  test('with dumbbells and no plates on a pound account the kit is a held dumbbell: the dumbbell list in lb with 0 first, never a 2.5 lb step', () => {
    const track = draftFor({ equipment: DUMBBELLS_ONLY, unit: 'lb' }, { grids: gridsIn('lb') });
    assert.equal(track.unit, 'lb');
    assert.deepEqual(track.grid, gridFor('added_load', 'lb', null, RULES, 'dumbbells'));
    assert.equal(track.grid.kind, 'list');
    assert.deepEqual(track.grid.loads.slice(0, 3), [0, 500, 1000]);
    assert.ok(track.grid.loads.every((c) => c % 500 === 0), 'every added load is a 5 lb dumbbell step');
  });

  test('a dumbbell answer in kg sets the held dumbbell\'s unit on a pound account (8.4), and its list is the grid with 0 first', () => {
    const answer = { unit: 'kg', values: [4, 8, 12] };
    const track = draftFor({ equipment: DUMBBELLS_ONLY, unit: 'lb' }, { raw: (p) => { p.equipment.grids = { dumbbell: answer }; } });
    assert.equal(track.unit, 'kg');
    assert.deepEqual(track.grid, gridFor('added_load', 'kg', { dumbbell: answer }, RULES, 'dumbbells'));
    assert.deepEqual(track.grid.loads, [0, 400, 800, 1200]);
  });

  test('an added_load answer wins over every kit, and the caller\'s grids.added_load is not read', () => {
    const answer = { unit: 'kg', min: 0, step: 2.5 };
    const bogus = { ...GRIDS_KG, added_load: { kind: 'linear', unit: 'kg', base: 0, step: 1, max: null } };
    const track = draftFor({ equipment: DUMBBELLS_ONLY }, { grids: bogus, raw: (p) => { p.equipment.grids = { added_load: answer }; } });
    assert.deepEqual(track.grid, gridFor('added_load', 'kg', { added_load: answer }, RULES));
    assert.deepEqual([track.grid.kind, track.grid.step], ['linear', 250]);
    const plates = draftFor({}, { grids: bogus });
    assert.deepEqual([plates.grid.kind, plates.grid.step], ['linear', 125], 'plates: the default step, not the caller\'s');
  });
});

describe('a nominal entry with a carried value assembles (Stage 4d arms NEW-1; DESIGN.md 4.6 NoteInstruction, [STR K3])', () => {
  // A toy band hammer curl like the database's (loadModel nominal, no load step, Hevy weight_reps, bands only),
  // must-included in a home gym with bands. Logged within 21 days, the strength module carries its band value forward
  // with a calibrate instruction whose step is null (no load step): the plan build must render it, never throw.
  const band = toyEntry('hammer_curl', { id: 'toy_band_curl', templateId: 'F00000D1', title: 'Toy Hammer Curl (Band)' }, (e) => {
    e.loadModel = 'nominal';
    e.smallestStep = { kg: null, lb: null, basis: 'No load step: add reps, then a stronger band.' };
    e.equipment = { class: 'band', requires: [['resistance_bands']], loadClass: null };
  });

  test('a calibrate instruction without a step renders a calibration line that names no load step, and assembly does not throw', () => {
    const equipment = { location: 'home_gym', items: ['resistance_bands', 'dumbbells', 'flat_bench'] };
    const out = generate({ ...P1, mustInclude: [band.id], equipment }, { db: makeDb([...FIXTURE_ENTRIES, band]) });
    const instruction = { kind: 'calibrate', upIfRepsAbove: 15, downIfRepsBelow: 12, rir: 2, step: null, unit: 'kg' };
    let draft;
    assert.doesNotThrow(() => {
      draft = assemble(out, { [band.id]: { value: 10, unit: 'kg', confidence: 'medium', instruction } });
    });
    const slot = slotsOf(draft).find((x) => x.entryId === band.id);
    const progress = lineOf(noteOf(draft, slot.session, slot.key), 'PROGRESS');
    assert.ok(progress.startsWith('PROGRESS: week 1'), progress);
    assert.ok(!/\d+(\.\d+)? ?(kg|lb)/.test(progress), `${progress}: a band has no load step`);
  });
});

describe('the DraftPlan (DESIGN.md 4.11 assembleDraft, 8.16)', () => {
  const LOAD_KEYS = ['slot', 'trackId', 'load', 'unit', 'state', 'status', 'confidence', 'instruction', 'flags'];

  test('schema draft-plan/1 with the plan name; draft.loads, notes, routineNotes, stop, warmupLoads and validation in their documented shapes', () => {
    const out = generate(P2);
    const draft = assemble(out, { bench_bb: 80 });
    assert.equal(draft.schema, 'draft-plan/1');
    assert.equal(draft.name, out.profile.planName);
    for (const l of draft.draft.loads) {
      for (const k of LOAD_KEYS.filter((x) => x !== 'instruction')) assert.ok(Object.hasOwn(l, k), `${l.slot}: ${k}`);
      assert.deepEqual(Object.keys(l).filter((k) => !LOAD_KEYS.includes(k)), [], `${l.slot}: only the documented keys`);
      assert.ok(Array.isArray(l.flags), l.slot);
    }
    for (const s of draft.prescription.sessions) {
      for (const slot of s.slots) {
        const note = draft.draft.notes[s.key][slot.key];
        assert.deepEqual(Object.keys(note).sort(), ['length', 'level', 'lines', 'overBudget', 'text'], slot.key);
        // 4.18 renderExerciseNote: lines is Record<Label, string>; the note's text holds them in 10.1's order.
        assert.deepEqual(note.text.split('\n').slice(0, LABELS.length), LABELS.map((l) => note.lines[l]), slot.key);
        assert.ok([0, 1, 2, 3].includes(note.level), `${slot.key}: level ${note.level}`);
      }
      const routine = draft.draft.routineNotes[s.key];
      assert.deepEqual(Object.keys(routine).sort(), ['length', 'lines', 'overBudget', 'text'], s.key);
      assert.equal(routine.text, routine.lines.join('\n'), `${s.key}: renderRoutineNote's lines are a list`);
      const stop = draft.draft.stop[s.key];
      assert.ok(s.slots.some((x) => x.key === stop.slot) && typeof stop.mode === 'string', `${s.key}: ${JSON.stringify(stop)}`);
    }
    const ramped = slotsOf(draft).filter((x) => x.warmups.length > 0).map((x) => x.key).sort(compareIds);
    assert.ok(ramped.length > 0);
    assert.deepEqual(Object.keys(draft.draft.warmupLoads).sort(compareIds), ramped);
    assert.deepEqual(Object.keys(draft.draft.validation).sort(), ['blocking', 'passed']);
  });

  test('a passing draft\'s stamp is plan.schema.json\'s, at `${asOf}T00:00:00Z`', () => {
    const draft = assemble(generate(P1_OK));
    const stampSchema = { $defs: PLAN_SCHEMA.$defs, ...PLAN_SCHEMA.properties.validation };
    assert.deepEqual(validateJson(stampSchema, draft.validation, { rootPath: 'validation' }), []);
    assert.equal(draft.validation.at, `${AS_OF}T00:00:00Z`);
    assert.equal(draft.validation.passed, true);
    assert.equal(draft.draft.validation.passed, true);
  });

  test('the verdict is the shared validator\'s on {prescription, draft: {loads}} in build mode with the English phrasebook null, and draft.findings holds the validator\'s findings', () => {
    const instruction = { kind: 'calibrate', upIfRepsAbove: 12, downIfRepsBelow: 8, rir: 3, step: 5 };
    for (const [o, loads] of [[P1, {}], [P1_OK, { chest_press_m: { value: 50, unit: 'kg', confidence: 'medium', instruction } }], [P2, { bench_bb: 80 }], [P3, {}]]) {
      const out = generate(o);
      const draft = assemble(out, loads);
      const result = validatePlan({ prescription: draft.prescription, draft: { loads: draft.draft.loads } }, validatorCtx(out));
      assert.equal(draft.draft.validation.passed, result.passed, o.planType);
      assert.deepEqual([...draft.draft.validation.blocking].sort(), [...result.blocking].sort(), o.planType);
      const key = (f) => `${f.code}|${canonical(scopeOf(f))}`;
      const inDraft = new Set(draft.draft.findings.map(key));
      for (const f of result.findings) assert.ok(inDraft.has(key(f)), `${o.planType}: ${key(f)} in draft.findings`);
      for (const f of out.plan.findings) assert.ok(inDraft.has(key(f)), `${o.planType}: the baseline's ${key(f)}`);
    }
  });

  /**
   * A load for every loaded exercise of persona 1, in kg on its default grid (barbell 20 + 2.5 k, machine 5 + 5 k, the
   * dumbbell list); the dumbbell curl is A's seventh exercise since R-06-009 (Stage 7 final round).
   */
  const P1_LOADS_KG = { rdl_bb: 60, hack_squat: 80, cs_row_db: 20, chest_press_m: 50, face_pull: 25, curl_db: 10, cable_crunch: 30, rdl_db: 20, leg_press: 100, calf_machine: 50, ohp_db: 15, lat_pulldown: 45, calf_db: 20, lat_raise_cable: 5 };

  test('the week-one instructions decide the verdict: at a 240-character budget the dumbbell shoulder press\'s calibration note does not fit, so the draft fails C14 unstamped, as validatePlan finds on {prescription, draft: {loads}} and not on the bare prescription (S4-10 review R05, RR03)', () => {
    // Persona 1 with its three floors accepted, every loaded exercise at high confidence without an instruction, except
    // the seated dumbbell shoulder press (B2 since D-091 and D-092: B's push anchor, linear 4 x 8 (D-091), leading the
    // escalation's out-of-order pair with the machine calf raise, so rest 0 s; its own track): 15 kg at medium confidence
    // with [STR K3]'s calibrate instruction (its base range 8-8, RIR target 3, the dumbbell list's 2.5 kg step at 15 kg).
    // Its SWAP line (10.1, D-088) names its one swap, the lateral raise, as option 1 for a busy station; it trains
    // another muscle, so it is no pain route, and no option 2 is no harsher (the alternatives are the harsher barbell
    // press and two chest presses), so the 80-character line says "none gentler". B2 at level 3 (10.2; no caution and
    // two cues, so level 2's short forms): lines of 36, 39, 88 and 80 characters and 3 line breaks, 246 > 240,
    // NOTE_OVER_BUDGET. Without the instruction (a bare prescription, 4.12) PROGRESS is the linear line "PROGRESS: all
    // sets at 8 -> add 2.5 kg per dumbbell next time." (61): at level 3 36 + 39 + 61 + 80 + 3 = 219, within 240. Every
    // other note fits 240.
    const budget = 240;
    const out = generate(P1_OK, { rules: rulesWith({ 'notes.exerciseBudgetChars': budget }) });
    assert.equal(out.plan.status, 'ok');
    const instruction = { kind: 'calibrate', upIfRepsAbove: 8, downIfRepsBelow: 8, rir: 3, step: 2.5, unit: 'kg' };
    const draft = assemble(out, { ...P1_LOADS_KG, ohp_db: { value: 15, unit: 'kg', confidence: 'medium', instruction } });
    const presses = slotsOf(draft).filter((x) => x.entryId === 'ohp_db');
    assert.deepEqual(presses.map((x) => `${x.session} ${x.key}`), ['B B2']);
    assert.deepEqual(draft.draft.loads.find((l) => l.slot === 'B2').instruction, instruction, 'draft.loads carries the instruction');

    const b2 = noteOf(draft, 'B', 'B2');
    assert.equal(b2.text, [
      'DO: 4 x 8, 2-3 reps short. Rest 0 s.',
      'HOW: Synthetic setup. Cue one. Cue two.',
      'PROGRESS: week 1: set 1 over 8 -> +2.5 kg per dumbbell; under 8 -> -2.5 kg per dumbbell.',
      `SWAP: Lateral Raise (Dumbbell) / ${NONE_GENTLER}`,
    ].join('\n'));
    assert.deepEqual([b2.length, b2.level, b2.overBudget], [246, 3, true]);
    for (const x of slotsOf(draft).filter((y) => y.entryId !== 'ohp_db')) {
      const note = noteOf(draft, x.session, x.key);
      assert.ok(note.overBudget === false && note.length <= budget, `${x.session} ${x.key} ${x.entryId}: ${note.length} characters`);
    }

    const key = (f) => `${f.code}|${canonical(scopeOf(f))}`;
    const blocks = draft.draft.findings.filter((f) => f.severity === 'block').map(key).sort();
    assert.deepEqual(blocks, [key({ code: 'NOTE_OVER_BUDGET', scope: { session: 'B', slot: 'B2' } })]);
    assert.equal(draft.draft.validation.passed, false);
    assert.equal(draft.draft.validation.blocking.length, 1);
    assert.equal(draft.validation, null, 'no stamp without a pass');
    assert.deepEqual(deepValues(draft, 'planSha256'), [], 'no stamp anywhere in the draft');

    const ctx = validatorCtx(out);
    const onDraft = validatePlan({ prescription: draft.prescription, draft: { loads: draft.draft.loads } }, ctx);
    assert.equal(onDraft.passed, false);
    assert.deepEqual([...draft.draft.validation.blocking].sort(), [...onDraft.blocking].sort());
    const inDraft = new Set(draft.draft.findings.map(key));
    for (const f of onDraft.findings) assert.ok(inDraft.has(key(f)), `${key(f)} in draft.findings`);
    const bare = validatePlan(draft.prescription, ctx);
    assert.deepEqual([bare.passed, bare.blocking], [true, []], 'the bare prescription, rendered without the instructions, passes');
  });
});

describe('assembleDraft\'s optional inputs (DESIGN.md 4.11: resolution, account)', () => {
  const bare = (out, extra = {}) =>
    fn('assembleDraft')({ baseline: out.plan, loads: out.plan.sessions.flatMap((s) => s.exercises.map((x) => loadResult(x))), profile: out.profile, db: out.db, rules: out.rules, taxonomy: TAXONOMY, grids: GRIDS_KG, phrasebook: PHRASEBOOK, asOf: AS_OF, ...extra });

  test('the baseline carries its entries\' templates map, and without a resolution assembly rebuilds it: the same draft as with the run\'s resolution', () => {
    const out = generate(P1_OK);
    for (const x of out.plan.sessions.flatMap((s) => s.exercises)) {
      assert.deepEqual(out.plan.templates?.[x.entryId], { status: 'available', templateId: x.templateId }, x.entryId);
    }
    const withResolution = bare(out, { resolution: out.resolution });
    const without = bare(out);
    assert.equal(canonical(without.prescription), canonical(withResolution.prescription));
    assert.deepEqual(without.draft.validation, withResolution.draft.validation);
    assert.equal(without.validation?.inputsSha256, withResolution.validation?.inputsSha256);
  });

  test('account gives C20 its Pro status: persona 3\'s five routines pass on a Pro account and are blocked on a free one (FREE_ACCOUNT_LIMIT)', () => {
    const out = generate(P3);
    assert.equal(out.plan.status, 'ok');
    const pro = bare(out, { resolution: out.resolution, account: { isPro: true } });
    assert.equal(pro.draft.validation.passed, true);
    const free = bare(out, { resolution: out.resolution, account: { isPro: false } });
    assert.equal(free.draft.validation.passed, false);
    assert.ok(free.draft.findings.some((f) => f.code === 'FREE_ACCOUNT_LIMIT' && f.severity === 'block'), JSON.stringify(free.draft.validation.blocking));
    assert.equal(free.validation, null, 'no stamp without a pass');
  });
});

describe('the agreed count at assembly (DESIGN.md 8.16 step 3, C6)', () => {
  test('a session that must-includes alone push above the count, with MUST_INCLUDE_OVER_COUNT accepted, keeps its larger agreedCount and passes C6', () => {
    // generator-structure's case: an intermediate's agreed 8, five isolation must-includes pinned in A (9 exercises).
    const ids = ['curl_db', 'lat_raise_db', 'leg_curl_seated', 'leg_ext', 'pushdown_rope'];
    const out = generate({ level: 'intermediate', goals: ['mass'], days: 3, planType: 'full_body', cap: 120, count: 8, mustInclude: ids, acceptedDecisions: [accepted('MUST_INCLUDE_OVER_COUNT', { session: 'A' })] });
    const draft = assemble(out);
    const a = draft.prescription.sessions.find((s) => s.key === 'A');
    assert.equal(a.agreedCount, 9);
    assert.equal(a.slots.length, 9);
    for (const s of draft.prescription.sessions) assert.equal(s.agreedCount, out.plan.exerciseCount.perSession[s.key], s.key);
    const counts = draft.draft.findings.filter((f) => ['COUNT_MISMATCH', 'NO_MANAGED_EXERCISE'].includes(f.code));
    assert.deepEqual(counts, [], 'C6 holds every session at its agreedCount');
    assert.equal(draft.draft.findings.some((f) => f.code === 'MUST_INCLUDE_OVER_COUNT' && f.accepted !== true), false);
  });

  test('keep 4 below the smallest count with a must-include in an anchor: COUNT_TOO_SMALL explains every session above 4, never MUST_INCLUDE_OVER_COUNT, and nothing throws (C6; Stage 4 triage)', () => {
    // Persona 1 with exercisesPerSession 4, the goblet squat must-included (A's knee anchor) and COUNT_TOO_SMALL kept:
    // the never-zero guard keeps some rotation slots, so sessions stay above 4. N = 4 is below the largest number of
    // anchor and rotation slots in a session, so C6 reads the excess as COUNT_TOO_SMALL {} (accepted), not as an
    // over-count by must-includes.
    const out = generate({
      ...P1,
      count: 4,
      mustInclude: ['goblet_squat'],
      acceptedDecisions: [accepted('COUNT_TOO_SMALL', {}, 'keep'), accepted('VOLUME_BELOW_FLOOR', { muscle: 'biceps' }), accepted('VOLUME_BELOW_FLOOR', { muscle: 'triceps' })],
    });
    assert.ok(sessionOf(out.plan, 'A').exercises.some((x) => x.entryId === 'goblet_squat'), 'the goblet squat takes A\'s knee anchor (2.4 step 4)');
    let draft;
    assert.doesNotThrow(() => {
      draft = assemble(out);
    });
    assert.equal(findingsOfDraft(draft, 'MUST_INCLUDE_OVER_COUNT').length, 0);
    assert.equal(out.plan.findings.some((f) => f.code === 'MUST_INCLUDE_OVER_COUNT'), false);
  });
});

describe('a consented custom exercise at assembly (DESIGN.md 4.11 buildPool, C1, 6c)', () => {
  test('its slot and track hold the placeholder custom:<entryId>, which C1 counts as resolving', () => {
    const custom = toyEntry('curl_db', { id: 'toy_custom_curl', templateId: 'F000000A', title: 'Toy Custom Curl' }, (e) => {
      e.hevy = { status: 'unresolved', customTitle: 'Toy Custom Curl', type: 'weight_reps', reason: 'synthetic test entry' };
    });
    const db = makeDb([...FIXTURE_ENTRIES, custom]);
    const resolution = makeResolution(db, { unavailable: { toy_custom_curl: 'not_found' } });
    const out = generate({ ...P1_OK, cap: 60, mustInclude: ['toy_custom_curl'], customConsents: ['toy_custom_curl'] }, { db, resolution });
    const draft = assemble(out);
    const slot = slotsOf(draft).find((x) => x.entryId === 'toy_custom_curl');
    assert.ok(slot, 'the consented must-include is placed');
    assert.equal(slot.templateId, 'custom:toy_custom_curl');
    assert.equal(trackOf(draft, slot).templateId, 'custom:toy_custom_curl');
    assert.deepEqual(draft.draft.findings.filter((f) => f.code === 'EXERCISE_UNRESOLVED').map((f) => scopeOf(f)), []);
    if (out.plan.status === 'ok') assert.deepEqual(draft.draft.validation.blocking, []);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// 8.16 step 4: the validator, the stamp and the self-check (generator.md 2.14, test list item 39; DESIGN.md 4.11, 9)


describe('the validator and the stamp (DESIGN.md 8.16 step 4, section 9)', () => {
  for (const [name, o] of [['persona 1 with its three floors accepted', P1_OK], ['persona 3', P3]]) {
    test(`${name}: the stamped draft passes validatePlan again, with the same stamp; stampMatches holds and fails once the plan or the profile changes`, () => {
      const out = generate(o);
      assert.equal(out.plan.status, 'ok');
      const draft = assemble(out);
      const ctx = validatorCtx(out);
      const result = validatePlan(draft.prescription, ctx);
      assert.deepEqual(result.blocking, []);
      assert.equal(result.passed, true);
      assert.equal(result.stamp.planSha256, draft.validation.planSha256);
      assert.equal(result.stamp.inputsSha256, draft.validation.inputsSha256);
      const plan = { prescription: draft.prescription, validation: draft.validation };
      assert.equal(stampMatches(plan, ctx), true);
      const edited = structuredClone(plan);
      edited.prescription.sessions[0].slots[0].restSeconds += 15;
      assert.equal(stampMatches(edited, ctx), false, 'an edited prescription');
      assert.equal(stampMatches(plan, { ...ctx, profile: { ...ctx.profile, sessionCapMin: ctx.profile.sessionCapMin + 5 } }), false, 'a changed profile');
    });

    test(`${name}: every routine note of the stamped draft opens with the plan name the validator accepted`, () => {
      // C14 checks the plan name in build mode (10.7), so a stamped draft's name holds no personal marker of the
      // profile, and 10.3 prints "Plan v{n}." only for a name that does.
      const out = generate(o);
      const draft = assemble(out);
      assert.equal(draft.draft.validation.passed, true);
      for (const s of draft.prescription.sessions) assert.equal(draft.draft.routineNotes[s.key].lines[0], `${out.profile.planName} v1.`, s.key);
    });
  }
});

describe('GENERATOR_SELF_CHECK on a deliberately corrupted ok plan (generator.md 2.14, test list item 39; DESIGN.md 4.11 Throws)', () => {
  const expectSelfCheck = (run, label) =>
    assert.throws(run, (error) => {
      assert.equal(error?.code, 'GENERATOR_SELF_CHECK', `${label}: ${error?.code} ${error?.message}`);
      return true;
    }, label);

  test('an ok baseline whose hamstring exercises were removed (the validator finds hamstrings at zero, C7)', () => {
    const out = generate(P1_OK);
    assert.equal(out.plan.status, 'ok');
    const plan = structuredClone(out.plan);
    for (const s of plan.sessions) s.exercises = s.exercises.filter((x) => !entryOf(x.entryId).muscles.primary.includes('hamstrings'));
    plan.exerciseCount.perSession = Object.fromEntries(plan.sessions.map((s) => [s.key, s.exercises.length]));
    expectSelfCheck(() => assemble({ ...out, plan }), 'hamstrings removed');
  });

  test('an ok baseline whose session A is pushed past its budget by a longer rest inside its range (the validator\'s C5)', () => {
    // A is 0.5 s under its 2,880 s budget (6.11 as generator-golden recomputes it for R-06-009, with its ramp sets:
    // 2,519.5 + 4 x 90 = 2,879.5; R-06-009, the Stage 7 final round's curl beyond the count in A, changed it from 2,506 +
    // 4 x 90 = 2,866); the barbell RDL's rest 120 -> 150 (its default, inside the compound range 120-180) between its 2
    // sets adds 30 s: 2,909.5 s. The plan still claims ok and 2,879.5 s. The ramp sets are written (warmupSets true),
    // which times them exactly as the routine note's described ones (D-062) and puts them in the plan's sets, where every
    // C5 reads them.
    const out = generate({ ...P1_OK, warmupSets: true });
    const plan = structuredClone(out.plan);
    const a = sessionOf(plan, 'A');
    assert.equal(a.estimatedSec, 2879.5);
    assert.deepEqual([a.exercises[0].entryId, a.exercises[0].restSeconds, a.exercises[0].supersetGroup, workingSetsOf(a.exercises[0])], ['rdl_bb', 120, null, 2]);
    a.exercises[0].restSeconds = 150;
    expectSelfCheck(() => assemble({ ...out, plan }), 'session A over its cap');
  });

  test('the uncorrupted ok baseline assembles without it, and a plan that is not ok is never self-checked', () => {
    assert.doesNotThrow(() => assemble(generate(P1_OK)));
    const out = generate(P1);
    const plan = structuredClone(out.plan);
    for (const s of plan.sessions) s.exercises = s.exercises.filter((x) => !entryOf(x.entryId).muscles.primary.includes('hamstrings'));
    plan.exerciseCount.perSession = Object.fromEntries(plan.sessions.map((s) => [s.key, s.exercises.length]));
    const draft = assemble({ ...out, plan });
    assert.equal(draft.draft.validation.passed, false, 'the validator still blocks it');
    assert.ok(draft.draft.findings.some((f) => f.code === 'MUSCLE_ZERO' && scopeOf(f).muscle === 'hamstrings'), 'MUSCLE_ZERO hamstrings');
  });
});
