import { addSlot, buildStructure, chooseMuscle, chooseSplit, finding, makeSlot, muscleCandidates, prescribeSlot, sessionHalf, weightOf } from './structure.mjs';
import { assignWarmups, forcedPair, keepsClassOrder, orderClasses, orderedSlots, pairTime, pairsFor, sessionTime, singleTime } from './layout.mjs';
import { compareKeys, creditedPrimaries, creditedSecondaries, hardSetsOf, listOf } from './select.mjs';

/**
 * Exercise count G4 and allocation G6 of the plan generator (docs/design/generator.md 2.6, 2.9): the agreed or
 * engine-chosen count per session, then for each time mode (straight sets; supersets in exercise order; supersets in
 * exercise order and the low end of every rest range; and, only while those leave a floor short, a decision or a focus
 * below its target, superset modes with out-of-order pairs allowed, D-092, D-098) on a fresh copy of the structure:
 * focus room (before fit-the-minimum, after the floors, or from the reference of the plan without the focus), the
 * fit-the-minimum ladder
 * (fewer main sets, fewer exercises, never a zeroed major muscle),
 * water-filling L0 (floors), LB (balance repair), L1 (the targets of the focus muscles and of a performance focus's
 * assistance muscles) and L2 (every target) with the sets, ceiling, per-session,
 * time and balance guards, one more isolation exercise beyond the per-session cap where a floor or a focus target has
 * no other way, an exercise beyond the engine-chosen count where a floor has no other way and the session has the time
 * (R-06-009), and the admission test for every exercise added after the structure, the agreed-count top-up, the
 * score (for a focus, against the plan without it: R-06-047, R-06-048), and the relax pass on the chosen plan. Pure.
 */

const DROPPABLE = new Set(['rotation', 'focus', 'volume', 'count']);
const STRUCTURAL_TYPES = new Set(['anchor', 'rotation']);
const SMALLEST_TYPES = new Set(['anchor', 'rotation', 'pinned']);
// generator.md 2.9 step 2's drop order by slot reason. A `loved` rotation slot (structure.mjs `placeLoved`, Stage 6
// P4-05) is a stated preference: it goes after the volume and count slots the fill opened, before the slots BRIEF §6's
// rules ask for (focus room, frequency, full-body coverage, neglected areas). An extra main-lift slot (`strength`,
// structure.mjs `placeMainExtras`, R-06-071) goes after the focus room and before the whole-body rules' slots.
const DROP_RANK = { volume: 0, count: 0, floor: 0, loved: 0.5, focus: 1, strength: 1.5, frequency: 2, coverage: 3, neglected: 4 };
const CAUSE_ORDER = ['time', 'balance', 'ceiling', 'session_cap', 'sets'];
// The causes of a floor that an exercise beyond the engine-chosen count could serve (`openBeyondCount`): its exercises
// at their maximum sets or held by another muscle's ceiling, with no free slot for a direct one.
const SLOT_CAUSES = new Set(['sets', 'ceiling']);
const SIDES = ['push', 'pull', 'knee', 'hip'];
const CHECKS = { pushPull: ['push', 'pull', 'pushOverPull', 'pullOverPush'], kneeHip: ['knee', 'hip', 'kneeOverHip', 'hipOverKnee'] };
// D-092 (R-06-031) and D-098: the escalation time modes, in two tiers run in turn only while the modes before them leave
// a floor short, a decision or a focus below its target, each with supersets that may move a later member ahead of an
// exercise of an earlier order class,
// at default rests and at the low end of every rest range: out-of-order pairs only for exercises no in-order pair takes
// (3, 4), then pairs by saving alone, whatever the order (5, 6). `PAIRING` is each superset mode's `pairsFor` rule.
const ESCALATIONS = [[3, 4], [5, 6]];
const PAIRING = { 1: 'inOrder', 2: 'inOrder', 3: 'orderFirst', 4: 'orderFirst', 5: 'bySaving', 6: 'bySaving' };
const LOW_REST_MODES = new Set([2, 4, 6]);
// generator.md 2.1 step 3 (generate.mjs `bandsOf`): the lower-body muscles whose goal-anchor position high lower-body
// cardio caps. The reference allocation of a focus plan (`plainGoal`) rebuilds the targets the same profile has
// without the focus, so it applies the same cap.
const CARDIO_LOWER = new Set(['quads', 'hamstrings', 'glutes', 'calves']);
// The fill-opened slot types (Open, the agreed-count top-up), the only exercises the kept way's maintenance trim may
// take out whole: never a structure slot (anchors, rotation, locks, must-includes, pins) or the focus room.
const FILL_TYPES = new Set(['volume', 'count']);

/**
 * The exercise count of generator.md 2.6. "You decide": every session may hold up to `max(generator.countAutoMax
 * [band level], smallest count)` (`AUTO_COUNT_RAISED` when the structure needs more). An agreed count N below the
 * structure's anchor and rotation slots is `COUNT_TOO_SMALL` (built at the smallest count, or trimmed to N by the drop
 * order when the user keeps N, never zeroing a checked major muscle); a session that its extra must-include slots alone
 * push above N keeps them (`MUST_INCLUDE_OVER_COUNT`, which `overCount` reads from each mode's final slots); otherwise
 * every session gets exactly `max(N, smallest count)`.
 * @param {object} G
 * @param {object} structure `buildStructure` result (trimmed in place when N is kept)
 * @returns {{mode: 'auto' | 'agreed', caps: number[], exact: boolean, smallest: number, requested: number | null,
 *   findings: object[]}}
 */
export function countCaps(G, structure) {
  const sessions = structure.sessions;
  const smallest = structure.kStruct;
  const findings = [];
  const N = G.agreedCount;
  if (N === null) {
    const autoMax = G.R.get('generator.countAutoMax')[G.bandLevel];
    if (smallest > autoMax) findings.push(finding('AUTO_COUNT_RAISED', 'info', {}, { autoMax, smallestCount: smallest }));
    return { mode: 'auto', caps: sessions.map(() => Math.max(autoMax, smallest)), exact: false, smallest, requested: null, findings };
  }
  if (N >= smallest) return { mode: 'agreed', caps: sessions.map(() => N), exact: true, smallest, requested: N, findings };
  const base = sessions.map((s) => s.slots.filter((x) => x.type !== 'pinned').length);
  if (N >= Math.max(...base)) return { mode: 'agreed', caps: sessions.map((s) => Math.max(N, s.slots.length)), exact: true, smallest, requested: N, findings };
  const params = { requested: N, smallestCount: smallest };
  if (G.fullBody) params.minimumForPatterns = G.R.get('fullBody.minExercises');
  findings.push(finding('COUNT_TOO_SMALL', 'decision', {}, params));
  if (!G.keepCount) return { mode: 'agreed', caps: sessions.map(() => smallest), exact: true, smallest, requested: N, findings };
  const zeroGuard = new Set();
  for (const session of sessions) {
    while (session.slots.length > N) {
      const options = session.slots.filter((x) => DROPPABLE.has(x.type) && !x.pinned && !wouldZero(G, sessions, x));
      if (options.length === 0) {
        for (const x of session.slots.filter((y) => DROPPABLE.has(y.type) && !y.pinned)) for (const m of zeroedBy(G, sessions, x)) zeroGuard.add(m);
        break;
      }
      options.sort((a, b) => (DROP_RANK[a.reason] ?? 0) - (DROP_RANK[b.reason] ?? 0) || singleTime(b, G.P) - singleTime(a, G.P) || b.uid - a.uid);
      session.slots.splice(session.slots.indexOf(options[0]), 1);
    }
  }
  return { mode: 'agreed', caps: sessions.map((s) => Math.max(N, s.slots.length)), exact: true, smallest, requested: N, findings, kept: true, zeroGuard: [...zeroGuard].sort() };
}

function zeroedBy(G, sessions, slot) {
  const out = [];
  for (const m of G.checkedMajors) {
    const w = weightOf(slot.entry, m);
    if (w === 0) continue;
    let half = 0;
    for (const s of sessions) half += sessionHalf(s, m);
    if (half > 0 && half - slot.sets * w <= 0) out.push(m);
  }
  return out;
}

/**
 * Allocation G6: every time mode the profile allows (`supersets` no: straight sets then low rest; if_needed: straight,
 * supersets, then supersets with low rest; preferred: supersets, then with low rest), each on a fresh copy of the
 * structure, scored by `[infeasible, decisions, half-sets below floors, half-sets of the focus and assistance muscles
 * below their targets, half-sets below targets]`; the first mode with no decision, no floor shortfall and no focus
 * shortfall wins at once, else the lowest score (ties to the earlier mode). A focus below its target therefore tries
 * the next modes too (§6: supersets "when time is short"; R-06-048, R-06-010): the user's stated focus is worth the
 * time-saving levers that every floor already is. The superset modes pair in exercise order (`pairsFor`,
 * `keepsClassOrder`: no pair brings an exercise ahead of one of an earlier order class; D-092, R-06-031). Only when
 * the best of them leaves a floor short, a decision or a focus or assistance muscle below its target (infeasible,
 * decisions, floor or focus shortfall; D-098 amends D-092 so a stated focus opens it as a floor does) do the escalation
 * modes run (`ESCALATIONS`), in two tiers, the next only while the best plan so far still leaves a floor, a decision or
 * the focus short as the modes above read it: out-of-order pairs only for exercises no in-order pair takes, then pairs
 * by saving alone, each tier at default and at low rests and picked within itself as above. A tier's plan replaces
 * the best only when it is better on `[infeasible, decisions, half-sets below floors, focus half-sets below targets]`,
 * never for the other targets alone: §1 ranks the time cap above the order, so out-of-order pairs come into a plan only
 * where the in-order ones leave it short of a floor, a decision or the focus, and then only where they buy the plan a
 * floor, a decision or the user's focus; each one it keeps is the trade-off `SUPERSET_OUT_OF_ORDER`. The chosen plan is
 * relaxed: pairs the cap does not need are unpaired (out-of-order pairs before in-order ones, each smallest saving
 * first), then default rests restored (largest restoration first) while each session still fits. The "Fewer sets"
 * restructure (`trimsSets`) pairs only the forced pairs and runs the plan's own rest mode first (`trimModes`), and the
 * first mode that fits wins.
 *
 * A plan with a focus (R-06-047, R-06-048; BRIEF §6 Focus and Balance, §1's order) has a reference first: the
 * profile without the focus, allocated and laid out as generate.mjs would (`withoutFocus`, `plainGoal`: the structure
 * built without the focus, with the same split and alternation, every major muscle in priority order to the target of
 * its goal anchor, no focus room, no focus first, no focus exercise promoted in the order), in the mode a plan without
 * a focus would take. A way of serving the focus keeps the reference when it leaves every muscle outside the focus at
 * least at the smaller of its floor and its reference volume, and every focus and assistance muscle at least at its
 * reference volume (`breachOf`): a focus never takes another muscle's floor, never deepens a shortfall the profile has
 * anyway and never leaves its own muscle with less than it gets without the focus. The ways, in order: the focus room
 * before fit-the-minimum (`first`), the room after the floors (`after`), and the kept way (`keptWay`), which starts
 * from the mode's reference, gives back what it holds above the maintenance targets of the muscles outside the focus,
 * then grows the focus; for a muscle focus whose every way takes a floor the reference meets or leaves a focus muscle
 * below its reference volume, the kept way runs again with each session whose focus exercise, put first, costs time
 * the reference filled laid out in the reference's order (`plainOrder`, `FOCUS_LIMITED` `order`). A mode's plan, and
 * the plan, is the best on `[infeasible, half-sets below the reference's floors, focus half-sets below the reference's
 * volumes, decisions, half-sets below floors]` (`rank`), so a way that keeps the reference always beats one that does
 * not, and among those the earlier variant placement and the smaller focus shortfall win; ties keep the earlier way.
 * Each focus or assistance muscle the plan holds below its target is the trade-off `FOCUS_LIMITED` {muscle}
 * (`focusLimited`) when a way that cut a floor would have given it more (the focus is limited and disclosed rather than
 * taking the floor), or when the plan keeps it below its reference volume (the focus's own slot at the front of its
 * sessions costs time no floor gives), or when one of its sessions keeps the reference's order.
 * @param {object} G
 * @param {object} structure
 * @param {object} count `countCaps` result
 * @param {(st: object) => {decisions: number, floor: number, focus?: number, target: number}} judge the score of a
 *   mode's plan (`focus`: the focus and assistance muscles' half-sets below their targets)
 * @returns {object} the chosen mode's state: sessions with slots and pairs, mode, findings, causes, score
 */
export function allocate(G, structure, count, judge) {
  const trim = trimsSets(G);
  const modes = trim ? trimModes(G, structure, count) : G.supersets === 'no' ? [0, 2] : G.supersets === 'preferred' ? [1, 2] : [0, 1, 2];
  // The focus room is made before fit-the-minimum (2.9 step 1) or after the floors, or the focus is grown from the
  // reference (the kept way), each judged against the reference (above). A performance focus's close variant
  // (structure.mjs `placePerfVariant`, R-06-051) is placed on the same terms: added beside the lift's exposures first,
  // else taking the place of the lift on its volume exposure (`swapVolume`: the same family in the same sessions, no
  // time added), else left out when even that cannot be placed; a later placement wins only when the earlier costs the
  // reference, a decision or a floor.
  const perf = G.perf !== null && G.pool.byId.has(G.perf.entry.id) && !G.holdVolume && !trim;
  const focusing = (G.focusMuscles.length > 0 && !G.holdVolume && !trim) || perf;
  const orders = focusing && G.focusMuscles.length + G.assistMuscles.length > 0 ? ['first', 'after', 'kept'] : ['first'];
  // A state's score (step 5) and rank: `[infeasible, half-sets the plan holds below the reference's floors, the
  // practice level, focus half-sets below the reference volumes, half-sets deeper below floors the reference misses,
  // decisions, ...]` (`breachOf`; the breaches and the level 0 without a reference). A reference (`plain`) is laid out
  // and scored as the plan it stands for (`layout`: the context it was allocated in): no focus shortfall, its own
  // targets'.
  let reference = null;
  const scored = (st, plain = false, layout = G) => {
    st.pairs = st.sessions.map((s) => pairsFor(layout, s, st.supersets, G.P, st.pairing));
    const j = judge(st);
    st.score = [st.ok ? 0 : 1, j.decisions, j.floor, plain ? 0 : (j.focus ?? 0), plain ? targetShortfall(st) : j.target];
    st.breach = reference === null || plain ? null : breachOf(G, reference, st, st.practice ?? reference);
    st.rank = [st.score[0], st.breach?.floorHalf ?? 0, plain ? 0 : (st.level ?? 0), st.breach?.focusHalf ?? 0, st.breach?.deeperHalf ?? 0, ...st.score.slice(1)];
    return st;
  };
  const clean = (st) => st.rank.slice(0, 5).every((n) => n === 0) && (trim || (st.score[1] === 0 && st.score[2] === 0 && st.score[3] === 0));
  // A floor beyond the engine-chosen count (`openBeyondCount`, R-06-009): a way's fill runs within the count first, and
  // again with the raise only when that leaves a floor short for anything but time; the raise is kept only when it
  // ranks better, so an exercise beyond the count never costs a floor or a decision the count's own plan settles (the
  // time a new exercise takes can leave floors short that more sets of the exercises held would have met).
  // A floor the raise served, or could not serve for time, is then short for time: beyond the count it needs time that
  // other floors and decisions need, or that the session does not have.
  const bestOfRaise = (make) => {
    const within = make(false);
    if (count.mode !== 'auto' || !within.ok || !floorShortBeyondTime(G, within)) return within;
    const raised = make(true);
    if (compareKeys(raised.rank, within.rank) < 0) return raised;
    for (const m of within.goal.order) {
      const half = weeklyHalf(within, m);
      if (half >= G.bands.get(m).floor || !SLOT_CAUSES.has(within.causes.get(m))) continue;
      if (weeklyHalf(raised, m) > half || raised.causes.get(m) === 'time') within.causes.set(m, 'time');
    }
    return within;
  };
  // The modes in turn (`run(mode)`: the mode's plan): the first clean one wins, else the lowest rank; the escalation
  // tiers follow while the best leaves a floor short, a decision, the reference unkept, the practice limited or a focus
  // or assistance muscle below its target (D-098: a stated focus opens the escalation as a floor does), and replace it
  // only when better on the rank up to the focus shortfall.
  const choose = (run) => {
    const bestOf = (list) => {
      let best = null;
      for (const mode of list) {
        const st = run(mode);
        if (best === null || compareKeys(st.rank, best.rank) < 0) best = st;
        if (clean(st)) return st;
      }
      return best;
    };
    let best = bestOf(modes);
    const escalates = !trim && G.supersets !== 'no' && compareKeys(best.rank.slice(0, 8), [0, 0, 0, 0, 0, 0, 0, 0]) > 0;
    for (const tier of escalates ? ESCALATIONS : []) {
      if (clean(best)) break;
      const escalated = bestOf(tier);
      if (compareKeys(escalated.rank.slice(0, 8), best.rank.slice(0, 8)) < 0) best = escalated;
    }
    return best;
  };
  // The practice levels of a performance focus (R-06-047; BRIEF §6 Focus and Balance, §1's order): level 0 is the
  // structure as built, every anchor the lift fits holding an exposure; each further level locks fewer anchors
  // (`focus.performanceExposuresPerWeek`, then one), the rest filled by the selection key, so the practice costs less
  // time. A level is tried only while the levels before it take a floor the plan without the focus meets. A muscle
  // focus has the one level. Each level keeps its own variant placements and, for its kept way, the reference
  // allocated in its own structure without the focus's targets (`practice`, `withoutFocus`).
  const levels = [];
  const limits = perf ? [G.R.get('focus.performanceExposuresPerWeek'), 1].filter((k, i, list) => k < structure.exposures && list.indexOf(k) === i) : [];
  const levelAt = (i) => {
    if (levels[i] === undefined) {
      const own = i === 0 ? structure : buildStructure(G, G.pool, chooseSplit(G), structure.alternation, { exposures: limits[i - 1] });
      const hasVariant = own.sessions.some((s) => s.slots.some(isVariant)) && !G.holdVolume && !trim;
      const variantWays = !hasVariant ? ['add'] : swapVolume(G, cloneState(own)) ? ['add', 'swap'] : ['add', 'none'];
      // A muscle focus's practice reference has the structure of the profile without the focus (the same split and
      // alternation, its rotation slots placed without the focus first); a performance focus's keeps the level's own
      // structure, whose locks and close variant are the focus's practice (structure.mjs `lockPerformance`,
      // `placePerfVariant`).
      const plainStructure = i === 0 && focusing && G.perf === null ? buildStructure(withoutFocus(G), G.pool, chooseSplit(G), structure.alternation) : own;
      const memo = new Map();
      const practice = (mode, variant = 'add') => {
        const key = `${mode} ${variant}`;
        if (!memo.has(key)) memo.set(key, bestOfRaise((raise) => scored(runMode(withoutFocus(G), plainStructure, count, mode, 'reference', variant, raise), true, withoutFocus(G))));
        return memo.get(key);
      };
      levels[i] = { structure: own, variantWays, practice };
    }
    return levels[i];
  };
  if (focusing) {
    // The reference: the profile without the focus, in the mode such a plan takes. For a muscle focus it is the
    // practice reference of level 0 (the structure without the focus); for a performance focus it is built without the
    // focus at all (`withoutPerformance`: no locked exposures, no close variant, the alternation and the exercise count
    // such a plan takes), so the lift's practice is judged too, as R-06-047 asks.
    if (perf) {
      const bare = withoutPerformance(G);
      const bareStructure = plainBase(bare);
      const bareCount = countCaps(bare, bareStructure);
      reference = choose((mode) => bestOfRaise((raise) => scored(runMode(bare, bareStructure, bareCount, mode, 'reference', 'add', raise), true, bare)));
    } else {
      const own = levelAt(0);
      reference = choose((mode) => {
        let best = null;
        for (const variant of own.variantWays) {
          const st = own.practice(mode, variant);
          if (best === null || compareKeys(st.score.slice(0, 3), best.score.slice(0, 3)) < 0) best = st;
        }
        return best;
      });
    }
  }
  // A mode's plan: of every practice level, way and variant placement, the best on the rank up to the half-sets below
  // floors, then the earlier variant placement, then the focus shortfall; ties keep the earlier way and the fuller
  // practice. `wider`: the way that cut a floor and left the focus least short, for `FOCUS_LIMITED` {muscle}; `fuller`:
  // the best of the fuller practice levels, whose cut floors a limited practice names (`FOCUS_LIMITED` {entryId}).
  // `plain`: the kept way in the reference's order joins the ways (`keptWay` with `plain`; below).
  const takesOrShort = (st) => st.breach?.floorHalf > 0 || st.breach?.focusHalf > 0;
  const runWays = (mode, plain = false) => {
    let st = null;
    let key = null;
    let wider = null;
    let fuller = null;
    for (let i = 0; i <= limits.length; i += 1) {
      const level = levelAt(i);
      let best = null;
      let bestKey = null;
      level.variantWays.forEach((variant, v) => {
        for (const order of orders) {
          const make = (raise) => {
            const run = order === 'kept' ? keptWay(G, level.practice(mode, variant), reference) : runMode(G, level.structure, count, mode, order, variant, raise);
            run.level = i;
            run.levelStructure = level.structure;
            // A performance focus's own muscles are judged against its practice without the focus's targets (the same
            // level, mode and variant placement): the lift's exposures and close variant are what the user asked for,
            // and R-06-047 asks only that they take no floor the plan without the focus meets.
            if (perf && orders.length > 1) run.practice = level.practice(mode, variant);
            return scored(run);
          };
          const candidate = order === 'kept' ? make(false) : bestOfRaise(make);
          if (candidate.breach !== null && candidate.breach.floors.length > 0 && (wider === null || candidate.score[3] < wider.st.score[3])) wider = { st: candidate, floors: candidate.breach.floors };
          const k = [...candidate.rank.slice(0, 7), v, candidate.score[3]];
          if (best === null || compareKeys(k, bestKey) < 0) {
            best = candidate;
            bestKey = k;
          }
        }
      });
      if (plain && takesOrShort(best)) {
        level.variantWays.forEach((variant, v) => {
          const run = keptWay(G, level.practice(mode, variant), reference, true);
          run.level = i;
          run.levelStructure = level.structure;
          const candidate = scored(run);
          const k = [...candidate.rank.slice(0, 7), v, candidate.score[3]];
          if (compareKeys(k, bestKey) < 0) {
            best = candidate;
            bestKey = k;
          }
        });
      }
      if (st === null || compareKeys(bestKey, key) < 0) {
        st = best;
        key = bestKey;
      }
      if (!(best.breach?.floorHalf > 0)) break;
      fuller ??= best;
    }
    if (reference !== null) focusLimited(G, st, reference, wider);
    if (st.level > 0) st.structureFindings = practiceLimited(st.levelStructure.findings, fuller, st);
    return st;
  };
  // A muscle focus whose chosen plan still takes a floor the reference meets or leaves a focus muscle below its
  // reference volume (no feasible way of any mode keeps them, then) is chosen again with the kept way in the
  // reference's order among the ways (R-06-047, R-06-048; D-101): a session whose focus exercise, put first (2.10 step
  // 1), costs time the reference filled keeps the order of the plan without the focus, so the focus gives up that slot
  // rather than a floor or its own volume. A plan that only deepens a shortfall the reference has keeps its focus's
  // slots.
  let best = choose((mode) => runWays(mode));
  if (reference !== null && G.perf === null && takesOrShort(best)) best = choose((mode) => runWays(mode, true));
  relax(G, best);
  best.smallestCount = count.mode === 'auto' ? Math.max(count.smallest, best.levelStructure?.kStruct ?? 0, floorRaised(best) ? structuralMax(best) : 0) : count.smallest;
  return best;
}

// Whether a state leaves a muscle below its floor for a cause other than time (the fill's record of its last refusal).
function floorShortBeyondTime(G, st) {
  return st.goal.order.some((m) => weeklyHalf(st, m) < G.bands.get(m).floor && st.causes.get(m) !== 'time');
}

// The structure findings of a limited practice (`allocate`): the level's own, with the floors the fuller practice
// would have taken below the reference added to its `FOCUS_LIMITED` {entryId} (`floors`: the muscles whose floors the
// plan keeps by locking fewer exposures).
function practiceLimited(findings, fuller, st) {
  const lost = new Set(st.breach?.floors ?? []);
  const floors = (fuller?.breach?.floors ?? []).filter((m) => !lost.has(m));
  return findings.map((f) => (f.code === 'FOCUS_LIMITED' && f.scope.entryId !== undefined && floors.length > 0 ? { ...f, scope: { ...f.scope }, params: { ...f.params, floors: [...floors] } } : f));
}

const BARE = new WeakMap();

// The generator context of the profile without a performance focus (`allocate`'s reference for one): no focus or
// assistance muscle and no lift, so the structure holds no locked exposure or close variant, the push and pull anchors
// alternate as a plan without the focus picks them, and the lift, where the selection key chooses it, pairs as any
// exercise does (layout.mjs `isPerf`).
function withoutPerformance(G) {
  if (!BARE.has(G)) {
    const bare = Object.create(withoutFocus(G));
    bare.perf = null;
    BARE.set(G, bare);
  }
  return BARE.get(G);
}

// The structure generate.mjs would build for a context: the first of the four push and pull alternations with the
// smallest key (generator.md 2.4 step 2).
function plainBase(ctx) {
  let base = null;
  for (const [push, pull] of [[true, true], [true, false], [false, true], [false, false]]) {
    const built = buildStructure(ctx, ctx.pool, chooseSplit(ctx), { push, pull });
    if (base === null || compareKeys(built.key, base.key) < 0) base = built;
  }
  return base;
}

// The "Fewer sets" restructure (D-083; Stage 6 finding p3-advanced/closeout/N17; generator input `restructure.trimSets`,
// which the caller gives with `holdVolume` and the plan's set counts pinned): sets are its one time lever. Every
// exercise of the structure stays in its session (fit-the-minimum trims working sets evenly and drops nothing,
// `trimToFit`), and the layout pairs no exercise of its own: only the pairs the caller forces (`overrides.forcePair`,
// the plan's current pairs) are kept. `generate.mjs` carries the input's `restructure` as given (`G.input`); only
// `true` turns the mode on.
function trimsSets(G) {
  return G.input?.restructure?.trimSets === true;
}

// The rest modes "Fewer sets" runs, in order: the plan's own first, the one in which the structure at its pinned set
// counts fits the cap's budget at the estimate (default rests, else the low end of every rest range; default rests
// when neither does), so a plan the build laid out at default rests keeps them and only its sets change, and one the
// build needed low rests for is not given longer rests that more cuts would pay for (at a pace of 1 it then lays out
// as it is, and is not offered); then low rests, only when trimming to `sets.min` cannot fit the cap's budget. The
// first mode that fits wins, so a shortfall the trimmed sets leave is the user's trade-off to weigh, never a reason to
// shorten rests behind the option's name.
function trimModes(G, structure, count) {
  const fitsAsIs = (mode) => {
    const st = startMode(G, structure, count, mode);
    return st.sessions.every((s) => estimate(G, st, s) <= G.budgetSec);
  };
  return fitsAsIs(0) || !fitsAsIs(2) ? [0, 2] : [2];
}

// A restructure that holds the volume (`G.holdVolume`, generator input `restructure.holdVolume`; Stage 6 p3 N8) adds no
// set and no exercise beyond the structure: no focus room, no water-filling, no top-up. The time a superset or a
// dropped exercise frees stays as margin, so a layout offered because sessions run long shortens them instead of
// refilling the time; only fit-the-minimum still drops what the cap needs. `order`: `first` makes the focus room
// before fit-the-minimum, `after` once the floors are placed (`fill`), `reference` allocates the structure as the
// profile without the focus would be (`plainGoal`; `allocate`).
function runMode(G, structure, count, mode, order = 'first', variant = 'add', raise = false) {
  const st = startMode(G, structure, count, mode);
  st.raise = raise;
  if (order === 'reference') st.goal = plainGoal(G);
  if (variant === 'swap') swapVolume(G, st);
  if (variant === 'none') {
    for (const s of st.sessions) {
      s.slots = s.slots.filter((x) => !isVariant(x));
      assignWarmups(G, s);
    }
  }
  // "Fewer sets" never adds a set either, so it holds the volume whether or not the caller says so.
  const hold = G.holdVolume || trimsSets(G);
  if (!hold && order === 'first') focusRoom(G, st);
  st.ok = fitMinimum(G, st);
  if (st.ok && !hold) {
    fill(G, st, true, order === 'after');
    if (st.exact) {
      topUp(G, st);
      fill(G, st, false);
    }
  }
  overCount(st, count);
  return st;
}

// The close-variant slot of a performance focus placed with the structure (structure.mjs `placePerfVariant`).
function isVariant(slot) {
  return slot.type === 'focus' && slot.lock?.kind === 'perfVariant';
}

// The close variant takes the place of the lift on its volume exposure (`perfVolume`): that slot holds the variant's
// entry, prescribed as the volume exposure (a double-progression track at `sets.perfVolumeStart`), and the variant's own
// slot goes, so the lift's family keeps its sessions and the plan its time. False, changing nothing, when the state has
// no variant slot or no volume exposure that allows the variant and does not already hold it.
function swapVolume(G, st) {
  const variant = st.sessions.flatMap((s) => s.slots).find(isVariant);
  if (variant === undefined) return false;
  for (const session of st.sessions) {
    const at = session.slots.findIndex((x) => x.lock?.kind === 'perfVolume');
    if (at < 0) continue;
    const volume = session.slots[at];
    const entry = variant.entry;
    if (!entry.muscles.primary.every((m) => session.allowed === null || session.allowed.has(m)) || session.slots.some((x) => x !== variant && x.entry.id === entry.id)) continue;
    const slot = makeSlot(G, session, entry, prescribeSlot(G, entry, { lock: volume.lock }), { type: volume.type, anchor: volume.anchor, muscle: volume.muscle, reason: volume.reason, pinned: volume.pinned, lock: volume.lock }, [volume.entry.id, ...variant.alternatives].filter((id) => id !== entry.id).slice(0, 3), 'lock', volume.uid);
    slot.rest = volume.rest === volume.rx.restLow ? slot.rx.restLow : slot.rx.restDefault;
    session.slots[at] = slot;
    for (const s of st.sessions) {
      s.slots = s.slots.filter((x) => x !== variant);
      assignWarmups(G, s);
    }
    return true;
  }
  return false;
}

// A time mode's fresh copy of the structure: its rests (the low end of every range in modes 2, 4 and 6) and warm-ups;
// engine-made pairs in modes 1 to 6 when the profile allows them, never under "Fewer sets": in exercise order in modes
// 1 and 2, out-of-order ones too in the escalation modes (`PAIRING`, D-092).
function startMode(G, structure, count, mode) {
  const st = cloneState(structure);
  st.mode = mode;
  st.supersets = mode >= 1 && G.supersets !== 'no' && !trimsSets(G);
  st.pairing = PAIRING[mode] ?? 'inOrder';
  st.lowRest = LOW_REST_MODES.has(mode);
  st.caps = count.caps;
  st.exact = count.exact;
  st.findings = [];
  st.causes = new Map();
  st.goal = focusGoal(G);
  for (const s of st.sessions) {
    for (const slot of s.slots) slot.rest = st.lowRest ? slot.rx.restLow : slot.rx.restDefault;
    assignWarmups(G, s);
  }
  return st;
}

// DESIGN.md C6 classifies the final plan: with N at least the largest number of anchor and rotation slots in a session,
// a session above N is MUST_INCLUDE_OVER_COUNT; below it, the COUNT_TOO_SMALL of countCaps. The keep-N trim and the
// time drops can bring a structure that needed more than N down to N such slots, so it is read after them.
function overCount(st, count) {
  if (count.mode !== 'agreed') return;
  const N = count.requested;
  const structural = Math.max(0, ...st.sessions.map((s) => s.slots.filter((x) => STRUCTURAL_TYPES.has(x.type)).length));
  if (N < structural) return;
  for (const s of st.sessions) {
    if (s.slots.length > N) st.findings.push(finding('MUST_INCLUDE_OVER_COUNT', 'decision', { session: s.key }, { count: s.slots.length, agreed: N }));
  }
}

function cloneState(structure) {
  const sessions = structure.sessions.map((s) => ({
    ...s,
    slots: s.slots.map((x) => ({ ...x, modifications: [...x.modifications], alternatives: [...x.alternatives], warmups: x.warmups.map((w) => [...w]) })),
  }));
  const usage = new Map([...structure.usage].map(([family, byEntry]) => [family, new Map([...byEntry].map(([id, set]) => [id, new Set(set)]))]));
  return { sessions, usage, uid: { uid: structure.uid } };
}

// What the water-filling fills (`st.goal`): `order` the muscles in fill order, `focused` the focus and assistance
// muscles (L0 first, L1, the room of the balance check and the beyond-the-cap opening for a target), `ranked` the
// muscles the agreed-count top-up ranks, `target` a muscle's target in half-sets. The plan's own goal reads the bands
// of the profile (generate.mjs `bandsOf`).
function focusGoal(G) {
  return {
    order: G.fillOrder,
    focused: G.fillOrder.filter((m) => G.focusMuscles.includes(m) || G.assistMuscles.includes(m)),
    ranked: G.checked,
    target: (m) => G.bands.get(m).target,
  };
}

// The goal of the reference allocation of a focus plan (`allocate`): the profile without the focus, as generate.mjs
// `bandsOf` sets its targets (generator.md 2.1 step 3): every major muscle the plan bands, in priority order, to the
// target of the goal anchor (lean, else mass, else strength; the conservative anchor for a conservative profile;
// high lower-body cardio caps the lower-body muscles' position), with the same floors and ceilings. A minor muscle that
// only the focus bands has no goal here, as it has no band without the focus.
function plainGoal(G) {
  const R = G.R;
  const anchors = R.get('volume.goalAnchor');
  const cons = R.get('volume.conservative');
  const goals = new Set(G.goals);
  const anchor = G.conservative ? cons.anchor : goals.has('lean') ? anchors.lean : goals.has('mass') ? anchors.mass : anchors.strength;
  const cardio = G.profile.lifestyle?.cardio === 'high_lower_body';
  const cardioPosition = R.get('volume.cardioLowerBodyPosition');
  const [lo, hi] = R.get('volume.bands')[G.bandLevel];
  const multiplier = R.get('volume.bandFloorMultiplier');
  const floorFactor = G.medical ? cons.medicalFloorFactor : 1;
  const order = G.checked.filter((m) => G.ix.muscles.get(m)?.role === 'major');
  const targets = new Map();
  for (const m of order) {
    const position = cardio && CARDIO_LOWER.has(m) && cardioPosition < anchor ? cardioPosition : anchor;
    const floor = lo * (multiplier[G.ix.muscles.get(m)?.volumeTier ?? 'large'] ?? 1) * floorFactor;
    targets.set(m, Math.round(2 * (floor + position * (hi - floor))));
  }
  return { order, focused: [], ranked: order, target: (m) => targets.get(m) ?? 0 };
}

const PLAIN = new WeakMap();

// The generator context of the profile without the focus (the reference allocation, `allocate`): no focus or
// assistance muscle, so no exercise is promoted to the focus's slot in the order key (layout.mjs `orderClasses`), the
// pairs and session times are those of the plan without the focus, and the structure built in it places no rotation
// slot focus first. A performance focus stays: its locks are the structure's (`allocate`).
function withoutFocus(G) {
  if (!PLAIN.has(G)) {
    const plain = Object.create(G);
    plain.focusMuscles = [];
    plain.assistMuscles = [];
    PLAIN.set(G, plain);
  }
  return PLAIN.get(G);
}

// A copy of an allocation state that the kept way can change without touching the reference.
function cloneRun(st) {
  const copy = cloneState({ sessions: st.sessions, usage: st.usage, uid: st.uid.uid });
  return {
    ...copy,
    mode: st.mode,
    supersets: st.supersets,
    pairing: st.pairing,
    lowRest: st.lowRest,
    caps: st.caps,
    exact: st.exact,
    findings: st.findings.map((f) => ({ ...f, scope: { ...f.scope }, params: { ...f.params } })),
    causes: new Map(st.causes),
    ok: st.ok,
    goal: st.goal,
  };
}

// The kept way of a focus plan (`allocate`; R-06-047, R-06-048, R-06-011): a mode's reference allocation (`base`, the
// profile without the focus) with the plan's own goal. Every muscle outside the focus keeps its maintenance target, so
// what the reference gave it above that goes back (`trimSurplus`); the focus room and L1 grow the focus and
// assistance muscles into the time and the free slots that leaves; the focus shift (`shiftToFocus`) moves to a focus
// muscle still below its target the sets other exercises can spare; and L2 fills any target still open. No step brings
// a muscle outside the focus below its target or a focus or assistance muscle below its floor or its volume in the
// reference the plan keeps (`reference`), so the way from that reference's own mode keeps it by construction, unless
// the plan's order (the focus exercise first, 2.10 step 1) costs a session time the reference filled. Such a session
// gives back time within the reference's bounds (`shedForLayout`), else below the focus's reference volume, and what
// still does not fit goes to fit-the-minimum. `plain` (a muscle focus whose plan would otherwise take a floor the
// reference meets or leave a focus muscle below its reference volume, `allocate`; R-06-047, R-06-048): a session that
// does not fit within the reference's bounds keeps its sets and the order of the plan without the focus (`plainOrder`:
// its focus exercise is not promoted, layout.mjs `orderedSlots`), so it fits as the reference does and no floor or
// focus volume pays for the focus's slot; `FOCUS_LIMITED` `order` names it.
function keptWay(G, base, reference, plain = false) {
  const st = cloneRun(base);
  st.goal = focusGoal(G);
  if (!st.ok) return st;
  for (const session of st.sessions) assignWarmups(G, session);
  trimSurplus(G, st);
  for (const session of st.sessions) {
    if (fits(G, st, session)) continue;
    if (!plain) {
      shedForLayout(G, st, session, reference);
      continue;
    }
    const sets = session.slots.map((x) => x.sets);
    shedForLayout(G, st, session, reference, 0);
    if (fits(G, st, session)) continue;
    session.slots.forEach((x, i) => {
      x.sets = sets[i];
    });
    session.plainOrder = true;
    assignWarmups(G, session);
  }
  if (!st.sessions.every((s) => fits(G, st, s))) st.ok = fitMinimum(G, st);
  if (!st.ok) return st;
  focusRoom(G, st);
  water(G, st, 'L1', !st.exact, st.goal.focused);
  shiftToFocus(G, st, reference);
  water(G, st, 'L2', !st.exact);
  return st;
}

// The reference is laid out as the plan without the focus; the plan's own layout puts a focus exercise first (2.10 step
// 1), which can change the pairs and warm-ups and so lengthen a session the reference filled to its budget. Such a
// session gives back time one set at a time, from an exercise that is no fixed main lift and keeps `sets.min`: first
// where every muscle it trains stays at or above its reference bound (a muscle outside the focus the smaller of its
// floor and its reference volume, a focus or assistance muscle the larger of its floor and its reference volume), then
// where only a focus or assistance muscle goes below its reference volume, never below the smaller of its floor and
// that volume; the larger time
// saving first, then the later created; each only while every checked muscle stays trained where it was and every
// passing balance check passes. So the focus's own slot is paid for from the focus before any floor (R-06-047), and
// the plan says so (`FOCUS_LIMITED` with `without`). What still does not fit goes to fit-the-minimum. `maxTier` 0 sheds
// only within every reference bound (the kept way in the reference's order, `keptWay` with `plain`).
function shedForLayout(G, st, session, reference, maxTier = 1) {
  const focused = st.goal.focused;
  const before = guardState(G, st);
  const bound = (p, tier) => {
    const floor = G.bands.get(p).floor;
    const was = weeklyHalf(reference, p);
    return focused.includes(p) && tier === 0 ? Math.max(floor, was) : Math.min(floor, was);
  };
  while (!fits(G, st, session)) {
    const now = estimate(G, st, session);
    const options = [];
    for (const x of session.slots) {
      if (x.fixed || x.sets <= G.setsMin) continue;
      const banded = bandedOf(G, x.entry);
      const tier = [0, 1].find((t) => t <= maxTier && banded.every((p) => weeklyHalf(st, p) - weightOf(x.entry, p) >= bound(p, t)));
      if (tier === undefined) continue;
      x.sets -= 1;
      const kept = trainedKept(G, st, before) && balanceKept(G, st, before);
      const saving = now - estimate(G, st, session);
      x.sets += 1;
      if (kept && saving > 0) options.push({ x, key: [tier, -saving, -x.uid] });
    }
    if (options.length === 0) return;
    options.sort((a, b) => compareKeys(a.key, b.key));
    options[0].x.sets -= 1;
  }
}

// The focus shift of the kept way: while a focus or assistance muscle is below its target, it takes, as the floors
// do after L2 (`reclaim`, `moveFor`), the sets of other exercises in a session where one of its own exercises could
// take a set, one at a time, from exercises that do not train it, each only while every muscle outside the focus stays
// at or above its target (a muscle focus: its floor) and every other focus or assistance muscle at or above its floor
// and its reference volume, until its own exercise there takes a set; a move that ends in no set is undone. So the
// focus takes the maintenance muscles' surplus and the indirect work it does not need (a press set that gives the
// triceps half a set gives the biceps a whole one), never a floor or another focus muscle's reference volume.
function shiftToFocus(G, st, reference) {
  const focused = st.goal.focused;
  const keep = (p) => (focused.includes(p) ? Math.max(G.bands.get(p).floor, weeklyHalf(reference, p)) : st.goal.target(p));
  const worth = () => focused.reduce((n, p) => n + weeklyHalf(st, p), 0);
  for (;;) {
    let progress = false;
    for (const m of focused) {
      if (weeklyHalf(st, m) < st.goal.target(m) && moveFor(G, st, m, keep, worth)) progress = true;
    }
    if (!progress) return;
  }
}

// The half-sets below their targets of the muscles a state's goal fills (the reference's score, `allocate`).
function targetShortfall(st) {
  let n = 0;
  for (const m of st.goal.order) n += Math.max(0, st.goal.target(m) - weeklyHalf(st, m));
  return n;
}

// The maintenance trim of the kept way: while an exercise that trains no focus or assistance muscle, is no fixed main
// lift and is not pinned holds volume that every banded muscle it trains can spare without falling below its target
// (a muscle outside a muscle focus: its floor), it gives it back: the whole exercise when the fill opened it (`volume`
// or `count`) and the agreed count is not exact, which frees its slot, else one set above `sets.min`. Whole exercises
// first, then the exercise whose banded muscles stand furthest above their targets, then the most sets, then the latest
// created; each only while every checked muscle stays trained in the sessions it was (`volume.trainedMin`), every
// balance check that passed still passes and the session still fits.
function trimSurplus(G, st) {
  const focused = st.goal.focused;
  const before = guardState(G, st);
  const blocked = new Set();
  for (;;) {
    const options = [];
    for (const session of st.sessions) {
      for (const x of session.slots) {
        if (x.fixed || x.pinned || blocked.has(x) || focused.some((m) => weightOf(x.entry, m) > 0)) continue;
        const banded = bandedOf(G, x.entry);
        if (banded.length === 0) continue;
        const spare = (n) => banded.every((p) => weeklyHalf(st, p) - n * weightOf(x.entry, p) >= st.goal.target(p));
        const whole = !st.exact && FILL_TYPES.has(x.type) && spare(x.sets);
        if (!whole && !(x.sets > G.setsMin && spare(1))) continue;
        const surplus = Math.min(...banded.map((p) => weeklyHalf(st, p) - st.goal.target(p)));
        options.push({ x, session, whole, key: [whole ? 0 : 1, -surplus, -x.sets, -x.uid] });
      }
    }
    if (options.length === 0) return;
    options.sort((a, b) => compareKeys(a.key, b.key));
    const { x, session, whole } = options[0];
    const at = session.slots.indexOf(x);
    const was = estimate(G, st, session);
    if (whole) {
      session.slots.splice(at, 1);
      assignWarmups(G, session);
    } else {
      x.sets -= 1;
    }
    if (trainedKept(G, st, before) && balanceKept(G, st, before) && (fits(G, st, session) || estimate(G, st, session) < was)) {
      if (whole && x.muscle) st.usage.get(x.muscle)?.get(x.entry.id)?.delete(session.index);
      continue;
    }
    if (whole) {
      session.slots.splice(at, 0, x);
      assignWarmups(G, session);
    } else {
      x.sets += 1;
    }
    blocked.add(x);
  }
}

// How a way of serving the focus falls short of the reference (`allocate`): the muscles outside the focus whose floor
// the reference meets and the way does not (`floors`, with the half-sets short, `floorHalf`); the half-sets by which
// the focus and assistance muscles end below their reference volumes (`focusHalf`); and, for a muscle focus, the
// half-sets by which it deepens a shortfall the reference has below a floor (`deeperHalf`); null when it keeps all
// three. A performance focus's assistance floors come first where the cap cannot hold every floor the reference misses
// (`fill`, Stage 6 P2-02: the shortfall lands outside the focus lift's helpers), so that deepening is not counted. A
// performance focus is judged against the plan without its practice (`withoutPerformance`), so a floor of its own
// focus or assistance muscles that this plan meets and the way does not is a floor taken too (the lift's exposures
// can cost the time its helpers' floors need), counted in `floors`; their volume (`focusHalf`) is judged against the
// practice without the focus's targets (`practice`).
function breachOf(G, reference, st, practice = reference) {
  const focused = focusGoal(G).focused;
  const floors = [];
  let floorHalf = 0;
  let focusHalf = 0;
  let deeperHalf = 0;
  for (const m of G.checked) {
    const was = weeklyHalf(reference, m);
    const now = weeklyHalf(st, m);
    const floor = G.bands.get(m).floor;
    if (focused.includes(m)) {
      focusHalf += Math.max(0, weeklyHalf(practice, m) - now);
      if (G.perf !== null && was >= floor && now < floor) {
        floors.push(m);
        floorHalf += floor - now;
      }
    } else if (was >= floor && now < floor) {
      floors.push(m);
      floorHalf += floor - now;
    } else if (G.perf === null && now < Math.min(floor, was)) {
      deeperHalf += Math.min(floor, was) - now;
    }
  }
  return floors.length > 0 || focusHalf > 0 || deeperHalf > 0 ? { floors, floorHalf, focusHalf, deeperHalf } : null;
}

// `FOCUS_LIMITED` {muscle} (trade-off; R-06-047, R-06-048), with the muscle's sets and target, for each focus or
// assistance muscle: held below its target where a way that cut a floor would have given it more (`floors`: the
// muscles whose floors the plan keeps); kept below its volume without the focus (`without`: that volume); or, when no
// way could keep the floors the plan without the focus meets, every one (`takes`: the muscles the plan holds below them).
// The last two come from the focus's own slot at the front of its sessions (the layout puts it first, 2.10 step 1),
// whose time no muscle outside the focus could give. `order`: the sessions holding an exercise for the muscle that keep
// the order of the plan without the focus (`keptWay` with `plain`), where that slot would have cost a floor or the
// focus's own volume.
function focusLimited(G, st, reference, wider) {
  const takes = st.breach?.floors ?? [];
  for (const m of focusGoal(G).focused) {
    const half = weeklyHalf(st, m);
    const band = G.bands.get(m);
    const params = { sets: half / 2, target: band.target / 2 };
    if (half < band.target && wider !== null && wider.st !== st && weeklyHalf(wider.st, m) > half) params.floors = [...wider.floors];
    if (half < weeklyHalf(reference, m)) params.without = weeklyHalf(reference, m) / 2;
    if (takes.length > 0) params.takes = [...takes];
    const order = st.sessions.filter((s) => s.plainOrder === true && s.slots.some((x) => listOf(x.entry.muscles?.primary).includes(m))).map((s) => s.key);
    if (order.length > 0) params.order = order;
    if (params.floors || params.without !== undefined || params.takes || params.order) st.findings.push(finding('FOCUS_LIMITED', 'tradeoff', { muscle: m }, params));
  }
}

function estimate(G, st, session) {
  return sessionTime(G, session, pairsFor(G, session, st.supersets, G.P, st.pairing));
}

// A session fits when its estimate is within the fit budget: the budget of the cap (generator.md 2.1 step 5), divided
// by the lifter's logged pace in a restructure that fits it (`G.fitSec`, generator input `restructure.pace`, at least 1;
// Stage 6 p3 N8), so the layout fits the cap at the pace the lifter really trains at.
function fits(G, st, session) {
  return estimate(G, st, session) <= G.fitSec;
}

function weeklyHalf(st, m) {
  let half = 0;
  for (const s of st.sessions) half += sessionHalf(s, m);
  return half;
}

function directSets(session, m) {
  let n = 0;
  for (const x of session.slots) if (creditedPrimaries(x.entry).includes(m)) n += x.sets;
  return n;
}

function wouldZero(G, sessions, slot) {
  return zeroedBy(G, sessions, slot).length > 0;
}

function bandedOf(G, entry) {
  const out = [];
  for (const m of [...creditedPrimaries(entry), ...creditedSecondaries(entry)]) {
    const band = G.bands.get(m);
    if (band && band.ceiling !== null && !out.includes(m)) out.push(m);
  }
  return out;
}

function sides(G, st) {
  const out = { push: 0, pull: 0, knee: 0, hip: 0 };
  for (const s of st.sessions) {
    for (const x of s.slots) {
      const side = hardSetsOf(x.entry) ? G.ix.patterns.get(x.entry.movementPattern)?.side : null;
      if (SIDES.includes(side)) out[side] += x.sets;
    }
  }
  return out;
}

function excess(x, y, [n, d], slack) {
  return d * x - Math.max(d * (y + slack), n * y);
}

function balanceState(G, sideSets, check) {
  const [a, b, aOverB, bOverA] = CHECKS[check];
  const ratios = G.R.get('balance.ratios');
  const slack = G.R.get('balance.slack');
  const x = sideSets[a];
  const y = sideSets[b];
  if (x === 0 && y === 0) return { fails: false, deficient: null };
  const fails = excess(x, y, ratios[aOverB], slack) > 0 || excess(y, x, ratios[bOverA], slack) > 0;
  return { fails, deficient: x < y ? a : b };
}

function steerable(G, side) {
  return side !== null && !G.restrictedSides.has(side) && !G.emptySides.has(side);
}

function balanceWorse(G, st, entry, added = 1) {
  const side = hardSetsOf(entry) ? G.ix.patterns.get(entry.movementPattern)?.side : null;
  if (!SIDES.includes(side)) return false;
  const s = sides(G, st);
  const ratios = G.R.get('balance.ratios');
  const slack = G.R.get('balance.slack');
  for (const [a, b, aOverB, bOverA] of Object.values(CHECKS)) {
    if (side !== a && side !== b) continue;
    const other = side === a ? b : a;
    if (!steerable(G, other)) continue;
    const ratio = side === a ? ratios[aOverB] : ratios[bOverA];
    if (excess(s[side] + added, s[other], ratio, slack) > 0) return true;
  }
  return false;
}

// generator.md 2.9 Grow, guard `sets`: an exercise is at its maximum at `sets.max`; an entry of high systemic fatigue
// (database `fatigue` high: the barbell back, front and box squats, the conventional, sumo and trap-bar deadlifts, the
// walking lunge, the sled push) already at the plan's main-lift set count (`sets.main`, less the conservative delta;
// G.setsMain) is held there (`fatigueHeld`), so an unlocked heavy lift gets no more working sets than the same lift
// gets as a strength main lift while the fill can take the muscle's volume from lower-fatigue exercises or a new one
// (BRIEF §5 systemic fatigue cost, §6 "volume only where it pays"; Stage 6 P3-10: a deadlift grown to 5 sets during a
// cut). Only to reach a floor, when nothing else can, does it grow past (`act`'s last resort).
function fatigueHeld(G, slot) {
  return slot.entry.fatigue === 'high' && slot.sets >= G.setsMain && slot.sets < G.setsMax;
}

function refusal(G, st, slot, balanceGuard, holdFatigue = true) {
  if (slot.fixed || slot.sets >= G.setsMax || (holdFatigue && fatigueHeld(G, slot))) return 'sets';
  const entry = slot.entry;
  for (const m of bandedOf(G, entry)) if (weeklyHalf(st, m) + weightOf(entry, m) > G.bands.get(m).ceiling) return 'ceiling';
  const session = st.sessions[slot.session];
  for (const p of creditedPrimaries(entry)) if (directSets(session, p) + 1 > G.sessionDirectCap) return 'session_cap';
  slot.sets += 1;
  const t = estimate(G, st, session);
  slot.sets -= 1;
  if (t > G.fitSec) return 'time';
  if (balanceGuard && balanceWorse(G, st, entry)) return 'balance';
  return null;
}

// The admission test of generator.md 2.9 step 3 for an exercise added after the structure (focus room, Open, top-up):
// every banded muscle it trains stays within its ceiling, none of its primary muscles passes `sessionDirectCap` in the
// session, the session still fits and, in L1 and L2 (`balanceGuard`), it does not make a steerable T9 check fail by
// more, as the Grow guard of those levels refuses a set. Open needs no other gate: the test reads every muscle and
// side the new exercise touches, so a refusal that came from another muscle of a candidate (a row refused because upper
// back is at its ceiling, when biceps need sets) never keeps a direct exercise for the muscle out (Stage 6 P7-05).
function admission(G, st, session, entry, kind, balanceGuard = false) {
  const slot = makeSlot(G, session, entry, prescribeSlot(G, entry, { lock: null }), { type: kind, reason: kind, muscle: null, anchor: null, pinned: false, lock: null }, [], 'only', st.uid.uid);
  const n = slot.sets;
  for (const m of bandedOf(G, entry)) if (weeklyHalf(st, m) + n * weightOf(entry, m) > G.bands.get(m).ceiling) return 'ceiling';
  for (const p of creditedPrimaries(entry)) if (directSets(session, p) + n > G.sessionDirectCap) return 'session_cap';
  if (balanceGuard && balanceWorse(G, st, entry, n)) return 'balance';
  slot.rest = st.lowRest ? slot.rx.restLow : slot.rx.restDefault;
  session.slots.push(slot);
  assignWarmups(G, session);
  const t = estimate(G, st, session);
  session.slots.pop();
  assignWarmups(G, session);
  return t > G.fitSec ? 'time' : null;
}

function addAdmitted(G, st, session, m, kind, reasons, balanceGuard = false, type = kind) {
  let tried = false;
  const choice = chooseMuscle(G, G.pool, session, m, st.usage, (entry) => {
    if (tried) return false;
    tried = true;
    const r = admission(G, st, session, entry, kind, balanceGuard);
    if (r !== null) reasons?.add(r);
    return r === null;
  });
  if (choice === null) return null;
  const slot = addSlot(G, session, choice, { type, muscle: m, reason: kind }, st.usage, st.uid);
  slot.rest = st.lowRest ? slot.rx.restLow : slot.rx.restDefault;
  assignWarmups(G, session);
  return slot;
}

function positions(G, session) {
  return new Map(orderedSlots(G, session).map((x, i) => [x, i]));
}

// A session has a free slot below its count: the agreed or engine-chosen count of `countCaps`, or, once a floor took an
// exercise beyond the engine-chosen count (`openBeyondCount`), the plan's smallest count that raise made, which every
// session may hold as it may hold the structure's (generator.md 2.6).
function hasFreeSlot(st, session) {
  const cap = floorRaised(st) ? Math.max(st.caps[session.index], structuralMax(st)) : st.caps[session.index];
  return session.slots.length < cap;
}

// Whether a floor holds an exercise beyond the engine-chosen count (`openBeyondCount`).
function floorRaised(st) {
  return !st.exact && st.sessions.some((s) => s.slots.some((x) => x.reason === 'floor'));
}

// Focus room (generator.md 2.9 step 1), made before fit-the-minimum, once every floor is placed (L0 and LB) and before
// L1, or in the kept way once the maintenance trim has given back the reference's surplus, so the way that keeps the
// reference's floors wins (BRIEF §6 Balance: "do not let a focus area crowd out everything else"; R-06-047; `allocate`
// runs all three): for each focus muscle and each session with a free slot that may train it but holds no exercise with
// it as a primary whose sets may grow, one exercise for it (reason `focus`) if it passes the admission test. A
// performance focus's close variant is placed with the structure (structure.mjs `placePerfVariant`, R-06-051).
function focusRoom(G, st) {
  for (const m of G.focusMuscles) {
    for (const session of st.sessions) {
      if (!hasFreeSlot(st, session)) continue;
      if (muscleCandidates(G, G.pool, session, m).length === 0) continue;
      if (session.slots.some((x) => creditedPrimaries(x.entry).includes(m) && !x.fixed)) continue;
      addAdmitted(G, st, session, m, 'focus', null);
    }
  }
}

// Fit the minimum (generator.md 2.9 step 2), session by session: while the session does not fit, one set off its fixed
// main lift above `sets.min` whose cut saves the most time; else drop one rotation, flex or count exercise by `[reason
// rank, loved last, the largest time saving, the latest created]`, never one whose removal would leave a checked major
// muscle at zero. An exercise the user loves is a stated preference (BRIEF §1 rank 3, §7 question 10), which outranks
// the time a drop saves (rank 4) among slots of one reason (Stage 6 P4-05: a loved exercise gave way to a filler of the
// same standing). Only when nothing else can go does it drop a pinned exercise that holds no anchor and is not a
// must-include (an `overrides.pin` placed in an extra slot, structure.mjs `placePinned`) by `[loved last, the largest
// time saving, the latest created]`, under the same never-zero guard: a pin is a stated preference or, at a
// restructure, the continuity of an exercise the plan already holds (GeneratorApi's `pinned`), and the time cap, a hard
// constraint, outranks both (BRIEF §1 ranks 2 and 3; §6 "the time cap wins unless the user decides otherwise"), so the
// session keeps its cap with the drop as a decision (`COUNT_REDUCED`, its `params.pinned` naming the dropped entries)
// and the cap options (2.12) keep the pin at a longer cap, where the session was CAP_TOO_SHORT before (Stage 6
// p7-local-only: a check-in that shortened the cap from 45 to 40 minutes found no layout within 40, because every
// continuing exercise was pinned and none could go, while a fresh build fits). The anchors, pinned or locked, and the
// must-includes stay. A session that cannot fit even so is restored to its structure (its drops and main-set cuts
// undone) and reports `CAP_TOO_SHORT` for that session alone, so a hopeless session's drops never thin the other
// sessions or the cap options. The "Fewer sets" restructure (`trimsSets`, D-083) only trims sets (`trimToFit`): it
// drops no exercise and cuts no main lift first.
function fitMinimum(G, st) {
  let ok = true;
  for (const session of st.sessions) {
    if (fits(G, st, session)) continue;
    const saved = session.slots.map((x) => ({ slot: x, sets: x.sets }));
    let dropped = 0;
    const pinned = [];
    let feasible = true;
    while (!fits(G, st, session)) {
      const before = estimate(G, st, session);
      if (trimsSets(G)) {
        if (trimToFit(G, st, session, before)) continue;
        feasible = false;
        break;
      }
      const mains = session.slots.filter((x) => x.fixed && x.rx.mainSets !== null && x.sets > G.setsMin);
      if (mains.length > 0) {
        const saving = (x) => {
          x.sets -= 1;
          const t = estimate(G, st, session);
          x.sets += 1;
          return before - t;
        };
        mains.sort((a, b) => saving(b) - saving(a) || a.uid - b.uid);
        mains[0].sets -= 1;
        continue;
      }
      const saving = (x) => {
        const i = session.slots.indexOf(x);
        session.slots.splice(i, 1);
        assignWarmups(G, session);
        const t = estimate(G, st, session);
        session.slots.splice(i, 0, x);
        assignWarmups(G, session);
        return before - t;
      };
      const drop = (x) => {
        session.slots.splice(session.slots.indexOf(x), 1);
        assignWarmups(G, session);
        dropped += 1;
      };
      const options = session.slots.filter((x) => DROPPABLE.has(x.type) && !x.pinned && !wouldZero(G, st.sessions, x));
      if (options.length > 0) {
        const ranked = options.map((x) => ({ x, key: [DROP_RANK[x.reason] ?? 0, G.loved.has(x.entry.id) ? 1 : 0, -saving(x), -x.uid] }));
        ranked.sort((a, b) => compareKeys(a.key, b.key));
        drop(ranked[0].x);
        continue;
      }
      const pins = session.slots.filter((x) => x.type === 'pinned' && x.reason === 'pinned' && !wouldZero(G, st.sessions, x));
      if (pins.length > 0) {
        const ranked = pins.map((x) => ({ x, key: [G.loved.has(x.entry.id) ? 1 : 0, -saving(x), -x.uid] }));
        ranked.sort((a, b) => compareKeys(a.key, b.key));
        pinned.push(ranked[0].x.entry.id);
        drop(ranked[0].x);
        continue;
      }
      feasible = false;
      break;
    }
    // At a logged pace (`G.fitSec` below the budget) a session that cannot reach the pace's budget but fits the cap's
    // keeps what it dropped, the closest it comes to the lifter's pace, and says so (`PACE_NOT_MET`, a trade-off).
    if (!feasible && G.fitSec < G.budgetSec && estimate(G, st, session) <= G.budgetSec) {
      st.findings.push(finding('PACE_NOT_MET', 'tradeoff', { session: session.key }, { estimatedSec: estimate(G, st, session), paceBudgetSec: G.fitSec, pace: G.pace }));
      feasible = true;
    }
    if (!feasible) {
      session.slots = saved.map(({ slot, sets }) => {
        slot.sets = sets;
        return slot;
      });
      assignWarmups(G, session);
      st.findings.push(finding('CAP_TOO_SHORT', 'decision', { session: session.key }, { estimatedSec: estimate(G, st, session), budgetSec: G.budgetSec, capMin: G.capMin }));
      ok = false;
    } else if (dropped > 0) {
      const params = { count: session.slots.length, cause: 'time' };
      if (pinned.length > 0) params.pinned = pinned.sort();
      st.findings.push(finding('COUNT_REDUCED', 'decision', { session: session.key }, params));
    }
  }
  return ok;
}

// One step of the "Fewer sets" fit (`trimsSets`, D-083): one working set off the session's exercise that holds the most
// sets above `sets.min` (then the larger time saving, then the later created), so the cut is spread evenly over the
// session and the exercises the structure placed first keep their sets longest; an exercise at or below `sets.min` keeps
// what it has, and none is ever dropped or given a set. False when no exercise of the session can lose a set: the session then keeps its
// trimmed sets with `PACE_NOT_MET` while it fits the cap's own budget, else it is `CAP_TOO_SHORT` as fit-the-minimum
// reports it.
function trimToFit(G, st, session, before) {
  const open = session.slots.filter((x) => x.sets > G.setsMin);
  if (open.length === 0) return false;
  const saving = (x) => {
    x.sets -= 1;
    const t = estimate(G, st, session);
    x.sets += 1;
    return before - t;
  };
  const ranked = open.map((x) => ({ x, key: [-x.sets, -saving(x), -x.uid] }));
  ranked.sort((a, b) => compareKeys(a.key, b.key));
  ranked[0].x.sets -= 1;
  return true;
}

// Water-filling (generator.md 2.9 step 3) of the state's goal (`st.goal`). L0 first brings the focus muscles and a
// performance focus's assistance muscles to their floors, then every muscle to its floor (Stage 6 P2-02: the focus
// lift's helpers before other floors); L1 grows focus and assistance targets only after every floor. A way whose
// focus-first floors take a floor that the plan without the focus meets loses to one that keeps it (`allocate`, the
// reference; R-06-047).
function fill(G, st, open, focusAfter = false) {
  const focused = st.goal.focused;
  if (focused.length > 0) water(G, st, 'L0', open, focused);
  water(G, st, 'L0', open);
  balanceRepair(G, st);
  if (open && focusAfter) focusRoom(G, st);
  water(G, st, 'L1', open, focused);
  water(G, st, 'L2', open);
  reclaim(G, st);
}

// Floors before surpluses (generator.md 2.9 step 3, Stage 6 P8-F02): a muscle the fill left below its floor for time
// takes the time of sets that muscles above their floors hold in the same session. While such a muscle is short, in
// each session where one of its exercises could take a set (sessions holding the least of it first), the sets of other
// exercises there are taken one at a time, the exercise whose banded muscles stand furthest above their targets first
// (then the larger time saving, then the later created), each only while every banded muscle it trains stays at or above
// its floor, no muscle loses a session it was trained in (`volume.trainedMin`), no balance check that passed starts to
// fail, it keeps `sets.min` and is no fixed main lift, until one of the short muscle's exercises there takes a set
// under every Grow guard of L0 (sets, ceiling, session cap, time). A move that does not end in that set is undone, and
// so are all of a muscle's moves when they do not bring it to its floor: sets are taken from other muscles only to
// settle a floor decision, never to narrow one. The muscle keeps the cause `time` only when no such moves fit; the
// water-filling's round-robin otherwise lets a muscle reach its floor early in one session with sets that later fills
// elsewhere make surplus (abs at 15 sets, three exercises at 5, while the arms of upper day A stayed below theirs "for
// time").
function reclaim(G, st) {
  for (const m of st.goal.order) {
    const floor = G.bands.get(m).floor;
    if (!(weeklyHalf(st, m) < floor && st.causes.get(m) === 'time')) continue;
    const sets = new Map(st.sessions.flatMap((s) => s.slots.map((x) => [x, x.sets])));
    const causes = new Map(st.causes);
    while (weeklyHalf(st, m) < floor) {
      if (!moveFor(G, st, m)) break;
    }
    if (weeklyHalf(st, m) < floor) {
      for (const [x, n] of sets) x.sets = n;
      st.causes = causes;
    }
  }
}

// `keep(p)`: the half-sets a muscle p may not fall below by giving a set (its floor; the focus shift's own bounds).
// `worth()`: when given, a move stands only when it raises this sum (the focus shift's total of the focus muscles), so
// two focus muscles never trade the same time back and forth.
function moveFor(G, st, m, keep = (p) => G.bands.get(p).floor, worth = null) {
  const sessions = st.sessions
    .filter((s) => s.slots.some((x) => weightOf(x.entry, m) > 0))
    .sort((a, b) => sessionHalf(a, m) - sessionHalf(b, m) || a.index - b.index);
  for (const session of sessions) {
    const before = guardState(G, st);
    const start = worth === null ? 0 : worth();
    const taken = [];
    for (;;) {
      const gained = growIn(G, st, session, m);
      if (gained !== null) {
        if (!balanceKept(G, st, before) || (worth !== null && worth() <= start)) {
          gained.sets -= 1;
          break;
        }
        // A muscle that gave a set and ends below its target is short of it for time: the session's time went to a
        // floor.
        for (const x of taken) {
          for (const p of bandedOf(G, x.entry)) if (weeklyHalf(st, p) < st.goal.target(p) && !st.causes.has(p)) st.causes.set(p, 'time');
        }
        return true;
      }
      const donor = nextDonor(G, st, session, m, before, keep);
      if (donor === null) break;
      donor.sets -= 1;
      taken.push(donor);
    }
    for (const x of taken) x.sets += 1;
  }
  return false;
}

// One set for m on its best exercise in the session that every L0 Grow guard admits (directly first, then the fewest
// sets, then the order key's position), or null.
function growIn(G, st, session, m) {
  const position = positions(G, session);
  const candidates = session.slots
    .filter((x) => weightOf(x.entry, m) > 0)
    .sort((a, b) => weightOf(b.entry, m) - weightOf(a.entry, m) || a.sets - b.sets || position.get(a) - position.get(b));
  for (const x of candidates) {
    if (refusal(G, st, x, false) === null) {
      x.sets += 1;
      return x;
    }
  }
  return null;
}

// The next set to take for m in the session: from an exercise that does not train m, is no fixed main lift and is
// above `sets.min`, whose banded muscles all stay at or above their bounds without the set (`keep`: their floors, or
// the focus shift's bounds) and whose loss leaves every muscle trained in the sessions it was and no passing balance
// check failing; the exercise whose banded muscles stand furthest above their targets first (the smallest such surplus
// among its muscles), then the larger time saving, then the later created. Null when none may give a set.
function nextDonor(G, st, session, m, before, keep) {
  const options = [];
  const now = estimate(G, st, session);
  for (const x of session.slots) {
    if (x.fixed || x.sets <= G.setsMin || weightOf(x.entry, m) > 0) continue;
    const banded = bandedOf(G, x.entry);
    if (banded.some((p) => weeklyHalf(st, p) - weightOf(x.entry, p) < keep(p))) continue;
    x.sets -= 1;
    const kept = trainedKept(G, st, before) && balanceKept(G, st, before);
    const saving = now - estimate(G, st, session);
    x.sets += 1;
    if (!kept) continue;
    const surplus = banded.length === 0 ? Infinity : Math.min(...banded.map((p) => weeklyHalf(st, p) - st.goal.target(p)));
    options.push({ x, key: [-surplus, -saving, -x.uid] });
  }
  options.sort((a, b) => compareKeys(a.key, b.key));
  return options[0]?.x ?? null;
}

// What a move must keep: per checked muscle the sessions it is trained in (`volume.trainedMin`, the frequency and
// coverage rules) and the T9 checks that pass.
function guardState(G, st) {
  const theta = 2 * G.R.get('volume.trainedMin');
  const trained = new Map(G.checked.map((p) => [p, st.sessions.filter((s) => sessionHalf(s, p) >= theta).map((s) => s.index)]));
  const sideSets = sides(G, st);
  const passing = Object.keys(CHECKS).filter((check) => !balanceState(G, sideSets, check).fails);
  return { theta, trained, passing };
}

function trainedKept(G, st, before) {
  for (const [p, list] of before.trained) {
    for (const i of list) if (sessionHalf(st.sessions[i], p) < before.theta) return false;
  }
  return true;
}

function balanceKept(G, st, before) {
  const sideSets = sides(G, st);
  return before.passing.every((check) => !balanceState(G, sideSets, check).fails);
}

// A muscle's cause is the one of the level that owns its shortfall: a muscle still below its floor keeps the cause L0
// recorded, and a focus or assistance muscle below its target the one L1 recorded, when a later level, whose guards are
// stricter and which opens nothing beyond the isolation cap, cannot add to it either (2.9 step 3, "stuck").
function water(G, st, level, open, only = null) {
  const muscles = only ?? st.goal.order;
  const goalOf = (m) => (level === 'L0' ? G.bands.get(m).floor : st.goal.target(m));
  const guard = level !== 'L0';
  for (;;) {
    let progress = false;
    for (const m of muscles) {
      if (weeklyHalf(st, m) >= goalOf(m)) continue;
      const was = st.causes.get(m);
      if (act(G, st, m, guard, open, level === 'L0', level === 'L1')) {
        progress = true;
      } else if (was !== undefined && level !== 'L0' && (weeklyHalf(st, m) < G.bands.get(m).floor || (level === 'L2' && st.goal.focused.includes(m)))) {
        st.causes.set(m, was);
      }
    }
    if (!progress) break;
  }
}

// One action of water-filling for muscle m (generator.md 2.9 step 3): Grow the best candidate that every guard admits,
// else Open a new exercise for m in a session with a free slot, admitted by the admission test (which, in L1 and L2,
// includes the balance guard), else, on the way to a floor (`floor`), grow a high-fatigue exercise held at the main-lift
// set count (`fatigueHeld`) in candidate order, else record the muscle's cause. Grow tries the exercises with m as a
// primary first, then those that train m indirectly while one of their own banded primary muscles is still below its
// target, so the set serves the exercise's own purpose too; an exercise whose own muscles are all at their targets
// grows for m's half credit only after Open, so a free slot gives m direct work (a curl, where more sets of a row
// already at its muscles' targets would add a back set for every half set of biceps) instead of more volume that m
// gets at half credit and the row's muscles do not need (BRIEF §5: stimulus for the joint and fatigue cost; Stage 6
// P7-05: the option of one more exercise, offered for biceps below their floor, reached the floor through half credits
// of rows past their own targets and an upright row, with no curl). A row whose muscles still want volume keeps growing
// for biceps before any opening, so a muscle that can only gain through other exercises never takes a free slot that a
// muscle without such help needs for its floor.
function act(G, st, m, guard, open, floor = false, focusLevel = false) {
  const candidates = [];
  for (const s of st.sessions) {
    const half = sessionHalf(s, m);
    const position = positions(G, s);
    for (const x of s.slots) {
      const w = weightOf(x.entry, m);
      if (w > 0) candidates.push({ x, direct: w === 2, key: [w === 2 ? 0 : 1, half, x.sets, s.index, position.get(x)] });
    }
  }
  candidates.sort((a, b) => compareKeys(a.key, b.key));
  const reasons = new Set();
  const grow = (list) => {
    for (const { x } of list) {
      const r = refusal(G, st, x, guard);
      if (r === null) {
        x.sets += 1;
        st.causes.delete(m);
        return true;
      }
      reasons.add(r);
    }
    return false;
  };
  const ownWants = (x) => bandedPrimaries(G, x.entry).some((p) => weeklyHalf(st, p) < st.goal.target(p));
  if (grow(candidates.filter((c) => c.direct || ownWants(c.x)))) return true;
  if (open) {
    const order = st.sessions
      .filter((s) => hasFreeSlot(st, s) && muscleCandidates(G, G.pool, s, m).length > 0)
      .sort((a, b) => sessionHalf(a, m) - sessionHalf(b, m) || a.slots.length - b.slots.length || a.index - b.index);
    for (const session of order) {
      const slot = addAdmitted(G, st, session, m, 'volume', reasons, guard);
      if (slot) {
        // An exercise opened on the way to a floor (`openBeyondCount` reads it).
        if (floor) slot.forFloor = true;
        st.causes.delete(m);
        return true;
      }
    }
  }
  if (grow(candidates.filter((c) => !c.direct && !ownWants(c.x)))) return true;
  if (floor) {
    for (const { x } of candidates) {
      if (!fatigueHeld(G, x) || refusal(G, st, x, guard, false) !== null) continue;
      x.sets += 1;
      st.causes.delete(m);
      return true;
    }
  }
  // A floor that nothing above could serve for want of sets or a slot (no candidate refused for time: a floor short
  // for time takes surplus sets after L2, `reclaim`), or the target of a focus or assistance muscle, takes one more
  // isolation exercise for the muscle in a session with a free slot (`openBeyondCap`) before its cause is recorded.
  const focused = focusLevel && st.goal.focused.includes(m);
  if (open && ((floor && !reasons.has('time')) || focused) && openBeyondCap(G, st, m, reasons, guard, floor)) {
    st.causes.delete(m);
    return true;
  }
  // A floor that still has no way for want of a free slot while a session that may train the muscle has the time
  // takes one exercise beyond the engine-chosen count there (`openBeyondCount`) before its cause is recorded.
  if (open && floor && st.raise === true && !reasons.has('time') && openBeyondCount(G, st, m, reasons)) {
    st.causes.delete(m);
    return true;
  }
  // L1: a focus or assistance muscle held back only by a balance check makes room by balancing it (`balanceFor`).
  if (focused && reasons.has('balance') && balanceFor(G, st, m)) return true;
  if (capHeld(G, st, m)) reasons.add('session_cap');
  const cause = candidates.length === 0 && reasons.size === 0 ? 'no_exercise' : (CAUSE_ORDER.find((c) => reasons.has(c)) ?? 'no_exercise');
  st.causes.set(m, cause);
  return false;
}

// Open beyond the isolation cap (generator.md 2.9 step 3; BRIEF §6 Volume and Focus with §1's order; R-06-009,
// R-06-048, R-06-010). `generator.patternCaps.isolationPerPrimary` spreads a muscle's isolation work over sessions,
// one isolation exercise per primary muscle in a session. When a muscle is below its floor, or a focus or assistance
// muscle below its target, its exercises are at their maximum sets (or held by another guard) and no session can open
// an exercise for it within that cap (a calf raise or a lateral raise already in the only session that may train it,
// as in a beginner's push/pull/legs, or a curl in each pull day of a biceps focus), a session that still has time and
// a free slot takes a second isolation exercise for it, chosen by the selection key among the entries the cap alone
// kept out and admitted by the admission test as Open's (the session's direct-set cap, every ceiling, the time and, in
// L1, the balance guard). Spreading is the cap's purpose, so an exercise beyond it comes only where nothing else can
// serve the muscle: a shortfall with time and a free slot left is a gap of the generator, not a trade-off for the user.
// Sessions are tried as Open tries them (the least of the muscle, the fewest exercises, the index).
function openBeyondCap(G, st, m, reasons, balanceGuard, forFloor = false) {
  const wide = beyondIsolationCap(G);
  const order = st.sessions
    .filter((s) => hasFreeSlot(st, s) && muscleCandidates(wide, G.pool, s, m).length > 0)
    .sort((a, b) => sessionHalf(a, m) - sessionHalf(b, m) || a.slots.length - b.slots.length || a.index - b.index);
  for (const session of order) {
    const slot = addAdmitted(wide, st, session, m, 'volume', reasons, balanceGuard);
    if (slot) {
      if (forFloor) slot.forFloor = true;
      return true;
    }
  }
  return false;
}

// Open beyond the count (generator.md 2.6 and 2.9 step 3; BRIEF §6 Volume with §1's order; R-06-009, the lead's
// rule of Stage 7: a floor short for want of sets while a session has the time is a gap of the generator, given the
// sets or the exercise before a decision). With the engine-chosen count ("you decide"; never an agreed count, which is
// the user's), a muscle below its floor that no exercise can grow for, and that no session with a free slot can open
// for, takes one exercise in a session that holds its count, may train the muscle and has the time: the selection
// key's top candidate (beyond the isolation cap where the session already holds one), under Open's admission test, in
// Open's session order. The exercise is a structural slot (type `rotation`, reason `floor`): the floor is one of §6's
// rules, as coverage, frequency and the neglected areas are, so the plan's smallest count rises with it, by one, to the
// largest number of structural slots in a session (`smallestCount`, `AUTO_COUNT_RAISED`; validator C6 reads the count
// the same way), and every session may then hold that count (`hasFreeSlot`), as it may hold the structure's. Only a
// session whose every exercise is structural or was opened for a floor can take it; those opened for a floor become
// structural slots of the same kind (`rotation`, `floor`), so no session ever holds more than that count.
function openBeyondCount(G, st, m, reasons) {
  if (st.exact) return false;
  const wide = beyondIsolationCap(G);
  const floorOnly = (s) => s.slots.every((x) => SMALLEST_TYPES.has(x.type) || x.forFloor === true);
  const order = st.sessions
    .filter((s) => !hasFreeSlot(st, s) && floorOnly(s) && muscleCandidates(wide, G.pool, s, m).length > 0)
    .sort((a, b) => sessionHalf(a, m) - sessionHalf(b, m) || a.slots.length - b.slots.length || a.index - b.index);
  for (const session of order) {
    const slot = addAdmitted(wide, st, session, m, 'floor', reasons, false, 'rotation');
    if (slot) {
      for (const x of session.slots) {
        if (x.forFloor !== true || SMALLEST_TYPES.has(x.type)) continue;
        x.type = 'rotation';
        x.reason = 'floor';
      }
      return true;
    }
  }
  return false;
}

// The slots of a session that count in the plan's smallest count (validator C6: anchor, rotation and pinned).
function structuralCount(session) {
  return session.slots.filter((x) => SMALLEST_TYPES.has(x.type)).length;
}

function structuralMax(st) {
  return Math.max(0, ...st.sessions.map(structuralCount));
}

const WIDE = new WeakMap();

// The generator context with no per-session isolation cap (`openBeyondCap`): the same context, whose rules answer
// `generator.patternCaps` with `isolationPerPrimary` lifted and every other key as the rules file does, so
// `muscleCandidates` and the selection key run unchanged on the entries the cap alone kept out.
function beyondIsolationCap(G) {
  if (!WIDE.has(G)) {
    const caps = G.R.get('generator.patternCaps');
    const wide = Object.create(G);
    wide.R = Object.freeze({ ...G.R, get: (key) => (key === 'generator.patternCaps' ? { ...caps, isolationPerPrimary: Infinity } : G.R.get(key)) });
    WIDE.set(G, wide);
  }
  return WIDE.get(G);
}

// Room for a focus held back by balance (L1; BRIEF §6 Balance with §6 Focus; R-06-048, R-06-010). A muscle focus puts
// every other muscle at its floor, so the opposite side of a T9 check (pulling for a chest focus, hip work for a quads
// focus) may hold too few sets for the focus to grow without breaking the check. Then one set is added on that side, on
// its exercise with the fewest sets (then session, then position) that passes every guard but balance, as LB grows a
// deficient side: the pushing and pulling volume rise together, within the opposite muscles' ceilings and the time,
// instead of the focus stopping below its target. Only a steerable check whose other side is the deficient one is
// helped; false when none can take a set.
function balanceFor(G, st, m) {
  const own = new Set();
  for (const s of st.sessions) {
    for (const x of s.slots) {
      if (weightOf(x.entry, m) === 0 || !hardSetsOf(x.entry)) continue;
      const side = G.ix.patterns.get(x.entry.movementPattern)?.side;
      if (SIDES.includes(side)) own.add(side);
    }
  }
  const sideSets = sides(G, st);
  for (const [a, b] of Object.values(CHECKS)) {
    for (const side of own) {
      if (side !== a && side !== b) continue;
      const other = side === a ? b : a;
      if (!steerable(G, other) || sideSets[other] > sideSets[side]) continue;
      const position = new Map();
      const candidates = [];
      for (const s of st.sessions) {
        for (const [x, i] of positions(G, s)) position.set(x, i);
        for (const x of s.slots) if (hardSetsOf(x.entry) && G.ix.patterns.get(x.entry.movementPattern)?.side === other) candidates.push(x);
      }
      candidates.sort((p, q) => p.sets - q.sets || p.session - q.session || position.get(p) - position.get(q));
      const grown = candidates.find((x) => refusal(G, st, x, false) === null);
      if (grown) {
        grown.sets += 1;
        return true;
      }
      if (openSide(G, st, other)) return true;
    }
  }
  return false;
}

// When no exercise of the side can take a set, a new one is opened on it, as Open does for a muscle: for the banded
// muscles outside the focus in fill order, in the sessions with a free slot (fewest exercises first, then index), the
// muscle's best candidate whose pattern is on the side, admitted by the admission test.
function openSide(G, st, side) {
  const onSide = (e) => hardSetsOf(e) && G.ix.patterns.get(e.movementPattern)?.side === side;
  for (const m of st.goal.order) {
    if (st.goal.focused.includes(m)) continue;
    const order = st.sessions.filter((s) => hasFreeSlot(st, s)).sort((a, b) => a.slots.length - b.slots.length || a.index - b.index);
    for (const session of order) {
      if (!muscleCandidates(G, G.pool, session, m).some(onSide)) continue;
      const choice = chooseMuscle(G, G.pool, session, m, st.usage, (entry) => onSide(entry) && admission(G, st, session, entry, 'volume', false) === null);
      if (choice === null) continue;
      const slot = addSlot(G, session, choice, { type: 'volume', muscle: m, reason: 'volume' }, st.usage, st.uid);
      slot.rest = st.lowRest ? slot.rx.restLow : slot.rx.restDefault;
      assignWarmups(G, session);
      return true;
    }
  }
  return false;
}

// The primary muscles of an entry that have a band (checked majors and focus-promoted muscles), whose target says
// whether the exercise's own purpose still wants sets.
function bandedPrimaries(G, entry) {
  return creditedPrimaries(entry).filter((p) => G.bands.get(p)?.ceiling !== null && G.bands.get(p)?.ceiling !== undefined);
}

// generator.md 2.9 step 3: `session_cap` is the cause of a muscle whose sessions are all at `sessionDirectCap` and that
// no other session can open for, so more training days would raise it: every session whose kind may train it already
// holds the cap in direct sets of it, even where its exercises are also at their maximum sets.
function capHeld(G, st, m) {
  const may = st.sessions.filter((s) => s.allowed === null || s.allowed.has(m));
  return may.length > 0 && may.every((s) => directSets(s, m) >= G.sessionDirectCap);
}

function balanceRepair(G, st) {
  const stuck = new Set();
  for (;;) {
    let progress = false;
    for (const check of Object.keys(CHECKS)) {
      if (stuck.has(check)) continue;
      const b = balanceState(G, sides(G, st), check);
      if (!b.fails || !steerable(G, b.deficient)) continue;
      const candidates = [];
      const position = new Map();
      for (const s of st.sessions) {
        for (const [x, i] of positions(G, s)) position.set(x, i);
        for (const x of s.slots) if (G.ix.patterns.get(x.entry.movementPattern)?.side === b.deficient) candidates.push(x);
      }
      candidates.sort((a, c) => a.sets - c.sets || a.session - c.session || position.get(a) - position.get(c));
      const grown = candidates.find((x) => refusal(G, st, x, false) === null);
      if (grown) {
        grown.sets += 1;
        progress = true;
      } else {
        stuck.add(check);
      }
    }
    if (!progress) break;
  }
}

// The agreed-count top-up (generator.md 2.9 step 4): each session below its count takes exercises for the muscles
// ranked `[positive deficit to target first, a muscle the selection key would fill with an exercise the user loves
// first, not yet trained directly in the session first, the largest relative deficit, priority]`, each added only if it
// passes the admission test. A loved exercise is a stated preference, which BRIEF §1 ranks above the relative deficit
// (Stage 6 P4-05: a free slot went to a filler while the loved curl fitted the kit).
function topUp(G, st) {
  for (const session of st.sessions) {
    while (session.slots.length < st.caps[session.index]) {
      const ranked = st.goal.ranked
        .filter((m) => muscleCandidates(G, G.pool, session, m).length > 0)
        .map((m) => {
          const target = st.goal.target(m);
          const half = weeklyHalf(st, m);
          const deficit = target - half;
          const rel = target > 0 ? deficit / target : 0;
          const direct = session.slots.some((x) => creditedPrimaries(x.entry).includes(m));
          const loved = G.loved.size > 0 && G.loved.has(chooseMuscle(G, G.pool, session, m, st.usage)?.entry.id);
          return { m, key: [deficit > 0 ? 0 : 1, loved ? 0 : 1, direct ? 1 : 0, -rel, G.priorityIndex(m)] };
        })
        .sort((a, b) => compareKeys(a.key, b.key));
      let added = false;
      for (const { m } of ranked) {
        if (addAdmitted(G, st, session, m, 'count', null)) {
          added = true;
          break;
        }
      }
      if (!added) {
        st.findings.push(finding('COUNT_REDUCED', 'decision', { session: session.key }, { count: session.slots.length, agreed: st.caps[session.index], cause: ranked.length > 0 ? 'limits' : 'no_exercise' }));
        break;
      }
    }
  }
}

// The relax pass (generator.md 2.9): unpair what the cap does not need, then restore default rests, each kept only while
// the session still fits. Out-of-order pairs (an escalation mode's, D-092) are unpaired first, smallest saving first,
// then the in-order ones the same way, so a pair that moves an exercise ahead of an earlier order class stays only
// where the cap needs it. A restructure that holds the volume (`G.holdVolume`) keeps its pairs: the time they free is
// the margin it was asked for (Stage 6 p3 N8).
function relax(G, st) {
  st.sessions.forEach((session, i) => {
    const pairs = st.pairs[i];
    const time = () => sessionTime(G, session, pairs);
    if (time() > G.fitSec) return;
    const saving = (p) => singleTime(p[0], G.P) + singleTime(p[1], G.P) - pairTime(p[0], p[1], G.P).sec;
    const classes = orderClasses(G, session);
    const engineMade = G.holdVolume ? [] : pairs.filter((p) => !forcedPair(G, p[0], p[1]));
    const bySaving = (list) => list.map((p) => ({ p, s: saving(p) })).sort((a, b) => a.s - b.s);
    for (const group of [engineMade.filter((p) => !keepsClassOrder(classes, p[0], p[1])), engineMade.filter((p) => keepsClassOrder(classes, p[0], p[1]))]) {
      for (const { p } of bySaving(group)) {
        const at = pairs.indexOf(p);
        pairs.splice(at, 1);
        if (time() > G.fitSec) {
          pairs.splice(at, 0, p);
          break;
        }
      }
    }
    const shortened = session.slots
      .filter((x) => x.rest < x.rx.restDefault)
      .map((x) => ({ x, r: (x.rx.restDefault - x.rest) * Math.max(0, x.sets - 1) }))
      .sort((a, b) => b.r - a.r || a.x.uid - b.x.uid);
    for (const { x } of shortened) {
      const before = x.rest;
      x.rest = x.rx.restDefault;
      if (time() > G.fitSec) x.rest = before;
    }
  });
}

/**
 * Half-sets of a muscle over the week in an allocation state.
 * @param {object} st
 * @param {string} m
 * @returns {number}
 */
export function stateHalf(st, m) {
  return weeklyHalf(st, m);
}
