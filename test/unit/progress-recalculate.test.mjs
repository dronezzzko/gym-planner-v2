// recalculate(): the phase-4 run that produces the candidate and its changelog (DESIGN.md 4.15, 13.2 "Idempotent
// re-runs"; [PRO 2.14] overlays, [PRO 2.16] the run and "Nothing new", [PRO 2.17] the no-silent-change invariant,
// [PRO 2.3] T14 to T16, E10, E11; [PRO 7] properties 1, 2, 7 and 8; edge cases 1, 2, 48 to 51, 61).
//   Nothing new (no exposure, no check-in input, no request, no decision, no due temporary state) builds nothing:
//   kind "none", no changelog, the prescription unchanged, at any runAt.
//   Pain (T14): a track whose entry stresses the reported region at 2 or more, or that the user names, gets a
//   PAIN_REDUCTION overlay {10000, 8000, 2} with no expiry and a PAIN proposal (SWAP, KEEP_REDUCED, DROP; KEEP_REDUCED
//   recommended for mild pain, SWAP for sharp, increasing or lingering pain or "worse"); the base is never changed.
//   "Better" or "gone" (T15) removes the overlay: the base load becomes the reduced load and the old one a ceiling.
//   An easy week expires after daysPerWeek plan sessions under it or 7 days; the first run after that reverses it
//   automatically (OVERLAY_REVERSED, auto), moves it to overlayHistory and sets lastEasyWeekEnd := runAt.
// The toy bench (shoulder stress 2) and squat (shoulder stress 1) come from test/fixtures/db/toy-base.json.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  GRID, R, api, at, clone, commit, deepFreeze, ledgerEntry, makeExposure, makePlan, makeSession, makeSlot, makeTrack, runRecalc, sameInstant,
  uncoveredPaths,
} from './progress-harness.test.mjs';

const BENCH = 'tr-79D0BB3A-1';
const SQUAT = 'tr-D04AC939-1';

function easyWeek(appliedAt, progress = 0) {
  return {
    id: 'ov-0003', kind: 'EASY_WEEK', scope: 'plan', effects: { setsBp: 5000, loadBp: 9000, rirAdd: 2 },
    expires: { sessions: 3, days: 7 }, progress: { sessions: progress }, appliedIn: 7, appliedAt,
    reason: { code: 'BROAD_DROP', params: { regressing: 3, eligible: 5 } },
  };
}

function painOverlay(tracks) {
  return {
    id: 'ov-0004', kind: 'PAIN_REDUCTION', scope: { tracks }, effects: { setsBp: 10000, loadBp: 8000, rirAdd: 2 },
    expires: null, progress: { sessions: 0 }, appliedIn: 7, appliedAt: '2026-11-17T09:02:00Z',
    reason: { code: 'PAIN_REPORTED', params: { checkinVersion: 7 } },
  };
}

// Twelve consumed workouts in the four weeks before 2026-11-21, sessions A, B, C in turn, each with bench 80 x 10 and
// squat 100 x 7 at the prescribed loads: adherence is full and no plan-level signal fires.
const HISTORY_DATES = ['10-26', '10-28', '10-30', '11-02', '11-04', '11-06', '11-09', '11-11', '11-13', '11-16', '11-18', '11-20'];
function history() {
  const ledger = {};
  const exposures = {};
  HISTORY_DATES.forEach((d, i) => {
    const id = `h-${String(i + 1).padStart(2, '0')}`;
    const session = ['A', 'B', 'C'][i % 3];
    const when = `2026-${d}T17:00:00Z`;
    const keys = [`${id}@${session}0`, `${id}@${session}1`];
    exposures[keys[0]] = { ...makeExposure({ id, slot: `${session}0`, trackId: BENCH, at: when, sets: at(80, 10, 10, 10) }), decisionId: `run-0006/${BENCH}` };
    exposures[keys[1]] = { ...makeExposure({ id, slot: `${session}1`, trackId: SQUAT, at: when, sets: at(100, 7, 7, 7) }), decisionId: `run-0006/${SQUAT}` };
    ledger[id] = ledgerEntry(when, session, keys);
  });
  return { ledger, exposures };
}

function basePlan({ benchSpec = {}, overlays = {}, planState = {}, last = '2026-11-20T17:00:00Z' } = {}) {
  const tracks = [
    makeTrack({
      templateId: '79D0BB3A', entryId: 'bench_press_barbell', grid: GRID.BAR, range: [8, 12], effort: [1, 2], load: 8000,
      target: 10, slots: ['A0', 'B0', 'C0'], lastExposureAt: last, ...benchSpec,
    }),
    makeTrack({
      templateId: 'D04AC939', entryId: 'squat_barbell', grid: GRID.BAR, range: [6, 10], effort: [1, 2], load: 10000, target: 7,
      slots: ['A1', 'B1', 'C1'], lastExposureAt: last,
    }),
  ];
  const sessions = ['A', 'B', 'C'].map((k) => makeSession(k, [
    makeSlot({ key: `${k}0`, entryId: 'bench_press_barbell', templateId: '79D0BB3A' }),
    makeSlot({ key: `${k}1`, entryId: 'squat_barbell', templateId: 'D04AC939' }),
  ]));
  return makePlan({
    tracks, sessions, overlays, planState: { lastEasyWeekEnd: '2026-11-01T09:00:00Z', ...planState },
    runtime: { activeFrom: '2026-06-01T10:00:00Z', ...history() },
  });
}

const track = (candidate, id) => candidate.plan.prescription.tracks[id];
const kinds = (candidate) => candidate.changelog.map((c) => c.kind);
const noSilentChange = (head, candidate) =>
  assert.deepEqual(uncoveredPaths(head.prescription, candidate.plan.prescription, candidate.changelog), [], 'every change is in the changelog');

describe('nothing new changes nothing ([PRO 7] property 1, edge case 1)', () => {
  for (const runAt of ['2026-11-21T09:00:00Z', '2026-11-25T09:00:00Z', '2026-12-08T21:30:00Z']) {
    test(`no exposure, no check-in input, no request, no decision at ${runAt}: kind none, no changelog, prescription unchanged`, () => {
      const head = basePlan();
      const candidate = runRecalc({ plan: head, exposures: [], runAt });
      assert.equal(candidate.kind, 'none');
      assert.deepEqual(candidate.changelog, []);
      assert.deepEqual(candidate.plan.prescription, head.prescription);
    });
  }

  test('nothing new with nothing due (no gap, no expired easy week) offers no proposal', () => {
    const candidate = runRecalc({ plan: basePlan(), exposures: [], runAt: '2026-11-21T09:00:00Z' });
    assert.deepEqual(candidate.proposals.filter((p) => p.status === undefined || p.status === 'open'), []);
  });

  test('a neutral check-in (every answer skipped or "about right") is not input: still nothing new', () => {
    const head = basePlan();
    const candidate = runRecalc({
      plan: head, exposures: [], runAt: '2026-11-24T09:00:00Z',
      checkin: { pain: [], recovery: 'skipped', sessionsFelt: 'skipped', bodyWeightTrend: 'skipped' },
    });
    assert.equal(candidate.kind, 'none');
    assert.deepEqual(candidate.plan.prescription, head.prescription);
  });
});

describe('identical inputs give identical candidates ([PRO 7] property 2, edge case 2)', () => {
  test('a run with new workouts, twice: deep-equal candidates', () => {
    const exposures = [makeExposure({ id: 'w-1122', slot: 'A0', trackId: BENCH, at: '2026-11-22T17:00:00Z', sets: at(80, 12, 12, 12) })];
    const a = runRecalc({ plan: basePlan(), exposures: clone(exposures), runAt: '2026-11-24T09:00:00Z' });
    const b = runRecalc({ plan: basePlan(), exposures: clone(exposures), runAt: '2026-11-24T09:00:00Z' });
    assert.equal(JSON.stringify(a), JSON.stringify(b));
  });

  test('a top-of-range workout loads bench up to 82.5 kg (E1 in a run), explained by a LOAD_UP item', () => {
    const head = basePlan();
    const exposures = [makeExposure({ id: 'w-1122', slot: 'A0', trackId: BENCH, at: '2026-11-22T17:00:00Z', sets: at(80, 12, 12, 12) })];
    const candidate = runRecalc({ plan: head, exposures, runAt: '2026-11-24T09:00:00Z' });
    assert.equal(track(candidate, BENCH).rx.load, 8250);
    assert.equal(track(candidate, BENCH).rx.target, 8);
    assert.ok(kinds(candidate).includes('LOAD_UP'));
    assert.equal(candidate.kind, 'prescription');
    noSilentChange(head, candidate);
  });
});

describe('pain: T14, T15 and the PAIN proposal (E11, [PRO 2.12], [PRO 2.14])', () => {
  const pain = (status, quality, exercises = []) => ({ pain: [{ region: 'shoulder', status, quality, exercises }] });

  test('new mild shoulder pain: bench (shoulder stress 2) goes to PAIN_HOLD under a pain reduction; KEEP_REDUCED recommended', () => {
    const head = basePlan();
    const candidate = runRecalc({ plan: head, exposures: [], runAt: '2026-11-24T09:00:00Z', checkin: pain('new', 'mild') });
    assert.equal(track(candidate, BENCH).state, 'PAIN_HOLD');
    assert.equal(track(candidate, BENCH).rx.load, 8000, 'the base load is never changed by the overlay');
    assert.notEqual(track(candidate, SQUAT).state, 'PAIN_HOLD', 'squat stresses the shoulder at 1 only');
    const overlays = Object.values(candidate.plan.prescription.overlays).filter((o) => o.kind === 'PAIN_REDUCTION');
    assert.equal(overlays.length, 1);
    assert.deepEqual(overlays[0].effects, { setsBp: 10000, loadBp: 8000, rirAdd: 2 });
    assert.equal(overlays[0].expires, null);
    assert.ok(overlays[0].scope.tracks.includes(BENCH));
    assert.ok(!overlays[0].scope.tracks.includes(SQUAT));
    const proposals = candidate.proposals.filter((p) => p.kind === 'PAIN');
    assert.equal(proposals.length, 1);
    assert.equal(proposals[0].scope.trackId, BENCH);
    assert.equal(proposals[0].recommended, 'KEEP_REDUCED');
    assert.deepEqual(proposals[0].options.map((o) => o.id).sort(), ['DROP', 'KEEP_REDUCED', 'SWAP']);
    assert.notEqual(candidate.kind, 'none', 'a pain report after "nothing new" is a normal run');
    noSilentChange(head, candidate);
  });

  test('sharp pain recommends SWAP', () => {
    const candidate = runRecalc({ plan: basePlan(), exposures: [], runAt: '2026-11-24T09:00:00Z', checkin: pain('new', 'sharp') });
    assert.equal(candidate.proposals.find((p) => p.kind === 'PAIN').recommended, 'SWAP');
  });

  test('an exercise the user names is covered even at low stress (squat, shoulder stress 1)', () => {
    const candidate = runRecalc({
      plan: basePlan(), exposures: [], runAt: '2026-11-24T09:00:00Z', checkin: pain('new', 'mild', ['D04AC939']),
    });
    assert.equal(track(candidate, SQUAT).state, 'PAIN_HOLD');
    assert.equal(track(candidate, BENCH).state, 'PAIN_HOLD');
  });

  test('"same" keeps the hold: nothing about it changes', () => {
    const head = basePlan({ benchSpec: { state: 'PAIN_HOLD' }, overlays: { 'ov-0004': painOverlay([BENCH]) } });
    const candidate = runRecalc({ plan: head, exposures: [], runAt: '2026-11-24T09:00:00Z', checkin: pain('same', 'mild') });
    assert.equal(track(candidate, BENCH).state, 'PAIN_HOLD');
    assert.deepEqual(candidate.plan.prescription.overlays, head.prescription.overlays);
    assert.equal(track(candidate, BENCH).rx.load, 8000);
  });

  // [PRO 2.22] "a check-in that changes nothing is 'nothing new'", [PRO 2.17] "a run with nothing new commits
  // nothing", E11 "Next run, 'same': ... nothing changes"; [PRO 2.12] every PAIN proposal is shown. The head is the
  // candidate of the run that opened the hold (T14), so its PAIN proposal is stored and the track waits on it.
  test('"same" with nothing else new commits nothing: kind none, the plan (runtime proposals included) unchanged, the PAIN proposal still shown', () => {
    const opened = runRecalc({ plan: basePlan(), exposures: [], runAt: '2026-11-24T09:00:00Z', checkin: pain('new', 'mild') });
    const painId = opened.proposals.find((p) => p.kind === 'PAIN').proposalId;
    const head = commit(opened);
    const same = runRecalc({ plan: head, exposures: [], runAt: '2026-11-26T09:00:00Z', checkin: pain('same', 'mild') });
    assert.equal(same.kind, 'none', 'no version for a check-in that changes nothing');
    assert.deepEqual(same.changelog, []);
    assert.equal(JSON.stringify(same.plan.runtime.proposals), JSON.stringify(head.runtime.proposals), 'runtime.proposals byte-identical');
    assert.deepEqual(same.plan.prescription, head.prescription);
    assert.deepEqual(same.plan.header, head.header, 'no new version header');
    const shown = same.proposals.filter((p) => p.kind === 'PAIN');
    assert.deepEqual(shown.map((p) => p.proposalId), [painId], 'the open PAIN proposal is shown again with its id');
  });

  test('"same" in two runs in a row: neither commits a version', () => {
    const opened = runRecalc({ plan: basePlan(), exposures: [], runAt: '2026-11-24T09:00:00Z', checkin: pain('new', 'mild') });
    const head = commit(opened);
    const first = runRecalc({ plan: head, exposures: [], runAt: '2026-11-26T09:00:00Z', checkin: pain('same', 'mild') });
    const second = runRecalc({ plan: commit(first), exposures: [], runAt: '2026-11-28T09:00:00Z', checkin: pain('same', 'mild') });
    assert.deepEqual([first.kind, second.kind], ['none', 'none']);
    assert.equal(JSON.stringify(second.plan), JSON.stringify(head), 'the plan after two "same" runs is the plan the hold opened');
  });

  test('"worse" keeps the reduction and recommends SWAP', () => {
    const head = basePlan({ benchSpec: { state: 'PAIN_HOLD' }, overlays: { 'ov-0004': painOverlay([BENCH]) } });
    const candidate = runRecalc({ plan: head, exposures: [], runAt: '2026-11-24T09:00:00Z', checkin: pain('worse', 'increasing') });
    assert.equal(track(candidate, BENCH).state, 'PAIN_HOLD');
    assert.ok(Object.values(candidate.plan.prescription.overlays).some((o) => o.kind === 'PAIN_REDUCTION'));
    const p = candidate.proposals.find((x) => x.kind === 'PAIN' && x.scope.trackId === BENCH);
    assert.ok(p, 'the PAIN proposal is shown');
    assert.equal(p.recommended, 'SWAP');
  });

  for (const status of ['better', 'gone']) {
    test(`"${status}" ends the hold: overlay removed, base 80 -> 62.5 kg (64 floored), ceiling 80, target 8 (E11)`, () => {
      const head = basePlan({ benchSpec: { state: 'PAIN_HOLD' }, overlays: { 'ov-0004': painOverlay([BENCH]) } });
      const candidate = runRecalc({ plan: head, exposures: [], runAt: '2026-11-24T09:00:00Z', checkin: pain(status, 'mild') });
      const bench = track(candidate, BENCH);
      assert.equal(bench.state, 'PROGRESSING');
      assert.equal(bench.rx.load, 6250);
      assert.equal(bench.ceiling, 8000);
      assert.equal(bench.rx.target, 8);
      assert.equal(Object.values(candidate.plan.prescription.overlays).filter((o) => o.kind === 'PAIN_REDUCTION').length, 0);
      noSilentChange(head, candidate);
    });
  }

  test('a pain reduction never expires by itself: 30 days on, with nothing new and no report, it stays (kind none)', () => {
    const overlay = { ...painOverlay([BENCH]), appliedAt: '2026-10-25T09:02:00Z' };
    const head = basePlan({ benchSpec: { state: 'PAIN_HOLD' }, overlays: { 'ov-0004': overlay } });
    const candidate = runRecalc({ plan: head, exposures: [], runAt: '2026-11-24T09:00:00Z' });
    assert.equal(candidate.kind, 'none');
    assert.deepEqual(candidate.plan.prescription.overlays, head.prescription.overlays);
    assert.equal(track(candidate, BENCH).state, 'PAIN_HOLD');
  });

  test('exposures under a pain hold are evidence only: the base load does not rise', () => {
    const head = basePlan({ benchSpec: { state: 'PAIN_HOLD' }, overlays: { 'ov-0004': painOverlay([BENCH]) } });
    const exposures = [makeExposure({ id: 'w-1122', slot: 'A0', trackId: BENCH, at: '2026-11-22T17:00:00Z', sets: at(62.5, 12, 12, 12) })];
    const candidate = runRecalc({ plan: head, exposures, runAt: '2026-11-24T09:00:00Z', checkin: pain('same', 'mild') });
    assert.equal(track(candidate, BENCH).rx.load, 8000);
    assert.equal(track(candidate, BENCH).state, 'PAIN_HOLD');
  });
});

// Stage 6 finding P3-06: a new injury reported with pain in the same region is one complaint, so the re-fit's added
// reserve ([PRO 2.22] step 4: effort.injuryExtraRir, +1 RIR at shoulder stress 2) and the pain reduction ({10000, 8000,
// 2}) do not both cut the load. Bench 80 kg x 8-12, target 10, effort 1-2: the re-fit alone would give 2-3 and
// floor(8000 x (30 + 10 + 1) / (30 + 10 + 2)) = 7809 -> 77.5 kg, and the reduction on that 62 -> 60 kg (-25 %). With the
// rule the base keeps 80 kg with the reserve's effort 2-3 (C2 requires it on the base), the reduction renders
// 64 -> 62.5 kg, and the cut is owed: "better" builds back from 62.5 kg toward the ceiling 77.5 kg, the load the
// reserve calls for, and "keep reduced" keeps 62.5 kg.
describe('a new injury and pain in the same region cut the load once (Stage 6 P3-06)', () => {
  const SHOULDER = {
    region: 'shoulder', severity: 'moderate', aggravatingTags: [], restrictionTags: [], adviceUnmapped: false,
    description: 'synthetic test injury', professionalAdvice: null,
  };
  const pain = (status) => ({ pain: [{ region: 'shoulder', status, quality: 'mild', exercises: [] }] });
  const rendered = (candidate) => api('renderTrack')(track(candidate, BENCH), Object.values(candidate.plan.prescription.overlays), R);
  const reported = () => runRecalc({ plan: basePlan(), exposures: [], runAt: '2026-11-24T09:00:00Z', profileChanges: { injuries: [SHOULDER] }, checkin: pain('new') });

  test('the report: base 80 kg at 2-3 RIR, rendered 62.5 kg (80 % of 80 kg, floored), no REFIT load drop; the candidate passes', () => {
    const head = basePlan();
    const candidate = reported();
    const bench = track(candidate, BENCH);
    assert.equal(bench.state, 'PAIN_HOLD');
    assert.equal(bench.rx.load, 8000, 'the re-fit leaves the load to the pain reduction');
    assert.deepEqual(bench.rx.effort, { rirMin: 2, rirMax: 3 }, 'the injury reserve is on the base');
    assert.equal(rendered(candidate).load, 6250, 'one cut: 80 % of the pre-report load');
    assert.equal(track(candidate, SQUAT).rx.load, 10000, 'the squat (shoulder stress 1) carries no reserve');
    noSilentChange(head, candidate);
    assert.equal(commit(candidate).validation.passed, true, 'C2 holds: the base carries the reserve');
  });

  // Stage 6 finding P3-06 (the effort): the reduction's +2 RIR stands in for the re-fit's +1 as its load does for the
  // re-fit's cut, so the hold renders the pre-report 1-2 plus 2, 3-4 (pain.reduction alone), not 2-3 plus 2 (4-4 at the
  // cap); the base keeps 2-3 for C2.
  test('the report: the hold renders 3-4 RIR, the pre-report effort plus the reduction\'s 2, not the re-fit\'s 2-3 plus 2', () => {
    const candidate = reported();
    assert.deepEqual(track(candidate, BENCH).rx.effort, { rirMin: 2, rirMax: 3 }, 'the base carries the injury reserve');
    assert.deepEqual(rendered(candidate).effort, { rirMin: 3, rirMax: 4 });
    assert.equal(commit(candidate).validation.passed, true);
  });

  test('a reduction with no owed reserve renders its full +2 on the base (an injury from an earlier run: 2-3 + 2, capped 4-4)', () => {
    const head = commit(runRecalc({ plan: basePlan(), exposures: [], runAt: '2026-11-22T09:00:00Z', profileChanges: { injuries: [SHOULDER] } }));
    const candidate = runRecalc({ plan: head, exposures: [], runAt: '2026-11-24T09:00:00Z', checkin: pain('new') });
    assert.deepEqual(track(candidate, BENCH).rx.effort, { rirMin: 2, rirMax: 3 });
    assert.deepEqual(rendered(candidate).effort, { rirMin: 4, rirMax: 4 }, 'the reserve the lifter already trains with plus the reduction');
  });

  test('"better" next run: base 62.5 kg, ceiling 77.5 kg (the load the reserve calls for), effort 2-3, target 8', () => {
    const head = commit(reported());
    const candidate = runRecalc({ plan: head, exposures: [], runAt: '2026-11-28T09:00:00Z', checkin: pain('better') });
    const bench = track(candidate, BENCH);
    assert.equal(bench.state, 'PROGRESSING');
    assert.deepEqual([bench.rx.load, bench.ceiling, bench.rx.target], [6250, 7750, 8]);
    assert.deepEqual(bench.rx.effort, { rirMin: 2, rirMax: 3 });
    assert.ok(!bench.counters.loadDowns.some((e) => e?.kind === 'RESERVE_OWED'), 'the owed cut is spent');
    noSilentChange(head, candidate);
  });

  test('"keep reduced": base 62.5 kg, no ceiling, the owed cut spent', () => {
    const opened = reported();
    const painId = opened.proposals.find((p) => p.kind === 'PAIN').proposalId;
    const candidate = runRecalc({
      plan: commit(opened), exposures: [], runAt: '2026-11-28T09:00:00Z', checkin: pain('same'), decisions: { [painId]: { action: 'accept', option: 'KEEP_REDUCED' } },
    });
    const bench = track(candidate, BENCH);
    assert.deepEqual([bench.rx.load, bench.ceiling], [6250, null]);
    assert.ok(!bench.counters.loadDowns.some((e) => e?.kind === 'RESERVE_OWED'));
  });

  // Stage 6 finding p7 N5: "keep reduced" taken in the run that reports the injury and the pain. The re-fit's +1 RIR
  // is settled as if it came before the keep: the reduction rendered 62.5 kg, below the reserve's 77.5 kg, so the cut
  // was owed to it and the keep spends it. Base 62.5 kg (never 62.5 x 41/42 = 61.0 -> 60 kg), effort 2-3 (the re-fit's,
  // which C2 requires), no mark left, and the option quoted 62.5 kg, the load applied.
  test('"keep reduced" in the run that reports the injury and the pain: base 62.5 kg at 2-3, no mark, the option\'s own load (p7 N5)', () => {
    const input = { plan: basePlan(), exposures: [], runAt: '2026-11-24T09:00:00Z', profileChanges: { injuries: [SHOULDER] }, checkin: pain('new') };
    const offered = runRecalc(input).proposals.find((p) => p.kind === 'PAIN' && p.scope.trackId === BENCH);
    const keep = offered.options.find((o) => o.id === 'KEEP_REDUCED');
    assert.equal(keep.effect.load, 6250, 'the option quotes the pain-reduced load');
    const candidate = runRecalc({ ...input, plan: basePlan(), decisions: { [offered.proposalId]: { action: 'accept', option: 'KEEP_REDUCED' } } });
    const bench = track(candidate, BENCH);
    assert.equal(bench.state, 'PROGRESSING');
    assert.deepEqual([bench.rx.load, bench.ceiling], [6250, null], 'one cut: the kept load is the option\'s');
    assert.equal(bench.rx.load, keep.effect.load);
    assert.deepEqual(bench.rx.effort, { rirMin: 2, rirMax: 3 }, 'the re-fit\'s effort');
    assert.ok(!bench.counters.loadDowns.some((e) => e?.kind === 'RESERVE_OWED'), 'nothing owed after the keep');
    assert.ok(!candidate.changelog.some((c) => c.kind === 'REFIT' && c.scope?.trackId === BENCH && c.to?.load !== c.from?.load), 'no REFIT load drop on top of the keep');
    noSilentChange(basePlan(), candidate);
    assert.equal(commit(candidate).validation.passed, true);
  });

  test('the injury taken off again while the reduction holds: nothing is owed, so "better" builds back toward 80 kg', () => {
    const cleared = runRecalc({ plan: commit(reported()), exposures: [], runAt: '2026-11-26T09:00:00Z', profileChanges: { injuries: [] }, checkin: pain('same') });
    const held = track(cleared, BENCH);
    assert.deepEqual([held.rx.load, held.rx.effort], [8000, { rirMin: 1, rirMax: 2 }]);
    assert.ok(!held.counters.loadDowns.some((e) => e?.kind === 'RESERVE_OWED'));
    const better = runRecalc({ plan: commit(cleared), exposures: [], runAt: '2026-11-28T09:00:00Z', checkin: pain('better') });
    assert.deepEqual([track(better, BENCH).rx.load, track(better, BENCH).ceiling], [6250, 8000]);
  });

  test('an injury reported in an earlier run is the plan the lifter follows: pain later reduces the reserve\'s load (77.5 -> 62 -> 60 kg)', () => {
    const injured = commit(runRecalc({ plan: basePlan(), exposures: [], runAt: '2026-11-24T09:00:00Z', profileChanges: { injuries: [SHOULDER] } }));
    assert.equal(track({ plan: injured }, BENCH).rx.load, 7750, 'the re-fit cut, with no pain reduction covering bench');
    const candidate = runRecalc({ plan: injured, exposures: [], runAt: '2026-11-28T09:00:00Z', checkin: pain('new') });
    assert.equal(track(candidate, BENCH).rx.load, 7750);
    assert.equal(rendered(candidate).load, 6000);
  });
});

// Stage 6 finding P3-04 through recalculate: bench (shoulder stress 2, the toy rangeAlternatives [[8, 12], [5, 8]])
// stalls at 80 kg (80 x 10, 9, 8 three times over 14 days against a block best of 30 reps), one stalled track of three
// (the squat and a dumbbell row, shoulder stress 1, are not), so no plan-level easy week holds the stall back. Uninjured,
// its stall offers the lower range 5-8; with a moderate shoulder injury reported in the same run (the re-fit writes the
// slot's caution and reserve only after the decisions, so the run's profile decides), no range change is offered, since
// 5-8 would re-anchor to a heavier relative load on the exercise the reserve protects.
describe('a stall under a newly reported injury offers no lower range (Stage 6 P3-04)', () => {
  const SHOULDER = {
    region: 'shoulder', severity: 'moderate', aggravatingTags: [], restrictionTags: [], adviceUnmapped: false,
    description: 'synthetic test injury', professionalAdvice: null,
  };
  const last = '2026-11-20T17:00:00Z';
  const head = () => makePlan({
    tracks: [
      makeTrack({ templateId: '79D0BB3A', entryId: 'bench_press_barbell', grid: GRID.BAR, range: [8, 12], load: 8000, target: 10, slots: ['A0', 'B0', 'C0'], lastExposureAt: last, blockBest: { load: 8000, sum: 30 } }),
      makeTrack({ templateId: 'D04AC939', entryId: 'squat_barbell', grid: GRID.BAR, range: [6, 10], load: 10000, target: 7, slots: ['A1', 'B1', 'C1'], lastExposureAt: last }),
      makeTrack({ templateId: 'F1E57334', entryId: 'dumbbell_row', grid: GRID.DB, range: [8, 12], load: 2400, target: 10, slots: ['A2', 'B2', 'C2'], role: 'accessory', lastExposureAt: last }),
    ],
    sessions: ['A', 'B', 'C'].map((k) => makeSession(k, [
      makeSlot({ key: `${k}0`, entryId: 'bench_press_barbell', templateId: '79D0BB3A' }),
      makeSlot({ key: `${k}1`, entryId: 'squat_barbell', templateId: 'D04AC939' }),
      makeSlot({ key: `${k}2`, entryId: 'dumbbell_row', templateId: 'F1E57334' }),
    ])),
    planState: { lastEasyWeekEnd: '2026-11-01T09:00:00Z' }, runtime: { activeFrom: '2026-06-01T10:00:00Z' },
  });
  const streak = ['2026-11-22', '2026-11-29', '2026-12-06'].map((d, i) => makeExposure({ id: `s-${i + 1}`, slot: 'A0', trackId: BENCH, at: `${d}T17:00:00Z`, sets: at(80, 10, 9, 8) }));
  const stallOf = (profileChanges) => runRecalc({ plan: head(), exposures: streak, runAt: '2026-12-07T09:00:00Z', profileChanges })
    .proposals.find((p) => p.kind === 'STALL' && p.scope.trackId === BENCH);
  const rangeOption = (p) => p.options.find((o) => o.id === 'CHANGE_REP_RANGE') ?? null;

  test('uninjured: CHANGE_REP_RANGE to 5-8', () => {
    const p = stallOf({});
    assert.ok(p, 'the stall is shown');
    assert.deepEqual(rangeOption(p)?.effect?.repRange, [5, 8]);
  });

  test('a moderate shoulder injury reported in the run: no CHANGE_REP_RANGE', () => {
    const p = stallOf({ injuries: [SHOULDER] });
    assert.ok(p, 'the stall is shown');
    assert.equal(rangeOption(p), null);
    assert.notEqual(p.recommended, 'CHANGE_REP_RANGE');
  });
});

// Two pain reductions on one track (S4-14-R10; T14 "any active" track, T15, [PRO 2.14] "Several overlays compose" and
// "'Better' or 'gone' for the region ends it"). A region's report ends that region's reduction only: while another
// pain reduction covers the track it stays in PAIN_HOLD (the 2.3 invariant: "a PAIN_REDUCTION overlay covers it; rx.load
// never rises") with its base untouched, and the build-back of E11 (base := floor(80 x 0.8) = 64 -> 62.5 kg, ceiling
// 80 kg, target lo 8) starts when the last of them ends. Bench (shoulder stress 2, elbow stress 1) at 80 kg; the elbow
// report names it.
describe('two pain reductions on one track: "better" for one region keeps the base and the hold (S4-14-R10)', () => {
  const regionOverlay = (id, region, appliedIn) => ({
    id, kind: 'PAIN_REDUCTION', scope: { tracks: [BENCH] }, effects: { setsBp: 10000, loadBp: 8000, rirAdd: 2 }, expires: null,
    progress: { sessions: 0 }, appliedIn, appliedAt: '2026-11-17T09:02:00Z', reason: { code: 'PAIN_REPORTED', params: { checkinVersion: appliedIn, region } },
  });
  const report = (...list) => ({ pain: list.map(([region, status]) => ({ region, status, quality: 'mild', exercises: region === 'elbow' ? ['79D0BB3A'] : [] })) });
  const covering = (candidate) => Object.values(candidate.plan.prescription.overlays).filter((o) => o.kind === 'PAIN_REDUCTION' && o.scope.tracks.includes(BENCH));
  const rendered = (candidate) => api('renderTrack')(track(candidate, BENCH), Object.values(candidate.plan.prescription.overlays), R).load;
  const twoHolds = () => basePlan({
    benchSpec: { state: 'PAIN_HOLD' }, overlays: { 'ov-0004': regionOverlay('ov-0004', 'shoulder', 6), 'ov-0005': regionOverlay('ov-0005', 'elbow', 7) },
  });

  test('shoulder "better", elbow "same": the shoulder\'s reduction ends; bench stays in PAIN_HOLD at its 80 kg base, no ceiling, still rendered 62.5 kg', () => {
    const head = twoHolds();
    const candidate = runRecalc({ plan: head, exposures: [], runAt: '2026-11-24T09:00:00Z', checkin: report(['shoulder', 'better'], ['elbow', 'same']) });
    assert.deepEqual(Object.keys(candidate.plan.prescription.overlays), ['ov-0005'], 'the elbow\'s reduction stays');
    const bench = track(candidate, BENCH);
    assert.equal(bench.state, 'PAIN_HOLD');
    assert.equal(bench.rx.load, 8000);
    assert.equal(bench.ceiling, null);
    assert.equal(bench.rx.target, 10);
    assert.equal(rendered(candidate), 6250, 'floor(80 x 0.8) = 64 -> 62.5 kg, as under both reductions');
    noSilentChange(head, candidate);
  });

  test('the elbow "better" in the next run ends the last reduction: E11\'s build-back, base 62.5 kg, ceiling 80 kg, target 8', () => {
    const first = runRecalc({ plan: twoHolds(), exposures: [], runAt: '2026-11-24T09:00:00Z', checkin: report(['shoulder', 'better'], ['elbow', 'same']) });
    const candidate = runRecalc({ plan: commit(first), exposures: [], runAt: '2026-11-26T09:00:00Z', checkin: report(['elbow', 'better']) });
    assert.deepEqual(covering(candidate), []);
    const bench = track(candidate, BENCH);
    assert.equal(bench.state, 'PROGRESSING');
    assert.equal(bench.rx.load, 6250);
    assert.equal(bench.ceiling, 8000);
    assert.equal(bench.rx.target, 8);
  });

  test('a new elbow pain that names bench while the shoulder\'s reduction holds it adds the elbow\'s own reduction (T14), so the shoulder\'s "better" later keeps the hold', () => {
    const opened = runRecalc({ plan: basePlan(), exposures: [], runAt: '2026-11-22T09:00:00Z', checkin: report(['shoulder', 'new']) });
    assert.equal(covering(opened).length, 1, 'the shoulder\'s reduction covers bench');
    const second = runRecalc({ plan: commit(opened), exposures: [], runAt: '2026-11-23T09:00:00Z', checkin: report(['shoulder', 'same'], ['elbow', 'new']) });
    assert.equal(covering(second).length, 2, 'a PAIN_REDUCTION for each reported region covers bench');
    assert.equal(track(second, BENCH).state, 'PAIN_HOLD');
    const third = runRecalc({ plan: commit(second), exposures: [], runAt: '2026-11-24T09:00:00Z', checkin: report(['shoulder', 'better'], ['elbow', 'same']) });
    const bench = track(third, BENCH);
    assert.equal(bench.state, 'PAIN_HOLD', 'the elbow\'s pain still holds bench');
    assert.equal(bench.rx.load, 8000);
    assert.equal(bench.ceiling, null);
  });
});

describe('easy weeks: progress, expiry and automatic reversal (E10, edge cases 48 to 50)', () => {
  test('expired by time with no workouts: the run reverses it (OVERLAY_REVERSED, auto), lastEasyWeekEnd = runAt', () => {
    const head = basePlan({ overlays: { 'ov-0003': easyWeek('2026-11-10T09:00:00Z') }, planState: { state: 'EASY_WEEK' } });
    const candidate = runRecalc({ plan: head, exposures: [], runAt: '2026-11-24T09:00:00Z' });
    const reversed = candidate.changelog.filter((c) => c.kind === 'OVERLAY_REVERSED');
    assert.equal(reversed.length, 1);
    assert.equal(reversed[0].auto, true);
    assert.deepEqual(candidate.plan.prescription.overlays, {});
    const state = candidate.plan.prescription.planState;
    assert.equal(state.state, 'ACTIVE');
    sameInstant(state.lastEasyWeekEnd, '2026-11-24T09:00:00Z');
    assert.ok(state.overlayHistory.some((o) => o.kind === 'EASY_WEEK'), 'the overlay moves to overlayHistory');
    assert.notEqual(candidate.kind, 'none', 'an expired easy week is a due temporary state, not "nothing new"');
    noSilentChange(head, candidate);
  });

  test('reversal starts a new block for every covered track: blockBest and noProgress cleared', () => {
    const head = basePlan({
      overlays: { 'ov-0003': easyWeek('2026-11-10T09:00:00Z') }, planState: { state: 'EASY_WEEK' },
      benchSpec: { blockBest: { load: 8000, sum: 30 }, counters: { noProgress: 2, noProgressSince: 'w-1' } },
    });
    const candidate = runRecalc({ plan: head, exposures: [], runAt: '2026-11-24T09:00:00Z' });
    assert.equal(track(candidate, BENCH).blockBest, null);
    assert.equal(track(candidate, BENCH).counters.noProgress, 0);
  });

  test('a run in the middle of an easy week (one session of three, day 4): a state version, overlay kept, base unchanged', () => {
    const head = basePlan({ overlays: { 'ov-0003': easyWeek('2026-11-20T09:00:00Z') }, planState: { state: 'EASY_WEEK' } });
    const exposures = [makeExposure({ id: 'w-1122', slot: 'A0', trackId: BENCH, at: '2026-11-22T17:00:00Z', sets: at(72.5, 12, 12) })];
    const candidate = runRecalc({ plan: head, exposures, runAt: '2026-11-24T09:00:00Z' });
    assert.equal(candidate.kind, 'state');
    const overlay = candidate.plan.prescription.overlays['ov-0003'];
    assert.ok(overlay, 'the easy week is still active');
    assert.equal(overlay.progress.sessions, 1);
    assert.equal(track(candidate, BENCH).rx.load, 8000, 'sessions under an easy week are evidence only');
    assert.ok(!kinds(candidate).includes('OVERLAY_REVERSED'));
  });

  test('the third plan session under it expires the easy week by sessions: reversed in that run', () => {
    const head = basePlan({ overlays: { 'ov-0003': easyWeek('2026-11-20T09:00:00Z', 2) }, planState: { state: 'EASY_WEEK' } });
    const exposures = [makeExposure({ id: 'w-1123', slot: 'C0', trackId: BENCH, at: '2026-11-23T17:00:00Z', sets: at(72.5, 12, 12) })];
    const candidate = runRecalc({ plan: head, exposures, runAt: '2026-11-24T09:00:00Z' });
    assert.ok(kinds(candidate).includes('OVERLAY_REVERSED'));
    assert.deepEqual(candidate.plan.prescription.overlays, {});
  });

  test('END_EASY_WEEK ends an active easy week early (not automatic)', () => {
    const head = basePlan({ overlays: { 'ov-0003': easyWeek('2026-11-22T09:00:00Z') }, planState: { state: 'EASY_WEEK' } });
    const candidate = runRecalc({ plan: head, exposures: [], runAt: '2026-11-24T09:00:00Z', requests: [{ kind: 'END_EASY_WEEK' }] });
    const reversed = candidate.changelog.filter((c) => c.kind === 'OVERLAY_REVERSED');
    assert.equal(reversed.length, 1);
    assert.equal(reversed[0].auto, false);
    assert.deepEqual(candidate.plan.prescription.overlays, {});
    noSilentChange(head, candidate);
  });

  test('a pain hold survives the easy week reversal', () => {
    const head = basePlan({
      overlays: { 'ov-0003': easyWeek('2026-11-10T09:00:00Z'), 'ov-0004': painOverlay([BENCH]) },
      planState: { state: 'EASY_WEEK' }, benchSpec: { state: 'PAIN_HOLD' },
    });
    const candidate = runRecalc({
      plan: head, exposures: [], runAt: '2026-11-24T09:00:00Z',
      checkin: { pain: [{ region: 'shoulder', status: 'same', quality: 'mild', exercises: [] }] },
    });
    assert.ok(candidate.plan.prescription.overlays['ov-0004'], 'the pain reduction stays');
    assert.equal(candidate.plan.prescription.overlays['ov-0003'], undefined, 'the easy week is reversed');
    assert.equal(track(candidate, BENCH).state, 'PAIN_HOLD');
  });
});

describe('a check-in profile change: the re-fit ([PRO 2.22] steps 1 and 4, edge case 64)', () => {
  const KNEE = {
    region: 'knee', severity: 'moderate', aggravatingTags: [], restrictionTags: [], adviceUnmapped: false,
    description: 'synthetic test injury', professionalAdvice: null,
  };

  test('a moderate knee injury on a kept squat (knee stress 2): caution, one more RIR, load floor(100 x 38 / 39) -> 95 kg; bench untouched', () => {
    const head = basePlan();
    const candidate = runRecalc({ plan: head, exposures: [], runAt: '2026-11-24T09:00:00Z', profileChanges: { injuries: [KNEE] } });
    const squat = track(candidate, SQUAT);
    assert.equal(squat.state, 'PROGRESSING', 'the squat passes the pool at stress 2 under a moderate injury and stays');
    assert.equal(squat.rx.effort.rirMin, 2);
    // Target 7, rirOld 1, k 1: floor(10000 x (30 + 7 + 1) / (30 + 7 + 1 + 1)) = 9743, on the bar grid in the easier direction.
    assert.equal(squat.rx.load, 9500);
    for (const session of candidate.plan.prescription.sessions) {
      const slot = session.slots.find((s) => s.trackId === SQUAT);
      assert.ok(slot.cautionIds.includes('knees_follow_toes'), `${slot.key} carries the knee caution`);
      assert.equal(slot.extraRir, 1, `${slot.key} extraRir`);
    }
    assert.equal(track(candidate, BENCH).rx.load, 8000);
    assert.deepEqual(track(candidate, BENCH).rx.effort, { rirMin: 1, rirMax: 2 });
    const refits = candidate.changelog.filter((c) => c.kind === 'REFIT');
    assert.ok(refits.some((c) => c.scope?.trackId === SQUAT && c.auto === true && c.reason.code === 'PROFILE_CHANGE'));
    assert.ok(!refits.some((c) => c.scope?.trackId === BENCH), 'nothing to re-fit on bench');
    assert.ok(kinds(candidate).includes('PROFILE_UPDATE'));
    assert.deepEqual(candidate.plan.profile.injuries, [KNEE]);
    noSilentChange(head, candidate);
  });

  test('with no profile change and unchanged inputs the re-fit is skipped: no REFIT item ([PRO 7] property 11)', () => {
    const exposures = [makeExposure({ id: 'w-1122', slot: 'A0', trackId: BENCH, at: '2026-11-22T17:00:00Z', sets: at(80, 11, 10, 10) })];
    const candidate = runRecalc({ plan: basePlan(), exposures, runAt: '2026-11-24T09:00:00Z' });
    for (const kind of ['REFIT', 'SAFETY_SWAP', 'PROFILE_UPDATE']) assert.ok(!kinds(candidate).includes(kind), kind);
    assert.equal(candidate.proposals.filter((p) => p.kind === 'SAFETY_SWAP' || p.kind === 'PROFILE_RESTRUCTURE').length, 0);
  });
});

// D-096 (2), the owner's answer to D-065 ([PRO 2.14], E11): "better" ends the hold with the base at the reduced load
// (80 x 0.8 = 64 -> 62.5 kg) under the 80 kg pre-hold ceiling, marked as a pain build-back's; each pain-free
// top-of-range exposure then closes half the remaining gap (62.5 -> 71.25, rounded down to 70; then 75), where the
// one-step rule before D-096 gave 65 and 67.5. A ceiling a re-entry set or keeps takes one step at a time.
describe('after a pain hold the build-back closes half the remaining gap per step up (D-096 (2), [PRO 2.14])', () => {
  const better = { pain: [{ region: 'shoulder', status: 'better', quality: 'mild', exercises: [] }] };
  const benchAt = (id, date, kg) => makeExposure({ id, slot: 'A0', trackId: BENCH, at: `${date}T17:00:00Z`, sets: at(kg, 12, 12, 12) });
  const painMarks = (t) => t.counters.loadDowns.filter((e) => e.kind === 'PAIN_BUILD_BACK');
  const ended = () => runRecalc({
    plan: basePlan({ benchSpec: { state: 'PAIN_HOLD' }, overlays: { 'ov-0004': painOverlay([BENCH]) } }), exposures: [], runAt: '2026-11-24T09:00:00Z', checkin: better,
  });

  test('"better" marks the 80 kg ceiling it sets as a pain build-back\'s', () => {
    const bench = track(ended(), BENCH);
    assert.equal(bench.ceiling, 8000);
    assert.deepEqual(painMarks(bench).map((m) => m.load), [8000]);
  });

  test('the next top-of-range sessions step 62.5 -> 70 -> 75 kg (half the gap each), each a LOAD_UP the changelog explains', () => {
    const first = ended();
    const second = runRecalc({ plan: commit(first), exposures: [benchAt('w-1126', '2026-11-26', 62.5)], runAt: '2026-11-27T09:00:00Z' });
    assert.equal(track(second, BENCH).rx.load, 7000);
    assert.equal(track(second, BENCH).ceiling, 8000);
    assert.ok(kinds(second).includes('LOAD_UP'));
    noSilentChange(commit(first), second);
    const third = runRecalc({ plan: commit(second), exposures: [benchAt('w-1129', '2026-11-29', 70)], runAt: '2026-11-30T09:00:00Z' });
    assert.equal(track(third, BENCH).rx.load, 7500);
  });

  test('a re-entry after a break drops the mark, so the build-back after the gap takes one step at a time', () => {
    const first = ended();
    const back = runRecalc({ plan: commit(first), exposures: [benchAt('w-0201', '2027-02-01', 60)], runAt: '2027-02-02T09:00:00Z' });
    const bench = track(back, BENCH);
    assert.ok(kinds(back).includes('REENTRY'), 'the 69-day break discounts the load');
    assert.equal(bench.ceiling, 8000, 'the higher pre-hold ceiling stays');
    assert.deepEqual(painMarks(bench), []);
    assert.equal(bench.rx.load, 6250, 'one grid step up from the 60 kg session, not half the 20 kg gap (70 kg)');
  });

  test('"better" under a higher re-entry ceiling keeps that ceiling with the re-entry rule (no mark): one step, 62.5 -> 65', () => {
    const head = basePlan({ benchSpec: { state: 'PAIN_HOLD', ceiling: 9000, reentryAt: '2026-11-10T09:00:00Z' }, overlays: { 'ov-0004': painOverlay([BENCH]) } });
    const first = runRecalc({ plan: head, exposures: [], runAt: '2026-11-24T09:00:00Z', checkin: better });
    assert.equal(track(first, BENCH).ceiling, 9000);
    assert.deepEqual(painMarks(track(first, BENCH)), []);
    const second = runRecalc({ plan: commit(first), exposures: [benchAt('w-1126', '2026-11-26', 62.5)], runAt: '2026-11-27T09:00:00Z' });
    assert.equal(track(second, BENCH).rx.load, 6500);
  });
});

describe('a pain build-back ceiling ages from when it was set, not from an old reentryAt ([PRO 2.15], S4-14-R16)', () => {
  // [PRO 2.15]: a ceiling older than reentry.ceilingMaxDays (28) is cleared at the track's next decision, and a
  // re-entry ceiling's age counts from reentryAt; the build-back ceiling that "better" sets (2.14) is new in this run.
  test('"better" on a track re-entered 60 days ago, with an exposure under the hold in the same run: the 80 kg ceiling set today stays', () => {
    const pain = { pain: [{ region: 'shoulder', status: 'better', quality: 'mild', exercises: [] }] };
    const head = basePlan({ benchSpec: { state: 'PAIN_HOLD', reentryAt: '2026-09-25T09:00:00Z' }, overlays: { 'ov-0004': painOverlay([BENCH]) } });
    const underHold = makeExposure({ id: 'w-1122', slot: 'A0', trackId: BENCH, at: '2026-11-22T17:00:00Z', sets: at(62.5, 10, 10, 10) });
    const candidate = runRecalc({ plan: head, exposures: [underHold], runAt: '2026-11-24T09:00:00Z', checkin: pain });
    const bench = track(candidate, BENCH);
    assert.equal(bench.ceiling, 8000);
    assert.equal(bench.rx.load, 6250, 'E11: the base becomes the reduced load; the exposure under the hold is evidence only');
    assert.ok(!candidate.changelog.some((c) => c.kind === 'CEILING_CLEARED' && c.scope?.trackId === BENCH), 'no CEILING_CLEARED in the run that set it');
  });
});

describe('a clock behind the head: time guards use max(runAt, the head\'s createdAt) ([PRO 2.16] Determinism, edge case 55; S4-14-R18)', () => {
  test('a new pain report at a runAt a day before the head was created dates the version and its overlay at the head\'s createdAt', () => {
    const head = basePlan();
    assert.equal(head.runtime.sync.lastRunAt, null, 'no last run to fall back on');
    const candidate = runRecalc({
      plan: head, exposures: [], runAt: '2026-11-16T09:00:00Z', checkin: { pain: [{ region: 'shoulder', status: 'new', quality: 'mild', exercises: [] }] },
    });
    const overlay = Object.values(candidate.plan.prescription.overlays).find((o) => o.kind === 'PAIN_REDUCTION');
    assert.ok(overlay, 'the pain reduction is applied');
    sameInstant(overlay.appliedAt, head.header.createdAt);
    sameInstant(candidate.plan.header.createdAt, head.header.createdAt);
  });
});

describe('a session left pending a write makes a run that is not "nothing new" (DESIGN.md 4.15; [PRO 2.16]; [SYN 2.7, 2.8])', () => {
  test('pendingWrites [A] and nothing else new: a state candidate with the prescription unchanged', () => {
    const head = basePlan();
    head.runtime.sync.pendingWrites = ['A'];
    const candidate = runRecalc({ plan: head, exposures: [], runAt: '2026-11-24T09:00:00Z' });
    assert.equal(candidate.kind, 'state');
    assert.deepEqual(candidate.plan.prescription, head.prescription);
  });
});

describe('dueState (DESIGN.md 4.15): an easy week expired at runAt ([PRO 2.14] expiry, 2.16 "Nothing new")', () => {
  const dueState = (plan, runAt) => api('dueState')(deepFreeze(clone(plan)), { runAt });
  const withEasyWeek = (appliedAt, progress = 0) => basePlan({ overlays: { 'ov-0003': easyWeek(appliedAt, progress) }, planState: { state: 'EASY_WEEK' } });

  test('applied 2026-11-17 with no session under it: not due 6 days later, due 8 days later (7 days after it was applied)', () => {
    const plan = withEasyWeek('2026-11-17T09:02:00Z');
    assert.equal(dueState(plan, '2026-11-23T09:00:00Z'), false);
    assert.equal(dueState(plan, '2026-11-25T09:00:00Z'), true);
  });

  test('its three plan sessions done (daysPerWeek 3): due the next day', () => {
    assert.equal(dueState(withEasyWeek('2026-11-17T09:02:00Z', 3), '2026-11-18T09:00:00Z'), true);
  });

  test('no easy week, or only a pain reduction (which never expires by itself): not due', () => {
    assert.equal(dueState(basePlan(), '2026-12-24T09:00:00Z'), false);
    const pain = basePlan({ benchSpec: { state: 'PAIN_HOLD' }, overlays: { 'ov-0004': painOverlay([BENCH]) } });
    assert.equal(dueState(pain, '2026-12-24T09:00:00Z'), false);
  });
});

describe('asPrescriptionVersion (DESIGN.md 4.15, 4.19): a state candidate as a prescription version', () => {
  test('a mid-easy-week run gives a state candidate; as a prescription version its kind and header say prescription, its prescription unchanged', () => {
    const head = basePlan({ overlays: { 'ov-0003': easyWeek('2026-11-20T09:00:00Z') }, planState: { state: 'EASY_WEEK' } });
    const exposures = [makeExposure({ id: 'w-1122', slot: 'A0', trackId: BENCH, at: '2026-11-22T17:00:00Z', sets: at(72.5, 12, 12) })];
    const state = runRecalc({ plan: head, exposures, runAt: '2026-11-24T09:00:00Z' });
    assert.equal(state.kind, 'state');
    const out = api('asPrescriptionVersion')(deepFreeze(clone(state)));
    assert.equal(out.kind, 'prescription');
    assert.equal(out.plan.header.kind, 'prescription');
    assert.deepEqual(out.plan.prescription, state.plan.prescription);
  });
});
