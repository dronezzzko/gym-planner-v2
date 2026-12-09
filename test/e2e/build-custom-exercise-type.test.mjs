// The custom-exercise consent can name the exercise type (R-04-040; BRIEF §4 "custom exercises"; PLATFORM-FACTS
// H-EX-2 and H-EX-6; D-015; DESIGN.md 5.2 `catalog-sync` and `exercise-search`, 5.3 preview `writes`), end to end
// through the real CLI against the local fake with synthetic data (D-010; nothing reaches Hevy, BUILD-RULES 1).
//
// A custom exercise is created with an exercise type that can never be edited afterwards, not even in the app, so the
// skill must say which type before the user agrees. The engine gives it: `catalog-sync` and `exercise-search` give
// `customType` on every database exercise the plan may create as a custom exercise (an entry without a Hevy template
// of its own, `hevy.status` "unresolved", that the account lacks: reason `not_found`), and the build preview's
// custom-exercise write gives `type`, the type its POST sends. Types are Hevy's create-side names (D-015): the read-side
// `bodyweight_weighted` and `bodyweight_assisted` are created as `bodyweight_reps` and `bodyweight_assisted_reps`, and
// every other creatable type keeps its name.
//
// The account here lists every built-in template the database maps (the persona driver's catalog), so only entries
// without a Hevy template are unavailable; the profile consents to one of them, the Reverse Nordic, and pins it to
// session A, so the plan creates it.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { LIST_CAPS } from '../../engine/commands/_output.mjs';
import { REPO_ROOT } from '../helpers/temp-state.mjs';
import { expectOk, makeProfile, openBuild, preview, readAndGenerate } from './build-harness.test.mjs';

const CUSTOM = 'reverse_nordic';
const CREATE_SIDE = Object.freeze({ bodyweight_weighted: 'bodyweight_reps', bodyweight_assisted: 'bodyweight_assisted_reps' });
const createSide = (type) => CREATE_SIDE[type] ?? type;

/** Every active database entry by id, in the database's order. */
function databaseEntries() {
  const root = path.join(REPO_ROOT, 'data', 'exercises');
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
  const out = new Map();
  for (const slice of manifest.slices) {
    for (const entry of JSON.parse(fs.readFileSync(path.join(root, `${slice}.json`), 'utf8')).entries) out.set(entry.id, entry);
  }
  return out;
}

/** Each built-in template a database entry maps, as Hevy's list shows a built-in (H-EX-1). */
function databaseTemplates(entries) {
  const byId = new Map();
  for (const entry of entries.values()) {
    const { hevy } = entry;
    if (hevy.status !== 'resolved' || byId.has(hevy.templateId)) continue;
    byId.set(hevy.templateId, {
      id: hevy.templateId, title: hevy.title, type: hevy.type, primary_muscle_group: hevy.snapshot.primary,
      secondary_muscle_groups: [...hevy.snapshot.secondary], equipment: hevy.snapshot.equipment, is_custom: false, thumbnail_url: null,
    });
  }
  return [...byId.values()];
}

describe('the custom-exercise consent can name the exercise type (R-04-040)', { concurrency: false }, () => {
  const entries = databaseEntries();
  let h;
  let steps;

  before(async () => {
    h = await openBuild({ label: 'e2e-build-custom-type', extraTemplates: databaseTemplates(entries) });
    const profile = makeProfile('beginnerFullBodyKg', {
      consents: { customExercises: [CUSTOM] },
      overrides: { pin: [{ session: 'A', entryId: CUSTOM }] },
    });
    steps = await readAndGenerate(h, profile);
  });
  after(async () => {
    await h?.close();
  });

  test('the fixture: the Reverse Nordic has no Hevy template of its own, and the account holds no exercise of its custom title', async () => {
    const entry = entries.get(CUSTOM);
    assert.equal(entry.status, 'active');
    assert.equal(entry.hevy.status, 'unresolved');
    assert.equal(typeof entry.hevy.customTitle, 'string');
    assert.equal(entry.hevy.type, 'reps_only');
    const held = expectOk(await h.cli(['exercise-search', '--q', 'reverse-nordic', '--templates'])).hits;
    assert.ok(!held.some((t) => t.title === entry.hevy.customTitle), JSON.stringify(held));
    assert.equal(steps.generate.status, 'ok', 'the consented, pinned exercise gives a plan without open decisions');
  });

  test('catalog-sync: every unavailable entry the plan may create as a custom exercise gives the type it would be created with, and no other one does', () => {
    const sync = steps['catalog-sync'];
    assert.ok(sync.unavailable.length < LIST_CAPS.unavailable, 'the list is whole, below its cap (5.1)');
    const item = sync.unavailable.find((u) => u.entryId === CUSTOM);
    assert.deepEqual(item, { entryId: CUSTOM, reason: 'not_found', customType: 'reps_only' });
    for (const u of sync.unavailable) {
      const entry = entries.get(u.entryId);
      if (u.reason === 'not_found' && entry.hevy.status === 'unresolved') {
        assert.equal(u.customType, createSide(entry.hevy.type), `${u.entryId}: created as ${entry.hevy.type}`);
      } else {
        assert.ok(!Object.hasOwn(u, 'customType'), `${u.entryId} (${u.reason}, ${entry.hevy.status}) cannot be created: ${JSON.stringify(u)}`);
      }
    }
  });

  test('exercise-search: the hit of an exercise the plan may create gives its type; an exercise the account holds gives none', async () => {
    const hits = expectOk(await h.cli(['exercise-search', '--q', 'reverse-nordic'])).hits;
    const hit = hits.find((x) => x.entryId === CUSTOM);
    assert.ok(hit, JSON.stringify(hits));
    assert.equal(hit.available, false);
    assert.equal(hit.customType, 'reps_only');
    const squat = expectOk(await h.cli(['exercise-search', '--q', 'squat'])).hits;
    assert.ok(squat.some((x) => x.available), 'the account holds a squat');
    for (const x of squat.filter((y) => y.available)) assert.ok(!Object.hasOwn(x, 'customType'), `${x.entryId}: ${JSON.stringify(x)}`);
  });

  test('plan-preview: the custom-exercise write names its title and the type its POST creates; no other write gives a type', async () => {
    const p = await preview(h, steps.planNew.planId);
    assert.ok(p.data.token, JSON.stringify(p.data).slice(0, 800));
    const templates = p.data.writes.filter((w) => w.kind === 'template');
    assert.deepEqual(templates, [{ op: 'POST', kind: 'template', title: entries.get(CUSTOM).hevy.customTitle, permanent: true, type: 'reps_only' }]);
    for (const w of p.data.writes.filter((x) => x.kind !== 'template')) assert.ok(!Object.hasOwn(w, 'type'), JSON.stringify(w));
    const request = p.folder.requests.find((r) => r.method === 'POST' && r.path === '/v1/exercise_templates');
    assert.equal(request.body.exercise.exercise_type, templates[0].type, 'the type named is the type the apply sends');
  });
});
