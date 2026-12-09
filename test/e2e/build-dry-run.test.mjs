// End-to-end dry run of the build-plan flow (docs/DESIGN.md 11.3, 13.3 `build-dry-run`, 13.4 "fresh-clone dry runs"):
// the engine subcommands the skill runs, in order, against the local fake with synthetic data. The requests the build
// sends are compared, byte for byte as JSON, with bodies built from the design (DESIGN 7.4, 6c, 8.15, 10.1 to 10.3).
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { loadSeed } from '../fake-hevy/server.mjs';
import {
  HOUR_MS,
  accountObjects,
  applyArgs,
  contentHash,
  expectError,
  expectOk,
  expectedBuildRequests,
  inPool,
  leaksOf,
  makeProfile,
  missingAnchors,
  noHarsher,
  noteLength,
  openBuild,
  oracleContext,
  prescriptionProblems,
  preview,
  readAndGenerate,
  readRepoJson,
  requestsSince,
  resolvedTemplate,
  routineNoteText,
  warmupLine,
  summaryMismatches,
  writesOf,
} from './build-harness.test.mjs';

const PLAN_ID = 'full-body-3x';
const PLAN_NAME = 'Full Body 3x';
const READ_PATHS = /^\/v1\/(user\/info|exercise_templates|workouts(\/count|\/events)?|body_measurements|routine_folders|routines)$/;

describe('build-plan dry run: beginner, no history, full body 3x, commercial gym, kg', { concurrency: false }, () => {
  const profile = makeProfile('beginnerFullBodyKg');
  let h;
  let steps;
  let staged;
  let runFolder;
  let ctx;
  let token;
  let runId;
  let writePlan;
  let confirmMark;
  let confirmData;

  before(async () => {
    h = await openBuild({ label: 'e2e-build-dry-run' });
  });
  after(async () => {
    await h?.close();
  });

  test('read first: doctor, connect, catalog-sync, history-sync and history-summary send only GETs (11.3 steps 1 to 3)', async () => {
    steps = await readAndGenerate(h, profile);
    assert.equal(steps.doctor.plans, 0);
    assert.deepEqual(steps.doctor.pendingApply, []);
    assert.equal(steps.connect.mode, 'online');
    assert.deepEqual(steps.connect.account, { weightUnit: 'kg', distanceUnit: 'kilometers', isPro: true });
    assert.equal(steps.connect.key.source, 'env');
    assert.notEqual(steps.connect.key.masked, h.fake.key);
    assert.equal(steps['catalog-sync'].refreshed, true);
    assert.equal(steps['catalog-sync'].templates, loadSeed('empty').templates.length);
    assert.equal(steps['history-sync'].workouts, 0);
    assert.equal(steps['history-sync'].complete, true);
    assert.equal(steps.summary.workouts.total, 0);
    const methods = new Set(h.fake.requests.map((r) => r.method));
    assert.deepEqual([...methods], ['GET'], 'nothing but GET reaches Hevy before the confirmed apply');
    for (const r of h.fake.requests) assert.match(r.path, READ_PATHS);
  });

  test('plan-new stages the profile under the slug of its name; a staged build is not yet a plan', async () => {
    assert.deepEqual(steps.planNew, { created: true, planId: PLAN_ID, name: PLAN_NAME });
    assert.ok(!h.state.exists(`plans/${PLAN_ID}/plan.json`));
    assert.deepEqual(expectOk(await h.cli(['plans-list'])).plans, []);
  });

  test(`plan-generate returns a validated plan summary: 3 sessions of 7 exercises inside the ${profile.sessionCapMin}-minute cap, no loads`, () => {
    const g = steps.generate;
    assert.equal(g.status, 'ok');
    assert.deepEqual(g.validation, { passed: true, blocking: [] });
    assert.equal(g.split.planType, 'full_body');
    assert.deepEqual(g.split.kinds, ['FB', 'FB', 'FB']);
    assert.equal(g.budget.capMin, profile.sessionCapMin, 'the cap the profile gives');
    assert.deepEqual(g.sessions.map((s) => s.title), ['A - Full Body', 'B - Full Body', 'C - Full Body']);
    for (const s of g.sessions) {
      assert.equal(s.exercises.length, 7, `${s.key}: the agreed count`);
      assert.ok(s.estMin <= g.budget.capMin, `${s.key}: ${s.estMin} min within the cap`);
      for (const e of s.exercises) assert.equal(e.load, null, `${e.slot}: no history, so no starting weight (§7)`);
    }
    for (const l of g.loads) assert.equal(l.basis, 'no_history');
  });

  test('plan-preview stages run-0001 with a token and lists exactly the permanent creates; Hevy gets only reads', async () => {
    const mark = h.fake.requests.length;
    const p = await preview(h, PLAN_ID);
    ({ runId, token } = p.data);
    runFolder = p.folder;
    staged = p.staged;
    assert.equal(runId, 'run-0001');
    assert.match(token, /^[0-9a-f]{16}$/);
    assert.equal(p.data.mode, 'hevy');
    assert.equal(p.data.kind, 'create');
    assert.deepEqual(p.data.questions, []);
    assert.deepEqual(p.data.validation, { passed: true, blocking: [] });
    assert.deepEqual(p.data.writes, [
      { op: 'POST', kind: 'folder', title: PLAN_NAME, permanent: true },
      { op: 'POST', kind: 'create', title: 'A - Full Body', permanent: true },
      { op: 'POST', kind: 'create', title: 'B - Full Body', permanent: true },
      { op: 'POST', kind: 'create', title: 'C - Full Body', permanent: true },
    ]);
    assert.equal(p.data.command, `node engine/cli.mjs apply --plan ${PLAN_ID} --run ${runId} --token ${token} --confirm`);
    const sent = requestsSince(h.fake, mark);
    assert.ok(sent.every((r) => r.method === 'GET'), 'the preview never writes to Hevy');
    assert.ok(sent.every((r) => ['/v1/user/info', '/v1/routine_folders', '/v1/routines'].includes(r.path)), sent.map((r) => r.path).join(', '));
    assert.equal(staged.name, PLAN_NAME);
    assert.equal(staged.header.noteVersion, 1);
  });

  test('the staged prescription satisfies the design rules the request bodies are built from', () => {
    ctx = oracleContext({ profile: staged.profile, catalog: loadSeed('empty').templates });
    assert.deepEqual(prescriptionProblems(staged, ctx), []);
    assert.deepEqual(missingAnchors(staged), [], 'every full-body session has a knee, hip, push and pull lift (§6)');
    assert.ok(staged.prescription.sessions.every((s) => s.agreedCount === 7));
    const tracks = Object.values(staged.prescription.tracks);
    assert.ok(tracks.every((t) => t.rx.load === null), 'no history: every weight is empty (§7)');
    assert.ok(staged.prescription.sessions.some((s) => s.slots.some((slot) => slot.supersetGroup !== null)), 'the plan pairs supersets');
  });

  test('the plan summary the skill explains shows each exercise with the sets, reps, rest and pairing that are saved (5.3, 8.16 step 2)', () => {
    assert.deepEqual(summaryMismatches(steps.generate, staged), []);
  });

  test('apply without --confirm writes writeplan.json holding the exact requests, and changes nothing else', async () => {
    const mark = h.fake.requests.length;
    const before = h.state.fileHashes('plans');
    const data = expectOk(await h.cli(applyArgs(PLAN_ID, runId, token)));
    assert.equal(data.dryRun, true);
    assert.equal(data.writePlan, `plans/${PLAN_ID}/runs/${runId}/writeplan.json`);
    writePlan = h.state.readJson(data.writePlan);
    const expected = expectedBuildRequests(staged, ctx, { draftLoads: runFolder.draftLoads });
    assert.equal(writePlan.schema, 'writeplan/1');
    assert.equal(writePlan.planId, PLAN_ID);
    assert.equal(writePlan.runId, runId);
    assert.equal(writePlan.resumes, false);
    assert.deepEqual(writePlan.requests, expected);
    assert.deepEqual(
      data.wouldWrite,
      expected.map((r) => ({
        method: r.method,
        path: r.path,
        title: r.body.routine?.title ?? r.body.routine_folder.title,
        exercises: r.body.routine?.exercises.length ?? 0,
        sets: r.body.routine?.exercises.reduce((n, e) => n + e.sets.length, 0) ?? 0,
        payloadSha256: contentHash(r.body),
      })),
    );
    assert.deepEqual(writesOf(requestsSince(h.fake, mark)), [], 'a dry run sends no write');
    const changed = Object.keys(h.state.fileHashes('plans')).filter((f) => before[f] !== h.state.fileHashes('plans')[f]);
    assert.deepEqual(changed, [`plans/${PLAN_ID}/runs/${runId}/writeplan.json`]);
    assert.ok(!h.state.exists(`plans/${PLAN_ID}/plan.json`) && !h.state.exists(`plans/${PLAN_ID}/journal.json`));
  });

  test('every note sent stays inside the 400-character budget, without "@", in the 10.1 layout with one STOP line per routine', () => {
    for (const request of writePlan.requests.slice(1)) {
      const routine = request.body.routine;
      const stops = routine.exercises.filter((e) => e.notes.split('\n').some((line) => line.startsWith('STOP: ')));
      assert.equal(stops.length, 1, `${routine.title}: the pain rule on exactly one exercise note (D-016)`);
      for (const e of routine.exercises) {
        assert.ok(noteLength(e.notes) <= 400, `${routine.title}: ${noteLength(e.notes)} characters`);
        assert.ok(!e.notes.includes('@'));
        const labels = e.notes.split('\n').map((line) => line.slice(0, line.indexOf(':')));
        assert.deepEqual(labels.slice(0, 4), ['DO', 'HOW', 'PROGRESS', 'SWAP']);
      }
      const session = staged.prescription.sessions.find((x) => x.title === routine.title);
      assert.ok(session, `${routine.title}: a session of the staged plan`);
      assert.equal(routine.notes, routineNoteText({ planName: PLAN_NAME, noteVersion: 1, fullBody: true, warmupSets: false, warmup: warmupLine(session, staged, ctx) }));
    }
  });

  // D-088 (R-07-133; BRIEF §8 "SWAP: <option 1> / <joint-friendly option 2>"): an exercise with an available swap but
  // none no harsher than it, whose D-038 line said "none as gentle here", now names that swap as option 1 for a busy
  // station and says "none gentler", so pain still skips the exercise rather than take option 1; the none line is left
  // for an exercise with no available swap at all.
  test('a note names option 1 where the D-038 line said "none as gentle here", and never offers it for pain (D-088)', () => {
    const NONE_AS_GENTLE = 'SWAP: none as gentle here; if pain says stop, skip it today.';
    const NONE_GENTLER = ' / none gentler; if pain says stop, skip it today.';
    const rows = [];
    for (const request of writePlan.requests.slice(1)) {
      const routine = request.body.routine;
      const session = staged.prescription.sessions.find((x) => x.title === routine.title);
      session.slots.forEach((slot, i) => rows.push({ slot, session, line: routine.exercises[i].notes.split('\n').find((l) => l.startsWith('SWAP: ')) }));
    }
    const candidates = (slot, session) => {
      const entry = ctx.entries.get(slot.entryId);
      const inSession = new Set(session.slots.map((s) => s.entryId));
      const harderOnly = new Set(entry.swaps.filter((w) => w.reasons.length > 0 && w.reasons.every((r) => r === 'harder')).map((w) => w.entryId));
      return [...entry.swaps.map((w) => w.entryId), ...(slot.alternatives ?? [])]
        .filter((id) => id !== entry.id && !inSession.has(id) && !harderOnly.has(id) && ctx.entries.has(id) && inPool(ctx.entries.get(id), ctx))
        .map((id) => ctx.entries.get(id));
    };
    const optionOneOnly = rows.filter(({ line }) => line.endsWith(NONE_GENTLER));
    assert.ok(optionOneOnly.length > 0, 'the build holds an exercise whose every available swap is harsher than it');
    for (const { slot, session, line } of optionOneOnly) {
      const entry = ctx.entries.get(slot.entryId);
      const available = candidates(slot, session);
      assert.deepEqual(available.filter((e) => noHarsher(e, entry)).map((e) => e.id), [], `${slot.key} ${entry.id}: no available swap is no harsher, so D-038's line said "none as gentle here"`);
      const name = line.slice('SWAP: '.length, -NONE_GENTLER.length);
      const option1 = available.find((e) => resolvedTemplate(e, ctx).title === name);
      assert.ok(option1, `${slot.key} ${entry.id}: option 1 "${name}" is one of its available swaps`);
      assert.equal(noHarsher(option1, entry), false, `${slot.key}: option 1 is harsher, so the line offers it for a busy station only`);
    }
    for (const { slot, session, line } of rows.filter((r) => r.line === NONE_AS_GENTLE)) {
      assert.deepEqual(candidates(slot, session).map((e) => e.id), [], `${slot.key} ${slot.entryId}: "none as gentle here" only for an exercise with no available swap`);
    }
  });

  test('apply with a token that is not the preview\'s is refused with TOKEN_MISMATCH and sends nothing', async () => {
    const mark = h.fake.requests.length;
    const wrong = token.replace(/^./, (c) => (c === '0' ? '1' : '0'));
    expectError(await h.cli(applyArgs(PLAN_ID, runId, wrong, '--confirm')), 5, 'TOKEN_MISMATCH');
    expectError(await h.cli(applyArgs(PLAN_ID, runId, wrong)), 5, 'TOKEN_MISMATCH');
    assert.deepEqual(writesOf(requestsSince(h.fake, mark)), []);
    assert.ok(!h.state.exists(`plans/${PLAN_ID}/plan.json`));
  });

  test('apply of a run more than 24 hours old is refused with RUN_STALE and sends nothing', async () => {
    const mark = h.fake.requests.length;
    const later = new Date(Date.parse(h.fake.control.clock.now()) + 25 * HOUR_MS).toISOString();
    expectError(await h.cli(applyArgs(PLAN_ID, runId, token, '--confirm'), { env: { GYM_PLANNER_NOW: later } }), 5, 'RUN_STALE');
    expectError(await h.cli(applyArgs(PLAN_ID, runId, token), { env: { GYM_PLANNER_NOW: later } }), 5, 'RUN_STALE');
    assert.deepEqual(writesOf(requestsSince(h.fake, mark)), []);
    assert.ok(!h.state.exists(`plans/${PLAN_ID}/journal.json`));
  });

  test('apply --confirm sends one folder POST, then one routine POST per session, each read back before the next write', async () => {
    confirmMark = h.fake.requests.length;
    confirmData = expectOk(await h.cli(applyArgs(PLAN_ID, runId, token, '--confirm')));
    const sent = requestsSince(h.fake, confirmMark);
    const account = accountObjects(h.fake);
    assert.equal(account.folders.length, 1);
    const folder = account.folders[0];
    assert.equal(folder.title, PLAN_NAME);
    const expected = expectedBuildRequests(staged, ctx, { folderId: folder.id, draftLoads: runFolder.draftLoads });
    assert.deepEqual(writesOf(sent), expected);
    const idByTitle = new Map(account.routines.map((r) => [r.title, r.id]));
    const sequence = sent.map((r) => `${r.method} ${r.path}`);
    assert.deepEqual(sequence, [
      'POST /v1/routine_folders',
      ...['A', 'B', 'C'].flatMap((k) => ['POST /v1/routines', `GET /v1/routines/${idByTitle.get(`${k} - Full Body`)}`]),
    ]);
    assert.deepEqual(
      writePlan.requests.map(({ fills, ...r }) => (r.body.routine ? { ...r, body: { routine: { ...r.body.routine, folder_id: folder.id } } } : r)),
      writesOf(sent),
      'writeplan.json is, request for request, what apply --confirm sends once the folder id is filled (13.3 dry-run-requests)',
    );
    assert.equal(confirmData.applied, true);
    assert.equal(confirmData.version, 1);
    assert.equal(confirmData.verification, 'verified');
    assert.equal(confirmData.partial, false);
    assert.deepEqual(confirmData.retired, []);
    assert.deepEqual(confirmData.writes, [
      { op: 'POST', kind: 'folder', title: PLAN_NAME, status: 'verified', id: folder.id },
      ...['A', 'B', 'C'].map((k) => ({
        op: 'POST', kind: 'create', title: `${k} - Full Body`, status: 'verified', id: idByTitle.get(`${k} - Full Body`), routineNote: 'not_readable',
      })),
    ]);
  });

  test('the committed plan.json records every Hevy id, the read-back result and the last generated notes', async () => {
    const plan = h.state.readJson(`plans/${PLAN_ID}/plan.json`);
    const account = accountObjects(h.fake);
    const folder = account.folders[0];
    const sent = writesOf(requestsSince(h.fake, confirmMark));
    assert.equal(plan.schema, 'plan/1');
    assert.equal(plan.planId, PLAN_ID);
    assert.equal(plan.name, PLAN_NAME);
    assert.deepEqual(
      { version: plan.header.version, parentVersion: plan.header.parentVersion, kind: plan.header.kind, source: plan.header.source,
        noteVersion: plan.header.noteVersion, verification: plan.header.verification },
      { version: 1, parentVersion: null, kind: 'prescription', source: 'build', noteVersion: 1, verification: 'verified' },
    );
    assert.equal(plan.hevy.mode, 'hevy');
    assert.equal(plan.hevy.folderId, folder.id);
    assert.equal(plan.hevy.folderTitle, PLAN_NAME);
    for (const session of plan.prescription.sessions) {
      const routine = account.routines.find((r) => r.title === session.title);
      assert.equal(routine.folder_id, folder.id);
      assert.equal(plan.hevy.bindings[session.key].routineId, routine.id);
      assert.equal(plan.hevy.bindings[session.key].status, 'active');
      const pushed = plan.runtime.pushed[session.key];
      assert.deepEqual(pushed.verification.status, 'verified');
      assert.equal(pushed.verification.routineNote, 'not_readable');
      const body = sent.find((r) => r.body.routine?.title === session.title).body.routine;
      assert.equal(pushed.routineNote, body.notes);
      assert.deepEqual(pushed.routineNoteLines, body.notes.split('\n'));
      session.slots.forEach((slot, i) => {
        const lines = Object.values(pushed.generatedLines[slot.key]);
        assert.equal(lines.join('\n'), body.exercises[i].notes, `${slot.key}: the stored lines are the note sent (§8, 10.5)`);
      });
    }
    assert.deepEqual(prescriptionProblems(plan, ctx), []);
    assert.deepEqual(plan.prescription, staged.prescription, 'the commit stores the prescription the preview validated');
    assert.equal(plan.validation.passed, true);
    const manifest = readRepoJson('data/exercises/manifest.json');
    assert.deepEqual(plan.versions.database, { version: manifest.databaseVersion, hash: manifest.contentHash }, '§7: the database version the plan was built on');
    assert.equal(plan.versions.rules.version, readRepoJson('data/rules.json').rulesVersion);
    assert.ok(!h.state.exists(`plans/${PLAN_ID}/journal.json`), 'the commit deletes the journal');
    const markdown = h.state.readText(`plans/${PLAN_ID}/plan.md`);
    assert.match(markdown, /\bverified\b/, 'plan.md states the read-back status (6c)');
    for (const r of sent.slice(1)) {
      assert.ok(markdown.includes(r.body.routine.title));
      for (const e of r.body.routine.exercises) assert.ok(markdown.includes(e.notes), 'plan.md shows each note exactly as written to Hevy (6c)');
    }
  });

  test('plan-show --handover and plans-list report the saved plan and its read-back status', async () => {
    const show = expectOk(await h.cli(['plan-show', '--plan', PLAN_ID, '--handover']));
    assert.equal(show.planId, PLAN_ID);
    assert.equal(show.version, 1);
    assert.equal(show.mode, 'hevy');
    assert.equal(show.verification.status, 'verified');
    assert.equal(show.folder.title, PLAN_NAME);
    assert.deepEqual(show.routines.map((r) => r.title), ['A - Full Body', 'B - Full Body', 'C - Full Body']);
    assert.deepEqual(show.rpe, { share: null, suggestTracking: true }, 'no RPE logged: suggest turning RPE tracking on (R-07-180)');
    const list = expectOk(await h.cli(['plans-list']));
    assert.equal(list.plans.length, 1);
    assert.deepEqual(
      { planId: list.plans[0].planId, name: list.plans[0].name, version: list.plans[0].version, mode: list.plans[0].mode, sessions: list.plans[0].sessions, verification: list.plans[0].verification },
      { planId: PLAN_ID, name: PLAN_NAME, version: 1, mode: 'hevy', sessions: 3, verification: 'verified' },
    );
  });

  test('the same apply command again is refused with RUN_SUPERSEDED and creates nothing more', async () => {
    const mark = h.fake.requests.length;
    expectError(await h.cli(applyArgs(PLAN_ID, runId, token, '--confirm')), 5, 'RUN_SUPERSEDED');
    assert.deepEqual(writesOf(requestsSince(h.fake, mark)), []);
    const account = accountObjects(h.fake);
    assert.equal(account.folders.length, 1);
    assert.equal(account.routines.length, 3);
  });

  test('no output, request or file of the run carries the API key (7.7)', () => {
    assert.deepEqual(leaksOf(h.runs, h.state, h.fake.key), []);
    assert.ok(h.fake.requests.every((r) => r.apiKey === 'present'));
  });
});
