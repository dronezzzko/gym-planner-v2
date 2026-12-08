import { indexTaxonomy } from '../db/load.mjs';
import { aboveG, ceilG, displayLoad, kgToC } from '../load/grid.mjs';
import { describedRampSets, routineCooldown, timedRepRange } from '../plan/layout.mjs';
import { volumeBands } from '../plan/validate.mjs';
import { countWeek } from '../plan/volume.mjs';
import { sessionSec } from '../plan/time.mjs';
import { painBuildBack } from '../progress/decide.mjs';
import { coversTrack, renderTrack } from '../progress/overlays.mjs';
import { canonicalJson } from '../util/canonical.mjs';
import { slotSets } from './writeplan.mjs';

/**
 * The plan's readable files (DESIGN.md 6c): the Markdown twin `plans/<plan-id>/plan.md`, rewritten from `plan.json`
 * at every commit and never parsed back, and the manual entry guide `plans/<plan-id>/hevy-entry.md` for typing a
 * plan into Hevy by hand (local-only mode). Pure: both render text from the plan and never change it; loads are
 * shown in each exercise's own unit (a pounds user never sees kilograms), the exercise notes and the routine note
 * exactly as last written (`runtime.pushed`), and exercises by their exact Hevy titles when the database or catalog
 * is given.
 *
 * @typedef {object} MarkdownContext every field is optional; what is missing is left out of the text
 * @property {object} [db] the Database: exact Hevy titles, two-implement entries, set-up classes for the minutes
 * @property {object} [taxonomy] the loaded taxonomy (weekly sets per muscle; for the minutes, the first compound of each
 *   region, before which the routine note describes ramp sets)
 * @property {object} [R] the Rules object (also accepted as `rules`): overlays rendered, minutes, weekly sets
 * @property {{templates: object[]} | null} [catalog] the synced catalog: the live titles
 * @property {object} [resolution]
 * @property {object} [links]
 * @property {object | null} [phrasebook] the plan's phrasebook (`{phrases}`): the safety lines in its language
 * @property {object | null} [parent] the version this one replaced (`header.parentVersion`): what a new layout, a
 *   rebuild or a restored layout changed in each session, the values of the updated answers that shape the plan, and
 *   the exercises the slot keys of a layout that this version replaced named
 */

const PAIN_LINE = 'Pain: mild and steady is OK; sharp, rising or lingering means stop and swap.';
const DISCLAIMER = 'General guidance, not medical advice.';
const NO_NOTE = '(no note recorded yet)';
const DASH = '-';
const HALF = 2;
const SECONDS_PER_MINUTE = 60;
const EASY_WEEK = 'EASY_WEEK';
const PAIN_REDUCTION = 'PAIN_REDUCTION';

/**
 * The Markdown twin of a plan (DESIGN.md 6c "Readable twin"): title, version and dates; the general-guidance line and
 * the pain rule; where the plan is in Hevy (or local only) and the read-back status; the weekly structure; per
 * session a table (order, exact Hevy title, sets x reps, target reps, load, effort, rest, superset), its ramp sets,
 * each exercise's note and the routine note as written; each exercise's ratings and the cautions it carries with their
 * basis (a named expert when the database attributes the claim, else general evidence-based practice) when the database
 * is given; weekly sets per muscle, balance and estimated minutes when the database, taxonomy and rules are given;
 * trade-offs and accepted decisions; open proposals; this version's changelog; how to roll back; and the basis of the
 * coaching rules. Everything a reader acts on is in plain language (6c; §1: most users are not developers): exercises
 * and sessions by name, never a track id, slot key or engine code; each change as what changed (only the values that
 * did) and why; a change called the user's choice only when the item records one (an accepted proposal option or an
 * answered question), never from `auto` alone, which is also false for an edit adopted from the app with no question;
 * an item that changed nothing the user sees left out unless it records their choice; a new layout, a rebuild or a
 * restored layout told per session against the version it replaced (`ctx.parent`); and the roll-back through
 * recalculate-plan, never an engine command.
 * @param {object} plan a Plan (6c)
 * @param {MarkdownContext} [ctx]
 * @returns {string} UTF-8 text with LF line ends
 */
export function renderPlanMarkdown(plan, ctx = {}) {
  const c = contextOf(ctx);
  const h = plan?.header ?? {};
  const out = [];
  out.push(`# ${oneLine(plan?.name ?? plan?.planId ?? 'Plan')}`, '');
  out.push(versionLine(h), '');
  out.push(`${phrase(c, 'routine.disclaimer', DISCLAIMER)} ${phrase(c, 'routine.pain', PAIN_LINE)}`, '');

  out.push('## Where it is', '');
  out.push(...whereLines(plan), '');

  const sessions = activeSessions(plan);
  out.push('## Weekly structure', '');
  out.push(`${sessions.length} session${sessions.length === 1 ? '' : 's'} a week, each once: ${sessions.map((s) => oneLine(s.title)).join('; ') || 'none'}.`);
  if (typeof plan?.profile?.planType === 'string') out.push(`Plan type: ${plan.profile.planType.replace(/_/g, ' ')}.`);
  out.push('');

  for (const session of sessions) out.push(...sessionSection(plan, session, c));

  out.push(...basisSection(sessions, c));
  out.push(...metricsSection(plan, sessions, c));
  out.push(...decisionsSection(plan, c));
  out.push(...proposalsSection(plan, c));
  out.push(...changelogSection(plan, c));

  out.push('## How to roll back', '');
  out.push(
    `To undo a change, run recalculate-plan and ask it to roll back to an earlier version${Number.isInteger(h.version) ? ` (this is version ${h.version})` : ''}. ` +
      'It can restore the whole plan, only the layout or only the weights, and it shows you what would change before ' +
      'anything is saved. Workouts logged since that version stay counted and are not applied again.',
    '',
  );

  out.push('## Basis', '');
  const rules = plan?.versions?.rules?.version ?? null;
  const database = plan?.versions?.database?.version ?? null;
  out.push(
    'Every rating, caution and coaching rule here rests on general evidence-based practice unless the rules file or ' +
      `the exercise database names a verified expert claim for it${rules ? ` (rules version ${rules}` : ''}${database ? `${rules ? ', ' : ' ('}database version ${database}` : ''}${rules || database ? ')' : ''}.`,
    '',
  );
  return finish(out);
}

/**
 * The manual entry guide (DESIGN.md 6c, 11.8): the folder title, then per routine its exact title, each exercise by
 * its exact Hevy title with its set rows (type, weight in the exercise's unit or "empty", rep range, duration or
 * distance), its rest timer and superset pair, and the note text to paste, then the routine note to paste.
 * @param {object} plan a Plan (6c)
 * @param {MarkdownContext} [ctx]
 * @returns {string} UTF-8 text with LF line ends
 */
export function renderManualEntry(plan, ctx = {}) {
  const c = contextOf(ctx);
  const folder = oneLine(plan?.hevy?.folderTitle ?? plan?.name ?? 'Plan');
  const out = [];
  out.push(`# Entering ${oneLine(plan?.name ?? folder)} into Hevy by hand`, '');
  out.push(`1. In Hevy, create a routine folder titled exactly: ${folder}`);
  out.push('2. In that folder, create one routine for each session below, titled exactly as shown.');
  out.push('3. Add the exercises in order by their exact Hevy titles, with the set rows, rest timer, superset pairs and notes shown.');
  out.push('4. Paste each note as given. A weight marked "empty" is yours to find in the first session.', '');
  for (const session of activeSessions(plan)) {
    out.push(`## Routine: ${oneLine(session.title)}`, '');
    const pushed = plan?.runtime?.pushed?.[session.key] ?? null;
    listOf(session.slots).forEach((slot, i) => {
      out.push(`### ${i + 1}. ${exerciseTitle(slot, c)}`, '');
      out.push(`- Rest timer: ${restText(slot.restSeconds)}`);
      const partner = supersetPartner(session, slot, c);
      if (partner !== null) out.push(`- Superset with: ${partner}`);
      const planned = slotSets(plan, slot, { R: c.R, db: c.db, lenient: true });
      out.push('- Sets:');
      planned.sets.forEach((set, k) => out.push(`  - Set ${k + 1} (${set.type}): ${setRow(set, planned)}`));
      if (planned.sets.length === 0) out.push('  - as you set it in the app (this exercise is yours)');
      out.push('- Note to paste:', '');
      out.push(...fenced(noteOf(pushed, slot) ?? NO_NOTE), '');
    });
    out.push('Routine note to paste:', '');
    out.push(...fenced(typeof pushed?.routineNote === 'string' ? pushed.routineNote : NO_NOTE), '');
  }
  return finish(out);
}

// ---------------------------------------------------------------------------------------------------------------
// Sections

function whereLines(plan) {
  const hevy = plan?.hevy ?? {};
  const lines = [];
  if (hevy.mode === 'local-only') {
    lines.push(`Local only: this plan is not in Hevy. Type it in by hand from plans/${plan?.planId ?? '<plan-id>'}/hevy-entry.md.`);
    return lines;
  }
  const folder = oneLine(hevy.folderTitle ?? plan?.name ?? '');
  lines.push(`In Hevy: the routine folder "${folder}"${Number.isFinite(hevy.folderId) ? '' : ' (not created yet)'}, one routine per session.`);
  const verification = plan?.header?.verification;
  if (verification === 'verified') {
    lines.push('Read-back: verified. Every routine written for this version matched what was sent (the routine note cannot be read back).');
  } else if (verification === 'unverified') {
    const bad = Object.entries(plan?.runtime?.pushed ?? {})
      .filter(([, p]) => p?.verification?.status !== undefined && p.verification.status !== 'verified')
      .map(([key, p]) => `${key} (${p.verification.status}${listOf(p.verification.fields).length > 0 ? `: ${listOf(p.verification.fields).join(', ')}` : ''})`);
    lines.push(`Read-back: unverified. ${bad.length > 0 ? `These routines did not match what was sent: ${bad.join('; ')}.` : 'A routine did not match what was sent.'}`);
  } else {
    lines.push('Read-back: nothing was written to Hevy for this version.');
  }
  return lines;
}

function sessionSection(plan, session, c) {
  const out = [`## ${oneLine(session.title)}`, ''];
  out.push('| # | Exercise | Sets x reps | Target reps | Load | Effort | Rest | Superset |', '| --- | --- | --- | --- | --- | --- | --- | --- |');
  const ramps = [];
  listOf(session.slots).forEach((slot, i) => {
    const planned = slotSets(plan, slot, { R: c.R, db: c.db, lenient: true });
    const working = planned.sets.filter((s) => s.part !== 'warmup');
    const warm = planned.sets.filter((s) => s.part === 'warmup');
    const title = exerciseTitle(slot, c);
    if (warm.length > 0) ramps.push(`${title}: ${warm.map((s) => `${repsText(s)} at ${loadText(s.c, planned)}`).join(', ')}`);
    const cells = [
      String(i + 1),
      title,
      slot.managed === false ? 'yours' : setsText(working),
      slot.managed === false ? DASH : targetText(plan, slot, planned),
      slot.managed === false ? DASH : `${loadsText(working, planned)}${overlayMark(plan, slot, planned)}`,
      slot.managed === false ? DASH : effortText(planned.rendered?.effort),
      restText(slot.restSeconds),
      Number.isInteger(slot.supersetGroup) ? `pair ${slot.supersetGroup + 1}` : DASH,
    ];
    out.push(`| ${cells.map(cell).join(' | ')} |`);
  });
  out.push('');
  if (ramps.length > 0) out.push('Ramp sets before the working sets:', '', ...ramps.map((r) => `- ${r}`), '');
  const pushed = plan?.runtime?.pushed?.[session.key] ?? null;
  out.push('Exercise notes, as written to Hevy:', '');
  for (const slot of listOf(session.slots)) {
    out.push(`**${exerciseTitle(slot, c)}**`, '');
    out.push(...fenced(noteOf(pushed, slot) ?? NO_NOTE), '');
  }
  out.push('Routine note:', '');
  out.push(...fenced(typeof pushed?.routineNote === 'string' ? pushed.routineNote : NO_NOTE), '');
  return out;
}

// The Load cell's mark of a temporary change ([PRO 2.14] overlays: an easy week, a pain hold) that renders the row, by
// the exercise note's rule (10.1; review finding p3-advanced N9): "lighter" only when the rendered load is easier than
// the base's (lower, or more assistance), since an overlay's load factor can round back to the same weight on a coarse
// grid (7.5 kg dumbbells at 90 % stay 7.5 kg) and an exercise without a weight has none to lower; otherwise the row is
// "easier" (fewer sets, more in reserve), at the same weight where one is shown. An easy week lasts a week ("this
// week"); any other change, a pain hold, ends only on the lifter's report ("for now"). Empty without an overlay.
function overlayMark(plan, slot, planned) {
  const r = planned.rendered;
  if (r?.lighter !== true) return '';
  const when = coveringKinds(plan, slot.trackId).some((kind) => kind !== EASY_WEEK) ? 'for now' : 'this week';
  const loaded = Number.isInteger(r.load) && !UNLOADED_TYPES.has(planned.type);
  const assisted = ASSISTED_TYPES.has(planned.type);
  const base = trackOf(plan, slot.trackId)?.rx?.load;
  if (loaded && Number.isInteger(base) && (assisted ? r.load > base : r.load < base)) return ` (${assisted ? 'more assistance' : 'lighter'} ${when})`;
  if (loaded) return ` (same ${assisted ? 'assistance' : 'weight'}, easier ${when})`;
  return ` (easier ${when})`;
}

const ASSISTED_TYPES = new Set(['bodyweight_assisted', 'bodyweight_assisted_reps']);

// The kinds of the plan's overlays that cover a track (`coversTrack`: plan scope, or the track listed).
function coveringKinds(plan, trackId) {
  const overlays = isObject(plan?.prescription?.overlays) ? plan.prescription.overlays : {};
  return Object.values(overlays).filter((o) => coversTrack(o, trackId)).map((o) => o.kind);
}

// The plan without its overlays: the base prescription every track holds, the one the validator checks (section 9)
// and an overlay's end returns to ([PRO 2.14]). The same plan when it has none.
function withoutOverlays(plan) {
  const overlays = plan?.prescription?.overlays;
  if (!isObject(overlays) || Object.keys(overlays).length === 0) return plan;
  return { ...plan, prescription: { ...plan.prescription, overlays: {} } };
}

function basisSection(sessions, c) {
  if (c.db === null) return [];
  const lines = [];
  for (const session of sessions) {
    for (const slot of listOf(session.slots)) {
      const entry = entryOf(c.db, slot.entryId);
      if (entry === null) continue;
      const ratings = Object.entries(entry.tiers ?? {})
        .filter(([, tier]) => typeof tier?.tier === 'string')
        .map(([goal, tier]) => `${tier.tier} for ${goal} (${basisText(tier)})`);
      const cautions = listOf(slot.cautionIds)
        .map((id) => listOf(entry.cautions).find((k) => k?.id === id))
        .filter((k) => k !== undefined)
        .map((k) => `${oneLine(k.noteText ?? k.modify ?? k.id)} (${basisText(k)})`);
      if (ratings.length === 0 && cautions.length === 0) continue;
      const line = `- ${exerciseTitle(slot, c)}: ${ratings.length > 0 ? `rated ${ratings.join(', ')}` : 'no rating'}${cautions.length > 0 ? `; caution: ${cautions.join('; ')}` : ''}`;
      if (!lines.includes(line)) lines.push(line);
    }
  }
  return lines.length === 0 ? [] : ['## Ratings, cautions and their basis', '', ...lines, ''];
}

function basisText(x) {
  const experts = [...new Set(listOf(x?.attributions).map((a) => a?.expert).filter((e) => typeof e === 'string' && e !== ''))];
  return x?.basis === 'named_expert' && experts.length > 0 ? `named expert: ${experts.join(', ')}` : 'general evidence-based practice';
}

// Weekly sets per muscle, balance and the estimated minutes (6c). All three are the base plan's, the prescription the
// validator checked before saving (section 9; C5, C7 to C12 read no overlay): under an overlay that changes the weekly
// sets (an easy week halves them) the table gives the base's sets and, beside them in a labelled column, the sets the
// overlay leaves for now, so no number is read against the band the validator never held it to (review finding
// p3-advanced N12: an easy week's 6 sets under the caption "the validator checked them" against a floor of 10).
function metricsSection(plan, sessions, c) {
  const out = [];
  if (c.db !== null && c.taxonomy !== null && c.R !== null && sessions.length > 0) {
    try {
      const week = (p) => countWeek(sessions.map((s) => ({ id: s.key, exercises: listOf(s.slots).map((slot) => volumeExercise(p, slot, c)) })), 'plan', {
        db: c.db,
        taxonomy: c.taxonomy,
        links: c.links ?? undefined,
        catalog: c.catalog ?? undefined,
        rules: c.R,
        resolution: c.resolution ?? undefined,
      });
      const base = withoutOverlays(plan);
      const report = week(base);
      const temporary = base === plan ? null : week(plan);
      let bands = {};
      try {
        bands = volumeBands(plan?.profile, { rules: c.R, taxonomy: c.taxonomy, db: c.db, ...(c.resolution !== null ? { resolution: c.resolution } : {}) });
      } catch (error) {
        if (error?.name !== 'EngineError' && !(error instanceof TypeError)) throw error;
      }
      const bandCells = (id) => {
        const band = Object.hasOwn(bands, id) ? bands[id] : undefined;
        return band === undefined ? ` ${DASH} | ${DASH} |` : ` ${halfText(band.floor)} | ${halfText(band.ceiling)} |`;
      };
      const ix = indexTaxonomy(c.taxonomy);
      const labelOf = (id) => {
        const label = ix.muscles.get(id)?.label;
        return typeof label === 'string' && label.trim() !== '' ? label : id.replace(/_/g, ' ');
      };
      const shown = Object.entries(report.muscles).filter(([id, m]) => m.role === 'major' || m.weekly > 0 || Object.hasOwn(bands, id));
      const now = (id) => halfText(temporary?.muscles?.[id]?.weekly ?? 0);
      const column = temporary !== null && shown.some(([id, m]) => now(id) !== halfText(m.weekly)) ? overlayColumn(plan) : null;
      const rows = shown.map(([id, m]) => `| ${cell(oneLine(labelOf(id)))} | ${halfText(m.weekly)} | ${halfText(m.direct / (report.D || 1))} |${column === null ? '' : ` ${now(id)} |`}${bandCells(id)}`);
      out.push('## Weekly sets per muscle', '');
      out.push(
        'Fractional sets a week (a direct set counts 1, an indirect one its share) against your band, the floor and ceiling ' +
          'of weekly sets for your experience and health answers; the validator checked them against it before saving. A muscle ' +
          'without a band is a smaller muscle the plan does not count on its own, one you excluded or opted out of, or one no ' +
          'exercise open to you trains directly.',
        '',
      );
      if (column !== null) out.push(column.text, '');
      out.push(
        `| Muscle | Sets a week | Direct sets |${column === null ? '' : ` ${column.label} |`} Floor | Ceiling |`,
        `| --- | --- | --- |${column === null ? '' : ' --- |'} --- | --- |`,
        ...rows,
        '',
      );
      out.push('## Balance', '');
      out.push(`Push and pull: ${report.balance.pushPull}. Knee and hip: ${report.balance.kneeHip}.`, '');
    } catch (error) {
      if (error?.name !== 'EngineError' && !(error instanceof TypeError)) throw error;
    }
    try {
      const ramps = { warmupSets: plan?.profile?.warmupSets === true, R: c.R, ix: indexTaxonomy(c.taxonomy), profile: plan?.profile ?? null };
      const cooldown = routineCooldown(plan?.profile);
      const minutes = sessions.map((s) => `${oneLine(s.title)}: about ${Math.round(sessionSec({ key: s.key, cooldown, exercises: timedExercises(plan, s, c, ramps) }, c.R) / SECONDS_PER_MINUTE)} min`);
      out.push('## Estimated minutes per session', '', ...minutes.map((m) => `- ${m}`), '');
    } catch (error) {
      if (error?.name !== 'EngineError' && !(error instanceof TypeError)) throw error;
    }
  }
  return out;
}

// The label and the explanation of the weekly-sets column an overlay adds (`metricsSection`): an easy week's, when
// every overlay of the plan is an easy week, else a temporary change's.
function overlayColumn(plan) {
  const kinds = Object.values(plan.prescription.overlays).filter(isObject).map((o) => o.kind);
  if (kinds.length > 0 && kinds.every((kind) => kind === EASY_WEEK)) {
    return {
      label: 'This easy week',
      text: 'An easy week is under way. "Sets a week" and "Direct sets" are the plan\'s usual sets, which the validator ' +
        'checked; "This easy week" gives the fewer sets of this easy week only, and the usual sets return after it.',
    };
  }
  return {
    label: 'For now',
    text: 'A temporary change is under way. "Sets a week" and "Direct sets" are the plan\'s usual sets, which the ' +
      'validator checked; "For now" gives the sets while the change lasts, and the usual sets return after it.',
  };
}

// The version line in plain words: which version, how it came about, and its dates (6c "title, version and date").
function versionLine(h) {
  const name = Number.isInteger(h.version) ? `Version ${h.version}` : 'This version';
  const how = h.source === 'rollback'
    ? `a rollback${Number.isInteger(h.rollbackOf) ? ` to version ${h.rollbackOf}` : ''}`
    : SOURCE_WORDS[h.source] ?? SOURCE_WORDS.build;
  const dates = [`created ${dateOf(h.createdAt)}`];
  if (typeof h.appliedAt === 'string') dates.push(`applied ${dateOf(h.appliedAt)}`);
  const state = h.kind === 'state' ? ' Only the progress records changed in this version; the routines are as they were.' : '';
  return `${name}: ${how}; ${dates.join(', ')}.${state}`;
}

const SOURCE_WORDS = Object.freeze({
  build: 'built from your answers',
  recalc: 'updated from your workouts and check-in',
  rebuild: 'rebuilt from your new answers',
});

function decisionsSection(plan, c) {
  const decisions = listOf(plan?.profile?.acceptedDecisions).filter(isObject);
  const out = ['## Trade-offs and accepted decisions', ''];
  if (decisions.length === 0) out.push('None: the plan meets every check without a trade-off you had to accept.');
  for (const d of decisions) out.push(`- ${decisionText(plan, d, c)}`);
  out.push('');
  return out;
}

// One accepted decision (DESIGN.md section 9): what it lets the plan do, for which muscle, session or exercises, and
// that the user accepted or kept it, with the day.
function decisionText(plan, d, c) {
  const scope = isObject(d.scope) ? d.scope : {};
  const words = DECISION_WORDS[d.code];
  const what = typeof words === 'function' ? words(d, scope) : words ?? codeWords(d.code ?? 'trade-off');
  const how = d.choice === 'keep' ? 'you chose to keep it' : 'you accepted this';
  return `${decisionSubject(plan, scope, c)}: ${what}; ${how}${typeof d.at === 'string' ? ` on ${dateOf(d.at)}` : ''}.`;
}

function decisionSubject(plan, scope, c) {
  if (typeof scope.muscle === 'string') return capitalize(muscleLabel(scope.muscle, c));
  if (typeof scope.group === 'string') return capitalize(muscleLabel(scope.group, c));
  if (typeof scope.check === 'string') return BALANCE_WORDS[scope.check] ?? capitalize(codeWords(scope.check));
  if (typeof scope.entryId === 'string') return knownTitle({ entryId: scope.entryId }, c) ?? 'An exercise you asked for';
  if (typeof scope.session === 'string') {
    const names = slotKeysOf(scope).map((key) => slotTitle(plan, key, c, scope.session)).filter((t) => t !== null);
    return `${sessionLabel(plan, scope.session)}${names.length > 0 ? `, ${joinAnd(names)}` : ''}`;
  }
  return 'The plan';
}

const BALANCE_WORDS = Object.freeze({ pushPull: 'Push and pull work', kneeHip: 'Knee and hip work' });

// The decision rules of DESIGN.md section 9 (the validator's `decision` findings, and the cap override), in words.
const DECISION_WORDS = Object.freeze({
  VOLUME_BELOW_FLOOR: 'fewer sets a week than the usual minimum for your profile',
  VOLUME_ABOVE_CEILING: 'more sets a week than the usual maximum for your profile',
  NEGLECTED_MISSING: 'less direct work than recommended for an area that is often neglected',
  COVERAGE_GAP: 'left out of some sessions, so a missed day would skip it',
  BALANCE_OUT_OF_TOLERANCE: 'out of balance over the week',
  PATTERN_WAIVED: (d, scope) => `no ${typeof scope.anchor === 'string' ? `${codeWords(scope.anchor)} ` : ''}exercise, which a full-body session normally has`,
  COUNT_REDUCED: 'fewer exercises than agreed',
  COUNT_TOO_SMALL: "fewer exercises a session than the plan's layout needs",
  MUST_INCLUDE_OVER_COUNT: 'more exercises than agreed, to fit the exercises you asked for',
  MUST_INCLUDE_NO_SLOT: 'you asked for it, and it is not in the plan',
  MUST_INCLUDE_UNAVAILABLE: 'you asked for it, and it cannot be planned',
  CAP_TOO_SHORT: 'longer than your time limit',
  CAP_OVERRIDE: (d) => (Number.isFinite(d.value) ? `time limit raised to ${d.value} minutes` : 'time limit raised'),
  REST_OUTSIDE_RANGE: 'rest outside the usual range',
  SUPERSET_COMPETING: 'done as a superset although they work the same muscles or joints',
  SUPERSET_DECLINED: 'done as a superset although your answers say no supersets',
  SUPERSET_HEAVY: 'done as a superset that the safety rules advise against',
});

// The open proposals, each with its recommended option as the suggestion only when that option passes (`validatorOk`
// true, the option found by id as recalculation finds it): a recommendation that names a blocked option is the sign
// that nothing may be recommended ([PRO 2.12] "When nothing passes"; the skill says "Not now"), so the line names no
// suggestion then (D-082, D-055; Stage 6 finding p4-pounds/coach/P4-02).
function proposalsSection(plan, c) {
  const open = Object.values(plan?.runtime?.proposals ?? {}).filter((p) => isObject(p) && p.status === 'open');
  const out = ['## Open proposals', ''];
  if (open.length === 0) out.push('None.');
  for (const p of open.sort((a, b) => compare(String(a.proposalId), String(b.proposalId)))) {
    const recommended = typeof p.recommended === 'string' && p.recommended !== '' ? listOf(p.options).find((o) => isObject(o) && o.id === p.recommended) : undefined;
    const suggested = recommended?.validatorOk === true ? `; suggested: ${optionWords(recommended.id)}` : '';
    out.push(`- ${scopeSubject(plan, p.scope, c)}: ${proposalWords(p.kind, p.reason?.code, p)}${suggested}.`);
  }
  if (open.length > 0) out.push('', 'You choose on these the next time you run recalculate-plan.');
  out.push('');
  return out;
}

// This version's changelog [PRO 2.17] in plain language (6c): per item what changed, in the exercise's or session's
// name and only the values that changed, and why. An item whose weight, reps and sets stayed as they were is left out
// (a re-fit that changed nothing the user sees is not a change), unless it records the user's choice or answer: those
// share one line per reason, so the choice is acknowledged without reading as a change. The last new layout, rebuild or
// restored layout is told per session against the version it replaced (`ctx.parent`), since its one item stands for
// every change it made to the sessions; and an item before it names slots by the keys of the layout it replaced. With
// that per-session account (`sessionLines`), an exercise's new place or superset is told there, once, and not again
// on its own line; an exercise a session keeps on a track of its own is one line (`split`).
function changelogSection(plan, c) {
  const items = listOf(plan?.changelog).filter(isObject);
  const out = ['## Changes in this version', ''];
  if (items.length === 0) out.push('No change to the prescription in this version.');
  const layoutAt = items.findLastIndex(isLayoutItem);
  const split = splitSlots(items);
  const x = { ...c, items, keys: introducedKeys(items, plan, c), stale: false, sessionLines: c.parent !== null && layoutAt >= 0, split };
  const lines = [];
  const unchanged = new Map();
  items.forEach((item, i) => {
    if (split.removals.has(item)) return;
    x.stale = i < layoutAt;
    const { subject, what } = describeChange(plan, item, x);
    const why = whyText(item, plan, c);
    if (what !== null) {
      const later = x.stale && c.parent !== null && touchesSessions(item) ? ` ${LAYOUT_LATER[items[layoutAt].kind]}` : '';
      lines.push(`${subject}: ${what}.${why === '' ? '' : ` Why: ${why}.`}${later}`);
      if (i === layoutAt) lines.push(...layoutDetail(plan, item, x).map((text) => ({ sub: text })));
      return;
    }
    if (!recordsChoice(item)) return;
    if (!unchanged.has(why)) {
      const group = { why, names: [] };
      unchanged.set(why, group);
      lines.push(group);
    }
    const names = unchanged.get(why).names;
    if (!names.includes(subject)) names.push(subject);
  });
  for (const line of lines) {
    if (typeof line === 'string') out.push(`- ${line}`);
    else if (typeof line.sub === 'string') out.push(`  - ${line.sub}.`);
    else out.push(`- ${line.why === '' ? 'Checked' : capitalize(line.why)}, with no change to weight, reps or sets: ${joinAnd(line.names)}.`);
  }
  if (items.length > 0 && lines.length === 0) out.push('No change to your exercises, weights, reps, sets or rests in this version.');
  out.push('');
  return out;
}

// An item that replaces or restores the sessions as a whole: a new layout or a rebuild ([PRO 2.21, 2.22]) and a
// rollback of the layout ([PRO 2.19]).
function isLayoutItem(item) {
  return item.kind === 'RESTRUCTURE' || (item.kind === 'ROLLBACK' && Array.isArray(item.scope?.sessions));
}

// An item that changed a session's exercises, order, pairs or slots (an app edit, a swap, a dropped or restored
// exercise or session, a slot field); a later layout item's account of the sessions says where its change ended up.
function touchesSessions(item) {
  return SESSION_KINDS.has(item.kind) || listOf(item.paths).some((p) => typeof p === 'string' && p.startsWith('/sessions/'));
}

const SESSION_KINDS = new Set(['ADOPTED_EDIT', 'SWAP', 'RETIRED', 'UNRETIRED']);
const LAYOUT_LATER = Object.freeze({
  RESTRUCTURE: 'The new layout below shows how the session ends up.',
  ROLLBACK: 'The restored layout below shows how the session ends up.',
});

// An item that takes an exercise out of a session (`from` names it, `to` is null) or puts one in (`from` is null),
// scoped to the session: a new layout's per-exercise items ([PRO 2.22] step 5; Stage 6 finding P7-01).
function slotRemoval(item) {
  return typeof item.scope?.session === 'string' && isObject(item.from) && typeof item.from.entryId === 'string' && item.to === null;
}

function slotAddition(item) {
  return typeof item.scope?.session === 'string' && item.from === null && isObject(item.to) && typeof item.to.entryId === 'string';
}

// The exercises a session keeps on a track of its own (persona review P7-09): a removal and an addition of the same
// kind, session and exercise are one change, told on the addition's line from the removed slot's values. `additions`
// maps each such addition to its removal; `removals` holds the removals told that way. An app edit, a swap or a
// retirement has words of its own and is never paired.
function splitSlots(items) {
  const additions = new Map();
  const removals = new Set();
  for (const removal of items.filter((item) => slotRemoval(item) && !SESSION_KINDS.has(item.kind))) {
    const same = (a) => a.kind === removal.kind && a.scope.session === removal.scope.session
      && a.to.entryId === removal.from.entryId && (a.to.templateId ?? null) === (removal.from.templateId ?? null);
    const addition = items.find((a) => slotAddition(a) && !additions.has(a) && same(a));
    if (addition === undefined) continue;
    additions.set(addition, removal);
    removals.add(removal);
  }
  return { additions, removals };
}

// An item that records the user's choice or answer: an accepted proposal option, an answered question, or an edit
// adopted from the app after a reconciliation question.
function recordsChoice(item) {
  const code = typeof item.reason?.code === 'string' ? item.reason.code : '';
  const params = isObject(item.reason?.params) ? item.reason.params : {};
  return typeof params.proposalId === 'string' || typeof params.questionId === 'string' || listOf(params.questionIds).length > 0
    || (item.kind === 'ADOPTED_EDIT' && askedInSync(code, params));
}

// The exercises that edits adopted from the app brought in under new slot keys (`to.slot` of a swap or an addition),
// so a key is named even where neither this layout nor the one before holds it.
function introducedKeys(items, plan, c) {
  const out = new Map();
  for (const item of items) {
    const code = item.reason?.code;
    if (item.kind !== 'ADOPTED_EDIT' || (code !== 'APP_SWAP' && code !== 'APP_ADDITION') || typeof item.to?.slot !== 'string') continue;
    const title = refTitle(item.to, c, trackOf(plan, item.scope?.trackId));
    if (title !== UNKNOWN_EXERCISE) out.set(item.to.slot, title);
  }
  return out;
}

// `{subject, what}` of one changelog item; `what` is null when an item about weights, reps and sets changed none of
// them. Track items are named by their track's own exercise, never by slot keys a restructure may have given to other
// exercises.
function describeChange(plan, item, c) {
  const scope = isObject(item.scope) ? item.scope : {};
  const code = typeof item.reason?.code === 'string' ? item.reason.code : '';
  const subject = scopeSubject(plan, scope, c);
  const session = typeof scope.session === 'string' ? sessionLabel(plan, scope.session) : subject;
  const track = trackOf(plan, scope.trackId);
  if (item.kind === 'ADOPTED_EDIT') {
    const adopted = adoptedChange(plan, item, scope, code, c);
    if (adopted !== null) return adopted;
  }
  switch (item.kind) {
    case 'SWAP':
      return { subject: session, what: `${refTitle(item.from, c)} swapped for ${refTitle(item.to, c, track)}` };
    case 'RETIRED':
      return typeof scope.slot === 'string' ? { subject: session, what: `${refTitle(item.from, c, track)} dropped` } : { subject: session, what: 'session retired' };
    case 'UNRETIRED':
      return { subject: session, what: 'session brought back' };
    case 'RESTRUCTURE':
      return { subject: 'The plan', what: layoutText(plan, listOf(scope.sessions), item.to?.sessions) };
    case 'PROPOSAL_OPENED':
      return { subject, what: `new suggestion: ${proposalWords(item.to?.kind, code, proposalOf(plan, scope.proposalId) ?? { kind: item.to?.kind, reason: item.reason })}` };
    case 'OVERLAY_ADDED':
    case 'OVERLAY_REVERSED':
      return { subject: overlaySubject(plan, scope, c), what: overlayText(item) };
    case 'PROFILE_UPDATE':
      return { subject: 'Your answers', what: answersText(scope.fields ?? item.reason?.params?.fields, plan, c) };
    case 'ROLLBACK':
      if (Array.isArray(scope.sessions)) return { subject: 'The plan', what: `sessions as they were: ${listOf(item.to?.sessions).map((k) => sessionLabel(plan, k)).join('; ')}` };
      if (typeof scope.overlay === 'string') return { subject: overlaySubject(plan, scope, c), what: overlayText(item) };
      break;
    case 'CORRECTION':
      if (code === 'CUSTOM_TEMPLATE_CREATED') return { subject, what: 'a custom exercise was created for it in Hevy' };
      break;
    default:
      break;
  }
  // An exercise out of a session is told under that session, never under a session its track still serves.
  if (slotRemoval(item)) return { subject: session, what: `${refTitle(item.from, c, track)} dropped` };
  const removed = c.split?.additions?.get(item);
  if (removed !== undefined) return { subject, what: valuesWhat(plan, { ...item, from: removed.from }, track, c) };
  return { subject, what: valuesWhat(plan, item, track, c) };
}

// An edit adopted from the app [SYN 2.4], by its reason code; null for the codes the values describe (APP_EDIT,
// APP_REST, APP_SUPERSET_SPLIT, APP_SET_TYPES, NOTE_CLEARED).
function adoptedChange(plan, item, scope, code, c) {
  const session = typeof scope.session === 'string' ? sessionLabel(plan, scope.session) : 'The plan';
  const track = trackOf(plan, scope.trackId);
  const yours = isObject(item.to) && item.to.managed === false ? ', which you set yourself in the app' : '';
  switch (code) {
    case 'APP_REORDER':
      return { subject: session, what: orderText(plan, scope.session, item.from, item.to, c) };
    case 'APP_SUPERSET':
      return { subject: session, what: pairsText(plan, scope.session, item.to, c) };
    case 'APP_SWAP':
      return { subject: session, what: `${refTitle(item.from, c)} swapped for ${refTitle(item.to, c, track)}${yours}` };
    case 'APP_ADDITION':
      return { subject: session, what: `${refTitle(item.to, c, track)} added${yours}` };
    case 'APP_REMOVAL':
      return { subject: session, what: `${refTitle(item.from, c, track)} removed` };
    case 'APP_RENAME':
      return { subject: session, what: typeof item.from === 'string' && item.from.trim() !== '' ? `routine renamed from "${oneLine(item.from)}"` : 'routine renamed' };
    case 'APP_FOLDER':
      return { subject: session, what: 'routine moved to another folder' };
    case 'ROUTINE_DELETED':
    case 'SESSION_EMPTIED':
      return { subject: session, what: 'session retired' };
    default:
      return null;
  }
}

// What changed in an item's values (`from` and `to`: a track's prescription, a slot's rest, note or management, a
// ceiling), plus the slot fields its `paths` name that `from` and `to` do not hold (a re-fit's rest, cautions, extra
// reserve or superset); null when the values are a prescription and none of it changed.
//
// Persona reviews P3-02 and P7-09: a pain hold that ends builds back from the lighter load the hold rendered, never a
// weight cut the better report caused (`buildBackWhat`); an exercise's new place or superset is said only where no
// per-session account of a new layout tells it (`placeChanges`), and an item that changed nothing else is then left
// out, never "your choice applied"; a pain reduction kept on an exercise with no weight yet names the reserve its
// week-one instruction now asks for (`keptReserve`).
function valuesWhat(plan, item, track, c) {
  if (isBuildBack(item)) return buildBackWhat(item, track, c);
  const parts = valueChanges(item.from, item.to, track, c);
  const held = new Set([...Object.keys(isObject(item.from) ? item.from : {}), ...Object.keys(isObject(item.to) ? item.to : {})]);
  if (c.stale !== true) parts.push(...slotFieldChanges(plan, item.paths, held, c));
  parts.push(...placeChanges(plan, item, c));
  const kept = keptReserve(item, track, c);
  if (kept !== null) parts.push(kept);
  if (parts.length > 0) return parts.join(', ');
  if (rxLike(item.from) || rxLike(item.to) || placeOnly(item)) return null;
  return KIND_WHAT[item.kind] ?? codeWords(item.kind ?? 'change');
}

// The end of a pain hold on a report of improvement ([PRO 2.3] T15): an item of kind PAIN_HOLD whose `to` carries the
// track's ceiling. Its `from` is the base from before the hold, which the hold never rendered, so the lifter did not
// lift it while it lasted; `to.load` is the lighter load the hold rendered, now the base that builds back toward the
// ceiling. Every other value is told from what the hold rendered (`heldRx`; D-060, review finding p3-advanced N12), so
// a target the hold already showed is not told again as a change from the base's.
function isBuildBack(item) {
  return item.kind === 'PAIN_HOLD' && isObject(item.from) && isObject(item.to) && Object.hasOwn(item.to, 'ceiling');
}

function buildBackWhat(item, track, c) {
  const { load: _base, ...from } = heldRx(item, track, c);
  const { load, ceiling, ...to } = item.to;
  const now = weightText(load, track, c);
  const top = weightText(ceiling, track, c);
  const label = track?.method === 'top_backoff' ? 'top set weight' : LOAD_LABEL[track?.templateType ?? null] ?? 'weight';
  let lead = '';
  if (now !== null && top !== null && load !== ceiling) {
    const easier = track?.templateType === 'bodyweight_assisted' ? 'easier' : 'lighter';
    lead = `the pain hold ends: ${label === 'weight' ? '' : `${label} `}builds back from the ${easier} ${now} toward ${top}, ${buildBackPace(track, top, c)}`;
  } else if (now !== null) {
    lead = `the pain hold ends: ${label} now ${now}`;
  }
  const parts = [lead, valueChanges(from, to, track, c).join(', ')].filter((p) => p !== '');
  return parts.length > 0 ? parts.join('; ') : null;
}

// The prescription a pain hold rendered while it lasted (D-060; review finding p3-advanced N12: "target reps 10 -> 6"
// where the hold had shown 6 for weeks): the hold's base (`item.from`) under the pain reductions that held the track in
// the version before (`c.parent`), rendered as that version rendered them (`renderTrack`, on its track, whose counters
// still hold the reserve a reduction owed, `owedReserve`): the target at the bottom of the range, the reps in reserve,
// the sets and the back-off sets the lifter did while it lasted. Without the version before (or a reduction it holds),
// the target and top-set target are the bottom of the base range, the rule `renderTrack` applies under any overlay; the
// other values stay the base's.
function heldRx(item, track, c) {
  const from = item.from;
  const id = item.scope?.trackId;
  const before = trackOf(c.parent, id);
  const overlays = isObject(c.parent?.prescription?.overlays) ? Object.values(c.parent.prescription.overlays) : [];
  const holds = before === null ? [] : overlays.filter((o) => isObject(o) && o.kind === PAIN_REDUCTION && coversTrack(o, id));
  if (holds.length > 0 && c.R !== null) {
    try {
      const r = renderTrack({ ...before, rx: from }, holds, c.R, { entry: entryOf(c.db, before.entryId), bodyweightC: bodyweightC(c.parent, before, c.R) });
      return { ...from, sets: r.sets, target: r.target, effort: r.effort, topSet: r.topSet, backoff: r.backoff };
    } catch (error) {
      if (error?.name !== 'EngineError' && !(error instanceof TypeError) && !(error instanceof RangeError)) throw error;
    }
  }
  const shape = before ?? track;
  const range = Array.isArray(shape?.base?.repRange) ? shape.base.repRange : from.repRange;
  const lo = Array.isArray(range) && Number.isInteger(range[0]) ? range[0] : null;
  if (lo === null || !Number.isInteger(from.target)) return from;
  return { ...from, target: lo, ...(isObject(from.topSet) ? { topSet: { ...from.topSet, target: lo } } : {}) };
}

// A plan's body weight in a track's unit, in C (as the routine writer renders a body-weight track), or null.
function bodyweightC(plan, track, R) {
  const kg = plan?.profile?.bodyweight?.kg;
  if (typeof kg !== 'number' || !Number.isFinite(kg)) return null;
  return kgToC(kg, track.unit === 'lb' ? 'lb' : 'kg', R);
}

// How fast a build-back climbs toward its ceiling (`top`, in words) ([PRO 2.14, 2.15]). Below a pain build-back's
// ceiling (D-096 (2): the mark a pain hold's end sets at the pre-hold load, `painBuildBack`) each session that earns a
// step up closes about half the remaining gap (the grid load at the halfway point or on its easier side), at least one
// grid step and never past the ceiling. Below any other ceiling (a re-entry's higher one that the hold's end kept, or
// one set before D-096, which carries no mark) it moves `progression.buildBackSteps` grid steps per session it moves up.
function buildBackPace(track, top, c) {
  if (painBuildBack(track)) {
    const step = track.templateType === 'bodyweight_assisted' ? 'assistance step' : 'weight step';
    return `each session that earns a step up closing about half the remaining gap, at least one ${step}, never past ${top}`;
  }
  const steps = c.R === null ? null : c.R.get('progression.buildBackSteps');
  if (steps === 1) return 'one step at a time';
  return Number.isInteger(steps) && steps > 1 ? `${steps} steps at a time` : 'step by step';
}

// An exercise's place in its session and its superset (`position`, counted from 1, and `supersetGroup` in `from` and
// `to`, as a new layout's per-exercise items give them), in words; none when the new layout's per-session account in
// this changelog tells them (`c.sessionLines`) or the item's slot keys name a layout that a later one replaced.
const PLACE_FIELDS = new Set(['position', 'supersetGroup']);

function placeChanges(plan, item, c) {
  if (c.sessionLines === true || c.stale === true || !isObject(item.from) || !isObject(item.to)) return [];
  const a = item.from;
  const b = item.to;
  const changed = (k) => Object.hasOwn(a, k) && Object.hasOwn(b, k) && canonicalJson(a[k] ?? null) !== canonicalJson(b[k] ?? null);
  const out = [];
  if (changed('position') && Number.isInteger(a.position) && Number.isInteger(b.position)) out.push(`moved from ${ordinal(a.position)} to ${ordinal(b.position)} in the session`);
  if (changed('supersetGroup')) {
    const session = sessionOf(plan, item.scope?.session);
    const slot = listOf(session?.slots).find((s) => typeof item.scope?.slot === 'string' && s?.key === item.scope.slot) ?? { supersetGroup: b.supersetGroup };
    out.push(SLOT_FIELD_WORDS.supersetGroup(slot, { session, c }));
  }
  return out;
}

// Whether an item changed only an exercise's place or superset.
function placeOnly(item) {
  if (!isObject(item.from) || !isObject(item.to)) return false;
  const keys = [...new Set([...Object.keys(item.from), ...Object.keys(item.to)])];
  const changed = keys.filter((k) => canonicalJson(item.from[k] ?? null) !== canonicalJson(item.to[k] ?? null));
  return changed.length > 0 && changed.every((k) => PLACE_FIELDS.has(k));
}

function ordinal(n) {
  const tens = n % 100;
  const suffix = tens >= 11 && tens <= 13 ? 'th' : ORDINAL_SUFFIX[n % 10] ?? 'th';
  return `${n}${suffix}`;
}

const ORDINAL_SUFFIX = Object.freeze({ 1: 'st', 2: 'nd', 3: 'rd' });

// A pain reduction kept for good (the PAIN option KEEP_REDUCED, reason `<KIND>_KEEP_REDUCED`; [PRO 2.3] T16) on an
// exercise with no weight yet lives in its week-one instruction, the reserve to find the weight with, raised by the
// reduction's (Stage 6 finding P7-02): told from the track as this version holds it, with the reserve of the version
// before when it differs. Null for any other item, or when the track has a weight or no such instruction.
function keptReserve(item, track, c) {
  const code = typeof item.reason?.code === 'string' ? item.reason.code : '';
  if (!code.endsWith('_KEEP_REDUCED') || track === null || track.rx?.load !== null) return null;
  const w = track.weekOne;
  if (!isObject(w) || w.kind !== 'find_working_weight' || !Number.isInteger(w.rir)) return null;
  const was = trackOf(c.parent, track.trackId)?.weekOne?.rir;
  const before = Number.isInteger(was) && was !== w.rir ? ` (was ${was})` : '';
  return Number.isInteger(w.reps) ? `find a weight for about ${w.reps} reps with ${w.rir} left${before}` : `find the weight with ${w.rir} reps left${before}`;
}

function valueChanges(from, to, track, c) {
  const a = isObject(from) ? from : {};
  const b = isObject(to) ? to : {};
  const changed = (k) => (Object.hasOwn(a, k) || Object.hasOwn(b, k)) && canonicalJson(a[k] ?? null) !== canonicalJson(b[k] ?? null);
  const type = track?.templateType ?? null;
  const weight = track?.method === 'top_backoff' ? 'top set weight' : LOAD_LABEL[type] ?? 'weight';
  const parts = [];
  if (changed('load') && !UNLOADED_TYPES.has(type)) parts.push(loadMove(weight, a.load, b.load, track, c));
  if (changed('sets') && Number.isInteger(b.sets)) parts.push(Number.isInteger(a.sets) ? move('sets', a.sets, b.sets) : `${b.sets} ${b.sets === 1 ? 'set' : 'sets'}`);
  if (changed('repRange')) parts.push(move('rep range', rangeOrNull(a.repRange), rangeOrNull(b.repRange)));
  if (changed('target')) parts.push(move('target reps', a.target ?? null, b.target ?? null));
  if (changed('durationSec')) parts.push(move('time per set', secondsOrNull(a.durationSec), secondsOrNull(b.durationSec)));
  if (changed('distanceM')) parts.push(move('distance per set', metresOrNull(a.distanceM), metresOrNull(b.distanceM)));
  if (changed('effort')) parts.push(move('reps in reserve', rirOrNull(a.effort), rirOrNull(b.effort)));
  if (changed('topSet')) {
    const x = isObject(a.topSet) ? a.topSet : {};
    const y = isObject(b.topSet) ? b.topSet : {};
    if (canonicalJson(x.repRange ?? null) !== canonicalJson(y.repRange ?? null)) parts.push(move('top set rep range', rangeOrNull(x.repRange), rangeOrNull(y.repRange)));
    if (canonicalJson(x.target ?? null) !== canonicalJson(y.target ?? null)) parts.push(move('top set target reps', x.target ?? null, y.target ?? null));
  }
  if (changed('backoff')) {
    const x = isObject(a.backoff) ? a.backoff : {};
    const y = isObject(b.backoff) ? b.backoff : {};
    if (canonicalJson(x.sets ?? null) !== canonicalJson(y.sets ?? null)) parts.push(move('back-off sets', x.sets ?? null, y.sets ?? null));
    if (canonicalJson(x.repRange ?? null) !== canonicalJson(y.repRange ?? null)) parts.push(move('back-off rep range', rangeOrNull(x.repRange), rangeOrNull(y.repRange)));
    if (canonicalJson(x.load ?? null) !== canonicalJson(y.load ?? null)) parts.push(loadMove('back-off weight', x.load, y.load, track, c));
  }
  if (changed('method') && typeof METHOD_WORDS[b.method] === 'string') {
    parts.push(`now progresses by ${METHOD_WORDS[b.method]}${typeof METHOD_WORDS[a.method] === 'string' ? ` (was ${METHOD_WORDS[a.method]})` : ''}`);
  }
  if (changed('ceiling')) {
    const ceiling = weightText(b.ceiling, track, c);
    const was = weightText(a.ceiling, track, c);
    if (ceiling !== null) parts.push(`builds back up to ${ceiling}`);
    else if (was !== null) parts.push(`no longer held at or below ${was}`);
  }
  if (changed('state') && b.state === 'PAIN_HOLD') parts.push('no weight increases while it hurts');
  if (changed('managed')) parts.push(b.managed === false ? 'now yours to set in the app: the plan no longer sets its weights and reps' : 'set by the plan again');
  if (changed('regions')) parts.push('its caution for the area you named is cleared');
  if (changed('lines') && b.lines === 0) parts.push("your own lines in the routine note removed, so the plan's routine note is back");
  if (changed('restSeconds')) parts.push(move('rest timer', restOrNull(a.restSeconds), restOrNull(b.restSeconds)));
  if (changed('noteMode')) parts.push(b.noteMode === 'user' ? 'its note is now yours: the plan no longer writes it' : 'its note is written by the plan again');
  return parts.filter((p) => typeof p === 'string' && p !== '');
}

const UNLOADED_TYPES = new Set(['reps_only', 'duration', 'distance_duration']);
const LOAD_LABEL = Object.freeze({ bodyweight_weighted: 'added weight', bodyweight_assisted: 'assistance' });
const IMPLEMENT_PAIR = 2;
const METHOD_WORDS = Object.freeze({
  double: 'adding reps within the range, then weight',
  linear: 'adding weight each session',
  top_backoff: 'a top set and back-off sets',
  duration: 'adding time',
  carry: 'adding distance or time, then weight',
});
const RX_FIELDS = ['load', 'sets', 'repRange', 'target', 'durationSec', 'distanceM'];

function rxLike(v) {
  return isObject(v) && RX_FIELDS.some((k) => Object.hasOwn(v, k));
}

function move(label, from, to) {
  if (from === null && to === null) return '';
  if (from === null) return `${label} ${to}`;
  if (to === null) return `no ${label} (was ${from})`;
  return `${label} ${from} -> ${to}`;
}

function loadMove(label, from, to, track, c) {
  const x = weightText(from, track, c);
  const y = weightText(to, track, c);
  if (x === null && y === null) return '';
  if (x === null) return `${label} set to ${y}`;
  if (y === null) return `${label} to find again in your next session`;
  return `${label} ${x} -> ${y}`;
}

// A load in the track's own unit, as the session table shows it ("12.5 kg each" for a two-implement exercise).
function weightText(value, track, c) {
  if (!Number.isInteger(value) || (track?.unit !== 'kg' && track?.unit !== 'lb')) return null;
  const each = entryOf(c.db, track.entryId)?.implements === IMPLEMENT_PAIR ? ' each' : '';
  return `${displayLoad(value, track.unit, 'load')}${each}`;
}

function rangeOrNull(range) {
  return Array.isArray(range) && range.length === 2 ? rangeText(range) : null;
}

function secondsOrNull(sec) {
  return Number.isInteger(sec) && sec > 0 ? restText(sec) : null;
}

function restOrNull(sec) {
  return Number.isInteger(sec) ? restText(sec) : null;
}

function metresOrNull(m) {
  return Number.isInteger(m) ? `${m} m` : null;
}

function rirOrNull(effort) {
  if (!isObject(effort) || !Number.isInteger(effort.rirMin)) return null;
  return effort.rirMin === effort.rirMax || !Number.isInteger(effort.rirMax) ? `${effort.rirMin}` : `${effort.rirMin}-${effort.rirMax}`;
}

// The slot fields a re-fit changes ([PRO 2.22] step 4) as its `paths` name them (`/sessions/<i or key>/slots/<j or
// key>/<field>`), told from the slot as this version holds it, for the fields `from` and `to` do not carry: the rest
// from the parent version's slot of the same exercise when `c.parent` holds one, and a superset by its partner.
function slotFieldChanges(plan, paths, held, c) {
  const out = [];
  const seen = new Set();
  for (const p of listOf(paths)) {
    const m = typeof p === 'string' ? SLOT_FIELD_PATH.exec(p) : null;
    if (m === null || held.has(m[3]) || seen.has(m[3]) || !Object.hasOwn(SLOT_FIELD_WORDS, m[3])) continue;
    seen.add(m[3]);
    const session = sessionAt(plan, m[1]);
    const slot = slotAt(plan, m[1], m[2]);
    out.push(SLOT_FIELD_WORDS[m[3]](slot, { session, before: parentSlot(c.parent, session?.key, slot), c }));
  }
  return out;
}

const SLOT_FIELD_PATH = /^\/sessions\/([^/]+)\/slots\/([^/]+)\/([A-Za-z]+)$/;
const SLOT_FIELD_WORDS = Object.freeze({
  restSeconds: (slot, { before }) => {
    if (!Number.isInteger(slot?.restSeconds)) return 'rest timer changed';
    if (Number.isInteger(before?.restSeconds) && before.restSeconds !== slot.restSeconds) return move('rest timer', restText(before.restSeconds), restText(slot.restSeconds));
    return `rest timer now ${restText(slot.restSeconds)}`;
  },
  cautionIds: (slot, { before }) => (before === null ? 'safety cautions in its note updated' : cautionText(before, slot) ?? 'safety cautions in its note updated'),
  extraRir: (slot) => (Number.isInteger(slot?.extraRir) && slot.extraRir > 0 ? `now ${slot.extraRir} extra ${slot.extraRir === 1 ? 'rep' : 'reps'} in reserve` : 'no extra reps in reserve'),
  supersetGroup: (slot, { session, c }) => {
    if (!Number.isInteger(slot?.supersetGroup)) return 'no longer in a superset';
    const partners = partnersOf(session, slot, c);
    return partners.length > 0 ? `now in a superset with ${joinAnd(partners)}` : 'now in a superset';
  },
  warmups: () => 'ramp sets updated',
});

// The cautions a slot's note gained or lost against the same exercise's slot in the version before; null when none.
function cautionText(before, slot) {
  const was = new Set(listOf(before?.cautionIds));
  const now = new Set(listOf(slot?.cautionIds));
  const added = [...now].filter((id) => !was.has(id)).length;
  const removed = [...was].filter((id) => !now.has(id)).length;
  const parts = [];
  if (added > 0) parts.push(added === 1 ? 'a new safety caution in its note' : `${added} new safety cautions in its note`);
  if (removed > 0) parts.push(removed === 1 ? 'a safety caution taken out of its note' : `${removed} safety cautions taken out of its note`);
  return parts.length > 0 ? parts.join(', ') : null;
}

// The other members of a slot's superset in its session, by exercise.
function partnersOf(session, slot, c) {
  if (!Number.isInteger(slot?.supersetGroup)) return [];
  return listOf(session?.slots).filter((s) => s !== slot && s?.supersetGroup === slot.supersetGroup).map((s) => exerciseTitle(s, c));
}

function sessionAt(plan, sessionPart) {
  const sessions = listOf(plan?.prescription?.sessions);
  return (/^\d+$/.test(sessionPart) ? sessions[Number(sessionPart)] : sessions.find((s) => s?.key === sessionPart)) ?? null;
}

// The parent version's slot of the same exercise in the same session: the slot of the same track, else of the same key
// when it holds the same exercise.
function parentSlot(parent, sessionKey, slot) {
  if (!isObject(parent) || !isObject(slot)) return null;
  const slots = listOf(sessionOf(parent, sessionKey)?.slots);
  return slots.find((s) => typeof slot.trackId === 'string' && s?.trackId === slot.trackId)
    ?? slots.find((s) => s?.key === slot.key && s?.entryId === slot.entryId && s?.templateId === slot.templateId) ?? null;
}

function slotAt(plan, sessionPart, slotPart) {
  const sessions = listOf(plan?.prescription?.sessions);
  const session = /^\d+$/.test(sessionPart) ? sessions[Number(sessionPart)] : sessions.find((s) => s?.key === sessionPart);
  const slots = listOf(session?.slots);
  return (/^\d+$/.test(slotPart) ? slots[Number(slotPart)] : slots.find((s) => s?.key === slotPart)) ?? null;
}

// A new order of a session's exercises in words: the fewest exercises that moved (those outside a longest run that
// kept its order), each placed against its new neighbour ("Leg Press (Machine) now comes before Romanian Deadlift").
function orderText(plan, sessionKey, from, to, c) {
  const after = listOf(to).filter((k) => typeof k === 'string');
  const before = listOf(from).filter((k) => typeof k === 'string' && after.includes(k));
  const kept = after.filter((k) => before.includes(k));
  const moves = orderMoves(kept, kept.map((k) => before.indexOf(k)), (key) => slotTitle(plan, key, c, sessionKey));
  return moves.length > 0 ? moves.join('; ') : 'exercise order changed';
}

// `kept` in their new order with `rank`, each one's place before: the moves of those outside a longest run that kept
// its order, each against its new neighbour; a move whose names are unknown is left out.
function orderMoves(kept, rank, name) {
  const stay = increasingRun(rank);
  const moves = [];
  kept.forEach((key, i) => {
    if (stay.has(i)) return;
    const up = i < rank[i] || i === 0;
    const other = up ? kept[i + 1] : kept[i - 1];
    if (other === undefined || name(key) === null || name(other) === null) return;
    moves.push(`${name(key)} now comes ${up ? 'before' : 'after'} ${name(other)}`);
  });
  return moves;
}

// The indexes of one longest strictly increasing run of `values` (patience sorting; deterministic).
function increasingRun(values) {
  const tails = [];
  const prev = values.map(() => -1);
  values.forEach((v, i) => {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / HALF);
      if (values[tails[mid]] < v) lo = mid + 1;
      else hi = mid;
    }
    prev[i] = lo > 0 ? tails[lo - 1] : -1;
    tails[lo] = i;
  });
  const out = new Set();
  for (let i = tails.length > 0 ? tails[tails.length - 1] : -1; i >= 0; i = prev[i]) out.add(i);
  return out;
}

// The superset pairs an app edit formed or ended, from its `to` (`{slotKey: group or null}`), named by the members
// of each pair as the session now holds them (else by the members the item lists).
function pairsText(plan, sessionKey, to, c) {
  const session = c.stale === true ? null : sessionOf(plan, sessionKey);
  const groups = new Map();
  const single = [];
  for (const [key, group] of Object.entries(isObject(to) ? to : {})) {
    const title = slotTitle(plan, key, c, sessionKey);
    if (Number.isInteger(group)) groups.set(group, [...(groups.get(group) ?? []), ...(title === null ? [] : [title])]);
    else if (title !== null) single.push(`${title} no longer in a superset`);
  }
  const pairs = [...groups.keys()].sort((x, y) => x - y)
    .map((g) => {
      const held = listOf(session?.slots).filter((s) => s?.supersetGroup === g).map((s) => exerciseTitle(s, c));
      return held.length > 1 ? held : groups.get(g);
    })
    .filter((names) => names.length > 1)
    .map((names) => `${joinAnd(names)} now done as a superset`);
  const parts = [...pairs, ...single];
  return parts.length > 0 ? parts.join('; ') : 'superset pairs changed';
}

function layoutText(plan, keys, count) {
  const titles = keys.filter((k) => typeof k === 'string').map((k) => sessionLabel(plan, k));
  const n = Number.isInteger(count) ? count : titles.length;
  return `new layout of ${n} ${n === 1 ? 'session' : 'sessions'} a week${titles.length > 0 ? `: ${titles.join('; ')}` : ''}`;
}

// What a new layout, a rebuild or a restored layout changed, against the version it replaced (`c.parent`; none without
// it): for a new layout or a rebuild, the updated answers that shape the plan that no PROFILE_UPDATE line of this
// changelog names (a rebuild records none); then per session the exercises dropped and added, each kept exercise's
// sets, rep range, reps in reserve, rest, superset and cautions where they changed and no other line of this changelog
// already gives the value it ends at, and the exercises that moved. Loads and rep targets are the progression lines'.
function layoutDetail(plan, item, c) {
  const parent = c.parent;
  if (parent === null) return [];
  const out = [];
  if (item.kind === 'RESTRUCTURE') {
    const named = new Set(listOf(c.items).filter((i) => i.kind === 'PROFILE_UPDATE').flatMap((i) => listOf(i.scope?.fields ?? i.reason?.params?.fields)));
    const answers = PLAN_SHAPING.filter((f) => !named.has(f))
      .map((f) => {
        const values = answerValues(f, parent.profile, plan?.profile);
        return values === null ? null : `${FIELD_WORDS[f]} ${values}`;
      })
      .filter((text) => text !== null);
    if (answers.length > 0) out.push(`Your answers: ${answers.join('; ')}`);
  }
  const sessions = sessionChanges(parent, plan, c, statedValues(c.items, listOf(c.items).findLastIndex(isLayoutItem)));
  out.push(...sessions);
  if (sessions.length === 0) {
    const v = parent.header?.version;
    out.push(`${Number.isInteger(v) ? `Against version ${v}, nothing` : 'Nothing'} else changes in the sessions' exercises, order, sets, rests or supersets`);
  }
  return out;
}

// The answers whose change reshapes the plan (the session length, the days, the exercises per session, the plan type
// and the goals), the ones a new layout or a rebuild follows.
const PLAN_SHAPING = ['sessionCapMin', 'schedule', 'exercisesPerSession', 'planType', 'goals'];

// An answer's old and new value in words ("45 -> 40 min"), for the plan-shaping answers and the plain settings; null
// when it did not change or is not one of them (the others are named only).
function answerValues(field, before, after) {
  const words = ANSWER_VALUE_WORDS[field];
  if (typeof words !== 'function' || !isObject(before) || !isObject(after)) return null;
  const x = words(before[field]);
  const y = words(after[field]);
  return x === null || y === null || x === y ? null : `${x} -> ${y}${field === 'sessionCapMin' ? ' min' : ''}`;
}

const ANSWER_VALUE_WORDS = Object.freeze({
  sessionCapMin: (v) => (Number.isInteger(v) ? String(v) : null),
  schedule: (v) => (Number.isInteger(v?.days) ? String(v.days) : null),
  exercisesPerSession: (v) => (v === 'auto' ? 'as the time allows' : Number.isInteger(v) ? String(v) : null),
  planType: (v) => (typeof v === 'string' ? codeWords(v) : null),
  goals: (v) => (Array.isArray(v) && v.every((g) => typeof g === 'string') ? joinAnd(v.map((g) => GOAL_WORDS[g] ?? codeWords(g))) : null),
  warmupSets: (v) => (typeof v === 'boolean' ? (v ? 'yes' : 'no') : null),
  supersets: (v) => (typeof v === 'string' ? SUPERSET_WORDS[v] ?? codeWords(v) : null),
});
const GOAL_WORDS = Object.freeze({ lean: 'leaner', strength: 'stronger', mass: 'more muscle' });
const SUPERSET_WORDS = Object.freeze({ no: 'no', if_needed: 'if needed', preferred: 'preferred' });

// Per track, the values the changelog's lines already give: the sets, rep range and reps in reserve an item ends at,
// and the rest, superset and cautions an item states for a slot of the track (an app's rest, a re-fit's slot fields
// after the last new layout), and the sessions an item after the last new layout drops the track's exercise from
// (`droppedFrom`, told under that session on the item's own line).
function statedValues(list, layoutAt) {
  const out = new Map();
  const of = (id) => {
    if (!out.has(id)) out.set(id, {});
    return out.get(id);
  };
  listOf(list).forEach((item, i) => {
    const id = item?.scope?.trackId;
    if (typeof id !== 'string') return;
    const a = isObject(item.from) ? item.from : {};
    const b = isObject(item.to) ? item.to : {};
    for (const f of ['sets', 'repRange', 'effort']) {
      if (Object.hasOwn(b, f) && canonicalJson(a[f] ?? null) !== canonicalJson(b[f] ?? null)) of(id)[f] = b[f];
    }
    if (Object.hasOwn(b, 'restSeconds')) of(id).restSeconds = true;
    if (i < layoutAt) return;
    if (slotRemoval(item)) of(id).droppedFrom = [...listOf(of(id).droppedFrom), item.scope.session];
    for (const p of listOf(item.paths)) {
      const m = typeof p === 'string' ? SLOT_FIELD_PATH.exec(p) : null;
      if (m !== null && SLOT_STATED.has(m[3])) of(id)[m[3]] = true;
    }
  });
  return out;
}

const SLOT_STATED = new Set(['restSeconds', 'supersetGroup', 'cautionIds']);

// Each session's changes against the version before, a line per session that changed: a new session with its
// exercises, a session no longer in the plan, a renamed one, and the exercise changes of `slotChanges`.
function sessionChanges(parent, plan, c, stated) {
  const before = activeSessions(parent);
  const after = activeSessions(plan);
  const out = [];
  for (const s of after) {
    const title = oneLine(s.title);
    const old = before.find((p) => p.key === s.key) ?? null;
    if (old === null) {
      const names = listOf(s.slots).map((slot) => exerciseTitle(slot, c));
      out.push(`${title}: a new session${names.length > 0 ? ` with ${joinAnd(names)}` : ''}`);
      continue;
    }
    const was = oneLine(old.title);
    const parts = slotChanges(parent, old, plan, s, c, stated);
    if (was !== title) parts.unshift(`renamed from "${was}"`);
    if (parts.length > 0) out.push(`${title}: ${parts.join('; ')}`);
  }
  for (const p of before) if (!after.some((s) => s.key === p.key)) out.push(`${oneLine(p.title)}: no longer in the plan`);
  return out;
}

// One session's exercise changes: a slot is the same exercise as a slot of the version before when it continues its
// track, else when it is the same exercise; the rest were dropped or added.
function slotChanges(parent, old, plan, session, c, stated) {
  const before = listOf(old.slots).filter(isObject);
  const after = listOf(session.slots).filter(isObject);
  const match = new Map();
  const free = new Set(before);
  const pick = (test) => {
    for (const slot of after) {
      if (match.has(slot)) continue;
      const found = before.find((b) => free.has(b) && test(b, slot));
      if (found === undefined) continue;
      match.set(slot, found);
      free.delete(found);
    }
  };
  pick((b, slot) => typeof slot.trackId === 'string' && b.trackId === slot.trackId);
  pick((b, slot) => (b.entryId ?? null) === (slot.entryId ?? null) && b.templateId === slot.templateId);
  const told = (b) => listOf(stated.get(b.trackId)?.droppedFrom).includes(session.key);
  const parts = before.filter((b) => free.has(b) && !told(b)).map((b) => `${exerciseTitle(b, c)} dropped`);
  for (const slot of after) {
    const b = match.get(slot);
    if (b === undefined) {
      const shape = slot.managed === false ? DASH : setsText(slotSets(plan, slot, { R: c.R, db: c.db, lenient: true }).sets.filter((s) => s.part !== 'warmup'));
      parts.push(`${exerciseTitle(slot, c)} added${shape === DASH ? '' : ` (${shape})`}`);
      continue;
    }
    const changes = exerciseChanges({ parent, old, slot: b }, { plan, session, slot }, c, stated.get(slot.trackId) ?? {});
    if (changes.length > 0) parts.push(`${exerciseTitle(slot, c)} ${changes.join(', ')}`);
  }
  parts.push(...pairChanges(old, session, match, c, stated));
  const kept = after.filter((slot) => match.has(slot));
  parts.push(...orderMoves(kept, kept.map((slot) => before.indexOf(match.get(slot))), (slot) => exerciseTitle(slot, c)));
  return parts;
}

// The supersets a session formed and ended against the version before (`match`: each kept slot's slot before), once
// per pair: a pair whose members were not one pair before ("A and B now done as a superset"), and a former pair whose
// kept members are in none now ("A and B no longer done as a superset", or one member when the other left or moved on);
// a pair whose every member's track another line already gives its superset for is left out.
function pairChanges(old, session, match, c, stated) {
  const groups = (s) => {
    const out = new Map();
    for (const slot of listOf(s.slots).filter(isObject)) if (Number.isInteger(slot.supersetGroup)) out.set(slot.supersetGroup, [...(out.get(slot.supersetGroup) ?? []), slot]);
    return [...out.values()].filter((members) => members.length > 1);
  };
  const told = (members) => members.every((m) => stated.get(m.trackId)?.supersetGroup === true);
  const was = groups(old);
  const out = [];
  for (const members of groups(session)) {
    const before = members.map((m) => match.get(m));
    const same = was.some((g) => g.length === members.length && before.every((b) => g.includes(b)));
    if (!same && !told(members)) out.push(`${joinAnd(members.map((m) => exerciseTitle(m, c)))} now done as a superset`);
  }
  const now = new Map([...match].map(([slot, b]) => [b, slot]));
  for (const g of was) {
    const single = g.map((b) => now.get(b)).filter((slot) => slot !== undefined && !Number.isInteger(slot.supersetGroup));
    if (single.length === 0 || told(single)) continue;
    out.push(`${joinAnd(single.map((slot) => exerciseTitle(slot, c)))} no longer ${single.length > 1 ? 'done as a superset' : 'in a superset'}`);
  }
  return out;
}

// One kept exercise's changes, from `was` (the version before) to `now`, leaving out a value another line gives.
function exerciseChanges(was, now, c, stated) {
  const a = was.slot;
  const b = now.slot;
  const mine = (slot) => slot.managed !== false;
  if (mine(a) !== mine(b)) return [mine(b) ? 'set by the plan again' : 'now yours to set in the app'];
  if (!mine(b)) return [];
  const parts = [];
  const x = trackOf(was.parent, a.trackId)?.rx ?? {};
  const track = trackOf(now.plan, b.trackId);
  const y = track?.rx ?? {};
  const field = (f, label, text) => {
    const from = text(x[f] ?? null);
    const to = text(y[f] ?? null);
    if (from === to || (Object.hasOwn(stated, f) && canonicalJson(stated[f]) === canonicalJson(y[f] ?? null))) return;
    parts.push(move(label, from, to));
  };
  field('sets', 'sets', (v) => (Number.isInteger(v) ? String(v) : null));
  field('repRange', 'rep range', rangeOrNull);
  field('effort', 'reps in reserve', rirOrNull);
  if (a.trackId !== b.trackId && x.load !== y.load) parts.push(loadMove('weight', x.load, y.load, track, c));
  if (stated.restSeconds !== true && Number.isInteger(b.restSeconds) && a.restSeconds !== b.restSeconds) parts.push(move('rest timer', restOrNull(a.restSeconds), restOrNull(b.restSeconds)));
  if (stated.cautionIds !== true) {
    const cautions = cautionText(a, b);
    if (cautions !== null) parts.push(cautions);
  }
  return parts.filter((p) => typeof p === 'string' && p !== '');
}

// The exercises a temporary change covers: the item's own tracks, else those another item of this changelog gives the
// same overlay, else the overlay's scope in this version or the one before; a plan-wide one (an easy week) covers all.
function overlaySubject(plan, scope, c) {
  const id = typeof scope.overlay === 'string' ? scope.overlay : null;
  let tracks = listOf(scope.tracks);
  if (tracks.length === 0 && id !== null) {
    const other = listOf(c.items).find((i) => i?.scope?.overlay === id && listOf(i.scope.tracks).length > 0);
    tracks = listOf(other?.scope?.tracks ?? plan?.prescription?.overlays?.[id]?.scope?.tracks ?? c.parent?.prescription?.overlays?.[id]?.scope?.tracks);
  }
  const names = tracks.map((t) => trackLabel(plan, t, c)).filter((t) => t !== null);
  return names.length > 0 ? joinAnd(names) : 'All sessions';
}

// An easy week or a pain reduction starting, under way or ending (the overlays of [PRO 2.14]), or restored by a rollback.
function overlayText(item) {
  const from = isObject(item.from) ? item.from : null;
  const to = isObject(item.to) ? item.to : null;
  if (Number.isInteger(to?.sessions) && item.kind === 'OVERLAY_ADDED') {
    const of = item.reason?.params?.of;
    return `easy week: ${to.sessions}${Number.isInteger(of) ? ` of ${of}` : ''} ${to.sessions === 1 && !Number.isInteger(of) ? 'session' : 'sessions'} done`;
  }
  if (item.kind === 'OVERLAY_REVERSED' && item.reason?.code === 'KEEP_REDUCED') return 'the temporary pain reduction becomes part of the plan';
  if (from === null && to !== null) return OVERLAY_START[to.kind] ?? 'a temporary change starts';
  if (from !== null && to === null) return OVERLAY_END[from.kind] ?? 'a temporary change ends';
  if (Array.isArray(to?.tracks) && to.kind === undefined) return 'the temporary lighter loads end for this exercise';
  return 'a temporary change restored as it was';
}

const OVERLAY_START = Object.freeze({
  EASY_WEEK: 'an easy week starts: fewer sets, a little lighter and further from failure',
  PAIN_REDUCTION: 'lighter loads while it hurts',
});
const OVERLAY_END = Object.freeze({
  EASY_WEEK: 'the easy week is over: the planned weights and sets return',
  PAIN_REDUCTION: 'the lighter loads for the pain end',
});

function fieldsText(fields) {
  const names = listOf(fields).filter((f) => typeof f === 'string').map((f) => FIELD_WORDS[f] ?? codeWords(f));
  return names.length > 0 ? `updated ${joinAnd(names)}` : 'updated';
}

// The updated answers of a PROFILE_UPDATE item by name, with the old and new value of a plan-shaping answer or a plain
// setting when the version before is given ("updated session length (45 -> 40 min)"); other answers are named only.
function answersText(fields, plan, c) {
  const names = listOf(fields).filter((f) => typeof f === 'string').map((f) => {
    const values = answerValues(f, c.parent?.profile, plan?.profile);
    return `${FIELD_WORDS[f] ?? codeWords(f)}${values === null ? '' : ` (${values})`}`;
  });
  return names.length > 0 ? `updated ${joinAnd(names)}` : 'updated';
}

// Profile fields in words. A PROFILE_UPDATE item names the changed fields, never their values ([PRO 2.17]); plan.md
// adds the values only of the plan-shaping answers and plain settings (`answerValues`), read from this version's
// profile and the one before, never an injury, health or other personal answer.
const FIELD_WORDS = Object.freeze({
  planName: 'plan name', language: 'language', experience: 'experience', goals: 'goals', schedule: 'days a week',
  sessionCapMin: 'session length', exercisesPerSession: 'exercises per session', focus: 'focus muscles',
  injuries: 'injuries', health: 'health answers', population: 'age group', conservative: 'caution level',
  planType: 'plan type', customSessions: 'session layout', equipment: 'equipment', units: 'units',
  bodyweight: 'body weight', preferences: 'exercise preferences', warmupSets: 'warm-up sets', supersets: 'supersets',
  optOuts: 'opt-outs', excludedMuscles: 'excluded muscles', knownLifts: 'known lifts', lifestyle: 'sleep and recovery',
  anythingElse: 'other notes', acceptedDecisions: 'the trade-offs you accepted', overrides: 'exercise overrides',
  strengthOverrides: 'starting weights',
});

// Why, in words: an accepted proposal option names the proposal and the user's choice; an answered question says so;
// any other reason by its code. An item is never called the user's answer from its `auto` flag alone, which is also
// false for an edit adopted from the app with no question. An item a track proposal's option made to another exercise
// than the proposal's own names the proposal's exercise (`otherExercise`; final coach finding P11F-02): a change a new
// layout made to an exercise that continues is "part of the new layout" for the choice on that exercise, and never
// reads as if the exercise it is about was the one left out, in pain or stalled.
function whyText(item, plan, c) {
  if (item.kind === 'PROPOSAL_OPENED') return '';
  const code = typeof item.reason?.code === 'string' ? item.reason.code : '';
  const params = isObject(item.reason?.params) ? item.reason.params : {};
  const proposal = typeof params.proposalId === 'string' ? proposalOf(plan, params.proposalId) : null;
  let why = typeof params.proposalId === 'string' ? choiceWords(code, proposal, otherExercise(plan, item, proposal, c), layoutSlotItem(item)) : '';
  if (why === '') {
    const words = REASON_WORDS[code];
    why = typeof words === 'function' ? words(params) : words ?? codeWords(code);
  }
  if (item.kind === 'REFIT' && (code === 'PROFILE_CHANGE' || code === 'INPUT_CHANGE')) why = `brought in line with ${why}`;
  const answered = typeof params.questionId === 'string' || listOf(params.questionIds).length > 0 || (item.kind === 'ADOPTED_EDIT' && askedInSync(code, params));
  if (answered && !ANSWER_CODES.has(code)) why = `${why}, on your answer`;
  return why;
}

const ANSWER_CODES = new Set(['VALIDATOR_ANSWER', 'ENTERED_WEIGHT', 'PUT_PLAN_BACK']);

// An edit adopted from the app only after the user answered a reconciliation question, told by the classes its reason
// records ([SYN 2.3.7, 2.3.10]): a value change `ambiguous` (question `value`, "Keep Hevy's numbers"), a cleared range
// `auto-range` (question `range-cleared`), a layout `stale` (question `stale`, "Keep Hevy's layout"), and a removal the
// "Update Routine" mirrored (`mirror`, question `removal`, "Keep them out"); and an exercise swapped in or added that
// the `set-type` question's "Keep mine unmanaged" left to the user (`setTypes`). Every other class is adopted with no
// question (V5, R2, S2 apart from removals, S3, E1), and an item that records no class claims no answer.
function askedInSync(code, params) {
  const classes = [params.class, ...listOf(params.classes)].filter((x) => typeof x === 'string');
  return classes.some((x) => ASKED_CLASSES.has(x)) || (code === 'APP_REMOVAL' && classes.includes('mirror')) || params.setTypes === true;
}

const ASKED_CLASSES = new Set(['ambiguous', 'auto-range', 'stale']);

// An accepted proposal option's reason, `<KIND>_<OPTION>` (or the kind alone), as the proposal and the choice; the
// proposal record (`proposalOf`) words a `PROGRESS_BEYOND` by what held the exercise (`aboutWords`). `exercise`, the
// proposal's exercise for an item about another one (`otherExercise`), is named in the words: a slot change of a new
// layout (`layout`) as part of that layout, any other item with what the proposal was about said of that exercise.
function choiceWords(code, proposal = null, exercise = null, layout = false) {
  const kind = Object.keys(PROPOSAL_WORDS).filter((k) => code === k || code.startsWith(`${k}_`)).sort((x, y) => y.length - x.length)[0];
  if (kind === undefined) return code === '' ? 'you chose this' : `you chose: ${codeWords(code)}`;
  const about = exercise === null ? aboutWords(kind, proposal) : aboutExercise(aboutWords(kind, proposal), exercise);
  const option = code.slice(kind.length + 1);
  const accepted = option === '' || option === kind;
  if (exercise !== null && layout) return `part of the new layout for your choice on ${exercise}: ${accepted ? 'you accepted it' : optionWords(option)}`;
  if (accepted) return `${about}; you accepted it`;
  return `${about}; you chose to ${optionWords(option)}`;
}

// What a proposal was about, said of the exercise named (`title`) rather than of the item's own: "this exercise" and
// "the exercise" become the title, a leading "it" the title, and words that name no exercise gain it in brackets.
function aboutExercise(about, title) {
  if (/\bthis exercise\b/.test(about)) return about.replace(/\bthis exercise\b/, title);
  if (/^the exercise\b/.test(about)) return about.replace(/^the exercise\b/, title);
  if (/^it\b/.test(about)) return about.replace(/^it\b/, title);
  return `${about} (${title})`;
}

// The exercise of the track proposal an item records the choice on (`proposal`, its `scope.trackId`), by its exact
// Hevy title, when the item is about another exercise: its own track is another, and neither its `from` nor its `to`
// names the proposal's exercise. Null when the item is the proposal's own exercise's, when it is a swap or a retirement
// (`SWAP`, `RETIRED`: its own words name the exercise the choice took out), when the proposal has no track, or when the
// plan no longer holds that track.
function otherExercise(plan, item, proposal, c) {
  const trackId = proposal?.scope?.trackId;
  const track = typeof trackId === 'string' ? trackOf(plan, trackId) : null;
  if (track === null || item.kind === 'SWAP' || item.kind === 'RETIRED' || item.scope?.trackId === trackId) return null;
  const named = [item.from, item.to].filter(isObject).map((ref) => ref.entryId).filter((id) => typeof id === 'string');
  if (typeof track.entryId === 'string' && named.includes(track.entryId)) return null;
  return trackTitle(track, c);
}

// A per-slot item of a new layout an accepted option adopted (recalculation's `addSlotItems`, rule `<rule>.slot`): a
// slot the layout added, removed or changed (sets, rest, superset, position).
function layoutSlotItem(item) {
  return item.kind === 'OPTION_APPLIED' && typeof item.rule === 'string' && item.rule.endsWith('.slot');
}

function proposalWords(kind, code, proposal = null) {
  const about = aboutWords(kind, proposal) ?? codeWords(kind ?? 'suggestion');
  const detail = kind === 'STALL' && typeof REASON_WORDS[code] === 'string' ? REASON_WORDS[code] : '';
  return detail === '' ? about : `${about} (${detail})`;
}

// What a proposal is about: its kind's words, and a `PROGRESS_BEYOND` by what holds the exercise at its ceiling when the
// proposal record says (`beyondWords`), so a body-weight exercise is never said to have outgrown a weight (Stage 6
// finding P3-11).
function aboutWords(kind, proposal) {
  const beyond = kind === 'PROGRESS_BEYOND' && isObject(proposal) && proposal.kind === kind ? beyondWords(proposal) : null;
  return beyond ?? PROPOSAL_WORDS[kind];
}

// A `PROGRESS_BEYOND` by its reason code [PRO 2.2, 2.8, 2.10, 2.23] and the load it opened at (its trigger's `load`, as
// [PRO 2.12] records it): `NO_ASSISTANCE_LEFT`, no assistance left to take away; `AT_DURATION_CAP`, a hold at its most
// seconds; `NO_HEAVIER_LOAD` at a load above 0, the heaviest weight available; `NO_HEAVIER_LOAD` with no load or an
// added load of 0 (a reps-only exercise, or body weight alone, which is no weight; DESIGN.md 10.1 PROGRESS), the most
// reps, or for a carry, whose reason records its time or distance cap, the most time or distance. Null when the record
// does not tell (no load recorded, an unknown code), so the kind's own words stand.
function beyondWords(p) {
  const code = p.reason?.code;
  if (code === 'NO_ASSISTANCE_LEFT') return BEYOND_WORDS.assistance;
  if (code === 'AT_DURATION_CAP') return BEYOND_WORDS.seconds;
  if (code !== 'NO_HEAVIER_LOAD') return null;
  const trigger = isObject(p.trigger) ? p.trigger : {};
  const params = isObject(p.reason?.params) ? p.reason.params : {};
  const load = Object.hasOwn(trigger, 'load') ? trigger.load : params.load;
  if (typeof load === 'number' && Number.isFinite(load) && load > 0) return BEYOND_WORDS.load;
  if (load !== null && load !== 0) return null;
  return params.cap !== undefined && params.cap !== null ? BEYOND_WORDS.carry : BEYOND_WORDS.reps;
}

const BEYOND_WORDS = Object.freeze({
  load: 'you have outgrown the heaviest weight available',
  reps: 'you have reached the most reps this exercise allows',
  seconds: 'you have reached the most seconds this exercise allows',
  carry: 'you have reached the most time or distance this exercise allows',
  assistance: 'you no longer need assistance',
});

// The plan's record of a proposal by id (`runtime.proposals`, which keeps accepted and declined ones), else null.
function proposalOf(plan, proposalId) {
  const p = typeof proposalId === 'string' ? plan?.runtime?.proposals?.[proposalId] : null;
  return isObject(p) ? p : null;
}

function optionWords(option) {
  return OPTION_WORDS[option] ?? codeWords(option);
}

// Proposal kinds ([PRO 2.12, 2.13]) and their options, in the words the recalculate-plan skill uses. `PROGRESS_BEYOND`'s
// words here hold for every reason; plan.md uses them only when the proposal record does not tell what holds the
// exercise (`beyondWords`).
const PROPOSAL_WORDS = Object.freeze({
  STALL: 'progress has stalled',
  REPEATED_REDUCTIONS: 'the weight was lowered more than once recently',
  COARSE_STEP: 'the next weight step is a big jump',
  PROGRESS_BEYOND: 'you have outgrown what this exercise can offer',
  AT_MINIMUM_LOAD: 'the lightest weight available is still too heavy',
  SKIP: 'it was left out of its routine several times',
  PAIN: 'pain reported where this exercise loads',
  REENTRY: 'a break since your last session',
  EASY_WEEK: 'an easy week is suggested',
  EASY_WEEK_REACTIVE: 'an easy week is suggested',
  EASY_WEEK_PLANNED: 'an easy week is due',
  RESTRUCTURE_SHORTER: 'recent sessions ran over your time limit',
  RESTRUCTURE_FEWER_DAYS: 'fewer sessions were done than planned',
  RETURN_TO_LEVEL: 'your lighter return block is done',
  VOLUME_UP: 'a little more weekly volume is suggested',
  VOLUME_DOWN: 'a little less weekly volume is suggested',
  SAFETY_SWAP: "the exercise no longer fits your answers, your equipment or Hevy's catalog",
  PROFILE_RESTRUCTURE: 'your new answers need a new layout',
});

const OPTION_WORDS = Object.freeze({
  TAKE_THE_JUMP: 'take the jump',
  SET_COUNT: 'change the number of sets',
  ADD_SETS: 'add sets',
  REMOVE_SETS: 'remove sets',
  CHANGE_REP_RANGE: 'use a new rep range',
  SWAP_VARIATION: 'swap to a similar exercise',
  SWAP: 'swap it',
  DROP: 'drop it',
  DROP_AND_REDISTRIBUTE: 'drop it and give its sets to other exercises',
  MOVE: 'move it to another session',
  EASY_WEEK: 'take an easy week',
  SWITCH_TO_DOUBLE: 'add reps first, then weight',
  KEEP_REDUCED: 'keep it lighter',
  RESTART_LIGHTER: 'restart lighter and build back',
  KEEP_CURRENT: 'keep the current plan',
  UNDO_CHANGE: 'undo the change',
  KEEP_AS_IS: 'keep it as is',
  GENERATED: 'take the new layout',
});

// Reason codes of changelog items and proposals ([PRO 2.17]; [SYN 2.4] for edits adopted from the app) in words.
const APP_KEPT = 'your change in the app, kept';
const REASON_WORDS = Object.freeze({
  ALL_SETS_AT_TOP: 'every set reached the top of the rep range',
  TARGET_MET: 'you reached the rep target',
  ALL_SETS_DONE: 'every set done as planned',
  ALL_SETS_DONE_HEAVIER: 'every set done, heavier than planned',
  ALL_SETS_AT_TIME: 'every set held for the full time',
  AT_CAP: 'at the most time or distance the plan uses, so the weight goes up instead',
  BELOW_RANGE_TWICE: 'below the rep range twice in a row',
  SHORT_TWICE: 'short of the target twice in a row',
  FAILED_TWICE: 'reps missed twice in a row, so a step back to build up again',
  RPE_AUTOREG: 'set from the effort you logged on the top set',
  CALIBRATED: 'a working weight found from your sessions',
  USER_WENT_HEAVIER: 'you lifted more than planned',
  USER_WENT_LIGHTER_TWICE: 'you went lighter than planned twice',
  APP_EXERCISE_TARGETS: 'targets for the exercise you put in the app, from what you logged',
  ENTERED_WEIGHT: 'the weight you entered',
  WORKOUT_AMENDED: 'a logged workout was edited or deleted',
  BODYWEIGHT_CHANGED: 'your body weight changed',
  GAP: (p) => `back after a break${Number.isInteger(p.gapDays) ? ` of ${p.gapDays} days` : ''}, so it restarts lighter and builds back`,
  REACHED: 'back at the weight from before',
  STALE: 'the limit had been in place long enough',
  OVERLAY_PROGRESS: 'the easy week is under way',
  EASY_WEEK_EXPIRED: (p) => (p.by === 'days' ? 'its time is up' : 'its sessions are done'),
  KEEP_REDUCED: 'you chose to keep it lighter',
  PAIN_REPORTED: 'you reported pain',
  PAIN_NEW: 'you reported new pain',
  PAIN_BETTER: 'you said the pain is better',
  PAIN_GONE: 'you said the pain is gone',
  PAIN_SAME: 'you said the pain is the same',
  PAIN_WORSE: 'you said the pain is worse',
  CHECKIN_PROFILE_CHANGE: 'your check-in answers',
  PROFILE_CHANGE: (p) => `your updated answers${listOf(p.fields).length > 0 ? ` (${fieldsText(p.fields).replace(/^updated /, '')})` : ''}`,
  INPUT_CHANGE: "the planner's updated rules or exercise data",
  REBUILD: 'you asked for the plan to be rebuilt',
  VALIDATOR_ANSWER: 'your answer to a plan check',
  PUT_PLAN_BACK: "a plan check questioned your change in the app, and you chose to put the plan's back",
  RESTORE_ROUTINE_NOTE: "you asked for the plan's routine note back",
  USER_REQUEST: 'your request',
  ROLLBACK: (p) => `rolled back to version ${p.toVersion ?? 'an earlier version'}${p.heavier === true ? ', which is heavier than now' : ''}`,
  SWAP_SPLIT: 'the superset no longer fits after the swap',
  CUSTOM_TEMPLATE_CREATED: 'Hevy has no such exercise of its own',
  NOTE_CLEARED: 'you cleared its note in the app',
  USER_EDIT: APP_KEPT,
  APP_EDIT: APP_KEPT,
  APP_REORDER: APP_KEPT,
  APP_SUPERSET: APP_KEPT,
  APP_REST: APP_KEPT,
  APP_SWAP: APP_KEPT,
  APP_ADDITION: APP_KEPT,
  APP_REMOVAL: APP_KEPT,
  APP_RENAME: APP_KEPT,
  APP_FOLDER: APP_KEPT,
  APP_SUPERSET_SPLIT: "you split the superset in the app, so it takes the plan's rest for a single exercise",
  APP_SET_TYPES: 'you changed its set types in the app and chose to keep it as yours',
  ROUTINE_DELETED: 'you deleted its routine in the app and chose to retire the session',
  SESSION_EMPTIED: 'you removed its exercises in the app and chose to retire the session',
  NO_PROGRESS: 'no progress for a while',
  REPEATED_REDUCTIONS: 'the weight was lowered more than once recently',
  LINEAR_EXHAUSTED: 'simple weight steps have run their course',
  JUMP_TOO_LARGE: 'the next weight step is a big jump',
  NO_HEAVIER_LOAD: 'no heavier weight is available',
  NO_ASSISTANCE_LEFT: 'no assistance left to take off',
  AT_DURATION_CAP: 'at the longest time the plan uses',
  BELOW_AT_LIGHTEST: 'below the rep range even at the lightest weight',
  SHORT_AT_LIGHTEST: 'short of the target even at the lightest weight',
});

// What an item did when neither its values nor its kind's own text say more.
const KIND_WHAT = Object.freeze({
  LOAD_UP: 'weight up', REPS_UP: 'rep target up', REBASED: 'moved to the weight you used', LOAD_DOWN: 'weight down',
  LINEAR_RESET: 'a step back to build up again', TOP_SET_AUTOREG: 'top set adjusted', CALIBRATED: 'working weight set',
  METHOD_SWITCH: 'progression changed', RANGE_CHANGE: 'rep range changed', SETS_CHANGE: 'number of sets changed',
  SWAP: 'exercise swapped', OPTION_APPLIED: 'your choice applied', PAIN_HOLD: 'no weight increases while it hurts',
  REENTRY: 'restarts lighter after a break', CEILING_CLEARED: 'back to normal progression', RETIRED: 'retired',
  UNRETIRED: 'brought back', ADOPTED_EDIT: 'changed in the app', CORRECTION: 'corrected',
  RULES_UPDATE: "updated to the planner's rules", ROLLBACK: 'restored from an earlier version', REFIT: 'brought in line',
  BODYWEIGHT_UPDATE: 'uses your updated body weight',
});

// Who or what an item is about: a track's exercise (named by the track itself), the tracks of an overlay, a slot's
// exercise, a session, the user's answers, else the plan.
function scopeSubject(plan, scope, c) {
  const s = isObject(scope) ? scope : {};
  if (typeof s.trackId === 'string') {
    const label = trackLabel(plan, s.trackId, c);
    if (label !== null) return label;
  }
  const tracks = listOf(s.tracks).map((id) => trackLabel(plan, id, c)).filter((t) => t !== null);
  if (tracks.length > 0) return joinAnd(tracks);
  if (typeof s.session === 'string') {
    const names = slotKeysOf(s).map((key) => slotTitle(plan, key, c, s.session)).filter((t) => t !== null);
    return names.length > 0 ? joinAnd(names) : sessionLabel(plan, s.session);
  }
  if (Array.isArray(s.fields)) return 'Your answers';
  return 'The plan';
}

// A track's exercise by its exact Hevy title; when another track of the plan has the same exercise, with the sessions
// that hold it ("Seated Cable Row - V Grip (Cable) in B - Full Body").
function trackLabel(plan, trackId, c) {
  const tracks = isObject(plan?.prescription?.tracks) ? plan.prescription.tracks : {};
  const track = trackOf(plan, trackId);
  if (track === null) return null;
  const title = trackTitle(track, c);
  const twin = Object.entries(tracks).some(([id, t]) => id !== trackId && isObject(t) && t.state !== 'RETIRED' && trackTitle(t, c) === title);
  if (!twin) return title;
  const where = activeSessions(plan).filter((s) => listOf(s.slots).some((slot) => slot?.trackId === trackId)).map((s) => oneLine(s.title));
  return where.length > 0 ? `${title} in ${joinAnd(where)}` : title;
}

function trackTitle(track, c) {
  return exerciseTitle({ entryId: track.entryId ?? undefined, templateId: track.templateId ?? undefined, key: track.trackId }, c);
}

function trackOf(plan, trackId) {
  const track = typeof trackId === 'string' ? plan?.prescription?.tracks?.[trackId] : null;
  return isObject(track) ? track : null;
}

// An exercise an item names by `{title?, entryId?, templateId?}` (a removal records only its template), else its
// track's; never a bare id.
function refTitle(ref, c, track = null) {
  if (isObject(ref) && typeof ref.title === 'string' && ref.title.trim() !== '') return oneLine(ref.title);
  const known = isObject(ref) ? knownTitle(ref, c) : null;
  if (known !== null) return known;
  return track !== null ? trackTitle(track, c) : UNKNOWN_EXERCISE;
}

const UNKNOWN_EXERCISE = 'an exercise';

// An exercise's exact Hevy title from the catalog, else from the database by its entry or its template; null when
// neither knows it.
function knownTitle(ref, c) {
  const templateId = typeof ref.templateId === 'string' ? ref.templateId : null;
  const template = c.catalog === null || templateId === null ? null : listOf(c.catalog?.templates).find((t) => t?.id === templateId);
  if (typeof template?.title === 'string' && template.title.trim() !== '') return oneLine(template.title);
  const byTemplate = templateId !== null && c.db?.byTemplate instanceof Map ? c.db.byTemplate.get(templateId) : undefined;
  for (const id of [ref.entryId, byTemplate]) {
    const entry = entryOf(c.db, id);
    const title = entry?.hevy?.title ?? entry?.hevy?.customTitle ?? null;
    if (typeof title === 'string' && title.trim() !== '') return oneLine(title);
  }
  return null;
}

function slotKeysOf(scope) {
  if (Array.isArray(scope.slots)) return scope.slots.filter((k) => typeof k === 'string');
  return typeof scope.slot === 'string' ? [scope.slot] : [];
}

// The exercise of a slot key, looked up in the given session first. A key of an item that a later new layout, rebuild
// or restored layout of the same changelog replaced (`c.stale`) names a slot of the layout before it: an exercise an
// app edit brought in under that key (`c.keys`), else the parent version's slot (`c.parent`), never the slot that now
// holds the key, and null when neither is known. Any other key is this version's slot, else one an app edit brought
// in, else the parent's.
function slotTitle(plan, key, c, sessionKey = null) {
  const introduced = c.keys instanceof Map ? c.keys.get(key) ?? null : null;
  const old = () => {
    const slot = slotIn(c.parent, key, sessionKey);
    return slot === null ? null : exerciseTitle(slot, c);
  };
  if (c.stale === true) return introduced ?? old();
  const slot = slotIn(plan, key, sessionKey);
  if (slot !== null) return exerciseTitle(slot, c);
  return introduced ?? old();
}

function slotIn(plan, key, sessionKey) {
  if (!isObject(plan)) return null;
  return listOf(sessionOf(plan, sessionKey)?.slots).find((s) => s?.key === key) ?? findSlot(plan, key);
}

function sessionOf(plan, key) {
  return typeof key === 'string' ? listOf(plan?.prescription?.sessions).find((s) => s?.key === key) ?? null : null;
}

function sessionLabel(plan, key) {
  const title = sessionOf(plan, key)?.title;
  return typeof title === 'string' && title.trim() !== '' ? oneLine(title) : `Session ${key}`;
}

function muscleLabel(id, c) {
  let label;
  if (c.taxonomy !== null) {
    try {
      label = indexTaxonomy(c.taxonomy).muscles.get(id)?.label;
    } catch (error) {
      if (error?.name !== 'EngineError' && !(error instanceof TypeError)) throw error;
    }
  }
  return typeof label === 'string' && label.trim() !== '' ? oneLine(label) : id.replace(/_/g, ' ');
}

// ---------------------------------------------------------------------------------------------------------------
// Cells and rows

function setsText(working) {
  const groups = [];
  for (const s of working) {
    const label = repsText(s);
    const last = groups[groups.length - 1];
    if (last && last.label === label && last.c === s.c) last.n += 1;
    else groups.push({ label, c: s.c, n: 1 });
  }
  return groups.length === 0 ? DASH : groups.map((g) => `${g.n} x ${g.label}`).join(' + ');
}

// The rep target the plan holds for the next session (§1, §9; D-016: the plan file is the source of every target),
// which Hevy shows only on the note's DO line ("8-14 (aim for 13)", 10.1): a top-set track's is its top set's. While
// the week-one instruction stands (the track's `weekOne`, 4.6) and the note carries it (`weekOneOnNote`), the note
// says how to find or calibrate the weight instead, and so does an empty load on a loaded type, so the cell points
// there; timed and distance work has none. A track held at its ceiling (`ceilingOf`) shows the top it stays at and why
// ("15 (heaviest weight)"); under an overlay the rendered target stands (the range's bottom, [PRO 2.14]).
function targetText(plan, slot, planned) {
  const r = planned.rendered;
  if (r === null || typeof r !== 'object') return DASH;
  const track = plan?.prescription?.tracks?.[slot.trackId] ?? null;
  const top = track?.method === 'top_backoff' && r.topSet !== null && typeof r.topSet === 'object';
  const range = top ? r.topSet.repRange : r.repRange;
  const target = top ? r.topSet.target : r.target;
  if (!Array.isArray(range) || !Number.isInteger(target)) return DASH;
  if (weekOneOnNote(track?.weekOne, slot, planned)) return 'week 1: see note';
  if (planned.type !== 'reps_only' && (r.load === null || r.load === undefined)) return 'see note';
  const ceiling = r.lighter === true ? null : ceilingOf(plan, slot.trackId, track, range);
  if (ceiling !== null) return `${ceiling.top} (${top ? 'top set; ' : ''}${ceiling.words})`;
  return top ? `${target} (top set)` : String(target);
}

// Whether the exercise note carries the track's week-one instruction, so the target cell may point to it (review
// finding p5-returning P5L-02: "week 1: see note" on a body-weight back extension whose note has no week-one line), by
// the note renderer's rules (10.1): a `calibrate` instruction is the PROGRESS line's week-one calibration, which an
// overlay holds back while it lasts ("hold steady", [PRO 2.14]); a `find_working_weight` instruction is the DO line's
// find-a-weight extra on a type with a weight (R-08-010, overlay or not), or on a grid of one load (`fixedLoadOf`,
// review finding p7-local-only N3) the PROGRESS line's rep calibration, which neither an overlay nor a timed or carried
// scheme renders; a type without a weight (`reps_only`, `duration`) has no weight to find, so its note says nothing of
// one. False without an instruction, for any other kind, and for a note the user writes (`noteMode` "user").
function weekOneOnNote(weekOne, slot, planned) {
  if (!isObject(weekOne) || slot.noteMode === 'user') return false;
  const r = isObject(planned.rendered) ? planned.rendered : {};
  const overlay = r.lighter === true || listOf(r.overlays).length > 0;
  if (weekOne.kind === 'calibrate') return !overlay;
  if (weekOne.kind !== 'find_working_weight' || !NOTE_LOADED_TYPES.has(planned.type)) return false;
  if (fixedLoadOf(r.grid) === null) return true;
  const scheme = NOTE_SCHEMES.has(slot.scheme) ? slot.scheme : planned.type === 'duration' ? 'duration' : CARRY_TYPES.has(planned.type) ? 'carry' : 'double';
  return !overlay && scheme !== 'duration' && scheme !== 'carry';
}

// The types whose note has a load (10.1; the note renderer's load kinds): external, added and assisted loads.
const NOTE_LOADED_TYPES = new Set(['weight_reps', 'short_distance_weight', 'weight_duration', 'bodyweight_weighted', 'bodyweight_reps', 'bodyweight_assisted', 'bodyweight_assisted_reps']);
const NOTE_SCHEMES = new Set(['linear', 'double', 'top_backoff', 'duration', 'carry']);
const CARRY_TYPES = new Set(['short_distance_weight', 'weight_duration']);

// The one load of a grid that holds a single load (body weight alone, no assistance, one implement), else null, as
// the note renderer reads it (10.1; review finding p7-local-only N3).
function fixedLoadOf(grid) {
  if (!isObject(grid)) return null;
  const lowest = ceilG(grid, 0);
  return lowest !== null && aboveG(grid, lowest) === null ? lowest : null;
}

// A track held at its ceiling (review finding p4-pounds P4F-04: "Target reps 8" for a dumbbell row done at 15 on every
// set at the heaviest dumbbell): every set reached the top of the range at a load with no next step the lifter can take
// alone, so the load holds, the PROGRESS line says to stay at the top (D-055) until recalculate-plan finds a next step,
// and the target is that top ([PRO] 2.7 "Target at a ceiling or a coarse step"; a track held before that rule kept the
// target it had, often the range's floor). The engine records the hold as the track's stored proposal, open or declined
// (`runtime.proposals` keeps both; a declined one is snoozed, [PRO] edge case 46): PROGRESS_BEYOND for no heavier load
// (`NO_HEAVIER_LOAD`; at a load above 0 the heaviest weight, else the most reps), or COARSE_STEP for a jump too large
// to take; its trigger's load and its `top` must still be the track's load and the top of the range it shows, so a hold
// the track has since left (a load or range change) is not read. `{top, words}`, or null when the track is not held
// so; the cell then gives that top and why, whatever target the track holds.
function ceilingOf(plan, trackId, track, range) {
  if (!isObject(track?.rx) || !Array.isArray(range)) return null;
  const load = track.rx.load ?? null;
  const stored = isObject(plan?.runtime?.proposals) ? Object.values(plan.runtime.proposals) : [];
  const held = stored
    .filter((p) => isObject(p) && (p.status === 'open' || p.status === 'declined') && p.scope?.trackId === trackId)
    .filter((p) => (p.kind === 'PROGRESS_BEYOND' && p.reason?.code === 'NO_HEAVIER_LOAD') || p.kind === 'COARSE_STEP')
    .sort((a, b) => compare(String(a.proposalId), String(b.proposalId)));
  for (const p of held) {
    const trigger = isObject(p.trigger) ? p.trigger : {};
    const params = isObject(p.reason?.params) ? p.reason.params : {};
    const at = Object.hasOwn(trigger, 'load') ? trigger.load : params.load;
    if ((at ?? null) !== load || !Number.isInteger(params.top) || params.top !== range[1]) continue;
    if (p.kind === 'COARSE_STEP') return { top: params.top, words: CEILING_WORDS.jump };
    return { top: params.top, words: Number.isFinite(load) && load > 0 ? CEILING_WORDS.load : CEILING_WORDS.reps };
  }
  return null;
}

const CEILING_WORDS = Object.freeze({ load: 'heaviest weight', reps: 'most reps', jump: 'next weight is a big jump' });

function loadsText(working, planned) {
  const loads = [];
  for (const s of working) {
    const text = loadText(s.c, planned);
    if (!loads.includes(text)) loads.push(text);
  }
  return loads.length === 0 ? DASH : loads.join(' / ');
}

function setRow(set, planned) {
  return `${loadText(set.c, planned, true)}, ${repsText(set)}${set.repRange !== null ? ' reps' : ''}`;
}

function loadText(c, planned, routine = false) {
  if (planned.type === 'reps_only' || planned.type === 'duration') return c === null ? 'bodyweight' : loadOf(c, planned);
  if (c === null || c === undefined) return 'empty';
  if (routine && planned.pairTotal) return `${displayLoad(2 * c, unitOf(planned), planned.field)} (both dumbbells; ${displayLoad(c, unitOf(planned), planned.field)} each)`;
  const text = loadOf(c, planned);
  return planned.perImplement ? `${text} each` : text;
}

function loadOf(c, planned) {
  return displayLoad(c, unitOf(planned), planned.field);
}

function unitOf(planned) {
  return planned.unit === 'lb' ? 'lb' : 'kg';
}

function repsText(set) {
  if (Array.isArray(set.repRange)) return rangeText(set.repRange);
  if (Number.isInteger(set.durationSec)) return `${set.durationSec} s`;
  if (Number.isInteger(set.distanceM)) return `${set.distanceM} m`;
  return DASH;
}

function rangeText(range) {
  return range[0] === range[1] ? `${range[0]}` : `${range[0]}-${range[1]}`;
}

function effortText(effort) {
  if (!effort || !Number.isInteger(effort.rirMin)) return DASH;
  return effort.rirMin === effort.rirMax || !Number.isInteger(effort.rirMax) ? `${effort.rirMin} RIR` : `${effort.rirMin}-${effort.rirMax} RIR`;
}

function restText(sec) {
  if (!Number.isInteger(sec)) return DASH;
  if (sec === 0) return 'off';
  if (sec < SECONDS_PER_MINUTE) return `${sec} s`;
  const m = Math.floor(sec / SECONDS_PER_MINUTE);
  const s = sec % SECONDS_PER_MINUTE;
  return s === 0 ? `${m} min` : `${m} min ${s} s`;
}

function halfText(x) {
  const v = Math.round(x * HALF) / HALF;
  return Number.isInteger(v) ? String(v) : v.toFixed(1);
}

function supersetPartner(session, slot, c) {
  if (!Number.isInteger(slot.supersetGroup)) return null;
  const others = listOf(session.slots).filter((s) => s !== slot && s.supersetGroup === slot.supersetGroup);
  return others.length === 0 ? null : others.map((s) => exerciseTitle(s, c)).join(', ');
}

function noteOf(pushed, slot) {
  const exercise = listOf(pushed?.baseline?.exercises).find((e) => e?.trackKey === slot.key);
  return typeof exercise?.note === 'string' ? exercise.note : null;
}

function exerciseTitle(slot, c) {
  const template = c.catalog === null ? null : listOf(c.catalog?.templates).find((t) => t?.id === slot.templateId);
  if (typeof template?.title === 'string' && template.title.trim() !== '') return oneLine(template.title);
  const entry = entryOf(c.db, slot.entryId);
  const title = entry?.hevy?.title ?? entry?.hevy?.customTitle ?? null;
  if (typeof title === 'string' && title !== '') return oneLine(title);
  return oneLine(slot.entryId ?? slot.templateId ?? slot.key);
}

function volumeExercise(plan, slot, c) {
  const planned = slotSets(plan, slot, { R: c.R, db: c.db, lenient: true });
  return {
    entryId: typeof slot.entryId === 'string' ? slot.entryId : undefined,
    templateId: slot.templateId,
    sets: planned.sets.map((s) => ({
      type: s.type,
      reps: Array.isArray(s.repRange) ? s.repRange[0] : undefined,
      duration_seconds: s.durationSec ?? undefined,
      distance_meters: s.distanceM ?? undefined,
    })),
  };
}

// A session's exercises as `time.mjs` reads them, in the session's (Hevy) order: written ramp sets from the slot, and
// the ramp sets the routine note describes instead when the profile has warm-up sets off, counted by the one helper
// D-062 gives every session estimate (`layout.mjs` `describedRampSets`), so the minutes hold the warm-up the lifter is
// told to do (Stage 6 finding P8-03): as many per region as the note states at the plan's cap (D-074: 1 at a cap of 30
// minutes or less, an accepted CAP_OVERRIDE counting as the cap; `ramps.profile`), less those the slot writes itself
// (`max(0, n - written)`, as C5 counts them). Sets are timed on the base range, except on a `reps_only` entry's `double`
// track, timed on the range its DO line shows from week one (`layout.mjs` `timedRepRange`; Stage 6 P8-F01), as every
// session estimate times them. The minutes also hold the cool-down the routine note prescribes under the profile's
// health flag (`layout.mjs` `routineCooldown`, at `time.cooldownSec`; D-081, Stage 6 P6L-01), passed beside these.
function timedExercises(plan, session, c, ramps) {
  const slots = listOf(session.slots);
  const entries = slots.map((slot) => entryOf(c.db, slot.entryId));
  const described = describedRampSets(ramps, entries, slots.map((slot) => listOf(slot.warmups).length));
  return slots.map((slot, i) => {
    const track = plan?.prescription?.tracks?.[slot.trackId];
    const entry = entries[i];
    const rx = track?.rx ?? {};
    const type = track?.templateType ?? slot.templateType;
    const out = {
      setup: entry?.setup ?? 'high',
      unilateral: entry !== null ? entry.unilateral === true : track?.unilateral === true,
      workingSets: rx.sets,
      warmupSets: listOf(slot.warmups).length,
      describedWarmupSets: described[i],
      restSeconds: slot.restSeconds,
      supersetGroup: slot.supersetGroup ?? null,
    };
    if (track?.method === 'duration' || type === 'duration') out.durationSec = rx.durationSec;
    else if (track?.method === 'carry' || type === 'short_distance_weight' || type === 'weight_duration') {
      if (type === 'short_distance_weight') out.distanceM = rx.distanceM;
      else out.durationSec = rx.durationSec;
    } else {
      const range = track?.base?.repRange ?? rx.repRange;
      const whole = Array.isArray(range) && range.length === 2 && range.every(Number.isInteger);
      out.repRange = whole ? timedRepRange(entry, track?.method ?? null, range, ramps) : range;
      if (track?.method === 'top_backoff' && rx.backoff?.repRange) out.backoff = { repRange: rx.backoff.repRange };
    }
    return out;
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Helpers

function contextOf(ctx) {
  const x = ctx !== null && typeof ctx === 'object' ? ctx : {};
  const R = x.R ?? x.rules ?? null;
  return {
    db: x.db ?? null,
    taxonomy: x.taxonomy ?? null,
    R: R !== null && typeof R?.get === 'function' ? R : null,
    catalog: x.catalog ?? null,
    resolution: x.resolution ?? null,
    links: x.links ?? null,
    phrasebook: x.phrasebook ?? null,
    parent: isObject(x.parent) && isObject(x.parent.prescription) ? x.parent : null,
  };
}

function phrase(c, key, fallback) {
  const text = c.phrasebook?.phrases?.[key];
  return typeof text === 'string' && text.trim() !== '' ? oneLine(text) : fallback;
}

function fenced(text) {
  const body = String(text).replace(/\r\n?/g, '\n');
  const longest = Math.max(0, ...[...body.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = '`'.repeat(Math.max(3, longest + 1));
  return [`${fence}text`, ...body.split('\n'), fence];
}

function cell(text) {
  return String(text).replace(/\|/g, '\\|').replace(/[\r\n]+/g, ' ');
}

function oneLine(text) {
  return String(text ?? '').replace(/[\r\n]+/g, ' ').trim();
}

function dateOf(iso) {
  return typeof iso === 'string' && iso.length >= 10 ? iso.slice(0, 10) : 'unknown';
}

function finish(lines) {
  return `${lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`;
}

function findSlot(plan, key) {
  for (const s of listOf(plan?.prescription?.sessions)) {
    for (const slot of listOf(s?.slots)) if (slot?.key === key) return slot;
  }
  return null;
}

function entryOf(db, entryId) {
  if (typeof entryId !== 'string' || db === null || typeof db !== 'object') return null;
  if (db.entries instanceof Map) return db.entries.get(entryId) ?? null;
  if (Array.isArray(db.entries)) return db.entries.find((e) => e?.id === entryId) ?? null;
  return null;
}

function activeSessions(plan) {
  return listOf(plan?.prescription?.sessions).filter((s) => s && typeof s === 'object' && s.status !== 'retired');
}

function listOf(value) {
  return Array.isArray(value) ? value : [];
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function joinAnd(list) {
  if (list.length <= 1) return list.join('');
  return `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
}

function capitalize(text) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

// An engine code or field name as lower-case words, for a code the tables above do not know.
function codeWords(code) {
  return String(code).replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ').toLowerCase().trim();
}

function compare(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}
