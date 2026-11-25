import { indexTaxonomy } from '../db/load.mjs';
import { displayLoad } from '../load/grid.mjs';
import { buildPool, deriveProfileFlags, isMedical } from '../plan/select.mjs';
import { checkedMuscles, countWeek } from '../plan/volume.mjs';
import { sessionSec } from '../plan/time.mjs';
import { slotSets } from './writeplan.mjs';

/**
 * The plan's readable files (DESIGN.md 6c): the Markdown twin `plans/<plan-id>/plan.md`, rewritten from `plan.json`
 * at every commit and never parsed back, and the manual entry guide `plans/<plan-id>/hevy-entry.md` for typing a
 * plan into Hevy by hand (local-only mode). Pure: both render text from the plan and never change it; loads are
 * shown in each exercise's own unit (a pounds user never sees kilograms), the exercise notes and the routine note
 * exactly as last written (`runtime.pushed`), and exercises by their exact Hevy titles when the database or catalog
 * is given.
 *
 * @typedef {object} MarkdownContext every field is optional; what is missing is left out of the text
 * @property {object} [db] the Database: exact Hevy titles, two-implement entries, set-up classes for the minutes
 * @property {object} [taxonomy] the loaded taxonomy (weekly sets per muscle)
 * @property {object} [R] the Rules object (also accepted as `rules`): overlays rendered, minutes, weekly sets
 * @property {{templates: object[]} | null} [catalog] the synced catalog: the live titles
 * @property {object} [resolution]
 * @property {object} [links]
 * @property {object | null} [phrasebook] the plan's phrasebook (`{phrases}`): the safety lines in its language
 */

const PAIN_LINE = 'Pain: mild and steady is OK; sharp, rising or lingering means stop and swap.';
const DISCLAIMER = 'General guidance, not medical advice.';
const NO_NOTE = '(no note recorded yet)';
const DASH = '-';
const HALF = 2;
const SECONDS_PER_MINUTE = 60;

/**
 * The Markdown twin of a plan (DESIGN.md 6c "Readable twin"): title, version and dates; the general-guidance line and
 * the pain rule; where the plan is in Hevy (or local only) and the read-back status; the weekly structure; per
 * session a table (order, exact Hevy title, sets x reps, load, effort, rest, superset), its ramp sets, each exercise's
 * note and the routine note as written; each exercise's ratings and the cautions it carries with their basis (a named
 * expert when the database attributes the claim, else general evidence-based practice) when the database is given;
 * weekly sets per muscle, balance and estimated minutes when the database, taxonomy and rules are given; trade-offs and
 * accepted decisions; open proposals; this version's changelog; how to roll back; and the basis of the coaching rules.
 * @param {object} plan a Plan (6c)
 * @param {MarkdownContext} [ctx]
 * @returns {string} UTF-8 text with LF line ends
 */
export function renderPlanMarkdown(plan, ctx = {}) {
  const c = contextOf(ctx);
  const h = plan?.header ?? {};
  const out = [];
  out.push(`# ${oneLine(plan?.name ?? plan?.planId ?? 'Plan')}`, '');
  const made = [`Version ${h.version ?? '?'} (${h.kind ?? 'prescription'} version from ${h.source ?? 'build'}${Number.isInteger(h.rollbackOf) ? `, a rollback to version ${h.rollbackOf}` : ''})`];
  made.push(`created ${dateOf(h.createdAt)}`);
  if (typeof h.appliedAt === 'string') made.push(`applied ${dateOf(h.appliedAt)}`);
  out.push(`${made.join(', ')}.`, '');
  out.push(`${phrase(c, 'routine.disclaimer', DISCLAIMER)} ${phrase(c, 'routine.pain', PAIN_LINE)}`, '');

  out.push('## Where it is', '');
  out.push(...whereLines(plan), '');

  const sessions = activeSessions(plan);
  out.push('## Weekly structure', '');
  out.push(`${sessions.length} session${sessions.length === 1 ? '' : 's'} a week, each once: ${sessions.map((s) => oneLine(s.title)).join('; ') || 'none'}.`);
  if (typeof plan?.profile?.planType === 'string') out.push(`Plan type: ${plan.profile.planType.replace(/_/g, ' ')}.`);
  out.push('');

  for (const session of sessions) out.push(...sessionSection(plan, session, c));

  out.push(...basisSection(sessions, c));
  out.push(...metricsSection(plan, sessions, c));
  out.push(...decisionsSection(plan));
  out.push(...proposalsSection(plan));
  out.push(...changelogSection(plan, c));

  out.push('## How to roll back', '');
  const id = plan?.planId ?? '<plan-id>';
  out.push(
    `List the versions with \`node engine/cli.mjs versions --plan ${id}\`, preview going back with ` +
      `\`node engine/cli.mjs rollback-preview --plan ${id} --to <version>\` (add \`--scope structure\` or \`--scope loads\`, ` +
      'and `--track <trackId>` with loads, to restore only part of it), then apply that preview. Workouts logged since ' +
      'that version stay counted and are not applied again.',
    '',
  );

  out.push('## Basis', '');
  const rules = plan?.versions?.rules?.version ?? null;
  const database = plan?.versions?.database?.version ?? null;
  out.push(
    'Every rating, caution and coaching rule here rests on general evidence-based practice unless the rules file or ' +
      `the exercise database names a verified expert claim for it${rules ? ` (rules version ${rules}` : ''}${database ? `${rules ? ', ' : ' ('}database version ${database}` : ''}${rules || database ? ')' : ''}.`,
    '',
  );
  return finish(out);
}

/**
 * The manual entry guide (DESIGN.md 6c, 11.8): the folder title, then per routine its exact title, each exercise by
 * its exact Hevy title with its set rows (type, weight in the exercise's unit or "empty", rep range, duration or
 * distance), its rest timer and superset pair, and the note text to paste, then the routine note to paste.
 * @param {object} plan a Plan (6c)
 * @param {MarkdownContext} [ctx]
 * @returns {string} UTF-8 text with LF line ends
 */
export function renderManualEntry(plan, ctx = {}) {
  const c = contextOf(ctx);
  const folder = oneLine(plan?.hevy?.folderTitle ?? plan?.name ?? 'Plan');
  const out = [];
  out.push(`# Entering ${oneLine(plan?.name ?? folder)} into Hevy by hand`, '');
  out.push(`1. In Hevy, create a routine folder titled exactly: ${folder}`);
  out.push('2. In that folder, create one routine for each session below, titled exactly as shown.');
  out.push('3. Add the exercises in order by their exact Hevy titles, with the set rows, rest timer, superset pairs and notes shown.');
  out.push('4. Paste each note as given. A weight marked "empty" is yours to find in the first session.', '');
  for (const session of activeSessions(plan)) {
    out.push(`## Routine: ${oneLine(session.title)}`, '');
    const pushed = plan?.runtime?.pushed?.[session.key] ?? null;
    listOf(session.slots).forEach((slot, i) => {
      out.push(`### ${i + 1}. ${exerciseTitle(slot, c)}`, '');
      out.push(`- Rest timer: ${restText(slot.restSeconds)}`);
      const partner = supersetPartner(session, slot, c);
      if (partner !== null) out.push(`- Superset with: ${partner}`);
      const planned = slotSets(plan, slot, { R: c.R, db: c.db, lenient: true });
      out.push('- Sets:');
      planned.sets.forEach((set, k) => out.push(`  - Set ${k + 1} (${set.type}): ${setRow(set, planned)}`));
      if (planned.sets.length === 0) out.push('  - as you set it in the app (this exercise is yours)');
      out.push('- Note to paste:', '');
      out.push(...fenced(noteOf(pushed, slot) ?? NO_NOTE), '');
    });
    out.push('Routine note to paste:', '');
    out.push(...fenced(typeof pushed?.routineNote === 'string' ? pushed.routineNote : NO_NOTE), '');
  }
  return finish(out);
}

// ---------------------------------------------------------------------------------------------------------------
// Sections

function whereLines(plan) {
  const hevy = plan?.hevy ?? {};
  const lines = [];
  if (hevy.mode === 'local-only') {
    lines.push(`Local only: this plan is not in Hevy. Type it in by hand from plans/${plan?.planId ?? '<plan-id>'}/hevy-entry.md.`);
    return lines;
  }
  const folder = oneLine(hevy.folderTitle ?? plan?.name ?? '');
  lines.push(`In Hevy: the routine folder "${folder}"${Number.isFinite(hevy.folderId) ? '' : ' (not created yet)'}, one routine per session.`);
  const verification = plan?.header?.verification;
  if (verification === 'verified') {
    lines.push('Read-back: verified. Every routine written for this version matched what was sent (the routine note cannot be read back).');
  } else if (verification === 'unverified') {
    const bad = Object.entries(plan?.runtime?.pushed ?? {})
      .filter(([, p]) => p?.verification?.status !== undefined && p.verification.status !== 'verified')
      .map(([key, p]) => `${key} (${p.verification.status}${listOf(p.verification.fields).length > 0 ? `: ${listOf(p.verification.fields).join(', ')}` : ''})`);
    lines.push(`Read-back: unverified. ${bad.length > 0 ? `These routines did not match what was sent: ${bad.join('; ')}.` : 'A routine did not match what was sent.'}`);
  } else {
    lines.push('Read-back: nothing was written to Hevy for this version.');
  }
  return lines;
}

function sessionSection(plan, session, c) {
  const out = [`## ${oneLine(session.title)}`, ''];
  out.push('| # | Exercise | Sets x reps | Load | Effort | Rest | Superset |', '| --- | --- | --- | --- | --- | --- | --- |');
  const ramps = [];
  listOf(session.slots).forEach((slot, i) => {
    const planned = slotSets(plan, slot, { R: c.R, db: c.db, lenient: true });
    const working = planned.sets.filter((s) => s.part !== 'warmup');
    const warm = planned.sets.filter((s) => s.part === 'warmup');
    const title = exerciseTitle(slot, c);
    if (warm.length > 0) ramps.push(`${title}: ${warm.map((s) => `${repsText(s)} at ${loadText(s.c, planned)}`).join(', ')}`);
    const cells = [
      String(i + 1),
      title,
      slot.managed === false ? 'yours' : setsText(working),
      slot.managed === false ? DASH : `${loadsText(working, planned)}${planned.rendered?.lighter === true ? ' (lighter for now)' : ''}`,
      slot.managed === false ? DASH : effortText(planned.rendered?.effort),
      restText(slot.restSeconds),
      Number.isInteger(slot.supersetGroup) ? `pair ${slot.supersetGroup + 1}` : DASH,
    ];
    out.push(`| ${cells.map(cell).join(' | ')} |`);
  });
  out.push('');
  if (ramps.length > 0) out.push('Ramp sets before the working sets:', '', ...ramps.map((r) => `- ${r}`), '');
  const pushed = plan?.runtime?.pushed?.[session.key] ?? null;
  out.push('Exercise notes, as written to Hevy:', '');
  for (const slot of listOf(session.slots)) {
    out.push(`**${exerciseTitle(slot, c)}**`, '');
    out.push(...fenced(noteOf(pushed, slot) ?? NO_NOTE), '');
  }
  out.push('Routine note:', '');
  out.push(...fenced(typeof pushed?.routineNote === 'string' ? pushed.routineNote : NO_NOTE), '');
  return out;
}

function basisSection(sessions, c) {
  if (c.db === null) return [];
  const lines = [];
  for (const session of sessions) {
    for (const slot of listOf(session.slots)) {
      const entry = entryOf(c.db, slot.entryId);
      if (entry === null) continue;
      const ratings = Object.entries(entry.tiers ?? {})
        .filter(([, tier]) => typeof tier?.tier === 'string')
        .map(([goal, tier]) => `${tier.tier} for ${goal} (${basisText(tier)})`);
      const cautions = listOf(slot.cautionIds)
        .map((id) => listOf(entry.cautions).find((k) => k?.id === id))
        .filter((k) => k !== undefined)
        .map((k) => `${oneLine(k.noteText ?? k.modify ?? k.id)} (${basisText(k)})`);
      if (ratings.length === 0 && cautions.length === 0) continue;
      const line = `- ${exerciseTitle(slot, c)}: ${ratings.length > 0 ? `rated ${ratings.join(', ')}` : 'no rating'}${cautions.length > 0 ? `; caution: ${cautions.join('; ')}` : ''}`;
      if (!lines.includes(line)) lines.push(line);
    }
  }
  return lines.length === 0 ? [] : ['## Ratings, cautions and their basis', '', ...lines, ''];
}

function basisText(x) {
  const experts = [...new Set(listOf(x?.attributions).map((a) => a?.expert).filter((e) => typeof e === 'string' && e !== ''))];
  return x?.basis === 'named_expert' && experts.length > 0 ? `named expert: ${experts.join(', ')}` : 'general evidence-based practice';
}

function metricsSection(plan, sessions, c) {
  const out = [];
  if (c.db !== null && c.taxonomy !== null && c.R !== null && sessions.length > 0) {
    try {
      const report = countWeek(sessions.map((s) => ({ id: s.key, exercises: listOf(s.slots).map((slot) => volumeExercise(plan, slot, c)) })), 'plan', {
        db: c.db,
        taxonomy: c.taxonomy,
        links: c.links ?? undefined,
        catalog: c.catalog ?? undefined,
        rules: c.R,
        resolution: c.resolution ?? undefined,
      });
      let bands = new Map();
      try {
        bands = volumeBands(plan, c);
      } catch (error) {
        if (error?.name !== 'EngineError' && !(error instanceof TypeError)) throw error;
      }
      const bandCells = (id) => {
        const band = bands.get(id);
        return band === undefined ? ` ${DASH} | ${DASH} |` : ` ${halfText(band.floor)} | ${halfText(band.ceiling)} |`;
      };
      const rows = Object.entries(report.muscles)
        .filter(([, m]) => m.role === 'major' || m.weekly > 0)
        .map(([id, m]) => `| ${cell(id.replace(/_/g, ' '))} | ${halfText(m.weekly)} | ${halfText(m.direct / (report.D || 1))} |${bandCells(id)}`);
      out.push('## Weekly sets per muscle', '');
      out.push(
        'Fractional sets a week (a direct set counts 1, an indirect one its share) against your band, the floor and ceiling ' +
          'of weekly sets for your experience and health answers; the validator checked them against it before saving. A muscle ' +
          'without a band is a smaller muscle the plan does not count on its own, one you excluded or opted out of, or one no ' +
          'exercise open to you trains directly.',
        '',
      );
      out.push('| Muscle | Sets a week | Direct sets | Floor | Ceiling |', '| --- | --- | --- | --- | --- |', ...rows, '');
      out.push('## Balance', '');
      out.push(`Push and pull: ${report.balance.pushPull}. Knee and hip: ${report.balance.kneeHip}.`, '');
    } catch (error) {
      if (error?.name !== 'EngineError' && !(error instanceof TypeError)) throw error;
    }
    try {
      const minutes = sessions.map((s) => `${oneLine(s.title)}: about ${Math.round(sessionSec({ key: s.key, exercises: timedExercises(plan, s, c) }, c.R) / SECONDS_PER_MINUTE)} min`);
      out.push('## Estimated minutes per session', '', ...minutes.map((m) => `- ${m}`), '');
    } catch (error) {
      if (error?.name !== 'EngineError' && !(error instanceof TypeError)) throw error;
    }
  }
  return out;
}

// The volume band of validator check C7 (DESIGN.md section 9, 6b `volume.*`) for each checked muscle, in sets: the
// band level of the confirmed experience (the returning level, or the medical one), the floor scaled for the muscle's
// volume tier and a medical reason, the ceiling as given. Muscles the pool excuses need the catalog resolution.
function volumeBands(plan, c) {
  const profile = plan?.profile ?? null;
  const R = c.R;
  const medical = isMedical(deriveProfileFlags(profile).conservative.reasons);
  let level = profile?.experience?.returning === true ? R.get('volume.returningBandLevel') : profile?.experience?.confirmed;
  if (medical) level = R.get('volume.conservative').medicalBandLevel;
  const band = R.get('volume.bands')?.[level];
  const out = new Map();
  if (!Array.isArray(band)) return out;
  const [lo, hi] = band;
  const multiplier = R.get('volume.bandFloorMultiplier');
  const factor = medical ? R.get('volume.conservative').medicalFloorFactor : 1;
  let excused = [];
  if (c.resolution !== null) {
    try {
      excused = buildPool({ profile, db: c.db, rules: R, taxonomy: c.taxonomy, resolution: c.resolution }).excused;
    } catch (error) {
      if (error?.name !== 'EngineError') throw error;
    }
  }
  const ix = indexTaxonomy(c.taxonomy);
  for (const m of checkedMuscles(profile, { excused }, c.taxonomy)) {
    const tier = ix.muscles.get(m)?.volumeTier ?? 'large';
    out.set(m, { floor: Math.round(2 * lo * (multiplier?.[tier] ?? 1) * factor) / 2, ceiling: Math.round(2 * hi) / 2 });
  }
  return out;
}

function decisionsSection(plan) {
  const decisions = listOf(plan?.profile?.acceptedDecisions);
  const out = ['## Trade-offs and accepted decisions', ''];
  if (decisions.length === 0) out.push('None: the plan meets every check without a trade-off you had to accept.');
  for (const d of decisions) {
    const scope = Object.entries(d?.scope ?? {}).map(([k, v]) => `${k} ${Array.isArray(v) ? v.join('+') : v}`).join(', ');
    out.push(`- ${d?.code ?? 'decision'}${scope ? ` (${scope})` : ''}: ${d?.choice ?? 'accepted'}${d?.value !== undefined ? ` ${d.value}` : ''}${d?.at ? `, ${dateOf(d.at)}` : ''}`);
  }
  out.push('');
  return out;
}

function proposalsSection(plan) {
  const open = Object.values(plan?.runtime?.proposals ?? {}).filter((p) => p?.status === 'open');
  const out = ['## Open proposals', ''];
  if (open.length === 0) out.push('None.');
  for (const p of open.sort((a, b) => compare(String(a.proposalId), String(b.proposalId)))) {
    out.push(`- ${p.kind}${p.scope?.trackId ? ` on ${p.scope.trackId}` : ''}: ${p.reason?.code ?? ''}${p.recommended ? `; recommended: ${p.recommended}` : ''}`);
  }
  out.push('');
  return out;
}

function changelogSection(plan, c) {
  const items = listOf(plan?.changelog);
  const out = ['## Changes in this version', ''];
  if (items.length === 0) out.push('No change to the prescription in this version.');
  for (const item of items) out.push(`- ${changeText(plan, item, c)}`);
  out.push('');
  return out;
}

function changeText(plan, item, c) {
  const names = trackNames(plan, item?.scope, c);
  const what = KIND_WORDS[item?.kind] ?? String(item?.kind ?? 'change').toLowerCase().replace(/_/g, ' ');
  const track = typeof item?.scope?.trackId === 'string' ? plan?.prescription?.tracks?.[item.scope.trackId] : null;
  const from = valuesText(item?.from, track);
  const to = valuesText(item?.to, track);
  const move = from !== null || to !== null ? `: ${from ?? 'none'} -> ${to ?? 'none'}` : '';
  const reason = item?.reason?.code ? ` (${String(item.reason.code).toLowerCase().replace(/_/g, ' ')})` : '';
  return `${what}${names ? ` - ${names}` : ''}${move}${reason}${item?.auto === false ? ', on your answer' : ''}`;
}

const KIND_WORDS = {
  LOAD_UP: 'Load up',
  REPS_UP: 'Rep target up',
  LOAD_DOWN: 'Load down',
  REBASED: 'Rebased on your last session',
  SWAP: 'Exercise swapped',
  RETIRED: 'Session retired',
  UNRETIRED: 'Session restored',
  ROLLBACK: 'Rolled back',
  RESTRUCTURE: 'Plan restructured',
  ADOPTED_EDIT: 'Your change in the app, kept',
  PAIN_HOLD: 'Pain hold',
  OVERLAY_ADDED: 'Temporary change added',
  OVERLAY_REVERSED: 'Temporary change ended',
  REFIT: 'Adjusted to your updated profile or rules',
};

function valuesText(v, track) {
  if (v === null || v === undefined) return null;
  if (typeof v !== 'object') return String(v);
  const parts = [];
  if (Number.isInteger(v.load) && typeof track?.unit === 'string') parts.push(displayLoad(v.load, track.unit, 'load'));
  else if (v.load === null && 'load' in v) parts.push('empty load');
  if (Array.isArray(v.repRange)) parts.push(`range ${rangeText(v.repRange)}`);
  if (Number.isInteger(v.target)) parts.push(`target ${v.target}`);
  if (Number.isInteger(v.sets)) parts.push(`${v.sets} sets`);
  if (parts.length === 0) {
    for (const [k, x] of Object.entries(v)) if (x !== null && typeof x !== 'object') parts.push(`${k} ${x}`);
  }
  return parts.length > 0 ? parts.join(', ') : null;
}

function trackNames(plan, scope, c) {
  if (!scope || typeof scope !== 'object') return '';
  const slots = Array.isArray(scope.slots) ? scope.slots : typeof scope.slot === 'string' ? [scope.slot] : [];
  const keys = slots.length > 0 ? slots : typeof scope.trackId === 'string' ? listOf(plan?.prescription?.tracks?.[scope.trackId]?.slots) : [];
  const titles = [];
  for (const key of keys) {
    const slot = findSlot(plan, key);
    if (slot !== null) titles.push(exerciseTitle(slot, c));
  }
  if (titles.length > 0) return [...new Set(titles)].join(', ');
  if (Array.isArray(scope.sessions)) return `sessions ${scope.sessions.join(', ')}`;
  if (typeof scope.session === 'string') return `session ${scope.session}`;
  return '';
}

// ---------------------------------------------------------------------------------------------------------------
// Cells and rows

function setsText(working) {
  const groups = [];
  for (const s of working) {
    const label = repsText(s);
    const last = groups[groups.length - 1];
    if (last && last.label === label && last.c === s.c) last.n += 1;
    else groups.push({ label, c: s.c, n: 1 });
  }
  return groups.length === 0 ? DASH : groups.map((g) => `${g.n} x ${g.label}`).join(' + ');
}

function loadsText(working, planned) {
  const loads = [];
  for (const s of working) {
    const text = loadText(s.c, planned);
    if (!loads.includes(text)) loads.push(text);
  }
  return loads.length === 0 ? DASH : loads.join(' / ');
}

function setRow(set, planned) {
  return `${loadText(set.c, planned, true)}, ${repsText(set)}${set.repRange !== null ? ' reps' : ''}`;
}

function loadText(c, planned, routine = false) {
  if (planned.type === 'reps_only' || planned.type === 'duration') return c === null ? 'bodyweight' : loadOf(c, planned);
  if (c === null || c === undefined) return 'empty';
  if (routine && planned.pairTotal) return `${displayLoad(2 * c, unitOf(planned), planned.field)} (both dumbbells; ${displayLoad(c, unitOf(planned), planned.field)} each)`;
  const text = loadOf(c, planned);
  return planned.perImplement ? `${text} each` : text;
}

function loadOf(c, planned) {
  return displayLoad(c, unitOf(planned), planned.field);
}

function unitOf(planned) {
  return planned.unit === 'lb' ? 'lb' : 'kg';
}

function repsText(set) {
  if (Array.isArray(set.repRange)) return rangeText(set.repRange);
  if (Number.isInteger(set.durationSec)) return `${set.durationSec} s`;
  if (Number.isInteger(set.distanceM)) return `${set.distanceM} m`;
  return DASH;
}

function rangeText(range) {
  return range[0] === range[1] ? `${range[0]}` : `${range[0]}-${range[1]}`;
}

function effortText(effort) {
  if (!effort || !Number.isInteger(effort.rirMin)) return DASH;
  return effort.rirMin === effort.rirMax || !Number.isInteger(effort.rirMax) ? `${effort.rirMin} RIR` : `${effort.rirMin}-${effort.rirMax} RIR`;
}

function restText(sec) {
  if (!Number.isInteger(sec)) return DASH;
  if (sec === 0) return 'off';
  if (sec < SECONDS_PER_MINUTE) return `${sec} s`;
  const m = Math.floor(sec / SECONDS_PER_MINUTE);
  const s = sec % SECONDS_PER_MINUTE;
  return s === 0 ? `${m} min` : `${m} min ${s} s`;
}

function halfText(x) {
  const v = Math.round(x * HALF) / HALF;
  return Number.isInteger(v) ? String(v) : v.toFixed(1);
}

function supersetPartner(session, slot, c) {
  if (!Number.isInteger(slot.supersetGroup)) return null;
  const others = listOf(session.slots).filter((s) => s !== slot && s.supersetGroup === slot.supersetGroup);
  return others.length === 0 ? null : others.map((s) => exerciseTitle(s, c)).join(', ');
}

function noteOf(pushed, slot) {
  const exercise = listOf(pushed?.baseline?.exercises).find((e) => e?.trackKey === slot.key);
  return typeof exercise?.note === 'string' ? exercise.note : null;
}

function exerciseTitle(slot, c) {
  const template = c.catalog === null ? null : listOf(c.catalog?.templates).find((t) => t?.id === slot.templateId);
  if (typeof template?.title === 'string' && template.title.trim() !== '') return oneLine(template.title);
  const entry = entryOf(c.db, slot.entryId);
  const title = entry?.hevy?.title ?? entry?.hevy?.customTitle ?? null;
  if (typeof title === 'string' && title !== '') return oneLine(title);
  return oneLine(slot.entryId ?? slot.templateId ?? slot.key);
}

function volumeExercise(plan, slot, c) {
  const planned = slotSets(plan, slot, { R: c.R, db: c.db, lenient: true });
  return {
    entryId: typeof slot.entryId === 'string' ? slot.entryId : undefined,
    templateId: slot.templateId,
    sets: planned.sets.map((s) => ({
      type: s.type,
      reps: Array.isArray(s.repRange) ? s.repRange[0] : undefined,
      duration_seconds: s.durationSec ?? undefined,
      distance_meters: s.distanceM ?? undefined,
    })),
  };
}

function timedExercises(plan, session, c) {
  return listOf(session.slots).map((slot) => {
    const track = plan?.prescription?.tracks?.[slot.trackId];
    const entry = entryOf(c.db, slot.entryId);
    const rx = track?.rx ?? {};
    const type = track?.templateType ?? slot.templateType;
    const out = {
      setup: entry?.setup ?? 'high',
      unilateral: entry !== null ? entry.unilateral === true : track?.unilateral === true,
      workingSets: rx.sets,
      warmupSets: listOf(slot.warmups).length,
      restSeconds: slot.restSeconds,
      supersetGroup: slot.supersetGroup ?? null,
    };
    if (track?.method === 'duration' || type === 'duration') out.durationSec = rx.durationSec;
    else if (track?.method === 'carry' || type === 'short_distance_weight' || type === 'weight_duration') {
      if (type === 'short_distance_weight') out.distanceM = rx.distanceM;
      else out.durationSec = rx.durationSec;
    } else {
      out.repRange = track?.base?.repRange ?? rx.repRange;
      if (track?.method === 'top_backoff' && rx.backoff?.repRange) out.backoff = { repRange: rx.backoff.repRange };
    }
    return out;
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Helpers

function contextOf(ctx) {
  const x = ctx !== null && typeof ctx === 'object' ? ctx : {};
  const R = x.R ?? x.rules ?? null;
  return {
    db: x.db ?? null,
    taxonomy: x.taxonomy ?? null,
    R: R !== null && typeof R?.get === 'function' ? R : null,
    catalog: x.catalog ?? null,
    resolution: x.resolution ?? null,
    links: x.links ?? null,
    phrasebook: x.phrasebook ?? null,
  };
}

function phrase(c, key, fallback) {
  const text = c.phrasebook?.phrases?.[key];
  return typeof text === 'string' && text.trim() !== '' ? oneLine(text) : fallback;
}

function fenced(text) {
  const body = String(text).replace(/\r\n?/g, '\n');
  const longest = Math.max(0, ...[...body.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = '`'.repeat(Math.max(3, longest + 1));
  return [`${fence}text`, ...body.split('\n'), fence];
}

function cell(text) {
  return String(text).replace(/\|/g, '\\|').replace(/[\r\n]+/g, ' ');
}

function oneLine(text) {
  return String(text ?? '').replace(/[\r\n]+/g, ' ').trim();
}

function dateOf(iso) {
  return typeof iso === 'string' && iso.length >= 10 ? iso.slice(0, 10) : 'unknown';
}

function finish(lines) {
  return `${lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`;
}

function findSlot(plan, key) {
  for (const s of listOf(plan?.prescription?.sessions)) {
    for (const slot of listOf(s?.slots)) if (slot?.key === key) return slot;
  }
  return null;
}

function entryOf(db, entryId) {
  if (typeof entryId !== 'string' || db === null || typeof db !== 'object') return null;
  if (db.entries instanceof Map) return db.entries.get(entryId) ?? null;
  if (Array.isArray(db.entries)) return db.entries.find((e) => e?.id === entryId) ?? null;
  return null;
}

function activeSessions(plan) {
  return listOf(plan?.prescription?.sessions).filter((s) => s && typeof s === 'object' && s.status !== 'retired');
}

function listOf(value) {
  return Array.isArray(value) ? value : [];
}

function compare(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}
