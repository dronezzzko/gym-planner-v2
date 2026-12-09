import { canonicalJson, sha256Hex } from '../util/canonical.mjs';

/**
 * Proposals and questions of [PRO 2.12], [PRO 2.13] and [PRO 4.4]: content-derived ids, the proposal and question
 * shapes, the stall ranking and the order the per-run budgets use. Pure.
 *
 * @typedef {import('../rules/load.mjs').Rules} Rules
 * @typedef {{id: string, effect: object, validatorOk: boolean, blockedBy?: string}} ProposalOption
 * @typedef {{proposalId: string, kind: string, scope: object, trigger: object, status: 'open' | 'accepted' | 'declined'
 *   | 'withdrawn', openedIn: number, reason: {code: string, params: object}, options: ProposalOption[],
 *   recommended: string}} Proposal
 * @typedef {{questionId: string, kind: string, scope: object, options: string[], default: string}} Question
 */

const ID_HEX_DIGITS = 12;

/** Track proposals in the order the budget shows them [PRO 2.12] "Budgets". */
const TRACK_ORDER = ['PAIN', 'REPEATED_REDUCTIONS', 'STALL', 'COARSE_STEP', 'PROGRESS_BEYOND', 'AT_MINIMUM_LOAD', 'SKIP'];

/** Plan proposals by the priority of [PRO 2.13] (§1 order); lower shows first. */
const PLAN_PRIORITY = Object.freeze({
  PAIN: 1,
  REENTRY: 1,
  SAFETY_SWAP: 1,
  PROFILE_RESTRUCTURE: 1,
  EASY_WEEK_REACTIVE: 1,
  VOLUME_DOWN: 1,
  RESTRUCTURE_SHORTER: 2,
  RESTRUCTURE_FEWER_DAYS: 3,
  RETURN_TO_LEVEL: 4,
  VOLUME_UP: 5,
  EASY_WEEK_PLANNED: 6,
});

/** Proposals that are shown in every run, outside the per-run budgets [PRO 2.13]. */
export const ALWAYS_SHOWN = Object.freeze(['PAIN', 'REENTRY', 'SAFETY_SWAP', 'PROFILE_RESTRUCTURE']);

/**
 * The id of a proposal [PRO 2.12] "Ids": `"pr-"` plus the first 12 hex digits of SHA-256 over the canonical JSON of
 * `{kind, scope, trigger}` (keys sorted at every depth, no whitespace), so the same episode keeps its id and a decline
 * sticks.
 * @param {string} kind
 * @param {object} scope
 * @param {object} trigger
 * @returns {string}
 */
export function proposalId(kind, scope, trigger) {
  return `pr-${sha256Hex(canonicalJson({ kind, scope, trigger })).slice(0, ID_HEX_DIGITS)}`;
}

/**
 * The id of an engine question: the proposal-id rule with the prefix `q-` [PRO 4.4].
 * @param {string} kind
 * @param {object} scope
 * @param {object} trigger
 * @returns {string}
 */
export function questionId(kind, scope, trigger) {
  return `q-${sha256Hex(canonicalJson({ kind, scope, trigger })).slice(0, ID_HEX_DIGITS)}`;
}

/**
 * A proposal of [PRO 4.4], open unless `status` says otherwise. `recommended` is the given option when the checks
 * accept it; otherwise the first option they accept, and only when they accept none, the given option or the first.
 * @param {{kind: string, scope: object, trigger: object, reason: {code: string, params?: object}, options:
 *   ProposalOption[], recommended?: string | null, openedIn: number, status?: string}} x
 * @returns {Proposal}
 */
export function makeProposal(x) {
  if (!Array.isArray(x.options) || x.options.length === 0) throw new TypeError(`a ${x.kind} proposal needs at least one option`);
  const given = x.recommended ? x.options.find((o) => o.id === x.recommended) ?? null : null;
  const recommended = given?.validatorOk ? given.id : (x.options.find((o) => o.validatorOk) ?? given ?? x.options[0]).id;
  return {
    proposalId: proposalId(x.kind, x.scope, x.trigger),
    kind: x.kind,
    scope: x.scope,
    trigger: x.trigger,
    status: x.status ?? 'open',
    openedIn: Math.max(1, Math.trunc(x.openedIn ?? 1)),
    reason: { code: x.reason.code, params: x.reason.params ?? {} },
    options: x.options,
    recommended,
  };
}

/**
 * One option of a proposal; a blocked option stays listed with the check that blocks it [PRO 2.12].
 * @param {string} id
 * @param {object} effect
 * @param {string | null} [blockedBy]
 * @returns {ProposalOption}
 */
export function option(id, effect, blockedBy = null) {
  return blockedBy ? { id, effect, validatorOk: false, blockedBy } : { id, effect, validatorOk: true };
}

/**
 * An engine question [PRO 4.4]; its id is derived from `{kind, scope, trigger}`.
 * @param {{kind: string, scope: object, trigger: object, options: string[], default: string}} x
 * @returns {Question}
 */
export function makeQuestion(x) {
  return { questionId: questionId(x.kind, x.scope, x.trigger), kind: x.kind, scope: x.scope, options: x.options, default: x.default };
}

/**
 * The recommended option of a stall [PRO 2.12] "Stall ranking": the first rule that matches, skipping an option kind
 * already accepted in this track's previous stall (`remediesTried`) and an option the checks block; when no rule's
 * option passes, the first passing option in list order, one not tried before first.
 * A swap away from an exercise the user keeps (`keepExercise`: one they love, or a strength goal's main lift) is never
 * recommended while the track is younger than `progression.stall.variationAfterWeeks`, by a rule or as the fallback
 * (§1: stated preferences rank above optimality; §6 Goals: a strength goal trains its main lifts; Stage 6 finding
 * P2F-04): it stays listed for the user to choose. When nothing else passes, the recommendation is the highest-ranked
 * other option although it is blocked, so no passing option is recommended and the stall waits ("Not now").
 * @param {object} x
 * @param {string} x.reason `NO_PROGRESS`, `REPEATED_REDUCTIONS` or `LINEAR_EXHAUSTED`
 * @param {ProposalOption[]} x.options
 * @param {boolean} x.fatigue fatigue signs: repeated reductions, harder-than-target exposures in the streak, or poor
 *   recovery
 * @param {number | null} x.stalledShare stalled share of the active tracks, when the run knows it
 * @param {boolean} [x.easyWeekAllowed] false while an easy week is active or one ended within `easyWeek.minGapDays`:
 *   the plan-level easy week cannot be proposed then, so fatigue recommends one set fewer [PRO 2.13]
 * @param {boolean} x.nearCap the shown top is within `nearCapReps` of the cap
 * @param {boolean} x.oldTrack the track is at least `variationAfterWeeks` weeks old
 * @param {boolean} x.lowVolume the primary muscle's weekly sets sit below `lowVolumePosition` of its band
 * @param {boolean} x.recoveryPoor
 * @param {string[]} x.remediesTried
 * @param {boolean} [x.keepExercise] the exercise is one the user loves or a strength goal's main lift
 * @param {Rules} R
 * @returns {string}
 */
export function rankStall(x, R) {
  const keep = x.keepExercise === true && !x.oldTrack;
  const recommendable = (o) => !(keep && o.id === 'SWAP_VARIATION');
  const usable = (id) => x.options.some((o) => o.id === id && o.validatorOk && recommendable(o)) && !x.remediesTried.includes(id);
  const minus = x.options.find((o) => o.id === 'SET_COUNT' && o.effect?.direction === -1);
  const rules = [];
  if (x.fatigue) {
    const easyWeek = x.easyWeekAllowed !== false && x.stalledShare !== null && x.stalledShare >= R.get('signals.stalledShareForEasyWeek');
    if (easyWeek) rules.push('EASY_WEEK');
    if (minus) rules.push('SET_COUNT');
  }
  if (x.reason === 'LINEAR_EXHAUSTED') rules.push('SWITCH_TO_DOUBLE');
  if (x.nearCap || x.oldTrack) rules.push('SWAP_VARIATION');
  if (x.lowVolume && !x.recoveryPoor) rules.push('SET_COUNT');
  rules.push('CHANGE_REP_RANGE');
  for (const id of rules) if (usable(id)) return id;
  const passing = x.options.filter((o) => o.validatorOk && recommendable(o));
  const fallback = passing.find((o) => !x.remediesTried.includes(o.id)) ?? passing[0];
  if (fallback) return fallback.id;
  if (!keep) return x.options[0].id;
  const ranked = rules.find((id) => id !== 'SWAP_VARIATION' && x.options.some((o) => o.id === id));
  return ranked ?? (x.options.find(recommendable) ?? x.options[0]).id;
}

/**
 * Order of track proposals for the budget [PRO 2.12]: PAIN, REPEATED_REDUCTIONS, STALL, then COARSE_STEP,
 * PROGRESS_BEYOND and AT_MINIMUM_LOAD, then SKIP, then track id.
 * @param {Proposal} a
 * @param {Proposal} b
 * @returns {number}
 */
export function compareTrackProposals(a, b) {
  const rank = (p) => {
    const key = p.kind === 'STALL' && p.reason?.code === 'REPEATED_REDUCTIONS' ? 'REPEATED_REDUCTIONS' : p.kind;
    const i = TRACK_ORDER.indexOf(key);
    return i < 0 ? TRACK_ORDER.length : i;
  };
  const d = rank(a) - rank(b);
  if (d !== 0) return d;
  return cmp(a.scope?.trackId ?? '', b.scope?.trackId ?? '') || cmp(a.proposalId, b.proposalId);
}

/**
 * Priority of a plan proposal [PRO 2.13]; reactive and planned easy weeks are told apart by their reason.
 * @param {Proposal} p
 * @returns {number}
 */
export function planPriority(p) {
  if (p.kind === 'EASY_WEEK') return p.reason?.code === 'PLANNED' ? PLAN_PRIORITY.EASY_WEEK_PLANNED : PLAN_PRIORITY.EASY_WEEK_REACTIVE;
  return PLAN_PRIORITY[p.kind] ?? PLAN_PRIORITY.EASY_WEEK_PLANNED + 1;
}

/** The track proposal kinds [PRO 2.12]. */
export const TRACK_PROPOSAL_KINDS = Object.freeze(['STALL', 'COARSE_STEP', 'PROGRESS_BEYOND', 'AT_MINIMUM_LOAD', 'SKIP', 'PAIN']);

function cmp(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}
