// A local-only recalculation lists its note changes (Stage 6 finding p7 N6; BRIEF §9 "the note changes", §6 Safety
// "injuries worked around"; DESIGN.md 5.2 "Local-only mode", 5.3 `notes`, 10.1 HOW, 10.5), end to end through the real
// CLI with no API key (synthetic profile, D-010; nothing reaches Hevy, BUILD-RULES 1).
//
// A local-only plan has no Hevy writes, so a preview that listed only the notes of the routines it writes listed none,
// and the user, who types the changes into Hevy by hand from that list, was never told of a new caution. Here a knee
// injury reported at the check-in adds knee cautions to exercises the plan keeps: the preview's `notes` list every
// generated line that differs from the head's line of the same exercise, each knee caution's HOW line among them,
// with the head's line as `before`, and the lines the apply then commits (and writes to hevy-entry.md) are exactly
// the ones the preview listed.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

import { HOUR_MS, applyArgs, designData, expectOk, makeProfile, openBuild, stageBuild } from './build-harness.test.mjs';

const DAY_MS = 24 * HOUR_MS;
const MAX_ROUNDS = 6;
const PROGRESSION_QUESTIONS = new Set(['TICKED_DEFAULTS', 'PROBABLE_TYPO', 'FIND_WORKING_WEIGHT']);
const KNEE = { region: 'knee', severity: 'mild', aggravatingTags: [], restrictionTags: [], adviceUnmapped: false, description: 'Aches after deep bends', professionalAdvice: null };

const activeSessions = (plan) => plan.prescription.sessions.filter((s) => s.status === 'active');
const managedSlots = (session) => session.slots.filter((slot) => slot.managed !== false);

/** The head's slot of the same session holding the same exercise (its track, else its entry), as the preview pairs them. */
function partnerOf(head, sessionKey, slot) {
  const slots = head.prescription.sessions.find((s) => s.key === sessionKey && s.status === 'active')?.slots ?? [];
  return slots.find((s) => s.trackId === slot.trackId) ?? slots.find((s) => s.entryId !== null && s.entryId === slot.entryId) ?? null;
}

/** Every generated line of `next` that differs from the head's stored line of the same exercise, as `{slot, label, before?, after}`. */
function expectedNoteRows(head, next) {
  const rows = [];
  for (const session of activeSessions(next)) {
    const lines = next.runtime.pushed[session.key].generatedLines;
    for (const slot of managedSlots(session)) {
      const partner = partnerOf(head, session.key, slot);
      const last = partner === null ? {} : (head.runtime.pushed[session.key]?.generatedLines?.[partner.key] ?? {});
      for (const [label, line] of Object.entries(lines[slot.key] ?? {})) {
        if (line !== last[label]) rows.push({ slot: slot.key, label, ...(typeof last[label] === 'string' ? { before: last[label] } : {}), after: line });
      }
    }
  }
  return rows;
}

describe('a local-only recalculation lists its note changes (p7 N6; BRIEF §9)', { concurrency: false }, () => {
  let h;
  let planId;
  let head;
  let sync;
  let preview;
  let next;

  before(async () => {
    h = await openBuild({ label: 'e2e-recalc-local-only-notes', withKey: false });
    const build = await stageBuild(h, makeProfile('beginnerFullBodyKg'), { catalog: null, previewFlags: ['--local-only'], localOnly: true });
    planId = build.planId;
    expectOk(await h.cli(applyArgs(planId, build.runId, build.token, '--confirm')));
    head = h.state.readJson(`plans/${planId}/plan.json`);
    h.fake.control.clock.advance(DAY_MS);
  });
  after(async () => {
    await h?.close();
  });

  test('a knee injury reported at the check-in: the preview is local-only, writes nothing, and its notes are not empty', async () => {
    assert.equal(head.hevy.mode, 'local-only');
    do sync = expectOk(await h.cli(['recalc-sync', '--plan', planId]));
    while (sync.continue === true);
    const answers = {
      schema: 'answers/1',
      planId,
      runId: sync.runId,
      reconcile: {},
      checkin: { recovery: 'good', sessionsFelt: 'about_right' },
      profileChanges: { injuries: { upsert: [KNEE] } },
      answers: {},
      decisions: {},
      freeText: {},
    };
    for (let round = 0; round < MAX_ROUNDS; round += 1) {
      h.state.writeInbox('answers.json', answers);
      preview = expectOk(await h.cli(['recalc-preview', '--plan', planId, '--run', sync.runId, '--answers', 'plans/_inbox/answers.json']));
      const open = preview.questions.filter((q) => !Object.hasOwn(answers.answers, q.id) && !Object.hasOwn(answers.reconcile, q.id));
      if (open.length === 0) break;
      for (const q of open) (PROGRESSION_QUESTIONS.has(q.kind) ? answers.answers : answers.reconcile)[q.id] = q.recommended ?? q.options[0].id;
    }
    assert.ok(preview.token, `recalc-preview gave no token: ${JSON.stringify(preview.questions).slice(0, 800)}`);
    assert.equal(preview.mode, 'local-only');
    assert.deepEqual(preview.writes, [], 'a local-only plan writes nothing to Hevy');
    assert.ok(preview.notes.length > 0, 'the note changes are listed although no routine is written');
    assert.equal(h.fake.requests.length, 0, 'zero requests in local-only mode');
  });

  test('each exercise that keeps its place and gains a knee caution has its new HOW line listed, with the head\'s line before it', () => {
    assert.ok(preview, 'the preview ran');
    const folder = h.state.readJson(`plans/${planId}/runs/${sync.runId}/preview.json`);
    const staged = folder.staged;
    const entries = designData().entries;
    const gained = [];
    for (const session of activeSessions(staged)) {
      for (const slot of managedSlots(session)) {
        const partner = partnerOf(head, session.key, slot);
        if (partner === null) continue;
        const added = slot.cautionIds.filter((id) => !partner.cautionIds.includes(id));
        if (added.length > 0) gained.push({ session: session.key, slot, partner, added });
      }
    }
    assert.ok(gained.length > 0, 'the knee report adds a caution to an exercise the plan keeps');
    for (const { session, slot, partner, added } of gained) {
      const name = entries.get(slot.entryId).hevy.title;
      const how = folder.manual[session].pushed.generatedLines[slot.key].HOW;
      const row = preview.notes.find((r) => r.slot === slot.key && r.label === 'HOW');
      assert.ok(row, `${slot.key} ${name}: its HOW line is listed (${JSON.stringify(preview.notes.filter((r) => r.slot === slot.key))})`);
      assert.equal(row.after, how, `${slot.key} ${name}: the HOW line the apply commits and hevy-entry.md shows`);
      assert.equal(row.before, head.runtime.pushed[session].generatedLines[partner.key].HOW, `${slot.key} ${name}: before is this exercise's own HOW line in the head`);
      const knee = entries.get(slot.entryId).cautions.filter((c) => added.includes(c.id) && c.region === 'knee');
      assert.ok(knee.length > 0, `${slot.key} ${name}: the caution added is a knee caution`);
      assert.ok(knee.some((c) => row.after.includes(c.noteText.replace(/[.!?]$/, ''))), `${slot.key} ${name}: the HOW line carries the knee caution: ${row.after}`);
    }
  });

  test('apply --confirm commits exactly the lines the preview listed, and hevy-entry.md shows each of them', async () => {
    assert.ok(preview?.token, 'the preview gave a token');
    const applied = expectOk(await h.cli(applyArgs(planId, sync.runId, preview.token, '--confirm')));
    assert.equal(applied.applied, true);
    assert.deepEqual(applied.writes, []);
    next = h.state.readJson(`plans/${planId}/plan.json`);
    assert.equal(next.header.version, 2);
    assert.deepEqual(preview.notes, expectedNoteRows(head, next), 'the listed note changes are every committed line that differs from the head\'s line of the same exercise, and no other');
    const guide = h.state.readText(`plans/${planId}/hevy-entry.md`);
    for (const row of preview.notes) assert.ok(guide.includes(row.after), `${row.slot} ${row.label}: hevy-entry.md shows the listed line`);
    assert.equal(h.fake.requests.length, 0, 'still no request to Hevy');
  });
});
