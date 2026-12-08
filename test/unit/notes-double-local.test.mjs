// The note budget of a local-only double-progression line (final coach finding P7-S7-04; DESIGN.md 10.1, 10.2;
// progression design 2.2 and 2.7; BRIEF §6 and §9). A local-only plan's double PROGRESS line with a load to take back
// carries the down rule and, below the entry's rep cap, the widening in words ("all sets at 20 -> add 2.5 kg per
// dumbbell, restart at 12; under 12 twice -> drop 10%, up to 30 reps first." from level 2), which makes it longer
// than the connected line db-validate V8 measures: V8 renders each entry without `localOnly`. So this file renders that
// line's worst case for every shipped entry a double track can take and checks it fits `notes.exerciseBudgetChars`,
// that it leaves out the widening, or the whole step-back clause, only from level 2 and only where the note's other
// lines at its level leave no room for it, that the clause never costs a caution or a carried line the connected note
// keeps (it gives way before level 3 drops a caution, 10.2, and before a carried line is rendered again, 10.6), that
// P7's three light-dumbbell lifts keep both clauses at P7's prescription, and that the cap a line names never passes
// the rules' limit for the entry's rep class. The caution and carried-line checks compare each note with the same
// input rendered without `localOnly` (the connected note), with every caution the entry can carry at once.
//
// Unlike notes-render.test.mjs (toy entries only), this reads the shipped database, taxonomy, rules and English
// phrasebook, since the claim is about them. The worst case follows V8's (10.2) for what a double note can show: every
// entry whose type has a load the down rule can take back (weight_reps, bodyweight_weighted, bodyweight_assisted: any
// of them takes a double track, `methodFor`'s default), in kg and in lb on the load class's default grid, 5 sets, each
// range of its coaching defaults and range alternatives with each default's effort and rest and one more RIR (an
// injury or health reserve), the breathing rule's DO phrase, each caution the entry can carry, and the two longest
// titles among its swaps in each form the SWAP line takes (D-038's list, D-088's "gentler:" and "none gentler; ...").
// It renders three shapes: the load still empty (week one's find-your-working-weight extra on DO and the grid's step,
// as a local-only plan without known lifts has it), a load in force one step above the easiest with its range
// widened to one rep under the cap and the target at that top (DO's aim; on assisted work the third load, so one with
// less assistance exists), and the easiest load where the grid has one (the lightest; the most assistance), where the
// drop is an easier exercise. No expected value comes from the implementation: the bound is the rules file's budget,
// and the clauses' lengths are data/notes/en.json's short templates filled by hand with the rules' values.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { entryList, indexTaxonomy, loadClassFor, loadDatabase, loadTaxonomy, repClassOf } from '../../engine/db/load.mjs';
import { loadRules } from '../../engine/rules/load.mjs';
import { renderExerciseNote } from '../../engine/notes/render.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const TAXONOMY = loadTaxonomy({ root: ROOT });
const DB = loadDatabase({ root: ROOT }, TAXONOMY);
const IX = indexTaxonomy(TAXONOMY);
const R = loadRules({ root: ROOT });
const EN = JSON.parse(readFileSync(new URL('../../data/notes/en.json', import.meta.url), 'utf8'));
const BUDGET = R.get('notes.exerciseBudgetChars');
const WEEK_ONE = R.get('startingLoad.weekOne');
const RIR_CAP = R.get('effort.rirCap');
const GRIDS = R.get('startingLoad.defaultGrids');
const REPS_CAP = R.get('progression.repsCap');
const LIMIT = { compound: R.get('loadReps.maxReps'), isolation: R.get('loadReps.maxReps'), smallIsolation: R.get('loadReps.smallIsolationMaxReps') };
const GOALS = ['hypertrophy', 'strength'];
const SETS = 5;
const C_PER_UNIT = 100;
// The template types whose load a drop can take back (DESIGN.md 10.1's loaded rep types; carries and holds have their
// own schemes, and reps_only has no weight).
const LOADED_REP_TYPES = new Set(['weight_reps', 'bodyweight_weighted', 'bodyweight_reps', 'bodyweight_assisted', 'bodyweight_assisted_reps']);

const ENTRIES = entryList(DB);
const BY_ID = new Map(ENTRIES.map((entry) => [entry.id, entry]));
// Final coach finding P7-S7-04's lifts: P7's light-dumbbell rep-range lines.
const P7_LIGHT_DUMBBELL = ['dumbbell_lateral_raise', 'chest_supported_reverse_fly', 'single_leg_dumbbell_calf_raise'];

// The clauses a local-only double line adds at level 3, after the plain line's "restart at {lo}" (data/notes/en.json:
// progress.doubleLocalDown and progress.doubleLocal.short, which begin as progress.double does), filled with the short
// words of progression.belowToReduce's count and progression.loadDownBp's drop.
const PHRASES = EN.phrases;
const PLAIN_HEAD = PHRASES['progress.double'].slice(0, -1);
const fill = (template, values) => template.replace(/\{([A-Za-z]+)\}/g, (_, name) => `${values[name]}`);
function shortCount(times) {
  if (times === 1) return PHRASES['count.once'];
  return times === 2 ? PHRASES['count.twice.short'] : fill(PHRASES['count.times.short'], { n: times });
}
function shortDrop(type, easiest) {
  if (easiest) return PHRASES['change.easier.short'];
  const assisted = type === 'bodyweight_assisted' || type === 'bodyweight_assisted_reps';
  const pct = Math.round((10000 - R.get('progression.loadDownBp')) / 100);
  if (pct === 0) return PHRASES[assisted ? 'reset.stepAssistance' : 'reset.step'];
  const key = assisted ? 'reset.moreAssistance.short' : type === 'weight_reps' ? 'reset.drop.short' : 'reset.dropCounting.short';
  return fill(PHRASES[key], { pct });
}
function clauseLength(template, values) {
  assert.ok(template.startsWith(PLAIN_HEAD), `${template} begins as progress.double does`);
  return fill(template.slice(PLAIN_HEAD.length), values).length - 1;
}

function gridOf(spec, unit) {
  const toC = (value) => Math.round(value * C_PER_UNIT);
  if (Array.isArray(spec)) return { kind: 'list', unit, loads: [...new Set(spec.map(toC))].sort((a, b) => a - b) };
  return { kind: 'linear', unit, base: toC(spec.min ?? 0), step: toC(spec.step), max: typeof spec.max === 'number' ? toC(spec.max) : null };
}

/** [PRO 4.8] nextStep's `step` of an empty load: what a step up adds from any grid load, {min, max} in C. */
function stepOf(grid) {
  if (grid.kind === 'linear') return { min: grid.step, max: grid.step };
  const gaps = grid.loads.slice(1).map((load, i) => load - grid.loads[i]);
  return { min: Math.min(...gaps), max: Math.max(...gaps) };
}

/** The i-th load of the grid from the lightest (0-based). */
function loadAt(grid, i) {
  return grid.kind === 'list' ? grid.loads[i] : grid.base + i * grid.step;
}

/** The heaviest load of the grid, null for an open linear grid. */
function heaviestOf(grid) {
  return grid.kind === 'list' ? grid.loads.at(-1) : grid.max;
}

function swapForms(entry) {
  const titles = [];
  for (const swap of entry.swaps ?? []) {
    const target = BY_ID.get(swap?.entryId);
    const title = target?.hevy?.status === 'resolved' ? target.hevy.title : target?.hevy?.customTitle;
    if (typeof title === 'string' && !titles.includes(title)) titles.push(title);
  }
  titles.sort((a, b) => b.length - a.length);
  const [first = null, second = null] = titles;
  return [titles.slice(0, 2), { first, second }, { first, second: null }];
}

/** Each range of the entry's coaching defaults and range alternatives, with each default's effort and rest. */
function shapesOf(entry) {
  const defaults = GOALS.map((goal) => entry.coaching?.defaults?.[goal]).filter((d) => d && Array.isArray(d.repRange) && Array.isArray(d.rir));
  const ranges = [];
  for (const range of [...defaults.map((d) => d.repRange), ...(entry.coaching?.rangeAlternatives ?? [])]) {
    if (Array.isArray(range) && !ranges.some(([lo, hi]) => lo === range[0] && hi === range[1])) ranges.push([range[0], range[1]]);
  }
  const shapes = [];
  for (const [lo, hi] of ranges) {
    for (const d of defaults) {
      for (const add of [0, 1]) shapes.push({ lo, hi, rirMin: Math.min(d.rir[0] + add, RIR_CAP), rirMax: Math.min(d.rir[1] + add, RIR_CAP), restSeconds: d.restSec });
    }
  }
  return shapes;
}

function slotOf(entry, restSeconds, cautionIds) {
  return {
    key: 'A0',
    entryId: entry.id,
    templateId: entry.hevy?.templateId ?? null,
    templateType: entry.hevy?.type ?? null,
    trackId: 'tr-local-double-1',
    managed: true,
    noteMode: 'generated',
    origin: { slotType: 'anchor' },
    scheme: 'double',
    warmups: [],
    restSeconds,
    supersetGroup: null,
    cautionIds,
    extraRir: 0,
    alternatives: [],
    because: 'tier',
    clearedRegions: [],
  };
}

/**
 * Every worst-case render of one entry: [{label, at, note, again}], `again(extra)` rendering the same note with
 * `extra` merged into its context (`localOnly: false` for the connected note, `carried` lines). With `allCautions`,
 * each render carries every caution the entry can carry at once, and an entry with fewer than two gives none.
 */
function worstCases(entry, { allCautions = false } = {}) {
  const out = [];
  const loadClass = loadClassFor(entry, IX);
  const cautions = (entry.cautions ?? []).filter((caution) => (Number(entry.joints?.[caution.region]) || 0) >= 1);
  if (allCautions && cautions.length < 2) return out;
  const cautionSets = allCautions ? [cautions] : cautions.length > 0 ? cautions.map((caution) => [caution]) : [[]];
  const cap = entry.repsCap;
  const assisted = entry.hevy?.type === 'bodyweight_assisted' || entry.hevy?.type === 'bodyweight_assisted_reps';
  for (const unit of ['kg', 'lb']) {
    const spec = GRIDS[loadClass]?.[unit];
    if (spec === undefined) continue;
    const grid = gridOf(spec, unit);
    for (const { lo, hi, rirMin, rirMax, restSeconds } of shapesOf(entry)) {
      const wide = Math.max(hi, cap - 1);
      for (const cautionSet of cautionSets) {
        for (const swaps of swapForms(entry)) {
          const cautionIds = cautionSet.map((caution) => caution.id);
          const rx = (load, top, target, next) => ({ load, sets: SETS, repRange: [lo, top], target, effort: { rirMin, rirMax }, topSet: null, backoff: null, durationSec: null, distanceM: null, grid, next });
          // Harder is less assistance on assisted work ([PRO 2.2]), so its easiest load is the most assistance, which an
          // open grid does not have.
          const most = assisted ? heaviestOf(grid) : null;
          const shapes = [
            { at: 'empty load', rx: rx(null, hi, lo, { allSetsAt: hi, load: null, restartAt: lo, step: stepOf(grid) }), instruction: { kind: 'find_working_weight', reps: Math.floor((lo + hi) / 2), rir: Math.max(WEEK_ONE.minRir, rirMax) } },
            assisted
              ? { at: `the third load, ${lo}-${wide} aiming for ${wide}`, rx: rx(loadAt(grid, 2), wide, wide, { allSetsAt: wide, load: loadAt(grid, 1), restartAt: lo }), instruction: null }
              : { at: `the second load, ${lo}-${wide} aiming for ${wide}`, rx: rx(loadAt(grid, 1), wide, wide, { allSetsAt: wide, load: loadAt(grid, 2), restartAt: lo }), instruction: null },
            ...(!assisted
              ? [{ at: 'the easiest load', rx: rx(loadAt(grid, 0), hi, hi, { allSetsAt: hi, load: loadAt(grid, 1), restartAt: lo }), instruction: null }]
              : most === null ? [] : [{ at: 'the easiest load', rx: rx(most, hi, hi, { allSetsAt: hi, load: most - stepOf(grid).min, restartAt: lo }), instruction: null }]),
          ];
          for (const shape of shapes) {
            const ctx = {
              entry,
              rx: shape.rx,
              unit,
              swaps,
              instruction: shape.instruction,
              cautionIds,
              stressByRegion: Object.fromEntries(cautionSet.map((caution) => [caution.region, entry.joints[caution.region]])),
              safetyLine: false,
              breathing: true,
              carried: {},
              localOnly: true,
              phrasebook: EN,
              R,
            };
            const label = `${entry.id} ${unit} ${SETS} x ${lo}-${hi}, rest ${restSeconds} s, RIR ${rirMin}-${rirMax}, caution ${cautionIds.join('+') || 'none'}, swaps ${JSON.stringify(swaps)}, ${shape.at}`;
            const top = shape.rx.repRange[1];
            const easiest = shape.at === 'the easiest load';
            const values = { lo, count: shortCount(R.get('progression.belowToReduce')), reset: shortDrop(entry.hevy.type, easiest), cap };
            out.push({
              label,
              at: shape.at,
              entry,
              widens: cap > top && !easiest,
              downChars: clauseLength(PHRASES['progress.doubleLocalDown'], values),
              widenChars: clauseLength(PHRASES['progress.doubleLocal.short'], values),
              note: renderExerciseNote(slotOf(entry, restSeconds, cautionIds), ctx),
              again: (extra) => renderExerciseNote(slotOf(entry, restSeconds, cautionIds), { ...ctx, ...extra }),
            });
          }
        }
      }
    }
  }
  return out;
}

describe('a local-only double note fits the note budget for every shipped entry a double track can take (P7-S7-04; DESIGN.md 10.2)', () => {
  const candidates = ENTRIES.filter((entry) => LOADED_REP_TYPES.has(entry.hevy?.type));
  let cases = null;
  const allCases = () => {
    cases ??= candidates.flatMap((entry) => worstCases(entry));
    return cases;
  };

  test('the shipped database has such entries: weight_reps, bodyweight_weighted and bodyweight_assisted lifts', () => {
    for (const type of ['weight_reps', 'bodyweight_weighted', 'bodyweight_assisted']) {
      assert.ok(candidates.some((entry) => entry.hevy?.type === type), type);
    }
  });

  test(`every worst case fits ${BUDGET} characters, in kg and in lb`, () => {
    const over = allCases().filter(({ note }) => note.overBudget || note.length > BUDGET).map(({ label, note }) => `${label}: ${note.length} characters at level ${note.level}`);
    assert.ok(allCases().length > 0);
    assert.deepEqual(over, [], `local-only double notes over the ${BUDGET}-character budget:\n${over.join('\n')}`);
  });

  test('a worst case leaves out the widening, or the step-back clause, only from level 2 and only when the note\'s other lines at its level leave no room for it', () => {
    const wrong = [];
    const forms = { widened: 0, down: 0, plain: 0 };
    for (const { label, at, widens, downChars, widenChars, note } of allCases()) {
      const line = note.lines.PROGRESS;
      const widened = / reps (?:before the next step|first)\.$/.test(line);
      const down = /; under \d+ /.test(line);
      const form = widened ? 'widened' : down ? 'down' : 'plain';
      forms[form] += 1;
      if (at === 'the easiest load' && down) assert.match(line, /-> (?:ask for an easier one|easier variation)\.$/, label);
      if (widened && !widens) wrong.push(`${label}: names a widening with the top at the cap or at the easiest load: ${line}`);
      const plainChars = form === 'plain' ? line.length : line.indexOf('; under ') + 1;
      const room = BUDGET - (note.length - line.length) - plainChars;
      if (form === 'plain' && room >= downChars) wrong.push(`${label}: no step-back clause, with room for its ${downChars} characters (${room})`);
      if (form !== 'widened' && widens && room >= widenChars) wrong.push(`${label}: no widening at level ${note.level}, with room for its ${widenChars} characters (${room})`);
      if (form !== 'widened' && widens && note.level < 2) wrong.push(`${label}: no widening at level ${note.level}`);
    }
    assert.deepEqual(wrong, []);
    assert.ok(forms.widened > 0 && forms.down > 0, JSON.stringify(forms));
  });

  // Level 3 is where HOW keeps one caution of a reported region (10.2), so a local-only note may reach it only where
  // the note's connected form (the plain line, as the plan saved to Hevy has it) needs it too.
  let multi = null;
  const cautionCases = () => {
    multi ??= candidates.flatMap((entry) => worstCases(entry, { allCautions: true }));
    return multi;
  };

  test('the clause never costs a caution: with every caution the entry can carry at once, a local-only note is at level 3 only where its connected note is', () => {
    const wrong = [];
    let gaveWay = 0;
    for (const { label, widens, note, again } of cautionCases()) {
      const connected = again({ localOnly: false });
      assert.ok(!connected.overBudget, label);
      if (note.level === 3 && connected.level < 3) wrong.push(`${label}: level 3, "${note.lines.HOW}", where the connected note keeps "${connected.lines.HOW}" at level ${connected.level}`);
      const line = note.lines.PROGRESS;
      const widened = / reps (?:before the next step|first)\.$/.test(line);
      const down = /; under \d+ /.test(line);
      if (note.level === 2 && ((!widened && !down) || (!widened && widens))) gaveWay += 1;
    }
    assert.ok(cautionCases().length > 0, 'the shipped database has entries with two cautions or more');
    assert.deepEqual(wrong, []);
    assert.ok(gaveWay > 0, 'some notes leave out the widening or the clause at level 2 to keep every caution');
  });

  // A carried HOW or SWAP is rendered again only when the note does not fit at level 3 with it (10.2, 10.6's fourth
  // trigger); the clause gives way first, so a note whose connected form fits with the lines it carries keeps them.
  test('the clause never renders a carried line again: carrying the connected note\'s own HOW and SWAP, a local-only note keeps both', () => {
    const wrong = [];
    for (const { label, again } of [...allCases(), ...cautionCases()]) {
      const connected = again({ localOnly: false });
      assert.ok(!connected.overBudget, label);
      const carried = { HOW: connected.lines.HOW, SWAP: connected.lines.SWAP };
      const local = again({ carried });
      if (local.overBudget || local.renderedAgain.length > 0 || local.lines.HOW !== carried.HOW || local.lines.SWAP !== carried.SWAP) {
        wrong.push(`${label}: renders [${local.renderedAgain.join(', ')}] again, ${local.length} characters at level ${local.level}`);
      }
    }
    assert.deepEqual(wrong, []);
  });

  // P7's prescription of those lifts in the record (test/personas/records/p7-local-only: 2 or 3 x 12-20, 2 reps short,
  // 1 min rest, the load empty), with every caution the entry can carry or none, every SWAP form, and with and without
  // the breathing rule. A V8 worst case of them (5 sets, a caution and the longest SWAP form at once) can leave the
  // widening out, as the test above allows; P7's own lines keep both clauses.
  test('P7\'s light-dumbbell lifts (lateral raise, chest supported reverse fly, single-leg dumbbell calf raise) keep both clauses at P7\'s prescription', () => {
    const grid = gridOf(GRIDS.dumbbell.kg, 'kg');
    for (const id of P7_LIGHT_DUMBBELL) {
      const entry = BY_ID.get(id);
      assert.ok(entry !== undefined && LOADED_REP_TYPES.has(entry.hevy?.type), id);
      const cautions = (entry.cautions ?? []).filter((caution) => (Number(entry.joints?.[caution.region]) || 0) >= 1);
      for (const sets of [2, 3]) {
        for (const caution of [null, ...cautions]) {
          for (const swaps of swapForms(entry)) {
            for (const breathing of [false, true]) {
              const cautionIds = caution === null ? [] : [caution.id];
              const rx = { load: null, sets, repRange: [12, 20], target: 12, effort: { rirMin: 2, rirMax: 2 }, topSet: null, backoff: null, durationSec: null, distanceM: null, grid, next: { allSetsAt: 20, load: null, restartAt: 12, step: stepOf(grid) } };
              const note = renderExerciseNote(slotOf(entry, 60, cautionIds), {
                entry, rx, unit: 'kg', swaps, instruction: { kind: 'find_working_weight', reps: 16, rir: 2 }, cautionIds,
                stressByRegion: caution === null ? {} : { [caution.region]: entry.joints[caution.region] },
                safetyLine: false, breathing, carried: {}, localOnly: true, phrasebook: EN, R,
              });
              const label = `${id} ${sets} x 12-20, caution ${caution?.id ?? 'none'}, swaps ${JSON.stringify(swaps)}, breathing ${breathing}`;
              assert.ok(!note.overBudget && note.length <= BUDGET, label);
              assert.match(note.lines.PROGRESS, new RegExp(`^PROGRESS: all sets at 20 -> add 2\\.5 kg(?: per dumbbell)?, restart at 12; under 12 .+, (?:then work )?up to ${entry.repsCap} reps (?:before the next step|first)\\.$`), `${label}: ${note.lines.PROGRESS}`);
            }
          }
        }
      }
    }
  });

  test('the cap a line widens to is the entry\'s repsCap, never above its rep class\'s progression.repsCap or C18 limit (BRIEF §6: 15 reps, 30 on small isolation)', () => {
    const wrong = [];
    for (const entry of candidates) {
      const repClass = repClassOf(entry, IX);
      const limit = Math.min(REPS_CAP[repClass], LIMIT[repClass]);
      if (!Number.isInteger(entry.repsCap) || entry.repsCap > limit) wrong.push(`${entry.id} (${repClass}): repsCap ${entry.repsCap} above ${limit}`);
      for (const { label, note } of allCases().filter((c) => c.entry === entry)) {
        const named = /, (?:then work )?up to (\d+) reps/.exec(note.lines.PROGRESS);
        if (named !== null && Number(named[1]) !== entry.repsCap) wrong.push(`${label}: names ${named[1]}, not the repsCap ${entry.repsCap}`);
      }
    }
    assert.deepEqual(wrong, []);
  });
});
