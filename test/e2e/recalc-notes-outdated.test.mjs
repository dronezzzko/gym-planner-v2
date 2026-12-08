// The notes-refresh offer counts only lines a refresh would change (DESIGN.md 5.3 preview `notesOutdated`, 10.1,
// 10.2, 10.6, 11.4 step 7; final coach findings P2X-01, P4S7-01, P5S7-01, P6S-01), end to end through the real CLI
// against the local fake with synthetic data (D-010; nothing reaches Hevy, BUILD-RULES 1).
//
// The plan of recalc-harness.test.mjs's synthetic profile puts the STOP line on the first exercise of each session
// (10.1 `notes.safetyLinePlacement`), and the STOP line counts in the 400-character budget (10.2): that note's HOW line
// keeps two of its entry's three cues. A refresh (`REFRESH_NOTES`) renders the note with the STOP line again and
// compacts it the same way, so it can never change that line. The first recalculation must therefore count no
// outdated note (it counted every STOP holder, and the skill offered the same refresh in every run with a reason that
// was not true), and a refresh asked for anyway changes no HOW or SWAP line.

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import {
  NOTE_BUDGET,
  PHRASES,
  buildPlan,
  decideAll,
  loadEntries,
  logSession,
  openWorld,
  recalcPreview,
  recalcSync,
  RecalcModel,
} from './recalc-harness.test.mjs';

let world;
let built;
let planId;
let runId;

before(async () => {
  world = await openWorld('e2e-recalc-notes-outdated');
  built = await buildPlan(world);
  planId = built.planId;
  const model = new RecalcModel(built);
  const a = logSession(world, model, { sessionKey: 'A', routineId: built.routineIds.A, start: '2026-11-27T17:00:00.000Z', reps: (track) => track.lo + 1 });
  decideAll(model, a.logged);
  world.at('2026-11-30T08:00:00.000Z');
  const sync = await recalcSync(world, planId);
  assert.equal(sync.nothingNew, false);
  runId = sync.runId;
});

after(async () => {
  await world?.close();
});

const activeSessions = (plan) => plan.prescription.sessions.filter((s) => s.status === 'active');
const sentence = (text) => (/[.!?]$/.test(text) ? text : `${text}.`);

/** Each session's STOP holder as the build wrote it: its slot, its stored lines and the entry cues its HOW leaves out. */
function stopHolders(plan) {
  const entries = loadEntries();
  const out = [];
  for (const session of activeSessions(plan)) {
    const lines = plan.runtime.pushed[session.key].generatedLines;
    for (const slot of session.slots) {
      if (typeof lines[slot.key]?.STOP !== 'string') continue;
      const entry = entries.get(slot.entryId);
      const left = entry.note.cues.map(sentence).filter((cue) => !lines[slot.key].HOW.includes(cue));
      out.push({ session: session.key, slot: slot.key, name: entry.hevy.title, lines: lines[slot.key], left });
    }
  }
  return out;
}

test('the fixture: each session\'s STOP holder has a HOW line that left out a cue, for which only the STOP line took the room', () => {
  const holders = stopHolders(built.plan);
  assert.equal(holders.length, activeSessions(built.plan).length, 'one STOP line per routine');
  for (const { slot, name, lines, left } of holders) {
    assert.ok(lines.HOW.startsWith(`${PHRASES['label.HOW']} `), `${slot} ${name}: a generated HOW line`);
    assert.ok(left.length > 0, `${slot} ${name}: the HOW line keeps fewer cues than its entry has (10.2 compaction): ${lines.HOW}`);
    const written = Object.values(lines).join('\n').length;
    const withoutStop = written - lines.STOP.length - 1;
    const room = left.reduce((sum, cue) => sum + cue.length + 1, 0);
    assert.ok(written + room > NOTE_BUDGET, `${slot} ${name}: with the STOP line the left-out cues do not fit (${written} + ${room} > ${NOTE_BUDGET})`);
    assert.ok(withoutStop + room <= NOTE_BUDGET, `${slot} ${name}: without the STOP line they would (${withoutStop} + ${room} <= ${NOTE_BUDGET})`);
  }
});

test('the first recalculation counts no outdated note: a HOW compacted only for the STOP line is not outdated', async () => {
  const preview = await recalcPreview(world, planId, runId);
  assert.equal(preview.kind, 'prescription');
  assert.deepEqual(preview.questions, []);
  assert.equal(preview.notesOutdated, 0, 'no carried line reads differently as a refresh would write it (10.6)');
});

test('a refresh asked for anyway changes no HOW or SWAP line, the STOP holders\' included: the count of 0 was true', async () => {
  const preview = await recalcPreview(world, planId, runId, { requests: [{ kind: 'REFRESH_NOTES' }] });
  assert.equal(preview.notesOutdated, 0);
  const rows = preview.notes.filter((row) => row.label === 'HOW' || row.label === 'SWAP');
  assert.deepEqual(rows, [], 'no HOW or SWAP line differs from the one the build wrote');
  const folder = world.state.readJson(`plans/${planId}/runs/${runId}/preview.json`);
  let written = 0;
  for (const { slot, name, lines } of stopHolders(built.plan)) {
    // A routine the run does not write keeps the lines Hevy holds; the one the workout progressed is written.
    const request = folder.requests.find((r) => r.pushed !== null && r.trackKeys.includes(slot));
    if (request === undefined) continue;
    written += 1;
    assert.equal(request.pushed.generatedLines[slot].HOW, lines.HOW, `${slot} ${name}: the refresh writes the same HOW line`);
    assert.equal(request.pushed.generatedLines[slot].STOP, lines.STOP, `${slot} ${name}: and keeps the STOP line there`);
  }
  assert.ok(written > 0, 'session A, which the logged workout progressed, is written');
});
