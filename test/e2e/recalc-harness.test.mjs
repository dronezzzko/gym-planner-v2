// Shared harness of the recalculation end-to-end dry runs (test/e2e/recalc-*.test.mjs; DESIGN.md 11.4, 13.3, 13.4).
// It holds no tests of its own.
//
// A test's world is the local fake of Hevy's API (test/fake-hevy, seed "empty": a kg Pro account with Hevy's 41
// built-in templates), a fresh temporary state folder and the real CLI run as a child process (test/helpers/run-cli.mjs)
// with the engine's clock set to the fake's (`GYM_PLANNER_NOW`, DESIGN.md 4.19). Nothing can reach Hevy: the child gets
// only the fake's loopback URL and the fake's synthetic key (BUILD-RULES 1).
//
// The plan is built the way build-plan builds it (11.3: doctor, connect, catalog-sync, history-sync, history-summary,
// plan-new, plan-generate, plan-preview, apply --confirm) from the synthetic profile
// test/fixtures/engine/e2e-recalc-profile.json, taking the recommended option while the generator asks for a decision.
// The profile excludes the database's duration entries (`preferences.mustExclude`: plank, side plank, wall sit,
// Copenhagen side plank, dead hang), because the model below covers repetition tracks only: since D-092's in-order
// pairing, the fill would otherwise open a plank in session C. Without them the in-order modes leave biceps half a set
// below its floor, so the build takes D-092's out-of-order escalation and carries SUPERSET_OUT_OF_ORDER trade-offs.
// The build is set-up input: what these files test is recalculation. Its POST bodies are the routines as Hevy holds
// them after the build (baseline `a` of [SYN] E1), and plan.json version 1 gives the tracks the model starts from
// (DESIGN.md 6c: slots, tracks, grids, effort, repsCap).
//
// The model below is the oracle for every expected request body. It is written from the design, not from the engine's
// output, and covers only the cases these scenarios use, each guarded so a scenario outside them fails loudly:
// - [PRO] 2.7 double progression with one exposure per track per run, every set at one grid load, no RPE: a track
//   without a load is CALIBRATED to the logged load with the target `min(top, reps + 1)` (T3; E9 P10), a track whose
//   every set reached the top of the range loads up one grid step and restarts at `lo` (LOAD_UP, E1), reps at or above
//   the target raise it to `min(top, reps + 1)` (REPS_UP), fewer reps in the range hold it (HOLD), and one exposure
//   below the range holds everything (BELOW_ONCE; a second in a row is outside these scenarios). The range is
//   `[lo, top(load)]` with [PRO] 2.2's `need` (widenRir = rirMin).
// - The target reaches Hevy only through the DO line (Stage 6 finding P1-05; 10.1 `do.aim`): a target above `lo` is
//   stated after the range, "8-13 (aim for 10)" ("(aim 10)" from level 2), so REPS_UP is a rendered change of DO.
// - DESIGN.md 7.4's body: the full routine, `folder_id` the plan folder, the routine note re-sent with its version
//   label (10.3 `{planName} v{noteVersion}.`), ranged sets with `reps: null`, `weight_kg` = load / 100 for kg.
// - Notes (10.1, 10.2, 10.5, 10.6): DO and PROGRESS are rendered again from data/notes/en.json when the prescription
//   of their slot changes; HOW, SWAP and STOP are carried as last written; a line the user added stays where it is;
//   the note takes the lowest compaction level at which its generated lines fit `notes.exerciseBudgetChars`.
// - A rest the user set in the app is adopted (DESIGN.md 6c `restSource` user, [SYN] 2.4) and the DO line states it.
// - A `state` version renders nothing new and keeps the label ([PRO] 2.17), so a routine it writes, because Hevy
//   drifted, gets its last payload again.
// - Rollback ([PRO] 2.19 step 7): version K's payloads with the version label of the new version.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { createFakeClock, startFakeHevy } from '../fake-hevy/server.mjs';
import { runCli } from '../helpers/run-cli.mjs';
import { makeTempState, REPO_ROOT } from '../helpers/temp-state.mjs';

export const START = '2026-11-26T09:00:00.000Z';
export const PROFILE_FIXTURE = path.join(REPO_ROOT, 'test', 'fixtures', 'engine', 'e2e-recalc-profile.json');

const readRepoJson = (...parts) => JSON.parse(fs.readFileSync(path.join(REPO_ROOT, ...parts), 'utf8'));

export const PHRASES = readRepoJson('data', 'notes', 'en.json').phrases;
const RULE_PARAMETERS = readRepoJson('data', 'rules.json').parameters;
const ruleValue = (key) => {
  const entry = RULE_PARAMETERS[key];
  assert.ok(entry !== undefined, `data/rules.json lacks ${key}`);
  return entry !== null && typeof entry === 'object' && 'value' in entry ? entry.value : entry;
};
export const NOTE_BUDGET = ruleValue('notes.exerciseBudgetChars');

assert.equal(ruleValue('progression.widenRir'), 'rirMin', 'the model reads [PRO] 2.2 with widenRir = rirMin');

/** Database entries by id (data/exercises/<slice>.json), for `implements` (DESIGN.md 6a, 10.1 "per dumbbell"). */
export function loadEntries() {
  const manifest = readRepoJson('data', 'exercises', 'manifest.json');
  const entries = new Map();
  for (const slice of manifest.slices) {
    for (const entry of readRepoJson('data', 'exercises', `${slice}.json`).entries) entries.set(entry.id, entry);
  }
  return entries;
}

// ---------------------------------------------------------------------------------------------------------------
// The world: fake, state folder, CLI

/**
 * @param {string} label
 */
export async function openWorld(label) {
  const fake = await startFakeHevy({ seed: 'empty', clock: createFakeClock(START) });
  const state = makeTempState({ label });
  const world = {
    fake,
    state,
    now: () => fake.control.clock.now(),
    /** Moves the fake's clock (and so the engine's) forward to `iso`. */
    at(iso) {
      const delta = Date.parse(iso) - Date.parse(fake.control.clock.now());
      assert.ok(delta >= 0, `the scenario moves time backwards to ${iso}`);
      if (delta > 0) fake.control.clock.advance(delta);
    },
    cli(args) {
      return runCli(args, { state, fake, key: fake.key, env: { GYM_PLANNER_NOW: fake.control.clock.now() } });
    },
    /** Runs a subcommand that must succeed (exit 0, ok true) and returns its data. */
    async ok(args) {
      const run = await world.cli(args);
      assert.equal(run.code, 0, `${args.join(' ')} exited ${run.code}: ${run.stdout.slice(0, 3000)}${run.stderr.slice(0, 1000)}`);
      assert.equal(run.json?.ok, true, `${args.join(' ')} did not print ok: ${run.stdout.slice(0, 3000)}`);
      assert.match(run.stdout, /^[\x00-\x7f]*$/, `${args[0]} printed non-ASCII output (DESIGN.md 5.1)`);
      return run.json.data;
    },
    /** The requests the fake received since the last `clearRequests`, other than GETs. */
    writes: () => fake.requests.filter((r) => r.method !== 'GET').map(({ method, path: p, body }) => ({ method, path: p, body })),
    clearRequests() {
      fake.requests.length = 0;
    },
    planFile: (planId) => state.readText(`plans/${planId}/plan.json`),
    plan: (planId) => state.readJson(`plans/${planId}/plan.json`),
    async close() {
      await fake.close();
      state.cleanup();
    },
  };
  return world;
}

async function untilDone(world, args) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const data = await world.ok(args);
    if (data.continue !== true) return data;
    assert.equal(data.waitSec ?? 0, 0, `${args[0]} asked to wait; the fake never rate-limits these tests`);
  }
  assert.fail(`${args[0]} kept answering continue: true`);
}

/**
 * Builds and applies the plan as build-plan does (DESIGN.md 11.3). Returns the plan id, the folder id, the routine ids
 * by session, the POST bodies by session (Hevy's routines after the build), plan.json version 1 and the plan summary
 * the build was confirmed on (`summary`, plan-generate's 5.3 output: its `weekly` sets per muscle with their floors).
 * A scenario that needs another layout gives its own synthetic profile (D-010); the default is `PROFILE_FIXTURE`.
 * @param {Awaited<ReturnType<typeof openWorld>>} world
 * @param {{profile?: object}} [options]
 */
export async function buildPlan(world, { profile: given = null } = {}) {
  const profile = given === null ? JSON.parse(fs.readFileSync(PROFILE_FIXTURE, 'utf8')) : structuredClone(given);
  await world.ok(['doctor']);
  const connected = await world.ok(['connect']);
  assert.equal(connected.mode, 'online');
  await untilDone(world, ['catalog-sync']);
  await untilDone(world, ['history-sync']);
  await world.ok(['history-summary']);
  const inbox = world.state.writeInbox('profile.json', profile);
  const created = await world.ok(['plan-new', '--profile', inbox]);
  const planId = created.planId;
  let generated = await world.ok(['plan-generate', '--plan', planId]);
  for (let round = 0; generated.status === 'needsDecision' && round < 3; round += 1) {
    const option = generated.options.find((o) => o.recommended);
    assert.ok(option, `plan-generate needs a decision and recommends no option: ${JSON.stringify(generated.findings)}`);
    Object.assign(profile, structuredClone(option.change));
    world.state.writeInbox('profile.json', profile);
    generated = await world.ok(['plan-generate', '--plan', planId, '--profile', inbox]);
  }
  assert.equal(generated.status, 'ok', 'the build set-up reaches a plan without open decisions');
  const preview = await world.ok(['plan-preview', '--plan', planId]);
  assert.match(preview.token ?? '', /^[0-9a-f]{16}$/);
  world.clearRequests();
  const applied = await world.ok(['apply', '--plan', planId, '--run', preview.runId, '--token', preview.token, '--confirm']);
  assert.equal(applied.applied, true);
  assert.equal(applied.verification, 'verified');
  const writes = world.writes();
  const plan = world.plan(planId);
  assert.equal(plan.header.version, 1);
  const folderId = plan.hevy.folderId;
  assert.equal(writes[0].path, '/v1/routine_folders');
  const posts = {};
  const routineIds = {};
  const routinePosts = writes.filter((w) => w.method === 'POST' && w.path === '/v1/routines');
  const sessions = plan.prescription.sessions.filter((s) => s.status === 'active');
  assert.equal(routinePosts.length, sessions.length, 'one routine POST per session');
  sessions.forEach((session, i) => {
    posts[session.key] = routinePosts[i].body;
    assert.equal(posts[session.key].routine.title, session.title);
    routineIds[session.key] = plan.hevy.bindings[session.key].routineId;
  });
  world.clearRequests();
  return { planId, plan, folderId, routineIds, posts, profile, summary: generated };
}

// ---------------------------------------------------------------------------------------------------------------
// Recalculation commands (DESIGN.md 11.4 steps 3, 6, 8)

export function answersFile(world, planId, runId, parts = {}) {
  return world.state.writeInbox('answers.json', { schema: 'answers/1', planId, runId, ...parts });
}

export async function recalcSync(world, planId) {
  return untilDone(world, ['recalc-sync', '--plan', planId]);
}

export async function recalcPreview(world, planId, runId, parts = {}) {
  const file = answersFile(world, planId, runId, parts);
  return world.ok(['recalc-preview', '--plan', planId, '--run', runId, '--answers', file]);
}

export async function dryApply(world, planId, runId, token) {
  return world.ok(['apply', '--plan', planId, '--run', runId, '--token', token]);
}

export async function confirmApply(world, planId, runId, token) {
  return world.ok(['apply', '--plan', planId, '--run', runId, '--token', token, '--confirm']);
}

/** The option of a question with this label; the design names options by label ([SYN] 2.3.10). */
export function optionId(question, label) {
  const option = question.options.find((o) => o.label === label);
  assert.ok(option, `question ${question.kind} has no option "${label}": ${JSON.stringify(question.options)}`);
  return option.id;
}

// ---------------------------------------------------------------------------------------------------------------
// The oracle

const LABELS = ['DO', 'HOW', 'PROGRESS', 'SWAP', 'STOP'];
const labelOf = (line) => LABELS.find((l) => line.startsWith(`${PHRASES[`label.${l}`]} `)) ?? null;
const fill = (template, values) =>
  template.replace(/\{([a-zA-Z0-9]+)\}/g, (match, name) => {
    assert.ok(name in values, `template placeholder {${name}} not given`);
    return String(values[name]);
  });
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const templateRe = (template) => new RegExp(`^${escapeRe(template).replace(/\\\{[a-zA-Z0-9]+\\\}/g, '(.+?)')}$`);
const noteLength = (lines) => lines.join('\n').normalize('NFC').length;

/** A number as the notes write it: no trailing zeros ("2.5", "5", "1.25"). */
export const num = (value) => String(Number(value.toFixed(2)));

/** DESIGN.md 10.1 rest wording from data/notes/en.json. */
export function restText(seconds) {
  if (seconds < 60) return fill(PHRASES['rest.seconds'], { sec: seconds });
  if (seconds % 60 === 0) return fill(PHRASES['rest.minutes'], { min: seconds / 60 });
  return fill(PHRASES['rest.minutesSeconds'], { min: Math.floor(seconds / 60), sec: seconds % 60 });
}

const FIND_WEIGHT = [templateRe(PHRASES['extra.findWeight']), templateRe(PHRASES['extra.findWeight.short'])];
// The DO line of 10.1 with its rep range, the aim after it when the target is above `lo` (`do.aim`, `do.aim.short`),
// the per-side phrase, the effort, the rest and the extras.
const AIM = ['do.aim', 'do.aim.short'].map((key) => escapeRe(PHRASES[key].replace('{reps}', '')).replace(/\\\{target\\\}/, '\\d+')).join('|');
const DO_LINE = new RegExp(`^DO: (\\d+) x (\\d+(?:-\\d+)?)(?:${AIM})?( per side)?, (.+?)\\. Rest (.+?)\\.(?: (.*))?$`);

function longEffort(effort) {
  const short = templateRe(PHRASES['effort.stop.short']).exec(effort);
  if (short) return fill(PHRASES['effort.stop'], { rir: short[1] });
  if (effort === PHRASES['effort.stopOne.short']) return PHRASES['effort.stopOne'];
  return effort;
}

function shortEffort(effort) {
  const long = templateRe(PHRASES['effort.stop']).exec(effort);
  if (long) return fill(PHRASES['effort.stop.short'], { rir: long[1] });
  if (effort === PHRASES['effort.stopOne']) return PHRASES['effort.stopOne.short'];
  return effort;
}

/** [PRO] 2.2 grid steps for the two grid kinds plan.json holds. */
export function harder(grid, load) {
  if (grid.kind === 'linear') {
    const next = load + grid.step;
    return grid.max !== null && grid.max !== undefined && next > grid.max ? null : next;
  }
  return [...grid.loads].sort((a, b) => a - b).find((l) => l > load) ?? null;
}

/** A grid load to log for a track that has none yet: about 20 kg on a list grid, 40 kg on a stack, 60 kg on a bar. */
export function calibrationLoad(grid) {
  if (grid.kind === 'list') {
    return [...grid.loads].sort((a, b) => Math.abs(a - 2000) - Math.abs(b - 2000) || a - b)[0];
  }
  const target = grid.base >= 2000 ? 6000 : 4000;
  return grid.base + Math.floor((target - grid.base) / grid.step) * grid.step;
}

export class RecalcModel {
  /**
   * @param {{plan: any, posts: Record<string, any>, folderId: number}} built
   */
  constructor(built) {
    const { plan, posts, folderId } = built;
    this.planName = plan.name;
    this.folderId = folderId;
    this.entries = loadEntries();
    this.sessionKeys = plan.prescription.sessions.filter((s) => s.status === 'active').map((s) => s.key);
    this.slots = new Map();
    this.sessionSlots = {};
    for (const session of plan.prescription.sessions.filter((s) => s.status === 'active')) {
      const exercises = posts[session.key].routine.exercises;
      assert.equal(exercises.length, session.slots.length, `session ${session.key}: one exercise per slot`);
      this.sessionSlots[session.key] = session.slots.map((slot, index) => {
        assert.equal(exercises[index].exercise_template_id, slot.templateId, `${slot.key} is exercise ${index} of its routine`);
        assert.deepEqual(slot.warmups, [], 'the scenario profile writes no warm-up sets');
        this.slots.set(slot.key, {
          key: slot.key, session: session.key, index, trackId: slot.trackId, rest: slot.restSeconds, superset: exercises[index].superset_id !== null, userLines: [],
        });
        return slot.key;
      });
    }
    this.tracks = new Map();
    for (const [trackId, track] of Object.entries(plan.prescription.tracks)) {
      if (track.state === 'RETIRED') continue;
      assert.equal(track.method, 'double', `${trackId}: the model covers double progression only`);
      const entry = this.entries.get(track.entryId);
      assert.ok(entry, `${track.entryId} is a database entry`);
      const [lo, hi] = track.rx.repRange;
      this.tracks.set(trackId, {
        trackId,
        entryId: track.entryId,
        templateType: track.templateType,
        unit: track.unit,
        grid: track.grid,
        sets: track.rx.sets,
        lo,
        hi,
        top: hi,
        load: track.rx.load,
        target: track.rx.target,
        below: 0,
        rirMin: track.rx.effort.rirMin,
        repsCap: track.repsCap,
        implements: entry.implements,
        slots: [...track.slots],
      });
      assert.equal(track.unit, 'kg');
      assert.equal(track.rx.target, lo, `${trackId}: a build starts the target at the bottom of the range`);
      if (track.templateType === 'weight_reps') assert.equal(track.rx.load, null, `${trackId}: no history, so no load (T2)`);
      else assert.equal(track.templateType, 'reps_only', `${trackId}: the model covers weight_reps and reps_only`);
    }
    for (const key of this.sessionKeys) {
      for (const slotKey of this.sessionSlots[key]) {
        const track = this.trackOf(slotKey);
        for (const set of posts[key].routine.exercises[this.slots.get(slotKey).index].sets) {
          assert.equal(set.type, 'normal');
          assert.deepEqual(set.rep_range, { start: track.lo, end: track.hi }, `${slotKey}: the build wrote the base range`);
        }
      }
    }
    this.version = 1;
    this.bodies = { 1: structuredClone(posts) };
    this.states = { 1: this.#state() };
  }

  trackOf(slotKey) {
    return this.tracks.get(this.slots.get(slotKey).trackId);
  }

  slotsOf(sessionKey) {
    return this.sessionSlots[sessionKey];
  }

  /** [PRO] 2.2 `top(L)` for a double track with a load, with the guard that keeps the scenario off the coarse path. */
  topOf(track, load) {
    const next = harder(track.grid, load);
    assert.ok(next !== null, `${track.trackId}: the scenario stays below the grid's end`);
    const r = track.rirMin;
    const need = Math.ceil((next * (30 + track.lo + r) - load * (30 + r)) / load);
    assert.ok(need <= track.hi || need <= Math.min(track.repsCap, 15), `${track.trackId}: the scenario's load avoids COARSE_STEP`);
    return Math.max(track.hi, need);
  }

  /** The load the scenario logs for a track: its prescribed load, or a calibration load on its grid. */
  loggedLoad(track) {
    if (track.templateType === 'reps_only') return null;
    return track.load ?? calibrationLoad(track.grid);
  }

  /**
   * One routine's exercises as the scenario logs them (Hevy's workout shape for the fake's `logWorkout`):
   * every set at the track's logged load; `reps(track)` reps per set.
   */
  workoutExercises(sessionKey, reps) {
    return this.slotsOf(sessionKey).map((slotKey) => {
      const track = this.trackOf(slotKey);
      const load = this.loggedLoad(track);
      return {
        exercise_template_id: this.#templateOf(slotKey),
        sets: Array.from({ length: track.sets }, () => ({ weight_kg: load === null ? null : load / 100, reps: reps(track, slotKey) })),
      };
    });
  }

  #templateOf(slotKey) {
    const slot = this.slots.get(slotKey);
    return this.bodies[1][slot.session].routine.exercises[slot.index].exercise_template_id;
  }

  /**
   * [PRO] 2.7 for one exposure per track, every set at the logged load and `repsDone` reps, no RPE (each path
   * guarded). Returns the decision kind: CALIBRATED, LOAD_UP and REPS_UP change what the routine renders;
   * NO_RENDERED_CHANGE (HOLD, or BELOW_ONCE below the range) does not.
   */
  decide(trackId, repsDone) {
    const track = this.tracks.get(trackId);
    if (repsDone < track.lo) {
      assert.ok(track.load !== null || track.templateType === 'reps_only', `${trackId}: the scenario calibrates in the range`);
      track.below += 1;
      assert.ok(track.below < 2, `${trackId}: the scenario stays off LOAD_DOWN (two exposures below the range in a row)`);
      return 'NO_RENDERED_CHANGE';
    }
    track.below = 0;
    if (track.templateType === 'reps_only') {
      assert.ok(repsDone < track.top, `${trackId}: the scenario stays off PROGRESS_BEYOND`);
      return this.#raiseTarget(track, repsDone);
    }
    if (track.load === null) {
      assert.ok(repsDone < track.hi, `${trackId}: a calibration exposure in the range`);
      track.load = calibrationLoad(track.grid);
      track.top = this.topOf(track, track.load);
      track.target = Math.min(track.top, repsDone + 1);
      return 'CALIBRATED';
    }
    if (repsDone >= track.top) {
      track.load = harder(track.grid, track.load);
      track.top = this.topOf(track, track.load);
      track.target = track.lo;
      return 'LOAD_UP';
    }
    return this.#raiseTarget(track, repsDone);
  }

  // [PRO] 2.7 at the prescribed load: reps at or above the target raise it to min(top, reps + 1).
  #raiseTarget(track, repsDone) {
    if (repsDone < track.target) return 'NO_RENDERED_CHANGE';
    const target = Math.min(track.top, repsDone + 1);
    if (target === track.target) return 'NO_RENDERED_CHANGE';
    track.target = target;
    return 'REPS_UP';
  }

  /** An in-app rest change adopted as the user's (DESIGN.md 6c `restSource`, [SYN] 2.4). */
  adoptRest(slotKey, seconds) {
    this.slots.get(slotKey).rest = seconds;
  }

  /** A line the user appended in the app (the fake's `appendNote`), kept by the merge (10.5). */
  appendUserLine(slotKey, text) {
    assert.equal(labelOf(text), null, 'a user line never starts with a plan label');
    this.slots.get(slotKey).userLines.push(text);
  }

  #state() {
    return structuredClone({
      tracks: [...this.tracks].map(([id, t]) => [id, { load: t.load, top: t.top, target: t.target, below: t.below }]),
      rests: [...this.slots].map(([key, s]) => [key, s.rest]),
    });
  }

  #restore(version) {
    const saved = this.states[version];
    for (const [id, t] of saved.tracks) Object.assign(this.tracks.get(id), t);
    for (const [key, rest] of saved.rests) this.slots.get(key).rest = rest;
  }

  /**
   * Puts the tracks and rests back to version K's state without committing anything, so the decisions that follow
   * start from it: the oracle of a correction ([SYN] 2.3.9: the decision a changed workout fed is decided again from
   * its `stateBefore`), whose next `commit` renders the routines of the latest version with the re-decided state.
   */
  restoreState(version) {
    assert.ok(this.states[version], `the model has no version ${version}`);
    this.#restore(version);
  }

  /** The routine note with this version's label (10.3); every other line as built. */
  #routineNote(previous, version) {
    const lines = previous.split('\n');
    const titleRe = templateRe(PHRASES['routine.title']);
    assert.ok(titleRe.test(lines[0]), `routine note first line ${lines[0]}`);
    lines[0] = fill(PHRASES['routine.title'], { name: this.planName, version });
    return lines.join('\n');
  }

  #doLine(previousDo, track, rest, superset, level) {
    const m = DO_LINE.exec(previousDo);
    assert.ok(m, `DO line the model can read: ${previousDo}`);
    const [, sets, , perSide, effort, , extra] = m;
    assert.equal(Number(sets), track.sets);
    let tail = '';
    if (extra !== undefined) {
      const find = FIND_WEIGHT.some((re) => re.test(extra));
      assert.ok(find, `the only DO extra in these scenarios is the find-your-working-weight phrase: ${extra}`);
      if (track.load === null) {
        const values = (FIND_WEIGHT[0].exec(extra) ?? FIND_WEIGHT[1].exec(extra)).slice(1);
        tail = ` ${fill(PHRASES[level === 0 ? 'extra.findWeight' : 'extra.findWeight.short'], { mid: values[0], rir: values[1] })}`;
      }
    }
    const range = track.lo === track.top ? `${track.lo}` : `${track.lo}-${track.top}`;
    const aimed = track.target > track.lo && track.target <= track.top && !(track.templateType === 'weight_reps' && track.load === null);
    const reps = aimed ? fill(PHRASES[level === 0 ? 'do.aim' : 'do.aim.short'], { reps: range, target: track.target }) : range;
    const body = fill(PHRASES['do.sets'], {
      sets: track.sets,
      reps,
      perSide: perSide ?? '',
      effort: level === 0 ? longEffort(effort) : shortEffort(longEffort(effort)),
      rest: superset && rest === 0 && level === 0 ? PHRASES['rest.superset'] : restText(rest),
    });
    return `${PHRASES['label.DO']} ${body}${tail}`;
  }

  #progressLine(track) {
    const step = harder(track.grid, track.load) - track.load;
    const perDumbbell = track.implements === 2 ? ` ${PHRASES['load.perDumbbell']}` : '';
    const change = fill(PHRASES['change.add'], { step: `${num(step / 100)} ${track.unit}${perDumbbell}` });
    return `${PHRASES['label.PROGRESS']} ${fill(PHRASES['progress.double'], { top: track.top, change, lo: track.lo })}`;
  }

  /**
   * One exercise note: DO rendered from the model where the slot has a load, a new rest or a new target, PROGRESS where
   * it has a load, the rest carried.
   */
  #note(previousNote, slotKey) {
    const slot = this.slots.get(slotKey);
    const track = this.trackOf(slotKey);
    const generated = previousNote.split('\n').filter((line) => labelOf(line) !== null);
    const loaded = track.templateType === 'weight_reps' && track.load !== null;
    const rendered = (level) =>
      generated.map((line) => {
        const label = labelOf(line);
        if (label === 'DO' && (loaded || slot.rest !== this.#lastRest(slotKey) || track.target !== this.#lastTarget(track))) return this.#doLine(line, track, slot.rest, slot.superset, level);
        if (label === 'PROGRESS' && loaded) return this.#progressLine(track);
        return line;
      });
    let lines = rendered(0);
    if (noteLength(lines) > NOTE_BUDGET) lines = rendered(2);
    assert.ok(noteLength(lines) <= NOTE_BUDGET, `${slotKey}: the note fits at level 2`);
    return [...lines, ...slot.userLines].join('\n');
  }

  #lastTarget(track) {
    return new Map(this.states[this.version].tracks).get(track.trackId).target;
  }

  #lastRest(slotKey) {
    const slot = this.slots.get(slotKey);
    return this.bodies[this.version][slot.session].routine.exercises[slot.index].rest_seconds;
  }

  #render(sessionKey, base, version) {
    const body = structuredClone(base);
    const routine = body.routine;
    routine.folder_id = this.folderId;
    routine.notes = this.#routineNote(routine.notes, version);
    this.slotsOf(sessionKey).forEach((slotKey, index) => {
      const slot = this.slots.get(slotKey);
      const track = this.trackOf(slotKey);
      const exercise = routine.exercises[index];
      exercise.notes = this.#note(exercise.notes, slotKey);
      exercise.rest_seconds = slot.rest;
      if (track.templateType === 'weight_reps' && track.load !== null) {
        for (const set of exercise.sets) {
          set.weight_kg = track.load / 100;
          set.reps = null;
          set.rep_range = { start: track.lo, end: track.top };
        }
      }
    });
    return body;
  }

  /**
   * Commits a new `prescription` version: every active routine rendered with its label (10.3), as `apply` must send
   * it. Returns the bodies by session.
   */
  commit(version) {
    assert.equal(version, this.version + 1);
    const bodies = {};
    for (const key of this.sessionKeys) bodies[key] = this.#render(key, this.bodies[this.version][key], version);
    this.version = version;
    this.bodies[version] = bodies;
    this.states[version] = this.#state();
    return structuredClone(bodies);
  }

  /** A `state` version: nothing rendered changes and nothing is written ([PRO] 2.17). */
  commitState(version) {
    assert.equal(version, this.version + 1);
    this.bodies[version] = structuredClone(this.bodies[this.version]);
    this.states[version] = this.#state();
    this.version = version;
  }

  /**
   * A rollback to version `target` committed as `version` ([PRO] 2.19 step 7): version K's payloads with the new
   * version's label, the user's own lines kept (10.5).
   */
  rollback(target, version) {
    assert.equal(version, this.version + 1);
    this.#restore(target);
    const bodies = {};
    for (const key of this.sessionKeys) {
      const body = structuredClone(this.bodies[target][key]);
      body.routine.folder_id = this.folderId;
      body.routine.notes = this.#routineNote(body.routine.notes, version);
      this.slotsOf(key).forEach((slotKey, index) => {
        const exercise = body.routine.exercises[index];
        const generated = exercise.notes.split('\n').filter((line) => labelOf(line) !== null);
        exercise.notes = [...generated, ...this.slots.get(slotKey).userLines].join('\n');
      });
      bodies[key] = body;
    }
    this.version = version;
    this.bodies[version] = bodies;
    this.states[version] = this.#state();
    return structuredClone(bodies);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Scenario helpers

/**
 * Logs one session from its routine (or, with `routineId: null`, a free workout of the same exercises) and returns
 * the reps logged per track so the scenario can apply the model's decisions after the run.
 */
export function logSession(world, model, { sessionKey, routineId, start, minutes = 60, reps, only, rangedExempt = true }) {
  const slotKeys = model.slotsOf(sessionKey).filter((k) => only === undefined || only.includes(k));
  const exercises = model.workoutExercises(sessionKey, reps).filter((_, i) => slotKeys.includes(model.slotsOf(sessionKey)[i]));
  const end = new Date(Date.parse(start) + minutes * 60_000).toISOString();
  world.at(new Date(Date.parse(end) + 5 * 60_000).toISOString());
  const workout = world.fake.control.logWorkout({
    ...(routineId === null ? {} : { routineId }),
    startTime: start,
    endTime: end,
    exercises,
    rangedExempt,
  });
  const logged = new Map();
  for (const slotKey of slotKeys) {
    const track = model.trackOf(slotKey);
    assert.ok(!logged.has(track.trackId), `${track.trackId}: one exposure per track in a workout`);
    logged.set(track.trackId, reps(track, slotKey));
  }
  return { workout, logged };
}

/** Applies the model's decisions for the tracks a run's workouts exposed (one exposure per track per run). */
export function decideAll(model, ...loggedMaps) {
  const seen = new Map();
  for (const logged of loggedMaps) {
    for (const [trackId, reps] of logged) {
      assert.ok(!seen.has(trackId), `${trackId}: one exposure per track per run in these scenarios`);
      seen.set(trackId, reps);
    }
  }
  const decisions = new Map();
  for (const [trackId, reps] of seen) decisions.set(trackId, model.decide(trackId, reps));
  return decisions;
}

/**
 * The CALIBRATED and ALL_SETS_AT_TOP rows a preview's `changes` list must carry for the model's decisions: every slot of
 * each calibrated or loaded-up track (a REPS_UP row has the reason TARGET_MET, which the scenarios do not filter for).
 */
export function expectedChanges(model, decisions) {
  const out = [];
  for (const [trackId, kind] of decisions) {
    if (kind !== 'CALIBRATED' && kind !== 'LOAD_UP') continue;
    const track = model.tracks.get(trackId);
    for (const slot of track.slots) out.push({ slot, reason: kind === 'CALIBRATED' ? 'CALIBRATED' : 'ALL_SETS_AT_TOP', repRange: [track.lo, track.top] });
  }
  return out.sort((a, b) => (a.slot < b.slot ? -1 : a.slot > b.slot ? 1 : 0));
}

/** Requests of a writeplan.json as the fake records them, for the request-for-request comparison of 13.3. */
export function plannedRequests(world, planId, runId) {
  const file = world.state.readJson(`plans/${planId}/runs/${runId}/writeplan.json`);
  assert.equal(file.schema, 'writeplan/1');
  assert.equal(file.planId, planId);
  assert.equal(file.runId, runId);
  return file.requests.map(({ method, path: p, body }) => ({ method, path: p, body }));
}
