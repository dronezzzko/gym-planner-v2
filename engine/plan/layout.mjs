import { fail } from '../util/errors.mjs';
import { normType } from '../db/load.mjs';
import { sessionSec } from './time.mjs';
import { LEVEL, SKILL, listOf } from './select.mjs';

/**
 * Order and layout G7 of the plan generator (docs/design/generator.md 2.8, 2.10; DESIGN.md 8.5, 8.6), with the
 * session-time model it shares with `engine/plan/time.mjs`: per-slot set times, straight sets, supersets with their
 * round rest, the superset compatibility rule, the order key, ramp sets before the first compound of each region, and
 * the final exercises in Hevy's layout (superset numbering, adjacency, rests, keys). The fill estimates sessions many
 * times, so the time model is evaluated here on the slots themselves; every laid-out session is then timed by
 * `time.mjs` and must give the same seconds (a disagreement is GENERATOR_SELF_CHECK). Pure.
 *
 * @typedef {import('../rules/load.mjs').Rules} Rules
 */

const LOADED_RAMP_TYPES = new Set(['weight_reps', 'bodyweight_weighted']);
const UPPER = new Set(['push', 'pull']);
const LOWER = new Set(['knee', 'hip']);
const CARRY_PACE_KEY = 'time.carrySecPerMetre';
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
    const range = i > 0 && rx.backoff ? rx.backoff.repRange : rx.repRange;
    out.push(setWork(range, rx, uni, P));
  }
  return out;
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
 * @returns {number}
 */
export function singleTime(slot, P) {
  return transition(slot, P) + P.warmupSetSec * slot.warmups.length + sum(slotWorks(slot, P)) + Math.max(0, slot.sets - 1) * slot.rest;
}

/**
 * Two slots done as a superset (generator.md 2.8): the member with fewer sets first (ties: the order given), so the
 * last member's timer covers every round; the round rest `R = snap(max(superset.minRoundRestSec, rest(a) - (work(b) +
 * changeoverSec), rest(b) - (work(a) + changeoverSec)))` from the members' prescribed rests.
 * @param {object} a
 * @param {object} b
 * @param {object} P
 * @returns {{sec: number, roundRest: number, first: object, last: object}}
 */
export function pairTime(a, b, P) {
  const [first, last] = b.sets < a.sets ? [b, a] : [a, b];
  const wa = slotWorks(first, P);
  const wb = slotWorks(last, P);
  const baseA = wa[0] ?? 0;
  const baseB = wb[0] ?? 0;
  const roundRest = snapOn(Math.max(P.minRoundRestSec, first.rest - (baseB + P.changeoverSec), last.rest - (baseA + P.changeoverSec)), P);
  const sec = transition(first, P) + transition(last, P) + P.warmupSetSec * (first.warmups.length + last.warmups.length)
    + sum(wa) + wa.length * P.changeoverSec + sum(wb) + Math.max(0, wb.length - 1) * roundRest;
  return { sec, roundRest, first, last };
}

/**
 * The estimate of a session with its pairs (generator.md 2.8): the general warm-up, every unpaired slot as straight
 * sets and every pair as a superset.
 * @param {object} session
 * @param {[object, object][]} pairs
 * @param {object} P
 * @returns {number}
 */
export function sessionTime(session, pairs, P) {
  const paired = new Set(pairs.flat());
  let sec = P.generalWarmupSec;
  for (const slot of session.slots) if (!paired.has(slot)) sec += singleTime(slot, P);
  for (const [a, b] of pairs) sec += pairTime(a, b, P).sec;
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
 * allowed, compatible pairs that keep every set's rest (`keepsRest`), taken greedily, largest saving first (ties by the
 * sorted id pair), while a pair saves time. Pairs are recomputed at every estimate, so a set the fill adds to one
 * member can split the pair in that estimate, and the time guard prices it. A pair the user forces
 * (`overrides.forcePair`) keeps its members as they are.
 * @param {object} G
 * @param {object} session
 * @param {boolean} allowed supersets allowed in the current mode
 * @param {object} P
 * @returns {[object, object][]}
 */
export function pairsFor(G, session, allowed, P) {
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
  const order = orderedSlots(G, session);
  const free = session.slots.filter((s) => !used.has(s));
  const options = [];
  for (let i = 0; i < free.length; i += 1) {
    for (let j = i + 1; j < free.length; j += 1) {
      const a = free[i];
      const b = free[j];
      if (!compatible(G, a, b) || !keepsRest(order, a, b, P)) continue;
      const saving = singleTime(a, P) + singleTime(b, P) - pairTime(a, b, P).sec;
      if (saving <= 0) continue;
      const ids = [a.entry.id, b.entry.id].sort(byCodeUnits);
      options.push({ a, b, saving, ids });
    }
  }
  options.sort((p, q) => q.saving - p.saving || byCodeUnits(p.ids[0], q.ids[0]) || byCodeUnits(p.ids[1], q.ids[1]));
  for (const o of options) {
    if (used.has(o.a) || used.has(o.b)) continue;
    pairs.push(order.indexOf(o.a) <= order.indexOf(o.b) ? [o.a, o.b] : [o.b, o.a]);
    used.add(o.a);
    used.add(o.b);
  }
  return pairs;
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
 * exposure 0, strength main lifts 1, the first exercise whose primary muscles include a focus muscle 0.5 (1.5 when the
 * goals include strength and the session has a strength main lift), anchors and other focus exposures 2, other
 * compounds 3, isolation 4, trunk 5 (4 when abs are a focus muscle); inside a class the more fatiguing exercise first,
 * then lower-body work (the knee and hip sides) before the rest, then the higher skill, then creation order, which
 * puts a session's knee anchor before its hip, push and pull anchors. §6's "the priority and most demanding lifts go
 * first" reads systemic fatigue and the large lower-body lifts before technique, so a low-skill squat is never
 * ordered behind every upper-body anchor of a full-body session for its skill rating alone (Stage 6 P7-03; the earlier
 * demand, 2 x fatigue + skill, did that).
 * @param {object} G
 * @param {object} session
 * @returns {object[]} the session's slots in order
 */
export function orderedSlots(G, session) {
  const C = G.R.get('order.classes');
  const absFocus = G.focusMuscles.includes('abs');
  const base = (slot) => {
    if (slot.lock?.kind === 'perfHeavy') return C.perfHeavy;
    if (slot.lock?.kind === 'strengthMain') return C.strengthMain;
    if (slot.type === 'anchor' || isPerf(G, slot)) return C.anchor;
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
  if (G.focusMuscles.length > 0) {
    const focus = rows.find((r) => listOf(r.slot.entry.muscles?.primary).some((m) => G.focusMuscles.includes(m)));
    if (focus) {
      const hasMain = session.slots.some((s) => s.lock?.kind === 'strengthMain');
      const cls = G.strengthGoal && hasMain ? C.focusAfterStrength : C.focusFirst;
      focus.key = keyOf(focus.slot, Math.min(focus.key[0], cls));
      rows.sort(cmp);
    }
  }
  return rows.map((r) => r.slot);
}

/**
 * Ramp sets (DESIGN.md 8.5, generator.md 2.10 step 3) of exercises in the order given: when wanted, before the first
 * compound of each region (upper: push or pull side; lower: knee or hip side), for `weight_reps` and
 * `bodyweight_weighted` entries only; three before a lift of the `strengthMain` category (a strength main or heavy
 * focus lift, a top set, linear at 5 reps; generator.md 2.7), else two (`warmup.ramp`). The generator gives its slots
 * in the order key's order; route-2 edits give an edited session's exercises in session order.
 * @param {object} G
 * @param {{entry: object | undefined, strengthMain: boolean}[]} items
 * @returns {[number, number][][]} each item's ramp as [reps, % of the working load], empty for none
 */
export function rampsInOrder(G, items) {
  const out = items.map(() => []);
  if (!G.warmupSets) return out;
  const ramp = G.R.get('warmup.ramp');
  const done = new Set();
  items.forEach((item, i) => {
    const pattern = G.ix.patterns.get(item.entry?.movementPattern);
    if (pattern?.kind !== 'compound') return;
    const region = UPPER.has(pattern.side) ? 'upper' : LOWER.has(pattern.side) ? 'lower' : null;
    if (region === null || done.has(region)) return;
    done.add(region);
    if (!LOADED_RAMP_TYPES.has(normType(item.entry.hevy?.type, G.ix))) return;
    out[i] = (item.strengthMain ? ramp.strengthMain : ramp.default).map(([reps, pct]) => [reps, pct]);
  });
  return out;
}

/**
 * The ramp sets of a session's slots (`rampsInOrder`) in the order key's order, which does not depend on sets, so the
 * fill times them before the sets are known (generator.md 2.10 step 3).
 * @param {object} G
 * @param {object} session
 */
export function assignWarmups(G, session) {
  for (const slot of session.slots) slot.warmups = [];
  if (!G.warmupSets) return;
  const order = orderedSlots(G, session);
  const ramps = rampsInOrder(G, order.map((slot) => ({ entry: slot.entry, strengthMain: slot.rx.category === 'strengthMain' })));
  order.forEach((slot, i) => {
    slot.warmups = ramps[i];
  });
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
 * The final layout of one session in the baseline-plan shape (generator.md 4.2, 2.10 steps 2 and 4): exercises in the
 * order key's order, a pair at the position of its earlier member with the member with fewer sets first (in an engine
 * pair that is the earlier member, `keepsRest`; only a pair the user forces can lead with a later-ranked one), superset
 * groups 0, 1, ... in order of appearance, the first member at rest 0 and the last at the round rest, keys `<session
 * key><position>`, ramp sets before working sets. The estimate is `time.mjs`'s `sessionSec` of the laid-out session.
 * @param {object} G
 * @param {object} session
 * @param {[object, object][]} pairs
 * @param {object} P
 * @returns {object} the session of the baseline plan
 * @throws {import('../util/errors.mjs').EngineError} GENERATOR_SELF_CHECK when `time.mjs` and the fill's estimate
 *   disagree
 */
export function layoutSession(G, session, pairs, P) {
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
      const ix = order.indexOf(x);
      const iy = order.indexOf(y);
      const earlier = ix <= iy ? x : y;
      const later = earlier === x ? y : x;
      const { roundRest } = pairTime(earlier, later, P);
      const [first, last] = later.sets < earlier.sets ? [later, earlier] : [earlier, later];
      sequence.push({ slot: first, group: true, opens: true, rest: 0 }, { slot: last, group: true, opens: false, rest: roundRest });
      placed.add(x);
      placed.add(y);
    } else {
      sequence.push({ slot, group: false, opens: false, rest: slot.rest });
      placed.add(slot);
    }
  }
  let group = -1;
  const exercises = sequence.map((item, i) => {
    if (item.opens) group += 1;
    return exerciseOf(G, session, item.slot, `${session.key}${i}`, item.group ? group : null, item.rest);
  });
  const estimate = sessionTime(session, pairs, P);
  const timed = sessionSec({ key: session.key, exercises: exercises.map((x, i) => timedOf(x, sequence[i].slot)) }, G.R);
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
 * @returns {object}
 */
export function exerciseOf(G, session, slot, key, group, restSeconds) {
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
  const warm = rampSets(slot.warmups);
  const slotInfo = { type: slot.type };
  if (slot.anchor) slotInfo.anchor = slot.anchor;
  if (slot.muscle) slotInfo.muscle = slot.muscle;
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
    warmupSets: slot.warmups.length,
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
 * A baseline exercise as `time.mjs` reads it (the entry's setup and side count added).
 * @param {object} x
 * @param {object} entryOrSlot the slot or the entry
 * @returns {object}
 */
export function timedOf(x, entryOrSlot) {
  const entry = entryOrSlot.entry ?? entryOrSlot;
  return {
    setup: entry.setup,
    unilateral: entry.unilateral === true,
    workingSets: x.workingSets,
    warmupSets: x.warmupSets,
    repRange: x.repRange,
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
