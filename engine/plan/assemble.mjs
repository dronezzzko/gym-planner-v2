import { canonicalJson } from '../util/canonical.mjs';
import { fail } from '../util/errors.mjs';
import { addedLoadKit, indexTaxonomy, loadClassFor, repClassOf } from '../db/load.mjs';
import { floorG, gridFor, kgToC } from '../load/grid.mjs';
import { createTrack } from '../progress/decide.mjs';
import { renderTrack } from '../progress/overlays.mjs';
import { breathingRule, placeStopLine, renderExerciseNote, renderRoutineNote } from '../notes/render.mjs';
import { personalMarkers } from '../notes/phrasebook.mjs';
import { analysePool, isMedical, noteSwapIds } from './select.mjs';
import { carryTrackEffort } from './structure.mjs';
import { stampFor, validatePlan } from './validate.mjs';

/**
 * From baseline to draft (DESIGN.md 8.16, 6c; progression-and-versions.md 2.1 to 2.3): slots from the baseline's
 * exercises with the plan's own rests and pairs, tracks shared by the slots that prescribe one template the same way
 * (scheme and the whole base prescription: sets, ranges and effort, since a slot holds no set count of its own, 6c;
 * one starting-load result each, the first slot's, whose week-one note instruction the track keeps as `weekOne`,
 * `createTrack`), the warm-up loads of 8.5, the exercise notes with the STOP line placed and the routine notes
 * (section 10), each session's `agreedCount`, then the shared validator on the draft (its week-one note instructions
 * included: every slot's is its track's `weekOne`, in the notes and in `draft.loads`, as every later run renders it),
 * so the stamp certifies the notes the draft returns; a passing draft gets the stamp. Pure: the clock is the caller's
 * `asOf`.
 */

const LOWER_SIDES = new Set(['knee', 'hip']);
const ADDED_LOAD = 'added_load';
// DESIGN.md 8.4: the answer whose unit an added load without its own answer takes, by its kit (4.16 `addedLoadKit`).
const KIT_CLASS = { dumbbells: 'dumbbell', kettlebells: 'kettlebell' };
const GENERATOR_CODES = new Set([
  'VOLUME_BELOW_FLOOR', 'VOLUME_ABOVE_CEILING', 'MUSCLE_ZERO', 'FREQUENCY_ONCE', 'COVERAGE_GAP', 'NEGLECTED_MISSING',
  'BALANCE_OUT_OF_TOLERANCE', 'PATTERN_WAIVED', 'COUNT_TOO_SMALL', 'COUNT_REDUCED', 'MUST_INCLUDE_UNAVAILABLE',
  'MUST_INCLUDE_NO_SLOT', 'MUST_INCLUDE_OVER_COUNT', 'SUPERSET_COMPETING', 'SUPERSET_HEAVY', 'SUPERSET_DECLINED', 'REST_OUTSIDE_RANGE',
  'CAP_TOO_SHORT', 'COUNT_MISMATCH', 'SESSIONS_EXCEED_DAYS', 'ROUTINE_OVER_150_SETS', 'REST_OFF_GRID', 'REP_SCHEME', 'EFFORT',
  'HEALTH_EFFORT', 'HEALTH_EXCLUDED', 'INJURY_EXCLUDED', 'INJURY_CAUTION_MISSING', 'INJURY_RESERVE_MISSING',
  'EXERCISE_EXCLUDED', 'EQUIPMENT_UNAVAILABLE', 'SUPERSET_NUMBERING', 'SUPERSET_NOT_ADJACENT', 'SUPERSET_SINGLE', 'SUPERSET_RESTS',
]);

/**
 * The draft plan of DESIGN.md 8.16 from a baseline plan and the strength module's starting loads.
 * @param {{baseline: object, loads: object[], profile: object, db: object, rules: object, taxonomy: object,
 *   grids: Record<string, object | null> | null, phrasebook: object | null, asOf: string, resolution?: object,
 *   account?: {isPro: boolean}}} x `grids`: the Grid per load class in the profile's unit (gridFor), used where it is
 *   in the exercise's unit [STR J2] and otherwise built again in that unit; `grids.added_load` is not read, since an
 *   added load's grid depends on the entry: `gridFor` with the entry's kit (`addedLoadKit` on the profile's closed
 *   inventory, DESIGN.md 4.7, 4.16, 8.1 change 125); `resolution`: the catalog resolution the baseline was generated
 *   with (else rebuilt from the baseline's templates and removals)
 * @returns {{schema: string, prescription: object, draft: {loads: object[], findings: object[], notes: object,
 *   routineNotes: object, stop: object, warmupLoads: object, validation: {passed: boolean, blocking: string[]}},
 *   validation: object | null}} `validation` is the stamp of a passing draft, else null
 * @throws {import('../util/errors.mjs').EngineError} INPUT_INVALID for a baseline exercise naming an entry the
 *   database lacks; GENERATOR_SELF_CHECK when the shared validator rejects an `ok` baseline on a generator check
 */
export function assembleDraft(x) {
  const { baseline, profile, db, rules: R, taxonomy } = x;
  const ix = indexTaxonomy(taxonomy);
  const asOf = x.asOf;
  const loadsByKey = new Map(listOf(x.loads).map((l) => [l.key, l]));
  const resolution = x.resolution ?? rebuiltResolution(baseline, db, profile);
  const pool = analysePool({ profile, db, rules: R, taxonomy, resolution });
  const bodyweightKg = Number.isFinite(profile?.bodyweight?.kg) ? profile.bodyweight.kg : null;
  const reasons = pool.flags.conservative.reasons;
  const effortCtx = {
    R,
    beginner: profile?.experience?.confirmed === 'beginner',
    conservative: pool.flags.conservative.value === true,
    healthLimited: pool.flags.health.flag === true || reasons.includes('minor'),
    medical: isMedical(reasons),
  };

  const tracks = {};
  const trackByKey = new Map();
  const perTemplate = new Map();
  const sessions = listOf(baseline?.sessions).map((s) => {
    const slots = listOf(s.exercises).map((ex) => {
      const entry = db.entries.get(ex.entryId);
      if (!entry) fail('INPUT_INVALID', `The baseline's exercise ${ex.key} names ${JSON.stringify(ex.entryId)}, which is not in the database.`, { slot: ex.key ?? null });
      const rx = rxOf(ex, entry, effortCtx);
      const shareKey = canonicalJson([ex.templateId, ex.scheme, rx, ex.durationSec ?? null, ex.distanceM ?? null]);
      let trackId = trackByKey.get(shareKey);
      if (trackId === undefined) {
        const n = (perTemplate.get(ex.templateId) ?? 0) + 1;
        perTemplate.set(ex.templateId, n);
        trackId = `tr-${ex.templateId}-${n}`;
        trackByKey.set(shareKey, trackId);
        const loadClass = loadClassFor(entry, ix) ?? 'none';
        const kit = loadClass === ADDED_LOAD ? addedLoadKit(entry, pool.inventory, ix) : null;
        const unit = unitOf(profile, entry, loadClass, kit);
        const grid = loadClass === ADDED_LOAD ? gridFor(ADDED_LOAD, unit, profile?.equipment?.grids ?? null, R, kit) : gridOf(x.grids, loadClass, unit, profile, R);
        const bodyweightC = bodyweightKg === null ? null : kgToC(bodyweightKg, unit, R);
        const side = ix.patterns.get(entry.movementPattern)?.side;
        tracks[trackId] = createTrack({
          trackId,
          slots: [],
          rx,
          start: loadsByKey.get(ex.key) ?? null,
          grid,
          entry,
          unit,
          method: ex.scheme,
          templateId: ex.templateId,
          templateType: ex.templateType,
          version: 1,
          repClass: repClassOf(entry, ix),
          bodyweightC,
          lowerBody: LOWER_SIDES.has(side),
        }, R);
      }
      tracks[trackId].slots.push(ex.key);
      const origin = { slotType: ex.slot?.type ?? 'adopted' };
      if (typeof ex.slot?.anchor === 'string') origin.anchor = ex.slot.anchor;
      if (typeof ex.slot?.muscle === 'string') origin.muscle = ex.slot.muscle;
      return {
        key: ex.key,
        entryId: ex.entryId,
        templateId: ex.templateId,
        templateType: ex.templateType,
        trackId,
        managed: true,
        noteMode: 'generated',
        origin,
        scheme: ex.scheme,
        warmups: listOf(ex.sets).filter((set) => set.type === 'warmup').map((set) => ({ reps: set.repRange.start, loadPct: set.loadPct })),
        restSeconds: ex.restSeconds,
        restSource: 'plan',
        supersetGroup: ex.supersetGroup ?? null,
        supersetSource: 'plan',
        cautionIds: [...listOf(ex.modifications)],
        extraRir: ex.extraRir ?? 0,
        alternatives: [...new Set(listOf(ex.alternatives))],
        because: typeof ex.because === 'string' ? ex.because : 'id',
        clearedRegions: [],
      };
    });
    const agreed = baseline.exerciseCount?.perSession?.[s.key];
    return {
      key: s.key,
      title: s.title,
      kind: s.kind,
      status: 'active',
      agreedCount: Number.isInteger(agreed) && agreed >= 1 ? agreed : Math.max(1, slots.length),
      userRoutineLines: [],
      slots,
    };
  });
  const prescription = {
    sessions,
    tracks,
    overlays: {},
    planState: { state: 'ACTIVE', lastEasyWeekEnd: null, lastVolumeChange: null, overlayHistory: [] },
  };

  const notes = {};
  const stop = {};
  const routineNotes = {};
  const fullBodyPlan = sessions.length > 0 && sessions.every((s) => s.kind === 'FB');
  const markers = personalMarkers(profile, taxonomy, translated(x.phrasebook), db);
  const breathing = breathingRule(profile);
  for (const s of sessions) {
    const rendered = new Map();
    const ctxOf = new Map();
    for (const slot of s.slots) {
      const ctx = noteContext(slot, s, tracks[slot.trackId], { db, pool, resolution, phrasebook: x.phrasebook ?? null, R, bodyweightKg, breathing });
      ctxOf.set(slot.key, ctx);
      rendered.set(slot.key, { without: renderExerciseNote(slot, ctx), with: renderExerciseNote(slot, { ...ctx, safetyLine: true }) });
    }
    const placed = placeStopLine(s, rendered, R);
    stop[s.key] = placed;
    notes[s.key] = {};
    for (const slot of s.slots) {
      let note = rendered.get(slot.key).without;
      if (placed && placed.slot === slot.key) {
        note = placed.mode === 'overBudget' ? renderExerciseNote(slot, { ...ctxOf.get(slot.key), safetyLine: true, stopOutsideBudget: true }) : rendered.get(slot.key).with;
      }
      notes[s.key][slot.key] = { lines: note.lines, text: note.text, length: note.length, level: note.level, overBudget: note.overBudget };
    }
    const routine = renderRoutineNote(s, { planName: profile.planName, noteVersion: 1, fullBodyPlan, warmupSets: profile.warmupSets === true, phrasebook: x.phrasebook ?? null, R, markers, profile, taxonomy, ix, db, resolution });
    routineNotes[s.key] = { lines: routine.lines, text: routine.text, length: routine.length, overBudget: routine.overBudget };
  }

  const warmupLoads = {};
  const loads = [];
  for (const s of sessions) {
    for (const slot of s.slots) {
      const track = tracks[slot.trackId];
      const result = loadsByKey.get(slot.key) ?? null;
      loads.push({
        slot: slot.key,
        trackId: slot.trackId,
        load: track.rx.load,
        unit: track.unit,
        state: track.state,
        status: result?.status ?? null,
        confidence: track.confidence,
        instruction: weekOneOf(track),
        flags: [...listOf(result?.start?.flags)],
      });
      if (slot.warmups.length > 0) warmupLoads[slot.key] = rampLoads(slot.warmups, track);
    }
  }

  const ctx = { profile, db, rules: R, taxonomy, resolution, phrasebook: translated(x.phrasebook), mode: 'build' };
  if (x.account) ctx.account = x.account;
  const result = validatePlan({ prescription, draft: { loads } }, ctx);
  if (baseline.status === 'ok' && result.passed !== true) {
    const disagreed = listOf(result.findings).filter((f) => GENERATOR_CODES.has(f.code) && (f.severity === 'block' || f.severity === 'decision') && f.accepted !== true);
    if (disagreed.length > 0) {
      fail('GENERATOR_SELF_CHECK', `The shared validator rejects a plan the generator found ok: ${disagreed.map((f) => f.code).join(', ')}.`, {
        findings: disagreed.map((f) => ({ code: f.code, scope: f.scope })),
      });
    }
  }
  let stamp = null;
  if (result.passed === true) {
    const s = result.stamp ?? stampFor(prescription, ctx);
    stamp = { planSha256: s.planSha256, inputsSha256: s.inputsSha256, validatorVersion: s.validatorVersion, rulesVersion: s.rulesVersion, databaseVersion: s.databaseVersion, passed: true, at: `${asOf}T00:00:00Z` };
  }
  return {
    schema: 'draft-plan/1',
    name: profile.planName,
    prescription,
    draft: {
      loads,
      findings: [...listOf(baseline.findings), ...listOf(result.findings).filter((f) => !listOf(baseline.findings).some((b) => b.code === f.code && JSON.stringify(b.scope) === JSON.stringify(f.scope)))],
      notes,
      routineNotes,
      stop,
      warmupLoads,
      validation: { passed: result.passed === true, blocking: [...listOf(result.blocking)] },
    },
    validation: stamp,
  };
}

function rxOf(ex, entry, effortCtx) {
  const carry = ex.scheme === 'carry' ? carryTrackEffort(effortCtx, entry, ex.extraRir) : null;
  const effort = carry !== null ? { rirMin: carry[0], rirMax: carry[1] } : { rirMin: ex.rir?.min ?? 0, rirMax: ex.rir?.max ?? ex.rir?.min ?? 0 };
  const sets = ex.workingSets;
  const range = ex.repRange ? [ex.repRange.start, ex.repRange.end] : null;
  const rx = { sets, repRange: range, target: range ? range[0] : null, effort };
  if (ex.scheme === 'top_backoff' && range) {
    rx.topSet = { repRange: [...range], target: range[0] };
    if (ex.backoff?.repRange && sets > 1) rx.backoff = { sets: sets - 1, repRange: [ex.backoff.repRange.start, ex.backoff.repRange.end] };
  }
  if (ex.durationSec) rx.durationSec = ex.durationSec.start;
  if (ex.distanceM) rx.distanceM = ex.distanceM.start;
  return rx;
}

/**
 * The exercise's unit [STR J2], DESIGN.md 8.4, read from the profile as the validator's C15 reads it: the equipment
 * answer's unit for the entry's load class (for an added load with no answer of its own, the answer of the class its
 * kit holds, `dumbbell` or `kettlebell`, so the unit and `gridFor`'s kit grid agree), else the entry's history vote
 * (`units.perEntry`), else the account's. A starting load in another unit is converted when the track is created.
 */
function unitOf(profile, entry, loadClass, kit) {
  const grids = profile?.equipment?.grids;
  let answer = loadClass === 'none' ? null : grids?.[loadClass];
  if (loadClass === ADDED_LOAD && !isObject(answer)) answer = grids?.[KIT_CLASS[kit]];
  const own = unitName(answer?.unit) ?? unitName(profile?.units?.perEntry?.[entry.id]);
  return own ?? unitName(profile?.units?.weight) ?? 'kg';
}

function unitName(u) {
  if (u === 'kg') return 'kg';
  return u === 'lb' || u === 'lbs' ? 'lb' : null;
}

function gridOf(grids, loadClass, unit, profile, R) {
  if (loadClass === 'none') return null;
  const given = grids && Object.hasOwn(grids, loadClass) ? grids[loadClass] : undefined;
  if (given !== undefined && (given === null || given.unit === unit)) return given === null ? null : structuredClone(given);
  return gridFor(loadClass, unit, profile?.equipment?.grids ?? null, R);
}

function noteContext(slot, session, track, c) {
  const { db, pool, R } = c;
  const entry = db.entries.get(slot.entryId);
  const swaps = noteSwapIds(entry, {
    selfId: slot.entryId,
    alternatives: slot.alternatives,
    sessionEntryIds: session.slots.map((x) => x.entryId),
    inPool: (id) => pool.byId.has(id),
    db,
  }).map((id) => ({ entryId: id, title: swapTitle(db.entries.get(id), c.resolution) }));
  const bodyweightC = c.bodyweightKg === null ? null : kgToC(c.bodyweightKg, track.unit, R);
  return {
    entry,
    rx: renderTrack(track, [], R, { entry, bodyweightC }),
    unit: track.unit,
    swaps,
    instruction: weekOneOf(track),
    cautionIds: [...slot.cautionIds],
    stressByRegion: pool.mods.get(entry.id)?.stressByRegion ?? {},
    safetyLine: false,
    breathing: c.breathing === true,
    carried: {},
    userOwned: [],
    phrasebook: c.phrasebook,
    R,
  };
}

function weekOneOf(track) {
  return isObject(track.weekOne) ? structuredClone(track.weekOne) : null;
}

/** The name a SWAP line gives an entry (DESIGN.md 10.1): the live Hevy title, else the resolved title, else its name. */
function swapTitle(entry, resolution) {
  const live = resolution?.entries?.[entry.id]?.titleDrift?.live;
  if (typeof live === 'string' && live !== '') return live;
  if (entry.hevy?.status === 'resolved' && typeof entry.hevy.title === 'string') return entry.hevy.title;
  if (typeof entry.hevy?.customTitle === 'string') return entry.hevy.customTitle;
  return typeof entry.name === 'string' ? entry.name : entry.id;
}

function rampLoads(warmups, track) {
  const load = track.rx.load;
  if (load === null || !track.grid) return warmups.map((w) => ({ reps: w.reps, loadPct: w.loadPct, load: null }));
  const lowest = track.grid.kind === 'list' ? track.grid.loads[0] : track.grid.base;
  const out = [];
  for (const w of warmups) {
    const c = Math.min(floorG(track.grid, (load * w.loadPct) / 100) ?? lowest, load);
    if (c >= load) continue;
    if (out.length > 0 && out[out.length - 1].load === c) continue;
    out.push({ reps: w.reps, loadPct: w.loadPct, load: c });
  }
  return out;
}

/**
 * The catalog resolution rebuilt from the baseline's `templates` map and `removed` list when the caller passes none
 * (DESIGN.md 4.11). A plan entry recorded `unavailable` is one the pool admitted by consent, so its reason is
 * `not_found`; an entry removed for its template whose custom exercise the user consented to was removed for another
 * reason, which the baseline does not record (null), so the consent never admits it here either.
 * @param {object} baseline
 * @param {object} db
 * @param {object} profile
 * @returns {object} Resolution
 */
function rebuiltResolution(baseline, db, profile) {
  const templates = baseline?.templates ?? {};
  const removed = new Map(listOf(baseline?.removed).map((r) => [r.entryId, r.reason]));
  const consented = new Set(listOf(profile?.consents?.customExercises));
  const entries = {};
  const templateToEntry = {};
  for (const [id, entry] of db.entries) {
    const known = templates[id];
    const unavailable = removed.get(id) === 'template_unavailable';
    const status = known?.status ?? (unavailable ? 'unavailable' : 'available');
    const templateId = status === 'unavailable' ? null : (known?.templateId ?? entry.hevy?.templateId ?? null);
    const reason = status !== 'unavailable' ? null : known === undefined && consented.has(id) ? null : 'not_found';
    entries[id] = { status, via: status === 'unavailable' ? null : 'id', templateId, reason, titleDrift: null, candidates: [], keptBy: null };
    if (templateId !== null && !Object.hasOwn(templateToEntry, templateId)) templateToEntry[templateId] = id;
  }
  return { taxonomyVersion: null, dbVersion: db.version ?? null, catalogFetchedAt: null, entries, templateToEntry };
}

function translated(phrasebook) {
  if (phrasebook === null || phrasebook === undefined) return null;
  return phrasebook.lang === 'en' ? null : phrasebook;
}

function listOf(value) {
  return Array.isArray(value) ? value : [];
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

