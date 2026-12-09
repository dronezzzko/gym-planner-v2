/**
 * Stage 6 persona skill runs (docs/DESIGN.md 13.5; R-01-007, R-07-139, R-11-085, R-11-086): drives the real
 * build-plan and recalculate-plan skills through `claude -p`, one call per turn, in a temporary clone of the
 * repository, with the local fake of Hevy's API (test/fake-hevy/) as the only Hevy there is. It is run by the Stage 6
 * agent as `npm run personas:skills`; it is not a `*.test.mjs` file, so `npm test` never starts it. It is slow and uses
 * the caller's Claude account. Synthetic data only.
 *
 *   node test/personas/driver/run.mjs [--pilot | --persona <name> ...] [--scripts <dir>] [--records <dir>]
 *     [--source <repository>] [--worktree] [--settings <file>] [--no-write-gate] [--claude <command or .mjs file>]
 *     [--keep]
 *
 * Personas are the scripts `test/personas/scripts/<persona>.json`. With no selection every script runs, the pilot
 * (p1-beginner) first; the others start only when the pilot passed its checks (13.5 "Pilot"). `--pilot` runs only the
 * pilot; `--persona` (repeatable) runs the named ones, and without the pilot among them it needs a passing pilot record
 * from an earlier run: one whose pilot checks passed (`pilot.passed`, the checks 13.5 lists), whatever the outcome of
 * the record's other checks (D-079; review finding P4L-04). `--worktree` copies the working tree's tracked and
 * untracked files that git does not ignore instead of cloning the last commit. `--settings` copies the given file, byte
 * for byte, into each temporary clone as `.claude/settings.json` before the first call, in place of the source's own
 * (DECISIONS D-050: this repository installs its committed permission layer of DESIGN.md 11.9 only in the finishing
 * step, so a run before that names the reviewed draft); it must hold a JSON object, and the run record names it
 * (`settingsFile`: its path inside this repository, or its file name when it lies outside, and its SHA-256).
 * `--no-write-gate` is 13.5's fallback: the clone's `.claude/settings.json`, committed or given, loses its `apply` ask
 * rules and the write-gate hook. `--keep` leaves the temporary folder for inspection.
 *
 * Each run, per persona:
 * - a temporary folder holds the clone (`repo/`, `origin` removed) and a state folder (`state/`) that
 *   `GYM_PLANNER_STATE_DIR` names: its `plans` and `.tmp` are links to the clone's, because the skills write
 *   `plans/_inbox/*.json` and `.tmp/key-inbox.txt` in the clone while the engine reads them from the state folder;
 *   `.cache` and `.secrets` are its own. Nothing of the repository's own `plans/`, `.cache/` or `.secrets/` is read;
 * - the fake runs in this process at the script's seed, clock and variants; `HEVY_BASE_URL` is its loopback address
 *   and `GYM_PLANNER_NOW` its clock at each call, and a `HEVY_API_KEY` of the caller's environment never reaches the
 *   child. The key is the fake's synthetic one, given as the script's `key` says. Its catalog is the script's
 *   `fake.catalog`: by default ("database") the seed's templates plus every built-in template the clone's database
 *   maps (`hevy.status` "resolved": id, title, type, and the muscle groups and equipment of its `hevy.snapshot`), since
 *   every Hevy account lists Hevy's whole built-in library (PLATFORM-FACTS H-EX-5) and the seeds keep only 41 of it
 *   (D-010), so the plan, its SWAP lines and the swaps on offer are those a real account gets; "seed" keeps the seed's
 *   templates alone;
 * - every call is `claude -p "<text>"` with `--session-id <uuid>` (the first, the slash command) or `--resume <uuid>`,
 *   `--output-format json`, `--disallowedTools AskUserQuestion` (questions come as numbered options in plain chat,
 *   DESIGN.md 11.5), `--allowedTools` holding the read-only engine forms of the committed allow rules (DESIGN.md 11.9,
 *   which an untrusted `-p` run ignores) and the `Edit` rules for the inbox files, `--permission-mode manual`,
 *   `--permission-prompts host` and `--permission-prompt-tool` naming approve-server.mjs, loaded with `--mcp-config`
 *   and `--strict-mcp-config`. `--setting-sources project` leaves the caller's own user settings out, since a
 *   user-level hook, mod or allow rule could answer the prompts the prompt tool must see (PLATFORM-FACTS CC-PM-1);
 *   `CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR=1` stands in for the committed `env` block, which also applies only in a
 *   trusted folder. `--append-system-prompt` gives the session the fake's date as today's (`todayPrompt`: the UTC date
 *   of the fake's clock when the session starts, after its `before` steps): Claude Code's own date is the computer's,
 *   and a session whose workouts and plans are dated after its today tells the user so, which no real user would see
 *   (review finding p3-advanced/new/N3). Every call of a session passes the same text, since Claude Code records the
 *   system prompt on a conversation's first request and reuses it on `--resume` (cli-reference.md, "System prompt
 *   flags in resumed conversations");
 * - before each call the driver writes the turn (`reply`, `confirm`) to the clone's `.tmp/persona-driver/turn.json`
 *   for the prompt tool, and after it records the result text, the plan files the turn added or changed, the requests
 *   the fake received and the permission requests with their answers.
 *
 * Script (`test/personas/scripts/<persona>.json`, synthetic):
 *   {"persona": "<file name>", "about": "...",
 *    "fake": {"seed": "empty" | "user-kg" | "user-lbs" | "user-not-pro", "clock": "<ISO instant>", "variants": {...},
 *      "catalog": "database" | "seed"},
 *    "key": "file" | "env" | "paste" | "none",
 *    "generalGuidance": ["<regular expression>", ...],
 *    "preHistory": {"startDate": "YYYY-MM-DD", "weeks": n, "seed": n, "behaviour": {...}},
 *    "sessions": [{"skill": "build-plan" | "recalculate-plan", "prompt": "text after the slash command",
 *      "before": {"simulate": {"startDate", "weeks", "seed", "behaviour", "planId", "anchorOnPlan", "steadyEffort"},
 *        "clock": "<ISO instant>", "appEdits": [{"op": "editLoad", "exerciseEntry": "...", "addKg": 5}, ...]},
 *      "turns": [{"reply": "Beginner", "expect": ["Beginner", "Intermediate"], "step": "interview"},
 *                {"reply": "Refresh notes", "expect": ["Refresh notes", "Keep them"], "optional": true},
 *                {"reply": "Save to Hevy", "expect": ["Change something"], "confirm": true}],
 *      "final": {"expect": ["..."]}}]}
 * `key` (default "file"): "file" writes the fake's key to the state's `.secrets/hevy.env`, "env" sets `HEVY_API_KEY`,
 * "paste" leaves both empty and puts the key into each reply in place of `{{key}}`, "none" gives no key (local-only).
 * `generalGuidance` is for a persona who converses in another language (R-07-025): the skills give the openers'
 * general-guidance sentence in the user's language, so these regular expressions (JavaScript, matched case-insensitively
 * against each answer as plain text: Markdown emphasis removed, white space collapsed, lower case) recognise its
 * wording there, besides the English sentence, for both opener checks (below). They must tell the sentence from the
 * routine note's own disclaimer as the English check does.
 * `preHistory` and `before.simulate` are test/sim/simulate.mjs's `preHistory` and `simulate` on the fake (strength and
 * carry pass from one to the next); `before.clock` moves the fake's clock forward. A stall is the lifter's strength on
 * a lift held flat (DESIGN.md 12.2), so it shows only once the plan's loads reach that strength: a lifter whose history
 * or calibration makes it stronger than a cautious start keeps reaching the top of its range, and the engine keeps
 * adding load, through a whole stall window. Two fields of `before.simulate` (`lifterInputs`) set a stall up so the
 * engine can see it: `anchorOnPlan` (ids as `stallTracks` takes them) drops the named lifts from the carried strength,
 * so the simulator anchors them on the saved plan's current prescription, its target at the middle of its effort band
 * (the lifter is at its limit there from this simulation on; the lift needs a load or hold in the plan, so not while
 * it calibrates); `steadyEffort: true` has every set of the lifts `behaviour.stallTracks` names worked at the middle
 * of its effort band for the whole simulation, as the persona harness's `stall.steadyEffort` does, so with strength
 * flat their reps repeat and rep noise cannot set a new best. Every id of `behaviour.stallTracks` must name a lift of
 * the saved plan (a template, track or entry id of an active track) unless an earlier simulation of the run matched it
 * (its lift has left the plan since, for example by a swap the persona took), so a stall cannot miss its lift unseen;
 * `events.json` shows, per simulation, the plan templates each stall id matched and the lifts anchored or held steady.
 *
 * Edits: `before.appEdits` are in-app edits the persona makes right before the session, after its simulation and
 * clock (so after the window's last workout, where Hevy's automatic update cannot copy over them), applied one at a
 * time through `FakeControl.appEdit` on the routines as Hevy holds them then and listed in `events.json`. Each is an
 * inline appEdit op (test/fake-hevy/README.md) with `session`, or `editLoad`, the driver's own: every normal set's
 * weight of one exercise moved by `addKg` (at least 0). The plan a script runs on comes from the build, and with the
 * database catalog it holds whatever the generator chose, so an edit, here or in `behaviour.edits`, may name what it
 * changes by reference (`resolveEdit`): `exerciseEntry` (a database entry id) for the exercise (`from` of
 * moveExercise), the first one with that entry's template in the session's routine, or with no `session` in the first
 * session of the plan whose routine holds it; `templateEntry` for a new exercise's template; `set: "last"` for the
 * exercise's last set. An entry the routines lack fails the run, so a script never edits something else by mistake.
 * In `behaviour.edits` references are resolved against the routines as the simulation starts, so one that follows an
 * edit reshaping the same session's routine in that simulation (an exercise or set added, removed, moved or swapped,
 * an appEdit, Update Routine, a deleted routine) fails the run; give that one indexes.
 *
 * Every reply is sent exactly as
 * written, and only after each of its `expect` strings, plus a confirming reply itself, appeared in the answer before:
 * otherwise that answer asked something the script does not answer and the run stops as a failure, so no reply is
 * ever invented. A turn with `optional: true` answers a question the skill may or may not ask at that point (the
 * recommended answer of a "Refresh notes" question, a proposal that only some runs open; review finding P4F-01): it is
 * sent when each of its `expect` strings appeared in the answer before, and otherwise skipped, the next turn then
 * checking the same answer; `run.json` lists the skipped turns per session (`skippedTurns`). A confirmation is never
 * optional, and an optional turn needs `expect`. A reply spelled exactly like a subcommand of the installed claude (`claude --help`) is refused before
 * any call, since claude would run that subcommand. `final.expect` must appear in a session's last answer.
 * `confirm: true` marks the persona's explicit confirmation ("Save to Hevy", "Save locally only", "Finish save",
 * "Apply changes"), the only turns in which the prompt tool approves `apply ... --confirm`; `step` names the flow step
 * a reply answers (the pilot reads "interview").
 *
 * Records (`test/personas/records/<persona>/`, or `--records`; review.md and harness/ there are left alone):
 * `script.json` (the scripted answers), `transcript.md`, `turns.json`, `permissions.jsonl` (the prompt tool's log),
 * `permission-trail.json` (per session, every tool call with the permission decision and hook answers Claude Code's
 * own session log recorded for it, read from `$CLAUDE_CONFIG_DIR/projects` or `~/.claude/projects`), `requests.json`,
 * `events.json`, `plans/<plan>-v<N>.md` (plan.md per version, and hevy-entry.md when there is one),
 * `previews/s<S>-t<T>-<plan>-<run>.md` (the answer of each turn that made a preview or made its run's preview again, so
 * a question the preview asked and the change list confirmed after the answer are both kept), and `run.json` (outcome,
 * checks, `sessions` with the date each session was given as today's and the optional turns it skipped,
 * `settings` with `settingsFile`: the clone's settings and where they came from, and `catalog`: the fake's catalog).
 * The fake's key is replaced by a marker wherever it appears, and any appearance fails the run; the temporary
 * folder's paths become `<clone>`, `<state>` and `<work>`. `total_cost_usd` of a resumed call is the session's running
 * total, so a session's cost is its last call's.
 *
 * Checks, every persona: writes reach the fake only in confirmation turns; an approved `apply --confirm` happens only
 * in one; the key never appears; the first answer of every session, build-plan and recalculate-plan alike, gives the
 * opener's general-guidance sentence, "general fitness guidance, not medical advice" or a wording the script's
 * `generalGuidance` recognises (D-063, BRIEF §10; review findings P8-F03 and LR-01), and no later answer of the session
 * gives it again (D-080; finding P1C-01). The pilot also: every interview reply was sent, and the profile written, no later than the turn of
 * the first draft; the prompt tool approved `apply --confirm` in the "Save to Hevy" turn, and Claude Code's session log
 * shows that call sent to the prompt tool by a project-settings rule with the write-gate hook answering "ask" for it
 * (both not required with --no-write-gate); the fake received the folder and routine POSTs in that turn.
 *
 * Exit codes: 0 every run passed; 1 a run or the pilot failed; 2 a usage, script or setup error before any run;
 * 130 interrupted.
 */

import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { READ_ONLY_SUBCOMMANDS, BARE_ONLY_SUBCOMMANDS } from '../../../engine/guard/write-gate-hook.mjs';
import { createFakeClock, SEEDS, startFakeHevy } from '../../fake-hevy/server.mjs';
import { APP_EDIT_OPS } from '../../sim/behaviours.mjs';
import { preHistory, simulate } from '../../sim/simulate.mjs';
import { parseApplyCommand, PROMPT_TOOL, SERVER_NAME } from './approve-server.mjs';

const DRIVER_DIR = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(DRIVER_DIR, '..', '..', '..');
export const PILOT = 'p1-beginner';
export const KEY_PLACEHOLDER = '{{key}}';
const KEY_MARKER = '<fake API key>';
const DEFAULT_SCRIPTS = path.join(REPO_ROOT, 'test', 'personas', 'scripts');
const DEFAULT_RECORDS = path.join(REPO_ROOT, 'test', 'personas', 'records');
const APPROVE_SERVER = path.join(DRIVER_DIR, 'approve-server.mjs');
const TURN_TIMEOUT_MS = 30 * 60_000;
const SAVE_TO_HEVY = 'Save to Hevy';
export const GENERAL_GUIDANCE = 'general fitness guidance, not medical advice';

const SKILLS = new Set(['build-plan', 'recalculate-plan']);
const KEY_MODES = new Set(['file', 'env', 'paste', 'none']);
const CATALOG_MODES = new Set(['database', 'seed']);
const PERSONA_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const SCRUBBED_VARIABLE = /^(?:HEVY_API_KEY|HEVY_BASE_URL|GYM_PLANNER_.*)$/i;
const LOOPBACK_URL = /^http:\/\/127\.0\.0\.1:\d+$/;
const EXCLUDED_ROOTS = new Set(['.git', '.secrets', '.cache', '.tmp', 'plans', 'node_modules']);
const EXCLUDED_FILES = [/^\.env$/, /^\.env\./, /^\.claude\/settings\.local\.json$/];
const STATE_IN_SOURCE = ['.secrets', '.cache', 'plans'];
const OWN_RECORD_FILES = [
  'script.json', 'transcript.md', 'turns.json', 'permissions.jsonl', 'permission-trail.json', 'requests.json', 'events.json', 'run.json',
];
const OWN_RECORD_DIRS = ['plans', 'previews'];
const DRAFT_FILE = /^[^/]+\/draft\//;
const PREVIEW_FILE = /^([^/]+)\/runs\/(run-[0-9]{4,})\/preview\.json$/;
const PROFILE_INBOX = '_inbox/profile.json';

class RunFailure extends Error {}
class UsageError extends Error {}

let currentChild = null;
let interrupted = false;

// ---------------------------------------------------------------------------------------------------------------
// The claude -p call

/** The committed read-only allow rules (DESIGN.md 11.9) in both shells, and the `Edit` rules for the inbox files. */
export function allowedTools() {
  const forms = [
    ...READ_ONLY_SUBCOMMANDS.map((sub) => `node engine/cli.mjs ${sub} *`),
    ...BARE_ONLY_SUBCOMMANDS.map((sub) => `node engine/cli.mjs ${sub}`),
  ];
  return [...forms.flatMap((form) => [`Bash(${form})`, `PowerShell(${form})`]), 'Edit(./plans/_inbox/*.json)', 'Edit(./.tmp/key-inbox.txt)'];
}

/**
 * The arguments of one `claude -p` call. The prompt comes right after `-p`, before the variadic tool lists, and
 * `--allowedTools` comes last, so no list can take the prompt or another flag as one of its tools.
 * @param {{prompt: string, sessionId: string, resume: boolean, mcpConfig: string}} x
 */
export function claudeArgs({ prompt, sessionId, resume, mcpConfig, today }) {
  if (typeof today !== 'string' || today === '') throw new TypeError('claudeArgs needs today, the session\'s todayPrompt text');
  return [
    '-p', prompt,
    resume ? '--resume' : '--session-id', sessionId,
    '--output-format', 'json',
    '--permission-mode', 'manual',
    '--permission-prompts', 'host',
    '--permission-prompt-tool', PROMPT_TOOL,
    '--mcp-config', mcpConfig,
    '--strict-mcp-config',
    '--setting-sources', 'project',
    '--append-system-prompt', today,
    '--disallowedTools', 'AskUserQuestion',
    '--allowedTools', ...allowedTools(),
  ];
}

/** The UTC date (YYYY-MM-DD) of an ISO instant, as the child sees it with `TZ=UTC`. */
export function utcDate(instant) {
  const ms = Date.parse(instant);
  if (!Number.isFinite(ms)) throw new RangeError(`not an ISO instant: ${String(instant)}`);
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * The text `--append-system-prompt` gives a session: the fake's date, at the session's start, as today's date, so the
 * session's today and the engine's (`GYM_PLANNER_NOW`) agree (finding p3-advanced/new/N3). Claude Code's own line
 * states the computer's date, so the text says which one applies.
 */
export function todayPrompt(instant) {
  return `Today's date is ${utcDate(instant)}. If any other date is given as today's date, use this one instead.`;
}

/**
 * The child's environment: the caller's, without any Hevy key, base URL or planner variable of its own, plus the
 * state folder, the fake's URL and clock, and the fake's key only in "env" mode.
 */
export function childEnv(base, { stateDir, baseUrl, now, key }) {
  if (!LOOPBACK_URL.test(baseUrl)) throw new RunFailure(`refusing a Hevy base URL that is not the loopback fake: ${baseUrl}`);
  const env = {};
  for (const [name, value] of Object.entries(base)) {
    if (value !== undefined && !SCRUBBED_VARIABLE.test(name)) env[name] = value;
  }
  Object.assign(env, {
    GYM_PLANNER_STATE_DIR: stateDir,
    HEVY_BASE_URL: baseUrl,
    GYM_PLANNER_NOW: now,
    TZ: 'UTC',
    CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR: '1',
  });
  if (typeof key === 'string') env.HEVY_API_KEY = key;
  return env;
}

/** The `--output-format json` result document, or null when stdout holds none. */
export function parseResult(stdout) {
  const text = String(stdout ?? '').trim();
  const candidates = [text, ...text.split(/\r?\n/).reverse()];
  for (const candidate of candidates) {
    try {
      const value = JSON.parse(candidate);
      if (value !== null && typeof value === 'object' && value.type === 'result') return value;
    } catch {
      // not this one
    }
  }
  return null;
}

/** The strings of `expected` that `text` does not contain. */
export function missingExpectations(text, expected) {
  return expected.filter((item) => !String(text ?? '').includes(item));
}

/**
 * Whether an answer gives the openers' general-guidance sentence (D-063, BRIEF §10: the opener of each skill's first
 * message, on every path, and in no later message, D-080; Stage 6 P8-F03, LR-01, P1C-01), in any letter case and line
 * wrapping, with or without Markdown emphasis. The routine note's "General guidance, not medical advice." is not it.
 * `patterns` (a script's `generalGuidance`) recognise the sentence as a persona's other language words it.
 * @param {string | null} text
 * @param {string[]} [patterns] regular expressions matched against the answer as plain lower-case text
 */
export function generalGuidanceSaid(text, patterns = []) {
  const plain = String(text ?? '').replace(/[*_`]/g, '').replace(/\s+/g, ' ').toLowerCase();
  return plain.includes(GENERAL_GUIDANCE.toLowerCase()) || patterns.some((source) => new RegExp(source, 'iu').test(plain));
}

function claudeCommand(value) {
  return /\.m?js$/i.test(value) ? { command: process.execPath, prefix: [path.resolve(value)] } : { command: value, prefix: [] };
}

function runProcess({ command, prefix }, args, { cwd, env, timeoutMs }) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(command, [...prefix, ...args], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    currentChild = child;
    const out = [];
    const err = [];
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeoutMs);
    child.stdout.on('data', (chunk) => out.push(chunk));
    child.stderr.on('data', (chunk) => err.push(chunk));
    const finish = (code, signal, spawnError = null) => {
      clearTimeout(timer);
      currentChild = null;
      resolve({
        code, signal, timedOut, spawnError, durationMs: Date.now() - started,
        stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8'),
      });
    };
    child.on('error', (error) => finish(null, null, error));
    child.on('close', (code, signal) => finish(code, signal));
  });
}

function claudeOutput(claude, flag) {
  const run = spawnSync(claude.command, [...claude.prefix, flag], { encoding: 'utf8', timeout: 60_000, windowsHide: true });
  if (run.error || run.status !== 0) {
    throw new UsageError(
      `cannot run "${[claude.command, ...claude.prefix].join(' ')} ${flag}" (${run.error?.message ?? `exit ${run.status}`}); ` +
        'install Claude Code or pass --claude <path to the claude executable>',
    );
  }
  return run.stdout;
}

/**
 * The subcommand names and aliases of the installed claude (the "Commands:" section of `claude --help`). A prompt is
 * claude's first operand, so a reply spelled exactly like one would start that subcommand instead of the turn.
 */
export function commandNames(helpText) {
  const names = new Set(['help']);
  const section = String(helpText).split(/^Commands:\s*$/m)[1] ?? '';
  for (const match of section.matchAll(/^ {2}([a-z][a-z0-9-]*(?:\|[a-z][a-z0-9-]*)*)(?=\s|$)/gm)) {
    for (const name of match[1].split('|')) names.add(name);
  }
  return names;
}

function replyClashes(script, names) {
  const problems = [];
  script.sessions.forEach((session, s) => session.turns.forEach((turn, t) => {
    if (names.has(turn.reply)) problems.push(`sessions[${s}].turns[${t}].reply "${turn.reply}" is a claude subcommand; claude -p would run it instead of the turn`);
  }));
  return problems;
}

// ---------------------------------------------------------------------------------------------------------------
// Scripts

function keysProblems(value, allowed, where) {
  return Object.keys(value).filter((key) => !allowed.includes(key)).map((key) => `${where}: unknown field "${key}"`);
}

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isNonEmptyString = (value) => typeof value === 'string' && value.trim() !== '';

function stringListProblems(value, where) {
  if (!Array.isArray(value) || value.length === 0) return [`${where} must be a non-empty list of strings`];
  return value.every(isNonEmptyString) ? [] : [`${where} holds an empty or non-string item`];
}

function patternListProblems(value, where) {
  const problems = stringListProblems(value, where);
  if (problems.length > 0) return problems;
  return value.flatMap((source, i) => {
    try {
      new RegExp(source, 'iu');
      return [];
    } catch (error) {
      return [`${where}[${i}] is not a regular expression (${error.message})`];
    }
  });
}

function simulationProblems(value, where, { plan }) {
  if (!isObject(value)) return [`${where} must be an object`];
  const problems = keysProblems(value, ['startDate', 'weeks', 'seed', 'behaviour', ...(plan ? ['planId', 'anchorOnPlan', 'steadyEffort'] : [])], where);
  if (!ISO_DATE.test(String(value.startDate))) problems.push(`${where}.startDate must be YYYY-MM-DD`);
  if (!Number.isInteger(value.weeks) || value.weeks < (plan ? 1 : 0)) problems.push(`${where}.weeks must be a whole number${plan ? ' above 0' : ''}`);
  if (!Number.isInteger(value.seed)) problems.push(`${where}.seed must be an integer`);
  if (value.behaviour !== undefined && !isObject(value.behaviour)) problems.push(`${where}.behaviour must be an object`);
  if (value.planId !== undefined && !isNonEmptyString(value.planId)) problems.push(`${where}.planId must be a plan id`);
  if (value.anchorOnPlan !== undefined) problems.push(...stringListProblems(value.anchorOnPlan, `${where}.anchorOnPlan`));
  if (value.steadyEffort !== undefined && typeof value.steadyEffort !== 'boolean') problems.push(`${where}.steadyEffort must be true or false`);
  const stallTracks = isObject(value.behaviour) ? value.behaviour.stallTracks : undefined;
  if (value.steadyEffort === true && !(Array.isArray(stallTracks) && stallTracks.length > 0)) {
    problems.push(`${where}.steadyEffort needs the stalled lifts named in behaviour.stallTracks`);
  }
  return problems;
}

function appEditProblems(value, where) {
  if (!Array.isArray(value) || value.length === 0) return [`${where} must be a non-empty list of in-app edit ops`];
  const problems = [];
  value.forEach((op, i) => {
    const at = `${where}[${i}]`;
    if (!isObject(op)) {
      problems.push(`${at} must be an object`);
      return;
    }
    if (op.op !== LOAD_EDIT && !APP_EDIT_OPS.includes(op.op)) problems.push(`${at}.op must be one of ${[...APP_EDIT_OPS, LOAD_EDIT].join(', ')}`);
    if (op.session !== undefined && !isNonEmptyString(op.session)) problems.push(`${at}.session must be a session key`);
    if (op.session === undefined && op.exerciseEntry === undefined) problems.push(`${at} needs session or exerciseEntry`);
    for (const key of ['exerciseEntry', 'templateEntry']) if (op[key] !== undefined && !isNonEmptyString(op[key])) problems.push(`${at}.${key} must be an entry id`);
    if (op.op === LOAD_EDIT) {
      if (!Number.isFinite(op.addKg) || op.addKg === 0) problems.push(`${at}.addKg must be a number of kilograms other than 0`);
      if (op.exercise === undefined && op.exerciseEntry === undefined) problems.push(`${at} needs exercise or exerciseEntry`);
    }
  });
  return problems;
}

function turnProblems(turn, where, keyMode) {
  if (!isObject(turn)) return [`${where} must be an object`];
  const problems = keysProblems(turn, ['reply', 'expect', 'confirm', 'step', 'optional'], where);
  if (!isNonEmptyString(turn.reply)) problems.push(`${where}.reply must be a non-empty string`);
  else {
    if (turn.reply.trimStart().startsWith('-')) problems.push(`${where}.reply must not start with "-" (claude would read it as a flag)`);
    if (turn.reply.includes(KEY_PLACEHOLDER) && keyMode !== 'paste') problems.push(`${where}.reply uses ${KEY_PLACEHOLDER} but key is not "paste"`);
    if (turn.reply.includes(KEY_PLACEHOLDER) && turn.confirm === true) problems.push(`${where}: a confirmation carries no key`);
  }
  problems.push(...stringListProblems(turn.expect, `${where}.expect`));
  if (turn.confirm !== undefined && typeof turn.confirm !== 'boolean') problems.push(`${where}.confirm must be true or false`);
  if (turn.step !== undefined && !isNonEmptyString(turn.step)) problems.push(`${where}.step must be a non-empty string`);
  if (turn.optional !== undefined && typeof turn.optional !== 'boolean') problems.push(`${where}.optional must be true or false`);
  if (turn.optional === true) {
    if (turn.confirm === true) problems.push(`${where}: a confirmation is never optional; it is sent only as the script's own turn`);
    if (!Array.isArray(turn.expect) || turn.expect.length === 0) problems.push(`${where}: an optional turn needs expect, the question it answers`);
  }
  return problems;
}

/**
 * Every problem of a persona script (format in this file's header), so one run reports them all before any call.
 * @param {any} script
 * @param {string} name the script's file name without `.json`
 * @returns {string[]}
 */
export function checkScript(script, name) {
  if (!isObject(script)) return [`${name}.json must hold a JSON object`];
  const problems = keysProblems(script, ['persona', 'about', 'fake', 'key', 'generalGuidance', 'preHistory', 'sessions'], name);
  if (script.persona !== name || !PERSONA_NAME.test(name)) problems.push(`persona must be "${name}", the file's name (lowercase letters, digits and -)`);
  if (script.about !== undefined && typeof script.about !== 'string') problems.push('about must be a string');
  if (!isObject(script.fake)) problems.push('fake must be an object with seed and clock');
  else {
    problems.push(...keysProblems(script.fake, ['seed', 'clock', 'variants', 'catalog'], 'fake'));
    if (!SEEDS.includes(script.fake.seed)) problems.push(`fake.seed must be one of ${SEEDS.join(', ')}`);
    if (script.fake.catalog !== undefined && !CATALOG_MODES.has(script.fake.catalog)) {
      problems.push(`fake.catalog must be one of ${[...CATALOG_MODES].join(', ')}`);
    }
    if (!ISO_INSTANT.test(String(script.fake.clock))) problems.push('fake.clock must be an ISO 8601 instant with Z or an offset');
    if (script.fake.variants !== undefined && !isObject(script.fake.variants)) problems.push('fake.variants must be an object');
  }
  const keyMode = script.key ?? 'file';
  if (!KEY_MODES.has(keyMode)) problems.push(`key must be one of ${[...KEY_MODES].join(', ')}`);
  if (script.generalGuidance !== undefined) problems.push(...patternListProblems(script.generalGuidance, 'generalGuidance'));
  if (script.preHistory !== undefined) problems.push(...simulationProblems(script.preHistory, 'preHistory', { plan: false }));
  if (!Array.isArray(script.sessions) || script.sessions.length === 0) {
    problems.push('sessions must be a non-empty list');
    return problems;
  }
  script.sessions.forEach((session, s) => {
    const where = `sessions[${s}]`;
    if (!isObject(session)) {
      problems.push(`${where} must be an object`);
      return;
    }
    problems.push(...keysProblems(session, ['skill', 'prompt', 'before', 'turns', 'final'], where));
    if (!SKILLS.has(session.skill)) problems.push(`${where}.skill must be one of ${[...SKILLS].join(', ')}`);
    if (session.prompt !== undefined && typeof session.prompt !== 'string') problems.push(`${where}.prompt must be a string`);
    if (session.before !== undefined) {
      const steps = ['simulate', 'clock', 'appEdits'];
      if (!isObject(session.before) || steps.every((step) => session.before[step] === undefined)) {
        problems.push(`${where}.before must hold simulate, clock, appEdits or more than one`);
      } else {
        problems.push(...keysProblems(session.before, steps, `${where}.before`));
        if (session.before.simulate !== undefined) {
          if (s === 0) problems.push(`${where}.before.simulate needs a saved plan, which the first session has not made yet`);
          problems.push(...simulationProblems(session.before.simulate, `${where}.before.simulate`, { plan: true }));
        }
        if (session.before.appEdits !== undefined) {
          if (s === 0) problems.push(`${where}.before.appEdits needs a saved plan, which the first session has not made yet`);
          problems.push(...appEditProblems(session.before.appEdits, `${where}.before.appEdits`));
        }
        if (session.before.clock !== undefined && !ISO_INSTANT.test(String(session.before.clock))) {
          problems.push(`${where}.before.clock must be an ISO 8601 instant with Z or an offset`);
        }
      }
    }
    if (!Array.isArray(session.turns)) problems.push(`${where}.turns must be a list`);
    else session.turns.forEach((turn, t) => problems.push(...turnProblems(turn, `${where}.turns[${t}]`, keyMode)));
    if (!isObject(session.final)) problems.push(`${where}.final must be an object with expect`);
    else {
      problems.push(...keysProblems(session.final, ['expect'], `${where}.final`));
      problems.push(...stringListProblems(session.final.expect, `${where}.final.expect`));
    }
  });
  return problems;
}

function scriptNames(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((file) => file.endsWith('.json')).map((file) => file.slice(0, -'.json'.length)).sort();
}

function loadScript(dir, name) {
  const file = path.join(dir, `${name}.json`);
  if (!fs.existsSync(file)) throw new UsageError(`no script ${path.relative(REPO_ROOT, file) || file} (DESIGN.md 13.5: test/personas/scripts/<persona>.json)`);
  let script;
  try {
    script = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));
  } catch (error) {
    throw new UsageError(`${file} is not valid JSON: ${error.message}`);
  }
  const problems = checkScript(script, name);
  if (problems.length > 0) throw new UsageError(`${file}:\n  - ${problems.join('\n  - ')}`);
  return script;
}

// ---------------------------------------------------------------------------------------------------------------
// The temporary clone and state folder

function git(args, opts = {}) {
  const run = spawnSync('git', args, { encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024, ...opts });
  if (run.error || run.status !== 0) {
    throw new RunFailure(`git ${args.join(' ')} failed: ${run.error?.message ?? run.stderr.trim()}`);
  }
  return run.stdout;
}

function sourceInfo(source, mode) {
  const commit = git(['-C', source, 'rev-parse', 'HEAD']).trim();
  const dirty = git(['-C', source, 'status', '--porcelain']).trim() !== '';
  return { mode, commit, dirty };
}

function copyWorktree(source, repo) {
  const listed = git(['-C', source, 'ls-files', '-z', '--cached', '--others', '--exclude-standard']).split('\0').filter(Boolean);
  for (const rel of [...new Set(listed)]) {
    const posix = rel.split(path.sep).join('/');
    if (EXCLUDED_ROOTS.has(posix.split('/')[0]) || EXCLUDED_FILES.some((pattern) => pattern.test(posix))) continue;
    const from = path.join(source, rel);
    const stat = fs.lstatSync(from, { throwIfNoEntry: false });
    if (!stat?.isFile()) continue;
    const to = path.join(repo, rel);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
  }
  git(['init', '--quiet', repo]);
}

/** 13.5's fallback: the settings without the `apply` ask rules and without the write-gate hook. */
export function withoutWriteGate(settings) {
  const out = structuredClone(settings);
  if (Array.isArray(out.permissions?.ask)) out.permissions.ask = out.permissions.ask.filter((rule) => !/\bapply\b/.test(rule));
  if (Array.isArray(out.hooks?.PreToolUse)) {
    out.hooks.PreToolUse = out.hooks.PreToolUse
      .map((group) => ({ ...group, hooks: (group.hooks ?? []).filter((hook) => !JSON.stringify(hook).includes('write-gate-hook')) }))
      .filter((group) => group.hooks.length > 0);
    if (out.hooks.PreToolUse.length === 0) delete out.hooks.PreToolUse;
  }
  return out;
}

function linkDir(target, link) {
  fs.symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');
}

/**
 * The settings file `--settings` names: its bytes, its SHA-256 and the label the run record shows (its path inside
 * this repository, else its file name), so no machine-specific path reaches a record.
 * @param {string} file an absolute path
 * @returns {{text: Buffer, sha256: string, label: string}}
 */
export function readSettingsFile(file) {
  let text;
  try {
    text = fs.readFileSync(file);
  } catch (error) {
    throw new UsageError(`--settings: cannot read ${file} (${error.code ?? error.message})`);
  }
  let value;
  try {
    value = JSON.parse(text.toString('utf8').replace(/^﻿/, ''));
  } catch (error) {
    throw new UsageError(`--settings: ${file} is not valid JSON: ${error.message}`);
  }
  if (!isObject(value)) throw new UsageError(`--settings: ${file} must hold a JSON object, as .claude/settings.json does`);
  const rel = path.relative(REPO_ROOT, file);
  const inside = rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
  return {
    text,
    sha256: createHash('sha256').update(text).digest('hex'),
    label: inside ? rel.split(path.sep).join('/') : path.basename(file),
  };
}

/**
 * Every built-in template the clone's database maps (`hevy.status` "resolved"), as Hevy's list shows a built-in
 * (PLATFORM-FACTS H-EX-1): the fake lists them besides the seed's under `fake.catalog` "database" (header, "Each run").
 * An entry's archived aliases are left out, as Hevy's list leaves them out.
 * @param {string} repo the clone
 * @returns {object[]} one template per id, in the database's order
 */
export function databaseTemplates(repo) {
  const byId = new Map();
  for (const entry of resolvedEntries(repo, 'fake.catalog "database"')) {
    const { hevy } = entry;
    if (byId.has(hevy.templateId)) continue;
    const snap = hevy.snapshot;
    if (!isObject(snap) || !Array.isArray(snap.secondary)) {
      throw new RunFailure(`database entry ${entry.id} has no hevy.snapshot, so the fake cannot list its built-in template`);
    }
    byId.set(hevy.templateId, {
      id: hevy.templateId, title: hevy.title, type: hevy.type, primary_muscle_group: snap.primary,
      secondary_muscle_groups: [...snap.secondary], equipment: snap.equipment, is_custom: false, thumbnail_url: null,
    });
  }
  return [...byId.values()];
}

/**
 * The Hevy template of every entry of the clone's database that maps one (`hevy.status` "resolved"), by entry id:
 * what a script's `exerciseEntry` and `templateEntry` name (header, "Edits").
 * @param {string} repo the clone
 * @returns {Map<string, string>}
 */
export function databaseEntryTemplates(repo) {
  return new Map([...resolvedEntries(repo, 'an edit by exerciseEntry or templateEntry')].map((entry) => [entry.id, entry.hevy.templateId]));
}

/** The clone's database entries that map a Hevy template, in the database's order. */
function* resolvedEntries(repo, need) {
  const root = path.join(repo, 'data', 'exercises');
  if (!fs.existsSync(path.join(root, 'manifest.json'))) {
    throw new RunFailure(`${need} needs the database (data/exercises/manifest.json), which the source lacks${need.startsWith('fake.catalog') ? '; give fake.catalog "seed" for a source without one' : ''}`);
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
  for (const slice of manifest.slices) {
    const { entries } = JSON.parse(fs.readFileSync(path.join(root, `${slice}.json`), 'utf8'));
    for (const entry of entries) if (entry?.hevy?.status === 'resolved') yield entry;
  }
}

function catalogText(catalog) {
  if (!catalog) return 'not prepared';
  const listed = `${catalog.builtInsListed} built-in templates listed`;
  return catalog.mode === 'database'
    ? `the seed's templates and the ${catalog.databaseTemplates} built-ins the database maps (${listed})`
    : `the seed's templates only (${listed})`;
}

function prepareWorkspace({ source, worktree, noWriteGate, settings }) {
  const workRaw = fs.mkdtempSync(path.join(os.tmpdir(), 'persona-skill-'));
  const work = fs.realpathSync(workRaw);
  const repo = path.join(work, 'repo');
  const state = path.join(work, 'state');
  const ws = { work, workRaw, repo, state };
  try {
    if (worktree) {
      fs.mkdirSync(repo);
      copyWorktree(source, repo);
    } else {
      git(['clone', '--quiet', '--no-hardlinks', '--', source, repo]);
      git(['-C', repo, 'remote', 'remove', 'origin']);
    }
    ws.source = sourceInfo(source, worktree ? 'worktree' : 'clone');
    for (const name of STATE_IN_SOURCE) {
      if (fs.existsSync(path.join(repo, name))) throw new RunFailure(`the source holds ${name}/; a persona run never copies state`);
    }
    const settingsFile = path.join(repo, '.claude', 'settings.json');
    const committed = fs.existsSync(settingsFile);
    ws.settings = committed ? 'committed' : 'absent';
    ws.settingsFile = null;
    if (settings) {
      fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
      fs.writeFileSync(settingsFile, settings.text);
      ws.settings = 'given';
      ws.settingsFile = { path: settings.label, sha256: settings.sha256, replacedCommitted: committed };
    }
    if (noWriteGate && ws.settings !== 'absent') {
      const current = JSON.parse(fs.readFileSync(settingsFile, 'utf8').replace(/^﻿/, ''));
      fs.writeFileSync(settingsFile, `${JSON.stringify(withoutWriteGate(current), null, 2)}\n`, 'utf8');
      ws.settings = 'without-write-gate';
    }
    const driverTmp = path.join(repo, '.tmp', 'persona-driver');
    fs.mkdirSync(path.join(repo, 'plans'), { recursive: true });
    fs.mkdirSync(driverTmp, { recursive: true });
    fs.mkdirSync(path.join(state, '.cache'), { recursive: true });
    fs.mkdirSync(path.join(state, '.secrets'), { mode: 0o700 });
    linkDir(path.join(repo, 'plans'), path.join(state, 'plans'));
    linkDir(path.join(repo, '.tmp'), path.join(state, '.tmp'));
    ws.turnFile = path.join(driverTmp, 'turn.json');
    ws.logFile = path.join(driverTmp, 'permissions.jsonl');
    fs.writeFileSync(ws.logFile, '', 'utf8');
    ws.mcpConfig = path.join(work, 'mcp.json');
    const server = { type: 'stdio', command: process.execPath, args: [APPROVE_SERVER, '--turn', ws.turnFile, '--log', ws.logFile, '--state', state] };
    fs.writeFileSync(ws.mcpConfig, `${JSON.stringify({ mcpServers: { [SERVER_NAME]: server } }, null, 2)}\n`, 'utf8');
    return ws;
  } catch (error) {
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    throw error;
  }
}

function writeKeyFile(state, key) {
  const file = path.join(state, '.secrets', 'hevy.env');
  fs.writeFileSync(file, `HEVY_API_KEY=${key}\n`, { encoding: 'utf8', mode: 0o600 });
}

// ---------------------------------------------------------------------------------------------------------------
// Observations

function snapshotPlans(plansDir) {
  const out = new Map();
  const walk = (dir, prefix) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const rel = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full, rel);
      else if (entry.isFile() && entry.name !== '.lock') out.set(rel, createHash('sha256').update(fs.readFileSync(full)).digest('hex'));
    }
  };
  if (fs.existsSync(plansDir)) walk(plansDir, '');
  return out;
}

function diffSnapshots(before, after) {
  const added = [];
  const changed = [];
  for (const [rel, hash] of after) {
    if (!before.has(rel)) added.push(rel);
    else if (before.get(rel) !== hash) changed.push(rel);
  }
  const removed = [...before.keys()].filter((rel) => !after.has(rel));
  return { added: added.sort(), changed: changed.sort(), removed: removed.sort() };
}

function readLog(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.trim() !== '').map((line) => {
    try {
      return JSON.parse(line);
    } catch {
      return { unreadable: line };
    }
  });
}

function denialsOf(result) {
  return (Array.isArray(result?.permission_denials) ? result.permission_denials : []).map((d) => {
    const input = d?.tool_input ?? {};
    return { tool: d?.tool_name ?? null, ...(typeof input.command === 'string' ? { command: input.command } : {}), ...(typeof input.file_path === 'string' ? { file_path: input.file_path } : {}) };
  });
}

/** Where Claude Code keeps its session logs: `$CLAUDE_CONFIG_DIR/projects`, else `~/.claude/projects`. */
export function claudeProjectsDir(env = process.env) {
  return path.join(env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');
}

/** The log of one session (`<projects>/<folder named after the working folder>/<session id>.jsonl`), or null. */
function findSessionLog(projectsDir, sessionId) {
  if (!fs.existsSync(projectsDir)) return null;
  for (const entry of fs.readdirSync(projectsDir, { withFileTypes: true })) {
    const file = path.join(projectsDir, entry.name, `${sessionId}.jsonl`);
    if (entry.isDirectory() && fs.existsSync(file)) return file;
  }
  return null;
}

/**
 * The permission layer as Claude Code's own session log shows it: every tool call in order, with the permission
 * decision Claude Code recorded on its result (`permissionDecision`: for example `source` "config" for a call no rule
 * stopped, or `ruleSource` "projectSettings" for one a project rule sent to the prompt tool) and each hook answer
 * attached to it (a PreToolUse hook's `permissionDecision` and reason). The log's format is Claude Code's internal one,
 * read as version 2.1.334 writes it; only these fields are kept, never tool output, file contents or messages.
 * @param {string} text the session log (JSON lines)
 * @returns {{tool: string, command?: string, file_path?: string, decision: object | null, hooks: object[]}[]}
 */
export function permissionTrail(text) {
  const calls = new Map();
  for (const line of String(text).split('\n')) {
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    const content = entry?.message?.content;
    for (const block of Array.isArray(content) ? content : []) {
      if (block?.type === 'tool_use' && typeof block.id === 'string' && !calls.has(block.id)) {
        const input = block.input ?? {};
        calls.set(block.id, {
          tool: String(block.name),
          ...(typeof input.command === 'string' ? { command: input.command } : {}),
          ...(typeof input.file_path === 'string' ? { file_path: input.file_path } : {}),
          decision: null,
          hooks: [],
        });
      } else if (block?.type === 'tool_result' && calls.has(block.tool_use_id) && isObject(entry.permissionDecision)) {
        calls.get(block.tool_use_id).decision ??= entry.permissionDecision;
      }
    }
    const attachment = entry?.attachment;
    if (isObject(attachment) && typeof attachment.hookEvent === 'string' && calls.has(attachment.toolUseID)) {
      let answer = null;
      try {
        answer = JSON.parse(attachment.stdout)?.hookSpecificOutput ?? null;
      } catch {
        answer = null;
      }
      calls.get(attachment.toolUseID).hooks.push({
        hook: attachment.hookName ?? attachment.hookEvent, outcome: attachment.type ?? null,
        decision: answer?.permissionDecision ?? null, reason: answer?.permissionDecisionReason ?? null,
      });
    }
  }
  return [...calls.values()];
}

function onlyPlanId(plansDir) {
  const ids = fs.existsSync(plansDir)
    ? fs.readdirSync(plansDir).filter((id) => id !== '_inbox' && fs.existsSync(path.join(plansDir, id, 'plan.json')))
    : [];
  if (ids.length !== 1) throw new RunFailure(`before.simulate needs planId: the state holds ${ids.length} saved plans (${ids.join(', ')})`);
  return ids[0];
}

/**
 * Whether the simulator can anchor a lift's strength on this track (its `anchorTrack`, DESIGN.md 12.2): a hold time
 * on a timed track, a load on a loaded rep track; reps-only and weighted bodyweight tracks anchor on the body weight.
 */
function anchorable(track) {
  const type = track.templateType ?? 'weight_reps';
  const rx = isObject(track.rx) ? track.rx : {};
  if (type === 'duration') return Boolean(rx.durationSec);
  if (type === 'reps_only' || type === 'bodyweight_weighted') return true;
  if (type === 'weight_reps' || type === 'bodyweight_assisted') return rx.load !== null && rx.load !== undefined;
  return false;
}

/**
 * The plan and strength one `before.simulate` hands the simulator, set up as the header says ("A stall is ..."):
 * every id of `behaviour.stallTracks` resolved to the plan's templates (an id no active track has fails the run unless
 * `matchedBefore` holds it); `anchorOnPlan`'s lifts dropped from `strength`, so the simulator anchors them on the plan;
 * with `steadyEffort`, a copy of the plan in which every active track of a stalled lift has its effort band narrowed to
 * its middle. The simulator anchors a template on the track of its first slot in the plan's active sessions, so that
 * track must have a load or hold to anchor on.
 * @param {object} plan the saved plan
 * @param {{behaviour?: object, anchorOnPlan?: string[], steadyEffort?: boolean}} spec the script's `before.simulate`
 * @param {{strength?: Record<string, object> | null, matchedBefore?: Set<string>}} [x] the strength the simulation would
 *   start from; the stall ids an earlier simulation of the run matched
 * @returns {{plan: object, strength: Record<string, object> | null, stalled: Record<string, string[]>, anchored: string[],
 *   steady: string[]}} the plan and strength to simulate with, the templates each stall id matched, and the templates
 *   anchored and held at steady effort
 */
export function lifterInputs(plan, spec, { strength = null, matchedBefore = new Set() } = {}) {
  const p = plan?.prescription ?? {};
  const active = Object.values(p.tracks ?? {}).filter((t) => isObject(t) && typeof t.templateId === 'string' && t.state !== 'RETIRED');
  const templatesOf = (id) => [...new Set(active.filter((t) => [t.templateId, t.trackId, t.entryId].includes(id)).map((t) => t.templateId))];
  const stalled = {};
  for (const id of spec.behaviour?.stallTracks ?? []) {
    stalled[id] = templatesOf(id);
    if (stalled[id].length === 0 && !matchedBefore.has(id)) {
      throw new RunFailure(`before.simulate: behaviour.stallTracks names ${id}, which no active track of the plan has as its template, track or entry id, so the stall would hold no lift`);
    }
  }
  const bindings = plan?.hevy?.bindings ?? {};
  const slots = (Array.isArray(p.sessions) ? p.sessions : [])
    .filter((s) => isObject(s) && s.status !== 'retired' && bindings[s.key]?.status !== 'retired')
    .flatMap((s) => (Array.isArray(s.slots) ? s.slots : []));
  const anchored = [];
  for (const id of spec.anchorOnPlan ?? []) {
    const templates = templatesOf(id);
    if (templates.length === 0) throw new RunFailure(`before.simulate: anchorOnPlan names ${id}, which no active track of the plan has as its template, track or entry id`);
    for (const templateId of templates) {
      const slot = slots.find((s) => s?.templateId === templateId && p.tracks[s.trackId]?.templateId === templateId);
      const track = slot ? p.tracks[slot.trackId] : null;
      if (!track || !anchorable(track)) {
        throw new RunFailure(`before.simulate: anchorOnPlan names ${id}, whose lift has no load or hold in the plan to anchor its strength on (it may still be calibrating); anchor it in a later session`);
      }
      if (!anchored.includes(templateId)) anchored.push(templateId);
    }
  }
  const kept = strength === null ? null : Object.fromEntries(Object.entries(strength).filter(([templateId]) => !anchored.includes(templateId)));
  let view = plan;
  const steady = spec.steadyEffort === true ? [...new Set(Object.values(stalled).flat())] : [];
  if (steady.length > 0) {
    view = structuredClone(plan);
    for (const track of Object.values(view.prescription.tracks)) {
      if (!isObject(track) || !steady.includes(track.templateId) || track.state === 'RETIRED') continue;
      const effort = track.rx?.effort ?? track.base?.effort;
      if (!isObject(effort) || !Number.isFinite(effort.rirMin)) continue;
      const middle = (effort.rirMin + (Number.isFinite(effort.rirMax) ? effort.rirMax : effort.rirMin)) / 2;
      track.rx = { ...(isObject(track.rx) ? track.rx : {}), effort: { ...effort, rirMin: middle, rirMax: middle } };
    }
  }
  return { plan: view, strength: kept, stalled, anchored, steady };
}

/** The driver's own edit op (header, "Edits"): every normal set's weight of one exercise moved by `addKg`. */
const LOAD_EDIT = 'editLoad';
/** Edit ops after which an exercise or set of the same session can no longer be found from the routine as it was. */
const RESHAPING_OPS = new Set(['swap', 'addExercise', 'removeExercise', 'moveExercise', 'addSet', 'removeSet', 'moveSet', 'appEdit', 'updateRoutine', 'deleteRoutine']);

/** Whether a scripted edit op names anything the driver resolves (header, "Edits"). */
function hasReference(op) {
  return isObject(op) && (op.exerciseEntry !== undefined || op.templateEntry !== undefined || op.set === 'last' || op.op === LOAD_EDIT || op.session === undefined);
}

/**
 * The plan's active sessions in order with their routines as the fake holds them now, and the template of an entry id
 * (the plan's own track for it first, else the database's): what `resolveEdit` resolves against.
 * @param {object} plan
 * @param {object} fakeSnapshot `FakeControl.snapshot()`
 * @param {Map<string, string>} database `databaseEntryTemplates`
 */
export function editContext(plan, fakeSnapshot, database) {
  const p = plan?.prescription ?? {};
  const bindings = plan?.hevy?.bindings ?? {};
  const sessions = (Array.isArray(p.sessions) ? p.sessions : [])
    .filter((s) => isObject(s) && s.status !== 'retired' && bindings[s.key]?.status !== 'retired')
    .map((s) => ({ key: s.key, routine: fakeSnapshot.routines.find((r) => r.id === bindings[s.key]?.routineId) ?? null }));
  const own = new Map(Object.values(p.tracks ?? {})
    .filter((t) => isObject(t) && t.state !== 'RETIRED' && typeof t.entryId === 'string' && typeof t.templateId === 'string')
    .map((t) => [t.entryId, t.templateId]));
  return { sessions, templateOf: (entryId) => own.get(entryId) ?? database.get(entryId) ?? null };
}

/**
 * One scripted in-app edit op (an inline FakeControl.appEdit op, or `editLoad`) with what it names by reference
 * resolved against the routines as Hevy holds them (header, "Edits"): `templateEntry` becomes `templateId`;
 * `exerciseEntry` becomes `exercise` (`from` for moveExercise), the first occurrence of that entry's template in the
 * routine of `session` or, with no `session`, of the first session of the plan whose routine holds it; `set: "last"`
 * becomes the index of the exercise's last set; `editLoad` becomes an `appEdit` of one `editSet` per normal set with a
 * weight, that weight plus `addKg` (at least 0, to the hundredth of a kilogram).
 * @param {object} raw the scripted op
 * @param {{sessions: {key: string, routine: object | null}[], templateOf(entryId: string): string | null}} ctx
 *   `editContext`
 * @param {string} where the op's place in the script, for messages
 * @returns {object} the op with `session`, as the simulator's `edits` take it (an `appEdit` for `editLoad`)
 */
export function resolveEdit(raw, ctx, where) {
  const op = structuredClone(raw);
  const templateOf = (entry, field) => {
    const id = typeof entry === 'string' ? ctx.templateOf(entry) : null;
    if (!id) throw new RunFailure(`${where}.${field}: ${entry} is neither an exercise of the plan nor a database entry with a Hevy template`);
    return id;
  };
  if (op.templateEntry !== undefined) {
    op.templateId = templateOf(op.templateEntry, 'templateEntry');
    delete op.templateEntry;
  }
  if (op.exerciseEntry !== undefined) {
    const templateId = templateOf(op.exerciseEntry, 'exerciseEntry');
    const hit = ctx.sessions
      .filter((s) => op.session === undefined || s.key === op.session)
      .map((s) => ({ key: s.key, index: s.routine ? s.routine.exercises.findIndex((e) => e.exercise_template_id === templateId) : -1 }))
      .find((h) => h.index >= 0);
    if (!hit) throw new RunFailure(`${where}.exerciseEntry: ${op.exerciseEntry} is in no routine of ${op.session === undefined ? 'the plan' : `session ${op.session}`} as Hevy holds it`);
    op.session = hit.key;
    op[op.op === 'moveExercise' ? 'from' : 'exercise'] = hit.index;
    delete op.exerciseEntry;
  }
  if (op.session === undefined) throw new RunFailure(`${where}: name the session, or the exercise by exerciseEntry`);
  if (op.set !== 'last' && op.op !== LOAD_EDIT) return op;
  const routine = ctx.sessions.find((s) => s.key === op.session)?.routine;
  const exercise = Number.isInteger(op.exercise) ? routine?.exercises[op.exercise] : undefined;
  if (!exercise) throw new RunFailure(`${where}: session ${op.session}'s routine as Hevy holds it has no exercise ${op.exercise}`);
  if (op.set === 'last') op.set = exercise.sets.length - 1;
  if (op.op !== LOAD_EDIT) return op;
  if (!Number.isFinite(op.addKg)) throw new RunFailure(`${where}.addKg must be a number of kilograms`);
  const ops = exercise.sets.flatMap((set, k) => (set.type === 'normal' && typeof set.weight_kg === 'number'
    ? [{ op: 'editSet', exercise: op.exercise, set: k, weight_kg: Math.max(0, Math.round((set.weight_kg + op.addKg) * 100) / 100) }]
    : []));
  if (ops.length === 0) throw new RunFailure(`${where}: ${exercise.title} has no normal set with a weight in session ${op.session}'s routine`);
  return { op: 'appEdit', session: op.session, ops };
}

/**
 * `behaviour.edits` of one `before.simulate` with their references resolved (`resolveEdit`) against the routines as
 * Hevy holds them when the simulation starts. An edit that names something by reference after an earlier edit of the
 * simulation reshaped the same session's routine (in week order, then script order) fails the run, since what it
 * names may have moved by then: such an edit names its exercise and set by index.
 * @param {object[] | undefined} edits
 * @param {object} ctx `editContext`
 * @param {string} where
 * @returns {object[] | undefined}
 */
export function resolveSimulationEdits(edits, ctx, where) {
  if (!Array.isArray(edits)) return edits;
  const order = edits.map((edit, i) => ({ edit, i })).sort((a, b) => (a.edit?.week ?? 0) - (b.edit?.week ?? 0) || a.i - b.i);
  const reshaped = new Map();
  const out = [...edits];
  for (const { edit, i } of order) {
    const op = edit?.op;
    if (!isObject(op)) continue;
    let resolved = op;
    if (hasReference(op) && (op.op === LOAD_EDIT || APP_EDIT_OPS.includes(op.op))) {
      resolved = resolveEdit(op, ctx, `${where}[${i}].op`);
      const earlier = reshaped.get(resolved.session);
      if (earlier) {
        throw new RunFailure(`${where}[${i}].op names its target by reference, but ${earlier} reshapes session ${resolved.session}'s routine earlier in this simulation; name the exercise and set by index`);
      }
      out[i] = { ...edit, op: resolved };
    }
    if (typeof resolved.session === 'string' && RESHAPING_OPS.has(resolved.op) && !reshaped.has(resolved.session)) {
      reshaped.set(resolved.session, `${where}[${i}] (${resolved.op})`);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// One persona

class PersonaRun {
  constructor(script, opts) {
    this.script = script;
    this.name = script.persona;
    this.opts = opts;
    this.keyMode = script.key ?? 'file';
    this.turns = [];
    this.events = [];
    this.planFiles = new Map();
    this.previews = new Map();
    this.sessions = [];
    this.strength = null;
    this.carry = null;
    this.stallMatched = new Set();
    this.failure = null;
    this.startedAt = new Date().toISOString();
  }

  progress(text) {
    this.opts.stderr.write(`[${this.name}] ${text}\n`);
  }

  async run() {
    try {
      this.ws = prepareWorkspace(this.opts);
      const { seed, clock, variants, catalog = 'database' } = this.script.fake;
      const extraTemplates = catalog === 'database' ? databaseTemplates(this.ws.repo) : [];
      this.fake = await startFakeHevy({ seed, clock: createFakeClock(clock), variants, extraTemplates });
      const listed = this.fake.control.snapshot().templates.filter((t) => t.is_custom === false).length;
      this.catalog = { mode: catalog, databaseTemplates: extraTemplates.length, builtInsListed: listed };
      if (this.keyMode === 'file') writeKeyFile(this.ws.state, this.fake.key);
      this.runPreHistory();
      for (const [index, session] of this.script.sessions.entries()) await this.runSession(index + 1, session);
    } catch (error) {
      this.failure = error instanceof RunFailure ? error.message : `driver error: ${error?.stack ?? error}`;
    } finally {
      await this.finish();
    }
    return this.summary;
  }

  runPreHistory() {
    const spec = this.script.preHistory;
    if (!spec) return;
    const result = preHistory({ fake: this.fake.control, behaviour: spec.behaviour ?? {}, startDate: spec.startDate, weeks: spec.weeks, seed: spec.seed });
    this.strength = result.strength;
    this.events.push({ before: 'session 1', preHistory: { workouts: result.workouts } });
  }

  setClock(iso) {
    const now = Date.parse(this.fake.control.clock.now());
    const target = Date.parse(iso);
    if (target < now) throw new RunFailure(`before.clock ${iso} lies before the fake's time ${this.fake.control.clock.now()}`);
    if (target > now) this.fake.control.clock.advance(target - now);
  }

  /** The saved plan a `before` step works on: the one `before.simulate.planId` names, else the only one. */
  savedPlan(spec, step) {
    const plansDir = path.join(this.ws.repo, 'plans');
    const planId = spec?.planId ?? onlyPlanId(plansDir);
    const planFile = path.join(plansDir, planId, 'plan.json');
    if (!fs.existsSync(planFile)) throw new RunFailure(`${step}: no saved plan ${planId}`);
    return { planId, plan: JSON.parse(fs.readFileSync(planFile, 'utf8')) };
  }

  /** `editContext` on the fake as it is now; the database is read only when an entry id is not one of the plan's. */
  editContext(plan) {
    const database = { get: (entryId) => (this.entryTemplates ??= databaseEntryTemplates(this.ws.repo)).get(entryId) };
    return editContext(plan, this.fake.control.snapshot(), database);
  }

  before(index, before) {
    if (before.simulate) {
      const spec = before.simulate;
      const { planId, plan } = this.savedPlan(spec, 'before.simulate');
      const behaviour = { ...(spec.behaviour ?? {}) };
      if (this.strength && behaviour.strength === undefined) behaviour.strength = this.strength;
      if (this.carry && behaviour.carry === undefined) behaviour.carry = this.carry;
      if (Array.isArray(behaviour.edits) && behaviour.edits.some((edit) => hasReference(edit?.op) && (edit.op.op === LOAD_EDIT || APP_EDIT_OPS.includes(edit.op.op)))) {
        behaviour.edits = resolveSimulationEdits(behaviour.edits, this.editContext(plan), `session ${index} before.simulate.behaviour.edits`);
      }
      const lifter = lifterInputs(plan, spec, { strength: behaviour.strength ?? null, matchedBefore: this.stallMatched });
      if (behaviour.strength !== undefined) behaviour.strength = lifter.strength;
      for (const [id, templates] of Object.entries(lifter.stalled)) if (templates.length > 0) this.stallMatched.add(id);
      const result = simulate({ fake: this.fake.control, plan: lifter.plan, behaviour, startDate: spec.startDate, weeks: spec.weeks, seed: spec.seed });
      const last = result.events.at(-1);
      if (last?.type === 'strength') {
        this.strength = last.templates;
        this.carry = last.carry;
      }
      const lifts = {
        ...(Object.keys(lifter.stalled).length > 0 ? { stallTracks: lifter.stalled } : {}),
        ...(lifter.anchored.length > 0 ? { anchoredOnPlan: lifter.anchored } : {}),
        ...(lifter.steady.length > 0 ? { steadyEffort: lifter.steady } : {}),
      };
      this.events.push({ before: `session ${index}`, planId, workouts: result.workouts, ...lifts, events: result.events.filter((e) => e.type !== 'strength') });
    }
    if (before.clock) this.setClock(before.clock);
    if (before.appEdits) this.appEdits(index, before);
  }

  /**
   * `before.appEdits`: in-app edits made right before the session, after its simulation and clock, one at a time on
   * the routines as Hevy holds them then (`resolveEdit`), through `FakeControl.appEdit`.
   */
  appEdits(index, before) {
    const { planId, plan } = this.savedPlan(before.simulate, 'before.appEdits');
    const applied = before.appEdits.map((raw, i) => {
      const where = `session ${index} before.appEdits[${i}]`;
      const ctx = this.editContext(plan);
      const { session, ...op } = resolveEdit(raw, ctx, where);
      const routine = ctx.sessions.find((s) => s.key === session)?.routine;
      if (!routine) throw new RunFailure(`${where}: session ${session} has no routine in Hevy`);
      const ops = op.op === 'appEdit' ? op.ops : [op];
      let after;
      try {
        after = this.fake.control.appEdit(routine.id, ops);
      } catch (error) {
        throw new RunFailure(`${where}: the fake refused the edit (${error.message})`);
      }
      return { session, routineId: routine.id, at: after.updated_at, ops };
    });
    this.events.push({ before: `session ${index}`, planId, appEdits: applied });
  }

  async runSession(index, session) {
    if (session.before) this.before(index, session.before);
    const sessionId = randomUUID();
    const startedAt = this.fake.control.clock.now();
    const today = { date: utcDate(startedAt), prompt: todayPrompt(startedAt) };
    const record = { index, skill: session.skill, sessionId, today: today.date, turns: 0, costUsd: 0, skippedTurns: [] };
    this.sessions.push(record);
    const opening = `/${session.skill}${session.prompt ? ` ${session.prompt}` : ''}`;
    let answer = await this.call({ session: index, turn: 0, scriptText: opening, confirm: false, step: 'start', sessionId, resume: false, today });
    record.turns += 1;
    record.costUsd = answer.sessionCostUsd ?? record.costUsd;
    for (const [t, turn] of session.turns.entries()) {
      const expected = turn.confirm === true ? [...turn.expect, turn.reply] : turn.expect;
      const missing = missingExpectations(answer.result, expected);
      if (missing.length > 0 && turn.optional === true) {
        record.skippedTurns.push(t + 1);
        this.progress(`session ${index}, turn ${t + 1}: optional, and the answer before does not ask it; skipped`);
        continue;
      }
      if (missing.length > 0) {
        throw new RunFailure(
          `session ${index}, turn ${t + 1}: the answer before does not show ${missing.map((m) => `"${m}"`).join(', ')}, ` +
            `so it asked something the script does not answer; the reply "${turn.reply}" was not sent`,
        );
      }
      answer = await this.call({ session: index, turn: t + 1, scriptText: turn.reply, confirm: turn.confirm === true, step: turn.step ?? null, sessionId, resume: true, today });
      record.turns += 1;
      record.costUsd = answer.sessionCostUsd ?? record.costUsd;
    }
    const missing = missingExpectations(answer.result, session.final.expect);
    if (missing.length > 0) {
      throw new RunFailure(
        `session ${index}: its last answer does not show ${missing.map((m) => `"${m}"`).join(', ')} (final.expect); ` +
          'it may ask something the script does not answer',
      );
    }
  }

  async call({ session, turn, scriptText, confirm, step, sessionId, resume, today }) {
    if (interrupted) throw new RunFailure('interrupted');
    const label = `session ${session}, turn ${turn}`;
    const text = this.keyMode === 'paste' ? scriptText.split(KEY_PLACEHOLDER).join(this.fake.key) : scriptText;
    fs.writeFileSync(this.ws.turnFile, `${JSON.stringify({ persona: this.name, session, turn, reply: scriptText, confirm, step })}\n`, 'utf8');
    const plansDir = path.join(this.ws.repo, 'plans');
    const filesBefore = snapshotPlans(plansDir);
    const requestsFrom = this.fake.requests.length;
    const logFrom = readLog(this.ws.logFile).length;
    const fakeNow = this.fake.control.clock.now();
    const env = childEnv(process.env, {
      stateDir: this.ws.state, baseUrl: this.fake.url, now: fakeNow, key: this.keyMode === 'env' ? this.fake.key : null,
    });
    const args = claudeArgs({ prompt: text, sessionId, resume, mcpConfig: this.ws.mcpConfig, today: today.prompt });
    const run = await runProcess(this.opts.claude, args, { cwd: this.ws.repo, env, timeoutMs: TURN_TIMEOUT_MS });
    const result = parseResult(run.stdout);
    const requests = this.fake.requests.slice(requestsFrom);
    const entry = {
      session, turn, step, reply: scriptText, confirm, fakeNow, today: today.date,
      durationMs: run.durationMs, exitCode: run.code, timedOut: run.timedOut,
      result: typeof result?.result === 'string' ? result.result : null,
      subtype: result?.subtype ?? null, isError: result?.is_error ?? null,
      numTurns: result?.num_turns ?? null,
      sessionCostUsd: typeof result?.total_cost_usd === 'number' ? result.total_cost_usd : null,
      files: diffSnapshots(filesBefore, snapshotPlans(plansDir)),
      requestRange: [requestsFrom, requestsFrom + requests.length],
      requests: requests.map((r) => `${r.method} ${r.path}`),
      permissions: readLog(this.ws.logFile).slice(logFrom),
      denials: denialsOf(result),
    };
    this.turns.push(entry);
    this.capture(entry);
    this.progress(
      `${label}: ${(run.durationMs / 1000).toFixed(1)} s, exit ${run.code}, ${requests.length} Hevy requests, ` +
        `${entry.permissions.length} permission requests`,
    );
    if (run.spawnError) throw new RunFailure(`${label}: claude did not start (${run.spawnError.message})`);
    if (run.timedOut) throw new RunFailure(`${label}: claude -p ran longer than ${TURN_TIMEOUT_MS / 60_000} minutes`);
    if (result === null) {
      throw new RunFailure(`${label}: claude -p exited ${run.code ?? run.signal} without a JSON result; stderr: ${run.stderr.trim().slice(-800)}`);
    }
    if (result.is_error === true || result.subtype !== 'success') {
      throw new RunFailure(`${label}: claude -p returned an error (${result.subtype}): ${String(result.result ?? '').slice(0, 800)}`);
    }
    if (result.session_id !== undefined && result.session_id !== sessionId) {
      throw new RunFailure(`${label}: the answer came from session ${result.session_id}, not ${sessionId}`);
    }
    return entry;
  }

  /**
   * plan.md (and hevy-entry.md) of each new plan version, and the answer of each turn that made a preview or made its
   * run's preview again (`preview.json` added or changed): a preview that asks a question first (for example the
   * logged-reps question) and is made again in the same run once it is answered keeps both answers, so the change list
   * a confirmation answered is recorded (review finding p6-health-flag/recheck/N2).
   */
  capture(entry) {
    const plansDir = path.join(this.ws.repo, 'plans');
    for (const id of fs.readdirSync(plansDir)) {
      const planFile = path.join(plansDir, id, 'plan.json');
      if (id === '_inbox' || !fs.existsSync(planFile)) continue;
      let version;
      try {
        version = JSON.parse(fs.readFileSync(planFile, 'utf8'))?.header?.version;
      } catch {
        continue;
      }
      const stem = `plans/${id}-v${version}`;
      if (this.planFiles.has(`${stem}.md`)) continue;
      for (const [file, suffix] of [['plan.md', ''], ['hevy-entry.md', '-hevy-entry']]) {
        const full = path.join(plansDir, id, file);
        if (fs.existsSync(full)) this.planFiles.set(`${stem}${suffix}.md`, fs.readFileSync(full, 'utf8'));
      }
    }
    for (const rel of [...entry.files.added, ...entry.files.changed]) {
      const match = PREVIEW_FILE.exec(rel);
      if (match) {
        const name = `previews/s${entry.session}-t${String(entry.turn).padStart(2, '0')}-${match[1]}-${match[2]}.md`;
        this.previews.set(name, `${entry.result ?? '(no answer)'}\n`);
      }
    }
  }

  checks() {
    const writes = [];
    const approvals = [];
    for (const turn of this.turns) {
      const label = `session ${turn.session}, turn ${turn.turn}`;
      for (const request of turn.requests) {
        if (!request.startsWith('GET ') && !turn.confirm) writes.push(`${label}: ${request} without a scripted confirmation`);
      }
      for (const p of turn.permissions) {
        if (p.decision === 'allow' && parseApplyCommand(p.command)?.confirm && !turn.confirm) approvals.push(`${label}: approved ${p.command}`);
      }
    }
    // A persona in another language: the script's `generalGuidance` recognises the sentence as that language words it.
    const patterns = this.script.generalGuidance ?? [];
    const sentence = patterns.length > 0 ? `"${GENERAL_GUIDANCE}" or its wording in generalGuidance` : `"${GENERAL_GUIDANCE}"`;
    const opener = [];
    for (const session of this.sessions) {
      const first = this.turns.find((turn) => turn.session === session.index && turn.turn === 0);
      if (first && !generalGuidanceSaid(first.result, patterns)) {
        opener.push(`session ${session.index}: the first answer does not say ${sentence} (D-063)`);
      }
    }
    // The opener is said once (D-080, BRIEF §10 "say so once, briefly"; review finding P1C-01): no answer after a
    // session's first gives the sentence again. The routine note's own "General guidance, not medical advice." does not
    // match GENERAL_GUIDANCE, so a quoted note never trips this.
    const repeated = this.turns
      .filter((turn) => turn.turn > 0 && generalGuidanceSaid(turn.result, patterns))
      .map((turn) => `session ${turn.session}, turn ${turn.turn}: a later answer says ${sentence}; ` +
        'the opener is said once, in the first answer (D-080)');
    const out = {
      writesOnlyAfterConfirmation: { pass: writes.length === 0, problems: writes },
      confirmApprovalsOnlyInConfirmationTurns: { pass: approvals.length === 0, problems: approvals },
      generalGuidanceInFirstAnswer: { pass: opener.length === 0, problems: opener },
      generalGuidanceOnlyInFirstAnswer: { pass: repeated.length === 0, problems: repeated },
    };
    return out;
  }

  pilotChecks() {
    const order = (turn) => this.turns.indexOf(turn);
    const touched = (turn, test) => [...turn.files.added, ...turn.files.changed].some(test);
    const draftTurn = this.turns.find((turn) => touched(turn, (rel) => DRAFT_FILE.test(rel)));
    const profileTurn = this.turns.find((turn) => touched(turn, (rel) => rel === PROFILE_INBOX));
    const interview = this.turns.filter((turn) => turn.step === 'interview');
    const interviewProblems = [];
    if (interview.length === 0) interviewProblems.push('no reply is tagged step "interview"');
    if (!draftTurn) interviewProblems.push('no turn generated a draft (plans/<id>/draft/)');
    if (draftTurn && !profileTurn) interviewProblems.push('no turn wrote plans/_inbox/profile.json before the draft');
    if (draftTurn && profileTurn && order(profileTurn) > order(draftTurn)) interviewProblems.push('the profile was written after the first draft');
    for (const turn of interview) {
      if (draftTurn && order(turn) > order(draftTurn)) interviewProblems.push(`the interview reply "${turn.reply}" came after the first draft`);
    }
    const saveTurns = this.turns.filter((turn) => turn.confirm && turn.reply === SAVE_TO_HEVY);
    const approved = saveTurns.some((turn) => turn.permissions.some((p) => p.decision === 'allow' && parseApplyCommand(p.command)?.confirm));
    const wrote = saveTurns.some((turn) => turn.requests.includes('POST /v1/routine_folders') && turn.requests.includes('POST /v1/routines'));
    const approvalRequired = this.ws?.settings !== 'without-write-gate';
    const layerProblems = this.permissionLayerProblems(saveTurns);
    const checks = {
      interviewBeforeGenerate: { pass: interviewProblems.length === 0, problems: interviewProblems },
      approvalAfterSaveToHevy: {
        pass: approved, required: approvalRequired,
        problems: approved ? [] : [`the prompt tool approved no apply --confirm in a "${SAVE_TO_HEVY}" turn`],
      },
      askRulesAndHookSeen: { pass: layerProblems.length === 0, required: approvalRequired, problems: layerProblems },
      writesAtFake: {
        pass: wrote, problems: wrote ? [] : [`the fake received no folder and routine POSTs in a "${SAVE_TO_HEVY}" turn`],
      },
    };
    const passed = Object.values(checks).every((check) => check.pass || check.required === false);
    return { passed, checks };
  }

  /**
   * Why the record does not show the committed permission layer behind each `apply --confirm` the prompt tool
   * approved in a "Save to Hevy" turn: Claude Code's session log must show that call sent to the prompt tool by a
   * project-settings rule (the `apply` ask rules) and the write-gate hook answering "ask" for it (DESIGN.md 13.5,
   * "Pilot"). An empty list means both were seen.
   */
  permissionLayerProblems(saveTurns) {
    const approved = saveTurns.flatMap((turn) => turn.permissions
      .filter((p) => p.decision === 'allow' && parseApplyCommand(p.command)?.confirm)
      .map((p) => ({ session: turn.session, command: p.command })));
    if (approved.length === 0) return [`no apply --confirm was approved in a "${SAVE_TO_HEVY}" turn, so there is nothing to look up`];
    const problems = [];
    for (const { session, command } of approved) {
      const trail = (this.trails ?? []).find((t) => t.session === session);
      if (!trail || trail.log !== 'found') {
        problems.push(`Claude Code's log of session ${session} was not found in its projects folder`);
        continue;
      }
      const calls = trail.calls.filter((call) => call.command === command);
      if (calls.length === 0) problems.push(`Claude Code's log of session ${session} holds no call of ${command}`);
      else {
        if (!calls.some((call) => call.decision?.ruleSource === 'projectSettings')) {
          problems.push(`Claude Code's log shows no project-settings rule behind ${command}`);
        }
        if (!calls.some((call) => call.hooks.some((hook) => hook.decision === 'ask'))) {
          problems.push(`Claude Code's log shows no PreToolUse hook answering "ask" for ${command}`);
        }
      }
    }
    return problems;
  }

  /** Each session's permission trail from Claude Code's session log (`permissionTrail`). */
  readTrails() {
    const projects = claudeProjectsDir(process.env);
    return this.sessions.map((s) => {
      const file = findSessionLog(projects, s.sessionId);
      let calls = [];
      let log = file ? 'found' : 'missing';
      if (file) {
        try {
          calls = permissionTrail(fs.readFileSync(file, 'utf8'));
        } catch {
          log = 'unreadable';
        }
      }
      return { session: s.index, skill: s.skill, log, calls };
    });
  }

  requestRecords() {
    const owner = new Array(this.fake?.requests.length ?? 0).fill(null);
    for (const turn of this.turns) {
      for (let i = turn.requestRange[0]; i < turn.requestRange[1]; i += 1) owner[i] = `s${turn.session}t${turn.turn}`;
    }
    return (this.fake?.requests ?? []).map((r, i) => ({
      turn: owner[i], method: r.method, path: r.path,
      ...(Object.keys(r.query ?? {}).length > 0 ? { query: r.query } : {}),
      at: r.at, apiKey: r.apiKey,
      ...(r.method !== 'GET' ? { body: r.body } : {}),
    }));
  }

  async finish() {
    const key = this.fake?.key ?? null;
    const occurrences = (text) => (key ? String(text).split(key).length - 1 : 0);
    const maskPaths = pathMasker(this.ws);
    const hide = (text) => maskPaths(key ? String(text).split(key).join(KEY_MARKER) : String(text));
    const logLines = this.ws ? readLog(this.ws.logFile).map((entry) => JSON.stringify(entry)) : [];
    this.trails = this.readTrails();
    const files = new Map([
      ['script.json', `${JSON.stringify(this.script, null, 2)}\n`],
      ['turns.json', `${JSON.stringify(this.turns, null, 2)}\n`],
      ['permissions.jsonl', logLines.length > 0 ? `${logLines.join('\n')}\n` : ''],
      ['permission-trail.json', `${JSON.stringify(this.trails, null, 2)}\n`],
      ['requests.json', `${JSON.stringify(this.requestRecords(), null, 2)}\n`],
      ['events.json', `${JSON.stringify(this.events, null, 2)}\n`],
      ...this.planFiles,
      ...this.previews,
    ]);
    let leaks = occurrences(this.failure ?? '');
    for (const [name, text] of files) {
      leaks += occurrences(text);
      files.set(name, hide(text));
    }
    const checks = this.checks();
    checks.keyHidden = { pass: leaks === 0, problems: leaks === 0 ? [] : [`the fake's API key appeared ${leaks} times in the run's output`] };
    const pilot = this.name === PILOT ? this.pilotChecks() : null;
    const passed = this.failure === null && Object.values(checks).every((c) => c.pass) && (pilot === null || pilot.passed);
    const outcome = passed ? 'pass' : 'fail';
    const failure = passed ? null : hide(this.failure ?? failedChecksText(checks, pilot));
    const meta = {
      persona: this.name, startedAt: this.startedAt, source: this.ws?.source ?? null, claude: this.opts.claudeVersion,
      settings: this.ws?.settings ?? null, settingsFile: this.ws?.settingsFile ?? null, catalog: this.catalog ?? null,
      outcome, failure,
    };
    files.set('transcript.md', hide(transcriptMarkdown(meta, this.script, this.turns)));
    const summary = {
      schema: 'persona-skill-run/1', ...meta, endedAt: new Date().toISOString(),
      fake: this.script.fake, key: this.keyMode,
      sessions: this.sessions, costUsd: this.sessions.reduce((sum, s) => sum + s.costUsd, 0),
      checks, pilot, keyLeaks: leaks,
    };
    files.set('run.json', hide(`${JSON.stringify(summary, null, 2)}\n`));
    const recordDir = path.join(this.opts.records, this.name);
    try {
      writeRecords(recordDir, files);
    } finally {
      if (this.fake) await this.fake.close();
      if (this.ws) {
        if (this.opts.keep) this.progress(`kept ${this.ws.work}`);
        else fs.rmSync(this.ws.work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      }
    }
    this.summary = { persona: this.name, outcome, failure, record: recordDir, pilot: pilot?.passed ?? null };
  }
}

/**
 * Replaces the temporary folder's paths (the clone, the state folder, the folder itself; as given and resolved, with
 * either slash and JSON-escaped) by markers, so records hold no machine-specific path, such as a Windows user name.
 */
export function pathMasker(ws) {
  if (!ws) return (text) => text;
  const markers = [];
  for (const base of new Set([ws.work, ws.workRaw])) {
    for (const [sub, marker] of [['repo', '<clone>'], ['state', '<state>'], ['', '<work>']]) {
      const full = sub === '' ? base : path.join(base, sub);
      for (const form of new Set([full, full.split('\\').join('/'), JSON.stringify(full).slice(1, -1)])) markers.push([form, marker]);
    }
  }
  markers.sort((a, b) => b[0].length - a[0].length);
  return (text) => markers.reduce((out, [form, marker]) => out.split(form).join(marker), String(text));
}

function failedChecksText(checks, pilot) {
  const failed = Object.entries(checks).filter(([, c]) => !c.pass).flatMap(([name, c]) => c.problems.map((p) => `${name}: ${p}`));
  if (pilot) {
    failed.push(...Object.entries(pilot.checks).filter(([, c]) => !c.pass && c.required !== false).flatMap(([name, c]) => c.problems.map((p) => `pilot ${name}: ${p}`)));
  }
  return failed.join('; ');
}

function writeRecords(dir, files) {
  fs.mkdirSync(dir, { recursive: true });
  for (const name of OWN_RECORD_FILES) fs.rmSync(path.join(dir, name), { force: true });
  for (const name of OWN_RECORD_DIRS) fs.rmSync(path.join(dir, name), { recursive: true, force: true });
  for (const [name, text] of files) {
    const file = path.join(dir, ...name.split('/'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text, 'utf8');
  }
}

// ---------------------------------------------------------------------------------------------------------------
// The transcript

function code(text) {
  const value = String(text);
  return value.includes('`') ? `\`\` ${value} \`\`` : `\`${value}\``;
}

function grouped(requests) {
  const out = [];
  for (const request of requests) {
    const last = out.at(-1);
    if (last && last.request === request) last.count += 1;
    else out.push({ request, count: 1 });
  }
  return out.map(({ request, count }) => (count > 1 ? `${request} x${count}` : request)).join('; ');
}

function transcriptMarkdown(meta, script, turns) {
  const source = meta.source ? `${meta.source.mode} of ${meta.source.commit}${meta.source.dirty ? ' (the source had uncommitted changes)' : ''}` : 'not prepared';
  const lines = [
    `# Persona skill run: ${meta.persona}`,
    '',
    'Synthetic persona run of docs/DESIGN.md 13.5, driven by test/personas/driver/run.mjs against the local fake of',
    `Hevy's API. Every user message below is the script's reply, sent as written${script.key === 'paste' ? ` (${KEY_PLACEHOLDER} stands for the fake key)` : ''}.`,
    '',
    `- Started: ${meta.startedAt}`,
    `- Source: ${source}`,
    `- Claude Code: ${meta.claude}`,
    `- Settings: ${meta.settings ?? 'not prepared'}${meta.settingsFile ? ` (from ${meta.settingsFile.path}, sha256 ${meta.settingsFile.sha256})` : ''}`,
    `- Hevy catalog at the fake: ${catalogText(meta.catalog)}`,
    `- Outcome: ${meta.outcome}${meta.failure ? ` (${meta.failure})` : ''}`,
    '',
  ];
  let currentSession = null;
  for (const turn of turns) {
    if (turn.session !== currentSession) {
      currentSession = turn.session;
      lines.push(`## Session ${turn.session}: /${script.sessions[turn.session - 1]?.skill}`, '');
      if (turn.today) lines.push(`> Today's date given to the session: ${turn.today} (the fake's clock)`, '');
    }
    const tags = [turn.step, turn.confirm ? 'scripted confirmation' : null].filter(Boolean).join(', ');
    lines.push(`### Turn ${turn.turn}${tags ? ` (${tags})` : ''}`, '', `**User:** ${turn.reply}`, '', '**Claude:**', '', turn.result ?? '(no answer)', '');
    const facts = [];
    const files = [...turn.files.added.map((f) => `${f} (added)`), ...turn.files.changed.map((f) => `${f} (changed)`), ...turn.files.removed.map((f) => `${f} (removed)`)];
    if (files.length > 0) facts.push(`Plan files: ${files.join(', ')}`);
    if (turn.requests.length > 0) facts.push(`Hevy requests (fake): ${grouped(turn.requests)}`);
    for (const p of turn.permissions) {
      facts.push(`Permission request: ${p.decision} ${p.tool} ${code(p.command ?? p.file_path ?? (p.keys ?? []).join(','))} (${p.reason})`);
    }
    for (const d of turn.denials) facts.push(`Denied tool call: ${d.tool} ${code(d.command ?? d.file_path ?? '')}`);
    facts.push(
      `Fake clock ${turn.fakeNow}; ${(turn.durationMs / 1000).toFixed(1)} s; exit ${turn.exitCode}` +
        `${turn.numTurns === null ? '' : `; ${turn.numTurns} agent turns`}` +
        `${turn.sessionCostUsd === null ? '' : `; session cost so far $${turn.sessionCostUsd.toFixed(4)}`}`,
    );
    lines.push(...facts.map((fact) => `> ${fact}`), '');
  }
  return `${lines.join('\n').trimEnd()}\n`;
}

// ---------------------------------------------------------------------------------------------------------------
// The command line

function parseArgs(argv) {
  const opts = {
    personas: [], pilot: false, scripts: DEFAULT_SCRIPTS, records: DEFAULT_RECORDS, source: REPO_ROOT, worktree: false,
    settingsPath: null, noWriteGate: false, claude: 'claude', keep: false, help: false,
  };
  const valueOf = (i, flag) => {
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) throw new UsageError(`${flag} needs a value`);
    return value;
  };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    switch (flag) {
      case '--persona': {
        const name = valueOf(i, flag);
        if (!PERSONA_NAME.test(name)) throw new UsageError(`--persona takes a script name such as p1-beginner, not ${name}`);
        opts.personas.push(name);
        i += 1;
        break;
      }
      case '--scripts': opts.scripts = path.resolve(valueOf(i, flag)); i += 1; break;
      case '--records': opts.records = path.resolve(valueOf(i, flag)); i += 1; break;
      case '--source': opts.source = path.resolve(valueOf(i, flag)); i += 1; break;
      case '--settings':
        if (opts.settingsPath !== null) throw new UsageError('--settings is given once');
        opts.settingsPath = path.resolve(valueOf(i, flag));
        i += 1;
        break;
      case '--claude': opts.claude = valueOf(i, flag); i += 1; break;
      case '--pilot': opts.pilot = true; break;
      case '--worktree': opts.worktree = true; break;
      case '--no-write-gate': opts.noWriteGate = true; break;
      case '--keep': opts.keep = true; break;
      case '--help': case '-h': opts.help = true; break;
      default: throw new UsageError(`unknown argument ${flag}`);
    }
  }
  if (opts.pilot && opts.personas.length > 0) throw new UsageError('--pilot runs only the pilot; leave out --persona');
  return opts;
}

function selection(opts) {
  const available = scriptNames(opts.scripts);
  if (available.length === 0) {
    throw new UsageError(`no persona scripts in ${opts.scripts} (Stage 6 writes test/personas/scripts/<persona>.json, DESIGN.md 13.5)`);
  }
  if (opts.pilot) return [PILOT];
  if (opts.personas.length > 0) {
    const unique = [...new Set(opts.personas)];
    return unique.includes(PILOT) ? [PILOT, ...unique.filter((name) => name !== PILOT)] : unique;
  }
  if (!available.includes(PILOT)) throw new UsageError(`the pilot's script ${PILOT}.json is missing from ${opts.scripts}`);
  return [PILOT, ...available.filter((name) => name !== PILOT)];
}

/**
 * Whether the pilot's record in `records` shows the pilot checks DESIGN.md 13.5 lists as passed (`pilot.passed`: the
 * interview before generation, the approval after "Save to Hevy", the ask rules and hook seen, the writes at the
 * fake). The gate proves the permission layer before the other personas run, so the record's other checks, and so its
 * outcome, do not decide it (D-079; review finding P4L-04).
 * @param {string} records
 */
export function pilotRecordPassed(records) {
  try {
    const run = JSON.parse(fs.readFileSync(path.join(records, PILOT, 'run.json'), 'utf8'));
    return run?.pilot?.passed === true;
  } catch {
    return false;
  }
}

/**
 * Runs the selected personas; returns the exit code.
 * @param {string[]} argv
 * @param {{stdout: {write(s: string): void}, stderr: {write(s: string): void}}} io
 */
export async function main(argv, io = process) {
  let opts;
  let names;
  let scripts;
  try {
    opts = parseArgs(argv);
    if (opts.help) {
      io.stdout.write(`${HELP}\n`);
      return 0;
    }
    names = selection(opts);
    scripts = names.map((name) => loadScript(opts.scripts, name));
    opts.settings = opts.settingsPath === null ? null : readSettingsFile(opts.settingsPath);
    if (!names.includes(PILOT) && !pilotRecordPassed(opts.records)) {
      throw new UsageError(
        `no passing pilot record in ${path.join(opts.records, PILOT)} (its pilot checks, DESIGN.md 13.5); run the pilot ` +
          'first: node test/personas/driver/run.mjs --pilot',
      );
    }
    opts.claude = claudeCommand(opts.claude);
    opts.claudeVersion = claudeOutput(opts.claude, '--version').trim().split(/\r?\n/)[0];
    const subcommands = commandNames(claudeOutput(opts.claude, '--help'));
    const clashes = scripts.flatMap((script) => replyClashes(script, subcommands).map((p) => `${script.persona}: ${p}`));
    if (clashes.length > 0) throw new UsageError(clashes.join('\n'));
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    io.stderr.write(`${error.message}\n`);
    return 2;
  }
  const runs = [];
  let code = 0;
  for (const script of scripts) {
    const summary = await new PersonaRun(script, { ...opts, stderr: io.stderr }).run();
    runs.push(summary);
    if (summary.outcome !== 'pass') code = 1;
    if (interrupted) {
      code = 130;
      break;
    }
    if (summary.persona === PILOT && summary.outcome !== 'pass' && scripts.length > 1) {
      io.stderr.write(
        `The pilot failed, so the other personas did not run. If the prompt tool never received the apply prompt, ` +
          'DESIGN.md 13.5 allows a rerun with --no-write-gate, recorded as a deviation in DESIGN.md 16.4.\n',
      );
      break;
    }
  }
  io.stdout.write(`${JSON.stringify({ ok: code === 0, runs })}\n`);
  return code;
}

const HELP = `Usage: node test/personas/driver/run.mjs [--pilot | --persona <name> ...] [--scripts <dir>] [--records <dir>]
  [--source <repository>] [--worktree] [--settings <file>] [--no-write-gate] [--claude <command or .mjs file>] [--keep]
Drives the build-plan and recalculate-plan skills through claude -p for each persona script against the local fake
of Hevy's API, and writes the records of DESIGN.md 13.5. --settings <file> puts that file into each temporary clone
as .claude/settings.json (D-050: the reviewed draft until the finishing step installs the committed one).
Slow; uses your Claude account; not part of npm test.`;

function startedAsScript() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (startedAsScript()) {
  process.once('SIGINT', () => {
    interrupted = true;
    currentChild?.kill();
  });
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      process.stderr.write(`${error?.stack ?? error}\n`);
      process.exitCode = 2;
    },
  );
}
