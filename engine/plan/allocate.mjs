import { addSlot, chooseMuscle, finding, makeSlot, muscleCandidates, prescribeSlot, sessionHalf, weightOf } from './structure.mjs';
import { assignWarmups, orderedSlots, pairTime, pairsFor, sessionTime, singleTime } from './layout.mjs';
import { compareKeys, creditedPrimaries, creditedSecondaries, hardSetsOf, listOf } from './select.mjs';

/**
 * Exercise count G4 and allocation G6 of the plan generator (docs/design/generator.md 2.6, 2.9): the agreed or
 * engine-chosen count per session, then for each time mode (straight sets; supersets; supersets and the low end of
 * every rest range) on a fresh copy of the structure: focus room (before fit-the-minimum, or after the floors when it
 * would cost one), the fit-the-minimum ladder (fewer main sets, fewer exercises, never a zeroed major muscle),
 * water-filling L0 (floors), LB (balance repair), L1 (the targets of the focus muscles and of a performance focus's
 * assistance muscles) and L2 (every target) with the sets, ceiling, per-session,
 * time and balance guards and the admission test for every exercise added after the structure, the agreed-count
 * top-up, the score, and the relax pass on the chosen plan. Pure.
 */

const DROPPABLE = new Set(['rotation', 'focus', 'volume', 'count']);
const STRUCTURAL_TYPES = new Set(['anchor', 'rotation']);
// generator.md 2.9 step 2's drop order by slot reason. A `loved` rotation slot (structure.mjs `placeLoved`, Stage 6
// P4-05) is a stated preference: it goes after the volume and count slots the fill opened, before the slots BRIEF §6's
// rules ask for (focus room, frequency, full-body coverage, neglected areas). An extra main-lift slot (`strength`,
// structure.mjs `placeMainExtras`, R-06-071) goes after the focus room and before the whole-body rules' slots.
const DROP_RANK = { volume: 0, count: 0, loved: 0.5, focus: 1, strength: 1.5, frequency: 2, coverage: 3, neglected: 4 };
const CAUSE_ORDER = ['time', 'balance', 'ceiling', 'session_cap', 'sets'];
const SIDES = ['push', 'pull', 'knee', 'hip'];
const CHECKS = { pushPull: ['push', 'pull', 'pushOverPull', 'pullOverPush'], kneeHip: ['knee', 'hip', 'kneeOverHip', 'hipOverKnee'] };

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
 * time-saving levers that every floor already is. The chosen plan is relaxed: pairs the cap does not need are unpaired
 * (smallest saving first), then default rests restored (largest restoration first) while each session still fits. The
 * "Fewer sets" restructure (`trimsSets`) pairs only the forced pairs and runs the plan's own rest mode first
 * (`trimModes`), and the first mode that fits wins.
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
  // The focus room is made before fit-the-minimum (2.9 step 1), unless that costs a decision or a floor that making it
  // after the floors does not: then it is made after them, so a focus never takes another muscle's floor time (BRIEF §6
  // Balance; R-06-047) while keeping its room wherever the time holds both (R-06-048). A performance focus's close
  // variant (structure.mjs `placePerfVariant`, R-06-051) is kept on the same terms: added beside the lift's exposures
  // first, else taking the place of the lift on its volume exposure (`swapVolume`: the same family in the same sessions,
  // no time added), else left out when even that cannot be placed; a later way wins only when the earlier costs a
  // decision or a floor. Ties keep the earlier way.
  const focusOrders = G.focusMuscles.length > 0 && !G.holdVolume && !trim ? [true, false] : [true];
  const hasVariant = structure.sessions.some((s) => s.slots.some(isVariant)) && !G.holdVolume && !trim;
  const variantWays = !hasVariant ? ['add'] : swapVolume(G, cloneState(structure)) ? ['add', 'swap'] : ['add', 'none'];
  const ways = variantWays.flatMap((variant) => focusOrders.map((focusFirst) => ({ focusFirst, variant })));
  let best = null;
  for (const mode of modes) {
    let st = null;
    for (const { focusFirst, variant } of ways) {
      const candidate = runMode(G, structure, count, mode, focusFirst, variant);
      candidate.pairs = candidate.sessions.map((s) => pairsFor(G, s, candidate.supersets, G.P));
      const j = judge(candidate);
      candidate.score = [candidate.ok ? 0 : 1, j.decisions, j.floor, j.focus ?? 0, j.target];
      if (st === null || compareKeys(candidate.score.slice(0, 3), st.score.slice(0, 3)) < 0) st = candidate;
    }
    if (best === null || compareKeys(st.score, best.score) < 0) best = st;
    if (st.score[0] === 0 && (trim || (st.score[1] === 0 && st.score[2] === 0 && st.score[3] === 0))) {
      best = st;
      break;
    }
  }
  relax(G, best);
  return best;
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
// refilling the time; only fit-the-minimum still drops what the cap needs.
function runMode(G, structure, count, mode, focusFirst = true, variant = 'add') {
  const st = startMode(G, structure, count, mode);
  if (variant === 'swap') swapVolume(G, st);
  if (variant === 'none') {
    for (const s of st.sessions) {
      s.slots = s.slots.filter((x) => !isVariant(x));
      assignWarmups(G, s);
    }
  }
  // "Fewer sets" never adds a set either, so it holds the volume whether or not the caller says so.
  const hold = G.holdVolume || trimsSets(G);
  if (!hold && focusFirst) focusRoom(G, st);
  st.ok = fitMinimum(G, st);
  if (st.ok && !hold) {
    fill(G, st, true, !focusFirst);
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

// A time mode's fresh copy of the structure: its rests (the low end of every range in mode 2) and warm-ups; engine-made
// pairs in modes 1 and 2 when the profile allows them, never under "Fewer sets".
function startMode(G, structure, count, mode) {
  const st = cloneState(structure);
  st.mode = mode;
  st.supersets = mode >= 1 && G.supersets !== 'no' && !trimsSets(G);
  st.lowRest = mode === 2;
  st.caps = count.caps;
  st.exact = count.exact;
  st.findings = [];
  st.causes = new Map();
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

function estimate(G, st, session) {
  return sessionTime(G, session, pairsFor(G, session, st.supersets, G.P));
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

function addAdmitted(G, st, session, m, kind, reasons, balanceGuard = false) {
  let tried = false;
  const choice = chooseMuscle(G, G.pool, session, m, st.usage, (entry) => {
    if (tried) return false;
    tried = true;
    const r = admission(G, st, session, entry, kind, balanceGuard);
    if (r !== null) reasons?.add(r);
    return r === null;
  });
  if (choice === null) return null;
  const slot = addSlot(G, session, choice, { type: kind, muscle: m, reason: kind }, st.usage, st.uid);
  slot.rest = st.lowRest ? slot.rx.restLow : slot.rx.restDefault;
  assignWarmups(G, session);
  return slot;
}

function positions(G, session) {
  return new Map(orderedSlots(G, session).map((x, i) => [x, i]));
}

function hasFreeSlot(st, session) {
  return session.slots.length < st.caps[session.index];
}

// Focus room (generator.md 2.9 step 1), made before fit-the-minimum or, when that costs a decision or a floor, once every
// floor is placed (L0 and LB) and before L1, so the room it makes for a focus is time that no floor needed (BRIEF §6
// Balance: "do not let a focus area crowd out everything else"; R-06-047; `allocate` runs both orders): for each focus
// muscle and each session with a free slot that may train it but holds no exercise with it as a primary whose sets may
// grow, one exercise for it (reason `focus`) if it passes the admission test. A performance focus's close variant is
// placed with the structure (structure.mjs `placePerfVariant`, R-06-051).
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

// Water-filling (generator.md 2.9 step 3). L0 first brings the focus muscles and a performance focus's assistance
// muscles to their floors, then every muscle to its floor: when the cap cannot hold every floor, the shortfall falls
// on muscles outside the user's focus, never on the focus lift's helpers (§6 Focus: "targeted assistance"; Stage 6
// P2-02). It is floors only, so a focus still never takes another muscle's floor time for its own target (§6
// Balance): L1 grows focus and assistance targets only after every floor.
function fill(G, st, open, focusAfter = false) {
  const focused = G.fillOrder.filter((m) => G.focusMuscles.includes(m) || G.assistMuscles.includes(m));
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
  for (const m of G.fillOrder) {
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

function moveFor(G, st, m) {
  const sessions = st.sessions
    .filter((s) => s.slots.some((x) => weightOf(x.entry, m) > 0))
    .sort((a, b) => sessionHalf(a, m) - sessionHalf(b, m) || a.index - b.index);
  for (const session of sessions) {
    const before = guardState(G, st);
    const taken = [];
    for (;;) {
      const gained = growIn(G, st, session, m);
      if (gained !== null) {
        if (!balanceKept(G, st, before)) {
          gained.sets -= 1;
          break;
        }
        // A muscle that gave a set and ends below its target is short of it for time: the session's time went to a
        // floor.
        for (const x of taken) {
          for (const p of bandedOf(G, x.entry)) if (weeklyHalf(st, p) < G.bands.get(p).target && !st.causes.has(p)) st.causes.set(p, 'time');
        }
        return true;
      }
      const donor = nextDonor(G, st, session, m, before);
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

// The next set to take for m's floor in the session: from an exercise that does not train m, is no fixed main lift and
// is above `sets.min`, whose banded muscles all stay at or above their floors without the set and whose loss leaves every
// muscle trained in the sessions it was and no passing balance check failing; the exercise whose banded muscles stand
// furthest above their targets first (the smallest such surplus among its muscles), then the larger time saving, then
// the later created. Null when none may give a set.
function nextDonor(G, st, session, m, before) {
  const options = [];
  const now = estimate(G, st, session);
  for (const x of session.slots) {
    if (x.fixed || x.sets <= G.setsMin || weightOf(x.entry, m) > 0) continue;
    const banded = bandedOf(G, x.entry);
    if (banded.some((p) => weeklyHalf(st, p) - weightOf(x.entry, p) < G.bands.get(p).floor)) continue;
    x.sets -= 1;
    const kept = trainedKept(G, st, before) && balanceKept(G, st, before);
    const saving = now - estimate(G, st, session);
    x.sets += 1;
    if (!kept) continue;
    const surplus = banded.length === 0 ? Infinity : Math.min(...banded.map((p) => weeklyHalf(st, p) - G.bands.get(p).target));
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

function water(G, st, level, open, only = null) {
  const muscles = only ?? G.fillOrder;
  const goalOf = (m) => (level === 'L0' ? G.bands.get(m).floor : G.bands.get(m).target);
  const guard = level !== 'L0';
  for (;;) {
    let progress = false;
    for (const m of muscles) {
      if (weeklyHalf(st, m) >= goalOf(m)) continue;
      if (act(G, st, m, guard, open, level === 'L0', level === 'L1')) progress = true;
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
  const ownWants = (x) => bandedPrimaries(G, x.entry).some((p) => weeklyHalf(st, p) < G.bands.get(p).target);
  if (grow(candidates.filter((c) => c.direct || ownWants(c.x)))) return true;
  if (open) {
    const order = st.sessions
      .filter((s) => hasFreeSlot(st, s) && muscleCandidates(G, G.pool, s, m).length > 0)
      .sort((a, b) => sessionHalf(a, m) - sessionHalf(b, m) || a.slots.length - b.slots.length || a.index - b.index);
    for (const session of order) {
      if (addAdmitted(G, st, session, m, 'volume', reasons, guard)) {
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
  // L1: a focus or assistance muscle held back only by a balance check makes room by balancing it (`balanceFor`).
  if (focusLevel && reasons.has('balance') && (G.focusMuscles.includes(m) || G.assistMuscles.includes(m)) && balanceFor(G, st, m)) return true;
  if (capHeld(G, st, m)) reasons.add('session_cap');
  const cause = candidates.length === 0 && reasons.size === 0 ? 'no_exercise' : (CAUSE_ORDER.find((c) => reasons.has(c)) ?? 'no_exercise');
  st.causes.set(m, cause);
  return false;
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
  for (const m of G.fillOrder) {
    if (G.focusMuscles.includes(m) || G.assistMuscles.includes(m)) continue;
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
      const ranked = G.checked
        .filter((m) => muscleCandidates(G, G.pool, session, m).length > 0)
        .map((m) => {
          const band = G.bands.get(m);
          const half = weeklyHalf(st, m);
          const deficit = band.target - half;
          const rel = band.target > 0 ? deficit / band.target : 0;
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
// the session still fits. A restructure that holds the volume (`G.holdVolume`) keeps its pairs: the time they free is
// the margin it was asked for (Stage 6 p3 N8).
function relax(G, st) {
  st.sessions.forEach((session, i) => {
    const pairs = st.pairs[i];
    const time = () => sessionTime(G, session, pairs);
    if (time() > G.fitSec) return;
    const forced = (p) => G.forcedPairs.some(([a, b]) => (p[0].entry.id === a && p[1].entry.id === b) || (p[0].entry.id === b && p[1].entry.id === a));
    const saving = (p) => singleTime(p[0], G.P) + singleTime(p[1], G.P) - pairTime(p[0], p[1], G.P).sec;
    const order = G.holdVolume ? [] : pairs.filter((p) => !forced(p)).map((p) => ({ p, s: saving(p) })).sort((a, b) => a.s - b.s);
    for (const { p } of order) {
      const at = pairs.indexOf(p);
      pairs.splice(at, 1);
      if (time() > G.fitSec) {
        pairs.splice(at, 0, p);
        break;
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
