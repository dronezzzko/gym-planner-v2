# Plan generator

Design for the hard question "Plan generator: fitting split, exercise selection, weekly volume, balance and the time
cap together" (key `generator`): the deterministic code path from a confirmed profile, the exercise database, the rules
file, the user's synced Hevy catalog and a history summary to a baseline plan of sessions with ordered exercises, sets,
rep ranges, effort targets, rest, supersets, estimated durations, weekly fractional sets per muscle and a list of
trade-offs. Judge's synthesis of three independent drafts (slot templates with greedy fill and repair, volume-first
packing, scored search), 2026-11-21. The volume-first draft is the base; section 1 names what was grafted from the
others and which errors were fixed. Status: not yet reviewed by an agent that did not write it (BUILD-RULES, "What
counts as verified"). Revised the same day once `docs/design/taxonomy-and-mapping.md` became final: its pattern ids,
full-body slots, T9 balance (with its waiver) and T10 validator hooks replace this design's provisional vocabulary and
ratio bands, and the re-run exposed three gaps in the first version, fixed here (end of section 1).

Read for this design: `docs/BUILD-RULES.md`; `docs/BRIEF.md` §1 to §12 (above all §5, §6, §7 "Questionnaire" and
"Building the plan", §10, §11 "Plan validator"); `docs/PLATFORM-FACTS.md` section 2 and rows H-RT-1, H-RT-4, H-RT-5,
H-RT-6, H-RT-9, H-LM-3, H-LM-4, H-LM-5, H-EX-2, H-EX-3, H-EX-4, H-EX-5, H-RD-10, H-APP-2, H-APP-7, H-APP-8, H-APP-9,
H-APP-10 and sections 4.3 and 4.4; `docs/HEVY-API.md` (routine request schemas); `docs/DECISIONS.md` D-001 to D-017;
`docs/REQUIREMENTS.md` §6, §7 and §11 rows; the sibling designs `docs/design/strength-and-starting-load.md`,
`docs/design/progression-and-versions.md` and `docs/design/reconciliation-and-sync.md` (for their interfaces) and
`docs/design/taxonomy-and-mapping.md` (final: muscles, patterns and their balance sides, full-body slots, T9 balance,
T10 validator hooks). Nothing here comes from the owner's training data: `.cache/live/2026-11-20/profile-summary.json`
was opened for its key structure only, and only built-in entries of `exercise-templates.json` were read.

**Verification.** Every number in section 6 was computed by a scratch reference implementation of section 2 (plain
ES modules, about 950 lines, `node:crypto` only) run with `node` v26.13.1, re-run in full after the taxonomy revision
and the fixes it exposed, then deleted (BUILD-RULES rule 7). The arithmetic examples (6.1, 6.6 to 6.10) and the three
persona-1 session times (6.11) were also re-derived by hand. The fixture database (Appendix A, 44 entries) uses Hevy's
public built-in ids, titles and read-side types (D-010), checked 44 of 44 by id, title and type against the cached
built-in catalog, and the taxonomy design's pattern ids, with every primary allowed for its pattern (checked against
the taxonomy's pattern table); every other attribute is a synthetic assumption, not a database claim. A property run
over 1,344 generated profiles (6.16) found no invariant violation. The reference did not exercise: `overrides`, custom
session layouts, a recorded cap override, the "Warm Up" carrier exercise, transient entries for custom exercises,
database swap lists (the fixture has none), a focus on a minor muscle, `carry` and `trunk_rotation` entries (none in
the fixture), multi-clause equipment requirements, and the validator itself (it checked invariants with its own
metrics). Coaching values marked "evidence-dependent: sourced in the rules file" are
placeholders until the evidence registry, built in parallel, supplies cited values.

## 1. Decision summary

1. **A pure, deterministic function.** `generate(input) → baselinePlan`: no clock (`asOf` is an input), no randomness,
   no I/O inside the core. Volume is integer half-sets (a direct set is 2, an indirect set 1), time is seconds in
   multiples of 0.5, ratios are compared by integer cross-multiplication, and every choice sorts by an explicit
   lexicographic key that ends in a string id compared by code units. Same input, same bytes (6.16: repeated runs, five
   shuffles of the database and catalog order and a reversed equipment list all hash the same).
2. **One pipeline, in this order:** targets per muscle → safe candidate pool → split from a table → structure (anchor
   lifts, focus and strength locks, must-includes, and the coverage, frequency and neglected-area slots placed by a small
   exact solver, which also yields the smallest exercise count that satisfies the rules) → exercise count → sets by
   water-filling under the real time estimate, opening exercises only where a muscle cannot grow → time modes (straight
   sets, then supersets in exercise order, then the low end of the rest range; supersets out of exercise order only as
   a reported escalation when those leave a floor, a decision or the focus short, D-092, D-098) → order and Hevy layout → findings derived from the final
   plan → options priced by single-change re-runs → validator self-check.
3. **Volume first.** Each major muscle gets a floor, a target and a ceiling from the experience band, the goal
   (mass 0.5, lean 0.25, strength 0 of the way up the band) and the focus (focus muscles at the top, every other muscle
   at the floor). Sets are added floors first, then the focus muscles to their target, then everyone to their target,
   never above a ceiling, a per-session cap per muscle, or the session's time budget. A focus is judged against the
   same profile without it (a reference allocation): it never takes a floor that plan meets and never leaves its own
   muscle with less, and is limited and disclosed (`FOCUS_LIMITED`) instead (2.9, R-06-047, R-06-048): a muscle focus
   keeps the order of that plan in a session where its freshest slot would cost either; a performance focus locks
   fewer exposures of its lift when its full practice would take such a floor, and the plan without it is priced when
   it still does. A floor that only an
   exercise beyond the engine-chosen count can serve takes it where the session has the time (2.6, R-06-009). Warm-up sets never count. An
   exercise added after the structure (focus room, opened for volume, agreed-count top-up) must keep every muscle it
   trains within its ceiling; when the structure alone passes a ceiling (seven full-body sessions at two sets give a
   beginner 12 calf sets), its anchors are first given to entries that train the muscle less where their slots allow
   (2.4 step 9), and what remains the plan says (`VOLUME_ABOVE_CEILING`, a decision).
4. **The full-body rule as structure.** Every full-body session holds a knee-dominant, a hip-dominant, an upper-push and
   an upper-pull lift. Because sessions are interchangeable, "nothing major untrained across any two sessions" is
   applied to every pair, not only adjacent ones: each major muscle is trained (at least one fractional set) in at least
   S − 1 of S sessions, and in both of two. Push and pull alternate horizontal and vertical by session unless a uniform
   pattern gives a smaller structure. The solver's result is the smallest count: 6 for three sessions in the fixture, 7
   for four, 8 for one or two.
5. **Selection by a lexicographic key that mirrors §1**, with no weights: the locked lift, the lowest joint stress at
   reported problem areas, not disliked, variety across sessions (beginners alternate two variants), loved, the slot's
   preferred pattern, beginner and cautious fit (low skill, high stability), familiarity, goal tier, setup time, id.
6. **Safety by construction.** A pool filter removes unsupported types, unavailable templates, must-excludes, missing
   equipment, aggravating movement tags, joint stress above the limit for the reported severity, high-skill or
   high-fatigue entries under a health flag, and high-skill entries for beginners. Nothing downstream can re-admit an
   entry. Exercises that keep stress at a reported area carry the database's modification and one more rep in reserve.
   Failure targets go only to failure-low-risk entries, never to beginners or under a health flag.
7. **The cap wins.** One shared time estimator, also used by the validator. Supersets are used only when straight sets
   cannot reach every floor (or when the user prefers them), then the low end of each rest range; under the minimum
   structure, main-lift sets fall to two, then rotation exercises are dropped as recorded decisions. No step ever leaves
   a major muscle at zero; when nothing else fits, the result is `CAP_TOO_SHORT`. Options (more exercises, a longer cap,
   allowing supersets) are priced by re-runs and the cheapest one that clears every decision is recommended.
8. **Prescriptions follow the progression design's method table** (`progression-and-versions.md` 2.3): fixed reps for a
   beginner's main lifts, database-main or a loaded compound anchor lift whatever its role (linear, D-091), one top
   set plus back-off sets for an intermediate or advanced lifter's
   database-main `weight_reps` lifts (barbell, Smith machine, machine or free weight) under a strength goal or a
   performance focus, double progression elsewhere. The
   generator never widens a range; the progression design's `top(L)` does that once the starting load is known.
9. **Findings, not silence.** Every relaxation is a typed finding with a severity (`info`, `tradeoff`, `decision`)
   computed from the final plan. A `decision` blocks saving until the user chooses; the skill records the choice in
   `profile.acceptedDecisions`, which relaxes exactly that check and nothing else.
10. **The skill adjusts, the validator decides.** The skill changes inputs (profile answers or `overrides`) and re-runs
    the generator, or edits the plan and calls `evaluate`. The validator recomputes every metric with the shared module,
    ignores the generator's numbers and blocks saving; a validation stamp ties the saved plan to the exact checked bytes.
11. **What the defaults imply, measured.** With §6's beginner band applied as written to all twelve major muscles
    (`bandFloorMultiplier` 1), the brief's persona 1 (beginner, 3 × 45 minutes, full body) reaches every floor except
    biceps (5 of 6) and triceps (5.5 of 6), and needs a decision; seven exercises and 55-minute sessions clear
    everything (6.11). The slot-greedy draft reached the same conclusion independently with a different database and
    time model. The taxonomy design's interim multiplier of 1/2 for small muscles makes personas 1, 2 and 5 `ok` as they
    stand (6.16); section 9 asks which value the generator and the validator share.
12. **Balance and the validator's definitions come from the taxonomy design.** Working sets count on their pattern's
    side (T9). The tolerance is asymmetric (push over pull at most 5/4, pull over push at most 2/1, knee and hip alike,
    plus 2 sets of slack) because §6's neglected-area work adds pull-side and hip-side sets. The generator repairs a
    failing check once the floors are met (LB) and, while growing targets, refuses sets that worsen one, except when
    the deficient side is restricted by the injury handling or absent from the pool: then the healthy side is never cut
    to match, and the check is `BALANCE_WAIVED` (a trade-off) when an injury restricts that side, a decision otherwise.
    "Trained" (one fractional set), every-pair coverage, neglected-area direct work and the four-slot minimum are T10's
    definitions, so the generator and the validator count the same way.

**What came from where.**

| Element | Source | Change made by the judge |
| --- | --- | --- |
| Volume-first order (targets, then structure, then sets, then packing), integer half-sets and percentages, focus room, excused muscles, time modes, smallest count computed from data, coverage over every pair of sessions, typed findings with causes | volume-first packing | Exercises are chosen when slots are created, not through representative "planning entries" corrected afterwards; selection key reordered (below); front delts not banded (minor in the taxonomy design) |
| Exact small solver for the rotation slots and the smallest count; time-fit ladder (supersets, then rest, then fewer sets, then fewer exercises); relax pass; superset round rest that subtracts the partner's work; trade-offs derived from the final plan; option probes combining count and cap; edit routes and validation stamp | slot-greedy repair | Solver demand changed from cyclic pairs to every pair; repair passes replaced by budget-aware filling; 15 score weights replaced by the lexicographic key |
| Anchor slots as structure (a required pattern is never a penalty), pattern caps per session, severity-scaled joint-stress limits, injury-affected muscles, prescriptions by goal clamped to rules limits, shared check functions and a generator self-check, brute-force comparison as a test technique | scored search | Search, PRNG and the 30-weight objective dropped (section 8) |

**Errors found in the drafts and fixed here.**

- Slot-greedy repair: coverage only over cyclic consecutive pairs, which fails REQUIREMENTS R-06-093 and R-06-095 for
  four or more sessions (its Example 5 gives `Nmin = 6` for four sessions; every-pair coverage needs 7, 6.5); beginner
  strength main lifts at 5-8 reps, outside §6's 1-6 for strength work (R-06-016); session counts silently capped at
  four for beginners and unreliable schedules.
- Volume-first packing: `loved` ranked before joint stress at an injured area, so a loved but more stressful variation
  beat a better-tolerated one (§6 Injuries, R-06-102); isolation effort `0-2` RIR for every non-beginner without a
  failure-low-risk condition (§6 Effort, R-06-022); planning entries could leave the recounted volume off target.
- Scored search: Example E1 gives triceps 12.5 under a bench focus although its own rule raises the assistance muscles
  to position 0.5 (15); frequency counted a session at 1.5 sets while coverage counted 1.0, two definitions of
  "trained" for the validator to copy; balance is never relaxed and a one-sided zero scores as a full violation, so a
  plan whose injuries remove every exercise of one side (a severe knee, for example) stays infeasible at every rung;
  its 1.25 pull/push ceiling conflicts with the neglected-area rule, whose rear-delt and upper-back work is pull-side
  (the taxonomy design's T9 lets pull reach twice push for this reason).

**Gaps in this design's first version, found by the re-run and fixed.**

- Exercises added for focus room were not checked against any ceiling, and those added for an agreed count only
  against their target muscle's ceiling at the minimum sets, so an exercise added for one muscle could push another
  past its ceiling: 137 of the 1,344 matrix runs (6.16) ended above a ceiling (upper back in 131), 16 of them `ok`.
  Every exercise added after the structure now passes one admission test (every muscle it trains within its ceiling,
  the per-session cap, the time budget).
- A structure that alone passes a ceiling went unreported; it now carries `VOLUME_ABOVE_CEILING` (decision), mirroring
  the validator's band check. In the matrix this leaves 32 runs, all full-body beginner plans of six or seven sessions.
- A balance side with no pool entry was excused silently, and a full-body slot emptied by an injury was a decision. Both
  now follow the taxonomy design: T9 waives a failing check whose deficient side an injury restricts and fails it
  otherwise (cause `no_exercise` when the pool is empty on that side), and T10 waives a slot whose patterns are all
  restricted (`PATTERN_WAIVED` as a trade-off).

## 2. Algorithm

### 2.0 Placement, contract and conventions

- **Modules** (names are suggestions; `docs/DESIGN.md` decides): `engine/plan/generate.mjs` (G0 to G9),
  `engine/plan/metrics.mjs` (volume counter, "trained", frequency, coverage, balance, the time estimator, the rest
  grid; imported by the generator, the validator and `recalculate-plan`), `engine/plan/select.mjs` (pool and selection
  key).
- **CLI** (D-001: one simple `node` command): `node engine/cli.mjs plan-generate --in <input file> --out <plan file>`
  and `node engine/cli.mjs plan-evaluate --in <input file> --plan <plan file> --out <report file>`. Inputs and outputs
  live under the git-ignored `plans/<plan-id>/` (§10).
- **Determinism rules.** No `Date.now()`, `Math.random()`, `localeCompare`, wall-clock budgets or reliance on object key
  order (an all-digit id would reorder a plain object); every loop iterates arrays in a stated order; every sort has a
  full comparator ending in an id compared with `<`. Database entries are indexed by id, so file order is irrelevant.
- **Units.** Volume in integer half-sets; weekly sets shown as half-sets ÷ 2. Time in seconds (every constant is a
  multiple of 0.5, so sums are exact). Balance is compared by integer cross-multiplication of working sets (T9). Every
  session runs once a week, so the taxonomy design's scale factor `D` is 1.
- **Vocabulary** (taxonomy design, section 2): twelve **major** muscles (`quads`, `hamstrings`, `glutes`, `chest`,
  `upper_back`, `lats`, `rear_delts`, `calves`, `abs`, `side_delts`, `triceps`, `biceps`, in the rules file's priority
  order) and seven **minor** ones (`front_delts`, `traps`, `forearms`, `erectors`, `abductors`, `adductors`, `neck`),
  counted and reported but with no floor, target or coverage rule unless a focus promotes them. Each entry has one of
  the 27 **patterns**, each with a kind (`compound`, `carry`, `trunk`, `isolation`) and a balance side (`push`, `pull`,
  `knee`, `hip`, `none`): a leg curl (`knee_flexion`) counts on the hip side, a face pull
  (`shoulder_horizontal_abduction`) on the pull side, a lateral raise on none. The four **full-body slots** are
  `knee_dominant` {`squat`, `single_leg`}, `hip_dominant` {`hinge`, `bridge`}, `upper_push` {`push_horizontal`,
  `push_vertical`} and `upper_pull` {`pull_horizontal`, `pull_vertical`}; isolation patterns never fill one. Below,
  "an isolation pattern" is any pattern of kind `isolation`.
- **Weight of a set:** `w(e, m)` = 2 if `m` is a primary muscle of entry `e`, 1 if secondary, else 0 (a muscle listed in
  both counts once, as primary).
- **Trained in a session:** the muscle's half-sets in that session are at least `θ` = 2 (one direct set or two indirect
  sets; T10's `trainedMin` 1.0). Frequency, full-body coverage and the validator use this one definition.

### 2.1 G0: normalise the profile and set the targets

1. `level` = the confirmed experience (`beginner`, `intermediate`, `advanced`); the skill has already applied §7's "more
   conservative of stated and history" for loading. `returning` is a separate flag. `bandLevel` = `beginner` when
   returning, else `level`. The flag covers the re-entry block, not the plan's life: once the plan has been in use for
   `reentry.ceilingMaxDays` (28) days with sessions done, recalculation offers `RETURN_TO_LEVEL`
   (`progression-and-versions.md` 2.13), whose acceptance clears it, so the confirmed level's band and positions apply
   from then on.
2. `conservative` is derived in code (`buildGeneratorInput`, `DESIGN.md` 8.12), never set by the skill: reasons
   `returning` (experience.returning), `health_flag`, `pregnancy`, `recent_surgery` (health screen), `minor` (age
   range under 18 or age under 18), `older_beginner` (65 or over, and beginner or returning), `physical_job`,
   `poor_recovery` (lifestyle answers) and `screen_declined` (a screen question left unanswered). `medical` = any of
   `health_flag`, `pregnancy`, `recent_surgery`, `minor`, `older_beginner`.
3. **Goal anchor** `A` (position inside the band): 0.25 when the goals include lean, else 0.5 when they include mass,
   else 0 (strength only). Lean binds because it asks for "a recoverable level". `strengthGoal` = goals include
   strength. **Focus position** `F` = 1.0, or 0.75 with lean. If conservative: `A = 0` and every focus position is at
   most 0.5 (`volume.conservative`); for any reason other than `returning` alone, `sets.main` falls by
   `volume.conservative.mainSetsDelta` (−1, never below `sets.min`), so a strength-only profile, whose anchor is
   already 0, still gets less volume (R-10-053, R-07-068, R-07-069); for a `medical` reason `bandLevel` is
   `volume.conservative.medicalBandLevel` (beginner) and every floor is multiplied by `medicalFloorFactor` (0.75).
   With `lifestyle.cardio` `high_lower_body`, the goal-anchor position of quads, hamstrings, glutes and calves is
   capped at `volume.cardioLowerBodyPosition` (0; R-07-070): the cap applies to class `normal` only (step 4), so a
   muscle focus or a performance focus on those muscles keeps its position (§1 ranks stated preferences above this
   low-confidence heuristic), and each muscle whose target the cap lowers carries `CARDIO_LIMITED` (tradeoff, 2.11).
4. **Per planned muscle `m`** (the twelve majors, plus any minor muscle that a muscle focus names, which the taxonomy
   design promotes to major for this profile): `[lo, hi]` = the band of `bandLevel`; floor =
   `lo × bandFloorMultiplier[volumeTier(m)]` (taxonomy T10: `large` or `small`; one value in the rules file, read by
   the validator too; times `medicalFloorFactor` for a medical reason), ceiling = `hi`.
   Position `p`:
   - opted out (neglected-area opt-out) or excluded by the user → class `excluded`: no band, no checks, still counted;
   - with a muscle focus: focus muscles `p = F` (class `focus`), every other muscle `p = 0` (class `maintenance`);
   - with a performance focus on lift `L`: `L`'s primary muscles `p = max(A, perfPrime)` (class `focus`), `L`'s
     database `assistance` muscles `p = max(A, perfAssist)` (class `assist`), others `p = A`;
   - otherwise `p = A` (class `normal`).
   Target = floor + `p` × (ceiling − floor). All three are stored as half-sets with `round(2x)` (half up).
5. **Budget** = `(cap − margin) × 60` seconds, margin = `max(3, ceil(5 % × cap))` minutes. A recorded cap override
   (`acceptedDecisions` code `CAP_OVERRIDE` with a value) replaces the cap; the validator reads the same record.

### 2.2 G1: candidate pool (safety first)

Entries are visited in id order; the first failing test excludes the entry and records the reason (local only; an
injury reason never reaches Hevy, D-012):

1. `type_unsupported`: the read-side `type` (D-015) is not one of `weight_reps`, `reps_only`, `bodyweight_weighted`,
   `bodyweight_assisted`, `duration`, `weight_duration`, `short_distance_weight` (floors, steps, cardio and unknown types
   are never planned).
2. `template_unavailable`: `hevy.templateId` is not in the user's synced catalog (§5).
3. `must_exclude`: in `preferences.mustExclude` or `overrides.ban`.
4. `equipment`: the entry is not `available` with the profile's inventory (taxonomy design: every clause of
   `equipment.requires` has an item in the closed inventory; the fixture's flat lists are single-item clauses).
5. `injury_pattern`: one of the entry's movement tags is in a reported injury's aggravating tags or professional
   restriction tags (§7 question 7: "which movements aggravate it", "restrictions from a professional").
6. `injury_stress`: the entry's joint stress at a reported region exceeds `maxStress[severity]` (mild 3, moderate 2,
   severe 1, excluded 0 on the taxonomy's 0-3 `joints` scale; severity defaults to moderate when the interview has
   none; `excluded` is the area of a recent surgery until cleared).
7. `health`: a health-screen flag or the conservative reason `minor`, and skill 3 (`high`) or fatigue 3.
8. `beginner_skill`: beginner and skill 3 (`high`), unless the entry is a must-include (kept with an info finding).

Kept entries that stress a reported region carry that region's caution (the entry's first caution with that `region`;
the note module words it generally, D-012): always at stress 2 or more, where the database must have one (`DESIGN.md`
6a V3), and at stress 1 whenever the entry has one; at stress ≥ `extraRirAtStress` (2) they also get one more rep
in reserve in G5. The validator's C2 applies the same rule, so the pool and the validator cannot disagree.

**Exercises outside the database** (a must-include or pin of a template the database lacks) enter only as transient
entries with the user's confirmed anatomy override (taxonomy design 4.3: primary, secondary, pattern); they are never
anchors, and with any reported injury they also need every reported region in the slot's `clearedRegions` (the user
said the exercise does not bother it; `DESIGN.md` 8.11). Without both, `MUST_INCLUDE_UNAVAILABLE` (reason
`not_in_database`).

After the pool: a major muscle with no pool entry that lists it as primary is **excused** (target and floor 0, finding
`MUSCLE_EXCUSED`, still counted from indirect work; the validator recomputes the pool to confirm the excuse). For
balance, `restrictedSides` = the balance sides of entries removed for `injury_pattern` or `injury_stress` (they passed
type, catalog, must-exclude and equipment, so only the injury took them away: T9's "the profile restricts a pattern on
that side"), and `emptySides` = sides with no pool entry. A pattern is **restricted** when the injury handling removed
an entry of it.

### 2.3 G2: split

| Plan type | 1 day | 2 | 3 | 4 | 5 | 6 | 7 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| balanced, reliable schedule | FB | FB FB | FB ×3 | U L U L | U L PUSH PULL LEGS | PPL ×2 | PPL ×2, `DAYS_CAPPED` |
| balanced, unreliable schedule (interchangeable sessions, R-07-033) | FB | FB ×2 | FB ×3 | FB ×4 | FB ×5 | FB ×6 | FB ×6, `DAYS_CAPPED` |
| full_body | FB | FB ×2 | FB ×3 | FB ×4 | FB ×5 | FB ×6 | FB ×7 |
| upper_lower | does not fit → FB | U L | U L U | U L U L | U L U L U | U L ×3 | U L ×3, `DAYS_CAPPED` |
| push_pull_legs | does not fit → FB | does not fit → FB FB | PUSH PULL LEGS | PUSH PULL LEGS FB | PUSH PULL LEGS U L | PPL ×2 | PPL ×2, `DAYS_CAPPED` |

`custom` takes the user's list of sessions, one per training day, each a kind (FB, U, L, PUSH, PULL, LEGS) or a list of
muscles. "Does not fit" is the decision `SPLIT_DOES_NOT_FIT` with the nearest fit already generated, so the skill can
show it (R-07-054). Sessions are keyed A, B, C… and titled "A - Full Body", "B - Upper" and so on, because routines
have no order field (H-RT-1); titles carry nothing personal (D-012). Session kinds (rules file `kinds`): anchors and the
muscles they may train — FB: knee, hip, push, pull, every muscle; U: push, pull, upper and trunk muscles; L and LEGS:
knee, hip, lower and trunk muscles; PUSH: push, chest, front delts, side delts, triceps, abs; PULL: pull, lats, upper
back, rear delts, biceps, traps, forearms, neck, abs (traps, forearms and neck have no other kind in a push/pull/legs
week). An entry is eligible in a session when all its primary muscles are allowed there.

### 2.4 G3: structure

1. **Anchor slots.** Each session gets its kind's anchors, one per full-body slot. Accepted patterns, as ordered lists
   of pattern groups: knee `[{squat, single_leg}]` (one group: bilateral and single-leg work rank equally); hip
   `[hinge, bridge]` (a bridge only when no hinge is available); push alternates `[push_horizontal, push_vertical]` and
   `[push_vertical, push_horizontal]` by the session's index among sessions of its kind (first one horizontal); pull
   alternates the same way. A slot takes its first group when any candidate is in it, and the second only when none
   is. A performance focus fixes the push (or pull) anchors to its lift's pattern.
2. **Alternation choice.** The structure (steps 1 and 3 to 8) is built for the four combinations of alternating or uniform
   push and pull, in the order (alternate, alternate), (alternate, uniform), (uniform, alternate), (uniform, uniform),
   and the first with the smallest `[largest session count, half-sets above ceilings, total count]` is kept (the
   ceilings are those of step 9). Alternation wins ties: it spreads joint stress (§6 full-body rule) and lets overhead
   pressing cover side delts.
3. **Locks.**
   - *Performance focus* on lift `L` (in the pool; otherwise `FOCUS_UNAVAILABLE`, a decision offering its closest
     variant): the anchors of `L`'s pattern, in session order, become `perfHeavy` (locked to `L`), `perfVolume`
     (locked to `L`), then `perfVariant` (a different entry of `L`'s lift family). Fewer than
     `perf.exposuresPerWeek` (2) such anchors gives `FOCUS_LIMITED` (tradeoff); so does, for a strength goal, no
     exposure beyond the main-lift rule's sessions for `L`'s family (`baseline`: `strength.mainLiftsPerWeek` capped by
     the sessions that allow `L`; params `{exposures, wanted, baseline}`), since the focus would then add sets but no
     practice (§6 Focus; R-06-050). Allocation may build the structure again with fewer locked exposures (2.9, "Focus
     and the plan without it": `focus.performanceExposuresPerWeek`, then one, the first anchors in session order, the
     others filled by the key); such a structure's `FOCUS_LIMITED` says how many it holds (`exposures`) and how many
     the split allowed (`wanted`), with the floors that limit keeps (`floors`).
   - *Strength main lifts* (goals include strength): for each lift family in `strength.mainLiftsPerWeek` (squat 2,
     deadlift 1, bench 2, overhead press 1), its main lift is the pool's database-main entry of that family with the
     lowest injury stress (2.5 keys 2 and 2b), then the best strength tier, then the id (R-06-102); it locks that many
     unlocked anchors whose accepted groups hold its pattern in any group, one per session, the holding group moved
     first: anchors whose first group holds it first (so the alternation stays where it can), then sessions with the
     fewest heavy lifts already locked, then session order (so a deadlift does not land beside a heavy squat when
     another session is free); a session with a performance-focus lock of the family counts. A family the anchors
     leave short takes, after anchor selection (step 5), an extra rotation slot (reason `strength`, locked
     `strengthMain`, chosen as a locked anchor of its pattern) in each further session that allows the lift and holds
     none of the family, fewest heavy lifts first; still short (too few sessions allow the lift), `MAIN_LIFT_LIMITED`
     (tradeoff, `{entryId}`, `{sessions, wanted}`; R-06-071). A must-include that is a strength lock's lift pins the
     locked anchor (step 4).
4. **Must-include.** In id order, each pool entry takes the first unlocked anchor that accepts its pattern in a session
   that allows it (pinned), or else an extra pinned slot in the first session that allows it. Not in the pool:
   `MUST_INCLUDE_UNAVAILABLE` (decision, with the reason and up to three alternatives: the entry's database swaps, §5,
   that are in the pool, in the database's order, then the pool's other entries for its primary muscles, the same
   movement first, then its first primary muscle, then the rest, each by the selection key; R-07-063). No session
   allows it: `MUST_INCLUDE_NO_SLOT`.
5. **Anchor selection** runs in priority-major order (every session's knee anchor, then every hip, push and pull
   anchor), so variety sees the earlier sessions' choices. A slot with no candidate is waived: `PATTERN_WAIVED`, a
   tradeoff when every pattern of the slot is restricted by the injury handling (T10: safety beats the full-body rule)
   or the plan is not full body; a decision for a full-body plan whose slot is empty for any other reason (equipment,
   catalog, exclusions: the user chooses), with `reason` `injury` or `no_exercise`.
6. **Rotation needs.** Every anchor starts at its initial sets (G5). For each planned muscle `m` (2.1) that is not
   excluded or excused: `T` = sessions where `m` is trained, `D` = sessions with an exercise that has `m` as primary,
   `E` = sessions whose kind allows `m` and offers at least one candidate for it. `E` empty and `m` untrained in every
   session: `MUSCLE_NOT_SCHEDULED` (decision; custom layouts); `E` leaves out entries already in a session, so a muscle
   that its anchor trains in every session (a bodyweight push-up's chest) is not reported (`DESIGN.md` 16.4 #24). Then
   - `need = (S == 1 ? 1 : S − 1)` for full-body plans, else 1; with 2 or more days, `need = max(need, min(2, |E|))`;
     `need = min(need, |E|)`. A **full-body plan** is one whose every session has kind FB: `full_body`, `balanced`
     whenever its split is all FB (every unreliable schedule, and 1 to 3 reliable days), and `custom` with only FB
     sessions. Every-pair coverage, the validator's C12 and the routine note's "Just do the next session" all apply to
     exactly these plans, which makes a balanced plan for an unreliable schedule order-independent (R-07-033);
   - if `|T| < need`, demand `need − |T|` slots in sessions of `E \ T` (reason `coverage` for full body, `frequency`
     otherwise);
   - else, if `m` is a neglected area (rear delts, upper back, hamstrings, calves, abs; §6) and `D` is empty, demand
     one slot in `E` (reason `neglected`).
7. **Exact solver.** Order the demands by (focus first, neglected first, fewest allowed sessions, muscle priority). For
   `K` = the largest current session count, `K + 1`, …: depth-first search assigns each demand a set of distinct allowed
   sessions, trying combinations sorted by (largest load after, sum of squared loads after, the index list), pruning any
   session above `K`. The first complete assignment is the result; its `K` is the **smallest count** `kStruct` for this
   structure. Sizes are tiny (a dozen muscles at most, plus any promoted by a focus, and 7 sessions), so the search is
   instant.
8. **Rotation slots** are created in solution order (muscle by muscle, sessions ascending) with target muscle `m`, and
   filled by the selection key (2.5). Then, once `kStruct` is read, each loved pool entry (id order) that the structure
   does not hold and whose credited primaries include a banded muscle no exercise trains directly takes a rotation slot
   for that muscle (reason `loved`), in the session with room that holds the fewest exercises, when the selection key
   picks it there; room is fewer exercises than the agreed count, else than `max(countAutoMax, kStruct)`, so a loved
   slot never raises the smallest count or an agreed count (Stage 6 P4-05, `DESIGN.md` 8.1 change 143). Before the
   loved slots, a performance focus without a `perfVariant` exposure takes a close variant: a focus slot (reason
   `focus`) locked `perfVariant` with the best pool entry of `L`'s family other than `L` and of its pattern (the key of
   a `perfVariant` slot), in a session with room that allows `L`, the `perfHeavy` session first, then the fewest
   exercises, then session order (§6 Focus "close variations"; R-06-051; allocation may move or drop it, 2.9 step 1).
9. **Structural ceilings** (§6 Volume, "beginners start lower, at about 6 to 10"; R-06-009). When the structure's
   slots at their initial sets take a banded muscle above its ceiling, it is built again; this time, before the rotation
   slots of steps 6 to 8 are placed, while the anchors, locks and pins take the muscle above its ceiling,
   an anchor that trains it is given, one swap at a time and in priority order of the muscles, to another candidate of
   the slot's group that trains it less: only an anchor the key chose
   (no lock, pin, must-include, loved entry, set override or harder variation for a held start), only for a candidate
   no worse on injury stress or dislike, that keeps 3b (the anchor still trains a banded muscle as a primary, Stage 6
   FR-01), takes no other banded muscle above its ceiling or further above it and is not itself a held start, the best
   by the slot's key (its own use left out of the variety count), then session order; `because` reads `ceiling`. The
   second structure is kept when its largest session holds no more exercises and its slots pass the ceilings by fewer
   half-sets. A beginner's four full-body sessions on the shipped database give the glutes 13 sets (a belt squat, glutes
   primary, in one knee anchor); the swap to a leg press brings them to 12, the structure's least: every hinge a
   beginner may do trains the glutes as a primary muscle and the full-body rule puts one in every session, so 12 stays
   `VOLUME_ABOVE_CEILING` (cause `structure`), as do strength plans whose locked squats and deadlift alone pass 10.

### 2.5 Selection

**Candidates.** For an anchor: pool entries of the slot's first available group, eligible in the session, not already
in it. For a muscle slot (rotation, flex): pool entries with the target muscle among their primaries whose pattern is in
the rules file's `musclePreference[m]`, an ordered list of patterns or groups in which `isolation` stands for every
isolation pattern (for example chest `[isolation, push_horizontal]`, quads `[isolation, {squat, single_leg}]`,
hamstrings `[isolation]`, glutes `[bridge]`, abs `[trunk_flexion, trunk_rotation, trunk_bracing]`), eligible, not
already in the session, within the **pattern caps**: at most one isolation entry per primary muscle and two entries of
one compound pattern per session. An entry with `hardSets: false` is never a muscle slot's candidate: a control drill
credits no muscle (`DESIGN.md` 6a and 8.2), so it cannot serve the slot, and it enters a plan only as a must-include, a
pin or the user's swap.

**Key** (ascending; compared element by element):

| # | Component | Value |
| --- | --- | --- |
| 1 | lock | slot locked to `L`: 0 for `L`, 1 for another entry of `L`'s lift family, 2 otherwise (a variant slot ranks the family member first); unlocked 0 |
| 2 | injury stress | Σ over reported injuries of `severityFactor` (mild 1, moderate 2, severe 3) × `max(0, stress at the region − 1)` |
| 2b | adjustability (only with a reported injury) | − the number of the entry's `adjustments` (grip, stance, range, handle; BRIEF §5 "can be adjusted to stay pain-free", R-05-057) |
| 3 | disliked | 1 if disliked |
| 3b | trains a major muscle (anchors only) | 0 when the entry's credited primary muscles include a banded muscle (the checked majors and any a muscle focus promotes), else 1; 0 in a muscle slot, whose target is a primary by construction (Stage 6 FR-01: a superman, erectors only, filled the hip anchor of two of three full-body sessions and left hamstrings once a week; `DESIGN.md` 8.1 change 142) |
| 4 | variety | how many other sessions already use this entry in the same slot family (anchor name, or target muscle); beginners: once two distinct entries are in use for the family, reuse ranks 0 and new entries 1 |
| 5 | loved | 0 if loved |
| 6 | pattern preference | index of the group holding the entry's pattern in the slot's accepted list or the muscle's preference list |
| 7, 8 | beginner or cautious fit | skill (ascending), then stability (descending); 0 for others |
| 9 | familiarity (cautious) | − sessions in the last 12 weeks (history summary), only when conservative |
| 10 | tier | the strength tier for `strengthMain` and `perfHeavy` slots, else the hypertrophy tier (top 0, upper 1, middle 2, lower 3) |
| 11 | familiarity | − sessions in the last 12 weeks, when not conservative |
| 12 | setup | low 0, medium 1, high 2 |
| 12a | total joint stress | Σ of the eight regions (R-05-053) |
| 12b | fatigue | low 0, medium 1, high 2 (R-05-053) |
| 12c, 12d | skill, stability | skill ascending, then stability descending, for every lifter (R-05-054) |
| 12e | load-step coarseness | `generator.loadStepRank` of the entry's load class (R-05-055) |
| 12f | adjustability | − the number of `adjustments` (R-05-057) |
| 13 | id | code-unit order |

In a slot locked `strengthMain` the candidates that take an external load (`weight_reps`, `bodyweight_weighted`) rank
first, each group by its injury stress (key 2) first and the key after it, so a strength main lift yields to a
better-tolerated loaded variation of the slot (the family's first) like every other slot, and `because` is `injury`
when that decided (R-06-102); a performance-focus lock keeps the key's order, since the user named the lift.
Safety (1, 2, 2b) precedes preference (3 to 5), which precedes coaching quality (6 to 12f), as §1 orders them; 3b
ranks among the preferences because an anchor's purpose is its pattern's big muscles, which variety and the beginner
fit must not trade away (FR-01). A start held at the heaviest load of a bounded grid without a range to take (input
`reach`, 4.1; D-075 step 2) gives way, after the key, to its first swap listed `harder` that shares a primary muscle and
is a candidate of the slot (`because` `reach`); never in a locked slot. The §5
practicalities (12a to 12f) sit after the established coaching components and before the id, so they decide between
candidates that are otherwise equal (the fixture's hack squat and leg press still tie on them and on 6.4's id). Setup
(12) stays ahead of them by decision (`DESIGN.md` 8.1 change 129): where joint stress, skill and stability decide
safety they already rank first (keys 2 and 2b for a reported injury, 7 and 8 for beginners and cautious lifters), so
for an uninjured intermediate in a commercial gym the dumbbell Bulgarian split squat (upper tier, low setup) is the
intended first knee anchor, and the variety key (4) gives the other sessions other knee exercises. Each chosen
exercise keeps up to three runners-up as `alternatives` (all already safety-checked) and `because`, the name of the
first component in which it beat the runner-up; the skill uses both to explain choices and offer swaps.

### 2.6 G4: exercise count

- **Agreed count `N`.** If `N < max(kStruct)`, the decision `COUNT_TOO_SMALL` reports `requested N`, `smallestCount =
  max(kStruct)` and, for full body, `minimumForPatterns = 4` (§6: "propose the smallest count that does"), and the plan
  is built at the smallest count so the user sees what it costs. If the user accepts keeping `N`
  (`acceptedDecisions: {code: COUNT_TOO_SMALL, scope: {}, choice: keep}`), rotation slots are removed by the drop order
  (2.9) until each session has `N`, never one whose removal would leave a checked major muscle at zero (the guard of
  2.9 step 2; the validator's C7 is a block no decision relaxes). When the guard stops the removal above `N`, the
  "keep N" option is offered only together with adding the muscles that would reach zero to `excludedMuscles` (the
  skill asks the user to confirm they do not want them trained; an excluded muscle also leaves its neglected group);
  the rules the removed slots served then show up as findings in the final plan. Otherwise every session gets exactly
  `max(N, max(kStruct))` exercises, or a `COUNT_REDUCED` decision says why not. Must-includes that need more slots
  than `N` give `MUST_INCLUDE_OVER_COUNT` (decision, scope `{session}`): accepting it raises that session's count.
  The resulting per-session counts are stored as `agreedCount` and are what the validator checks (C6).
- **"You decide".** Each session may hold up to `max(count.auto.max[bandLevel], kStruct)` exercises (beginner 6,
  intermediate 8, advanced 9; `AUTO_COUNT_RAISED` when the structure needs more). Exercises are added only when a
  muscle cannot otherwise reach its level (2.9), so the count follows the time cap, the level and the goal (R-07-036),
  and the per-session counts that result are stored as each session's `agreedCount`, which the validator checks
  exactly (C6, R-11-055). A floor that only an exercise beyond that count can serve, in a session with the time, takes
  it (2.9 step 3, "Open beyond the count"; R-06-009): the plan's smallest count (`exerciseCount.smallestCount`) rises to
  the largest number of structural slots in a session, every session may then hold it, and `AUTO_COUNT_RAISED` reports
  it, as for the structure's own count.

### 2.7 G5: prescription

**Method first.** The rep scheme is the method of `progression-and-versions.md` 2.3, computed by one shared engine
function so the two modules cannot disagree: `duration` for duration types; `carry` for loaded carries
(`short_distance_weight`, `weight_duration`; progression design 2.23); `double` for unloaded types (`reps_only`);
`linear` (fixed reps `R`) for a beginner's loaded main lift: a database-main entry, or, whatever its database role, a
compound anchor lift (D-091: an entry of a compound pattern in one of the session's knee, hip, push or pull anchors,
`compoundAnchor`; `prescribeSlot` passes the anchor the slot fills, so the leg press, machine chest press or machine
row the selection prefers for a beginner keeps the linear loading §6 gives beginners' main lifts); `top_backoff` for
an intermediate or advanced lifter's database-main `weight_reps` lift (barbell, Smith machine, machine or free weight:
§6 ties top-set loading to strength goals, not to barbells) when the goals include strength or the slot is the
performance focus's heavy exposure; `double` otherwise (a beginner's accessories in rotation, focus, count and pinned
slots, and an unloaded anchor such as a bodyweight back extension, among them). One exception: the focus lift's second
exposure (`perfVolume`) is always `double`, a second track for the same template (progression design 2.1: "a heavy and
a light day are two tracks"). Under a medical conservative reason a beginner's anchor lift is linear at the medical rep
floor, as a database-main lift is (DESIGN.md 8.12, D-052). The progression design's swap-ins and re-fits share the rule
(`slotMethod`, progression design 2.3).

**Category** for ranges and rest: `strengthMain` (strength main lifts, `perfHeavy`, every `top_backoff` slot and every
`linear` slot with `R` = 5), `compound`, `isolation`, `small` (an entry of the small-isolation rep class, `DESIGN.md`
6a, whose primary muscles include side delts, rear delts or calves), `trunk` (trunk patterns). A range never ends
above the C18 limit of the entry's rep class (15, or 30 for small isolation), and the progression module widens it
only up to that limit.

| Method and category | Reps | RIR | Rest default / low (s) |
| --- | --- | --- | --- |
| `linear` | fixed `R` = 5 when the goals include strength or the slot is a strength main lift or `perfHeavy`, else 8 | 2-3 | 180 / 180 when `R` = 5, else 150 / 120 |
| `top_backoff` | one top set 3-5, then back-off sets 5-6 (the back-off load follows the top load by the shared e1RM relation, progression design 2.9) | top 1-2, back-off 2-3 | 180 / 180 |
| `double`, strengthMain on an entry `top_backoff` does not take (an accessory entry, or a main entry of another type than `weight_reps`) | as compound | as compound | 180 / 180 |
| `double`, compound | beginner 8-12, others 6-10 | beginner 2-3, others 1-2 | 150 / 120 |
| `double`, isolation | 10-15 | beginner 2-3; others 1-2, or 0-2 if failure-low-risk | 90 / 60 |
| `double`, small | 12-20 | as isolation | 75 / 60 |
| `double` or `duration`, trunk | 10-15, or 30-45 s | beginner 2-3, others 1-2 | 60 / 60 |
| `carry` | a distance (`short_distance_weight`) or duration (`weight_duration`) per set, starting at half the entry's database cap rounded down to `progression.carry`'s step; no reps and no RIR | — | 90 / 60 |

- **Rest class** (the validator's C16 checks straight-set rests against `rest.ranges` by class, read from the plan
  file by one rule, `DESIGN.md` 6b and C16): `strengthMain` on a `top_backoff` or `linear` track rests in
  `heavyStrength` [180, 300], on a `double` track in `compound` [120, 180] (the plan file records no lock, and its
  180 s lies in both), `compound` in `compound`, and `isolation`, `small`, `trunk` and every `carry` in `isolation`
  [60, 120], so every default and low rest above lies in its class's range (the rules loader checks this, `DESIGN.md`
  4.8).
- The progression module creates its tracks from these prescriptions unchanged (its T1). A database entry's per-goal
  defaults (§5 "default rep ranges, effort target and rest by goal") may narrow a range or tighten an effort target but
  never leave the rules limits (strength 1-6, compounds at most 15, nothing above 30, R-06-019). On a `double` track
  the entry's default range narrows the category's range to their overlap; when the overlap holds fewer than two rep
  counts (the two are disjoint, or meet at one end) the entry's own default is the base range as given, which V3 keeps
  inside its rep class's limits and at most at its `repsCap`: the Nordic curl's 5-8 lies below the isolation 10-15, and
  the glute-ham raise's 6-10 meets it only at 10 (`DESIGN.md` 8.1 change 134); both are `reps_only`, whose track shows
  `[lo, cap]` (progression design 2.10), so they read 5-8 with the Nordic curl's `repsCap` of 8 and 6-12 with the
  glute-ham raise's 12. Top sets, back-off sets, linear tracks and effort targets keep the overlap, and an empty
  overlap keeps the category's value. The same rule gives a recalculation swap-in its range (the new track of
  progression design 2.22 steps 3 and 6), so build and recalculation cannot disagree, while the re-fit keeps a
  continuing track's range, clamped to its `repsCap` (2.22 step 4); the week-one instruction's reps follow the range
  (strength design K3).
- RIR adjustments, applied in order and capped at 4 (Hevy's RPE 6 means "4+", H-RD-10): +1 when conservative; +1 when
  the entry's stress at a reported region is at least 2 (§6 "lower the loads"; the slot's `extraRir`, which a hold or a
  carry, prescribing no RIR, shows on its DO line as the reserve phrase, `DESIGN.md` 10.1 and 8.1 change 133); a health flag or the conservative reason
  `minor` raises both ends to at least 2. A 0 lower bound appears only on failure-low-risk entries for non-beginners
  without a health flag or the reason `minor` (R-06-022); heavy compounds never go below 1 (R-06-021). No set is
  typed `failure` except on failure-low-risk entries under the same conditions (validator C19).
- Rest values are snapped to Hevy's picker grid: 0, 5 to 120 s in 5 s steps, 135 to 300 s in 15 s steps, nearest value
  with ties to the lower, at most 300 (H-APP-8, PLATFORM-FACTS 4.4).
- D-075 step 1 (Stage 6 P4-01): a `double` track whose entry is held at the heaviest load of a bounded grid with a
  reach range (input `reach`, 4.1) takes that range as its base range, within the rep class's limit; a track of another
  method keeps its range and the slot falls to 2.5's harder variation, else to `START_HELD_AT_MAXIMUM` (2.11).
- Sets: strength main lifts and `perfHeavy` start fixed at `sets.main` (beginner 3, others 4; less
  `mainSetsDelta` when conservative, 2.1); `perfVolume` starts at 3; everything else at `sets.min` (2). Maximum per
  exercise: beginners 4, others 5.
- Every working set carries a range (fixed reps as `{R, R}`); warm-up sets carry `{n, n}`, so an exercise never mixes
  ranged and fixed sets (PLATFORM-FACTS 4.4). Duration types carry seconds and no reps. Effort targets go to the notes,
  never into a routine set (H-RT-6).

### 2.8 Time model (shared with the validator)

```text
work(x)    = 15 + 3 × mid(reps) × sides + (unilateral ? 10 : 0)     sides = 2 if unilateral, else 1
           = mid(seconds) × sides + 15                              (duration types, carries by duration)
           = mid(metres) × pace(x) × sides + 15                     (carries by distance)
             pace(x) = time.alternatingSecPerMetre (3 s/m by default) when x is alternating, else time.carrySecPerMetre (1 s/m)
           top set and back-off sets use their own ranges
single(x)  = transition(x) + 90 × warmupSets(x) + Σ work(x, i) + (sets − 1) × rest(x)
             transition by setup class: low 60, medium 90, high 120 (it also covers the rest after the previous exercise)
pair(a, b) = transition(a) + transition(b) + 90 × (warmupSets(a) + warmupSets(b))
             + sets(a) × (work(a) + 15) + sets(b) × work(b) + (sets(b) − 1) × R
             a is the member with fewer sets (ties: order key), so the last member's timer covers every round
R          = snapRest(max(60, rest(a) − (work(b) + 15), rest(b) − (work(a) + 15)))
session    = 300 (general warm-up, described in the routine note)
             + (health flag ? 300 : 0) (time.cooldownSec: the cool-down the routine note prescribes, D-081)
             + Σ single + Σ pair
fits       ⇔ session ≤ budget
```

`mid(reps)` is the middle of the slot's base range `[lo, hi]` (the generator's prescription; the track's
`base.repRange` later), never the widened top that progression shows for light loads, so neither the generator nor the
validator's C5 ever sees a session grow because a range widened (`DESIGN.md` 8.3). The one exception is a `reps_only`
entry on a `double` track, whose shown range is `[lo, cap]` from week one and never narrows (no load ever makes it
heavier, [PRO 2.2]): its sets are timed at the middle of that shown range, the reps its DO and PROGRESS lines tell the
lifter to do (Stage 6 P8-F01; `layout.mjs` `timedRepRange`, which every estimate calls). The ramp sets the routine
note describes are timed like written ones (`DESIGN.md` 8.5): 2 per region, or 1 at a cap of 30 minutes or less
(D-074). Under the profile's health flag the routine note also prescribes "Cool-down: 5 min easy." (`DESIGN.md` 10.3,
D-069), and the session counts it once at `time.cooldownSec` (300 s, a whole number of minutes, which the note states),
so a flagged plan's sessions fill to the budget less those 5 minutes and the lifter who does the cool-down still ends
within the cap less its margin (D-081, Stage 6 P6L-01). The fill (`layout.mjs` `sessionTime`), the layout's self-check,
`evaluatePlan`, the validator's C5, recalculation's re-fit and time gate and the plan file's minutes read it from one
predicate, `layout.mjs` `routineCooldown(profile)`, passed to `time.mjs` `sessionSec` as the session's `cooldown`.
A carry by distance is timed as a
duration set of `mid(metres) × time.carrySecPerMetre` seconds (default 1 s per metre, a walking pace under load; an
engineering constant to calibrate from logged session times like the others), so a 3 × 40 m farmer's walk works 40 +
15 = 55 s per set. An `alternating` entry (`DESIGN.md` 6a: a walking lunge, which covers its distance in strides that
alternate the legs and is never unilateral, so `sides` is 1) is timed at `time.alternatingSecPerMetre` instead, default
3 s per metre: each stride is one rep of one leg at the model's own `time.secPerRep` (3 s), over the coached long stride
of about 1 m (the long end of the knee slice's 0.8 to 1.0 m build estimate, unverified), with no
`time.unilateralSwitchSec` because the legs alternate within the set. A 15 m set works 15 × 3 + 15 = 60 s and a 30 m
set 105 s, where the walking pace gives 30 s and 45 s; the knee slice's two build readings (about 2 s a step, or its
stride count timed as unilateral reps) put them at 49 to 76 s and 83 to 127 s (`DESIGN.md` 8.1 change 135).

Each member of a pair still gets at least its own prescribed rest (its partner's set and the 15 s changeover count as
rest) and never less than 60 s between its own sets. Hevy's web estimator (45 s per set plus `rest_seconds`, 90 s when
null; PLATFORM-FACTS 4.3) is an indicative cross-check only; this model gives 45 s for an 8-12 set. `recalculate-plan`
can later calibrate the constants from logged `start_time` and `end_time` (§9 "sessions running over the time cap").

### 2.9 G6: allocation

**Modes.** Mode 0: straight sets, default rest. Mode 1: supersets allowed. Mode 2: supersets allowed (if acceptable)
and every rest at the low end of its range. Order: `supersets: no` → [0, 2]; `if_needed` (default) → [0, 1, 2];
`preferred` → [1, 2]. In modes 1 and 2 the time estimate pairs compatible exercises greedily, largest saving first
(ties by the sorted id pair), so every estimate already includes the pairs that the final layout will use.

**Pairs in exercise order** (D-092, R-06-031; §6 "the priority and most demanding lifts go first", §1's priority
order). A pair takes its earlier member's position (2.10 step 2), so its later member comes ahead of every exercise
the order key ranks between the two. Modes 1 and 2 make a pair only when it keeps the order classes
(`layout.mjs` `keepsClassOrder`): each exercise the order key ranks between the members is of the later member's own
order class (2.10 step 1's classes after a focus exercise's promotion), so no pair brings an isolation or trunk
exercise ahead of a compound, or a compound ahead of an anchor. A pair that does is an **out-of-order pair**, made only
by the **escalation modes**: 3 and 4 (mode 1 and mode 2 with out-of-order pairs allowed, every in-order pair still
taken first, so an out-of-order pair only joins exercises no in-order pair took: `pairsFor` `orderFirst`), then 5
and 6 (the same with every pair taken by saving alone, whatever its order: `bySaving`). They run only when the best of
the modes above leaves a floor short, a decision or a focus or assistance muscle below its target (step 5's
`[infeasible, decisions, half-sets below floors, focus half-sets below targets]` not all zero; D-098 amends D-092: a
stated focus ranks above theoretical ordering, §1), in two tiers, the second only while the best plan so far still
leaves a floor, a decision or the focus short; a tier's plan replaces the best only when it is better on `[infeasible,
decisions, half-sets below floors, focus half-sets below targets]`, never for the other targets alone. The time cap
outranks the order (§1), so an out-of-order pair comes into a plan only to settle a floor, a decision or the user's
focus, and each one the plan keeps is reported (`SUPERSET_OUT_OF_ORDER`, 2.11). On the shipped database, an
intermediate's push/pull/legs week of six days at 60 minutes with a quads focus is the escalation's mode 4 since D-098
(quads 18 of a focus target of 20, 15 in mode 2 before), with one reported pair: the legs day's calf raise ahead of
an exercise of an earlier class. `budget.timeMode` names the mode chosen (0 to 6). On the
shipped database (3 levels × goals mass, strength, mass + strength and lean × 9 splits × caps 40, 45, 60 and 75, no
focus, `if_needed`; 432 plans, 1,536 sessions) a pair brought an exercise ahead of one of an earlier class in 509
sessions, none reported; with the in-order modes and the escalation, 333 sessions (383 pairs) keep one, all in
escalated plans and every one reported; the statuses (88 `ok`, 334 `needsDecision`, 10 `infeasible`) are unchanged,
with 12 fewer decision findings (2,841, 8 fewer `VOLUME_BELOW_FLOOR`). Strict order with no escalation cut the `ok`
plans from 96 to 80 in the layout owner's measurement over 336 profiles; pairing out of order by saving alone in the
escalation (no `orderFirst` tier) kept the same statuses with 371 such sessions.

**Compatible pair:** neither is `strengthMain` or a performance-focus exercise; neither is a database-main entry whose
equipment class is in `superset.excludedMainClasses` (`barbell`: the heavy free-weight lifts, such as the squat and
the bench press, which no superset takes in any slot, Iversen 2021); both have fatigue at most
`superset.maxFatigue` (`medium`; the rules file's level, never a literal here); not both high-setup; no primary muscle
of one is a primary or secondary muscle of the other (non-competing); no joint region above
`superset.maxSharedJointStress` (1) in both; co-located (at least one portable, or both at the same station type); for
beginners, two compounds only as `superset.beginnerCompoundPairs` allows: `push_pull_stable_only`, a push and a pull
whose members are both stable, meaning equipment class `machine`, `smith` or `cable`, or database stability `high`
(§6: "antagonist or non-competing supersets"; Iversen 2021 advises machines over free weights for inexperienced
lifters' compound supersets). The validator's C17 checks the competition and safety conditions of this test
(`DESIGN.md` section 9).

For each mode, on a fresh copy of the structure:

1. **Focus room.** For each focus muscle and each session that may train it and has a free slot: if the session has no
   exercise with that muscle as primary whose sets may grow (strength main lifts and `perfHeavy` are fixed), add one
   (reason `focus`) if it passes the admission test (step 3, Open). Without this, the focus muscle has no room left to
   grow in L1 (the volume-first draft found a bench focus stuck at 12 chest sets). Each mode runs it here (`first`),
   on a fresh copy after L0 and LB instead (`after`), and in the kept way below, and picks among them as "Focus and the
   plan without it" says. A performance focus's close variant (2.4 step 8) is placed the same way: beside the lift's
   exposures, else in place of the lift on the `perfVolume` exposure (that slot holds the variant, prescribed as the
   volume exposure), else left out; a later placement wins only when the earlier costs the reference, a decision or a
   floor (R-06-051).

   **Focus and the plan without it** (BRIEF §6 Focus and Balance, §1's order; R-06-047, R-06-048, R-06-010). A plan
   with a focus first allocates a **reference**: the profile without the focus, as this section allocates it (every
   major muscle in priority order to the target of its goal anchor, 2.1 step 3; no focus room; no focus first; the
   order and pairs of 2.10 without a focus exercise's promotion), in the time mode a plan without a focus would take.
   For a muscle focus the reference also has the structure built without the focus (the same split and alternation,
   its rotation slots placed without the focus first, 2.4). For a performance focus (R-06-047, Stage 7 final round) the
   reference is the profile without the focus at all: no locked exposure and no close variant, the alternation and the
   exercise count such a plan takes (2.4 step 2, 2.6), the lift paired like any exercise where the key chooses it; its
   own structure with the
   locks, allocated without the focus's targets (the **practice reference**), is what its kept way grows from and what
   its focus and assistance volume is judged against. A way of serving the focus **breaches** the reference when it
   leaves a muscle outside the focus below a floor the reference meets (`floors`; for a performance focus its own focus
   and assistance muscles too), a focus or assistance muscle below its reference volume (`focus`; the practice
   reference's for a performance focus), or, for a muscle focus, a muscle outside it deeper below a floor the reference
   already misses (a performance focus's assistance floors keep coming first there, Stage 6 P2-02). A performance focus
   also has **practice levels**: level 0 is its structure as built (every anchor the lift fits holds an exposure); while
   the best way of a level takes a floor the reference meets, the next level is tried, its structure built with fewer
   locked exposures (`focus.performanceExposuresPerWeek`, then one; 2.4 step 3), so the practice costs less time. The
   ways are `first`, `after` and the
   **kept way**: from the mode's reference (a performance focus's: its practice reference) with the plan's own targets,
   (a) the **maintenance trim** gives back what
   the reference holds above the targets of the muscles outside the focus (their floors, for a muscle focus), never from
   an exercise that trains a focus or assistance muscle, a pinned or fixed one, below `sets.min` or a muscle below its
   target: whole fill-opened exercises first (their slots free), then single sets, the largest surplus first, each only
   while the trained sessions and passing balance checks hold; (b) where the plan's order (the focus exercise first)
   lengthens a session past the budget, it gives back time one set at a time, first where every muscle keeps its
   reference bound, then only from a focus or assistance muscle (down to the smaller of its floor and its reference
   volume), never from a muscle outside the focus below the smaller of the two, and what still does not fit goes to
   fit-the-minimum; (c) the focus room, L1 and (d) the **focus shift**: while a focus or
   assistance muscle is below its target, `reclaim`'s move (step 3) with other exercises' sets as donors, each donor's
   muscles outside the focus kept at their targets and the other focus and assistance muscles at their floor and
   reference volume, a move standing only when it raises the focus muscles' total; then L2. A mode's plan is the best
   of the ways and placements on `[infeasible, half-sets below the reference's floors, focus half-sets below the
   reference, half-sets deeper below floors the reference misses, decisions, half-sets below floors]`, with the practice
   level right after the half-sets below the reference's floors (so the fullest practice that keeps them wins), then
   the earlier variant placement, then the focus shortfall (ties keep the earlier way and the fuller practice), and the
   modes are chosen on the same rank (step 5): a mode is clean only at level 0. The kept way from the reference's own
   mode keeps the reference by construction unless the plan's order lengthens a session the reference filled: the
   focus exercise put first (2.10 step 1) can break a pair the reference's layout holds (its member with fewer sets
   must lead, `keepsRest`, and an engine pair keeps the order classes), and the time then comes out of the focus
   muscle's sets (b) or, through fit-the-minimum, out of a whole exercise, the focus's own or one a floor needs.
   **The kept way in the reference's order** (R-06-047, R-06-048; D-101): when the chosen plan of a muscle focus still
   takes a floor the reference meets or leaves a focus muscle below its reference volume (no feasible way of any mode
   keeps them), the modes are chosen again with one more way: the kept way in which a session that (b) cannot fit
   within every reference bound keeps the sets it had and the order of the plan without the focus (`plainOrder`: no
   exercise of it is promoted and trunk keeps its class, 2.10 step 1), so it fits as the reference does. The focus
   gives up its freshest slot in that session rather than a floor or its own volume (§6 Focus asks for more volume and
   a better slot, Balance that a focus not crowd out the rest, and §1 puts the cap first), and `FOCUS_LIMITED`
   {muscle} `order` names the session (the validator's info `ORDER_FOCUS_LATE`, C24, names the exercise). A plan that
   only deepens a shortfall the reference already has keeps every focus slot and its focus volume (D-139, the owner's
   answer): the options price the plan without the focus and its `restores` names what the focus costs each such
   muscle (2.12). A limited practice is disclosed by its
   `FOCUS_LIMITED` {entryId} (`exposures`, `wanted`, and `floors`: the floors the fuller practice would take and this
   one keeps).
   **`FOCUS_LIMITED` {muscle}** (trade-off; 2.11) reports, with the muscle's sets and target, each focus or assistance
   muscle the plan holds below its target where a way that cut a floor would have given it more (`floors`: the
   muscles whose floors it keeps: the focus is limited and disclosed rather than taking the floor), each one kept below
   its reference volume (`without`), every one when no way keeps the reference's floors (`takes`: the muscles the plan
   holds below them; the focus exercise's place at the front of its sessions costs time no other muscle can give), and
   each one trained in a session kept in the reference's order (`order`: those sessions). On the shipped database (3
   levels × goals mass, lean, strength, mass + strength × caps 45, 60, 75, 90 × 11 splits: full body 2 to 4,
   upper/lower 4, balanced 2 to 6, push/pull/legs 3 and 6 × the 12 major muscles and the arms; 6,864 muscle-focus
   pairs, each against the plan generated without the focus) no muscle outside the focus loses a floor the plan
   without the focus meets (12 pairs before the kept way in the reference's order) and no focus muscle ends below its
   volume without the focus (32 before, 8 of them `ok` plans whose triceps focus fell below its own floor at 60
   minutes, now `ok` again); 44 plans keep one session each in the reference's order, and a shortfall the plan without
   the focus already has is deepened in 147 muscle instances (151 before). With a bench performance focus (the same
   528 profiles), a muscle whose floor the plan without the focus meets loses it in 70 profiles (108 muscles: 96
   outside the focus in 58 profiles, all for time, and the bench's own chest a set short for the session's direct-set
   cap in 12, intermediate and advanced mass and lean push/pull/legs 3 at 60 to 90 minutes; 18 profiles where that
   plan is `ok`), every one named by `FOCUS_LIMITED` `takes`: the lift's exposures, at the least practice the focus
   keeps, cost the time (rear delts in two full-body or balanced sessions at 90 minutes) or the cap, and the option
   without the focus prices every one (2.12; 16 of them had none before: there the plan without the focus left as many
   decisions, or only the bench's own chest was short).
2. **Fit the minimum.** While a session at its initial sets does not fit: take one set off its costliest fixed main
   lift above 2 (`MAIN_SETS_REDUCED`, tradeoff: §6's "fewer sets"); else drop one rotation or flex exercise, choosing
   by (reason: volume and count 0, loved 0.5 (a loved rotation slot, 2.4 step 8, Stage 6 P4-05), focus 1, an extra
   main-lift slot 1.5 (`strength`, 2.4 step 3), frequency 2,
   coverage 3, neglected 4; then a loved exercise last; then the largest time saving; then the latest created), never one whose removal would leave a major muscle at zero (`COUNT_REDUCED`, decision: "fewer
   exercises"); else `CAP_TOO_SHORT` (decision; the plan is infeasible at this cap). A session it cannot make fit is
   restored to its structure (its drops and main-set cuts undone) and reports `CAP_TOO_SHORT {session}` for that
   session alone, so a hopeless session's drops never thin the other sessions or the cap options.
3. **Water-filling.** Levels in order: **L0** every planned major muscle to its floor; **LB** balance repair; **L1**
   focus muscles to their target; **L2** every muscle to its target. A level repeats passes until one makes no
   progress; a pass visits muscles focus first, then in the rules file's priority order, and gives each muscle below
   the level's goal one action:
   - **Grow:** add one set to the candidate with the smallest key `[primary ? 0 : 1, the muscle's half-sets in that
     session, the exercise's sets, session index, position]` (`position` here and in LB is the exercise's place in its
     session's order-key order, 2.10's key, which no set count changes, not creation order) among exercises that train
     the muscle (directly first;
     indirect growth is allowed: rows do train biceps). A candidate is refused for `sets` (fixed, or at the maximum),
     `ceiling` (any banded muscle of the exercise would pass its ceiling), `session_cap` (a primary muscle would exceed
     `sessionDirectCap`: 6, 10 or 10 direct sets per session), `time` (the session would no longer fit) or, in L1 and L2
     only, `balance` (a steerable T9 check, see LB, would fail by more: its excess `d·x − max(d·(y + slack), n·y)`
     would grow).
   - **Open:** when no set can be added and no refusal was for `ceiling` or `balance`, add a new exercise for the muscle
     (selection key, reason `volume`, initial sets) in a session with a free slot, preferring the session holding the
     least of the muscle, then the fewest exercises, then index. It must pass the **admission test**, which every
     exercise added after the structure passes (focus room, open, top-up): every banded muscle it trains stays within
     its ceiling, none of its primary muscles exceeds `sessionDirectCap` in that session, and the session still fits.
     Open, focus room and top-up add the selection key's top candidate and apply the admission test to it; on refusal
     Open tries the next session in its preference order and the top-up the next muscle, never a lower candidate.
   - **Open beyond the isolation cap** (R-06-009, R-06-048, R-06-010; the lead's rule of Stage 7 round 2: a shortfall
     for want of sets while a session has time and a free slot is a gap of the generator, not a trade-off): a muscle on
     its way to its floor (L0) whose candidates were refused for no `time`, or a focus or assistance muscle on its way
     to its target (L1), that neither Grow nor Open could serve takes one more isolation exercise for it in a session
     with a free slot (the same session order as Open): the selection key's top candidate among the entries only
     `patternCaps.isolationPerPrimary` kept out, under the same admission test (`sessionDirectCap`, every ceiling, the
     time and, in L1, the balance guard). The cap spreads isolation work over sessions; where only one session may
     train the muscle (a beginner's push/pull/legs: calves on the legs day, side delts on the push day) or a focus has
     a curl at its maximum in each pull day, the second exercise is the only way to the floor or the target. A floor
     short for time is left to the floors-before-surpluses moves below, which take surplus sets instead.
   - **Open beyond the count** (R-06-009; the lead's rule of the Stage 7 final round: a floor short for want of sets
     while a session has the time is given the sets or the exercise before a decision): with the engine-chosen count
     only (an agreed count is the user's), a muscle on its way to its floor whose candidates were refused for no `time`
     and that no session with a free slot can open for takes one exercise in a session that holds its count, may train
     the muscle and has the time (the selection key's top candidate, beyond the isolation cap where needed, under the
     same admission test, in Open's session order), as a structural slot: type `rotation`, reason `floor` (the plan's
     `slot.reason`), since the floor is one of §6's rules as coverage, frequency and the neglected areas are. Only a
     session whose every exercise is structural or was opened for a floor can take it (those turn into the same kind
     of slot), so the plan's smallest count, the largest number of structural slots in a session, rises with it, every
     session may hold that count from then on, and the validator's C6 reads the same count. Each way of a mode runs its
     fill within the count first and again with this step only when that leaves a floor short for anything but time;
     the second run is kept only when it ranks better (step 5), so the new exercise's time never costs a floor or a
     decision the count's own plan settles, and a floor the second run served is then short for `time`. On the shipped
     database (176 beginner plans: mass, lean, strength and mass + strength × full body 2, 3 and 4, balanced 2 to 6,
     upper/lower 4, push/pull/legs 3 and 6 × caps 45, 60, 75 and 90) no floor is now short for anything but time; the
     re-audit's triceps 4.5, biceps 4 to 5 and side delts 5.5 at 60 to 90 minutes (cause `sets`) take an exercise beyond
     the count where the session has the time, and are short for time where it costs more than it gives.
   - Otherwise the muscle is **stuck**: each of its candidates records its first failing guard, checked in the order
     `sets`, `ceiling`, `session_cap`, `time`, `balance`, and the muscle's `cause` is the first of `time`, `balance`,
     `ceiling`, `session_cap`, `sets` among them (`no_exercise` when nothing trains it). `session_cap` is the cause of a
     muscle whose sessions are all at `sessionDirectCap` and that no other session can open for, such as a beginner's
     mass target of 8 sets on a muscle trained once a week (cap 6): more training days, not more time, would raise it.
     A muscle still below its floor keeps the cause L0 recorded, and a focus or assistance muscle below its target the
     one L1 recorded, when a later level (stricter guards, no opening beyond the cap) cannot add to it either: a floor
     short for time is not re-labelled `sets` by L2. So `sets` is left only where every session that may train the
     muscle holds its exercise count (or no entry can serve it there); on the shipped database sweep above, no floor and
     no focus or assistance target is short for `sets` while such a session has a free slot (before this change 1,905
     of the 6,048 focus plans had a floor or focus target short for `sets`, room or not; now 504, none with room).
   **L1 balance room** (R-06-048, R-06-010): a focus or assistance muscle that L1 can raise only past a steerable T9
   check (its candidates refused for `balance`) adds one set on the check's other side, on its exercise with the
   fewest sets (then session, position) that passes every guard but balance, or else opens an exercise of that side
   for a banded muscle outside the focus (admission test, fill order, the session with the fewest exercises first), so
   pushing and pulling rise together instead of the focus stopping below its target.
   **LB:** while a T9 check fails and is steerable, add one set to an exercise of its deficient side (the side with
   fewer sets), the one with the fewest sets (then session, position) that passes every guard but balance; stop when
   none can grow. A check is **steerable** when its deficient side is in neither `restrictedSides` nor `emptySides`
   (2.2). Otherwise LB leaves it and the balance guard ignores it, so the healthy side is never cut to match (T9's
   waiver; §6 "keep training everything that is unaffected"); 2.11 reports it.
   **Floors before surpluses** (after L2; Stage 6 P8-F02, `DESIGN.md` 8.1 change 144): a muscle still below its floor
   with the cause `time` takes sets from other exercises of a session where one of its own exercises could take a set
   (the session holding the least of it first): one set at a time, from an exercise that does not train it, is no fixed
   main lift and keeps `sets.min`, whose banded muscles all stay at or above their floors, whose loss leaves every
   checked muscle trained in the sessions it was (`volume.trainedMin`) and fails no balance check that passed; the
   exercise whose banded muscles stand furthest above their targets first, then the larger time saving, then the
   later created; until one of the muscle's exercises there takes a set under every L0 Grow guard. The moves stand only
   when they bring the muscle to its floor (sets are taken to settle a floor decision, never to narrow one); a muscle
   that gave a set and ends below its target takes the cause `time`. So a floor stays short "for time" only when no
   such move fits: the round-robin no longer leaves abs at 15 sets beside arms below their floor in the same session.
4. **Agreed count top-up.** For an agreed count, after the first fill each session below `N` receives exercises for the
   muscles with a positive deficit to target first, then muscles not yet trained directly in that session, then the
   largest relative deficit, at initial sets and only if the exercise passes the admission test; if none does,
   `COUNT_REDUCED` (decision, cause `limits`, or `no_exercise` when there is no candidate). The top-up does not apply
   the balance guard: the agreed count is a stated preference, which §1 ranks above balance, and any imbalance it
   leaves is reported. The fill then runs again without opening.
5. **Score** the mode by `[infeasible, decisions, half-sets below floors, half-sets of the focus and assistance muscles
   below their targets, half-sets below targets]`, where `decisions`
   counts only decisions a time mode can change, leaving out `SPLIT_DOES_NOT_FIT`, `PATTERN_WAIVED`, `MUST_INCLUDE_*`,
   `FOCUS_UNAVAILABLE`, `MUSCLE_NOT_SCHEDULED`, `COUNT_TOO_SMALL` and a balance failure whose deficient side has no pool
   entry, so such a decision never stops a mode from winning at once. The first mode with no decision, no floor
   shortfall and no focus shortfall wins at once (supersets only "when time is short", §6, and a focus below its target
   is time short as a floor is; R-06-048); otherwise the lowest score wins, ties to the earlier mode. The escalation
   modes (3 to 6, "Pairs in exercise order" above) follow, in their tiers, only when that winner leaves a floor short,
   a decision or the focus short (D-098). A plan with a focus ranks its modes with the reference's breaches first
   (`[infeasible, below the reference's floors, practice level, focus below the reference, deeper below floors the
   reference misses, decisions, ...]`, "Focus and the plan without it"): a mode is clean only when it also keeps the
   reference at the full practice, and it escalates while it does not.

**Relax** (on the chosen plan): unpair supersets, smallest saving first, while the session still fits, the
out-of-order pairs of an escalation mode first and then the in-order ones (each group stops at its first pair the cap
needs), so an out-of-order pair stays only where the cap needs it; then restore
default rests in order of (default − current rest) × (sets − 1), largest first, ties by creation order, each kept
only while the session still fits. No superset or short rest survives that the cap does not need, except in a
restructure that holds the volume (input `restructure.holdVolume`, 4.1): it keeps every pair and runs no focus room,
fill or top-up, so the time freed stays as margin (Stage 6 p3 N8). A restructure at the lifter's logged pace (input
`restructure.pace`) fits every session within `budgetSec(cap) / pace` in every step above. These readings of 2.4
step 6 and of this section reproduce 6.10, 6.11 and 6.16 (`DESIGN.md` 16.4 #24).

### 2.10 G7: order and layout

1. **Order key** `[class, −demand, creation order]`, demand = 2 × fatigue + skill. Classes: `perfHeavy` 0; strength main
   lifts 1; the first exercise whose primary muscles include a focus muscle 0.5, or 1.5 when the goals include strength
   and the session has a strength main lift (§6: the focus gets the freshest slot; blends put heavy compounds first);
   anchors and other performance-focus exercises 2; other compounds 3; isolation 4; trunk 5 (4 when abs are the
   focus). A session that allocation keeps in the order of the plan without a muscle focus (2.9, "the kept way in the
   reference's order") promotes no exercise and keeps trunk at 5.
2. **Supersets** (H-APP-8): a pair takes the position of its earlier member; inside it, the member with fewer sets goes
   first; `supersetGroup` is numbered 0, 1, … per session in order of appearance; the first member gets
   `restSeconds: 0` and the last the round rest `R`; members are adjacent; exercises outside pairs get `null` and their
   own rest. An engine pair keeps the order classes (2.9, D-092): its later member comes ahead only of exercises of its
   own class, so the session reads big compounds before isolation and trunk work; an escalation mode's out-of-order
   pair brings its later member ahead of exercises of an earlier class, and each such pair is `SUPERSET_OUT_OF_ORDER`
   (`layout.mjs` `outOfOrderPairs`, read on this layout). A pair the user forces keeps its members as they are.
3. **Warm-up sets** (only when wanted): before the first loaded compound of each region (upper: push or pull side;
   lower: knee or hip side) in order, a `weight_reps` or `bodyweight_weighted` entry, an unloaded compound before it
   taking none and leaving the region open (BRIEF §6 "before the first heavy lift for each body region"; Stage 6
   P1F-04): 2 ramp sets of 8 and 5 reps at 50 % and 70 %, or 3 (8, 5, 3 at 50, 70, 85 %) before a strength main or
   `perfHeavy` lift; typed `warmup`, `{n, n}` ranges, the load module fills the weights. They count in time and in the
   150-set limit, never in volume (H-LM-3, §6). Warm-up assignment uses the order key, which does not depend on sets,
   so it is fixed before the fill. When the routine note describes them instead (`DESIGN.md` 8.5, D-062 as amended by
   D-074), the estimate counts the note's number at the same places, on the Hevy order: 2 per region, or 1 at a cap of
   30 minutes or less (`layout.mjs` `describedRampSets`, `describedRampCount`).
4. **Keys.** Exercise keys are the session key plus the position from 0 (`A0`, `A1`, …) at the build, the `trackKey`
   form that `reconciliation-and-sync.md` stores and the `key` that `strength-and-starting-load.md` returns results
   by. A key is fixed when its slot is created and never renumbered: a reorder keeps every key, and a slot added or
   swapped in later takes the next free index of its session (`DESIGN.md` 6c).

### 2.11 G8: metrics, findings and status

Metrics come from the shared module: weekly direct, indirect and total fractional sets for every muscle (minor ones
too), floor, target, ceiling, class and the sessions where it is trained; balance side sets and ratios; full-body
coverage gaps over every pair of sessions; missing neglected-area work; per-session seconds and total sets including
warm-ups.

| Code | Severity | When |
| --- | --- | --- |
| `VOLUME_BELOW_FLOOR` | decision | a planned major muscle below its floor; carries `cause` (`time`, `balance`, `ceiling`, `session_cap`, `sets` or `no_exercise`, 2.9) |
| `VOLUME_ABOVE_CEILING` | decision | a planned major muscle above its ceiling; only the structure or a pinned override can cause it (cause `structure`), since every set and exercise the fill adds is admitted within the ceilings |
| `VOLUME_BELOW_TARGET` | tradeoff | at least one set below target; carries `cause` (the values of `VOLUME_BELOW_FLOOR`) |
| `FREQUENCY_ONCE` | tradeoff when fewer than `frequency.minSessions` (two) active sessions may train the muscle (the split causes it, §6 "warn"): sessions whose kind allows it (`split.kinds`; a custom session's muscle list) and in which a pool entry with the muscle as a primary is eligible (all its primary muscles allowed there), the count the validator's C9 uses; decision otherwise | trained in fewer than `frequency.minSessions` sessions with two or more days |
| `COVERAGE_GAP` | decision | full body: a pair of sessions leaves a major muscle untrained |
| `NEGLECTED_MISSING` | decision | a neglected area, not opted out, has fewer than `neglectedDirectMin` (2) direct sets (T10) |
| `BALANCE_OUT_OF_TOLERANCE` | decision | a T9 check fails and its deficient side is not restricted; `cause` `no_exercise` when that side has no pool entry, else `limits` |
| `BALANCE_WAIVED` | tradeoff | a T9 check fails and the injury handling restricts its deficient side (T9 "waived", with the reason) |
| `COUNT_TOO_SMALL`, `COUNT_REDUCED`, `CAP_TOO_SHORT` | decision | 2.6, 2.9; a `COUNT_REDUCED` that fit-the-minimum or the top-up recorded is read again against the session's final count when the plan is built (later steps may add exercises back): none at the session's count unless a pinned exercise was dropped, else its `count` is the final one, at most one per session |
| `PATTERN_WAIVED` | decision (full body, slot not injury-restricted) or tradeoff | 2.4 step 5 |
| `MUST_INCLUDE_UNAVAILABLE` (scope `{entryId}`), `MUST_INCLUDE_NO_SLOT` (`{entryId}`), `MUST_INCLUDE_OVER_COUNT` (`{session}`), `FOCUS_UNAVAILABLE`, `SPLIT_DOES_NOT_FIT`, `MUSCLE_NOT_SCHEDULED` (`{muscle}`) | decision | 2.2 to 2.6 |
| `MUSCLE_ZERO` | block | a checked major muscle at zero in a skill-edited plan (`plan-evaluate`), or beside `MUSCLE_NOT_SCHEDULED` for a checked major that a custom layout cannot schedule and nothing else trains (the self-check excuses only that pair, and no decision relaxes it, `DESIGN.md` C7); otherwise the generator's guards never produce it |
| `SUPERSETS_USED`, `REST_SHORTENED`, `MAIN_SETS_REDUCED`, `MUSCLE_EXCUSED`, `FOCUS_LIMITED` | tradeoff | the plan uses them (`FOCUS_LIMITED` scope `{entryId}`: a performance focus's practice, 2.4 step 3, a decision when no anchor takes the lift, params `{exposures, wanted}` and any of `baseline` and `floors` (allocation locked fewer exposures to keep those floors of the plan without the focus, 2.9); scope `{muscle}`: a focus or assistance muscle held back to keep the plan without the focus, 2.9 "Focus and the plan without it", params `{sets, target}` and any of `floors`, `without`, `takes`, `order`) |
| `MAIN_LIFT_LIMITED` | tradeoff | a strength main lift's family is locked in fewer sessions than `strength.mainLiftsPerWeek` because too few sessions allow its lift: scope `{entryId}`, params `{sessions, wanted}` (2.4 step 3; R-06-071) |
| `CARDIO_LIMITED` | tradeoff | high lower-body cardio capped a muscle's goal-anchor position, so its target is lower than the goal alone would set (2.1 step 3) |
| `INJURY_MODIFIED`, `DISLIKED_USED`, `LOVED_NOT_USED`, `DAYS_CAPPED`, `AUTO_COUNT_RAISED`, `HIGH_SKILL_KEPT`, `FREQUENCY_SCHEDULE_ONCE` | info | shown, nothing to decide |
| `START_HELD_AT_MAXIMUM` | tradeoff | an exercise whose start is held at the heaviest load of a bounded grid (input `reach`, D-075) keeps a prescription the reach does not meet (no reach range, a method other than `double`): scope `{session, slot}`, params `{entryId, repsCap, repRange}` (Stage 6 P4-01) |
| `PACE_NOT_MET` | tradeoff | a restructure fitting the logged pace (input `restructure.pace`) cannot bring a session within `budgetSec(cap) / pace` and keeps the cap's budget with its drops: scope `{session}` (Stage 6 p3 N8) |
| `SUPERSET_OUT_OF_ORDER` | tradeoff | an escalation mode's pair (2.9, D-092) brings an exercise ahead of one of an earlier order class: scope `{session, slots}` (the pair's two keys in the Hevy order), params `{slot, entryId, ahead}` (the moved member's key and entry, and the keys of the exercises of an earlier class it now precedes), one per such pair; a pair the user forces is never reported. A skill-edited plan (`plan-evaluate`) keeps each one while the two slots are still one superset next to each other and the moved member still precedes an exercise it was reported ahead of (R-06-031) |

Every finding carries a scope with exactly the keys it names (`{muscle}` for volume and frequency codes and
`CARDIO_LIMITED`, `{group}` for
`NEGLECTED_MISSING`, `{check}` for `BALANCE_*`, `{session, anchor}` for `PATTERN_WAIVED`, `{muscle, pair}` for
`COVERAGE_GAP`, `{session}` for `COUNT_REDUCED`, `{}` for `COUNT_TOO_SMALL` and `CAP_OVERRIDE`). A decision is
`accepted` when `profile.acceptedDecisions` holds the same code and an equal scope (canonical JSON, every key), so
accepting one muscle, session, anchor, balance check or must-include relaxes nothing else. Status: `infeasible` with
`CAP_TOO_SHORT`; else `needsDecision` while any decision is unaccepted (a `block` finding is never accepted); else
`ok`.

### 2.12 G9: options

Computed only when the status is not `ok`, each by one re-run with a changed input: allow supersets (when declined);
the plan without the focus (`{focus: null}`) when a muscle is below its floor and that plan leaves fewer blocking
findings or gives a muscle below its floor more sets, whatever the count of decisions (the focus took a floor that plan
meets: a performance focus may, its own muscles included, D-101; or a muscle focus deepened a shortfall that plan has
too, D-139), with `restores` `[{muscle, sets, withFocus}]` naming each such muscle's sets without the focus and in this
plan, so the cost of the focus is shown; a shortfall the focus does not deepen is not the focus's to answer for; never
recommended, since it drops a stated preference (R-06-047);
for `COUNT_TOO_SMALL` the smallest count, plus either the four-pattern minimum with the gaps accepted (full body, when
the request is below four) or keeping the request with the gaps accepted; otherwise one more exercise per session
alone and with the cap +5 and +10 minutes; and the cap +5, +10 and +15 minutes (on the smallest count when the count
was too small). Each option reports its status, remaining decisions and session minutes.
The recommended option is the `ok` one with the fewest changed inputs, then the smallest cap, among those that keep the
focus. This is §6's "say so and
offer the trade-offs (supersets, fewer sets, fewer exercises)"; the cap still wins unless the user picks an option that
changes it. For `CAP_TOO_SHORT` the cap probes continue in 5-minute steps up to +60 and report `minimumCapMin`.

### 2.13 Core pseudo-code

```js
export function generatePlan(input, db, rules) {           // pure: no clock, no randomness, no I/O
  const ctx = normalize(input, rules, db);                  // G0: levels, flags, targets in half-sets, budget
  const { pool, removed } = buildPool(ctx);                 // G1: first failing reason per entry
  const split = chooseSplit(ctx);                           // G2: table lookup, does-not-fit findings
  let base = null;                                          // G3: four alternation choices, smallest structure wins
  for (const alt of [[true, true], [true, false], [false, true], [false, false]]) {
    const b = buildStructure(ctx, pool, split.kinds, alt);  // anchors, locks, must-includes, rotation by exact solver
    b.key = [max(b.counts), sum(b.counts)];
    if (!base || lexLess(b.key, base.key)) base = b;
  }
  const caps = countCaps(ctx, base);                        // G4: agreed or auto, COUNT_TOO_SMALL
  const ref = ctx.focus ? reference(ctx, base, caps) : null; // the profile without the focus, chosen as below
  let best = null;                                          // each mode: ways first, after, kept; rank by ref breaches
  for (const mode of modesFor(ctx.supersets)) {             // G6
    const p = clone(base.plan); setMode(p, mode);
    focusRoom(p); const ok = fitMinimum(p);                 // (and the room after the floors, kept if it saves one)
    const stuck = ok ? fill(p, caps) : {};                  // L0, LB, L1, L2 with grow / open and guards
    if (ok && ctx.agreedCount) { topUp(p); fill(p, countsOf(p)); }
    const score = [ok ? 0 : 1, decisions(p), floorShortfall(p), focusShortfall(p), targetShortfall(p)];
    if (!best || lexLess(score, best.score)) best = { p, stuck, mode, score };
    if (score[0] === 0 && score[1] === 0 && score[2] === 0 && score[3] === 0) break;
  }                                                         // modes 1, 2 pair in exercise order only (D-092)
  if (best.score[0] || best.score[1] || best.score[2] || best.score[3]) { // a floor, a decision or the focus short (D-098)
    for (const tier of [[3, 4], [5, 6]]) {                  // out-of-order pairs: in-order first, then by saving
      if (clean(best)) break;
      const e = bestOfModes(tier);                          // as the loop above
      if (lexLess(e.score.slice(0, 4), best.score.slice(0, 4))) best = e;
    }
  }
  if (ref && ctx.focus.kind === 'muscle' && takesOrShort(best, ref)) best = chooseAgain(ref); // 2.9: + the kept way in
                                                            // the reference's order (a session keeps its plain order)
  relax(best.p);                                            // unpair (out-of-order first), restore rest, while it fits
  const sessions = layout(best.p);                          // G7: order, superset ids, rests, warm-ups, keys
  const findings = deriveFindings(best, ctx);               // G8: from the final plan only
  return assemble(sessions, metrics(best.p), findings, options(input, findings), removed);   // G9
}
```

### 2.14 How the skill adjusts the baseline, and why the validator has the final say

- **What the skill receives:** the compact plan (sessions, weekly sets per muscle with bands, balance, minutes, the
  findings and options, each exercise's `alternatives` and `because`), never the database (§2).
- **Route 1, inputs (preferred).** Free text becomes profile changes or `overrides` and the generator runs again, so the
  plan stays a pure function of its inputs and a later rebuild keeps the user's nuance: "I hate lunges" → `disliked`;
  "keep hip thrusts on day B" → `overrides.pin {session: B, entryId}`; "no supersets" → `supersets: no`; "make it 50
  minutes" → the cap; "drop the crunches" → `overrides.ban`; "four sets of bench" →
  `overrides.setsDelta {session, entryId, sets}` (fixed sets the fill does not change); "pair curls with pushdowns" →
  `overrides.forcePair`. A pin or force that names an entry outside the pool is refused with its safety reason (§1).
- **Route 2, edits.** The skill may swap an exercise for one of its `alternatives`, change sets or reorder, then run
  `plan-evaluate`, which returns the same metrics, findings and validator verdict for the edited plan. It scores; it
  never edits. A swap keeps its slot, so an entry swapped into an anchor is prescribed for that anchor as the build
  prescribes it: a beginner's loaded compound there stays a linear main lift (2.7, D-091).
- **User decisions.** For each unaccepted decision the skill asks with the options (recommended first, AskUserQuestion)
  and records the answer in `profile.acceptedDecisions` (code, the finding's whole scope, choice, date); the generator
  never sets it. A route-2 `pair` edit or a `forcePair` override is checked by the validator's C17 like any pair:
  competing members, a member the safety conditions of 2.9 exclude (`SUPERSET_HEAVY`: a database-main barbell lift, a
  member above `superset.maxFatigue`, a beginner's unstable compound pair) or a declined superset preference cannot be
  saved without the user's scoped decision, and the skill recommends dropping a `SUPERSET_HEAVY` pair.
- **The validator** (§11) recomputes everything from the plan with the shared metrics module: template resolution
  against the catalog, the pool's safety filter (injury tags and stress limits, must-exclude, equipment), time per
  session against the budget, the agreed or engine-chosen count, bands and the zero rule, frequency, balance, the
  full-body anchors and every-pair coverage when selected, 150 sets per routine including warm-ups, the rest grid,
  superset numbering and adjacency, one rep schema per exercise, notes within budget and loads round in the user's unit.
  An accepted decision relaxes exactly its own check; injury exclusions, equipment, template resolution, the 150-set
  limit and the health constraints are never relaxable. The generator runs the validator on its own output and exits
  with `GENERATOR_SELF_CHECK` if they disagree (a bug, never shown to the user).
- **Save gate.** Every preview re-runs the validator against the current inputs, and the save path refuses a plan
  without a passing stamp that matches both the prescription and the inputs (`planSha256`, `inputsSha256`); any later
  edit, or a changed profile, rules file, database or resolution, invalidates it (§7: "the validator has the final say").
- **`recalculate-plan` reuses the same entry points:** `RESTRUCTURE_SHORTER` (`progression-and-versions.md` 2.13),
  `MOVE` and `DROP_AND_REDISTRIBUTE` (its 2.12) are generator runs with pins for the exercises that continue, and a
  proposed edit is checked with `plan-evaluate`.

### 2.15 Traceability to the question

| Requirement | Mechanism | Check (shared metric, validator) |
| --- | --- | --- |
| Volume bands by experience and focus; focus at the top, maintenance at the bottom; no major muscle at zero | G0 targets; L0 to L2; admission test; drops never zero a muscle | weekly sets vs band (T10); `VOLUME_BELOW_FLOOR`, `VOLUME_ABOVE_CEILING` |
| Twice a week when the schedule allows, warn otherwise | rotation `need` ≥ min(2, eligible sessions) | `FREQUENCY_ONCE` severity by cause |
| Push/pull and knee/hip balance | LB repair, balance guard in L1 and L2, waiver for restricted sides | T9 (integer cross-multiplication); `BALANCE_OUT_OF_TOLERANCE`, `BALANCE_WAIVED` |
| Direct work for neglected areas unless opted out | rotation demand `neglected` | `NEGLECTED_MISSING` |
| Priority lifts first, focus in the freshest slot | order key | order check (validator warning) |
| Time cap with a margin; supersets, fewer sets, fewer exercises; the cap wins | budget; modes; fit-the-minimum ladder; options | session seconds ≤ budget |
| The agreed count | G4, top-up, `COUNT_REDUCED` | exact count per session |
| Full-body rule, including the smallest count that works | anchors; every-pair coverage; exact solver; alternation choice | anchors present; `COVERAGE_GAP` |
| Injury exclusions and modifications | pool filter; injury key; modification ids; +1 RIR | pool recomputed by the validator |
| Preferences | pool (must-exclude), structure (must-include), key (disliked, loved) | must-include present unless recorded |
| Beginner simplicity and stability | skill filter; fit keys; two variants; count max 6; beginner band and effort | golden persona tests |
| Deterministic and testable | 2.0; pure function; stable keys | 6.16 |

## 3. Parameters

All values live in the rules file (§6: tunable without code); the generator's engineering knobs sit in its `generator`
block. "Evidence-dependent" means: evidence-dependent, sourced in the rules file before release.

| Name | Default | Unit | Kind | Rationale |
| --- | --- | --- | --- | --- |
| `volume.bands` | beginner 6-10, intermediate 10-20, advanced 10-20 | fractional sets / muscle / week | Evidence-dependent | §6 starting defaults; beginners stay at 6-10 by D-020 (§1 ranks adherence above theoretical optimality), with the ACSM 2026 stand's "10 or more" kept as the rules record's dissent |
| `volume.returningBandLevel` | beginner | — | Evidence-dependent | First block after a layoff starts low (§6 Recovery); it ends with `RETURN_TO_LEVEL` (2.1 step 1) |
| `bandFloorMultiplier[volumeTier]` (taxonomy T10) | 1 for `large` and `small` until sourced | × band floor | Evidence-dependent: sourced in the rules file | The brief's band as written; the taxonomy design's interim value is 1/2 for `small` (section 9, question 1). One value, read by the generator and the validator |
| `volume.fractional` | direct 1, indirect 0.5 (half-sets 2 and 1) | sets | Evidence-dependent (brief §6 starting value) | Fractional counting (§3 anchors: Pelland et al.) |
| `volume.anchor` | mass 0.5, lean 0.25, strength 0; lean binds, else mass, else strength | position in band | Evidence-dependent (blend rule: engineering) | Lean holds volume "at a recoverable level"; strength adds "fewer, heavier sets" |
| `volume.focusPosition` | 1.0; 0.75 with lean | position | Evidence-dependent | §6 "focus muscles sit at the top" |
| `volume.maintenancePosition` | 0 | position | Brief §6 | "maintenance muscles at the bottom" |
| `volume.perfPrimePosition`, `perfAssistPosition` | 0.75, 0.5 | position | Evidence-dependent | A performance focus is "more frequent practice … plus targeted assistance, not only more sets" |
| `volume.conservative` | anchor 0, focus positions ≤ 0.5, RIR +1; main sets −1 (any reason but returning alone); medical reasons: beginner band, floors × 0.75 | — | Evidence-dependent | §10 flags, returning lifters; a strength-only plan still gets lower volume (R-10-053) |
| `volume.cardioLowerBodyPosition` | 0 | position | Evidence-dependent (heuristic, low) | High lower-body cardio keeps the goal-anchor position of leg muscles at the floor (R-07-070); focus and assistance positions are exempt, and the cap is reported (`CARDIO_LIMITED`) |
| `volume.sessionDirectCap` | beginner 6, intermediate 10, advanced 10 | direct sets / muscle / session | Evidence-dependent | Diminishing returns per session; spreads volume; 10 lets one session reach a trained lifter's weekly floor |
| `volume.trainedHalfSets` (θ) | 2 | half-sets | Engineering (T10 `trainedMin` 1.0, shared with the validator) | One direct or two indirect sets make a session count for frequency and coverage |
| `neglectedDirectMin` | 2 | direct sets / week | Evidence-dependent (T10) | One rotation slot at `sets.min` meets it |
| `taxonomy.major`, priority order | the 12 muscles of 2.0 | — | Engineering (taxonomy design) | Fill and tie order; never coaching weight |
| `taxonomy.neglected` | rear delts, upper back, hamstrings, calves, abs | — | Brief §6 | "commonly neglected areas" |
| `frequency.minSessions` | 2 | sessions / week | Evidence-dependent (brief §6 starting value) | "at least twice a week whenever the schedule allows" |
| `kinds.*.anchors`; `anchorAccepts` | FB knee, hip, push, pull; U push, pull; L and LEGS knee, hip; PUSH push; PULL pull. Knee [{squat, single_leg}], hip [hinge, bridge], push and pull alternating horizontal and vertical | — | Brief §6 (full body); taxonomy design (slots); engineering (others) | The full-body rule's four patterns |
| Coverage rule | every pair of sessions: trained in ≥ S − 1 of S | sessions | Requirement R-06-093 | Sessions are interchangeable (§6) |
| `splits` table | 2.3 | — | Engineering | One documented split per plan type and day count (R-07-048) |
| `splits.maxSessions` | 6 (full_body 7) | sessions | Engineering | One rest day by default; full body may use all seven |
| `perf.exposuresPerWeek` | 2 | sessions | Evidence-dependent | "more frequent practice of that lift" |
| `strength.mainLiftsPerWeek` | squat 2, deadlift 1, bench 2, overhead press 1 | sessions | Evidence-dependent | Main-lift specificity; deadlift fatigue |
| `sets.min`, `sets.max` | 2; beginners 4, others 5 | sets / exercise | Evidence-dependent | Minimum effective exposure; caps per exercise |
| `sets.main`, `sets.perfVolumeStart` | beginners 3, others 4; 3 | sets | Evidence-dependent | "fewer, heavier sets on the main lifts" |
| `rx` table | 2.7 | reps, RIR, s | Evidence-dependent | §6 load and reps, effort, rest |
| `rx.rirCap` | 4 | RIR | Platform fact (H-RD-10) | Hevy's RPE 6 is "4+" |
| `injury.maxStress` | mild 3, moderate 2, severe 1, excluded 0 | stress (0-3) | Evidence-dependent | Worse problems tolerate less load at the region; an excluded area (recent surgery) none |
| `injury.defaultSeverity` | moderate | — | Evidence-dependent | Safe middle when the interview has no severity |
| `injury.severityFactor` | 1, 2, 3 (excluded 3) | — | Evidence-dependent | Ranks variations by load at the reported area |
| `injury.extraRirAtStress` | 2 → +1 RIR | stress | Engineering | §6 "lower the loads" (R-06-103) |
| `beginner.maxSkill` | 2 | skill (1-3) | Evidence-dependent | "simpler and more stable exercises" |
| `beginner.variantsPerSlot` | 2 | entries | Engineering | Stability for beginners, still "vary exercises between sessions" |
| `health.exclude` | skill 3 or fatigue 3; RIR ≥ 2; no failure targets or failure sets (also for minors) | — | Evidence-dependent | §10 keep the plan conservative |
| `superset.maxSharedJointStress` | 1 | stress (0-3) | Evidence-dependent | No pair loads one joint region above low stress in both members |
| `superset.maxFatigue` | medium | fatigue level | Evidence-dependent | No high-fatigue entry is paired |
| `superset.excludedMainClasses` | barbell | equipment classes | Evidence-dependent | Database-main barbell lifts never join a superset (heavy free-weight compounds) |
| `superset.beginnerCompoundPairs` | `push_pull_stable_only` | rule | Evidence-dependent | A beginner's two-compound pair is a push and a pull on stable equipment (machine, Smith, cable or stability high) |
| `generator.loadStepRank` | barbell, EZ bar, plate-loaded and added load 1; machine, assistance and none 2; dumbbell, kettlebell, held plate 3 | rank | Engineering | Finer relative load steps rank first (§5 "loaded in small steps") |
| `patternCaps` | 1 isolation per primary muscle, 2 per compound pattern, per session | entries | Engineering | No stacked calf raises or triple presses; lifted for one more isolation exercise only where a floor or a focus target cannot be served otherwise (2.9 step 3) |
| `musclePreference` | chest [isolation, push_horizontal]; lats [pull_vertical, isolation, pull_horizontal]; upper back [pull_horizontal, isolation]; quads [isolation, {squat, single_leg}]; hamstrings [isolation]; glutes [bridge]; side delts, rear delts, biceps, triceps, calves [isolation]; abs [trunk_flexion, trunk_rotation, trunk_bracing]; a minor muscle that a focus promotes: [isolation], then the compound patterns that allow it as a primary | — | Engineering | Rotation and added exercises prefer lighter isolation work |
| `familiarity.windowWeeks` | 12 | weeks | Engineering | Recent use signals adherence |
| `count.auto.max` | beginner 6, intermediate 8, advanced 9 (raised to the smallest count) | exercises | Engineering | "Beginners get fewer exercises" (R-06-063) |
| `time.generalWarmupSec` | 300 | s | Engineering | Described in the routine note (§6) |
| `time.cooldownSec` | 300 (whole minutes) | s | Engineering | The cool-down the routine note prescribes under the health flag, counted once per session (2.8, D-081) |
| `time.warmupSetSec` | 90 | s | Engineering | 30 s work and 60 s rest per ramp set |
| `time.transitionSec` | low 60, medium 90, high 120 | s | Engineering | Database setup class |
| `time.setOverheadSec`, `secPerRep`, `unilateralSwitchSec`, `changeoverSec` | 15, 3, 10, 15 | s | Engineering (calibrate later) | 45 s for an 8-12 set, matching Hevy's own estimator |
| `time.carrySecPerMetre` | 1 | s/m | Engineering (calibrate later) | A loaded carry by distance as a duration set (2.8) |
| `time.alternatingSecPerMetre` | 3 | s/m | Engineering (calibrate later) | An alternating carry by distance (a walking lunge): one `secPerRep` per stride over a long stride of about 1 m (2.8) |
| `superset.minRoundRestSec` | 60 | s | Evidence-dependent | Floor on the rest between rounds |
| `time.margin` | max(3 min, ceil(5 % of the cap)) | min | Engineering | §6 "a small margin" |
| Rest grid | 0, 5-120 by 5, 135-300 by 15; max 300 | s | Platform fact (H-APP-8, 4.4) | Off-grid values show as "Off" in Hevy |
| `warmupRamp` | 8 and 5 reps at 50 and 70 %; before strength main lifts 8, 5, 3 at 50, 70, 85 % | reps, % | Evidence-dependent | §6 ramp-up sets |
| `balance.slack` | 2 | working sets / week | Engineering (taxonomy T9) | Small plans do not fail on rounding-sized gaps |
| `balance.pushOverPull`, `balance.kneeOverHip` | 5/4 | ratio | Engineering (taxonomy T9) | Press-heavy is the shoulder-unfriendly direction; knee over hip mirrors it (taxonomy design) |
| `balance.pullOverPush`, `balance.hipOverKnee` | 2/1 | ratio | Engineering (taxonomy T9) | §6's neglected-area work adds pull-side and hip-side sets |
| `options.capSteps` | +5, +10, +15 min (to +60 when infeasible); count +1 alone and with +5, +10 | — | Engineering | Prices §6's trade-offs |

## 4. Data structures

Hevy objects keep their snake_case names; engine objects use camelCase. Values below are synthetic.

### 4.1 Generator input (`plans/<plan-id>/generator-input.json`)

```json
{
  "schema": "generator-input/1",
  "asOf": "2026-11-21",
  "versions": { "database": "db-1.0.0", "rules": "rules-1.0.0", "taxonomy": "tax-1.0.0" },
  "profile": {
    "experience": "beginner", "returning": false, "healthFlag": false, "conservative": false,
    "goals": ["mass"],
    "days": 3, "scheduleReliable": true,
    "sessionCapMin": 45,
    "exercisesPerSession": "auto",
    "focus": null,
    "injuries": [ { "region": "knee", "severity": "moderate", "aggravatingTags": ["deep_knee_flexion"], "restrictionTags": [] } ],
    "planType": "full_body", "customSessions": null,
    "equipment": ["barbell", "rack", "bench", "dumbbell", "cable", "leg_press", "leg_curl", "calf_machine"],
    "preferences": { "loved": [], "disliked": [], "mustInclude": [], "mustExclude": [] },
    "warmupSets": false, "supersets": "if_needed",
    "optOuts": [], "excludedMuscles": [],
    "acceptedDecisions": []
  },
  "catalogTemplateIds": ["D04AC939", "C7973E0E", "2B4B7310"],
  "history": { "byEntry": { "rdl_bb": { "sessions12w": 6 } } },
  "overrides": { "ban": [], "pin": [], "setsDelta": [], "forcePair": [], "forbidPair": [] }
}
```

- `focus`: `{"kind": "muscle", "muscles": ["biceps", "triceps"]}` or `{"kind": "performance", "entryId": "bench_bb"}`.
- `customSessions`: `[{"kind": "U"}, {"muscles": ["quads", "hamstrings", "calves"]}]`.
- `acceptedDecisions`: `[{"code": "VOLUME_BELOW_FLOOR", "muscle": "biceps", "choice": "accept", "at": "2026-11-21"}]`,
  `{"code": "COUNT_TOO_SMALL", "choice": "keep"}`, `{"code": "CAP_OVERRIDE", "value": 60}`.
- Injuries, health answers and other personal details stay in this local file only (§10, D-012).
- `history` is the history module's compact summary, never raw workouts (§2); load estimates are the strength module's.
- `restructure` (optional; Stage 6 p3 N8, `DESIGN.md` 8.1 change 148): the modes a recalculation's layout asks for
  when sessions run long. `{"holdVolume": true}` adds no set and no exercise beyond the structure and the pinned set
  counts (`overrides.setsDelta`, which the caller fills with the plan's current sets) and keeps every superset the time
  mode made, so the time a superset or a dropped exercise frees stays as margin; `{"pace": 1.4}` (at least 1, the
  lifter's logged minutes over the estimate) fits every session within `budgetSec(cap) / pace`, and a session whose
  minimum still does not keeps the cap's budget with `PACE_NOT_MET` (trade-off, `{session}`, `{estimatedSec,
  paceBudgetSec, pace}`). Absent at a build. A malformed mode is INPUT_INVALID.
- `reach` (optional; D-075, Stage 6 P4-01, `DESIGN.md` 8.1 change 147): `[{"entryId": "dumbbell_row", "repsCap": 15,
  "repRange": [11, 15]}]`, the starts held at the heaviest load of a bounded grid whose fit is above the range
  (`start.reach`, `repRange` null when no range within the cap meets the effort target there). `generate.mjs` `reachOf`
  gathers them from a run's starting loads; the caller (`plan-generate`, recalculation's layouts) generates again while
  a run's loads add an entry the hints lack. 2.7 and 2.5 read them: a `double` track takes the range as its base range;
  without one a harder variation takes the slot; else `START_HELD_AT_MAXIMUM` (2.11) discloses the trade-off.

**Database fields the generator reads.** From the taxonomy design (its 2.4 and 4.2): `id`, `status`,
`muscles.primary[]`, `muscles.secondary[]`, `movementPattern` (kind, side and slot come from the pattern),
`unilateral`, `liftFamily`, `equipment.requires`, `skill` (`low`, `moderate`, `high`; written 1, 2, 3 in this
document), `joints{region: 0-3}`, `hevy.templateId`, `hevy.type`. For the database design to add: `setup`,
`stability` and `fatigue` (1-3), `tier.hypertrophy`, `tier.strength`, `tags[]` (movement tags for injury matching),
`cautions[{region, modificationId}]`, `failureLowRisk`, `portable`, `station`, `role` (`main` or `accessory`, the
field the progression design reads), `assistance[]`, the optional `alternating` (the carry pace of 2.8), and optional
per-goal coaching defaults. The fixture (Appendix A)
uses short names for the same fields.

**Rules sections read:** `volume`, `frequency`, `kinds`, `anchorAccepts`, `splits`, `strength`, `perf`, `sets`, `rx`,
`time`, `superset`, `balance`, `injury`, `beginner`, `health`, `count`, `musclePreference`, `warmupRamp`, `generator`
(pattern caps, option probes), and from the taxonomy file each muscle's role and volume tier and each pattern's kind,
balance side and full-body slot. A missing key is an input error (`status: error`, the key named); no default is filled
in silently.

### 4.2 Output: the baseline plan (`plans/<plan-id>/baseline.json`; values from example 6.11, arrays trimmed)

```json
{
  "schema": "baseline-plan/1",
  "status": "needsDecision",
  "generator": { "version": "1.0.0", "inputSha256": "…", "rulesVersion": "rules-1.0.0", "databaseVersion": "db-1.0.0" },
  "split": { "planType": "full_body", "kinds": ["FB", "FB", "FB"], "alternation": { "push": true, "pull": true } },
  "exerciseCount": { "mode": "auto", "smallestCount": 6, "perSession": { "A": 6, "B": 6, "C": 6 } },
  "budget": { "capMin": 45, "marginMin": 3, "budgetSec": 2520, "timeMode": 2 },
  "sessions": [ {
    "key": "A", "title": "A - Full Body", "kind": "FB", "estimatedSec": 2520,
    "exercises": [ {
      "key": "A0", "entryId": "rdl_bb", "templateId": "2B4B7310", "templateType": "weight_reps",
      "role": "main", "slot": { "type": "anchor", "anchor": "hip" }, "scheme": "linear",
      "workingSets": 2, "warmupSets": 0, "repRange": { "start": 8, "end": 8 }, "rir": { "min": 2, "max": 3 },
      "backoff": null, "durationSec": null, "restSeconds": 120, "restDefault": 150, "supersetGroup": null,
      "modifications": [], "extraRir": 0,
      "alternatives": ["rdl_db", "hip_thrust_bb", "glute_bridge"], "because": "tier",
      "sets": [ { "type": "normal", "repRange": { "start": 8, "end": 8 } }, { "type": "normal", "repRange": { "start": 8, "end": 8 } } ]
    } ]
  } ],
  "weekly": {
    "muscles": { "biceps": { "direct": 0, "indirect": 10, "sets": 5, "floor": 6, "target": 8, "ceiling": 10, "class": "normal", "trainedIn": ["A", "B", "C"] } },
    "sides": { "push": 11, "pull": 14, "knee": 7, "hip": 8 },
    "balance": { "pushPull": "pass", "kneeHip": "pass" },
    "coverageGaps": [], "neglectedMissing": []
  },
  "findings": [ { "code": "VOLUME_BELOW_FLOOR", "severity": "decision", "muscle": "biceps", "sets": 5, "floor": 6, "cause": "ceiling", "accepted": false } ],
  "options": [ { "label": "7 exercises and cap 55 min", "change": { "exercisesPerSession": 7, "sessionCapMin": 55 },
                 "status": "ok", "decisions": [], "minutes": [50.3, 49.5, 51.9], "recommended": true } ],
  "removed": [ { "entryId": "deadlift_bb", "reason": "beginner_skill" } ],
  "validation": { "passed": false, "blocking": ["VOLUME_BELOW_FLOOR:biceps", "VOLUME_BELOW_FLOOR:triceps"] }
}
```

- `sets` lists warm-up sets first (`{"type": "warmup", "repRange": {n, n}, "loadPct": 50}`), then working sets; for
  `top_backoff` the first working set is the top set and `backoff` holds the back-off range and RIR.
- The payload builder maps an exercise to Hevy's routine exercise: `exercise_template_id`, `superset_id` (=
  `supersetGroup`), `rest_seconds`, `notes` (note module), and `sets[]` with `type`, `rep_range`, `reps: null` and
  `weight_kg` from the starting-load module (H-RT-4, H-RT-5, H-APP-7). Nothing personal enters any Hevy field (D-012).
- The starting-load module's input is `{key, templateId, sets, repRange, rir}` per working-set group
  (`strength-and-starting-load.md` 4.1); its results come back by `key`.
- The plan file (§7) stores this baseline, the input and the overrides, so the exact plan is reproducible.

### 4.3 Evaluate report (`plan-evaluate`)

`{"metrics": {…as weekly…}, "sessions": [{"key": "A", "estimatedSec": 2520}], "findings": […], "validation":
{"passed": false, "blocking": […]}}`: the same shapes, computed for an edited plan.

## 5. Edge cases

| Case | Handling |
| --- | --- |
| One training day | FB; every major muscle must be trained in the one session (coverage with S = 1); instead of a frequency finding, the info `FREQUENCY_SCHEDULE_ONCE` says the schedule allows no more (R-06-015); smallest count 8 in the fixture (6.5) |
| Two full-body days | Every major muscle in both sessions (frequency); smallest count 8 in the fixture (7 and 8) |
| Seven days | Full body: seven sessions; other plan types: six sessions and `DAYS_CAPPED` (one rest day) |
| Plan type does not fit the days (upper/lower on 1 day, push/pull/legs on 1 or 2) | `SPLIT_DOES_NOT_FIT` with the nearest fit generated |
| Chosen split trains a muscle once (PPL on 3 days, U L U) | `FREQUENCY_ONCE` as a tradeoff naming the muscle (§6 "warn the user"); the skill may offer a re-run with full body or more days |
| Agreed count below the full-body minimum | `COUNT_TOO_SMALL` with `smallestCount` and `minimumForPatterns`; plan built at the smallest count; "keep" trims rotation slots but never to a zero major muscle, so it comes with excluding those muscles (the user confirms) and lists the broken rules (6.12) |
| Agreed count that does not fit the cap | `COUNT_REDUCED` per session with the count that fits; options price more time |
| Count above what the bands allow | Added exercises must pass the admission test (every muscle within its ceiling, the session cap, time); if none does, `COUNT_REDUCED` with cause `limits` |
| Structure alone passes a ceiling (a beginner's six or seven full-body sessions at two sets) | `VOLUME_ABOVE_CEILING` (decision, cause `structure`); nothing more is added to that muscle; the skill may suggest fewer sessions, since the generator never changes the training days (6.16) |
| Structure does not fit the cap even at 2 sets | Fewer main sets, then drops in drop order; a drop that would zero a muscle is never made; `CAP_TOO_SHORT` with `minimumCapMin` |
| Very long cap (120 min) | Sets stop at targets; spare time is reported, not filled; relax removes unnecessary supersets |
| Injury removes every option of a full-body slot (severe knee) | `PATTERN_WAIVED` as a tradeoff (all the slot's patterns restricted, T10); the other anchors stay; the knee/hip check is `BALANCE_WAIVED` and the hip side is not cut to match (6.10) |
| Equipment leaves a slot or a balance side empty (bodyweight only) | `PATTERN_WAIVED` and `BALANCE_OUT_OF_TOLERANCE` (cause `no_exercise`) as decisions: nothing restricts the side, so the user chooses (6.10) |
| Injury removes every direct option for a muscle | `MUSCLE_EXCUSED`; counted from indirect work; no floor or coverage demand |
| Loved exercise more stressful at the injured area | The safer variation wins (key component 2); `LOVED_NOT_USED` (info) says why; the user may pin it after the warning |
| Disliked exercise is the only safe option | Used; `DISLIKED_USED` (info) |
| Must-include unsafe or unavailable | Not placed; `MUST_INCLUDE_UNAVAILABLE` (decision) with reason and alternatives (6.2) |
| More must-includes than free slots | Placed (pinned); `MUST_INCLUDE_OVER_COUNT` per session, a decision whose acceptance raises that session's `agreedCount` |
| Must-include of a high-skill lift by a beginner | Kept; `HIGH_SKILL_KEPT` (info) |
| Must-include of a custom exercise not in the database | A transient entry with the user's confirmed anatomy override (pattern and muscles), flagged low confidence, as an extra pinned slot; never an anchor; with a reported injury the user must also confirm each reported region (`clearedRegions`, `DESIGN.md` 8.11); otherwise `MUST_INCLUDE_UNAVAILABLE` |
| Focus muscle is injured or excused | Focus dropped for that muscle with `FOCUS_UNAVAILABLE`; other muscles keep their positions |
| Performance-focus lift excluded | `FOCUS_UNAVAILABLE` offering the closest variant of its lift family; the user picks |
| Two focus muscles and a tight cap | Both get focus room; L1 grows them before others' targets but after every floor, and never at a floor the plan without the focus meets (`FOCUS_LIMITED` when that holds them back, 2.9) |
| Opted-out neglected area or excluded muscle | No band, no direct-work, frequency, coverage or zero check; still counted and reported |
| Supersets declined | Modes 0 and 2 only; no `supersetGroup` anywhere; the option "allow supersets" is priced (6.13) |
| Supersets preferred | Mode 1 first; relax still removes pairs the cap does not need |
| Warm-up sets wanted | Counted in time and the 150-set limit, never in volume; `{n, n}` ranges |
| More than 150 sets in a routine | Blocking (practically unreachable: 9 exercises × 5 sets + warm-ups is under 60) |
| Free account (`is_pro` false) with more than 4 sessions | Generator unaffected; the save path warns (H-LM-4) |
| Unknown or unsupported template type; template missing from the catalog | Removed in the pool (D-015), never a crash |
| Health flag | Skill 3 and fatigue 3 removed; RIR ≥ 2; no failure targets or failure sets; main sets −1; beginner band with floors × 0.75; the skill recommends clearance (§10) |
| Minor (under 18) | As the health flag for exercise choice and effort (no high-skill or high-fatigue lift, RIR ≥ 2, no failure); conservative loads; clearance and supervision advice (§10) |
| Older beginner (65 and over, beginner or returning) | Conservative (medical): beginner band, floors × 0.75, main sets −1, the beginner skill and stability preferences, the strength module's age factor |
| Returning after a layoff | Beginner band, conservative positions and RIR, familiar exercises ranked before tier; loads are the strength module's; after 28 days of use recalculation offers `RETURN_TO_LEVEL`, which ends the flag (2.1 step 1) |
| High lower-body cardio with a legs or glutes focus, or a squat performance focus | The focus and assistance positions are kept; only the class-`normal` leg muscles are capped, each with `CARDIO_LIMITED` (2.1 step 3) |
| A muscle trained in one session a week whose target exceeds `sessionDirectCap` (a beginner's 8 on a cap of 6; an intermediate's 15 on a 2-day upper/lower split) | Grown to the cap, then stuck with cause `session_cap` (`VOLUME_BELOW_TARGET`, or `VOLUME_BELOW_FLOOR` when the floor is above the cap), so the skill can say more days, not more time, would add the volume (2.9) |
| Pounds user | The generator is unit-free; loads and rounding belong to the strength module |
| The owner adopts the "Warm Up" first exercise (PLATFORM-FACTS 4.4, owner decision) | A first `duration` item (built-in 79EF4E4F) whose time replaces the 300 s allowance, outside the count, volume and balance |
| Ties anywhere | Total orders ending in an id (6.16) |
| Invalid input (NaN cap, negative days, unknown muscle in a custom layout) | `status: error` before any work (fail closed) |

## 6. Worked examples (these become unit tests)

Setup unless stated: the fixture database of Appendix A; the defaults of section 3; a commercial gym with every item the
fixture uses (`barbell, rack, bench, dumbbell, cable, leg_press, hack_squat, leg_extension, leg_curl, pec_deck,
chest_press, calf_machine, pullup_bar, assisted_machine`); every fixture template in the catalog; no history; no
injuries; goals mass; supersets `if_needed`; no warm-up sets.

**D-092 (2026-12-07, R-06-031).** Supersets keep the order classes outside an escalation time mode (2.9); 6.11 and 6.14
carry a "Recomputed under D-092" paragraph, and 6.12, whose plan is built at six as 6.11, moves with it; the golden test
holds every figure.

**Figures to recompute (rule changes of 2026-11-25, `DESIGN.md` 8.1 changes 78 and 79).** The reference runs behind
6.11 to 6.16 predate four rule changes: a beginner's two-compound superset needs two stable members
(`push_pull_stable_only`), database-main barbell lifts never join a superset, the intermediate `sessionDirectCap` is 10
(was 8), and `session_cap` is a stuck cause. 6.1 to 6.9 and 6.10's balance arithmetic are unaffected. The fill is
plan-wide, so a changed pair can move any figure of its plan: 6.11 (session B pairs Seated Overhead Press (Dumbbell),
stability 2, with Lat Pulldown (Cable), which a beginner no longer may), the 6.12 plan and 6.13's "allow supersets"
option built from it, 6.10's beginner reference run, and 6.16's tallies are unverified until the generator's test
owner (S4-10T) recomputes them by hand; 6.10's intermediate reference runs and 6.14 (the intermediate cap) and 6.15
(if its session A pairs Bench Press (Barbell)) are re-checked the same way. The rows of 6.6 to 6.8 already follow the
new rules.

**Recomputed under D-091 (2026-12-07).** A beginner's loaded compound anchor lift is now `linear` whatever its
database role (2.7): in persona 1's plan the hack squat, leg press, chest press, rows, dumbbell presses and pulldown
of the anchors are linear at 8 fixed reps, no longer double 8-12, so their sets are timed at 8 reps (39 s a set)
instead of 10 and the fill places sets, pairs and restored rests differently. 6.11 to 6.13 and 6.16's persona 1 cases
carry a "Recomputed under D-091" paragraph, each figure checked by hand with 2.8 and held by the golden tests
(`generator-golden.test.mjs`; `generator-allocate.test.mjs` for 6.16's infeasible case and the fit-the-minimum
scenarios; `generator-evaluate.test.mjs` for the edits of 6.11's plan); 6.16's matrix tallies predate D-091 and are
not recomputed (no test pins them); 6.14 and 6.15 (intermediates) are unaffected. 6.8's rows follow D-091.

### 6.1 Targets (G0)

| Profile | Muscle: class, floor / target / ceiling (half-sets) |
| --- | --- |
| beginner | chest normal 6 / 8 / 10 (12 / 16 / 20) |
| intermediate | chest normal 10 / 15 / 20 (20 / 30 / 40) |
| intermediate, mass + strength, muscle focus biceps and triceps | biceps and triceps focus 10 / 20 / 20; chest maintenance 10 / 10 / 20 |
| intermediate, lean, muscle focus glutes | glutes focus 10 / 17.5 / 20 (10 + 0.75 × 10); quads maintenance 10 / 10 / 20 |
| intermediate, strength only | quads normal 10 / 10 / 20 (anchor 0) |
| advanced, mass + strength, performance focus `bench_bb` | chest focus 10 / 17.5 / 20 (max(0.5, 0.75)); triceps assist 10 / 15 / 20 (max(0.5, 0.5)); lats normal 10 / 15 / 20 |
| returning intermediate, mass | chest normal 6 / 6 / 10 (beginner band, conservative anchor 0) |
| intermediate, lean + mass | chest 10 / 12.5 / 20 (lean binds) |
| beginner, lean | chest 6 / 7 / 10 (6 + 0.25 × 4) |
| intermediate, calves opted out | calves excluded: no band, never "at zero" |

### 6.2 Pool (G1), intermediate unless stated

| Input | Removed (reason) |
| --- | --- |
| shoulder, moderate, aggravating `overhead_press` | `ohp_bb`, `ohp_db` (injury_pattern). `bench_bb` kept (shoulder 2 ≤ 2) with `moderate_grip_controlled_lowering` and +1 RIR |
| shoulder, severe, same tag | adds `bench_bb` and `pull_up` (injury_stress: 2 > 1) |
| knee, moderate, aggravating `deep_knee_flexion` | `bss_db`, `goblet_squat`, `hack_squat`, `leg_press`, `squat_bb` (injury_pattern). Kept: `reverse_lunge_db` (knee 1), `leg_ext` (knee 2 ≤ 2), both leg curls |
| knee, mild, no tags | nothing (mild allows stress 3) |
| beginner | `deadlift_bb` (beginner_skill) |
| beginner, must-include `deadlift_bb` | nothing (kept, `HIGH_SKILL_KEPT`) |
| health flag | `deadlift_bb`, `rdl_bb`, `squat_bb` (health: fatigue 3) |
| home gym `dumbbell, bench` | pool = `bench_db, bss_db, calf_db, cs_row_db, curl_db, db_row, dead_bug, glute_bridge, goblet_squat, hammer_curl, incline_db, lat_raise_db, ohp_db, plank, push_up, rdl_db, rear_fly_db, reverse_lunge_db, skull_db` |
| catalog without D04AC939 | `squat_bb` (template_unavailable) |
| must-include `ohp_bb` with the moderate shoulder | `MUST_INCLUDE_UNAVAILABLE` (decision, reason `injury_pattern`) |

### 6.3 Split (G2)

| Input | Kinds and findings |
| --- | --- |
| balanced 1 / 2 / 3 days | FB / FB FB / FB FB FB |
| balanced 4, reliable / unreliable | U L U L / FB FB FB FB |
| balanced 5 / 6 / 7 | U L PUSH PULL LEGS / PPL ×2 / PPL ×2 + `DAYS_CAPPED` (7 → 6) |
| full_body 7 | FB ×7 |
| upper_lower 1 / 3 | FB + `SPLIT_DOES_NOT_FIT` (nearest FB) / U L U |
| push_pull_legs 2 / 4 / 7 | FB FB + `SPLIT_DOES_NOT_FIT` / PUSH PULL LEGS FB / PPL ×2 + `DAYS_CAPPED` |

### 6.4 Selection keys (2.5)

Key order: lock, injury stress, adjustability (with an injury), disliked, variety, loved, pattern preference, beginner
skill, beginner stability, familiarity (cautious), tier, familiarity, setup, total joint stress, fatigue, skill,
stability, load-step rank, adjustability, id. The fixture has no `adjustments`, and the rows below show the original
thirteen components: the added ones change none of them (hack squat and leg press also tie on total stress 3, fatigue
2, skill 1, stability 3 and the machine rank, so the id still decides).

**Beginner, session A's knee anchor, nothing placed yet:**

| Rank | Entry | Key |
| --- | --- | --- |
| 1 | `hack_squat` | [0,0,0,0,1,0,1,−3,0,0,0,1,"hack_squat"] |
| 2 | `leg_press` | [0,0,0,0,1,0,1,−3,0,0,0,1,"leg_press"] (ties with hack squat until the id) |
| 3 | `goblet_squat` | [0,0,0,0,1,0,1,−2,0,2,0,0,…] |
| 4 | `squat_bb` | [0,0,0,0,1,0,2,−2,0,1,0,2,…] |
| 5 | `bss_db` | [0,0,0,0,1,0,2,−1,0,0,0,0,…] |
| 6 | `reverse_lunge_db` | [0,0,0,0,1,0,2,−1,0,1,0,0,…] |

**Beginner, session B's hip anchor after A took `rdl_bb`:** `rdl_db` [0,0,0,0,1,0,2,−2,0,1,0,0] beats `rdl_bb`
[0,0,0,1,…] on variety. Session C then reuses `rdl_bb` (two variants in use, reuse ranks first): an A, B, A rotation.

**Intermediate, moderate shoulder (aggravating `overhead_press`), loves `bench_bb`, push anchor:** `incline_db`
[0,0,0,0,1,0,0,0,0,0,0,0], `bench_db` (tier upper), `chest_press_m`, `push_up`, `close_grip_bench`, and `bench_bb` last
[0,2,…] (shoulder stress 2 gives 2 × (2 − 1) = 2): the best-tolerated variation wins (R-06-102), and `LOVED_NOT_USED`
says why.

**Intermediate, moderate knee (aggravating `deep_knee_flexion`), loves `leg_ext`, dislikes `reverse_lunge_db`, a quads
slot:** `reverse_lunge_db` [0,0,1,0,1,1,…] beats `leg_ext` [0,2,0,0,0,0,…]: knee stress 1 against 2 decides before
preferences (§1); the plan reports `DISLIKED_USED`.

### 6.5 Structure and the smallest count (G3), beginner, full body

| Sessions | Anchors (alternation kept) | Rotation demands (muscle, slots, allowed sessions, reason) | Assignment | Counts, smallest |
| --- | --- | --- | --- | --- |
| 3 | A `hack_squat, rdl_bb, chest_press_m, cs_row_db`; B `leg_press, rdl_db, ohp_db, lat_pulldown`; C as A | rear delts 1 ABC neglected; calves 2 ABC coverage; abs 2 ABC coverage; side delts 1 AC coverage (B's overhead press trains them) | rear delts A; calves B, C; abs A, B; side delts C | 6, 6, 6 → **6** |
| 3, uniform push | B presses `incline_db` | side delts now need 2 (A, C) | — | 7, 6, 6 → 7, so alternation is kept |
| 4 | A, C horizontal; B, D vertical | rear delts 1 BD; calves 3 ABCD; abs 3 ABCD; chest 1 BD; side delts 1 AC | rear delts B; calves A C D; abs A B C; chest D; side delts A | 7, 6, 6, 6 → **7** |
| 2 | A horizontal, B vertical | rear delts 1 B; calves 2 AB; abs 2 AB; chest 1 B; side delts 1 A | as demanded | 7, 8 → **8** (every combination of alternation also gives 8) |
| 1 | `hack_squat, rdl_bb, chest_press_m, cs_row_db` | rear delts, calves, abs, side delts, 1 each | all in A | **8** |
| 3, moderate shoulder (no overhead press) | all pushes horizontal | side delts 2 (A, C) | — | **7** |
| 3, calves opted out | as row 1 | no calf demand | rear delts A; abs B, C; side delts A | 6, 5, 5 → **6** |

Solver unit cases (base load 4 per session): demands abs 2, calves 2, side delts 2 over four sessions → `K` = 6 (abs
A B, calves C D, side delts A B); abs 3, calves 3, side delts 2 restricted to A and C → `K` = 6 (abs A B D, calves
B C D, side delts A C). The slot-greedy draft's four-session example needs 7 under every-pair coverage, not 6.

### 6.6 Time model (2.8), intermediate unless stated; hand-checked

| Item | Computation | Seconds |
| --- | --- | --- |
| Bench Press (Barbell), 3 × 6-10, rest 150, setup high | 120 + 3 × (15 + 3 × 8) + 2 × 150 | 537 |
| Squat (Barbell) strength main, 4 sets: top 3-5, back-off 5-6, rest 180 | 120 + 27 + 3 × 31.5 + 3 × 180 | 781.5 |
| Lateral Raise (Dumbbell), 3 × 12-20, rest 75 | 60 + 3 × 63 + 2 × 75 | 399 |
| Bulgarian Split Squat (Dumbbell), unilateral, 3 × 6-10 | work 15 + 3 × 8 × 2 + 10 = 73; 60 + 219 + 300 | 579 |
| Plank, 3 × 30-45 s, rest 60 | 60 + 3 × (37.5 + 15) + 2 × 60 | 337.5 |
| Farmers Walk (a toy carry by distance, setup low), 3 × 40 m, rest 90, `time.carrySecPerMetre` 1 | 60 + 3 × (40 × 1 + 15) + 2 × 90 | 405 |
| Walking Lunge (Dumbbell) (an alternating carry by distance, setup low), 3 × 15 m, rest 90, `time.alternatingSecPerMetre` 3 | 60 + 3 × (15 × 3 + 15) + 2 × 90 | 420 |
| Chest Supported Incline Row (Dumbbell), 3 × 6-10 | 60 + 3 × 39 + 2 × 150 | 477 |
| Bicep Curl (Dumbbell), 3 × 10-15, rest 90 | 60 + 3 × 52.5 + 2 × 90 | 397.5 |
| Bench Press (Barbell) with 2 warm-up sets | 537 + 2 × 90 | 717 |
| Pair row (3) + lateral raise (3) | R = snap(max(60, 150 − 78, 75 − 54)) = snap(72) = 70; 60 + 60 + 3 × (39 + 15) + 3 × 63 + 2 × 70 | 611 (straight 876) |
| Pair row (3) + lateral raise (4) | row first; 120 + 3 × 54 + 4 × 63 + 3 × 70 | 744 (straight 1,014) |
| Same pair at low rest (120, 60) | R = max(60, 42, 6) = 60; 120 + 162 + 189 + 2 × 60 | 591 |
| Session: bench, row, lateral raise, curl, straight | 300 + 537 + 477 + 399 + 397.5 | 2,110.5 |
| Same session in mode 1 | pairs bench + row (R 95, saves 365) and lateral raise + curl (R 60, saves 165) | 1,580.5 |

Budgets: 30 min → margin 3 → 1,620 s; 45 → 3 → 2,520; 60 → 3 → 3,420; 75 → 4 → 4,260; 90 → 5 → 5,100. Rest snapping:
3 → 5, 62 → 60, 117 → 115, 127 → 120, 128 → 135, 140 → 135, 142.5 → 135 (tie to the lower), 157 → 150, 310 → 300.

### 6.7 Superset compatibility (2.9)

| Pair | Result | Why |
| --- | --- | --- |
| `bench_db` + `cs_row_db`, intermediate / beginner | yes / no | antagonists, no shared muscle, both portable; a beginner's compound pair needs two stable members, and the dumbbell press has stability 2 |
| `chest_press_m` + `cs_row_db`, beginner | yes | a push and a pull, the machine press guided and the chest-supported row at stability 3 |
| `ohp_db` + `lat_pulldown`, intermediate / beginner | yes / no | for a beginner the seated dumbbell press (stability 2) is not stable |
| `bench_bb` as an intermediate's mass-only push anchor (double, not a strength main lift) + `cs_row_db` | no | a database-main barbell lift (`superset.excludedMainClasses`) |
| `hip_thrust_bb` + `calf_db` | yes | a barbell accessory entry within `superset.maxFatigue`; only database-main barbell lifts are excluded |
| `bench_db` + `pushdown_rope` | no | triceps is the press's secondary |
| `squat_bb` + `lat_pulldown` | no | squat fatigue 3, above `superset.maxFatigue`, and a database-main barbell lift |
| `lat_raise_db` + `face_pull` | yes | side and rear delts are separate muscles |
| `leg_ext` + `leg_curl_seated` | no | two stations, neither portable (a combined machine would share a station in the database) |
| `oh_ext_cable` + `skull_db` | no | same primary; elbow stress 2 in both |
| `incline_db` + `leg_press`, intermediate / beginner | yes / no | beginners pair two compounds only as push and pull |
| `curl_db` + `pushdown_rope` | yes | non-competing, one portable |
| `bench_bb` as a strength main lift + `cs_row_db` | no | strength main lifts are never paired |

### 6.8 Prescriptions (G5)

| Input | Result |
| --- | --- |
| beginner, `rdl_bb` (database role main) as an anchor | linear, 8 (fixed), RIR 2-3, rest 150 / 120 |
| beginner, `bench_bb` in an added (non-anchor) slot | linear 8, rest 150 (low 120); with a strength goal linear 5, rest 180 |
| beginner, `leg_press` (accessory, `weight_reps`, compound pattern) as an anchor / in a rotation slot | linear, 8 (fixed), RIR 2-3, rest 150 / 120 (D-091: a compound anchor lift) / double, 8-12, RIR 2-3 |
| beginner, `glute_bridge` (`reps_only`) as the hip anchor | double (an unloaded anchor stays double) |
| beginner, strength goal, `squat_bb` locked | linear, 5, RIR 2-3, rest 180 |
| intermediate, mass + strength, `squat_bb` locked | top set 3-5 RIR 1-2, back-off 5-6 RIR 2-3, rest 180 |
| intermediate, mass + strength, `rdl_bb` as an unlocked anchor / mass only | top set and back-off, rest 180 / double 6-10, rest 150 |
| intermediate, mass, performance focus `bench_bb`: `perfHeavy` / `perfVolume` | top set and back-off, rest 180 / double 6-10, rest 150 |
| intermediate, strength, `close_grip_bench` (accessory) / `pull_up` (`reps_only`) | double 6-10 / double 6-10 |
| intermediate, mass + strength, no barbell available: a database-main Smith machine bench (a toy `weight_reps` entry of class `smith`, lift bench) locked as a strength main lift | top set 3-5 RIR 1-2, back-off 5-6 RIR 2-3, rest 180 (`top_backoff` takes every database-main `weight_reps` lift, so C18's strength range holds) |
| intermediate, `incline_db` | double 6-10, RIR 1-2, rest 150 / 120 |
| intermediate, `curl_db` (failure-low-risk) / `skull_db` (not) | 10-15, RIR 0-2 / 1-2, rest 90 / 60 |
| intermediate, `lat_raise_db` | small: 12-20, RIR 0-2, rest 75 / 60 |
| intermediate, `plank` | duration 30-45 s, rest 60 |
| intermediate, moderate shoulder, `bench_bb` as a compound | 6-10, RIR 2-3 (+1 at shoulder stress 2) |
| returning intermediate, `incline_db` | 6-10, RIR 2-3 (+1 conservative) |
| health flag, `curl_db` | 10-15, RIR 2-3 (no failure; +1; at least 2) |

### 6.9 Water-filling with the time guard (G6), hand-checked

Test rules: majors `quads, hamstrings, chest, upper_back` (that priority), beginner band 4-8 (half-sets 8 / 12 / 16),
two sessions, no opening (each session full at three exercises). A: `leg_press`, `bench_db`, `cs_row_db`; B:
`leg_curl_seated`, `incline_db`, `cable_row`; all at 2 sets. Start: A 1,230 s, B 1,215 s (one compound set adds
45 + 150 = 195 s; a leg-curl set adds 52.5 + 90 = 142.5 s).

Cap 35 min (budget 1,920 s):

| Step | Action | Result |
| --- | --- | --- |
| L0 quads | + `leg_press` (A) | 3 sets, quads 3, A 1,425 |
| L0 hamstrings | + `leg_curl_seated` (B) | 3 sets, hamstrings 3, B 1,357.5 |
| L0 quads | + `leg_press` (A) | 4 sets, quads 4, A 1,620 |
| L0 hamstrings | + `leg_curl_seated` (B) | 4 sets, hamstrings 4, B 1,500 |
| L2 quads, hamstrings | stuck (`sets`: beginner maximum 4) | — |
| L2 chest | + `bench_db` (A: chest 4 half-sets in A, tie with B, A has the lower index) | chest 5, A 1,815 |
| L2 upper back | A's row would make 2,010 > 1,920; + `cable_row` (B) | upper back 5, B 1,695 |
| L2 chest | + `incline_db` (B now holds less chest than A) | chest 6, B 1,890 |
| L2 upper back | stuck (`time` in both sessions) | — |

End: quads 4, hamstrings 4, chest 6, upper back 5 sets; `VOLUME_BELOW_TARGET` quads and hamstrings (cause `sets`),
upper back (cause `time`). Cap 30 min (budget 1,620 s): the same four L0 steps, then chest and upper back are stuck
on `time`; A 1,620 s, B 1,500 s.

### 6.10 Balance (taxonomy T9, integer cross-multiplication)

`ok(x over y, [n, d]) ⇔ d·x ≤ max(d·(y + 2), n·y)`, with [5, 4] for push over pull and knee over hip and [2, 1] for
pull over push and hip over knee; both directions must hold.

| Push, pull | Result | Knee, hip | Result |
| --- | --- | --- | --- |
| 11, 14 (6.11) | pass: 44 ≤ max(64, 70); 14 ≤ max(13, 22) | 7, 8 (6.11) | pass: 28 ≤ max(40, 40); 8 ≤ max(9, 14) |
| 14, 25 (6.14) | pass: 25 ≤ max(16, 28) | 14, 18 (6.14) | pass: 18 ≤ max(16, 28) |
| 12, 8 | fail: 48 > max(40, 40); pull needs 10 | 12, 8 | fail the same way; hip needs 10 |
| 15, 12 / 16, 12 | pass: 60 ≤ max(56, 60) / fail: 64 > 60 | 6, 9 | pass: 9 ≤ max(8, 12) |
| 8, 6 / 9, 6 | pass on the slack: 32 ≤ max(32, 30) / fail: 36 > 32 | 6, 13 | fail: 13 > max(8, 12); knee needs 7 |
| 12, 25 | fail: 25 > max(14, 24); push needs 13 | 13, 13 | pass |
| 2, 0 / 0, 4 | pass on the slack (the zero check catches no pulling) / fail: 4 > max(2, 0) | 0, 0 | n/a |

The cases 15/12, 16/12, 8/6, 9/6, 12/25, 2/0 and knee 6/hip 13 are the taxonomy design's own E3 rows, so the two
modules are tested against the same table.

**Steering and the waiver (reference runs, commercial gym unless stated).**

| Profile | Sides (push, pull, knee, hip) | Balance and slot findings | Outcome |
| --- | --- | --- | --- |
| Intermediate, mass, 4 days (U L U L), 60 min, severe knee aggravated by lunges (every knee entry removed by the injury) | 15, 25, 0, 22 | `PATTERN_WAIVED` knee in B and D (tradeoff); `MUSCLE_EXCUSED` quads; `BALANCE_WAIVED` knee (tradeoff, reason `injury`) | `ok`; hamstrings 17 and glutes 15 at or above target: the healthy side is not cut to match; 56.5 / 56.9 / 56.8 / 55.1 min |
| Beginner, full body, 3 days, 45 min, same knee | 12, 14, 0, 10 | `PATTERN_WAIVED` knee in A, B, C (tradeoff, reason `injury`: both `squat` and `single_leg` restricted); `BALANCE_WAIVED` knee | `needsDecision` only for glutes and biceps floors |
| Intermediate, full body, 3 days, 45 min, bodyweight only (no equipment) | 14, 0, 0, 14 | `PATTERN_WAIVED` knee and pull in every session (decisions, reason `no_exercise`); `BALANCE_OUT_OF_TOLERANCE` pull and knee (decisions, cause `no_exercise`) | `needsDecision`: nothing restricts those sides, so the user chooses (more equipment, or accept) |

### 6.11 Persona 1, end to end (golden test)

Beginner, no history, mass, 3 days, reliable, 45-minute cap, full body, "you decide", supersets acceptable, no warm-up
sets. Structure as 6.5 row 1; time mode 2 (straight sets and supersets alone leave floors short). **To recompute**
(section 6's note): session B's SS2 pair is no longer allowed for a beginner, so the figures below are the earlier
rules' and are unverified under the current ones.

| Session (estimate) | Exercises in order (sets × reps, RIR 2-3 everywhere; rest in s; SS = superset group) |
| --- | --- |
| A (2,520 s, 42.0 min) | Romanian Deadlift (Barbell) 2 × 8, linear, rest 120 · Hack Squat (Machine) 2 × 8-12, 120 · SS0 Chest Supported Incline Row (Dumbbell) 3 × 8-12 (0) + Chest Press (Machine) 4 × 8-12 (90) · SS1 Face Pull 4 × 12-20 (0) + Cable Crunch 4 × 10-15 (60) |
| B (2,509.5 s, 41.8 min) | SS0 Romanian Deadlift (Dumbbell) 4 × 8-12 (0) + Standing Calf Raise (Machine) 4 × 12-20 (70) · SS1 Leg Press (Machine) 3 × 8-12 (0) + Dead Bug 3 × 10-15 (60) · SS2 Seated Overhead Press (Dumbbell) 4 × 8-12 (0) + Lat Pulldown (Cable) 4 × 8-12 (60) |
| C (2,506 s, 41.8 min) | Romanian Deadlift (Barbell) 2 × 8, linear, 120 · SS0 Hack Squat (Machine) 2 × 8-12 (0) + Standing Calf Raise (Dumbbell) 3 × 12-20 (60) · SS1 Chest Press (Machine) 3 × 8-12 (0) + Chest Supported Incline Row (Dumbbell) 3 × 8-12 (60) · Lateral Raise (Cable) 4 × 12-20, 60 |

Hand check of A: RDL 120 + 2 × 39 + 120 = 318; hack squat 90 + 2 × 45 + 120 = 300; pair 1 (row first, R =
snap(max(60, 90, 90)) = 90) 60 + 90 + 3 × 60 + 4 × 45 + 3 × 90 = 780; pair 2 (face pull work 63, crunch 52.5, R 60)
60 + 60 + 4 × 78 + 4 × 52.5 + 3 × 60 = 822; total 300 + 318 + 300 + 780 + 822 = **2,520** = the budget. B: 300 + 852 +
607.5 + 750 = **2,509.5**. C: 300 + 318 + 579 + 585 + 724 (unilateral cable raise, work 121) = **2,506**.

Weekly fractional sets (direct / indirect sets; band 6 / 8 / 10):

| Muscle | Sets | Muscle | Sets | Muscle | Sets |
| --- | --- | --- | --- | --- | --- |
| quads | 7 (7 / 0), ABC | upper back | 10 (6 / 8), ABC | abs | 7 (7 / 0), AB |
| hamstrings | 8 (8 / 0), ABC | lats | 7 (4 / 6), ABC | side delts | 6 (4 / 4), BC |
| glutes | 7.5 (0 / 15), ABC | rear delts | 7 (4 / 6), AC | triceps | 5.5 (0 / 11), ABC |
| chest | 7 (7 / 0), AC | calves | 7 (7 / 0), BC | biceps | 5 (0 / 10), ABC |

Minor: front delts 7.5, adductors 5.5, erectors 4. Balance (T9): push 11, pull 14, knee 7, hip 8, both pass (6.10).
No coverage gap; every neglected area has direct work. Findings: `VOLUME_BELOW_FLOOR` triceps 5.5 (cause `time`) and
biceps 5 (cause `ceiling`: more rowing would pass the upper-back ceiling), both decisions; `VOLUME_BELOW_TARGET` quads,
chest, calves, abs (time), lats, rear delts (ceiling), side delts (sets); `SUPERSETS_USED` and `REST_SHORTENED` in every
session. Status `needsDecision`.

Options (re-runs): 7 exercises → `COUNT_REDUCED` in A and C; 7 exercises and 50 min → `COUNT_REDUCED` in A, biceps 5;
**7 exercises and 55 min → `ok`, 50.3 / 49.5 / 51.9 min (recommended)**; cap 50, 55 or 60 min alone → biceps still 5
(the six-exercise structure leaves no slot for direct arm work, so no cap clears it). Accepting the two floors
(`acceptedDecisions` for biceps and triceps) makes the same plan `ok`; accepting only triceps leaves `needsDecision`.

**Recomputed under D-092** (R-06-031, 2026-12-07), on the working tree that also holds D-091 (a beginner's loaded
compound anchor lift linear at 8 fixed reps); the golden test `generator-golden.test.mjs` 6.11 holds the table and its
hand check, at 51 minutes (45 plus the described ramp sets, D-062). Pairs keep the order classes, and persona 1's
in-order modes leave floors short, so the escalation's mode 4 wins: A pairs the machine press with the row (R 65) and
the face pull with the cable crunch (R 60); B runs the dumbbell RDL, the leg press, the pulldown and the dead bug as
straight sets and pairs the dumbbell shoulder press 4 with the machine calf raise 4 (R 60), which comes ahead of the
pulldown, the plan's one out-of-order pair (`SUPERSET_OUT_OF_ORDER {session: B, slots: [B2, B3]}`, ahead `[B4]`); C pairs
the press with the row and the dumbbell calf raise 3 with the cable lateral raise 4 (R 60), in order. Sessions 2,866,
2,880 and 2,873 s (2,506, 2,520 and 2,513 before the 360 s of described ramp sets). Weekly: quads 7, hamstrings 6,
glutes 6.5, chest 6, upper back 10, lats 7, rear delts 7, calves 7, abs 6, side delts 6 (at the floor), triceps 5
(`VOLUME_BELOW_FLOOR`, time) and biceps 5 (`VOLUME_BELOW_FLOOR`, ceiling); sides push 10, pull 14, knee 7, hip 6. The
pairs that ran the dead bug and the calf raises ahead of anchors (B and C above) are gone.

**Recomputed under D-091** (2026-12-07; the golden test holds each figure, at 51 minutes). The four anchors of each
session (the RDLs, the hack squat and the leg press, the presses, the row and the pulldown) are linear at 8 fixed reps;
the face pull, the cable crunch, the calf raises, the dead bug and the cable lateral raise keep double progression.
A's barbell RDL runs at its low rest of 120 s: the relax pass restores the largest restoration first, the hack squat's
2 × 30 s (A at 2,866 s), and the RDL's 30 s more would pass the 2,880 s budget. Options: 7 exercises and 56 min (the
cap step from 51) → `ok`, recommended, at 51.3 / 51.2 / 52.1 min (3,080, 3,074 and 3,128 s, time mode 5: A pairs the
hack squat 2 with the hammer curl 2 (R 80), the press 4 with the row 4 (R 95) and the face pull with the crunch; B the
leg press 3 with the dead bug 3, the shoulder press 4 with the machine calf raise 4 and the pulldown 3 with the
dumbbell lateral raise 3 (R 70); C runs the RDL, the hack squat 3 and the curl 2 straight and pairs the press 4 with
the dumbbell calf raise 4 and the row 2 with the cable lateral raise 2); a longer cap alone leaves biceps at 5.

**Recomputed for the Stage 7 final round** (R-06-009, the lead's rule: a floor short for want of sets while a session
has the time takes an exercise beyond the engine-chosen count before a decision; 2.6 and 2.9 step 3, "Open beyond the
count"; the golden test holds each figure and its hand check, at 51 minutes). Biceps, whose rows and pulldown stop at
upper back's ceiling, take a dumbbell curl 2 × 10-15 beyond the beginner's count of six in A (slot `rotation`, reason
`floor`), so the smallest count is 7 (`AUTO_COUNT_RAISED {autoMax: 6, smallestCount: 7}`), the counts 7, 6 and 6. A:
the barbell RDL 2 and the hack squat 2 at their low 120 s, the press 3 paired with the row 3 (R 65), the face pull 4,
the curl 2 and the cable crunch 3 straight (the relax pass unpairs the face pull and the crunch: A fits without the
pair), 2,879.5 s; B: the dumbbell RDL 2, the leg press 2, the shoulder press 4 paired with the machine calf raise 4
(R 60, the out-of-order pair as before), the pulldown 3 and the dead bug 3, 2,856 s; C unchanged, 2,873 s. Weekly:
quads 6, hamstrings 6, glutes 6, chest 6, upper back 9.5, lats 6, rear delts 7, calves 7, abs 6, side delts 6, triceps
5 (`VOLUME_BELOW_FLOOR`, time, the one decision) and biceps 6.5 (the curl 2 and 9 indirect sets); sides push 10, pull
13, knee 6, hip 6. Options: the cap of 56 minutes alone is `ok` and recommended, at 52.9 / 52.8 / 52.9 min (3,172.5,
3,168 and 3,175 s, time mode 4); 8 exercises (one more than the largest session) leave `COUNT_REDUCED`; accepting the
triceps floor makes the same plan `ok`. With an agreed count of six (an agreed count is the user's; 6.12 builds its
count of three there) the plan is still the six-exercise one above.

### 6.12 Persona 1 with an agreed count of 3 (golden test)

`COUNT_TOO_SMALL {requested: 3, smallestCount: 6, minimumForPatterns: 4}` (decision); the plan is built at six, the same
as 6.11. Options: 6 exercises → only the arm floors remain; 4 exercises with the gaps accepted → calves and abs at
zero, which the never-zero guard allows only if the user confirms excluding calves and abs (`excludedMuscles`, which
also drops their neglected groups); with that confirmation the same structure gives side delts 2, rear delts 4,
`FREQUENCY_ONCE` and `COVERAGE_GAP` for side delts and `NEGLECTED_MISSING` for rear delts (36.7 / 36.0 / 39.8 min),
and without it the option is not offered; 6 exercises and 50, 55 or 60 min → biceps
5.

**Recomputed under D-091** (2026-12-07; the golden test holds each figure). "Keep 4" with calves and abs excluded:
side delts 2, rear delts 4 and the same findings, at 2,511, 2,817 and 2,877 s with the described ramp sets (41.9 /
47.0 / 48.0 min at 51; 35.9 / 41.0 / 42.0 min before them): A the barbell RDL 3, the hack squat 3 and the press 4
paired with the row 4 (R 95); B the dumbbell RDL 3, the leg press 2, the shoulder press 4 and the pulldown 4; C the
barbell RDL 2, the hack squat 3, the press 4 and the row 4, straight.

### 6.13 Persona 1 with supersets declined (golden test)

Modes 0 and 2 only; time mode 2 (low-end rest); no superset anywhere; sessions 41.9, 42.0 and 42.0 min. Below floor:
chest 5, lats 5.5, abs 5, side delts 4.5, triceps 4, biceps 4. Options: allow supersets → the 6.11 plan (arm floors
only); cap 50 → side delts 5.5, triceps 5, biceps 4.5; cap 55 or 60 → biceps 5 only.

**Recomputed under D-091** (2026-12-07; the golden test holds each figure, at 51 minutes). Time mode 2; sessions
2,866.5, 2,862 and 2,880 s with the described ramp sets (47.8 / 47.7 / 48.0 min; 41.8 / 41.7 / 42.0 min before them).
Below floor: abs 5, side delts 4, triceps 4, biceps 4.5, rear delts 5.5; chest at its floor of 6, lats 6.5, calves 6.
Allowing supersets still gives the 6.11 plan.

**Recomputed for the Stage 7 final round** (R-06-009). At 51 minutes the plan is unchanged; every floor it leaves short
is short for time (biceps were `ceiling` before: the curl beyond the count costs more time than it gives there).
Allowing supersets gives the recomputed 6.11 plan (the triceps floor alone). Cap 56: side delts 5.5, triceps 5 and
biceps 4.5 below floor, for time; caps 61 and 66: `ok`, with the biceps floor's curl beyond the count (biceps 5 for
`ceiling` before).

### 6.14 Persona 2 shape (golden test)

Intermediate, mass + strength, performance focus `bench_bb`, moderate shoulder aggravated by overhead pressing, 4 days
(balanced → U L U L), 75 minutes (budget 4,260 s), "you decide", warm-up sets wanted. `ohp_bb` and `ohp_db` removed
(injury_pattern); push anchors fixed to horizontal by the focus. A: Bench Press (Barbell) `perfHeavy` 4 sets (one top
set 3-5 at RIR 2-3, three back-off sets 5-6 at RIR 3-4, both +1 for shoulder stress 2), 3 warm-up sets, first in the
session, with `moderate_grip_controlled_lowering`. C: Bench Press (Barbell) `perfVolume` 5 × 6-10 with 2 warm-up sets.
B: Deadlift (Barbell) and Squat (Barbell) strength main lifts (top set and back-off); D: Squat (Barbell) again with
Romanian Deadlift (Barbell), also top set and back-off (a database-main barbell lift under a strength goal, 5 sets),
then Hip Thrust (Barbell) 5 × 6-10 paired with Standing Calf Raise (Dumbbell) 5 × 12-20 (round rest 70) and Leg
Extension (Machine) 4 × 10-15 paired with Plank 4 × 30-45 s (60). Sessions 70.7, 70.6, 70.6 and 70.0 min (4,243,
4,236.5, 4,237 and 4,199.5 s). Weekly: chest 14 of a focus target 17.5 (time), triceps 11.5 (assist target 15), side
delts 9 against a floor of 10 (the only decision), rear delts 10.5, calves 10, abs 14 of 15 (time), glutes 17.5,
hamstrings 15.5. Sides: push 14, pull 25, knee 14, hip 18; both T9 checks pass (6.10). The push side is in
`restrictedSides` (the injury removed both overhead presses), so a pull-over-push failure would have been waived, not
repaired with more pressing. Recommended option: cap 80 min → `ok` (75.2 / 72.1 / 75.4 / 75.4).

**Recomputed under D-092** (R-06-031, 2026-12-07; the golden test `generator-golden.test.mjs` 6.14 holds the figures
and their hand check, on the Stage 6 and 7 rules as well): pairs keep the order classes, and persona 2 meets every
floor in exercise order, so time mode 2 holds and nothing escalates (no `SUPERSET_OUT_OF_ORDER`; the plan before the
change paired A's cable crunch ahead of its rows and C's face pull ahead of its cable row). A: the heavy bench, the
close-grip bench (`close_grip_bench`, `perfVariant`) 2 × 6-10, `cs_row_db` 5, then `db_row` 5 paired with
`lat_raise_cable` 5 (round rest 60), `cable_crunch` 2. D: squat and RDL (top set and back-off, 4 sets), `hip_thrust_bb`
3 paired with `calf_db` 5 (round rest 70), `leg_curl_seated` 4, `leg_ext` 3 and `plank` 3, each at 60 s. Sessions 69.7, 69.2, 70.0 and 70.9 min (4,184.5, 4,154, 4,202.5 and 4,255 s). Weekly: chest 15 of a
focus target 17.5 (`VOLUME_BELOW_TARGET`, time: only a floor or a decision opens the escalation, so the focus takes no
out-of-order pair), triceps 11.5 (assist target 15), side delts 10 at their floor, rear delts 10, calves 10, abs 10,
glutes 15, hamstrings 15.5. Sides: push 15, pull 20, knee 13, hip 17; both pass. Status `ok`, no option priced.

**Recomputed for the Stage 7 final round** (D-098; the golden test holds the figures and their hand check). Chest at 15
of its focus target in the in-order modes now opens the escalation, and its mode 4 (low rests, in-order pairs first)
wins; the relax pass unpairs every out-of-order pair the cap does not need, so none is kept or reported. A and B are
unchanged (4,184.5 and 4,154 s). C: the volume bench 5, the pulldown 5 with the face pull 5 (R 70), the dumbbell raise 5
with the pushdown 5 (R 60), the curl 3 leading the cable fly 4 at their low 60 s (R 60) and a dumbbell skull crusher 2,
4,240 s. D: squat and RDL (top set and back-off, 4 sets), the hip thrust 3 with the dumbbell calf raise 5 (R 60 at the
low rests), the seated leg curl 5 and the leg extension 3 with the plank 3 (R 60), 4,252.5 s. Weekly: chest 15 of 17.5
(time), triceps 13.5 of the assist target 15 (11.5 before), hamstrings 16.5; the rest as above. Sides push 15, pull 20,
knee 13, hip 18. `FOCUS_LIMITED` {muscle} for chest alone (`floors` rear delts); status `ok`. Judged against the
plan without the focus at all (2.9), the practice keeps both exposures and the close variant here.

### 6.15 Persona 3 shape (golden test, `ok`)

Advanced, lean, 5 days (balanced → U L PUSH PULL LEGS), 60 minutes, moderate knee aggravated by deep knee flexion.
Removed: `bss_db`, `goblet_squat`, `hack_squat`, `leg_press`, `squat_bb`; knee anchors use `reverse_lunge_db`. Time
mode 1 (supersets in A and B), sessions 56.2, 52.8, 56.0, 54.1 and 54.7 min. Every major muscle at or above its floor
(lean targets 12.5); calves and side delts 10 (`VOLUME_BELOW_TARGET`, cause `sets`: two sessions × 5 sets); sides push
14, pull 22, knee 13, hip 13, both T9 checks pass. Status `ok`.

### 6.16 Determinism and properties

- Persona 1 (6.11) gives one output hash over two repeated runs, five seeded shuffles of the database and catalog
  order, and a reversed equipment list.
- Over 1,344 profiles (4 plan types × 1-7 days × 3 levels × caps 30, 45, 60, 90 × supersets declined or accepted ×
  count "auto" or 6, with warm-ups and a mass + strength blend on some days): no session over budget unless the status
  is `infeasible` (156 runs, each with `CAP_TOO_SHORT`); exact counts or a `COUNT_REDUCED` finding; superset groups
  numbered from 0, members adjacent, first member at rest 0, none when declined; every rest on Hevy's grid; sets
  between 2 and 5; no compound range above 15 and nothing above 30; the four anchors in every full-body session;
  coverage-gap findings equal to the metric; no `ok` with an unaccepted decision; at most 150 sets per routine; every
  major muscle above its ceiling carries `VOLUME_ABOVE_CEILING` (32 runs, all full-body beginner plans of six or seven
  sessions, none `ok`); every failing T9 check carries a balance finding. Status tally: 176 `ok`, 1,012
  `needsDecision`, 156 `infeasible`. Balance decisions appear in 199 runs: 178 alongside floor shortfalls (6 of them
  also above a ceiling), 8 alongside a structure-forced ceiling alone, and 13 where the agreed count of six forced extra
  pull-side or push-side exercises (the top-up does not apply the balance guard, 2.9). Runtime: 8 to 32 ms per
  generation including options (personas 1, 2, 4 and 5 and the 6.12 and 6.13 variants, two recorded runs).
- The same matrix with the taxonomy design's interim `bandFloorMultiplier` (`small` 1/2): 316 `ok`, 872
  `needsDecision`, 156 `infeasible`. Personas 1, 2 and 5 become `ok` (41.4 / 41.1 / 40.7 min; 70.8 / 70.2 / 70.6 /
  70.5; 56.8 / 56.5), persona 3 stays `ok`, and persona 4 stays short on eleven floors (time). This is the evidence for
  section 9, question 1.
- The rotation solver against brute force: 396 random instances (1 to 4 sessions, 1 to 5 demands, base loads 4 or 5),
  the same smallest `K` every time.
- Infeasible case: beginner, full body, 3 days, 30-minute cap (budget 1,620 s), supersets declined: session B's
  structure at two sets per exercise does not fit even after dropping every rotation exercise that would not zero a
  muscle, so `CAP_TOO_SHORT` (B) and status `infeasible`; the cap probe gives `minimumCapMin` 35 (31.9 / 32.0 / 31.9
  min, `needsDecision`). Recomputed under D-091 (2026-12-07; `generator-allocate.test.mjs`, with the described ramp
  sets at 36 and 41 minutes): the same findings and probe, and at the probe's cap 32.0 / 31.9 / 32.0 min (2,277,
  2,271 and 2,277 s at 41 minutes). Under `bandFloorMultiplier` `small` 1/2 persona 1 is `ok` at 40.6 / 40.9 / 40.0
  min (2,796, 2,811 and 2,759 s with the described ramp sets).
- Focus on an excused muscle: triceps focus with equipment `dumbbell` only (every fixture triceps entry needs a bench
  or a cable) gives `MUSCLE_EXCUSED` for triceps, lats and upper back and `FOCUS_UNAVAILABLE` for triceps.
- Admission test: before the fix of section 1, 137 matrix runs ended above a ceiling (16 of them `ok`); after it, only
  the 32 structure-forced runs remain, each reported.

## 7. Test list

Unit (pure functions):

1. `bandsFor`: every row of 6.1, including half-set rounding and the excluded class.
2. `buildPool`: every row of 6.2; reason order (first failing test wins); modification ids and `extraRir` on kept
   entries; excused muscles; `restrictedSides` (6.2's moderate shoulder gives {push}, the severe shoulder {push, pull},
   the moderate knee {knee}) and `emptySides`.
3. `chooseSplit`: the full table of 2.3 for days 1 to 7 and every plan type (R-07-048, R-07-054).
4. `selectionKey`: the four cases of 6.4; a disliked entry loses to an equal alternative (R-07-060); a loved entry
   wins over an equal one (R-07-059); variety alternates two beginner variants A, B, A.
5. `solveRotation`: the two unit cases of 6.5; brute-force comparison over every assignment on random instances with up
   to 4 sessions and 5 demands (same `K`).
6. `buildStructure`: every row of 6.5, including the alternation choice and the performance-focus and strength locks
   (heavy lifts spread across sessions).
7. Time model: every row of 6.6; the pair formula with unequal sets; warm-up time added (R-06-078 to R-06-081).
8. `snapRest`: the 6.6 list; the validator rejects off-grid values (R-06-028).
9. `compatible`: every row of 6.7 (R-06-030).
10. `prescribe`: every row of 6.8 (R-06-016 to R-06-027, R-06-057, R-06-058).
11. `fill`: both caps of 6.9, step by step (trace equality); the balance guard refuses a set that makes a steerable T9
    check fail by more; the admission test refuses an added exercise that would put any muscle it trains above its
    ceiling (a lats exercise when upper back is at its ceiling), for focus room, open and top-up alike.
12. Balance: every row of the 6.10 table, the taxonomy design's E3 cases included, and its three steering and waiver
    runs: `BALANCE_WAIVED` with the healthy side kept at target; `PATTERN_WAIVED` as a tradeoff when every pattern of
    the slot is injury-restricted and as a decision when equipment empties it; `BALANCE_OUT_OF_TOLERANCE` with cause
    `no_exercise` (R-06-039, R-06-040, R-11-058, R-11-059).
13. Order key: performance lift first; focus first, or after strength main lifts when blended (R-06-031, R-06-032,
    R-06-049); trunk last; supersets keep the order classes outside an escalation (item 49).
14. Layout: superset numbering, adjacency, rest 0 then `R`, warm-ups before the first compound per region only
    (R-06-035, R-07-148, R-07-149).

Golden (fixture database, exact JSON):

15. 6.11 persona 1, with its options and the accepted-decision variants.
16. 6.12 count too small, and the "keep 4" re-run.
17. 6.13 supersets declined.
18. 6.14 persona 2 shape; 6.15 persona 3 shape.
19. Persona 4 shape (intermediate, home dumbbells and bench, 30 min): status `needsDecision` with every floor short
    (time); options up to 45 min still short (the cap wins; the skill offers longer sessions or a fourth day).
20. Persona 5 shape (returning, 2 days, 60 min, no supersets): smallest count 8 (`AUTO_COUNT_RAISED`), conservative
    targets 6, arm floors short at every cap tried.
21. Structure above a ceiling: beginner, full body, 7 days, 45 min, supersets declined: `VOLUME_ABOVE_CEILING`
    (cause `structure`) for quads 14, hamstrings 14, glutes 14, chest 12, upper back 15, calves 12 and abs 12 (calves
    trained in six sessions at two sets: the every-pair rule at `sets.min`); status `needsDecision`.
22. The personas under `bandFloorMultiplier` `small` 1/2 (6.16): personas 1, 2 and 5 `ok` with the minutes listed.

Behaviour and requirements:

23. Volume counter: direct 1, indirect 0.5, warm-ups 0 (R-06-005 to R-06-007, R-06-038).
24. Focus raises the focus muscle's volume and position against the same profile without focus (R-06-048, R-06-049).
25. Performance focus: more sessions with the lift, a close variant at the third exposure, assistance muscles raised
    (R-06-050 to R-06-052).
26. Full-body rule: anchors in every session; coverage over every pair including last-to-first; a skipped session in any
    position leaves every major muscle trained within the next two (R-06-087 to R-06-096, R-06-099).
27. Count: agreed count honoured or `COUNT_REDUCED`; "you decide" gives beginners fewer exercises than intermediates
    for the same profile (R-06-063, R-07-036, R-11-055).
28. Injuries: an aggravating pattern never appears; the lowest-stress candidate is chosen; +1 RIR at stress 2
    (R-06-100 to R-06-104).
29. Neglected areas present unless opted out; an opt-out removes direct calf work and validates (R-06-041 to R-06-046).
30. Lean keeps the strength-main prescriptions of the same profile without lean and lowers only volume (R-06-073 to
    R-06-075); blends put heavy compounds first (R-06-077).
31. Must-include present or reported with alternatives; must-exclude absent (R-07-061 to R-07-063).
32. Supersets declined: no `supersetGroup` (R-07-072); preferred: mode 1 first.
33. Warm-up preference toggles warm-up sets; they never count as volume (R-06-034, R-07-071).
34. Changing a rules value (for example a band) changes the output with no code change (R-06-003).

Properties:

35. Determinism: byte-identical output for repeated runs, shuffled database and catalog order, reordered equipment
    (R-07-077).
36. The 1,344-profile matrix of 6.16 with its invariants; never a crash (R-07-054).
37. Options on the golden personas: raising the cap does not add a decision for the same count (true for 6.11 to 6.15
    and personas 4 and 5; greedy filling does not guarantee it in general, so a counterexample is a regression to
    investigate).
38. Safety invariant: every exercise in the output passed G1 for the profile; no override can re-admit one.
39. Self-check: the shared validator passes on every `ok` output; a deliberately corrupted plan fails with
    `GENERATOR_SELF_CHECK`.
40. Accepted decisions match the whole scope: accepting `PATTERN_WAIVED` for B's knee anchor leaves B's pull anchor
    and A's knee anchor unaccepted; `BALANCE_OUT_OF_TOLERANCE` for `pushPull` leaves `kneeHip`; one
    `MUST_INCLUDE_UNAVAILABLE` leaves another (COR-11).
41. The never-zero guard on "keep N": no output of 6.12's options has a checked major at zero without the user's
    exclusion; `MUSCLE_ZERO` on a skill-edited plan.
42. Selection-key practicalities: between candidates equal on components 1 to 12, lower total joint stress, lower
    fatigue, lower skill and higher stability, a finer load step and more `adjustments` each rank first; with a
    reported shoulder injury an adjustable press outranks a fixed one of equal stimulus (R-05-053 to R-05-057).
43. Conservative volume: a strength-only flagged profile has fewer weekly sets than the same profile unflagged
    (main sets −1, floors × 0.75); a minor gets no failure target or set; `high_lower_body` cardio keeps the
    class-`normal` leg targets at the floor with `CARDIO_LIMITED` per capped muscle, while a glutes focus keeps its
    focus position and a squat performance focus its prime and assistance positions; the derived reasons match
    `buildGeneratorInput`'s rules.
44. Full-body plans by session kind: a balanced, unreliable 3-day plan gets every-pair coverage and C12.
45. Superset rules read the rules file: with `superset.maxFatigue` tuned to `low`, a medium-fatigue pair is refused;
    with `superset.excludedMainClasses` empty, 6.7's `bench_bb` row pairs; a beginner's compound pair is refused
    unless both members are stable (6.7); no output pairs a database-main barbell entry, whatever the mode
    (R-06-030).
46. `session_cap` as a stuck cause: a beginner trained once a week stops at 6 direct sets with
    `VOLUME_BELOW_TARGET` cause `session_cap`; an intermediate on a 2-day upper/lower split reaches 10 in its one
    session and is reported likewise for its target of 15.
47. Split kinds: in a PULL session a trapezius or forearm entry (all primaries in PULL's list) is eligible, and the
    PULL list equals the rules file's `split.kinds.PULL`.
48. Strength main lifts off the barbell: 6.8's Smith machine row gets `top_backoff`, and the shared validator's C18
    passes on it (no `GENERATOR_SELF_CHECK`).
49. Exercise order and supersets (D-092, R-06-031): `keepsClassOrder` on members next to each other and with an
    exercise of an earlier class between them; `pairsFor` makes only in-order pairs in modes 1 and 2, every in-order
    pair before an out-of-order one in `orderFirst` and pairs by saving alone in `bySaving`; a pair the user forces is
    never reported; one day of `bench_db`, `lat_raise_db` and `cable_crunch` (both in-order pairs forbidden) at 21
    minutes is infeasible in order and lays out the out-of-order pair in mode 3 with `SUPERSET_OUT_OF_ORDER`, and is
    infeasible with supersets declined; on the shipped database every pair that brings an exercise ahead of one of an
    earlier class is reported exactly and only in time modes 3 to 6; `plan-evaluate` keeps the finding through a set
    change and drops it when the pair is unpaired or what it was ahead of moves before it.
50. A focus and the plan without it (R-06-047, R-06-048, R-06-010, R-06-009; 2.9): over a fixed rotation through the
    shipped database's levels, goal sets, splits, caps and muscle foci plus the re-audit's named profiles, a muscle
    outside the focus keeps every floor the plan without the focus meets, a focus muscle never ends below its volume
    without the focus, no floor or focus target is short for `sets` while a session that may train the muscle has a
    free slot, and `FOCUS_LIMITED` `floors` names muscles held at their floors; on the Stage 7 re-audit's last profiles
    (R-06-048 (a) to (d), R-06-047 (1) and (2)) the same two rules hold, an `ok` plan without the focus stays `ok`, the
    session kept in the reference's order is named by `FOCUS_LIMITED` `order` while every other session opens with the
    focus, and a bench focus that takes a floor prices the plan without it; a beginner's push/pull/legs on 3 days at 60
    to 90 minutes reaches every floor of 6; the plan without the focus is priced only when it settles a decision or
    meets a floor the focus plan leaves short; 6.14 adds its `FOCUS_LIMITED` {muscle} for chest and triceps.

## 8. Alternatives considered

- **Scored search over one weighted objective** (the scored-search draft: steepest descent, iterated local search,
  seeded PRNG, about 30 weights, a relaxation ladder). It matched the exhaustive optimum on small instances, but plans
  are explained as "lower cost", depend on weights that need per-persona tuning, and take 0.7 to 8.5 s per generation.
  §1 prefers simple, proven programming; the lexicographic key and water-filling give the same structure with
  explanations a coach can follow. Its best testing idea (compare with brute force on tiny instances) is kept for the
  solver.
- **Slot templates with an additive score and repair passes** (the slot-greedy draft). Transparent per slot, but 15
  score weights and 6 harm weights interact unpredictably, and nine passes (grow, trim, time ladder, relax, retarget,
  balance) make the result hard to predict. Its exact coverage solver, time ladder, relax pass and trade-off taxonomy
  are kept.
- **Pure volume-first with planning entries** (the volume-first draft as written). Exact accounting, but the volume is
  planned with representative exercises and recounted after selection, so the final plan can land off its targets and
  coverage can break when the chosen exercise's muscles differ. Choosing real exercises when slots are created removes
  both problems at no cost.
- **A general solver (integer programming or constraint programming).** Exact, but needs a dependency or a hand-written
  solver far larger than the problem (D-001: zero runtime dependencies) and gives no coaching explanation.
- **Fixed program templates** (a catalogue of complete plans per split and level). Simple and proven, but cannot honour
  injuries, equipment, counts, caps and focus together without exploding the catalogue.
- **Coverage over consecutive pairs only.** Fewer exercises for four or more sessions, but a missed session can leave a
  muscle untrained across two actual sessions, which §6 forbids ("no muscle group is skipped or delayed") and R-06-093
  tests.
- **This design's first balance rule** (symmetric ratio bands, pull/push 80-200 %, hip/knee 75-133 %, and a silent
  excuse for an empty side). Replaced by the taxonomy design's T9 so that the generator and the validator apply one
  rule; T9's slack also keeps small plans from failing on a one-set gap, and its waiver reports what the excuse hid.

## 9. Open questions

1. **How the band floor applies to small muscles** (rules author, with evidence; the lead must reconcile this design
   with the taxonomy design, which proposes another interim value). Small majors (side and rear delts, biceps, triceps,
   calves, abs) collect indirect credit from compounds. With `bandFloorMultiplier` 1, persona 1 gets biceps 5 and
   triceps 5.5 against a floor of 6 at any cap with six exercises (6.11), persona 2 side delts 9 against 10, and persona
   5 is short on both arms at every cap tried; with the taxonomy design's interim `small` 1/2, personas 1, 2 and 5 are
   `ok` as they stand and the matrix has 316 `ok` runs instead of 176 (6.16). *Safe default until settled:* 1 for both
   tiers, the brief's band as written (§6 "beginners … about 6 to 10", §11 "within the profile's band"): a shortfall is
   a `VOLUME_BELOW_FLOOR` decision with priced options (persona 1: seven exercises and 55 minutes) that the user may
   accept, so nothing below the stated band passes silently. Whatever value is chosen, the generator and the validator
   must read the same one. It must be settled before the Stage 4 persona harness runs: if the safe default stays,
   persona 1 saves only with accepted `VOLUME_BELOW_FLOOR` decisions (or 55-minute sessions), so R-06-009's check has
   to accept an accepted below-floor decision (`DESIGN.md` 16.1 question 1).
2. **What "trained twice a week" counts** (requirements author). REQUIREMENTS R-06-013's check reads "direct work in at
   least two sessions"; this design counts a session when the muscle receives at least one fractional set, direct or
   indirect (θ = 2 half-sets, T10's `trainedMin` 1.0), consistent with §6's fractional counting. Rotation slots are
   direct work, but a muscle already trained indirectly in a session (biceps by rows) gets none there. The taxonomy
   design's open question 2 asks the same; its safe default has the generator "aim for direct work", which this design
   does only where no indirect credit already trains the muscle. *Safe default:* θ = 2 half-sets, shared by the
   generator and the validator; requiring direct work would add about one arm or delt exercise per session. This reading
   also means full-body rotation slots need not include arms (R-06-091), so it is returned to the owner as a deviation
   from the brief's wording (`DESIGN.md` 16.1 question 11; the owner kept it, D-138).
3. **The "Warm Up" carrier exercise** (owner, PLATFORM-FACTS section 2, §8 layout). *Safe default:* not adopted; the
   generator already supports it as a first `duration` item outside count, volume and balance (section 5).

Cross-design notes for the lead (not questions):

- `strength-and-starting-load.md` 2.11 says "the generator may widen the rep range" on a large rounding loss;
  `progression-and-versions.md` makes widening a function of the load (`top(L)`, its 2.2) and rejected a fixed
  widening threshold (its section 8, A4), so the generator never widens.
- The generator computes each slot's method with the progression design's 2.3 table, with two additions for a
  performance focus: the heavy day is `top_backoff` even without a strength goal, and the volume day is `double` (a
  second track). The progression module should take the method from build-plan's prescription when it creates a track
  (its T1), so neither is re-labelled.
- The database design needs the fields listed in 4.1 beyond the taxonomy design's (`setup`, `stability`, `fatigue`,
  the tiers, `tags`, `cautions` with region and modification id, `failureLowRisk`, `portable`, `station`, `role`,
  `assistance`).
- The validator design must share the time model and T9 and T10 as this module applies them (one metrics module), or
  valid plans will be blocked: "trained" at 1.0 fractional set, every-pair coverage, the balance sides, and the reading
  of T9's "the profile restricts a pattern on the deficient side" as "the injury handling removed an entry of that side
  that type, catalog, must-exclude and equipment had kept" (a must-exclude of one exercise restricts no pattern; the
  taxonomy design's edge-case table says "injury or exclusion"). Severities are the validator design's call (T10);
  this design blocks on a band breach either way (`VOLUME_BELOW_FLOOR`, `VOLUME_ABOVE_CEILING`, as §11's "within the
  profile's band" reads) and makes `FREQUENCY_ONCE` a decision when the split allows two sessions, where T10 says
  "warning". If the validator design chooses differently, these severities follow it.

## Appendix A. Fixture database used by the examples (illustrative)

Hevy ids, titles and read-side types are public built-ins, verified against the cached catalog (D-010). Every other
value is a synthetic assumption for the tests, not a database claim: the tiers here exist to exercise the selection key,
and `DESIGN.md` 6a's tier rule binds the shipped database, not this fixture (so `chest_press_m` stays `upper`). Patterns are the taxonomy design's ids, and every
primary is allowed for its pattern there (its E2). Setup, skill (1-3 for `low`, `moderate`, `high`), stability (1-3),
fatigue (1-3); joint stress on the taxonomy's 0-3 scale; tiers top, upper, middle, lower.

| id | Hevy id, title (type) | pattern | primary / secondary | equipment | setup, skill, stab, fatigue | tier hyp / str | joint stress | tags | flags |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| squat_bb | D04AC939 Squat (Barbell) (weight_reps) | squat | quads / glutes adductors | barbell rack | high, 2, 2, 3 | upper / top | knee 2, hip 2, lower_back 2 | squat deep_knee_flexion axial_load | role main; lift squat; modify knee: limit_depth_pain_free |
| leg_press | C7973E0E Leg Press (Machine) (weight_reps) | squat | quads / glutes adductors | leg_press | medium, 1, 3, 2 | top / middle | knee 2, hip 1 | leg_press deep_knee_flexion | failure-low-risk; station leg_press; modify knee: limit_depth_pain_free |
| goblet_squat | 3D0C7C75 Goblet Squat (weight_reps) | squat | quads / glutes adductors | dumbbell | low, 1, 2, 2 | middle / lower | knee 2, hip 1 | squat deep_knee_flexion | portable |
| hack_squat | 1E42FD5F Hack Squat (Machine) (weight_reps) | squat | quads / glutes | hack_squat | medium, 1, 3, 2 | top / middle | knee 3 | squat deep_knee_flexion | station hack_squat |
| bss_db | B5D3A742 Bulgarian Split Squat (Dumbbell) (weight_reps) | single_leg | quads glutes / adductors | dumbbell bench | low, 2, 1, 2 | top / middle | knee 2, hip 1 | lunge deep_knee_flexion | portable; unilateral |
| reverse_lunge_db | FFDA283B Reverse Lunge (Dumbbell) (weight_reps) | single_leg | quads glutes / adductors | dumbbell | low, 2, 1, 2 | upper / lower | knee 1, hip 1 | lunge | portable; unilateral |
| rdl_bb | 2B4B7310 Romanian Deadlift (Barbell) (weight_reps) | hinge | hamstrings / glutes erectors adductors | barbell | high, 2, 2, 3 | top / upper | lower_back 2, hip 1 | hinge | role main; lift rdl; modify lower_back: neutral_spine_reduced_range |
| rdl_db | 72CFFAD5 Romanian Deadlift (Dumbbell) (weight_reps) | hinge | hamstrings / glutes erectors adductors | dumbbell | low, 2, 2, 2 | upper / middle | lower_back 2, hip 1 | hinge | lift rdl; portable |
| deadlift_bb | C6272009 Deadlift (Barbell) (weight_reps) | hinge | glutes hamstrings / quads erectors upper_back traps forearms adductors | barbell | high, 3, 2, 3 | middle / top | lower_back 3, hip 2, knee 1 | hinge axial_load | role main; lift deadlift |
| hip_thrust_bb | D57C2EC7 Hip Thrust (Barbell) (weight_reps) | bridge | glutes / hamstrings adductors | barbell bench | high, 1, 3, 2 | top / middle | hip 1 | hip_thrust | – |
| glute_bridge | CDA23948 Glute Bridge (reps_only) | bridge | glutes / hamstrings | none | low, 1, 3, 1 | lower / lower | – | hip_thrust | portable |
| bench_bb | 79D0BB3A Bench Press (Barbell) (weight_reps) | push_horizontal | chest / triceps front_delts | barbell bench rack | high, 2, 2, 2 | upper / top | shoulder 2, elbow 1, wrist 1 | horizontal_press | role main; lift bench; assist triceps; modify shoulder: moderate_grip_controlled_lowering |
| close_grip_bench | 35B51B87 Bench Press - Close Grip (Barbell) (weight_reps) | push_horizontal | chest triceps / front_delts | barbell bench rack | high, 2, 2, 2 | middle / upper | shoulder 1, elbow 2, wrist 1 | horizontal_press | lift bench |
| bench_db | 3601968B Bench Press (Dumbbell) (weight_reps) | push_horizontal | chest / triceps front_delts | dumbbell bench | low, 1, 2, 2 | upper / middle | shoulder 1, elbow 1 | horizontal_press | portable |
| incline_db | 07B38369 Incline Bench Press (Dumbbell) (weight_reps) | push_horizontal | chest / front_delts triceps | dumbbell bench | low, 1, 2, 2 | top / middle | shoulder 1, elbow 1 | horizontal_press | portable |
| push_up | 392887AA Push Up (reps_only) | push_horizontal | chest / triceps front_delts | none | low, 1, 2, 1 | middle / lower | shoulder 1, wrist 2 | horizontal_press | portable |
| chest_press_m | 7EB3F7C3 Chest Press (Machine) (weight_reps) | push_horizontal | chest / triceps front_delts | chest_press | medium, 1, 3, 1 | upper / lower | shoulder 1 | horizontal_press | failure-low-risk; station chest_press |
| ohp_bb | 7B8D84E8 Overhead Press (Barbell) (weight_reps) | push_vertical | front_delts / side_delts triceps | barbell rack | high, 2, 2, 2 | middle / top | shoulder 3, lower_back 1 | overhead_press | role main; lift ohp |
| ohp_db | 9930DF71 Seated Overhead Press (Dumbbell) (weight_reps) | push_vertical | front_delts / side_delts triceps | dumbbell bench | low, 1, 2, 2 | upper / middle | shoulder 2 | overhead_press | portable |
| cable_row | F1D60854 Seated Cable Row - Bar Grip (weight_reps) | pull_horizontal | upper_back lats / rear_delts biceps | cable | medium, 1, 3, 1 | upper / middle | elbow 1 | row | failure-low-risk; station cable |
| cs_row_db | 914F3A96 Chest Supported Incline Row (Dumbbell) (weight_reps) | pull_horizontal | upper_back / lats rear_delts biceps | dumbbell bench | low, 1, 3, 1 | top / middle | elbow 1 | row | portable |
| db_row | F1E57334 Dumbbell Row (weight_reps) | pull_horizontal | lats upper_back / rear_delts biceps | dumbbell bench | low, 1, 2, 1 | upper / middle | lower_back 1, elbow 1 | row | portable; unilateral |
| lat_pulldown | 6A6C31A5 Lat Pulldown (Cable) (weight_reps) | pull_vertical | lats / upper_back biceps | cable | medium, 1, 3, 1 | upper / middle | shoulder 1, elbow 1 | vertical_pull | failure-low-risk; station cable |
| pull_up | 1B2B1E7C Pull Up (reps_only) | pull_vertical | lats / upper_back biceps | pullup_bar | low, 2, 2, 2 | upper / upper | shoulder 2, elbow 1 | vertical_pull hanging | – |
| chin_up_assisted | D23C609B Chin Up (Assisted) (bodyweight_assisted) | pull_vertical | lats / biceps upper_back | assisted_machine | medium, 1, 3, 1 | middle / lower | shoulder 1, elbow 1 | vertical_pull | station assisted_machine |
| leg_ext | 75A4F6C4 Leg Extension (Machine) (weight_reps) | knee_extension | quads / – | leg_extension | medium, 1, 3, 1 | upper / lower | knee 2 | knee_extension | failure-low-risk; station leg_extension |
| leg_curl_seated | 11A123F3 Seated Leg Curl (Machine) (weight_reps) | knee_flexion | hamstrings / – | leg_curl | medium, 1, 3, 1 | top / lower | knee 1 | knee_flexion | failure-low-risk; station leg_curl |
| leg_curl_lying | B8127AD1 Lying Leg Curl (Machine) (weight_reps) | knee_flexion | hamstrings / – | leg_curl | medium, 1, 3, 1 | upper / lower | knee 1 | knee_flexion | failure-low-risk; station leg_curl |
| chest_fly_m | 78683336 Chest Fly (Machine) (weight_reps) | shoulder_horizontal_adduction | chest / – | pec_deck | medium, 1, 3, 1 | upper / lower | shoulder 1 | fly | failure-low-risk; station pec_deck |
| cable_fly | 651F844C Cable Fly Crossovers (weight_reps) | shoulder_horizontal_adduction | chest / – | cable | low, 1, 2, 1 | upper / lower | shoulder 1 | fly | failure-low-risk; station cable |
| lat_raise_db | 422B08F1 Lateral Raise (Dumbbell) (weight_reps) | shoulder_abduction | side_delts / – | dumbbell | low, 1, 2, 1 | upper / lower | shoulder 1 | lateral_raise | failure-low-risk; portable |
| lat_raise_cable | BE289E45 Lateral Raise (Cable) (weight_reps) | shoulder_abduction | side_delts / – | cable | low, 1, 3, 1 | top / lower | shoulder 1 | lateral_raise | failure-low-risk; station cable; unilateral |
| face_pull | BE640BA0 Face Pull (weight_reps) | shoulder_horizontal_abduction | rear_delts / upper_back | cable | low, 1, 3, 1 | upper / lower | – | face_pull | failure-low-risk; station cable |
| rear_fly_db | E5988A0A Rear Delt Reverse Fly (Dumbbell) (weight_reps) | shoulder_horizontal_abduction | rear_delts / upper_back | dumbbell | low, 1, 2, 1 | upper / lower | shoulder 1 | reverse_fly | failure-low-risk; portable |
| calf_machine | E05C2C38 Standing Calf Raise (Machine) (weight_reps) | plantar_flexion | calves / – | calf_machine | medium, 1, 3, 1 | upper / lower | ankle 1 | calf_raise | failure-low-risk; station calf_machine |
| calf_db | 6DA40660 Standing Calf Raise (Dumbbell) (weight_reps) | plantar_flexion | calves / – | dumbbell | low, 1, 2, 1 | middle / lower | ankle 1 | calf_raise | failure-low-risk; portable |
| curl_db | 37FCC2BB Bicep Curl (Dumbbell) (weight_reps) | elbow_flexion | biceps / – | dumbbell | low, 1, 2, 1 | upper / lower | elbow 1 | curl | failure-low-risk; portable |
| hammer_curl | 7E3BC8B6 Hammer Curl (Dumbbell) (weight_reps) | elbow_flexion | biceps / forearms | dumbbell | low, 1, 2, 1 | middle / lower | elbow 1 | curl | failure-low-risk; portable |
| pushdown_rope | 94B7239B Triceps Rope Pushdown (weight_reps) | elbow_extension | triceps / – | cable | low, 1, 3, 1 | upper / lower | elbow 1 | elbow_extension | failure-low-risk; station cable |
| skull_db | 68F8A292 Skullcrusher (Dumbbell) (weight_reps) | elbow_extension | triceps / – | dumbbell bench | low, 1, 2, 1 | upper / lower | elbow 2 | elbow_extension | portable |
| oh_ext_cable | B5EFBF9C Overhead Triceps Extension (Cable) (weight_reps) | elbow_extension | triceps / – | cable | low, 1, 3, 1 | top / lower | elbow 2, shoulder 1 | elbow_extension overhead | failure-low-risk; station cable |
| cable_crunch | 23A48484 Cable Crunch (weight_reps) | trunk_flexion | abs / – | cable | low, 1, 2, 1 | upper / lower | lower_back 1 | trunk_flexion | failure-low-risk; station cable |
| dead_bug | D8911FC4 Dead Bug (reps_only) | trunk_bracing | abs / – | none | low, 1, 3, 1 | middle / lower | – | anti_extension | portable |
| plank | C6C9B8A0 Plank (duration) | trunk_bracing | abs / – | none | low, 1, 2, 1 | lower / lower | lower_back 1 | anti_extension | portable |
