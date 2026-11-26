// proposalId and the proposals decide() opens (DESIGN.md 4.15 "proposalId: (kind, scope, trigger) => 'pr-' + 12
// hex"; [PRO 2.12] "Ids": "pr-" + the first 12 hex digits of sha256(canonical({kind, scope, trigger})), canonical
// JSON with sorted keys and no whitespace; [PRO 2.13] plan-level triggers; [PRO 4.4]; E6's literal id; property 10).
// The expected ids below are computed in this file from that definition with node:crypto (the definition, not the
// implementation, is the oracle); E6's literal is the design's own number.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import {
  GRID, PROPOSAL_ID, api, assertSchema, at, commit, makeDatabase, makeExposure, makePlan, makeSession, makeSlot, makeTrack,
  proposalOf, runChain, runDecide, runRecalc, toyEntry, uncoveredPaths,
} from './progress-harness.test.mjs';

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}
const expectedId = (kind, scope, trigger) =>
  `pr-${createHash('sha256').update(canonical({ kind, scope, trigger }), 'utf8').digest('hex').slice(0, 12)}`;
const id = (kind, scope, trigger) => api('proposalId')(kind, scope, trigger);

describe('proposalId ([PRO 2.12] "Ids")', () => {
  test('E6: STALL on tr-6A6C31A5-1 since p1 is pr-cf7d4ebce70d', () => {
    assert.equal(id('STALL', { trackId: 'tr-6A6C31A5-1' }, { since: 'p1' }), 'pr-cf7d4ebce70d');
  });

  test('the id is "pr-" plus 12 lowercase hex digits of sha256 over canonical {kind, scope, trigger}', () => {
    const cases = [
      ['COARSE_STEP', { trackId: 'tr-07B38369-1' }, { load: 600 }],
      ['SKIP', { trackId: 'tr-C7973E0E-2' }, { since: 'w-0042' }],
      ['PAIN', { trackId: 'tr-7B8D84E8-1' }, { checkinVersion: 13 }],
      ['REENTRY', {}, { kind: 'REENTRY', since: '2026-10-16T09:00:00Z' }],
      ['EASY_WEEK', {}, { reason: 'BROAD_DROP', headVersion: 12 }],
      ['RESTRUCTURE_FEWER_DAYS', {}, { kind: 'RESTRUCTURE_FEWER_DAYS', window: 3 }],
    ];
    for (const [kind, scope, trigger] of cases) {
      const got = id(kind, scope, trigger);
      assert.match(got, PROPOSAL_ID, kind);
      assert.equal(got, expectedId(kind, scope, trigger), kind);
    }
  });

  test('canonical JSON sorts keys at every depth, so key order never changes the id', () => {
    const a = id('VOLUME_UP', { muscles: ['chest', 'side_delts'], tracks: { a: 1, b: 2 } }, { kind: 'VOLUME_UP', window: 2 });
    const b = id('VOLUME_UP', { tracks: { b: 2, a: 1 }, muscles: ['chest', 'side_delts'] }, { window: 2, kind: 'VOLUME_UP' });
    assert.equal(a, b);
    assert.equal(a, expectedId('VOLUME_UP', { muscles: ['chest', 'side_delts'], tracks: { a: 1, b: 2 } }, { kind: 'VOLUME_UP', window: 2 }));
  });

  test('array order is kept: a different order is different content', () => {
    assert.notEqual(
      id('VOLUME_UP', { muscles: ['chest', 'side_delts'] }, { window: 2 }),
      id('VOLUME_UP', { muscles: ['side_delts', 'chest'] }, { window: 2 }),
    );
  });

  test('stable for the same episode, new for a new one (a decline sticks; property 10)', () => {
    const first = id('STALL', { trackId: 'tr-6A6C31A5-1' }, { since: 'p1' });
    assert.equal(id('STALL', { trackId: 'tr-6A6C31A5-1' }, { since: 'p1' }), first);
    assert.notEqual(id('STALL', { trackId: 'tr-6A6C31A5-1' }, { since: 'p4' }), first);
    assert.notEqual(id('STALL', { trackId: 'tr-6A6C31A5-2' }, { since: 'p1' }), first);
    assert.notEqual(id('SKIP', { trackId: 'tr-6A6C31A5-1' }, { since: 'p1' }), first);
  });

  test('a REENTRY id changes with the break it measures ({kind, since}), so a new gap gets a new id', () => {
    const before = id('REENTRY', {}, { kind: 'REENTRY', since: '2026-09-01T17:00:00Z' });
    const after = id('REENTRY', {}, { kind: 'REENTRY', since: '2026-10-16T09:00:00Z' });
    assert.notEqual(before, after);
  });

  test('pure: the arguments are not changed', () => {
    const scope = Object.freeze({ trackId: 'tr-6A6C31A5-1' });
    const trigger = Object.freeze({ since: 'p1' });
    assert.equal(id('STALL', scope, trigger), 'pr-cf7d4ebce70d');
  });
});

describe('proposals opened by decide() ([PRO 2.12], [PRO 4.4])', () => {
  const pulldown = (spec = {}) => makeTrack({
    templateId: '6A6C31A5', grid: GRID.STACK, range: [8, 12], effort: [1, 2], load: 5500, target: 10,
    blockBest: { load: 5500, sum: 27 }, ...spec,
  });
  const lat = (wid, date) => makeExposure({ id: wid, trackId: 'tr-6A6C31A5-1', at: `${date}T17:00:00Z`, sets: at(55, 10, 9, 8) });

  test('a proposal has the [PRO 4.4] shape: open, ranked options, one recommended among them', () => {
    const result = runDecide(pulldown(), [lat('p1', '2026-11-02'), lat('p2', '2026-11-09'), lat('p3', '2026-11-16')]);
    const p = proposalOf(result, 'STALL');
    assertSchema('proposal', p);
    assert.equal(p.status, 'open');
    assert.ok(p.options.length >= 1);
    assert.ok(p.options.some((o) => o.id === p.recommended), 'the recommended option is listed');
    for (const o of p.options) {
      if (o.validatorOk === false) assert.equal(typeof o.blockedBy, 'string', `${o.id} names what blocks it`);
    }
  });

  test('a stall episode keeps its id while it lasts: the same three workouts decided in two runs give the same id', () => {
    const oneRun = runDecide(pulldown(), [lat('p1', '2026-11-02'), lat('p2', '2026-11-09'), lat('p3', '2026-11-16')]);
    const [, twoRuns] = runChain(pulldown(), [[lat('p1', '2026-11-02'), lat('p2', '2026-11-09')], [lat('p3', '2026-11-16')]]);
    assert.equal(proposalOf(twoRuns, 'STALL').proposalId, proposalOf(oneRun, 'STALL').proposalId);
  });

  test('a new episode (a streak starting at another workout) gets a new id', () => {
    const later = runDecide(pulldown(), [lat('p4', '2026-11-23'), lat('p5', '2026-11-30'), lat('p6', '2026-12-07')]);
    const p = proposalOf(later, 'STALL');
    assert.deepEqual(p.trigger, { since: 'p4' });
    assert.notEqual(p.proposalId, 'pr-cf7d4ebce70d');
  });

  test('COARSE_STEP lists SWAP_VARIATION, SET_COUNT and TAKE_THE_JUMP ([PRO 2.12] table)', () => {
    const incline = makeTrack({
      templateId: '07B38369', grid: GRID.DB, range: [8, 12], effort: [1, 2], load: 600, target: 12, shownTop: 15,
    });
    const result = runDecide(incline, [makeExposure({ id: 'w-1', trackId: 'tr-07B38369-1', at: '2026-11-10T17:00:00Z', sets: at(6, 15, 15, 15) })]);
    const p = proposalOf(result, 'COARSE_STEP');
    assert.deepEqual(p.options.map((o) => o.id).sort(), ['SET_COUNT', 'SWAP_VARIATION', 'TAKE_THE_JUMP']);
  });

  test('the COARSE_STEP trigger is the load at which it opened: the same load in a later run gives the same id', () => {
    const incline = makeTrack({
      templateId: '07B38369', grid: GRID.DB, range: [8, 12], effort: [1, 2], load: 600, target: 12, shownTop: 15,
    });
    const ex = (wid, date) => makeExposure({ id: wid, trackId: 'tr-07B38369-1', at: `${date}T17:00:00Z`, sets: at(6, 15, 15, 15) });
    const a = proposalOf(runDecide(incline, [ex('w-1', '2026-11-10')]), 'COARSE_STEP');
    const b = proposalOf(runDecide(incline, [ex('w-2', '2026-11-17')]), 'COARSE_STEP');
    assert.equal(a.proposalId, b.proposalId);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Stall options through recalculate(): the re-anchor on a range change ([PRO 2.12] "Re-anchoring on a range change",
// E6, test list "no intermediate rounding") and declines ([PRO 2.12] "Declines", T9). New load = floor(A x (30 + rMed
// + rir) / (30 + lo' + 1 + rirMin)) on the grid, target lo', new block; rMed is the median reps of the latest usable
// exposure's evaluated sets and rir that set's known RIR or rirMin.

describe('stall options in a run (E6)', () => {
  const LAT = 'tr-6A6C31A5-1';
  const latDb = (alternatives) => makeDatabase({
    lat_pulldown_cable: { coaching: { ...toyEntry('lat_pulldown_cable').coaching, rangeAlternatives: alternatives } },
  });
  // The pulldown shares its session with two steady tracks, so one stall is a third of the active tracks, under
  // signals.stalledShareForEasyWeek (0.4), and no plan-level easy week holds the STALL back ([PRO 2.12] "Budgets").
  // Lats get 3 weekly sets here, below the band's midpoint, so the ranking's low-volume row applies; E6's own
  // recommendation (CHANGE_REP_RANGE, lats at the midpoint) is asserted in progress-ranking.test.mjs. The plan is
  // stamped with the database the test runs with, so the inputs are unchanged.
  function latPlan(spec, db) {
    const last = '2026-10-29T17:00:00Z';
    const tracks = [
      makeTrack({
        templateId: '6A6C31A5', entryId: 'lat_pulldown_cable', grid: GRID.STACK, effort: [1, 2], load: 5500,
        blockBest: { load: 5500, sum: 27 }, slots: ['A0'], lastExposureAt: last, role: 'accessory', ...spec,
      }),
      makeTrack({ templateId: '79D0BB3A', entryId: 'bench_press_barbell', load: 8000, target: 10, slots: ['A1'], lastExposureAt: last }),
      makeTrack({ templateId: 'D04AC939', entryId: 'squat_barbell', range: [6, 10], effort: [1, 2], load: 10000, target: 7, slots: ['A2'], lastExposureAt: last }),
    ];
    const session = makeSession('A', [
      makeSlot({ key: 'A0', entryId: 'lat_pulldown_cable', templateId: '6A6C31A5' }),
      makeSlot({ key: 'A1', entryId: 'bench_press_barbell', templateId: '79D0BB3A' }),
      makeSlot({ key: 'A2', entryId: 'squat_barbell', templateId: 'D04AC939' }),
    ]);
    return makePlan({
      tracks, sessions: [session], db, profile: { schedule: { days: 1, reliable: true } },
      planState: { lastEasyWeekEnd: '2026-11-15T09:00:00Z' }, runtime: { activeFrom: '2026-10-01T10:00:00Z' },
    });
  }
  const lat = (id, date, reps) => makeExposure({ id, slot: 'A0', trackId: LAT, at: `${date}T17:00:00Z`, sets: at(55, ...reps) });
  const stallOf = (candidate) => candidate.proposals.find((p) => p.kind === 'STALL');

  test('E6: the stall offers CHANGE_REP_RANGE 8-12 -> 10-15 re-anchored to floor(5500 x 40 / 42) = 5238 -> 50 kg, target 10', () => {
    const db = latDb([[10, 15]]);
    const head = latPlan({ range: [8, 12], target: 10 }, db);
    const candidate = runRecalc({
      plan: head, db, runAt: '2026-11-17T09:00:00Z',
      exposures: [lat('p1', '2026-11-02', [10, 9, 8]), lat('p2', '2026-11-09', [10, 9, 8]), lat('p3', '2026-11-16', [10, 9, 8])],
    });
    const stall = stallOf(candidate);
    assert.ok(stall, 'a STALL proposal');
    assert.equal(stall.proposalId, 'pr-cf7d4ebce70d');
    const option = stall.options.find((o) => o.id === 'CHANGE_REP_RANGE');
    assert.ok(option, 'CHANGE_REP_RANGE is listed');
    assert.deepEqual(option.effect.repRange, [10, 15]);
    assert.equal(option.effect.load, 5000);
    assert.equal(option.effect.target, 10);
    assert.deepEqual(uncoveredPaths(head.prescription, candidate.plan.prescription, candidate.changelog), []);
  });

  test('E6: accepting CHANGE_REP_RANGE gives 50 kg, target 10, range 10-15 and a new block', () => {
    const db = latDb([[10, 15]]);
    const opened = runRecalc({
      plan: latPlan({ range: [8, 12], target: 10 }, db), db, runAt: '2026-11-17T09:00:00Z',
      exposures: [lat('p1', '2026-11-02', [10, 9, 8]), lat('p2', '2026-11-09', [10, 9, 8]), lat('p3', '2026-11-16', [10, 9, 8])],
    });
    const accepted = runRecalc({
      plan: commit(opened, { db }), db, runAt: '2026-11-18T09:00:00Z', exposures: [],
      decisions: { 'pr-cf7d4ebce70d': { action: 'accept', option: 'CHANGE_REP_RANGE' } },
    });
    const t = accepted.plan.prescription.tracks[LAT];
    assert.equal(t.rx.load, 5000);
    assert.equal(t.rx.target, 10);
    assert.deepEqual(t.rx.repRange, [10, 15]);
    assert.deepEqual(t.base.repRange, [10, 15]);
    assert.equal(t.state, 'PROGRESSING');
    assert.equal(t.blockBest, null);
    assert.equal(t.counters.noProgress, 0);
    assert.deepEqual(uncoveredPaths(opened.plan.prescription, accepted.plan.prescription, accepted.changelog), []);
  });

  test('no intermediate rounding: a re-anchor whose new bottom plus buffer equals the logged reps keeps 55 kg (5500, not 5499)', () => {
    // Range 6-10 (top(55) = 10), median set 9 reps, rirMin 1, alternative 8-12: floor(5500 x 40 / 40) = 5500. Flooring the
    // e1RM first (7333) would give 5499 and lose a whole 5 kg stack step.
    const db = latDb([[8, 12]]);
    const candidate = runRecalc({
      plan: latPlan({ range: [6, 10], target: 9 }, db), db, runAt: '2026-11-17T09:00:00Z',
      exposures: [lat('p1', '2026-11-02', [10, 9, 8]), lat('p2', '2026-11-09', [10, 9, 8]), lat('p3', '2026-11-16', [10, 9, 8])],
    });
    const option = stallOf(candidate).options.find((o) => o.id === 'CHANGE_REP_RANGE');
    assert.equal(option.effect.load, 5500);
    assert.deepEqual(option.effect.repRange, [8, 12]);
    assert.equal(option.effect.target, 8);
  });

  test('a declined stall is snoozed: no stall in the next two non-improving exposures; the third opens a new episode', () => {
    const db = latDb([[10, 15]]);
    const opened = runRecalc({
      plan: latPlan({ range: [8, 12], target: 10 }, db), db, runAt: '2026-11-17T09:00:00Z',
      exposures: [lat('p1', '2026-11-02', [10, 9, 8]), lat('p2', '2026-11-09', [10, 9, 8]), lat('p3', '2026-11-16', [10, 9, 8])],
    });
    const declined = runRecalc({
      plan: commit(opened, { db }), db, runAt: '2026-11-18T09:00:00Z', exposures: [], decisions: { 'pr-cf7d4ebce70d': { action: 'decline' } },
    });
    assert.equal(declined.plan.prescription.tracks[LAT].state, 'PROGRESSING');
    assert.equal(declined.plan.prescription.tracks[LAT].counters.noProgress, 0);
    const two = runRecalc({
      plan: commit(declined, { db }), db, runAt: '2026-12-01T09:00:00Z',
      exposures: [lat('p4', '2026-11-23', [10, 9, 8]), lat('p5', '2026-11-30', [10, 9, 8])],
    });
    assert.equal(two.proposals.filter((p) => p.kind === 'STALL' && p.status === 'open').length, 0);
    const three = runRecalc({ plan: commit(two, { db }), db, runAt: '2026-12-08T09:00:00Z', exposures: [lat('p6', '2026-12-07', [10, 9, 8])] });
    const again = three.proposals.find((p) => p.kind === 'STALL' && p.status === 'open');
    assert.ok(again, 'the stall that persists comes back after the snooze');
    assert.notEqual(again.proposalId, 'pr-cf7d4ebce70d');
    assert.deepEqual(again.trigger, { since: 'p4' });
  });
});
