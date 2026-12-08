// renderTrack: temporary states as overlays (DESIGN.md 4.15 "base plus overlays, never mutating the base";
// [PRO 2.14], [PRO 2.2] scaling, E10, E11, E15; property 7). For each covered track: sets = max(1, ceil(sets x setsBp
// / 10000)); load = scale(L, loadBp, easier) when any pain reduction covers the track, otherwise scale(L, loadBp,
// nearest) (for weight loads nearestNotAbove(L x loadBp, L), ties to the lighter); effort [min(cap, rirMin + rirAdd),
// min(cap, rirMax + rirAdd)] with cap = effort.rirCap (4) at both ends; target lo; exercises, rep range and frequency unchanged. Several overlays compose by the
// minimum of setsBp and loadBp and the maximum of rirAdd. EASY_WEEK {5000, 9000, 2}; PAIN_REDUCTION {10000, 8000, 2};
// VOLUME_DOWN, the reactive set cut, {10000, 10000, 0, setsLess 1}: the most sets taken off come first, then setsBp.
//
// RenderedRx is not spelled out by the design; it is read as the rendered counterpart of rx: load, sets, repRange,
// target and effort {rirMin, rirMax}. Only those fields are checked.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { renderExerciseNote } from '../../engine/notes/render.mjs';
import { contentHash } from '../../engine/util/canonical.mjs';
import {
  GRID, R, api, at, clone, commit, deepFreeze, makeExposure, makePlan, makeRules, makeSession, makeSlot, makeTrack, proposalOf,
  runDecide, runRecalc, schemaProblems,
} from './progress-harness.test.mjs';

function easyWeek(spec = {}) {
  return {
    id: 'ov-0003', kind: 'EASY_WEEK', scope: 'plan', effects: { setsBp: 5000, loadBp: 9000, rirAdd: 2 },
    expires: { sessions: 3, days: 7 }, progress: { sessions: 0 }, appliedIn: 13, appliedAt: '2026-11-21T10:00:00Z',
    reason: { code: 'BROAD_DROP', params: { regressing: 3, eligible: 5 } }, ...spec,
  };
}

function painReduction(tracks, spec = {}) {
  return {
    id: 'ov-0004', kind: 'PAIN_REDUCTION', scope: { tracks }, effects: { setsBp: 10000, loadBp: 8000, rirAdd: 2 },
    expires: null, progress: { sessions: 0 }, appliedIn: 13, appliedAt: '2026-11-21T10:00:00Z',
    reason: { code: 'PAIN_REPORTED', params: { checkinVersion: 13 } }, ...spec,
  };
}

function render(track, overlays, rules = R) {
  const frozenTrack = deepFreeze(clone(track));
  const out = api('renderTrack')(frozenTrack, deepFreeze(clone(overlays)), rules);
  assert.deepEqual(frozenTrack, track, 'the base track is unchanged');
  return out;
}

function view(rendered) {
  return {
    load: rendered.load, sets: rendered.sets, repRange: rendered.repRange, target: rendered.target,
    effort: { rirMin: rendered.effort.rirMin, rirMax: rendered.effort.rirMax },
  };
}

const BENCH = makeTrack({ templateId: '79D0BB3A', grid: GRID.BAR, range: [8, 12], effort: [1, 2], load: 6250, target: 10 });
const SQUAT = makeTrack({ templateId: 'D04AC939', grid: GRID.BAR, range: [6, 10], effort: [1, 3], load: 10000, target: 7 });
const LATERAL = makeTrack({ templateId: '422B08F1', grid: GRID.DB, range: [10, 15], effort: [1, 2], repsCap: 30, load: 800, target: 16, shownTop: 21 });
const PULLDOWN = makeTrack({ templateId: '6A6C31A5', grid: GRID.STACK, range: [8, 12], effort: [1, 2], load: 5500, target: 10 });
const PRESS = makeTrack({ templateId: '7B8D84E8', grid: GRID.BAR, range: [6, 10], effort: [1, 2], load: 5000, target: 8 });

describe('E10: an easy week rendered on the base', () => {
  test('bench 62.5 x 3 -> 2 x 55 kg (56.25: 55 and 57.5 equally near, ties to the lighter), RIR 3-4, target 8', () => {
    assert.deepEqual(view(render(BENCH, [easyWeek()])), {
      load: 5500, sets: 2, repRange: [8, 12], target: 8, effort: { rirMin: 3, rirMax: 4 },
    });
  });

  test('squat 100 x 3 -> 2 x 90 kg, RIR 3-4 (1-3 plus 2, capped at effort.rirCap), target 6', () => {
    assert.deepEqual(view(render(SQUAT, [easyWeek()])), {
      load: 9000, sets: 2, repRange: [6, 10], target: 6, effort: { rirMin: 3, rirMax: 4 },
    });
  });

  test('lateral raise 8 kg -> 2 x 8 kg (7.2 is nearer 8 than 6, and 8 is not above the base), range 10-21 kept', () => {
    assert.deepEqual(view(render(LATERAL, [easyWeek()])), {
      load: 800, sets: 2, repRange: [10, 21], target: 10, effort: { rirMin: 3, rirMax: 4 },
    });
  });

  test('lat pulldown 55 kg -> 2 x 50 kg (49.5 -> 50 on the 5 kg stack), RIR 3-4, target 8', () => {
    assert.deepEqual(view(render(PULLDOWN, [easyWeek()])), {
      load: 5000, sets: 2, repRange: [8, 12], target: 8, effort: { rirMin: 3, rirMax: 4 },
    });
  });

  test('composition with a pain reduction on bench: min bp, max rirAdd, floor because of pain -> 2 x 50 kg, RIR 3-4', () => {
    const out = view(render(BENCH, [painReduction(['tr-79D0BB3A-1']), easyWeek()]));
    assert.deepEqual(out, { load: 5000, sets: 2, repRange: [8, 12], target: 8, effort: { rirMin: 3, rirMax: 4 } });
  });

  test('the order of the overlays does not matter', () => {
    const a = view(render(BENCH, [painReduction(['tr-79D0BB3A-1']), easyWeek()]));
    const b = view(render(BENCH, [easyWeek(), painReduction(['tr-79D0BB3A-1'])]));
    assert.deepEqual(a, b);
  });

  // This proves only that rendering never writes to the base; property 7 through the run's reversal is below
  // ("E10 through recalculate").
  test('rendering under an overlay leaves the base as it was: the base renders the same before and after', () => {
    const before = render(BENCH, []);
    render(BENCH, [easyWeek()]);
    const after = render(BENCH, []);
    assert.deepEqual(after, before);
    assert.deepEqual(view(after), {
      load: 6250, sets: 3, repRange: [8, 12], target: 10, effort: { rirMin: 1, rirMax: 2 },
    });
  });
});

// ---------------------------------------------------------------------------------------------------------------
// E10 through recalculate ([PRO 2.14] "The base was never touched, so the reversed payloads equal the pre-overlay
// payloads byte for byte (E10)"; [PRO 7] property 7 "reversing an overlay restores the pre-overlay payload hash" and
// "reversal hash equality"). The easy week is applied by accepting the reactive EASY_WEEK that check-in recovery
// "poor" opens ([PRO 2.13]; the last easy week ended more than 14 days earlier), and reversed by the first run after
// it expires (7 days, nothing new: a due temporary state). What reaches Hevy from the prescription is the sessions
// and each managed track rendered on its overlays, so that is what is hashed and compared.

describe('E10 through recalculate: the reversal restores the pre-overlay prescription (property 7)', () => {
  const tracks = [
    makeTrack({ templateId: '79D0BB3A', entryId: 'bench_press_barbell', grid: GRID.BAR, range: [8, 12], effort: [1, 2], load: 6250, target: 10, slots: ['A0', 'B0', 'C0'], lastExposureAt: '2026-11-20T17:00:00Z' }),
    makeTrack({ templateId: 'D04AC939', entryId: 'squat_barbell', grid: GRID.BAR, range: [6, 10], effort: [1, 3], load: 10000, target: 7, slots: ['A1', 'B1', 'C1'], lastExposureAt: '2026-11-20T17:00:00Z' }),
    makeTrack({ templateId: '422B08F1', entryId: 'lateral_raise_dumbbell', grid: GRID.DB, range: [10, 15], effort: [1, 2], repsCap: 30, load: 800, target: 16, shownTop: 21, slots: ['A2', 'B2', 'C2'], role: 'accessory', lastExposureAt: '2026-11-20T17:00:00Z' }),
    makeTrack({ templateId: '6A6C31A5', entryId: 'lat_pulldown_cable', grid: GRID.STACK, range: [8, 12], effort: [1, 2], load: 5500, target: 10, slots: ['A3', 'B3', 'C3'], role: 'accessory', lastExposureAt: '2026-11-20T17:00:00Z' }),
  ];
  const ENTRIES = [['bench_press_barbell', '79D0BB3A'], ['squat_barbell', 'D04AC939'], ['lateral_raise_dumbbell', '422B08F1'], ['lat_pulldown_cable', '6A6C31A5']];
  const sessions = ['A', 'B', 'C'].map((k) => makeSession(k, ENTRIES.map(([entryId, templateId], i) => makeSlot({ key: `${k}${i}`, entryId, templateId }))));
  const h0 = () => makePlan({
    tracks: clone(tracks), sessions: clone(sessions), planState: { lastEasyWeekEnd: '2026-10-01T09:00:00Z' },
    runtime: { activeFrom: '2026-09-01T10:00:00Z' },
  });
  const rendered = (plan) => {
    const overlays = Object.values(plan.prescription.overlays);
    return Object.fromEntries(Object.values(plan.prescription.tracks).filter((t) => t.state !== 'RETIRED')
      .map((t) => [t.trackId, view(render(t, overlays))]));
  };
  const payloadHash = (plan) => contentHash({ sessions: plan.prescription.sessions, rendered: rendered(plan) });

  function easyWeekApplied() {
    const head = h0();
    const poor = { recovery: 'poor' };
    const offer = runRecalc({ plan: head, exposures: [], runAt: '2026-11-24T09:00:00Z', checkin: poor });
    const easy = offer.proposals.find((p) => p.kind === 'EASY_WEEK');
    assert.ok(easy, 'recovery "poor" offers the reactive easy week');
    const applied = runRecalc({
      plan: head, exposures: [], runAt: '2026-11-24T09:00:00Z', checkin: poor, decisions: { [easy.proposalId]: { action: 'accept' } },
    });
    return { head, applied };
  }

  test('accepting the easy week renders the E10 table on the unchanged base', () => {
    const { head, applied } = easyWeekApplied();
    const overlays = Object.values(applied.plan.prescription.overlays);
    assert.equal(overlays.filter((o) => o.kind === 'EASY_WEEK').length, 1);
    for (const t of Object.values(head.prescription.tracks)) {
      assert.deepEqual(applied.plan.prescription.tracks[t.trackId].rx, t.rx, `${t.trackId}: the base rx is untouched`);
    }
    assert.deepEqual(rendered(applied.plan), {
      'tr-79D0BB3A-1': { load: 5500, sets: 2, repRange: [8, 12], target: 8, effort: { rirMin: 3, rirMax: 4 } },
      'tr-D04AC939-1': { load: 9000, sets: 2, repRange: [6, 10], target: 6, effort: { rirMin: 3, rirMax: 4 } },
      'tr-422B08F1-1': { load: 800, sets: 2, repRange: [10, 21], target: 10, effort: { rirMin: 3, rirMax: 4 } },
      'tr-6A6C31A5-1': { load: 5000, sets: 2, repRange: [8, 12], target: 8, effort: { rirMin: 3, rirMax: 4 } },
    });
    assert.notEqual(payloadHash(applied.plan), payloadHash(head));
  });

  test('the first run after it expires (7 days, nothing new) reverses it: sessions, rx and rendered prescription hash equal to the pre-overlay head', () => {
    const { head, applied } = easyWeekApplied();
    const reversed = runRecalc({ plan: commit(applied), exposures: [], runAt: '2026-12-02T09:00:00Z' });
    assert.ok(reversed.changelog.some((c) => c.kind === 'OVERLAY_REVERSED' && c.auto === true));
    assert.deepEqual(reversed.plan.prescription.overlays, {});
    assert.deepEqual(reversed.plan.prescription.sessions, head.prescription.sessions);
    for (const t of Object.values(head.prescription.tracks)) {
      const after = reversed.plan.prescription.tracks[t.trackId];
      assert.deepEqual(after.rx, t.rx, `${t.trackId}: rx`);
      assert.deepEqual(after.base, t.base, `${t.trackId}: base`);
    }
    assert.equal(payloadHash(reversed.plan), payloadHash(head), 'the reversed payload hash equals the pre-overlay one');
  });
});

// ---------------------------------------------------------------------------------------------------------------
// The reactive set cut as a temporary overlay (Stage 7 audit R-09-071; BRIEF §9 "propose an easy week or a reduction,
// applied as a temporary state that the next run reverses"; [PRO 2.13] VOLUME_DOWN, [PRO 2.14]): VOLUME_DOWN
// {setsBp 10000, loadBp 10000, rirAdd 0, setsLess 1} takes one working set off each covered track at its load and
// effort; overlays compose by the most sets taken off, then the smallest setsBp. It lasts as the easy week it stands in
// for (easyWeek.expires) and expires by itself, as an easy week does.

function volumeDown(tracks, spec = {}) {
  return {
    id: 'ov-0005', kind: 'VOLUME_DOWN', scope: { tracks }, effects: { setsBp: 10000, loadBp: 10000, rirAdd: 0, setsLess: 1 },
    expires: { sessions: 3, days: 7 }, progress: { sessions: 0 }, appliedIn: 14, appliedAt: '2026-11-21T10:00:00Z',
    reason: { code: 'VOLUME_DOWN_REMOVE_SETS', params: { proposalId: 'pr-0bf3c716b643' } }, ...spec,
  };
}

describe('the reactive set cut (VOLUME_DOWN) rendered on the base', () => {
  test('bench 62.5 x 3 -> 2 x 62.5 kg, RIR 1-2 kept, target 8; the base is untouched', () => {
    assert.deepEqual(view(render(BENCH, [volumeDown([BENCH.trackId])])), {
      load: 6250, sets: 2, repRange: [8, 12], target: 8, effort: { rirMin: 1, rirMax: 2 },
    });
  });

  test('sets = max(1, sets - 1): 1 -> 1, 2 -> 1, 3 -> 2, 5 -> 4; a track it does not cover renders its base', () => {
    const got = [1, 2, 3, 5].map((sets) => render({ ...BENCH, rx: { ...BENCH.rx, sets }, base: { ...BENCH.base, sets } }, [volumeDown([BENCH.trackId])]).sets);
    assert.deepEqual(got, [1, 1, 2, 4]);
    assert.deepEqual(view(render(SQUAT, [volumeDown([BENCH.trackId])])), view(render(SQUAT, [])));
  });

  test('with an easy week: the set taken off first, then halved (3 -> ceil(2 x 0.5) = 1), the easy week\'s load and effort', () => {
    assert.deepEqual(view(render(BENCH, [volumeDown([BENCH.trackId]), easyWeek()])), {
      load: 5500, sets: 1, repRange: [8, 12], target: 8, effort: { rirMin: 3, rirMax: 4 },
    });
  });

  test('renderTrack names it among the covering kinds, the base load unchanged (so a note never says "Lighter")', () => {
    const out = render(BENCH, [volumeDown([BENCH.trackId])]);
    assert.deepEqual([out.overlayKinds, out.baseLoad, out.load], [['VOLUME_DOWN'], 6250, 6250]);
  });

  test('volumeDownOverlay: track scope sorted, one set off, and the easy week\'s expiry (daysPerWeek sessions or 7 days)', () => {
    const o = api('volumeDownOverlay')({
      id: 'ov-0007', tracks: ['tr-D04AC939-1', 'tr-79D0BB3A-1'], daysPerWeek: 4, appliedIn: 9, appliedAt: '2026-11-21T10:00:00Z',
      reason: { code: 'VOLUME_DOWN_REMOVE_SETS', params: {} },
    }, R);
    assert.deepEqual(o, {
      id: 'ov-0007', kind: 'VOLUME_DOWN', scope: { tracks: ['tr-79D0BB3A-1', 'tr-D04AC939-1'] },
      effects: { setsBp: 10000, loadBp: 10000, rirAdd: 0, setsLess: 1 }, expires: { sessions: 4, days: 7 }, progress: { sessions: 0 },
      appliedIn: 9, appliedAt: '2026-11-21T10:00:00Z', reason: { code: 'VOLUME_DOWN_REMOVE_SETS', params: {} },
    });
  });

  // R-06-001: the size of the cut is the rules file's progression.volumeDownSetsLess (1 by default), not a number in the
  // engine's code. At 2 a 5-set bench renders 3 sets at its load and effort, a 3-set one 1 (never fewer than one), and
  // the base keeps its sets.
  test('the cut comes from the rules file (progression.volumeDownSetsLess): at 2 the overlay takes two sets off, 5 -> 3 and 3 -> 1', () => {
    const rules = makeRules({ 'progression.volumeDownSetsLess': 2 });
    const o = api('volumeDownOverlay')({
      id: 'ov-0007', tracks: [BENCH.trackId], daysPerWeek: 3, appliedIn: 9, appliedAt: '2026-11-21T10:00:00Z',
      reason: { code: 'VOLUME_DOWN_REMOVE_SETS', params: {} },
    }, rules);
    assert.deepEqual(o.effects, { setsBp: 10000, loadBp: 10000, rirAdd: 0, setsLess: 2 });
    assert.deepEqual(schemaProblems('overlay', o), []);
    const withSets = (sets) => ({ ...BENCH, rx: { ...BENCH.rx, sets }, base: { ...BENCH.base, sets } });
    assert.deepEqual(view(render(withSets(5), [o], rules)), {
      load: 6250, sets: 3, repRange: [8, 12], target: 8, effort: { rirMin: 1, rirMax: 2 },
    });
    assert.equal(render(withSets(3), [o], rules).sets, 1);
  });

  test('plan.schema.json holds it, active and ended: kind VOLUME_DOWN and an effects.setsLess of 0 or more, never negative or fractional', () => {
    const o = api('volumeDownOverlay')({
      id: 'ov-0007', tracks: ['tr-79D0BB3A-1'], daysPerWeek: 3, appliedIn: 9, appliedAt: '2026-11-21T10:00:00Z',
      reason: { code: 'VOLUME_DOWN_REMOVE_SETS', params: {} },
    }, R);
    assert.deepEqual(schemaProblems('overlay', o), [], 'the overlay volumeDownOverlay builds');
    assert.deepEqual(schemaProblems('overlay', { ...o, progress: { sessions: 3 } }), [], 'the same overlay once it has ended (overlayHistory)');
    assert.deepEqual(schemaProblems('overlay', { ...o, effects: { ...o.effects, setsLess: 0 } }), []);
    for (const setsLess of [-1, 1.5, '1']) {
      assert.notDeepEqual(schemaProblems('overlay', { ...o, effects: { ...o.effects, setsLess } }), [], `setsLess ${JSON.stringify(setsLess)} is refused`);
    }
  });

  test('overlayProgress: it expires by its sessions or its days like an easy week; a pain reduction never does', () => {
    const progress = api('overlayProgress');
    assert.deepEqual(progress(volumeDown(['x']), { runAt: '2026-11-23T10:00:00Z', sessions: 2 }), { sessions: 2, expired: false, by: null });
    assert.deepEqual(progress(volumeDown(['x']), { runAt: '2026-11-23T10:00:00Z', sessions: 3 }), { sessions: 3, expired: true, by: 'sessions' });
    assert.deepEqual(progress(volumeDown(['x']), { runAt: '2026-11-28T10:00:00Z', sessions: 0 }), { sessions: 0, expired: true, by: 'days' });
    assert.equal(progress(painReduction(['x']), { runAt: '2027-01-28T10:00:00Z', sessions: 30 }).expired, false);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Carries under overlays ([PRO 2.23] "Stall, skip, typo and overlay rules apply as for double progression (an overlay
// scales the load)"; [PRO 7] "Carries: ... overlays"; [PRO 2.14] the render rules). Distance or duration, like the rep
// range, is unchanged; DB25 is the 2.5 kg dumbbell list.

describe('carries under overlays ([PRO 2.23], [PRO 2.14])', () => {
  const walk = makeTrack({
    templateId: 'AAAA0002', templateType: 'short_distance_weight', method: 'carry', grid: GRID.DB25, range: null,
    effort: [1, 2], load: 2750, target: null, distanceM: 40, role: 'accessory',
  });
  const hold = makeTrack({
    templateId: 'AAAA0003', templateType: 'weight_duration', method: 'carry', grid: GRID.DB25, range: null,
    effort: [1, 2], load: 2750, target: null, durationSec: 30, role: 'accessory',
  });

  test('an easy week: 2 x 25 kg for 40 m (27.5 x 0.9 = 24.75, nearest not above the base)', () => {
    const out = render(walk, [easyWeek()]);
    assert.equal(out.load, 2500);
    assert.equal(out.sets, 2);
    assert.equal(out.distanceM, 40);
  });

  test('a pain reduction: 3 x 20 kg (27.5 x 0.8 = 22, floored on the grid), distance kept', () => {
    const out = render(walk, [painReduction(['tr-AAAA0002-1'])]);
    assert.equal(out.load, 2000);
    assert.equal(out.sets, 3);
    assert.equal(out.distanceM, 40);
  });

  test('a weight_duration carry keeps its duration under an easy week and scales its load', () => {
    const out = render(hold, [easyWeek()]);
    assert.equal(out.load, 2500);
    assert.equal(out.durationSec, 30);
  });
});

describe('E11: a pain reduction is rounded in the easier direction', () => {
  test('overhead press 50 kg x 3, 6-10, target 8 -> 3 x 40 kg, RIR 3-4, target 6', () => {
    assert.deepEqual(view(render(PRESS, [painReduction(['tr-7B8D84E8-1'])])), {
      load: 4000, sets: 3, repRange: [6, 10], target: 6, effort: { rirMin: 3, rirMax: 4 },
    });
  });

  test('a pain reduction never rounds toward the painful load: the 8 kg lateral raise goes to 6 kg (6.4 floored)', () => {
    assert.equal(render(LATERAL, [painReduction(['tr-422B08F1-1'])]).load, 600);
    // With an easy week as well, the pain rounding still applies (6.4 floored), not the nearest value.
    assert.equal(render(LATERAL, [painReduction(['tr-422B08F1-1']), easyWeek()]).load, 600);
  });
});

describe('E15: overlays scale the effective load of assisted work (body weight 80 kg)', () => {
  const assisted = makeTrack({
    templateId: '2C37EC5E', templateType: 'bodyweight_assisted', grid: GRID.ASSIST, range: [6, 10], effort: [1, 2],
    load: 2500, target: 8, bodyweight: 8000,
  });

  test('an easy week at 25 kg assistance renders 30 kg (nearest to 30.5 without being harder)', () => {
    const out = render(assisted, [easyWeek()]);
    assert.equal(out.load, 3000);
    assert.equal(out.sets, 2);
  });

  test('a pain reduction at 25 kg assistance renders 40 kg (44 kg effective needs at least 36 kg, rounded up)', () => {
    const out = render(assisted, [painReduction(['tr-2C37EC5E-1'])]);
    assert.equal(out.load, 4000);
    assert.equal(out.sets, 3);
  });

  test('weighted work with the body weight unknown moves one grid step easier (edge case 27)', () => {
    const weighted = makeTrack({
      templateId: '729237D1', templateType: 'bodyweight_weighted', grid: GRID.BELT, range: [6, 10], effort: [1, 2],
      load: 1000, target: 8, bodyweight: null,
    });
    assert.equal(render(weighted, [easyWeek()]).load, 750);
    assert.equal(render(weighted, [painReduction(['tr-729237D1-1'])]).load, 750);
  });

  test('weighted work with the body weight known scales the effective load: 10 kg added at 80 kg, easy week -> 0.9 x 90 = 81 -> 1 kg added -> nearest not harder: 0 kg', () => {
    const weighted = makeTrack({
      templateId: '729237D1', templateType: 'bodyweight_weighted', grid: GRID.BELT, range: [6, 10], effort: [1, 2],
      load: 1000, target: 8, bodyweight: 8000,
    });
    // 100 C added: the grid values 0 and 250 are 100 and 150 away; 0 is nearer.
    assert.equal(render(weighted, [easyWeek()]).load, 0);
  });
});

describe('render details ([PRO 2.14])', () => {
  test('no overlay: the rendered prescription is the base rx', () => {
    for (const track of [BENCH, SQUAT, LATERAL, PULLDOWN, PRESS]) {
      assert.deepEqual(view(render(track, [])), {
        load: track.rx.load, sets: track.rx.sets, repRange: track.rx.repRange, target: track.rx.target, effort: track.rx.effort,
      });
    }
  });

  test('sets = max(1, ceil(sets x setsBp / 10000)): 1 -> 1, 2 -> 1, 3 -> 2, 4 -> 2, 5 -> 3', () => {
    const expected = { 1: 1, 2: 1, 3: 2, 4: 2, 5: 3 };
    for (const [sets, want] of Object.entries(expected)) {
      const track = makeTrack({ templateId: '79D0BB3A', grid: GRID.BAR, range: [8, 12], effort: [1, 2], load: 6250, target: 10, sets: Number(sets) });
      assert.equal(render(track, [easyWeek()]).sets, want, `${sets} sets`);
    }
  });

  test('effort is capped at effort.rirCap (4) at both ends: an easy week on a 2-3 base renders 4-4', () => {
    const easyTarget = makeTrack({ templateId: '79D0BB3A', grid: GRID.BAR, range: [8, 12], effort: [2, 3], load: 6250, target: 10 });
    assert.deepEqual(render(easyTarget, [easyWeek()]).effort, { rirMin: 4, rirMax: 4 });
  });

  test('a track-scope overlay covers only its tracks; a plan-scope overlay covers every track', () => {
    assert.deepEqual(view(render(BENCH, [painReduction(['tr-7B8D84E8-1'])])), view(render(BENCH, [])));
    assert.equal(render(PRESS, [painReduction(['tr-7B8D84E8-1'])]).load, 4000);
    assert.equal(render(PRESS, [easyWeek()]).load, 4500);
  });

  test('a calibrating track keeps its empty load under an easy week', () => {
    const calibrating = makeTrack({ templateId: '79D0BB3A', grid: GRID.BAR, range: [8, 12], effort: [1, 2], load: null, target: 8 });
    const out = render(calibrating, [easyWeek()]);
    assert.equal(out.load, null);
    assert.equal(out.sets, 2);
    assert.deepEqual(out.effort, { rirMin: 3, rirMax: 4 });
  });

  test('the effects come from the overlay: a 70 % easy week renders 62.5 x 0.7 = 43.75 -> 42.5 kg (nearest, ties lighter)', () => {
    // 43.75 lies between 42.5 and 45 at 1.25 each: ties go to the lighter.
    const custom = easyWeek({ effects: { setsBp: 5000, loadBp: 7000, rirAdd: 1 } });
    const out = render(BENCH, [custom], makeRules({}));
    assert.equal(out.load, 4250);
    assert.deepEqual(out.effort, { rirMin: 2, rirMax: 3 });
  });

  test('rendering is deterministic and leaves the overlays unchanged', () => {
    const overlays = [easyWeek(), painReduction(['tr-79D0BB3A-1'])];
    const copy = clone(overlays);
    const a = api('renderTrack')(clone(BENCH), deepFreeze(clone(overlays)), R);
    const b = api('renderTrack')(clone(BENCH), deepFreeze(clone(overlays)), R);
    assert.deepEqual(a, b);
    assert.deepEqual(overlays, copy);
  });
});

// The real next step `next` ([PRO 4.8]) the PROGRESS line reads (DESIGN.md 10.1). At a coarse step ([PRO 2.2]
// JUMP_TOO_LARGE) a heavier load exists, but the top opens COARSE_STEP instead of loading up ([PRO 2.12], E4), so
// `next` is that proposal's TAKE_THE_JUMP, one grid step restarting at lo, marked `coarse`; only with no heavier load
// is it null, the case the PROGRESS line's "ask for a harder variation" is for (review finding
// p1-beginner/coach/P1-02). Each expected need is ceil((E(harder) x (30 + lo + rirMin) - E(L) x (30 + rirMin)) / E(L)).
describe('the real next step ([PRO 4.8] next): a normal step, a coarse step and no heavier load', () => {
  const inclineSpec = {
    templateId: '07B38369', entryId: 'incline_bench_press_dumbbell', grid: GRID.DB, range: [8, 12], effort: [1, 2], repsCap: 15, target: 12, shownTop: 15,
  };
  const INCLINE = makeTrack({ ...inclineSpec, load: 600 });
  const HEAVIEST = makeTrack({ ...inclineSpec, load: 3000 });
  const EN = JSON.parse(readFileSync(new URL('../../data/notes/en.json', import.meta.url), 'utf8'));
  const progressLine = (track) => renderExerciseNote(makeSlot({ key: 'A0', templateId: track.templateId }), {
    entry: null, rx: render(track, []), unit: 'kg', swaps: [], instruction: null, cautionIds: [], stressByRegion: {},
    safetyLine: false, carried: {}, phrasebook: EN, R,
  }).lines.PROGRESS;

  test('a normal step: the 62.5 kg bench in 8-12 (need 10) gives all sets at 12 -> 65 kg, restart at 8, with no coarse mark', () => {
    assert.deepEqual(render(BENCH, []).next, { allSetsAt: 12, load: 6500, restartAt: 8 });
  });

  test('E4: the 6 kg incline dumbbell press (need 21 > its cap 15, shown 8-15) gives the jump to 8 kg, restart at 8, marked JUMP_TOO_LARGE', () => {
    assert.deepEqual(render(INCLINE, []).next, { allSetsAt: 15, load: 800, restartAt: 8, coarse: 'JUMP_TOO_LARGE' });
  });

  test('E4: the press at 7.5 kg on the 2.5 kg dumbbell list in 6-10 (need 19 > 15, shown 6-15) gives the jump to 10 kg, restart at 6', () => {
    const press = makeTrack({ templateId: '07B38369', grid: GRID.DB25, range: [6, 10], effort: [1, 2], repsCap: 15, load: 750, shownTop: 15 });
    assert.deepEqual(render(press, []).next, { allSetsAt: 15, load: 1000, restartAt: 6, coarse: 'JUMP_TOO_LARGE' });
  });

  test('the coarse next step is the COARSE_STEP proposal\'s TAKE_THE_JUMP at the top: 6 kg x 15, 15, 15 offers 8 kg, target 8', () => {
    const result = runDecide(INCLINE, [makeExposure({ id: 'w-403', trackId: 'tr-07B38369-1', at: '2026-11-10T17:00:00Z', sets: at(6, 15, 15, 15) })]);
    const jump = proposalOf(result, 'COARSE_STEP').options.find((o) => o.id === 'TAKE_THE_JUMP');
    assert.equal(jump.validatorOk, true);
    const next = render(INCLINE, []).next;
    assert.deepEqual({ load: next.load, restartAt: next.restartAt }, { load: jump.effect.load, restartAt: jump.effect.target });
  });

  // Stage 6 findings P9-02 and P5-09: the lateral raise at 5 kg in 12-20 shown 12-25 on the 2.5 kg list, effort 2-2:
  // 5 x 25 at 2 RIR is an e1RM of 9.5 kg, so at 7.5 kg the relation expects floor(30 x (9.5 / 7.5 - 1) - 2) = 6 reps,
  // below 12; the jump carries the range 6-12 there, so the next step restarts at 6, as the proposal's jump does.
  test('a jump whose reps at the heavier load fall below the floor restarts at the floor of the range reached there: 5 kg x 25 -> 7.5 kg, restart at 6 (P9-02)', () => {
    const raise = makeTrack({ templateId: '422B08F1', grid: GRID.DB25, range: [12, 20], effort: [2, 2], repsCap: 25, load: 500, target: 25, shownTop: 25 });
    assert.deepEqual(render(raise, []).next, { allSetsAt: 25, load: 750, restartAt: 6, coarse: 'JUMP_TOO_LARGE' });
    const result = runDecide(raise, [makeExposure({ id: 'w-501', trackId: 'tr-422B08F1-1', at: '2026-11-10T17:00:00Z', sets: at(5, 25, 25, 25) })]);
    const jump = proposalOf(result, 'COARSE_STEP').options.find((o) => o.id === 'TAKE_THE_JUMP');
    // Stage 6 findings P1R-04 and N7: the option carries the range shown at 7.5 kg under its base 6-12 (need = ceil((1000 x
    // (30 + 6 + 2) - 750 x 32) / 750) = 19, past the cap of 15 without a rep class, so 6-15) and the base as baseRange.
    assert.deepEqual(jump.effect, { load: 750, target: 6, repRange: [6, 15], baseRange: [6, 12], expectedReps: 6 });
  });

  // Stage 6 finding p7-local-only/final/FR-02: a local-only plan never opens COARSE_STEP (recalculate-plan reads no
  // logged sets there), so the lifter takes the jump alone with the set rows they have, 12-25: the restart is that
  // range's floor, 12, with the down rule (under 12 twice -> step back) as its protection, never the 6 of a range only
  // an accepted TAKE_THE_JUMP would write. A connected plan keeps the reachable range's 6.
  test('a local-only plan restarts the coarse jump at the shown range\'s floor: 5 kg x 25 -> 7.5 kg, restart at 12, not 6 (FR-02)', () => {
    const raise = makeTrack({ templateId: '422B08F1', grid: GRID.DB25, range: [12, 20], effort: [2, 2], repsCap: 25, load: 500, target: 25, shownTop: 25 });
    const local = (localOnly) => api('renderTrack')(deepFreeze(clone(raise)), [], R, { localOnly });
    assert.deepEqual(local(true).next, { allSetsAt: 25, load: 750, restartAt: 12, coarse: 'JUMP_TOO_LARGE' });
    assert.deepEqual(local(false).next, { allSetsAt: 25, load: 750, restartAt: 6, coarse: 'JUMP_TOO_LARGE' });
    assert.deepEqual(api('nextStep')(deepFreeze(clone(raise)), R, { localOnly: true }), { allSetsAt: 25, load: 750, restartAt: 12, coarse: 'JUMP_TOO_LARGE' });
    const line = renderExerciseNote(makeSlot({ key: 'A0', templateId: raise.templateId }), {
      entry: null, rx: local(true), unit: 'kg', swaps: [], instruction: null, cautionIds: [], stressByRegion: {},
      safetyLine: false, carried: {}, phrasebook: EN, R, localOnly: true,
    }).lines.PROGRESS;
    assert.equal(line, 'PROGRESS: all sets at 25 -> add 2.5 kg, restart at 12; a big step: under 12 twice -> step back.');
  });

  test('no heavier load: at the heaviest dumbbell (30 kg) there is no next step', () => {
    assert.equal(render(HEAVIEST, []).next, null);
  });

  test('the next step comes from the base, so an easy week keeps the coarse jump from 6 kg', () => {
    assert.deepEqual(render(INCLINE, [easyWeek()]).next, { allSetsAt: 15, load: 800, restartAt: 8, coarse: 'JUMP_TOO_LARGE' });
  });

  // Stage 6 findings P3-11 and P4-07 (DESIGN.md 10.1, the notes package): at the heaviest load the line states the
  // ceiling and that recalculate-plan looks for the next step, since the database may hold no harder variation.
  test('the PROGRESS line names the coarse jump and that recalculate-plan asks first; at the heaviest load it states the ceiling', () => {
    assert.equal(progressLine(INCLINE), 'PROGRESS: all sets at 15 -> add 2 kg, restart at 8; a big step, so recalculate-plan asks first.');
    assert.equal(progressLine(HEAVIEST), 'PROGRESS: all sets at 15 -> heaviest weight, so stay there; recalculate-plan looks for a next step.');
  });
});

// Review finding p3-advanced/last/N9: the notes renderer says "Lighter" only when the rendered load is easier than the
// base's and "this week" only under easy weeks alone, but it needs the rendered prescription to state its base
// (`baseLoad`) and the covering overlays' kinds (`overlayKinds`); renderTrack set neither, so every Hevy note under an
// overlay said "Lighter this week.", also on a dumbbell whose 90 % rounds back to the same weight, on body-weight work
// and through a pain hold, which has no end date. These notes go through the real renderTrack, as the payload builder's.
describe('renderTrack states its base and the covering kinds, so the note says what the set rows show (review finding p3-advanced/last/N9)', () => {
  const EN = JSON.parse(readFileSync(new URL('../../data/notes/en.json', import.meta.url), 'utf8'));
  const RAISE = makeTrack({ templateId: '422B08F1', grid: GRID.DB25, range: [12, 20], effort: [1, 2], load: 750, target: 14, role: 'accessory' });
  const CRUNCH = makeTrack({ templateId: 'DCF3B31B', templateType: 'reps_only', grid: null, range: [10, 20], effort: [1, 2], load: null, target: 12, role: 'accessory' });
  const note = (track, overlays, templateType = 'weight_reps') => renderExerciseNote(makeSlot({ key: 'A0', templateId: track.templateId, templateType }), {
    entry: null, rx: render(track, overlays), unit: 'kg', swaps: [], instruction: null, cautionIds: [], stressByRegion: {},
    safetyLine: false, carried: {}, phrasebook: EN, R,
  }).lines;

  test('without an overlay the rendered prescription carries neither field', () => {
    const out = render(PRESS, []);
    assert.equal(Object.hasOwn(out, 'baseLoad'), false);
    assert.equal(Object.hasOwn(out, 'overlayKinds'), false);
  });

  test('a 7.5 kg dumbbell in an easy week stays 7.5 kg: baseLoad 7.5 kg, kinds [EASY_WEEK], and the note reads "Easier this week." and "while easier"', () => {
    const out = render(RAISE, [easyWeek()]);
    assert.equal(out.load, 750, '7.5 x 0.9 = 6.75, nearest to 7.5 kg on the 2.5 kg list');
    assert.equal(out.baseLoad, 750);
    assert.deepEqual(out.overlayKinds, ['EASY_WEEK']);
    const lines = note(RAISE, [easyWeek()]);
    assert.match(lines.DO, / Easier this week\.$/);
    assert.equal(lines.PROGRESS, 'PROGRESS: while easier, hold steady: no step up yet.');
    assert.doesNotMatch(`${lines.DO}\n${lines.PROGRESS}`, /lighter/i);
  });

  test('a body-weight exercise in an easy week has no weight to lower: baseLoad null, "Easier this week."', () => {
    const out = render(CRUNCH, [easyWeek()]);
    assert.equal(out.baseLoad, null);
    assert.deepEqual(out.overlayKinds, ['EASY_WEEK']);
    assert.match(note(CRUNCH, [easyWeek()], 'reps_only').DO, / Easier this week\.$/);
  });

  test('a pain hold has no end date: the 50 kg press held at 40 kg reads "Lighter for now.", never "this week"', () => {
    const hold = painReduction(['tr-7B8D84E8-1']);
    const out = render(PRESS, [hold]);
    assert.equal(out.load, 4000);
    assert.equal(out.baseLoad, 5000);
    assert.deepEqual(out.overlayKinds, ['PAIN_REDUCTION']);
    const lines = note(PRESS, [hold]);
    assert.match(lines.DO, / Lighter for now\.$/);
    assert.equal(lines.PROGRESS, 'PROGRESS: while lighter, hold steady: no step up yet.');
    assert.doesNotMatch(lines.DO, /this week/);
  });

  test('an easy week and a pain hold together: kinds sorted and unique, and the note reads "for now"', () => {
    const out = render(PRESS, [painReduction(['tr-7B8D84E8-1']), easyWeek(), easyWeek({ id: 'ov-0005' })]);
    assert.deepEqual(out.overlayKinds, ['EASY_WEEK', 'PAIN_REDUCTION']);
    assert.match(note(PRESS, [easyWeek(), painReduction(['tr-7B8D84E8-1'])]).DO, / Lighter for now\.$/);
  });

  test('a load the easy week does lower still reads "Lighter this week.": the 62.5 kg bench renders 55 kg', () => {
    const out = render(BENCH, [easyWeek()]);
    assert.equal(out.load, 5500);
    assert.equal(out.baseLoad, 6250);
    assert.match(note(BENCH, [easyWeek()]).DO, / Lighter this week\.$/);
  });
});

// Stage 6 finding p2-intermediate N1: a plan easy week spares a track whose own easy week is in force or ended within
// easyWeek.minGapDays; its reason lists the spared tracks (`params.spared`), which it does not cover, so they render
// their base prescription.
describe('a plan easy week does not cover the tracks its reason spares (Stage 6 finding p2-intermediate N1)', () => {
  const spared = easyWeek({ reason: { code: 'PLANNED', params: { weeks: 6, since: 'easy_week', spared: ['tr-7B8D84E8-1'] } } });

  test('coversTrack: every track but the spared one; a track-scope overlay is unaffected by any spared list', () => {
    assert.equal(api('coversTrack')(spared, 'tr-7B8D84E8-1'), false);
    assert.equal(api('coversTrack')(spared, 'tr-79D0BB3A-1'), true);
    const trackScope = painReduction(['tr-7B8D84E8-1'], { reason: { code: 'PAIN_REPORTED', params: { spared: ['tr-7B8D84E8-1'] } } });
    assert.equal(api('coversTrack')(trackScope, 'tr-7B8D84E8-1'), true);
  });

  test('the spared press renders its base; the bench renders the easy week', () => {
    assert.deepEqual(view(render(PRESS, [spared])), view(render(PRESS, [])));
    assert.equal(render(PRESS, [spared]).lighter, false);
    assert.equal(render(BENCH, [spared]).load, 5500);
  });
});
