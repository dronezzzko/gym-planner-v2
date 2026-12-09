// The week-one note instruction through recalculation (CLI-08; [STR K3], DESIGN.md 4.6 `NoteInstruction`, 4.12, 4.14
// `applyRun`, 4.15, 4.17 `RunFolder.draftLoads`, 10.1 PROGRESS, 8.1 change 18), end to end through the real CLI against
// the local fake of Hevy (seed `user-kg`: a kilogram lifter with history, so the build gives estimated starting loads
// with week-one calibration lines; nothing reaches Hevy, BUILD-RULES 1).
//
// The build is upper/lower 4x (sessions A to D). The profile pins the dumbbell lateral raise to sessions A and C at
// five sets each (`overrides.pin`, `overrides.setsDelta`), so both slots prescribe it the same way and share one
// calibrating track (DESIGN.md 6c): the shared track of step 2 is part of the set-up rather than whatever the fill and
// the pairing (D-092) happen to give each session. The scenario:
// 1. Build and apply. The track under test is a calibrating one (`calibrate` instruction, a load, one implement) whose
//    slots all lie in session B; its build note carries the calibration line, worked out here by hand from the phrase
//    file (`data/notes/en.json` `progress.calibrate`, `change.add`, `change.drop`) and the instruction's values.
// 2. Train session C only, then recalculate: the track is untrained, so the plan keeps its instruction (`weekOne`),
//    the run folder's `draftLoads` lists its slot, and routine B's PUT note still carries the same calibration line.
//    Every track session C trained (one of them shared with session A) has lost its instruction.
// 3. Train session B, then recalculate: the track has had its first exposure, so its instruction is gone from the
//    plan and from `draftLoads`, and routine B's PUT note carries no week-one line; an untrained calibrating track of
//    session A keeps its own.
// `apply` re-validates every recalculation with the recorded `draftLoads` (4.14): a dry run passes and `--confirm`
// verifies.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

import { loadSeed } from '../fake-hevy/server.mjs';
import { applyArgs, expectOk, makeProfile, openBuild, readRepoJson, requestsSince, stageBuild, writesOf } from './build-harness.test.mjs';
import { calibrationLoad, loadEntries, num } from './recalc-harness.test.mjs';

const PHRASES = readRepoJson('data/notes/en.json').phrases;
const ENTRIES = loadEntries();
const fill = (template, values) => template.replace(/\{([a-zA-Z0-9]+)\}/g, (m, name) => {
  assert.ok(name in values, `placeholder {${name}}`);
  return String(values[name]);
});

/** The calibration PROGRESS line of 10.1 for a one-implement kg load step, long and short forms. */
function calibrationLines(instruction) {
  const step = `${num(instruction.step)} kg`;
  const line = (suffix) => `${PHRASES['label.PROGRESS']} ${fill(PHRASES[`progress.calibrate${suffix}`], {
    hi: instruction.upIfRepsAbove,
    lo: instruction.downIfRepsBelow,
    up: fill(PHRASES[`change.add${suffix}`], { step }),
    down: fill(PHRASES[`change.drop${suffix}`], { step }),
  })}`;
  return [line(''), line('.short')];
}

const progressLine = (note) => note.split('\n').find((l) => l.startsWith(`${PHRASES['label.PROGRESS']} `)) ?? null;
const weekOneLine = (note) => note.split('\n').some((l) => /^PROGRESS: week 1\b/.test(l));
const sessionsOf = (plan, trackId) => plan.prescription.sessions.filter((s) => s.status === 'active' && s.slots.some((x) => x.trackId === trackId)).map((s) => s.key);

/** The note of slot `slotKey` in a routine body, by its position in the session (the body lists the slots in order). */
function noteOf(body, plan, sessionKey, slotKey) {
  const session = plan.prescription.sessions.find((s) => s.key === sessionKey);
  const i = session.slots.findIndex((x) => x.key === slotKey);
  assert.ok(i >= 0, `${slotKey} is in session ${sessionKey}`);
  return body.routine.exercises[i].notes;
}

/**
 * Logs session `key` from its routine as Hevy holds it: every set at its routine weight (an empty weight on a loaded
 * type at a grid load near 20, 40 or 60 kg), reps one above the bottom of each range, durations as given.
 */
function logSession(h, plan, key, start) {
  const binding = plan.hevy.bindings[key];
  const routine = h.fake.control.snapshot().routines.find((r) => r.id === binding.routineId);
  assert.ok(routine, `routine of session ${key}`);
  const session = plan.prescription.sessions.find((s) => s.key === key);
  const exercises = routine.exercises.map((e, i) => {
    const track = plan.prescription.tracks[session.slots[i].trackId];
    const fallback = track.grid !== null && track.templateType === 'weight_reps' ? calibrationLoad(track.grid) / 100 : null;
    return {
      exercise_template_id: e.exercise_template_id,
      sets: e.sets.map((s) => ({
        type: s.type,
        weight_kg: s.weight_kg ?? fallback,
        reps: s.rep_range ? s.rep_range.start + 1 : s.reps,
        duration_seconds: s.duration_seconds ?? null,
        distance_meters: s.distance_meters ?? null,
      })),
    };
  });
  const end = new Date(Date.parse(start) + 60 * 60_000).toISOString();
  const now = Date.parse(h.fake.control.clock.now());
  h.fake.control.clock.advance(Date.parse(end) + 5 * 60_000 - now);
  return h.fake.control.logWorkout({ routineId: binding.routineId, startTime: start, endTime: end, exercises });
}

async function recalculate(h, planId) {
  let sync;
  do sync = expectOk(await h.cli(['recalc-sync', '--plan', planId]));
  while (sync.continue === true);
  assert.equal(sync.nothingNew, false, 'the logged workout is new');
  h.state.writeInbox('answers.json', { schema: 'answers/1', planId, runId: sync.runId });
  const preview = expectOk(await h.cli(['recalc-preview', '--plan', planId, '--run', sync.runId, '--answers', 'plans/_inbox/answers.json']));
  assert.deepEqual(preview.questions, [], `no open question: ${JSON.stringify(preview.questions).slice(0, 1500)}`);
  assert.match(preview.token ?? '', /^[0-9a-f]{16}$/, `a token: ${JSON.stringify(preview).slice(0, 1500)}`);
  const folder = h.state.readJson(`plans/${planId}/runs/${sync.runId}/preview.json`);
  const dry = expectOk(await h.cli(applyArgs(planId, sync.runId, preview.token)));
  const requests = h.state.readJson(dry.writePlan).requests;
  const mark = h.fake.requests.length;
  const applied = expectOk(await h.cli(applyArgs(planId, sync.runId, preview.token, '--confirm')));
  assert.equal(applied.verification, 'verified');
  assert.deepEqual(writesOf(requestsSince(h.fake, mark)).map(({ method, path }) => ({ method, path })), requests.map(({ method, path }) => ({ method, path })));
  return { runId: sync.runId, preview, folder, requests, plan: h.state.readJson(`plans/${planId}/plan.json`) };
}

const putFor = (requests, plan, key) => requests.find((r) => r.method === 'PUT' && r.path === `/v1/routines/${plan.hevy.bindings[key].routineId}`) ?? null;
const loadsOf = (folder) => new Map(folder.draftLoads.map((l) => [l.slot, l]));

// The lateral raise in sessions A and C, five sets each: one track that session C trains and session A shares.
const SHARED_LATERAL_RAISE = {
  overrides: {
    pin: [{ session: 'A', entryId: 'dumbbell_lateral_raise' }, { session: 'C', entryId: 'dumbbell_lateral_raise' }],
    setsDelta: [{ session: 'A', entryId: 'dumbbell_lateral_raise', sets: 5 }, { session: 'C', entryId: 'dumbbell_lateral_raise', sets: 5 }],
  },
};

describe('recalculate-plan keeps a week-one calibration line until the track is trained (CLI-08)', { concurrency: false }, () => {
  let h;
  let build;
  let built;
  let subject;
  let other;
  let first;
  let second;

  before(async () => {
    h = await openBuild({ seed: 'user-kg', label: 'e2e-recalc-weekone' });
    build = await stageBuild(h, makeProfile('intermediateUpperLowerKg', SHARED_LATERAL_RAISE), { catalog: loadSeed('user-kg').templates });
    const mark = h.fake.requests.length;
    expectOk(await h.cli(applyArgs(build.planId, build.runId, build.token, '--confirm')));
    built = { plan: h.state.readJson(`plans/${build.planId}/plan.json`), posts: writesOf(requestsSince(h.fake, mark)).filter((w) => w.path === '/v1/routines') };
    const calibrating = (only) => Object.values(built.plan.prescription.tracks)
      .filter((t) => t.weekOne?.kind === 'calibrate' && t.rx.load !== null && t.unit === 'kg' && t.templateType === 'weight_reps')
      .filter((t) => (ENTRIES.get(t.entryId)?.implements ?? 1) === 1 && t.weekOne.unit === 'kg' && t.weekOne.step !== null)
      .filter((t) => { const s = sessionsOf(built.plan, t.trackId); return s.length === 1 && s[0] === only; })
      .sort((a, b) => (a.trackId < b.trackId ? -1 : 1))[0];
    subject = calibrating('B');
    other = Object.values(built.plan.prescription.tracks).filter((t) => t.weekOne && sessionsOf(built.plan, t.trackId).every((k) => k === 'A')).sort((a, b) => (a.trackId < b.trackId ? -1 : 1))[0];
    assert.ok(subject, 'the build has a calibrating one-implement kg track in session B only');
    assert.ok(other, 'the build has a week-one track in session A only');
    logSession(h, built.plan, 'C', '2026-11-27T17:00:00.000Z');
    first = await recalculate(h, build.planId);
    logSession(h, first.plan, 'B', '2026-11-29T10:00:00.000Z');
    second = await recalculate(h, build.planId);
  });
  after(async () => {
    await h?.close();
  });

  test('the build: the track keeps its starting load\'s calibrate instruction, and its note carries the line worked out by hand', () => {
    const load = build.runFolder.draftLoads.find((l) => l.trackId === subject.trackId);
    assert.deepEqual(subject.weekOne, load.instruction, 'track.weekOne is the instruction the build notes were rendered with');
    const slot = subject.slots[0];
    const post = built.posts[built.plan.prescription.sessions.findIndex((s) => s.key === 'B')].body;
    assert.ok(calibrationLines(subject.weekOne).includes(progressLine(noteOf(post, built.plan, 'B', slot))), noteOf(post, built.plan, 'B', slot));
  });

  test('a run that trains only session C keeps the line: plan, draftLoads and routine B\'s PUT note', () => {
    const track = first.plan.prescription.tracks[subject.trackId];
    assert.equal(track.lastExposureAt, null, 'untrained');
    assert.deepEqual(track.weekOne, subject.weekOne);
    assert.deepEqual(first.folder.staged.prescription.tracks[subject.trackId].weekOne, subject.weekOne);
    const loads = loadsOf(first.folder);
    for (const slot of subject.slots) assert.deepEqual(loads.get(slot)?.instruction, subject.weekOne, `${slot} in draftLoads`);
    const put = putFor(first.requests, first.plan, 'B');
    assert.ok(put, `routine B is written in ${first.runId}: ${JSON.stringify(first.requests.map((r) => [r.method, r.path]))}`);
    const note = noteOf(put.body, first.plan, 'B', subject.slots[0]);
    assert.ok(calibrationLines(subject.weekOne).includes(progressLine(note)), note);
    const pushed = first.plan.runtime.pushed.B;
    assert.ok(JSON.stringify(pushed).includes(progressLine(note)), 'the committed generated lines hold the calibration line');
  });

  test('the same run drops the instruction of every track session C trained, a slot it shares with session A included', () => {
    const trained = new Set(built.plan.prescription.sessions.find((s) => s.key === 'C').slots.map((x) => x.trackId));
    const loads = loadsOf(first.folder);
    assert.ok([...trained].some((id) => built.plan.prescription.tracks[id].weekOne && sessionsOf(built.plan, id).includes('A')), 'a shared week-one track');
    for (const id of trained) {
      const track = first.plan.prescription.tracks[id];
      assert.notEqual(track.lastExposureAt, null, `${id} trained`);
      assert.equal(Object.hasOwn(track, 'weekOne'), false, `${id} has no weekOne`);
      for (const slot of track.slots) assert.equal(loads.has(slot), false, `${slot} not in draftLoads`);
    }
    for (const key of ['A', 'C']) {
      const put = putFor(first.requests, first.plan, key);
      if (put === null) continue;
      for (const slot of first.plan.prescription.sessions.find((s) => s.key === key).slots) {
        if (trained.has(slot.trackId)) assert.equal(weekOneLine(noteOf(put.body, first.plan, key, slot.key)), false, `${slot.key}: ${noteOf(put.body, first.plan, key, slot.key)}`);
      }
    }
  });

  test('once session B is trained the line is gone: plan, draftLoads and routine B\'s PUT note; session A\'s untrained track keeps its own', () => {
    const track = second.plan.prescription.tracks[subject.trackId];
    assert.notEqual(track.lastExposureAt, null, 'trained');
    assert.equal(Object.hasOwn(track, 'weekOne'), false);
    const loads = loadsOf(second.folder);
    for (const slot of subject.slots) assert.equal(loads.has(slot), false, `${slot} not in draftLoads`);
    const put = putFor(second.requests, second.plan, 'B');
    assert.ok(put, `routine B is written in ${second.runId}`);
    const note = noteOf(put.body, second.plan, 'B', subject.slots[0]);
    assert.equal(weekOneLine(note), false, note);
    assert.match(progressLine(note), /^PROGRESS: all sets at \d+ -> add /, note);
    assert.deepEqual(second.plan.prescription.tracks[other.trackId].weekOne, other.weekOne, `${other.trackId} is still untrained`);
    for (const slot of other.slots) assert.deepEqual(loads.get(slot)?.instruction, other.weekOne, `${slot} in draftLoads`);
  });
});
