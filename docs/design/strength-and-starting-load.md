# Strength estimate and starting load

Design for the hard question `strength-and-starting-load`: the code path from a user's Hevy workout history to
(a) a current-strength estimate per exercise and (b) a starting load for a prescribed rep range and effort target,
shown with its basis and confidence. Judge's synthesis of three independent drafts (e1RM-centric, performance
matching, conservative-simple), 2026-11-21. The conservative-simple draft is the base; section 1 names what was
grafted from the others and what was fixed.

Read for this design: `docs/BRIEF.md` §1, §2, §6 (load and reps, effort, progression, recovery), §7 (starting
weights), §8, §9 and §11; `docs/PLATFORM-FACTS.md` section 2 and rows H-RD-1, H-RD-5, H-RD-8, H-RD-9, H-RD-10,
H-EX-2, H-LM-2, H-LM-5, H-APP-7, sections 4.3 and 4.4; `docs/HEVY-API.md` (`Workout`, `ExerciseHistoryEntry`,
`BodyMeasurement`, `UserInfo`, `ExerciseTemplate`); `docs/DECISIONS.md` D-001 to D-017 (D-015's read-side type
names are used throughout). Every example uses synthetic data. Template ids are Hevy's public built-ins (D-010) and
were checked by id, title and read-side type against the cached built-in catalog. Every number in section 6 was
computed by a scratch implementation of section 2 with Node 26.13.1 (deleted afterwards). The evidence registry is
being built in parallel, so parameters that need a source say "evidence-dependent: sourced in the rules file".

## 1. Decision summary

1. **One formula, used both ways.** Each working set is scored with Epley on effective reps:
   `score = load × (1 + (reps + RIR) / 30)`, an internal estimated one-rep max (e1RM). The starting load runs the same
   formula backwards. When the prescription's reps-to-failure equal the history's, the round trip returns the logged
   load exactly, so the population curve only matters when converting between distant rep counts, and that direction
   is capped (item 6).
2. **Effort is read cautiously.** A `failure` set is 0 reps in reserve (RIR), and failure beats a logged RPE. A logged
   RPE maps to the low end of Hevy's band, `min(4, floor(10 − RPE))`, so RPE 6 ("4+") is 4. The set before a drop set
   is 0. Without RPE, a set gets 1 RIR when a later set at the same load matched its reps, otherwise 0. Falling reps
   at one load, failure sets, a set followed by a drop set and RPE of 7 or more count as evidence of effort; without
   any, confidence drops.
3. **Robust and recent.** Warm-ups and drop sets are excluded; each session contributes its best set, preferring sets
   of 12 reps or fewer, and sessions whose best set has more than 12 reps count only when no other session exists; the
   estimate is the lower median of the last three sessions within 84 days of the latest, stopping at a break of more
   than 21 days between sessions. A set scoring more than 1.6 times what the lifter's other sessions of the last year
   show (brought forward by the gap curve; pounds logged as kilograms are 2.2 times too heavy; twice for reps-only
   capacities and holds), or a session scoring
   less than half of them, is set aside as a possible typo; with only two sessions that disagree that much, both are
   flagged and the user is asked; only in a single-session history does the guard compare sets within the session.
4. **Layoffs.** The estimate is discounted by days since the exercise was last trained: none up to 21 days, then
   linearly to 10 % at 56 days, 20 % at 182 and 30 % at 365, flat to 730; older history counts as none. The discount is
   halved when the same movement pattern was trained in the last 21 days and multiplied by 1.5 from age 65 (cap 40 %).
5. **Starting load.** Aim the first set at the bottom of the rep range at the easier end of the effort target (never
   below 1 RIR), then take a calibration margin of 5 %, or 10 % when the more conservative of stated and history-based
   experience is beginner or returning. A related lift adds a 15 % margin and a self-reported lift 10 %. With the 5 %
   margin, week one lands about two reps above the bottom of the range at the target effort.
6. **Jump cap.** The target never exceeds 110 % of the heaviest load lifted in the sessions used, which bounds
   extrapolation from high-rep history to heavy work.
7. **Every read-side type** (D-015) has a path: load maths for `weight_reps`, `bodyweight_weighted` (added load) and
   `bodyweight_assisted` (assistance) on a system-load scale with body weight from body measurements or the interview;
   rep capacity for `reps_only`; holds, carries, nominal loads (bands, eccentrics); everything else is
   `not_applicable`, `excluded_type` or `unsupported`, never a crash.
8. **Rounding** happens in the exercise's own unit on the user's equipment grid: loads and added loads round down,
   assistance rounds up. Below the lightest option, the minimum is used only if it does not exceed the pre-margin
   estimate; otherwise the weight stays empty. Pounds are stored as `lb / 2.20462` unrounded, so Hevy shows the exact
   pound value.
9. **Basis and confidence.** Every result carries its basis set, sessions used, last-trained date, discounts, margins,
   rounding and a confidence of high, medium or low. Medium and low add a week-one "calibrate" instruction for the
   note; no usable history leaves the weight empty with a "find your working weight" instruction.
10. **Ask, don't guess, where a guess can double a load:** unknown body weight for weighted or assisted work and an
    unknown dumbbell logging convention return `needs_input`; the skill asks once and re-runs.

What came from where:

| Element | Source | Change made by the judge |
| --- | --- | --- |
| Epley score, RIR rules, lower median of 3 sessions, jump cap, margins, needs-input for the dumbbell convention, coach's card | conservative-simple | Anchor moved from mid-range to the bottom of the range (the mid-range anchor plus margin overshot the range: 12.8 expected reps for 8–12, 6.6 for 3–5); related margin 20 % → 15 %; history kept to 730 days instead of 365 |
| Drop-set predecessor at 0 RIR, all-drop-set sessions, failure beats RPE, ≤ 12-rep preference, rounding up to the minimum within the pre-margin estimate, linear gap knots with pattern and age factors, experience rank with "returning" by gap, order-independence and identity tests | e1RM-centric | Kept Epley instead of the hybrid Brzycki/Epley curve, which converts 15-rep evidence to a 5-rep load 3.7 % heavier than Epley |
| Expected reps at the rounded load, fit and next step up, week-one minimum of 1 RIR, dumbbell-convention vote, same-movement variants without extra margin, falling reps as effort evidence, carries with proving distance, nominal loads, changed gym | performance matching | Its default of 1 RIR for unlogged single sets dropped (unsafe direction) |
| Cross-session typo guard | new | The e1RM and performance-matching guards discard a genuine lone top set after unlabelled warm-ups (checked: 20×10, 20×10, 40×5, 60×3, 100×5); the conservative guard does too when the warm-up is light |

## 2. Algorithm

### 2.0 Placement and contract

- Modules (names are suggestions; `docs/DESIGN.md` decides): `engine/load/history.mjs` (steps A to C),
  `engine/load/estimate.mjs` (D to H), `engine/load/start.mjs` (I to K), `engine/load/grid.mjs` (units, grids,
  rounding, storage; the plan validator imports it for §11's "loads are round numbers in the user's unit").
- Every function is pure: `asOf` (YYYY-MM-DD) is a required input and the only clock, there is no I/O and no
  randomness, every sort has a full tie-break, and output does not depend on input order.
- One engine subcommand reads one input file (4.1) and prints the result JSON (4.2), in the D-001 call form. The skill
  shows each result with its basis and confidence before saving (§7), asks the questions a `needs_input` result names,
  and runs the step again. Callers: the `build-plan` generator for every prescribed exercise; `recalculate-plan` for
  exercises swapped in by the user (they arrive prefilled from history, PLATFORM-FACTS 4.4); the validator (grids).
- All maths is in kilograms; display units appear only in step J. Days are integer UTC calendar days:
  `day(iso) = floor(Date.parse(iso) / 86 400 000)`, a bare date read as midnight UTC. Hevy timestamps may carry an
  offset such as `+00:00`; `Date.parse` handles it.

### 2.1 The coach's card (the whole method by hand)

1. Count normal and failure sets with 1 to 30 reps. Warm-ups and drop sets don't count; a loaded exercise's set
   without a weight doesn't count.
2. Reps left: failure set 0; RPE 6 → 4, 7 → 3, 7.5 or 8 → 2, 8.5 or 9 → 1, 9.5 or 10 → 0; the set before a drop set 0;
   no RPE: 1 if a later set at the same weight got at least as many reps, else 0.
3. Set score = weight × (1 + (reps + reps left) / 30). Session score = its best set, preferring sets of 12 reps or
   fewer. A set scoring more than 1.6 times your other recent sessions (allowing for any break between), or a session
   scoring less than half of them, is a typo.
4. Take the last 3 sessions within 12 weeks of the most recent, stopping at a break of more than 3 weeks between two
   sessions, and use the middle score (the lower of two).
5. Break discount by days since last trained: up to 21 none, 56 → 10 %, 182 → 20 %, 365 → 30 % (straight lines
   between); half that if you trained the same movement pattern in the last 3 weeks; over 2 years: no estimate.
6. Starting load = score × 30 / (30 + bottom of the rep range + reps left targeted), then × 0.95 (× 0.90 for a
   beginner or someone returning), × 0.85 more if the estimate came from another exercise. Never more than 10 % above
   the heaviest weight in those sessions.
7. Bodyweight exercises: "weight" is the body-weight share plus added weight, or minus assistance. Round loads down
   and assistance up, to what the equipment can make, in the unit the user sees.
8. Confidence starts high and drops a level for each of: one session; best set above 12 reps; no sign of effort; a
   typo set aside; a break over 3 weeks (two levels over 6 months). Another exercise or a reported lift: low. No data:
   no weight, and the first session finds it.

### 2.2 Step A: sessions and working sets

- **A1 Sources.** Primary: the synced workout cache (`Workout` objects from `GET /v1/workouts` and the events feed),
  where set order is known (`orderKnown = true`). Fallback for a single template: `GET /v1/exercise_history/{id}`,
  whose order is undocumented (H-RD-5), so `orderKnown = false`, which disables the RIR rules that need order (C3,
  C4). Also read: body measurements (all pages, H-RD-8), the synced catalog's `type` (D-015), the database entry,
  `weight_unit` (H-RD-1).
- **A2 Sessions.** A session is one workout. All entries of the template in that workout merge; set order is
  (exercise `index`, set `index`). Entries logged under any id in the database entry's `aliases` (archived
  built-ins, drifted titles) count as the template. Sessions whose day is after `asOf` are ignored (flag
  `future_session`). Workouts in `overrides.excludeWorkoutIds` and sets in `overrides.excludeSets` are skipped (the
  user called them wrong in the preview).
- **A3 Set types.** `warmup`: excluded. `dropset`: excluded, and the nearest earlier kept set of the same entry gets
  `beforeDropset = true`. When every non-warm-up set of an entry is `dropset`, they are read as `normal` (type misuse;
  reading them as normal at 0 RIR can only underestimate). `normal` (also a missing type) and `failure`: candidates.
  Any other string: excluded.
- **A4 Validity.** Load paths: `reps` an integer from 1 to 30; `reps_only`: 1 to 100; holds: `duration_seconds` 1 to
  900; carries: weight above 0 and distance or duration above 0. Zero or null reps are dropped (PLATFORM-FACTS 4.4).
- **A5 Last trained.** The latest session in which the template has any non-warm-up set with reps ≥ 1, a duration or a
  distance, whether or not that set is usable. It sets `gapDays`.

### 2.3 Step B: load model per read-side type (D-015)

| Read-side `type` (create-side alias) | Path | System load S of one set | Value written for the routine |
| --- | --- | --- | --- |
| `weight_reps` | load | `weight_kg` per implement. Two-implement entries (database `implements: 2`): `weight_kg` with `per_dumbbell` logging, `weight_kg / 2` with `pair_total`; `unknown` makes the set unusable and the result `needs_input`. Null, 0 or above 1000 kg: unusable (flag `no_usable_weights` if nothing remains) | `weight_kg`, rounded down |
| `bodyweight_weighted` (`bodyweight_reps`) | load | `f × BW(day) + (weight_kg ?? 0)`; null is body weight only; a negative value is unusable | added load = target − `f × BWnow`, rounded down, at least 0 |
| `bodyweight_assisted` (`bodyweight_assisted_reps`) | load | `f × BW(day) − weight_kg`; a null or negative value is unusable (a missing assistance must never read as "unassisted"); S ≤ 0 is unusable | assistance = `f × BWnow` − target, rounded **up**, at least 0 |
| `reps_only` | capacity; load with `S = f × BW(day)` only when it serves as a variant source (step H) | — | `weight_kg` null; expected reps and fit |
| `duration`, database `durationKind: hold` | hold | longest hold | `duration_seconds` |
| `duration` otherwise | `not_applicable` (cardio) | — | — |
| `short_distance_weight` | carry by distance | per-implement load of proving sets | `weight_kg`, rounded down |
| `weight_duration` (create-side; read-side name not yet observed) | carry by duration | as above | `weight_kg`, rounded down |
| `distance_duration` | `not_applicable` | — | — |
| `floors_duration`, `steps_duration` | `excluded_type` (H-EX-2) | — | — |
| any other string | `unsupported`; never throws | — | — |
| database `loadModel: nominal` (bands, eccentric-only work such as Negative Pull Up F60BDDF8, Pull Up (Band) 56808FD2) | nominal | the logged value, carried forward | the logged value |

- `f` is the database entry's `bodyweightFraction` (evidence-dependent: sourced with the database). It is required on
  every `bodyweight_weighted`, `bodyweight_assisted` and `reps_only` entry; without it the status is `no_load_model`.
  It is never inferred from the title (H-EX-2).
- `BW(day)`: the latest non-null measurement dated on or before the day; else the earliest after it; else `BWnow`.
  `BWnow`: the body weight confirmed in the interview, else the latest measurement on or before `asOf`. Measurements
  are sorted locally. If a path needs body weight and none exists, the result is `needs_input` with `bodyweight`.

### 2.4 Step C: reps in reserve per set (first match wins)

1. `type` is `failure` → 0, source `failure` (Hevy reads failure as RPE 10, PLATFORM-FACTS 4.4; the lower reading
   wins over a logged RPE).
2. `rpe` is a number in [6, 10] → `min(4, floor(10 − rpe))`, source `rpe`. That gives 6 → 4, 7 → 3, 7.5 → 2, 8 → 2,
   8.5 → 1, 9 → 1, 9.5 → 0, 10 → 0: the low end of each of Hevy's bands ("4+", 3, "2–3", 2, "1–2", 1, "maybe 1", 0;
   H-RD-10). Values outside [6, 10] count as not logged.
3. `orderKnown` and `beforeDropset` → 0, source `before_dropset`.
4. `orderKnown` and a later kept set of the same entry has the same system load (within 0.01 kg): if any such set has
   at least as many reps → 1, source `reps_held`; otherwise → 0, source `reps_fell`.
5. Otherwise → 0, source `assumed`.

A set carries **effort evidence** when its source is `failure`, `before_dropset` or `reps_fell`, or `rpe` with RPE of at
least `startingLoad.rir.evidenceMinRpe` (7; RPE 6 only bounds the reserve). Reading unlogged sets as near failure can
only underestimate strength. The floor in rule 2 reads each half step at the low end of Hevy's band (7.5 as 2, not
2.5): a recorded reading of R-07-094's "RIR = 10 − RPE" (`DESIGN.md` 16.4) that can only lower an estimate, by at most
0.5 / 30 of it, and that leaves every comparison with an integer RIR target unchanged.

### 2.5 Step D: set and session scores

- Load paths: `score = S × (1 + (reps + RIR) / 30)`. Capacity: `reps + RIR`. Holds: seconds. Carries: load.
- A session's **best set** is, among its remaining sets (after the guard in E2), the highest-scoring set with at most
  `reliableRepsMax` (12) reps, or the highest-scoring set when none has 12 or fewer. Ties go to the earlier set. A
  session whose best set has more than 12 reps is a **high-rep session**. `heaviest` is the
  largest S among the remaining sets. A session has evidence when any remaining set has effort evidence.

### 2.6 Step E: window, typo guard and estimate

- **E1 Window.** Sort sessions newest first (day, then `start_time`, then workout id ascending). `W` is the sessions
  within 84 days of the newest, at most the newest 3, and it ends at the first gap of more than `gapKnots[0][0]` (21)
  days between consecutive sessions: sessions before such a break show an older level, so a return after a break is
  estimated from the sessions since it (one session right after the break, with G's one-session drop), never from a
  pre-break median that the return session would only drag down (E21). The gap discount (F) counts from the latest
  session, so it never has to correct such a median.
- **E2 Typo guard.** First, on load and carry paths, a set whose load per implement (on a `bodyweight_weighted` entry,
  its typed added load) exceeds its load class's plausible load, `maxPlausibleLoadKgByClass` in the table of section
  3 (a class the map does not name has no such bound), is set aside, so a lone mistyped set with nothing to compare
  it with never seeds a start (D-094); a session left with no sets drops out. Then compute every remaining session's
  raw best (no other guard), for `W` and for the reference `Ref`: the newest
  `startingLoad.typoReference.sessions` (6) sessions of the template within `typoReference.days` (365) of the newest
  (`W` is part of `Ref`). For each session `z` of `W`, `others` are the raw bests of the other `Ref` sessions, each
  one older than `z` first brought to `z`'s day by the plain gap curve `g` (2.7's piecewise curve through `gapKnots`
  for the days from it to `z`, without the pattern or age factor: load scores, holds and carries × (1 − g),
  capacities (30 + c)(1 − g) − 30), so a session after a break is compared with what the lifter could be expected to
  do after that break; within 21 days nothing changes:
  - *upward*: a set of `z` whose score exceeds `up` × the lower median of `others` is set aside, where `up` is
    `startingLoad.unitSlipRatio` (1.6) on load scores (load paths and carries) and `typoRatio` (2) on capacities and
    holds, which no unit slip affects. Pounds typed into a kilogram field make a set 2.20462 times too heavy, so 1.6
    sets it aside on any day up to about 27 % below the level the other sessions lead one to expect (1.6 / 2.20462 =
    0.726), and extra digits are far larger; a genuine session 60 % above that level is rare, and the user who
    confirms it (`keepSets`) keeps it;
  - *added load* (`bodyweight_weighted` only): the body-weight share in the score hides a slip in the added load, since
    pounds typed into the kilogram field multiply only the added part (a 20 kg belt load at 80 kg body weight and `f`
    0.955 raises the score 1.25 times, under `up` until the added load reaches about `f × BW`). So the typed added
    loads are compared as well: `others'` are the heaviest added loads (`weight_kg`) of the other `Ref` sessions that
    log one above 0, each one older than `z` brought to `z`'s day by the plain gap curve (× (1 − g)). A set of `z` is
    set aside when its added load exceeds `up` × the lower median of `others'` **and** its score exceeds
    `startingLoad.jumpCap` (1.1) × the lower median of `others`: the first test finds a jump of the size a unit slip
    makes in the typed number, and the second leaves alone an ordinary step at a small added load (+2.5 kg on +5 kg),
    which moves the system load less than a start may ever rise above recent work (I's jump cap). It catches the slip
    on any day whose real added load is at least about 73 % (1.6 / 2.20462) of the brought-forward level, whenever the
    slip lifts the score by more than 10 %, that is for real added loads above about 9 % of `f × BW` (7 kg at 76.4
    kg); a smaller slip raises the start by less than 10 %, which week one's calibration absorbs (E23).
    With no other `Ref` session logging an added load, nothing is compared and the score test alone applies;
  - *downward* (R-07-098's misplaced decimal, 8 kg for 80): when `z`'s raw best is below the lower median of `others`
    ÷ `typoRatio`, every set of `z` is set aside (E9's lowest session, 168.0, is above 285.8 ÷ 2);
  - *two sessions only*: when `Ref` holds exactly two sessions whose raw bests (the older brought to the newer's day)
    differ by more than `up`, or, on a `bodyweight_weighted` entry, whose heaviest added loads (both above 0, the older
    brought forward) differ by more than `up` while their raw bests differ by more than `jumpCap`, nothing tells which
    one is wrong, so neither is set aside: the estimate uses the lower (E3), confidence drops to `low`, both best sets
    are listed under `possible_typo`, and the preview asks the user which one is real (`keepSets` or `excludeSets`).
  When `W` holds one session and `Ref` no other, the top set is set aside while at least two sets remain and its score
  exceeds `typoRatio` (2) × the next-best set's score; then each remaining set whose score exceeds `up` × the lower
  median of the template's related lifts is set aside (R-07-097, R-07-098): the sessions, within `typoReference.days`
  of this one, of each variant or related proxy (2.9) whose own estimate, made without this check, is `medium` or
  `high`, each score × the proxy's ratio and an older one brought to this session's day by the plain gap curve. This
  check is upward only, since a related ratio is uncertain and a light session set aside would give way to a heavier
  estimate. Sets in `overrides.keepSets` (the user confirmed them) are never
  set aside. A session left with no sets drops out of `W`. Each set aside is listed under the flag `possible_typo`.
  The guard catches extra digits, decimal slips and pounds typed into a kilogram field (also on a return session
  after a break, E22, and in the added load of a weighted bodyweight exercise, E23), yet leaves a genuine lone top set
  after light, unlabelled warm-ups alone, because the
  comparison is with the lifter's other sessions. Kilograms typed into a pound field (0.4536 times the real load) fall
  to the downward test or can only lower the estimate. A template with a single logged session and no such related
  lift has nothing to be compared with but its class's plausible load: only that bound and the within-session test
  apply, its confidence drops for the one session, and week one calibrates it (K3).
- **E3 Estimate at the last session.** The lower median of the session scores in `W`: sort ascending and take index
  `floor((n − 1) / 2)` (the middle of 3, the lower of 2). When `W` holds at least one session that is not a high-rep
  session (D), the high-rep sessions are left out of the median, so a 20-rep session moves the estimate less than an
  8-rep one of equal score (§7 "treat sets above about 12 reps as less reliable", R-07-096); only when every session
  is high-rep do they make the estimate (with the confidence drop of G). The basis set shown to the user is the best
  set of the most recent session with that score.
- **E4** `heaviestRecent` = the largest `heaviest` in `W`.

### 2.7 Step F: gap since last trained

- `gapDays = day(asOf) − lastTrainedDay` (A5). Above 730 the exercise has no own estimate (flag `stale_history`).
- `d` is piecewise linear through (21, 0), (56, 0.10), (182, 0.20), (365, 0.30): 0 up to 21 days, 0.30 from 365 to
  730 days. Multiply by 0.5 when any exercise with the same database `movementPattern` was trained within 21 days of
  `asOf`; by 1.5 for an older adult (`olderAdult`, which the engine derives with `isOlderAdult`, `DESIGN.md` 4.6:
  `population.ageYears` ≥ 65, or `ageRange` `65_plus` when the years were not asked, the usual case); cap at 0.40.
- `e1rmNow = e1rmLast × (1 − d)`. Capacity: `cNow = (30 + c)(1 − d) − 30` (the same discount in load terms). Holds and
  carries: × (1 − d).
- The current-strength estimate (part a) is `e1rmNow` with its basis: shown as "estimated 1RM about X (Epley)" or as
  "about W kg for R reps", the skill's choice. It is never presented as a tested max (§7: never require a 1RM test).

### 2.8 Step G: confidence

Start at `high`. Drop one level for each of: `W` holds one session; the basis set has more than 12 reps (load paths);
no session in `W` has effort evidence; a set was set aside as a possible typo; `gapDays` is above the first knot's
days, `gapKnots[0][0]` (21), and at most the third knot's, `gapKnots[2][0]` (182). Drop two levels when `gapDays` is
above `gapKnots[2][0]`. Both thresholds are read from the knots, so tuning the gap curve moves them too (the schema
requires at least three knots). The floor is `low`. Source caps: variant at most `medium`; related and reported `low`;
nominal at most `medium`. A start held at the heaviest load of its grid (`above_equipment_maximum`, J4) is `low`
whatever the estimate's level, with that reason added: the equipment, not the estimate, set it. Confidence never
changes the number; it changes the preview and adds the week-one instruction (K3).

### 2.9 Step H: sources when the exercise has no usable own history

1. **Variant** (database `proxies[]` with `kind: "variant"`: the same movement with another loading tool, such as
   Pull Up 1B2B1E7C and Pull Up (Weighted) 729237D1; `ratio` 1.0 on system load; an assisted machine such as Pull Up
   (Assisted) 2C37EC5E is a variant only of an entry on its own machine, below). The
   source's own estimate (steps A to G; a `reps_only` source is scored as a load set with `S = f × BW(day)`) must be
   `ok` with confidence `high` or `medium`. `e1rmNow = source × ratio`, margin 0, confidence at most `medium`,
   `heaviestRecent = source heaviest × ratio`.
2. **Related** (`kind: "related"`: same movement pattern and similar equipment; `ratio` = target e1RM ÷ source e1RM,
   per implement and per side): as above, with the related margin (15 %) and confidence `low`.
3. **Reported** (`knownLifts` for this template, `{weightKg, reps, rpe?, date?}`, asked only when useful, §7): one set
   dated `date ?? asOf`, RIR from its RPE else 0, the gap discount from its date, the reported margin (10 %),
   confidence `low`, `heaviestRecent = weightKg`.
4. **Hevy-metadata fallback** (§5 "fall back to Hevy's own muscle and equipment metadata", R-05-078): a template in
   the user's history that the database lacks, whose user-confirmed anatomy override (taxonomy design 4.3) names the
   prescribed entry's `movementPattern` and whose Hevy equipment maps to the entry's load class, is a related source
   with ratio 1.0, the related margin (15 %) and confidence `low` (the skill proposes it from `exercise-search
   --templates`, and the user confirms the override). Without a confirmed override it is never used: Hevy's coarse
   groups cannot tell a curl from a hammer curl.

There are no chains (a proxy's own proxies are never used). A proxy never involves a `nominal` entry (band labels and
eccentric loads follow no load relation, 2.13), and joins an assisted-machine entry (`bodyweight_assisted`, class
`machine`) only with an entry of the same station: a counterweight's number is not the kilograms of support it gives
(lever and cable ratios differ by machine), so its system load is comparable only against its own machine, and the
sign of the error toward the plain or weighted dip and pull-up is unknown (`DESIGN.md` V3, 8.1 change 127). Such a
target without other sources takes the `no_history` path, and week one finds its working load. The engine reads a
proxy's `kind` and `ratio` only; its `confidence` records the author's view for the review, and a variant's ratio is
fixed by definition (D-028). Among the candidates, the highest confidence wins and ties go to the lowest target (step
I). A reported lift for an exercise that has its own history is used only when it
gives a lower target. No candidate: `no_history`, or `needs_input` when own sets exist but lack body weight or the
dumbbell convention.

### 2.10 Step I: target system load

- `start`, `end` from the prescription's `repRange` (a fixed `reps` gives `start = end = reps`). `rirT = max(1,
  rir.max)`: the easier end of the effort target, never a failure target in week one (an RPE target converts as
  `RIR = 10 − RPE`; a missing target uses the rules file's default, 2). Top-set and back-off schemes call this step
  once per set group.
- `raw = e1rmNow × 30 / (30 + start + rirT)`: the load for the bottom of the range at `rirT`.
- `mCal` = 0.10 when `experienceForLoading` (2.14) is `beginner`, `returning` or unknown, else 0.05.
- `T = raw × (1 − mCal) × (1 − mSource)`, with `mSource` 0 for own history and variants, 0.15 related, 0.10 reported.
- Jump cap: `T = min(T, 1.10 × heaviestRecent)`; flag `jump_cap` when it binds.
- When the interview says the history comes from another gym (`gymChanged`) and the entry's `loadClass` is `machine`,
  `plate_loaded` or `smith`, the weight stays empty with `find_working_weight`, and `hint` carries the value step J
  would give ("about 40 kg on your previous machine"): stack numbers are not comparable across machines.

With `mCal` 0.05 the first set lands about two reps above `start` at `rirT` (example E1: about 11 reps in 8–12).

### 2.11 Step J: field, unit, rounding and storage

- **J1 Field value.** External load: `v = T` per implement. `bodyweight_weighted`: `v = T − f × BWnow`; below 0 it is
  0 with flag `bodyweight_exceeds_target` (body weight alone meets the target; the skill may choose the plain
  variant). `bodyweight_assisted`: `v = f × BWnow − T`; at or below 0 it is 0 with flag `assistance_not_needed`.
- **J2 Unit for this exercise**, first that applies: the unit of the interview's equipment answer for this load class
  (§7 question 9; for an added load with no answer of its own, the answer of the class its kit holds, `dumbbell` or
  `kettlebell`, J3); the unit voted by this exercise's history (2.15); the account's `weight_unit` (`lbs` → lb; missing →
  kg, H-RD-1). Flags `unit_differs_from_account` and `unit_differs_from_history` let the skill confirm the exercise's
  unit in Hevy once (PLATFORM-FACTS 4.4, units per exercise).
- **J3 Grid** in that unit, from the interview's answers, else the defaults in 3.1: barbell `{min: bar, step: 2 ×
  smallest plate}`; EZ bar likewise; plate-loaded, Smith and other `{min: 0, step: 2 × smallest plate}`; dumbbells and
  kettlebells as lists of the implements available (per implement); stacks `{min: first plate, step, max?}`; added
  load `{min: 0, step: smallest plate}`; assistance `{min: 0, step, max?}`. An added load is what the user hangs on a
  belt, wears or holds on this exercise, so without an `added_load` answer its grid follows the entry's kit
  (`DESIGN.md` 4.7 `gridFor` and 4.16 `addedLoadKit`, carried in the input as `database[templateId].addedLoadKit`,
  4.1): the first of weight plates, dumbbells and kettlebells that the closed inventory holds and the entry can carry
  (an item its `requires` lists, or any of them when it lists a dip belt the user has). Plates give the default step
  grid; a dumbbell the dumbbell grid with 0 first (one dumbbell held between the feet or on the chest); a kettlebell
  the kettlebell grid with 0 first; nothing to add (a dip belt alone) the grid `[0]`. A dumbbell-only lifter's weighted
  crunch therefore starts and progresses in dumbbell steps (`add 5 lb`), and a weighted pull-up in a gym without a
  confirmed dip belt in dumbbell steps, never in steps of a plate the lifter cannot hang.
- **J4 Rounding.** Loads and added loads round **down** to the largest grid value ≤ `x + 1e-9`; assistance rounds
  **up** to the smallest grid value ≥ `x − 1e-9`; results are rounded to 1e-6. An external load below the grid's
  minimum (the empty bar, the lightest dumbbell, the first plate) becomes the minimum only if the minimum is at most
  `raw` in the same unit (flag `rounded_up_to_minimum`: the margin is spent, the estimated capacity is not exceeded);
  otherwise the weight is empty with flag `below_equipment_minimum` and `find_working_weight` (the skill may swap the
  exercise). Assistance above the grid's maximum: empty, flag `assistance_exceeds_equipment`. A load, added load or
  carry whose target lies past the highest load of a bounded grid (a list's last value, a linear grid's `max`) by at
  least the grid's last step (a list of one load: by any amount) starts at that highest load with flag
  `above_equipment_maximum`: the grid continued by its last step would hold a heavier load at or below the target, so
  the equipment's limit, not rounding, sets the start (review finding P4-01: 80 lb rows on dumbbells that stop at
  50 lb). A target past the highest load by less than that step rounds down as on any grid and has no flag; a linear
  grid without `max` has no highest load. The flag makes confidence `low` (G) and so `calibrate` (K3).
- **J5 Routine value.** With `pair_total` logging on a two-implement entry, the routine value is 2 × the per-dumbbell
  value, so the user's own logs stay consistent; the note states the per-dumbbell weight. Otherwise it is the value.
  One-implement entries (single-arm rows, goblet squats) use the per-implement grid directly; unilateral work keeps
  reps per side.
- **J6 Storage.** `weight_kg` = the routine value in kg, or the routine value ÷ 2.20462 for lb, unrounded (H-LM-2;
  PLATFORM-FACTS 4.4). Hevy displays `round2(weight_kg × 2.20462)`, which is the exact pound value.
- **J7 Report** `raw`, `T` and the rounded value in the display unit; `lossPct = (T − S_rounded) / T` on the system
  scale, flag `large_rounding_loss` above 10 % (the generator may widen the rep range, §6 progression) unless the
  start carries `above_equipment_maximum`, which names that loss's cause; `nextUp`, the next grid value with its
  expected reps, for loads and added loads (null at the highest load).

### 2.12 Step K: expected reps, fit and note instruction

- **K1** `expectedReps = floor(30 × (e1rmNow / S_rounded − 1) − rirT + 1e-9)`, where `S_rounded` is the rounded value on
  the system scale (per implement; `f × BWnow` plus added load or minus assistance). The `1e-9` is J4's tolerance:
  without it an exact result such as 8 computes as 7.999999999999998 in floating point and floors to 7 (E3's `nextUp`,
  E11a and E16 depend on it). It uses the real effects only (gap discount, related ratio), not the safety margins.
- **K2** `fit`: `below_range` when `expectedReps < start`; `above_range` when `expectedReps > end + 2`; else
  `in_range`. With `above_equipment_maximum` (J4), `above_range` means the prescription cannot meet its effort target
  at the heaviest load the user has: even at the top of the range the sets end more than `rirT + 2` reps from
  failure, and `expectedReps` is the reps that leave `rirT` there. This module reports it and never changes the
  exercise or the rep range; a capped start whose `fit` is `in_range` still meets the target.
- **K2a** `reach` (review finding P4-01, D-061): null on every start except a load or added load held at the heaviest
  load (`above_equipment_maximum`) whose `fit` is `above_range`, where it is `{repsCap, repRange}`. `repsCap` is the
  most reps the entry's ranges may reach: `loadReps.smallIsolationMaxReps` (30) for the rep class `smallIsolation`,
  else `loadReps.maxReps` (15), lowered by `progression.repsCap` for the class and by the entry's own `repsCap`
  (`DESIGN.md` 6a, C18; a row without a rep class takes 15). `repRange` is the highest range `[hi − w, hi]` of the
  prescription's width `w = end − start`, with `end < hi ≤ repsCap`, whose own start (steps I to K for that range, the
  same sources, margins and effort target) is still that heaviest load with `fit` `in_range`; tried from `hi =
  repsCap` down, so the effort target lands nearest the bottom of the range and the reps have the most room to grow
  at a load that cannot. A prescription given that range gets exactly that start. `repRange` is null when no range
  within the cap does: no rep range meets the effort target at the heaviest load, and the lift needs a harder
  variation or another prescription. Choosing between them stays with the generator and the skill; this module
  never applies `reach`. Example: E3 on 5-50 lb dumbbells at 8-12 (expected 16 at 50 lb) reaches 11-15 (T = 80 × 30
  / 43 × 0.95 = 53.02 lb, still 50 lb, and 16 ≤ 15 + 2); at a fixed 5 reps it reaches none (13 keeps 50 lb but 16 >
  15; 14 and 15 start at 45 lb).
- **K3** `noteInstruction`: `{kind: "find_working_weight", reps: floor((start + end) / 2), rir: rirT}` whenever the
  weight is empty; `{kind: "calibrate", upIfRepsAbove: end, downIfRepsBelow: start, rir: rirT, step}` when confidence
  is below high, `fit` is not `in_range`, or the flags include `rounded_up_to_minimum` or `jump_cap`; otherwise null.
  `step` is the grid step at the rounded value in the display unit. The §8 note generator owns the wording, language
  and length, for example "WEEK 1: if set 1 passes 12 reps with 2+ left, add 2.5 kg; can't reach 8: drop 2.5 kg."
  Nothing personal goes into it (D-012).

### 2.13 Other paths

- **Capacity (`reps_only` prescriptions).** Per set `reps + RIR` (step C, every set of the entry counts as the same
  load); per session the largest; E2's guard; lower median; `cNow`. Week one: `cW1 = (30 + cNow)(1 − mCal) − 30`,
  `expectedReps = floor(cW1 − rirT + 1e-9)`, `fit` as in K2, weight empty. On `below_range` the skill chooses an easier or
  assisted variant, on `above_range` a harder or weighted one, or the generator adjusts the range (judgement).
- **Holds** (`duration` with `durationKind: hold`). Per session the longest hold; E2's guard; lower median; × (1 − d);
  `duration_seconds = floor to 5 s of min(prescribed, 0.75 × holdNow)`. No RPE exists for holds, so confidence is at
  most medium.
- **Carries** (`short_distance_weight`, `weight_duration`). Proving sets have a distance (or duration) of at least
  0.9 × the prescribed one. Per session the heaviest proving load per implement; E2's guard on loads; lower median;
  × (1 − d) × (1 − mCal); round down on the grid. No proving set: `find_working_weight`. Confidence at most medium.
- **Nominal loads** (database `loadModel: nominal`). When `gapDays` is at most `gapKnots[0][0]` (21, the gap the
  discount curve treats as free), the newest session's easiest working value
  (most assistance, or least load) is carried forward unchanged, confidence at most medium, with `calibrate`. Longer
  gaps: `find_working_weight` with that value as the hint. Band labels and eccentric loads do not follow the
  load-reps relation, so no formula is applied.

### 2.14 Experience for loading (§7: the more conservative of stated and history)

Rank, most conservative first: `beginner` < `returning` < `intermediate` < `advanced`. Inputs: `experienceStated`
(interview), `experienceApparent` (the history-profile module), and `returning` when the latest workout of any kind is
more than 42 days before `asOf`. `experienceForLoading` is the lowest-ranked input present; none present means
unknown, which is treated as cautious. Whenever stated and apparent differ, `experienceNote` names both and the one
used, so the skill can say why (§7).

### 2.15 Profile-level inferences

- **Unit per exercise.** Over the positive `weight_kg` values of the exercise's working sets in the last 365 days, a
  value is kg-round when within 0.005 of a multiple of 0.25 kg and lb-round when `weight_kg × 2.20462` is within 0.02
  of a multiple of 0.5 lb. Lb-only values vote lb, kg-only values vote kg, values that are both or neither abstain.
  The vote is lb when lb has at least 2 votes and at least 4 times the kg votes (80 %), kg symmetrically, otherwise no
  vote. The 0.02-lb tolerance also accepts a pound entry stored to two kilogram decimals (error at most 0.011 lb). Of
  the 1,200 quarter-kilogram values up to 300 kg, 98 are also lb-round and abstain (22 kg = 48.5016 lb, for example).
- **Dumbbell convention** (per user; Hevy does not record it, PLATFORM-FACTS 4.4). For each logged value `v` of a
  two-implement exercise, in its unit: `v` on the user's dumbbell list and `v / 2` not → `per_dumbbell`; `v` not on
  the list and `v / 2` on it → `pair_total`; otherwise abstain. The majority wins; no votes or a tie → `unknown`, and
  two-implement exercises with history return `needs_input` with `dumbbell_convention`. The skill asks once for the
  whole plan; if the question stays unanswered, those exercises get `find_working_weight`. A wrong guess would double
  or halve a load at every recalculation.

### 2.16 Core pseudo-code (plain JavaScript; `R` is the rules file's `startingLoad` block)

```js
const day = (iso) => Math.floor(Date.parse(iso.length === 10 ? `${iso}T00:00:00Z` : iso) / 86_400_000);
const rirFromRpe = (rpe) => (Number.isFinite(rpe) && rpe >= 6 && rpe <= 10 ? Math.min(R.rirCap, Math.floor(10 - rpe + 1e-9)) : null);
const lowerMedian = (v) => [...v].sort((a, b) => a - b)[Math.floor((v.length - 1) / 2)];
const curve = (days) => {                                             // 2.7's curve through gapKnots, no factors
  const k = R.gapKnots; if (days <= k[0][0]) return k[0][1];
  for (let i = 1; i < k.length; i += 1) {
    if (days <= k[i][0]) return k[i - 1][1] + (k[i][1] - k[i - 1][1]) * (days - k[i - 1][0]) / (k[i][0] - k[i - 1][0]);
  }
  return k[k.length - 1][1];
};

function rir(set, laterSameLoad, orderKnown) {                       // step C, first match wins
  if (set.type === 'failure') return [0, 'failure'];
  const r = rirFromRpe(set.rpe); if (r !== null) return [r, 'rpe'];
  if (orderKnown && set.beforeDropset) return [0, 'before_dropset'];
  if (orderKnown && laterSameLoad.length) return laterSameLoad.some((s) => s.reps >= set.reps) ? [R.rirRepsHeld, 'reps_held'] : [0, 'reps_fell'];
  return [0, 'assumed'];
}

function best(session, keep) {                                        // step D
  const sets = session.sets.filter(keep).sort((a, b) => b.score - a.score || a.order - b.order);
  if (!sets.length) return null;
  const pick = sets.find((s) => s.reps <= R.reliableRepsMax) ?? sets[0];
  return { ...session, score: pick.score, basis: pick, heaviest: Math.max(...sets.map((s) => s.S)),
           added: Math.max(0, ...sets.map((s) => s.added ?? 0)),     // heaviest added load (bodyweight_weighted)
           evidence: sets.some((s) => s.evidence), setAside: session.sets.filter((s) => !keep(s)) };
}

function estimateFromSessions(sessions, lastTrainedDay, ctx) {        // steps E to G (load path)
  const raw = sessions.map((z) => best(z, () => true))
    .sort((a, b) => b.day - a.day || Date.parse(b.start) - Date.parse(a.start) || (a.workoutId < b.workoutId ? -1 : 1));
  const freeDays = R.gapKnots[0][0], longDays = R.gapKnots[2][0];
  const W0 = [];                                                      // E1: newest first, ended by a break
  for (const z of raw) {
    if (W0.length === R.sessionsUsed || raw[0].day - z.day > R.windowDays) break;
    if (W0.length && W0[W0.length - 1].day - z.day > freeDays) break;
    W0.push(z);
  }
  const Ref = raw.filter((z) => raw[0].day - z.day <= R.typoReference.days).slice(0, R.typoReference.sessions);
  const atDay = (o, d) => o.score * (1 - curve(Math.max(0, d - o.day)));   // E2: an older session brought to day d
  const kept = (s) => ctx.keepSets.has(s.id);
  const up = R.unitSlipRatio;                                         // load path; capacities and holds use typoRatio
  const addAt = (o, d) => o.added * (1 - curve(Math.max(0, d - o.day)));   // E2 added load brought to day d; ctx.weighted:
                                                                      // a bodyweight_weighted template (set.added = weight_kg ?? 0)
  const spread = (v, k) => Math.max(...v) > k * Math.min(...v);
  const pair = Ref.length === 2 ? [Ref[0].score, atDay(Ref[1], Ref[0].day)] : null;
  const addPair = ctx.weighted && pair !== null && Ref.every((o) => o.added > 0) ? [Ref[0].added, addAt(Ref[1], Ref[0].day)] : null;
  const ambiguousPair = pair !== null && (spread(pair, up) || (addPair !== null && spread(addPair, up) && spread(pair, R.jumpCap)));
  const W = W0.map((z) => {
    const others = Ref.filter((o) => o !== z).map((o) => atDay(o, z.day));
    if (ambiguousPair) return { ...best(z, () => true), possibleTypo: true };          // E2: two sessions, no majority
    if (others.length) {
      if (z.score < lowerMedian(others) / R.typoRatio && !z.sets.some(kept)) return null;  // E2 downward: whole session
      const limit = up * lowerMedian(others), jump = R.jumpCap * lowerMedian(others);
      const adds = ctx.weighted ? Ref.filter((o) => o !== z && o.added > 0).map((o) => addAt(o, z.day)) : [];
      const addLimit = adds.length ? up * lowerMedian(adds) : Infinity;   // E2 added load (bodyweight_weighted, E23)
      return best(z, (s) => kept(s) || (s.score <= limit && ((s.added ?? 0) <= addLimit || s.score <= jump)));   // E2 upward
    }
    const order = [...z.sets].sort((a, b) => b.score - a.score || a.order - b.order), out = new Set();
    while (order.length >= 2 && !kept(order[0]) && order[0].score > R.typoRatio * order[1].score) out.add(order.shift());
    return best(z, (s) => !out.has(s));
  }).filter(Boolean);
  if (!W.length) return { status: 'no_history', flags: ['all_sets_set_aside'] };
  const reliable = W.filter((z) => z.basis.reps <= R.reliableRepsMax);              // E3: high-rep sessions only when nothing else
  const M = reliable.length ? reliable : W;
  const value = lowerMedian(M.map((z) => z.score));
  const med = M.find((z) => Math.abs(z.score - value) < 1e-9);          // newest first: the most recent tie is the basis
  const gapDays = day(ctx.asOf) - lastTrainedDay;
  const d = gapDiscount(gapDays, ctx.patternTrainedRecently, ctx.olderAdult);   // null above staleAfterDays
  if (d === null) return { status: 'no_history', flags: ['stale_history'] };
  const drops = (W.length === 1) + (med.basis.reps > R.reliableRepsMax) + !W.some((z) => z.evidence)
            + (W.some((z) => z.setAside.length) || W.length < W0.length) + (gapDays > longDays ? 2 : gapDays > freeDays ? 1 : 0)
            + (ambiguousPair ? 2 : 0);
  return { status: 'ok', e1rmLast: med.score, e1rmNow: med.score * (1 - d), d, gapDays, basis: med.basis,
           heaviestRecent: Math.max(...W.map((z) => z.heaviest)), tier: Math.max(0, 2 - drops) };   // 2 high, 1 medium, 0 low
}

function target(est, rx, mCal, mSource) {                             // step I
  const rirT = Math.max(R.weekOneMinRir, rx.rir?.max ?? R.defaultTargetRir);
  const raw = est.e1rmNow * 30 / (30 + rx.repRange.start + rirT);
  const T = Math.min(raw * (1 - mCal) * (1 - mSource), est.heaviestRecent * R.jumpCap);
  return { raw, T, rirT };
}

function floorToGrid(x, g) {                                          // step J4 (ceilToGrid mirrors it for assistance)
  if (g.values) { const c = g.values.filter((v) => v <= x + 1e-9); return c.length ? Math.max(...c) : null; }
  if (x < g.min - 1e-9) return null;
  let k = Math.floor((x - g.min) / g.step + 1e-9);
  if (g.max != null) k = Math.min(k, Math.floor((g.max - g.min) / g.step + 1e-9));
  return Math.round((g.min + k * g.step) * 1e6) / 1e6;
}

function beyondTop(x, g) {                                            // step J4: above_equipment_maximum (not assistance)
  const top = g.values ? g.values[g.values.length - 1] : g.max;
  if (top == null) return false;                                      // a linear grid without max has no top
  const step = g.values ? (g.values.length > 1 ? top - g.values[g.values.length - 2] : 0) : g.step;
  return step > 0 ? x >= top + step - 1e-9 : x > top + 1e-9;
}
```

`gapDiscount` follows 2.7; `ceilToGrid` returns the smallest value ≥ `x − 1e-9` and null above `max`. Fields J1, J5
and J6 and the paths in 2.13 follow their sections one to one.

## 3. Parameters

All parameters live in the rules file's `startingLoad` block, so they can be tuned without touching code, except the
per-entry database fields at the end. Evidence-dependent values are sourced in the rules file (or the database)
before release; until then they are working defaults.

| Name | Default | Unit | Kind | Rationale |
| --- | --- | --- | --- | --- |
| `epleyDivisor` | 30 | reps | Evidence-dependent: sourced in the rules file | One formula coaches know, used as a ratio; the rules file checks its load ratios against the reps-to-failure literature and may later swap in per-class curves |
| `maxRepsForLoad` | 30 | reps | Engineering | §6 prescribes at most 30 reps; beyond that reps say little about load |
| `reliableRepsMax` | 12 | reps | Evidence-dependent: sourced in the rules file | §7 "about 12"; assumed: estimates from longer sets are less reliable |
| `maxRepsForCapacity` | 100 | reps | Engineering | Sanity bound for `reps_only` |
| `maxPlausibleLoadKg` | 1000 | kg | Engineering | Gross-typo bound only |
| `maxPlausibleLoadKgByClass` | barbell 600, ez_bar 250, dumbbell 100, kettlebell 100, machine 400, added_load 250, plate_held 50; plate_loaded, assistance and none have no bound | kg per implement | Engineering (D-094) | E2's first test: a set above its class's value (on a weighted entry, its typed added load) is set aside as `possible_typo`, and `keepSets` keeps it; set well above the loads a user of this planner is expected to log in each class, so a lone mistyped set with nothing to compare it with (1,000 kg on a bench) never seeds a start |
| RPE to RIR | `min(4, floor(10 − RPE))` for RPE 6 to 10 | RIR | Platform fact (H-RD-10) plus engineering | Hevy's eight values; the low end of each band is the cautious reading |
| `rirCap` | 4 | RIR | Platform fact (H-RD-10) | RPE 6 means "4+" |
| `rirFailureSet`, `rirBeforeDropset` | 0, 0 | RIR | Platform fact (PLATFORM-FACTS 4.4); engineering | Hevy reads failure as RPE 10; a drop set follows a set taken close to failure |
| `rirRepsHeld` | 1 | RIR | Evidence-dependent: sourced in the rules file | A later set at the same load matched the reps, so the earlier set had reserve; 1 is the smallest credit |
| `rirNoEvidence` | 0 | RIR | Evidence-dependent: sourced in the rules file | Without effort data assume failure: this can only underestimate |
| `sameLoadToleranceKg` | 0.01 | kg | Engineering | Same logged number; absorbs float noise |
| `windowDays` | 84 | days | Engineering | Twelve weeks; the window also ends at the first break longer than `gapKnots[0][0]` (21 days), so pre-break sessions never mix with a return session (E1) |
| `sessionsUsed` | 3 | sessions | Engineering | The fewest that let a median ignore one bad session |
| `typoRatio` | 2.0 | ratio | Engineering | The downward test (a decimal slip such as 8 kg for 80), the within-session test of a lone session and the upward test on capacities and holds; real sessions rarely double or halve |
| `unitSlipRatio` | 1.6 | ratio | Engineering | The upward test on loads (E2): below `lbPerKg` (2.20462), so pounds typed into a kilogram field are set aside on any day up to about 27 % below the level the other sessions, brought forward by the gap curve, lead one to expect; the rules loader refuses a value at or above `lbPerKg` (`DESIGN.md` 4.8) |
| `typoReference` | 6 sessions within 365 days | sessions, days | Engineering | Enough sessions for a majority when the 84-day window holds only two |
| `rir.evidenceMinRpe` | 7 | RPE | Evidence-dependent: sourced in the rules file | RPE 6 means "4+" and only bounds the reserve |
| `gapKnots` | (21, 0), (56, 0.10), (182, 0.20), (365, 0.30) | days, fraction | Evidence-dependent: sourced in the rules file | Assumed shape: little loss for about 3 weeks, then a loss that grows with the length of the break. The first knot's days also end the window (E1) and the gap that costs no confidence and carries a nominal load (2.8, 2.13), and the third knot's days start the two-level confidence drop (2.8); at least three knots |
| `staleAfterDays` | 730 | days | Engineering | Older history counts as none |
| `patternActiveDays`, `patternFactor` | 21, 0.5 | days, factor | Evidence-dependent: sourced in the rules file | Assumed: training the same pattern keeps more strength than stopping altogether |
| `olderAdultAge`, `olderAdultFactor` | 65, 1.5 | years, factor | Evidence-dependent: sourced in the rules file | Assumed larger detraining over 65 (§10: extra care with older beginners); applied when the interview recorded the age, as years or as the range `65_plus` (`olderAdult`, 2.7) |
| `maxGapDiscount` | 0.40 | fraction | Evidence-dependent: sourced in the rules file | Bounds stacked factors |
| `returningAfterDays` | 42 | days | Evidence-dependent: sourced in the rules file | No workout of any kind for six weeks reads as returning |
| `calibrationMargin` | 0.05; 0.10 for beginner, returning or unknown | fraction | Evidence-dependent: sourced in the rules file (R-07-102) | §7 "slightly conservative, the first week is calibration"; §6 beginners and layoffs |
| `relatedMargin` | 0.15 | fraction | Evidence-dependent: sourced in the rules file | §7 "wider safety margin"; ratios between exercises are the largest error source |
| `reportedMargin` | 0.10 | fraction | Evidence-dependent: sourced in the rules file | Remembered lifts tend to be best days |
| `variantMargin` | 0 | fraction | Evidence-dependent: sourced in the rules file | Same movement on a system-load scale |
| `jumpCap` | 1.10 | ratio | Evidence-dependent: sourced in the rules file | Never start more than 10 % above the heaviest load recently lifted |
| `weekOneMinRir` | 1 | RIR | Evidence-dependent: sourced in the rules file | No failure target from an estimate (§6: failure is reserved for low-risk work) |
| `defaultTargetRir` | 2 | RIR | Engineering | When the prescription has no effort target |
| `fitAboveMarginReps` | 2 | reps | Engineering | Expected reps more than 2 above the range end mark the start as too light |
| `largeRoundingLoss` | 0.10 | fraction | Engineering | Flag only; rounding stays down |
| `holdFraction`, `holdStepSeconds`, `maxHoldSeconds` | 0.75, 5, 900 | –, s, s | Engineering | A hold starts at three quarters of the recent best |
| `provingFraction` | 0.9 | fraction | Engineering | A carry load counts when carried at least 90 % of the prescribed distance or time |
| Confidence drops | section 2.8, with its gap thresholds read from `gapKnots` | levels | Engineering | Facts a user can follow |
| `lbPerKg` | 2.20462 | lb per kg | Platform fact (H-LM-2, PLATFORM-FACTS 4.4; live check pending) | Hevy's web app factor; `lb × 0.45359237` displays identically (6.1) |
| Unit-vote tolerances | 0.005 kg to a 0.25-kg grid; 0.02 lb to a 0.5-lb grid; ≥ 2 votes and ≥ 80 % | kg, lb | Engineering | Absorb float noise and two-decimal storage |
| Default grids | 3.1 | display unit | Engineering | Replaced by the interview's answers (§7 question 9) |
| `bodyweightFraction` (database) | per entry | fraction | Evidence-dependent: sourced with the database | Required for every bodyweight load |
| `proxies[]` (database) | per pair: `{templateId, ratio, kind: variant or related}` | ratio | Evidence-dependent: sourced with the database | Same pattern, similar equipment; no chains; never between machines of different stations, so an assisted machine only with an entry of its own station; never a `nominal` entry (2.9) |

### 3.1 Default equipment grids (when the interview has no answer; stored in the plan profile)

| Load class | kg | lb | Direction |
| --- | --- | --- | --- |
| barbell (total including the bar) | min 20, step 2.5 | min 45, step 5 | down |
| EZ bar | min 10, step 2.5 | min 25, step 5 | down |
| plate-loaded, Smith, other | min 0, step 2.5 | min 0, step 5 | down |
| dumbbell (per dumbbell) | 2.5 to 50 by 2.5 | 5 to 120 by 5 | down |
| kettlebell | 4, 6, 8, 12, 16, 20, 24, 28, 32 | 10 to 50 by 5, 53, 62, 70 | down |
| machine or cable stack | min 5, step 5 | min 10, step 10 | down |
| added load (belt, vest, held weight) | min 0, step 1.25 when the entry's kit is plates; the dumbbell or kettlebell grid with 0 first when it is a held dumbbell or kettlebell; `[0]` with nothing to add (J3) | min 0, step 2.5, likewise | down |
| assistance (machine or band labels) | min 0, step 5 | min 0, step 10 | up |
| bodyweight only, band, suspension | no grid: no weight | no grid | — |

The defaults are deliberately coarse: rounding down to a coarse grid gives a value most gyms can make.

## 4. Data structures

Hevy objects keep Hevy's snake_case names; engine objects use camelCase. Inputs and outputs live in git-ignored
caches and plan files only (§10), never in a repository file.

### 4.1 Engine input

```json
{
  "asOf": "2026-11-21",
  "account": { "weightUnit": "kg" },
  "profile": {
    "experienceStated": "intermediate", "experienceApparent": "intermediate", "olderAdult": false,
    "bodyweightNowKg": 80, "dumbbellConvention": "per_dumbbell", "gymChanged": false,
    "equipment": {
      "barbell": { "unit": "kg", "bar": 20, "smallestPlate": 1.25 },
      "dumbbell": { "unit": "kg", "values": [2.5, 5, 7.5, 10, 12.5, 15, 17.5, 20, 22.5, 25, 27.5, 30] },
      "machine": { "unit": "kg", "min": 5, "step": 5 },
      "assistance": { "unit": "kg", "step": 5 }
    }
  },
  "bodyMeasurements": [ { "date": "2026-11-15", "weightKg": 81.0 } ],
  "orderKnown": true,
  "workouts": [ { "id": "w-001", "start_time": "2026-11-19T18:00:00+00:00", "exercises": [
    { "index": 0, "exercise_template_id": "79D0BB3A", "sets": [
      { "index": 0, "type": "normal", "weight_kg": 80, "reps": 8, "rpe": null, "duration_seconds": null, "distance_meters": null } ] } ] } ],
  "templates": { "79D0BB3A": { "type": "weight_reps", "equipment": "barbell", "is_custom": false } },
  "database": {
    "50DFDFAB": { "loadClass": "barbell", "implements": 1, "unilateral": false, "bodyweightFraction": null,
                  "movementPattern": "horizontal_press", "loadModel": "standard", "durationKind": null, "aliases": [],
                  "addedLoadKit": null, "repClass": "compound", "repsCap": null,
                  "proxies": [ { "templateId": "79D0BB3A", "ratio": 0.80, "kind": "related" } ] }
  },
  "knownLifts": [ { "templateId": "D57C2EC7", "weightKg": 100, "reps": 10, "rpe": null, "date": "2026-10-22" } ],
  "overrides": { "excludeWorkoutIds": [], "excludeSets": [], "keepSets": [] },
  "prescriptions": [ { "key": "A1", "templateId": "79D0BB3A", "sets": 3, "repRange": { "start": 8, "end": 12 },
                       "rir": { "min": 1, "max": 2 }, "durationSeconds": null, "distanceMeters": null } ]
}
```

The ratio above is a synthetic test value, not a sourced one. `addedLoadKit` is `"plates"`, `"dumbbells"`,
`"kettlebells"` or `"bodyweight"` on a `bodyweight_weighted` entry (what this user can add to it, `DESIGN.md` 4.16,
computed by `buildStrengthInput` from the profile's closed inventory) and null on every other entry; J3 grids the
added load by it, and the input holds no item list of its own. `repClass` is the entry's rep class (`DESIGN.md` 6a:
`compound`, `isolation` or `smallIsolation`; null without the taxonomy) and `repsCap` its own cap (null when it states
none); both bound `reach` (K2a), and absent they read as null. `excludeSets` and `keepSets` hold
`{workoutId, exerciseIndex, setIndex}`. `dumbbellConvention` is `per_dumbbell`, `pair_total` or `unknown`.
`experienceStated` is one of §7's four answers or null; `experienceApparent` comes from the history-profile module.
`olderAdult` is `isOlderAdult(profile.population)` (`DESIGN.md` 4.6): true for `ageYears` of 65 or more, or for
`ageRange` `65_plus` when the years were not asked.
With the `exercise_history` fallback, `workouts` is built from its entries (one exercise per workout, set index from
array position) and `orderKnown` is false.

### 4.2 Engine output (one result per prescription; values from example E1)

```json
{
  "key": "A1", "templateId": "79D0BB3A", "status": "ok",
  "strength": {
    "kind": "load", "source": "own_history", "e1rmKg": 100.75, "e1rmAtLastSessionKg": 100.75,
    "display": { "unit": "kg", "e1rm": 100.75 },
    "basisSet": { "workoutId": "w-002", "date": "2026-11-15", "weightKg": 77.5, "reps": 8, "rpe": null,
                  "rir": 1, "rirSource": "reps_held" },
    "sessionScores": [101.3333, 100.75, 98.1667], "sessionsUsed": 3, "lastTrained": "2026-11-19", "gapDays": 2,
    "gapDiscount": 0, "heaviestRecentKg": 80, "setAside": [], "flags": []
  },
  "start": {
    "weightKg": 70, "display": { "value": 70, "unit": "kg", "field": "load", "routineValue": 70 },
    "target": { "anchorReps": 8, "rir": 2 }, "rawDisplay": 75.5625, "targetDisplay": 71.7844, "lossPct": 2.49,
    "margins": [ { "kind": "calibration", "pct": 5 } ], "expectedReps": 11, "fit": "in_range",
    "nextUp": { "value": 72.5, "expectedReps": 9 }, "experienceUsed": "intermediate", "experienceNote": null,
    "confidence": "high", "confidenceReasons": [], "flags": [], "noteInstruction": null, "hint": null, "reach": null
  }
}
```

- `status`: `ok`, `no_history`, `needs_input` (with `needs`: `bodyweight` or `dumbbell_convention`, and a `fallback`
  of `find_working_weight` for when the question goes unanswered), `no_load_model`, `not_applicable`,
  `excluded_type`, `unsupported`.
- `strength.kind`: `load` (`e1rmKg`), `capacity` (`repCapacity`), `hold` (`holdSeconds`), `carry` (`carryKg`),
  `nominal` (`value`). `strength.source`: `own_history`, `variant` (`from`), `related` (`from`, `ratio`), `reported`.
- `display.field`: `load`, `per_dumbbell`, `added` or `assistance`. Flags: `future_session`, `possible_typo`,
  `no_usable_weights`, `stale_history`, `all_sets_set_aside`, `jump_cap`, `bodyweight_exceeds_target`,
  `assistance_not_needed`, `assistance_exceeds_equipment`, `rounded_up_to_minimum`, `below_equipment_minimum`,
  `above_equipment_maximum`, `large_rounding_loss`, `unit_differs_from_account`, `unit_differs_from_history`,
  `logged_below_bar`. `confidenceReasons` adds `above_equipment_maximum` when that flag lowered the confidence (G).
- `reach`: null, or on a start held at the heaviest load whose `fit` is `above_range`, `{repsCap, repRange}` with
  `repRange` `[lo, hi]` or null (K2a). Every start block carries it.
- Into the Hevy routine set: `weight_kg` = `start.weightKg` (null when empty; H-APP-7 shows "-"), with the
  prescription's `rep_range` and `reps: null`; holds write `duration_seconds`, carries `weight_kg` and
  `distance_meters`. Nothing else comes from this module.
- Basis text for the preview (the skill may restate it in the user's language): "Bench Press (Barbell): 70 kg for
  8–12, stop 2 short. From your last 3 sessions (middle session's best set 77.5 kg × 8; the next set matched 8 reps,
  so at least 1 left), last trained 2 days ago, −5 % first-week margin, rounded down to 2.5 kg. Expect about 11 reps.
  Confidence: high."

## 5. Edge cases

| Case | Handling |
| --- | --- |
| No workouts at all (new user) | Every prescription is `no_history`: empty weight, `find_working_weight`. The skill may ask for a few known lifts (§7) and run again |
| No RPE anywhere (Hevy's RPE column is opt-in, H-APP-6) | Step C rules 4 and 5; confidence drops one level unless falling reps, failure sets or drop sets show effort; the hand-over suggests turning RPE tracking on (§7) |
| Warm-ups typed `warmup` | Excluded |
| Warm-ups logged as `normal` | They score lower and never win a session; the cross-session typo guard leaves a lone top set after them alone (E9b) |
| Failure sets | 0 RIR and effort evidence; failure wins over a logged RPE |
| Drop sets | Excluded; the set before gets 0 RIR when order is known; entries made only of drop sets read as normal sets |
| Rest-pause or myo-reps logged as normal sets | Falling reps at one load → 0 RIR (conservative) |
| Pyramids, top set with back-offs | The best set per session; no pattern classification |
| RPE on some sets only; RPE 6; values outside 6 to 10 | Per set; RPE 6 is 4 RIR and not evidence; outside values count as not logged |
| Sets ticked without typing (H-APP-7, PLATFORM-FACTS 4.4) | Read as performed (undetectable); flat reps earn at most 1 RIR; the week-one instruction and recalculation absorb errors |
| No weight on `weight_reps` sets | Unusable; if none remain, `no_history` with `no_usable_weights` |
| Null weight on weighted or assisted sets | Weighted: body weight only. Assisted: unusable |
| Reps 0 or null; above 30; above 12 | Dropped; excluded from load maths but still "trained"; kept, with sets of 12 or fewer preferred and a confidence drop when the basis set has more |
| A typo in one set or one whole session | Cross-session guard and the lower median (E9), in both directions: a downward slip (8 kg for 80) sets the session aside when other sessions in the 365-day reference outvote it |
| Pounds typed into a kilogram field (2.20462 times too heavy), also on the only session since a break | The upward test at `unitSlipRatio` (1.6) against the other sessions brought forward by the gap curve sets those sets aside and the preview asks (E22); without other sessions only the within-session test and week one's calibration apply |
| The same slip in the added load of a weighted dip, pull-up, push-up, back extension or crunch, which the body-weight share hides from the score | The added-load test (E2): the typed added load against the other sessions' heaviest added loads at 1.6 times, when the score also rises past the jump cap (E23) |
| A held-weight exercise whose added load the lifter can only hold: dumbbells and no plates, or a weighted pull-up or dip without a dip belt | The added load rounds on the dumbbell grid with 0 first (J3: the entry's kit), so every start and step is a dumbbell the lifter owns and can hold on that exercise; a dip belt with nothing to hang gives `[0]` |
| Only two sessions, one more than 1.6 times the other (loads; 2 times for capacities and holds) | Neither is set aside: the lower one makes the estimate, confidence `low`, both are listed under `possible_typo`, and the preview asks which is real |
| High-rep sessions next to normal ones | Left out of the median while a session with a best set of 12 or fewer reps exists (E3; R-07-096) |
| A typo in the only session | Within-session guard and a confidence drop (E9c); the preview shows the set aside, and `keepSets` restores it if it was real |
| Fast genuine progress | The lower median trails about one session (safe); a real doubling between sessions is not expected inside 12 weeks |
| Deload, bad day | The median ignores one; two in a row lower the estimate (safe) |
| Two workouts on one UTC day | Separate sessions, ordered by `start_time`, then id |
| Same exercise twice in one workout; supersets | One session; RIR comparisons stay within each entry |
| Workout dated after `asOf` | Ignored, `future_session` |
| `exercise_history` fallback | Order unknown: no `reps_held`, `reps_fell` or `before_dropset` (E1b) |
| History older than 730 days | No own estimate (`stale_history`); variant, related, reported or `find_working_weight` |
| Long layoff, then one return session | The window starts at the newest session and ends at the break, so pre-break sessions do not count; confidence drops for one session |
| A break of 3 to 12 weeks, then one return session (persona 5) | The window ends at the break (more than 21 days between sessions), so the estimate is the return session's level, not the pre-break median, with confidence down a level (E21) |
| Long gap, pattern trained recently | Discount halved |
| Body weight unknown | `needs_input` with `bodyweight`; unanswered: `find_working_weight` (E5c) |
| Body weight changed over the window | `BW(day)` per session, `BWnow` for the prescription (E5) |
| Weighted target at or below body weight | Added load 0, `bodyweight_exceeds_target`; the expected reps at body weight show whether the skill should swap (E5b) |
| Assistance not needed; more than the machine offers | 0 with `assistance_not_needed`; empty with `assistance_exceeds_equipment` |
| Target below the empty bar or lightest dumbbell | The minimum if it is at most the pre-margin load, else empty with `below_equipment_minimum` (E11) |
| Target above the heaviest dumbbell, kettlebell or stack load the user has (logged 80 lb rows, dumbbells up to 50 lb) | At least one last step past it: the heaviest load, `above_equipment_maximum`, confidence `low`, `calibrate`, no `large_rounding_loss`, `nextUp` null; `fit` `above_range` with `expectedReps` shows the effort target cannot be met there, and `reach` names the highest rep range within the entry's cap that meets it at that load, or none, for the generator and the skill to act on (J4, K2, K2a) |
| Coarse steps (light dumbbells, 5-kg stacks) | Round down; `lossPct`, `large_rounding_loss`, `nextUp` with its expected reps; `calibrate` when the fit is off (E17) |
| Pounds user, or one exercise logged in pounds | Unit vote; rounding in that unit; stored as `lb / 2.20462` (E3) |
| Equipment unit differs from history or account | The equipment's unit wins (the load must be makeable); flags for the skill to confirm |
| Barbell loads logged below the bar weight | Flag `logged_below_bar`: the skill asks whether the user logs plates only; if so, that exercise's grid minimum becomes 0 (an equipment override) |
| Dumbbell per implement or pair total unknown | Vote; else `needs_input` (E15) |
| Unilateral work | Reps per side, load per implement (E19); related ratios are per side |
| History from a different gym | `gymChanged` with machine, plate-loaded or Smith classes: `find_working_weight` with a hint |
| Custom exercises | Type from the synced catalog; estimable; never a proxy source (no shared database id, H-EX-5) |
| Archived built-ins or drifted titles in history | Counted through the database entry's `aliases` (PLATFORM-FACTS 4.3) |
| Unknown template type | `unsupported`; no exception |
| Stated experience disagrees with history | The more conservative for loading, with `experienceNote` (E4, E17) |
| Failure prescriptions (RIR 0) | Week one uses RIR 1 |
| Invalid prescription (start > end, start < 1) | Engine error; the validator rejects it first |
| User wants a heavier start | Outside the engine: the skill may record a user override after one warning; the validator still checks the grid |
| `asOf` missing | The engine refuses to run (no hidden clock) |

## 6. Worked examples (these become unit tests)

Shared setup unless stated: `asOf` 2026-11-21; kg account; stated and apparent experience `intermediate` (margin 5 %);
per-dumbbell logging; the latest workout of any kind on 2026-11-19; default grids (barbell 20 kg + 2.5 kg, stack 5 kg
steps, added load 1.25 kg, assistance 5 kg up, dumbbells 2.5 to 50 kg by 2.5). Sets are `weight × reps` in logged
order, typed `normal` unless marked, with RPE as `@8`. Ratios and body-weight fractions are synthetic test values.
Scores are shown to 4 decimals; outputs are exact. "Expected" is `expectedReps` at the target RIR.

**E1. Barbell bench, no RPE, warm-ups logged as normal, an old session outside the window.** Bench Press (Barbell)
79D0BB3A; prescription 3 × 8–12 at RIR 1–2.
- Input: 11-19: 40×10, 60×5, 80×8, 80×7, 80×6. 11-15: 77.5×8, 77.5×8, 77.5×7. 11-12: 77.5×8, 77.5×7, 77.5×6.
  07-01: 90×8, 90×8, 90×8.
- Steps: 07-01 is 141 days before the newest session, so outside the window. 11-19: 80×8 has later sets at 80 with
  fewer reps → `reps_fell`, 0 RIR → 101.3333 (40×10 scores 53.3333 and 60×5 70.0; they never win). 11-15: 77.5×8 has a
  later 77.5×8 → `reps_held`, 1 RIR → 100.75. 11-12: `reps_fell` → 98.1667. Lower median **100.75**; 2 days since last
  trained, no discount; effort evidence present; confidence high.
- Target: start 8 + RIR 2 → `raw` = 100.75 × 30 / 40 = 75.5625; × 0.95 = 71.7844; cap 1.10 × 80 = 88 not binding;
  rounded down → **70 kg**. `lossPct` 2.49; expected **11**, in range; `nextUp` 72.5 kg with 9. Note instruction null.

**E1b. E1 read from `exercise_history` (order unknown).** Every set is `assumed` (0 RIR): sessions 101.3333, 98.1667,
98.1667 → 98.1667; no effort evidence → **medium**. `raw` 73.625; × 0.95 = 69.9437 → **67.5 kg**; expected 11;
`calibrate`.

**E2. Squat with RPE, strength range, advanced.** Squat (Barbell) D04AC939; experience `advanced`; 4 × 3–5 at RIR 2–3.
- Input: 11-18: 120×5 @8, 120×5 @8.5, 120×5 @9. 11-14: 117.5×5 @8, 117.5×5 @8, 117.5×5 @9. 11-11: 115×5 @7.5,
  115×5 @8, 115×5 @8.5.
- Steps: RPE 8 → 2 and 7.5 → 2: 120 × (1 + 7/30) = 148.0; 144.9167; 141.8333 → **144.9167**; high.
- Target: start 3 + RIR 3 = 6 → `raw` 120.7639; × 0.95 = 114.7257 → **112.5 kg**; expected **5**, in range; `nextUp`
  115 with 4.

**E3. Pounds user, dumbbell bench per dumbbell, 5-lb steps.** Bench Press (Dumbbell) 3601968B, `implements` 2; account
`lbs`; 3 × 8–12 at RIR 1–2. Logged pounds are stored as `lb / 2.20462` (60 lb = 27.2155 kg).
- Input (lb): 11-17: 60×10, 60×9, 60×8. 11-13: 60×9, 60×9, 60×8. 11-10: 55×10, 55×10, 55×9.
- Steps: every weight is lb-round and not kg-round → unit **lb**. Scores 36.2874 kg (80.00 lb; `reps_fell`), 36.2874
  (`reps_held`), 34.0951 (75.17 lb) → 36.2874 (the tie goes to the newer 11-17); high.
- Target: `raw` = 27.2155 kg = 60.00 lb; × 0.95 = 57.00 lb; rounded down on 5-lb dumbbells → **55 lb per dumbbell**,
  `weight_kg` 24.947610018960187, which Hevy shows as 55.00 (`55 × 0.45359237` = 24.94758035 also shows 55.00).
  Expected **11**; `nextUp` 60 lb with 8.

**E4. 100-day layoff; stated beginner, history says intermediate.** Squat (Barbell) D04AC939; stated `beginner`,
apparent `intermediate`, no workout of any kind since 08-13 (also `returning`); 3 × 5–8 at RIR 2–3.
- Input: 08-13: 100×5, 100×5, 100×4. 08-10: 97.5×5 ×3. 08-06: 95×5 ×3.
- Steps: 120.0 (`reps_held`), 117.0, 114.0 → 117.0. Gap 100 days: d = 0.10 + 0.10 × 44 / 126 = 0.134921 → e1RM now
  **101.2143**. Confidence medium (gap over 21 days). `experienceForLoading` = `beginner` (margin 10 %), with
  `experienceNote` naming both answers.
- Target: start 5 + RIR 3 = 8 → `raw` 79.9060; × 0.90 = 71.9154 → **70 kg** (the old working weight was 100 × 5);
  expected **10**, in range (≤ 8 + 2); `calibrate`.

**E5. Weighted pull-up, body weight from measurements.** Pull Up (Weighted) 729237D1, `f` 1.0; measurements 80.0 on
2026-09-30 and 81.0 on 2026-11-15; body weight confirmed at 81.0.
- Input (added kg): 11-05: +10×6, +10×6, +10×5. 11-12: +12.5×6, +12.5×5, +12.5×5.
- Steps: `BW(day)` is 80.0 for both sessions, so S = 90 and 92.5. 90 × (1 + 7/30) = 111.0 (`reps_held`); 92.5 ×
  (1 + 6/30) = 111.0 (`reps_fell`). Lower of two **111.0**; 9 days; high.
- (a) 4 × 4–6 at RIR 1–2: `raw` = 111 × 30 / 36 = 92.5; × 0.95 = 87.875; added = 87.875 − 81.0 = 6.875 → **+6.25 kg**;
  expected **6** (system load 87.25); `lossPct` 0.71 on the system scale.
- (b) 3 × 8–12 at RIR 1–2: `raw` 83.25; × 0.95 = 79.0875 < 81.0 → added **0** with `bodyweight_exceeds_target`;
  expected at body weight **9**, in range, so plain body-weight sets fit (the skill may prescribe Pull Up 1B2B1E7C).
- (c) No measurements and no confirmed body weight: `needs_input` with `bodyweight`; fallback `find_working_weight`
  {reps 5, RIR 2}.

**E6. Assisted pull-up: assistance rounds up.** Pull Up (Assisted) 2C37EC5E, `f` 1.0; body weight 70 kg (interview);
3 × 6–10 at RIR 1–2.
- Input (assistance kg): 11-10: 25×8, 25×7, 25×7. 11-17: 20×8, 20×7, 20×6.
- Steps: S = 45 and 50; scores 57.0 and 63.3333 (`reps_fell`); lower of two **57.0**; high.
- Target: `raw` = 57 × 30 / 38 = 45.0; × 0.95 = 42.75; assistance = 70 − 42.75 = 27.25 → rounded **up to 30 kg**;
  expected **10**. The lifter used 20 kg last week: the lower-of-two rule trails fast progress by a session (safe).

**E7. Related lift.** Incline Bench Press (Barbell) 50DFDFAB, no history; proxy Bench Press (Barbell) 79D0BB3A,
`kind: related`, ratio 0.80; the bench history of E1 (e1RM 100.75, high); 3 × 8–10 at RIR 1–2.
- Steps: e1RM 100.75 × 0.80 = 80.6; `raw` 60.45; × 0.95 × 0.85 = 48.8134; cap 1.10 × 80 × 0.80 = 70.4 not binding →
  **47.5 kg**; confidence **low**; expected **18** → `above_range`; `calibrate` (one step: 2.5 kg).

**E8. No history at all.** Hip Thrust (Barbell) D57C2EC7; no sets, no proxy, no known lift; 3 × 8–12 at RIR 1–2 →
`no_history`, `weightKg` null, `noteInstruction` {`find_working_weight`, reps 10, RIR 2}.

**E9. Typos in two of three sessions.** Deadlift (Barbell) C6272009; 3 × 3–5 at RIR 2–3.
- Input: 10-31: 140×5 ×3. 11-07: 245×5, 145×5, 145×5 (an extra-digit slip). 11-14: 145×5, 545×5, 145×4.
- Raw bests: 168.0 (140×5 `reps_held`), 285.8333 (245×5), 635.8333 (545×5); the sessions are a week apart, so the gap
  curve changes none of them. Guard (upward limit `unitSlipRatio` 1.6): for 11-14 the other sessions' lower median is
  168.0, limit 268.8, so 545×5 is set aside and the best is 145×5 (`reps_fell`) = 169.1667; for 11-07 the lower median
  of 635.8333 and 168.0 is also 168.0, so the 245×5 slip is set aside too and the best is 145×5 (`reps_held`) = 174.0;
  10-31's 168.0 stays under its limit (1.6 × 285.8333 = 457.3333) and above the downward one (285.8333 ÷ 2). Lower
  median of 169.1667, 174.0, 168.0 → **169.1667**; `possible_typo` lists the 545 and 245 sets; confidence **medium**;
  `heaviestRecent` 145 (the cap 159.5 does not bind). The earlier 2 × limit (336.0) let the 245 slip through and gave
  the same estimate only because the median outvoted it.
- Target: start 3 + RIR 3 = 6 → `raw` 140.9722; × 0.95 = 133.9236 → **132.5 kg**; expected **5**; `calibrate`.

**E9b. A lone top set after light warm-ups logged as normal, every session.** Squat (Barbell); 3 × 5–8 at RIR 2–3.
- Input: 11-18 and 11-14: 20×10, 20×10, 40×5, 60×3, 100×5. 11-11: the same with 97.5×5 on top.
- Steps: the top sets score 116.6667, 116.6667, 113.75 and are consistent across sessions, so nothing is set aside;
  lower median **116.6667**; no effort evidence → medium. `raw` 92.1053; × 0.95 = 87.5 → **87.5 kg**; expected **7**.
  A within-session guard would have discarded every 100×5 set (the e1RM and performance-matching drafts' guards do).

**E9c. A typo in the only session.** Overhead Press (Barbell) 7B8D84E8; 3 × 6–10 at RIR 1–2.
- Input: 11-16: 50×6, 50×6, 500×6.
- Steps: 600.0 > 2 × 61.6667, so the 500 set is set aside; best 50×6 (`reps_held`) = **61.6667**; confidence **low**
  (one session, a set aside, no effort evidence). `raw` 48.6842; × 0.95 = 46.25 → **45 kg**; expected **9**; `calibrate`.

**E10. Jump cap: 20-rep history, strength prescription.** Squat (Barbell); 4 × 3–5 at RIR 2–3.
- Input: 11-18: 60×20, 60×20. 11-14: 60×20, 60×18. 11-11: 57.5×20, 57.5×20.
- Steps: 102.0 (`reps_held`), 100.0 (`reps_fell`), 97.75 → **100.0**; the basis set has 20 reps → medium.
- Target: `raw` = 100 × 30 / 36 = 83.3333; × 0.95 = 79.1667; cap 1.10 × 60 = **66.0** binds (`jump_cap`) →
  **65 kg**; expected **13** → `above_range`; `calibrate` (add 2.5 kg while set 1 passes 5 reps with 3 or more left).

**E11. Below the empty bar.** Overhead Press (Barbell); stated and apparent `beginner` (margin 10 %).
- Input: 11-18: 20×12, 20×11. 11-15: 20×12, 20×10. 11-12: 20×11, 20×10.
- Steps: 28.0 (`reps_fell`), 28.0, 27.3333 → **28.0**; high.
- (a) 3 × 8–12 at RIR 1–2: `raw` = 28 × 30 / 40 = 21.0; × 0.90 = 18.9, below the 20 kg bar; 20 ≤ `raw` 21.0 →
  **20 kg**, `rounded_up_to_minimum`; expected **10**; `calibrate`.
- (b) 3 × 12–15 at RIR 1–2: `raw` 19.0909 < 20 → **empty**, `below_equipment_minimum`, `find_working_weight` {reps 13,
  RIR 2}; the skill may offer dumbbells.

**E12. Push-ups (`reps_only`).** Push Up 392887AA; 3 × 8–12 at RIR 1–2.
- Input (reps): 11-19: 20, 18, 15. 11-16: 22, 18, 16. 11-12: 19, 19, 17.
- Steps: capacities 20 (`reps_fell`), 22, 20 (19 + 1, `reps_held`) → **20** (the tie goes to the newer 11-19); high.
  Week one: `cW1` = (30 + 20) × 0.95 − 30 = 17.5; expected **15** → `above_range`; weight empty. The skill picks a
  harder variant or Push Up (Weighted) 19372ABC.

**E13. Plank (hold).** Plank C6C9B8A0 (`durationKind: hold`), prescribed 60 s.
- Input: best holds 60 s (11-19), 75 s (11-16), 70 s (11-12) → **70 s**; no effort evidence → medium.
- Output: `duration_seconds` = floor to 5 s of min(60, 0.75 × 70 = 52.5) = **50**.

**E14. Farmers walk (carry).** Farmers Walk 50C613D0 (`short_distance_weight`), `implements` 2, per hand; 3 × 40 m.
- Input: 11-16: 30×40 m, 30×40 m, 32.5×30 m. 11-09: 30×40 m, 30×40 m. 11-02: 27.5×40 m, 27.5×40 m.
- Steps: proving sets need at least 36 m, so 32.5×30 m does not count; session values 30, 30, 27.5 → **30**; 5 days;
  × 0.95 = 28.5 → **27.5 kg per hand**; confidence medium (no effort data) → `calibrate`.

**E15. Pair-total dumbbell logging.** Incline Bench Press (Dumbbell) 07B38369, `implements` 2; `pair_total`;
3 × 8–12 at RIR 1–2.
- Input (logged totals): 11-18: 50×10, 50×9, 50×8. 11-14: 50×10, 50×10, 50×9. 11-11: 45×10 ×3.
- Steps: per dumbbell 25, 25, 22.5; scores 33.3333 (`reps_fell`), 34.1667, 30.75 → **33.3333**; high. `raw` 25.0;
  × 0.95 = 23.75 → **22.5 kg per dumbbell**, routine value **45** (`weight_kg` 45, the user's convention); expected **12**.
- With `unknown` convention: 50 and 45 are on the dumbbell list and so are 25 and 22.5, so every value abstains →
  `needs_input` with `dumbbell_convention`; fallback `find_working_weight` {reps 10, RIR 2}.

**E16. Warm-up, failure and drop sets.** Lat Pulldown (Cable) 6A6C31A5; stack 5 kg steps; 3 × 10–15 at RIR 1–2.
- Input: 11-19: warmup 30×12, 55×12, 55×11, 55×10, dropset 40×8. 11-15: 55×12, 55×10, failure 55×9. 11-12: 50×12,
  50×12, 50×11.
- Steps: the warm-up and the drop set are out; 55×10 on 11-19 precedes the drop set (`before_dropset`, 0 RIR);
  55×12 → `reps_fell` → 77.0 on both 11-19 and 11-15; 11-12: 50×12 `reps_held` → 71.6667. Lower median **77.0**; high.
- Target: start 10 + RIR 2 → `raw` 55.0; × 0.95 = 52.25 → **50 kg**; expected **14**; `nextUp` 55 with 10.

**E17. Stated advanced, history says beginner.** E16's history with stated `advanced`, apparent `beginner`: margin
10 % → 49.5 → **45 kg** (5.0 kg below E16); expected **19** → `above_range` because the 5-kg stack step is coarse here;
`calibrate`; `experienceUsed` `beginner` with `experienceNote`.

**E18. Self-reported lift.** Hip Thrust (Barbell) D57C2EC7, no history; the user reports 100 kg × 10 on 2026-10-22,
no RPE; 3 × 8–12 at RIR 1–2.
- Steps: 100 × (1 + 10/30) = 133.3333; 30 days → d = 0.10 × 9 / 35 = 0.025714 → 129.9048. `raw` 97.4286; × 0.95 × 0.90 =
  83.3014 → **82.5 kg**; confidence **low**; expected **15** → `above_range`; `calibrate`.

**E19. Unilateral, one implement.** Dumbbell Row F1E57334, `implements` 1, `unilateral` (reps per side);
3 × 8–12 at RIR 1–2.
- Input: 11-18: 32.5×10, 32.5×10, 32.5×9. 11-14: 32.5×10, 32.5×9, 32.5×8. 11-11: 30×10 ×3.
- Steps: 44.4167 (`reps_held`), 43.3333 (`reps_fell`), 41.0 → **43.3333**; `raw` 32.5; × 0.95 = 30.875 → **30 kg**
  dumbbell; expected **11** per side.

**E20. Variant: plain pull-ups to the weighted version.** Pull Up (Weighted) 729237D1, no history; proxy Pull Up
1B2B1E7C (`reps_only`), `kind: variant`, ratio 1.0; `f` 1.0 for both; body weight 80 kg; 3 × 6–8 at RIR 1–2; the
added-load grid min 0, step 1.25 (a confirmed dip belt and plates, kit `plates`, J3; the shared setup's added-load
grid).
- Input (reps at body weight): 11-18: 12, 11, 10. 11-14: 12, 11, 11. 11-11: 11, 11, 10.
- Steps: S = 80; 112.0 (12 + 0, `reps_fell`), 112.0 (12 + 0, `reps_fell`; the second set's 11 + 1 `reps_held` ties
  it), 112.0 (11 + 1, `reps_held`) → **112.0**, high, so the variant source is usable; `e1rmNow` 112.0, margin 0,
  confidence **medium** (variant cap); `heaviestRecent` 80.
- Target: `raw` = 112 × 30 / 38 = 88.4211; × 0.95 = **84.0**; the jump cap (1.10 × 80 = 88.0) does not bind; added
  84.0 − 80 = 4.0 → **+3.75 kg**; expected **8** (30 × (112 / 83.75 − 1) − 2 = 8.12), in range; `calibrate` (step
  1.25 kg). With the kit `dumbbells` (no dip belt: a dumbbell held between the feet) the same 4.0 rounds down on the
  dumbbell list with 0 first to **+2.5 kg**, expected 8 (8.73), `calibrate` with a 2.5 kg step.
- The assisted machine with the same history: Pull Up (Assisted) 2C37EC5E has no proxy to Pull Up or Pull Up
  (Weighted), because a counterweight's number is not the kilograms of support it gives (2.9, `DESIGN.md` 8.1 change
  127), so with no history of its own it is `no_history`: prescribed 3 × 8–12 at RIR 1–2, weight empty,
  `find_working_weight` {reps 10, RIR 2}, and
  week one finds its assistance (E6 covers assistance rounding up).

**E21. One return session after a six-week break (persona 5's case).** Squat (Barbell) D04AC939; 3 × 6–10 at RIR 1–2.
- Input: 10-01: 100×5 ×3. 10-04: 100×5 ×3. 11-19: 90×5, 90×5, 90×4.
- Steps: raw bests 120.0, 120.0 (100×5 `reps_held`) and 108.0 (90×5 `reps_held`; 90×5 then 90×4 is `reps_fell`, so the
  session has effort evidence). 46 days separate 10-04 and 11-19, more than `gapKnots[0][0]`, so `W` is 11-19 alone
  (E1) → **108.0**; 2 days since last trained, no discount; confidence **medium** (one session). Guard: 10-04 and 10-01
  brought to 11-19 are 120 × (1 − 0.0714) = 111.4286 and 120 × (1 − 0.08) = 110.4; their lower median 110.4 gives the
  limits 176.64 up and 55.2 down; nothing is set aside.
- Target: start 6 + RIR 2 → `raw` = 108 × 30 / 38 = 85.2632; × 0.95 = 81.0 → **80 kg**; expected **8**, in range;
  `calibrate`. The earlier window (all three sessions within 84 days) took their lower median, 120.0, and gave 90 kg
  for 6 or more reps at 2 RIR: the very load the lifter had just managed for 5, 5 and 4.

**E22. Pounds logged as kilograms on the return session.** Bench Press (Barbell) 79D0BB3A; 3 × 8–12 at RIR 1–2; the
latest workout of any kind on 11-18.
- Input: 07-01, 07-04, 07-08: 80×8, 80×8, 80×7 each. 11-18, at a gym with pound plates: the lifter presses 55 kg
  (121 lb) and logs 121×8, 121×8, 121×7 in the kilogram field.
- Steps: raw bests 104.0 (80×8 `reps_held`) for each July session and 157.3 (121×8 `reps_held`) for 11-18, which alone
  makes up `W` (07-08 is 133 days earlier). The July sessions brought to 11-18 (133, 137 and 140 days: g =
  0.1611, 0.1643 and 0.1667) are 87.2444, 86.9143 and 86.6667; their lower median 86.9143 gives the upward limit
  139.0629 (1.6 ×), above which every set of 11-18 lies (157.3, 153.2667, 149.2333), so all three are set aside
  (`possible_typo`), the session drops out of `W`, and the result is `no_history` with `all_sets_set_aside`: weight
  empty, `find_working_weight` {reps 10, RIR 2}, and the preview asks whether the sets were real (`keepSets`) or wrong
  (`excludeSets`).
- The earlier guard (2 × 104 = 208, no gap curve) kept them: estimate 157.3, start **110 kg**, about twice the
  53.6 kg the lifter can do for 8 reps at 2 RIR (e1RM 71.5); an undiscounted 1.6 × 104 = 166.4 would have kept them
  too. Logged correctly (55×8, 55×8, 55×7: 71.5) nothing is set aside: **71.5**, medium, `raw` 53.625 × 0.95 =
  50.9375 → **50 kg**, expected **10**.

**E23. Pounds logged as kilograms in the added load of a weighted dip.** Chest Dip (Weighted) (`bodyweight_weighted`,
`f` 0.955), body weight 80 kg throughout (`f × BW` 76.4); 3 × 6–10 at RIR 1–2; the dates of E22.
- Input: 07-01, 07-04, 07-08: +20×8, +20×8, +20×7 each. 11-18: the lifter hangs 20 kg (44 lb) and logs +44×8, +44×8,
  +44×7 in the kilogram field.
- Score test alone: raw bests 125.32 (96.4 × 39 / 30, `reps_held`) for each July session and 156.52 for 11-18, which
  alone makes up `W`; the July sessions brought to 11-18 (140, 137 and 133 days: g = 0.1667, 0.1643 and 0.1611) are
  104.4333, 104.7317 and 105.1296; their lower median 104.7317 gives the upward limit 167.5707, above every set of
  11-18 (156.52, 152.5067, 148.4933), so all three are kept. The estimate would be 156.52: `raw` 123.5684 × 0.95 =
  117.39, added 40.99 → **+40 kg**, which at the real e1RM (125.32) leaves about 2 reps to failure against a
  prescribed 6 or more at 2 left.
- Added-load test: the July sessions' heaviest added loads, 20 kg each, brought to 11-18 are 16.6667, 16.7143 and
  16.7778; their lower median 16.7143 gives the limit 26.7429, and the jump test's line is 1.1 × 104.7317 = 115.2049.
  Every set of 11-18 has +44 > 26.7429 and a score above 115.2049, so all three are set aside (`possible_typo`), the
  session drops out of `W`, and the result is `no_history` with `all_sets_set_aside`: weight empty,
  `find_working_weight` {reps 8, RIR 2}, and the preview asks whether the sets were real (`keepSets`) or wrong
  (`excludeSets`).
- Logged correctly (+20×8, +20×8, +20×7), +20 is under 26.7429, so nothing is set aside: **125.32**, medium (one
  session since the break), `raw` 98.9368 × 0.95 = 93.99, added 17.59 → **+17.5 kg** on the 1.25 kg grid, expected
  **8**, `calibrate`. A lifter progressing in small steps at the same reps (+2.5, +3.75, +5, +6.25, +7.5, now +8.75, no
  break) has an added load above 1.6 × the others' median of 5 but a score (85.15 × 1.3 = 110.695) under 1.1 × theirs
  (1.1 × 105.82 = 116.402), so nothing is set aside either.

### 6.1 Rounding in kilograms and pounds (§11)

"Hevy shows" is `round2(weight_kg × 2.20462)` for pounds.

| Grid | Unit | Value | Rounded | Stored `weight_kg` | Hevy shows |
| --- | --- | --- | --- | --- | --- |
| barbell 20 + 2.5 | kg | 71.7844 | 70 | 70 | 70 |
| barbell 45 + 5 | lb | 187.3 | 185 | 83.91468824559335 | 185.00 |
| barbell 45 + 2.5 (1.25-lb plates) | lb | 189.1 | 187.5 | 85.04867051918245 | 187.50 |
| dumbbells 2.5 to 50 by 2.5 | kg | 23.75 | 22.5 | 22.5 | 22.5 |
| dumbbells 5 to 120 by 5 | lb | 57.0 | 55 | 24.947610018960187 | 55.00 |
| stack 10 + 10 | lb | 117.2 | 110 | 49.895220037920375 | 110.00 |
| kettlebells 4 to 32 | kg | 15.9 | 12 | 12 | 12 |
| added load step 2.5 | lb | 17.4 | 15 | 6.8038936415345965 | 15.00 |
| plate-loaded 0 + 2.5 | kg | 143.9 | 142.5 | 142.5 | 142.5 |
| assistance step 5, up | kg | 27.25 | 30 | 30 | 30 |
| assistance step 10, up | lb | 61.3 | 70 | 31.75150366049478 | 70.00 |
| barbell 20 + 2.5 | kg | 18.9 | none | null (`below_equipment_minimum` unless 20 ≤ `raw`) | — |

Both pound factors were checked on 6,001 values from 0 to 1,500 lb in 0.25-lb steps: `lb / 2.20462` and
`lb × 0.45359237` both display the intended value at two decimals (0 mismatches each).

### 6.2 Function tables

- RPE to RIR: 6 → 4, 6.5 → 3, 7 → 3, 7.5 → 2, 8 → 2, 8.5 → 1, 9 → 1, 9.5 → 0, 10 → 0; 5, 11 and null → not logged.
- Gap discount: 0 → 0, 21 → 0, 22 → 0.0029, 30 → 0.0257, 44 → 0.0657, 56 → 0.10, 100 → 0.1349, 120 → 0.1508,
  182 → 0.20, 250 → 0.2372, 365 → 0.30, 500 → 0.30, 730 → 0.30, 731 → stale. 100 days with the pattern trained recently
  → 0.0675; 100 days for an older adult (age 70, or the range `65_plus` with no years) → 0.2024; 365 days for an older
  adult → 0.40 (cap).
- Epley load factor `30 / (30 + n)`: 1 → 0.9677, 3 → 0.9091, 5 → 0.8571, 6 → 0.8333, 8 → 0.7895, 10 → 0.75,
  12 → 0.7143, 15 → 0.6667, 20 → 0.60, 30 → 0.50.
- Unit vote: 9.0718, 11.3398 and 10.2058 kg (20, 25, 22.5 lb) → lb; 20, 22.5, 25, 27.5 kg → kg; one of each → no vote;
  27.22, 24.95, 29.48 (pounds stored to two kilogram decimals) → lb; 22, 22, 22 kg (22 kg = 48.5016 lb) → no vote.
- Dumbbell vote on the 2.5-to-50-kg list: 22.5 → `per_dumbbell`; 45 → abstain; 55 → `pair_total`.

### 6.3 Properties

- Order independence: E1 with workouts and sets reversed gives byte-identical output.
- Identity round trip: one set 80 × 8 at RPE 8 (2 RIR), a prescription starting at 8 reps with RIR 2 and margins off
  gives `raw` = 80 (within 1e-9).
- A session dated after `asOf` is ignored (`future_session`); a 2024-11-01 history is `stale_history` (750 days); an
  entry of three drop sets (80×8, 70×8, 60×8) reads as normal sets and scores 101.3333; a single 1,450 kg set or sets
  without weight leave `no_history` with `no_usable_weights`.

## 7. Test list

Unit tests use `node --test` and `node:assert/strict` (D-001); each worked example in section 6 is one test with its
exact outputs.

1. `rirFromRpe`: Hevy's eight values, 6.5, values outside 6 to 10, null (6.2).
2. RIR rules: failure beats a logged RPE; `before_dropset`; `reps_held` and `reps_fell` within one entry only;
   `assumed`; `orderKnown = false` disables rules 3 and 4 (E1b, E16).
3. Working-set selection: warm-ups, drop sets, all-drop-set entries, unknown set types, the reps bounds per path,
   null and zero weights per type, the 1,000 kg bound, sessions after `asOf`, `excludeWorkoutIds`, `excludeSets`,
   template `aliases` (6.3).
4. Session best: the 12-rep preference, tie to the earlier set, `heaviest`, effort evidence (RPE at or above
   `evidenceMinRpe`); a 20-rep session moves the estimate less than an 8-rep session of equal score (R-07-096).
5. Window: 84 days from the newest session, at most three, ended by the first gap of more than `gapKnots[0][0]`
   between consecutive sessions (E21: one return session after 46 days; a 21-day gap keeps both sides, a 22-day gap
   does not); lower median, with the most recent tied session as the basis (E3, E12).
6. Typo guard: cross-session (E9, both slips set aside at 1.6 ×), lone top set kept (E9b), single-session fallback
   (E9c), `keepSets` exempts a set; a downward slip (three sessions at 80 kg and one at 8 kg) is set aside and gives
   the same estimate as without it; two sessions at 80 and 8 kg are both flagged, confidence `low`, and the user is
   asked (R-07-097, R-07-098); pounds logged as kilograms on a return session after a 133-day break are set aside
   (E22), while the same session logged correctly is kept; the older sessions are brought to the session's day by the
   gap curve without the pattern or age factor; capacities and holds keep the 2 × upward limit; on a
   `bodyweight_weighted` template the same slip in the added load is set aside by the added-load test though the score
   test keeps it, the correct session and a small-step progression are kept, a template whose other sessions log no
   added load is left to the score test, and two sessions whose added loads differ by more than 1.6 × and whose scores
   differ by more than 1.1 × are both flagged with confidence `low` (E23). A set above its load class's plausible load
   (D-094; per implement, the typed added load on a weighted entry) is set aside and `keepSets` keeps it, so a lone
   1,000 kg bench with no related lift gives no start; a lone session with no other of its own is also set aside when
   far above a related lift that could seed a start, upward only (R-07-097, R-07-098).
7. Gap discount: the 6.2 table, the pattern factor, the age factor (`ageYears` 70; `ageRange` `65_plus` with
   `ageYears` null gives the same 0.2024 at 100 days; none for `40_64` or no answer), the cap, `stale_history`.
8. Confidence: each drop alone, combinations down to the floor, source caps (E4, E7, E9c, E10, E13, E20); the gap
   thresholds follow `gapKnots`: with the first knot moved to 28 days, a 25-day gap costs no level, and with the third
   moved to 200 days, a 190-day gap costs one.
9. Experience for loading: rank order, `returning` after 42 days without workouts, unknown treated as cautious,
   `experienceNote` when stated and apparent differ (E4, E17).
10. Target: anchor at the bottom of the range, `rirT` raised to 1 for failure prescriptions, margins per source (E7,
    E18), jump cap (E10), `gymChanged` on machine classes.
11. Fields: added load (E5a, E20), body weight exceeding the target (E5b), assistance rounding up (E6), assistance
    not needed, assistance above the machine's maximum; the added-load grid by the entry's kit (J3): with no
    `added_load` answer, plates give the 1.25 kg step grid, a held dumbbell the dumbbell list with 0 first (a pounds
    lifter with 5 lb steps gets 0, 5, 10 lb and "add 5 lb"; E20's dumbbell case), a held kettlebell the kettlebell
    list with 0 first, and a dip belt with nothing to hang `[0]`; the kit is per entry (a weighted pull-up whose
    `requires` lists a dip belt or dumbbells holds a dumbbell in a commercial gym without a confirmed belt, while a
    weighted crunch there takes plates); an answer wins over every kit; a `bodyweight_weighted` prescription whose
    input record lacks `addedLoadKit` because `buildStrengthInput` had no taxonomy is refused there (`INPUT_INVALID`);
    an assisted machine with only plain pull-up history is `no_history` (E20).
12. Rounding: linear and list grids, `max` clamp, epsilon cases (70 − 1e-12 rounds to 70, 72.49999 to 70), the
    minimum rule both ways (E11), the 6.1 table; the maximum rule (J4): E3 on 5-50 lb dumbbells starts at 50 lb with
    `above_equipment_maximum`, `low`, `calibrate`, no `large_rounding_loss`, `expectedReps` 16 and `fit`
    `above_range`, while on 5-55 lb (57 < 55 + 5) it is E3 unchanged; E16 on a stack whose `max` is 45 kg is flagged
    and at 50 kg is not; a list of one dumbbell flags any target above it; an added load is flagged on a held
    dumbbell's list (E5a on 2 and 4 kg dumbbells: +4 kg, `fit` `in_range`) and on the grid `[0]`, but not when body
    weight alone meets the target (E5b); a carry is flagged the same way (E14 on dumbbells up to 25 kg), and not when
    the target is less than a step past the top (27.5 kg). `reach` (K2a): E3 on 5-50 lb at 8-12 reaches 11-15, and
    E3 at 11-15 starts at 50 lb in range without the flag; E16 at a 45 kg top reaches 16-21 as small isolation (17-22
    would start at 40 kg) and 15-20 with an entry `repsCap` of 20, none as a compound or isolation entry (10-15 ends at
    the cap), none with an entry `repsCap` of 12 on E3, and none for E3 at a fixed 5 reps; E5a at body weight alone
    (grid `[0]`, expected 9 above 4-6) reaches 9-11; null on an uncapped start, a capped start in range, an empty start
    and every path without a load to raise (capacity, hold, carry, nominal); `buildStrengthInput`'s rows carry the rep
    class and the entry's `repsCap`; and over dumbbell tops, ranges, efforts and experience `reach` is exactly the
    highest range whose own start, run as a prescription, is the capped load in range.
13. Storage and display: `lb / 2.20462` unrounded; `round2(weight_kg × 2.20462)` equals the grid value; both pound
    factors over 0 to 1,500 lb (6.1).
14. Unit vote and dumbbell vote (6.2); pair-total routine values (E15); `needs_input` for the convention (E15) and for
    body weight (E5c), with their `find_working_weight` fallbacks.
15. Every type path: capacity (E12), hold (E13), carry (E14), nominal, `not_applicable`, `excluded_type`, unknown
    strings return `unsupported` without throwing, create-side aliases read as read-side names.
16. Expected reps, fit and `nextUp` (E1, E10, E17); note instructions: none at high confidence and in range,
    `calibrate` triggers, `find_working_weight` reps (E8, E11b); K1's `1e-9` tolerance as regression tests: E3's
    `nextUp` at 60 lb gives 8, E11a gives 10 and E16's `nextUp` at 55 kg gives 10 (without it 7, 9 and 9).
17. Properties: order independence; identity round trip; no clock (a missing `asOf` is an error; identical input
    gives byte-identical output); a later `asOf` never gives a heavier load; every non-null load lies on its grid and
    at or below `T` except the documented minimum case; assistance at or above its target; no load above 1.10 ×
    `heaviestRecent` × ratio (6.3).
18. Fixtures: engine input built from the synthetic workouts in `test/fixtures/hevy/` (offset timestamps such as
    `+00:00`, null and missing fields, numbers typed as `number`), from `exercise_history` entries, and from body
    measurements with absent fields; the end-to-end dry run asserts each routine set's `weight_kg`.

## 8. Alternatives considered

| Alternative | Why not chosen |
| --- | --- |
| e1RM with a hybrid Brzycki/Epley curve, quality-weighted median, repeated-median trend fit, decline guard and extrapolation margins (e1RM draft) | About 45 parameters for little gain; the hybrid curve converts 15-rep evidence to a 5-rep load 3.7 % heavier than Epley, which then needed its own margin; its spike guard discards genuine lone top sets after unlabelled warm-ups. The brief prefers simple, proven methods |
| Performance matching with bounded "bridges" between the evidence and the target (performance-matching draft) | The load maths is the same Epley ratio; trusting nearby evidence is captured here by the jump cap and confidence drops with far fewer parameters. Its default of 1 RIR for an unlogged single set errs heavy, and its 0.5-rep week-one buffer is thin when effort is unknown |
| Mid-range anchor with a 5–10 % margin (conservative-simple draft) | Week one lands above the range (12.8 expected reps for 8–12, 6.6 for 3–5): more than "slightly" conservative, and wasteful for strength work |
| RPE half steps at their midpoints (7.5 → 2.5 RIR) | Hevy defines bands ("2–3"); the low end is the cautious reading |
| Per-exercise or per-person rep curves | Fitting needs logged RPE across several rep ranges, which many histories lack (RPE logging is opt-in, H-APP-6); the rules file can swap in per-class curves once sourced |
| Projecting a rising trend forward | Never raise an estimate beyond what was shown (§1 safety) |
| A 1RM test or asking for maxes | §7: never require a 1RM test; known lifts stay optional |
| A within-session typo guard alone | Discards genuine lone top sets after light warm-ups logged as normal (E9b) |
| Assuming per-dumbbell logging when unknown | A wrong guess doubles the load the note asks for; one question settles it for the whole plan |
| Ignoring history older than a year (conservative-simple draft) | Loses a usable, discounted, low-confidence number for lifters returning after a long layoff (§11 persona 5); 730 days with a 30 % discount and two confidence drops stays safe |

## 9. Open questions

Each has a safe default that the engine uses until it is settled.

1. **Pound factor.** `lb / 2.20462` (Hevy's web app) or `lb × 0.45359237` (exact)? Both display identically for 0 to
   1,500 lb in 0.25-lb steps (6.1). Default: 2.20462, one constant (`lbPerKg`); the gate-5 live check writes and reads
   back one pound value (PLATFORM-FACTS section 2, conflicts).
2. **Precision of API-written `weight_kg`** (H-LM-5). If Hevy's server keeps only two kilogram decimals, some pound
   loads would display 0.01 lb off. Default: write unrounded; the live check reads one pound value back. The unit
   vote already tolerates two-decimal storage.
3. **Set order in `GET /v1/exercise_history`** (H-RD-5: undocumented). Default: treat the order as unknown (no
   `reps_held`, `reps_fell` or `before_dropset`) whenever only that endpoint was read; the workout cache, where order
   is known, is the primary source.
4. **Read-side name of `weight_duration`** (no built-in uses it, H-EX-2). Default: accept `weight_duration` on the
   carry-by-duration path; any other unknown string is `unsupported`.
5. **Hand-off to progression after a `calibrate` or `find_working_weight` week** (owned by the progression design).
   Default until settled: progression's own rules apply (the smallest step at a time), which is safe but can keep a
   deliberately light first week light for longer; re-running this estimator on the calibration sessions is the
   alternative to decide there.
