/**
 * Options G9 of the plan generator (docs/design/generator.md 2.12): computed only when the status is not `ok`, each
 * by one re-run with a changed input. Allow supersets (when declined); the plan without the focus when a muscle is
 * below its floor and that plan settles a decision or gives a muscle below its floor more sets (`restores`: what the
 * focus costs it; never recommended; R-06-047, D-101, D-139); for `COUNT_TOO_SMALL` the smallest count, the kept request (the four-pattern minimum for a
 * full-body request below it) with the gaps accepted, offered only together with excluding the muscles the kept count
 * would zero, and the cap steps on the smallest count; otherwise one more exercise per session alone and with the
 * first two cap steps, and the cap steps alone. For `CAP_TOO_SHORT`
 * the cap probes continue in 5-minute steps up to `generator.options.infeasibleCapMaxMin` and report
 * `minimumCapMin`. Each option reports its status, remaining decisions and minutes per session; the recommended
 * option is the `ok` one with the fewest changed inputs, then the smallest cap, among those that keep the focus. Pure.
 */

const MAX_CAP_MIN = 180;
const MAX_COUNT = 12;
const MAX_KEEP_ROUNDS = 12;

/**
 * @param {object} G the generator context of the plan
 * @param {object} plan the baseline plan (status not ok)
 * @param {(patch: object) => object} rerun generates the plan for the profile with `patch` applied (no options)
 * @returns {{options: object[], minimumCapMin: number | null}}
 */
export function buildOptions(G, plan, rerun) {
  const cfg = G.R.get('generator.options');
  const steps = [...cfg.capStepsMin].sort((a, b) => a - b);
  const cap = G.capMin;
  const out = [];
  const seen = new Set();
  const add = (label, change) => {
    const id = JSON.stringify(sortedObject(change));
    if (seen.has(id) || !withinLimits(change)) return null;
    seen.add(id);
    const applied = withNewCap(G, change);
    const result = rerun(applied);
    const option = { label, change: applied, status: result.status, decisions: [...result.validation.blocking], minutes: result.sessions.map((s) => minutes(s.estimatedSec)), recommended: false, cap: change.sessionCapMin ?? cap, inputs: Object.keys(change).length, id, weekly: result.weekly };
    out.push(option);
    return option;
  };
  if (G.supersets === 'no') add('allow supersets', { supersets: 'if_needed' });
  // A muscle focus takes no floor that the plan without it meets (allocate.mjs `allocate`, R-06-047), but it may deepen
  // a shortfall that plan has too (D-139, the owner's answer), and a performance focus's practice exposures are part of
  // the structure and may cost a floor, its own muscles' included, when the time cap or a session's direct-set cap
  // cannot hold every floor (D-101). The user weighs that against the focus (BRIEF §6 Balance and Focus), so the plan
  // without the focus is priced when a muscle is below its floor, and kept when it settles a decision the plan leaves
  // open (fewer blocking findings) or gives a muscle below its floor more sets, whatever the count of decisions:
  // `restores` names each such muscle with its sets without the focus (`sets`) and in this plan (`withFocus`), so the
  // cost of the focus is shown, never silent. A shortfall the focus does not deepen is not the focus's to answer for.
  // It is never recommended: it drops a stated preference (BRIEF §1 rank 3).
  const short = plan.findings.filter((f) => f.code === 'VOLUME_BELOW_FLOOR' && !f.accepted);
  if (G.profile.focus && short.length > 0) {
    const option = add('without the focus', { focus: null });
    if (option !== null) {
      option.keepsFocus = false;
      const restores = short.map((f) => restoredBy(plan.weekly, option.weekly, f.scope.muscle)).filter((r) => r !== null);
      if (restores.length > 0) option.restores = restores;
      else if (option.decisions.length >= plan.validation.blocking.length) out.splice(out.indexOf(option), 1);
    }
  }
  const tooSmall = plan.findings.find((f) => f.code === 'COUNT_TOO_SMALL');
  const smallest = plan.exerciseCount.smallestCount;
  if (tooSmall) {
    add(`${smallest} exercises`, { exercisesPerSession: smallest });
    const keep = keepOption(G, tooSmall, rerun);
    if (keep !== null) add(keep.label, keep.change);
    for (const step of steps) add(`${smallest} exercises and cap ${cap + step} min`, { exercisesPerSession: smallest, sessionCapMin: cap + step });
  } else {
    const counts = Object.values(plan.exerciseCount.perSession);
    const more = (counts.length > 0 ? Math.max(...counts) : smallest) + cfg.countStep;
    add(`${more} exercises`, { exercisesPerSession: more });
    for (const step of steps.slice(0, 2)) add(`${more} exercises and cap ${cap + step} min`, { exercisesPerSession: more, sessionCapMin: cap + step });
    for (const step of steps) add(`cap ${cap + step} min`, { sessionCapMin: cap + step });
  }
  let minimumCapMin = null;
  if (plan.status === 'infeasible') {
    const probeStep = steps[0] ?? 5;
    for (let extra = probeStep; extra <= cfg.infeasibleCapMaxMin && cap + extra <= MAX_CAP_MIN; extra += probeStep) {
      const change = tooSmall ? { exercisesPerSession: smallest, sessionCapMin: cap + extra } : { sessionCapMin: cap + extra };
      let found = out.find((o) => o.id === JSON.stringify(sortedObject(change)));
      if (!found) {
        add(tooSmall ? `${smallest} exercises and cap ${cap + extra} min` : `cap ${cap + extra} min`, change);
        found = out[out.length - 1];
      }
      if (found && found.status !== 'infeasible') {
        minimumCapMin = cap + extra;
        break;
      }
    }
  }
  const ok = out.filter((o) => o.status === 'ok' && o.keepsFocus !== false);
  if (ok.length > 0) {
    ok.sort((a, b) => a.inputs - b.inputs || a.cap - b.cap);
    ok[0].recommended = true;
  }
  return { options: out.map(({ cap: _cap, inputs: _inputs, id: _id, keepsFocus: _keepsFocus, weekly: _weekly, ...o }) => o), minimumCapMin };
}

// A muscle the re-run (the plan without the focus) gives more weekly sets than the plan does: `{muscle, sets, withFocus}`,
// else null.
function restoredBy(weekly, without, m) {
  const now = weekly?.muscles?.[m]?.sets;
  const then = without?.muscles?.[m]?.sets;
  return typeof now === 'number' && typeof then === 'number' && then > now ? { muscle: m, sets: then, withFocus: now } : null;
}

/**
 * An option that sets a new cap also drops an accepted `CAP_OVERRIDE`: the override's value replaces the profile's cap
 * (generator.md 2.1 step 5), so leaving it would price, and apply, the old cap under the new label.
 * @param {object} G
 * @param {object} change
 * @returns {object} the change as the skill applies it
 */
function withNewCap(G, change) {
  if (change.sessionCapMin === undefined) return change;
  const decisions = Array.isArray(change.acceptedDecisions) ? change.acceptedDecisions : Array.isArray(G.profile.acceptedDecisions) ? G.profile.acceptedDecisions : [];
  if (!decisions.some((d) => d?.code === 'CAP_OVERRIDE')) return change;
  return { ...change, acceptedDecisions: decisions.filter((d) => d?.code !== 'CAP_OVERRIDE') };
}

function keepOption(G, tooSmall, rerun) {
  const requested = tooSmall.params.requested;
  const min = tooSmall.params.minimumForPatterns;
  const keepN = typeof min === 'number' && requested < min ? min : requested;
  const accepted = [...G.profile.acceptedDecisions.filter((d) => d.code !== 'COUNT_TOO_SMALL'), { code: 'COUNT_TOO_SMALL', scope: {}, choice: 'keep', at: G.asOf }];
  const excluded = [...G.profile.excludedMuscles];
  for (let round = 0; round < MAX_KEEP_ROUNDS; round += 1) {
    const change = { exercisesPerSession: keepN, acceptedDecisions: accepted };
    if (excluded.length > G.profile.excludedMuscles.length) change.excludedMuscles = [...excluded].sort();
    const result = rerun(change);
    const over = result.sessions.filter((s) => s.exercises.length > keepN);
    if (over.length === 0) {
      const label = change.excludedMuscles ? `keep ${keepN} exercises without ${change.excludedMuscles.join(', ')}` : `keep ${keepN} exercises`;
      return { label, change };
    }
    const blocking = result.zeroGuard ?? [];
    const fresh = blocking.filter((m) => !excluded.includes(m));
    if (fresh.length === 0) return null;
    excluded.push(...fresh);
  }
  return null;
}

function withinLimits(change) {
  if (change.sessionCapMin !== undefined && (change.sessionCapMin > MAX_CAP_MIN || change.sessionCapMin < 1)) return false;
  if (change.exercisesPerSession !== undefined && (change.exercisesPerSession > MAX_COUNT || change.exercisesPerSession < 1)) return false;
  return true;
}

/**
 * Session seconds as minutes to one decimal (half up), as the options report them.
 * @param {number} sec
 * @returns {number}
 */
export function minutes(sec) {
  return Math.round(sec / 6) / 10;
}

function sortedObject(o) {
  return Object.fromEntries(Object.keys(o).sort().map((k) => [k, o[k]]));
}
