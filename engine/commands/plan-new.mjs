import fs from 'node:fs';
import path from 'node:path';
import { resolveEntries } from '../catalog/resolve.mjs';
import { loadCatalog } from '../catalog/sync.mjs';
import { loadLinks } from '../catalog/links.mjs';
import { cToKg, gridFor, toC } from '../load/grid.mjs';
import { findPersonal, personalMarkers } from '../notes/phrasebook.mjs';
import { buildGeneratorInput } from '../plan/generate.mjs';
import { readJournal } from '../store/journal.mjs';
import { findNameClash, newPlanId } from '../store/plan-store.mjs';
import { PLAN_FILE, PLAN_ID_PATTERN, planDirOf, readHeadOrNull } from '../store/versions.mjs';
import { contentHash } from '../util/canonical.mjs';
import { EngineError, fail } from '../util/errors.mjs';
import { readJson, withLock, writeJsonAtomic } from '../util/fsx.mjs';
import { inputLabel } from './_context.mjs';

/**
 * `plan-new --profile plans/_inbox/profile.json [--on-clash replace|version] [--plan <id>]` (DESIGN.md 5.2, 8.15,
 * 11.3 step 5): checks the confirmed profile and stages it as `plans/<id>/draft/profile.json`, the input of
 * `plan-generate`. Nothing is read from or sent to Hevy. Known lifts and a body weight given in the user's unit are
 * staged with their kilograms derived (`withDerivedKilograms`, 5.4), so the skill never converts units.
 *
 * Checks, before anything is written: every `equipment.grids` answer through `gridFor` in its own unit
 * (`INPUT_SCHEMA`, path `$.equipment.grids.<class>`); the plan name against the loaded rules file's
 * `notes.forbiddenChars` and `notes.markupMarkers` and line breaks (`PLAN_NAME_MARKUP`) and the personal-text check of
 * 10.7 (`PLAN_NAME_PERSONAL`, with the database's text allow-listed as C14 does); the derived fields and the custom
 * layout as the generator checks them (`CONSERVATIVE_MISMATCH`, `CUSTOM_SESSIONS_EXCEED_DAYS`, fields named).
 *
 * Name handling (8.15): a committed local plan with the same name (NFC, trimmed, case-insensitive) is a clash, which
 * stages nothing and returns `{created: false, name, clash: {planId, name}, choices}` with exit 0 for the skill to ask;
 * `--on-clash replace` stages the profile in that plan's folder (its next preview is a `rebuild`), `--on-clash
 * version` names the plan `<name> (n)` with the first n from 2 that no local plan uses. A plan still being built (a
 * folder without `plan.json`) whose staged name is the same is staged again in place. `--plan <id>` re-stages plan
 * `<id>` under the profile's name and moves its folder to the new name's id (`renamedFrom`), refused with
 * `PLAN_IN_HEVY` once the plan has a folder or routines in Hevy or an apply is open.
 *
 * Build state of a plan folder (`plans/<id>/draft/`, DESIGN.md section 3), shared by the build commands:
 * `profile.json` (this command; replaced by `plan-generate --profile`), `generator-input.json`, `baseline.json`,
 * `loads.json`, `draft.json`, `build.json` and, for a translated plan, `phrasebook.json` (`plan-generate`), and
 * `evaluation.json` and `edits.json` (`plan-evaluate`). Staging a
 * profile no draft was generated from (or staging it for a replace) resets `build.json` to `profileSha256: null`, so
 * the preview asks for `plan-generate`; a rename (`--plan`) keeps the draft.
 * @param {{profile: string, 'on-clash'?: 'replace' | 'version', plan?: string}} flags
 * @param {import('./_context.mjs').CommandContext} ctx
 */
export async function run(flags, ctx) {
  const { paths } = ctx;
  const file = ctx.input(flags.profile);
  const profile = withDerivedKilograms(ctx.readInput(flags.profile, { schema: 'profile' }), ctx.rules());
  const label = inputLabel(paths, file);
  checkProfile(ctx, profile, label);
  if (typeof flags.plan === 'string') return restage(ctx, profile, flags.plan, flags['on-clash'], label);

  const name = profile.planName;
  const clash = findNameClash(paths, name, []);
  if (clash !== null && flags['on-clash'] === 'replace') {
    return stage(ctx, clash.planId, profile, { replace: true });
  }
  if (clash !== null && flags['on-clash'] === 'version') {
    const versioned = versionName(paths, name, [], label);
    return stage(ctx, planIdFor(paths, versioned), { ...profile, planName: versioned }, {});
  }
  if (clash !== null) return clashResult(name, clash);
  return stage(ctx, planIdFor(paths, name), profile, {});
}

// ---------------------------------------------------------------------------------------------------------------
// Shared build state (exported for plan-generate and plan-preview)

export const DRAFT_DIR = 'draft';
export const DRAFT_FILES = Object.freeze({
  profile: 'profile.json',
  input: 'generator-input.json',
  baseline: 'baseline.json',
  loads: 'loads.json',
  draft: 'draft.json',
  build: 'build.json',
  phrasebook: 'phrasebook.json',
  evaluation: 'evaluation.json',
  edits: 'edits.json',
});
const BUILD_SCHEMA = 'build-state/1';
const CHOICES = Object.freeze(['replace', 'version', 'rename']);
const VERSION_SUFFIX_FIRST = 2;
const LOCK_FILE = '.lock';

/**
 * The absolute path of one build-state file of a plan.
 * @param {{plans: string}} paths
 * @param {string} planId
 * @param {keyof typeof DRAFT_FILES} which
 * @returns {string}
 */
export function draftFile(paths, planId, which) {
  return path.join(planDirOf(paths, planId), DRAFT_DIR, DRAFT_FILES[which]);
}

/**
 * A build-state file of a plan, or null when it does not exist.
 * @param {{plans: string}} paths
 * @param {string} planId
 * @param {keyof typeof DRAFT_FILES} which
 * @returns {any}
 */
export function readDraftFile(paths, planId, which) {
  try {
    return readJson(draftFile(paths, planId, which));
  } catch (error) {
    if (error instanceof EngineError && error.code === 'INPUT_NOT_FOUND') return null;
    throw error;
  }
}

/**
 * Whether a plan folder exists with something of a plan in it: a committed `plan.json` or a staged profile.
 * @param {{plans: string}} paths
 * @param {string} planId
 * @returns {boolean}
 */
export function planExists(paths, planId) {
  const dir = planDirOf(paths, planId);
  return isFile(path.join(dir, PLAN_FILE)) || isFile(draftFile(paths, planId, 'profile'));
}

/**
 * Refuses an id that names no plan (PLAN_NOT_FOUND, exit 2): checked before the plan folder is locked, since the lock
 * would create the folder.
 * @param {{plans: string}} paths
 * @param {string} planId
 */
export function requirePlan(paths, planId) {
  if (!planExists(paths, planId)) {
    fail('PLAN_NOT_FOUND', `There is no plan with the id ${planId}. Stage one with plan-new first.`, { planId });
  }
}

/**
 * The plan a build-flow read command (`shortlist`, `phrases`) works on: the draft while a build is in progress (no
 * committed version yet, or a rebuild staged for the head, as `plan-preview` decides), else the committed head. A
 * draft that was never generated, or whose profile changed since `plan-generate` (other than its name), is refused
 * (`INPUT_INVALID`, `details.need: "plan-generate"`), since its slots no longer answer the profile.
 * @param {{plans: string}} paths
 * @param {string} planId
 * @param {string} command the subcommand, for the message
 * @returns {{source: 'draft' | 'head', head: object | null, profile: object, prescription: object,
 *   input: object | null}} `input` is the draft's generator input (null for the head)
 */
export function currentPlan(paths, planId, command) {
  const head = readHeadOrNull(paths, planId);
  const build = readDraftFile(paths, planId, 'build');
  const building = head === null || (isPlainObject(build) && build.headVersion === head.header.version);
  if (!building) return { source: 'head', head, profile: head.profile, prescription: head.prescription, input: null };
  const draft = readDraftFile(paths, planId, 'draft');
  const staged = readDraftFile(paths, planId, 'profile');
  const need = (why) => fail('INPUT_INVALID', `Plan ${planId} cannot be read by ${command}: ${why}. Run plan-generate --plan ${planId} first.`, { planId, need: 'plan-generate' });
  if (!isPlainObject(draft) || !isPlainObject(build) || !isPlainObject(staged) || typeof build.profileSha256 !== 'string') {
    need('no draft has been generated from its staged profile yet');
  }
  if (build.profileSha256 !== profileHash(staged)) need('its profile changed since the draft was generated');
  return { source: 'draft', head, profile: staged, prescription: draft.prescription, input: readDraftFile(paths, planId, 'input') };
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * The `equipment.grids` answers of a profile through `gridFor` in each answer's own unit (DESIGN.md 5.2 `plan-new`):
 * a malformed answer is an input error the skill fixes where it wrote it.
 * @param {object} profile
 * @param {import('../rules/load.mjs').Rules} R
 * @param {string} file the input file's label
 * @param {string} [root] the JSON path of the profile in the file (`$`)
 * @throws {EngineError} INPUT_SCHEMA (exit 2) naming `<root>.equipment.grids.<class>`
 */
export function checkGridAnswers(profile, R, file, root = '$') {
  const grids = profile?.equipment?.grids;
  if (grids === null || typeof grids !== 'object' || Array.isArray(grids)) return;
  const errors = [];
  for (const loadClass of Object.keys(grids).sort()) {
    const answer = grids[loadClass];
    const unit = answer?.unit === 'lb' ? 'lb' : 'kg';
    try {
      gridFor(loadClass, unit, grids, R);
    } catch (error) {
      if (!(error instanceof EngineError) || error.code !== 'GRID_INVALID') throw error;
      errors.push({ path: `${root}.equipment.grids.${loadClass}`, message: error.message.replace(/\.$/, '') });
    }
  }
  if (errors.length === 0) return;
  fail(
    'INPUT_SCHEMA',
    `${file} does not match its format (profile.schema.json): ${errors[0].path} ${errors[0].message}` +
      `${errors.length > 1 ? ` (and ${errors.length - 1} more)` : ''}.`,
    { file, schema: 'profile', count: errors.length, errors },
  );
}

/**
 * The profile (or a partial one, such as `profileChanges`) with every weight the user gave in their own unit brought
 * to kilograms the way DESIGN.md 8.4 stores a load (5.4): the value in hundredths of its unit (`toC`), then `cToKg`
 * (kg `C / 100`; lb `(C / 100) / startingLoad.lbPerKg`, unrounded). `knownLifts[].weightKg` comes from `weight` and
 * `unit`, `bodyweight.kg` from `value` and `unit`, replacing a kilogram number written beside them; an item with
 * kilograms alone keeps them. Only the fields present are touched, a value that is not a finite number in kg or lb is
 * left for the schema check, and the input is not changed.
 * @param {object} profile
 * @param {import('../rules/load.mjs').Rules} R
 * @returns {object}
 */
export function withDerivedKilograms(profile, R) {
  if (!isPlainObject(profile)) return profile;
  const out = { ...profile };
  if (Array.isArray(profile.knownLifts)) {
    out.knownLifts = profile.knownLifts.map((lift) => {
      const kg = isPlainObject(lift) ? kilogramsOf(lift.weight, lift.unit, R) : null;
      return kg === null ? lift : { ...lift, weightKg: kg };
    });
  }
  if (isPlainObject(profile.bodyweight)) {
    const kg = kilogramsOf(profile.bodyweight.value, profile.bodyweight.unit, R);
    if (kg !== null) out.bodyweight = { ...profile.bodyweight, kg };
  }
  return out;
}

function kilogramsOf(value, unit, R) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || (unit !== 'kg' && unit !== 'lb')) return null;
  return cToKg(toC(value), unit, R);
}

/**
 * Writes the staged profile of a plan (`draft/profile.json`).
 * @param {{plans: string}} paths
 * @param {string} planId
 * @param {object} profile
 */
export function writeStagedProfile(paths, planId, profile) {
  writeJsonAtomic(draftFile(paths, planId, 'profile'), profile);
}

/**
 * Every plan folder id of the state folder, committed or still being built.
 * @param {{plans: string}} paths
 * @returns {string[]}
 */
export function planFolderIds(paths) {
  let names;
  try {
    names = fs.readdirSync(paths.plans, { withFileTypes: true });
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return [];
    throw error;
  }
  return names
    .filter((entry) => entry.isDirectory() && PLAN_ID_PATTERN.test(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * The names local plans use: each committed plan's name and each plan still being built's staged name.
 * @param {{plans: string}} paths
 * @param {string | null} [except] a plan id left out
 * @returns {string[]} normalised (NFC, trimmed, lower case)
 */
export function localPlanNames(paths, except = null) {
  const out = [];
  for (const planId of planFolderIds(paths)) {
    if (planId === except) continue;
    const name = folderName(paths, planId);
    if (name !== null) out.push(normName(name));
  }
  return out;
}

/**
 * `<name> (n)` with the first n from 2 whose name no local plan and no listed folder uses (DESIGN.md 8.15).
 * @param {{plans: string}} paths
 * @param {string} name
 * @param {{title: string}[]} folders the account's routine folders (none in local-only mode)
 * @param {string} file the input label for an error
 * @returns {string}
 * @throws {EngineError} INPUT_SCHEMA when the versioned name would pass the 60 characters of `planName`
 */
export function versionName(paths, name, folders, file = 'plans/_inbox/profile.json') {
  const taken = new Set([...localPlanNames(paths), ...folders.filter((f) => typeof f?.title === 'string').map((f) => normName(f.title))]);
  const base = name.normalize('NFC').trim();
  for (let n = VERSION_SUFFIX_FIRST; ; n += 1) {
    const candidate = `${base} (${n})`;
    if (taken.has(normName(candidate))) continue;
    if (candidate.length > MAX_NAME_CHARS) {
      fail('INPUT_SCHEMA', `${file}: the plan name is too long to add a version number to it ("${candidate}" passes ${MAX_NAME_CHARS} characters); choose a shorter name.`, {
        file,
        schema: 'profile',
        count: 1,
        errors: [{ path: '$.planName', message: `with the version number it has ${candidate.length} characters, more than ${MAX_NAME_CHARS}` }],
      });
    }
    return candidate;
  }
}

/**
 * Writes `draft/build.json`, what `plan-preview` needs to know about the draft beside the draft itself.
 * @param {{plans: string}} paths
 * @param {string} planId
 * @param {object} state
 */
export function writeBuildState(paths, planId, state) {
  writeJsonAtomic(draftFile(paths, planId, 'build'), { schema: BUILD_SCHEMA, ...state });
}

/**
 * The profile's hash without its name (`build.json` `profileSha256`): a rename (`plan-new --plan`) keeps the draft,
 * any other change of the profile needs `plan-generate` again.
 * @param {object} profile
 * @returns {string}
 */
export function profileHash(profile) {
  const { planName: _name, ...rest } = profile !== null && typeof profile === 'object' && !Array.isArray(profile) ? profile : {};
  return contentHash(rest);
}

/**
 * NFC, trimmed and lower-cased, the form plan names are compared in (DESIGN.md 8.15).
 * @param {string} name
 * @returns {string}
 */
export function normName(name) {
  return typeof name === 'string' ? name.normalize('NFC').trim().toLowerCase() : '';
}

// ---------------------------------------------------------------------------------------------------------------
// The checks

const MAX_NAME_CHARS = 60;
const LINE_BREAK = /[\r\n\p{Zl}\p{Zp}]/u;

function checkProfile(ctx, profile, label) {
  const R = ctx.rules();
  checkGridAnswers(profile, R, label);
  checkPlanName(ctx, profile);
  checkDerived(ctx, profile);
}

function checkPlanName(ctx, profile) {
  const R = ctx.rules();
  const name = profile.planName;
  const banned = [...textList(R.get('notes.forbiddenChars')), ...textList(R.get('notes.markupMarkers'))];
  const found = banned.filter((text) => name.includes(text));
  if (LINE_BREAK.test(name)) found.push('a line break');
  if (found.length > 0) {
    fail(
      'PLAN_NAME_MARKUP',
      `The plan name contains ${found.map((f) => JSON.stringify(f)).join(', ')}, which folder titles and notes never contain; choose a plain name.`,
      { field: 'planName', found },
    );
  }
  const markers = personalMarkers(profile, ctx.taxonomy(), null, ctx.database());
  const words = findPersonal(name, markers, { name: true });
  if (words.length > 0) {
    fail(
      'PLAN_NAME_PERSONAL',
      `The plan name repeats something personal from the profile (${words.join(', ')}); Hevy shows the name to anyone the routines are shared with, so choose a neutral name.`,
      { field: 'planName', words },
    );
  }
}

// The generator's own checks of the derived fields and the custom layout (DESIGN.md 4.11 `buildGeneratorInput`), run
// on the current resolution so plan-new and plan-generate refuse the same profiles.
function checkDerived(ctx, profile) {
  const taxonomy = ctx.taxonomy();
  const db = ctx.database();
  const resolution = resolveEntries(db, loadCatalog(ctx.paths), loadLinks(ctx.paths), taxonomy);
  buildGeneratorInput({ profile, asOf: ctx.today(), resolution, history: null, versions: {} });
}

function textList(value) {
  return Array.isArray(value) ? value.filter((v) => typeof v === 'string' && v !== '') : [];
}

// ---------------------------------------------------------------------------------------------------------------
// Staging

function clashResult(name, clash) {
  return { data: { created: false, name, clash: { planId: clash.planId, name: clash.name }, choices: [...CHOICES] } };
}

async function stage(ctx, planId, profile, opts) {
  const { paths } = ctx;
  const dir = planDirOf(paths, planId);
  await withLock(dir, () => {
    const head = readHeadOrNull(paths, planId);
    if (opts.replace === true && head === null) fail('PLAN_NOT_FOUND', `There is no saved plan with the id ${planId} to replace.`, { planId });
    writeStagedProfile(paths, planId, profile);
    markStaged(paths, planId, profile, head);
  });
  return { data: { created: true, planId, name: profile.planName } };
}

// A profile staged for the head it replaces (or for a first build) whose draft has not been generated from it: the
// build state says so, so the preview asks for plan-generate instead of previewing an older draft. A draft generated
// from the same profile for the same head stays usable.
function markStaged(paths, planId, profile, head) {
  const headVersion = head === null ? null : head.header.version;
  const build = readDraftFile(paths, planId, 'build');
  if (build !== null && build.headVersion === headVersion && build.profileSha256 === profileHash(profile)) return;
  writeBuildState(paths, planId, { planId, asOf: null, generatedAt: null, headVersion, profileSha256: null, phrasebook: null });
}

// The id for a name: a plan still being built under the same name keeps its folder; otherwise the slug of the name,
// numbered past every folder in use (4.14 `newPlanId`).
function planIdFor(paths, name) {
  const want = normName(name);
  for (const planId of planFolderIds(paths)) {
    if (isFile(path.join(planDirOf(paths, planId), PLAN_FILE))) continue;
    if (normName(stagedName(paths, planId)) === want) return planId;
  }
  return newPlanId(name, planFolderIds(paths));
}

async function restage(ctx, profile, planId, onClash, label) {
  const { paths } = ctx;
  if (onClash === 'replace') {
    fail('USAGE', 'plan-new --plan re-stages that plan under the profile\'s name; to replace another plan, run plan-new --on-clash replace without --plan.', {
      subcommand: 'plan-new',
      flags: ['--plan', '--on-clash'],
    });
  }
  requirePlan(paths, planId);
  const head = readHeadOrNull(paths, planId);
  refuseInHevy(paths, planId, head);
  let name = profile.planName;
  const clash = findNameClash(paths, name, [], { planId });
  if (clash !== null && onClash === 'version') name = versionName(paths, name, [], label);
  else if (clash !== null) return clashResult(name, clash);
  const staged = name === profile.planName ? profile : { ...profile, planName: name };
  const target = newPlanId(name, planFolderIds(paths).filter((id) => id !== planId));
  const dir = planDirOf(paths, planId);
  if (target === planId) {
    await withLock(dir, () => writeStagedProfile(paths, planId, staged));
    return { data: { created: true, planId, name } };
  }
  const targetDir = planDirOf(paths, target);
  await withLock(dir, () => {
    refuseInHevy(paths, planId, readHeadOrNull(paths, planId));
    if (fs.existsSync(targetDir)) fail('PLAN_LOCKED', `The folder for plan ${target} appeared while plan ${planId} was being renamed; nothing was moved. Run plan-new again.`, { planId: target });
    fs.renameSync(dir, targetDir);
    fs.rmSync(path.join(targetDir, LOCK_FILE), { force: true });
    writeStagedProfile(paths, target, staged);
  });
  return { data: { created: true, planId: target, name, renamedFrom: planId } };
}

// DESIGN.md 8.15: a plan can take a new name and id only while nothing of it exists in Hevy, since a folder title
// cannot be renamed (H-RT-8); an open apply may already have created some.
function refuseInHevy(paths, planId, head) {
  const bindings = head?.hevy?.bindings;
  const bound = bindings !== null && typeof bindings === 'object' && Object.values(bindings).some((b) => typeof b?.routineId === 'string' && b.routineId !== '');
  const folder = head?.hevy?.folderId !== null && head?.hevy?.folderId !== undefined;
  if (head !== null && head?.hevy?.mode !== 'local-only' && (folder || bound)) {
    fail('PLAN_IN_HEVY', `Plan ${planId} already has its folder or routines in Hevy, and a Hevy folder cannot be renamed, so it keeps its name. Use plan-new --on-clash version for a new plan instead.`, { planId });
  }
  if (readJournal(paths, planId) !== null) {
    fail('PLAN_IN_HEVY', `Plan ${planId} has an unfinished save to Hevy, which may already have created its folder or routines; finish or discard that save first.`, { planId });
  }
}

function folderName(paths, planId) {
  const planFile = path.join(planDirOf(paths, planId), PLAN_FILE);
  if (isFile(planFile)) {
    try {
      const head = readJson(planFile);
      return typeof head?.name === 'string' ? head.name : null;
    } catch (error) {
      if (error instanceof EngineError) return null;
      throw error;
    }
  }
  return stagedName(paths, planId);
}

function stagedName(paths, planId) {
  try {
    const staged = readDraftFile(paths, planId, 'profile');
    return typeof staged?.planName === 'string' ? staged.planName : null;
  } catch (error) {
    if (error instanceof EngineError) return null;
    throw error;
  }
}

function isFile(file) {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}
