# Critical-coach review: P1, beginner with no history, 3 days, 45 minutes, full body

Reviewer: a Stage 6 critical-coach agent that built none of the engine, skills, driver or record. Written 2026-12-02.

**Scope.** I read every file in this record:

- every plan version (`plans/full-body-3x-v1.md` to `-v6.md`)
- the six preview texts
- the transcript of eight sessions: one build-plan run, then seven recalculate-plan runs, of which two are nothing-new
  runs (after the missed week, and the final re-run)
- the requests at the fake (`requests.json`: 155 requests, with the POST and PUT bodies)
- the simulated events (`events.json`)
- the permission log and trail, `run.json` and the script

I judged each version against:

- BRIEF §6, and the full-body rule in particular
- §7 starting weights, §8 notes and §9 recalculation decisions
- the persona's hard constraints: 3 days, a 45-minute cap, a commercial gym with 1.25 kg plates and 2.5 kg dumbbell
  steps, no injuries and a clear health screen
- whether the plan reads as if a careful coach wrote it

**Other files I read, all synthetic or project docs:**

- Docs: DESIGN 10.1, 13.3 and 13.5, 8.1 change 122, and the progression design 2.2, 2.7, 2.12 and 2.13
  (`docs/design/progression-and-versions.md`). DECISIONS D-016, D-018 and D-038.
- The fake account's catalog: the 41 built-in templates of `test/fixtures/hevy/user-kg/exercise-templates-page-*.json`,
  which the `empty` seed uses.
- Database entries: `machine_chest_press` (swaps and joint stress), `push_up`, `barbell_bench_press`, and
  `dumbbell_lateral_raise` (repsCap and swaps).
- Engine code: `engine/notes/render.mjs` (`loadChange`, `swapBody`), `engine/store/markdown.mjs` line 313,
  `engine/progress/recalculate.mjs` line 456, and the edit timing in `test/sim/simulate.mjs`.

**Commands.** I used `jq` and `diff` over the record: plan-version diffs, write requests per turn, note lengths, a
sentinel search, and the PUT bodies of week 1 compared with week 3. I ran no engine command and sent no Hevy request.

**Severity tags (BUILD-RULES):** requirement, correctness, safety, optional.

## What holds

- **Hard constraints.**
  - 3 sessions a week.
  - Every session is estimated at about 42 min (41.8, 42 and 41.8) against the 45-min cap, in all six versions.
  - The simulated sessions ran 39.8 to 43.5 min with no `overCap` event. This is not independent evidence: the
    simulator times each session from the estimate with ±5 % noise.
  - The plan uses only commercial-gym kit. There are no injuries, and the health screen is clear.
- **Full-body rule (§6).**
  - Every session has a knee-dominant lift (Leg Press in A and C, Goblet Squat in B) and a hip-dominant lift (Romanian
    Deadlift in A and C, Deadlift in B).
  - Every session also has a push (Chest Press in A and C, Shoulder Press in B) and a pull (Seated Cable Row in A and
    C, Lat Pulldown in B).
  - No rotation group goes untrained across two consecutive sessions in any order:
    - trunk in A and B
    - calves in B and C
    - shoulders in every session (face pull, press, lateral raise)
  - Arms get only indirect work, as D-018 allows.
  - The sessions are interchangeable, and the routine note says "Missed a day? Just do the next session."
- **Volume (§6, fractional counting).**
  - I recomputed the v1 table from the sessions (a direct set counts 1, an indirect set 0.5), and every row matches.
    Two examples: triceps 7 × 0.5 + 4 × 0.5 = 5.5, and glutes 8 direct + 4 × 0.5 from the leg press = 10.
  - Every banded muscle sits inside the beginner band of 6 to 10, except biceps (4.5) and triceps (5.5).
  - The user accepted those two shortfalls to keep the cap. The skill explained the trade first (session 1, turn 6),
    as DESIGN 16.1 #1 foresaw.
- **Balance and neglected areas.**
  - Push has 11 direct sets against 13 for pull. Knee-dominant and hip-dominant work have 6 sets each.
  - The commonly neglected areas all get work: rear delts and upper back (Face Pull), hamstrings (RDL, Deadlift),
    calves (two calf raises) and trunk (Crunch, Plank).
- **Effort, rest and order.**
  - The beginner works at 2 RIR on every exercise, and 2-3 RIR on the Deadlift.
  - Rests are 2 to 2.5 min on compounds and 1 to 1 min 20 s on isolation work.
  - The demanding lifts come first.
  - Supersets are used only to fit the cap, as the user allowed, and each pairs non-competing exercises.
- **§7 starting weights.**
  - With no history, every load starts empty, and the note says "Start light: find a weight for about N reps with R
    left."
  - The skill asked for known lifts and the user had none.
  - Week 1 calibrated every load. After that, every load is a round value on its grid: 55, 57.5, 75, 77.5, 35 and
    40 kg, and 7.5 kg per dumbbell.
- **§8 notes.**
  - Every note uses the DO, HOW, PROGRESS, SWAP layout, with STOP on the first exercise of each routine.
  - The longest exercise note is 398 characters, and the routine note is 251.
  - The sentinels "Quillwort" and "Brambleton" appear in no request, plan file or preview. Titles are generic.
- **§9 mechanics.**
  - Each workout is processed once: "All 15 of your logged workouts have already been counted."
  - Both nothing-new runs (sessions 3 and 8) sent only GETs, 18 in total, and changed nothing.
  - Writes happened only in the six confirmation turns (s1t9, s2t3, s4t3, s5t3, s6t3, s7t4).
  - The in-app reorder of A was kept (v4), and the STOP line moved with it.
  - Hevy's automatic Plank update was recognised as automatic.
  - A lateral raise that fell below its range twice was brought down (v4).
  - The deadlift's linear reset after two failures (57.5 to 50 kg, v5) was followed by renewed progress (52.5 kg, v6).
  - The RDL stall got one proposal with its reason. The recommended "change rep range" (55 kg × 8-10 to 52.5 kg ×
    8-12) is a sensible choice for a beginner.
  - The missed week drew no scolding.
  - No easy week was triggered, so this record does not exercise "easy weeks reversed".
- **Safety.**
  - The general-guidance line appears once per conversation.
  - The pain rule is in the notes, and the red flags are in the hand-over.
  - Nothing in the plan works through pain. I found no safety problem.

## Version by version

| Version | What changed | Coach's view |
| --- | --- | --- |
| v1, build (2026-11-23) | Three full-body sessions of 6 exercises. A and C share their four anchors, and B varies them. Every load starts empty. Biceps and triceps sit below the floor, which the user accepted. | A sound, safe novice template that fits the cap. But 13 of the 18 notes name no swap (P1-01), and the sets favour accessories over the main lifts (P1-08). |
| v2, after week 1 (2026-11-30) | Every load calibrated. Ranges widened where the next step is large (8-14, 8-15, 12-25). Goblet Squat 12.5 to 15 kg and Lateral Raise 5 to 7.5 kg ("take the jump"). Plank 35 s. | Calibration is handled well. But three PROGRESS lines say "ask for a harder variation", which contradicts the jump this same run applies (P1-02). |
| Run 3, missed week (2026-12-07) | Nothing new; no change. | Correct, and kind ("Missing a week is normal"). |
| v3, after week 3 (2026-12-14) | Deadlift 55 to 57.5 kg; 13 rep targets up. | A 2-day plan is recommended after one missed week (P1-04). The rep-target changes never reach Hevy: the A and C PUTs differ from week 1's only in the version label (P1-05). |
| v4 (2026-12-21) | In-app reorder kept. Lateral Raise 7.5 to 5 kg. Rep targets up. | The edit handling is right. But the changelog says "on your answer" when nothing was asked, and it uses slot ids (P1-06). The edit is also misdescribed as "Update Routine" (P1-10). |
| v5 (2026-12-28) | Chest Press, both rows and Lat Pulldown 35 to 40 kg (8-13). Deadlift reset 57.5 to 50 kg. Lateral Raise 5 to 7.5 kg again. Plank 40 s. | The load increases after all sets reached the top are textbook. But the lateral raise goes back to the load that failed twice a week earlier (P1-03). |
| v6 (2027-01-04) | RDL stall answered with 52.5 kg × 8-12. Leg Press 77.5 kg, Deadlift 52.5 kg, rep targets up. | Sensible stall handling. The "just ticked?" question comes for the fourth run in a row (P1-09). |
| Run 8 (2027-01-04) | Nothing new; no change. | Correct: only GETs were sent. |

## Findings

### P1-01 (requirement): 13 of 18 exercise notes say "SWAP: none fits your setup" in a full commercial gym, and STOP's "stop and swap" sits on notes with no swap

- **Evidence.**
  - 10 of the 14 exercises name no swap in v1, and this is unchanged through v6:
    - Romanian Deadlift (A and C), Chest Press (A and C) and Seated Cable Row (A and C)
    - Crunch, Face Pull, Shoulder Press (Dumbbell) and Goblet Squat
    - Plank, Lateral Raise (Dumbbell) and Seated Calf Raise
  - Only four exercises name one: Leg Press (Leg Extension), Deadlift (Romanian Deadlift), Standing Calf Raise
    (Seated Calf Raise) and Lat Pulldown (Pull Up (Assisted)).
  - The STOP line sits on a note whose SWAP is "none" for A's RDL in v1 to v3 and for C's RDL in every version.
  - The build's own explanation (session 1, turn 7) lists alternatives that fit a commercial gym and are in this
    account's catalog:
    - "Chest press: push-up, incline dumbbell press or bench press"
    - "Rows: dumbbell row, barbell row or lat pulldown"
    - "Leg press: goblet squat, barbell squat or Bulgarian split squat"
  - The catalog does hold Push Up (392887AA), Incline Bench Press (Dumbbell), Dumbbell Row, Bent Over Row (Barbell),
    Single Arm Cable Row, Squat (Barbell), Bulgarian Split Squat and Kettlebell Swing.
  - Cause in the rules: DESIGN 10.1 and 8.1 change 122 require every SWAP option to be "no harsher" than the entry
    (no joint region above it).
    - Push Up loads the wrist at 2 against the machine chest press's 1, and Bench Press (Barbell) loads the shoulder
      at 2 against 1. So the machine press has no eligible swap here.
    - A plan built from low-stress machines, as a beginner's should be, therefore ends up with few swaps.
  - The decision log and the design disagree:
    - D-038 reads "The SWAP line's second option is ... else the line names one option", as if only option 2 had to
      be no harsher and a line always names one.
    - Change 122 says "a line may name one option or none".
  - Cause in the fixture: the 41-template catalog lacks the database's no-harsher targets. For example
    `machine_chest_press` lists `dumbbell_floor_press` as joint_friendlier, and `dumbbell_lateral_raise` lists the
    cable and machine lateral raises. A real account may therefore do better. Unverified: I did not open any real
    catalog.
  - The wording blames "your setup", and the proposals say "none fits your equipment" (session 2, turn 1; session 6,
    turn 1). The user has a full gym. The real cause is the exercise list plus the harshness rule.
  - Brief §7: every exercise note covers "how to perform it, swap options and how to progress". §8 gives "SWAP:
    <option 1> / <joint-friendly option 2>", and §10's pain rule ends in "stop and swap".
  - The P4 review raises the same pattern as P4-07, tagged correctness. I tag it requirement, because §7's sentence
    applies to every exercise and fails here for most of them.
- **Suggested fix.**
  - Owner decision (BRIEF §2, conflicting requirements): may option 1 be the first available same-stimulus swap when
    it loads a region the lifter has not reported, with option 2 kept no harsher and joint-friendly? This is D-038's
    reading. My recommendation is yes, keeping the strict rule for slots at a reported region and for pain swaps.
  - S4-12 (`data/notes/en.json` `swap.none`): name the real cause, for example "no equal or gentler option in your
    Hevy exercise list". Where SWAP names nothing, word the STOP line as "stop this exercise today".
  - docs: make D-038 and DESIGN 10.1 say the same thing.
  - driver: re-run P1 against a catalog that holds the database's swap targets, so the review sees what a real
    account gets.
- **Resolution.** Open.

### P1-02 (correctness): PROGRESS lines say "ask for a harder variation" where a heavier load exists, which contradicts what the engine then does

- **Evidence.**
  - These lines are in v2 to v6:
    - Face Pull (15 kg, 12-25): "all sets at 25 -> ask for a harder variation"
    - Shoulder Press (Dumbbell) (7.5 kg each, 8-15): "all sets at 15 -> ask for a harder variation"
    - Lateral Raise (Dumbbell) (5 or 7.5 kg, 12-25): the same line
  - The session 2 preview (turn 2) says: "For Face Pull, Shoulder Press and Lateral Raise, reaching the top of the
    range now means it's time for a harder variation, not more weight."
  - The same preview raises the lateral raise to 7.5 kg. In session 6 the engine again recommends "Take the jump"
    when the lateral raise reaches the top of 12-25.
  - Cause: when the next step is too large, `rx.next` carries no load. `loadChange` in `engine/notes/render.mjs`
    (lines 640 to 652) then renders `change.harder`. DESIGN 10.1 reserves that phrase for "at the top with no heavier
    load", but heavier loads exist here: 10 kg dumbbells and the next stack plate.
  - For a beginner pressing 7.5 kg dumbbells, "a harder variation, not more weight" is not what a coach would say.
- **Suggested fix.**
  - S4-12 with S4-14: render a coarse-step PROGRESS line that matches the COARSE_STEP options. For example: "all sets
    at 15 -> add 2.5 kg per dumbbell, restart at 8 (a big step; recalculate-plan will check it)".
  - Keep "ask for a harder variation" for NO_HEAVIER_LOAD and reps-only work, and add a unit test.
- **Resolution.** Open.

### P1-03 (correctness): the lateral raise is sent back to the load that failed twice the week before, with no mention of that failure

- **Evidence.**
  - v2: 5 to 7.5 kg, "coarse step take the jump" (the answer in session 2).
  - v4: "Load down 7.5 kg -> 5 kg (below range twice)", after two weeks under 12 reps at 7.5 kg.
  - v5: "Load up 5 kg -> 7.5 kg (coarse step take the jump), on your answer".
  - Session 6, turn 1 offers "Take the jump (recommended): go up to the next dumbbell and start again at the bottom of
    the rep range". It never says that 7.5 kg fell below the range in the last two weeks.
  - The design accepts this loop: progression design 2.12 says TAKE_THE_JUMP "the below-range rule then protects". So
    the plan is set to cycle between 5 and 7.5 kg every few weeks.
  - The other two options were blocked here: no finer-step variation is in the catalog, and an extra set breaks a
    limit.
  - More reps at 5 kg is not available either. The database caps this entry at 25 reps (`dumbbell_lateral_raise`
    `repsCap` 25), while §6 and `progression.repsCap.smallIsolation` allow 30.
  - The outcome after v5 is not in the record: v6 has no lateral raise item.
- **Suggested fix.**
  - S4-14: when the jump's target load fell below the range twice since the last COARSE_STEP, do not recommend
    TAKE_THE_JUMP again. Offer, and recommend, a lever that can work:
    - reps up to the rules cap of 30
    - a tempo or pause prescription
    - a lower range at the heavier load, for example 8-12 at 7.5 kg
  - recalculate-plan: state the earlier failure in the proposal text.
  - Slice push-vertical: consider `repsCap` 30 for the dumbbell lateral raise, with a source.
- **Resolution.** Open.

### P1-04 (correctness): a 2-day plan is recommended after one missed week, for a lifter with a "very reliable" schedule who says they are back

- **Evidence.**
  - Session 1, turn 1: "Very reliable". Session 4's prompt: "Back to training this week."
  - Session 4, turn 1: "Fewer days: Recommended: a 2-day plan". In that 2-day plan, calves and rear delts get one
    session a week, and "calves, chest, hamstrings, rear shoulders, side shoulders and upper back" fall below the
    minimum.
  - The trigger (progression design 2.13) is RESTRUCTURE_FEWER_DAYS at adherence below 0.75 and at least 2 missed
    sessions, over a window of at least 14 days.
  - Here the window was 21 days (first apply 2026-11-23, run 2026-12-14). 6 of 9 sessions were done (0.67) and 3
    missed, all in one block (`events.json`: `missWeek`).
  - §9 asks for restructuring "to fit real life". One missed week in three is no evidence that the schedule does not
    fit. The recommended option also breaks six volume floors and §6's twice-a-week frequency for two muscles.
  - The skill softened it ("If those missed sessions were a one-off break ... 'Not now' or 'No thanks' keeps your
    current plan"), but it kept "Recommended" on fewer days.
- **Suggested fix.**
  - rules and S4-14: before RESTRUCTURE_FEWER_DAYS fires, require a full 28-day window or misses in at least two
    separate weeks.
  - Recommend "Not now" when:
    - the misses form one contiguous block,
    - the profile says the schedule is very reliable,
    - or the user's message says they are back.
  - recalculate-plan: do not label "Recommended" an option whose premise the user's own words contradict.
- **Resolution.** Open.

### P1-05 (correctness): rep-target changes are presented as plan updates but never reach Hevy

- **Evidence.**
  - Every working set is written with `rep_range` and `reps: null`, and the DO line shows only the range (for
    example "DO: 3 x 8-14, ..."). See the POST and PUT bodies in `requests.json`.
  - Week 3 (s4t3):
    - The preview lists 11 changes in A and C of the form "aim for N reps (was M)", and says "Saving would update
      your three existing routines".
    - The PUT bodies for A and C at s4t3 equal those at s2t3, except for the routine note's version label ("Full
      Body 3x v2." to "v3."). I compared them with jq and diff.
    - So in Hevy, nothing the lifter sees changed for those 11 items.
  - plan.md's session tables show only ranges. The current target appears nowhere except the changelog.
  - §1 says recalculate-plan updates "weights, targets and notes" in Hevy and locally. §9 says: "Within the range:
    keep the load and raise the rep target."
  - D-016 makes the plan file the source of every target. That settles where the target is stored, not whether the
    lifter can see it.
- **Suggested fix.**
  - S4-12: show the target where the lifter looks, for example "DO: 3 x 8-14 (aim for 13), stop 2 reps before
    failure. Rest 2 min." Keep it within the 400-character budget.
  - S4-15: add a target column to plan.md's tables.
  - Or, at minimum, recalculate-plan words target-only changes as "your next target (kept in your plan file; Hevy
    shows the range)".
- **Resolution.** Open.

### P1-06 (correctness): plan.md is not in plain language for a non-developer, and its changelog records an answer the user never gave

- **Evidence.**
  - v4's changelog has: "Your change in the app, kept - session A: 0 A0, 1 A1, 2 A2, 3 A3, 4 A4, 5 A5 -> 0 A1, 1 A0,
    2 A2, ... (app reorder), on your answer".
    - It shows slot ids instead of exercise names.
    - No question about the reorder was asked. Session 5, turn 0 says "I've kept that as your choice", and the only
      answer in that run was "Real reps".
    - Cause: `engine/progress/recalculate.mjs` line 456 sets `auto: false` on every adopted edit, and
      `engine/store/markdown.mjs` line 313 renders that as ", on your answer".
  - v2's changelog has:
    - "proposal opened - Goblet Squat: none -> kind COARSE_STEP (jump too large)"
    - "calibrated - ... (calibrated)"
    - "Rep target up - Plank: empty load, 4 sets -> empty load, 4 sets (all sets at time)", which hides the real
      change from 30 s to 35 s
  - Every version tells the user: "List the versions with `node engine/cli.mjs versions --plan full-body-3x`, preview
    going back with `node engine/cli.mjs rollback-preview ...`, then apply that preview."
    - §1 says most users are not developers, and recalculate-plan already offers rollback.
    - DESIGN 13.5's audit checks that the user is never told to run commands.
    - The hand-over sends the user to this file ("you can read the whole plan in `plans/full-body-3x/plan.md`").
  - DESIGN 6c asks for "this version's changelog in plain language".
- **Suggested fix.**
  - S4-15: render changelog items with exercise names and plain words. For example:
    - "Session A: Leg Press now comes before Romanian Deadlift (your change in the app, kept)"
    - "Plank: 30 s -> 35 s"
    - "Goblet Squat: the next dumbbell is a big jump; you chose to take it"
  - S4-15: replace the CLI rollback text with "To undo a change, run recalculate-plan and ask to roll back to
    version N."
  - S4-14: mark an item "on your answer" only when a question was answered, and tell an edit adopted by
    classification apart from an answered one.
- **Resolution.** Open.

### P1-07 (optional): readability of the notes for a beginner

- **Evidence.**
  - Chest Press, Shoulder Press and Lat Pulldown lead their supersets, and their DO lines say "Rest 0 s." The chat
    explained it better ("none, go to Crunch").
  - The routine note says "2 light ramp sets before the first lift of each half", which is unclear in a full-body
    session.
- **Suggested fix.**
  - S4-12: name the superset partner on the leader's DO line, for example "Superset: go straight to Crunch."
  - Reword the warm-up line to "before the first lower-body and first upper-body lift".
- **Resolution.** Open.

### P1-08 (optional): sets favour accessories over the main lifts, and the hamstrings get no knee-flexion work

- **Evidence.**
  - Every lower-body compound gets 2 sets a session: RDL, Leg Press, Goblet Squat and Deadlift. Face Pull, Plank,
    Lateral Raise, Standing Calf Raise, Shoulder Press and Lat Pulldown get 4 each.
  - Quads (7) and hamstrings (6) sit near the floor, because the fractional counting has already put glutes at their
    ceiling (10).
  - The hamstrings get only hinge work, although the catalog holds Seated Leg Curl (Machine) and Lying Leg Curl
    (Machine). Those also suit the user's stated liking for machines.
  - Arms sit at 4.5 and 5.5 sets, while 4 × 30 s of plank, rated "lower" for hypertrophy, uses time.
  - The arms decision offered only one alternative: "7 exercises, 55 minutes". Whether a 45-minute plan could reach
    the arm floors by trading plank or face-pull sets is unverified; I ran no generator.
  - §6's numbers are met. This is optimality (priority 4 in §1), so I tag it optional.
- **Suggested fix.**
  - S4-10: when a neighbour's ceiling (here glutes) holds a muscle low in its band, prefer an isolation set that does
    not add to the capped muscle (leg curl, leg extension) over a fourth accessory set.
  - S4-10: price a "trade 2 plank sets for 2 curl sets" option in the arms decision.
- **Resolution.** Open.

### P1-09 (optional): the same "just ticked?" question four runs in a row, and a stall count that changes within one conversation

- **Evidence.**
  - Sessions 4, 5, 6 and 7 each ask "Were those the reps you actually did?" about the RDL. The user answered "Real
    reps" every time.
  - Session 7 first reports no progress "over 5 sessions in 20 days" (turn 1), then "7 sessions in 20 days" (turn 2).
- **Suggested fix.**
  - S4-14 and recalculate-plan: after "Real reps" on a track, ask again only when the pattern changes, or once per
    block.
  - Give the stall count after the answer, or say that it may change.
- **Resolution.** Open.

### P1-10 (optional): the reorder is described as saved with "Update Routine" at the end of a session

- **Evidence.**
  - Session 5, turn 0 says: "you saved a new order at the end of your session ("Update Routine")".
  - The simulated event is an editor change: `events.json` has `appEdit` with `moveExercise`, and every workout has
    `structure: keep`. `test/sim/simulate.mjs` applies edits at 08:00 UTC on the first day of the week, which is
    before that day's session A.
  - Unverified: the engine's reason code for this edit is not in the record.
- **Suggested fix.**
  - recalculate-plan: describe an adopted edit only as far as the engine's reason supports, for example "you changed
    the order in the app".
- **Resolution.** Open.

### P1-11 (optional): the session-time estimate ignores the widened rep tops

- **Evidence.**
  - DESIGN 8.3 and progression design 2.2 say the time model reads the base range, never the widened top.
  - Session A's Face Pull runs to 4 × 25 and its Chest Press and Row to 3 × 14. By my rough count (about 2.5 to 3 s
    a rep), that adds about 2.5 min to the 42-min estimate, leaving almost no margin under the 45-min cap.
  - Unverified against the engine's time constants. The simulator times sessions from the estimate, so the record
    cannot show it.
- **Suggested fix.**
  - S4-09: estimate recalculated sessions with the current widened top or the target. Otherwise, report the remaining
    margin once widened tops are reached.
- **Resolution.** Open.

## Not verified

- Whether a real Hevy catalog would fill the empty SWAP lines (P1-01). I opened no real-account data.
- The logged set data behind each decision. The record keeps the request log, but no workout bodies or engine
  output. I inferred the lateral raise's 25-rep weeks from the progression rules, because COARSE_STEP opens only when
  every set reaches the top.
- The engine's reconcile reason for the reorder (P1-10), and its time constants (P1-11).

## Verdict

**Does not pass the critical-coach review.** One requirement finding (P1-01) and five correctness findings (P1-02 to
P1-06) are open. There is no safety finding.

As a programme, P1 is what a careful coach would give a new lifter:

- three interchangeable full-body sessions inside the 45-minute cap
- stable machine and cable work, plus barbell hinges (the RDL in A and C, the deadlift in B), which the skill flagged
  against the user's machine note
- conservative effort, and a calibration week instead of guessed loads
- sound double and linear progression, a sensible answer to the stall, and correct handling of the user's own edit
  and of the nothing-new runs

What stops it from reading as a coach's work is what the lifter sees:

- notes that offer no swap in a full gym, next to a "stop and swap" line
- progress lines that say "harder variation" where the plan's own next step is more weight
- rep targets that are announced but never appear in the app
- a lateral raise sent back to the load it just failed
- a 2-day plan recommended after a single missed week
- a plan file whose changelog uses slot ids and command lines

## Resolutions

Re-checker: an independent Stage 6 agent that wrote none of the engine, skills, driver, record or findings. Written
2026-12-02 against the refreshed record (run started 2026-12-02T16:24:32Z on b7cd2ca with uncommitted changes; fake
catalog `database`, 192 mapped built-ins; outcome pass; all three run checks pass; 0 key leaks) and the current
working tree. The refreshed run built a different, machine-based plan (Single Leg Press, Back Extension, Chest Press,
Seated Row, Rear Delt Fly, Calf Press, Shoulder Press, Lat Pulldown, Lateral Raise, Crunch, Reverse Crunch). Where the
record no longer exercises a finding, I judged it on the code, tests and skill text, and I say so.

**Commands.**

- `jq` over `requests.json`: the DO lines of the s4t3 PUT bodies, the longest exercise note (398) and routine note (251).
- `grep` over the plans, previews and transcript: no `cli.mjs`, "on your answer", slot ids or sentinels.
- `git diff` of the changed files.
- `git grep` for the old `swap.none` phrase, and for `JUMP_FAILED`, `jumpFailed`, `RANGE_NOT_HELD` and `expectedReps`
  in `docs/` and `schemas/`.
- `node --test test/unit/progress-coarse.test.mjs test/unit/notes-render.test.mjs test/unit/progress-signals.test.mjs
  test/unit/store-markdown.test.mjs`: 253 tests, 253 pass.
- `npm run test:skills`: 159 tests, 146 pass, 1 fail, 12 skipped. The failure and the skips are the uninstalled
  `.claude/settings.json` (D-050), as before.
- `node engine/cli.mjs db-validate`: ok, V1 to V12 pass, 194 entries.

| Finding | Outcome |
| --- | --- |
| P1-01 (requirement) | Resolved |
| P1-02 (correctness) | Resolved |
| P1-03 (correctness) | Resolved in code and skill text; not exercised by this record |
| P1-04 (correctness) | Resolved |
| P1-05 (correctness) | Resolved |
| P1-06 (correctness) | Resolved |
| P1R-01 (safety) | Resolved |
| P1R-02 (requirement) | Resolved |
| P1R-03 (correctness) | Resolved |
| P1R-04 (correctness) | Open in part (see N-2 below) |
| P1R-05 (correctness) | Resolved; an optional residual remains |
| P1R-06 (correctness) | Resolved |
| P1R-07 (safety) | Resolved; one stale quote (N-1) |

- **P1-01.**
  - With the whole mapped catalog, 17 of the 18 exercise notes in v1 to v6 name a swap. Only A's Reverse Crunch names
    none, and its line now reads "SWAP: none as gentle here; if pain says stop, skip it today."
    - That entry loads neck 0 and lower back 1. Its swaps load more: Crunch neck 1, Cable Crunch lower back 2.
    - So it falls under the floor-entry class of D-037, not a catalog gap.
  - STOP sits on notes with a named swap: Single Leg Press and Leg Press in v1 to v3, and Back Extension in A once the
    reorder is kept (v4 to v6).
  - `swap.none` is reworded (`data/notes/en.json`). D-038 now matches DESIGN 10.1 and change 122.
  - The driver lists the database's templates (`run.json` catalog). The build names the cause without blaming the gym
    (transcript line 359).
  - The owner question was not returned. D-038 now settles it by §1 safety first (the STOP line cannot say which option
    to take), which is the priority order gate 4 defers to.
- **P1-02.**
  - The coarse-step lines now name the jump, for example "all sets at 25 -> add 5 kg, restart at 10; a big step, so
    recalculate-plan asks first." This holds for Rear Delt Fly, Lateral Raise and Shoulder Press (Dumbbell), v2 to v6.
  - "Ask for a harder variation" remains only on the bodyweight Back Extension, Reverse Crunch and Crunch.
  - Code: `render.mjs` `doubleBody` and `progress.coarse`. Unit tests pass.
- **P1-03.**
  - `decide.mjs` records `RANGE_NOT_HELD` on a failed step. It then blocks `TAKE_THE_JUMP` with `JUMP_FAILED` until the
    lifter improves, offers `CHANGE_REP_RANGE` at the jump's load, and passes `jumpFailed` to the skill.
  - `preview-apply.md` tells the skill to state the earlier failure. `progress-coarse.test.mjs` passes.
  - `dumbbell_lateral_raise` `repsCap` is now 30. I checked it against `progression.repsCap.smallIsolation` (30) and
    the cited claims, which the registry marks verified. It is consistent.
  - In this record the jump (5 kg to 7.5 kg, 9-23) held (aim 9, 11, 12), so the loop is untested here.
  - The progression design still describes the old behaviour (N-3).
- **P1-04.**
  - `signals.mjs` now counts adherence outside the window's longest break, and `recalculate.mjs` (lines 2802 to 2804)
    fires `RESTRUCTURE_FEWER_DAYS` on that.
  - Progression design 2.13 works this exact case through to "no proposal".
  - Session 4 shows no fewer-days proposal. `preview-apply.md` puts "Not now" first when the user says nothing changed
    or that they are back.
- **P1-05.**
  - Every DO line written to Hevy states the aim, for example in the s4t3 PUTs: "DO: 3 x 8-14 (aim for 14), ...".
  - `plan.md` has a "Target reps" column, and the skill says where the aim shows (transcript lines 682 and 981).
  - The longest note is 398 characters.
- **P1-06.**
  - The changelogs use exercise names and plain words. v4 reads "Back Extension (Hyperextension) now comes before Single
    Leg Press (Machine). Why: your change in the app, kept.", with no false "on your answer".
  - `markdown.mjs` `whyText` marks an answer only from a question id. The roll-back section names recalculate-plan, not
    the CLI.
  - The duration wording ("time per set") is code-only here: this plan has no timed exercise.
- **P1R-01.** Every full check-in shows "1: your answer, 2: a, ..." (transcript lines 617, 802, 946, 1031 and 1171).
  The nothing-new runs say the question has no default (line 740 and session 8). See `checkin.md` lines 44 to 46 and
  `SKILL.md` lines 71 and 72.
- **P1R-02.** Each range change now carries a reason:
  - 8-12 to 8-14 (line 660)
  - the shoulder press's 8-15 (line 637)
  - 12-30 to 9-23 (line 861)
  - 8-14 to 8-13 (line 1075)

  `preview-apply.md` covers it in its "A rep range that moves with the weight" bullet.
- **P1R-03.**
  - Session 3 now says the plan stays as it is, and that a later update may suggest fewer days if sessions keep being
    missed (line 754).
  - The "come back after a break" hint is gone, and `checkin.md` forbids it.
  - Session 4 offers no fewer-days option.
- **P1R-04.**
  - Fixed:
    - The jump is now described as starting next session.
    - A range change in the same run is stated (line 637).
    - `jumpFailed` wording exists.
  - Still open: session 4's question told the user "Your reps start again at 12 and build back toward 30. If you fall
    below 12 reps ..." (line 821). The engine's jump carried 9-23, restarting at 9, and the v2 note already said
    "restart at 9".
  - The skill corrected this only after the user had chosen (line 860). See N-2.
- **P1R-05.**
  - The contradiction is gone:
    - The coarse-step notes name the jump.
    - The hand-over says recalculate-plan offers the harder variation (line 544).
    - `preview-apply.md` explains how the note and the choice fit.
  - Residual (optional, S4-12): `change.harder` ("ask for a harder variation") still names nobody to ask, unlike
    `progress.coarse`.
- **P1R-06.**
  - The weighed alternatives are framed as alternatives (line 327).
  - The one none-line is explained without "your setup" (line 359).
  - "Show me" is recommended and shows every exact note (lines 424 to 511).
- **P1R-07.**
  - `safety.md` section 5 and the hand-over give the third sentence (line 550). The note's own none-line now says what to
    do, and every STOP sits on a note with a named swap.
  - `safety.md` line 124 still quotes the old phrase (N-1).

**New problems found in the re-check.**

- **N-1 (correctness; docs).** `README.md` line 362, `docs/skills/safety.md` line 124 and `docs/skills/engine.md` line 153
  quote the old "SWAP: none fits your setup; ask when you run recalculate-plan.". These quotes were added in this change
  set. `en.json` and DESIGN 10.1 now say "none as gentle here; if pain says stop, skip it today."
  - The README shows the lifter a line their notes never carry, and the skills read the two docs.
  - Fix: quote the current phrase, or refer to `swap.none`.
- **N-2 (correctness; recalculate-plan with docs).** `TAKE_THE_JUMP` now carries its own `repRange`, `target` and
  `expectedReps` (`decide.mjs` `reachableAtJump`, P9-02). But `preview-apply.md` says "reps restarting at the bottom
  of the range" and to quote the range from this run's `changes`, and neither it nor `engine.md` mentions those params.
  - So the question quoted the current 12-30 and a restart at 12 (P1R-04).
  - Fix: word the jump from the option's params, or from the note's "restart at N".
- **N-3 (correctness; docs).** Progression design 2.12 (line 403) still reads "TAKE_THE_JUMP (load up, target lo; the
  below-range rule then protects)". `git grep` finds `JUMP_FAILED`, `jumpFailed`, `RANGE_NOT_HELD` and `expectedReps`
  nowhere in `docs/` or `schemas/`.
  - Code and the binding design disagree on:
    - the failed-jump mark and block
    - `CHANGE_REP_RANGE` at the jump's load
    - the LOAD_DOWN target after a failed step
    - the reachable jump range
  - Fix: document them in 2.12 and DESIGN 8.1.
- **N-4 (correctness; S4-14).** The `COARSE_STEP` "finer" swap compares `smallestStep.kg` across entries without their
  loading (`recalculate.mjs` lines 4484 to 4496).
  - `seated_dumbbell_shoulder_press` is 2.5 kg per hand. `machine_shoulder_press` is 5 kg per stack. A pair of dumbbells
    also moves 5 kg, and at this lifter's loads the steps are the same: 15 to 20 kg is +33 %, and 7.5 to 10 kg per hand
    is +33 %.
  - The swap was recommended as "smaller weight steps" (lines 638 and 669). One week later the dumbbell press hit the
    same coarse step: v3 widened it to 8-15 with "add 2.5 kg per dumbbell ...; a big step, so recalculate-plan asks
    first."
  - Fix: compare total-load or relative steps, and add a test with this pair.
- **N-5 (optional; recalculate-plan).** Claims the data do not support:
  - Session 2: "Your note in Hevy says the planner will 'ask first'" (line 637). The note in Hevy then read "all sets at
    12 -> add one weight step, restart at 8." (v1 line 141).
  - Session 4: "no similar exercise with smaller weight steps that fits your setup" (line 818). This is in a full gym
    with the whole catalog; the cable and machine lateral raises step 5 kg.
  - Fix: quote a note as "in Hevy" only from the routine as last written, and word a blocked finer swap as "none in your
    Hevy exercise list has smaller steps".
- **N-6 (optional; S4-14).** A stall's `CHANGE_REP_RANGE` sets the target to the new floor even when the grid floors the
  re-anchored load back to the current one (`decide.mjs` `reanchor`).
  - Seated Row: 35 kg × 8-14 (aim 13) became 35 kg × 6-12, with target 13 -> 6 (v6 changelog). The transcript says
    "start at 6" (line 1213) at a weight done for 12-13 reps, under an option that promised "the weight re-set to
    match" (line 1188).
  - Fix: when the load does not change, keep the target the lifter reached (capped at the new top), and word the option
    from its effect.

**Verdict of the re-check.** P1-01 to P1-06 and P1R-01 to P1R-03 and P1R-05 to P1R-07 are resolved (P1-03 on code and
tests only). P1R-04 stays open in part. N-1 to N-4 are new correctness items, and N-5 and N-6 are optional. No safety
item is open.

## Resolutions (close round, static)

Re-checker: an independent close-round agent that wrote none of the engine, skills, record or findings. Written
2026-12-02 against the current working tree, not a new skill run: this record predates the fix round, so each finding
is judged on the code, data, skill text and design, with engine probes on synthetic input where that settles it.

**Commands.**

- `git grep` for the old `swap.none` phrase outside the records, and for `JUMP_FAILED`, `jumpFailed`, `RANGE_NOT_HELD`,
  `expectedReps` and "the below-range rule then protects" in `docs/` and `schemas/`.
- Reading `engine/progress/decide.mjs` (`COARSE_STEP` options, `failedJump`, `lowerRangeAtJump`, `expectedReps`,
  `reachableAtJump`, `targetAfterFailedStep`), `engine/progress/recalculate.mjs` (`swapOptions`, `sideStep`,
  `takeTheJump`) and `engine/commands/recalc-preview.mjs` (`optionView`).
- A script over `data/exercises/` that lists `implements`, `unilateral` and `smallestStep` for each entry and its swaps.
- A scratch probe through the unit harness (`test/unit/progress-harness.test.mjs`), deleted afterwards: the dumbbell
  lateral raise of `progress-coarse.test.mjs` (base 12-20, 4 × 25 at 5 kg), offered `COARSE_STEP`, then accepted
  `TAKE_THE_JUMP`. Output: option `{"load":750,"target":6,"repRange":[6,12],"expectedReps":6}`; after accepting, base
  `[6,12]`, `rx.repRange` `[6,19]`, target 6, load 750.
- `node --test test/unit/progress-coarse.test.mjs test/unit/progress-swaps.test.mjs test/unit/cli-proposals.test.mjs
  test/unit/notes-render.test.mjs test/personas/p1-beginner.test.mjs`: 293 tests, 293 pass.
- `npm run test:skills`: 159 tests, 146 pass, 1 fail, 12 skipped. The failure and the skips are the uninstalled
  `.claude/settings.json` (D-050), as before.

| Finding | Outcome |
| --- | --- |
| P1R-04 (correctness) | Open in part: the restart reps are fixed, but the range quoted before the choice is not the range applied (below) |
| N-1 (correctness) | Resolved |
| N-2 (correctness) | Resolved in the skill and engine text; the residual is under P1R-04 |
| N-3 (correctness) | Resolved |
| N-4 (correctness) | Resolved for the reported case; a residual for per-stack cable entries (N-7) |

- **P1R-04.**
  - Fixed:
    - `preview-apply.md` (Options, lines 89 to 93, and the `COARSE_STEP` bullet, lines 131 to 144) tells the skill to
      word `TAKE_THE_JUMP` from the option's own `load`, `repRange`, `target` and `expectedReps`, before the user
      chooses, and never from the current range's bottom. `docs/skills/engine.md` lines 187 to 191 say the same.
    - The preview passes those values (`optionView`, `OPTION_RX_KEYS`), and `cli-proposals.test.mjs` checks the shape.
    - So the restart reps that were wrong in session 4 ("start again at 12" against the engine's 9) now come from the
      option.
  - Still open: the option's `repRange` is the new base range, but the lifter is given the range shown at that load,
    whose top is raised for a coarse next step (`takeTheJump` sets `rx.repRange` to `shownRange`).
    - In the probe the jump option says 6-12, and the plan then prescribes 6-19, which the DO line and Hevy's set rows
      show.
    - `CHANGE_REP_RANGE` at the jump's load does the same: option 10-15, shown 10-24 (`progress-coarse.test.mjs`, the
      accepted lower-range test).
    - Following the skill text, the question would say "the range becomes 6-12" and the build-back top 12. The changes
      after the answer then show 6-19. This is the before-and-after mismatch P1R-04 reported, now on the top of the range.
    - The skill text's own example, "12-30 becomes 9-23 at 7.5 kg", is a shown range, which the option never carries.
    - DESIGN 5.3 says an option carries "its own prescription from the next session on", which is the shown range.
  - Fix (engine, S4-14 or S4-16, with the skill text): have a range option carry the range shown at its load as well as
    its base range, or carry the shown range alone. Then word the question from that, and test it with computed values.
    `cli-proposals.test.mjs` uses a hand-written `[9, 23]`, so it cannot catch this.
- **N-1.**
  - The three quotes now give the current phrase and name the key `swap.none`: `README.md` line 363,
    `docs/skills/safety.md` line 130 and `docs/skills/engine.md` lines 154 and 155.
  - Outside the records, the old phrase remains in two places, and neither is a quote for the reader:
    - a stored carried-over line in a validator test fixture (`test/unit/validator.test.mjs` line 2919);
    - an entry's history note (`data/exercises/pull-vertical.json`).
- **N-2.** The skill and engine docs now name `repRange`, `target` and `expectedReps` and tell the skill to quote them
  (see P1R-04). The remaining mismatch is in the engine's values, not the text.
- **N-3.** The design now matches the code.
  - Progression design 2.7: the target after a failed step.
  - Progression design 2.11: the `RANGE_NOT_HELD` mark, its shape and what clears it.
  - Progression design 2.12, the `COARSE_STEP` row:
    - the option order;
    - `jumpFailed` `{load, lo, reps, at, improved}` and the `JUMP_FAILED` block;
    - `CHANGE_REP_RANGE` at the jump's load;
    - the `expectedReps` formula and the reachable range.
  - DESIGN 8.1 change 136 records all of it and DESIGN 5.3 lists the option fields.
  - I compared the code with the text, and they agree.
  - The old sentence survives only inside change 136, quoted as the text it replaces.
- **N-4.**
  - `sideStep` (`recalculate.mjs` lines 4680 to 4688) compares the per-implement step × 2 for a pair of implements and
    × 2 for a one-sided exercise.
  - `swapOptions` uses it both to sort candidates and for the strict "finer" test.
  - The progression design's "Swap candidates" paragraph documents it.
  - `progress-swaps.test.mjs` covers the reported case: a 2.5 kg dumbbell pair against a 5 kg stack is not finer;
    1 kg per dumbbell is.
    - The test uses the machine chest press and the incline dumbbell press, not the shoulder presses the finding named.
      It covers the same case.
  - On that basis the seated dumbbell shoulder press (2.5 kg per hand, `implements` 2) steps 5 kg, and so does the
    machine shoulder press (5 kg stack). So the swap from P1 is no longer offered as finer.

**New problems found in the close round.**

- **N-7 (correctness; S4-14 with the database).** `sideStep` takes `implements` as the only sign of a load split over
  two things.
  - `cable_lateral_raise` and `cable_reverse_fly` are prescribed per stack on two stacks. Their step bases say "One
    plate on each weight stack ... per stack" and "the prescribed weight is per stack".
  - But both have `implements` 1, so a 5 kg step counts as 5 where both sides move 10.
  - I found no false "finer" claim in the current database. But from either cable entry, every truly finer swap is
    judged not finer:
    - `cable_lateral_raise` to the dumbbell or machine lateral raise (10 against 5);
    - `cable_reverse_fly` to the machine, chest-supported or bent-over dumbbell reverse fly.
  - So a `COARSE_STEP` there blocks `SWAP_VARIATION` with `NO_ELIGIBLE_SWAP`, and the skill says no exercise with
    smaller steps fits.
  - Setting `implements` 2 is not a safe fix: the strength module reads `implements` 2 as dumbbell logging and halves a
    `pair_total` weight (strength design 2.3 table).
  - Fix: give those entries a separate sign of a per-stack load on two stacks (a field or a step basis), and count it
    in `sideStep`.
  - Found by reading the code and computing the same formula over `data/exercises/`, not by an engine run.

**Verdict of the close round.** N-1, N-2 and N-3 are resolved. N-4 is resolved for the reported case. P1R-04 stays open
in part: before the choice, the quoted range top differs from the range that is applied. N-7 is new. No safety item is
open.
