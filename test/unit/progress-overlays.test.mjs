// renderTrack: temporary states as overlays (DESIGN.md 4.15 "base plus overlays, never mutating the base";
// [PRO 2.14], [PRO 2.2] scaling, E10, E11, E15; property 7). For each covered track: sets = max(1, ceil(sets x setsBp
// / 10000)); load = scale(L, loadBp, easier) when any pain reduction covers the track, otherwise scale(L, loadBp,
// nearest) (for weight loads nearestNotAbove(L x loadBp, L), ties to the lighter); effort [min(cap, rirMin + rirAdd),
// min(cap, rirMax + rirAdd)] with cap = effort.rirCap (4) at both ends; target lo; exercises, rep range and frequency unchanged. Several overlays compose by the
// minimum of setsBp and loadBp and the maximum of rirAdd. EASY_WEEK {5000, 9000, 2}; PAIN_REDUCTION {10000, 8000, 2}.
//
// RenderedRx is not spelled out by the design; it is read as the rendered counterpart of rx: load, sets, repRange,
// target and effort {rirMin, rirMax}. Only those fields are checked.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { contentHash } from '../../engine/util/canonical.mjs';
import {
  GRID, R, api, clone, commit, deepFreeze, makePlan, makeRules, makeSession, makeSlot, makeTrack, runRecalc,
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
