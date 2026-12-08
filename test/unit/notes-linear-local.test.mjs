// The note budget of a local-only linear line (final coach finding P7-S7-01; DESIGN.md 10.1, 10.2; progression design
// 2.8; D-091, D-102). A local-only plan's linear PROGRESS line carries the LINEAR_RESET rule in words ("all sets at 8
// -> add 2.5 kg per dumbbell; under 8 twice -> drop 10%." from level 2), which makes it longer than the connected line
// db-validate V8 measures: V8 renders each entry under its coached method (`coaching.progression`), never the linear
// track D-091 gives a true beginner's loaded anchor lift whatever its database role. So this file renders that line's
// worst case for every shipped entry such a track can take and checks it fits `notes.exerciseBudgetChars`.
//
// Unlike notes-render.test.mjs (toy entries only), this reads the shipped database, taxonomy, rules and English
// phrasebook, since the claim is about them. The worst case follows V8's (10.2) for what a linear note can show: an
// entry a beginner's linear track can take (`methodFor` with level beginner, as a compound pattern's anchor), in kg
// and in lb on the load class's default grid with the load still empty (the find-your-working-weight extra on DO,
// the step from the grid, as a local-only plan without known lifts has it), 5 sets, each linear rep target and rest of
// `rx.linear`, its effort and one more RIR (an injury or health reserve), the breathing rule's DO phrase, each caution
// the entry can carry, and the two longest titles among its swaps in each form the SWAP line takes (D-038's list,
// D-088's "gentler:" and "none gentler; ..."). It also renders, with the load in force, the ceiling form at the
// heaviest load of a grid that has one and the easiest load's form ("ask for an easier one") at the lightest. No
// expected value comes from the implementation: the bound is the rules file's budget.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { entryList, indexTaxonomy, loadClassFor, loadDatabase, loadTaxonomy } from '../../engine/db/load.mjs';
import { loadRules } from '../../engine/rules/load.mjs';
import { methodFor } from '../../engine/progress/decide.mjs';
import { renderExerciseNote } from '../../engine/notes/render.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const TAXONOMY = loadTaxonomy({ root: ROOT });
const DB = loadDatabase({ root: ROOT }, TAXONOMY);
const IX = indexTaxonomy(TAXONOMY);
const R = loadRules({ root: ROOT });
const EN = JSON.parse(readFileSync(new URL('../../data/notes/en.json', import.meta.url), 'utf8'));
const BUDGET = R.get('notes.exerciseBudgetChars');
const LINEAR = R.get('rx.linear');
const WEEK_ONE = R.get('startingLoad.weekOne');
const RIR_CAP = R.get('effort.rirCap');
const GRIDS = R.get('startingLoad.defaultGrids');
const SETS = 5;
const C_PER_UNIT = 100;

const ENTRIES = entryList(DB);
const BY_ID = new Map(ENTRIES.map((entry) => [entry.id, entry]));
const PATTERN_KIND = new Map(TAXONOMY.patterns.map((pattern) => [pattern.id, pattern.kind]));

/** D-091 through the engine's own rule: a true beginner's loaded lift on a compound pattern's anchor, or a main lift. */
function linearCandidate(entry) {
  return methodFor({ level: 'beginner', goals: [], entry, anchor: PATTERN_KIND.get(entry.movementPattern) === 'compound' }, R) === 'linear';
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

function heaviestOf(grid) {
  if (grid.kind === 'list') return grid.loads.at(-1);
  return grid.max;
}

function lightestOf(grid) {
  return grid.kind === 'list' ? grid.loads[0] : grid.base;
}

function secondOf(grid) {
  return grid.kind === 'list' ? grid.loads[1] : grid.base + grid.step;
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

function restsOf(reps) {
  const rests = reps === LINEAR.repsStrength ? LINEAR.restSec.reps5 : LINEAR.restSec.other;
  return [...new Set(rests)];
}

function slotOf(entry, restSeconds, cautionIds) {
  return {
    key: 'A0',
    entryId: entry.id,
    templateId: entry.hevy?.templateId ?? null,
    templateType: entry.hevy?.type ?? null,
    trackId: 'tr-local-linear-1',
    managed: true,
    noteMode: 'generated',
    origin: { slotType: 'anchor' },
    scheme: 'linear',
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

/** Every worst-case render of one entry: [{label, note}]. */
function worstCases(entry) {
  const out = [];
  const loadClass = loadClassFor(entry, IX);
  const cautions = (entry.cautions ?? []).filter((caution) => (Number(entry.joints?.[caution.region]) || 0) >= 1);
  const efforts = [LINEAR.rir, [Math.min(LINEAR.rir[0] + 1, RIR_CAP), Math.min(LINEAR.rir[1] + 1, RIR_CAP)]];
  for (const unit of ['kg', 'lb']) {
    const spec = GRIDS[loadClass]?.[unit];
    if (spec === undefined) continue;
    const grid = gridOf(spec, unit);
    const heaviest = heaviestOf(grid);
    for (const reps of [LINEAR.repsStrength, LINEAR.repsOther]) {
      for (const restSeconds of restsOf(reps)) {
        for (const [rirMin, rirMax] of efforts) {
          for (const caution of cautions.length > 0 ? cautions : [null]) {
            for (const swaps of swapForms(entry)) {
              const cautionIds = caution === null ? [] : [caution.id];
              const base = { load: null, sets: SETS, repRange: [reps, reps], target: reps, effort: { rirMin, rirMax }, topSet: null, backoff: null, durationSec: null, distanceM: null, grid };
              const shapes = [
                { rx: { ...base, next: { allSetsAt: reps, load: null, restartAt: reps, step: stepOf(grid) } }, instruction: { kind: 'find_working_weight', reps, rir: Math.max(WEEK_ONE.minRir, rirMax) } },
                ...(heaviest === null ? [] : [{ rx: { ...base, load: heaviest, next: null }, instruction: null }]),
                { rx: { ...base, load: lightestOf(grid), next: { allSetsAt: reps, load: secondOf(grid), restartAt: reps } }, instruction: null },
              ];
              for (const shape of shapes) {
                const ctx = {
                  entry,
                  rx: shape.rx,
                  unit,
                  swaps,
                  instruction: shape.instruction,
                  cautionIds,
                  stressByRegion: caution === null ? {} : { [caution.region]: entry.joints[caution.region] },
                  safetyLine: false,
                  breathing: true,
                  carried: {},
                  localOnly: true,
                  phrasebook: EN,
                  R,
                };
                const at = shape.instruction !== null ? 'empty load' : shape.rx.next === null ? 'at the heaviest load' : 'at the lightest load';
                const label = `${entry.id} ${unit} ${SETS} x ${reps}, rest ${restSeconds} s, RIR ${rirMin}-${rirMax}, caution ${caution?.id ?? 'none'}, swaps ${JSON.stringify(swaps)}, ${at}`;
                out.push({ label, note: renderExerciseNote(slotOf(entry, restSeconds, cautionIds), ctx) });
              }
            }
          }
        }
      }
    }
  }
  return out;
}

describe('a local-only linear note fits the note budget for every shipped entry a beginner\'s linear track can take (P7-S7-01; DESIGN.md 10.2)', () => {
  const candidates = ENTRIES.filter(linearCandidate);

  test('the shipped database has such entries: weight_reps and bodyweight_weighted lifts, main lifts and compound anchors', () => {
    assert.ok(candidates.length > 0);
    assert.ok(candidates.some((entry) => entry.hevy?.type === 'weight_reps'));
    assert.ok(candidates.some((entry) => entry.hevy?.type === 'bodyweight_weighted'));
  });

  test(`every worst case carries the step-back rule and fits ${BUDGET} characters, in kg and in lb`, () => {
    const over = [];
    let rendered = 0;
    for (const entry of candidates) {
      for (const { label, note } of worstCases(entry)) {
        rendered += 1;
        assert.match(note.lines.PROGRESS, /; under \d+ /, `${label}: no step-back rule in ${note.lines.PROGRESS}`);
        if (note.overBudget || note.length > BUDGET) over.push(`${label}: ${note.length} characters at level ${note.level}`);
      }
    }
    assert.ok(rendered > 0);
    assert.deepEqual(over, [], `local-only linear notes over the ${BUDGET}-character budget:\n${over.join('\n')}`);
  });
});
