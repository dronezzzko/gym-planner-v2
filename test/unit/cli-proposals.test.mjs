// Tests for the previews' proposal options (package S4-16; DESIGN.md 5.3 `proposals`; Stage 6 findings P9R-03 and
// P5-05), on the store harness's toy plan (synthetic, D-010). An option carries what taking it changes, in the
// exercise's unit, so the skill quotes the option's own numbers: a jump's load, the range it re-bases to and the reps
// it restarts at, a set option's count, and for a generated restructure the weekly volume per muscle before and after,
// each session's minutes and the exercises it moves.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { proposalsOf } from '../../engine/commands/recalc-preview.mjs';
import { DB, RULES, buildVersion } from './store-fake-harness.test.mjs';

const I = { R: RULES, db: DB };

function plan() {
  const head = buildVersion();
  const track = Object.values(head.prescription.tracks).find((t) => t.templateType === 'weight_reps' && t.grid?.kind === 'list' && t.slots.length === 1);
  assert.ok(track, 'the toy plan has a dumbbell exercise of one slot');
  track.rx.load = 600;
  return { head, track };
}

describe('proposal options carry their own numbers (P9R-03, P5-05)', () => {
  test('a coarse step\'s jump gives its load in the exercise\'s unit, the re-based range and the restart; a set option its count', () => {
    const { head, track } = plan();
    const [view] = proposalsOf([{
      proposalId: 'pr-000000000001', kind: 'COARSE_STEP', scope: { trackId: track.trackId },
      reason: { code: 'JUMP_TOO_LARGE', params: { load: 600, top: 23 } },
      options: [
        { id: 'SWAP_VARIATION', effect: { direction: 'finer' }, validatorOk: false, blockedBy: 'NO_ELIGIBLE_SWAP' },
        { id: 'SET_COUNT', effect: { sets: 5, direction: 1 }, validatorOk: true },
        { id: 'CHANGE_REP_RANGE', effect: { repRange: [8, 12], load: 750, target: 8 }, validatorOk: true },
        { id: 'TAKE_THE_JUMP', effect: { load: 750, target: 9, repRange: [9, 23], expectedReps: 7 }, validatorOk: true },
      ],
      recommended: 'TAKE_THE_JUMP',
    }], head, I, []);
    assert.deepEqual(view.reason.params, { load: '6 kg', top: 23 });
    const byId = Object.fromEntries(view.options.map((o) => [o.id, o]));
    assert.deepEqual(byId.TAKE_THE_JUMP, { id: 'TAKE_THE_JUMP', label: 'Take the jump', validatorOk: true, load: '7.5 kg', repRange: [9, 23], target: 9, expectedReps: 7 });
    assert.deepEqual(byId.CHANGE_REP_RANGE, { id: 'CHANGE_REP_RANGE', label: 'Change rep range', validatorOk: true, load: '7.5 kg', repRange: [8, 12], target: 8 });
    assert.deepEqual(byId.SET_COUNT, { id: 'SET_COUNT', label: 'Set count', validatorOk: true, sets: 5 });
    assert.deepEqual(byId.SWAP_VARIATION, { id: 'SWAP_VARIATION', label: 'Swap variation', validatorOk: false, blockedBy: 'NO_ELIGIBLE_SWAP' }, 'a swap carries no prescription of its own');
  });

  test('a generated restructure gives the weekly sets per muscle before and after, each session\'s minutes and the moves', () => {
    const { head } = plan();
    const volume = { setsBefore: 40, setsAfter: 46, raised: ['chest', 'lats'], lowered: [], weekly: { chest: [4, 7], lats: [5, 8] } };
    const [view] = proposalsOf([{
      proposalId: 'pr-000000000002', kind: 'RETURN_TO_LEVEL', scope: {}, reason: { code: 'RETURNING_DONE', params: {} },
      options: [
        {
          id: 'GENERATED', validatorOk: true,
          effect: { generated: true, sessions: 3, exercises: [6, 6, 6], minutes: { A: 52, B: 55, C: 50 }, volume, reordered: [{ session: 'A', from: 'A3', to: 'A0' }] },
        },
        { id: 'CAP_70', validatorOk: true, effect: { generated: true, label: 'a 70-minute cap', profile: { sessionCapMin: 70 }, minutes: { A: 64 }, decisions: [{ code: 'VOLUME_BELOW_FLOOR', scope: { muscle: 'biceps' }, extra: 1 }] } },
      ],
      recommended: 'GENERATED',
    }], head, I, []);
    const [generated, longer] = view.options;
    assert.deepEqual(generated, {
      id: 'GENERATED', label: 'Generated', validatorOk: true, volume, minutes: { A: 52, B: 55, C: 50 }, reordered: [{ session: 'A', from: 'A3', to: 'A0' }],
    });
    assert.deepEqual(longer, {
      id: 'CAP_70', label: 'A 70-minute cap', validatorOk: true, profile: { sessionCapMin: 70 },
      decisions: [{ code: 'VOLUME_BELOW_FLOOR', scope: { muscle: 'biceps' } }], minutes: { A: 64 },
    });
  });
});
