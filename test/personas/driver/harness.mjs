/**
 * The persona harness (docs/DESIGN.md 13.3; BRIEF §11 "Persona runs"): each persona is a script of inbox files and
 * answers that drives the real CLI (`node engine/cli.mjs ...` through test/helpers/run-cli.mjs) against the local fake
 * Hevy API (test/fake-hevy/), with synthetic histories from test/sim/, the real database and the real rules file, the
 * way the skills would. Recommended options are taken where the script gives no answer. Every CLI call runs with
 * `GYM_PLANNER_NOW` at the fake's clock (DESIGN.md 4.19), in a fresh temporary state folder; nothing reaches the
 * network beyond the loopback fake, and no write is ever sent anywhere else.
 *
 * Each run writes its review packet (profile, plan.json and plan.md per version, previews, write plans, the requests
 * the fake received, the reconcile reports, answers and simulated events) to `.tmp/personas/<persona>/` for the
 * Stage 6 coach review (DESIGN.md 13.5).
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { createFakeClock, startFakeHevy } from '../../fake-hevy/server.mjs';
import { runCli } from '../../helpers/run-cli.mjs';
import { REPO_ROOT, makeTempState } from '../../helpers/temp-state.mjs';
import { preHistory, simulate } from '../../sim/simulate.mjs';
import {
  activeSessions, checkFullBody, checkLoadsOnGrid, checkPoolSafety, checkRoutineBody, designData, isFullBodyPlan,
} from './design.mjs';
import { buildProfile, freeTexts, withDerivedFlags } from './profile.mjs';

export const RECORD_ROOT = path.join(REPO_ROOT, '.tmp', 'personas');
export const FIXTURES = path.join(REPO_ROOT, 'test', 'fixtures', 'engine');
const DAY_MS = 86_400_000;
const ASCII = /^[\x00-\x7f]*$/;
const MAX_ROUNDS = 8;

/** Reads `test/fixtures/engine/e2e-personas-<name>.json`, the persona's script. */
export function loadScript(name) {
  return JSON.parse(fs.readFileSync(path.join(FIXTURES, `e2e-personas-${name}.json`), 'utf8'));
}

const iso = (ms) => new Date(ms).toISOString().replace('.000Z', 'Z');
const ymd = (ms) => new Date(ms).toISOString().slice(0, 10);
const clone = (x) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));
const isWrite = (r) => r.method !== 'GET';

function problemsMessage(what, problems) {
  return `${what}:\n  - ${problems.slice(0, 40).join('\n  - ')}${problems.length > 40 ? `\n  ... ${problems.length - 40} more` : ''}`;
}

/** Fails with every problem listed, so one run shows the whole picture. */
export function assertNoProblems(what, problems) {
  assert.deepEqual(problems, [], problemsMessage(what, problems));
}

export class PersonaRun {
  /**
   * @param {object} script the persona script (e2e-personas-*.json)
   * @param {{fake, state, key: string | null}} parts
   */
  constructor(script, { fake, state, key }) {
    this.script = script;
    this.name = script.persona;
    this.fake = fake;
    this.state = state;
    this.key = key;
    this.planId = null;
    this.profile = null;
    this.calls = [];
    this.recordDir = path.join(RECORD_ROOT, this.name);
    this.strength = null;
    this.carry = null;
    this.weeksRun = 0;
    this.events = [];
    this.history = [];
    this.userNoteLines = {};
    this.decided = new Map();
    fs.rmSync(this.recordDir, { recursive: true, force: true });
    fs.mkdirSync(this.recordDir, { recursive: true });
  }

  /** Starts the fake at the script's clock and seed and a fresh temporary state. */
  static async start(script) {
    const fake = await startFakeHevy({
      seed: script.fake?.seed ?? 'empty',
      clock: createFakeClock(script.fake?.clock ?? '2026-11-23T08:00:00Z'),
      variants: script.fake?.variants,
    });
    const state = makeTempState({ label: `persona-${script.persona}` });
    return new PersonaRun(script, { fake, state, key: script.localOnly ? null : fake.key });
  }

  async close() {
    this.writeRecord('transcript.json', this.calls);
    this.writeRecord('summary.json', {
      persona: this.name, planId: this.planId, weeksRun: this.weeksRun, versions: this.history,
      buildChoices: this.buildChoices ?? [], decisions: Object.fromEntries(this.decided), editQuestions: this.editQuestions ?? [],
    });
    this.state.cleanup();
    await this.fake.close();
  }

  // -------------------------------------------------------------------------------------------------------------
  // Clock, CLI and records

  nowMs() {
    return Date.parse(this.fake.control.clock.now());
  }

  /** Moves the fake's clock (never backwards) to `when` (an ISO instant). */
  setClock(when) {
    const target = Date.parse(when);
    const now = this.nowMs();
    if (target > now) this.fake.control.clock.advance(target - now);
  }

  writeRecord(name, value) {
    const file = path.join(this.recordDir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof value === 'string' ? value : `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  }

  /**
   * One engine call as the skill makes it. Checks the CLI contract every call must keep (5.1: one ASCII JSON document
   * on stdout; 7.7: the key never appears) and the expected exit code.
   */
  async cli(args, { code = 0 } = {}) {
    const requestsBefore = this.fake.requests.length;
    const at = this.fake.control.clock.now();
    const run = await runCli(args, {
      state: this.state,
      fake: this.fake,
      key: this.key,
      env: { GYM_PLANNER_NOW: at },
    });
    const requests = this.fake.requests.slice(requestsBefore);
    this.calls.push({
      at, args, code: run.code, ok: run.json?.ok ?? null, error: run.json?.error?.code ?? null,
      requests: requests.map((r) => `${r.method} ${r.path}`),
    });
    assert.equal(run.timedOut, false, `${args.join(' ')} timed out`);
    assert.ok(run.json, `${args.join(' ')} printed no JSON document: ${run.stdout.slice(0, 300)} ${run.stderr.slice(0, 300)}`);
    assert.ok(ASCII.test(run.stdout), `${args.join(' ')} printed non-ASCII stdout (5.1)`);
    assert.ok(!run.stdout.includes(this.fake.key) && !run.stderr.includes(this.fake.key), `${args.join(' ')} printed the API key (7.7)`);
    for (const r of requests) assert.ok(!JSON.stringify(r).includes(this.fake.key), `a request body carried the key: ${r.method} ${r.path}`);
    const detail = run.json.ok ? '' : ` ${JSON.stringify(run.json.error).slice(0, 1500)}`;
    assert.equal(run.code, code, `${args.join(' ')} exited ${run.code}, expected ${code}${detail}`);
    return { ...run.json, requests, code: run.code };
  }

  /** A read subcommand, run again while it reports `continue: true` (5.1 "Paused reads"). */
  async readAll(args) {
    for (let round = 0; round < MAX_ROUNDS; round += 1) {
      const out = await this.cli(args);
      if (out.data?.continue !== true) return out;
    }
    assert.fail(`${args.join(' ')} still paused after ${MAX_ROUNDS} runs`);
  }

  readPlan(planId = this.planId) {
    return this.state.readJson(`plans/${planId}/plan.json`);
  }

  recordPlan(tag) {
    const plan = this.readPlan();
    const stem = `plans/${this.planId}-v${plan.header.version}`;
    this.writeRecord(`${stem}.json`, plan);
    if (this.state.exists(`plans/${this.planId}/plan.md`)) {
      this.writeRecord(`${stem}.md`, this.state.readText(`plans/${this.planId}/plan.md`));
    }
    if (this.state.exists(`plans/${this.planId}/hevy-entry.md`)) {
      this.writeRecord(`${stem}-hevy-entry.md`, this.state.readText(`plans/${this.planId}/hevy-entry.md`));
    }
    this.history.push({ tag, version: plan.header.version, kind: plan.header.kind, changelog: plan.changelog.map((c) => c.kind) });
    return plan;
  }

  // -------------------------------------------------------------------------------------------------------------
  // History before the plan (DESIGN.md 12.2 `preHistory`)

  /** Logs the lifter's history before any plan exists, then keeps its latent strength for the plan weeks. */
  runPreHistory() {
    const spec = this.script.preHistory;
    if (!spec) return null;
    const result = preHistory({
      fake: this.fake.control, behaviour: spec.behaviour, startDate: spec.startDate, weeks: spec.weeks, seed: spec.seed,
    });
    this.strength = result.strength;
    this.writeRecord('prehistory.json', { workouts: result.workouts, templates: Object.keys(result.strength).length });
    return result;
  }

  // -------------------------------------------------------------------------------------------------------------
  // build-plan (DESIGN.md 11.3)

  /**
   * Steps 1 to 3 of 11.3: doctor, connect, catalog-sync, history-sync, history-summary (or the local-only errors).
   * @returns {object | null} the history summary
   */
  async readFirst() {
    const doctor = await this.cli(['doctor']);
    assert.equal(doctor.data.data.database.ok, true, 'doctor: the database loads');
    assert.equal(doctor.data.data.rules.ok, true, 'doctor: the rules file loads');
    if (this.script.localOnly) {
      assert.equal(doctor.data.key.source, 'none', 'doctor: no key in local-only mode (4.2 loadKey source "none")');
      for (const args of [['connect'], ['catalog-sync'], ['history-sync']]) {
        const out = await this.cli(args, { code: 4 });
        assert.equal(out.error.code, 'HEVY_NO_KEY', `${args[0]} without a key`);
        assert.equal(out.error.details.localOnlyAvailable, true, `${args[0]} offers local-only mode (5.2)`);
      }
      const summary = await this.cli(['history-summary']);
      assert.equal(summary.data.workouts.total, 0, 'history-summary is empty without Hevy (5.2 local-only)');
      return summary.data;
    }
    const connect = await this.cli(['connect']);
    this.account = connect.data.account;
    await this.readAll(['catalog-sync']);
    const sync = await this.readAll(['history-sync']);
    this.writeRecord('history-sync.json', sync.data);
    const summary = await this.cli(['history-summary']);
    this.writeRecord('history-summary.json', summary.data);
    return summary.data;
  }

  /** The confirmed profile (11.3 step 5) from the script's answers and the data the skill pre-fills. */
  profileFrom(summary, answers = this.script.profile) {
    const a = clone(answers);
    if (this.account && !a.unit) a.unit = this.account.weightUnit === 'lbs' ? 'lb' : 'kg';
    if (a.bodyweightFromHevy && summary?.bodyweight) {
      a.bodyweight = { kg: summary.bodyweight.kg, source: 'hevy', date: summary.bodyweight.date };
    }
    delete a.bodyweightFromHevy;
    return buildProfile(a, ymd(this.nowMs()));
  }

  writeProfile(profile) {
    this.profile = withDerivedFlags(profile);
    this.state.writeInbox('profile.json', this.profile);
    this.writeRecord('profile.json', this.profile);
    return 'plans/_inbox/profile.json';
  }

  /**
   * 11.3 step 6: plan-generate until the status is ok, answering `needsInput` and decisions as the script says
   * (`build.decisions`: "accept" records every decision in acceptedDecisions; "recommended", the default, takes the
   * recommended option's change, accepting the decisions when no option is recommended).
   */
  async generate() {
    let args = ['plan-generate', '--plan', this.planId];
    for (let round = 0; round < MAX_ROUNDS; round += 1) {
      const out = await this.cli(args);
      const d = out.data;
      this.writeRecord(`plan-generate-${round + 1}.json`, d);
      assert.notEqual(d.status, 'infeasible', `plan-generate infeasible: ${JSON.stringify(d.findings.filter((f) => f.severity !== 'tradeoff'))}`);
      assert.notEqual(d.status, 'error', `plan-generate error: ${JSON.stringify(d.validation)}`);
      if (d.status === 'ok') {
        assert.equal(d.validation.passed, true, `plan-generate ok but the validator blocks: ${JSON.stringify(d.validation.blocking)}`);
        this.summary = d;
        return d;
      }
      const p = this.profile;
      let changed = false;
      for (const need of d.needsInput ?? []) {
        if (need.need === 'bodyweight') {
          assert.ok(this.script.build?.bodyweightKg, 'plan-generate needs a body weight the script does not give');
          p.bodyweight = { kg: this.script.build.bodyweightKg, source: 'interview', date: p.confirmedAt };
          changed = true;
        } else if (need.need === 'dumbbell_convention') {
          p.equipment.dumbbellConvention = this.script.build?.dumbbellConvention ?? 'per_dumbbell';
          changed = true;
        }
      }
      const open = d.findings.filter((f) => f.severity === 'decision' && !f.accepted);
      if (!changed && open.length > 0) {
        const policy = this.script.build?.decisions ?? 'recommended';
        const recommended = d.options.find((o) => o.recommended);
        if (policy === 'recommended' && recommended) {
          Object.assign(p, clone(recommended.change));
          this.buildChoices = [...(this.buildChoices ?? []), { option: recommended.label }];
        } else {
          p.acceptedDecisions = [...p.acceptedDecisions, ...open.map((f) => ({ code: f.code, scope: f.scope, choice: 'accept', at: p.confirmedAt }))];
          this.buildChoices = [...(this.buildChoices ?? []), { accepted: open.map((f) => `${f.code}:${JSON.stringify(f.scope)}`) }];
        }
        changed = true;
      }
      assert.ok(changed, `plan-generate needs a decision the harness cannot give: ${JSON.stringify(d).slice(0, 600)}`);
      args = ['plan-generate', '--plan', this.planId, '--profile', this.writeProfile(p)];
    }
    assert.fail(`plan-generate did not reach ok in ${MAX_ROUNDS} rounds`);
  }

  /** 11.3 step 5: plan-new, with the clash answer the script gives. */
  async planNew(flags = []) {
    const out = await this.cli(['plan-new', '--profile', 'plans/_inbox/profile.json', ...flags]);
    this.writeRecord(`plan-new${flags.length ? `-${flags.filter((f) => !f.startsWith('--')).join('-')}` : ''}.json`, out.data);
    if (out.data.created) this.planId = out.data.planId;
    return out.data;
  }

  /**
   * 11.3 steps 8 to 10: plan-preview (questions answered as the script says), apply without and with --confirm; the
   * write plan compared with what the fake received, request for request (13.3 `dry-run-requests`).
   * @returns {{preview, applied, writes: object[], writePlan}}
   */
  async previewAndApply({ localOnly = false, folderClash = null, label = 'build' } = {}) {
    const args = ['plan-preview', '--plan', this.planId];
    if (localOnly) args.push('--local-only');
    if (folderClash) args.push('--folder-clash', folderClash);
    const preview = await this.cli(args);
    const p = preview.data;
    this.writeRecord(`${label}-preview.json`, p);
    assert.equal(p.validation.passed, true, `${label}: plan-preview validation ${JSON.stringify(p.validation)}`);
    if (!p.token) return { preview: p, applied: null, writes: [], writePlan: null };
    return this.applyRun(p, label);
  }

  /** `apply` dry run, then `--confirm`, then the dry-run-requests comparison. */
  async applyRun(p, label) {
    const base = ['apply', '--plan', this.planId, '--run', p.runId, '--token', p.token];
    const before = this.fake.requests.length;
    const dry = await this.cli(base);
    assert.equal(dry.data.dryRun, true, `${label}: apply without --confirm is a dry run`);
    assert.equal(this.fake.requests.slice(before).filter(isWrite).length, 0, `${label}: the dry run wrote to Hevy`);
    const writePlan = this.state.readJson(dry.data.writePlan);
    this.writeRecord(`${label}-writeplan.json`, writePlan);
    assert.equal(writePlan.schema, 'writeplan/1');
    assert.equal(dry.data.wouldWrite.length, writePlan.requests.length, `${label}: one digest line per planned request`);
    const applied = await this.cli([...base, '--confirm']);
    const writes = applied.requests.filter(isWrite);
    this.writeRecord(`${label}-requests.json`, writes.map((r) => ({ method: r.method, path: r.path, body: r.body, at: r.at })));
    this.writeRecord(`${label}-apply.json`, applied.data);
    assert.equal(applied.data.applied, true, `${label}: apply --confirm`);
    const folderId = applied.data.writes?.find((w) => w.kind === 'folder')?.id ?? this.plan?.hevy?.folderId ?? null;
    assertNoProblems(`${label}: writeplan.json against the requests the fake received (13.3 dry-run-requests)`,
      compareWritePlan(writePlan, writes, { folderId }));
    return { preview: p, applied: applied.data, writes, writePlan };
  }

  /**
   * The whole build-plan flow for the script's profile, with the build assertions every persona shares (13.3):
   * the validator passes, every request body matches the plan file by DESIGN.md 7.4, 8.5, 10.1 and 10.3, the pool
   * rules hold, loads are grid loads, the full-body rule holds for full-body plans, and nothing personal is sent.
   */
  async build() {
    this.runPreHistory();
    if (this.script.buildAt) this.setClock(this.script.buildAt);
    const summary = await this.readFirst();
    this.historySummary = summary;
    this.writeProfile(this.profileFrom(summary));
    const created = await this.planNew();
    assert.equal(created.created, true, `plan-new: ${JSON.stringify(created)}`);
    await this.generate();
    const result = await this.previewAndApply({ localOnly: this.script.localOnly === true });
    assert.ok(result.applied, `the build preview issued no token: ${JSON.stringify(result.preview.questions)}`);
    const plan = this.recordPlan('build');
    assert.equal(plan.header.version, 1);
    assert.equal(plan.header.source, 'build');
    assert.equal(plan.validation.passed, true, 'the committed plan carries a passing stamp');
    this.checkPlan(plan, { label: 'build' });
    if (!this.script.localOnly) {
      assert.equal(plan.header.verification, 'verified', 'build read-back verified (7.5 step 6)');
      this.checkBuildRequests(plan, result);
    }
    const handover = await this.cli(['plan-show', '--plan', this.planId, '--handover']);
    this.writeRecord('handover.json', handover.data);
    this.plan = plan;
    return { plan, result, summary: this.summary, handover: handover.data };
  }

  /** One folder POST, then one routine POST per session in order, each body matching the plan file. */
  checkBuildRequests(plan, result) {
    const writes = result.writes;
    const sessions = activeSessions(plan);
    assert.equal(writes.length, sessions.length + 1, `build: ${writes.length} writes for ${sessions.length} sessions and a folder`);
    assert.equal(writes[0].method, 'POST');
    assert.equal(writes[0].path, '/v1/routine_folders');
    assert.deepEqual(writes[0].body, { routine_folder: { title: plan.name } }, 'the folder body is buildFolderBody (7.4)');
    const folderId = result.applied.writes.find((w) => w.kind === 'folder')?.id;
    assert.equal(plan.hevy.folderId, folderId, 'the folder id is recorded');
    const problems = [];
    sessions.forEach((session, i) => {
      const w = writes[i + 1];
      if (w.method !== 'POST' || w.path !== '/v1/routines') problems.push(`write ${i + 1} is ${w.method} ${w.path}`);
      problems.push(...checkRoutineBody(plan, session.key, w.body, { folderId, noteVersion: 1 }).map((x) => `${session.key}: ${x}`));
      const routineId = result.applied.writes.find((x) => x.kind === 'create' && x.title === session.title)?.id;
      if (plan.hevy.bindings[session.key]?.routineId !== routineId) problems.push(`${session.key}: binding not recorded`);
    });
    assertNoProblems('build: routine POST bodies against the plan file (7.4, 8.5, 10.1, 10.3)', problems);
    this.checkFakeAccount(plan);
  }

  /** The fake's account holds each routine as the plan wrote it, routine notes included (stored, not readable). */
  checkFakeAccount(plan) {
    const snap = this.fake.control.snapshot();
    const problems = [];
    for (const session of activeSessions(plan)) {
      const id = plan.hevy.bindings[session.key]?.routineId;
      const routine = snap.routines.find((r) => r.id === id);
      if (!routine) {
        problems.push(`${session.key}: routine ${id} not in the account`);
        continue;
      }
      if (routine.folder_id !== plan.hevy.folderId) problems.push(`${session.key}: in folder ${routine.folder_id}, plan folder ${plan.hevy.folderId}`);
      if (routine.title !== session.title) problems.push(`${session.key}: title ${routine.title}`);
    }
    assertNoProblems('the fake account after the write', problems);
  }

  /** The checks every saved version must pass, whatever wrote it. */
  checkPlan(plan, { label }) {
    const notes = this.lastSentNotes(plan);
    const problems = [...checkPoolSafety(plan, { notes }), ...checkLoadsOnGrid(plan)];
    if (isFullBodyPlan(plan) && plan.profile.planType === 'full_body') problems.push(...checkFullBody(plan));
    for (const session of activeSessions(plan)) {
      const managed = session.slots.filter((s) => s.managed);
      if (managed.length === 0) problems.push(`${session.key}: no managed exercise (C6)`);
      if (session.agreedCount !== managed.length && session.agreedCount !== session.slots.length) {
        problems.push(`${session.key}: agreedCount ${session.agreedCount}, ${managed.length} managed slots (C6)`);
      }
      if (typeof plan.profile.exercisesPerSession === 'number' && session.agreedCount !== plan.profile.exercisesPerSession
        && !plan.changelog.some((c) => ['MOVE', 'DROP', 'RESTRUCTURE'].some((k) => c.kind.includes(k)))) {
        problems.push(`${session.key}: agreedCount ${session.agreedCount}, the user agreed ${plan.profile.exercisesPerSession}`);
      }
    }
    assertNoProblems(`${label}: plan rules`, problems);
    this.checkPrivacy(label);
  }

  /** The notes Hevy holds per session and slot, from the fake's account. */
  lastSentNotes(plan) {
    if (!plan.hevy?.bindings) return {};
    const snap = this.fake.control.snapshot();
    const out = {};
    for (const session of activeSessions(plan)) {
      const routine = snap.routines.find((r) => r.id === plan.hevy.bindings[session.key]?.routineId);
      if (!routine) continue;
      out[session.key] = {};
      let cursor = 0;
      for (const slot of session.slots) {
        const at = routine.exercises.findIndex((e, i) => i >= cursor && e.exercise_template_id === slot.templateId);
        if (at === -1) continue;
        cursor = at + 1;
        out[session.key][slot.key] = routine.exercises[at].notes;
      }
    }
    return out;
  }

  /**
   * D-012 and 7.7 (13.3 `privacy`): no request the fake received holds the profile's free text or the key, and no
   * title names a reported injury region.
   */
  checkPrivacy(label) {
    const profile = this.profile;
    const texts = freeTexts(profile);
    const tokens = (this.script.sentinels ?? []).filter((t) => texts.some((x) => x.includes(t)));
    const regions = profile.injuries.map((i) => i.region.replace('_', ' '));
    const problems = [];
    for (const r of this.fake.requests) {
      const body = JSON.stringify(r.body ?? '');
      for (const t of tokens) if (body.includes(t)) problems.push(`${r.method} ${r.path} carries the free-text token ${t}`);
      for (const text of texts) if (text.length >= 12 && body.includes(text)) problems.push(`${r.method} ${r.path} carries profile free text`);
      if (body.includes(this.fake.key)) problems.push(`${r.method} ${r.path} carries the key`);
      const titles = [r.body?.routine?.title, r.body?.routine_folder?.title].filter(Boolean);
      for (const title of titles) {
        for (const region of regions) if (title.toLowerCase().includes(region)) problems.push(`title ${title} names the ${region}`);
      }
    }
    for (const file of this.state.listFiles('.')) {
      if (file.startsWith('.secrets/')) continue;
      if (this.state.readText(file).includes(this.fake.key)) problems.push(`${file} holds the key`);
    }
    assertNoProblems(`${label}: privacy (D-012, 7.7)`, problems);
  }

  // -------------------------------------------------------------------------------------------------------------
  // recalculate-plan (DESIGN.md 11.4), one simulated week at a time

  /** The behaviour for week `n` (1-based, counted from the plan's first week) with week numbers shifted (12.2). */
  behaviourFor(n) {
    const s = this.script.weeks ?? {};
    const shift = (w) => w - (n - 1);
    const b = { ...clone(s.behaviour ?? {}) };
    b.missWeeks = (s.missWeeks ?? []).filter((w) => w === n).map(shift);
    b.overCapWeeks = (s.overCapWeeks ?? []).filter((w) => w === n).map(shift);
    this.weekEdits ??= {};
    this.weekEdits[n] = (s.edits ?? []).filter((e) => e.week === n).map((e) => this.resolveEdit(e.op));
    b.edits = this.weekEdits[n].map(({ op }) => ({ week: shift(n), op }));
    if (s.stall) {
      b.stallFromWeek = shift(s.stall.fromWeek);
      b.stallWeeks = s.stall.weeks;
      b.stallTracks = this.stallTracks();
    }
    const pain = (s.painReports ?? []).find((p) => p.week === n);
    if (pain) b.painReport = { week: shift(pain.week), region: pain.region, quality: pain.quality };
    const override = (s.behaviourByWeek ?? {})[String(n)];
    if (override) Object.assign(b, clone(override));
    if (this.strength) b.strength = this.strength;
    if (this.carry) b.carry = this.carry;
    return b;
  }

  /**
   * A scripted in-app edit with entry names resolved against the routine as Hevy holds it now: `exerciseEntry` gives
   * `exercise` (the index of that entry's template in the session's routine), `templateEntry` gives `templateId`. A
   * note edit is remembered by slot, so the next write can be checked for the user's text (R-11-092).
   */
  resolveEdit(op) {
    const out = clone(op);
    const routineId = this.plan.hevy.bindings[op.session]?.routineId;
    const routine = this.fake.control.snapshot().routines.find((r) => r.id === routineId);
    const meta = { session: op.session, kind: op.op };
    if (out.exerciseEntry) {
      const templateId = designData().entries.get(out.exerciseEntry)?.hevy.templateId;
      const index = routine?.exercises.findIndex((e) => e.exercise_template_id === templateId) ?? -1;
      assert.ok(index >= 0, `edit: ${out.exerciseEntry} is not in session ${op.session}'s routine`);
      out.exercise = index;
      delete out.exerciseEntry;
    }
    if (out.templateEntry) {
      out.templateId = designData().entries.get(out.templateEntry)?.hevy.templateId;
      assert.ok(out.templateId, `edit: no template for ${out.templateEntry}`);
      delete out.templateEntry;
    }
    const exerciseIndex = out.op === 'moveExercise' ? out.from : out.exercise;
    if (routine && Number.isInteger(exerciseIndex)) meta.templateId = routine.exercises[exerciseIndex]?.exercise_template_id;
    if (out.op === 'swap') meta.toTemplate = out.templateId;
    if (out.op === 'updateRoutine') {
      meta.changes = clone(out.changes ?? [{ op: 'addSet', exercise: 0 }]);
      if (routine) meta.templateId = routine.exercises[meta.changes[0].exercise ?? 0]?.exercise_template_id;
    }
    if ((out.op === 'appendNote' || out.op === 'editNote') && routine) {
      const templateId = routine.exercises[out.exercise]?.exercise_template_id;
      const session = this.plan.prescription.sessions.find((s) => s.key === op.session);
      const slot = session.slots.find((s) => s.templateId === templateId);
      if (slot) {
        this.userNoteLines[op.session] ??= {};
        this.userNoteLines[op.session][slot.key] = [...(this.userNoteLines[op.session][slot.key] ?? []), ...out.text.split('\n')];
        meta.slot = slot.key;
      }
    }
    return { op: out, meta };
  }

  /**
   * 13.3 and R-11-092: every scripted in-app edit is classified as the design says and its effect shows after the run:
   * a deliberate edit (S3 `edit`, or S2 `mirror` when the next workout followed it) is adopted and kept in the write,
   * a note edit is merged (`note`) and the user's text survives; an edit the simulator skipped is not checked.
   */
  checkScriptedEdits(w) {
    const problems = [];
    const items = PersonaRun.reportItems(w.report);
    const answered = new Set(Object.keys(w.answers?.answers ?? {}).concat(Object.keys(w.answers?.reconcile ?? {})));
    const editEvents = w.events.filter((e) => e.type === 'edit');
    for (const { meta } of this.weekEdits?.[w.n] ?? []) {
      const event = editEvents.find((e) => e.op === meta.kind || e.op?.op === meta.kind);
      if (event?.skipped) continue;
      const mine = items.filter((i) => i.session === meta.session);
      const sessionAfter = w.after.prescription.sessions.find((s) => s.key === meta.session);
      const sessionBefore = w.before.prescription.sessions.find((s) => s.key === meta.session);
      const adoptedClasses = ['edit', 'mirror'];
      const expectItem = (kind, classes) => {
        const found = mine.filter((i) => i.kind === kind);
        if (found.length === 0) problems.push(`${meta.kind} in ${meta.session}: no ${kind} item in the report (${JSON.stringify(mine)})`);
        else if (!found.every((i) => classes.includes(i.class))) problems.push(`${meta.kind} in ${meta.session}: ${kind} classed ${found.map((i) => i.class)}, expected ${classes}`);
        return found;
      };
      const asked = (w.questions ?? []).concat(w.report.questions ?? []).filter((q) => q.session === meta.session || (q.sessions ?? []).includes(meta.session));
      if (meta.kind === 'moveExercise') expectItem('moved', adoptedClasses);
      if (meta.kind === 'swap') {
        expectItem('swap', adoptedClasses);
        if (asked.length === 0 && sessionAfter) {
          if (!sessionAfter.slots.some((s) => s.templateId === meta.toTemplate)) problems.push(`swap in ${meta.session}: ${meta.toTemplate} not adopted`);
          if (sessionAfter.slots.some((s) => s.templateId === meta.templateId)) problems.push(`swap in ${meta.session}: ${meta.templateId} still in the session`);
        }
      }
      const addsSet = meta.kind === 'addSet' || (meta.kind === 'updateRoutine' && meta.changes.some((c) => c.op === 'addSet'));
      if (meta.kind === 'updateRoutine' && meta.changes.some((c) => c.op === 'removeSet')) {
        expectItem('setRemoved', ['mirror']);
        if (!asked.some((q) => q.kind === 'removal')) problems.push(`Update Routine in ${meta.session}: a removed set raises the removal question (S2)`);
      }
      if (addsSet) {
        expectItem('setAdded', meta.kind === 'updateRoutine' ? ['mirror'] : adoptedClasses);
        const slotB = sessionBefore?.slots.find((s) => s.templateId === meta.templateId);
        const slotA = sessionAfter?.slots.find((s) => s.key === slotB?.key);
        const setsB = slotB ? w.before.prescription.tracks[slotB.trackId].rx : null;
        const setsA = slotA ? w.after.prescription.tracks[slotA.trackId].rx : null;
        const count = (rx) => (rx.backoff ? 1 + rx.backoff.sets : rx.sets);
        if (asked.length === 0 && setsB && setsA && count(setsA) !== count(setsB) + 1) {
          problems.push(`${meta.kind} in ${meta.session}: ${slotB.key} sets ${count(setsB)} -> ${count(setsA)}, the added set not adopted`);
        }
      }
      if (meta.kind === 'removeSet') expectItem('setRemoved', adoptedClasses);
      if (meta.kind === 'appendNote' || meta.kind === 'editNote') expectItem('exerciseNote', ['note']);
      if (asked.length > 0) this.editQuestions = [...(this.editQuestions ?? []), { week: w.n, edit: meta.kind, asked: asked.map((q) => q.kind), answered: asked.every((q) => answered.has(q.id)) }];
    }
    return problems;
  }

  /** The stalled lift: the script's entry id, resolved to its template on the plan. */
  stallTracks() {
    const spec = this.script.weeks.stall;
    const track = Object.values(this.plan.prescription.tracks).find((t) => t.entryId === spec.entryId && t.state !== 'RETIRED');
    assert.ok(track, `the stall's entry ${spec.entryId} is not in the plan`);
    this.stalledTemplate = track.templateId;
    return [track.templateId];
  }

  /**
   * Simulates week `n` from its first day; the run then happens on the next week's first day at `recalcHourUtc`
   * (default 09:00 UTC: after the build's 08:00 apply, so the plan's age at each run is a whole number of weeks, and
   * before that day's workout, as 12.2's timing needs).
   */
  simulateWeek(n, startMs) {
    const behaviour = this.behaviourFor(n);
    const result = simulate({
      fake: this.fake.control, plan: this.plan, behaviour, startDate: ymd(startMs), weeks: 1,
      seed: (this.script.weeks.seed ?? 1) * 100 + n,
    });
    const last = result.events.at(-1);
    assert.equal(last?.type, 'strength', 'a simulated week ends with the strength event (12.2)');
    this.strength = last.templates;
    this.carry = last.carry;
    const events = result.events.filter((e) => e.type !== 'strength').map((e) => ({ ...e, week: e.week === undefined ? n : e.week + (n - 1) }));
    this.events.push(...events);
    this.writeRecord(`week-${String(n).padStart(2, '0')}/events.json`, events);
    return events;
  }

  /** The option a scripted answer names, by id or by label; null when the script names none of the question's. */
  static optionOf(question, answer) {
    if (!answer) return null;
    const options = question.options ?? [];
    const ids = options.map((o) => (typeof o === 'string' ? o : o.id));
    if (answer.option && ids.includes(answer.option)) return answer.option;
    const byLabel = options.find((o) => typeof o === 'object' && o.label === answer.label);
    return byLabel?.id ?? null;
  }

  answerFor(list, kind) {
    return (list ?? []).find((a) => a.kind === kind || a.kind === '*');
  }

  /**
   * Builds answers.json for one run (5.4): reconcile questions, the check-in, profile changes, requests; then
   * recalc-preview until no question or proposal is left undecided (11.4 step 6).
   */
  async recalcPreview(n, runId, report) {
    const w = this.script.weeks.byWeek?.[String(n)] ?? {};
    const reconcile = {};
    for (const q of report.questions ?? []) {
      const a = this.answerFor(w.reconcile, q.kind) ?? this.answerFor(this.script.weeks.reconcile, q.kind);
      reconcile[q.id] = PersonaRun.optionOf(q, a) ?? q.recommended;
    }
    const answers = {
      schema: 'answers/1', planId: this.planId, runId, reconcile,
      checkin: { recovery: 'good', sessionsFelt: 'about_right', ...clone(this.script.weeks.checkin ?? {}), ...clone(w.checkin ?? {}) },
      answers: {}, decisions: {}, freeText: {},
    };
    const painEvents = this.events.filter((e) => e.type === 'pain' && e.week === n);
    if (painEvents.length > 0) {
      answers.checkin.pain = painEvents.map((e) => ({ region: e.region, status: 'new', quality: e.quality }));
    }
    if (w.profileChanges) answers.profileChanges = this.resolveProfileChanges(w.profileChanges);
    if (w.requests) answers.requests = this.resolveRequests(w.requests);
    if (this.plan.profile.goals.includes('lean') && report.bodyWeight?.trendCovered === false && !answers.checkin.bodyWeightTrend) {
      answers.checkin.bodyWeightTrend = 'flat';
    }
    let preview = null;
    const seen = { proposals: new Map(), questions: new Map() };
    for (let round = 0; round < MAX_ROUNDS; round += 1) {
      this.state.writeInbox('answers.json', answers);
      this.writeRecord(`week-${String(n).padStart(2, '0')}/answers-${round + 1}.json`, answers);
      const out = await this.cli(['recalc-preview', '--plan', this.planId, '--run', runId, '--answers', 'plans/_inbox/answers.json']);
      preview = out.data;
      this.writeRecord(`week-${String(n).padStart(2, '0')}/preview-${round + 1}.json`, preview);
      if (preview.pendingApply) break;
      for (const pr of preview.proposals ?? []) if (!seen.proposals.has(pr.id)) seen.proposals.set(pr.id, pr);
      for (const q of preview.questions ?? []) if (!seen.questions.has(q.id)) seen.questions.set(q.id, q);
      let added = false;
      for (const q of preview.questions ?? []) {
        if (Object.hasOwn(answers.answers, q.id) || Object.hasOwn(answers.reconcile, q.id)) continue;
        const a = this.answerFor(w.questions, q.kind) ?? this.answerFor(this.script.weeks.questions, q.kind);
        answers.answers[q.id] = PersonaRun.optionOf(q, a) ?? q.recommended ?? q.options?.[0]?.id;
        added = true;
      }
      for (const pr of preview.proposals ?? []) {
        if (pr.held || Object.hasOwn(answers.decisions, pr.id) || this.decided.get(pr.id)?.week === n) continue;
        const a = this.answerFor(w.proposals, pr.kind) ?? this.answerFor(this.script.weeks.proposals, pr.kind);
        const action = a?.action ?? 'accept';
        const passes = (id) => (pr.options ?? []).some((o) => o.id === id && o.validatorOk !== false);
        const wanted = a?.option ?? pr.recommended;
        const option = action === 'accept'
          ? (passes(wanted) ? wanted : (pr.options ?? []).find((o) => o.validatorOk !== false)?.id)
          : undefined;
        if (action === 'accept' && !option) {
          this.decided.set(pr.id, { week: n, kind: pr.kind, action: 'left open: no option passes the validator', options: pr.options });
          continue;
        }
        answers.decisions[pr.id] = option ? { action, option } : { action };
        this.decided.set(pr.id, { week: n, kind: pr.kind, action, option: option ?? null });
        added = true;
      }
      if (!added) break;
    }
    if (!preview.pendingApply && preview.kind !== 'none') {
      assert.equal(preview.validation?.passed, true,
        `week ${n}: recalc-preview still fails validation after every question was answered: ${JSON.stringify(preview.validation)} questions ${JSON.stringify(preview.questions)}`);
      assert.ok(preview.token, `week ${n}: no token after every question was answered: ${JSON.stringify(preview.questions)}`);
    }
    return { preview, answers, proposals: [...seen.proposals.values()], questions: [...seen.questions.values()] };
  }

  resolveProfileChanges(changes) {
    const out = clone(changes);
    if (out.injuries === '$add') out.injuries = [...this.plan.profile.injuries, ...changes.addInjuries];
    delete out.addInjuries;
    if (out.schedule === '$keepReliable') out.schedule = { ...this.plan.profile.schedule, days: changes.days };
    delete out.days;
    return out;
  }

  resolveRequests(requests) {
    return requests.map((r) => {
      if (r.kind === 'SWAP' && r.entry) {
        const slot = activeSessions(this.plan).flatMap((s) => s.slots).find((s) => s.entryId === r.entry);
        assert.ok(slot, `the swap request's entry ${r.entry} is not in the plan`);
        const out = { kind: 'SWAP', slot: slot.key, reason: r.reason };
        if (r.entryId) out.entryId = r.entryId;
        return out;
      }
      return clone(r);
    });
  }

  /**
   * One week of the plan: simulate it, run recalc-sync, answer, preview, apply, re-sync. Returns what the run did, for
   * the persona test's scenario assertions; the checks every week shares run here.
   */
  async week(n) {
    const firstMonday = Date.parse(this.script.weeks.startDate);
    const startMs = firstMonday + (n - 1) * 7 * DAY_MS;
    const events = this.simulateWeek(n, startMs);
    this.setClock(iso(startMs + 7 * DAY_MS + (this.script.weeks.recalcHourUtc ?? 9) * 3600 * 1000));
    const before = this.plan;
    const snapBefore = this.fake.control.snapshot();
    const sync = await this.readAll(['recalc-sync', '--plan', this.planId]);
    const report = sync.data;
    assert.ok(sync.requests.every((r) => r.method === 'GET'), `week ${n}: recalc-sync sent a write`);
    this.writeRecord(`week-${String(n).padStart(2, '0')}/recalc-sync.json`, report);
    const workouts = events.filter((e) => e.type === 'workout');
    const scripted = this.script.weeks.byWeek?.[String(n)] ?? {};
    const reportSomething = scripted.checkin || scripted.profileChanges || scripted.requests
      || events.some((e) => e.type === 'pain');
    if (report.nothingNew && !report.reentryDue && !reportSomething) {
      this.weeksRun = n;
      return { n, events, workouts, report, preview: null, answers: null, proposals: [], questions: [], applied: null,
        writes: [], before, after: before, resync: null, stopped: 'nothingNew' };
    }
    const { preview, answers, proposals, questions } = await this.recalcPreview(n, report.runId, report);
    let applied = null;
    let writes = [];
    if (preview.token) {
      const out = await this.applyRun(preview, `week-${String(n).padStart(2, '0')}/apply`);
      applied = out.applied;
      writes = out.writes;
    }
    const after = this.readPlan();
    if (after.header.version !== before.header.version) this.recordPlan(`week ${n}`);
    this.plan = after;
    this.checkWeek(n, { before, after, report, preview, workouts, writes, snapBefore });
    assertNoProblems(`week ${n}: in-app edits (13.3, R-11-092)`, this.checkScriptedEdits({ n, report, events, answers, questions, before, after }));
    const resync = await this.cli(['recalc-sync', '--plan', this.planId]);
    assert.ok(resync.requests.every((r) => r.method === 'GET'), `week ${n}: the re-run sent a write`);
    const pending = after.runtime.sync?.pendingWrites ?? [];
    if (pending.length === 0 && preview.token) {
      assert.equal(resync.data.nothingNew, true, `week ${n}: a re-run with nothing new is "nothing new" (13.3), got ${JSON.stringify(resync.data.questions)}`);
    }
    this.weeksRun = n;
    return { n, events, workouts, report, preview, answers, proposals, questions, applied, writes, before, after, resync: resync.data };
  }

  /** The checks every weekly run shares (13.3 "After every build and every weekly run"). */
  checkWeek(n, { before, after, report, preview, workouts, writes }) {
    const label = `week ${n}`;
    const problems = [];
    const listed = (report.workouts ?? []).filter((w) => w.transition === 'NEW').map((w) => w.id);
    for (const w of workouts) {
      if (!w.workoutId) continue;
      if (!listed.includes(w.workoutId)) problems.push(`workout ${w.workoutId} (${w.session}, ${w.date}) not reported NEW`);
      if (!after.runtime.ledger?.[w.workoutId] && preview.token) problems.push(`workout ${w.workoutId} not in the ledger`);
      if (before.runtime.ledger?.[w.workoutId]) problems.push(`workout ${w.workoutId} was already processed before this week`);
    }
    const earlier = Object.keys(before.runtime.ledger ?? {});
    for (const id of listed) if (earlier.includes(id)) problems.push(`workout ${id} reported NEW a second time (exactly once)`);
    if (preview.token && after.header.version === before.header.version && writes.length > 0) {
      problems.push('Hevy was written but no version was committed');
    }
    const sessionsWritten = new Map();
    for (const w of writes) {
      if (w.method !== 'PUT') continue;
      const id = w.path.split('/').at(-1);
      const key = Object.entries(after.hevy.bindings).find(([, b]) => b.routineId === id)?.[0];
      if (!key) {
        if (!Object.hasOwn(after.hevy.retired ?? {}, id)) problems.push(`PUT to ${id}, which no session is bound to`);
        continue;
      }
      sessionsWritten.set(key, w.body);
      const userNoteLines = this.userNoteLines[key] ?? {};
      for (const [slotKey, lines] of Object.entries(userNoteLines)) {
        const slot = after.prescription.sessions.find((s) => s.key === key)?.slots.find((s) => s.key === slotKey);
        const exercise = slot && w.body.routine.exercises.find((e) => e.exercise_template_id === slot.templateId);
        for (const line of lines) {
          if (exercise && !exercise.notes.includes(line)) problems.push(`${slotKey}: the user's note text "${line}" was not kept (R-11-092, 10.5)`);
        }
      }
      problems.push(...checkRoutineBody(after, key, w.body, { folderId: after.hevy.folderId, noteVersion: after.header.noteVersion, userNoteLines })
        .map((x) => `${key}: ${x}`));
    }
    if (after.header.version !== before.header.version) {
      if (!['prescription', 'state'].includes(after.header.kind)) problems.push(`version kind ${after.header.kind}`);
      if (after.header.kind === 'prescription' && after.header.noteVersion !== after.header.version) {
        problems.push(`a prescription version ${after.header.version} carries noteVersion ${after.header.noteVersion} (10.3)`);
      }
      if (after.header.kind === 'state' && after.header.noteVersion !== before.header.noteVersion) {
        problems.push(`a state version moved the routine-note label from v${before.header.noteVersion} to v${after.header.noteVersion} (10.3)`);
      }
      if (after.header.kind === 'prescription') {
        for (const session of activeSessions(after)) {
          if (!sessionsWritten.has(session.key) && !(after.runtime.sync?.pendingWrites ?? []).includes(session.key)
            && !(preview.warnings ?? []).some((x) => x.code === 'NOTE_AT_CAP' && x.session === session.key)
            && !(preview.writes ?? []).every((x) => x.session !== session.key)) {
            problems.push(`${session.key}: a prescription version must rename the label in every active routine (10.3)`);
          }
        }
      }
      if (after.header.verification !== 'verified' && writes.length > 0) problems.push(`read-back ${after.header.verification}`);
    }
    problems.push(...checkChangelogShapes(before, after));
    assertNoProblems(`${label}: shared checks`, problems);
    this.checkPlan(after, { label });
  }

  /**
   * [PRO 2.11]: the stall rule on one lift, read from its tracks over the weeks. `reached` is the first week whose
   * committed track shows `noProgress` at the threshold over at least `minSpanDays`; a STALL proposal must come by
   * then (or the track already holds one). `offered` lists the weeks a STALL for it was shown.
   */
  stallOutcome(weeks, templateId) {
    const { value } = designData();
    const rule = value('progression.stall');
    const lean = this.plan.profile.goals.includes('lean');
    const threshold = lean ? rule.exposuresLean : rule.exposures;
    const offered = [];
    let reached = null;
    let maxNoProgress = 0;
    for (const w of weeks) {
      const ids = Object.values(w.after.prescription.tracks).filter((t) => t.templateId === templateId).map((t) => t.trackId);
      if (w.proposals.some((p) => p.kind === 'STALL' && ids.includes(p.scope?.trackId))) offered.push(w.n);
      for (const id of ids) {
        const t = w.after.prescription.tracks[id];
        maxNoProgress = Math.max(maxNoProgress, t.counters?.noProgress ?? 0);
        const since = t.counters?.noProgressSince ? w.after.runtime.ledger?.[t.counters.noProgressSince]?.startTime : null;
        const span = since && t.lastExposureAt ? (Date.parse(t.lastExposureAt) - Date.parse(since)) / DAY_MS : 0;
        if (reached === null && (t.counters?.noProgress ?? 0) >= threshold && span >= rule.minSpanDays) reached = w.n;
      }
    }
    return { offered, reached, threshold, maxNoProgress };
  }

  /** Every item of one reconcile report, flattened with its session. */
  static reportItems(report) {
    return (report.routines ?? []).flatMap((r) => (r.items ?? []).map((item) => ({ ...item, session: r.session })));
  }
}

/**
 * 13.3 `dry-run-requests`: writeplan.json equals, request for request, what `apply --confirm` sends, the ids Hevy
 * returned filled in where `fills` names them.
 */
export function compareWritePlan(writePlan, writes, { folderId = null } = {}) {
  const problems = [];
  if (writePlan.requests.length !== writes.length) {
    problems.push(`writeplan.json lists ${writePlan.requests.length} requests, the fake received ${writes.length} writes`);
  }
  writePlan.requests.forEach((planned, i) => {
    const sent = writes[i];
    if (!sent) return;
    if (planned.method !== sent.method) problems.push(`request ${i}: ${planned.method} planned, ${sent.method} sent`);
    const pathMatches = planned.path === sent.path || (planned.path.includes('{') && sent.path.startsWith(planned.path.split('{')[0]));
    if (!pathMatches) problems.push(`request ${i}: path ${planned.path} planned, ${sent.path} sent`);
    const body = clone(planned.body);
    for (const fill of planned.fills ?? []) {
      if (fill.startsWith('routine.folder_id') && body.routine) {
        if (body.routine.folder_id !== null) problems.push(`request ${i}: a filled folder_id is null in writeplan.json (5.3)`);
        body.routine.folder_id = folderId;
      }
    }
    if (JSON.stringify(body) !== JSON.stringify(sent.body)) problems.push(`request ${i} (${planned.method} ${planned.path}): body differs from writeplan.json`);
  });
  return problems;
}

/** [PRO 2.3, 2.7, 2.8] directions of each changelog item against the tracks before and after. */
export function checkChangelogShapes(before, after) {
  const problems = [];
  if (after.header.version === before.header.version) return problems;
  for (const item of after.changelog) {
    const id = item.scope?.trackId;
    const was = id ? before.prescription.tracks[id] : null;
    const now = id ? after.prescription.tracks[id] : null;
    const harder = (a, b, t) => (t?.templateType === 'bodyweight_assisted' ? a < b : a > b);
    if (item.kind === 'LOAD_UP' && was && now && was.rx.load !== null && now.rx.load !== null && !harder(now.rx.load, was.rx.load, now)) {
      problems.push(`${id}: LOAD_UP from ${was.rx.load} to ${now.rx.load} is not harder`);
    }
    if (item.kind === 'LOAD_UP' && now?.method === 'double' && now.rx.target !== now.rx.repRange[0] && now.state !== 'RETIRED'
      && !after.changelog.some((c) => c.scope?.trackId === id && c !== item && c.kind !== 'LOAD_UP')) {
      problems.push(`${id}: LOAD_UP on a double track resets the target to the bottom of the range ([PRO 2.7]), got ${now.rx.target}`);
    }
    if (['LOAD_DOWN', 'LINEAR_RESET'].includes(item.kind) && was && now && was.rx.load !== null && now.rx.load !== null
      && !harder(was.rx.load, now.rx.load, now)) {
      problems.push(`${id}: ${item.kind} from ${was.rx.load} to ${now.rx.load} is not easier`);
    }
    if (item.kind === 'REPS_UP' && was && now && now.method === 'double' && was.rx.load === now.rx.load
      && !(now.rx.target > was.rx.target)) {
      problems.push(`${id}: REPS_UP from target ${was.rx.target} to ${now.rx.target}`);
    }
  }
  return problems;
}

export { designData };
