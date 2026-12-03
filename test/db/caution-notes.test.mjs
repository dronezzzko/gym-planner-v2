// Every caution against its own note, on the shipped database (DESIGN.md 10.1, D-054; Stage 6 review finding
// p3-advanced P3-05, safety). An entry's setup and cues coach the full range for every lifter; a caution narrows it for
// a reported region, so it names the parts of the note its advice replaces (`noteReplaces`) and HOW leaves them out
// while the caution is in the slot's caution set. This file renders every caution of every active entry with its entry,
// as a plan does (`renderExerciseNote`, the entry's own template type), and reads the HOW line: no setup or cue left on
// it may set a depth, range, lockout, stretch, hinge, lean or position past what the caution allows, nor a grip,
// attachment, bar path or body angle that the caution changes.
//
// "Past what the caution allows" is read by dimension: a caution narrows a dimension when its noteText or its modify
// says so ("Shorter bend", "comfortable depth", "Elbows only to torso line"), and a part goes past it when it names
// that dimension's full-range end point ("Pause near full bend", "Chest near the floor", "Bar to lower ribs"). A part
// that only limits ("Only as deep as you control", "No deeper than parallel") or names a direction or tempo ("Back
// knee straight down", "Slow into the stretch") sets no end point. A caution changes a grip, attachment, bar path or
// body angle when its noteText or its modify sets another one without leaving the note's as an option ("Neutral
// grip", "Switch to a rope or an angled bar", "lower the hips toward a push-up position"); advice that only suggests
// ("a thumbs-up grip may feel better", "try a rope handle") or keeps the note's as one choice ("Straps or a goblet
// hold" beside dumbbells at the sides) changes nothing. The expected HOW lines of seated_leg_curl and box_squat are
// DESIGN.md 10.1's own examples; the step-up's is finding N6's mid-shin box; chin_up's is the grip audit's (an elbow or
// wrist caution saying "Neutral grip" beside the setup "Palms toward you" told an injured lifter to keep the grip the
// caution moves them off, the same safety problem as P3-05).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { REPOSITORY_ROOT, indexTaxonomy, loadDatabase, loadTaxonomy } from '../../engine/db/load.mjs';
import { renderExerciseNote } from '../../engine/notes/render.mjs';
import { injuryModification } from '../../engine/plan/select.mjs';
import { loadRules } from '../../engine/rules/load.mjs';

const ROOT = { root: REPOSITORY_ROOT };
const TAXONOMY = loadTaxonomy(ROOT);
const DB = loadDatabase(ROOT, TAXONOMY);
const RULES = loadRules(ROOT);
const PHRASEBOOK = JSON.parse(fs.readFileSync(path.join(REPOSITORY_ROOT, 'data', 'notes', 'en.json'), 'utf8'));
const ACTIVE = [...DB.entries.values()].filter((e) => e.status === 'active');

/** The dimensions a caution narrows (its noteText and modify) and the end points a note part sets in each. */
const DIMENSIONS = [
  {
    id: 'depth',
    narrows: /pain-free (depth|height|bend|angle)|comfortable depth|deepest pain-free|only as deep|only as far as stays (pain-free|comfortable)|shallower|partial range|small,? (comfortable )?range|\blow(er)? box\b|less knee bend|seat back (to|until)\b/i,
    goesPast: /\bat parallel\b|knee height|toward (the )?floor|near the floor|between the heels|chest to the edge|chin to chest|\b\d+ to \d+ degrees\b|deep stretch/i,
  },
  { id: 'bend', narrows: /shorter bend|short of the full bend/i, goesPast: /full bend/i },
  {
    id: 'stretch',
    narrows: /short of the deep(est)? stretch|ease into the stretch|stop the stretch|comfortable stretch|ease the stretch/i,
    goesPast: /\bdeep stretch\b|\bbig stretch\b/i,
  },
  {
    id: 'hinge and lean',
    narrows: /shorter (lean|hinge)|stand taller|more upright|lean (back )?less|higher torso|knees bent|bend the knees more|hinge only (as far|to the depth)|lower only as far|stop the hinge|stop the descent above/i,
    goesPast: /hinge to (\d+ degrees|near parallel|grip)|lean back \d+ degrees|lean in straight|hips low|body straight|bells between feet|stop at a (big|hamstring) stretch/i,
  },
  { id: 'arc', narrows: /half arc|shorter arc|small arc/i, goesPast: /past the head|to the far hip|to one hip/i },
  {
    id: 'hang',
    narrows: /short of a painful hang|no (full )?(dead |deep )?hang|no deep drop|controlled hang|before deep hang/i,
    goesPast: /full hang|(?<!near-)straight arms/i,
  },
  {
    id: 'lockout',
    narrows: /soft lockout|short of a hard lockout|no hard lockout|short of lock(ing|ed)/i,
    goesPast: /(?<!near-)straight arms|arms straight|lock out|fully straight/i,
  },
  {
    id: 'pull end',
    narrows: /torso line|line of the torso|short of (the )?body line/i,
    goesPast: /\bto (the )?(lower )?ribs\b|to the stomach|\bto the hip\b|to the lower chest|chest to the bar/i,
  },
  {
    id: 'stride and stance',
    narrows: /short(er)? steps|shorten the stride|narrower step|step out less|stance only as wide|narrow the stance/i,
    goesPast: /\blong stride\b|step wide|wide stance/i,
  },
  {
    id: 'height and reach',
    narrows: /below any painful point|only as high as stays comfortable|arms out in a T|rather than straight above|handles start higher|reach up only as far/i,
    goesPast: /raise to shoulder height|\barms up\b|straight arms reach|handles start at shoulders|return to shoulders|\breach up\b/i,
  },
  { id: 'foot placement', narrows: /feet (a little )?higher/i, goesPast: /mid-platform/i },
  { id: 'rear foot', narrows: /lower rear (foot|support)/i, goesPast: /rear foot on bench/i },
  {
    id: 'end of range',
    narrows: /comfortable range|range that stays comfortable|pain-free (part of the )?arc|stop the turn-out/i,
    goesPast: /\bfully\b|all the way|hands high|widest point|chin to chest|squeeze at the top|end pointing back/i,
  },
  { id: 'curl', narrows: /shorter curl/i, goesPast: /whole back/i },
  { id: 'lever', narrows: /one side at a time/i, goesPast: /arms, chest and legs/i },
  { id: 'overhead reach', narrows: /arms by (the|your) sides/i, goesPast: /arms forward/i },
  // The grip audit: a caution that moves the hands to a neutral or thumbs-up grip, a rope or an angled bar, or turns
  // the palms only part of the way up, against a part that sets the palms up, forward, toward you or down.
  {
    id: 'grip',
    narrows: /neutral grip|parallel handles|toward a thumbs-up grip|rope or an? angled (bar|handle)|palms only as far up/i,
    goesPast: /palms (up|down|forward|toward you)|turn palms up/i,
  },
  { id: 'bar path', narrows: /\bbar in front\b|scapular plane/i, goesPast: /head through/i },
  { id: 'body angle', narrows: /lower the hips toward/i, goesPast: /hips high/i },
];

/**
 * The grip a text names, for the check of the HOW line as the lifter reads it: "neutral" (a neutral grip, parallel
 * handles, thumbs up, palms in or facing, a rope), "palms up" (palms up or toward you, underhand) and "palms down"
 * (palms down, overhand). "Palms forward" is palms up with the arms at the sides and palms down with them overhead,
 * so it differs from "neutral" and is not told apart from the other two.
 */
const GRIPS = [
  { id: 'neutral', pattern: /neutral grip|neutral handles|parallel handles|thumbs? up|palms in\b|palms facing|\brope\b/i },
  { id: 'palms up', pattern: /palms (up|toward you)|underhand/i },
  { id: 'palms down', pattern: /palms down|overhand/i },
  { id: 'palms forward', pattern: /palms forward/i },
];
const gripsOf = (text) => new Set(GRIPS.filter((g) => g.pattern.test(text)).map((g) => g.id));
const sameGrip = (named, grip) =>
  named.has(grip) ||
  (grip === 'palms forward' && (named.has('palms up') || named.has('palms down'))) ||
  ((grip === 'palms up' || grip === 'palms down') && named.has('palms forward'));

const sentence = (text) => (/[.!?]$/.test(text) ? text : `${text}.`);

/** A prescription of the entry's template type: the HOW line depends only on the entry's note and the caution set. */
function prescription(type) {
  const none = { load: null, sets: 3, repRange: null, target: null, effort: null, topSet: null, backoff: null, durationSec: null, distanceM: null, next: null, grid: null };
  if (type === 'duration') return { scheme: 'duration', rx: { ...none, durationSec: 30 } };
  if (type === 'short_distance_weight') return { scheme: 'carry', rx: { ...none, distanceM: 20, base: { sets: 3, distanceM: 20 } } };
  return { scheme: 'double', rx: { ...none, repRange: [8, 12], target: 8, effort: { rirMin: 1, rirMax: 2 } } };
}

/** The rendered note of `entry` with the caution set `cautionIds`, at the level that fits (level 0 for every entry). */
function renderWith(entry, cautionIds) {
  const { scheme, rx } = prescription(entry.hevy.type);
  const slot = {
    key: 'A0',
    entryId: entry.id,
    templateId: entry.hevy.templateId ?? null,
    templateType: entry.hevy.type,
    trackId: 'tr-caution-1',
    managed: true,
    noteMode: 'generated',
    origin: { slotType: 'anchor' },
    scheme,
    warmups: [],
    restSeconds: 120,
    supersetGroup: null,
    cautionIds,
    extraRir: 0,
    alternatives: [],
    because: 'tier',
    clearedRegions: [],
  };
  return renderExerciseNote(slot, {
    entry,
    rx,
    unit: 'kg',
    swaps: [],
    instruction: null,
    cautionIds,
    stressByRegion: {},
    safetyLine: false,
    carried: {},
    phrasebook: PHRASEBOOK,
    R: RULES,
  });
}

/** The setup and cues left on the HOW line of `entry` with the one caution `caution`, after its noteText. */
function partsLeft(entry, caution) {
  const note = renderWith(entry, [caution.id]);
  assert.equal(note.level, 0, `${entry.id} with ${caution.id} renders in full`);
  const how = note.lines.HOW;
  const lead = `HOW: ${sentence(caution.noteText)}`;
  assert.ok(how.startsWith(lead), `${entry.id}: the HOW line opens with the caution ${caution.id}: ${how}`);
  return [entry.note.setup, ...entry.note.cues].filter((part) => how.slice(lead.length).includes(` ${sentence(part)}`));
}

/**
 * Every setup or cue left on the HOW line of `entry` with the one caution `caution` that goes past a dimension the
 * caution narrows: [{entryId, cautionId, dimension, part}].
 */
function contradictions(entry, caution) {
  const advice = `${caution.noteText} ${caution.modify}`;
  const left = partsLeft(entry, caution);
  const out = [];
  for (const dimension of DIMENSIONS) {
    if (!dimension.narrows.test(advice)) continue;
    for (const part of left) {
      if (dimension.goesPast.test(part)) out.push({ entryId: entry.id, cautionId: caution.id, dimension: dimension.id, part });
    }
  }
  return out;
}

/**
 * Every setup or cue left on the HOW line of `entry` with the one caution `caution` whose noteText names a grip, that
 * names another grip: the HOW line as the lifter reads it, the caution's words beside the note's ([{entryId, cautionId,
 * part}]).
 */
function gripClashes(entry, caution) {
  const named = gripsOf(caution.noteText);
  if (named.size === 0) return [];
  return partsLeft(entry, caution)
    .filter((part) => [...gripsOf(part)].some((grip) => !sameGrip(named, grip)))
    .map((part) => ({ entryId: entry.id, cautionId: caution.id, part }));
}

const withoutReplacements =(entry) => ({ ...entry, cautions: entry.cautions.map(({ noteReplaces: _drop, ...caution }) => caution) });

test('no caution of an active entry is contradicted by a setup or cue left on its HOW line (10.1, D-054)', () => {
  const found = [];
  let rendered = 0;
  for (const entry of ACTIVE) {
    for (const caution of entry.cautions ?? []) {
      found.push(...contradictions(entry, caution));
      rendered += 1;
    }
  }
  assert.ok(rendered >= 300, `cautions rendered: ${rendered}`);
  assert.deepEqual(found, []);
});

test('without noteReplaces the scan finds the contradictions of findings P3-05 and N6 and of the grip audit, exactly the parts the database replaces', () => {
  const found = ACTIVE.flatMap((entry) => (entry.cautions ?? []).flatMap((caution) => contradictions(withoutReplacements(entry), caution)));
  const has = (entryId, part) => found.some((f) => f.entryId === entryId && f.part === part);
  assert.ok(has('seated_leg_curl', 'Pause near full bend'), 'seated_leg_curl: "Pause near full bend" against "Shorter bend, smooth reps."');
  assert.ok(has('box_squat', 'Box at parallel, bar on upper back'), 'box_squat: "Box at parallel" against "Box at a pain-free height."');
  assert.ok(has('dumbbell_step_up', 'Solid box at knee height or lower'), 'dumbbell_step_up: the knee-height box against its knee caution');
  // The grip audit: grip, attachment, bar path, body angle and reach, past depth and range.
  const hasBy = (entryId, cautionId, dimension, part) => found.some((f) => f.entryId === entryId && f.cautionId === cautionId && f.dimension === dimension && f.part === part);
  assert.ok(hasBy('chin_up', 'neutral_grip_slow_lowering', 'grip', 'Palms toward you, shoulders down'), 'chin_up: "Palms toward you" against the elbow caution "Neutral grip, slow lowering."');
  assert.ok(hasBy('chin_up', 'neutral_grip_wrists_straight', 'grip', 'Palms toward you, shoulders down'), 'chin_up: "Palms toward you" against the wrist caution "Neutral grip, wrists straight."');
  assert.ok(hasBy('pull_up', 'neutral_grip_slow_lowering', 'grip', 'Palms forward, shoulders down'), 'pull_up: "Palms forward" against "Neutral grip, slow lowering."');
  assert.ok(hasBy('dumbbell_curl', 'thumbs_up_grip_option', 'grip', 'Turn palms up as you curl'), 'dumbbell_curl: "Turn palms up" against a thumbs-up grip');
  assert.ok(hasBy('cable_curl', 'rope_or_angled_handle', 'grip', 'Low pulley, step back, palms up'), 'cable_curl: "palms up" against a rope or an angled bar');
  assert.ok(hasBy('barbell_overhead_press', 'bar_in_front_scapular_plane', 'bar path', 'Head through at the top'), 'barbell_overhead_press: "Head through" against "Bar in front"');
  assert.ok(hasBy('pike_push_up', 'comfortable_depth_elbows_back', 'body angle', 'Hips high, body an upside-down V'), 'pike_push_up: "Hips high" against lowering the hips');
  assert.ok(hasBy('single_arm_lat_pulldown', 'comfortable_reach_elbow_to_ribs', 'height and reach', 'Single handle high, kneel, reach up'), 'single_arm_lat_pulldown: "reach up" against a comfortable reach');
  // A suggestion, or advice that keeps the note's grip or hold as one choice, changes nothing: a rope handle to try
  // beside "palms up", straps or a goblet hold beside dumbbells at the sides.
  assert.ok(!found.some((f) => f.entryId === 'cable_curl' && f.cautionId === 'lighter_stack_slow_lowering'), 'cable_curl: "try a rope handle" changes no grip');
  assert.ok(!has('dumbbell_squat', 'Dumbbells at your sides, toes out'), 'dumbbell_squat: "Straps or a goblet hold" keeps dumbbells at the sides as a choice');
  // The scan and the database agree both ways: every part the scan finds going past a caution is a part that caution
  // replaces, and every part a caution replaces is one the scan finds, so no coaching is dropped without a reason.
  const replacedBy = (entry, caution) => (caution.noteReplaces ?? []).map((p) => (p === 'setup' ? entry.note.setup : entry.note.cues[Number(p.slice(3)) - 1]));
  const unexplained = [];
  for (const entry of ACTIVE) {
    for (const caution of entry.cautions ?? []) {
      const parts = replacedBy(entry, caution);
      for (const f of found.filter((x) => x.entryId === entry.id && x.cautionId === caution.id)) {
        if (!parts.includes(f.part)) unexplained.push(`${entry.id}: ${caution.id} leaves "${f.part}", which goes past its ${f.dimension}`);
      }
      for (const part of parts) {
        if (!found.some((x) => x.entryId === entry.id && x.cautionId === caution.id && x.part === part)) unexplained.push(`${entry.id}: ${caution.id} replaces "${part}", which the scan finds going past nothing it narrows`);
      }
    }
  }
  assert.deepEqual(unexplained, []);
});

test('the HOW lines of DESIGN.md 10.1: the replaced part is left out, the other parts keep their order', () => {
  const how = (id, cautionId) => renderWith(DB.entries.get(id), [cautionId]).lines.HOW;
  assert.equal(how('seated_leg_curl', 'pivot_aligned_shorter_bend'), 'HOW: Shorter bend, smooth reps. Knees at the pivot, pad at heels. Curl the heels under. Lower slowly.');
  assert.equal(how('box_squat', 'box_height_pain_free'), 'HOW: Box at a pain-free height. Sit back to the box. Touch lightly, stay tight. Drive up through heels.');
  assert.equal(how('dumbbell_step_up', 'lower_box_slow_step_down'), 'HOW: Mid-shin box, slow step down. Front leg does the work. Push through front foot. Step down slowly.');
  assert.equal(how('chin_up', 'neutral_grip_wrists_straight'), 'HOW: Neutral grip, wrists straight. Elbows down, chin over bar. Chest up, neck long. Slow to straight arms.');
  // A caution of another region leaves the part in place: the setup and cues coach the full range for everyone else.
  assert.equal(how('box_squat', 'stay_braced_on_box'), 'HOW: Stay braced on the box. Box at parallel, bar on upper back. Sit back to the box. Touch lightly, stay tight. Drive up through heels.');
  assert.equal(how('chin_up', 'shoulders_set_front_pull'), 'HOW: Elbows in front, no full dead hang. Palms toward you, shoulders down. Elbows down, chin over bar. Chest up, neck long.');
});

test('no caution that names a grip on the HOW line is followed by a setup or cue that names another grip (10.1, D-054)', () => {
  const found = [];
  let named = 0;
  for (const entry of ACTIVE) {
    for (const caution of entry.cautions ?? []) {
      if (gripsOf(caution.noteText).size > 0) named += 1;
      found.push(...gripClashes(entry, caution));
    }
  }
  assert.ok(named >= 10, `cautions naming a grip: ${named}`);
  assert.deepEqual(found, []);
  // Without noteReplaces the same check finds the clashes of the grip audit: "Neutral grip" beside "Palms toward you"
  // or "Palms forward", a thumbs-up grip beside "Turn palms up", a rope beside "palms up" or "palms down on the bar".
  const before = ACTIVE.flatMap((entry) => (entry.cautions ?? []).flatMap((caution) => gripClashes(withoutReplacements(entry), caution)));
  const key = (f) => `${f.entryId}: ${f.cautionId}: ${f.part}`;
  assert.deepEqual(before.map(key).sort(), [
    'bar_pushdown: rope_or_angled_bar_soft_lockout: High pulley, palms down on the bar',
    'cable_curl: rope_or_angled_handle: Low pulley, step back, palms up',
    'chin_up: neutral_grip_slow_lowering: Palms toward you, shoulders down',
    'chin_up: neutral_grip_wrists_straight: Palms toward you, shoulders down',
    'dumbbell_curl: thumbs_up_grip_option: Dumbbells at sides, palms forward',
    'dumbbell_curl: thumbs_up_grip_option: Turn palms up as you curl',
    'pull_up: neutral_grip_slow_lowering: Palms forward, shoulders down',
  ]);
});

test('with every caution of an entry in the caution set at once, its HOW line still holds at least two cues (R-08-011)', () => {
  const short = [];
  for (const entry of ACTIVE) {
    const ids = (entry.cautions ?? []).map((c) => c.id);
    if (ids.length === 0) continue;
    const how = renderWith(entry, ids).lines.HOW;
    const cues = entry.note.cues.filter((cue) => how.includes(` ${sentence(cue)}`));
    if (cues.length < 2) short.push(`${entry.id}: ${how}`);
  }
  assert.deepEqual(short, []);
});

// ---------------------------------------------------------------------------------------------------------------
// Two cautions of one entry against each other (grip audit 2026-12-03, finding grip/F1, safety). A lifter who reports
// two regions an entry loads gets both cautions on one HOW line, so their advice must not point opposite ways: the
// walking lunge's knee caution asked for a longer stride ("Long stride, soft steps.", "Take a longer stride") while its
// hip caution shortened it ("Shorten the stride a little"). D-054 holds a caution against its own note; this holds the
// cautions of an entry against one another. Each caution's advice is its noteText and its modify, read without the
// phrases they rule out ("rather than flared out", "never tipped down", "not the back arched"). A pair opposes when one
// caution moves a dimension one way and the other the other way, neither naming both; two cautions whose noteTexts each
// name a grip oppose when they name no grip in common.
// ---------------------------------------------------------------------------------------------------------------

/** The dimensions two cautions could move in opposite directions: [id, one way, the other way]. */
const OPPOSITES = [
  ['stride length', /\blong(er)? (stride|step)|lengthen the (stride|stance)|long(er)? stance|step (back )?far enough|front foot further forward/i, /\bshort(er)? (stride|step)s?\b|shorten the (stride|step|stance)|shorter stance/i],
  ['stance width', /\bwid(e|er) (stance|step)|step wide|feet (a little |slightly )?wider|stance wider/i, /narrow(er)? (the )?(stance|step)|stance only as wide|step out less/i],
  ['grip width', /\bwid(e|er|en) (the )?(palms-up )?grip|widen the (palms-up )?grip/i, /narrow(er)? grip|close grip|grip no wider|moderate grip/i],
  ['depth', /\b(go|squat|sit|lower) deeper\b|full depth|below parallel|as deep as you can/i, /shallower|less deep|stop above|pain-free (depth|bend|height)|comfortable depth|only as deep|short(en|er)? (the )?range|less knee bend/i],
  ['tempo', /\b(fast(er)?|explosive(ly)?|quick(ly|er)?|speed up)\b/i, /\bslow(ly|er|ing)?\b/i],
  ['torso angle', /more upright|stand taller|torso (stays |more )?upright|lean (back )?less|higher torso/i, /lean(ing)? (slightly |further |more )?forward|hinge further|more forward lean/i],
  ['elbow position', /elbows? tucked|tuck(ing)? (the |them )?elbows|elbows? (in|close)\b/i, /elbows? (out|wide|flared)|flare (the )?elbows/i],
  ['support height', /raise the (box|bench|bar|pins|support)|higher (box|bench|support)|bench higher/i, /lower (the )?(box|bench|step|rear support|support|bar)\b|\blow(er)? (box|bench)\b/i],
  ['foot height', /feet (a little |slightly )?higher/i, /feet (a little |slightly )?lower/i],
  ['lockout', /\block out\b|full lockout|lock the (arms|knees)/i, /soft lockout|short of a hard lockout|knees soft|not locked|no hard lockout/i],
  ['assistance', /add assistance|more assistance/i, /less assistance|remove assistance/i],
];

/** A caution's advice with the phrases it rules out removed (each up to the end of its clause). */
const adviceOf = (caution) => `${caution.noteText}. ${caution.modify}`.replace(/\b(rather than|instead of|never|not|no|without)\b[^,;.]*/gi, ' ');

/** The dimensions on which the cautions `a` and `b` of one entry point opposite ways, and "grip" for disjoint grips. */
function opposed(a, b) {
  const [x, y] = [adviceOf(a), adviceOf(b)];
  const out = [];
  for (const [id, one, other] of OPPOSITES) {
    const [x1, x2, y1, y2] = [one.test(x), other.test(x), one.test(y), other.test(y)];
    if ((x1 && !x2 && y2 && !y1) || (x2 && !x1 && y1 && !y2)) out.push(id);
  }
  const [ga, gb] = [gripsOf(a.noteText), gripsOf(b.noteText)];
  if (ga.size > 0 && gb.size > 0 && ![...ga].some((grip) => [...gb].some((other) => sameGrip(new Set([other]), grip)))) out.push('grip');
  return out;
}

const pairsOf = (entry) => {
  const cautions = entry.cautions ?? [];
  return cautions.flatMap((a, i) => cautions.slice(i + 1).map((b) => [a, b]));
};

test('no two cautions of an active entry give opposite advice when both regions are reported (grip audit F1, safety)', () => {
  const found = [];
  let pairs = 0;
  for (const entry of ACTIVE) {
    for (const [a, b] of pairsOf(entry)) {
      pairs += 1;
      // Rendered together, as a plan does for a lifter who reports both regions: both texts are on the HOW line.
      const note = renderWith(entry, [a.id, b.id]);
      assert.ok(note.level < 3, `${entry.id}: ${a.id} and ${b.id} render with both cautions (level ${note.level})`);
      for (const caution of [a, b]) assert.ok(note.lines.HOW.includes(sentence(caution.noteText)), `${entry.id}: HOW holds ${caution.id}: ${note.lines.HOW}`);
      for (const dimension of opposed(a, b)) found.push(`${entry.id}: ${a.region} ${a.id} against ${b.region} ${b.id}: ${dimension}`);
    }
  }
  assert.ok(pairs >= 150, `caution pairs rendered: ${pairs}`);
  assert.deepEqual(found, []);
});

test('the scan finds the walking lunge as the grip audit found it: a knee caution asking for a longer stride beside the hip caution that shortens it', () => {
  const lunge = DB.entries.get('dumbbell_walking_lunge');
  const knee = lunge.cautions.find((c) => c.region === 'knee');
  const hip = lunge.cautions.find((c) => c.region === 'hip');
  assert.ok(/shorten the stride/i.test(hip.modify), 'test setup: the hip caution shortens the stride');
  const before = {
    ...knee,
    noteText: 'Long stride, soft steps.',
    modify: 'Take a longer stride so the front shin stays near vertical, land softly through the whole foot, lower only as deep as stays pain-free, or switch to reverse lunges.',
  };
  assert.deepEqual(opposed(before, hip), ['stride length']);
  // As shipped the knee caution sets no stride: depth and a soft landing, which the hip caution's advice shares.
  assert.deepEqual(opposed(knee, hip), []);
  assert.equal(
    renderWith(lunge, [knee.id, hip.id]).lines.HOW,
    'HOW: Soft steps, pain-free depth. Stride and depth you own. Dumbbells at sides, clear path. End with steps to spare. Back knee straight down.',
  );
  // A lifter who reports only the knee keeps the note's own "Long stride", which nothing then contradicts.
  assert.equal(
    renderWith(lunge, [knee.id]).lines.HOW,
    'HOW: Soft steps, pain-free depth. Dumbbells at sides, clear path. Long stride. End with steps to spare. Back knee straight down.',
  );
});

test('the scan also finds opposite grips, grip widths and rest positions on a pair, and leaves advice that only rules a direction out', () => {
  const caution = (noteText, modify) => ({ id: 'x', region: 'shoulder', noteText, modify });
  assert.deepEqual(opposed(caution('Neutral grip, slow lowering.', 'Switch to a neutral grip.'), caution('Palms toward you.', 'Keep the palms toward you.')), ['grip']);
  assert.deepEqual(opposed(caution('Wider grip on the bar.', 'Take a wider grip.'), caution('Moderate grip.', 'Grip no wider than 1.5 shoulder widths.')), ['grip width']);
  assert.deepEqual(opposed(caution('Elbows tucked.', 'Keep the elbows tucked in.'), caution('Elbows out.', 'Let the elbows flare out.')), ['elbow position']);
  // "rather than flared out" rules flaring out; it does not ask for it.
  assert.deepEqual(opposed(caution('Elbows tucked.', 'Keep the elbows tucked in rather than flared out.'), caution('Chest up.', 'Keep the chest up.')), []);
});

test('grip audit F2: the pike push-up shoulder caution that replaces "Hips high" says where the hips go', () => {
  const pike = DB.entries.get('pike_push_up');
  const shoulder = pike.cautions.find((c) => c.region === 'shoulder');
  assert.deepEqual(shoulder.noteReplaces, ['setup']);
  assert.equal(renderWith(pike, [shoulder.id]).lines.HOW, 'HOW: Hips lower, comfortable depth. Head just ahead of hands. Elbows angled back. Press to straight arms.');
});

// Stage 6 P8-F04 (safety; §6 failure only on low-risk work; DESIGN.md 6a V8): the one-legged dumbbell calf raise on a
// step goes to failure only because the free hand holds a wall, so its HOW line names the wall at every compaction
// level (the setup, which level 3 keeps), and so does each other entry whose low-risk failure rests on a support the
// note had dropped: the cable glute kickback's and single-arm cable lateral raise's frame, and the single-leg press's
// stops.
test('P8-F04: every compaction level of the notes whose low-risk failure rests on a support names it', () => {
  const cases = [
    ['single_leg_dumbbell_calf_raise', /\bwall\b/],
    ['cable_glute_kickback', /\bframe\b/],
    ['single_arm_cable_lateral_raise', /\bframe\b/],
    ['single_leg_press', /\bstops\b/],
  ];
  for (const [id, support] of cases) {
    const entry = DB.entries.get(id);
    assert.equal(entry.failure.lowRisk, true, `${id}: a low-risk failure`);
    assert.match(entry.note.setup, support, `${id}: the setup, which every level keeps, names the support`);
    const how = renderWith(entry, []).lines.HOW;
    assert.match(how, support, `${id}: ${how}`);
  }
  assert.equal(renderWith(DB.entries.get('single_leg_dumbbell_calf_raise'), []).lines.HOW,
    'HOW: Dumbbell in one hand, other on a wall. Rise high onto the big toe. Heel below the step. Dumbbell stays still.');
});

// ---------------------------------------------------------------------------------------------------------------
// Stage 6 finding p2-intermediate P2F-05: entries that hold the bar across the upper back share that position's
// cautions. The position loads the shoulders through the grip and the neck where the bar sits, so every bar_on_back
// entry rates both regions at stress 1 or more and carries a caution for each, and C2 (injuryModification: the first
// caution of a reported region at stress 1 when the entry has one) puts it on the HOW line. The back squat told a
// lifter with a sore shoulder "Wider grip on the bar.", but the Smith-machine squat, the box squat, the good morning and
// the Smith-machine calf raise had no shoulder caution (and the good morning no neck caution), so the stall swap from
// the back squat to the Smith-machine squat silently dropped the cue the build had promised.
// ---------------------------------------------------------------------------------------------------------------

const IX = indexTaxonomy(TAXONOMY);
const BAR_ON_BACK = ACTIVE.filter((e) => e.tags.includes('bar_on_back'));
const BAR_POSITION_REGIONS = ['shoulder', 'neck'];
const reported = (region) => [{ region, severity: 'mild' }];

test('every bar-on-back entry rates the shoulder and the neck and carries a caution for each (P2F-05)', () => {
  assert.ok(BAR_ON_BACK.length >= 5, `bar-on-back entries: ${BAR_ON_BACK.map((e) => e.id).join(', ')}`);
  const missing = [];
  for (const entry of BAR_ON_BACK) {
    for (const region of BAR_POSITION_REGIONS) {
      if (!(entry.joints[region] >= 1)) missing.push(`${entry.id} rates the ${region} ${entry.joints[region]}`);
      if (!entry.cautions.some((c) => c.region === region)) missing.push(`${entry.id} has no ${region} caution`);
    }
  }
  assert.deepEqual(missing, []);
});

test("every bar-on-back entry's shoulder caution is the back squat's sourced grip cue, and grip is one of its adjustments (P2F-05)", () => {
  const squat = DB.entries.get('barbell_back_squat').cautions.find((c) => c.region === 'shoulder');
  assert.equal(squat.noteText, 'Wider grip on the bar.');
  for (const entry of BAR_ON_BACK) {
    const first = entry.cautions.find((c) => c.region === 'shoulder');
    assert.equal(first.id, squat.id, `${entry.id}: the shoulder caution C2 applies`);
    assert.equal(first.noteText, squat.noteText, entry.id);
    assert.deepEqual(first.sources, squat.sources, entry.id);
    assert.deepEqual(first.attributions, squat.attributions, entry.id);
    assert.equal(first.noteReplaces, undefined, `${entry.id}: no note part sets a grip`);
    assert.ok(entry.adjustments.includes('grip'), `${entry.id}: the caution's remedy is a grip adjustment`);
  }
});

test('a lifter who reports a shoulder or a neck keeps the bar-position cue on every bar-on-back exercise, the Smith-machine squat a stalled back squat swaps to included (P2F-05)', () => {
  for (const entry of BAR_ON_BACK) {
    for (const region of BAR_POSITION_REGIONS) {
      const { modifications } = injuryModification(entry, reported(region), RULES, IX);
      const caution = entry.cautions.find((c) => c.region === region);
      assert.deepEqual(modifications, [caution.id], `${entry.id}: the ${region} caution is applied at stress ${entry.joints[region]}`);
      const how = renderWith(entry, modifications).lines.HOW;
      assert.ok(how.startsWith(`HOW: ${sentence(caution.noteText)}`), `${entry.id}: ${how}`);
    }
  }
  const smith = DB.entries.get('smith_machine_squat');
  assert.equal(
    renderWith(smith, injuryModification(smith, reported('shoulder'), RULES, IX).modifications).lines.HOW,
    'HOW: Wider grip on the bar. Stops set, feet slightly forward. Brace, then unhook. Knees track over toes. Drive the floor away.',
  );
});
