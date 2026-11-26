import { loadLinks } from '../catalog/links.mjs';
import { resolveEntries } from '../catalog/resolve.mjs';
import { loadCatalog } from '../catalog/sync.mjs';
import { indexTaxonomy } from '../db/load.mjs';
import { KEY_NAMES, analysePool, creditedPrimaries, hardSetsOf, isNoHarsher, rankCandidates, selectionKey } from '../plan/select.mjs';
import { fail } from '../util/errors.mjs';
import { LIST_CAPS, capList, warning } from './_output.mjs';
import { entryTitle } from './plan-generate.mjs';
import { currentPlan, requirePlan } from './plan-new.mjs';

/**
 * `shortlist --plan <id> --slot <key> [--reason pain|equipment|dislike|other]` (DESIGN.md 5.2; 6a "Swap reasons"; 8.1
 * change 122; [PRO 2.22] step 6; 11.3 step 6, 11.4): the swap candidates for one exercise of the plan, best first, at
 * most 8 (`truncated.options` counts the rest). It reads the draft while a build is in progress and the committed
 * head otherwise (`currentPlan`), so the slot keys are the plan summary's at build and `plan-show`'s at recalculation.
 * Nothing is written and nothing is read from or sent to Hevy.
 *
 * Every option is pool-safe for the plan's profile under the current catalog resolution (`analysePool`: catalog,
 * equipment, must-exclude, bans, injury and health filters), is not the slot's exercise or already in its session,
 * and keeps hard sets where the exercise has them (6a). The order starts as recalculation's swap candidates do
 * ([PRO 2.22] steps 3 and 6), so a pick from the top matches what a swap request without an `entryId` would try
 * first: the exercise's database swaps (with `--reason pain` its `joint_friendlier` swaps first, with `--reason
 * equipment` its `same_stimulus_other_equipment` and `home_minimal` swaps first), then the slot's alternatives; the
 * other pool entries that share a primary muscle with it follow, by the generator's selection key. With `--reason
 * pain` only options no harsher than the exercise are listed (`isNoHarsher`: a shared primary muscle and no joint
 * region above its own), and a slot outside the database, whose joint stress is unknown, gets none (warning
 * `NO_PAIN_SWAP`; with no option at all, `NO_SWAP_FITS`). A transient slot
 * (outside the database) otherwise lists its alternatives, then the pool entries of its anatomy override's pattern
 * that share one of the override's primary muscles (8.11).
 *
 * Each option is `{entryId, name, reasons, keyDiff}`: `reasons` are the database's swap reasons for that target, or
 * `alternative` (the generator's runner-up for the slot) or `same_muscle` (another pool entry training the muscle);
 * `keyDiff` holds, for each component of the selection key (generator.md 2.5) in which the option differs from the
 * current exercise, the option's value minus the exercise's, so a negative number favours the option (less joint
 * stress under `jointStress`, less setup under `setup`); null for a slot outside the database.
 *
 * Errors: PLAN_NOT_FOUND, INPUT_INVALID (no such slot, or a draft that needs `plan-generate`), the loaders' codes.
 * @param {{plan: string, slot: string, reason?: 'pain' | 'equipment' | 'dislike' | 'other'}} flags
 * @param {import('./_context.mjs').CommandContext} ctx
 */
export async function run(flags, ctx) {
  const { paths } = ctx;
  const planId = flags.plan;
  requirePlan(paths, planId);
  const subject = currentPlan(paths, planId, 'shortlist');
  const found = findSlot(subject.prescription, flags.slot);
  if (found === null) {
    fail('INPUT_INVALID', `Plan ${planId} has no exercise in slot ${flags.slot}; take the slot key from the plan summary (at build) or plan-show.`, {
      planId,
      slot: flags.slot,
      field: '--slot',
    });
  }
  const R = ctx.rules();
  const taxonomy = ctx.taxonomy();
  const db = ctx.database();
  const catalog = loadCatalog(paths);
  const links = loadLinks(paths);
  const resolution = resolveEntries(db, catalog, links, taxonomy);
  const reason = typeof flags.reason === 'string' ? flags.reason : null;
  const x = {
    ...found,
    profile: subject.profile,
    db,
    R,
    taxonomy,
    ix: indexTaxonomy(taxonomy),
    resolution,
    pool: analysePool({ profile: subject.profile, db, rules: R, taxonomy, resolution }),
    override: links?.overrides?.[found.slot.templateId] ?? null,
    history: historyOf(subject.input),
    reason,
  };
  x.keyCtx = keyContextOf(x);
  const entry = typeof found.slot.entryId === 'string' ? db.entries.get(found.slot.entryId) ?? null : null;
  const warnings = [];
  let candidates = [];
  if (reason === 'pain' && entry === null) {
    warnings.push(
      warning(
        'NO_PAIN_SWAP',
        `${flags.slot} is not an exercise of the planner's database, so how hard it is on the joints is unknown and no swap can be shown to be gentler; offer to drop it or keep it reduced instead.`,
        { slot: flags.slot, cause: 'not_in_database' },
      ),
    );
  } else {
    candidates = entry === null ? transientCandidates(x) : entryCandidates(x, entry);
    if (candidates.length === 0) {
      warnings.push(
        warning(
          'NO_SWAP_FITS',
          reason === 'pain'
            ? `No exercise that fits this plan's equipment and injuries is gentler on the joints than ${flags.slot}; offer to drop it or keep it reduced instead.`
            : `No other exercise fits this plan's equipment and injuries for ${flags.slot}; it stays unless the user would rather drop it.`,
          { slot: flags.slot, cause: reason === 'pain' ? 'none_no_harsher' : 'no_pool_safe_swap' },
        ),
      );
    }
  }
  const currentKey = entry === null ? null : selectionKey(entry, slotSpecOf(x, entry.movementPattern), x.keyCtx);
  const truncated = {};
  const options = capList(candidates, LIST_CAPS.shortlist, 'options', truncated).map((c) => ({
    entryId: c.entry.id,
    name: entryTitle(c.entry, resolution, c.entry.id),
    reasons: c.reasons,
    keyDiff: currentKey === null ? null : keyDiff(selectionKey(c.entry, slotSpecOf(x, entry.movementPattern), x.keyCtx), currentKey),
  }));
  const data = {
    slot: flags.slot,
    source: subject.source,
    reason,
    current: { entryId: entry === null ? (found.slot.entryId ?? null) : entry.id, name: currentName(found.slot, entry, resolution, catalog) },
    options,
  };
  return { data, warnings, truncated };
}

const PREFERRED = Object.freeze({
  pain: ['joint_friendlier'],
  equipment: ['same_stimulus_other_equipment', 'home_minimal'],
});
const ALTERNATIVE = 'alternative';
const SAME_MUSCLE = 'same_muscle';

function findSlot(prescription, key) {
  const sessions = listOf(prescription?.sessions).filter((s) => isObject(s) && s.status !== 'retired');
  for (let index = 0; index < sessions.length; index += 1) {
    const slot = listOf(sessions[index].slots).find((y) => isObject(y) && y.key === key);
    if (slot) return { session: sessions[index], sessionIndex: index, slot };
  }
  return null;
}

// The candidates of a database exercise, in recalculation's order (recalculate.mjs `swapCandidates`), then the other
// pool entries of its primary muscles by the selection key.
function entryCandidates(x, entry) {
  const out = [];
  const taken = new Set();
  const consider = (id, reasons) => {
    const e = typeof id === 'string' ? x.db.entries.get(id) : undefined;
    if (!eligible(x, e, entry) || taken.has(e.id)) return;
    taken.add(e.id);
    out.push({ entry: e, reasons });
  };
  const preferred = PREFERRED[x.reason] ?? [];
  const swaps = listOf(entry.swaps).filter((w) => isObject(w) && typeof w.entryId === 'string');
  const first = swaps.filter((w) => listOf(w.reasons).some((r) => preferred.includes(r)));
  const rest = swaps.filter((w) => !first.includes(w));
  for (const w of [...first, ...rest]) consider(w.entryId, [...listOf(w.reasons)]);
  for (const id of listOf(x.slot.alternatives)) consider(id, [ALTERNATIVE]);
  const own = new Set(listOf(entry.muscles?.primary));
  const others = x.pool.pool.filter((e) => !taken.has(e.id) && listOf(e.muscles?.primary).some((m) => own.has(m)) && eligible(x, e, entry));
  for (const r of rankCandidates(others, slotSpecOf(x, entry.movementPattern), x.keyCtx)) consider(r.entry.id, [SAME_MUSCLE]);
  return out;
}

// A slot outside the database (8.11): its alternatives as they come, then the pool entries of its anatomy override's
// pattern that share one of the override's primary muscles, by the selection key.
function transientCandidates(x) {
  const out = [];
  const taken = new Set();
  const consider = (e, reasons) => {
    if (!eligible(x, e, null) || taken.has(e.id)) return;
    taken.add(e.id);
    out.push({ entry: e, reasons });
  };
  for (const id of listOf(x.slot.alternatives)) consider(typeof id === 'string' ? x.db.entries.get(id) : undefined, [ALTERNATIVE]);
  const pattern = typeof x.override?.pattern === 'string' ? x.override.pattern : null;
  const primaries = new Set(listOf(x.override?.primary));
  if (pattern === null || primaries.size === 0) return out;
  const others = x.pool.pool.filter((e) => e.movementPattern === pattern && creditedPrimaries(e).some((m) => primaries.has(m)));
  for (const r of rankCandidates(others, slotSpecOf(x, pattern), x.keyCtx)) consider(r.entry, [SAME_MUSCLE]);
  return out;
}

// Pool-safe, active, not the slot's own exercise nor already in its session, hard sets kept for a hard-set exercise
// (6a "Swap reasons"), and for a pain swap no harsher than the exercise.
function eligible(x, e, entry) {
  if (!isObject(e) || e.status === 'retired' || !x.pool.byId.has(e.id)) return false;
  if (x.session.slots.some((y) => isObject(y) && y.entryId === e.id)) return false;
  if (entry !== null && hardSetsOf(entry) && !hardSetsOf(e)) return false;
  if (x.reason === 'pain' && !isNoHarsher(e, entry)) return false;
  return true;
}

function slotSpecOf(x, pattern) {
  const family = x.slot.origin?.anchor ?? x.slot.origin?.muscle ?? pattern;
  return { family, groups: typeof pattern === 'string' ? [pattern] : [], lock: null, strengthTier: false, sessionIndex: x.sessionIndex };
}

function keyContextOf(x) {
  const flags = x.pool.flags;
  const beginner = x.profile?.experience?.confirmed === 'beginner';
  const conservative = flags?.conservative?.value === true;
  return {
    rules: x.R,
    ix: x.ix,
    injuries: x.pool.injuries,
    loved: new Set(listOf(x.profile?.preferences?.loved)),
    disliked: new Set(listOf(x.profile?.preferences?.disliked)),
    fit: beginner || conservative,
    conservative,
    history: x.history,
    usage: null,
    beginner,
  };
}

function historyOf(input) {
  const byEntry = isObject(input?.history?.byEntry) ? input.history.byEntry : {};
  return new Map(Object.entries(byEntry).map(([id, v]) => [id, Number.isFinite(v?.sessions12w) ? v.sessions12w : 0]));
}

function keyDiff(option, current) {
  const out = {};
  KEY_NAMES.forEach((name, i) => {
    if (name === 'id' || typeof option[i] !== 'number' || typeof current[i] !== 'number' || option[i] === current[i]) return;
    out[name] = Math.round((option[i] - current[i]) * 100) / 100;
  });
  return out;
}

function currentName(slot, entry, resolution, catalog) {
  if (entry !== null) return entryTitle(entry, resolution, entry.id);
  const template = listOf(catalog?.templates).find((t) => t?.id === slot.templateId);
  return typeof template?.title === 'string' ? template.title : (slot.templateId ?? slot.key);
}

function listOf(value) {
  return Array.isArray(value) ? value : [];
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
