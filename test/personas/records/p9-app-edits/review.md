# Critical-coach review: P9, in-app edits after a saved plan (beginner, 3 days, 45 minutes, full body)

Reviewer: a Stage 6 critical-coach agent that built none of the engine, skills, driver or record. Written 2026-12-02.

**Scope.** I read every file in this record:

- the four plan versions (`plans/full-body-3x-v1.md` to `-v4.md`) and the four preview texts
- the transcript: one build-plan session, then four recalculate-plan sessions (the last a nothing-new run)
- `requests.json` (91 requests, with every POST and PUT body), `events.json`, `permissions.jsonl`,
  `permission-trail.json`, `turns.json`, `run.json` and `script.json`

I judged each version against BRIEF §6 (with the full-body rule), §7 starting weights, §8 notes, §9 recalculation
(Reconcile in particular), the persona's hard constraints (3 days, a 45-minute cap, a commercial gym with 1.25 kg
plates and 2.5 kg dumbbell steps, no injuries, a clear health screen), and whether the plan reads as if a careful coach
wrote it. I also judged the scenario P9 exists for (DESIGN 13.3 and this task): automatic updates discarded, deliberate
edits kept, ambiguous ones asked, user note text kept, a deleted routine offered for re-creation, and a nothing-new
re-run that sends only GETs.

**Other files I read** (project docs, synthetic test code, engine code):

- BRIEF; DECISIONS D-012, D-016, D-034, D-038, D-051; DESIGN 13.3, 13.5 and the track-sharing rule (line 684);
  PLATFORM-FACTS H-APP-9 (line 47)
- `docs/design/reconciliation-and-sync.md` 2.3.3; `docs/design/progression-and-versions.md` line 105, the double
  progression rule (line 300) and the proposal options (line 403)
- `.claude/skills/recalculate-plan/reference/reconcile.md` sections 1 and 4, `preview-apply.md` line 100
- `engine/sync/match.mjs` (`bestSlot`), `data/rules.json` (`strengthModel.epleyDivisor`, `progression.widenRir`)
- `test/sim/simulate.mjs` (edits and `deleteRoutine`), `test/sim/behaviours.mjs` (defaults),
  `test/fake-hevy/state.mjs` (`automaticUpdate`, `isRanged`)
- the P1 review (P9's v1 and v2 equal P1's) and the P2 review (P2-09, P2-18, P2-19)

**Commands.** `jq`, `diff` and `grep` over the record and the files above: write bodies per turn, plan-version diffs,
note lengths, a sentinel search, ranged and unranged set counts, and P1 against P9 plan diffs. I ran no engine
command and sent no Hevy request.

**Severity tags (BUILD-RULES):** requirement, correctness, safety, optional.

## What holds

### The persona's purpose: telling the user's edits from Hevy's

- **Automatic updates discarded.**
  - Sessions 3 and 4 report "after your workout, Hevy copied the numbers you logged into the routine" for B
    (transcript lines 645 and 787).
  - The PUTs at s3t3 and s4t2 write the plan's values back, for example B's Plank at 4 x 35 s.
  - Only plank durations were ever rewritten in this run; see P9-04.
- **Deliberate edits kept, with no question asked.**
  - A's reorder (Leg Press before the Romanian Deadlift): the s3t3 and s4t2 PUTs keep the new order.
  - A's swap of Crunch for Plank: the s3t3 PUT carries Plank (C6C9B8A0) in Crunch's place. It is still paired with
    Chest Press (superset 0, rest 80 s).
  - The edited plan was validated:
    - Abs stay at 7 sets (3 plank sets in A plus 4 in B).
    - The full-body rule still holds: trunk is trained in A and B and calves in B and C, so every pair of sessions
      covers both.
    - A is estimated at 41 to 42 minutes.
  - The STOP line moved with the reorder to A's new first exercise, the Leg Press, once per routine (D-034).
- **The ambiguous edit was asked about.**
  - The engine cannot tell an editor removal from "Update Routine" after a skipped set, so the removed calf-raise
    set was asked about (transcript 650-652), with "Put them back" recommended.
  - "Keep them out" was honoured: Standing Calf Raise is 3 sets in the s3t3 and s4t2 PUTs, and its DO line reads
    "3 x 12-20".
  - Calves go from 7 to 6 sets a week, still at the floor. B's estimate goes from 42 to 41 minutes.
- **The user's note text was kept.**
  - "Seat at notch 5, feet high." is in C's Leg Press note in the s3t3 PUT, in the s4t2 POST that re-created C,
    and in plan.md v3 and v4 (line 203).
  - That note is well inside the budget: the longest note after week 1 is 337 characters.
- **The deleted routine was offered for re-creation.**
  - s4t0 confirmed the deletion with a direct GET of the old id, then offered "Recreate it" with "This is
    permanent".
  - The POST came only at s4t2, after "Apply changes". It went into the plan folder (1000001), titled
    "C - Full Body", with the v4 prescription and the user's line.
  - Session 5 found all three routines matching.
- **The nothing-new re-run sent only GETs.**
  - s5t0 sent 8 GETs and no write. The only file written was `runs/run-0005/reconcile.json`, and `plan.json` was
    untouched.
  - "No workouts have been logged since the last update": the free workout of week 3 was counted once.
- **Writes only after confirmation.**
  - There were 13 writes: 4 at s1t9 and 3 each at s2t3, s3t3 and s4t2, each in the turn of a scripted "Save to
    Hevy" or "Apply changes".
  - `permissions.jsonl` shows exactly the four `apply --confirm` approvals, and `run.json`'s three checks pass.

### Hard constraints and coaching rules

- **Hard constraints.** 3 sessions a week, each estimated at 41 to 42 minutes against the 45-minute cap in every
  version. Commercial-gym equipment only, no injuries, and a clear health screen.
- **Full-body rule (§6).**
  - Every session has a knee-dominant lift (Leg Press in A and C, Goblet Squat in B) and a hip-dominant lift (RDL
    in A and C, Deadlift in B).
  - Every session also has a push (Chest Press in A and C, Shoulder Press in B) and a pull (Seated Cable Row in A
    and C, Lat Pulldown in B).
  - The rotation groups are covered across every pair of sessions, before and after the user's edits.
  - The routine note says "Missed a day? Just do the next session."
- **Volume and balance.**
  - v1 and v2 equal P1's (a diff with dates removed shows no difference), and the P1 reviewer recomputed that
    table.
  - The only volume change after the edits is calves, 7 to 6.
  - Biceps (4.5) and triceps (5.5) sit below the floor, which the user accepted to keep the cap.
  - Push and pull pass, knee and hip pass, and every commonly neglected area is trained.
- **Effort, rest and order.**
  - 2 RIR throughout, and 2-3 RIR on the Deadlift.
  - Rests are 2 to 2.5 minutes on compounds and 1 to 1 min 20 s on isolation work.
  - Supersets pair non-competing exercises, only to fit the cap, as the user allowed.
- **§7 starting weights.**
  - With no history, every load starts empty, with a "Start light: find a weight for about N reps" line.
  - Week 1 calibrated every load.
  - Every load since is a round value on its grid, per dumbbell where it applies: 55, 57.5, 75, 35, 45, 15, 12.5,
    7.5 and 5 kg.
- **§8 notes.**
  - The DO, HOW, PROGRESS and SWAP layout, plus one STOP line per routine.
  - The longest exercise note is 398 characters at the build, and the routine note is 251.
  - The sentinels "Fennimore" and "Larkspur" appear in no request, plan file or preview, only in the user's own
    message. The folder title is "Full Body 3x".
- **§9.**
  - Every changelog item has a reason.
  - The Deadlift went up 2.5 kg after all sets were done, and the Lateral Raise came down after two sessions below
    its range.
  - "Just ticked?" was asked once (the RDL, session 3).
  - The check-in is short and skippable.
- **Safety.**
  - The general-guidance line appears once per conversation.
  - The pain rule is in the notes, and the red flags are in the hand-over.
  - Nothing is worked through pain. I found no safety problem.
- **The edit conversation reads like a coach's.**
  - Sessions 3 and 4 name each kept edit in plain words and explain the one question.
  - The skill warns before the permanent re-create, and it never scolds.

## Version by version

| Version | What changed | Coach's view |
| --- | --- | --- |
| v1, build (2026-11-23) | Byte-equal to P1's v1 (dates aside): three full-body sessions of six exercises, every load empty, arms below the floor by the user's choice. | A sound, safe novice template inside the cap. P1-01, P1-07 and P1-08 apply (P9-R01, P9-R05). |
| v2, after week 1 (2026-11-30) | Equal to P1's v2: loads calibrated, ranges widened, Goblet Squat 12.5 to 15 kg and Lateral Raise 5 to 7.5 kg ("take the jump"), Plank 35 s. | Calibration is good. The recommended jump was set to fail its range (P9-02) and was described as a later step (P9-03). The PROGRESS lines say "harder variation" (P9-R02). |
| v3, after week 2 (2026-12-07) | The user's reorder, swap, set removal and note line are kept; nine rep targets go up. | The edit handling is right. The swapped-in Plank restarts a calibration week (P9-07). The targets don't reach Hevy (P9-R03), and the changelog shows ids (P9-R04). |
| v4, after week 3 (2026-12-14) | C re-created; Deadlift 57.5 kg; Lateral Raise 7.5 to 5 kg "aim for 12"; eight rep targets, the A plank and the Deadlift up. | The re-creation is right and keeps the user's line. But C's free workout fed A's tracks, not C's (P9-01), and the lateral raise goes back to the load it had maxed out, with a target of 12 (P9-02). |
| Run 5 (2026-12-14) | Nothing new; no change. | Correct: GETs only. A clock artefact reached the user (P9-09). |

## Findings

### P9-01 (correctness, owner S4-13, docs): the deleted session's free workout is credited to session A, so C's Chest Press and Seated Cable Row get no progress

- **Evidence.**
  - The workout of 2026-12-11 has `routineId` null (`events.json`). It is the simulator's stand-in for session C
    after its deletion: `test/sim/simulate.mjs` 1442-1443 says later sessions of a deleted routine "become free
    workouts". So it holds C's six exercises.
  - Chest Press and Seated Cable Row each have two tracks, A's (3 sets) and C's (4 and 2 sets). Slots share a track
    only when they prescribe it the same way (DESIGN line 684). The RDL and the Leg Press share one track across A
    and C.
  - `bestSlot` in `engine/sync/match.mjs` (lines 387-412) orders candidates by distance to the range, then distance
    to the midpoint, then session order (`a.si - b.si`). Both tracks have the range 8-14, so the tie always goes to
    A. The design says the same (`reconciliation-and-sync.md` 2.3.3, step 4, lines 260-268).
  - **v3** (all three sessions done from their routines) progresses both Chest Press tracks and both Row tracks
    (changelog lines 315-320).
  - **v4** progresses A's Chest Press (13 to 14, line 314) and the exercises only C has: Lateral Raise (line 313)
    and Seated Calf Raise (line 311). It has no item for C's Chest Press or C's Row, and the preview lists both as
    "Unchanged" (transcript 859).
  - The skill told the user the workout "mixed exercises from A and C ... but every exercise in it still counts
    toward your progress" (transcript 786). In fact it was C's session: C's two tracks got nothing, and A's got a
    second exposure that week.
  - This is inferred from the code and the changelog. The record holds no `recalc-sync` output.
- **Why a coach cares.**
  - Every week that C is done without its routine (as here, or whenever a lifter starts an empty workout), A's
    tracks progress on C's sets and C's tracks freeze.
  - Two exposures in one week also let a bad C day trigger A's "below the range in consecutive sessions" reduction.
- **Suggested fix.**
  - S4-13: for a workout with no routine id, score each active session by how many of the workout's templates it
    plans (C: 6 of 6, A: 4 of 6). Break FIT_ORDER ties toward that session's tracks, and prefer a session whose
    routine is missing from Hevy. Then use set-count similarity, and only then session order.
  - Add a unit test: a free workout holding C's exercises feeds C's tracks.
  - docs: amend 2.3.3 step 4.
  - recalculate-plan: say "this looks like session C, done without its routine".
- **Resolution.** Open.

### P9-02 (correctness, owner S4-14, rules, docs): the recommended jump could not land in its range by the planner's own relation, and the step back aims for 12 reps at a load the lifter did for 25

- **Evidence.**
  - v2: the Lateral Raise was calibrated at 5 kg with target 25, the top of 12-25. COARSE_STEP then recommended
    "Take the jump", and the jump set 7.5 kg with target 12 (v2 changelog).
  - The engine's single strength relation is Epley (`strengthModel.epleyDivisor` 30, "one relation for starting
    loads and progression"). By it, 7.5 kg × 12 with 2 left needs an e1RM of about 11 kg. That is about 34 reps
    with 2 left at 5 kg, against the 25 the lifter did.
  - 25 reps at about 2 RIR (no RPE was logged) predicts about 6 reps with 2 left at 7.5 kg, half the floor. The
    engine already knew the jump was too large: that is why COARSE_STEP opened (`JUMP_TOO_LARGE`; the widening
    rule `progression.widenRir` computes the reps needed before a jump).
  - The Goblet Squat (12.5 kg × 15 to 15 kg) needs about 16 reps with 2 left at 12.5 kg to land at 8. It shows no
    change in v3 or v4, which fits reps at or just under 8. Its logged reps are not in the record.
  - What followed: the Lateral Raise fell below 12 in both of the next two sessions and went back to 5 kg (v4
    changelog line 313, "below range twice").
  - The step back keeps target 12 at 5 kg, and the skill tells the user "aiming for 12 reps" (transcript 857).
    - By the same relation, any result under 12 at 7.5 kg implies about 22 to 32 reps with 2 left at 5 kg, and the
      lifter did 25 there two weeks before.
    - "Aim for 12" is a set that ends about 10 reps from failure, outside §6's 0 to 3 for hypertrophy. Hevy itself
      shows only "12-25, stop 2 reps before failure" (P9-R03).
  - The design accepts the failure: "TAKE_THE_JUMP (load up, target lo; the below-range rule then protects)"
    (progression design line 403).
  - With 5 kg back at the top, COARSE_STEP reopens and the same jump is recommended again. P1's v5 does exactly that
    (P1-03).
  - Raising the entry's `repsCap` from 25 to the rules' 30, which P1-03 suggests, would not be enough here, because
    the need is about 34.
- **Suggested fix.**
  - S4-14: when the expected reps at the next load fall below the range floor, do not recommend TAKE_THE_JUMP as
    written.
    - Offer, and recommend, the jump with a range re-based at the heavier load, for example 7.5 kg × 6-12, within
      §6's 5 to 30 for small isolation work.
    - Or recommend "Not now".
  - S4-14: after a LOAD_DOWN to a load the track has recent exposures at, set the target from those exposures (here
    the top), not from `lo`.
  - docs: amend progression design 2.12.
- **Resolution.** Open.

### P9-03 (correctness, owner recalculate-plan): "Take the jump" was offered as a later step but applied at once

- **Evidence.**
  - s2t1 (transcript 537): "Take the jump: Recommended: once all sets reach 15 reps, go up to the next dumbbell".
    The user answered "Take the jump for both".
  - s2t2 (transcript 562): "One correction ... you already reached it in week one. So the engine moves you up
    now."
  - COARSE_STEP opens only when every set is at the top (progression design line 300), so TAKE_THE_JUMP always
    applies at once.
  - `preview-apply.md` line 100 gives the option as "go up and restart at the bottom of the range" and does not say
    "now".
  - P1 made the same slip ("go up one dumbbell when you reach the top", P1 transcript 510-517) and never corrected
    it; its preview simply showed the heavier load.
  - Here the error was corrected before the confirmation, but the decision itself was taken on a wrong
    description.
- **Suggested fix.**
  - `preview-apply.md`: say that the jump applies at once: "you are already at the top, so the next session uses
    the next dumbbell and restarts at the bottom of the range".
  - Add a skills test asserting that the question says so.
- **Resolution.** Open.

### P9-04 (requirement, owner driver, script p9-app-edits): Hevy never rewrote a weight or a rep count in this run

- **Evidence.**
  - The scenario: "Hevy rewrites weights and reps after workouts" (this task, and the script's `about`).
  - The script turns `updateRoutineValues` on but leaves `rangedExempt` at its default, true
    (`test/sim/behaviours.mjs` 104). The fake then skips ranged exercises (`test/fake-hevy/state.mjs` 1009;
    `isRanged` 443-445).
  - Every reps set the planner wrote has a `rep_range`: 192 sets, the Deadlift's 2 x 8 as 8-8. The only unranged
    sets are 22 plank sets.
  - So Hevy's automatic update touched only plank durations. Both "Hevy copied the numbers" reports are about
    planks.
  - Whether API-written ranges earn Hevy's exemption is H-APP-9, still pending a live check. PLATFORM-FACTS says
    "don't depend on it", and D-016 makes reconciliation treat weight and reps changes on ranged exercises like
    fixed ones.
  - No persona script sets `rangedExempt` false. Only `test/unit/sim.test.mjs` and
    `test/unit/fake-hevy.test.mjs` do.
  - So the case P9 exists for is not shown by any skill run: Hevy's rewritten weights, reps and cleared ranges,
    told apart from the user's own edits in the same routine.
- **Suggested fix.**
  - Re-run P9 with `rangedExempt: false` for at least one week. In the same week, have the user make a deliberate
    load edit on a ranged exercise.
  - Expect the automatic values to be discarded, the range-cleared question to be asked where Hevy dropped the
    ranges, and the deliberate edit to be kept or asked about.
- **Resolution.** Open.

### P9-05 (optional, owner driver): the user's note line never sat beside a line the planner rewrote

- **Evidence.**
  - C's Leg Press DO and PROGRESS lines are the same from v2 to v4.
  - The record shows the user's line kept through a PUT and a POST. It does not show the line kept while the
    planner rewrites the managed lines of the same note. That is the case §8 names: "may refresh the DO and
    PROGRESS lines, but it must never silently overwrite text the user added".
- **Suggested fix.** Append the line to a note whose DO or PROGRESS changes in the same run, for example B's Deadlift
  before a load-up, or add a second `appendNote` edit.
- **Resolution.** Open.

### P9-06 (optional, owner recalculate-plan): kept edits are put down to "Update Routine" and "your last workout", but they were made in the routine editor

- **Evidence.**
  - `events.json`: the four edits are `appEdit` events of 2026-11-30, applied before A's 17:15 workout. Every
    workout has `structure: keep`.
  - s3t0 says A's changes were "saved both to the routine with 'Update Routine'", and that "Your last B workout
    saved the routine with one set fewer" (transcript 644 and 650).
  - Once Hevy's automatic update moves `updated_at` past the workout, the engine cannot tell an editor edit from
    "Update Routine". The script itself says so for the removal. The skill states a cause it cannot know.
  - P1-10 found the same.
- **Suggested fix.** `reconcile.md`: for the `mirror` class and the `removal` question, use neutral wording. For
  example, "B now has 3 sets of Standing Calf Raise instead of 4 (changed in the app, or saved after a workout)".
- **Resolution.** Open.

### P9-07 (optional, owner S4-14, S4-12): the swapped-in Plank restarts a calibration week, and holds carry no effort cue

- **Evidence.**
  - In v3, A's Plank is "3 x 30 s", with PROGRESS "week 1 = calibration: set 1 easy -> add 5 s; set 1 not
    finished -> drop 5 s" (s3t3 PUT; the start is the 29 s Hevy had copied in).
  - The lifter had held planks in B for two weeks, and B's Plank stood at 4 x 35 s. One hold had two targets in
    one week until v4.
  - P2-09 found the same pattern for an app swap to an exercise the plan already tracks.
  - After the swap, every trunk set is a fixed-time plank: 3 in A and 4 in B, counted as 7 hard abs sets.
    - The plank's DO line has no effort cue, although the build's table showed "2 RIR".
    - Keeping the swap is right, because it is the user's choice. A coach would still tell them once that the trunk
      work is now all static holds, and how hard to make them.
- **Suggested fix.**
  - S4-14: seed a swapped-in slot from the plan's existing track of the same template.
  - S4-12: give hold DO lines an effort cue, for example "end each hold a few seconds before your form breaks".
- **Resolution.** Open.

### P9-08 (optional, owner recalculate-plan): smaller gaps in what the user is told

- **Evidence.**
  - The removal question (transcript 650-652) does not say that "Keep them out" leaves calves at 6 sets a week,
    the user's minimum (v3 volume table).
  - The re-create preview (transcript 854-863) does not say that the user's seat note goes into the new routine,
    although it does (s4t2 POST).
  - The s3t2 preview presents the swapped Plank's "New note" with a PROGRESS line ("the first week finds your hold
    time. If set 1 feels easy, add 5 s ...") that is not the text written (s3t3 PUT: "week 1 = calibration: set 1
    easy -> add 5 s; set 1 not finished -> drop 5 s.").
  - The s4t2 summary miscounts the changes (transcript 884):
    - It says "11 targets went up ... Nine other exercises keep their weight and aim for one more rep".
    - The preview it summarises lists 10 increases (8 rep targets, the plank time and the Deadlift load) and one
      decrease.
- **Suggested fix.**
  - `reconcile.md` and `preview-apply.md`: name the volume consequence of a removal answer.
  - Mention user note text carried into a re-created routine.
  - Quote new note text exactly.
  - Take counts from the preview's items.
- **Resolution.** Open.

### P9-09 (optional, owner driver): two artefacts of the run

- **Evidence.**
  - **Clock.** s5t0 told the user "your computer's date says 2 December, but your last workout in Hevy is dated
    11 December" (transcript 919). Claude's own date is the real one, while the fake's clock stood at 2026-12-14.
    P2-18 is the same.
  - **Interview.** The script's turn-5 reply holds "Anything else: ..." before the skill asks it (transcript
    165-175). So the record cannot show §7's closing open question. P2-19 is the same.
- **Suggested fix.**
  - Give Claude the fake clock's date, or have the skill take "today" from the engine.
  - Answer "anything else" in its own turn.
- **Resolution.** Open.

### Findings from P1 that recur here

P9's v1 and v2 equal P1's (a diff with the dates removed shows no difference), and the same engine wrote v3 and v4.
So these P1 findings hold for P9 too. The evidence below is from this record; the reasoning and fixes are in
`../p1-beginner/review.md`.

- **P9-R01 (requirement, = P1-01, owner S4-12, docs, driver): "SWAP: none fits your setup" in a full commercial gym.**
  - 10 of the 14 exercises in v1 name no swap, and 9 of 13 from v3 on.
  - This includes the user's swapped-in Plank (s3t3 PUT) and 5 of the 6 notes of the re-created C (s4t2 POST).
  - The STOP line's "stop and swap" sits on notes with no swap: C's RDL in every version, and A's RDL in v1 and v2.
- **P9-R02 (correctness, = P1-02, owner S4-12, S4-14): "ask for a harder variation" where the next step is more weight.**
  - Face Pull, Shoulder Press (Dumbbell) and Lateral Raise say it in v2 to v4, and in the re-created C.
  - The engine's own next step for the Lateral Raise was a heavier dumbbell.
- **P9-R03 (correctness, = P1-05, owner S4-12, S4-15, recalculate-plan): rep targets are announced but never reach
  Hevy.**
  - The s3t2 preview lists eleven "aim for N (was M)" lines.
  - The s3t3 PUT for C differs from s2t3 only in the version label and the user's line, and every ranged set is
    written with `reps` null.
  - v4's eight rep-target increases are likewise invisible in Hevy. Only the Plank time and the Deadlift load
    change there.
- **P9-R04 (correctness, = P1-06, owner S4-15, S4-14): the readable plan file uses engine ids, and records answers
  the user never gave.**
  - plan.md v3's changelog (lines 311-312) reads "slot A3, templateId DCF3B31B, entryId crunch -> slot A6,
    templateId C6C9B8A0 ..." and "0 A0, 1 A1, ... (app reorder), on your answer".
  - No question was asked about the swap or the reorder. Only the removal (line 313) was asked.
  - "calibrated - Plank: empty load, 3 sets -> empty load, 3 sets" hides the change from 29 s to 30 s.
  - Every version tells the user to run CLI commands to roll back.
- **P9-R05 (optional, = P1-07, P1-08 and P1-11, owner S4-12, S4-10, S4-09): readability, set distribution and the time
  estimate.**
  - "Rest 0 s." appears on the superset leaders' DO lines.
  - The warm-up says "before the first lift of each half".
  - Accessories get 4 sets, while every lower-body compound gets 2, and there is no leg curl.
  - The time estimate ignores the widened rep tops: A's Face Pull now runs to 4 x 25.

## Not verified

- **Bodies not in the record.** The workout bodies and the GET response bodies are missing. So:
  - the discard of the automatic updates is inferred from the PUT bodies and the skill's report
  - P9-01 is inferred from the code and the changelog
  - P9-02's predicted reps come from the rules' relation, not from logged reps
- **The source.** The run's source was a worktree of b7cd2ca with uncommitted changes (`run.json`), so the exact
  engine version is not pinned.
- **Easy weeks.** No easy week was triggered, so this record does not exercise §9's "temporary state that the next
  run reverses".

## Verdict

**Does not pass the critical-coach review.** These findings are open:

- requirement: P9-04 and P9-R01
- correctness: P9-01, P9-02, P9-03, P9-R02, P9-R03 and P9-R04

There is no safety finding.

On what P9 exists to test, the run mostly succeeds:

- Each in-app edit was classified as the scenario says:
  - Hevy's automatic updates were recognised and the plan's values written back.
  - The reorder and the swap were kept without a question, and the plan was re-validated.
  - The ambiguous set removal was asked about, and the answer was honoured.
- The user's note line survived both an update and the re-creation of the deleted routine.
- The re-creation was offered with a clear "permanent" warning and sent only after "Apply changes".
- The nothing-new re-run sent only GETs.

The gaps are these:

- Hevy's rewriting of weights and reps never happened in the run, so the hardest classification case is unshown
  (P9-04).
- The deleted session's free workout was credited to the wrong session (P9-01).
- The plan the lifter reads still has the P1 problems:
  - notes with no swap
  - "harder variation" lines
  - rep targets that never reach the app
  - a changelog in engine ids
  - a dumbbell jump the planner's own numbers say will fail, followed by a step back with a target far below what
    the lifter has already done (P9-02, P9-03)

## Resolutions

Re-checked 2026-12-02 by an independent Stage 6 re-checker that wrote none of the engine, skills, driver, record or
review above. Checked against the refreshed record (run started 2026-12-02T16:37Z: 6 sessions, plan v1 to v5, 124
requests) and the files as they stand; the engine files the run used were last changed before it started. This run's
plan is not the one reviewed above. It is almost all machines (single-leg press, back extensions, chest press, seated
row, reverse crunch and others), so the evidence below cites the new record.

Commands: `jq`, `grep` and `git diff` over the record and the changed files; one `node -e` read of
`data/exercises/trunk-calves-neck.json` (the muscles of crunch, plank and reverse crunch);
`node --test test/unit/reconcile-match.test.mjs` (23 tests, 23 pass); `node --test test/unit/progress-coarse.test.mjs`
(19 tests, 19 pass). No engine command, no Hevy request. P9-05 to P9-09 and P9-R05 were not in this re-check's list
and stand as written.

- **P9-01: partly resolved; the design text is open.**
  - Engine fixed: `bestSlot` now breaks equal fits toward the session that plans the most of a free workout's
    templates, then by the smallest set-count gap, and only then by session order (`engine/sync/match.mjs` line 419).
    Six new tests in `test/unit/reconcile-match.test.mjs`, one through `reconcile` with C's routine deleted, pass.
  - The suggested "prefer the session whose routine is missing" key was not added, so every key comes from the
    workout and the version alone. Resemblance settles the reviewed case.
  - The record cannot show the fix. In this plan A and C prescribe their four shared exercises alike, so each is one
    track (the changelogs name them without a session, which `trackLabel` adds only for twin tracks). The free workout
    of 2026-12-11 fed C's own exercises: the Lateral Raise's coarse step at 30 reps (transcript 966) and Standing Calf
    Raise 14 to 15 (v4). The skill counted it as session C (transcript 917).
  - Open: `docs/design/reconciliation-and-sync.md` 2.3.3 step 4 (lines 265-267) still orders by "`|m - midpoint|`,
    then session order". The file is unchanged in git.
- **P9-02: resolved in the engine; the design text is open.**
  - The jump now carries a range reachable at the heavier load (`engine/progress/decide.mjs` 1155-1177).
    - Seated Shoulder Press: 15 to 20 kg, range 8-15 re-based to 5-15, target 5 (v2 line 325). The next week's
      weakest set was 6 ("aim for 7 (was 5)", one more than the weakest; transcript 852, 865).
    - Lateral Raise: 5 to 7.5 kg, range 12-30 re-based to 9-23, target 9 (v4 line 325). By the rules' relation, 5 kg
      x 30 with 2 in reserve gives about 9 at 7.5 kg. The week-4 weakest set was 10 (transcript 1159).
    - No load came back down.
  - After a failed jump, the step back now targets the block's best reps at the lower load, and the jump is blocked
    (`JUMP_FAILED`). `test/unit/progress-coarse.test.mjs` covers this; the run did not exercise it.
  - Open: `docs/design/progression-and-versions.md` still says "LOAD_DOWN A -> to, target lo" (line 284) and
    "`TAKE_THE_JUMP` (load up, target `lo`; the below-range rule then protects)" (line 403).
- **P9-03: resolved.**
  - Both jump questions say the jump comes from the next session (transcript 652 "from your next session, use the
    next weight up"; 968 and 972 "from your next session C").
  - `preview-apply.md` 121-123 says it applies at once and is never to be described as a later step.
  - No skills test was added (the skills suite checks structure, not wording), so this record is the evidence.
  - The restart reps were still misstated: see P9R-03.
- **P9-04: resolved.**
  - Script session 5 sets `rangedExempt: false`. After the week's workouts, the user raises A's Chest Press (Machine)
    to 40 kg on all three sets (`events.json`, last entry, 2026-12-21T09:00Z).
  - The run did what the finding asked for:
    - It recognised Hevy's copies (transcript 1063).
    - It asked the range question once and restored the ranges (1074-1076).
    - It asked about the load change and kept it (1070, 1118).
    - The s5t3 PUTs write all 51 sets with the plan's values and ranges, with 0 unranged sets.
  - The user's load change was then lost: new problem R-01.
- **P9-R01: resolved.**
  - In v1 to v5, only 1 of the 18 SWAP lines names no swap: Reverse Crunch, "none as gentle here; if pain says stop,
    skip it today.". Every write is the same.
  - All six notes of the re-created C name a swap (s4t3 POST).
  - Every STOP line sits on an exercise with a swap: A's Single Leg Press, then Back Extension after the reorder; B's
    Leg Press; C's Single Leg Press.
  - D-038's wording matches the code. The catalog mode is `database` (`run.json`).
- **P9-R02: resolved.**
  - "ask for a harder variation" appears only on body-weight exercises: Back Extension (Hyperextension), Reverse
    Crunch and Crunch.
  - Coarse steps read "add 2.5 kg per dumbbell, restart at 9; a big step, so recalculate-plan asks first." (Lateral
    Raise, s3t3) and "add 5 kg, restart at 10; ..." (Rear Delt Reverse Fly).
- **P9-R03: resolved.**
  - Every recalculation write puts the aim on the DO line, for example "3 x 8-14 (aim for 13)": 16 of 18 notes at
    s3t3 (the other two aim at their range's floor) and 18 of 18 at s5t3.
  - plan.md has a "Target reps" column, and the skill says where to see the aim (transcript 867, 1015, 1144).
- **P9-R04: resolved, with one residue.**
  - The v2 to v5 changelogs name exercises in plain words and give a reason.
  - grep finds no template, entry or slot ids and no CLI command in any version. Rollback goes through
    recalculate-plan.
  - The reorder reads "your change in the app, kept" (v3 line 314). "You chose" appears only where a question was
    answered.
  - Residue: "Plank: your choice applied" (v3 line 313) does not say that Reverse Crunch is back. See new problem
    R-03.
- **P9R-01: resolved.**
  - Transcript 367-371 names the one exercise without a swap and gives the reason: no option passed every check, and
    it says what a swap must meet. It adds "This says nothing about your gym."
  - `swap.none` (`data/notes/en.json` line 70) no longer claims missing equipment.
  - The count matches v1 (18 SWAP lines, 1 with none).
- **P9R-02: resolved.**
  - The no-swap note says what to do ("skip it today") and names no command.
  - The hand-over's pain rule covers a missing swap (transcript 371, 570).
  - Nit, left as is: coarse-step PROGRESS lines name "recalculate-plan" ("a big step, so recalculate-plan asks
    first"). This is outside any pain instruction, and it is the name the hand-over gives the update.
- **P9R-03: partly resolved; open.**
  - Fixed:
    - the timing (P9-03)
    - "Not now" and "No thanks" each get one plain sentence (transcript 653-654, 973-974)
    - "the engine" and "finer-stepped" no longer appear in sessions 2 to 6
  - Not exercised: a load drop after an accepted jump (wording in `preview-apply.md` line 286).
  - Open: both jump questions gave the wrong restart, and the skill corrected it only after the user answered.
    - s2t1: "start again at 8 reps" (652), then "One correction ... moved the bottom of the range to 5, not 8" (686).
    - s4t1: "your reps start again at 12, the bottom of the 12–30 range" (968, 972), then "One correction first ...
      12–30 to 9–23, so you start at 9" (990).
    - The Lateral Raise's own Hevy note, written at s3t3, already said "restart at 9".
  - Cause: the preview leaves out the option's `effect` (load, target, repRange, expectedReps; `decide.mjs`
    1172-1176). `optionView` (`engine/commands/recalc-preview.mjs` 1511-1520) passes only id, label, validatorOk,
    blockedBy, profile and decisions. `preview-apply.md` (line 105 and lines 121-122) says the reps restart "at the
    bottom of the range".
- **P9R-04: resolved.**
  - Widened ranges carry a reason (transcript 701).
  - Changed values show the old one ("range 8-12 → 8-14", "15 kg → 20 kg", "aim 10 → 11").
  - Every preview names its unchanged exercises (683, 691, 855, 863, 1005, 1149, 1156, 1161). They carry no reason,
    since `changes` gives none for an exercise that holds. No below-range hold happened this run.
- **P9R-05: open.**
  - s3t3 says "Rep aims up on 15 exercises" (891), but the approved preview shows 14 aim rows (A 5, B 4, C 5;
    842-862).
  - s4t3 says "the rep aims go up on 14 exercises" (1040), but the preview shows 15 (A 6, B 4, C 5, besides the Lateral
    Raise jump; 993-1013).
  - s5t3 named its seven changes and was right (1187).
  - `preview-apply.md` section 8 now says a count is the number of `changes` rows and is never recounted, but the run
    still miscounted.
  - With shared tracks the distinct count differs again (v3's changelog has 10 rep-target items, v4's 11), so
    "exercises" is ambiguous.
  - Fix: name the changes, or print counts the engine computes.

### New problems in the refreshed record

- **R-01 (correctness, owners S4-13 and docs): when the user re-weights an exercise Hevy has already rewritten,
  Hevy's cleared ranges count as the user's edit, and a time check caused by Hevy's reps discards the user's weight.**
  - In week 4 Hevy copied the workouts into the routines and dropped the ranges. Afterwards the user set A's Chest
    Press (Machine) to 40 kg (`events.json`).
  - R1 treats a cleared range as automatic only when the set's whole value item is `auto` (`engine/sync/classify.mjs`
    192; R1 row, `reconciliation-and-sync.md` line 350).
    - Here the reps matched the workout (`autoFields`) but the weight did not, so the value item was ambiguous.
    - The cleared range therefore fell to R2, `edit`.
  - What the user was told:
    - "You changed the rep ranges on Chest Press (Machine) ... That counts as your choice" (transcript 1064), though
      they changed only the weight.
    - A separate Values question about "3 sets of one exercise" (1070).
  - What followed:
    - "Restore ranges" skipped that exercise.
    - "Keep Hevy's numbers" took Hevy's fixed reps along with the weight.
    - The plan check read "With your change (40 kg, 13-15 reps) ... 42.1 min" against the 42-minute line (1122). The
      time model counts reps, not weight (`engine/plan/time.mjs`), so only Hevy's copied reps pushed it over.
    - The recommended "Put plan's back" restored 35 kg at 8-14 (v5 line 313 "weight 40 kg -> 35 kg, rep range 13 ->
      8-14"; s5t3 PUT).
  - So the deliberate edit P9 exists to keep was discarded for a reason it did not cause.
  - Fix:
    - S4-13: in R1, count a cleared range as automatic when the set's reps are automatic, whatever another field
      does, so the range follows `rangeClearedByAuto` and "Keep Hevy's numbers" adopts only the weight.
    - docs: amend the R1 row.
    - Add a unit test: ranges cleared by an automatic copy, then a weight edit. The expected result is that the
      candidate holds 40 kg at 8-14 and no time question is asked.
- **R-02 (correctness, owner S4-16): weekly-volume plan checks blame every app swap, so a deliberate ab swap was
  questioned against a hamstrings shortfall and reverted.**
  - In week 2 the user swapped A's Reverse Crunch for Plank (to be kept, DESIGN 13.3). They also removed a set of B's
    Weighted Back Extension, which left hamstrings at 5 of the 6 weekly sets.
  - The check asked about both edits (transcript 807-821). The skill itself said "the preview doesn't show how much
    this swap adds to the shortfall" (809).
  - Plank and Reverse Crunch credit abs only (`data/exercises/trunk-calves-neck.json`).
  - `weekCauses` skips a swap whose exercises do not credit the muscle only when it is given the volume context.
    Without that context every swap counts as a cause (`engine/sync/reconcile.mjs` 3252).
  - Its only caller, `engine/commands/recalc-preview.mjs` line 172, passes no `volume`.
  - The recommended "Put plan's back" removed Plank: the s3t3 PUT puts Reverse Crunch (7952B5CD) back in A's 4th
    place (v3 line 313).
  - Fix:
    - Pass 4.9's volume context from recalc-preview to `validatorQuestions`.
    - Add a command-level test: a removed set that leaves a muscle under its floor, plus an unrelated swap in the same
      run. Only the removal should be asked about.
- **R-03 (optional, owners S4-14 and S4-15): after the swap was put back, the plan file and the preview's order
  record still speak of Plank.**
  - v3's changelog reads "Plank: your choice applied. Why: ... you chose to put the plan's back." (line 313). It does
    not say that Reverse Crunch is back in A.
  - The skill said the record that keeps A's new order "still lists the 4th exercise under Plank". It said the saved
    history would show the same, and asked the user to check A in Hevy (transcript 869, 894).
  - The write itself was right (s3t3 PUT). The record holds neither the preview JSON nor the history file, so this is
    inferred from the skill's words.
  - Fix:
    - S4-14: after a put-back, record the order with the restored exercise.
    - S4-15: give `OPTION_APPLIED` its effect in words, for example "Reverse Crunch back in place of Plank".

**Re-check verdict.**

- Open:
  - P9-01 and P9-02 (the design text only)
  - P9R-03 and P9R-05
  - new problems R-01 and R-02 (correctness) and R-03 (optional)
- Resolved: P9-03, P9-04, P9-R01, P9-R02, P9-R03, P9-R04, P9R-01, P9R-02 and P9R-04.
- No safety problem was found.

## Resolutions (close round, static)

Re-checked 2026-12-02 by an independent close-round re-checker that wrote none of the fixes. The record above predates
this round, so each finding is judged against the files as they stand, not by a new skill run. No skill was driven,
no Hevy request was sent, and `.secrets/` was not opened.

Commands and results:

- `node --test test/unit/reconcile-match.test.mjs test/unit/progress-coarse.test.mjs test/unit/cli-proposals.test.mjs
  test/unit/reconcile-classify.test.mjs test/unit/reconcile-rebase.test.mjs`: 243 tests, 243 pass.
- `node --test test/unit/reconcile-*.test.mjs`: 482 tests, 482 pass.
- `node --test test/e2e/recalc-volume-blame.test.mjs` (new, local fake): 1 test, 1 pass.
- `node --test test/personas/p9-app-edits.test.mjs` (CLI harness, local fake): 3 tests, 3 pass.
- `npm run test:skills`: 146 pass, 1 fail (the `.claude/settings.json` test, expected until finishing, D-050), 12
  skipped.
- A scratch probe on fixture F (`reconcile`, `rebase`, `validatorQuestions`; deleted afterwards). It is the evidence for
  new problems C-01 and C-02.

Findings:

- **P9-01: resolved, with one residue (C-03).**
  - `docs/design/reconciliation-and-sync.md` 2.3.3 step 4 (lines 265-276) now gives `match.mjs`'s order. The keys are:
    1. `d`
    2. `|m - midpoint|`
    3. for a workout no session matched by routine, the session that plans the most of the workout's templates
    4. the smallest set-count gap
    5. session order, then position
  - The step says every key comes from the workout and the version alone. This matches `engine/sync/match.mjs`
    line 419 and the comment on lines 107-112.
  - Residue: the constants table row `FIT_ORDER` (line 861) still reads "distance of the median working reps to the
    range, then to the midpoint, then session order, then position", so the same file contradicts itself (C-03).
- **P9-02: resolved.**
  - `docs/design/progression-and-versions.md` covers both behaviours:
    - 2.7 sets the drop's target with `afterFailedStep(A, to)` (line 284), and "Target after a failed step"
      (line 318) gives the block's best reps per set within `[lo, top]`.
    - 2.11 records the `RANGE_NOT_HELD` mark.
    - The 2.12 `COARSE_STEP` row (line 425) gives the re-based range at the heavier load, `expectedReps` and
      `JUMP_FAILED`.
  - `docs/DESIGN.md` change 136 records the change.
  - The text matches `engine/progress/decide.mjs` (`reachableAtJump`, `expectedReps`, `targetAfterFailedStep`,
    options at lines 1172-1177).
- **P9R-03: resolved in the engine and the skill text. Not exercised by a skill run.**
  - `optionView` (`engine/commands/recalc-preview.mjs` lines 1608-1632) now passes the option's `load` (in the
    exercise's unit), `repRange`, `target`, `expectedReps` and `sets`.
  - `test/unit/cli-proposals.test.mjs` checks the values a jump would carry: `TAKE_THE_JUMP` `{load: '7.5 kg',
    repRange: [9, 23], target: 9, expectedReps: 7}`. `progress-coarse.test.mjs` checks that `decide` puts these
    values in the effect.
  - `docs/DESIGN.md` 5.3 and `docs/skills/engine.md` document the fields.
  - `preview-apply.md` now says to describe the jump "only from the option's own numbers ... before the user chooses
    ... never the current range's bottom" (lines 89-93, 115, 134-137). No skill text still says "start again at" the
    current floor.
- **P9R-05: resolved in the skill text. Not exercised by a skill run.**
  - `preview-apply.md` section 8 (lines 411-415) now asks the summary to name the changed exercises, not count them:
    "Never give a number of exercises or changes".
  - An exercise the plan has in two sessions is named once with both sessions ("Chest Press, A and C"). This also
    settles the shared-track question.
  - SKILL.md step 9 points to that section, and no text still says "the rest counted".
- **R-01: resolved.**
  - `engine/sync/classify.mjs` `automaticRepsSource` (line 309) treats a cleared range as automatic when the set's
    value item is `auto`, or when `reps` is among its `autoFields` while another field is residual.
  - The R1 row of `reconciliation-and-sync.md` (line 357) says the same.
  - `test/unit/reconcile-classify.test.mjs` covers the three policies and the case where the reps are residual
    (an R2 edit).
  - `test/unit/reconcile-rebase.test.mjs` ("Stage 6 P9 R-01") covers the run itself: "Restore ranges" and "Keep
    Hevy's numbers" give 85 kg at the plan's own range and target, with one `values` record and no range edit. With
    the range and target unchanged, the time estimate cannot change, because `engine/plan/time.mjs` times ranges, not
    load.
  - A time question can still blame a weight-only edit when another edit in the same session triggers it (new
    problem C-01).
- **R-02: resolved.**
  - `recalc-preview.mjs` line 172 now passes `volume: volumeContext(I)` to `validatorQuestions`. With that context,
    `weekCauses` (`engine/sync/reconcile.mjs` 3351-3361) blames a muscle's finding only on edits whose exercises
    credit that muscle.
  - The new command-level test `test/e2e/recalc-volume-blame.test.mjs` passes. In one run a removed set takes a
    muscle below its floor and an unrelated swap happens; only the removal is asked about.
  - Residue (optional): the 4.13 table row in `docs/DESIGN.md` (line 766) still gives the signature as `x: {price?}`.
    It omits `volume` (and `profileChanges`).

### New problems (close round)

- **C-01 (correctness, owner S4-13): a session's time finding blames every adopted edit in that session, including
  a weight-only change the time model never reads.**
  - `kindCauses` (`engine/sync/reconcile.mjs` line 3340) accepts any track edit for a finding scoped to a whole
    session, and `values` is a track edit. `editCauses` then blames every adopted edit of that session's slots.
  - `CAP_TOO_SHORT` is scoped to the session, and `time.mjs` never reads load.
  - Probe on fixture F: in session A the user adds a set to Bench and raises Row to 72.5 kg (or 75 kg), and "Keep
    Hevy's numbers" is answered. With A past its cap there is one question, slots `["A0","A1"]`, with "Put plan's
    back" recommended. That answer reverts the Row weight together with the set.
  - This is R-01's harm by another route: a deliberate weight is reverted for a reason it cannot cause. The design
    2.5 step 2 says the questions come from "failures caused by adopted edits".
  - Fix: for time findings (and any finding whose check reads no load), exclude `values` edits that change only
    `weightKg` (or assistance). Add a unit test in `reconcile-questions.test.mjs`: a set added and a weight raised in
    one session past its cap; only the set is asked about.
- **C-02 (correctness, owner S4-13): a question about two or more edited exercises calls them "your superset from
  the app" when there is no superset.**
  - `validatorQuestion` (`reconcile.mjs` line 3439) picks that subject whenever `slots.length >= 2`.
  - The C-01 probe's question reads "In session A, your superset from the app does not pass the plan's checks: the
    session would take about 46 minutes", although no exercise was grouped.
  - The skill relays the engine's text, so the user is told about an edit they never made.
  - Fix: say "superset" only when the slots share a `supersetGroup` (or the sources include a `superset` edit).
    Otherwise name the exercises, or say "your changes to N exercises in the app".
- **C-03 (correctness, owner docs): the `FIT_ORDER` row in `reconciliation-and-sync.md` (line 861) still gives the
  old tie-break order.**
  - Fix: amend it to step 4's keys: distance to the range, distance to the midpoint, then for a workout no session
    matched by routine the session that plans the most of its templates, then the set-count gap, then session order,
    then position.

**Close-round verdict.**

- Resolved: P9-01 (but see C-03), P9-02, P9R-03, P9R-05, R-01 and R-02.
- P9R-03 and P9R-05 are resolved in text and engine output only; no skill run has exercised them.
- Open: new problems C-01, C-02 and C-03.
- No safety problem found.

## Final review (2026-12-03)

Reviewer: the Stage 6 final critical-coach agent. I built none of the engine, skills, driver, script or record, and I
wrote none of the sections above. Written 2026-12-03.

**Scope.** I read the whole refreshed record:

- `run.json`: run 2 of 2, started 2026-12-03T04:58:41Z, a worktree of dfba2ad with uncommitted changes, database
  catalog, outcome pass, 6 sessions
- `script.json`, `transcript.md`, the five plan versions (`plans/full-body-3x-v1.md` to `-v5.md`) and the eight
  preview files
- `requests.json` (121 requests, every POST and PUT body), `events.json`, `permissions.jsonl`,
  `permission-trail.json` and `turns.json`

I judged every plan version and every recalculation against BRIEF §6 (with the full-body rule), §7 starting weights,
§8 notes, §9 recalculation (Reconcile in particular) and §10, and against the persona's hard constraints: 3 days,
a 45-minute cap, a commercial gym with 1.25 kg plates and 2.5 kg dumbbell steps, no pain and a clear health screen. I
also judged the scenario P9 exists for, and DECISIONS D-052 to D-066. D-065 (build-back after a pain hold) is not
exercised here, since there was no pain.

**Other files read.**

- Docs: BRIEF §1, §6 to §12; DESIGN 13.5 (records); DECISIONS D-030, D-034, D-057, D-059 and D-066;
  `docs/design/reconciliation-and-sync.md` 2.3.9 and the `validator`, `removal` and `value` rows
- Skills: `.claude/skills/recalculate-plan/reference/reconcile.md` sections 1 to 3; `preview-apply.md` line 85
- Engine: `engine/progress/decide.mjs` (`decide`, `decideDouble`, `expectedReps`, `reachableAtJump`),
  `engine/progress/recalculate.mjs` (`applyNeedsTargets`), `engine/store/apply.mjs` (`recheck`),
  `engine/store/markdown.mjs` (`REASON_WORDS`, `codeWords`)
- Tests and data: `test/unit/reconcile-rebase.test.mjs` (the R-01 test), `test/sim/simulate.mjs` (swap and hold
  defaults), `data/rules.json` (`time.margin`, `strengthModel.epleyDivisor`), the database entries of the 15
  templates this plan uses, `.gitignore`, `test/personas/driver/run.mjs` and `harness.mjs`

**Commands and results.**

- `jq`, `diff` and `grep` over the record: write bodies per turn, plan-version diffs, note lengths and STOP lines,
  ranges in every write, the sentinel search, and requests per turn. `git ls-files` and `git check-ignore` on the
  record.
- `node --test test/personas/p9-app-edits.test.mjs` (CLI harness, local fake): 3 tests, 3 pass.
- `node --test test/unit/reconcile-questions.test.mjs test/unit/reconcile-rebase.test.mjs
  test/unit/reconcile-classify.test.mjs test/unit/reconcile-match.test.mjs test/unit/progress-coarse.test.mjs`:
  320 tests, 320 pass.
- `node --test test/e2e/recalc-volume-blame.test.mjs` (local fake): 1 test, 1 pass.
- No engine command and no Hevy request. `.secrets/` was not opened.

**The runner's two script changes.** Both follow fixes that reviewers asked for, and no answer's substance changed:

- Session 3 turn 2 now reads "Put plan's back." instead of "... for both": R-02's fix asks about the removed set only.
- Session 5's validator turn is gone: since R-01 and C-01, a weight-only edit no longer raises a time check.

### What holds

**The persona's purpose: telling the user's edits from Hevy's.**

- **Hevy's automatic updates were discarded.**
  - In weeks 1 to 3 Hevy left every ranged set alone. The only sets it copied were the holds of the swapped-in Plank
    (weeks 2 and 3), and the writes put the plan's holds back.
  - In week 4 (`rangedExempt` false) Hevy rewrote every ranged set and cleared the ranges in all three routines.
    s5t0 recognised the copies (transcript 1049) and asked the range question once (1055).
  - The s5t2 PUTs write every reps set with its range and `reps` null. The only unranged sets are the planks.
- **Deliberate edits were kept without a question.**
  - A's reorder: Back Extension (Hyperextension) stays first in every later write.
  - A's swap of Reverse Crunch for Plank (C6C9B8A0) is kept in its superset with Chest Press (superset 0, rest 60 s).
  - The user's line "Seat at notch 5, feet high." on C's Back Extension is kept in the s3t3 PUT, the s4t3 POST and
    the s5t2 PUT. In the same writes that note's DO line changed (aim 11 to 12 to 13). That is §8's case: the planner
    refreshes its own lines and never touches the user's. P9-05 asked for exactly this.
  - In week 4 the user raised A's Chest Press to 40 kg after the workouts. It was kept, and no time question followed,
    so R-01 and C-01 are fixed in the run. Its rep target is new finding FR-02.
- **The ambiguous edits were asked about.**
  - The removed set (s3t0, question 1). Then one plan check about the removed set alone: hamstrings 5 of 6 (transcript
    788). R-02 is fixed in the run.
  - The answer "Put plan's back" gave v3's "sets 1 -> 2".
  - The Values question about A (s5t0, question 1) and the range question (question 2).
- **The deleted routine was offered back.**
  - s4t0 offered "Recreate it" with the warning that it is permanent (transcript 893-894).
  - The POST came only at s4t3, after "Apply changes", into folder 1000001. It carried v4's prescription and the user's
    line. Session 5 matched the new routine.
- **The free C workout counted as C** (transcript 887). v4 progresses C's own Chest Press and Seated Row (13 to 14),
  and the lateral raise's jump comes from that workout's 30-rep sets. P9-01 is fixed in the run.
- **The nothing-new re-run sent only GETs.** s6 sent 12 GETs and no write. "The most recent workout in Hevy is from
  18 December": the dates agree (D-064), so P9-09's clock artefact is gone.
- **Writes only after confirmation.**
  - There were 16 writes:
    - s1t10: 4 POSTs
    - s2t3, s3t3 and s5t2: 3 PUTs each
    - s4t3: 2 PUTs and 1 POST
  - `permissions.jsonl` shows five `apply --confirm` approvals, each in its scripted confirmation turn, and one dry run
    at s1t9.
  - `run.json`'s three checks pass, and keyLeaks is 0. Every request records the key only as "present".

**Every plan version passed the plan validator.**

- The evidence is indirect: the record holds no plan-evaluate output and no preview JSON.
- Each of the five applies was a first apply. `applyRun` runs `validatePlan` against the current inputs before any
  write and refuses with `VALIDATION_FAILED` when it fails (`engine/store/apply.mjs` 258-260 and 353-371).
- All five applies wrote and committed: `plan.json` was added or changed, `history/v0001` to `v0004` were added, and
  every read-back was verified.
- The skill also reported a pass at s1t7 ("passes validation"), s3t2 ("passes all its checks") and s5t1 ("the plan
  checks passed").

**Hard constraints and §6.**

- **Time.** 3 sessions a week, each estimated at 39 to 42 minutes in every version. The cap is 45 minutes with a
  3-minute margin. The logged sessions took 33 to 37 minutes (`events.json`).
- **Full-body rule.** It holds in every version, before and after the edits:
  - knee-dominant: Single Leg Press in A and C, Leg Press in B
  - hip-dominant: Back Extension in A and C, the weighted one in B
  - push: Chest Press in A and C, Shoulder Press in B
  - pull: Seated Row in A and C, Lat Pulldown in B
  - rotation: trunk in A and B, calves in B and C, shoulders in B and C, rear delts in A. Every pair of sessions covers
    each group.
- **Volume.** I recomputed v1 from the database's muscles (a direct set counts 1, a secondary set 0.5). It matches
  plan.md exactly: chest 5, front delts 5.5, side delts 3.5, rear delts 4.5, lats 7, upper back 7, biceps 3.5,
  triceps 4, abs 6, erectors 6, glutes 9, adductors 3, quads 6, hamstrings 6, calves 5.
  - v2 to v5 are the same: Plank credits abs as Reverse Crunch did, and the removed set went back.
  - The six shortfalls are the user's choice to keep the cap.
  - Balance: push 8 against pull 9, and knee 6 against hip 6.
- **Effort, rest and reps.**
  - Every reps set is 2 RIR.
  - Rests are 2 minutes on compounds and 60 to 80 s on isolation work.
  - Supersets are used only to fit the cap.
  - Rep ranges stay inside §6: 5 to 15, and up to 30 only on small isolation work.
- **§7.** With no history and no known lifts, every load started at "find your working weight", and week 1 calibrated
  them all.
- **§9 progression.**
  - Double progression, one rep at a time. Coarse steps widen the range first.
  - Both jumps were offered with the option's own load, range, start and expected reps before the user answered: "20
    kg ... 5-15, restarting at 5" (s2t1) and "7.5 kg ... 9-23, starting at 9" (s4t1). So P9R-03 is shown in a run.
  - Both landed: the weakest set was 6 at 20 kg and 10 at 7.5 kg.
  - The summaries name the changed exercises and give no counts, so P9R-05 is shown in a run.
- **§8 notes.**
  - The longest exercise note is 393 characters (at the build), and the routine notes are 270.
  - Each routine has one STOP line. In A it moved to the new first exercise (D-034).
  - From v3 on, every SWAP line names a swap.
  - No plan version holds an id or a command.
  - "Fennimore" and "Larkspur" appear only in the user's own message.
- **§10.**
  - The general-guidance line comes first in every session.
  - The red flags are in the hand-over.
  - No pain or health path was taken.

### Version by version

| Version | What changed | Coach's view |
| --- | --- | --- |
| v1, build (2026-11-23) | Three machine-led full-body sessions of six exercises, every load "find your working weight", six shortfalls accepted to keep 45 minutes | A sound, safe beginner template inside the cap. Validator passed. |
| v2 (2026-11-30) | Loads calibrated, coarse-step ranges widened, Shoulder Press 15 to 20 kg at 5-15 aiming for 5 (the user took the jump over the recommended swap) | Correct, and the jump's range was reachable. Validator passed. |
| v3 (2026-12-07) | The reorder, the Plank swap and the note line kept; the removed set asked about, then put back after the plan check; rep targets up | The edit handling is right. Plank restarts low (FR-04), and the warm-up line now points at a bodyweight lift (FR-07). Validator passed. |
| v4 (2026-12-14) | C re-created; the free C workout feeds C; Lateral Raise 5 to 7.5 kg at 9-23 aiming for 9; rep targets up | Correct. The changelog does not mention the re-creation (FR-03). Validator passed. |
| v5 (2026-12-21) | Hevy's copies discarded and ranges restored; the user's 40 kg on A's Chest Press kept; rep targets up | The reconcile is right, but A's Chest Press aims for 13 at the new load (FR-02). Validator passed. |
| Run 6 (2026-12-21) | Nothing new | Correct: 12 GETs, nothing written. |

### Earlier findings: status

| Finding | Status in this record and in the files |
| --- | --- |
| P9-01 | Resolved, and shown in the run (s4t0; v4 progresses C's tracks). |
| P9-02 | Resolved, and shown in the run (both jumps landed, with no step back). |
| P9-03, P9R-03 | Resolved, and shown in the run (s2t1 and s4t1 give the option's own numbers before the answer). |
| P9-04 | Resolved, and shown in the run (week 4 with `rangedExempt` false). |
| P9-05 | Resolved: the user's line was kept while its DO line changed. |
| P9-06 | Open, optional: see FR-05. |
| P9-07 | Open, optional: see FR-04. |
| P9-08 | Partly resolved. The counts are gone and the new note is quoted closely. The rest is in FR-08. |
| P9-09 | Resolved: the dates agree, and "Anything else" is asked in its own turn (turn 4). |
| P9R-05 | Resolved, and shown in the run. |
| R-01, R-02 | Resolved, and shown in the run. |
| R-03 | Not exercised: no swap was put back in this run. |
| C-01 | Resolved. `reconcile-questions.test.mjs` passes, and the run raised no time question for the weight edit. |
| C-02 | Resolved in the files (`reconcile-questions.test.mjs`, the p9 C-02 tests). Not exercised. |
| C-03 | Resolved: the `FIT_ORDER` row (`reconciliation-and-sync.md` line 864) now gives step 4's keys. |
| C-04 (optional, docs) | Open: `docs/DESIGN.md` line 772 still gives `validatorQuestions` as `x: {price?}`. |

### Findings (final review)

#### FR-01 (requirement, owners the lead (`.gitignore`) and the persona driver): no persona record commits its plan versions

- **Evidence.**
  - DESIGN 13.5 says a record is committed and holds "`plan.md` per version". §12 item 4 asks for evidence by file and
    line.
  - The driver writes the versions to `test/personas/records/<persona>/plans/`: `OWN_RECORD_DIRS = ['plans',
    'previews']` (`test/personas/driver/run.mjs` line 169) and `harness.mjs` line 165.
  - The unanchored `plans/` rule (`.gitignore` line 11) matches that folder:
    `git check-ignore -v test/personas/records/p9-app-edits/plans/full-body-3x-v5.md` prints `.gitignore:11:plans/`.
  - `git ls-files test/personas/records | grep -c /plans/` gives 0, for all nine personas.
  - So every plan version this review and the ones above cite (changelogs, volume tables, estimates) is missing from
    the repository and from a fresh clone. Only the write bodies in `requests.json` survive.
- **This is not a coaching fault.** It is a gap in the evidence trail that Stage 6's exit relies on.
- **Suggested fix.**
  - Anchor the rule as `/plans/`, so it still ignores the planner's own folder at the root (§12 item 7), or add
    `!test/personas/records/*/plans/`.
  - Check that the record files hold only synthetic data (D-010), then commit them.
- **Resolution (lead, 2026-12-03).** Fixed in `.gitignore`; the commit is routed to the lead. The rule is anchored as
  `/plans/`: `git check-ignore -v plans/full-body-3x/plan.json` prints `.gitignore:11:/plans/`, and `git check-ignore -v
  test/personas/records/p9-app-edits/plans/full-body-3x-v5.md` matches nothing (exit 1), so 38 plan files under
  `test/personas/records/*/plans/` become visible to git. A scan of those 38 files found no fake key, key marker, local
  user path or secrets reference; they come from the fake's synthetic seeds (D-010). Test:
  `test/unit/sync-cache.test.mjs` (the root `plans/` ignored, a record's plan.md not). Left for the lead: committing
  them, and the §12 item 7 scan with the owner's real key before that commit, which no agent may hold.

#### FR-02 (correctness, owners S4-14 and S4-13, with docs): a kept weight edit keeps the old rep target, so A's Chest Press aims for 13 at a load the plan's own relation puts at 7 to 9

- **What happened.**
  - v4: A's Chest Press (Machine) was 3 x 8-14 at 35 kg, aiming for 13.
  - After week 4's workouts the user set all three sets to 40 kg (`events.json`, appEdits at 2026-12-21T09:00Z), a
    14% step. They answered "Keep Hevy's numbers, I raised the chest press weight myself on purpose".
  - v5 and the s5t2 PUT: `40 x [8-13]`, `DO: 3 x 8-13 (aim for 13)` and `PROGRESS: all sets at 13 -> add 5 kg,
    restart at 8`.
  - v5's changelog has "weight 35 kg -> 40 kg" and "rep range 8-14 -> 8-13. Why: evidence only". It has no target
    item: the target stayed at 13, now the top of the range.
  - The skill told the user "40 kg × 8-13, aim for 13 ... This is your change, kept" (transcript 1104).
- **The planner's own numbers.**
  - `expectedReps` (`engine/progress/decide.mjs` 1299-1305, Epley with divisor 30, 2 in reserve) gives 7, 8 or 9 reps
    at 40 kg for a weakest set of 13, 14 or 15 at 35 kg. That covers every result up to one rep past the range's top.
  - Reps to failure come out at 9 to 11.
  - So "aim for 13" is 4 to 6 reps above what the note's own "stop 2 reps before failure" allows, and above failure
    in every one of these cases.
- **The engine contradicts itself.**
  - When a lifter logs a heavier load than planned, double progression restarts the target at the range's floor at the
    new load and builds from the reps done there (`let Tp = atL ? T : lo`, `decide.mjs` line 654, `REBASED`).
  - The same 40 kg typed into the routine keeps 13. The cause: a track pinned by an adopted value edit is decided
    `EVIDENCE_ONLY` (`decide.mjs` 312 and 325), so the head's target stands.
  - Supporting texts:
    - `reconciliation-and-sync.md` 2.3.9 (around line 539): "outcome is the user's values".
    - `test/unit/reconcile-rebase.test.mjs` line 749 asserts that the plan's target is kept at the user's 85 kg.
- **Why a coach cares.**
  - §9: after a load step, "reset the rep target toward the bottom of the range". §6: beginners get conservative
    targets.
  - The lifter will either grind toward failure chasing 13, or stop at 7 to 9 with 2 left. Results under 8 twice
    would bring the load back to 35 kg through the below-range rule, undoing the edit this run kept.
  - The track's week-4 exposures are consumed, so a later run cannot re-derive the target.
  - Not a safety finding: this is machine work, and the DO line keeps "stop 2 reps before failure".
- **Suggested fix.**
  - S4-14 with S4-13: when an adopted value edit changes a track's load (its residual fields hold the weight or
    assistance, not the reps), set the target at the new load the way `REBASED` does. Two ways:
    - start at the range's floor
    - or use `expectedReps` from the latest exposure at the old load, clamped into the range
  - When that falls below the floor, re-base the range as `TAKE_THE_JUMP` does (`reachableAtJump`, D-057).
  - Add a changelog item in words, for example "target 13 -> 8: a heavier weight you set restarts the reps".
  - Amend `reconciliation-and-sync.md` 2.3.9.
  - Amend the target assertion of the R-01 rebase test: the behaviour is meant to change, by this finding.
  - Add a unit test: 35 kg at 8-14, target 13, sets 13, 13 and 14, the user's 40 kg kept. The target must be the floor
    or the expected reps, never 13.

#### FR-03 (optional, owners S4-15 and S4-14): plan.md's changelog shows engine words and leaves out the re-created routine

- **Evidence.**
  - v5: "rep range 8-14 -> 8-13. Why: evidence only." `EVIDENCE_ONLY` has no entry in `REASON_WORDS`
    (`engine/store/markdown.mjs` line 1321), so `codeWords` (line 1754) prints the code.
  - v3: "Plank: time per set 43 s -> 30 s, safety cautions in its note updated, no extra reps in reserve." The lifter
    has no injury, and the Plank note has no caution before or after. "Extra reps in reserve" is engine language.
  - v4 has no item for C - Full Body being created again in Hevy, although that permanent write (the s4t3 POST) is the
    version's main event.
- **Suggested fix.**
  - Words for `EVIDENCE_ONLY` on a range change, for example "the rep range fits the heavier weight".
  - Name a caution change only when a caution is listed before or after.
  - Add an item for a re-created routine, for example "C - Full Body created again in Hevy; you chose to recreate it".

#### FR-04 (optional, owners S4-14 and S4-12; P9-07 recurring): the swapped-in Plank ignores the logged hold, and holds carry no effort cue

- **Evidence.**
  - v3 has two Plank items: "43 s -> 30 s ... from what you logged" and "30 s -> 35 s ... every set held for the full
    time".
  - The 43 s is Hevy's copy of the hold logged in A on 2026-11-30. The simulator gives a swapped-in hold 45 s
    (`test/sim/simulate.mjs` line 94).
  - `applyNeedsTargets` (`engine/progress/recalculate.mjs` 1007-1044) starts a week-one track from the generator's
    prescription. It caps loads at Hevy's prefill but reads no hold time.
  - So a lifter who held about 43 s is set 35 s, then 40 s and 45 s.
  - Every Plank DO line ("3 x 35 s. Rest 1 min.") has no effort cue, while plan.md's table says "2 RIR".
  - Low harm: the error is on the easy side.
- **Suggested fix.**
  - Seed a swapped-in hold from its shortest logged full hold, as the prefill cap does for loads.
  - P9-07's S4-12 fix: an effort cue on hold DO lines.

#### FR-05 (optional, owners recalculate-plan and S4-13; P9-06 recurring): the skill tells the user they used "Update Routine" and skipped a set

- **Evidence.**
  - s3t0 (transcript 738-744):
    - "after the session you chose 'Update Routine'"
    - "you skipped one set of Back Extension ... and saved that with 'Update Routine'"
    - "What should happen to the skipped set"
  - `events.json`: all four edits were made in the editor on 2026-11-30, before A's 17:15 workout. The set was removed
    on purpose.
  - The wording comes from `reconcile.md` line 24 (the `mirror` class) and line 88 (`removal`).
- **Suggested fix.** Use neutral wording, for example "B now has 1 set of Back Extension (Weighted Hyperextension)
  where the plan has 2 (changed in the app, or saved after a workout)".

#### FR-06 (optional, owners S4-13 and recalculate-plan): the Values question shows no numbers

- **Evidence.**
  - s5t0 (transcript 1051): "Hevy shows numbers for one exercise ... 3 sets changed. The report points to Chest Press
    (Machine). You may want to check that routine in the Hevy app".
  - The engine's `value` question names only the session (`reconcile.md` line 71). Yet classify knew the residual
    field was the weight.
  - The user adopted "Hevy's numbers" without being shown 35 kg -> 40 kg.
- **Suggested fix.**
  - Carry the exercise and its old and new values in the question.
  - `reconcile.md` line 90 already says to show them when given.

#### FR-07 (optional, owner S4-12, `data/notes/en.json` `routine.warmup`): after the reorder, the warm-up line points at a bodyweight lift

- **Evidence.**
  - From v3, A opens with Back Extension (Hyperextension) at bodyweight. Single Leg Press at 75 kg a leg comes second.
  - The routine note still says "2 light ramp sets before the first upper-body and first lower-body lift".
  - Read literally, the ramp sets now go on the bodyweight hyperextension, and the loaded press gets none. §6 says
    ramp sets go before "the first heavy lift for each body region".
- **Suggested fix.** Say "before the first loaded lift of each half", or name the lift when the order changes.

#### FR-08 (optional, owner recalculate-plan): smaller gaps in what the user is told

- **The extra-set reason (inferred).** s4t1 says an extra lateral raise set "would take session C past your
  45-minute limit" (transcript 945).
  - C was estimated at 41 to 42 minutes, and the plan's own line is 42 (`time.margin` 3 minutes).
  - So one more set probably passes the plan's line, not the user's cap.
  - `preview-apply.md` line 85's example wording conflates the two.
  - This is not verified: the record has no `blockedBy` details.
- **P9-08's remainder.** The re-create preview and summary (s4t2, s4t3) do not say that the user's own note line goes
  into the new C, although it does.
- **The swap.** s3t0 says "Reverse Crunch swapped for a different exercise" and names Plank only in the preview.
- **The RPE tip.** It is repeated in all four recalculation summaries.

### Not verified

- **Logged sets.** The workout bodies and the GET responses are not in the record.
  - FR-02's numbers therefore use the planner's relation across every result at 35 kg up to 15 reps, not the logged
    reps.
  - FR-04's 43 s is the "before" value v3 reports.
- **Simulator numbers, not judged.** 75 kg on both the single-leg and the two-leg press, and calibrations far from the
  reps asked: a shoulder press weight good for 15 or more reps where about 10 was asked, and a lateral raise good for
  about 28 where about 16 was asked. These are the simulator's lifter, not the planner.
- **The validator.** The pass of each version is shown through the apply gate, not by the validator's own output.
- **Paths not exercised.** Pain, injury, the health screen, easy weeks, a swap put back (R-03) and C-02's wording.

### Verdict

**Does not pass yet.** Two findings are open:

- requirement: FR-01 (the record's plan versions are not committed)
- correctness: FR-02 (a kept weight edit keeps the old rep target)

Optional findings: FR-03 to FR-08 and C-04. There is no safety finding.

On what P9 exists to test, the run passes:

- Hevy's automatic updates were discarded, including the week-4 rewrite of every ranged set.
- The reorder, the swap, the user's note line and the user's weight were kept without a needless question.
- The removed set, the unexplained values and the cleared ranges were each asked about once.
- The deleted routine was offered back and re-created only after "Apply changes".
- The free workout counted as its own session.
- The nothing-new re-run sent only GETs.

Every version passed the validator, and the plan is a sound, safe beginner plan inside its cap. Two things remain:
fix FR-02 so that a load the user raises restarts the reps at that load, and commit the record's plan versions
(FR-01).
