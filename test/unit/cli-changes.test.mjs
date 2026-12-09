// Tests for the previews' per-exercise change list (package S4-16; DESIGN.md 5.3 `changes`, 4.19; BRIEF §9 "a compact
// per-exercise diff (old -> new, with the reason)"; Stage 6 findings P3-02 and P6-08), on the store harness's toy
// plan (synthetic, D-010). Each case stages a next version by hand and reads `changesOf`, the list recalc-preview and
// rollback-preview print: its rows carry what the routine is written with (the overlays rendered), the plan's own
// values beside them under an overlay, a row for every exercise whose routine changes, and loads only as text.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { changesOf } from '../../engine/commands/recalc-preview.mjs';
import { exerciseSets, renderedRx } from '../../engine/commands/_view.mjs';
import { easyWeekOverlay, painOverlay } from '../../engine/progress/overlays.mjs';
import { DB, RULES, buildVersion } from './store-fake-harness.test.mjs';

const I = { R: RULES, db: DB };
const AT = '2026-12-02T09:00:00.000Z';
const LOAD_KEYS = new Set(['load', 'topLoad', 'backoffLoad', 'ceiling']);

function next(head, mutate) {
  const staged = structuredClone(head);
  staged.header = { ...staged.header, version: 2, parentVersion: 1 };
  staged.changelog = [];
  mutate(staged);
  return staged;
}

const managedSlots = (plan) => plan.prescription.sessions.filter((s) => s.status === 'active').flatMap((s) => s.slots).filter((slot) => slot.managed !== false);

/** A loaded weight track of the toy plan given a load on its grid (the toy build has no history, so loads start empty). */
function loadedHead() {
  const head = buildVersion();
  const track = Object.values(head.prescription.tracks)
    .find((t) => t.templateType === 'weight_reps' && t.grid?.kind === 'linear' && Array.isArray(t.rx.repRange) && t.slots.length === 1);
  assert.ok(track, 'the toy plan has a weight exercise of one slot on a linear grid');
  track.rx.load = track.grid.base + 20 * track.grid.step;
  return { head, trackId: track.trackId };
}

function rawLoads(value, at = '$', out = []) {
  if (Array.isArray(value)) value.forEach((v, i) => rawLoads(v, `${at}[${i}]`, out));
  else if (value !== null && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (LOAD_KEYS.has(k) && typeof v === 'number') out.push(`${at}.${k}`);
      rawLoads(v, `${at}.${k}`, out);
    }
  }
  return out;
}

describe('changes: what the routine is written with (DESIGN.md 5.3; P3-02)', () => {
  test('a progression row under a pain hold shows the lighter values written, the new base beside them', () => {
    const { head, trackId } = loadedHead();
    const staged = next(head, (p) => {
      const track = p.prescription.tracks[trackId];
      const before = structuredClone(track.rx);
      track.rx.load += track.grid.step;
      p.prescription.overlays['ov-0001'] = painOverlay({ id: 'ov-0001', tracks: [trackId], region: 'knee', appliedIn: 2, appliedAt: AT }, RULES);
      p.changelog = [
        { id: 'c1', kind: 'OVERLAY_ADDED', scope: { overlay: 'ov-0001', tracks: [trackId] }, paths: ['/overlays/ov-0001'], from: null, to: { kind: 'PAIN_REDUCTION' }, reason: { code: 'PAIN_REPORTED', params: { region: 'knee' } } },
        { id: 'c2', kind: 'LOAD_UP', scope: { trackId, slots: [...track.slots] }, paths: [`/tracks/${trackId}/rx`], from: before, to: structuredClone(track.rx), reason: { code: 'ALL_SETS_AT_TOP', params: {} } },
      ];
    });
    const slot = managedSlots(staged).find((s) => s.trackId === trackId);
    const written = renderedRx(staged, slot, I).shown;
    const own = renderedRx(staged, slot, I, { base: true }).shown;
    const held = renderedRx(head, managedSlots(head).find((s) => s.key === slot.key), I).shown;
    assert.notEqual(written.load, own.load, 'the hold makes the written load lighter than the plan\'s own');
    const all = changesOf(staged, head, I);
    assert.deepEqual(all.filter((r) => r.slot === null).map((r) => [r.kind, r.to]), [['OVERLAY_ADDED', { kind: 'PAIN_REDUCTION' }]], 'the hold itself is one plan-level row');
    const rows = all.filter((r) => r.slot === slot.key);
    assert.deepEqual(rows.map((r) => r.kind), ['LOAD_UP'], 'the held exercise keeps the row of its own item, without a duplicate');
    for (const row of rows) {
      assert.deepEqual(row.from, held, `${row.kind}: from is what the routine held`);
      assert.equal(row.to.load, written.load, `${row.kind}: to is the lighter load the write plan sends, not the new base`);
      assert.deepEqual(row.to.effort, written.effort);
      assert.equal(row.to.lighter, true);
      assert.equal(row.base.to.load, own.load, `${row.kind}: base gives the plan's own load, which comes back after the hold`);
      assert.equal(row.base.to.lighter, undefined);
    }
  });

  // Stage 6 finding p3 N2, on the worked example of P3-06 ([PRO 2.14]): bench 80 kg x 8-12, target 10, effort 2-3 with
  // one rep of injury reserve owed to the pain reduction. The hold renders 62.5 kg; "better" builds back from there
  // toward floor(8000 x (30 + 10 + 1) / (30 + 10 + 2)) = 7809 -> 77.5 kg, restarting at 8, never back to 80 kg.
  test('a pain hold\'s base is the load the build-back reaches, less the reserve\'s owed cut, restarting at lo', () => {
    const head = buildVersion();
    const track = Object.values(head.prescription.tracks).find((t) => t.method === 'double' && t.templateType === 'weight_reps' && t.grid?.kind === 'linear' && t.slots.length === 1);
    assert.ok(track, 'the toy plan has a double weight exercise of one slot on a linear grid');
    track.grid = { ...track.grid, base: 2000, step: 250, max: null };
    track.rx = { ...track.rx, load: 8000, target: 10, repRange: [8, 12], effort: { rirMin: 2, rirMax: 3 } };
    track.base = { ...track.base, repRange: [8, 12], effort: { rirMin: 2, rirMax: 3 } };
    const staged = next(head, (p) => {
      const t = p.prescription.tracks[track.trackId];
      t.counters = { ...t.counters, loadDowns: [...(t.counters?.loadDowns ?? []), { kind: 'RESERVE_OWED', rir: 1 }] };
      t.state = 'PAIN_HOLD';
      p.prescription.overlays['ov-0001'] = painOverlay({ id: 'ov-0001', tracks: [track.trackId], region: 'shoulder', appliedIn: 2, appliedAt: AT }, RULES);
      p.changelog = [
        { id: 'c1', kind: 'OVERLAY_ADDED', scope: { overlay: 'ov-0001', tracks: [track.trackId] }, paths: ['/overlays/ov-0001'], from: null, to: { kind: 'PAIN_REDUCTION' }, reason: { code: 'PAIN_REPORTED', params: { region: 'shoulder' } } },
        { id: 'c2', kind: 'PAIN_HOLD', scope: { trackId: track.trackId, slots: [...track.slots] }, paths: [`/tracks/${track.trackId}/state`], from: { state: 'PROGRESSING' }, to: { state: 'PAIN_HOLD' }, reason: { code: 'PAIN_REPORTED', params: { region: 'shoulder' } } },
      ];
    });
    const [row] = changesOf(staged, head, I).filter((r) => r.slot !== null);
    assert.equal(row.kind, 'PAIN_HOLD');
    assert.deepEqual([row.from.load, row.to.load, row.to.lighter], ['80 kg', '62.5 kg', true], 'this week: 80 % of 80 kg, on the grid in the easier direction');
    assert.deepEqual([row.base.to.load, row.base.to.target, row.base.to.buildsBack], ['77.5 kg', 8, true], 'after the hold: built back toward 77.5 kg from the lighter load, restarting at 8');
    assert.deepEqual(row.base.to.effort, { rirMin: 2, rirMax: 3 }, 'the reserve stays on the base');
    assert.deepEqual([row.base.from.load, row.base.from.buildsBack], ['80 kg', undefined], 'the head held no pain reduction: its own prescription');
  });

  test('a plan-wide easy week gives every exercise it changes a row of its own, with this week\'s values', () => {
    const head = buildVersion();
    const staged = next(head, (p) => {
      p.prescription.overlays['ov-0001'] = easyWeekOverlay({ id: 'ov-0001', scope: 'plan', daysPerWeek: 3, appliedIn: 2, appliedAt: AT, reason: { code: 'PLANNED', params: {} } }, RULES);
      p.changelog = [{ id: 'c1', kind: 'OVERLAY_ADDED', scope: { overlay: 'ov-0001' }, paths: ['/overlays/ov-0001'], from: null, to: { kind: 'EASY_WEEK' }, reason: { code: 'PLANNED', params: {} } }];
    });
    const changed = managedSlots(staged).filter((slot) => {
      const before = renderedRx(head, slot, I)?.raw ?? null;
      const after = renderedRx(staged, slot, I)?.raw ?? null;
      return JSON.stringify(before) !== JSON.stringify(after);
    });
    assert.ok(changed.length > 0, 'the easy week changes what some routine exercises hold');
    const rows = changesOf(staged, head, I);
    assert.deepEqual(rows.map((r) => r.slot).sort(), changed.map((s) => s.key).sort(), 'one row per changed exercise, none without a slot');
    for (const row of rows) {
      assert.equal(row.kind, 'OVERLAY_ADDED');
      assert.equal(row.reason, 'PLANNED');
      assert.equal(row.to.lighter, true);
      assert.ok(row.base, 'the plan\'s own values come with the lighter week');
    }
  });

  test('a routine change that no item names still gets a row, so nothing written is left out', () => {
    const head = buildVersion();
    const staged = next(head, (p) => {
      p.prescription.overlays['ov-0001'] = easyWeekOverlay({ id: 'ov-0001', scope: 'plan', daysPerWeek: 3, appliedIn: 2, appliedAt: AT, reason: { code: 'PLANNED', params: {} } }, RULES);
    });
    const rows = changesOf(staged, head, I);
    assert.ok(rows.length > 0);
    for (const row of rows) {
      assert.equal(row.kind, null);
      assert.equal(row.reason, 'RENDERED');
      assert.equal(row.to.lighter, true);
    }
  });

  test('a session item explains the exercises of its session that change and no item names', () => {
    const { head, trackId } = loadedHead();
    const staged = next(head, (p) => {
      p.prescription.tracks[trackId].rx.load += p.prescription.tracks[trackId].grid.step;
      const session = p.prescription.sessions.find((s) => s.slots.some((slot) => slot.trackId === trackId));
      p.changelog = [{ id: 'c1', kind: 'RESTRUCTURE', scope: { sessions: [session.key] }, paths: ['/sessions', '/tracks'], from: null, to: { sessions: 1 }, reason: { code: 'PROFILE_CHANGE', params: {} } }];
    });
    const slot = managedSlots(staged).find((s) => s.trackId === trackId);
    const rows = changesOf(staged, head, I);
    assert.deepEqual(rows.map((r) => [r.slot, r.kind]), [[slot.key, 'RESTRUCTURE']]);
    assert.equal(rows[0].to.load, renderedRx(staged, slot, I).shown.load);
    assert.equal(rows[0].to.sessions, 1, 'the item\'s own values stay');
  });

  test('a rest change keeps its own values and shows the exercise\'s prescription beside them', () => {
    const { head, trackId } = loadedHead();
    const key = managedSlots(head).find((s) => s.trackId === trackId).key;
    const staged = next(head, (p) => {
      const slot = managedSlots(p).find((s) => s.key === key);
      const before = slot.restSeconds;
      slot.restSeconds = before + 30;
      p.changelog = [{ id: 'c1', kind: 'ADOPTED_EDIT', scope: { session: key[0], slot: key }, paths: [], from: { restSeconds: before, restSource: 'plan' }, to: { restSeconds: before + 30, restSource: 'user' }, reason: { code: 'APP_EDIT', params: {} } }];
    });
    const [row] = changesOf(staged, head, I);
    assert.equal(row.slot, key);
    assert.equal(row.to.restSeconds, row.from.restSeconds + 30);
    assert.equal(row.to.load, row.from.load, 'the load does not change');
    assert.match(row.to.load, / (kg|lb)$/);
  });
});

// Stage 6 findings p7 N1 and P5-08: a restructure lays a session out again and keys its slots by position, so a key
// can name one exercise in the head and another in the staged plan. Every row's from and to must be its own exercise's.
describe('changes: a restructure that reorders a session (p7 N1, P5-08)', () => {
  const nameOf = (entryId) => DB.entries.get(entryId).hevy.title;
  const session = (plan, key) => plan.prescription.sessions.find((s) => s.key === key);
  const rx = (view) => Object.fromEntries(Object.entries(view).filter(([k]) => ['load', 'sets', 'repRange', 'target', 'effort', 'topSet', 'backoff', 'durationSec', 'distanceM', 'lighter'].includes(k)));

  /**
   * Head B: rdl, goblet squat, calf raise, overhead press, pulldown, plank, each weight exercise with a load of its own.
   * The staged B, keyed by position as a layout keys it: overhead press first with one set fewer, rdl, the face pull
   * added where the calf raise was (B2 names another exercise on each side), goblet squat, pulldown, plank. `order`
   * gives the head's order the restructure starts from (an adopted app reorder moves it first).
   */
  function restructured(order = null) {
    const head = buildVersion();
    let n = 0;
    for (const t of Object.values(head.prescription.tracks)) {
      if (t.templateType !== 'weight_reps') continue;
      n += 1;
      t.rx.load = t.grid.kind === 'list' ? [...t.grid.loads].sort((a, b) => a - b)[Math.min(n, t.grid.loads.length - 1)] : t.grid.base + 4 * n * t.grid.step;
    }
    const b = session(head, 'B');
    const byEntry = (plan, entryId) => session(plan, 'B').slots.find((s) => s.entryId === entryId) ?? session(plan, 'A').slots.find((s) => s.entryId === entryId);
    if (order !== null) b.slots = order.map((entryId) => b.slots.find((s) => s.entryId === entryId));
    const staged = next(head, (p) => {
      const track = (entryId) => p.prescription.tracks[byEntry(head, entryId).trackId];
      const sb = session(p, 'B');
      const was = new Map(session(head, 'B').slots.map((s, i) => [s.entryId, { slot: s, position: i + 1 }]));
      const layout = ['ohp_bb', 'rdl_bb', 'face_pull', 'goblet_squat', 'lat_pulldown', 'plank'];
      sb.slots = layout.map((entryId, i) => ({ ...structuredClone(was.get(entryId)?.slot ?? byEntry(head, entryId)), key: `B${i}` }));
      for (const t of Object.values(p.prescription.tracks)) t.slots = t.slots.filter((k) => !k.startsWith('B'));
      sb.slots.forEach((s) => p.prescription.tracks[s.trackId].slots.push(s.key));
      track('ohp_bb').rx.sets -= 1;
      track('ohp_bb').base.sets -= 1;
      p.changelog = [{ id: 'c0', kind: 'RESTRUCTURE', scope: { sessions: ['B'] }, paths: ['/sessions', '/tracks'], from: null, to: { sessions: 3 }, reason: { code: 'PROFILE_CHANGE', params: {} } }];
      sb.slots.forEach((s, i) => {
        const old = was.get(s.entryId);
        const sets = p.prescription.tracks[s.trackId].rx.sets;
        const oldSets = old ? head.prescription.tracks[old.slot.trackId].rx.sets : null;
        const fields = old ? ['sets', 'position'].filter((k) => (k === 'sets' ? oldSets !== sets : old.position !== i + 1)) : null;
        if (fields !== null && fields.length === 0) return;
        const view = { sets, position: i + 1 };
        p.changelog.push({
          id: `c${i + 1}`, kind: 'OPTION_APPLIED', scope: { session: 'B', slot: s.key, trackId: s.trackId }, paths: [`/sessions/1/slots/${i}`],
          from: old ? Object.fromEntries(fields.map((k) => [k, k === 'sets' ? oldSets : old.position])) : null,
          to: old ? Object.fromEntries(fields.map((k) => [k, view[k]])) : { entryId: s.entryId, templateId: s.templateId, ...view },
          reason: { code: 'PROFILE_CHANGE', params: {} },
        });
      });
      const calf = was.get('calf_machine');
      p.changelog.push({
        id: 'c9', kind: 'OPTION_APPLIED', scope: { session: 'B', slot: calf.slot.key, trackId: calf.slot.trackId }, paths: ['/sessions/1/slots'],
        from: { entryId: 'calf_machine', sets: head.prescription.tracks[calf.slot.trackId].rx.sets, position: calf.position }, to: null, reason: { code: 'PROFILE_CHANGE', params: {} },
      });
    });
    return { head, staged };
  }

  function assertOwnValues(head, staged) {
    const rows = changesOf(staged, head, I).filter((r) => r.slot !== null);
    assert.ok(rows.length >= 4, 'a row per moved, changed, added and removed exercise');
    const headB = session(head, 'B').slots;
    const stagedB = session(staged, 'B').slots;
    for (const row of rows) {
      const after = stagedB.find((s) => s.key === row.slot && nameOf(s.entryId) === row.name) ?? null;
      const before = headB.find((s) => nameOf(s.entryId) === row.name) ?? null;
      assert.ok(after !== null || before !== null, `${row.slot} ${row.name}: the row names an exercise of B`);
      if (after === null) {
        assert.equal(row.slot, before.key, `${row.name}: a removed exercise keeps its key in the head`);
        assert.equal(stagedB.some((s) => s.entryId === before.entryId), false);
      }
      assert.deepEqual(row.from === null ? null : rx(row.from), before === null ? null : renderedRx(head, before, I).shown, `${row.slot} ${row.name}: from is that exercise's own routine values`);
      assert.deepEqual(row.to === null ? null : rx(row.to), after === null ? null : renderedRx(staged, after, I).shown, `${row.slot} ${row.name}: to is that exercise's own routine values`);
    }
    return rows;
  }

  /** The overhead press in the head's B: its sets (the toy build's, D-060: taken from the plan, never fixed) and position. */
  function headPress(head) {
    const index = session(head, 'B').slots.findIndex((s) => s.entryId === 'ohp_bb');
    assert.ok(index >= 0, 'the head\'s B holds the overhead press');
    const sets = head.prescription.tracks[session(head, 'B').slots[index].trackId].rx.sets;
    assert.ok(sets >= 2, `the press has a set to lose: ${sets}`);
    return { sets, position: index + 1 };
  }

  test('each row\'s from and to are its own exercise\'s, wherever the layout moved it', () => {
    const { head, staged } = restructured();
    const rows = assertOwnValues(head, staged);
    const ohp = rows.find((r) => r.name === nameOf('ohp_bb'));
    const press = headPress(head);
    assert.deepEqual([ohp.slot, ohp.from.sets, ohp.to.sets, ohp.from.position, ohp.to.position], ['B0', press.sets, press.sets - 1, press.position, 1], 'the press moved first with a set fewer');
    assert.notEqual(ohp.from.load, rows.find((r) => r.name === nameOf('rdl_bb')).from.load, 'not the values of B0 in the head (the rdl)');
    const atB2 = rows.filter((r) => r.slot === 'B2').map((r) => [r.name, r.from === null, r.to === null]);
    assert.deepEqual(atB2.sort(), [[nameOf('face_pull'), true, false], [nameOf('calf_machine'), false, true]].sort(), 'B2 is the calf raise removed and the face pull added, never one exercise\'s values on the other');
  });

  test('after an adopted app reorder, every row of the restructure still belongs to its named exercise', () => {
    const { head, staged } = restructured(['ohp_bb', 'rdl_bb', 'goblet_squat', 'calf_machine', 'lat_pulldown', 'plank']);
    staged.changelog.unshift({ id: 'cm', kind: 'ADOPTED_EDIT', scope: { session: 'B' }, paths: ['/sessions/1/slots'], from: ['B0', 'B1', 'B2', 'B3', 'B4', 'B5'], to: ['B3', 'B0', 'B1', 'B2', 'B4', 'B5'], reason: { code: 'APP_EDIT', params: {} } });
    const rows = assertOwnValues(head, staged);
    assert.ok(rows.every((r) => r.slot.startsWith('B')), 'no row reaches into another session');
    const press = headPress(head);
    assert.deepEqual(rows.filter((r) => r.name === nameOf('ohp_bb')).map((r) => [r.slot, r.from.sets, r.to.sets]), [['B0', press.sets, press.sets - 1]]);
  });
});

describe('changes: every load in the exercise\'s unit (P6-08)', () => {
  test('nested back-off loads, ceilings and loads of an item without a routine view are text, never hundredths', () => {
    const { head, trackId } = loadedHead();
    const staged = next(head, (p) => {
      const track = p.prescription.tracks[trackId];
      p.changelog = [
        { id: 'c1', kind: 'PAIN_HOLD', scope: { trackId: 'tr-gone' }, paths: [], from: { load: 6000, backoff: { sets: 2, repRange: [5, 6], load: 5500 } }, to: { load: 5000, backoff: { sets: 2, repRange: [5, 6], load: 4500 }, ceiling: 6000 }, reason: { code: 'PAIN_BETTER', params: {} } },
        { id: 'c2', kind: 'PAIN_HOLD', scope: { trackId, slots: [...track.slots] }, paths: [], from: { state: 'PAIN_HOLD' }, to: { state: 'PROGRESSING', ceiling: track.rx.load }, reason: { code: 'PAIN_BETTER', params: {} } },
      ];
    });
    const rows = changesOf(staged, head, I);
    assert.deepEqual(rawLoads(rows), []);
    const gone = rows.find((r) => r.slot === null);
    assert.equal(gone.to.backoff.load, '45 kg');
    assert.equal(gone.to.ceiling, '60 kg');
    const held = rows.find((r) => r.slot !== null);
    assert.match(held.to.ceiling, / kg$/);
    assert.equal(held.to.state, 'PROGRESSING');
  });
});

// DESIGN.md 10.1: "a hold or a carry states no RIR" (its injury reserve is said in words, 8.1 change 133), so what the
// user confirms gives it no effort either: the plan summary, plan-show and a preview row show what its DO line reads
// (the plank of a strength plan, e2e cli-contract), though its track stores an effort because plan.schema.json needs
// one. A comparison of what is written reads the reserve phrase instead.
describe('views: a hold or a carry shows no effort, as its DO line states none (10.1)', () => {
  const holdSlot = (plan) => managedSlots(plan).find((s) => plan.prescription.tracks[s.trackId].method === 'duration');
  const weightSlot = (plan) => managedSlots(plan).find((s) => plan.prescription.tracks[s.trackId].templateType === 'weight_reps');

  test('renderedRx and exerciseSets give a hold no effort, and a weight exercise its RIR target', () => {
    const head = buildVersion();
    const hold = holdSlot(head);
    assert.ok(hold, 'the toy plan holds a plank');
    assert.ok(head.prescription.tracks[hold.trackId].rx.effort, 'its track stores an effort');
    const view = renderedRx(head, hold, I);
    assert.deepEqual([view.raw.effort, view.shown.effort, view.shown.durationSec], [null, null, 30]);
    assert.equal(renderedRx(head, hold, I, { base: true }).shown.effort, null, 'nor the plan\'s own values');
    assert.equal(exerciseSets(head, hold, I).effort, null, 'the plan summary and plan-show show none');
    const weight = weightSlot(head);
    assert.deepEqual(renderedRx(head, weight, I).shown.effort, head.prescription.tracks[weight.trackId].rx.effort);
    assert.match(exerciseSets(head, weight, I).effort, /^\d+(-\d+)? RIR$/);
  });

  test('a timed carry shows none either', () => {
    const head = buildVersion();
    const slot = holdSlot(head);
    const track = head.prescription.tracks[slot.trackId];
    Object.assign(slot, { scheme: 'carry', templateType: 'weight_duration' });
    Object.assign(track, { method: 'carry', templateType: 'weight_duration', base: { ...track.base, durationSec: 30 } });
    assert.equal(renderedRx(head, slot, I).shown.effort, null);
    assert.equal(exerciseSets(head, slot, I).effort, null);
  });

  test('a preview row of a hold under a pain hold gives no effort, the lighter rendering and the plan\'s own values', () => {
    const head = buildVersion();
    const hold = holdSlot(head);
    const staged = next(head, (p) => {
      p.prescription.overlays['ov-0001'] = painOverlay({ id: 'ov-0001', tracks: [hold.trackId], region: 'lower_back', appliedIn: 2, appliedAt: AT }, RULES);
      p.changelog = [{ id: 'c1', kind: 'OVERLAY_ADDED', scope: { overlay: 'ov-0001', tracks: [hold.trackId] }, paths: ['/overlays/ov-0001'], from: null, to: { kind: 'PAIN_REDUCTION' }, reason: { code: 'PAIN_REPORTED', params: { region: 'lower_back' } } }];
    });
    const rows = changesOf(staged, head, I).filter((r) => r.slot === hold.key);
    assert.ok(rows.length > 0, 'the hold changes what the plank\'s routine holds');
    for (const row of rows) {
      assert.deepEqual([row.from.effort, row.to.effort, row.base.to.effort], [null, null, null], `${row.kind}: no effort where the DO line states none`);
      assert.equal(row.to.lighter, true);
    }
  });

  test('a hold whose stored effort alone changes is not a routine change; one whose DO line gains the reserve is', () => {
    const head = buildVersion();
    const hold = holdSlot(head);
    const raised = (p) => {
      const rx = p.prescription.tracks[hold.trackId].rx;
      rx.effort = { rirMin: rx.effort.rirMin + 1, rirMax: rx.effort.rirMax + 1 };
    };
    assert.deepEqual(changesOf(next(head, raised), head, I), [], 'its DO line reads the same, so no row');
    const reserved = next(head, (p) => {
      raised(p);
      managedSlots(p).find((s) => s.key === hold.key).extraRir = RULES.get('effort.injuryExtraRir').add;
    });
    const rows = changesOf(reserved, head, I);
    assert.deepEqual(rows.map((r) => [r.slot, r.reason]), [[hold.key, 'RENDERED']], 'the reserve said in words is a change of what is written');
    assert.equal(rows[0].to.effort, null);
  });
});
