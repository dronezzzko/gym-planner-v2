import { fail } from '../util/errors.mjs';
import { addedLoadKit, loadClassFor, normType, repClassOf } from '../db/load.mjs';
import { gridFor } from '../load/grid.mjs';
import { methodFor } from '../progress/decide.mjs';
import { KEY_NAMES, SAFETY_FIRST_LOCKS, TIER, becauseOf, compareKeys, creditedPrimaries, creditedSecondaries, groupHolds, hardSetsOf, injuryAdjustability, injuryRank, rankCandidates, isObject, listOf, byCodeUnits } from './select.mjs';
import { timedRepRange } from './layout.mjs';

/**
 * The split G2, the structure G3 and the slot prescription G5 of the plan generator (docs/design/generator.md 2.3,
 * 2.4, 2.7; DESIGN.md 8.7, 8.8, 8.15): session kinds from the rules table, full-body anchors with their alternation,
 * the performance-focus and strength-main locks, must-includes and pins, the rotation slots that the exact solver
 * places, and the method, ranges, effort, rest and sets of every slot. Pure.
 *
 * @typedef {import('../rules/load.mjs').Rules} Rules
 */

export const KIND_LABELS = Object.freeze({ FB: 'Full Body', U: 'Upper', L: 'Lower', PUSH: 'Push', PULL: 'Pull', LEGS: 'Legs', CUSTOM: 'Custom' });
const SESSION_KEYS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const ANCHOR_ORDER = ['knee', 'hip', 'push', 'pull'];
const SPLIT_TYPES = new Set(['upper_lower', 'push_pull_legs']);
const LOCK_FIXED = new Set(['strengthMain', 'perfHeavy']);
const SMALL_PRIMARIES = new Set(['side_delts', 'rear_delts', 'calves']);
const ISOLATION_REST_ROWS = new Set(['isolation', 'small', 'trunk']);
const PAIRED_PATTERNS = { push: ['push_horizontal', 'push_vertical'], pull: ['pull_horizontal', 'pull_vertical'] };
// generator.md 2.4 step 3 and DESIGN.md 6b list `strength.mainLiftsPerWeek` in this order, lower body first, so the
// deadlift avoids a session the squat already loads; a rules value's key order is not part of the rules hash, so it
// never decides (generator.md 2.0). Other families follow by id.
const MAIN_LIFT_ORDER = ['squat', 'deadlift', 'bench_press', 'overhead_press'];
// The positions of the selection-key components `holdCeilings` keeps (select.mjs KEY_NAMES).
const KEY_AT = Object.freeze({
  injury: KEY_NAMES.indexOf('injury'),
  disliked: KEY_NAMES.indexOf('disliked'),
  trainsMajor: KEY_NAMES.indexOf('trainsMajor'),
  beginnerSkill: KEY_NAMES.indexOf('beginnerSkill'),
  beginnerStability: KEY_NAMES.indexOf('beginnerStability'),
});
// Read-side types that take an external load (`holdCeilings`: an anchor that takes one keeps one, so a beginner's
// anchor keeps its linear loading, D-091).
const LOADED_TYPES = new Set(['weight_reps', 'bodyweight_weighted']);
// The selection-key components a ceiling swap may not make worse: safety (injury stress), the user's dislike, the
// anchor's purpose (3b) and, for a beginner or cautious lifter, the simple and stable fit (§6 Experience).
const KEPT_KEYS = Object.freeze([KEY_AT.injury, KEY_AT.disliked, KEY_AT.trainsMajor, KEY_AT.beginnerSkill, KEY_AT.beginnerStability]);

/**
 * The split of generator.md 2.3: the rules file's `split.table` for the plan type, the schedule's reliability and
 * the training days, or the user's custom sessions. `DAYS_CAPPED` (info) when the table holds fewer sessions than
 * days; `SPLIT_DOES_NOT_FIT` (decision) when an upper/lower or push/pull/legs plan falls back to full-body sessions
 * (the nearest fit is the split returned). Sessions are keyed A, B, C ... and titled "<key> - <kind label>".
 * @param {object} G the generator context (generate.mjs)
 * @returns {{planType: string, kinds: string[], fullBody: boolean, sessions: object[], findings: object[]}}
 * @throws {import('../util/errors.mjs').EngineError} CUSTOM_SESSIONS_EXCEED_DAYS; INPUT_INVALID for an unknown kind,
 *   muscle or plan type
 */
export function chooseSplit(G) {
  const R = G.R;
  const profile = G.profile;
  const planType = profile.planType;
  const days = profile.schedule.days;
  const kindsRule = R.get('split.kinds');
  const findings = [];
  let specs;
  if (planType === 'custom') {
    const custom = listOf(profile.customSessions);
    if (custom.length === 0) fail('INPUT_INVALID', 'A custom plan needs its list of sessions (customSessions).', { field: 'customSessions' });
    if (custom.length > days) {
      fail('CUSTOM_SESSIONS_EXCEED_DAYS', `The custom layout has ${custom.length} sessions but the schedule has ${days} training days; sessions never outnumber the days.`, { sessions: custom.length, days });
    }
    specs = custom.map((s, i) => {
      if (isObject(s) && typeof s.kind === 'string') {
        if (!Object.hasOwn(kindsRule, s.kind)) fail('INPUT_INVALID', `Custom session ${i + 1} has the kind ${JSON.stringify(s.kind)}, which is not a session kind.`, { field: 'customSessions', index: i });
        return { kind: s.kind, muscles: null };
      }
      const muscles = listOf(s?.muscles);
      if (muscles.length === 0) fail('INPUT_INVALID', `Custom session ${i + 1} names neither a kind nor any muscles.`, { field: 'customSessions', index: i });
      for (const m of muscles) {
        if (!G.ix.muscles.has(m)) fail('INPUT_INVALID', `Custom session ${i + 1} names the muscle ${JSON.stringify(m)}, which is not a muscle of the taxonomy.`, { field: 'customSessions', index: i, muscle: m });
      }
      return { kind: 'CUSTOM', muscles: [...new Set(muscles)] };
    });
  } else {
    const table = R.get('split.table');
    const byType = table[planType];
    if (!isObject(byType)) fail('INPUT_INVALID', `The plan type ${JSON.stringify(planType)} has no row in the rules file's split table.`, { field: 'planType' });
    const row = byType[profile.schedule.reliable === false ? 'unreliable' : 'reliable'] ?? byType.reliable;
    const kinds = listOf(row?.[String(days)]);
    if (kinds.length === 0) fail('INPUT_INVALID', `The split table has no sessions for ${planType} on ${days} days.`, { field: 'schedule.days' });
    specs = kinds.map((kind) => ({ kind, muscles: null }));
    if (kinds.length < days) {
      findings.push(finding('DAYS_CAPPED', 'info', {}, { days, sessions: kinds.length }));
    }
    if (SPLIT_TYPES.has(planType) && kinds.every((k) => k === 'FB')) {
      findings.push(finding('SPLIT_DOES_NOT_FIT', 'decision', {}, { planType, days, nearest: [...kinds] }));
    }
  }
  const sessions = specs.map((spec, index) => {
    const key = SESSION_KEYS[index];
    const rule = spec.kind === 'CUSTOM' ? null : kindsRule[spec.kind];
    const allowed = spec.kind === 'CUSTOM' ? new Set(spec.muscles) : rule.muscles === 'all' ? null : new Set(listOf(rule.muscles));
    const anchors = spec.kind === 'CUSTOM' ? [] : ANCHOR_ORDER.filter((a) => listOf(rule.anchors).includes(a));
    return { key, index, kind: spec.kind, title: `${key} - ${KIND_LABELS[spec.kind] ?? spec.kind}`, allowed, anchors };
  });
  const kinds = sessions.map((s) => s.kind);
  return { planType, kinds, fullBody: kinds.length > 0 && kinds.every((k) => k === 'FB'), sessions, findings };
}

/**
 * The exact rotation solver of generator.md 2.4 step 7: for K = the largest current session count, K + 1, ..., a
 * depth-first search gives each demand its number of distinct allowed sessions, trying the combinations of each
 * demand sorted by (largest session count after, sum of squared counts after, the session index list) and pruning any
 * session above K. The first complete assignment is the result and its K the smallest count. Demands are taken in the
 * order given; a demand asking for more sessions than it allows gets every allowed one.
 * @param {{muscle: string, slots: number, allowed: string[]}[]} demands
 * @param {Record<string, number>} loads the current exercise count of every session, by session key
 * @returns {{K: number, assignment: string[][]}} the sessions of each demand, in key order
 */
export function solveRotation(demands, loads) {
  const keys = Object.keys(loads).sort(byCodeUnits);
  const index = new Map(keys.map((k, i) => [k, i]));
  const base = keys.map((k) => loads[k]);
  const ds = listOf(demands).map((d) => {
    const allowed = [...new Set(listOf(d.allowed))].filter((k) => index.has(k)).map((k) => index.get(k)).sort((a, b) => a - b);
    return { allowed, slots: Math.max(0, Math.min(Number.isInteger(d.slots) ? d.slots : 0, allowed.length)) };
  });
  const start = base.length > 0 ? Math.max(...base) : 0;
  const total = ds.reduce((t, d) => t + d.slots, 0);
  for (let K = start; K <= start + total; K += 1) {
    const found = search(ds, 0, base, K);
    if (found !== null) return { K, assignment: found.map((combo) => combo.map((i) => keys[i])) };
  }
  return { K: start + total, assignment: ds.map(() => []) };
}

function search(ds, i, loads, K) {
  if (i === ds.length) return [];
  const d = ds[i];
  const options = [];
  for (const combo of combinations(d.allowed, d.slots)) {
    const after = loads.slice();
    let ok = true;
    for (const s of combo) {
      after[s] += 1;
      if (after[s] > K) ok = false;
    }
    if (!ok) continue;
    options.push({ combo, after, max: Math.max(...after), sq: after.reduce((t, v) => t + v * v, 0) });
  }
  options.sort((a, b) => a.max - b.max || a.sq - b.sq || compareLists(a.combo, b.combo));
  for (const o of options) {
    const rest = search(ds, i + 1, o.after, K);
    if (rest !== null) return [o.combo, ...rest];
  }
  return null;
}

function combinations(list, k) {
  const out = [];
  const pick = (start, acc) => {
    if (acc.length === k) {
      out.push(acc.slice());
      return;
    }
    for (let i = start; i < list.length; i += 1) {
      acc.push(list[i]);
      pick(i + 1, acc);
      acc.pop();
    }
  };
  pick(0, []);
  return out;
}

function compareLists(a, b) {
  for (let i = 0; i < Math.min(a.length, b.length); i += 1) if (a[i] !== b[i]) return a[i] - b[i];
  return a.length - b.length;
}

/**
 * The structure G3 of generator.md 2.4 for one choice of push and pull alternation: anchors per session kind with
 * their accepted pattern groups, the performance-focus locks (heavy, volume, then variant exposures) and the strength
 * main-lift locks, must-includes and pins, anchor selection in priority-major order, then the rotation slots of the
 * coverage, frequency and neglected-area demands placed by `solveRotation`. Every slot is prescribed (G5) at its
 * initial sets.
 *
 * Structural ceilings (BRIEF §6 Volume, "beginners start lower, at about 6 to 10"; R-06-009): when the structure at its
 * initial sets already takes a banded muscle above its ceiling (four full-body sessions each holding a hip-dominant and
 * a knee-dominant lift give a beginner's glutes 13 sets of a ceiling of 10), it is built a second time with the
 * anchors that hold the muscle above its ceiling given to entries that train it less (`holdCeilings`), and that
 * structure is kept when it holds no more exercises in its largest session and passes the ceilings by fewer half-sets.
 * Its `key`, by which generate.mjs picks the alternation, is `[smallest count, half-sets above ceilings, total count]`.
 * @param {object} G the generator context
 * @param {object} pool `analysePool` result
 * @param {object} split `chooseSplit` result
 * @param {{push: boolean, pull: boolean}} alternation
 * @param {{exposures?: number}} [opts] `exposures`: at most this many anchors take a performance focus's locks
 *   (`lockPerformance`; allocate.mjs limits the focus's practice with it, R-06-047)
 * @returns {{sessions: object[], findings: object[], counts: number[], kStruct: number, excess: number, key: number[],
 *   alternation: {push: boolean, pull: boolean}, exposures: number, uid: number}}
 * @throws {import('../util/errors.mjs').EngineError} INPUT_INVALID for a pin naming an unknown session or an entry
 *   outside the pool (refused with its safety reason)
 */
export function buildStructure(G, pool, split, alternation, opts = {}) {
  const plain = structureOf(G, pool, split, alternation, opts, false);
  if (plain.excess === 0) return plain;
  const held = structureOf(G, pool, split, alternation, opts, true);
  return held.kStruct <= plain.kStruct && held.excess < plain.excess ? held : plain;
}

function structureOf(G, pool, split, alternation, opts, ceilings) {
  const state = { uid: 0 };
  const findings = [];
  const usage = new Map();
  const kindIndex = new Map();
  const sessions = split.sessions.map((s) => {
    const n = kindIndex.get(s.kind) ?? 0;
    kindIndex.set(s.kind, n + 1);
    return { key: s.key, index: s.index, kind: s.kind, title: s.title, allowed: s.allowed, kindIndex: n, slots: [] };
  });
  const anchorSpecs = [];
  for (const session of sessions) {
    for (const anchor of split.sessions[session.index].anchors) {
      const spec = { session, anchor, groups: acceptedGroups(G, anchor, session.kindIndex, alternation), lock: null, pinned: null, uid: state.uid++ };
      anchorSpecs.push(spec);
    }
  }

  const exposures = lockPerformance(G, pool, anchorSpecs, sessions, findings, opts.exposures ?? null);
  const shortMains = lockStrength(G, pool, anchorSpecs);

  for (const entryId of [...new Set(listOf(G.profile.preferences?.mustInclude))].sort(byCodeUnits)) {
    const entry = pool.byId.get(entryId);
    if (entry === undefined) {
      const r = G.removedById.get(entryId);
      const alternatives = mustIncludeAlternatives(G, pool, G.db.entries.get(entryId));
      findings.push(finding('MUST_INCLUDE_UNAVAILABLE', 'decision', { entryId }, { reason: r ?? 'not_in_database', alternatives }));
      continue;
    }
    // A strength lock ranks its candidates safety first (R-06-102), so it may hold a better-tolerated entry than its
    // lift: a must-include that is the lock's own lift pins the locked anchor, since the user asked for that exercise
    // and the pool admits it. Any other lock on the entry places it by the key (lock first).
    const locked = anchorSpecs.find((a) => a.lock !== null && a.lock.kind !== 'perfVariant' && a.lock.entryId === entry.id);
    if (locked !== undefined) {
      if (SAFETY_FIRST_LOCKS.has(locked.lock.kind) && locked.pinned === null) locked.pinned = entry;
      continue;
    }
    if (!placePinned(G, entry, anchorSpecs, sessions, null, state)) {
      findings.push(finding('MUST_INCLUDE_NO_SLOT', 'decision', { entryId }, {}));
    }
  }
  const pins = listOf(G.profile.overrides?.pin).slice().sort((a, b) => byCodeUnits(a?.session, b?.session) || byCodeUnits(a?.entryId, b?.entryId));
  for (const pin of pins) {
    const session = sessions.find((s) => s.key === pin?.session);
    if (session === undefined) fail('INPUT_INVALID', `The pin of ${pin?.entryId} names the session ${JSON.stringify(pin?.session)}, which the plan does not have.`, { pin });
    const entry = pool.byId.get(pin.entryId);
    if (entry === undefined) {
      const reason = G.removedById.get(pin.entryId) ?? 'not_in_database';
      fail('INPUT_INVALID', `The pin of ${pin.entryId} in session ${pin.session} is refused: the candidate pool removed it (${reason}), and nothing may re-admit it.`, { entryId: pin.entryId, session: pin.session, reason });
    }
    if (inSession(session, entry.id) || anchorSpecs.some((a) => a.session === session && a.pinned?.id === entry.id)) continue;
    if (!placePinned(G, entry, anchorSpecs, [session], session, state)) {
      fail('INPUT_INVALID', `The pin of ${entry.id} in session ${pin.session} is refused: that session does not train its primary muscles.`, { entryId: entry.id, session: pin.session });
    }
  }

  for (const anchor of ANCHOR_ORDER) {
    for (const spec of anchorSpecs.filter((a) => a.anchor === anchor)) fillAnchor(G, pool, spec, usage, split, findings);
  }
  placeMainExtras(G, pool, sessions, shortMains, usage, state, findings);
  for (const session of sessions) session.slots.sort((a, b) => a.uid - b.uid);
  if (ceilings) holdCeilings(G, pool, sessions, anchorSpecs, usage);

  const demands = rotationDemands(G, pool, sessions, split, findings);
  const loads = Object.fromEntries(sessions.map((s) => [s.key, s.slots.length]));
  const solved = solveRotation(demands, loads);
  demands.forEach((d, i) => {
    for (const key of solved.assignment[i]) {
      const session = sessions.find((s) => s.key === key);
      const choice = chooseMuscle(G, pool, session, d.muscle, usage);
      if (choice === null) continue;
      addSlot(G, session, choice, { type: 'rotation', muscle: d.muscle, reason: d.reason }, usage, state);
    }
  });

  const counts = sessions.map((s) => s.slots.length);
  const kStruct = counts.length > 0 ? Math.max(...counts) : 0;
  const total = counts.reduce((t, c) => t + c, 0);
  const excess = ceilingExcess(G, sessions);
  placePerfVariant(G, pool, sessions, kStruct, usage, state);
  placeLoved(G, pool, sessions, kStruct, usage, state);
  return { sessions, findings, counts, kStruct, excess, key: [kStruct, excess, total], alternation: { ...alternation }, exposures, uid: state.uid, usage };
}

// The half-sets by which the structure's slots at their initial sets take the banded muscles above their ceilings.
function ceilingExcess(G, sessions) {
  let n = 0;
  for (const m of G.checked) {
    const ceiling = G.bands.get(m)?.ceiling ?? null;
    if (ceiling === null) continue;
    let half = 0;
    for (const s of sessions) half += sessionHalf(s, m);
    n += Math.max(0, half - ceiling);
  }
  return n;
}

/**
 * Structural ceilings (`buildStructure`; BRIEF §6 Volume, §1's order; R-06-009). For each banded muscle the anchors at
 * their initial sets take above its ceiling (priority order), while it stays above: an anchor that trains it is given
 * to another candidate of the slot's group that trains it less (a leg press, glutes secondary, for a belt squat, glutes
 * primary), one swap at a time. Only an anchor the selection key chose may change (no lock, pin, must-include, loved
 * entry, set override or harder variation for a start held at the maximum), and only for a candidate that is no worse
 * on safety and the user's preferences (injury stress, dislike), keeps the anchor's purpose (`trainsMajorRank`, Stage 6
 * FR-01: a hip-dominant lift still trains hamstrings or glutes as a primary muscle), is no less simple or stable for a
 * beginner or cautious lifter (§6 Experience), takes an external load where the anchor's entry does (a beginner's
 * anchor keeps its linear loading, D-091: a bodyweight lateral lunge never replaces a dumbbell split squat), takes no
 * other banded muscle above its ceiling or further above it, and is no start held at the heaviest load. The swap
 * is chosen by the candidate's selection key in its slot (with the slot's own use left out of the variety count), then
 * session order; it reads `because` `ceiling`. Where no such swap is left the muscle stays above its ceiling, and the
 * plan says so (`VOLUME_ABOVE_CEILING`, cause `structure`): four full-body sessions each need a hip-dominant lift, and
 * every hinge a beginner may do trains the glutes as a primary muscle.
 */
function holdCeilings(G, pool, sessions, anchorSpecs, usage) {
  const halfOf = (m) => sessions.reduce((n, s) => n + sessionHalf(s, m), 0);
  const ceilingOf = (m) => G.bands.get(m)?.ceiling ?? null;
  const banded = G.checked.filter((m) => ceilingOf(m) !== null);
  for (const m of banded) {
    while (halfOf(m) > ceilingOf(m)) {
      let best = null;
      for (const spec of anchorSpecs) {
        const session = spec.session;
        const x = session.slots.find((y) => y.uid === spec.uid && y.type === 'anchor');
        if (x === undefined || x.lock !== null || x.pinned || x.fixed || G.loved.has(x.entry.id) || x.because === 'reach' || G.reach?.has(x.entry.id)) continue;
        const w = weightOf(x.entry, m);
        if (w === 0) continue;
        const group = spec.groups.find((g) => groupHolds(g, x.entry.movementPattern, G.ix));
        if (group === undefined) continue;
        const own = usage.get(spec.anchor)?.get(x.entry.id);
        own?.delete(session.index);
        const keyCtx = G.keyContext(usage);
        const slotSpec = { family: spec.anchor, groups: spec.groups, lock: null, strengthTier: false, sessionIndex: session.index, anchor: true };
        const was = rankCandidates([x.entry], slotSpec, keyCtx)[0].key;
        const candidates = pool.pool.filter((e) => e.id !== x.entry.id && hardSetsOf(e) && allows(session, e) && !inSession(session, e.id) && groupHolds(group, e.movementPattern, G.ix));
        for (const { entry: e, key } of rankCandidates(candidates, slotSpec, keyCtx)) {
          if (weightOf(e, m) >= w || G.reach?.has(e.id)) continue;
          if (KEPT_KEYS.some((at) => key[at] > was[at])) continue;
          if (LOADED_TYPES.has(normType(x.entry.hevy?.type, G.ix)) && !LOADED_TYPES.has(normType(e.hevy?.type, G.ix))) continue;
          const rx = prescribeSlot(G, e, { lock: null, anchor: spec.anchor });
          const sets = setsOverride(G, session, e) ?? rx.initialSets;
          const raises = banded.some((p) => {
            const delta = sets * weightOf(e, p) - x.sets * weightOf(x.entry, p);
            return delta > 0 && halfOf(p) + delta > ceilingOf(p);
          });
          if (raises) continue;
          const option = { spec, x, e, rx, order: [...key, session.index] };
          if (best === null || compareKeys(option.order, best.order) < 0) best = option;
          break;
        }
        own?.add(session.index);
      }
      if (best === null) break;
      const { spec, x, e, rx } = best;
      const session = spec.session;
      const ranked = rankCandidates(pool.pool.filter((c) => c.id !== e.id && hardSetsOf(c) && allows(session, c) && !inSession(session, c.id) && spec.groups.some((g) => groupHolds(g, c.movementPattern, G.ix))).concat([x.entry]), { family: spec.anchor, groups: spec.groups, lock: null, strengthTier: false, sessionIndex: session.index, anchor: true }, G.keyContext(usage));
      const alternatives = [x.entry.id, ...ranked.map((r) => r.entry.id).filter((id) => id !== x.entry.id)].slice(0, 3);
      const slot = makeSlot(G, session, e, rx, { type: 'anchor', anchor: spec.anchor, muscle: null, reason: 'anchor', pinned: false, lock: null }, alternatives, 'ceiling', spec.uid);
      session.slots[session.slots.indexOf(x)] = slot;
      usage.get(spec.anchor)?.get(x.entry.id)?.delete(session.index);
      noteUsage(usage, spec.anchor, e.id, session.index);
    }
  }
}

function setsOverride(G, session, entry) {
  const o = listOf(G.profile.overrides?.setsDelta).find((d) => d?.session === session.key && d?.entryId === entry.id && Number.isInteger(d?.sets));
  return o ? Math.min(Math.max(o.sets, 1), G.setsMax) : null;
}

/**
 * The close variant of a performance focus (BRIEF §6 Focus: "more frequent practice of that lift and its close
 * variations plus targeted assistance"; R-06-051). The third anchor of the lift's pattern is a variant exposure
 * (`perfVariant`, `lockPerformance`), so a split with two such anchors or fewer would hold the lift alone; then one
 * focus slot (reason `focus`) locked `perfVariant` takes a variant: a pool entry of the lift's family other than the lift,
 * of its pattern, eligible in the session and not in it, ranked by the selection key for a `perfVariant` slot (the family
 * first, then safety and the rest of the key). Its session is one that allows the lift and has room, the heavy
 * exposure's first (the variant as assistance after the heavy work), then the fewest exercises, then session order;
 * room is as for a loved slot (`placeLoved`), so it never raises the smallest count or an agreed count. Fit-the-minimum
 * may drop it at the cap with the focus room's rank (allocate.mjs `DROP_RANK`).
 * @param {object} G
 * @param {object} pool
 * @param {object[]} sessions
 * @param {number} kStruct the smallest count
 * @param {Map} usage
 * @param {{uid: number}} state
 */
function placePerfVariant(G, pool, sessions, kStruct, usage, state) {
  const L = G.perf?.entry ?? null;
  const family = L?.liftFamily ?? null;
  if (L === null || family === null || !pool.byId.has(L.id)) return;
  if (sessions.some((s) => s.slots.some((x) => x.lock?.kind === 'perfVariant' || (x.entry.liftFamily === family && x.entry.id !== L.id)))) return;
  const limit = Number.isInteger(G.agreedCount) ? G.agreedCount : Math.max(G.R.get('generator.countAutoMax')[G.bandLevel], kStruct);
  const lock = { kind: 'perfVariant', entryId: L.id, family };
  const candidatesIn = (s) => pool.pool.filter((e) => e.id !== L.id && e.liftFamily === family && e.movementPattern === L.movementPattern && hardSetsOf(e) && allows(s, e) && !inSession(s, e.id));
  const heavyFirst = (s) => (s.slots.some((x) => x.lock?.kind === 'perfHeavy') ? 0 : 1);
  const order = sessions
    .filter((s) => allows(s, L) && s.slots.length < limit && candidatesIn(s).length > 0)
    .sort((a, b) => heavyFirst(a) - heavyFirst(b) || a.slots.length - b.slots.length || a.index - b.index);
  if (order.length === 0) return;
  const session = order[0];
  const slotSpec = { family: 'variant', groups: [[L.movementPattern]], lock, strengthTier: false, sessionIndex: session.index };
  const ranked = rankCandidates(candidatesIn(session), slotSpec, G.keyContext(usage));
  const chosen = ranked[0];
  const rx = prescribeSlot(G, chosen.entry, { lock });
  session.slots.push(makeSlot(G, session, chosen.entry, rx, { type: 'focus', anchor: null, muscle: null, reason: 'focus', pinned: false, lock }, ranked.slice(1, 4).map((r) => r.entry.id), becauseOf(chosen.key, ranked[1]?.key ?? null), state.uid++));
  noteUsage(usage, 'variant', chosen.entry.id, session.index);
}

/**
 * Rotation slots for loved exercises (Stage 6 P4-05; BRIEF §1 rank 3, §7 question 10): a loved pool entry that the
 * structure does not hold and whose credited primary muscles include a banded muscle no exercise of the plan trains
 * directly takes a rotation slot for that muscle (reason `loved`), in the session with room that holds the fewest
 * exercises (then the earliest), when the selection key picks it for the slot (a safer candidate there means no slot:
 * safety outranks the preference). Room means fewer exercises than the agreed count, else than the larger of
 * `generator.countAutoMax` and the smallest count, so a loved slot never raises the smallest count (it is placed after
 * `kStruct` is read) or an agreed count. Loved entries go in id order, each muscle by priority; the slot is dropped at
 * the cap after the fill's own exercises and before every slot §6's rules ask for (allocate.mjs `DROP_RANK`), and the
 * time estimate decides whether it stays. So a loved curl competes for a rotating slot where the arms get no direct
 * work, which the coverage, frequency and neglected-area demands never give it.
 * @param {object} G
 * @param {object} pool
 * @param {object[]} sessions
 * @param {number} kStruct the smallest count, without loved slots
 * @param {Map} usage
 * @param {{uid: number}} state
 */
function placeLoved(G, pool, sessions, kStruct, usage, state) {
  if (!(G.loved instanceof Set) || G.loved.size === 0) return;
  const limit = Number.isInteger(G.agreedCount) ? G.agreedCount : Math.max(G.R.get('generator.countAutoMax')[G.bandLevel], kStruct);
  for (const id of [...G.loved].sort(byCodeUnits)) {
    const entry = pool.byId.get(id);
    if (entry === undefined || !hardSetsOf(entry) || sessions.some((s) => inSession(s, id))) continue;
    const muscles = G.checked.filter((m) => creditedPrimaries(entry).includes(m) && !sessions.some((s) => s.slots.some((x) => creditedPrimaries(x.entry).includes(m))));
    for (const m of muscles) {
      const room = sessions
        .filter((s) => s.slots.length < limit && muscleCandidates(G, pool, s, m).some((e) => e.id === id))
        .sort((a, b) => a.slots.length - b.slots.length || a.index - b.index);
      const choice = room.length > 0 ? chooseMuscle(G, pool, room[0], m, usage) : null;
      if (choice === null || choice.entry.id !== id) continue;
      addSlot(G, room[0], choice, { type: 'rotation', muscle: m, reason: 'loved' }, usage, state);
      break;
    }
  }
}

/**
 * Accepted pattern groups of an anchor (rules `fullBody.anchorAccepts`): push and pull alternate horizontal and
 * vertical by the session's index among sessions of its kind (the first horizontal) when alternating; a performance
 * focus fixes them to its lift's pattern.
 * @param {object} G
 * @param {string} anchor
 * @param {number} kindIndex
 * @param {{push: boolean, pull: boolean}} alternation
 * @returns {string[][]}
 */
export function acceptedGroups(G, anchor, kindIndex, alternation) {
  const accepts = G.R.get('fullBody.anchorAccepts')[anchor];
  if (Array.isArray(accepts)) return accepts.map((g) => (Array.isArray(g) ? [...g] : [g]));
  const pair = PAIRED_PATTERNS[anchor];
  if (!pair) return [];
  const perf = G.perf?.pattern;
  if (perf && pair.includes(perf)) return [[perf], pair.filter((p) => p !== perf)];
  const flip = alternation[anchor] === true && kindIndex % 2 === 1;
  return flip ? [[pair[1]], [pair[0]]] : [[pair[0]], [pair[1]]];
}

/**
 * Performance-focus locks (generator.md 2.4 step 3): every anchor that accepts the lift's pattern in any of its groups
 * and allows the lift, in session order, becomes the heavy, the volume, then a variant exposure, with that group moved
 * first so the lock is honoured (a hip thrust is a bridge, the hip anchor's second group). `FOCUS_LIMITED` when the
 * focus cannot give the practice §6 asks of it: fewer exposures than `focus.performanceExposuresPerWeek`, or, for a
 * strength goal whose main-lift rule already trains the lift's family in as many sessions as the split lets the lift
 * into (`baseline`, `strength.mainLiftsPerWeek` capped by the sessions that allow the lift), no exposure beyond that
 * baseline, so the focus would only add sets (BRIEF §6 Focus: "more frequent practice ... not only more sets"; R-06-050).
 * A trade-off, or a decision when the split holds no anchor for the lift at all, since the stated focus would then be
 * dropped (BRIEF §6 Focus, §1 stated preferences). `limit` (allocate.mjs, R-06-047): at most that many anchors take the
 * locks, the first in session order, so the focus's practice costs less time where the full practice would take a
 * floor the plan without the focus meets; the anchors left over are filled by the selection key, and the finding says
 * how many exposures the split allowed (`wanted`, at least its count above) and how many the plan holds.
 * @returns {number} the exposures locked
 */
function lockPerformance(G, pool, anchorSpecs, sessions, findings, limit = null) {
  if (!G.perf) return 0;
  const L = G.perf.entry;
  if (!pool.byId.has(L.id)) return 0;
  const holds = (g) => groupHolds(g, L.movementPattern, G.ix);
  const eligible = anchorSpecs.filter((a) => allows(a.session, L) && a.groups.some(holds)).sort((a, b) => a.session.index - b.session.index);
  const locked = limit === null ? eligible : eligible.slice(0, Math.max(1, limit));
  locked.forEach((a, i) => {
    const at = a.groups.findIndex(holds);
    a.groups = [a.groups[at], ...a.groups.filter((_, j) => j !== at)];
    a.lock = { kind: i === 0 ? 'perfHeavy' : i === 1 ? 'perfVolume' : 'perfVariant', entryId: L.id, family: L.liftFamily ?? null };
  });
  const needed = G.R.get('focus.performanceExposuresPerWeek');
  const perWeek = G.strengthGoal ? G.R.get('strength.mainLiftsPerWeek') : {};
  const family = L.liftFamily ?? null;
  const baseline = family !== null && Object.hasOwn(perWeek, family) && mainLiftOf(G, pool, family) !== null ? Math.min(perWeek[family], sessions.filter((s) => allows(s, L)).length) : 0;
  if (locked.length < needed || locked.length <= baseline || locked.length < eligible.length) {
    const params = { exposures: locked.length, wanted: Math.max(needed, baseline + 1, eligible.length > locked.length ? eligible.length : 0) };
    if (baseline > 0) params.baseline = baseline;
    findings.push(finding('FOCUS_LIMITED', locked.length === 0 ? 'decision' : 'tradeoff', { entryId: L.id }, params));
  }
  return locked.length;
}

/**
 * The main lift of a strength family (generator.md 2.4 step 3, R-06-102): among the pool's database-main entries of
 * the family, the one a reported injury loads least (key 2, then 2b of the selection key), then the best strength
 * tier, then the id; null when the pool holds none.
 * @param {object} G
 * @param {object} pool
 * @param {string} family
 * @returns {object | null}
 */
export function mainLiftOf(G, pool, family) {
  const rank = (e) => [injuryRank(e, pool.injuries, G.R), injuryAdjustability(e, pool.injuries), TIER[e.tiers?.strength?.tier] ?? 9, e.id];
  const mains = pool.pool.filter((e) => e.liftFamily === family && e.role === 'main' && hardSetsOf(e)).sort((a, b) => compareKeys(rank(a), rank(b)));
  return mains[0] ?? null;
}

/**
 * Strength main-lift locks (generator.md 2.4 step 3; R-06-071, R-06-102): for each family of `strength.mainLiftsPerWeek`
 * (squat, deadlift, bench, overhead press, then any other by id), its main lift (`mainLiftOf`) locks that many unlocked
 * anchors whose accepted groups hold its pattern, one per session: anchors whose first group holds it first (so push and
 * pull alternation is kept where it can be), then the session with the fewest heavy lifts already locked, then session
 * order; the holding group moves first so the lock is honoured. A session that holds a performance-focus lock of the
 * family counts as one of its sessions. The families the anchors leave short are returned for `placeMainExtras`.
 * @returns {{family: string, L: object, need: number}[]}
 */
function lockStrength(G, pool, anchorSpecs) {
  if (!G.strengthGoal) return [];
  const perWeek = G.R.get('strength.mainLiftsPerWeek');
  const families = [...MAIN_LIFT_ORDER.filter((f) => Object.hasOwn(perWeek, f)), ...Object.keys(perWeek).filter((f) => !MAIN_LIFT_ORDER.includes(f)).sort(byCodeUnits)];
  const heavy = (s) => anchorSpecs.filter((a) => a.session === s && a.lock !== null && LOCK_FIXED.has(a.lock.kind)).length;
  const short = [];
  for (const family of families) {
    const L = mainLiftOf(G, pool, family);
    if (L === null) continue;
    const holds = (g) => groupHolds(g, L.movementPattern, G.ix);
    const held = new Set(anchorSpecs.filter((a) => a.lock !== null && a.lock.family === family).map((a) => a.session));
    while (held.size < perWeek[family]) {
      const free = anchorSpecs.filter((a) => a.lock === null && a.pinned === null && !held.has(a.session) && a.groups.some(holds) && allows(a.session, L));
      if (free.length === 0) break;
      free.sort((a, b) => (holds(a.groups[0]) ? 0 : 1) - (holds(b.groups[0]) ? 0 : 1) || heavy(a.session) - heavy(b.session) || a.session.index - b.session.index);
      const spec = free[0];
      const at = spec.groups.findIndex(holds);
      spec.groups = [spec.groups[at], ...spec.groups.filter((_, j) => j !== at)];
      spec.lock = { kind: 'strengthMain', entryId: L.id, family };
      held.add(spec.session);
    }
    if (held.size < perWeek[family]) short.push({ family, L, need: perWeek[family] - held.size });
  }
  return short;
}

/**
 * Extra main-lift slots (R-06-071): a family whose main lift the anchors could not lock in `strength.mainLiftsPerWeek`
 * sessions (an upper/lower week has two push anchors for the bench's two sessions and the overhead press's one) takes a
 * rotation slot (reason `strength`) locked to it in each further session that allows the lift and holds no slot of the
 * family, the session with the fewest heavy lifts first, then session order; its exercise is chosen as in a locked
 * anchor (candidates of the lift's pattern, injury stress first, `rankCandidates`). Extras are structural (they count in
 * the smallest count) and fit-the-minimum may drop one at the cap after the focus room and before the slots of §6's
 * whole-body rules (allocate.mjs `DROP_RANK`), since the time cap is a hard constraint (BRIEF §1). A family still short
 * because too few sessions allow its lift (one push day) is the trade-off `MAIN_LIFT_LIMITED` `{entryId}`
 * `{sessions, wanted}`.
 */
function placeMainExtras(G, pool, sessions, shortMains, usage, state, findings) {
  const heavy = (s) => s.slots.filter((x) => x.lock !== null && LOCK_FIXED.has(x.lock.kind)).length;
  for (const { family, L, need } of shortMains) {
    const wanted = G.R.get('strength.mainLiftsPerWeek')[family];
    let left = need;
    const lock = { kind: 'strengthMain', entryId: L.id, family };
    const slotSpec = (session) => ({ family: `strength:${family}`, groups: [[L.movementPattern]], lock, strengthTier: true, sessionIndex: session.index, anchor: true });
    const candidatesIn = (session) => pool.pool.filter((e) => hardSetsOf(e) && e.movementPattern === L.movementPattern && allows(session, e) && !inSession(session, e.id));
    while (left > 0) {
      const open = sessions
        .filter((s) => allows(s, L) && !s.slots.some((x) => x.lock?.family === family) && candidatesIn(s).length > 0)
        .sort((a, b) => heavy(a) - heavy(b) || a.index - b.index);
      if (open.length === 0) break;
      const session = open[0];
      const ranked = rankCandidates(candidatesIn(session), slotSpec(session), G.keyContext(usage));
      const chosen = ranked[0];
      const runner = ranked[1] ?? null;
      const rx = prescribeSlot(G, chosen.entry, { lock });
      const slot = makeSlot(G, session, chosen.entry, rx, { type: 'rotation', anchor: null, muscle: null, reason: 'strength', pinned: false, lock }, ranked.slice(1, 4).map((r) => r.entry.id), becauseOf(chosen.key, runner ? runner.key : null, slotSpec(session)), state.uid++);
      session.slots.push(slot);
      noteUsage(usage, `strength:${family}`, chosen.entry.id, session.index);
      left -= 1;
    }
    if (left > 0) findings.push(finding('MAIN_LIFT_LIMITED', 'tradeoff', { entryId: L.id }, { sessions: wanted - left, wanted }));
  }
}

/**
 * The alternatives of a must-include the pool removed (generator.md 2.4 step 4, R-07-063): its own database swaps that
 * are in the pool, in the database's order (§5's swaps), then, while fewer than three, the pool's other entries that
 * share a primary muscle with it: the same movement first, then those for its first primary muscle (its target), then
 * the rest, each tier ranked by the selection key (injury stress first, then the user's preferences), so the user is
 * always offered safe alternatives when the reason (an injury tag, the equipment) rules out every swap the entry lists.
 * Up to three ids; none for an id the database lacks.
 * @param {object} G
 * @param {object} pool
 * @param {object | undefined} entry the must-include's database entry
 * @returns {string[]}
 */
export function mustIncludeAlternatives(G, pool, entry) {
  if (!isObject(entry)) return [];
  const out = listOf(entry.swaps).map((s) => s?.entryId).filter((id) => typeof id === 'string' && id !== entry.id && pool.byId.has(id));
  const unique = [...new Set(out)];
  if (unique.length >= 3) return unique.slice(0, 3);
  const primaries = listOf(entry.muscles?.primary);
  const own = new Set(primaries);
  const others = pool.pool.filter((e) => e.id !== entry.id && !unique.includes(e.id) && hardSetsOf(e) && listOf(e.muscles?.primary).some((m) => own.has(m)));
  const slot = { family: `mustInclude:${entry.id}`, groups: [[entry.movementPattern]], lock: null };
  // The closest first: the same movement, then an entry for the must-include's first primary muscle (its target), each
  // tier in the selection key's order (injury stress first).
  const tier = (e) => (e.movementPattern === entry.movementPattern ? 0 : listOf(e.muscles?.primary).includes(primaries[0]) ? 1 : 2);
  const ranked = rankCandidates(others, slot, G.keyContext(new Map())).sort((a, b) => tier(a.entry) - tier(b.entry));
  for (const r of ranked) {
    if (unique.length >= 3) break;
    unique.push(r.entry.id);
  }
  return unique;
}

// A must-include or a pin (generator.md 2.4 step 4, 2.14 route 1) takes a free anchor that accepts its pattern, else an
// extra pinned slot. The extra slot's reason tells them apart: `mustInclude` (never dropped) or `pinned` (an
// `overrides.pin`, which fit-the-minimum may drop as its last rung, allocate.mjs `fitMinimum`).
function placePinned(G, entry, anchorSpecs, sessions, only, state) {
  for (const session of sessions) {
    if (!allows(session, entry)) continue;
    if (inSession(session, entry.id)) return true;
    const anchor = anchorSpecs.find((a) => a.session === session && a.lock === null && a.pinned === null && a.groups.some((g) => groupHolds(g, entry.movementPattern, G.ix)));
    if (anchor) {
      anchor.pinned = entry;
      return true;
    }
  }
  const target = only ?? sessions.find((s) => allows(s, entry));
  if (!target || !allows(target, entry)) return false;
  const rx = prescribeSlot(G, entry, { lock: null });
  const reason = only === null ? 'mustInclude' : 'pinned';
  target.slots.push(makeSlot(G, target, entry, rx, { type: 'pinned', anchor: null, muscle: null, reason, pinned: true, lock: null }, [], 'pinned', state.uid++));
  return true;
}

function fillAnchor(G, pool, spec, usage, split, findings) {
  const session = spec.session;
  const family = spec.anchor;
  const slotSpec = { family, groups: spec.groups, lock: spec.lock, strengthTier: spec.lock !== null && LOCK_FIXED.has(spec.lock.kind), sessionIndex: session.index, anchor: true };
  const keyCtx = G.keyContext(usage);
  // generator.md 2.5: a control drill (`hardSets: false`) enters a plan only as a must-include, a pin or a swap.
  const all = pool.pool.filter((e) => hardSetsOf(e) && allows(session, e) && !inSession(session, e.id) && spec.groups.some((g) => groupHolds(g, e.movementPattern, G.ix)));
  const ranked = rankCandidates(all, slotSpec, keyCtx);
  let chosen;
  let because;
  if (spec.pinned) {
    chosen = spec.pinned;
    because = 'pinned';
  } else {
    const first = spec.groups.find((g) => all.some((e) => groupHolds(g, e.movementPattern, G.ix)));
    if (first === undefined) {
      const patterns = spec.groups.flat();
      const injury = patterns.length > 0 && patterns.every((p) => pool.restrictedPatterns.has(p) && !pool.pool.some((e) => e.movementPattern === p));
      const severity = injury || !split.fullBody ? 'tradeoff' : 'decision';
      findings.push(finding('PATTERN_WAIVED', severity, { session: session.key, anchor: spec.anchor }, { reason: injury ? 'injury' : 'no_exercise' }));
      return;
    }
    const inGroup = ranked.filter((r) => groupHolds(first, r.entry.movementPattern, G.ix));
    chosen = inGroup[0].entry;
    const runner = ranked.find((r) => r.entry.id !== chosen.id);
    // A runner-up ranked above the choice comes from a later group: the choice won by the slot's group order alone.
    because = ranked[0].entry.id !== chosen.id ? 'pattern' : becauseOf(inGroup[0].key, runner ? runner.key : null, slotSpec);
    if (spec.lock === null) {
      const harder = harderFor(G, chosen, all, spec.anchor);
      if (harder !== null) {
        chosen = harder;
        because = 'reach';
      }
    }
  }
  const alternatives = ranked.filter((r) => r.entry.id !== chosen.id).slice(0, 3).map((r) => r.entry.id);
  const rx = prescribeSlot(G, chosen, { lock: spec.lock, anchor: spec.anchor });
  const slot = makeSlot(G, session, chosen, rx, { type: 'anchor', anchor: spec.anchor, muscle: null, reason: 'anchor', pinned: spec.pinned !== null, lock: spec.lock }, alternatives, because, spec.uid);
  session.slots.push(slot);
  noteUsage(usage, family, chosen.id, session.index);
}

function rotationDemands(G, pool, sessions, split, findings) {
  const S = sessions.length;
  const theta = 2 * G.R.get('volume.trainedMin');
  const minSessions = G.R.get('frequency.minSessions');
  const demands = [];
  for (const m of G.checked) {
    const half = sessions.map((s) => sessionHalf(s, m));
    const T = sessions.filter((s, i) => half[i] >= theta);
    const D = sessions.filter((s) => s.slots.some((x) => creditedPrimaries(x.entry).includes(m)));
    const E = sessions.filter((s) => muscleCandidates(G, pool, s, m).length > 0);
    if (E.length === 0) {
      if (T.length === 0) findings.push(finding('MUSCLE_NOT_SCHEDULED', 'decision', { muscle: m }, {}));
      continue;
    }
    let need = split.fullBody ? (S === 1 ? 1 : S - 1) : 1;
    if (S >= 2) need = Math.max(need, Math.min(minSessions, E.length));
    need = Math.min(need, E.length);
    if (T.length < need) {
      const allowed = E.filter((s) => !T.includes(s)).map((s) => s.key);
      const slots = Math.min(need - T.length, allowed.length);
      if (slots > 0) demands.push({ muscle: m, slots, allowed, reason: split.fullBody ? 'coverage' : 'frequency' });
    } else if (G.neglectedMuscles.has(m) && D.length === 0) {
      demands.push({ muscle: m, slots: 1, allowed: E.map((s) => s.key), reason: 'neglected' });
    }
  }
  const rank = (d) => [G.focusMuscles.includes(d.muscle) ? 0 : 1, G.neglectedMuscles.has(d.muscle) ? 0 : 1, d.allowed.length, G.priorityIndex(d.muscle)];
  return demands.sort((a, b) => compareKeys(rank(a), rank(b)));
}

/**
 * Candidates for a muscle slot (generator.md 2.5): pool entries with the muscle among their primaries whose pattern
 * is in the muscle's preference list (`generator.musclePreference`; for a minor muscle a focus promotes, isolation
 * then the compound patterns that allow it as a primary), eligible in the session, not already in it, and within the
 * pattern caps (one isolation or trunk entry per primary muscle, two entries of one compound pattern). An entry whose
 * sets are not hard sets (`hardSets: false`, a control drill) credits no muscle and is never a candidate.
 * @param {object} G
 * @param {object} pool
 * @param {object} session
 * @param {string} m
 * @returns {object[]}
 */
export function muscleCandidates(G, pool, session, m) {
  const groups = G.preferenceFor(m);
  const caps = G.R.get('generator.patternCaps');
  return pool.pool.filter((e) => {
    if (!hardSetsOf(e) || !listOf(e.muscles?.primary).includes(m)) return false;
    if (!groups.some((g) => groupHolds(g, e.movementPattern, G.ix))) return false;
    if (!allows(session, e) || inSession(session, e.id)) return false;
    return withinCaps(G, session, e, caps);
  });
}

function withinCaps(G, session, e, caps) {
  const kind = G.ix.patterns.get(e.movementPattern)?.kind;
  if (kind === 'isolation' || kind === 'trunk') {
    for (const p of listOf(e.muscles?.primary)) {
      const n = session.slots.filter((x) => {
        const k = G.ix.patterns.get(x.entry.movementPattern)?.kind;
        return (k === 'isolation' || k === 'trunk') && creditedPrimaries(x.entry).includes(p);
      }).length;
      if (n >= caps.isolationPerPrimary) return false;
    }
    return true;
  }
  const same = session.slots.filter((x) => x.entry.movementPattern === e.movementPattern).length;
  return same < caps.perCompoundPattern;
}

/**
 * Chooses the entry of a muscle slot by the selection key, with up to three runners-up and the deciding component.
 * @param {object} G
 * @param {object} pool
 * @param {object} session
 * @param {string} m
 * @param {Map} usage
 * @param {(e: object) => boolean} [accept] an extra test the chosen entry must pass (the admission test)
 * @returns {{entry: object, alternatives: string[], because: string, ranked: object[]} | null}
 */
export function chooseMuscle(G, pool, session, m, usage, accept = null) {
  const candidates = muscleCandidates(G, pool, session, m);
  if (candidates.length === 0) return null;
  const slotSpec = { family: m, groups: G.preferenceFor(m), lock: null, strengthTier: false, sessionIndex: session.index };
  const ranked = rankCandidates(candidates, slotSpec, G.keyContext(usage));
  // D-075 step 2: a top candidate held at the heaviest load without a range to take gives way to its harder variation.
  const harder = harderFor(G, ranked[0].entry, candidates);
  if (harder !== null) {
    const at = ranked.findIndex((r) => r.entry.id === harder.id);
    ranked.unshift(...ranked.splice(at, 1));
  }
  const pickIndex = accept === null ? 0 : ranked.findIndex((r) => accept(r.entry));
  if (pickIndex < 0) return null;
  const chosen = ranked[pickIndex];
  const rest = ranked.filter((r) => r !== chosen);
  return {
    entry: chosen.entry,
    alternatives: rest.slice(0, 3).map((r) => r.entry.id),
    because: harder !== null && chosen.entry.id === harder.id ? 'reach' : becauseOf(chosen.key, rest.length > 0 ? rest[0].key : null),
    ranked,
  };
}

/**
 * D-075 step 2 (Stage 6 P4-01): the harder variation that takes the place of an entry whose start is held at the
 * heaviest load of a bounded grid when its method cannot take the reach range (no range within the cap meets the
 * effort target there, or the track is not `double`): the entry's first swap, in the database's order, listed with the
 * reason `harder`, that shares a credited primary muscle with it (the same stimulus), is among the slot's candidates
 * (in the pool, eligible in the session, not already in it, within the slot's patterns) and is not itself held without
 * a range. Null when the entry is not held, takes the range, or has no such swap: the exercise then stays, with the
 * trade-off disclosed (`START_HELD_AT_MAXIMUM`).
 * @param {object} G
 * @param {object} entry
 * @param {object[]} candidates the slot's candidates (an unlocked slot: the method is the entry's own in the slot,
 *   `prescribeSlot`)
 * @param {string | null} [anchor] the anchor the slot fills (knee, hip, push or pull), else null: a beginner's compound
 *   anchor lift is linear (D-091), so it cannot take the reach range
 * @returns {object | null}
 */
export function harderFor(G, entry, candidates, anchor = null) {
  const hint = G.reach?.get(entry.id);
  if (hint === undefined) return null;
  if (hint.repRange !== null && prescribeSlot(G, entry, { lock: null, anchor }).scheme === 'double') return null;
  const own = new Set(creditedPrimaries(entry));
  for (const w of listOf(entry.swaps)) {
    if (!isObject(w) || !listOf(w.reasons).includes('harder')) continue;
    const e = candidates.find((c) => c.id === w.entryId);
    if (e === undefined || !creditedPrimaries(e).some((m) => own.has(m))) continue;
    const held = G.reach.get(e.id);
    if (held !== undefined && held.repRange === null) continue;
    return e;
  }
  return null;
}

/**
 * Adds a prescribed slot for a chosen entry to a session.
 * @param {object} G
 * @param {object} session
 * @param {{entry: object, alternatives: string[], because: string}} choice
 * @param {{type: string, muscle: string | null, reason: string}} kind
 * @param {Map} usage
 * @param {{uid: number}} state
 * @returns {object} the slot
 */
export function addSlot(G, session, choice, kind, usage, state) {
  const rx = prescribeSlot(G, choice.entry, { lock: null });
  const slot = makeSlot(G, session, choice.entry, rx, { type: kind.type, anchor: null, muscle: kind.muscle, reason: kind.reason, pinned: false, lock: null }, choice.alternatives, choice.because, state.uid++);
  session.slots.push(slot);
  if (kind.muscle) noteUsage(usage, kind.muscle, choice.entry.id, session.index);
  return slot;
}

/**
 * A slot of the structure for a chosen entry with its prescription, injury modifications and initial sets.
 * @param {object} G
 * @param {object} session
 * @param {object} entry
 * @param {object} rx `prescribeSlot` result
 * @param {{type: string, anchor?: string | null, muscle?: string | null, reason: string, pinned?: boolean, lock?:
 *   object | null}} kind
 * @param {string[]} alternatives
 * @param {string} because
 * @param {number} uid creation order
 * @returns {object}
 */
export function makeSlot(G, session, entry, rx, kind, alternatives, because, uid) {
  const mod = G.pool.mods.get(entry.id) ?? { modifications: [], extraRir: 0, stressByRegion: {} };
  const override = listOf(G.profile.overrides?.setsDelta).find((o) => o?.session === session.key && o?.entryId === entry.id && Number.isInteger(o?.sets));
  return {
    uid,
    session: session.index,
    entry,
    type: kind.type,
    anchor: kind.anchor ?? null,
    muscle: kind.muscle ?? null,
    reason: kind.reason,
    pinned: kind.pinned === true,
    lock: kind.lock ?? null,
    rx,
    sets: override ? Math.min(Math.max(override.sets, 1), G.setsMax) : rx.initialSets,
    fixed: rx.fixed || override !== undefined,
    rest: rx.restDefault,
    modifications: [...mod.modifications],
    extraRir: mod.extraRir,
    alternatives,
    because,
    warmups: [],
  };
}

/**
 * Records that a session uses an entry in a slot family (variety, generator.md 2.5 component 4).
 * @param {Map} usage
 * @param {string} family
 * @param {string} entryId
 * @param {number} sessionIndex
 */
export function noteUsage(usage, family, entryId, sessionIndex) {
  if (!usage.has(family)) usage.set(family, new Map());
  const byEntry = usage.get(family);
  if (!byEntry.has(entryId)) byEntry.set(entryId, new Set());
  byEntry.get(entryId).add(sessionIndex);
}

/**
 * The prescription G5 of one slot (generator.md 2.7): the method of the progression design's table (`methodFor`), the
 * category, the rep range (fixed reps as [R, R]), the back-off of a top set, the effort with its conservative, injury
 * and health adjustments capped at `effort.rirCap` (a carry: distance or seconds, no reps and no RIR, so `rir` is
 * null; its track's stored effort is `carryTrackEffort`), the default and low rest snapped to Hevy's grid, and the
 * initial sets (strength main lifts and the heavy focus exposure fixed at `sets.main`, the volume exposure at
 * `sets.perfVolumeStart`, everything else at `sets.min`). A database entry's per-goal defaults may narrow a range or
 * tighten an effort target, never leave the rules limits; on a `double` track whose category range overlaps the
 * entry's default in fewer than two rep counts, the entry's default is the base range (`doubleBase`).
 *
 * A medical conservative reason (DESIGN.md 8.12 `medicalPrescription`: health flag, pregnancy, recent surgery, minor,
 * older beginner; Stage 6 P6-01) keeps every slot moderate until a professional clears the lifter: no top set and no
 * strength-range linear reps (the method is chosen as for a profile without the strength goal and without a heavy
 * focus exposure, so a trained lifter's main lift is `double` and a beginner's `linear` at `rx.linear.repsOther`), no
 * `strengthMain` category (a strength or heavy-focus lock keeps its place and its fixed sets, prescribed as a
 * compound), the compound row of `rx.doubleCompound.beginner` whatever the level, every rep range starting at that
 * row's low end or higher (`medicalRange`), the failure-low-risk isolation row never, and every effort target at
 * `effort.healthMinRir` or more.
 *
 * A slot that fills one of its session's knee, hip, push or pull anchors (`spec.anchor`) with an entry of a compound
 * pattern is a compound anchor lift (D-091): a beginner's loaded one is a main lift on a linear track whatever its
 * database role (`methodFor`), so the simpler, more stable exercise the selection prefers keeps the linear loading §6
 * gives beginners' main lifts; under a medical reason that track is linear at the medical rep floor, as every
 * beginner's main lift is. "Loaded" means a load step in the user's kit (D-102 (b)): `methodFor` is given the grid
 * the slot's track gets (`kitGrid`), so an entry whose grid holds one load (a negative pull-up whose added-load kit is
 * body weight alone, D-067) keeps double progression.
 * @param {object} G
 * @param {object} entry
 * @param {{lock: object | null, anchor?: string | null}} spec `anchor`: the anchor the slot fills (knee, hip, push or
 *   pull), null or absent for any other slot
 * @returns {object}
 */
export function prescribeSlot(G, entry, spec) {
  const R = G.R;
  const medical = G.medical === true;
  const lock = spec.lock ?? null;
  const lockKind = lock?.kind ?? null;
  const lockPerf = lockKind === 'perfHeavy' ? 'heavy' : lockKind === 'perfVolume' ? 'volume' : null;
  const perf = medical && lockPerf === 'heavy' ? null : lockPerf;
  const strengthLock = lockKind === 'strengthMain';
  const heavyLock = !medical && (strengthLock || lockKind === 'perfHeavy');
  const methodGoals = medical ? G.goals.filter((g) => g !== 'strength') : G.goals;
  const type = entry.hevy?.type;
  const patternKind = G.ix.patterns.get(entry.movementPattern)?.kind;
  const kind = patternKind ?? 'compound';
  const anchor = compoundAnchor(spec.anchor, patternKind);
  const scheme = methodFor({ level: G.level, goals: methodGoals, entry, perf, strengthMain: heavyLock, templateType: type, anchor, grid: kitGrid(G, entry) }, R);
  const repClass = repClassOf(entry, G.ix) ?? 'compound';
  const linear = R.get('rx.linear');
  const linearReps = !medical && (G.strengthGoal || heavyLock) ? linear.repsStrength : linear.repsOther;
  const strengthMain = heavyLock || scheme === 'top_backoff' || (scheme === 'linear' && linearReps === linear.repsStrength);
  let category;
  if (strengthMain) category = 'strengthMain';
  else if (kind === 'trunk') category = 'trunk';
  else if (repClass === 'smallIsolation' && listOf(entry.muscles?.primary).some((m) => SMALL_PRIMARIES.has(m))) category = 'small';
  else if (kind === 'isolation') category = 'isolation';
  else category = 'compound';

  const beginner = G.level === 'beginner';
  const comp = R.get('rx.doubleCompound');
  const iso = R.get('rx.doubleIsolation');
  const small = R.get('rx.doubleSmall');
  const trunk = R.get('rx.trunk');
  const tb = R.get('rx.topBackoff');
  const isoRir = () => (beginner ? iso.rirBeginner : entry.failure?.lowRisk === true && !G.healthLimited && !medical ? iso.rirFailureLowRisk : iso.rirOther);
  let repRange = null;
  let durationSec = null;
  let distanceM = null;
  let rir;
  let rest;
  let backoff = null;
  if (scheme === 'linear') {
    repRange = [linearReps, linearReps];
    rir = [...linear.rir];
    rest = linearReps === linear.repsStrength ? linear.restSec.reps5 : linear.restSec.other;
  } else if (scheme === 'top_backoff') {
    repRange = [...tb.top];
    rir = [...tb.topRir];
    backoff = { repRange: [...tb.backoff], rir: [...tb.backoffRir] };
    rest = tb.restSec;
  } else if (scheme === 'carry') {
    const step = R.get('progression.carry');
    if (type === 'short_distance_weight') {
      const v = halfCap(entry.distanceCapM, step.distanceStepM);
      distanceM = [v, v];
    } else {
      const v = halfCap(entry.durationCapSec, step.durationStepSec);
      durationSec = [v, v];
    }
    rir = null;
    rest = iso.restSec;
  } else {
    const tableRest = { compound: comp.restSec, isolation: iso.restSec, small: small.restSec, trunk: trunk.restSec, strengthMain: comp.strengthMainRestSec };
    // C16 rests every duration track in the isolation class, whatever its pattern, so a hold on a compound pattern
    // takes the isolation row (DESIGN.md 4.8 ties the isolation, small and trunk rows to that class).
    rest = scheme === 'duration' && !ISOLATION_REST_ROWS.has(category) ? iso.restSec : tableRest[category];
    if (category === 'trunk') rir = beginner ? [...trunk.rirBeginner] : [...trunk.rirOther];
    else if (category === 'isolation' || category === 'small') rir = [...isoRir()];
    else rir = beginner ? [...comp.rirBeginner] : [...comp.rirOther];
    if (scheme === 'duration') durationSec = [...trunk.seconds];
    else if (category === 'trunk') repRange = [...trunk.reps];
    else if (category === 'isolation') repRange = [...iso.reps];
    else if (category === 'small') repRange = [...small.reps];
    else repRange = beginner || medical ? [...comp.beginner] : [...comp.other];
  }

  const defaults = entry.coaching?.defaults?.[category === 'strengthMain' ? 'strength' : 'hypertrophy'];
  if (isObject(defaults)) {
    if (repRange !== null && scheme === 'double') repRange = doubleBase(repRange, defaults.repRange);
    else if (repRange !== null && scheme !== 'linear') repRange = narrowed(repRange, defaults.repRange);
    if (backoff !== null) backoff.repRange = narrowed(backoff.repRange, defaults.repRange);
    if (rir !== null) rir = narrowed(rir, defaults.rir);
  }
  const cap = R.get('loadReps.maxReps');
  const limit = repClass === 'smallIsolation' ? R.get('loadReps.smallIsolationMaxReps') : cap;
  // D-075 step 1 (Stage 6 P4-01): a start held at the heaviest load of a bounded grid whose fit is above the range
  // reports the highest range within the entry's rep cap that the heaviest load meets (`G.reach`); a `double` track takes
  // it as its base range, so the lifter's sets reach the effort target at the load the equipment allows.
  const reach = scheme === 'double' && repRange !== null ? G.reach?.get(entry.id)?.repRange ?? null : null;
  if (reach !== null) repRange = [reach[0], reach[1]];
  if (repRange !== null) repRange = [Math.min(repRange[0], limit), Math.min(repRange[1], limit)];
  if (medical && repRange !== null) {
    const entryCap = Number.isInteger(entry.repsCap) && entry.repsCap >= 1 ? Math.min(entry.repsCap, limit) : limit;
    repRange = medicalRange(repRange, comp.beginner[0], entryCap, scheme === 'linear');
  }

  const mod = G.pool.mods.get(entry.id) ?? { extraRir: 0 };
  const heavy = category === 'strengthMain' || scheme === 'linear' || scheme === 'top_backoff' || entry.role === 'main';
  if (rir !== null) rir = adjustRir(G, rir, mod.extraRir, heavy);
  if (backoff !== null) backoff.rir = adjustRir(G, backoff.rir, mod.extraRir, heavy);

  const restDefault = G.snap(rest[0]);
  const restLow = G.snap(rest[1]);
  const fixed = strengthLock || lockKind === 'perfHeavy';
  const initialSets = fixed ? G.setsMain : lockKind === 'perfVolume' ? G.R.get('sets.perfVolumeStart') : G.setsMin;
  // The range the time model times the sets on (generator.md 2.8, `layout.mjs` `timedRepRange`): a `reps_only` entry's
  // `double` track at the range its DO line shows from week one (Stage 6 P8-F01), every other slot at its base range.
  const timedRange = timedRepRange(entry, scheme, repRange, G);
  return { scheme, category, repClass, kind, repRange, timedRange, durationSec, distanceM, backoff, rir, restDefault, restLow, fixed, initialSets, mainSets: fixed ? G.setsMain : null };
}

/**
 * The effort a carry's track stores. A carry prescribes no reps and no RIR (generator.md 2.7, progression-and-
 * versions.md 2.23), so its baseline exercise has none and no note shows one, yet every track holds an effort
 * (plan.schema.json `rx.effort`) and the validator's C2 reads a carry's reserve at a reported region from the
 * compound row of the lifter's level (DESIGN.md section 9): that row with 2.7's conservative, injury and health
 * adjustments, capped at `effort.rirCap` (the `effort.healthMinRir` floor under a health limit or a medical reason).
 * @param {{R: object, beginner: boolean, conservative: boolean, healthLimited: boolean, medical?: boolean}} c
 * @param {object} entry
 * @param {number} extraRir the slot's injury reserve (`injuryModification`)
 * @returns {[number, number]}
 */
export function carryTrackEffort(c, entry, extraRir) {
  const comp = c.R.get('rx.doubleCompound');
  return adjustRir(c, c.beginner ? comp.rirBeginner : comp.rirOther, Number.isInteger(extraRir) ? extraRir : 0, entry?.role === 'main');
}

function adjustRir(G, rir, extraRir, heavy) {
  const R = G.R;
  let [lo, hi] = rir;
  if (G.conservative) {
    lo += R.get('effort.conservativeRirAdd');
    hi += R.get('effort.conservativeRirAdd');
  }
  lo += extraRir;
  hi += extraRir;
  if (G.healthLimited || G.medical === true) {
    lo = Math.max(lo, R.get('effort.healthMinRir'));
    hi = Math.max(hi, R.get('effort.healthMinRir'));
  }
  if (heavy) lo = Math.max(lo, R.get('effort.heavyCompoundMinRir'));
  const capRir = R.get('effort.rirCap');
  lo = Math.min(lo, capRir);
  hi = Math.min(Math.max(hi, lo), capRir);
  return [lo, hi];
}

/**
 * The rep range of a slot for a medical profile (DESIGN.md 8.12 `medicalPrescription`, Stage 6 P6-01): a range that
 * starts at the floor (the low end of `rx.doubleCompound.beginner`) or higher is kept; a lower one moves up to start at
 * the floor, keeping its width as far as the entry's cap allows and holding at least two rep counts, or the two highest
 * counts the cap allows when it holds none at the floor; a linear range stays fixed reps, at the floor or at the cap
 * below it.
 * @param {[number, number]} range the slot's range after the rules limits
 * @param {number} floor
 * @param {number} cap the lower of the entry's `repsCap` and its rep class's limit
 * @param {boolean} fixedReps a linear track's `[R, R]`
 * @returns {[number, number]}
 */
export function medicalRange(range, floor, cap, fixedReps) {
  if (range[0] >= floor) return range;
  if (fixedReps) {
    const reps = Math.max(1, Math.min(floor, cap));
    return [reps, reps];
  }
  const lo = Math.max(1, Math.min(floor, cap - 1));
  const hi = Math.min(cap, Math.max(range[1] + (lo - range[0]), lo + 1));
  return [lo, Math.max(lo, hi)];
}

/**
 * Whether a slot is a compound anchor lift (D-091): it fills one of its session's knee, hip, push or pull anchors and
 * its entry's movement pattern is of the taxonomy's `compound` kind. A beginner's loaded compound anchor lift is a main
 * lift on a linear track whatever its database role (`methodFor`); the build (`prescribeSlot`), recalculation's
 * swap-ins (`slotMethod`) and its re-fits read it the same way.
 * @param {string | null | undefined} anchor the anchor the slot fills, else null or absent
 * @param {string | null | undefined} patternKind the taxonomy kind of the entry's movement pattern
 * @returns {boolean}
 */
export function compoundAnchor(anchor, patternKind) {
  return typeof anchor === 'string' && ANCHOR_ORDER.includes(anchor) && patternKind === 'compound';
}

/**
 * The method choice of a slot without a strength or heavy-focus lock (generator.md 2.7, as `prescribeSlot` makes it),
 * shared with recalculation's swap-in prescription and re-fit (S4-14) so both apply DESIGN.md 8.12
 * `medicalPrescription` as the generator does (Stage 6 P6-01). Under a medical conservative reason: the method of a
 * profile without the strength goal (`methodFor`: no top set, a beginner's main lift `linear`), linear reps at
 * `rx.linear.repsOther`, the beginner row of `rx.doubleCompound` at every level, and `floor`, that row's low end, where
 * every rep range starts (`medicalRange`). Otherwise the profile's goals, `rx.linear.repsStrength` with the strength
 * goal, the compound row of the level, and no floor. A slot that fills a knee, hip, push or pull anchor (`anchor`) with
 * an entry of a compound pattern (`patternKind`) is a compound anchor lift (D-091, `compoundAnchor`), as in the build.
 * `grid` is the grid the exercise's track gets in the user's kit, which `methodFor` reads for "loaded" (D-102 (b)), as
 * the build gives it (`kitGrid`); absent when the caller does not know it.
 * @param {{level: string, goals: string[], medical: boolean, entry: object | null, templateType?: string | null,
 *   anchor?: string | null, patternKind?: string | null, grid?: object | null}} x
 * @param {Rules} R
 * @returns {{scheme: string, linearReps: number, compound: [number, number], floor: number | null}}
 */
export function slotMethod(x, R) {
  const medical = x.medical === true;
  const goals = listOf(x.goals);
  const methodGoals = medical ? goals.filter((g) => g !== 'strength') : goals;
  const anchor = compoundAnchor(x.anchor, x.patternKind);
  const scheme = methodFor({
    level: x.level, goals: methodGoals, entry: x.entry, perf: null, strengthMain: false, templateType: x.templateType ?? x.entry?.hevy?.type, anchor,
    ...(x.grid === undefined ? {} : { grid: x.grid }),
  }, R);
  const linear = R.get('rx.linear');
  const comp = R.get('rx.doubleCompound');
  return {
    scheme,
    linearReps: !medical && goals.includes('strength') ? linear.repsStrength : linear.repsOther,
    compound: [...(x.level === 'beginner' || medical ? comp.beginner : comp.other)],
    floor: medical ? comp.beginner[0] : null,
  };
}

// DESIGN.md 8.4: the answer whose unit an added load without its own answer takes, by its kit (4.16 `addedLoadKit`).
const KIT_ANSWER_CLASS = { dumbbells: 'dumbbell', kettlebells: 'kettlebell' };
const KIT_GRIDS = new WeakMap();

/**
 * The grid an entry's track gets in the user's kit, as `assembleDraft` grids it (DESIGN.md 4.7, 4.16, 8.4 [STR J2]):
 * its load class's grid in the unit of that class's equipment answer (for an added load without an answer of its own,
 * the answer of the class its kit holds), else the entry's history vote (`units.perEntry`), else the account's, an
 * added load gridded by its kit (`addedLoadKit` on the pool's inventory: body weight alone gives [0], D-067). Null for
 * load class none; undefined when the entry's load class is unknown, so `methodFor` reads its type alone. `methodFor`
 * reads it for "loaded" (D-102 (b)). Cached per generator context and entry.
 * @param {object} G
 * @param {object} entry
 * @returns {object | null | undefined}
 */
function kitGrid(G, entry) {
  if (!KIT_GRIDS.has(G)) KIT_GRIDS.set(G, new Map());
  const cache = KIT_GRIDS.get(G);
  if (!cache.has(entry.id)) {
    const loadClass = loadClassFor(entry, G.ix);
    let grid;
    if (loadClass === 'none') grid = null;
    else if (typeof loadClass === 'string') {
      const answers = isObject(G.profile?.equipment?.grids) ? G.profile.equipment.grids : null;
      const kit = loadClass === 'added_load' ? addedLoadKit(entry, G.pool.inventory, G.ix) : null;
      let answer = answers?.[loadClass];
      if (loadClass === 'added_load' && !isObject(answer)) answer = answers?.[KIT_ANSWER_CLASS[kit]];
      const unit = [answer?.unit, G.profile?.units?.perEntry?.[entry.id], G.profile?.units?.weight].map(unitName).find((u) => u !== null) ?? 'kg';
      grid = gridFor(loadClass, unit, answers, G.R, kit);
    }
    cache.set(entry.id, grid);
  }
  return cache.get(entry.id);
}

function unitName(u) {
  if (u === 'kg') return 'kg';
  return u === 'lb' || u === 'lbs' ? 'lb' : null;
}

function narrowed(range, limits) {
  if (!Array.isArray(limits) || limits.length !== 2) return range;
  const lo = Math.max(range[0], limits[0]);
  const hi = Math.min(range[1], limits[1]);
  return lo <= hi ? [lo, hi] : range;
}

/**
 * The base range of a `double` track (generator.md 2.7, DESIGN.md 8.1 change 134): the overlap of the category's
 * range and the entry's default, or the entry's default as given when the overlap holds fewer than two rep counts
 * (disjoint, or meeting at one end), since a one-count overlap would fix the reps the entry's range leaves open.
 * @param {[number, number]} range the category's range
 * @param {[number, number] | undefined} limits the entry's default range
 * @returns {[number, number]}
 */
export function doubleBase(range, limits) {
  if (!Array.isArray(limits) || limits.length !== 2) return range;
  const lo = Math.max(range[0], limits[0]);
  const hi = Math.min(range[1], limits[1]);
  return hi - lo >= 1 ? [lo, hi] : [limits[0], limits[1]];
}

function halfCap(cap, step) {
  if (!Number.isInteger(cap) || cap <= 0) return step;
  return Math.max(step, Math.floor(cap / 2 / step) * step);
}

/**
 * Whether an entry is eligible in a session: every primary muscle is allowed there.
 * @param {object} session
 * @param {object} entry
 * @returns {boolean}
 */
export function allows(session, entry) {
  if (session.allowed === null) return true;
  return listOf(entry.muscles?.primary).every((m) => session.allowed.has(m));
}

/**
 * Whether a session already holds an entry.
 * @param {object} session
 * @param {string} entryId
 * @returns {boolean}
 */
export function inSession(session, entryId) {
  return session.slots.some((x) => x.entry.id === entryId);
}

/**
 * Half-sets of a muscle in one session at the slots' current sets (a direct set 2, an indirect set 1).
 * @param {object} session
 * @param {string} m
 * @returns {number}
 */
export function sessionHalf(session, m) {
  let half = 0;
  for (const x of session.slots) half += x.sets * weightOf(x.entry, m);
  return half;
}

/**
 * w(e, m) of generator.md 2.0: 2 for a primary muscle, 1 for a secondary one, else 0; 0 for every muscle of an entry
 * whose sets are not hard sets (DESIGN.md 8.2).
 * @param {object} entry
 * @param {string} m
 * @returns {number}
 */
export function weightOf(entry, m) {
  if (creditedPrimaries(entry).includes(m)) return 2;
  return creditedSecondaries(entry).includes(m) ? 1 : 0;
}

/**
 * A finding with exactly its scope keys (DESIGN.md section 9).
 * @param {string} code
 * @param {'block' | 'decision' | 'tradeoff' | 'info'} severity
 * @param {object} scope
 * @param {object} params
 * @returns {{code: string, severity: string, scope: object, params: object, accepted: boolean}}
 */
export function finding(code, severity, scope, params) {
  return { code, severity, scope, params, accepted: false };
}

