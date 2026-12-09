# Critical-coach review: P2 intermediate (Stage 6 skill run)

Reviewer: an agent that wrote none of the planner, its skills, the driver or this record. Date of review: 2026-12-02.
Record reviewed: this folder as written by the run of 2026-12-02 (`run.json`: outcome pass, source worktree of
b7cd2ca, settings `.tmp/stage5/settings.json`). Read: `script.json`, `transcript.md`, `turns.json`, `plans/` v1 to v4,
`previews/`, `requests.json` (every write body), `events.json`, `permission-trail.json`, `run.json`. Judged against
BRIEF §1, §6, §7, §8, §9, §10 and the persona's hard constraints; engine code, `data/rules.json`, the database and
DECISIONS were read only to find causes. Nothing was run against Hevy; no command but read-only shell reads was run.

## The persona and its hard constraints

Intermediate, rich history (126 workouts), goals mass and strength, bench-press performance focus, 4 days a week
(very reliable), 60-minute cap, upper/lower, commercial gym, 1.25 kg plates and 2.5 kg dumbbell steps, dumbbells
logged per dumbbell, written warm-up sets, supersets only if time is short. Shoulder, moderate: overhead pressing and
deep dips aggravate it; the bench press does not; no professional restriction. Then four recalculations: after weeks
1-2, 3-5 and 6-8 (missed sessions, a squat stall set up by the script, a note edit, an app swap, an added set and an
"Update Routine" result) and a nothing-new run.

## Summary

The build is safe and mostly well made: the shoulder is worked around (overhead pressing and dips out, seven
exercises cued, one more rep in reserve at shoulder stress 2, nothing personal in Hevy), every session fits 60 minutes
with the margin, volume is counted correctly, balance and neglected areas hold, the main lifts use top set and
back-off loading, and starting weights carry their basis and confidence. The recalculations progress sensibly, keep
the user's note and swap, and ask when an edit breaks the time cap. It does not pass the review yet: the bench focus
has no real targeted assistance (triceps are the least-trained muscle), the easy week wrote wrong PROGRESS steps into
Hevy, the version history records the opposite of the user's answer, a user edit that fit the cap was pushed back,
the explanation misdescribed the main lifts, and three things the review must judge (a stall, an easy week's reversal,
exercise selection on a real catalog) are not shown by this record.

Open: 4 requirement, 4 correctness, 0 safety, 11 optional.

## Per version

- **v1 (build, 2027-06-07).** Days 4, cap 60 (A 57, B 56, C 57, D 57 min), equipment and injury constraints met;
  bench first on A (heavy, 1 x 3-5 + 3 x 5, 3 min) and C (volume, 5 x 6-10, 2 min); squat and deadlift top sets at
  1-2 RIR, 3 min; isolation 12-25 or 10-20 with the last set to failure (low-risk work only). Weekly fractional sets
  re-added by hand from the tables and match (chest 13, side delts 9, rear delts 10.5, lats 10, upper back 11.5,
  biceps 9, triceps 8.5, abs 11, glutes 18, quads 12, hamstrings 13, calves 10). Push/pull and knee/hip pass; every
  major muscle trained twice a week. Fails on focus assistance (P2-02); explanation error (P2-08).
- **v2 (after weeks 1-2).** 7 workouts, each processed once. Calibrations sensible (chest press 55 kg, deadlift 90 kg
  from logged effort), every load up one step or rep targets up, three COARSE_STEP questions widened first and asked
  before the jump (§6), user's bench note line kept. Minor note mismatches (P2-10, P2-11).
- **v3 (after weeks 3-5).** App swap (seated to lying leg curl in B) kept as the user's choice (§9); progression
  steady. The swapped slot restarted calibration below the same exercise's level in D (P2-09); cable row range
  narrowed to 8-11 without a reason (P2-11). The squat stall never surfaced (P2-06).
- **v4 (after weeks 6-8).** Planned easy week at week 8 (§6: 4-8 weeks; rules 6): half the sets, about 90 % of the
  new targets, +2 RIR, no failure sets, notes say "Lighter this week". Wrong PROGRESS steps written to Hevy (P2-01);
  changelog says the user's extra sets were kept although they were put back (P2-03); the extra curl set was pushed
  back although it fit the cap (P2-04). Reversal not shown (P2-07).
- **Session 5 (nothing new).** Only GETs, nothing changed, correct; a clock artefact in the message (P2-18).

## Findings

Each finding is open; resolution to be recorded here by the owner.

### P2-01 (correctness, owner S4-12): easy-week notes tell the lifter to add 4 to 7 times the normal step

- Problem: every PROGRESS line written to Hevy for the easy week gives an oversized step: squat and deadlift "add
  12.5 kg", Romanian deadlift "add 12.5 kg", leg press "add 17.5 kg", bench "add 10 kg", cable row, chest press, face
  pull, pushdown, calf raises and leg curls "add 10 kg", curls "add 5 kg per dumbbell" (normal steps 2.5 or 5 kg).
  The skill saw it, called it a bug and told the user to ignore those lines, but they are in the app until the next
  run. Followed literally after an easy-week session they land one step above the planned post-easy load.
- Evidence: `requests.json` turn s4t3, the four PUT bodies (for example D04AC939 "top set at 5 with 3+ left -> add
  12.5 kg", C7973E0E "add 17.5 kg"); `plans/upper-lower-4x-v4.md` lines 39, 121, 131, 295, 304; transcript lines
  970-976 and 1000. Each step equals (planned post-easy load + one step) - easy-week load (squat 95 + 2.5 - 85 = 12.5,
  leg press 152.5 + 2.5 - 137.5 = 17.5, bench 77.5 + 2.5 - 70 = 10). Cause: `engine/notes/render.mjs` `nextStepC`
  subtracts the rendered (overlaid) load from `rx.next.load`, which `engine/progress/overlays.mjs` line 52 takes from
  the base track. The same path serves PAIN_REDUCTION overlays (code reading only; not in this record), where the
  line would tell an injured lifter to jump back past the reduced load: check P3's pain hold.
- Suggested fix: under any overlay compute the step against the base load, or render PROGRESS as "Lighter this week:
  keep these weights; the next run restores your plan"; add unit tests with an EASY_WEEK and a PAIN_REDUCTION
  overlay; re-run P2 session 4.

### P2-02 (requirement, owner S4-10, rules): the bench focus gets no targeted assistance

- Problem: §6 Focus asks a performance focus for "more frequent practice of that lift and its close variations plus
  targeted assistance". The bench's listed assistance muscle, the triceps, ends as the least-trained banded muscle in
  the plan: 8.5 fractional sets, 2 of them direct (two pushdown sets a week), below its floor of 10, while trunk work
  takes an upper-day superset slot (4 crunch sets on A) and face pulls get 8 direct sets. Bench practice is the two
  weekly exposures any upper/lower plan gives an upper lift; there is no close variation. When the cap forced three
  muscles under the floor, the decision text said "about one set a week under the minimum" (triceps were 1.5 under)
  and never said the triceps are the focus lift's helper, so the user's "Accept this" was not informed about the
  focus.
- Evidence: v1 weekly table (triceps 8.5, direct 2; abs 11; rear delts 10.5); transcript lines 278-293 and 365-388.
  Cause: `engine/plan/generate.mjs` lines 732-738 give an assistance muscle position `max(A, perfPositions.assist)`,
  and `perfPositions.assist` (0.5) equals `volume.goalAnchor.mass` (0.5), so under a mass goal the assist band is
  the same as any muscle's; line 754 puts only class `focus` muscles first in `fillOrder`, so assistance muscles get
  no fill priority either. Bench entry: `assistance: ["triceps"]`.
- Suggested fix: fill assistance muscles right after focus muscles, and give them a target above the goal anchor;
  when an upper day is short of time, prefer moving trunk sets to a lower day before cutting the focus's assistance;
  name the focus link in the VOLUME_BELOW_FLOOR decision text. Re-run the P2 build: triceps at or above the floor at
  60 minutes, or the decision says the triceps are the bench's main helper.

### P2-03 (correctness, owner S4-14): the version history records the opposite of the user's answer

- Problem: the user answered "Put plan's back" for the extra curl set (C) and the extra squat set (D). The routines
  written have the plan's sets, but v4's changelog says "Your change in the app, kept ... 5 sets (app edit), on your
  answer" for both, and no item records the restoration. The preview's change list had the same labels; the skill had
  to warn the user. Rollback and the plan's history now misreport the decision.
- Evidence: `plans/upper-lower-4x-v4.md` lines 402-403; transcript lines 977 and 1007; s4t3 PUT bodies: C's curl has
  2 sets (ceil(4 x 0.5)) and the squat a top set plus one back-off set (ceil(4 x 0.5)), so the base is 4 sets, not 5.
  Cause: `engine/progress/recalculate.mjs` `applyAdopted` (line 451) logs sync's adoption; the validator answer that
  reverses it neither removes that item nor adds one.
- Suggested fix: on "Put plan's back" drop or supersede the ADOPTED_EDIT item with an item naming the restoration;
  add a test that the changelog of a put-back edit reads as restored.

### P2-04 (correctness, owner S4-11, S4-13): a user edit inside the user's own cap was pushed back

- Problem: the user saved a fifth curl set in C. C then ran 57.9 minutes, under the 60-minute cap (the three logged C
  workouts with it took 57.88 minutes), and it lifted biceps from 9 to the floor of 10, the very muscle accepted below
  the floor at the build. The engine treated the planner's 3-minute margin as a rule that cannot be kept: only "Put
  plan's back" (recommended) or "Keep mine unmanaged", which ends progression on the curls. §9 says deliberate edits
  are the user's intent; §6's margin is for the planner's own estimates. The squat's extra set, by contrast, really
  broke the cap (D logged 60.23 minutes) and was rightly asked.
- Evidence: transcript lines 894-904; `events.json` session 4 window (C 57.88 min x 3, D 60.23 min x 2).
- Suggested fix: compare a user's own edit with the stated cap, or offer "Keep my change" recorded as an accepted
  decision when only the margin is eaten. This touches D-030's option classes and is a trade-off between §9 and §6,
  so it may need the owner's decision; recommendation: keepable within the stated cap.

### P2-05 (requirement, owner driver): the fake's 41-template catalog makes exercise selection unreviewable

- Problem: the fake serves 41 built-in templates (`test/fake-hevy/README.md` line 40; `state.mjs` `builtInTemplates`),
  so selection, swaps and focus variants reflect the fixture, not the planner on Hevy's catalog. In a fully equipped
  commercial gym, 14 of 23 v1 notes say "SWAP: none fits your setup; ask when you run recalculate-plan", the
  explanation says lateral raise, face pull, curl and pushdown "were the only suitable option for their slots", and no
  close bench variation is possible. The database lists suitable swaps (cable lateral raise, machine reverse fly, cable
  and hammer curls, dumbbell Romanian deadlift, cable pull-through, machine row) that the fake does not have. A real
  user would see a different plan, so §6 (selection, focus variations) and §7 (swap options in every note) are
  unverified for P2.
- Evidence: `plans/upper-lower-4x-v1.md` SWAP lines (14 of 23 "none fits"); transcript line 359-360; the swap lists
  of `dumbbell_lateral_raise`, `face_pull`, `dumbbell_curl`, `barbell_romanian_deadlift` in `data/exercises/`.
- Suggested fix: run the Stage 6 personas against a synthetic catalog built from the database's own resolved
  template ids and titles (D-010 allows catalog ids and titles in fixtures), or load the git-ignored cached catalog
  into the fake at run time without committing it; then re-review P2's selection and SWAP lines.

### P2-06 (requirement, owner driver): the scripted squat stall never happened

- Problem: the script stalls the back squat (D04AC939, `data/exercises/knee.json`) from week 2 for the rest of the
  run, but the squat progressed every run, 87.5 to 90 to 92.5 to 95 kg, "all sets at top" each time; no stall signal
  or proposal appears. §9 "Stalled for several sessions: propose one change ... and give the reason" and DESIGN 13.3
  P2's "a stall on one lift" are unverified for P2. Likely cause (inferred, not verified): the conservative start left
  the simulated lifter's flat strength above the prescribed loads for the whole eight weeks.
- Evidence: `script.json` sessions 2-4 `stallTracks: ["D04AC939"]`; changelogs of v2, v3, v4 ("Load up - Squat ...
  (all sets at top)").
- Suggested fix: start the stall at the build or set the stalled lift's simulated strength close to the prescribed
  top set, add an `expect` for the stall proposal, re-run.

### P2-07 (requirement, owner driver): the easy week's reversal is not shown

- Problem: session 4 applies the easy week; session 5 runs one day later with no workouts, so §9's "temporary state
  that the next run reverses" (full sessions and the post-easy targets coming back, PROGRESS lines back to normal) is
  unverified for P2.
- Evidence: transcript lines 1014-1051; `script.json` session 5 has no `simulate`.
- Suggested fix: add a session after the easy week's four sessions are logged and expect the reversal.

### P2-08 (correctness, owner build-plan): the walkthrough misdescribed the main lifts

- Problem: the explanation the user approved ("Looks good") gave the bench and squat as "3 warm-ups + 4 x 3-5" at the
  top weight and said nothing of last sets taken to failure; the preview then opened with "a correction to my
  walkthrough" (one top set plus lighter back-off sets; failure on the last set of six exercises). Corrected before the
  save, but the explain step is where §7 asks the plan to be explained.
- Evidence: transcript lines 276, 318, 328, 347 versus 425; `.claude/skills/build-plan/reference/building.md` section 9
  item 2 asks for sets x reps, weight, effort and rest but says nothing on top set and back-off tracks or failure sets.
- Suggested fix: add to building.md section 9 how to present a top set and its back-off sets and a failure set from
  the summary's fields; add a skills test for a top-set plan's explanation.

### P2-09 (optional, owner S4-14): the app swap started below the user's own level on the same machine

- Problem: after the swap to Lying Leg Curl in B, the slot was set at 35 kg, "aim for 10", with a week-one
  calibration line, while the plan's D track of the same exercise stood at 40 kg x 15, and three B sessions with it
  had been logged since the swap (dates 06-22, 06-29, 07-06; whether they reached the top is not in the record). v4
  then needed a COARSE_STEP question to take B to 40 kg while D moved to 45 kg: two loads for one machine in one plan.
- Evidence: `plans/upper-lower-4x-v3.md` changelog lines 402-403 and the B note; `events.json` session 3 window;
  transcript lines 780-784 and 906-911.
- Suggested fix: when an app swap brings in an exercise the plan already tracks, seed the slot from that track and
  from the sessions logged since the swap, and say so in the preview.

### P2-10 (optional, owner S4-12): PROGRESS lines that differ from what the planner then does

- Problem: v1's lying leg curl note said "all sets at 15 -> ask for a harder variation" on a stack machine; v2 then
  proposed a 35 to 40 kg jump. v1's lateral raise said "set 1 over 20 -> add 2.5 kg per dumbbell"; v2 then asked
  whether to take that same jump, with "Not now" and "No thanks".
- Evidence: `plans/upper-lower-4x-v1.md` lines 76 and 321; transcript lines 598-619.
- Suggested fix: when the next step waits for a COARSE_STEP proposal, write "all sets at 15 -> the next run offers a
  heavier weight"; apply a stated calibration rule without asking again.

### P2-11 (optional, owner S4-14, S4-12): parts read like an algorithm, not a coach

- Problem: rep ranges such as 12-23, 12-21, 10-17 and 8-11; a range that narrows at each load step with no stated
  reason (cable row 8-12 to 8-11 in v3; the skill could only say "the planner sets the rep range to 8-11"), against
  §9's "old -> new, with the reason"; superset first members' DO lines end "Rest 0 s.".
- Evidence: v2 to v4 tables and changelogs; transcript line 769; v1 lines 47, 65, 137, 201, 219.
- Suggested fix: round widened ranges to coach-like values or keep a range that already covers the needed top; give
  the reason when a range changes; for a superset member write "straight to the paired exercise" in place of "Rest 0
  s".

### P2-12 (optional, owner rules): superset choices around the heavy hinge and the reported shoulder

- Problem: the barbell Romanian deadlift (5 x 6-10 at 1-2 RIR, lower-back stress 3, `failure.lowRisk` false) is paired
  with crunches to 1-2 RIR, 1 minute after the pair; D-021's reason (Iversen 2021, no supersets on heavy free-weight
  compounds) applies to it as much as to the "main" lifts. Chest Press (Machine) is paired with Lateral Raise, both
  loading the reported shoulder region and both carrying a shoulder caution.
- Evidence: v1 D rows 2-3 and A rows 4-5; `data/rules.json` `superset.excludedMainClasses`,
  `superset.maxSharedJointStress`; database entries `barbell_romanian_deadlift`, `machine_chest_press`,
  `dumbbell_lateral_raise`.
- Suggested fix: keep barbell entries whose failure is not low-risk out of supersets, and never pair two members that
  both load a reported injury region.

### P2-13 (optional, owner rules): failure sets on exercises cued for the shoulder

- Problem: Lateral Raise and Face Pull take the last set to failure while their HOW line opens with the shoulder
  caution ("Light, thumbs up, arms a bit forward"; "Lighter, pause, comfortable range"), a mixed message for a
  moderate shoulder. `effort.injuryExtraRir` adds reserve only at stress 2, and both are stress 1.
- Evidence: v1 lines 74-75 and 83-84; `data/rules.json` `effort.injuryExtraRir`.
- Suggested fix: keep at least one rep in reserve on any exercise carrying a caution for a reported region.

### P2-14 (optional, owner S4-10): lower days are not differentiated; no ramp before the deadlift

- Problem: the squat is one track with the same heavy top set (1 x 3-5 + 3 x 5-6) on B and D, although the
  walkthrough calls D "Lower (volume)"; a mass and strength blend would vary the second squat exposure. The deadlift
  top set (3-5 reps, 90 kg and more) follows the squat with no ramp set (§6 is met, since ramps come before the first
  heavy lift of the region, but a coach would add one or two for a second heavy barbell pattern).
- Evidence: v1 B and D tables; transcript lines 308-311.
- Suggested fix: a lighter or higher-rep second exposure for a non-focus main lift with a mass goal; one ramp set
  before a second heavy barbell lift in a session.

### P2-15 (optional, owner recalculate-plan): repeated misses of the focus lift's heavy day went unmentioned

- Problem: all three missed sessions were A - Upper, the heavy bench day (done in 5 of 8 weeks). No run pointed it out
  or repeated the routine note's "do the next session in order".
- Evidence: `events.json` missed 2027-06-07, 06-28, 07-26 (all A); transcript lines 550, 721, 844.
- Suggested fix: report a session missed more than once in a run's window when it carries the focus lift's exposure.

### P2-16 (optional, owner S4-06): pre-fill defaults below the lifter's recent pattern

- Problem: the interview recommended "3 days (your usual)" for a lifter whose last 28 weeks were four planned days at
  90 % adherence (98 workouts, 3.5 a week); `scheduleOf` counts the in-progress week (the build ran Monday 08:00, so a
  certain zero) in its 12-week median. The dumbbell question recommended "Both together (your history looks logged
  this way)" against the persona's per-dumbbell logging. The history is not in the record, so both causes are
  unverified.
- Evidence: transcript lines 22, 41, 162; `engine/history/summary.mjs` lines 136-154; `events.json` preHistory 98.
- Suggested fix: end the schedule window at the last complete week; check the convention vote against the
  simulator's dumbbell values.

### P2-17 (optional, owner arms): an unclear cue on the rope pushdown

- Problem: "Rise past parallel." does not say what rises; read mid-set it is unclear.
- Evidence: v1 line 238; `data/exercises/arms.json` (rope pushdown note cues).
- Suggested fix: "Let forearms rise just past parallel."

### P2-18 (optional, owner driver): a clock artefact reached the user

- Problem: the nothing-new run told the user that Hevy's dates are later than "today (2 December 2026)" and to check
  their device clock: Claude's own date differs from the fake clock (2027-08-03).
- Evidence: transcript line 1026.
- Suggested fix: give Claude the fake clock's date in the run, or have the skill take "today" from the engine.

### P2-19 (optional, owner driver): the script pre-empts the closing open question

- Problem: §7 asks the interview to end with one open "anything else" question. The skill never asked it (turn 4
  listed questions 19-24 without it; turn 5 said "that's everything") because the reply to turn 4 already held
  "Anything else: ...". The record cannot show the skill asks it.
- Evidence: transcript lines 180-210; `script.json` turn 5 reply.
- Suggested fix: answer "anything else" in its own turn, with an `expect` for the question.

## Checked and found sound (no finding)

- Hard constraints: 4 sessions, every estimate at or under 57 of 60 minutes, commercial-gym kit only, overhead
  pressing excluded, dips excluded by name after the user's correction (the over-broad "deep shoulder extension" tag
  was caught and explained, and the user chose), bench kept as the user said.
- Injury handling: cautions on seven exercises (grip, range, never behind the neck), +1 RIR on stress-2 shoulder work
  (bench, pulldown), pain rule on every routine and a STOP line once per routine, red flags named, one "not medical
  advice" line.
- Load and effort: strength top sets 3-5 at 1-3 RIR, hypertrophy 6-12, small isolation up to 25 or 30, failure only on
  low-risk isolation and machine work; rest 3 minutes on top sets, 2-2.5 on other compounds, 1-1.5 on isolation, with
  shortened rests disclosed as a trade-off.
- Starting weights: from the user's sessions with basis and confidence, medium confidence named, find-your-weight for
  three exercises without history (deadlift per D-028, which allows no unsourced proxy), first-week checks, every
  load on the kg grid; dumbbells per dumbbell.
- Notes: four-line layout plus STOP, planner text at most 394 characters (the bench note passes 400 only with the
  user's own line, 401 and 417 characters), nothing personal in any title or note (every write body read).
- Recalculation: each workout processed once (7, 11, 11, 0); progression by double progression and top-set autoreg;
  coarse steps widen the range first and ask before a large jump; the user's note line and swap kept; edits that break
  the cap asked; the easy week planned at week 8 and explained; writes only after "Save to Hevy" or "Apply changes",
  each read back; the nothing-new run sends only GETs.

## Verdict

**Not passed.** The plan is safe for this lifter and its constraints hold in every version, but four requirement
findings (P2-02 focus assistance; P2-05, P2-06 and P2-07, which leave selection, the stall and the easy week's
reversal unverified) and four correctness findings (P2-01 easy-week PROGRESS steps, P2-03 changelog, P2-04 user edit
within the cap, P2-08 explanation) are open, so P2 does not meet §12 item 4 yet. No safety finding; P2-01's code path
may be safety-relevant under a pain hold and should be checked in P3's review.

## Resolutions

Re-check by an independent Stage 6 re-checker that wrote none of the engine, skills, driver, record or review above,
2026-12-02. It covers the coach findings P2-01 to P2-08 and the reader findings P2R-01 to P2R-15 it was given (the
reader findings came with the re-check task and are not written out above). P2-09 to P2-19 (optional) were not in its
list and stay as they are.

**The refreshed record** (run of 2026-12-02T15:51Z to 16:11Z, a worktree of b7cd2ca with the working tree, settings
`.tmp/stage5/settings.json`) ended **pass**, with all three `run.json` checks passing. Every engine, data, skill and
driver file read below was last modified before the run started (the latest is `engine/progress/recalculate.mjs` at
14:55Z; the script at 15:51:08Z), and nothing under `engine/`, `data/`, `docs/`, `.claude/`, `schemas/` or `test/unit/`
changed after the record was written, so the record shows the current files. The fake listed the 192 built-in
templates the database maps (`run.json` `catalog.mode` "database"). The record now has six sessions: the build, three
recalculations after weeks 1-2, 3-5 and 6-8, one after the easy week, and a nothing-new run. The plan differs from the
one reviewed above: A is Bench Press, Seated Cable Row with Reverse Crunch, Chest Press (Machine) with Lateral Raise
(Dumbbell), Cable Curl; C is Bench Press, Lat Pulldown, Face Pull, Lateral Raise (Cable) with Rope Pushdown, Dumbbell
Curl; B and D are squat-led. Session 3 swapped the stalled squat for the leg press; session 4 put the user's two app
edits back and started the easy week; session 5 ended it.

**Commands run:**

- `node --test --test-reporter=tap` over `test/unit/notes-render`, `progress-answered`, `generator-allocate`,
  `generator-golden` and `progress-overlays` (`.test.mjs`): 343 tests, 343 pass, 0 fail.
- `node --test --test-reporter=tap test/unit/validator.test.mjs`: 313 tests, 300 pass, **13 fail** (N4). Its P2-04
  tests pass.
- `node --test --test-reporter=tap test/personas/p2-intermediate.test.mjs`: 13 tests, 13 pass.
- `python3 -I -c` one-offs, with no file written: PROGRESS lines and set counts of the s4t3 and s5t3 PUT bodies in
  `requests.json`; A's and C's bench note lengths in s4t3; every tool call per session in `permission-trail.json`;
  workout minutes per window in `events.json`.
- `grep`, `sed`, `stat`, `find -newer` and `git diff HEAD` over the record, the skills, `docs/skills/`, the engine,
  `data/` and the design.

I ran no engine subcommand by hand, made no Hevy request, applied nothing and wrote nothing but this section.

### Outcomes, coach findings

- **P2-01 (correctness): resolved.** Every PROGRESS line of the easy week reads "while lighter, hold steady: no step
  up yet." (v4, all 21 exercises, lines 39 to 302), and the s4t3 PUT bodies carry the same 21 lines. When the easy week
  ended, the s5t3 PUTs and v5 give the normal steps again (2.5 or 5 kg, 2.5 kg per dumbbell; for example bench A "top
  set at 5 with 2+ left -> add 2.5 kg"). `progressBody` returns `progress.paused` under any overlay
  (`engine/notes/render.mjs` lines 562 to 570), and the notes-render P2-01 test passes. The pain-hold side was
  confirmed in P3's re-check (P3-01).
- **P2-02 (requirement): resolved by its own re-check criterion, with remainders.**
  - v1 has the triceps at 10 against a floor of 10 (3 direct), shown as "supports the bench" (transcript 414). They are
    not among the six muscles accepted below the floor (333 to 345).
  - Code: `fillOrder` is focus, then assistance, then the rest (`engine/plan/generate.mjs` lines 757 to 763), and
    `fill` brings focus and assistance muscles to their floors first (`engine/plan/allocate.mjs` lines 373 to 384).
    VOLUME_BELOW_FLOOR and VOLUME_BELOW_TARGET now carry `class` and `focusEntryId` (generate.mjs lines 893 to 897).
    The generator-allocate P2-02 test passes.
  - Remainders: the assistance target is still the goal anchor (`volume.perfPositions.assist` 0.5 equals
    `volume.goalAnchor.mass` 0.5, `data/rules.json` lines 3413 and 3503), so the triceps sit at the floor, 5 sets under
    their target. There is no close bench variation. Trunk work still takes an upper-day slot (Reverse Crunch, 5 sets in
    A). The shortfall moved onto rear delts (6 of 10), side delts (8), upper back (8.5), lats (9), biceps (8.5) and
    calves (9); the user accepted it with those numbers. `building.md` section 11 and `docs/skills/engine.md` do not
    tell the skill to use the finding's focus link when an assistance muscle is below its floor; that case did not
    come up here.
- **P2-03 (correctness): resolved.** v4's changelog reads "Lateral Raise (Cable): sets 4 -> 3. Why: a plan check
  questioned your change in the app, and you chose to put the plan's back." and the same for the leg press (v4 lines
  386 and 387). The `PUT_PLAN_BACK` item replaces the adoption (`recalculate.mjs` lines 464 to 478), and the
  progress-answered P2-03 tests pass. Remainder under N2: line 387 names B's leg press too, which never had 5 sets.
- **P2-04 (correctness): open.** It happened again in this record, with both edits:
  - C with the user's 4th Lateral Raise (Cable) set was logged at 58.78 minutes three times (estimate 58.8). D with
    the 5th leg press set was logged at 57.48 minutes (estimate 57.5). Both are under the 60-minute cap (`events.json`,
    session 4 window).
  - The only options were "Put plan's back" (recommended) and "Keep mine unmanaged" (transcript 1041 to 1056).
  - The validator can now record and relax a session kept within the cap itself (CAP_TOO_SHORT with a `value`; the
    validator.test P2-04 tests pass). But `engine/sync/reconcile.mjs` still treats CAP_TOO_SHORT as a rule that
    cannot be kept: `KEEPABLE_CODES` (line 123) holds only REST_OUTSIDE_RANGE, SUPERSET_COMPETING and
    SUPERSET_DECLINED, and `validatorQuestion` gives such codes "Put plan's back" and "Keep mine unmanaged". So "Keep
    my change" never reaches an app edit.
  - No entry in DECISIONS settles it. Owner S4-13, with S4-11. This touches D-030's option classes, so the owner may
    need to decide. The recommendation is unchanged: offer "Keep my change", recorded with its estimate, when the
    session stays within the stated cap.
- **P2-05 (requirement): resolved.** The run used the database catalog (`run.json`; transcript line 10). 2 of v1's 21
  SWAP lines name none (Reverse Crunch, Seated Leg Curl). The others name the kind of swaps the finding listed: cable
  lateral raise, machine and dumbbell reverse flies, cable and hammer curls, dumbbell RDL, cable pull-through and
  machine row. There is still no close bench variation (under P2-02).
- **P2-06 (requirement): resolved.** The script anchors the squat on the plan and holds its effort steady
  (`anchorOnPlan`, `steadyEffort`; `events.json` lists D04AC939 as anchored and held). The squat stayed at 87.5 kg, and
  session 3 raised the stall: "Over the last 9 sessions (27 days), your barbell squat has stayed at 87.5 kg", with the
  options and why a range or set change was not on offer (transcript 879 to 887). Remainders: the script's proposal
  turn expects only "ecommended", so a run without the stall would still pass; and the change it led to is N1.
- **P2-07 (requirement): resolved.** Session 5 runs after the four easy-week workouts (`events.json`, 2027-08-02 to
  08-06, 30.7 to 36.9 minutes). The preview restores every exercise's loads, sets and effort (transcript 1204 to 1243),
  and the s5t3 PUTs carry the full sets and the normal PROGRESS lines.
- **P2-08 (correctness): resolved in the record; the skill text lags the engine.**
  - Before "Looks good", the walkthrough defines top set, back-off sets and "last set to failure" (transcript 365 to
    368). It gives bench A as "4 working sets of 3-5: a top set, then 3 lighter back-off sets of 5" (371), the squat
    and the deadlift the same way (381 and 382), and marks each failure set (377 to 402). The starting weights list
    both loads (438 and 440). The preview needed no correction, and the notes check says the layouts match (629).
  - Remainders:
    - No skills test was added; `test/skills/` holds only the frontmatter, references-and-commands and settings
      tests.
    - Four texts still say the plan summary gives no back-off loads: `building.md` section 9 item 2 ("the summary
      does not show which") and section 12 ("a top set's back-off weights are not in the summary"), `saving.md`
      section 3 item 2, and the plan summary's field list in `docs/skills/engine.md`.
    - `plan-generate` now returns `backoff` {sets, reps, load} (`plan-generate.mjs` lines 358 to 362 and 427 to 428).
      A later run that follows the text could leave the back-off loads out of the walkthrough again (N5).

### Outcomes, reader findings

- **P2R-01 (safety): resolved**, as P2-01. The easy-week preview says the notes carry "a 'hold steady' progress line"
  (transcript 1077), and they do.
- **P2R-02 (correctness): resolved.** `preview-apply.md` section 11 (lines 420 to 450) covers it:
  - never call such a preview safe;
  - never call it a bug, ask the user to report it, or point them to a maintainer;
  - name every affected line and say which value to follow.

  In this record the skill named an unexplained note change neutrally ("The preview doesn't say why", 1083), and the
  leg-press anomaly without calling it a bug (1048). With P2-01 fixed, the full rule was not exercised.
- **P2R-03 (requirement): resolved.**
  - 2 of 21 SWAP lines name none.
  - The skill gives the real checks and says nothing about the gym: "it's in your Hevy exercise list (which matched
    192 of the planner's exercises) ... nothing passed all of those checks" (431).
  - Each exercise has one reason (371 to 402), and "the only suitable option" is gone.
  - `building.md` section 11 (`SWAP_NONE`) forbids naming a cause.
- **P2R-04 (correctness): resolved.**
  - The pain rule has the no-swap branch: "If its note names no swap, or the swap hurts too, skip that exercise for
    today, carry on ... and report the pain" (675).
  - The hand-over names the two notes without a swap (658).
  - The SWAP-none line now reads "none as gentle here; if pain says stop, skip it today.".
  - Alternatives are offered only as other options the planner weighed (458), never as Hevy's swaps.
- **P2R-05 (correctness): resolved in the record**, as P2-08, with the same stale-text remainder (N5). `interview.md`
  section 13 now has "To failure" and "Top set, back-off sets" (lines 469 to 472).
- **P2R-06 (correctness): resolved for the skill; the root cause is open.**
  - At the injury follow-up the skill no longer says the bench is "not flagged". It says the groups are broad and that
    it will check the bench after the first draft (145 to 152).
  - After the first `plan-generate` it reported the bench gone and offered "Narrow the record" (299 to 305). The user
    had to answer once more, not repeat themselves.
  - Root cause not done: FOCUS_UNAVAILABLE carries only `reason` and `alternatives`, not the tag (`generate.mjs` line
    794). `data/taxonomy.json` is unchanged since 2026-11-26, with no descriptions or example exercises. So the skill
    still guessed: "It's almost certainly deep shoulder extension" (299).
- **P2R-07 (correctness): resolved in the skill text; the announcement is not visible in the record.**
  - The dry run ran only after the user's "Show me" (`permissions.jsonl` line 1, session 1 turn 10).
  - `saving.md` section 3 (lines 89 to 101) and SKILL.md step 8 (line 175) require one line before it saying that
    Claude Code will ask and that nothing is sent.
  - The driver records only each turn's final message, so whether that line came before the prompt is not in the
    record. Neither the final message nor the offer ("Nothing is sent or saved", 527) mentions the prompt.
  - No file path was given to the user (540).
- **P2R-08 (correctness): resolved.** Sessions 2 to 6 ran no `apply` without `--confirm`. Each session's only `apply`
  is the confirmed one (`permissions.jsonl` lines 3 to 6; `permission-trail.json` sessions 2 to 6).
- **P2R-09 (correctness): resolved for build-plan; the notes part stays open under P2-11.** The walkthrough says how
  each pair with different set counts runs (374, 385 and 401), and the hand-over gives the rule with examples (661;
  `building.md` section 9 item 2). The first members' DO lines still end "Rest 0 s." without naming the partner (v1
  lines 47, 65, 136, 209 and 281; v5 the same).
- **P2R-10 (correctness): resolved in the skill text; the active-overlay case was not exercised.**
  - `checkin.md` section 1 (lines 72 to 74): on a nothing-new run, check `plan-show`, and while the easy week is on,
    say so and when to run next.
  - Session 4's closing line gives that timing (1137).
  - Session 6 came after the reversal. It ran `plan-show` and said "No easy week or pain protections are active"
    (1341).
- **P2R-11 (requirement): resolved in the skill and the record; a changelog remainder.** `preview-apply.md` section 6
  (lines 233 to 238) has the rule. Session 2 explains it once (756) and gives a reason for each range change (761 to
  780), and session 4 gives one for the pushdown (1093). v4's changelog still gives that range change only "every set
  reached the top of the rep range" (v4 line 395).
- **P2R-12 (correctness): resolved.** `reconcile.md` line 24 (`mirror`): "they count as your choice, and I'll ask about
  any that doesn't fit the plan". Sessions 3 and 4 use it (831 and 993), and the questions that follow do not
  contradict it.
- **P2R-13 (correctness): resolved for the skill; the uneven choice is P2-04.** The `validator` row and section 5 of
  `reconcile.md` cover it. Session 4 turn 1 (1041 to 1046):
  - explains the buffer and how far over each session is (58.8 and 57.5 against 57);
  - says both are under 60;
  - says what "unmanaged" means and how to hand the exercise back;
  - says that a longer limit is a schedule change.

  No option affecting the same session came up together here.
- **P2R-14 (correctness): resolved**, as P2-03. `preview-apply.md` section 11 also covers a changelog that records the
  opposite of an answer.
- **P2R-15 (correctness): resolved.** `checkin.md` lines 43 to 45 cover it. Every run's example leaves question 1
  open: "1: …, 2: a" (711), "1: your answer, 2: a" (865, 1027 and 1190). Session 6 asks one question with no default
  (1329).

### New problems

- **N1 (correctness; S4-14): the stall swap put a second leg press into D and took the strength goal's main lift
  away.**
  - The recommended "Swap variation" replaced the barbell squat (a main lift for the strength goal and a favourite)
    with Leg Press (Machine) in both lower sessions.
  - D already held a leg press, so it now has two: 4 x 8-10 and 3 x 8-10, both at 150 kg, 7 sets of one machine in
    one session (v3 lines 248 to 250; transcript 914, 928, 940 and 941). The skill warned before the confirmation; the
    script took the recommended options.
  - Cause: `swapOptions` (`engine/progress/recalculate.mjs` lines 4471 to 4491) leaves out exercises of the track's
    first session only (`sessionsOfTrack(run, track.trackId)[0]`), here B.
  - D's own SWAP line, built per session, had already left the leg press out ("Squat (Smith Machine) / Box Squat
    (Barbell)", v1 line 265).
  - The `same` pick prefers the smallest load step, not a barbell variation of the same pattern, so the top-set layout
    went too.
  - Fix: check every session of a track when choosing a swap. For a strength main lift, prefer a barbell variation
    (Box Squat was available). Add a test with a two-session track where one session already holds the first swap.
- **N2 (correctness; S4-13 with S4-14): an app edit in D changed B too.**
  - "Update Routine" added a set to D's first leg press. Since the swap, that leg press shares one track with B's.
  - The first-pass preview gave B's leg press 5 sets as well, with no item or question for B; the skill had to point
    it out (transcript 1048).
  - After "Put plan's back" both came back to 4 (1075). But v4's changelog records "Leg Press (Machine) in B - Lower
    and D - Lower: sets 5 -> 4" (v4 line 387), although B had 4 sets in v3 (line 104) and in Hevy.
  - What "Keep mine unmanaged" would have done to B is not in the record.
  - Fix: apply an adopted edit only to the slot the user edited, or ask about the other sessions. The changelog names
    only the slots that changed. Add a test.
- **N3 (optional; S4-12, with S4-16 for `notesOutdated`): the easy week cut a cue that came back only through a
  mislabelled refresh.**
  - In the easy week, A's bench note lost its last HOW cue, "Press up and slightly back." (v4 line 38). C's bench kept
    it (v4 line 183).
  - Inferred cause: the longer DO line pushed the planner text of A's note, which also carries the user's own line, to
    415 characters, over the 400-character budget (s4t3 line lengths 99, 123, 53, 53 and 55, plus the user's 22).
  - The preview gave no reason (transcript 1083).
  - After the easy week the cue came back only through "Refresh notes", described as "from an older version of the
    planner's notes" (1247 and 1267 to 1269). With "Keep them" it would have stayed off.
  - Fix: render a HOW line that an overlay shortened again when the overlay ends, and give the cut a reason in the
    preview.
- **N4 (correctness; S4-11 with S4-12; outside the record): `test/unit/validator.test.mjs` fails 13 of 313 tests.**
  - All 13 are under "C14 notes within budget, plain and impersonal":
    - the 10.1 example note is over budget at 240 (NOTE_OVER_BUDGET A/A0);
    - capped notes whose stored lines hold get NOTE_AT_CAP;
    - the stored-line checks label DO next to HOW or SWAP.
  - These failures are in the tree the run used. The cause was not investigated. Since HEAD, `data/notes/en.json`
    added `do.aim` "(aim for N)" and `render.mjs` and `validate.mjs` changed; whether those cause the failures is
    unverified. `docs/STATUS.md` does not list these failures.
- **N5 (correctness; build-plan, with the owner of `docs/skills/engine.md`): the skill text says the plan summary has
  no back-off loads, but it now has them.** The texts are `building.md` section 9 item 2 and section 12, `saving.md`
  section 3 item 2, and `docs/skills/engine.md`'s plan summary fields; the engine returns `backoff` (P2-08). Fix:
  render the top set and back-off sets with both loads from `backoff`, list back-off loads with their basis in section
  12, and add `backoff` to engine.md's field list.

Open after this re-check: P2-04 (correctness), with N1, N2, N4 and N5 (correctness) and N3 (optional) new. The
remainders above (P2-02, P2-06, P2-08, P2R-06, P2R-09, P2R-11) are noted under their findings.

## Resolutions (close round, static)

Re-checker: an independent close-round agent that wrote none of the engine, skills, record or findings. Written
2026-12-02 against the current working tree. This is not a new skill run: the record predates the fix round, so each
finding is judged on the code, data, skill text and design, with engine runs on synthetic input where that settles it.

**Commands.**

- `node --test --test-reporter=tap test/unit/validator.test.mjs`: 316 tests, 316 pass.
- `node --test --test-reporter=tap test/unit/reconcile-questions.test.mjs test/unit/progress-answered.test.mjs`: 87
  tests, 87 pass.
- `node --test --test-reporter=tap test/unit/progress-swaps.test.mjs test/unit/reconcile-rebase.test.mjs`: 204 tests,
  204 pass.
- `node --test --test-reporter=tap test/unit/store-apply-recalc.test.mjs test/unit/store-versions.test.mjs
  test/unit/store-markdown-plain.test.mjs`: 102 tests, 102 pass. Both store files were on the fix round's failing
  list.
- `node --test test/e2e/recalc-dry-run.test.mjs test/e2e/cli-contract.test.mjs`: 9 tests, 9 pass.
  `recalc-dry-run.test.mjs` runs the CLI against the local fake. Its week-2 test is the P2-04 case end to end (below).
- `node --test --test-reporter=tap test/personas/p2-intermediate.test.mjs`: 13 tests, 13 pass. The harness run's
  STALL proposals list no swap target (N6).
- `npm run test:skills`: 159 tests, 146 pass, 1 fail, 12 skipped. The failure and the skips are the uninstalled
  `.claude/settings.json` (D-050).
- `python3 -I` over `data/exercises/knee.json`: Squat (Barbell)'s swaps, with each target's role, type and step.
- A scratch probe, `.tmp/p2-recheck/n2-changelog.test.mjs`, now deleted. It rendered `renderPlanMarkdown` on the
  store-markdown fixture with a row shared by A and B, a retired split track of it, and an `OPTION_APPLIED`
  `PUT_PLAN_BACK` item scoped to B's slot on the split track. Output: "- Seated Cable Row - V Grip (Cable): sets 4 ->
  3. Why: a plan check questioned your change in the app, and you chose to put the plan's back."
- I did not run the full suite: it rewrites every persona's `.tmp/personas` record, which other re-checkers may be
  reading. No real Hevy request was made, and nothing was applied.

| Finding | Outcome |
| --- | --- |
| P2-04 (correctness) | Resolved. No DECISIONS entry yet (optional) |
| N1 (correctness) | Resolved. An optional remainder on which variation is picked |
| N2 (correctness) | Resolved. An optional remainder on the changelog wording |
| N4 (correctness) | Resolved |
| N5 (correctness) | Resolved |
| N6 (correctness, new) | Open: a swap option is offered without naming the exercise it swaps to |

- **P2-04.**
  - `engine/sync/reconcile.mjs` now has `WITHIN_LIMIT_CODES` (`CAP_TOO_SHORT`, line 129). `findingClass` (line 3484)
    makes such a finding keepable while the validator's `decisionFor` can record it. That holds when the estimate is
    within the cap itself, or within an accepted `CAP_OVERRIDE` (`engine/plan/validate.mjs` `AMOUNTS.CAP_TOO_SHORT`,
    lines 85 to 89). Past the cap itself it stays in the class that cannot be kept.
  - The question then offers "Keep my change" first, then "Put plan's back". It lists the finding with the estimate as
    `value` (`keptFinding`), and its text gives the estimate, the time the plan allows and the cap (`timeReason`).
  - `applyAnswered` (`engine/progress/recalculate.mjs` line 538) records the decision with that value. The decision
    therefore relaxes that session and no longer one (`decisionCovers`).
  - End to end, in `recalc-dry-run.test.mjs` lines 225 to 231: a rest the user lengthened takes B past the plan's time
    but within the 70-minute cap. The question offers and recommends "Keep my change". After that answer, the preview
    has no question and issues a token.
  - Unit tests cover within the cap, past it, within an accepted CAP_OVERRIDE, and a mix with codes that cannot be kept:
    `reconcile-questions` lines 485 to 530, and `progress-answered` "Keep my change on a session past the plan's time".
  - `reconcile.md` line 85 tells the skill how to explain the margin and the two cases. DESIGN.md section 9 and the
    reconciliation design record the rule.
  - Remainder (optional): `docs/DECISIONS.md` has no entry for this refinement of D-030's option classes. D-030 does
    not list codes, so it is not contradicted. BRIEF §6 keeps the time cap unless the user decides otherwise, and the
    cap still binds. Only the planner's own margin yields to the user's explicit answer. So I read this as a threshold
    choice, not an owner trade-off. A DECISIONS line would make it binding.
- **N1.**
  - `swapOptions` (`recalculate.mjs` lines 4623 to 4648) now leaves out every exercise held in any active session of
    the track (`heldWithTrack`, line 4653), not only the first session's. `offerPain` and `skipProposal` pass the same
    set.
  - `swapHeldBlocked` (line 4662) checks the target again when a SWAP or SWAP_VARIATION is priced or accepted. It
    blocks a target held there since the offer (`NO_ELIGIBLE_SWAP`, cause `in_session`).
  - On a top-set or linear track, `same` and `finer` rank first a candidate that keeps the track's method
    (`swapInMethod`).
  - `progress-swaps.test.mjs` lines 640 to 723 cover all three, with a two-session track where one session already
    holds the first swap.
  - With the real database and P2's commercial gym, Squat (Barbell)'s same-stimulus swaps are, in order: Leg Press (now
    excluded, since D holds it), Hack Squat, Squat (Smith Machine), Goblet Squat and Belt Squat. Only the Smith squat
    is a `main` weight_reps entry. D's own v1 SWAP line names it, so it passes P2's pool. It keeps `top_backoff` for a
    strength intermediate, so the stall swap would now be Squat (Smith Machine) with its top set, not a second leg
    press. This is derived from the code and the data; I did not run session 3 again.
  - Remainder (optional): the preference is by method, not by equipment. Box Squat (Barbell) is only
    `joint_friendlier` in the database, so it is never the `same` pick. In a gym without a Smith machine (or another
    main variation), the stall swap still takes an accessory and drops the strength goal's top-set main lift.
- **N2.**
  - The rebase now groups the slots of an edited track by how the run leaves each one (`trackGroups`,
    `engine/sync/reconcile.mjs` lines 2238 to 2267). It moves edited slots that the track's other slots do not share to
    a track of their own (`splitOff`, lines 2278 to 2307). The split track carries the head's progression state, the
    overlays covering the track and the slot's open exposures. The adopted record names the new track and `splitFrom`.
  - This applies to every adopted set count or range, including an Update Routine result. So D's added leg press set
    no longer reaches B, and the first-pass preview has nothing to show for B.
  - `progress-answered.test.mjs` "answers on an edit made on one slot of a track other sessions share" covers each
    answer:
    - "Put plan's back": the slot rejoins the head's track with its sets, the split track is retired, and the changelog
      has one `PUT_PLAN_BACK` item scoped to the edited slot;
    - "Keep my change": the split track keeps 5 sets, and the others keep 4;
    - "Keep mine unmanaged": only the edited slot leaves management, and the others keep the head's track and sets;
    - an edit in two sessions answered in one.
  - `reconcile-rebase.test.mjs` "Stage 6 P2 N2" covers the split itself.
  - Remainder (optional): the probe above shows that a put-back item on a split track reads "<exercise>: sets 5 ->
    4" and names no session. `trackLabel` finds no active slot on the retired split track. It no longer names a
    session that never changed, which was the defect. But when two sessions share the exercise, it does not say which
    one the user's edit was in.
- **N4.**
  - `validator.test.mjs` passes 316 of 316. Two causes were fixed for the right reasons.
  - The "aim for N" DO wording (`aimedReps`, `engine/notes/render.mjs` line 475) adds nothing at the bottom of the
    range, which is a fresh build's target. The 10.1 budget fixture now sets the target there to match DESIGN 10.1's
    254-character example (`validator.test.mjs` lines 2355 to 2365). A new test measures the raised target: 249
    characters at level 2, blocking at 248 (lines 2408 to 2420).
  - NOTE_AT_CAP no longer labels DO when the stored DO differs from this run's only in its aim. `doLinesOf`
    (`validate.mjs` lines 1876 to 1910) renders every rep target in the range (`repTargets`). The aim is a rep goal
    inside the range that the set rows already hold, never a safety change. A changed effort still labels DO (the test
    at line 2969).
- **N5.**
  - `building.md` section 9 item 2 (lines 233 to 239) shows a top-set lift with both loads ("1 x 3-5 at 57.5 kg, then
    2 x 5-6 at 52.5 kg") from `backoff`. It notes that the summary's `sets` counts both kinds of set, while
    `plan-show`'s counts the top set alone.
  - `building.md` section 12 (lines 393 to 395) gives the back-off load with the top set's basis and confidence.
  - `saving.md` section 3 item 2 (lines 76 to 78) says the same for the preview.
  - `docs/skills/engine.md` lines 133 to 135 list `backoff` among the summary's fields.
  - The engine matches the text: `plan-generate.mjs` `exerciseLine` (line 427) reads `backoff` from the routine's set
    rows (`_view.mjs` `exerciseSets`), and `sets` is the generator's `workingSets`. `cli-contract.test.mjs` checks the
    summary's back-off sets and loads against the write plan.
  - No text still says the summary lacks back-off loads.
- **N6 (correctness, new; S4-16 for `recalc-preview` and `plan-show`, with the recalculate-plan skill and DESIGN
  5.3): a swap option is offered without the exercise it swaps to.**
  - `optionView` (`engine/commands/recalc-preview.mjs` line 1608) passes an option's `load`, `repRange`, `target`,
    `expectedReps` and `sets`. It drops `effect.entryId` and `templateId`, the exercise a SWAP_VARIATION or SWAP
    would put in. `plan-show`'s open proposals give only `id`, `validatorOk` and `blockedBy`. DESIGN 5.3's option
    shape has no field for the target either.
  - So the user chooses "Swap variation" without knowing what it becomes. The record shows this: "The next preview
    shows which one before anything is saved" (transcript 882). The leg press, and the duplicate in D, were named
    only after the user had accepted (914 to 941). P3's transcript has the same line (1008 and 1013).
  - The harness run above shows the same: its week-7 STALL proposals on the squat offer SWAP_VARIATION with no target.
  - With N1 fixed, the target is a sound one, but the user still accepts it blind and needs a second round to back
    out.
  - Fix: carry the target's exact Hevy title (and its method or layout when that changes, for example "keeps the top
    set") on SWAP_VARIATION and SWAP options in the preview and in `plan-show`. Add it to DESIGN 5.3. Have
    `preview-apply.md` name the target before the user chooses. Test it in `cli-proposals.test.mjs` with a computed
    target.

Open after this re-check: N6 (correctness, new). Optional remainders: a DECISIONS entry for P2-04, N1's preference by
method rather than equipment, and N2's put-back line naming no session. P2-04, N1, N2, N4 and N5 are resolved. N3
(optional) and the earlier remainders were not in this round's list.

## Final review (2026-12-03)

Reviewer: an independent critical-coach agent that wrote none of the planner, its skills, the driver, this record or the
sections above. Record reviewed: the run of 2026-12-03T03:02Z to 03:21Z (`run.json`: outcome pass; a worktree of
dfba2ad with uncommitted changes; settings `.tmp/stage5/settings.json`; catalog mode `database`, 192 templates; six
sessions, 29 turns). Read in full: `script.json`, `transcript.md`, `turns.json`, `previews/`, `plans/` v1 to v5, all 21
write bodies in `requests.json`, `events.json`, `permission-trail.json`, `permissions.jsonl`, `run.json`. Judged
against BRIEF §1 and §6 to §10 and the persona's hard constraints. Engine code, `data/rules.json`, the database, the
design and DECISIONS (D-052 to D-066 included) were read only to find causes and to avoid re-raising recorded choices.

**Commands.**

- `node` one-offs (a script in the session scratchpad, since deleted) over `requests.json`: each write body's set
  rows, DO and PROGRESS lines, note lengths and user lines, plus a scan of every body for the persona's names and for
  injury words. Further one-offs over `events.json` and `permission-trail.json`.
- Scratch probe `.tmp/p2-final/stall-evidence.test.mjs` (deleted) on `test/unit/progress-harness.test.mjs`'s
  `runChain`: run 1 had three non-improving Lat Pulldown exposures over 10 days (11-02, 11-06, 11-12), and run 2 two
  lighter exposures (11-16, 11-19) passed as `evidenceOnly`, as an easy week makes them. Output: run 1 `PROGRESSING`,
  `noProgress` 3, no proposal; run 2 `STALLED` with `STALL` `NO_PROGRESS` `{exposures: 3, spanDays: 17}` and options
  `SWAP_VARIATION`, `SET_COUNT`, `EASY_WEEK` (P2F-01, P2F-03).
- `node --test test/personas/p2-intermediate.test.mjs test/personas/skill-driver.test.mjs`: 64 tests, 64 pass.
- `grep` and `sed` over `engine/progress/`, `engine/commands/`, `data/`, the skills, `docs/skills/engine.md` and the
  design.

I made no Hevy request and applied nothing. The only things I wrote were this section and the deleted scratch file.

### Validator, writes, key and privacy

- **Every version passed the validator.** Each of the five `apply --confirm` calls used a token. `plan-preview` and
  `recalc-preview` issue a token only when the validator passes and no question is open (`plan-preview.mjs` lines 140
  to 157 return `VALIDATION_FAILED` and stage nothing; `recalc-preview.mjs` line 180). Each of v1 to v5 has
  "Read-back: verified" (line 10). The build turn says "The draft has passed the planner's checks" (transcript 317).
- **Writes:** one dry run (s1t10). Five confirmed applies, each in its confirmation turn: "Save to Hevy" (s1t11) and
  "Apply changes" (s2t2, s3t3, s4t3, s5t3). Session 6 sent only GETs. All three `run.json` checks pass, with
  `keyLeaks` 0.
- **D-012:** neither of the persona's names appears in any write body. "shoulder" and "pain" appear only in database
  cues ("shoulder blades pinched", "Elbows below shoulders") and in the general pain rule.
- **The user's note line:** "Grip one finger wider." is kept in all four A bench PUTs. The planner text of every note
  is at most 393 characters, STOP aside.

### Per version

- **v1 (build, 2027-06-07).**
  - Hard constraints hold: 4 sessions; A 57, B 55, C 57 and D 57 minutes against the 60-minute cap; commercial-gym kit
    only; no overhead pressing; dips excluded by name after the user narrowed the shoulder record; the bench kept, as
    the user said it does not bother the shoulder.
  - I re-added the weekly sets by hand from the tables, and they match: chest 14, triceps 10, side delts 8, rear delts
    6, lats 9, upper back 8.5, biceps 8.5, abs 10, glutes 18.5, quads 13, hamstrings 12, calves 9.
  - Six muscles are below the floor. The user accepted them with the numbers and the cap options in front of them
    (transcript 289 to 313). Push and pull are 14 and 13; knee and hip 11 and 12. Every major muscle is trained twice
    a week.
  - Top sets of 3-5 at 1-3 RIR with 3 minutes' rest. The bench and pulldown, at shoulder stress 2, have one more rep
    in reserve. Hypertrophy work is 6-12 and 8-12, isolation work up to 30 reps, and failure only on isolation and
    machine work.
  - Ramp sets come before the first bench and squat of each day. Each starting weight is given with its basis and
    confidence.
  - Sound, apart from the open optional remainders below.
- **v2 (2027-06-21).** Seven workouts, each counted once.
  - Calibrations are sensible: row and chest press 55 kg, deadlift 90/82.5 kg from the logged effort.
  - Loads go up one step where every set reached the top. Elsewhere the rep targets rise, and each range change is
    explained (transcript 702 to 729). The user's note line is kept.
  - Sound.
- **v3 (2027-07-12).**
  - The app swap from Seated to Lying Leg Curl in D is kept as the user's choice.
  - The barbell squat stall (9 sessions over 27 days) is real and was explained. The swap target was named before the
    user chose ("use Squat (Smith Machine) instead", 840), and D has no second leg press. N6 and N1 are fixed.
  - Two new findings: the recommendation itself (P2F-04), and the shoulder cue the swap dropped (P2F-05).
- **v4 (2027-08-02).**
  - C's extra Lateral Raise (Cable) set (58.8 minutes) was offered "Keep my change", recommended. D's extra Smith squat
    set, past the cap, was offered "Put plan's back" or "Keep mine unmanaged" (993 to 999). This follows D-066, and
    the extra set reached D only (945). P2-04 and N2 are fixed.
  - The planned easy week came at week 8, inside §6's 4 to 8 weeks. It halves the sets, takes loads to about 90 % of
    the post-easy targets, adds 2 RIR (capped at 4) and has no failure set.
  - All 21 PROGRESS lines in the s4t3 PUTs read "while lighter, hold steady", so P2-01 is fixed. v4's changelog
    records both put-backs (lines 387 and 388), so P2-03 is fixed.
- **v5 (2027-08-09).**
  - The easy week ends correctly: the loads, sets and effort of v4's post-easy targets come back, the PROGRESS lines
    give normal steps again, and the user's note line is kept.
  - The squat stall proposal that opened in this run is wrong in three ways (P2F-01 to P2F-03). It was left unanswered,
    so nothing was applied from it. It stays open in v5 ("Open proposals") and is repeated in session 6 (1284).
- **Session 6 (2027-08-10).** Nothing new, so only GETs, no change, one check-in question with no default. Correct.

**Earlier findings this record shows fixed:**

- P2-01, P2-03, P2-04, P2-05 (192 templates; v1 has 2 SWAP-none lines) and P2-06.
- P2-07: the easy-week reversal.
- P2-08 and N5: the walkthrough gives both top-set and back-off loads (333 and 346).
- P2-18 and P2-19 (the open question, 207).
- N1, N2 and N6.
- P2R-09's note half: "Rest 0 s, go straight to the superset partner" (D-055).

### Findings

#### P2F-01 (correctness; S4-14, `engine/progress/decide.mjs`): a stall opened on the easy week's sessions

- **Problem.** Session 5 opened `STALL` `NO_PROGRESS` on Squat (Smith Machine): "hasn't moved forward over your last
  3 squat sessions, across two weeks" (transcript 1154 to 1158). Session 5's only workouts were the four easy-week
  sessions (`events.json`, 2027-08-02 to 08-06, 32 to 37 minutes). They were all done under the `EASY_WEEK` overlay,
  so all of them are evidence only (`recalculate.mjs` `decideContext`, lines 2790 to 2797), and the run had no usable
  exposure. Session 4, which had all the usable ones, found the opposite: "Reps went up at this weight", and no stall
  (1032).
- **Cause.** `decide` sets `track.lastExposureAt` from every exposure, evidence-only ones included (line 305). When a
  run has no usable exposure, the stall test measures the span to that date (line 1062). So the easy week stretched
  session 4's three non-improving exposures over about 10 days past `progression.stall.minSpanDays` (14). The probe
  above reproduces it: no stall after run 1, then `spanDays` 17 in a run made only of evidence-only exposures. A
  deliberately lighter week is no evidence of a plateau, and the rule's own rationale ("3 exposures over 14+ days")
  is not met.
- **Fix.** Measure the span to the last usable exposure, recorded apart from `lastExposureAt`. Open no `NO_PROGRESS`
  stall in a run without a usable exposure. Add the probe as a unit test. Add an `expect` to P2's session 5 script
  that no stall is raised right after the easy week.

#### P2F-02 (correctness; S4-14, `decide.mjs` `reanchor`): the recommended range option is about 10 % too heavy

- **Problem.** The recommended "Change rep range" option was 8-12 at 65 kg (transcript 1158). The lifter's top set at
  67.5 kg was 4 reps: session 4 set the aim to "5 (was 3)" by the one-more-than-the-weakest-set rule (1032; v4 line
  403).
- **Cause.** With no usable exposure (P2F-01), `reanchor` (lines 1345 to 1363) takes `A = rx.load` (67.5) with
  `rMed = lo2` (8) and `rir = rirMin` (1). It computes floor(67.5 x 39 / 40) = 65, which is exactly the offered load.
  That assumes 67.5 kg was lifted for 8 reps.
- **The right load.** The same relation from the logged 4-rep top set gives about 59 kg, so 57.5 kg on the grid. At
  65 kg it predicts about 6 reps to failure. That is below the range floor of 8 at the 1-2 RIR the note prescribes on
  a heavy compound (§6 Effort). The option was not taken here.
- **Fix.** Re-anchor from the last usable exposure stored on the track, and on a `top_backoff` track from the top
  set's own reps. Never assume `lo2` reps at `rx.load`. Without usable evidence, offer no range option. Add a test.

#### P2F-03 (correctness; S4-14, `decide.mjs` and `proposals.mjs`): a second easy week offered three days after one ended

- **Problem.** The same proposal offered "Easy week: another lighter week" on 08-09 (transcript 1160). The easy week
  had ended with the workout of 08-06.
- **Cause.** `buildTrackProposal` pushes `EASY_WEEK` on every stall (`decide.mjs` line 1139). `easyWeekAllowed`
  (`recalculate.mjs` line 5082, false while an easy week is active or within `easyWeek.minGapDays`) only feeds
  `rankStall`.
- **Why it matters.** The rules file's rationale for `easyWeek.minGapDays` is that a fatigue signal within 14 days of
  an easy week gets a set cut and a question about other causes, "not a second easy week". A careful coach would not
  offer a second deload days after the first.
- **Fix.** While `easyWeekAllowed` is false, list the stall's `EASY_WEEK` as blocked with a reason code the skill text
  explains, or leave it out. Add a test.

#### P2F-04 (correctness; S4-14, `proposals.mjs` `rankStall` and `recalculate.mjs` `recommendedAfterPricing`, with the progression design): the lifter's favourite was swapped out by a fallback

- **Problem.** Session 3 recommended "Swap variation": Squat (Smith Machine) in place of Squat (Barbell) on both lower
  days (transcript 833 to 843). The barbell squat was the strength goal's main lift and one of the user's stated
  favourites. The Smith squat is rated "middle for strength", against the barbell squat's "top" (v3 line 324, v1
  line 323), and restarted at 67.5 kg against 87.5 kg.
- **Not a reasoned choice.** The design's ranking (`progression-and-versions.md` "Stall ranking") recommends
  `SWAP_VARIATION` only near the rep cap or for a track at least 12 weeks old. This track was 5 weeks old: its first
  exposure was 06-08 and the run 07-12, and `rankingInputs` counts only the track's own exposures. Quads at 13 sit
  below the band midpoint, so the ranked choice was `SET_COUNT`, then `CHANGE_REP_RANGE`. Both were blocked by C5,
  the time check (the skill said "plan checks rule them out" after its grep for C5). The fallback, "first passing
  option in list order" (`proposals.mjs` line 139), then chose the swap ahead of `EASY_WEEK`.
- **Why it matters.** The skill warned that it would replace a favourite, but §1 ranks stated preferences above
  theoretical optimality. §6 Goals asks main-lift specificity for strength. Easy week, "Not now" and keeping the
  barbell squat with a time trade-off were all available.
- **Fix.** Define the fallback when the ranked option is blocked: never recommend swapping away a favourite or a
  strength-goal main lift before `variationAfterWeeks`. Recommend the next non-swap option, or put the blocked range
  or set option with its time cost to the user, as D-031 does for a put-back. Add a test with the range and set
  options blocked on a 5-week-old main lift that is a favourite.

#### P2F-05 (correctness; database, the knee, hip and trunk-calves-neck slices): the Smith squat dropped the shoulder cue

- **Problem.** The build told the user the squat was adjusted for the shoulder: "Wider grip on the bar" (transcript
  406 and 566; v1 lines 118 and 263). After the swap, the Smith squat's HOW line has no shoulder cue (v3 lines 119 and
  264; s3t3 PUTs). Neither the preview nor the changelog says so, although the lying leg curl's changelog line does
  (v3 "safety cautions in its note updated").
- **Cause.** `barbell_back_squat` has shoulder stress 1 and the shoulder caution. `smith_machine_squat`, `box_squat`,
  `barbell_good_morning` and `smith_machine_calf_raise` put a bar on the upper back at the same shoulder stress 1 but
  carry no shoulder caution. C2 asks for a caution at stress 1 only "when it has one", so the validator passes.
- **Severity.** The user did not name squats as aggravating, so this is not rated safety. But a careful coach would
  keep the grip cue for a cranky shoulder on any bar-on-back lift.
- **Fix.** Give every bar-on-back entry the back squat's sourced shoulder caution, and add a db test that entries with
  that bar position share it. Have a swap's preview row say when a cue for a reported region is lost.

#### P2F-06 (optional; S4-16 `recalc-preview.mjs` `optionView`, with `docs/skills/engine.md` and `preview-apply.md`): a blocked option's reason reaches the skill as a check id

- **Problem.** `blockedBy` carries raw validator ids such as `C5` (`recalculate.mjs` `priceOptions`).
  `preview-apply.md` explains only codes such as `TIME_CAP`, so the user was told "the planner's plan checks rule them
  out" (transcript 835) and "doesn't pass the plan's checks" (1163). The user was never told that a new rep range or
  an extra set would take the session past 60 minutes.
- **A stray command.** The skill grepped `DESIGN.md` for the id. The driver denied it (`permissions.jsonl`, s3t1). In
  a lifter's session that is a permission prompt.
- **Fix.** Map the validator id to a plain reason code (C5 to `TIME_CAP`) in `optionView`, or list the ids in
  `engine.md`.

#### P2F-07 (optional; recalculate-plan): message slips the skill corrected or that confuse

- Session 3 turn 0: "3× A ... minus one A, so 2× A" (transcript 782).
- Session 4 turn 0: "They fit the plan, so I'm keeping them" (945), retracted one turn later (989). `reconcile.md`
  line 24 already says "I'll ask about any that doesn't fit the plan".
- "about 60 minutes, which is over your limit" for a 60-minute cap (997; D logged 60.03).
- An unsourced reason for the swap: "The machine's guided bar often gets progress going again" (840).
- "The engine's suggestion" in session 6 (1284), where the skill says "the planner".
- No user decision rested on a wrong statement.

#### P2F-08 (optional; S4-15, `engine/store/markdown.mjs`): v4's plan.md mixes easy-week and base figures

- **Problem.** v4's weekly-sets table gives the easy week's sets, with every muscle under its floor (lines 344 to
  359), under the text "the validator checked them against it before saving". Its minutes are the base estimates
  (lines 367 to 370: 57, 55, 57 and 57; the easy-week sessions were logged at 32 to 37 minutes). Neither is labelled.
- **Fix.** Label both as this week's or the plan's.

### Earlier optional remainders still open in this record

- **N3 (S4-12 with S4-16).** The easy week cut A bench's last HOW cue ("The preview gives no reason", 1024). The cue
  came back only through a "Refresh notes" question that called the line "older than the planner's current version"
  (1165). With "Keep them" it would have stayed off.
- **P2-02 remainders (S4-10).**
  - The triceps sit at their floor (10, 3 direct sets).
  - There is no close bench variation; `close_grip_bench_press` exists, and the chest press was chosen as lighter on
    the joints.
  - A spends 5 Reverse Crunch sets on an upper day while the rear delts sit at 6 for a lifter with a cranky shoulder.
- **P2-12 and P2-13 (rules).** The chest press and the lateral raise, both cued for the shoulder, are paired, and the
  lateral raises and face pull, also cued, take their last set to failure.
- **P2-14 (S4-10).** No ramp set before B's deadlift top set, and the same squat prescription on B and D.
- **P2-15 (recalculate-plan).** A, the heavy bench day, was the only session ever missed (06-07, 06-28, 07-26), and no
  run mentioned it.
- **P2-16 (S4-06).** The pre-fills were 3 days and 50 minutes, and "Both together" for dumbbells.
- **N2 remainder (S4-15).** The put-back line "Squat (Smith Machine): sets 5 -> 4" names no session (v4 line 388).
- **P2R-06 root cause (S4-10).** `FOCUS_UNAVAILABLE` still carries no tag, so the skill could say only that "one of
  your two" groups covers the bench (267). It handled that honestly.
- **P2-06 remainder (driver).** The script's proposal turn still expects only "ecommended".

### Verdict

**Not passed.** Every version passed the validator. The hard constraints (days, the 60-minute cap, equipment, the
shoulder) hold in every version, the write, key and privacy checks pass, and the earlier requirement and correctness
findings listed above are fixed in this record. Five correctness findings are open: P2F-01, P2F-02 and P2F-03 (the
post-easy-week stall and its options) and P2F-04 (the fallback recommendation), all owned by S4-14, and P2F-05 (the
database). There are no safety or requirement findings, and three optional ones (P2F-06 to P2F-08). P2 does not yet
meet §12 item 4.

## Last round (2026-12-03)

Reviewer: an independent re-checker and critical coach that wrote none of the planner, its skills, the driver, this
record or the sections above. Record reviewed: the run of 2026-12-03T11:21:23Z to 11:40:52Z (`run.json`: outcome pass,
failure null; a worktree of 09a9c99 with uncommitted changes; settings `.tmp/stage5/settings.json`; catalog mode
`database`, 192 templates; six sessions, 29 turns). Read in full: `script.json`, `transcript.md`, `previews/`, `plans/`
v1 to v5 and the diffs between them, every write body in `requests.json`, `events.json`, `turns.json`,
`permission-trail.json`, `permissions.jsonl` and `run.json`. Judged against BRIEF §1, §6 to §10 and the persona's hard
constraints. DECISIONS D-052 to D-076 were read so as not to re-raise recorded choices (D-065 and D-066 stand as they
are; D-073 rules out a weekly per-region stress budget).

**Commands.**

- `python3` one-offs, inline (no file written), over `.tmp/stage6/final-correctness.json` and `final-findings.json`
  (this persona's five open findings and the seven earlier ids), and over the record: the write bodies (set rows, note
  lengths, the user's note line, the squat's sets in each write, the persona's two names), `events.json`, `turns.json`
  (all 29 turns exit 0, none timed out or errored, 0 denials), `permission-trail.json` and `permissions.jsonl` (6 asks,
  the six apply calls, all allowed).
- `diff` of each plan version against the one before.
- `node --test test/unit/progress-counters.test.mjs test/unit/progress-ranking.test.mjs
  test/unit/progress-proposals.test.mjs test/db/caution-notes.test.mjs`: 106 tests, 106 pass.
- `node --test test/personas/p2-intermediate.test.mjs test/personas/skill-driver.test.mjs`: 69 tests, 69 pass.
- `npm run validate`: `pass: true`, V1 to V12 pass, 0 errors, 8 warnings.
- `git check-ignore -v test/personas/records/p2-intermediate/plans/upper-lower-4x-v1.md`: exit 1, not ignored;
  `git ls-files` lists all 13 files under `plans/` and `previews/`.
- `grep` and `sed` over `engine/progress/`, `engine/commands/`, `engine/store/markdown.mjs`, `data/rules.json`,
  `data/exercises/`, the skills, `docs/skills/engine.md` and the design.

I made no Hevy request, applied nothing, created no scratch file and wrote only this section.

### Open findings re-checked

- **P2F-01 (correctness): resolved.** A run that counts no exposure opens no stall, and the span runs to the last
  counted exposure (`decide.mjs` line 1119). The final review's probe is now a passing unit test
  (`progress-counters.test.mjs`, "the stall span counts only the streak's own exposures"). In this record every squat
  exposure of session 4 (six, under the squat's own easy week) and of session 5 (two, under the plan's) is evidence
  only, and neither run opened a stall: "the planner raised no questions or proposals" (transcript 1253), and v5 has
  "Open proposals: None" (lines 368 to 370). Optional remainder (driver): no `expect` checks that session 5 raises no
  stall, since `expect` lists only labels that must appear.
- **P2F-02 (correctness): resolved.** `reanchor` (`decide.mjs` 1449 to 1463) reads the latest counted exposure's
  evaluated sets, which on a top-set track is the top set alone, and returns null without one, so no range option is
  offered then. The P2F-02 tests in `progress-counters.test.mjs` pass. In the record, session 3's range alternative
  was "72.5 kg for 8-12" (transcript 920). That is what the rule gives from a 3-rep top set at 87.5 kg with `rirMin` 1:
  floor(8750 x 34 / 40) = 7437, so 72.5 kg on the grid. At 72.5 kg the shared relation predicts about 11 reps to
  failure, so 8-12 at 1-2 RIR is reachable. This is my own arithmetic; the 3 reps are inferred from the aim of 4,
  "one more than your weakest set".
- **P2F-03 (correctness): resolved in code and tests, not exercised by this record.** A stall's `EASY_WEEK` is listed
  blocked, `RECENT_EASY_WEEK`, while `easyWeekAllowedFor` (`recalculate.mjs` 5266) is false (`decide.mjs` 1211).
  `preview-apply.md` line 100 and `engine.md` line 270 tell the skill how to word it. The `runRecalc` tests in
  `progress-ranking.test.mjs` ("a stall's easy week waits out easyWeek.minGapDays") pass. No stall followed an easy
  week in this record. The same back-to-back problem now comes through the plan's planned easy week instead (N1).
- **P2F-04 (correctness): resolved, and shown in the record.** Session 3's squat stall (9 sessions over 28 days,
  06-11 to 07-09 by `events.json`) recommended "Easy week ... for the squat only". It listed "Swap variation: switch to
  Squat (Smith Machine)" with its target named, and said the range and set options would run the session over its
  time (transcript 912 to 920). `rankStall` (`proposals.mjs` 133 onwards) never recommends the swap on a kept track
  younger than 12 weeks, and the design records the rule (`progression-and-versions.md` 482). The barbell squat stays
  in B and D in every version.
- **P2F-05 (correctness): resolved.** Every `bar_on_back` entry (back squat, box squat, Smith squat, good morning,
  Smith calf raise) rates the shoulder 1 and carries the back squat's sourced caution "Wider grip on the bar."
  (checked in `data/exercises/`). The three P2F-05 tests in `caution-notes.test.mjs` pass, and so does `db-validate`.
  In the record the squat's HOW line keeps "Wider grip on the bar." in all 10 B and D writes, easy weeks included.
  Optional remainder (S4-15, S4-16): the half that says when a swap loses a reported region's cue exists only as the
  changelog's generic "a safety caution taken out of its note" (`markdown.mjs` `cautionText`, 908). No swap in this
  record exercised it.
- **The earlier ids P1F-01, P1F-02, P4F-01, P6F-01, P8-F03, P8-F04 and FR-01** belong to p1, p4, p6, p8 and p9, not
  to p2. Where their rule reaches this record, it holds:
  - FR-01: the plan versions are committed. Nothing in the record is ignored, all 13 plan and preview files are
    tracked, and `.gitignore` line 11 reads `/plans/`.
  - P8-F03: the opener says "This is general fitness guidance, not medical advice." (transcript 23), and
    `generalGuidanceInFirstAnswer` passes.
  - P8-F04: B's single-leg calf raise goes to failure with "other on a wall" (v1 137).
  - P1F-01: the stall's 28 days are calendar days.
  - P6F-01 does not apply, since there is no medical reason.
- **This persona's optional findings:**
  - P2F-06 is resolved here: the skill ran no grep for a check id and gave the time reason in plain words (920).
  - P2F-07: the five slips it listed are gone (862, 1029, 1081; session 6 no longer says "engine"). One new small
    slip is O1.
  - P2F-08: the weekly-sets table now has a "This easy week" column (v4 331 to 350). The minutes are still the plan's
    57, unlabelled (v4 358 to 361). Optional.

### Validator and scenario

- **Every version passed the validator.**
  - `plan-preview` and `recalc-preview` stage nothing and issue no token when the validator fails
    (`plan-preview.mjs` 152; `recalc-preview.mjs` 1183).
  - `apply` runs the validator again before it writes (`apply.mjs` lines 11 and 12).
  - Each of the five confirmed applies (s1t11, s2t2, s3t3, s4t3, s5t3) used a token, and v1 to v5 each say
    "Read-back: verified" (line 10). The build turn says the plan "passes every check" (369).
- **Every session ran.**
  - `run.json` lists 6 sessions of 12, 3, 4, 4, 4 and 2 turns: the script's replies plus each start. `skippedTurns`
    is empty in every session, and all 29 turns exited 0.
  - The scenario has progress (every bench, deadlift and Romanian deadlift step) and a stall (the squat, session 3).
  - It has missed sessions (A on 06-07, 06-28 and 07-26) and in-app edits (a note line, a swap, two extra sets).
- **Writes, key and privacy.**
  - 192 requests: 171 GET, 5 POST (s1t11) and 16 PUT (4 each at s2t2, s3t3, s4t3 and s5t3). Each write came after its
    confirmation answer, and session 6 sent only GETs.
  - All four `run.json` checks pass, with `keyLeaks` 0, and neither of the persona's names appears in
    `requests.json`.
  - The planner text of every note is at most 395 characters. The user's line "Grip one finger wider." is kept in all
    four A PUTs; with it the A bench note is 418 characters (410 in the easy week).

### Per version

- **v1 (build, 2027-06-07).**
  - Hard constraints hold: 4 days; every session about 57 minutes against the 60-minute cap (v1 355 to 358);
    commercial-gym kit only; no overhead pressing; the dips left out by name after the user narrowed the shoulder
    record (313 to 339); the bench kept.
  - The bench opens A (a top set and back-offs) and C (4 x 6-10). Lifts at shoulder stress 2 have one more rep in
    reserve, and ramp sets come before each first heavy lift.
  - Failure only on machine, cable and small isolation work. Every major muscle is trained twice a week, and push/pull
    and knee/hip pass.
  - Four shortfalls were accepted with the cap options shown (341 to 358). Each starting weight has its basis and
    confidence (473 to 482).
  - No superset now pairs two shoulder-cued exercises or a heavy hinge: the chest press pairs with the curl, the face
    pull with the pushdown, and D has no pair. So P2-12 is resolved.
  - Chest, the bench focus's muscle, sits at its floor (O3).
- **v2 (2027-06-21).**
  - Seven workouts. Calibrations come from the logged sets. Loads go up one step where every set topped the range, and
    rep targets rise elsewhere.
  - Coarse steps widen the range, and the user's note line is kept. Sound.
- **v3 (2027-07-12).**
  - The app swap to Lying Leg Curl is kept.
  - The squat stall is answered with the squat's own easy week: a 77.5 kg top set, one back-off set at 70 kg, 3-4 RIR
    (transcript 971 to 973). The skill advised running the next update after about a week (1002). Sound.
- **v4 (2027-08-02).**
  - The put-backs went as the user chose: C, at 58.6 minutes, was offered "Keep my change" (recommended); D, at 60.4
    minutes and past the cap, was offered "Put plan's back". D-066 was followed.
  - The plan's planned easy week came after 7 to 8 weeks (§6: 4 to 8). It halves the sets, takes loads to about 90 %
    and adds 2 RIR.
  - It kept the squat light for a fourth week: N1.
- **v5 (2027-08-09).**
  - The easy week ends: every base number comes back, the PROGRESS lines give normal steps again, and no stall
    reopens.
  - The A bench cue that the easy week cut came back only through the "Refresh notes" question (N3 remainder).
- **Session 6 (2027-08-10).** Nothing new: GETs only, and one check-in question with no default. Correct.

### New findings

#### N1 (correctness; S4-14, `engine/progress/recalculate.mjs` planned easy week and `addEasyWeek`, with the progression design 2.13 and 2.14): the stalled squat got back-to-back easy weeks

- **Problem.**
  - The squat is the strength goal's main lift and a stated favourite. It stayed on easy-week numbers for four weeks
    in a row: a 77.5 kg top set, one back-off set at 70 kg, 3-4 RIR.
  - Those numbers are in every B and D write from s3t3 to s4t3, and in Hevy from 07-12 until s5t3 on 08-09. That is
    8 squat sessions, 07-13 to 08-06.
  - Quads were at 6 and then 5 sets a week against a floor of 10 (v3 and v4, "This easy week").
  - The squat's own easy week, from session 3, ran three weeks because the next update came three weeks later, as the
    skill had warned it would (transcript 1002).
  - Session 4 ended that easy week and, in the same run, started the plan's planned easy week over every track, the
    squat included: "Squat (Barbell) doesn't change here. It's already on lighter numbers ... and keeps them through
    the easy week" (1128; v4 rows 104 and 238).
- **Why it matters.**
  - The rationale for `easyWeek.minGapDays` in the rules file: "Deloads usually come 4-6 weeks apart (Bell 2022;
    Rogerson 2024)", so "not a second easy week". The design's rules table gives it as "Avoids back-to-back easy weeks"
    (`progression-and-versions.md` 1293). §6 Recovery asks for an easy week roughly every 4 to 8 weeks.
  - The offer's reason, "You've had 7 weeks of hard training since the plan started" (1088), was not true of the squat.
    The user was not told the squat had already been light for three weeks.
  - v4's changelog says "Squat (Barbell): the easy week is over: the planned weights and sets return" (v4 394), while
    v4's own squat rows keep the light numbers.
- **Not only a late update.** This is my inference from the rule's numbers, not a run. Had the user run the update a
  week after session 3 as advised, the plan would have been 6 weeks in (`easyWeek.plannedEveryWeeks` 6), and the same
  planned easy week would have followed the squat's at once.
- **Cause.**
  - `easyWeekAllowedFor` (`recalculate.mjs` 5266) applies `minGapDays` and the track's `EASY_WEEK_ENDED` mark only to a
    stall's own `EASY_WEEK` option.
  - The planned easy week (`addEasyWeek`, 3949, scope `plan`) covers every track with no such check.
  - The reversal that sets the mark (3106) runs in the same run.
- **Fix.**
  - When a plan-scope easy week starts, leave out any track whose own easy week is in force or ended within
    `easyWeek.minGapDays`; that track keeps or returns to its base. Have the proposal say so, for example "the squat
    has had its lighter week and stays on its plan".
  - If the owner prefers to cover such a track, the offer must say how long that exercise has already been light.
  - Either way, the changelog must not say the planned weights return when the same version holds them back.
  - Test through `runRecalc`: accept a stalled track's `EASY_WEEK`; in the run that ends it, accept the planned
    `EASY_WEEK`; the track's slots carry its base prescription, or the proposal names the track.

#### Optional

- **O1 (recalculate-plan, with S4-16).** Session 5 said "the planner raised no questions or proposals" (1253) and then
  asked one. That question said the bench note had "older HOW and SWAP lines ... than the planner's current wording"
  (1291). Only the HOW line differed (1310), and the cause was the easy week's own cut (N3), not older wording. The
  question also had no recommended option.
- **O2 (S4-15).** v3's changelog lists the Lying Leg Curl twice, once as "weight set to 35 kg, safety cautions in its
  note updated, no extra reps in reserve" and then as "35 kg -> 40 kg" (v3 377 and 389). That is engine wording for a
  single change.
- **O3 (S4-10, with the generator design).** Chest, the bench focus's muscle, sits at its floor in every version: 10 of
  a focus target of 17.5 (v1 332), against 14 in the previous record. Meanwhile abs get 10 direct sets over three days.
  This follows the generator's floors-before-focus order (L0 before L1, `generator.md` water-filling), and the user saw
  it as a time trade-off (transcript 466). It is a preference remainder of P2-02, not a defect.
- **O4 (recalculate-plan).** Session 6 ran two `grep` commands over the skill docs, which the settings allowed.
  Without those settings, a lifter's session could get a permission prompt for each.

### Earlier optional remainders still open in this record

- **N3 (S4-12 with S4-16).** The easy week cut A bench's last HOW cue (transcript 1119; v4 38). It came back only
  through the "Refresh notes" question (1291 to 1308).
- **P2-02 (S4-10).** The triceps sit at their floor (10, 5 of them direct). There is still no close bench variation.
  The chest is at its floor too (O3).
- **P2-13 (rules).** The lateral raises and the face pull, all cued for the shoulder, take their last set to failure
  (v1 25, 167 and 169).
- **P2-14 (S4-10).** No ramp set before B's deadlift (v1 108 to 110), and the same squat prescription on B and D.
- **P2-15 (recalculate-plan).** A, the heavy bench day, was the only session missed (06-07, 06-28 and 07-26), and no
  run mentioned it.
- **P2-16 (S4-06).** The pre-fills were 3 days and 50 minutes, and "Both together" for the dumbbells (45, 70 and 169).
- **P2-17 (arms).** The pushdown cue still reads "Rise past parallel." (v1 209).
- **N2 (S4-15).** The put-back line "Squat (Barbell): sets 5 -> 4" names no session (v4 377).
- **P2R-06 (S4-10).** "The planner doesn't say which group it was" (293).
- **Remainders of resolved findings.** The P2F-08 minutes, the P2F-01 script check and the P2F-05 preview half, all
  above.

### Verdict

**Not passed.**

- Every version passed the validator, and every session ran to its end.
- The hard constraints (4 days, the 60-minute cap, equipment, the shoulder) hold in every version, and the write, key
  and privacy checks pass.
- All five open findings, P2F-01 to P2F-05, are resolved. None of the seven earlier ids belongs to this persona, and
  where their rules reach this record they hold.
- One new correctness finding is open: N1 (the stalled squat's back-to-back easy weeks), owned by S4-14.
- There are no safety or requirement findings. O1 to O4 and the remainders above are optional.
- P2 does not yet meet §12 item 4.

## Close-out (2026-12-03)

Reviewer: an independent re-checker and critical coach that wrote none of the planner, its skills, the driver, this
record or the sections above. Record reviewed: the run of 2026-12-03T16:42:27Z to 17:02:33Z (`run.json`: outcome
pass, failure null; a worktree of 4a8fb9c with uncommitted changes; settings `.tmp/stage5/settings.json`; catalog mode
`database`, 192 templates; six sessions, 29 turns), the second of two runs: the first stopped at session 1, turn 8,
because the shortfall question was labelled "Accept all four" instead of `Accept this` (the runner's account; that
transcript was overwritten). Read: `script.json` and its diff, `transcript.md` in full, `previews/`, `plans/` v1 to v5
and their diffs against the committed record (v2 and v3 are unchanged; v1 changes one target cell), every write body
in `requests.json`, `events.json`, `turns.json`, `permission-trail.json`, `permissions.jsonl` and `run.json`. Judged
against BRIEF §1, §6 to §10 and the persona's hard constraints, with DECISIONS D-052 to D-079 read so as not to
re-raise recorded choices (D-065 and D-066 stand; D-073 rules out a weekly per-region stress budget).

**Commands.**

- `node -e` one-offs over the record (finding lookup in `.tmp/stage6/last-findings.json`, write bodies, note lengths,
  names, turn exits, permission trail); one summary of the write bodies went to the session scratchpad outside the
  repository and was deleted at the end.
- `git diff` of the record against the committed one, of `engine/progress/recalculate.mjs` and of the script.
- `node --test test/unit/progress-ranking.test.mjs test/unit/progress-overlays.test.mjs
  test/unit/progress-counters.test.mjs test/unit/store-markdown.test.mjs`: 155 tests, 155 pass.
- `node --test test/personas/p2-intermediate.test.mjs test/personas/skill-driver.test.mjs`: 83 tests, 83 pass.
- `npm run validate`: `pass: true`, V1 to V12 pass, 0 errors, 8 warnings.
- `grep` and `sed` over `engine/progress/`, `engine/store/markdown.mjs`, `engine/commands/`, `data/rules.json`, the
  skills and `docs/skills/engine.md`.

No Hevy request was made, nothing was applied, and only this section was written.

### Open finding re-checked

- **N1 (correctness, S4-14): resolved.**
  - Engine: `easyWeekSpared` (`recalculate.mjs`) leaves out of a plan easy week every track that a track-scope easy
    week covers now or whose own one ended within `easyWeek.minGapDays` (its `EASY_WEEK_ENDED` mark). `addEasyWeek`
    and the proposal's reason carry the list as `params.spared`, and `coversTrack` (`overlays.mjs`) does not cover a
    spared track. When every active track would be spared there is no easy week (the reactive case becomes a set
    cut). Tests in `progress-ranking.test.mjs` (three `runRecalc` cases, including "the run that ends the pulldown's
    own easy week offers the planned one and names the pulldown as spared"), `progress-overlays.test.mjs` and the
    driver's design reading pass.
  - Record: the squat's own easy week (s3t3, 77.5 kg top set and one back-off at 70 kg, 3-4 RIR) ran from 07-12 to
    08-02. Session 4 ended it and offered the planned easy week with "Squat (Barbell) is left out of this one and stays
    on its plan" (transcript 1045 to 1046). The s4t3 B and D writes give the squat its base: 87.5 kg x 3-5 (aim 4),
    then 3 x 5-6 at 80 kg, 1-2 RIR, with normal DO and PROGRESS lines (v4 rows 104 and 238). Quads are 9 sets "this
    easy week" (v4 348), not 5. v4's line "Squat (Barbell): the easy week is over: the planned weights and sets
    return" (394) is now true. The squat had no second easy week.
  - The three light squat weeks (6 sessions) remain, because the scenario ran the update three weeks after the skill
    advised "about a week" (970). §9 has the next run reverse a temporary state, so this is the scenario, not a defect.
    The rendered changelog's silence on the spared squat is optional (C1).

### Validator and scenario

- **Every version passed the validator.** `plan-preview` issues no token while a blocking finding stands, and
  `recalc-preview` stamps the staged plan only when the validator passes with no question open. `apply` checks the
  validator again before it writes. All five confirmed applies (s1t11, s2t2, s3t3, s4t3, s5t3) used their token, and
  v1 to v5 each say "Read-back: verified" (line 10). The build turn says "Every check now passes" (345).
- **Every session ran.** `run.json` lists 6 sessions of 12, 3, 4, 4, 4 and 2 turns, with `skippedTurns` empty in
  each. All 29 turns exited 0, none timed out or errored, and there were 0 denials. The optional "Refresh notes" turn
  was asked and sent (1259 to 1269). The scenario has progress, a stall (the squat, session 3), missed sessions (A on
  06-07, 06-28 and 07-26) and in-app edits (a note line, a swap, two added sets, one through "Update Routine").
- **Record checks.** All four `run.json` checks pass: `writesOnlyAfterConfirmation`,
  `confirmApprovalsOnlyInConfirmationTurns`, `generalGuidanceInFirstAnswer` and `keyHidden` (`keyLeaks` 0). The
  opener's "This is general fitness guidance, not medical advice." is the first answer of all six sessions (23, 701,
  831, 987, 1171, 1327), and it is not repeated later.
- **Writes, key and privacy.** There were 192 requests: 171 GET, 5 POST (s1t11) and 16 PUT (four each at s2t2, s3t3,
  s4t3 and s5t3). Session 6 sent only GETs. The six permission asks are the six `apply` calls, each allowed.
  - Neither persona name is in `requests.json`. "Shoulder" there appears only in technique cues, and the routine
    notes are generic.
  - Planner note text is at most 395 characters. The user's line "Grip one finger wider." is kept in all four A PUTs.
  - No overhead press and no dip is written in any version.

### Per version

- **v1 (build, 2027-06-07).** The same plan the last round passed: 4 days, about 57 minutes a session against the
  60-minute cap, commercial-gym kit, overhead pressing out, the dips left out by name, the bench kept and opening A
  (top set and back-offs) and C (4 x 6-10). Shortfalls were accepted with the cap options shown (330 to 345), and the
  starting weights carry their basis and confidence (413 to 439). Sound.
- **v2 and v3.** Unchanged from the record the last round passed. Sound.
- **v4 (2027-08-02).**
  - The put-backs went as the user chose (D-066).
  - The planned easy week came after 7 weeks (§6: 4 to 8). It halves the sets, takes loads to about 90 %, adds RIR and
    turns failure into 2-4 RIR. It spares the squat, which goes back to its plan after its own lighter weeks.
  - The bench's A HOW line again loses its last cue during the easy week (N3 remainder).
- **v5 (2027-08-09).**
  - Every base number returns, and the PROGRESS lines give normal steps.
  - The squat goes from 87.5 to 85 kg (back-offs 80 to 77.5 kg) by top-set autoregulation, "set from the effort you
    logged on the top set" (1232, 1301; v5 374). Easy-week exposures are evidence only, so the lighter squats did not
    feed it. My check: a top set of 87.5 kg x 3 at RIR 1.5 gives an e1RM of 100.6, and for aim 4 at 1-2 RIR that is
    floor(100.6 x 60 / 71) = 85 kg. This is my arithmetic: the logged sets are not in the record. The drop is one grid
    step, within the rule's two-step clamp, and the user was told. Sound.
  - No stall reopened. The cut bench cue came back through "Refresh notes" (1276).
- **Session 6 (2027-08-10).** Nothing new: GETs only, nothing changed, and one check-in with no default. Correct.

### New findings

No new safety, requirement or correctness finding.

#### Optional

- **C1 (S4-15, `engine/store/markdown.mjs` `overlayText`).** v4's changelog says "All sessions: an easy week starts:
  fewer sets, a little lighter and further from failure" (395) and does not name the squat it spares. The engine's
  `OVERLAY_ADDED` item carries `to.spared`, and the comments at `addEasyWeek` and in `progress-ranking.test.mjs` say
  the changelog names it, but `overlayText` ignores it. The rows and the conversation are right.
- **C2 (recalculate-plan with `docs/skills/engine.md`).** Neither `engine.md` nor `preview-apply.md` explains
  `reason.params.spared`. The skill worded it correctly from the general rule "naming the exercises when the params ...
  name them", but `engine.md` still describes the plan-level `EASY_WEEK` without the exception. Document `spared` (track
  ids, named through `plan-show`): those exercises stay on their plan.
- **C3 (recalculate-plan, `preview-apply.md` section 8).** Sessions 5 and 6 tell the user to "turn on RPE tracking"
  (1308, 1352). The build had thanked them for already logging RPE (678), and session 5's squat change came from a
  logged RPE. When some RPE is logged and `rpe.suggestTracking` is true, the line should ask for RPE on more sets.
- **C4 (build-plan, `building.md` line 91).** In run 1 the shortfall label drifted to "Accept all four", which
  `building.md` does not allow. The script's `expect` was widened to "Accept" (the reply's meaning is unchanged), so the
  record no longer checks that label.
- **C5 (S4-12, the easy-week notes).** An easy week lasts until the next run (§9), and its notes say only "Lighter this
  week" and "hold steady". When the update is late (here three weeks of light squats), nothing in Hevy says what to
  lift afterwards. The skill's advice to run again in about a week is the only guard.

### Earlier optional remainders still open in this record

- **N3 (S4-12 with S4-16).** The easy week cut A bench's last HOW cue (1073), and it came back only through the
  "Refresh notes" question (1259 to 1278). That question still names "HOW and SWAP lines ... older than the planner's
  current wording" when only HOW differed ("No swap lines change", 1278). This is the rest of O1. Its other slips are
  gone: it no longer says no questions were raised, and it has a recommended option.
- **O2 (S4-15).** v3 lists the Lying Leg Curl twice (v3 377 and 389).
- **O3 and P2-02 (S4-10).** Chest is at its floor of 10 against a focus target of 17.5. Triceps are at 10, 5 of them
  direct. There is no close bench variation.
- **O4 (recalculate-plan, build-plan).** One `grep` over the skill docs in session 1 and one in session 6, both
  allowed by the run's settings.
- **P2-13 (rules).** The lateral raises and the face pull, cued for the shoulder, take their last set to failure.
- **P2-14 (S4-10).** B's deadlift has no ramp set (now D-078's rule), and B and D share one squat prescription.
- **P2-15 (recalculate-plan).** A, the heavy bench day, was the only session missed (three times), and no run
  mentioned it.
- **P2-16 (S4-06).** The pre-fills were 3 days, 50 minutes and "Both together" (42, 68, 165).
- **P2-17 (arms).** The pushdown cue still reads "Rise past parallel."
- **N2 (S4-15).** "Squat (Barbell): sets 5 -> 4" names no session (v4 377).
- **P2R-06 (S4-10).** The bench check says the planner "doesn't say which" group covered the bench (283).
- **P2F-08 and P2F-01.** v4's minutes are the plan's 57, unlabelled (v4 358 to 361). No `expect` checks that
  session 5 raises no stall.

### Verdict

**Passed.**

- Every version passed the validator, every session ran to its end with every turn exiting 0, and all four record
  checks pass, the opener included in each session.
- The hard constraints (4 days, the 60-minute cap, equipment, the shoulder) hold in every version, and the write, key
  and privacy checks pass.
- N1, this persona's only open finding, is resolved in the engine, in its tests and in this record.
- No new safety, requirement or correctness problem was found. C1 to C5 and the remainders above are optional.
- With no open requirement, correctness or safety finding, P2 meets §12 item 4.

## Verification (2026-12-04)

Reviewer: an independent re-checker and critical coach that wrote none of the planner, its skills, the driver, this
record or the sections above. The runner's report was lost in a session restart, so this section judges the record
itself. Record reviewed: the run of 2026-12-03T23:53:11Z to 2026-12-04T00:12:45Z (`run.json`: outcome pass, failure
null; a worktree of 34409c2 with uncommitted changes, since committed as 24c0c6c; settings `.tmp/stage5/settings.json`;
catalog mode `database`, 192 templates; six sessions, 29 turns). Read: `run.json`, `script.json`, `transcript.md` in
full, `plans/` v1 to v5, `previews/`, every write body in `requests.json`, `events.json`, `turns.json`,
`permission-trail.json` and `permissions.jsonl`. Judged against BRIEF §1, §6 to §10 and the persona's hard
constraints, with DECISIONS D-052 to D-086 read so as not to re-raise recorded choices (D-065 and D-066 stand).

**The record was refreshed on the final code.** No file under `engine/`, `.claude/skills/`, `docs/skills/`, `data/` or
`schemas/` is newer than the record. The four files the tail commit changed after 34409c2 (`recalculate.mjs`,
`preview-apply.md`, `progression-and-versions.md`, `progress-plan.test.mjs`) were last modified at 23:37 to 23:41Z, before the
run started, and the tree is clean at 24c0c6c. `git diff b5c88b4 HEAD` shows that `plans/` v1 to v5, `requests.json`,
`events.json` and `script.json` are byte-identical to the record the close-out passed. Only the conversation is new
(`transcript.md`, `turns.json`, `previews/`, the permission files and `run.json`). Every Hevy write and every plan
version is therefore the same as before, now produced by the final code.

**Commands.**

- Four scratch `node` scripts over the record, in `.tmp/p2-verify-1204/` and deleted at the end. They counted requests
  by method and turn, writes against the confirm turns, the opener in each session, note lengths, the user's note line,
  sets per routine, the sentinel names, the missed sessions and edits, and the tool calls in the permission trail.
- `git diff --stat b5c88b4 HEAD` on this folder; `find engine .claude/skills docs/skills data schemas -newer run.json`
  (nothing); the modification times of the tail's four files; `git status` (clean before and after).
- `node --test test/personas/p2-intermediate.test.mjs test/personas/skill-driver.test.mjs`: 85 tests, 85 pass, 0 fail.
- `npm run validate`: `pass: true`, V1 to V12 pass, 0 errors, 8 warnings.
- `grep` and `sed` over the transcript, plans, skill references, `docs/skills/engine.md`, `engine/commands/apply.mjs`,
  `engine/sync/reconcile.mjs`, `test/fake-hevy/state.mjs` and `data/exercises/`.

No Hevy request was made, nothing was applied, and only this section was written.

### Record checks (`run.json`)

| Check | Result | My recount |
| --- | --- | --- |
| `writesOnlyAfterConfirmation` | pass | 192 requests: 171 GET, 5 POST, 16 PUT. Every write is in s1t11 (5), s2t2, s3t3, s4t3 or s5t3 (4 each), the five confirm turns. Session 6 sent only GETs. |
| `confirmApprovalsOnlyInConfirmationTurns` | pass | `permissions.jsonl` has 6 asks, all `apply`. The s1t10 one is a dry run without `--confirm`. The five with `--confirm` are each in a confirm turn, right after its preview. All were allowed, with 0 denials. |
| `generalGuidanceInFirstAnswer` | pass | The opener ending "This is general fitness guidance, not medical advice." heads the first answer of all six sessions (transcript 23, 711, 839, 999, 1179, 1330). |
| `generalGuidanceOnlyInFirstAnswer` | pass | No later answer in any session repeats the sentence. |
| `keyHidden` | pass | `keyLeaks` 0. `requests.json` records the key only as `"apiKey": "present"`. |

The outcome is pass with failure null, and `skippedTurns` is empty in every session.

### Validator and scenario

- **Every version passed the validator.** `apply` re-checks the validator before it writes anything (it fails with
  `VALIDATION_FAILED`, `apply.mjs` header). All five `--confirm` applies wrote, and v1 to v5 each say "Read-back:
  verified" (line 10). The build turn says "The plan has now passed the planner's checks" (373). Session 5 says "All
  the planner's checks passed" (1286).
- **Every session ran.**
  - Six sessions of 12, 3, 4, 4, 4 and 2 turns (the script's replies plus the opening prompt). All 29 turns exited 0,
    with no timeout or error. The optional "Refresh notes" turn was asked and sent (1268 to 1278).
  - The scenario covers progress (every recalculation) and a stall (the squat in session 3: "9 sessions over 28 days",
    890).
  - It covers missed sessions: A on 06-07, 06-28 and 07-26.
  - It covers in-app edits: a note line in A, the leg-curl swap in D, an added pushdown set in C and an
    "Update Routine" set on D's squat.
  - It ends with a nothing-new run (session 6).
- **Hard constraints, writes and privacy, in every version.**
  - Every version has 4 days, and A to D are about 57 minutes each against the 60-minute cap (56.7 to 56.9 at the build,
    425). Every version uses commercial-gym kit only.
  - No overhead press and no dip is in any version or write body. The database's only four dips are the four left out
    by name (327).
  - The two sentinel names appear only in the user's lines (131, 216): never in a write body, plan or preview.
    "Shoulder" appears in the write bodies only inside technique cues.
  - Planner note text is at most 395 characters. The user's "Grip one finger wider." is kept in all four A PUTs, which
    are 418 characters with it. No routine has more than 25 sets (C), against the limit of 150.

### Open findings re-checked

`.tmp/stage6/tail-findings.json` has no entry with persona `p2-intermediate`. Its 10 entries are for p1 (2), p3 (2), p4 (1), p5 (1)
and p6 (4). The close-out left no open requirement, correctness or safety finding for P2, so there is nothing to
resolve.

### Per version and recalculation

The plans are byte-identical to the close-out's. I re-read them against BRIEF §6 to §10, and checked every number the
conversation gives against them.

- **v1 (build, 2027-06-07).**
  - The shoulder decision was informed. The skill said why the bench was out, offered to narrow the record and named
    the catch (293 to 299). It then named the four dips it left out (327).
  - The bench is the focus: it opens A (top set and back-offs, 2 to 3 RIR) and C (4 x 6-10).
  - Eight exercises carry shoulder cautions. Heavy compounds stay 1 to 2 RIR, and isolation sets end in failure only on
    low-risk work.
  - The explanation tables, the preview and the notes check match v1 row for row. The single-leg calf raise's "per side"
    slip was corrected in the notes check itself (634).
  - The starting weights carry their basis and confidence (461 to 476). The hand-over covers everything §7 asks for
    (659 to 694). Sound.
- **v2 (2027-06-21).**
  - Every figure in the preview (761 to 787) matches v2.
  - The user's bench note line is kept (713, 818).
  - The calibrations and steps follow §6 and §9. Sound.
- **v3 (2027-07-12).**
  - The stall surfaced with one recommended change and its reason, plus the alternatives (889 to 900).
  - The squat-only easy week was written (v3 104 and 238). Its timing advice is "about a week" (980).
  - The app swap was kept at the user's own level: 40 kg, 2 x 10-15 (947 to 949).
  - All other figures match v3. Sound.
- **v4 (2027-08-02).**
  - Both put-backs went as the user chose. The recommendations follow D-066: keep the sixth pushdown set at 58.6 min,
    within the cap, and put back the fourth back-off squat set at 60.4 min, over the cap (1051 to 1057).
  - The planned easy week came after 7 weeks (§6: 4 to 8). It spares the squat after its own lighter week (D-083; 1061,
    1091).
  - Every "this week" and "after" figure matches v4 and v5. Sound.
- **v5 (2027-08-09).**
  - The base numbers return.
  - The squat goes from 87.5 to 85 kg from its logged effort, and the user is told why (1245, 1308).
  - "Refresh notes" restores the cut bench cue (1284). Sound.
- **Session 6 (2027-08-10).** Nothing new: GETs only, a check-in with no default, nothing changed (1332 to 1352).
  Correct.

### New findings

No new safety, requirement or correctness finding.

#### Optional

- **V1 (recalculate-plan).** Session 3's first message says "9 exercises get more reps" (887). The preview and v3's
  changelog list 12 (919 to 951; v3 374 to 396). The next message corrects this only as "more than that" (916). The
  close-out's run did not make this slip. Take the count from the change list, or give the corrected number.
- **V2 (recalculate-plan).** Session 2's summary puts the A bench under "You reached the top of the range on every set
  of these" (815). v2 gives its reason as "set from the effort you logged on the top set", and the preview said so
  (762).
- **V3 (recalculate-plan).** Session 4 says the DO line reads "'Easier this week.' where the weight stays the same"
  (1113). The pushdown (25 kg), the single-leg calf raise (17.5 kg) and the lying leg curl (40 kg) keep the weight
  their routines already had, yet their DO lines say "Lighter this week." (v4 137, 209, 272). The word compares with
  the new base (30, 20 and 45 kg), as D-083 provides, and that rule is not re-raised. The rows the user saw are right
  (1093, 1100, 1106). Only the skill's one-line summary of the note wording is off.

### Earlier optional remainders still open in this record

- **N3.** The easy week still cuts A bench's last HOW cue (1115). The refresh question still names "HOW ... and SWAP
  ... lines" when only HOW differs (1268, 1286).
- **O2.** v3 lists the lying leg curl twice (v3 377 and 389).
- **O3 and P2-02.** Chest sits at its floor of 10 against a focus target of 17.5. Triceps have 10 sets, 5 of them direct.
  There is no close bench variation.
- **O4.** The skill ran five `grep` calls over the docs, which the run's settings allowed: one in session 1, two in
  session 4 (for "spared"), one in session 5 and one in session 6.
- **P2-13, P2-14, P2-15, P2-16, P2-17, N2, P2R-06, P2F-08 and P2F-01.** Unchanged, since the plans and the events
  are identical. The pre-fills are still 3 days, 50 minutes and "Both together" (42, 70, 165).
- **C1.** v4's changelog still does not name the spared squat.
- **C2.** `spared` is still undocumented: in session 4 the skill searched the docs and skills for it, and found nothing.
- **C3.** Partly improved: session 5 says "It's off for about half your sets now" (1311), but session 6 still says
  "turn it on" (1355).
- **C5.** Unchanged.
- **C4.** Did not recur: the label was "Accept this" (311, 359). The script's `expect` still checks only "Accept".

### Verdict

**Passed.**

- The record was refreshed on the final code.
- All five `run.json` checks pass, the outcome is pass, and my recount agrees with each check.
- Every version passed the validator, and every session ran to its end with every turn exiting 0.
- The hard constraints (4 days, the 60-minute cap, equipment, the shoulder) hold in every version, and the write, key
  and privacy checks pass.
- `tail-findings.json` has no open finding for this persona.
- No new safety, requirement or correctness problem was found. V1 to V3 and the remainders above are optional.
- With no open requirement, correctness or safety finding, P2 meets §12 item 4.

## Stage 7 smoke check (2026-12-07)

Reviewer: an independent critical coach that wrote none of the planner, its skills, the driver, the script, this
record or the sections above. Judged against BRIEF §1 and §6 to §10, R-07-128, and D-088, D-090 to D-097 (D-096's
answers stand: D-037's exception, half the remaining gap after a pain hold, D-066).

**There is no refreshed record to review.** The runner used all four allowed runs, and none passed. Each stopped on a
question the script did not answer, not on a safety check, a write or a key. Run 4's `run.json` (in
`.tmp/stage6/records/p2-intermediate/`, a worktree of aa95483 with uncommitted changes) gives outcome `fail`:
"session 1, turn 4: the answer before does not show "Commercial gym", "Same as in Hevy", "One dumbbell"". At that turn
the skill had asked the shoulder's movement groups as a question of their own (its transcript, turn 3). Runs 1 to 3
were overwritten by run 4, because the driver writes every run to the same folder. That includes run 1, the only one
that reached the build explanation and "Save to Hevy". `git status` shows nothing changed in this folder. The record
here is still the run of 2026-12-03T23:53Z on 34409c2, which predates D-088 to D-097. So this section checks the
current code on the engine path, which the skill drives. The user-visible parts stay unverified until a run passes.

**Commands.**

- `node --test test/personas/p2-intermediate.test.mjs`: 14 tests, 14 pass. This is the build and eight weeks (v1 to
  v9) against the fake's fixture catalog of 41 built-in templates. Records went to `.tmp/personas/p2-intermediate/`.
- A scratch `node --test` file in `.tmp/p2-coach/`, deleted at the end, ran the same persona sheet
  (`e2e-personas-p2-intermediate.json`). Its fake listed the database's 192 built-ins, as the live run's
  `fake.catalog` "database" does. It ran three variants: as written, with the close-grip bench banned, and with no
  focus.
- A scratch Python checker over every rendered note in those plans, also deleted. It checked the range line, the
  warm-up minutes against `time.generalWarmupSec`, and the shoulder caution id and cue on every shoulder-loading slot.
  It checked SWAP lines against D-088 (an option 2 no harsher, and a harsher option 1 marked "gentler:"), and that no
  named exercise or swap carries the aggravating tag.
- `node --test test/unit/notes-render.test.mjs test/unit/assemble.test.mjs test/unit/cli-load-basis.test.mjs
  test/unit/generator-select.test.mjs`: 410 tests, 410 pass. With `--test-name-pattern="D-097|R-06-003|D-093|D-088"`
  over those and `validator.test.mjs`, every matching test passed.
- `npm run validate`: `pass: true`, V1 to V12 pass, 0 errors, 91 warnings.
- `grep` over the write bodies for the sentinel names; `git diff` of `test/personas/scripts/p2-intermediate.json`.

No Hevy request was made outside the local fake, nothing was applied to a real account, and only this section was
written.

### Record checks

| Check | Run 4 (`.tmp/stage6/records/p2-intermediate/run.json`) | This folder's `run.json` (2026-12-03, old code) |
| --- | --- | --- |
| `writesOnlyAfterConfirmation` | pass (4 turns, GETs only) | pass |
| `confirmApprovalsOnlyInConfirmationTurns` | pass (`permissions.jsonl` empty) | pass |
| `generalGuidanceInFirstAnswer` | pass (turn 0 ends "This is general fitness guidance, not medical advice.") | pass |
| `generalGuidanceOnlyInFirstAnswer` | pass | pass |
| `keyHidden` | pass (`keyLeaks` 0) | pass |
| Outcome | **fail** (session 1, turn 4) | pass |

Run 4's four turns are sound. The opener and pre-fills match the history. The health screen explains the age groups
in D-097's terms (under 18, 65 or over). The shoulder question records only what the user named, keeps the description
local, and promises to check that the bench survives the record. No sentinel name appears in run 4's `requests.json`.

### Current code against the asks

- **Starting-weight basis (R-07-128).** The engine side is met. In the database-catalog build, every load that rests on
  a set (13) carries `basedOn.set` with its date, load and reps; the seed build has 18. Related lifts name the lift
  and ratio: A1 Seated Cable Row - Bar Grip 40 kg comes from Seated Cable Row - V Grip 60 kg x 11 on 2027-06-03
  (ratio 0.9, low). C0 close-grip bench 50 kg comes from Bench Press (Barbell) 65 kg x 10 (0.93). D1 dumbbell RDL
  25 kg per dumbbell comes from Romanian Deadlift (Barbell) 77.5 kg x 12 (0.4). No-history loads carry no `basedOn` and
  a find-your-weight instruction. `building.md` 477-490 tells the skill to name the set, the sessions and the lift.
  **The transcript side is not shown.** No current-code transcript reached the explanation. This folder's
  `transcript.md` 461-470 gives only the category ("Worked out from your recent sessions").
- **Shoulder caution.** It holds. No slot and no named swap carries `overhead_press`. In the database build, all 11
  shoulder-loading slots carry their shoulder caution id, and its cue opens HOW ("Moderate grip, slow lowering.",
  "Never behind the neck, modest grip.", "Thumbs up, arms a bit forward." and the rest). In the seed build the count
  is 99 of 99 over v1 to v9.
- **SWAP lines (D-088).** They hold. In the database build, all 21 notes name a swap: 19 name both options, 8 of them
  with "gentler:", and 2 read "none gentler". The reverse crunch is D-096's accepted exception. The seated leg curl's
  joint-friendlier standing leg curl needs a "varies" machine nobody confirmed. No option 2 is harsher, and no
  harsher option 1 lacks the marker. The bench's STOP line points pain to option 2. In the seed build, 54 of 189 notes
  read "none as gentle here": the lateral raise, face pull, pushdown and dumbbell curl. That is correct there: none of
  their database swaps has a template in the 41-template fixture catalog, so none is available.
- **Range line (D-093).** It holds: 4 of 4 routine notes in the database build, and 36 of 36 over v1 to v9 in the seed
  build. This folder's plans have 0 of 20, since they predate D-093.
- **Warm-up minutes (D-097).** They hold. Every routine note says "Warm-up: 5 min easy; ramp sets are in the routine."
  `time.generalWarmupSec` is 300 s, the value the estimate counts (`time.mjs` 176, `layout.mjs` 210). The D-097 render
  test changes the line with the rules value (1, 2, 5 and 10 min).
- **Safe and sound (§6 to §10), database build.**
  - The cap holds: A to D estimate 56.3 to 57 minutes against 60.
  - Strength and mass blend as §6 asks. Squat and bench are heavy top sets of 3 to 5 with back-offs. Accessories use
    double progression, and rests are 3 minutes on the heavy lifts and 1 to 2 on isolation. The three out-of-order
    supersets (two in A, one in D) are reported as trade-offs (D-092).
  - Biceps (5 sets) and calves (9 sets) sit below their floor of 10. Both are accepted decisions, and the options are
    priced ("cap 70 min" recommended and ok), as D-090 provides.
  - The bench focus gives a heavy barbell bench in A and the close-grip bench as C's volume exposure, through change
    153's `swapVolume`. `FOCUS_LIMITED` is disclosed. Without the focus the same profile gets no barbell bench at all,
    so the focus adds practice of the lift.
  - Lateral raise starts at 5 kg per dumbbell (logged 10 kg x 12 at RPE 6) and face pull at 15 kg (25 kg x 12). Each
    is rounded down, then one step lower for the shoulder (R-06-103). Both reach the top of their range in week 1. v2
    takes the coarse step after the big-step question (5 to 7.5 kg, 15 to 20 kg), and v3 is back at the logged
    10 kg and 25 kg. This is cautious and safe.
  - No sentinel name appears in any write body: the database build, the nine weeks of the seed build, or run 4.

### Findings

- **P2S-01 (requirement; the persona runner and the lead).** P2 has no passing skill run on the current code. The
  record that backs §12 item 4 for P2 is the 2026-12-03 run on 34409c2. Its routine notes carry no range line (0 of 20
  in v1 to v5), so the record no longer matches D-093. The user-visible checks of this round are unverified on the live
  path: the basis named in the explanation, D-088's SWAP wording in the notes check and the write bodies, D-093 and
  D-097 in the previews. The runner's last script fix adds optional turns for both question orders and the big-step
  answer, and it was never run. A fifth run is needed. (Run 4's `run.json` gives outcome fail; `git status` shows this
  folder unchanged.)
- **P2S-02 (requirement R-07-128; the persona runner).** The Check's "persona transcripts list basis per load" is still
  not met for P2. The only P2 transcript gives the category alone (`transcript.md` 461-470). The one current-code run
  that reached the explanation, run 1, was overwritten. The engine output and the skill text are ready (above).

Optional:

- **P2S-O1 (the driver, `test/personas/driver/run.mjs`).** Every run writes to the same `--records` folder, so a later
  failing run erases an earlier run's evidence. That is how run 1's build explanation was lost. A per-run folder, or
  keeping a failed run's predecessor, would keep it.
- **P2S-O2 (DESIGN 13.3 and `test/personas/p2-intermediate.test.mjs`).** 13.3's P2 row and the persona test expect a
  barbell-bench volume exposure (`method: 'double'`). That holds only on the 41-template fixture catalog. On the
  database catalog the live run uses, change 153 puts the close-grip bench there, and with it banned the Smith bench.
  So the test passes on a catalog that hides the case the live run meets. The row could say "or its close variant
  (change 153)".
- **P2S-O3 (the start rule, R-06-103).** On coarse grids the shoulder's one-step cut comes on top of a large rounding
  loss: the lateral raise starts at half its logged load. The first recalculation then asks two big-step questions,
  as live run 1 did. This is safe and recorded design; it is noted for the explanation's wording only.

### Verdict

**Not passed: no record.** The current code meets this round's engine-side asks for P2:

- every load names its basis set or related lift;
- the shoulder caution is on all shoulder work;
- every note names a swap where one is available, with option 2 never harsher;
- every routine note carries the range line;
- the warm-up minutes equal the estimate's.

I found no safety problem. P2S-01 and P2S-02 stay open until a P2 run passes on the current code and its transcript
names the basis of each starting weight.

## Final review (Stage 7, 2026-12-07)

Reviewer: an independent critical coach that wrote none of the planner, its skills, the driver, the script, this record
or the sections above. Record reviewed: the runner's run 2, 2026-12-07T16:41:41Z to 17:04:05Z (`run.json`: outcome
pass, failure null; a worktree of 2ba2ca6 with uncommitted changes; settings `.tmp/stage5/settings.json`; catalog mode
`database`, 192 templates; six sessions, 30 turns). Read: `run.json`, `script.json`, `transcript.md` in full, `plans/`
v1 to v5, `previews/`, every write body in `requests.json`, `events.json`, `turns.json`, `permission-trail.json` and
`permissions.jsonl`. Judged against BRIEF §1 and §5 to §10, R-07-128, and D-088 to D-100 (D-096's answers stand), so
recorded choices are not re-raised.

**The record matches the current tree.** `find engine .claude/skills docs/skills data schemas test/personas/driver
test/personas/sim test/fake-hevy test/personas/scripts -newer <16:41:41Z>` lists only `scripts/p5-returning.json` and
`scripts/p6-health-flag.json`, which P2 does not use; the newest engine file is `engine/plan/allocate.mjs` (14:56Z).
`review.md` was not touched by the runner (`git status`). The run therefore shows this round's skill texts, including
the P1S-01 rewording of the SWAP line and the pain rule.

**Commands.**

- Scratch `python3` checks over the record in `.tmp/p2-final-review/`, deleted at the end: requests by method and
  turn, writes against confirm turns, the opener per answer, the sentinel names, note lengths, every SWAP line of
  v1 to v5 against the database's joint ratings and tags, STOP placement, range and warm-up lines, the written notes
  against each `plan.md`, and the tool calls in the permission trail.
- `node --test test/personas/p2-intermediate.test.mjs test/personas/skill-driver.test.mjs`: 88 tests, 88 pass, 0 fail.
- `npm run validate`: `pass: true`, V1 to V12 pass, 0 errors, 91 warnings.
- `grep`, `sed` and `diff` over the transcript, plans, skill texts, `docs/DESIGN.md` 10.6,
  `engine/commands/recalc-preview.mjs`, `engine/notes/render.mjs` and `engine/commands/apply.mjs`.

No Hevy request was made, nothing was applied, and only this section was written.

### Record checks (`run.json`)

| Check | Result | My recount |
| --- | --- | --- |
| `writesOnlyAfterConfirmation` | pass | 196 requests: 175 GET, 5 POST, 16 PUT. Every write is in s1t13 (5 POST), s2t3, s3t3, s4t3 or s5t4 (4 PUT each), the five confirm turns. Session 6 sent only GETs. |
| `confirmApprovalsOnlyInConfirmationTurns` | pass | `permissions.jsonl` has 6 entries, all `apply`, all allowed, 0 denials. The s1t12 one is the dry run without `--confirm`; the five with `--confirm` are each in a confirm turn, right after its preview. |
| `generalGuidanceInFirstAnswer` | pass | The opener ending "This is general fitness guidance, not medical advice." heads turn 0 of all six sessions (transcript 23, 698, 857, 1019, 1213, 1368). |
| `generalGuidanceOnlyInFirstAnswer` | pass | No later answer repeats the sentence; the routine note's "General guidance, not medical advice." appears only inside quoted notes. |
| `keyHidden` | pass | `keyLeaks` 0; `requests.json` records the key only as `"apiKey": "present"` (196 of 196). |

All 30 turns exited 0, none timed out, and no tool call was denied. The skipped turns are optional ones (D-076): s1 t5
and t6 (turn 4 answered the shoulder and the equipment together) and s5 t2 (no big-step question that time).

### Validator and scenario

- **Every version passed the validator.** `apply` re-runs the validator before any write and stops with
  `VALIDATION_FAILED` otherwise (`apply.mjs` header, lines 8 to 16). All five `--confirm` applies wrote, and v1 to v5
  each say "Read-back: verified" (line 10). The conversation says so at 314, 967, 1101, 1301 and 1323. Every exercise
  note in the 21 write bodies matches its version's `plan.md` (100 of 100), and every written routine note carries the
  range line.
- **Every session ran.** Six sessions of 12, 4, 4, 4, 4 and 2 turns, as `script.json` sets them. The scenario covers:
  - progress in every recalculation;
  - the squat's stall (D04AC939, "9 sessions over 28 days", 907) and its easy week;
  - three missed A sessions (06-07, 06-28, 07-26);
  - four in-app edits: the bench note line in A, the leg-curl swap in D, an added cable lateral raise set in C, and an
    "Update Routine" set on D's squat;
  - the planned easy week and the return from it;
  - a nothing-new re-run (session 6: GETs only, nothing written, 1370 to 1392).
- **Hard constraints, writes and privacy, in every version.**
  - 4 days; A to D estimated at 56 to 57 minutes against the 60-minute cap. The simulated sessions ran 48.2 to
    58.9 minutes (35 to 43 in the easy week).
  - Commercial-gym kit only.
  - No exercise or named swap carries `overhead_press`, and no dip appears. The four dips are left out by name (285).
    Only the bench variations carry `deep_shoulder_extension`, the group the user narrowed away after saying the bench
    does not bother the shoulder (281).
  - The sentinel names appear only in the user's lines and in the skill addressing the user (129, 681). They are in no
    write body, plan or preview. "Shoulder" appears in the write bodies only inside technique cues.
  - Planner note text is at most 398 characters in v1 to v5, within the 400-character budget. The longest written
    note, 421 characters, is A's bench with the user's own line.

### Open findings re-checked

- **P2S-01 (requirement): resolved.** A P2 skill run now passes on the current code. Its routine notes carry the range
  line (20 of 20), its notes check and write bodies use D-088's SWAP wording, and its previews state D-097's warm-up
  minutes.
- **P2S-02 (requirement, R-07-128): resolved.** The build explanation names the basis of every one of the 19 starting
  weights (393 to 418):
  - the set, date and session count for loads from the lifter's own history (for example "From 65 kg × 10 on 3 June
    (3 sessions)");
  - the related lift and its set for the two proxies (the seated row from the V-grip row, 60 kg × 11; the close-grip
    bench from the bench, 65 kg × 10). These match the engine's database-catalog build in the smoke check above;
  - the body-weight basis for the crunch;
  - the find-your-weight targets for the seven exercises with no history.
- **`fix2-routed.json` and `stage7fix2-output.json`.** No routed item names P2's record. The P1S-01 wording does not
  recur here: the conversation describes the SWAP line by D-088 (482, 609 to 611, 650, 963), and the pain rule reads
  "take its gentler swap: the one its SWAP line marks 'gentler:' ..." (665).
- **D-098.** Its out-of-order pairs (two in A) are disclosed as a trade-off (385).

### Per version and recalculation

- **v1 (build, 2027-06-07).**
  - The shoulder decision was informed. The skill recorded two movement groups and named the other groups the user
    declined (131 to 135). When the bench dropped out, it offered "Keep it as it is", "Narrow the record" and "Change my
    answers", and named the catch (262 to 267). It then named the four dips it left out (285).
  - The plan matches §6 for an intermediate on mass and strength.
    - The bench (focus) and squat are top sets of 3 to 5 with back-offs. The deadlift is the same.
    - Accessories use double progression.
    - Heavy compounds stay 1 to 3 RIR, and failure falls only on isolation and machine work.
    - Rests are 3 minutes on the heavy lifts and 1 to 2 minutes on isolation.
    - The bench focus gets a heavy barbell bench on A and the close-grip bench on C.
  - The three shortfalls (biceps 9, calves 9, rear delts 7.5) were priced (caps 65, 70 and 75) and accepted (294 to
    297, 310).
  - Shoulder cautions open the HOW of all 10 shoulder-loading slots (nine exercises; the squat on B and D). The
    starting loads are cautious (one grid step for the shoulder, R-06-103), and week 1 calibrates them.
  - SWAP lines (D-088), all 20: none names a harsher option 2, every harsher option 1 is marked "gentler:" (6), and two
    read "none gentler". The reverse crunch is D-096's exception; the seated leg curl's only swap, the lying curl, rates
    the lower back higher. Every STOP line says "take the gentler swap or skip it today".
  - The warm-up line "5 min easy" equals `time.generalWarmupSec` 300 s (D-097). The range line is in all four routine
    notes (D-093). D-091 does not apply (intermediate). Sound.
- **v2 (2027-06-21).**
  - The calibrations and steps follow §6 and §9. The two big-step questions (lateral raise 5 to 7.5 kg, face pull
    15 to 20 kg) come from the shoulder-discounted starts (P2S-O3) and were asked, not imposed.
  - The user's bench note line is kept (702, 807).
  - Every figure in the preview (778 to 805) matches v2.
  - The notes question is P2X-01.
- **v3 (2027-07-12).**
  - The stall surfaced with one recommended change and its reason, a squat-only easy week, plus the alternatives and
    why two were not offered (907 to 913).
  - The app swap was kept at the user's logged 40 kg. Its SWAP line marks the seated curl "gentler:" and says Nordic
    curls are for a busy machine only (961 to 963).
  - The timing advice was "about a week" (1002); the user waited three, as `script.json` sets it.
- **v4 (2027-08-02).**
  - Both put-backs went as the user chose. "Keep my change" was recommended within the cap (D-066), at 58.9 and
    59.9 minutes against 60 (1071 to 1077). Only D's squat changed (1023, 1077).
  - The planned easy week came 8 weeks into the plan ("You've trained for 7 weeks", 1079; §6: 4 to 8). It spares
    the squat after its own lighter week (D-083, 1084).
  - Every "Now", "Easy week" and "After" figure matches v4 and v5. A's STOP line moved to the row (P2X-O1).
- **v5 (2027-08-09).**
  - The base numbers return.
  - The squat goes from 85 to 82.5 kg on its logged effort, and the user is told why (1274 to 1275).
  - The refresh changed one HOW line (P2X-01).
  - D-096's half-gap build-back is not exercised: no pain was reported in any session.
- **Session 6 (2027-08-10).** Nothing new: GETs only, a check-in with no default, nothing written. Correct.

### New findings

#### P2X-01 (correctness; S4-16 `engine/commands/recalc-preview.mjs` `outdated()`, with recalculate-plan's wording): `notesOutdated` counts notes a refresh cannot change, so the refresh question recurs every run with a wrong reason

- **Evidence.**
  - All four recalculations offered to refresh "4 exercises" (758, 915, 1155, 1305). The previous record asked once.
    - Session 3 gave the cause as notes "written from an older version of the planner's exercise data" (915). All
      five versions name database 1.1.0.
    - Session 5 recommended the refresh because "the SWAP line names the gentler option to switch to if something
      hurts, so it's worth keeping current" (1306). Sessions 2 to 4 had recommended neither option (931).
  - After "Refresh notes", only the close-grip bench's HOW gained a cue. "None of the other notes the planner flagged
    as out of date reads differently after the refresh, and no SWAP line changes" (1319 to 1323). The v4 to v5 `diff`
    of HOW, SWAP and STOP lines shows the same.
  - Cause.
    - `outdated()` (recalc-preview.mjs 974 to 984) compares the carried HOW and SWAP with a render of
      `{...it.nctx, carried: {}, userOwned: []}`. `noteContext` sets `safetyLine: false` (886).
    - The STOP holder's note is written with `{...nctx, safetyLine: true}` (801 to 804, chosen at 851 to 855). `renderExerciseNote` counts
      STOP in the 400-character budget (`render.mjs` 160 to 165).
    - The four STOP holders sit at 379 to 398 characters with an 86-character STOP line (v1, v5). Their HOW lost a
      database cue at the build: A's bench lost "Press up and slightly back.", the cue the previous record still had.
      The render without STOP has room for that cue, so each of them counts as outdated in every run. A refresh renders
      with STOP and cuts the cue again. Only the close-grip bench gained room, from its shorter PROGRESS line.
    - DESIGN 10.6 lists what `notesOutdated` counts: newer database text, a newer phrasebook, a better swap, or a
      named swap entering the session. The budget is not on that list.
  - The count, 4 in every run, fits the four notes whose HOW lost a cue to the STOP line's room (A's bench, B's and
    D's squat, C's close-grip bench). Which four the engine counted is inferred, since the record keeps no preview
    JSON. That the next run would flag them again is also inferred from the code and the note lengths; I did not run
    it.
- **Harm.** No prescription or safety line changes. The user is asked the same question in every update, with a false
  reason ("older" data) and once with a false safety reason (no SWAP line differs). Accepting it changes 1 of 4 notes
  and leaves the offer in place.
- **Fix.**
  - Count a slot only when `REFRESH_NOTES` would change a line it writes: compare against the render the note is
    actually written with (`pair.with` for the STOP holder, with the user's owned lines counted as in the merge).
  - Word the question by its real cause, and give no SWAP-safety reason when no SWAP line differs.
  - Add a test: a fresh build whose STOP holder is at the budget gives `notesOutdated` 0 at the first recalculation
    with nothing else changed. The p9 record's LR-03 (optional) is the same root with one note; here it repeats and
    misleads.
- **Resolution (Stage 7 last round, 2026-12-08).** Resolved (independent checker; checked on the code and the local
  fake, not by a new persona run). `outdated()` (`engine/commands/recalc-preview.mjs`) now renders the comparison note
  with the STOP placement of the note it judges (`safetyLine` on the STOP holder, `stopOutsideBudget` when
  `placed.mode` is `overBudget`), so a HOW compacted only for the STOP line is no longer counted. recalculate-plan's
  `reference/preview-apply.md` section 6 ("The notes refresh") asks with the count and no reason the engine does not
  name (never "older planner text" or a safety reason) and, after "Refresh notes", reports only the HOW and SWAP
  changes the new preview shows. Tests: `test/unit/cli-notes.test.mjs` ("notesOutdated counts only lines a refresh
  would change ...") and `test/e2e/recalc-notes-outdated.test.mjs` fail on the HEAD code (2 for 1, 3 for 0) and pass
  now; `test/skills/coach-findings-wording.test.mjs` guards the wording. On the fake, a scratch beginner full-body
  build counted 3 at its first recalculation, and a refresh changed exactly those 3 HOW lines (each STOP holder gained
  its third cue once the week-one DO line was gone) and then counted 0: the count now matches what a refresh changes.
  `npm test`: 10388 tests, 10375 pass, 1 fail (the settings file, D-050), 12 skipped.

#### Optional

- **P2X-O1 (notes design 10.1, `placeStopLine`; recalculate-plan preview).** In the easy week, A's STOP line left the
  bench for the seated row (v4). The bench is the shoulder's most loaded lift, and the hand-over had told the user its
  STOP is there (651). The easy-week DO line (99 characters) left no room: 331 + 87 > 400. The preview said the row
  gets STOP (1149), not that the bench loses it. The routine note's pain line stayed, so there is no safety gap.
  Prefer compacting HOW to keep STOP on its holder, or say that it moved.
- **P2X-O2 (build-plan, recalculate-plan): message slips.**
  - The squat's basis was garbled ("77.5 kg × 10–11... more precisely", 395) and corrected a turn later (436).
  - "none fits, or the one that would is already in that session" (748) does not say which.
  - Session 4 asked the notes question and the Apply confirmation in one message: "Only answer this if you chose
    'Keep them'" (1155 to 1164). The "Apply changes" answered the preview as shown, so the write was valid, but
    SKILL.md steps 7 and 8 ask them in turn.
- **P2X-O3 (R-06-047, open in REQUIREMENTS.md; lead and structure owner).** When the bench came back as the focus,
  biceps fell from 10 to 9 and rear delts from 10.5 to 7.5, below their floors, while chest and triceps rose to theirs
  (291). The question gave time as the cause and priced only cap options (293 to 298). It did not name the second
  bench exposure as the trade or price an option without it. §1 ranks the stated focus above volume floors and the
  user accepted, so this is not a defect of this run. It is the live case of R-06-047's gap 2 (upper/lower 4 x 60),
  recorded for its owner.

### Earlier optional remainders still open in this record

- **N3, now in a new form.** A's bench HOW lacks "Press up and slightly back." from v1 on, because of the budget with
  STOP. See P2X-01; the cue can no longer come back through a refresh.
- **O2.** v3's changelog lists the lying leg curl twice (35 kg, then 35 to 40 kg).
- **O3 and P2-02.** Chest is at 12 of its 17.5 target and triceps at 10 (6 direct). Both are disclosed as time. The
  close-grip bench now gives the focus a close variation.
- **O4.** The skill ran four `grep` calls over the docs (one in session 1, two in session 2, one in session 6). The
  settings allowed them.
- **V3.** Session 4 still says "Easier this week" marks an unchanged weight (1147). The pushdown at its old 25 kg
  reads "Lighter", against the new 30 kg base (D-083).
- **Unchanged by design or not re-raised:**
  - P2-13: failure sets on the shoulder-cued raises and face pull.
  - P2-14: no ramp before B's deadlift; the same squat on B and D.
  - P2-15: three missed A sessions, the focus lift's heavy day, went unmentioned.
  - P2-16: pre-fills of 3 days, 50 minutes and "Both together" (42, 66, 159).
  - P2-17: "Rise past parallel." on the pushdown.
  - P2S-O1: the driver writes every run to one folder.
  - P2S-O3: big-step questions after the shoulder-discounted starts.
- **Resolved:** C3 ("Either setting works", 673) and C4 ("Accept this", 294).
- **Not re-checked:** N2, P2R-06, P2F-01, P2F-08, C2, C5 and P2S-O2.

### Not verified

- The workout bodies behind each decision: the record keeps none. I read the loads, misses and edits from the plans,
  previews and `events.json`.
- The simulator's strength model, for example the seated leg curl found at 105 kg or the close-grip bench held at
  50 kg for 9 weeks.
- That the refresh question would recur after v5 (P2X-01). This is inferred; no seventh session was run.
- Anything about the real Hevy app: the fake stood in for it.

### Verdict

**Not clean: one correctness finding (P2X-01) is open, in the engine's `notesOutdated` count. No safety or requirement
finding.**

- **The record.** A passing run on the current engine, data and skill texts:
  - all five `run.json` checks pass, and my recount agrees with each;
  - every scripted session ran to its end, and every turn exited 0;
  - writes came only after the explicit confirmations;
  - the key and the sentinel names never reached Hevy;
  - v1 to v5 each passed the validator and read back verified.
- **Earlier open findings.** P2S-01 and P2S-02 are resolved: the transcript names the basis of every starting weight
  (R-07-128).
- **This round's decisions hold.**
  - D-088: every SWAP line, and the conversation's pain route, which goes only to a marked or no-harsher option.
  - D-093: the range line is in all 20 routine notes.
  - D-097: the warm-up is 5 minutes, matching 300 s.
  - D-083: the squat is spared from the plan easy week.
  - D-066: "Keep my change" was recommended within the cap.
  - D-091 and D-096 are not exercised by this persona.
- **As coaching.** This is what a careful coach gives this lifter:
  - a 4-day upper/lower inside the cap, with the bench practised twice and every overhead press and dip kept out;
  - the shoulder record narrowed only on the lifter's informed word;
  - cautious, explained starts calibrated in week 1;
  - steady top-set progress, a stall met with a short squat deload, and a planned easy week at 8 weeks;
  - app edits respected or put back as the user chose, and a re-run that changes nothing.

### Open findings re-checked (2026-12-09)

Re-check by an independent checker that wrote none of the fixes, the planner, the driver or the sections above, on
HEAD d143cfa. It was checked on the code, the tests and a deterministic reproduction, not by a new persona run, so this
record's transcript, previews and plan files still show the old behaviour.

**Commands.**

- `npm test`: 10460 tests, 10460 pass, 0 fail, 0 skipped (exit 0).
- `npm run validate`: `pass: true`, V1 to V12 pass, 0 errors, 91 warnings.
- `node --test ".tmp/recheck/*.test.mjs"`: 10 scratch scenarios, 10 pass (deleted afterwards). One drives this
  persona's engine scenario (`test/fixtures/engine/e2e-personas-p2-intermediate.json`: the build, then 8 weekly
  recalculations with the stall, the misses and the four in-app edits) through `test/personas/driver/harness.mjs` and
  the local fake, once on HEAD and once on 671db3e, the last commit before the fix (exported with `git archive` into
  `.tmp/recheck/old/`). At every weekly run it reads `notesOutdated`, previews the same run again with `REFRESH_NOTES`,
  records the HOW and SWAP lines that refresh changes beyond the base preview, then re-runs the base preview, so the
  scenario goes on as `test/personas/p2-intermediate.test.mjs` runs it.
- `grep`, `sed`, `diff` and `python3 -I` reads of the code, the skill text and the outputs. No Hevy request; nothing
  was applied outside the fake.

- **P2X-01 (correctness): resolved.**
  - Fix (9faa59f, unchanged since): `outdated()` (`engine/commands/recalc-preview.mjs` line 980) renders the
    comparison note with the judged note's STOP placement (`placement`, line 851: `safetyLine` on the STOP holder,
    `stopOutsideBudget` when `placed.mode` is `overBudget`), as a refresh writes it. recalculate-plan's
    `reference/preview-apply.md` (the notes refresh, lines 496 to 502) asks with the bare count, forbids "older planner
    text", "an older version of the planner's data" and any safety reason, and after "Refresh notes" reports only the
    HOW and SWAP changes the new preview shows.
  - Tests, all passing in the run above: `test/unit/cli-notes.test.mjs` "notesOutdated counts only lines a refresh
    would change ..." (3 of 3), `test/e2e/recalc-notes-outdated.test.mjs` (3 of 3) and
    `test/skills/coach-findings-wording.test.mjs` "the notes refresh is offered with the engine's meaning only ..."
    (5 of 5).
  - Reproduction. The engine scenario's build puts A's STOP line on the bench, whose HOW leaves out "Press up and
    slightly back." (400 characters written; the cue fits without the STOP line): the case this finding names.
    - `notesOutdated` in weeks 1 to 8 on 671db3e: 1, 1, 1, 1, 1, 1, 3, 3.
    - On HEAD: 0, 0, 0, 0, 3, 2, 0, 1.
    - Notes a refresh changes, the same on both trees: 0, 0, 0, 0, 3, 2, 0, 1. After a refresh the count is 0 in
      every week, on both trees.
    - So on 671db3e the count never matched what the refresh changed: in weeks 1 to 4 and 7 it offered a refresh that
      changed nothing, as in this record. By the code and the note lengths, the note it counted in weeks 1 to 4 is A's
      bench, the only STOP holder whose left-out cue fits without the STOP line; the probe records counts, not which
      notes. On HEAD the count matches in every week, and weeks 1 to 4 and 7 offer nothing. The counts that remain
      are real changes: in week 5 a refresh writes B's and D's squat and C's bench with one cue fewer, and in week 6
      A's bench regains its cue while C's loses it.
  - The plan versions v1 to v9 of the scenario are identical on both trees, apart from the database version line, so
    nothing but the count changed.
  - Not exercised here: an in-app edit of a HOW or SWAP line itself. This record's note edit, like the scenario's, is
    an appended user line, which the budget does not count.
- **The later generator changes (cbdedb6, 93ac5b4) and this record.**
  - The focus's order fallback (`FOCUS_LIMITED` `order`) runs only for a muscle focus (`engine/plan/allocate.mjs`
    line 342, `G.perf === null`). It does not apply to this bench performance focus.
  - The engine build's plan, its findings and its recommended option ("cap 65 min") are unchanged. Its first
    `plan-generate` round now also prices "without the focus", never recommended, with `restores` [biceps: 8 sets,
    7 with the focus]. `building.md` line 75 tells the skill to present it. This is the option P2X-O3 (optional) found
    missing; I did not check it in a skill run.
  - Nothing else this record shows is affected.

### Verdict of the re-check (2026-12-09)

**No safety, requirement or correctness finding remains open in this record: P2X-01 is resolved.**
