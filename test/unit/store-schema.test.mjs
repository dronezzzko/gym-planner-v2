// The plan files of the store tests are valid plan files (package S4-15; DESIGN.md 6c plan file and Slot, section 9
// C17 "sharing one supersetSource, and supersetSource plan on every slot outside a pair"; schemas/plan.schema.json):
// every plan of the S4-15T fixtures, every plan.json and history file commitPlan writes from them, and every rollback
// candidate built from them. The plans a confirmed apply commits are checked in store-apply-build and
// store-apply-recalc.test.mjs. So the store is tested on plans the engine can produce, not on shapes it never writes.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { validateJson } from '../../engine/util/json-schema.mjs';
import { REPO, clone, fixture, store, tempState } from './store-harness.test.mjs';

const PLAN_SCHEMA = JSON.parse(fs.readFileSync(path.join(REPO, 'schemas', 'plan.schema.json'), 'utf8'));
const FIXTURE_PLANS = { e17: ['v5', 'v6', 'v7'], rollback: ['head', 'target'], markdown: ['hevyPlan', 'localPlan'] };

const problems = (plan) => validateJson(PLAN_SCHEMA, plan);

describe('the S4-15T fixture plans are valid plan files (schemas/plan.schema.json, DESIGN.md 6c)', () => {
  for (const [name, keys] of Object.entries(FIXTURE_PLANS)) {
    for (const key of keys) {
      test(`test/fixtures/engine/store-${name}.json ${key}`, () => {
        assert.deepEqual(problems(fixture(name)[key]), []);
      });
    }
  }

  test('every slot says who formed its pair: plan outside a pair, one source shared by the members of a pair (6c, C17)', () => {
    for (const [name, keys] of Object.entries(FIXTURE_PLANS)) {
      for (const key of keys) {
        for (const session of fixture(name)[key].prescription.sessions) {
          const groups = new Map();
          for (const slot of session.slots) {
            assert.ok(['plan', 'user'].includes(slot.supersetSource), `store-${name} ${key} ${slot.key}: ${slot.supersetSource}`);
            if (slot.supersetGroup === null) assert.equal(slot.supersetSource, 'plan', `store-${name} ${key} ${slot.key} is outside a pair`);
            else groups.set(slot.supersetGroup, [...(groups.get(slot.supersetGroup) ?? []), slot.supersetSource]);
          }
          for (const [group, sources] of groups) assert.equal(new Set(sources).size, 1, `store-${name} ${key} session ${session.key} pair ${group}`);
        }
      }
    }
  });
});

describe('the plans the store writes from them are valid plan files', () => {
  test('commitPlan: E17 v6 and v7 committed on v5, each plan.json and history file', (t) => {
    const ts = tempState(t, 'schema-commits');
    const E17 = fixture('e17');
    ts.writeHead(E17.v5);
    for (const next of [E17.v6, E17.v7]) {
      store('commitPlan')(ts.paths, 'full-body-3x', clone(next));
      assert.deepEqual(problems(ts.readJson(ts.planFile('full-body-3x'))), [], `plan.json at version ${next.header.version}`);
    }
    for (const version of [5, 6]) assert.deepEqual(problems(ts.readJson(ts.historyFile('full-body-3x', version))), [], `history v${version}`);
  });

  for (const [label, headKey, targetKey, name] of [
    ['E17 rollback v7 -> v5', 'v7', 'v5', 'e17'],
    ['the safety carry-over rollback v12 -> v9', 'head', 'target', 'rollback'],
  ]) {
    for (const scope of ['all', 'structure', 'loads']) {
      test(`buildRollbackCandidate, ${label}, scope ${scope}: the candidate's plan`, () => {
        const plans = fixture(name);
        const candidate = store('buildRollbackCandidate')(clone(plans[headKey]), clone(plans[targetKey]), { scope });
        assert.deepEqual(problems(candidate.plan), []);
      });
    }
  }
});
