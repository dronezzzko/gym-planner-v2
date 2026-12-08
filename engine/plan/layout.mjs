import { fail } from '../util/errors.mjs';
import { indexTaxonomy, normType, repClassOf } from '../db/load.mjs';
import { rangeCap } from '../progress/decide.mjs';
import { sessionSec } from './time.mjs';
import { LEVEL, SKILL, listOf } from './select.mjs';

/**
 * Order and layout G7 of the plan generator (docs/design/generator.md 2.8, 2.10; DESIGN.md 8.5, 8.6), with the
 * session-time model it shares with `engine/plan/time.mjs`: per-slot set times, straight sets, supersets with their
 * round rest, the superset compatibility rule, the order key, ramp sets before the first loaded compound of each region
 * in the order Hevy shows (written, or described by the routine note, D-062), and the final exercises in Hevy's layout
 * (superset numbering, adjacency, rests, keys). The fill estimates sessions many times, so the time model is evaluated
 * here on the slots themselves; every laid-out session is then timed by `time.mjs` and must give the same seconds (a
 * disagreement is GENERATOR_SELF_CHECK). Pure.
 *
 * @typedef {import('../rules/load.mjs').Rules} Rules
 */

const LOADED_RAMP_TYPES = new Set(['weight_reps', 'bodyweight_weighted']);
// D-074 (amends D-062; Stage 6 P4F-02): the rules key holding the session cap at or below which the routine note
// describes fewer ramp sets per region, and how many (`{maxCapMin, rampSets}`; Stage 7 R-06-001 moved them here from
// literals in this module).
const SHORT_CAP_KEY = 'warmup.shortCap';
const UPPER = new Set(['push', 'pull']);
const LOWER = new Set(['knee', 'hip']);
const CARRY_PACE_KEY = 'time.carrySecPerMetre';
const COOLDOWN_KEY = 'time.cooldownSec';
const STABLE_CLASSES = new Set(['machine', 'smith', 'cable']);

/**
 * The time model's constants from the rules file and Hevy's rest grid (`rest.grid`), read once per generation.
 * @param {Rules} R
 * @returns {object}
 */
export function timeParams(R) {
  const { segments, max } = R.get('rest.grid');
  const values = new Set();
  for (const [from, to, step] of segments) {
    if (from < to && step > 0) for (let v = from; v <= to; v += step) values.add(v);
    else {
      values.add(from);
      values.add(to);
    }
  }
  const grid = [...values].filter((v) => v <= max).sort((a, b) => a - b);
  if (grid.length === 0) fail('RULES_INVALID', `The rules file's rest.grid has no value at or below its max (${max} s).`, { key: 'rest.grid' });
  return {
    generalWarmupSec: R.get('time.generalWarmupSec'),
    warmupSetSec: R.get('time.warmupSetSec'),
    transitionSec: R.get('time.transitionSec'),
    setOverheadSec: R.get('time.setOverheadSec'),
    secPerRep: R.get('time.secPerRep'),
    unilateralSwitchSec: R.get('time.unilateralSwitchSec'),
    changeoverSec: R.get('time.changeoverSec'),
    minRoundRestSec: R.get('superset.minRoundRestSec'),
    grid,
    // Read only for a session whose routine note prescribes a cool-down (`routineCooldown`, D-081).
    cooldownSec: () => R.get(COOLDOWN_KEY),
    carryPace: () => {
      let pace;
      try {
        pace = R.get(CARRY_PACE_KEY);
      } catch {
        pace = undefined;
      }
      if (typeof pace !== 'number' || !Number.isFinite(pace)) {
        fail('RULES_INVALID', `A carry prescribed by distance cannot be timed: the rules define no ${CARRY_PACE_KEY}.`, { key: CARRY_PACE_KEY });
      }
      return pace;
    },
  };
}

/**
 * Snaps a rest to the grid: the nearest value, ties to the lower, at most the grid's top.
 * @param {number} sec
 * @param {object} P `timeParams` result
 * @returns {number}
 */
export function snapOn(sec, P) {
  let best = P.grid[0];
  for (const v of P.grid) if (Math.abs(v - sec) < Math.abs(best - sec)) best = v;
  return best;
}

/**
 * The work time of each working set of a slot (generator.md 2.8): reps `setOverheadSec + secPerRep x mid(reps) x
 * sides (+ unilateralSwitchSec)`, durations `mid(seconds) x sides + setOverheadSec`; the first set of a top-set slot
 * on the top range, the others on the back-off range.
 * @param {object} slot
 * @param {object} P
 * @returns {number[]}
 */
export function slotWorks(slot, P) {
  const out = [];
  const uni = slot.entry.unilateral === true;
  for (let i = 0; i < slot.sets; i += 1) {
    const rx = slot.rx;
    const range = i > 0 && rx.backoff ? rx.backoff.repRange : (rx.timedRange ?? rx.repRange);
    out.push(setWork(range, rx, uni, P));
  }
  return out;
}

/**
 * The rep range a slot's sets are timed on (generator.md 2.8, DESIGN.md 8.3): the base range, except on a `double`
 * track of a `reps_only` entry, whose shown range is `[lo, cap]` from week one and never narrows (no load ever makes
 * it heavier: [PRO 2.2] `topOfRange` gives `{cap, NO_HEAVIER_LOAD}` for that type, `cap` the entry's `repsCap` within its
 * rep class's limit, `decide.mjs` `rangeCap`), so its sets are timed at the middle of the range its DO line shows
 * (Stage 6 P8-F01: crunches prescribed 12-30 and timed at 12-15 put a 60-minute session past its cap at the top of the
 * range their PROGRESS line says to stay at). Every other range is the base range: a loaded track widens only at
 * light loads, which the estimate never follows (DESIGN.md 8.3). Every session estimate uses this rule: the fill, the
 * layout and `evaluatePlan` through the slots and `timedOf`; the validator's C5, recalculation's re-fit and time gate and
 * the plan file's minutes call it on each exercise.
 * @param {object | null | undefined} entry the database entry (null: outside the database, timed on its range)
 * @param {string | null | undefined} scheme the slot's method (`double`, `linear`, `top_backoff`, ...)
 * @param {[number, number] | {start: number, end: number} | null | undefined} repRange the base range
 * @param {{R: Rules, ix: object}} ctx the rules and the indexed taxonomy
 * @returns {[number, number] | {start: number, end: number} | null} the timed range, in the shape given
 */
export function timedRepRange(entry, scheme, repRange, ctx) {
  if (repRange === null || repRange === undefined || scheme !== 'double' || !entry) return repRange ?? null;
  if (normType(entry.hevy?.type, ctx.ix) !== 'reps_only') return repRange;
  const pair = Array.isArray(repRange);
  const lo = pair ? repRange[0] : repRange.start;
  const top = Math.max(lo, rangeCap({ repsCap: entry.repsCap }, repClassOf(entry, ctx.ix), ctx.R));
  return pair ? [lo, top] : { start: lo, end: top };
}

function setWork(range, rx, uni, P) {
  const sides = uni ? 2 : 1;
  if (range !== null && range !== undefined) {
    const mid = (range[0] + range[1]) / 2;
    return P.setOverheadSec + P.secPerRep * mid * sides + (uni ? P.unilateralSwitchSec : 0);
  }
  if (rx.durationSec) return ((rx.durationSec[0] + rx.durationSec[1]) / 2) * sides + P.setOverheadSec;
  if (rx.distanceM) return ((rx.distanceM[0] + rx.distanceM[1]) / 2) * P.carryPace() * sides + P.setOverheadSec;
  return P.setOverheadSec;
}

function sum(values) {
  let t = 0;
  for (const v of values) t += v;
  return t;
}

function transition(slot, P) {
  const t = P.transitionSec[slot.entry.setup];
  if (typeof t !== 'number') fail('INPUT_INVALID', `The entry ${slot.entry.id} has the setup class ${JSON.stringify(slot.entry.setup)}, which the time model does not know.`, { entryId: slot.entry.id });
  return t;
}

/**
 * A slot done as straight sets: transition + ramp sets + the work of every set + the rests between them.
 * @param {object} slot
 * @param {object} P
 * @param {Map<object, [number, number][]> | null} [ramps] each slot's ramp on the session's Hevy order (`sessionTime`);
 *   absent: the slot's own `warmups`
 * @returns {number}
 */
export function singleTime(slot, P, ramps = null) {
  return transition(slot, P) + P.warmupSetSec * rampCount(slot, ramps) + sum(slotWorks(slot, P)) + Math.max(0, slot.sets - 1) * slot.rest;
}

function rampCount(slot, ramps) {
  return ramps === null ? slot.warmups.length : (ramps.get(slot)?.length ?? 0);
}

/**
 * Two slots done as a superset (generator.md 2.8): the member with fewer sets first (ties: the order given), so the
 * last member's timer covers every round; the round rest `R = snap(max(superset.minRoundRestSec, rest(a) - (work(b) +
 * changeoverSec), rest(b) - (work(a) + changeoverSec)))` from the members' prescribed rests.
 * @param {object} a
 * @param {object} b
 * @param {object} P
 * @param {Map<object, [number, number][]> | null} [ramps] as `singleTime`
 * @returns {{sec: number, roundRest: number, first: object, last: object}}
 */
export function pairTime(a, b, P, ramps = null) {
  const [first, last] = b.sets < a.sets ? [b, a] : [a, b];
  const wa = slotWorks(first, P);
  const wb = slotWorks(last, P);
  const baseA = wa[0] ?? 0;
  const baseB = wb[0] ?? 0;
  const roundRest = snapOn(Math.max(P.minRoundRestSec, first.rest - (baseB + P.changeoverSec), last.rest - (baseA + P.changeoverSec)), P);
  const sec = transition(first, P) + transition(last, P) + P.warmupSetSec * (rampCount(first, ramps) + rampCount(last, ramps))
    + sum(wa) + wa.length * P.changeoverSec + sum(wb) + Math.max(0, wb.length - 1) * roundRest;
  return { sec, roundRest, first, last };
}

/**
 * The estimate of a session with its pairs (generator.md 2.8, DESIGN.md 8.3): the general warm-up, the cool-down when
 * the routine note prescribes one (`routineCooldown` of `G.profile`, at `time.cooldownSec`; D-081), every unpaired
 * slot as straight sets, every pair as a superset, and the ramp sets, all placed on the session's Hevy order
 * (`layoutOrder`, the order the lifter performs it in and the validator and every later caller read the plan in): the
 * written ones (`hevyRamps`, before the first loaded compound of each region in that order, R-06-035) in the slots'
 * own times, or, when the routine writes none, the ones the routine note describes (`describedRampSets`, D-062), each
 * at `time.warmupSetSec`. A pair's saving does not depend on where the ramp sets fall (they count the same in its
 * members' straight and paired times), so the pairs priced before this estimate stand.
 * @param {object} G the generator context (`P`, `R`, `ix`, `warmupSets`, `profile`)
 * @param {object} session
 * @param {[object, object][]} pairs
 * @returns {number}
 */
export function sessionTime(G, session, pairs) {
  const P = G.P;
  const paired = new Set(pairs.flat());
  const order = layoutOrder(G, session, pairs);
  const ramps = hevyRamps(G, order);
  let sec = P.generalWarmupSec + (routineCooldown(G.profile) ? P.cooldownSec() : 0);
  for (const slot of session.slots) if (!paired.has(slot)) sec += singleTime(slot, P, ramps);
  for (const [a, b] of pairs) sec += pairTime(a, b, P, ramps).sec;
  const described = describedRampSets(G, order.map((slot) => slot.entry));
  for (const n of described) sec += P.warmupSetSec * n;
  return sec;
}

/**
 * The superset compatibility rule of generator.md 2.9 for engine-made pairs: neither a strength main lift (category)
 * nor a performance-focus exposure; both at most `superset.maxFatigue`; not both high-setup; non-competing (no primary
 * muscle of one among the other's muscles); no joint region above `superset.maxSharedJointStress` in both;
 * co-located (one portable, or the same station); for beginners two compounds only as a push and a pull; not a pair
 * the user forbade.
 * @param {object} G
 * @param {object} a
 * @param {object} b
 * @returns {boolean}
 */
export function compatible(G, a, b) {
  const ea = a.entry;
  const eb = b.entry;
  if (a.rx.category === 'strengthMain' || b.rx.category === 'strengthMain') return false;
  if (isPerf(G, a) || isPerf(G, b)) return false;
  if (heavyPair(G, ea, eb) !== null) return false;
  if (ea.setup === 'high' && eb.setup === 'high') return false;
  if (competing(ea, eb)) return false;
  if (sharedJointStress(ea, eb, G.R.get('superset.maxSharedJointStress'))) return false;
  if (!(ea.portable === true || eb.portable === true || (typeof ea.station === 'string' && ea.station === eb.station))) return false;
  return !G.forbidden(ea.id, eb.id);
}

/**
 * The safety conditions of generator.md 2.9 and C17 that a pair breaks, or null: a database-main entry whose equipment
 * class is in `superset.excludedMainClasses` (`G.excludedMainClasses`), a member above
 * `superset.maxFatigue`, or a beginner's two compounds that `superset.beginnerCompoundPairs` does not allow
 * (`push_pull_only`: a push and a pull; `push_pull_stable_only`: a push and a pull on stable equipment, equipment
 * class machine, smith or cable, or stability high).
 * @param {object} G
 * @param {object} ea
 * @param {object} eb
 * @returns {'main_class' | 'fatigue' | 'beginner_compounds' | null}
 */
export function heavyPair(G, ea, eb) {
  const excludedMain = G.excludedMainClasses;
  if (excludedMain.length > 0 && [ea, eb].some((e) => e.role === 'main' && excludedMain.includes(e.equipment?.class))) return 'main_class';
  const maxFatigue = LEVEL[G.R.get('superset.maxFatigue')] ?? LEVEL.medium;
  if ((LEVEL[ea.fatigue] ?? 3) > maxFatigue || (LEVEL[eb.fatigue] ?? 3) > maxFatigue) return 'fatigue';
  if (G.beginner) {
    const ka = G.ix.patterns.get(ea.movementPattern);
    const kb = G.ix.patterns.get(eb.movementPattern);
    if (ka?.kind === 'compound' && kb?.kind === 'compound') {
      const sides = new Set([ka.side, kb.side]);
      if (!(sides.has('push') && sides.has('pull'))) return 'beginner_compounds';
      if (G.R.get('superset.beginnerCompoundPairs') === 'push_pull_stable_only' && !(stable(ea) && stable(eb))) return 'beginner_compounds';
    }
  }
  return null;
}

function stable(entry) {
  return STABLE_CLASSES.has(entry.equipment?.class) || entry.stability === 'high';
}


/**
 * Members compete when a primary muscle of one is a primary or secondary muscle of the other (C17, R-06-030).
 * @param {object} ea
 * @param {object} eb
 * @returns {boolean}
 */
export function competing(ea, eb) {
  const trains = (e) => new Set([...listOf(e.muscles?.primary), ...listOf(e.muscles?.secondary)]);
  const ta = trains(ea);
  const tb = trains(eb);
  return listOf(ea.muscles?.primary).some((m) => tb.has(m)) || listOf(eb.muscles?.primary).some((m) => ta.has(m));
}

/**
 * Whether some joint region is above the limit in both entries.
 * @param {object} ea
 * @param {object} eb
 * @param {number} limit
 * @returns {boolean}
 */
export function sharedJointStress(ea, eb, limit) {
  const regions = new Set([...Object.keys(ea.joints ?? {}), ...Object.keys(eb.joints ?? {})]);
  for (const r of regions) if ((ea.joints?.[r] ?? 0) > limit && (eb.joints?.[r] ?? 0) > limit) return true;
  return false;
}

function isPerf(G, slot) {
  if (slot.lock && String(slot.lock.kind).startsWith('perf')) return true;
  return G.perf !== null && slot.entry.id === G.perf.entry.id;
}

/**
 * The pairs of a session for its time estimate (generator.md 2.9): the pairs the user forces, then, when supersets are
 * allowed, compatible pairs that keep every set's rest (`keepsRest`) and the order classes (`keepsClassOrder`, D-092),
 * taken greedily, largest saving first (ties by the sorted id pair), while a pair saves time. The escalation time
 * modes of 2.9, run only when the in-order modes leave a floor, a decision or a focus short (D-092, D-098), also make pairs that move a later
 * member ahead of an exercise of an earlier order class: `orderFirst` (modes 3 and 4) takes every in-order pair first,
 * so an out-of-order pair only joins exercises that no in-order pair took; `bySaving` (modes 5 and 6) takes all of
 * them by saving alone. `outOfOrderPairs` reports each out-of-order pair the layout keeps (`SUPERSET_OUT_OF_ORDER`).
 * Pairs are recomputed at every estimate, so a set the fill adds to one member can split the pair in that estimate,
 * and the time guard prices it. A pair the user forces (`overrides.forcePair`) keeps its members as they are, wherever
 * the order key ranks them.
 * @param {object} G
 * @param {object} session
 * @param {boolean} allowed supersets allowed in the current mode
 * @param {object} P
 * @param {'inOrder' | 'orderFirst' | 'bySaving'} [pairing] which engine pairs the mode makes (above); default
 *   `inOrder`, exercise order only
 * @returns {[object, object][]}
 */
export function pairsFor(G, session, allowed, P, pairing = 'inOrder') {
  const pairs = [];
  const used = new Set();
  for (const [x, y] of G.forcedPairs) {
    const a = session.slots.find((s) => s.entry.id === x);
    const b = session.slots.find((s) => s.entry.id === y);
    if (a && b && a !== b && !used.has(a) && !used.has(b)) {
      pairs.push([a, b]);
      used.add(a);
      used.add(b);
    }
  }
  if (!allowed) return pairs;
  const classes = orderClasses(G, session);
  const order = [...classes.keys()];
  const free = session.slots.filter((s) => !used.has(s));
  const options = [];
  for (let i = 0; i < free.length; i += 1) {
    for (let j = i + 1; j < free.length; j += 1) {
      const a = free[i];
      const b = free[j];
      if (!compatible(G, a, b) || !keepsRest(order, a, b, P)) continue;
      const inOrder = keepsClassOrder(classes, a, b);
      if (!inOrder && pairing === 'inOrder') continue;
      const saving = singleTime(a, P) + singleTime(b, P) - pairTime(a, b, P).sec;
      if (saving <= 0) continue;
      const ids = [a.entry.id, b.entry.id].sort(byCodeUnits);
      options.push({ a, b, saving, ids, rank: inOrder || pairing === 'bySaving' ? 0 : 1 });
    }
  }
  options.sort((p, q) => p.rank - q.rank || q.saving - p.saving || byCodeUnits(p.ids[0], q.ids[0]) || byCodeUnits(p.ids[1], q.ids[1]));
  for (const o of options) {
    if (used.has(o.a) || used.has(o.b)) continue;
    pairs.push(order.indexOf(o.a) <= order.indexOf(o.b) ? [o.a, o.b] : [o.b, o.a]);
    used.add(o.a);
    used.add(o.b);
  }
  return pairs;
}

/**
 * Whether an engine-made pair keeps the session's order classes (D-092, R-06-031; generator.md 2.9, 2.10): a pair is
 * laid out at its earlier member's position (2.10 step 2), so its later member comes ahead of every exercise the order
 * key ranks between the two; the pair keeps the order when each of those exercises is of the later member's own order
 * class (`order.classes`: big compounds before isolation, BRIEF §6 "the priority and most demanding lifts go first"),
 * so it never brings an isolation or trunk exercise ahead of a compound, or a compound ahead of an anchor. Members next
 * to each other in the order, or with only exercises of the later member's class between them, keep it.
 * @param {Map<object, number>} classes the session's slots in the order key's order, each with its order class
 *   (`orderClasses`)
 * @param {object} a
 * @param {object} b
 * @returns {boolean}
 */
export function keepsClassOrder(classes, a, b) {
  const order = [...classes.keys()];
  const i = order.indexOf(a);
  const j = order.indexOf(b);
  const [lo, hi] = i <= j ? [i, j] : [j, i];
  const cls = classes.get(order[hi]);
  for (let k = lo + 1; k < hi; k += 1) if (classes.get(order[k]) !== cls) return false;
  return true;
}

/**
 * Whether two slots are a pair the user forces (`overrides.forcePair`, either way round).
 * @param {object} G
 * @param {object} a
 * @param {object} b
 * @returns {boolean}
 */
export function forcedPair(G, a, b) {
  return G.forcedPairs.some(([x, y]) => (a.entry.id === x && b.entry.id === y) || (a.entry.id === y && b.entry.id === x));
}

/**
 * The engine-made pairs of a laid-out session that bring an exercise ahead of one of an earlier order class (D-092,
 * R-06-031): for each pair of `layoutSequence` the user did not force, its later member by the order key (the one the
 * pair moves forward) and the exercises after the pair in the Hevy order whose order class is earlier than that
 * member's. Only the escalation time modes make such pairs (`pairsFor` with `orderFirst` or `bySaving`), and each one
 * is the trade-off `SUPERSET_OUT_OF_ORDER` the user sees (generator.md 2.11). Keys are the layout's (`<session
 * key><position>`, as `layoutSession` gives them).
 * @param {object} G
 * @param {object} session
 * @param {[object, object][]} pairs
 * @returns {{slots: [string, string], slot: string, entryId: string, ahead: string[]}[]} each such pair: its keys in
 *   the Hevy order, the moved member's key and entry, and the keys of the exercises it now precedes
 */
export function outOfOrderPairs(G, session, pairs) {
  const classes = orderClasses(G, session);
  const sequence = layoutSequence(G, session, pairs);
  const key = (i) => `${session.key}${i}`;
  const out = [];
  sequence.forEach((item, i) => {
    if (!item.opens) return;
    const [earlier, later] = item.pair;
    if (forcedPair(G, earlier, later)) return;
    const cls = classes.get(later);
    const ahead = [];
    for (let k = i + 2; k < sequence.length; k += 1) if (classes.get(sequence[k].slot) < cls) ahead.push(key(k));
    if (ahead.length === 0) return;
    const at = sequence[i].slot === later ? i : i + 1;
    out.push({ slots: [key(i), key(i + 1)], slot: key(at), entryId: later.entry.id, ahead });
  });
  return out;
}

/**
 * Whether an engine-made pair keeps every set's rest and the session's priority order (Hevy runs one rest timer per
 * exercise, H-APP-8; generator.md 2.8, 2.10): members of equal working sets always do, the order key's earlier member
 * leading; with unequal sets the member with fewer sets goes first and the other's sets beyond its partner's run on
 * the pair's round rest alone, so the pair is made only when the member with fewer sets is also the one the order key
 * ranks first (an isolation or trunk member never leads a compound) and the round rest is at least the longer member's
 * own rest in the time mode. A compound's extra sets therefore never run on a 60 to 80 s round rest below its 120 to
 * 180 s, and the time model, which prices those sets at the round rest, prices the rest they really get (Stage 6
 * P5-03, P5-04, P8-02, P8-05).
 * @param {object[]} order the session's slots in the order key's order (`orderedSlots`)
 * @param {object} a
 * @param {object} b
 * @param {object} P
 * @returns {boolean}
 */
export function keepsRest(order, a, b, P) {
  if (a.sets === b.sets) return true;
  const [first, last] = a.sets < b.sets ? [a, b] : [b, a];
  if (order.indexOf(first) > order.indexOf(last)) return false;
  return pairTime(first, last, P).roundRest >= last.rest;
}

/**
 * The order key of generator.md 2.10 step 1, `[class, -fatigue, region, -skill, creation order]`: the heavy focus
 * exposure 0, the performance focus lift's other exposures and its close variant 0.25 (`perfExposure`: the lift opens
 * every session it is in, strength main lifts included; Stage 7 R-06-032), strength main lifts 1, the first exercise
 * whose primary muscles include a focus muscle 0.5 (1.5 when the goals include strength and the session has a strength
 * main lift: §6's blend puts heavy compounds before a muscle focus), anchors 2, other compounds 3, isolation 4, trunk 5
 * (4 when abs are a focus muscle); the numbers are `order.classes`'; inside a class the more fatiguing exercise first,
 * then lower-body work (the knee and hip sides) before the rest, then the higher skill, then creation order, which
 * puts a session's knee anchor before its hip, push and pull anchors. §6's "the priority and most demanding lifts go
 * first" reads systemic fatigue and the large lower-body lifts before technique, so a low-skill squat is never
 * ordered behind every upper-body anchor of a full-body session for its skill rating alone (Stage 6 P7-03; the earlier
 * demand, 2 x fatigue + skill, did that). A session the allocation marks `plainOrder` keeps the order of the plan
 * without the muscle focus: no exercise is promoted and trunk work keeps its own class (allocate.mjs `keptWay`, where
 * the focus's slot would cost a floor or the focus's own volume of that plan; R-06-047, R-06-048).
 * @param {object} G
 * @param {object} session
 * @returns {object[]} the session's slots in order
 */
export function orderedSlots(G, session) {
  return orderRows(G, session).map((r) => r.slot);
}

/**
 * The session's slots in the order key's order (`orderedSlots`), each with its order class: the first element of its
 * key, after a focus exercise's promotion (`order.classes`' values). `keepsClassOrder` and `outOfOrderPairs` read it.
 * @param {object} G
 * @param {object} session
 * @returns {Map<object, number>} insertion order is the order key's
 */
export function orderClasses(G, session) {
  return new Map(orderRows(G, session).map((r) => [r.slot, r.key[0]]));
}

function orderRows(G, session) {
  const C = G.R.get('order.classes');
  const focusMuscles = session.plainOrder === true ? [] : G.focusMuscles;
  const absFocus = focusMuscles.includes('abs');
  const base = (slot) => {
    if (slot.lock?.kind === 'perfHeavy') return C.perfHeavy;
    if (isPerf(G, slot)) return C.perfExposure;
    if (slot.lock?.kind === 'strengthMain') return C.strengthMain;
    if (slot.type === 'anchor') return C.anchor;
    const kind = G.ix.patterns.get(slot.entry.movementPattern)?.kind;
    if (kind === 'isolation') return C.isolation;
    if (kind === 'trunk') return absFocus ? C.trunkWhenAbsFocus : C.trunk;
    return C.compound;
  };
  const region = (slot) => (LOWER.has(G.ix.patterns.get(slot.entry.movementPattern)?.side) ? 0 : 1);
  const keyOf = (slot, cls) => [cls, -(LEVEL[slot.entry.fatigue] ?? 2), region(slot), -(SKILL[slot.entry.skill] ?? 2), slot.uid];
  const cmp = (a, b) => {
    for (let i = 0; i < a.key.length; i += 1) if (a.key[i] !== b.key[i]) return a.key[i] - b.key[i];
    return 0;
  };
  const rows = session.slots.map((slot) => ({ slot, key: keyOf(slot, base(slot)) })).sort(cmp);
  if (focusMuscles.length > 0) {
    const focus = rows.find((r) => listOf(r.slot.entry.muscles?.primary).some((m) => focusMuscles.includes(m)));
    if (focus) {
      const hasMain = session.slots.some((s) => s.lock?.kind === 'strengthMain');
      const cls = G.strengthGoal && hasMain ? C.focusAfterStrength : C.focusFirst;
      focus.key = keyOf(focus.slot, Math.min(focus.key[0], cls));
      rows.sort(cmp);
    }
  }
  return rows;
}

/**
 * Ramp sets (DESIGN.md 8.5, generator.md 2.10 step 3) of exercises in the order given: when wanted, before the first
 * loaded compound of each region (upper: push or pull side; lower: knee or hip side), a `weight_reps` or
 * `bodyweight_weighted` entry, an unloaded compound before it taking none; three before a lift of the `strengthMain` category (a strength main or heavy
 * focus lift, a top set, linear at 5 reps; generator.md 2.7), else two (`warmup.ramp`). Callers give the exercises in
 * the order Hevy shows them (R-06-035): the generator its slots on the session's Hevy order (`hevyRamps`), route-2
 * edits an edited session's exercises in session order.
 * @param {object} G
 * @param {{entry: object | undefined, strengthMain: boolean}[]} items
 * @returns {[number, number][][]} each item's ramp as [reps, % of the working load], empty for none
 */
export function rampsInOrder(G, items) {
  if (!G.warmupSets) return items.map(() => []);
  const ramp = G.R.get('warmup.ramp');
  return rampPlaces(G.ix, items.map((item) => item.entry)).map((place, i) => (place ? (items[i].strengthMain ? ramp.strengthMain : ramp.default).map(([reps, pct]) => [reps, pct]) : []));
}

/**
 * The session cap a plan is built for (generator.md 2.1 step 5): an accepted `CAP_OVERRIDE` with scope `{}` and a
 * positive value, else `profile.sessionCapMin`; null when the profile gives neither. The routine note's warm-up line
 * and every session estimate read the ramp sets it describes at this cap (`describedRampCount`, D-074).
 * @param {object | null | undefined} profile
 * @returns {number | null}
 */
export function planCapMin(profile) {
  const override = listOf(profile?.acceptedDecisions).find((d) => d?.code === 'CAP_OVERRIDE' && isEmptyScope(d.scope) && Number.isFinite(d.value) && d.value > 0);
  if (override) return override.value;
  return Number.isFinite(profile?.sessionCapMin) && profile.sessionCapMin > 0 ? profile.sessionCapMin : null;
}

function isEmptyScope(scope) {
  return scope === undefined || scope === null || (typeof scope === 'object' && !Array.isArray(scope) && Object.keys(scope).length === 0);
}

/**
 * The ramp sets per region the routine note describes (D-062, amended by D-074): `warmup.ramp.default`'s length (2)
 * before the first loaded compound of each region, or `warmup.shortCap.rampSets` (1) at a session cap of
 * `warmup.shortCap.maxCapMin` (30) minutes or less, where the described warm-up would otherwise take a large share of
 * the session (Stage 6 P4F-02: 11 of 27 minutes) and the loads rarely reach the 80 % of 1RM above which specific
 * warm-up sets pay (SRC-iversen-2021#15); never more than the default ramp's length. The routine note states this
 * number and every session estimate counts it, so the two never disagree; a cap that is not a positive number (none
 * given) takes the full count.
 * @param {Rules} R
 * @param {number | null | undefined} capMin the plan's session cap (`planCapMin`)
 * @returns {number}
 * @throws {import('../util/errors.mjs').EngineError} RULES_INVALID when `warmup.ramp.default` is not a list, or, for a
 *   positive cap, when `warmup.shortCap` is not `{maxCapMin, rampSets}` with a positive cap and a whole number of sets
 *   of 1 or more
 */
export function describedRampCount(R, capMin) {
  const ramp = R.get('warmup.ramp')?.default;
  if (!Array.isArray(ramp)) fail('RULES_INVALID', 'The rules file\'s warmup.ramp has no default ramp, whose length is the ramp sets the routine note describes.', { key: 'warmup.ramp' });
  if (!(Number.isFinite(capMin) && capMin > 0)) return ramp.length;
  const short = shortCapOf(R);
  return capMin <= short.maxCapMin ? Math.min(short.rampSets, ramp.length) : ramp.length;
}

function shortCapOf(R) {
  let value;
  try {
    value = R.get(SHORT_CAP_KEY);
  } catch {
    value = undefined;
  }
  if (!isPlainObject(value) || !(Number.isFinite(value.maxCapMin) && value.maxCapMin > 0) || !(Number.isInteger(value.rampSets) && value.rampSets >= 1)) {
    fail('RULES_INVALID', `The rules file's ${SHORT_CAP_KEY} must give maxCapMin, a positive session cap in minutes, and rampSets, a whole number of ramp sets of 1 or more (D-074).`, { key: SHORT_CAP_KEY });
  }
  return value;
}

/**
 * Whether the routine note prescribes a cool-down (DESIGN.md 8.3, 10.3; D-069, D-081; Stage 6 P6L-01): under the
 * profile's health flag (`profile.health.flag` true, 8.12) the note says to cool down for `time.cooldownSec` in minutes
 * (`notes/render.mjs` `renderRoutineNote`, `routine.cooldown`), and every session estimate counts that time once
 * (`time.mjs` `TimedSession.cooldown`): the generator's fill and layout, `evaluatePlan`, the validator's C5,
 * recalculation's re-fit and time gate, and the plan file's minutes. All of them, and the note, read it from this one
 * predicate on the current profile, so the note and the estimates cannot drift apart.
 * @param {object | null | undefined} profile profile/1
 * @returns {boolean}
 */
export function routineCooldown(profile) {
  return isPlainObject(profile) && isPlainObject(profile.health) && profile.health.flag === true;
}

/**
 * The ramp sets the routine note describes instead of writing them (`profile.warmupSets` not true; DESIGN.md 8.5,
 * D-062 as amended by D-074), one count per exercise of a session in the order given: as many as the note tells the
 * lifter (`describedRampCount`: `warmup.ramp.default`'s length, 2, or `warmup.shortCap`'s 1 at a session cap of 30
 * minutes or less; the same number before a strength main lift, since the note gives one number), at the places
 * `rampsInOrder` would write ramp sets (the first loaded compound of each region, upper and lower: the first compound of
 * the region whose type is `weight_reps` or `bodyweight_weighted`, an unloaded compound before it taking none), less
 * the ramp sets that exercise writes itself (`written`, a ramp adopted from the app: `max(0, n - written)`), and 0
 * everywhere when the routine writes its ramp sets (`warmupSets` true), whose sets the plan holds. A missing `warmupSets` (undefined or null) describes
 * them, as the routine note does. Every session estimate counts them like written ramp sets, at `time.warmupSetSec` each
 * (`time.mjs` `describedWarmupSets`): the generator's fill and layout, `evaluatePlan`, the validator's C5,
 * recalculation's re-fit and time gate, and the plan file's minutes, so the estimate holds the warm-up the lifter is
 * told to do. They are never sets of the plan: not in volume, the set counts or C13's 150-set limit. Callers pass all
 * of a session's exercises (the user's own included) in their Hevy order (the plan's slot order), which is the order
 * the lifter performs them in, and the plan's cap.
 * @param {{warmupSets?: boolean | null, R: Rules, ix?: object, taxonomy?: object, capMin?: number | null,
 *   sessionCapMin?: number | null, profile?: object}} ctx whether ramp sets are written (`profile.warmupSets === true`),
 *   the rules, the taxonomy, indexed (`indexTaxonomy`, as the generator and the validator hold it) or loaded, and the
 *   plan's session cap: `capMin` (or `sessionCapMin`), else `planCapMin(profile)`; without any the full count applies
 * @param {(object | null | undefined)[]} entries each exercise's database entry, in session order; null or undefined
 *   for an exercise outside the database, which is no compound for the rule (`rampsInOrder` reads the entry's pattern)
 * @param {(number | null | undefined)[] | null} [written] the ramp sets each exercise writes itself, in the same order
 *   (absent or not a whole number: 0)
 * @returns {number[]} the described ramp sets before each exercise
 * @throws {import('../util/errors.mjs').EngineError} INPUT_INVALID when `warmupSets` is given but not a boolean, the
 *   entries are not a list, or the taxonomy is missing; RULES_INVALID when `warmup.ramp.default` is not a list
 */
export function describedRampSets(ctx, entries, written = null) {
  const { sets, places } = warmupOf(ctx, entries, 'describedRampSets');
  const at = new Set(places);
  const own = (i) => (Array.isArray(written) && Number.isInteger(written[i]) && written[i] > 0 ? written[i] : 0);
  return entries.map((_, i) => (at.has(i) ? Math.max(0, sets - own(i)) : 0));
}

/**
 * The warm-up the routine note describes for one session (DESIGN.md 8.5, 10.3; D-062 as amended by D-074; Stage 6
 * P1L-01, P1F-04, P4L-01): the ramp sets per region it states (`sets`, `describedRampCount` at the plan's cap) and the
 * exercises it names as taking them (`places`, their indexes in the order given: the first loaded compound of each
 * region, `rampsInOrder`'s places, at most one upper and one lower). These are the numbers and places
 * `describedRampSets` gives every session estimate, from the same reading of the same arguments, so the routine note's
 * warm-up line (`notes/render.mjs` `renderRoutineNote`) names exactly the lifts the estimate times ramp sets before and
 * states exactly the number it counts; a session with no loaded compound has no place, and its note asks for none. A
 * place stays named when its exercise writes ramp sets of its own (a ramp adopted from the app): the note's number is
 * the region's whole ramp, and the estimate counts the sets the routine does not write (`max(0, sets - written)`).
 * When the routine writes its ramp sets (`warmupSets` true) nothing is described: `{sets: 0, places: []}`.
 * @param {{warmupSets?: boolean | null, R: Rules, ix?: object, taxonomy?: object, capMin?: number | null,
 *   sessionCapMin?: number | null, profile?: object}} ctx as `describedRampSets`
 * @param {(object | null | undefined)[]} entries each exercise's database entry, in session order (as
 *   `describedRampSets`)
 * @returns {{sets: number, places: number[]}}
 * @throws {import('../util/errors.mjs').EngineError} as `describedRampSets`
 */
export function describedWarmup(ctx, entries) {
  return warmupOf(ctx, entries, 'describedWarmup');
}

function warmupOf(ctx, entries, caller) {
  const given = ctx?.warmupSets;
  if (given !== undefined && given !== null && typeof given !== 'boolean') {
    fail('INPUT_INVALID', `${caller} needs warmupSets as true or false (profile.warmupSets === true), not ${JSON.stringify(given)}.`, { field: 'warmupSets' });
  }
  if (!Array.isArray(entries)) fail('INPUT_INVALID', `${caller} needs the list of a session's database entries in session order.`, { field: 'entries' });
  if (given === true) return { sets: 0, places: [] };
  const ix = ctx?.ix?.patterns instanceof Map ? ctx.ix : ctx?.taxonomy ? indexTaxonomy(ctx.taxonomy) : null;
  if (ix === null) fail('INPUT_INVALID', `${caller} needs the taxonomy (ix or taxonomy) to find each region's first loaded compound.`, { field: 'taxonomy' });
  const capMin = Number.isFinite(ctx.capMin) ? ctx.capMin : Number.isFinite(ctx.sessionCapMin) ? ctx.sessionCapMin : planCapMin(ctx.profile);
  const sets = describedRampCount(ctx.R, capMin);
  const places = [];
  rampPlaces(ix, entries).forEach((place, i) => {
    if (place) places.push(i);
  });
  return { sets, places };
}

// generator.md 2.10 step 3 (DESIGN.md 8.5, 8.1 change 137): which exercises of a session, in the order given, stand
// first among the loaded compounds of their region (upper: push or pull side; lower: knee or hip side) and take ramp
// sets. Only `weight_reps` and `bodyweight_weighted` entries take them (BRIEF §6: "before the first heavy lift for each
// body region"); a compound of another type (a bodyweight back extension, a pull-up) takes none and leaves the region
// open, so the first loaded compound after it takes the region's ramp (Stage 6 P1F-04: an in-app reorder that put a
// bodyweight back extension first left the 75 kg single-leg press without its ramp sets).
function rampPlaces(ix, entries) {
  const done = new Set();
  return entries.map((entry) => {
    const pattern = ix.patterns.get(entry?.movementPattern);
    if (pattern?.kind !== 'compound') return false;
    const region = UPPER.has(pattern.side) ? 'upper' : LOWER.has(pattern.side) ? 'lower' : null;
    if (region === null || done.has(region)) return false;
    if (!LOADED_RAMP_TYPES.has(normType(entry.hevy?.type, ix))) return false;
    done.add(region);
    return true;
  });
}

/**
 * The ramp sets of a session's slots (`rampsInOrder`) in the order key's order, which does not depend on sets: the
 * session's Hevy order while it holds no pair (generator.md 2.10 step 3). Every estimate (`sessionTime`) and the final
 * layout (`layoutSession`) place them again on the Hevy order of the pairs they lay out (`hevyRamps`), where a pair can
 * bring a loaded compound of a region ahead of the order key's first (R-06-035); a slot's own `warmups` serve the
 * callers that price one slot alone.
 * @param {object} G
 * @param {object} session
 */
export function assignWarmups(G, session) {
  for (const slot of session.slots) slot.warmups = [];
  if (!G.warmupSets) return;
  for (const [slot, ramp] of hevyRamps(G, orderedSlots(G, session))) slot.warmups = ramp;
}

/**
 * The written ramp sets of a session's slots in the order given (`rampsInOrder`): each slot with its ramp, empty for
 * none (and for every slot when ramp sets are not written). Given the session's Hevy order (`layoutOrder`), the ramp
 * goes before the first loaded compound of each region the lifter meets in Hevy (BRIEF §6, R-06-035).
 * @param {object} G
 * @param {object[]} order the slots, in order
 * @returns {Map<object, [number, number][]>}
 */
function hevyRamps(G, order) {
  const ramps = rampsInOrder(G, order.map((slot) => ({ entry: slot.entry, strengthMain: slot.rx.category === 'strengthMain' })));
  return new Map(order.map((slot, i) => [slot, ramps[i]]));
}

/**
 * A ramp's sets in the baseline-plan shape (generator.md 4.2): typed `warmup`, a fixed `{n, n}` range and the share of
 * the working load that the load module turns into a weight (DESIGN.md 8.5).
 * @param {[number, number][]} ramp
 * @returns {{type: 'warmup', repRange: {start: number, end: number}, loadPct: number}[]}
 */
export function rampSets(ramp) {
  return ramp.map(([reps, pct]) => ({ type: 'warmup', repRange: { start: reps, end: reps }, loadPct: pct }));
}

/**
 * A session's slots in their Hevy order (generator.md 2.10 step 2): the order key's order, a pair at the position of
 * its earlier member with the member with fewer sets first (ties: the earlier one). `layoutSession` lays the session
 * out in this order, and the fill places the ramp sets on it, written or described (`sessionTime`), so the generator
 * times them where every later reader of the plan finds them.
 * @param {object} G
 * @param {object} session
 * @param {[object, object][]} pairs
 * @returns {object[]} the slots
 */
export function layoutOrder(G, session, pairs) {
  return layoutSequence(G, session, pairs).map((item) => item.slot);
}

// The Hevy order of a session's slots, each with its pair as [earlier, later] by the order key (null for a straight-set
// slot) and whether it opens its superset group.
function layoutSequence(G, session, pairs) {
  const order = orderedSlots(G, session);
  const pairOf = new Map();
  for (const [a, b] of pairs) {
    pairOf.set(a, [a, b]);
    pairOf.set(b, [a, b]);
  }
  const sequence = [];
  const placed = new Set();
  for (const slot of order) {
    if (placed.has(slot)) continue;
    const pair = pairOf.get(slot);
    if (pair) {
      const [x, y] = pair;
      const earlier = order.indexOf(x) <= order.indexOf(y) ? x : y;
      const later = earlier === x ? y : x;
      const [first, last] = later.sets < earlier.sets ? [later, earlier] : [earlier, later];
      sequence.push({ slot: first, pair: [earlier, later], opens: true }, { slot: last, pair: [earlier, later], opens: false });
      placed.add(x);
      placed.add(y);
    } else {
      sequence.push({ slot, pair: null, opens: false });
      placed.add(slot);
    }
  }
  return sequence;
}

/**
 * The final layout of one session in the baseline-plan shape (generator.md 4.2, 2.10 steps 2 and 4): exercises in the
 * order key's order, a pair at the position of its earlier member with the member with fewer sets first (in an engine
 * pair that is the earlier member, `keepsRest`; only a pair the user forces can lead with a later-ranked one; an engine
 * pair keeps the order classes, `keepsClassOrder`, except one an escalation time mode made, `outOfOrderPairs`), superset
 * groups 0, 1, ... in order of appearance, the first member at rest 0 and the last at the round rest, keys `<session
 * key><position>`, ramp sets before working sets, written before the first loaded compound of each region in this
 * order (`hevyRamps`, R-06-035). The estimate is `time.mjs`'s `sessionSec` of the laid-out session,
 * the ramp sets the routine note describes included (`describedRampSets` on this order, D-062), and so is the
 * cool-down it prescribes (`routineCooldown`, D-081).
 * @param {object} G
 * @param {object} session
 * @param {[object, object][]} pairs
 * @param {object} P
 * @returns {object} the session of the baseline plan
 * @throws {import('../util/errors.mjs').EngineError} GENERATOR_SELF_CHECK when `time.mjs` and the fill's estimate
 *   disagree
 */
export function layoutSession(G, session, pairs, P) {
  const sequence = layoutSequence(G, session, pairs).map((item) => ({ ...item, rest: item.pair === null ? item.slot.rest : item.opens ? 0 : pairTime(item.pair[0], item.pair[1], P).roundRest }));
  const ramps = hevyRamps(G, sequence.map((item) => item.slot));
  let group = -1;
  const exercises = sequence.map((item, i) => {
    if (item.opens) group += 1;
    return exerciseOf(G, session, item.slot, `${session.key}${i}`, item.pair === null ? null : group, item.rest, ramps.get(item.slot));
  });
  const estimate = sessionTime(G, session, pairs);
  const described = describedRampSets(G, sequence.map((item) => item.slot.entry));
  const timed = sessionSec({ key: session.key, cooldown: routineCooldown(G.profile), exercises: exercises.map((x, i) => timedOf(x, sequence[i].slot, described[i], G)) }, G.R);
  if (timed !== estimate) {
    fail('GENERATOR_SELF_CHECK', `Session ${session.key}: the shared time model gives ${timed} s where the fill estimated ${estimate} s.`, { session: session.key, timed, estimate });
  }
  return { key: session.key, title: session.title, kind: session.kind, estimatedSec: timed, exercises };
}

/**
 * The exercise of the baseline plan (generator.md 4.2) for one slot.
 * @param {object} G
 * @param {object} session
 * @param {object} slot
 * @param {string} key
 * @param {number | null} group
 * @param {number} restSeconds
 * @param {[number, number][]} [warmups] its ramp on the session's Hevy order (`layoutSession`); absent: the slot's own
 * @returns {object}
 */
export function exerciseOf(G, session, slot, key, group, restSeconds, warmups = slot.warmups) {
  const rx = slot.rx;
  const type = normType(slot.entry.hevy?.type, G.ix);
  const range = (r) => (r ? { start: r[0], end: r[1] } : null);
  const working = [];
  for (let i = 0; i < slot.sets; i += 1) {
    const r = i > 0 && rx.backoff ? rx.backoff.repRange : rx.repRange;
    const set = { type: 'normal' };
    if (r) set.repRange = range(r);
    else if (rx.durationSec) set.durationSec = range(rx.durationSec);
    else if (rx.distanceM) set.distanceM = range(rx.distanceM);
    working.push(set);
  }
  const warm = rampSets(warmups);
  const slotInfo = { type: slot.type };
  if (slot.anchor) slotInfo.anchor = slot.anchor;
  if (slot.muscle) slotInfo.muscle = slot.muscle;
  // A floor's exercise beyond the engine-chosen count (allocate.mjs `openBeyondCount`) is a rotation slot the fill
  // placed, not the solver: the plan says why it is there.
  if (slot.reason === 'floor') slotInfo.reason = 'floor';
  if (slot.lock) slotInfo.lock = slot.lock.kind;
  if (slot.pinned) slotInfo.pinned = true;
  return {
    key,
    entryId: slot.entry.id,
    templateId: G.templateOf(slot.entry),
    templateType: type,
    role: slot.entry.role === 'main' ? 'main' : 'accessory',
    slot: slotInfo,
    scheme: rx.scheme,
    workingSets: slot.sets,
    warmupSets: warmups.length,
    repRange: range(rx.repRange),
    rir: rx.rir ? { min: rx.rir[0], max: rx.rir[1] } : null,
    backoff: rx.backoff ? { repRange: range(rx.backoff.repRange), rir: { min: rx.backoff.rir[0], max: rx.backoff.rir[1] } } : null,
    durationSec: range(rx.durationSec),
    distanceM: range(rx.distanceM),
    restSeconds,
    restDefault: rx.restDefault,
    restLow: rx.restLow,
    supersetGroup: group,
    modifications: [...slot.modifications],
    extraRir: slot.extraRir,
    alternatives: [...slot.alternatives],
    because: slot.because,
    sets: [...warm, ...working],
  };
}

/**
 * A baseline exercise as `time.mjs` reads it (the entry's setup and side count added), with the ramp sets the routine
 * note describes before it (`describedRampSets`; 0 when the routine writes its ramp sets or the exercise takes none) and
 * its working sets on the range they are timed on (`timedRepRange`: a `reps_only` entry's `double` track at its shown
 * range `[lo, cap]`, every other exercise at its base range; Stage 6 P8-F01).
 * @param {object} x
 * @param {object} entryOrSlot the slot or the entry
 * @param {number} [described] the described ramp sets before the exercise (D-062)
 * @param {{R: Rules, ix: object} | null} [ctx] the rules and the indexed taxonomy (the generator context), which the
 *   timed range needs; every generator caller gives it
 * @returns {object}
 */
export function timedOf(x, entryOrSlot, described = 0, ctx = null) {
  const entry = entryOrSlot.entry ?? entryOrSlot;
  return {
    setup: entry.setup,
    unilateral: entry.unilateral === true,
    workingSets: x.workingSets,
    warmupSets: x.warmupSets,
    describedWarmupSets: described,
    repRange: ctx === null ? x.repRange : timedRepRange(entry, x.scheme, x.repRange, ctx),
    backoff: x.backoff ? { repRange: x.backoff.repRange } : null,
    durationSec: x.durationSec,
    distanceM: x.distanceM ?? null,
    restSeconds: x.restSeconds,
    supersetGroup: x.supersetGroup,
  };
}

function byCodeUnits(a, b) {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
