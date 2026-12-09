# Critical-coach review: P4, pounds user, home dumbbells and bench, 30 minutes

Reviewer: a Stage 6 critical-coach agent that built none of the engine, skills, driver or record. Written 2026-12-02.

**Scope.** Every plan version in this record (`plans/home-dumbbell-3x-v1.md` to `-v4.md`), the four previews, the
transcript (five sessions: one build-plan and four recalculate-plan runs, the last a nothing-new re-run), the request
log at the fake (`requests.json`, 101 requests), the simulated events (`events.json`) and the script
(`script.json`). Each version is judged against BRIEF §6, §7 (starting weights), §8 (notes) and §9 (recalculation
decisions), against the persona's hard constraints (3 days, a 30-minute cap, adjustable dumbbells from 5 to 50 lb in
5 lb steps, a flat or incline bench, no injuries), and against the question of whether the plan reads as if a careful
coach wrote it.

**Inputs I read besides the record:** the synthetic seed history `test/fixtures/hevy/user-lbs/workouts-page-1.json`
and its 41 templates, the database entries of the capped exercises, `engine/notes/render.mjs` (`nextStepC`),
`engine/progress/decide.mjs` (`topOfRange`), `engine/progress/signals.mjs` (`stalledShare`) and
`data/rules.json` (`signals.stalledShareForEasyWeek`). These are all synthetic. I ran no engine command and made no
Hevy request.

**Severity tags (BUILD-RULES):** requirement, correctness, safety, optional.

## What holds

- **Hard constraints.** 3 sessions a week. Every session is estimated at 27 min against the 30-min cap in all four
  versions, and the simulated logs agree (26.6 to 26.8 min for normal weeks, 18.6 to 20.4 min for easy weeks; no
  `overCap` event). Only dumbbells, the bench and bodyweight are used. There are no injuries to work around.
- **Pounds.** Every load is a whole value on the 5 lb grid between 5 and 50 lb, and every write stores it as
  lb / 2.20462 (50 lb is sent as 22.67964547178199 kg, 15 lb as 6.80... kg). Per-dumbbell loads carry "each" or
  "per dumbbell", and the single-arm row shows no "each".
- **Notes (§8).** Every note follows the DO / HOW / PROGRESS / SWAP layout, with STOP on one exercise per routine.
  The longest exercise note is 393 characters and every routine note is 255. The tokens "Gorsefield", "Wimbleby",
  "garage" and "quiet" appear in no request and no plan file.
- **§7 basics.** Each starting weight is shown with its basis and confidence. The conflict between stated and logged
  experience is resolved toward the cautious side and explained. Week-one calibration lines and "find your working
  weight" for the exercises without history are in place.
- **§9 mechanics.** The first easy week is reversed by the next run (v3). The user's in-app swap in C (Push Up to
  Incline Bench Press (Dumbbell)) is kept. The user's note line "Bench at the second notch." survives every later
  write (PUTs #56 and #85). Hevy's automatic Plank update is recognised as automatic. The split squat is calibrated
  from its logged sets and then progresses by double progression (45 to 50 lb at the top of 8 to 13 on all sets, with
  the range widened to 8 to 15 for the 11 % step). The lateral raise's coarse step comes as a proposal with its
  reason. The nothing-new re-run sends only GETs (requests 93 to 100) and changes nothing.
- **Safety.** The pain rule, the red flags and a one-line "general guidance" reminder are present. Effort targets suit
  a 40 to 64 lifter with a clean health screen. Failure is used only on the lateral raise, which is low-risk
  isolation. I found no safety problem.

## Version by version

| Version | What changed | Coach's view |
| --- | --- | --- |
| v1, build (2026-12-02) | 3 full-body sessions of 4 exercises, in supersets. Row, incline press and goblet squat start at 50 lb. No hip-dominant lift. Six muscles below their floor, accepted to keep 30 min. | Fits every hard constraint. But three lifts start at the dumbbell ceiling, well under the user's logged working weights (P4-01). The loved curl is left out while trunk gets two slots (P4-05). Hip was waived on an informed answer, but calves were never asked about (P4-09). |
| v2, run 2 (2026-12-17, after 6 sessions) | Calibrations and rep-target increases. Lateral raise goes from 15 to 20 lb. Ceiling proposals are opened. An easy week is added. | The easy week is recommended in week 2 because of the equipment ceiling, not because of fatigue (P4-03). PROGRESS lines telling the user to "add 10 lb per dumbbell" were written to Hevy (P4-04). The lateral raise's 33 % jump is taken inside the deload and labelled "lighter" (P4-10). |
| v3, run 3 (2026-12-31) | Easy week reversed. User swap and user note kept. Swapped-in incline press set at 50 lb, 2 sets. | §9 handling is correct. The swapped-in press's note again asks for "+5 lb" at the 50 lb ceiling (P4-07). The shoulder-press stall goes unmentioned (P4-06). |
| v4, run 4 (2027-01-29) | Split squat to 50 lb (8 to 15). Rep targets up on lateral raise, crunch and plank. Second easy week. | Four of the nine exercises are now frozen at 50 lb with no actionable next step (P4-02). The easy week is again driven by ceiling "stalls" (P4-03). The shoulder press has sat at 35 lb with a target of 10 since v2 and is never named (P4-06). The "add 10 lb" note is back and is relayed without a warning (P4-04). |
| Run 5 (2027-01-30) | Nothing new. | Correct: nothing changed and only GETs were sent. |

## Findings

### P4-01 (correctness): three lifts start at the 50 lb ceiling, far below the user's logged working weights, so their prescriptions cannot meet the effort target, and the build presents this as a normal start

- **Evidence.**
  - Seed history (per dumbbell):
    - Dumbbell Row: 70 x 10/10/9 on 10-08, 75 x 10/9/9 on 10-19, 80 x 10/9/8 on 11-09.
    - Goblet Squat: 60 x 15/15 on 10-05, 70 x 15/13 on 11-02.
    - Incline Bench Press (Dumbbell): 60 x 10/9/8 on 11-18.
    - The two simulated pre-history weeks repeat these workouts with progress.
  - v1 prescribes:
    - Dumbbell Row at 50 lb, 3 x 8-15 at 1-2 RIR, in A, B and C (9 sets a week, the plan's only pulling work).
    - Goblet Squat at 50 lb, 4 x 8-15 at 1-2 RIR.
    - Incline Bench Press (Dumbbell) at 50 lb each.
  - What the numbers mean (Epley, the engine's own divisor of 30):
    - Rows of 80 x 10 give an estimated 1RM of about 107 lb. At 50 lb that is about 34 reps to failure, so the top of
      the range (15 reps) leaves about 19 reps in reserve.
    - Goblet squats of 70 x 15 give about 105 lb. At 50 lb that is about 33 reps to failure.
    - §6 Effort ("hypertrophy sets end 0 to 3 reps from failure") cannot be met on either lift. §7 ("convert that
      estimate to a load for the prescribed rep range and effort target. Start slightly conservative") is not met
      either: this is a 35 to 40 % cut set by the equipment, not a calibration margin.
  - How the build presented it (transcript, session 1, turn 9):
    - "Dumbbell Row | 50 lb | Your recent rows | High | More than 10 reps: +5 lb".
    - "Most weights were rounded to fit your dumbbells ... which moved them noticeably from the planner's estimate".
    - The user is never told that these lifts are already above the heaviest dumbbell.
  - The engine knew that 50 lb is the top of the grid. The very first recalculation opens `PROGRESS_BEYOND`
    (`NO_HEAVIER_LOAD`) on all three lifts (v2, "Open proposals").
  - The interview did not question an obvious conflict. The user answered "Same as in Hevy", yet the logs show 70 to
    80 lb dumbbells, while the stated dumbbells stop at 50 lb.
- **Suggested fix.**
  - Engine, start loads and generator (S4-06, S4-10): when the converted load for a slot is above the top of the
    equipment grid, report a build warning (for example `START_ABOVE_GRID`, giving the load and the estimate). Do not
    label it "High" confidence, and do not write a "+5 lb" calibration line that cannot be followed.
  - Prefer a slot choice or prescription that stays within the effort target. Examples: a harder dumbbell variation,
    a tempo or pause prescription, or moving the slot's sets to a muscle below its floor.
  - build-plan: say this plainly in the explanation and offer the trade-offs. Also ask about the conflict between the
    logged dumbbell weights and the stated 50 lb maximum.

### P4-02 (correctness): no progression path at the equipment ceiling for eight weeks; by v4 four of the nine exercises are frozen

- **Evidence.**
  - Open proposals in v4: `PROGRESS_BEYOND` on the row, both incline presses and the goblet squat, each
    "recommended: SWAP_VARIATION". The split squat reaches 50 lb in v4 and its note now says "all sets at 15 -> ask
    for a harder variation".
  - The skill's explanation (runs 2 to 4): "No harder variation fits your home equipment ... An extra set would push
    the session past your time limit ... These stay open, with nothing to decide today."
  - So the recommended option is one the engine cannot apply (blocked by `NO_ELIGIBLE_SWAP`), and the set-count
    option is blocked by the time cap.
  - The rep-range lever is capped at the rep-class limit (`decide.mjs` `topOfRange`: `NO_HEAVIER_LOAD` returns
    `{top: cap}`, which is 15 here).
  - In the database, `incline_dumbbell_press` and `one_arm_dumbbell_row` list no harder dumbbell variation. The only
    harder in-equipment swap for `goblet_squat` is `dumbbell_squat`, which is not in this account's catalog.
  - §9 requires a stall to get "one change (rep range, variation, set count or an easy week)" with its reason. The
    user received no usable change, only "buy heavier dumbbells or train longer". The user had already chosen the
    30-minute cap.
  - A coach would act. For example:
    - In B, swap the goblet squat for the Bulgarian split squat, which was still progressing in A and C at 45 lb.
    - Prescribe a slower lowering phase or pauses at the ceiling.
    - Give one of the three identical, capped row slots to the loved curl (P4-05).
- **Suggested fix.**
  - S4-14: add a ceiling option to `PROGRESS_BEYOND`: tempo or pause, a same-equipment harder variation from the pool
    (here the split squat for the goblet squat), or reallocating the slot's sets to a muscle below its floor.
  - S4-14: never mark an option `recommended` when `validatorOk` is false.
  - rules: document how far a ceiling-capped compound may extend its reps at near-failure effort, citing evidence.
  - Slices push-horizontal and pull-horizontal: add harder dumbbell-only variations where Hevy has templates for them.

### P4-03 (correctness): easy weeks are triggered by equipment-ceiling "stalls", the first in week 2, against the user's own report of good recovery

- **Evidence.**
  - Run 2, after six sessions on the plan: "The planner suggests one because several exercises have stopped moving
    up. That's because of the dumbbell ceiling, and none of your lifts are going backwards. You also said recovery is
    good and the sessions feel about right ... **Easy week**: Recommended".
  - Run 4: "Several of your exercises have stopped going up, though none are going backwards ... Easy week:
    Recommended".
  - Why it happens: `signals.mjs` counts every `STALLED` track in `stalledShare`, ceiling tracks included. The trigger
    `signals.stalledShareForEasyWeek` (0.4) has the rationale "the stalls point to accumulated fatigue rather than to
    single exercises". At a load ceiling they point to the equipment, not to fatigue.
  - §6 Recovery allows reactive easy weeks "when performance, pain or fatigue signals call for one", or planned ones
    every 4 to 8 weeks. At week 2 neither applies, and a deload cannot lift a load ceiling.
  - Effect: 5 of the first 11 sessions were run at easy-week settings (events, 2026-12-18 to 12-30, 18.6 to 20.4
    min). In those weeks chest got 3 sets, side delts 2.5 and biceps 3 (v2 volume table), on a plan already below its
    floors.
  - The run-4 easy week falls about 4 weeks after the first one ended, so its timing is defensible. Its stated reason
    is the same ceiling.
- **Suggested fix.**
  - S4-14: leave tracks stalled for `NO_HEAVIER_LOAD`, `JUMP_TOO_LARGE` or `NO_ASSISTANCE_LEFT` out of `stalledShare`,
    or require a regression or effort signal as well.
  - recalculate-plan: do not present a recommendation whose premise the skill's own explanation contradicts.

### P4-04 (correctness): PROGRESS lines written during an easy week tell the user to add 10 lb per dumbbell on 5 lb dumbbells

- **Evidence.**
  - v2 split squat in A and C: "PROGRESS: all sets at 13 -> add 10 lb per dumbbell, restart at 8" (PUTs #35 and #41).
  - v2 shoulder press: "all sets at 14 -> add 10 lb per dumbbell" (PUT #38). The same shoulder-press line is back in
    v4 (PUT #88).
  - The cause is `render.mjs` `nextStepC`: `step = next.load - rx.load`, where `rx.load` is the easy week's reduced
    load (30 lb) and `next.load` is the next load above the base (40 lb).
  - In run 2 the skill flagged this as "a glitch to report" and still applied it. In run 4 it passed the line on
    ("Its progress note now says to add 10 lb per dumbbell") with no warning.
  - §6 Progression ("add the smallest available load") and §8 (the PROGRESS line) are both broken by this.
- **Suggested fix.**
  - S4-12: take the step from the base (pre-overlay) load, or from the grid step above the base. Add a unit test with
    an easy-week overlay on a 5 lb grid.
  - recalculate-plan: treat a changed step size in a note as a finding every time, not only sometimes.

### P4-05 (correctness): the loved dumbbell curl is left out while trunk gets two of the three rotating slots and arms get none

- **Evidence.**
  - Interview: "Keep my favourites", which covers lateral raise, dumbbell curl and incline dumbbell press.
  - `Bicep Curl (Dumbbell)` (37FCC2BB) is in the account's catalog. The logged 30 to 35 lb curls fit the 5 to 50 lb
    dumbbells; it is the one favourite whose load the equipment suits exactly.
  - The plan has no curl: "Dumbbell curls didn't make it. Other exercises ranked higher for the limited slots."
    Biceps get 4.5 indirect sets against a floor of 10, accepted.
  - The rotating (non-anchor) slots go to Crunch in A, Plank in B ("picked for variety", rated "lower" for
    hypertrophy) and Lateral Raise in C. Arms never get a slot.
  - The sessions use the full-body template, whose rotation in §6 runs through "shoulders, arms, calves and trunk".
    §1 ranks adherence and stated preferences (3) above theoretical optimality (4). §7 item 10 asks for loved
    exercises.
  - For a mass goal, a 30-second plank in place of a loved curl reads as a planner's choice, not a coach's.
- **Suggested fix.**
  - S4-10: for a rotating slot, rank a loved exercise that fits the equipment above a lower-rated filler, and rotate
    arms before giving trunk a second slot. Here: Plank in B becomes Bicep Curl (Dumbbell), paired with the shoulder
    press. Re-check the time estimate.

### P4-06 (requirement): the scripted shoulder-press stall is never named, and no change is proposed for it with its reason

- **Evidence.**
  - The script stalls `seated_dumbbell_shoulder_press` from week 2 of run 2's window through runs 3 and 4
    (`stallWeeks` 7, 2 and 4).
  - In the record, the press reaches 35 lb with a target of 10 in v2 and stays there. The v3 and v4 changelogs have
    no item for it.
  - The run-3 and run-4 transcripts never mention it. Run 4's only proposals are the ceiling note and a generic easy
    week ("several of your exercises have stopped going up").
  - §9: "Stalled for several sessions: propose one change (rep range, variation, set count or an easy week) and give
    the reason". By run 4 the press had about four normal B sessions with no rep gain.
  - Unverified: whether the engine marked the track `STALLED` internally and counted it towards the easy week. The
    record holds no engine output.
- **Suggested fix.**
  - S4-14: give a stall that is not a ceiling its own `STALL` proposal, or name the stalled tracks in the
    `EASY_WEEK` reason.
  - recalculate-plan: name the exercise and the reason in plain words, separately from the ceiling lifts.

### P4-07 (correctness): notes give instructions the plan cannot honour

- **Evidence.**
  - SWAP: 8 of the 9 distinct exercises in v1 say "SWAP: none fits your setup; ask when you run recalculate-plan." The
    split squat is the only one that names a swap.
  - STOP: the shoulder press note says "STOP: sharp, rising or lingering pain -> stop and swap" next to "SWAP: none".
  - Calibration lines at the ceiling:
    - v1 row, incline press and goblet squat at 50 lb: "set 1 over 10 -> add 5 lb (per dumbbell)".
    - v3, the swapped-in incline press in C, also at 50 lb with two sessions already logged: "week 1 = calibration:
      set 1 over 10 -> add 5 lb per dumbbell". The skill itself said "that step isn't possible right now".
  - PROGRESS at the ceiling: "all sets at 15 -> ask for a harder variation", while the planner says no harder
    variation exists (runs 2 to 4).
  - §8 notes are read mid-workout, and §10's pain rule ends in "stop and swap". Some of the empty SWAP lines come from
    the account's small catalog (see P4-11) and from the "no harsher swap" rule (DESIGN decision 122).
- **Suggested fix.**
  - S4-12: when SWAP names nothing, word STOP as "stop this exercise today".
  - At the top of the grid, PROGRESS and calibration lines should state the ceiling and the next lever (reps, then
    tempo) instead of "+5 lb" or "ask for a harder variation".

### P4-08 (optional): the plan's own estimate of a lift with no history is skipped for the split squat

- **Evidence.**
  - "Bulgarian Split Squat (Dumbbell) | Find your working weight | No history". The shoulder press got a low-confidence
    estimate from the barbell overhead press, but the split squat got none, although goblet squat (70 x 15) and
    barbell squat (245 x 5) history exist.
  - §7: "No history for an exercise: estimate from a closely related lift with a wider safety margin and mark it
    low-confidence".
  - "Find your working weight" is safe, so this is optional.
- **Suggested fix.**
  - S4-06: allow a related-lift estimate across unilateral and bilateral knee-dominant dumbbell lifts with a wide
    margin, or document why it is excluded.

### P4-09 (correctness): calves get zero work and no choice was offered

- **Evidence.**
  - v1: Calves 0 and Hamstrings 0. The explanation says "No direct exercise in your Hevy list: ... hamstrings (0) and
    calves (0)".
  - Only the hip gap became a decision: the offer to create Romanian Deadlift (Dumbbell) as a custom exercise, which
    the user declined, followed by an accepted `PATTERN_WAIVED`. That is an informed opt-out, and I raise no finding on
    hamstrings.
  - Calves, one of §6's "commonly neglected areas ... unless the user opts out", were never offered. No accepted
    decision covers them.
  - Context: the database maps `single_leg_dumbbell_calf_raise` to "Single Leg Standing Calf Raise (Dumbbell)", which
    is resolved but absent from this account's 41-template catalog. Given the user's blanket "create no custom
    exercises", the outcome here would not change, but the process gap would matter for other users.
- **Suggested fix.**
  - S4-10 and build-plan: offer the custom-exercise choice, or record an explicit opt-out, for every neglected area
    left at zero, not only for a waived anchor.

### P4-10 (optional): a 33 % load jump taken inside a deload week, labelled "lighter"

- **Evidence.**
  - v2 lateral raise: "20 lb each (lighter for now)" with "DO: ... Lighter this week", after a jump from 15 to 20 lb.
  - v4 lateral raise: "20 lb each (lighter for now)", the same load as the normal week.
  - The deload's reduced sets and reps in reserve make the first exposure gentle, but the label is wrong in both
    versions.
  - The range also changed from 12-25 to 12-23 on the jump with no reason shown.
- **Suggested fix.**
  - S4-14: either defer an accepted load jump until the easy week ends, or show it as "new load, easy sets".
  - Label a load "lighter" only when it is lighter, and explain any range change.

### P4-11 (optional): the persona's account catalog cannot show how the planner handles a realistic dumbbell home gym

- **Evidence.**
  - The `user-lbs` seed has 41 built-in templates. None is a dumbbell hip hinge, hip thrust, calf raise, rear-delt fly
    or `Squat (Dumbbell)`.
  - The database maps all of these to resolved Hevy templates: `dumbbell_romanian_deadlift` (72CFFAD5),
    `single_leg_dumbbell_hip_thrust` (D1CD146F), `single_leg_dumbbell_calf_raise` (5DA40761),
    `bent_over_dumbbell_reverse_fly` (E5988A0A) and `dumbbell_squat` (DCFF3E9F).
  - So the hip waiver, the zero calves, the empty SWAP lines and the goblet squat's `NO_ELIGIBLE_SWAP` are partly
    artefacts of the fixture. This review cannot tell whether a real account would get a hinge and a calf raise.
- **Suggested fix.**
  - driver and persona fixtures: add a P4 variant whose catalog includes those templates, so that §11's "home gym of
    dumbbells and a bench" case is reviewed with a realistic exercise pool.

### P4-12 (optional): readability of the notes and the interview pre-fill

- **Evidence.**
  - Superset leaders say "Rest 0 s." without naming the partner. A coach would write "then go straight to Dumbbell
    Row".
  - The routine note's "2 light ramp sets before the first lift of each half" is ambiguous in a full-body session.
  - Two pre-filled interview answers were questionable:
    - "Beginner: Recommended" for a log of a 335 lb deadlift and a 205 lb bench.
    - "1 day (your usual)" when the two most recent weeks show 3 sessions a week.
  - The shoulder press uses an unusual 8-14 range.
  - In C (v3 on), the superset pairs Incline Bench Press with Lateral Raise. Both load the delts, which goes against
    §6's "antagonist or non-competing supersets". Push Up with Lateral Raise in v1 overlaps slightly too.
- **Suggested fix.**
  - S4-12: name the superset partner in the DO line, and use "upper and lower body" in the warm-up line.
  - S4-06: base the frequency pre-fill on recent weeks, and let strength levels inform the experience pre-fill.
  - S4-10: prefer a non-competing partner for the lateral raise (the row or the split squat).

## Verdict

**Does not pass the critical-coach review.** One requirement finding (P4-06) and six correctness findings (P4-01 to
P4-05, P4-07, P4-09) are open. There is no safety finding.

The plan respects every hard constraint. Its pound handling, note budget, privacy and §9 edit handling are correct.
But it does not read as if a careful coach wrote it:

- It starts the user's main pulling and squatting work at loads they have far outgrown and calls them high-confidence
  starts.
- It leaves four lifts frozen at the dumbbell ceiling for two months.
- It answers the frozen lifts with easy weeks the user does not need.
- It writes "add 10 lb" notes for 5 lb dumbbells.
- It drops the one favourite exercise the equipment suits.
- It never tells the user that the shoulder press stalled.

## Resolutions

Re-checked 2026-12-02 by an independent Stage 6 re-checker who wrote none of the engine, skills, driver, record or this
review. It covers the coach findings P4-01 to P4-07 and P4-09, and the reader findings P4R-01 to P4R-09. The P4R
findings come from the separate plain-reader review and are not listed above.

**Basis.**

- The refreshed record: `run.json` started 2026-12-02T17:02Z with outcome `pass`. The fake's catalog is `database`
  (192 mapped built-ins, 199 listed). The source was a worktree of 2eb6d64 with uncommitted changes.
- Its transcript (`:N` below is a line of `transcript.md`), plans v1 to v4, the four previews, `requests.json`,
  `events.json` and `script.json`.
- The engine and skill files the findings name.
- This command: `node --test test/unit/notes-render.test.mjs test/unit/progress-signals.test.mjs
  test/unit/progress-ranking.test.mjs test/unit/generator-pool.test.mjs test/unit/strength-start.test.mjs
  test/unit/strength-paths.test.mjs`. Result: 421 tests, 421 pass, 0 fail. The P4-01, P4-03, P4-04, P4-06, P4-07
  and P4-09 tests are among them.
- I made no Hevy request and ran no persona.

**The plan changed with the catalog.** The new plan is:

- A: split squat, row, incline press, single-leg RDL, reverse fly.
- B: dumbbell RDL, shoulder press, goblet squat (Squat (Dumbbell) from v2), chest-supported row, crunch.
- C: dumbbell bench press (from v3 the user's incline press), Superman, lateral lunge, row, single-leg calf raise.

The verdicts below judge this plan.

| Finding | Outcome |
| --- | --- |
| P4-01 | Partly resolved. Still open (correctness; S4-06, S4-10, build-plan) |
| P4-02 | Not resolved (correctness; S4-14, rules, slices) |
| P4-03 | Resolved |
| P4-04 | Resolved |
| P4-05 | Not resolved (correctness; S4-10). The build now discloses it |
| P4-06 | Partly resolved. Still open (requirement; S4-14, recalculate-plan) |
| P4-07 | Partly resolved. Still open (correctness; S4-12) |
| P4-09 | Resolved |
| P4R-01 | Resolved |
| P4R-02 | Resolved (the reversal is unverified) |
| P4R-03 | Resolved |
| P4R-04 | Resolved. The remaining promise is tracked under P4-01 (c) |
| P4R-05 | Partly resolved. Still open with P4-02 and P4-07 |
| P4R-06 | Partly resolved. Still open with P4-06 |
| P4R-07 | Resolved |
| P4R-08 | Resolved |
| P4R-09 | Resolved |

### P4-01: partly resolved, still open

**Fixed.**

- A start held at the grid top now carries `above_equipment_maximum` with low confidence (`engine/load/start.mjs`
  `cappedConfidence`).
- The build says so plainly. :352-354: "For all five, the estimate came out above your heaviest dumbbell, so they
  start at 50 lb ... these lifts progress by reps".
- No 50 lb lift has a "+5 lb" line. The v1 calibration lines read "set 1 over 10 -> keep it, add reps".
- Nothing is called "High".

**Open.**

- **(a) The effort target still cannot be met.** Row and incline press are prescribed at 50 lb, 8-15, 1-2 RIR. Every
  set reached 15 within two sessions of each (run 2, :686-696). Nothing at build time addresses §6 Effort for these
  lifts: no tempo, no pauses, no harder variation and no wider range.
- **(b) The interview did not question the conflict.** It accepts "Same as in Hevy" with 5-50 lb dumbbells and never
  asks about the logged 70-80 lb dumbbell work (:154-156).
- **(c) The build promises an option that does not exist.** Both the build and the hand-over say recalculate-plan
  "offers" a harder option at the top (:354, :600; `building.md` 378-381). For the row and the incline press none
  exists, as run 2 says after two sessions.

### P4-02: not resolved

- **Goblet squat.** It now has a harder swap, Squat (Dumbbell), accepted in run 2. The reason is the new catalog
  (P4R-07), not a ceiling lever.
- **Row and incline press.** Row (A and C) and incline press (A, and C from v3) sit at 50 lb with every set at 15 from
  v2 to v4. Each has an open `PROGRESS_BEYOND` whose only options are a harder swap, which does not exist, and +1 set,
  which the time cap blocks. `decide.mjs:1178-1181` still offers only those two. `topOfRange` still caps the range at
  15. There is no tempo, pause or reallocation option.
- **Blocked options are still recommended.** plan.md v2 to v4 still say "suggested: swap to a similar exercise". When
  no option passes, `recalculate.mjs:1580` falls back to the first option, so a blocked option stays recommended.
- **It is getting worse.** v4 moves five more lifts to 50 lb with ranges up to 15: split squat, single-leg RDL, RDL,
  Squat (Dumbbell) and chest-supported row. After the next run, 9 of the 15 exercise slots can be at the ceiling
  with "nothing to decide".

### P4-03 and P4R-03: resolved

- `stalledTracks` (`signals.mjs` 250-280) leaves out tracks with an open `PROGRESS_BEYOND`, `COARSE_STEP` or
  `AT_MINIMUM_LOAD`, and tracks at the top of their range.
- Run 2 has no easy week.
- The first easy week comes in run 4 (2027-01-29), about 8 weeks in, against `easyWeek.plannedEveryWeeks` of 6. It is a
  planned easy week ("after a stretch of hard training weeks", :972), and the skill does not cite the ceiling as its
  reason.
- All 22 simulated sessions before it are normal-length, 26.2 to 27.9 min (`events.json`).

### P4-04: resolved

- Under an overlay, `render.mjs` `progressBody` returns the paused line.
- Every v4 note carries "PROGRESS: while lighter, hold steady: no step up yet.", and so does every exercise in the
  run-4 PUTs (`requests.json` entries 88, 91 and 94, counted from 0).
- "add 10 lb" appears in no request, plan or transcript.
- The unit test at `notes-render.test.mjs:2323` passes.

### P4-05: not resolved; the build now discloses it

- Trunk now gets one slot (Crunch), but arms still get none. No version has a curl, and biceps get 3.5 sets.
- The loved lateral raise is out too. The reverse fly, not a favourite, takes A's last slot, and side delts get 1 set.
- Cause: `selectionKey` applies `loved` only among the candidates for a slot whose muscle is already chosen. A loved
  exercise for another muscle never competes.
- Mitigation: the build names both favourites as left out and offers a swap (:347, :371).

### P4-06 and P4R-06: partly resolved, still open

**Fixed.**

- The press is now STALLED with its own `STALL` (`NO_PROGRESS`) proposal. v4's "Open proposals" lists it.
- Run 4 names it. :1016: "sees no progress here over several sessions ... isn't offering a change this run". :1056:
  "5 sessions over 41 days without progress ... leans toward a new rep range".

**Open.**

- **No change is proposed in the run that found the stall.** `shownProposals` (`recalculate.mjs:4097`) holds back a
  STALL opened in the same run whenever an `EASY_WEEK` is offered. That includes a `PLANNED` one, whose params are
  empty (`recalculate.mjs:2817-2819`), so the easy week's reason never names the held stall.
- **The user was not told why.** The easy week was presented as routine. After the save the skill said "The preview
  didn't list it, so I couldn't ask you about it this time". That reads as a preview gap rather than the engine's
  rule.
- **The change comes late.** It now waits until after the easy week, about 8 weeks after the scripted stall began.

**Fix.** When a planned easy week holds a STALL back, put the held tracks in its params, as `MANY_STALLS` does with
`stalled`. recalculate-plan should then say that the easy week comes first, and that if the press still does not
move, the next update offers the recommended change.

### P4-07: partly resolved, still open

**Fixed.**

- Every SWAP line with no swap reads "none as gentle here; if pain says stop, skip it today.".
- STOP lines now sit on exercises that name a swap: split squat, RDL, dumbbell bench, and the incline press in C.
- At the grid top, the calibration line reads "keep it, add reps" (v1, and the v3 incline press in C).

**Open.** At the ceiling, PROGRESS still reads "all sets at 15 -> ask for a harder variation". This is the row and
the incline press in v2 and v3, and `render.mjs:589` keeps the wording "for no heavier load". Meanwhile every run
tells the user that no harder variation exists (:696, :873, :981).

### P4-09: resolved

- Calves get 2 direct sets (Single Leg Standing Calf Raise in C).
- The process gap is closed in code. A neglected area left at zero by the catalog or the equipment now raises a
  decision with custom-exercise candidates (`generate.mjs` 765-772, `customCandidates`). The unit test at
  `generator-pool.test.mjs:438` passes.
- This run did not exercise that path, because no neglected area was at zero.

### P4R-01: resolved

- `safety.md` section 5 now has the fallback: "If its note names no swap, or the swap hurts too, skip that exercise
  for today".
- The hand-over says it (:608).
- Every note without a swap says "skip it today", and the STOP lines sit on exercises that have a swap.

### P4R-02: resolved for the start of an easy week

- Run 4 shows this week's loads and sets (:997-1001), and labels the plan's own numbers "After the easy week".
- The run-4 PUTs carry exactly those loads and sets: incline press and row 45 lb, shoulder press 30 lb, the 45 lb lifts
  at 45 lb, reverse fly 20 lb. Each exercise has 1 set, except 2 on Squat (Dumbbell), the chest-supported row and the
  crunch.
- Unverified: the end of the easy week. The record ends with it still active, and run 5 had no workouts.

### P4R-04: resolved

The build's wording and notes are fixed, as listed under P4-01. Its remaining false promise is P4-01 (c).

### P4R-05: partly resolved, still open with P4-02 and P4-07

**Fixed.**

- The list of capped lifts is consistent: incline press in A and C, and row in A and C (:977).
- The lifts reaching 50 lb in v4 are said to be at the heaviest dumbbell (:1025).

**Open.**

- The notes still say "ask for a harder variation".
- Nothing within the equipment is offered.
- Run 4's closing summary repeats the whole ceiling explanation (:1054-1055). That goes against `preview-apply.md`
  section 3: "Do not repeat it in later messages of the run".

### P4R-07: resolved

- The catalog is now `database`.
- The plan holds a dumbbell RDL, a single-leg RDL, a reverse fly and a calf raise.
- No custom-exercise question is asked.
- 10 of the 14 distinct exercises in v1 name a swap.

### P4R-08: resolved

- The preview offers "Show me" (Recommended) without the term "dry run" (:488-490).
- Before the "Save to Hevy" question, it showed routine A in full, plus the DO and SWAP lines of B and C and where
  they differ (:502-563).

### P4R-09: resolved

- A search of plan.md v1 to v4 for upper-case codes, `node engine`, template and entry ids, track ids and ": fail"
  finds nothing.
- Balance reads "Knee and hip: pass".
- Rollback says to ask recalculate-plan.
- Proposals and changes are written in plain words.

### New problems (optional)

- **N1 (build-plan): a swap's effect was stated as fact before the user chose.** Turn 8 said the single-leg RDL would
  be done in A and B (:386). The rebuild instead swapped the two RDLs between A and B, and hamstrings dropped from 6
  to 4 (:409-429). The skill admitted the mismatch and asked again.
- **N2 (build-plan): bodyweight exercises got weight targets.** The explanation gave "find your working weight"
  targets for the crunch, Superman, lateral lunge and calf raise (:323, :326-328, :356). The notes check corrected it
  (:560).
- **N3 (S4-15; the label of P4-10): v4 marks loads "(lighter for now)" that are not lighter.** This covers the
  bodyweight loads and the reverse fly's 20 lb, which equals its planned load.

**Verdict after re-check.** Still not a pass. Two findings are unresolved: P4-02 and P4-05. Four are partly
resolved and still open: P4-01, P4-06, P4-07 and P4R-05; P4R-06 is the same issue as P4-06. Every other finding is
resolved. There is no safety finding.

## Resolutions (close round, static)

Re-checked 2026-12-02 by an independent close-round re-checker who wrote none of the engine, skills, record or this
review. It covers the seven findings still open after the Stage 6 re-check: P4-01, P4-02, P4-05, P4-06, P4-07, P4R-05
and P4R-06. The record above predates this round's fixes, so each finding is judged against the current files. No
persona was re-driven through `claude -p`, and no Hevy request was made. Hevy was needed only for the scratch build
below, which ran against the local fake.

**Basis.**

- The current engine and skill files the findings name (line numbers below are the current files').
- `node --test test/personas/p4-pounds.test.mjs` (the CLI harness for this persona): 13 tests, 13 pass, 0 fail.
  This includes "coarse dumbbell steps ... a COARSE_STEP proposal comes", which is on the fan-out's failing list.
- `node --test test/unit/progress-ranking.test.mjs test/unit/notes-render.test.mjs test/unit/progress-swaps.test.mjs
  test/unit/progress-overlays.test.mjs`: 303 tests, 303 pass, 0 fail. The P4-02, P4-06 and P4-07 tests are among
  them.
- Scratch A: `recalculate` through `test/unit/progress-harness.test.mjs`, synthetic. Incline Bench Press (Dumbbell) is
  at 30 kg, the heaviest dumbbell, with 4 sets of 15 on each of two exposures. Its only same-stimulus swap is made a
  dumbbell exercise, so no other load class exists. The session cap is 45 min, and the head fills it. Result:
  `PROGRESS_BEYOND` (`NO_HEAVIER_LOAD`), `SWAP_VARIATION` blocked `NO_ELIGIBLE_SWAP` (direction `harder`), `SET_COUNT`
  +1 blocked `C5`, and `recommended: SWAP_VARIATION`. With a 60-minute cap, `SET_COUNT` passes and is recommended.
- Scratch B: the P4 build through `PersonaRun` (`readFirst`, `plan-new`, `plan-generate`) against the local fake. It
  used the persona sheet's profile, `user-lbs` and the database catalog (every resolved template listed, as in the
  Stage 6 run). It was run once with `preferences.loved` empty and once with it set to `dumbbell_lateral_raise`,
  `dumbbell_curl` and `incline_dumbbell_press`. Results:
  - Both plans are identical. A: split squat, row, RDL, incline press, Nordic curl, reverse fly. B: goblet squat,
    chest-supported row, shoulder press, single-leg RDL, crunch. C: dumbbell bench, Superman, lateral lunge, row,
    calf raise.
  - Weekly sets: biceps 3.5, side delts 1.
  - With the loved list, `LOVED_NOT_USED` (`outranked`) is raised for the curl and the lateral raise.
  - Row A1 and C3 and goblet squat B0 start at 50 lb, `above_equipment_maximum`, basis `own_history`, confidence
    `low`, 8-15 at 1-2 RIR, with calibration "keep it, add reps".

All scratch files were deleted afterwards.

| Finding | Outcome |
| --- | --- |
| P4-01 | Partly resolved. (b) and (c) are resolved; (a) is still open (correctness; S4-06, S4-10) |
| P4-02 | Not resolved (correctness; S4-14, rules, slices) |
| P4-05 | Not resolved (correctness; S4-10) |
| P4-06 | Resolved |
| P4R-06 | Resolved |
| P4-07 | Resolved |
| P4R-05 | Resolved for its own part (summary and notes). What remains is P4-02 |

### P4-01: partly resolved, (a) still open

- **(b) resolved.** `building.md:408-417` handles a start flagged `above_equipment_maximum` whose basis is
  `own_history` or `variant`. The skill must ask once whether heavier weights exist. If they do, it adds them to
  `equipment.grids` and generates again. `docs/skills/engine.md:160-165` says the same. Scratch B's capped row has
  basis `own_history`, so the question is asked.
- **(c) resolved.** `building.md:410-414` names a harder variation only when `shortlist` lists one with reason
  `harder`; `shortlist` is pool-safe. Otherwise it says the lift stays at that weight until heavier weights are
  available. `saving.md` section 3 no longer prescribes "offers a harder option".
- **(a) open.** Nothing at build time addresses §6 Effort for a start capped far below the estimate:
  - `above_equipment_maximum` is read only in `engine/load/start.mjs`.
  - Neither the generator nor `prescribeSlot` changes the prescription for it. There is no tempo or pause cue, no
    harder variation and no other range.
  - Scratch B's row is still 2 x 8-15 at 50 lb, 1-2 RIR, for a lifter whose history puts the estimate above 50 lb.

### P4-02: not resolved

- **What changed.** `PROGRESS_BEYOND` now offers a `loaded` swap when no harder swap passes (`decide.mjs:1180-1188`,
  `recalculate.mjs` `passesCeiling`): a same-stimulus exercise of another load class, such as a barbell, cable or
  machine. That is useful in a gym. It cannot help a dumbbell-and-bench home gym, because the pool holds no other
  load class.
- **The database.** The database still gives Dumbbell Row only a barbell harder swap. Incline Bench Press (Dumbbell),
  Bench Press (Dumbbell), Chest Supported Incline Row and Single Leg RDL have none.
- **The engine.** It still has no lever within the equipment: no tempo or pause, no range past the cap, and no
  reallocation of the slot's sets.
- **A blocked option is still recommended.** `decide.mjs:1188` recommends `SWAP_VARIATION`. When no option passes,
  `proposals.mjs:72` falls back to that blocked option. Scratch A shows `recommended: SWAP_VARIATION` with both
  options blocked. `markdown.mjs:357` still writes "suggested: ..." for it in plan.md's "Open proposals", whether or
  not the option passes.
- **The skill mitigates it.** `preview-apply.md` section 3 says that when no option passes, the exercise stays where
  its note says.

### P4-05: not resolved

- `rotationDemands` (`structure.mjs:365-392`) still ranks muscle demands by focus, neglect, allowed sessions and
  priority, never by a loved exercise. `loved` still acts only inside a slot whose muscle is already chosen
  (`select.mjs:325`).
- Scratch B shows that the loved list changes nothing in this plan: no curl, no lateral raise, and the non-favourite
  reverse fly keeps A's last slot. Biceps get 3.5 sets and side delts 1.
- The build still discloses the dropped favourites (`LOVED_NOT_USED`, `outranked`).

### P4-06: resolved

- A planned easy week no longer holds a STALL back. `shownProposals` (`recalculate.mjs:4238-4241`) holds back this
  run's STALLs only behind a reactive easy week, and that easy week names them in `held` (`recalculate.mjs:2891-2901`).
- `TRACK_ORDER` puts STALL ahead of `PROGRESS_BEYOND`, so the open ceiling proposals cannot push the press's STALL
  out of the three-per-run budget.
- The tests in `progress-ranking.test.mjs` "a planned easy week holds no STALL back" both pass. One covers a due
  planned week, where the new STALL is shown. The other covers a reactive POOR_RECOVERY week, where the STALL waits
  and is named in `held`.
- In run 4's situation, the press's STALL is now offered in the run that detects it, beside the planned easy week.

### P4R-06: resolved

`preview-apply.md` now covers this case:

- Section 3, lines 66-71: a proposal the engine holds back waits "by the planner's rules, never because the preview
  missed it". The skill says that a later update offers it, never that it could not ask.
- The `EASY_WEEK` bullet, lines 163-173: a reactive week's `held` exercises are named with their weight. The text
  says that the easy week comes first and that a later update offers a change. A planned easy week holds no stall
  back, so its STALL is presented as its own choice.
- Section 8, lines 419-420: the summary names held stalls in one line.

### P4-07: resolved

- At a ceiling the PROGRESS line no longer names an option the planner may not have. `render.mjs` `ceilingText`
  (lines 799-812) renders "all sets at 15 -> heaviest weight, so stay there; recalculate-plan looks for a next step"
  (`data/notes/en.json:71`), with the short form "heaviest weight, stay there". The tests at
  `notes-render.test.mjs:1260` and `:1700` pass.
- "ask for a harder variation" is left only in a week-one calibration line on an exercise without a weight
  (`render.mjs:750`). `preview-apply.md:153-157` explains it there.

### P4R-05: resolved for its own part; what remains is P4-02

- The notes no longer contradict the planner (P4-07).
- The summary must not repeat the ceiling explanation. `preview-apply.md` section 3 (`PROGRESS_BEYOND`, "Do not
  repeat that explanation in later messages of the run, the summary included") and section 8 (lines 416-418: one
  line with a pointer back, "never the explanation again") both say so.
- What is left, "nothing within the equipment is offered", is P4-02.

### New problems

- **N4 (optional; build-plan, `building.md:414-415`): the text tells the skill a cause the flag does not establish.**
  It says that a capped start with basis `own_history` or `variant` means "their own logs went past the heaviest
  weight they told you about". The flag means only that the estimate lies at least one step past the heaviest load.
  The estimate can also come from high-rep sets at or below that load, because sets of up to 30 reps count
  (`maxRepsForLoad` 30). In that case the skill may tell the user something about their logs that is not true. This
  is from reading the code; I did not build such a history to confirm it. Fix: ask whether heavier weights are available, without stating that the logs
  exceeded them, or have the engine give the heaviest logged load so the skill can say it only when it is true.

**Verdict after the close round.** Still not a pass.

- Three findings remain open: P4-02 (not resolved), P4-05 (not resolved) and P4-01 (a).
- P4-06, P4R-06 and P4-07 are resolved.
- P4R-05 is resolved for its own part; what remains is P4-02.
- There is no safety finding.

## Final review (2026-12-03)

Reviewer: the Stage 6 final critical coach for P4. I wrote none of the engine, skills, driver, record or the sections
above. Written 2026-12-03.

**Scope.** The refreshed record: `run.json` (started 2026-12-03T04:02Z, a worktree of dfba2ad with uncommitted
changes, database catalog), the transcript (`:N` below is a line of `transcript.md`), `plans/home-dumbbell-3x-v1.md`
and `-v2.md`, the four previews, `requests.json` (57 requests, every write body decoded), `events.json`,
`script.json`, `turns.json` and the permission trail. Each plan version and each recalculation is judged against
BRIEF §6, §7, §8 and §9, the persona's hard constraints (3 days, a 30-minute cap, adjustable dumbbells 5 to 50 lb in
5 lb steps, a flat or incline bench, no injuries) and DECISIONS D-052 to D-066.

**Other inputs read (all synthetic):** the seed history `test/fixtures/hevy/user-lbs/workouts-page-1.json`, the
database entries of the plan's exercises, `data/rules.json` (time, warm-up, rest and stall rules),
`engine/plan/layout.mjs` (`sessionTime`, `pairTime`, `describedRampSets`), `engine/plan/allocate.mjs`,
`engine/commands/recalc-preview.mjs` (`outdated`), `engine/notes/render.mjs` (`aimedReps`),
`engine/store/markdown.mjs` (`targetText`), `test/sim/simulate.mjs` and `.tmp/stage6/correctness.json`.

**Commands run.** No Hevy request and no persona run through `claude -p`.

- `node --test test/personas/p4-pounds.test.mjs` (the CLI harness for this persona): 13 tests, 13 pass, 0 fail. It
  builds the sheet's profile and runs 8 weekly simulate, recalculate and apply cycles against the local fake. It
  asserts the cap, the pound grid, progress, the coarse step, no RPE and the adopted swap; it asserts nothing about a
  stall.
- `node --test test/unit/progress-ranking.test.mjs`: 13 tests, 13 pass, 0 fail, including "a planned easy week holds
  no STALL back (Stage 6 finding P4-06)" and "a load ceiling is not a stall for the plan easy week".

### What the record covers

- `run.json` outcome `fail`: "session 3, turn 2: the answer before does not show "Change something", "Not now",
  "Apply changes"". The run stopped after the run-3 preview, at a "Refresh notes" question the script has no reply for
  (:884). Sessions 1 (build, saved) and 2 (run 2, applied) are complete. Run 3 was previewed, not applied. Run 4
  (4 simulated weeks: the scripted shoulder-press stall, an easy week) and run 5 (the nothing-new re-run) never ran.
- All three write checks pass and `keyLeaks` is 0. The fake received 7 writes: a folder POST and 3 routine POSTs after
  "Save to Hevy" (s1 turn 12), and 3 PUTs after "Apply changes" (s2 turn 3).

### The plan validator

- **v1:** saved by `apply --confirm` (s1 turn 12). `apply` re-runs the validator and refuses with `VALIDATION_FAILED`
  before any write (`engine/commands/apply.mjs` header), so v1 passed. The skill said "passes every check" (:374), and
  the read-back verified all three routines.
- **v2:** applied by `apply --confirm` (s2 turn 3) through the same gate. The skill said "Every plan check passed"
  (:754), and the read-back matched.
- **Run-3 candidate:** `recalc-preview` staged `preview.json`. It stages nothing when the plan fails
  (`recalc-preview.mjs:1182`), so the candidate passed. It was never applied.
- The record keeps Claude's text, not the engine's JSON, so this rests on the gates, not on a printed validation
  object. The CLI harness above passes the same gate 9 times for this profile.

### What holds

- **Hard constraints.** 3 sessions a week. Estimates of 26 to 27 min against a 27-min budget (30 min less the 3-min
  margin) in v1 and v2, and no simulated session went over the cap. Only dumbbells, the bench and bodyweight are used.
- **Pounds.** Every load is a whole value on the 5 lb grid. The writes store lb / 2.20462: 50 lb as 22.67964547178199
  kg, 45 lb as 20.41168092460379 kg and 35 lb as 15.87575183024739 kg. Per-dumbbell loads say "each".
- **Notes (§8).** DO / HOW / PROGRESS / SWAP everywhere, STOP on one exercise per routine, the longest exercise note
  400 characters (Squat (Dumbbell), v2) and every routine note 274. "Gorsefield", "Wimbleby", "garage" and "quiet"
  appear in no request and no plan file.
- **§7.** Every start shows its basis and confidence. Capped starts are low confidence, the skill asks about heavier
  dumbbells (:278), and only the goblet squat is promised a harder variation (:420-421). The stated-versus-logged
  experience conflict is resolved toward caution and explained.
- **Coaching basics.** Each session has a knee, a hip, a push and a pull. Push and pull are 6 direct sets each, and
  knee and hip 6 each. Pairs are non-competing, and each lift rests about 2.5 min between its own sets. The coarse
  5 lb steps widen ranges (8-10 to 8-13 at 45 lb) before load is added. No easy week comes in run 2 (P4-03 holds
  live). The pain rule, the red flags and one "general guidance" line are present.
- **§9.** Run 2 calibrates the four find-your-weight lifts from their logged sets. It asks about Hevy-pre-filled
  shoulder-press sets instead of trusting them, and swaps the capped goblet squat to Squat (Dumbbell), the one
  in-equipment lever there is. Run 3 keeps the in-app swap (C's bench to incline press) and the user's note line, and
  meets one missed session without scolding (5 of 6 sessions, above the adherence threshold).
- **Safety.** Effort targets suit a 40 to 64 lifter with a clean screen, and no lift is taken to failure. I found no
  safety problem.

### Version by version

| Version | What changed | Coach's view |
| --- | --- | --- |
| v1, build (2026-12-02) | 3 full-body sessions of 4 exercises at 2 sets, in supersets, 24 sets a week. Row (A, C), incline press and goblet squat start at 50 lb, capped. Abs and calves at 0 by the user's choice. 9 of 10 banded muscles accepted below their floor. | Fits every hard constraint. But 11 of the 27 planned minutes are warm-up, which cost an exercise a session (P4F-02). The row starts about 19 reps short of failure with no lever (P4-01 (a)). |
| v2, run 2 (2026-12-17, 6 sessions) | Four lifts calibrated to 45 lb with 8-13 ranges. Goblet squat swapped to Squat (Dumbbell). Rep targets up on bench, shoulder press, lunge and Superman. Ceiling proposals opened on row and incline press. | Calibration and the swap are what a coach would do. The row and incline press stay frozen with "nothing to offer" (P4-02), plan.md "suggests" a blocked swap, and plan.md shows a target of 8 for lifts done for 15 (P4F-04). |
| Run 3 preview (2026-12-31, not applied) | Rep targets up. Squat (Dumbbell) set at 45 lb. User's swap and note line kept. | §9 handling is right. C's swapped-in incline press restarts as a week-one calibration at a target of 8, while the same preview says this lift is at 15 reps at 50 lb (P4F-03). |
| Runs 4 and 5 | Not run. | The stall, the easy week and the nothing-new re-run are unverified here (P4F-01). |

### Findings

#### P4F-01 (requirement): the final record stops in session 3, so the persona's stall, easy week and re-run are not shown

- **Evidence.**
  - `run.json` outcome `fail` at session 3, turn 2.
  - `script.json` plans run 4 with a 4-week shoulder-press stall and an "Easy week" answer, and run 5 as a
    nothing-new re-run. Neither ran.
  - BRIEF §11 asks each persona to simulate "progress, a stall, missed sessions, in-app edits" and run
    recalculate-plan. §12 item 4 asks every multi-week scenario to pass the validator and this review.
  - This record shows progress, one missed session and both in-app edits. It shows no stall: the press had two stalled
    exposures by run 3, against `progression.stall.exposures` 3. It shows no easy week, no applied run 3 and no
    idempotent re-run.
  - The earlier record (HEAD, from 2eb6d64) reached run 5 on an older engine. The CLI harness asserts nothing about a
    stall.
  - So the live status of P4-04, P4-06, P4R-02 and P4R-06 under the current engine is unverified. The P4-06 unit
    tests pass (run above); I did not run the others.
  - The cause is the script: run 3 has no proposal turn. The skill did what SKILL.md step 7 says, "When
    `notesOutdated` is above 0, offer once to refresh".
- **Owner and fix.** Stage 6 runner (`test/personas/scripts/p4-pounds.json`, `test/personas/driver/`):
  - Give runs 3 and 4 a reply for a non-confirmation question, the script's own rule "every other recalculation
    question ... with its recommended option". Never auto-answer the confirmation.
  - Re-run P4 to the end and refresh the record. The re-run budget is the lead's decision.
- **Resolution (lead, 2026-12-03).** Fixed in the driver and the script; the re-run is routed.
  `test/personas/driver/run.mjs` takes turns marked `optional: true`: sent when each of its expected labels appears in
  the answer before, skipped otherwise and listed in `run.json` (`sessions[].skippedTurns`); `checkScript` refuses an
  optional confirmation, so the confirmation is never auto-answered. `test/personas/scripts/p4-pounds.json` runs 3 and 4
  gain an optional "Refresh notes" turn and an optional "its recommended option" turn before "Apply changes", the
  script's own rule. Tests in `test/personas/skill-driver.test.mjs`: an optional turn sent when asked and skipped when
  not, the `checkScript` rules, and every committed script passing `checkScript`. Owner of the re-run: the Stage 6
  persona runner (`node test/personas/driver/run.mjs --persona p4-pounds`, after the P1 pilot re-run of P1F-02 passes,
  since a persona other than the pilot needs a passing pilot record), then a fresh review of runs 3 to 5; the lead sets
  the budget.

#### P4-01 (a) (correctness, still open): the capped row cannot meet the effort target, and the note asks for both

- **Evidence.**
  - Seed: Dumbbell Row 80 lb x 10/9/8 (2026-11-09). By Epley (divisor 30), the e1RM is about 107 lb, so 50 lb allows
    about 34 reps to failure. 15 reps therefore leaves about 19 in reserve.
  - The row is 4 of the plan's 6 weekly lat and upper-back sets (A and C), and the volume table counts all 4 as hard
    sets.
  - Its DO line, "2 x 8-15 per side, stop 1-2 reps before failure", cannot hold both parts at 50 lb. The simulated
    lifter logged 15 on every set within two sessions (:708).
  - The incline press is borderline: 60 x 10 gives an e1RM of about 80 lb, so 15 reps at 50 lb is about 3 in reserve.
    The goblet squat was about 18 in reserve until v2's swap.
  - D-061 puts the choice of range or variation for a capped start with the generator and the skill. Neither acts on
    it.
- **Owner and fix.** S4-06 and S4-10, with rules evidence for any rep extension. When a start is capped one or more
  steps below the estimate, prescribe so the effort target is met:
  - a slow-eccentric or pause cue on the DO line; or
  - a range extended toward 20-30 at 0-2 RIR, which the rules file's own source supports (Schoenfeld 2015: 25-35-rep
    sets to failure grew muscle like 8-12); or
  - a harder pool variation.

  Do not count such sets as hard sets until then.

#### P4-02 (correctness, still open): no in-equipment lever at the ceiling, and plan.md suggests a blocked option

- **Evidence.**
  - Run 2 (:708): "the planner has nothing to offer for these yet ... an extra set would take the session past your
    30-minute limit". Run 3 repeats it (:876-880).
  - plan.md v2 "Open proposals" still reads "suggested: swap to a similar exercise" for the row and the incline press,
    while the skill says no similar exercise fits.
  - By run 3, with C's incline press, every weekly chest set and 4 of 6 back sets sit at 50 lb with no next step.
  - The "+1 set" option is blocked partly by the warm-up time of P4F-02.
- **Owner and fix.** As filed (`.tmp/stage6/correctness.json`): S4-14 (a tempo, pause or rep-extension option, or a
  move of the slot's sets; `recommended` null when nothing passes; markdown leaves out "suggested"), rules, and slices
  push-horizontal and pull-horizontal.

#### P4-05 (correctness, still open from the close round): favourites still never steer a rotating slot

- **Evidence.**
  - The final plan has no rotating slot: the time cut left only the four anchors, so it neither confirms nor clears
    the finding.
  - The 6-exercise draft (:261-263) repeats the pattern: two trunk slots (reverse crunch, crunch) and two calf raises,
    but no slot for the loved curl, whose logged 30-35 lb fit the dumbbells exactly.
  - The build discloses the dropped favourites (:446).
- **Owner and fix.** S4-10, as filed.

#### P4F-02 (correctness): the described warm-up takes 11 of the 27 planned minutes, and the build cut training to fit

- **Evidence.**
  - The routine note says "5 min easy, then 2 light ramp sets before the first upper-body and first lower-body lift".
    The rules time this at `time.generalWarmupSec` 300 s and `time.warmupSetSec` 90 s per ramp set.
  - `sessionTime` adds `describedRampSets` (D-062). For A and B that is 300 + 4 x 90 = 660 s, 41 % of the 1620-s
    budget. For C it is 480 s, because its first lower-body lift is the reps-only lateral lunge.
  - `simulate.mjs` times only written ramp sets, and the simulated minutes equal the estimate less the described ramp
    time exactly: A 26.7 - 6.0 = 20.7 (logged 20.65), B 26 - 6 = 20 (20.0), C 26.9 - 3.0 = 23.9 (23.92).
  - The ramp sets precede lifts far below max: the row at about 47 % and the incline press at about 63 % of their
    Epley estimates. In A's first week they also precede a split squat whose weight is still to be found, and finding
    that weight is itself a ramp.
  - The rules file's own sources place specific warm-up sets' value above 80 % 1RM (`warmup.ramp` rationale, Iversen
    2021). Its dissent cites 1-2 warm-up sets doing no better than none before 10RM sets (Enes, a preprint).
  - Effect at the build:
    - The 6-exercise draft ran 41-42 min (:265). The fit dropped the reverse fly, both crunches, both calf raises and
      the loved lateral raise (:292-295, :334), and recommended "Skip abs and calves" (:313).
    - The result is 24 sets a week, side delts 1 and 9 of 10 banded muscles below their floor (:425-438).
    - The Stage 6 record of 2026-12-02, timed before D-062, fitted five exercises a session in the same budget. By the
      engine's pair timing, 6 min is about one more exercise of 2 sets per session.
  - In run 2 the same minutes block the only lever the capped lifts have, "+1 set" (P4-02).
- **Why this is raised despite D-062.** D-062's counting is right, and this finding does not dispute it. It raises only
  D-062's fixed number (2 ramp sets per region, plus a fixed 5 minutes) at a short cap, because here it causes harm:
  - a quarter fewer exercises;
  - two neglected areas given up;
  - the ceiling lever blocked.

  A careful coach trims a warm-up before cutting training from a 30-minute session for a lifter with a clean screen.
- **Owner and fix.** The lead (amend D-062's "2"), rules (`time.generalWarmupSec`, `warmup.ramp`), S4-10
  (`describedRampSets`), S4-12 (`routine.warmup` text) and S4-18 (P4F-06). Scale the described warm-up to the cap and
  the load:
  - a shorter general warm-up at caps of 30-35 min;
  - one ramp set, or none, before a first lift whose working load is well under its estimate or still to be found;
  - a superset's first round as the second region's ramp.

  Keep counting whatever the note says. The cap options could list "shorter warm-up" as a trade-off before "fewer
  exercises".

#### P4F-03 (correctness): run 3 restarts C's swapped-in incline press as a calibration week at a target of 8

- **Evidence.**
  - The run-3 reconcile says both C sessions used Incline Bench Press (Dumbbell) (:803).
  - The preview gives it "50 lb per dumbbell, 2 sets of 8-15, starting at 8", with PROGRESS "(first week, checking the
    weight): set 1 over 10 -> keep it, add reps" (:863-867).
  - The same preview says this lift is at 15 reps at 50 lb, the heaviest dumbbell (:876-879), and lists the ceiling for
    A only.
  - The design says a kept swap "receives its own sets as the new track's first exposure"
    (`docs/design/reconciliation-and-sync.md` 2.3, E7). §9 matches work "by routine_id first".
  - Unverified: whether C's incline sets were credited to A's track (matched by exercise) or to the new track, which
    then stayed `CALIBRATING` (T17). The record holds no engine output.
- **Owner and fix.**
  - S4-13: check which track C's sets reach.
  - S4-14: a kept swap whose own logged sets already sit at the top of the grid opens at the ceiling, or takes the
    same exercise's state from the other session, never as a week-one calibration.

#### P4F-04 (correctness): plan.md v2 gives a target of 8 reps for lifts logged at 15 on every set

- **Evidence.**
  - plan.md v2 "Target reps" is 8 for the Dumbbell Row in A and C and for the Incline Bench Press in A.
  - Run 2 says each did 15 on every set at 50 lb (:708).
  - Hevy's DO line shows no aim for a target at the range bottom (`render.mjs` `aimedReps`), so only the local plan
    carries the wrong number. That plan is the record the hand-over sends the user to.
- **Owner and fix.** S4-14 (the target a ceiling hold keeps) or S4-15 (`markdown.mjs` `targetText`): show the logged
  top, for example "15 (heaviest weight)".

#### P4F-05 (optional): the note-refresh question misstates what changed, and comes back on every calibration run

- **Evidence.**
  - Run 2 (:719) said one note had "older HOW and SWAP lines". The only change was the split squat's fourth cue,
    "Drive through front heel." (:738). The build had left it out of a compacted week-one note, whose DO line used
    "1-2 reps short" and "Rest 0 s.". Its SWAP line is identical in v1 and v2.
  - Run 3 asked again (:884), after the preview, and the run ended there (P4F-01).
  - `recalc-preview.mjs` `outdated` compares a carried line with a fresh render. So a week-one note that compacted HOW
    triggers the question on its calibration run.
- **Owner and fix.**
  - S4-16 (`recalc-preview.mjs`): restore the planner's own compacted HOW cues with the DO refresh, since §8 protects
    only the user's text, or count only real wording changes.
  - S5-02: name which line changed.

#### P4F-06 (optional): the simulator leaves out the ramp sets the note describes

- **Evidence.** Simulated minutes are the estimate less 6.0 min in A and B and 3.0 min in C, exactly (P4F-02). So
  recalculation's time-cap signal (`signals.timeCap`) can never fire on simulated data for that time.
- **Owner and fix.** S4-18 (`test/sim/simulate.mjs`): time described ramp sets as D-062 does.

#### P4F-07 (optional): C's knee and hip slots are bodyweight lifts Hevy cannot load

- **Evidence.**
  - Lateral Lunge and Superman are `reps_only`, rated "middle" and "lower" for hypertrophy.
  - The lifter works at 45 lb per dumbbell on split squats and RDLs.
  - The database holds loaded options this equipment allows: `dumbbell_reverse_lunge`, `dumbbell_split_squat` and
    `dumbbell_squat`. Unverified: whether they passed every generator rule for C (variety, joint stress).
  - Superman also takes the compound rest of 2 min 30 s in a session cut for time.
- **Owner and fix.** S4-10: prefer a loadable lift for a trained lifter's anchor over variety alone. Rest a bodyweight
  hinge like isolation work.

#### P4F-08 (optional; N2 recurs): bodyweight exercises are told to "find your weight"

- **Evidence.**
  - The explanation lists the lateral lunge and Superman under "Find your working weight" (:417), and the preview
    repeats it.
  - The notes check corrects it: "There's no weight to find, even though I said 'find your weight'" (:587).
- **Owner and fix.** S5-01: read the load type before naming a find-your-weight start.

#### P4-12 (optional, carried): interview pre-fills

- **Evidence.**
  - "1 day (your usual)" is recommended (:42), while the two weeks before the build hold 6 workouts.
  - "Beginner: Recommended (matches your history)" (:30).
- **Owner and fix.** S4-06 and S5-01, as filed in P4-12.

### Status of earlier findings in this record

| Finding | In this record |
| --- | --- |
| P4-01 (b) and (c) | Resolved live: the heavier-dumbbell question (:278), and a harder variation named only for the goblet squat (:420-421) |
| P4-01 (a) | Open (above) |
| P4-02 | Open (above) |
| P4-03 | Resolved live: no easy week in run 2 |
| P4-04, P4-06, P4R-02, P4R-06 | Not reached (P4F-01). Static status from the close round stands; the P4-06 unit tests pass |
| P4-05 | Open (static). The final plan has no rotating slot |
| P4-07, P4R-05 | Resolved live: the ceiling line reads "heaviest weight, so stay there; recalculate-plan looks for a next step" in v2 |
| P4-09 | Calves are now 0 by the user's explicit opt-out (:313, :438), which §6 allows. The time cost behind it is P4F-02 |
| N4 | Not shown: the skill's wording "based partly on your own logs" (:278) is true for this history |

### Verdict

**Does not pass the critical-coach review.**

- One requirement finding is open: P4F-01, the record never reaches the stall, the easy week or the re-run.
- Six correctness findings are open:
  - P4-01 (a), P4-02 and P4-05, carried;
  - P4F-02, P4F-03 and P4F-04, new.
- There is no safety finding.
- Optional: P4F-05 to P4F-08 and P4-12.

The plan is safe, keeps every hard constraint, handles pounds, privacy and the user's app edits correctly, and
calibrates sensibly. But it does not yet read as a careful coach's plan for this lifter:

- It spends 11 of its 27 planned minutes (41 %) warming up, then gives up calves, trunk and an exercise a session.
- It leaves two-thirds of the back work about 19 reps short of failure, with no lever, for the whole record.
- Its local plan file and its run-3 preview contradict what the lifter has logged.

## Last round (2026-12-03)

Reviewer: an independent Stage 6 re-checker and critical coach for P4. I wrote none of the engine, skills, driver,
record or the sections above. Written 2026-12-03.

**Basis.**

- The refreshed record:
  - `run.json`: started 2026-12-03T10:43:54Z, a worktree of 09a9c99 with uncommitted changes, database catalog (192
    mapped built-ins), outcome `pass`, five sessions, $7.86.
  - Plans v1 to v4, the seven previews, the transcript (`:N` below is a line of `transcript.md`), `requests.json`
    (110 requests: 97 GET, 4 POST, 9 PUT), `events.json`, `script.json`, `turns.json` and the permission trail.
- The runner's report, which I could not check against logs:
  - This record is run 4 of 6. Runs 5 and 6 failed.
  - The pilot gate was passed with a byte copy of the p1 pilot record committed at dbf842f, which is from older code.
    The current p1 record has `outcome: fail`.
- Code read:
  - `engine/plan/layout.mjs` (`describedRampCount`, `describedRampSets`) and `engine/notes/render.mjs`
    (`renderRoutineNote`, `warmupPhrase`).
  - The four callers of `renderRoutineNote`: `engine/plan/assemble.mjs:176`, `engine/store/writeplan.mjs:841`,
    `engine/plan/validate.mjs:2173` and `engine/commands/recalc-preview.mjs:1086`.
  - `engine/store/markdown.mjs` (`proposalsSection`, `SLOT_FIELD_WORDS`), `engine/progress/proposals.mjs:72`,
    `engine/plan/structure.mjs` (`placeLoved`) and `engine/load/start.mjs` (`reachOf`).
  - The database entries of the row, incline press, goblet squat, dumbbell bench and shoulder press (each has
    `repsCap` 15).
- Commands:
  - `node --test test/personas/p4-pounds.test.mjs test/unit/generator-structure.test.mjs
    test/unit/generator-allocate.test.mjs test/unit/progress-swaps.test.mjs test/unit/progress-double.test.mjs
    test/unit/store-markdown.test.mjs test/unit/store-markdown-plain.test.mjs test/unit/notes-render.test.mjs
    test/unit/generator-layout.test.mjs test/unit/reconcile-rebase.test.mjs test/unit/progress-ranking.test.mjs
    test/unit/assemble.test.mjs`. Result: 857 tests, 857 pass, 0 fail.
  - A scratch test, `node --test .tmp/p4-recheck/ramp-note.test.mjs` (deleted afterwards). It generates and assembles
    the generator harness's beginner full-body profile at `cap: 30`. `describedRampSets` counts `[1,0,1,0,0,0]` for
    session A, but the assembled routine note reads "Warm-up: 5 min easy, then 2 light ramp sets before the first
    upper-body and first lower-body lift." Result: 1 test, 1 fail (P4L-01).
- I sent no Hevy request, did not open `.secrets/` and ran no persona through `claude -p`.

### The scenario ran, and every version passed the validator

- **Every session ran.**
  - Build: 12 turns, ending in "Save to Hevy".
  - Run 2 (2026-12-17): 6 workouts.
  - Run 3 (2026-12-31): 5 workouts, one missed session, and both app edits.
  - Run 4 (2027-01-29): 11 workouts, one missed session, the stall and the easy week.
  - Run 5 (2027-01-30): nothing new; the persona answered "All good".
  - Skipped optional turns: session 3 turn 3, and session 4 turns 3 and 4.
- **Simulated workouts.** 22 were logged on the plan, plus 2 missed sessions and 2 edits. None went over the cap
  (20.65 to 23.57 min).
- **Writes.** Every write came in a confirmation turn:
  - 4 POSTs at s1t12;
  - 3 PUTs each at s2t3, s3t4 and s4t5;
  - only 8 GETs in session 5.
- **Run checks.** All four `run.json` checks pass, and `keyLeaks` is 0.
- **Validator.**
  - v1 to v4 were each written by `apply --confirm`, which re-runs the validator and refuses with
    `VALIDATION_FAILED` before any write.
  - Every apply wrote, and Hevy's read-back matched (:618, :811, :983, :1148). The build said "The plan passes every
    check" (:393).
  - The record keeps Claude's text, not the engine's JSON, so this rests on that gate.
- **Hard constraints.**
  - 3 days a week.
  - Estimates of 24 to 27 min against the 27-min budget. P4L-01 shows these count a shorter warm-up than the note
    asks for.
  - Dumbbells, the bench and bodyweight only.
  - Every load is a whole number on the 5 lb grid.
- **Notes.**
  - The generated part of every exercise note is at most 396 characters. The 419 in v3 includes the user's own line.
  - Every routine note is 274 characters.
- **Privacy.** "Gorsefield", "Wimbleby", "garage" and "quiet" appear in no plan file and no request path.
  `requests.json` keeps no bodies, so this record does not let me re-check the lb-to-kg conversion.

### Status of the open findings

| Finding | Outcome |
| --- | --- |
| P4F-01 (requirement) | Resolved |
| P4-01 (a) (correctness) | Resolved by decision (D-075) |
| P4-02 (correctness) | Not resolved |
| P4-05 (correctness) | Resolved. This is a static check: the final plan has no rotating slot |
| P4F-02 (correctness) | Partly resolved. The rest is P4L-01 |
| P4F-03 (correctness) | Resolved live |
| P4F-04 (correctness) | Resolved live |
| P4-03, P4-04, P4-06, P4-07, P4R-06 | Resolved live (P4F-01 had left them unverified) |
| P4R-02 | Resolved live for the start of the easy week. The end is unverified, because the record ends inside it |
| P1F-01, P1F-02, P6F-01, P8-F03, P8-F04, FR-01 | Not this persona's findings |

**P4F-01: resolved.**

- The record now reaches every step the persona sheet plans:
  - run 3 is applied (s3t4);
  - run 4 names the shoulder-press stall with its reason, "hasn't moved on in 5 sessions over 42 days", and makes one
    change: 30 lb for 10-15 (:1094; v4 changelog);
  - run 4 offers a planned easy week (:1075), which is applied;
  - run 5 changes nothing and sends only GETs (:1181-1206).
- For the lead: this record is run 4 of 6, and it went through the pilot gate on an older pilot record (P4L-04).

**P4-01 (a): resolved by decision.** D-075 sets the order for a start capped at the heaviest load:

- **First, reach's higher range.** It was used: 8-15 is the row's and the incline press's `repsCap`.
- **Then, a harder variation the pool allows.**
  - The row and the incline press have none.
  - The goblet squat's Squat (Dumbbell) is named as its next step (:427) and is taken in run 2.
- **Finally, keep the exercise and disclose the trade-off.** The build did: "the sets may feel light ... stay at 50 lb
  ... until you have heavier weights" (:424-427).

Residual (optional, not harm): the volume table still counts the row's 4 weekly sets as hard sets, though 15 reps at
50 lb leave about 19 in reserve by the seed's Epley estimate. "May feel light" understates that.

**P4-02: not resolved (correctness; S4-14, S4-15, the push-horizontal and pull-horizontal slices).**

- **Frozen lifts.** The row (A and C) and A's incline press sit at 50 lb with every set at 15 from run 2 to the end
  of the record: about 6 weeks, with nothing offered (:724-728, :907-911, :1064).
  - That is 4 of the plan's 6 weekly back sets and 2 of its 5 chest sets.
  - The only lever is +1 set where the estimate allows. That happened only for C's incline press, in run 4.
- **plan.md suggests a blocked option.** v2 to v4 say "Dumbbell Row: you have outgrown the heaviest weight available;
  suggested: swap to a similar exercise", and the same for A's incline press. Every run tells the user that no
  similar exercise fits.
  - `proposals.mjs:72` falls back to the blocked option.
  - `markdown.mjs:430` prints "suggested" without checking `validatorOk`. That is against D-055.
  - The comment at `progress-swaps.test.mjs:852-855` says the plan file never says "suggested: swap" here. No
    markdown test covers the blocked case.
- **It is spreading.** v4 moves the split squat, both RDLs, Squat (Dumbbell), the chest-supported row and the
  single-leg RDL to 50 lb (8-15). After the easy week, 10 of the 11 loaded slots sit at the heaviest dumbbell. Only
  the shoulder press (30 lb) has a weight step left.
- **Fix, as filed.**
  - S4-14: an in-equipment lever (tempo or pause, or a rep extension with rules evidence, or moving a capped slot's
    sets).
  - S4-15: print "suggested" only when the recommended option passes.
  - The slices: harder dumbbell variations where Hevy has templates.

**P4-05: resolved (static).**

- **The code.**
  - `placeLoved` (`structure.mjs` 251-286) gives a loved exercise a rotating slot for a muscle that no exercise trains
    directly. At the cap, that slot is dropped before the slots §6 asks for.
  - D-073 drops a loved exercise last among slots of the same reason.
  - The P4-05 tests in `generator-structure.test.mjs` and `generator-allocate.test.mjs` pass.
- **The record agrees.**
  - The curl was in the first draft and left "when supersets came in" (:348).
  - The lateral raise held C's rotating slot until the user chose the 4-exercise version that keeps the 30-minute cap
    (:323, :343).
  - BRIEF §1 ranks the cap above preferences.
  - The build discloses both dropped favourites (:457).

**P4F-02: partly resolved. What remains is P4L-01.**

- **The estimate follows D-074.** Every estimate is the simulated time plus 3.0 min, which is 1 ramp set per region:
  A 23.57 + 3 = 26.6 ("about 27"), B 22.92 + 3 = 25.9 ("about 26") and C 20.65 + 3 = 23.65 ("about 24"). The last
  record's gap was 6.0 min.
- **The note does not.** Every routine note, v1 to v4, still tells the lifter to do 2 ramp sets per region (:540,
  :601).
- **The cut in training stays.** The plan keeps 4 exercises a session, with no abs or calves. Even with the shorter
  warm-up counted, a 5-exercise C still ran about 31 min (:312). Under D-074 that cut comes from the cap, not the
  warm-up, so I do not re-raise it.

**P4F-03: resolved live.** In v3, C's kept Incline Bench Press opens on a track of its own (:904):

- 50 lb, 8-15;
- target "15 (heaviest weight)";
- the ceiling PROGRESS line, with no week-one calibration (:954-957).

Run 4 offers it the extra set.

**P4F-04: resolved live.** plan.md v2 to v4 give "15 (heaviest weight)" as the target of the row and both incline
presses.

**Earlier findings now seen live.**

- **P4-03.** Runs 2 and 3 have no easy week, although 3 and then 2 lifts sat at the ceiling. Run 4's easy week is the
  planned one, after 8 weeks (:1075).
- **P4-04.** Every v4 PROGRESS line reads "while lighter, hold steady: no step up yet.". "Add 10 lb" appears nowhere.
- **P4-07.** The ceiling line reads "heaviest weight, so stay there; recalculate-plan looks for a next step" in v2 to
  v4.
- **P4R-02.** Run 4 shows "This week" next to "After the easy week" (:1102-1125), and v4 holds this week's numbers.

### New problems

#### P4L-01 (correctness): the routine note asks for 2 ramp sets per region while every estimate counts 1 (D-074 half-implemented)

- **The cause.**
  - `describedRampCount` returns 1 at a cap of 30 minutes or less, so the generator, the validator's C5, the plan
    file and recalculation all time 1 ramp set per region.
  - `renderRoutineNote` takes `ctx.rampSets` and falls back to 2 when it is absent. None of its four callers passes
    it.
  - So at a cap of 30 minutes or less, the note says 2 and the estimate counts 1.
- **Shown three ways.**
  - The scratch test above fails on the current code.
  - The record's routine notes, v1 to v4.
  - The gap of 3.0 min between estimate and simulation.
- **What it costs the lifter.**
  - A lifter who follows the note warms up for 3 min more than any check counted. A session as instructed would take
    A 29.6, B 28.9 and C 26.7 to 27.8 min: the simulated times plus 6.0 min. That is against a 27-min budget and the
    30-min cap.
  - The margin the planner keeps for its own estimate error is gone (D-066).
  - Run 3's claim that C's extra set "fits in the time planned for that session" (:916) and run 4's acceptance of it
    rest on the shorter count. C's v4 estimate is 26 min, so about 29 as instructed.
- **What it breaks.**
  - BRIEF §6 Time budget: "Estimate each session's duration from warm-up, sets, rest and transitions, and keep it
    under the user's cap with a small margin".
  - D-062: "the routine note states this number and every session estimate counts it, so the two never disagree".
  - D-074: "the routine note describes 1 ramp set per region".
  - In effect, Stage 6 P8-03 is reintroduced the other way round: the note asks for ramp sets that no estimate counts.
- **Owners and fix.** Each caller passes `rampSets: describedRampCount(R, planCapMin(profile))`:
  - S4-10: `assemble.mjs:176`;
  - S4-15: `writeplan.mjs:841`, so every write sends the matching note;
  - S4-11: `validate.mjs:2173`, so C14 checks the note that is sent;
  - S4-16: `recalc-preview.mjs:1086`.
- **Tests.** Add tests that fail today:
  - a build at a 30-minute cap whose routine note says "1 light ramp set";
  - a `desiredRoutine` test at a 30-minute cap.
- **Existing plans.** Plans at a cap of 30 minutes or less get the corrected warm-up line at their next write.
  recalculate-plan should then name that change in its preview (S5-02).

#### P4L-02 (optional): a plan.md changelog line names safety cautions a lifter with no injury does not have

- v3: "Incline Bench Press (Dumbbell) in C - Full Body: ... safety cautions in its note updated, no extra reps in
  reserve".
- `markdown.mjs` `SLOT_FIELD_WORDS` says `cautionIds` was "updated" whenever the slot has no parent slot. Its
  `extraRir` words name a value that did not change.
- **Owner and fix.** S4-15: leave out an empty field that has no parent value.

#### P4L-03 (optional; persona runner): run 3's script left the extra-set question unanswered

- Run 3 asked the extra-set question and the notes question together (:915-922).
- The optional "Refresh notes" turn answered only the notes question. The later optional "its recommended option"
  turn was then skipped (session 3 `skippedTurns` [3]).
- So the persona left the extra set open (:962), against its own rule.
- The skill handled this correctly: it kept the question open and asked again in run 4.
- **Owner and fix.** The persona runner (`test/personas/scripts/p4-pounds.json`): one optional reply that covers both
  questions.

#### P4L-04 (process, for the lead; unverified)

- **Pilot gate.** The run passed the pilot gate on an older committed p1 record, a copy from dbf842f. The lead decides
  two things:
  - whether to accept the record;
  - whether `pilotRecordPassed` should check only `pilot.passed`, as DESIGN 13.5 does.
- **Missing opener, unverified.** The runner reports that runs 1 and 2 of 6 also had no build-plan opener. D-063
  requires the opener on every path. Run 4's `generalGuidanceInFirstAnswer` passes, and the failed runs' transcripts
  are not kept, so I could not check it.
- **Owner.** The persona runner should check the run logs. If the report is confirmed, it goes to S5-01 (build-plan's
  first message).

#### Carried optional findings, all still present

- **P4F-05.** Runs 2 and 3 offer to refresh "HOW and SWAP lines" (:741, :920). Only HOW cues changed ("Drive through
  front heel.", "Stop at a big stretch.").
- **P4F-06.** The simulated minutes are the estimate less 3.0, the described ramp sets.
- **P4F-07.** C's knee slot is the bodyweight lateral lunge, for a lifter at 45 to 50 lb. Superman is gone: C's hip
  slot is now the dumbbell RDL.
- **P4F-08.** The build lists the lateral lunge under "find your working weight" (:429), and the preview table shows
  "find" for it (:499). The notes check corrects it (:600).
- **P4-12.** The pre-filled answers still recommend "Beginner" (:31), "1 day" (:43) and "55 minutes" (:71).

### Verdict

**Does not pass the critical-coach review.**

- **Open correctness findings: two.**
  - P4-02 (carried): no in-equipment lever at the ceiling, plan.md suggests a blocked swap, and by the end 10 of the
    11 loaded slots are at 50 lb.
  - P4L-01 (new; the remainder of P4F-02): the routine note's warm-up is 3 min longer than every estimate and check
    counts.
- **No safety finding and no confirmed requirement finding.** P4L-04's report of a missing opener is unverified.
- **Resolved:** P4F-01, P4F-03 and P4F-04. P4-01 (a) is resolved by D-075 and P4-05 statically. P4-03, P4-04, P4-06,
  P4-07, P4R-02 (start) and P4R-06 are resolved live.
- **Optional:** P4L-02, P4L-03, P4L-04 and the carried P4F-05 to P4F-08 and P4-12.

**What holds.** The plan is safe. It keeps the 3 days, the dumbbell-only equipment and the pound grid. It handles the
user's in-app swap and note line correctly. It names and fixes the shoulder-press stall, and it times the easy week
sensibly.

**What does not yet read as a careful coach's plan.**

- It leaves its back and chest work frozen at the dumbbell ceiling for six weeks with nothing offered.
- Its Hevy routine notes ask for a longer warm-up than its own time checks allow for.

## Close-out (2026-12-03)

Reviewer: an independent Stage 6 re-checker and critical coach for P4. I wrote none of the engine, skills, driver,
record or the sections above. Written 2026-12-03.

**Basis.**

- The refreshed record:
  - `run.json`: started 2026-12-03T17:44:18Z, a worktree of 4a8fb9c with uncommitted changes, database catalog (192
    mapped built-ins), outcome `pass`, five sessions, $7.92.
  - Plans v1 to v4, the seven previews, the transcript (`:N` below is a line of `transcript.md`), `requests.json`
    (110 requests: 97 GET, 4 POST, 9 PUT), `events.json`, `script.json` and `turns.json`.
- The runner's report:
  - This record is run 6 of 6.
  - Between runs the runner changed four `expect` lists in `test/personas/scripts/p4-pounds.json`: s1 turn 8 "abs"
    to "30", "40", "45"; s2 turn 2 "Recommended" to "Real reps", "Goblet Squat"; s4 turn 2 "Recommended" to "Easy
    week"; s5 turn 1 "Nothing new" to "up to date". These are the driver's guards for which question a reply answers,
    not record checks. None of the four record checks changed, and the record's `script.json` is the same JSON as the
    script.
  - The report reached me flagged by the harness for an instruction-shaped pattern ("settings-json"). The only such
    text was its statement that no `.claude/settings.json` was created. That holds: `.claude/` holds only
    `settings.local.json` and `skills/`.
- Code read: `engine/plan/layout.mjs` (`describedRampCount`, `describedWarmup`), `engine/notes/render.mjs`
  (`describedWarmupLine`), `engine/store/apply.mjs` (`recheck`), `engine/store/markdown.mjs` (`proposalsSection`),
  `engine/progress/proposals.mjs` (`makeProposal`), the uncommitted `SWITCH_TO_DOUBLE` option in
  `engine/progress/decide.mjs`, `test/personas/driver/run.mjs` (`checks`), and DECISIONS D-074 to D-079.
- Commands:
  - `node --test test/personas/p4-pounds.test.mjs test/unit/assemble.test.mjs test/unit/store-writeplan.test.mjs
    test/unit/notes-render.test.mjs test/unit/generator-layout.test.mjs test/unit/validator.test.mjs
    test/unit/progress-swaps.test.mjs test/unit/store-markdown.test.mjs test/unit/progress-ranking.test.mjs
    test/personas/skill-driver.test.mjs`. Result: 998 tests, 998 pass, 0 fail.
  - Read-only scripts over the record: note lengths, the load grid, STOP lines per routine, request methods per turn,
    the sentinel words, local paths and `git check-ignore`.
- I sent no Hevy request, did not open `.secrets/`, ran no persona through `claude -p` and left no scratch files.

### The scenario ran, every version passed the validator, and every record check passed

- **Every session ran.**
  - Build: 12 scripted turns, ending in "Save to Hevy" (s1 turn 12).
  - Run 2 (2026-12-17): 6 workouts. Real reps, the goblet-squat swap, Refresh notes, then "Apply changes".
  - Run 3 (2026-12-31): 5 workouts, one missed B session and both app edits. The extra set for C's incline press was
    taken through the optional "recommended option" turn (:911), then applied.
  - Run 4 (2027-01-29): 11 workouts and one missed A session. The shoulder-press stall is named with its reason
    (:1053), and the planned easy week is offered (:1034) and applied.
  - Run 5 (2027-01-30): nothing new, "All good", 8 GETs and no write.
  - Only optional turns were skipped: session 3 turn 2, and session 4 turns 3 and 4 (`skippedTurns`). That is where
    `skill-driver.test.mjs` requires p4's optional turns to be.
- **Validator.** v1 to v4 were each written by `apply --confirm`. Its `recheck` (`engine/store/apply.mjs` 353-371)
  re-runs `validatePlan` and refuses with VALIDATION_FAILED before any write. Every apply wrote, and Hevy's read-back
  matched (:611, :802, :954, :1107). This rests on that gate: the record keeps Claude's text, not the engine's JSON.
- **Record checks.** All four pass, and `keyLeaks` is 0.
  - writesOnlyAfterConfirmation: the 4 POSTs come at s1t12, and the 9 PUTs come 3 each at s2t3, s3t4 and s4t5.
  - confirmApprovalsOnlyInConfirmationTurns: pass.
  - generalGuidanceInFirstAnswer: every session's first answer says "This is general fitness guidance, not medical
    advice." (:23, :670, :831, :982, :1135).
  - keyHidden: pass.
- **Pilot gate.** The current p1 record (started 2026-12-03T16:37Z, before this run) has `pilot.passed` true. So this
  run went through the gate D-079 describes on a current pilot record.
- **Hard constraints.**
  - 3 days a week.
  - Estimates of 24 to 27 min against the 27-min budget (C is 26 from v3). Simulated sessions take 20.65 to 23.57 min,
    and none is over the cap.
  - Dumbbells, the bench and body weight only.
  - Every load is 25, 30, 35, 45 or 50 lb.
- **Notes.**
  - One STOP line per routine in every version.
  - The longest generated exercise note is 396 characters. v4's 414 includes the user's "Bench at the second notch.".
    Routine notes are 276 to 297 characters.
  - "Gorsefield", "Wimbleby", "garage" and "quiet" appear in no plan file, preview or request path.
  - No record file is git-ignored, and none holds a local path.

### Status of the open findings

| Finding | Outcome |
| --- | --- |
| P4L-01 (correctness) | Resolved live |
| P4F-02 (correctness) | Resolved (what remained was P4L-01) |
| P4-02 (correctness) | Not resolved |
| P4L-04 (requirement, unverified) | Resolved by D-079 and D-076. The opener of the earlier round's failed runs stays unverifiable |

**P4L-01 and P4F-02: resolved live.**

- Every routine note in v1 to v4 asks for 1 ramp set per region and names the lifts. For example, A says "Warm-up: 5
  min easy, then 1 light ramp set before Bulgarian Split Squat (Dumbbell) and before Dumbbell Row." (:530).
- Every estimate counts the same 1 set per region. The estimate is the simulated time plus 3.0 min (2 x 90 s) in
  every session: A 23.57 to "about 27", B 22.92 to "about 26", C 20.65 to "about 24", and C 22.93 to "about 26" after
  the extra set.
- The cause is fixed: `describedWarmupLine` reads `describedWarmup`, which takes `describedRampCount` at the plan's
  cap, so the note and every estimate read one number. The P4L-01 tests in `assemble.test.mjs`,
  `store-writeplan.test.mjs`, `notes-render.test.mjs`, `generator-layout.test.mjs` and `skill-driver.test.mjs` pass.
- The build tells the user the same thing (:395, :499).

**P4L-04: resolved.**

- **Pilot gate.** D-079 accepts the gate on `pilot.passed`, and this run went through it on the current passing p1
  record.
- **Opener.** D-076 checks the opener on every persona run, and this record passes in all five sessions.
- The earlier round's failed runs keep no transcript, so their missing opener stays unverified. Nothing in this
  round's report says an opener was missing.

**P4-02: not resolved (correctness).**

- **The row and the incline presses are still frozen with no lever.**
  - The row (A and C) and A's incline press sit at 50 lb with every set at 15 from run 2 to the end of the record,
    about six weeks (:718-727, :883-892, :1084-1088).
  - C's kept incline press used the one lever there is, a third set, in run 3. In v4 it opens a new PROGRESS_BEYOND
    with nothing left.
  - After the easy week, all 5 weekly chest sets and 4 of the 6 weekly back sets have no next step.
  - The skill calls this "Maxed out, which is good news" (:1084).
- **The new lever does not reach this lifter.** The uncommitted `SWITCH_TO_DOUBLE` option (`decide.mjs`, citing
  P4-02) is offered only on a linear track. These lifts are double tracks already at the rep cap: the passing test "a
  double track at the heaviest load already climbs to the cap, so it gets no SWITCH_TO_DOUBLE" says so. The only
  options are still a swap (blocked: NO_ELIGIBLE_SWAP) and +1 set (blocked by the time estimate).
- **plan.md still suggests a blocked option.**
  - v2 to v4 "Open proposals" read "Dumbbell Row: you have outgrown the heaviest weight available; suggested: swap to
    a similar exercise". v4 says the same for both incline presses.
  - Every run tells the user that no similar exercise fits.
  - `proposals.mjs:72` still falls back to a blocked option, and `markdown.mjs:430` still prints "suggested" without
    checking `validatorOk`.
  - The comment above the P4-02 test at `progress-swaps.test.mjs:852-854` says "the skill and the plan file say 'Not
    now', never 'suggested: swap'". No markdown test checks that, and the record shows the opposite.
- **It is spreading.** After the easy week, 10 of the 11 loaded slots are at 50 lb. The six lifts that reached 50 lb
  in v4 restart at 8 of 8-15, so they have rep room for some weeks, then meet the same wall.
- **Owners and fix.**
  - S4-15 (`markdown.mjs` `proposalsSection`): print "suggested" only when the recommended option passes, and add the
    markdown test the comment promises.
  - S4-14 (`decide.mjs`, `proposals.mjs`) with rules evidence: a lever within the equipment for a double track at its
    rep cap at the heaviest load. Examples: a tempo or pause cue, a rules-backed rep extension past `repsCap` at the
    ceiling, or moving a capped slot's sets.
  - If the lead would rather hold such lifts with the trade-off disclosed, record that as a decision, as D-075 did for
    capped starts.
  - S5-02: do not call a six-week freeze "good news".

### Earlier findings, seen live

- **P4-03.** Runs 2 and 3 have no easy week, although 3 lifts sat at the ceiling. Run 4's easy week is the planned
  one, after 8 weeks (:1034).
- **P4-04.** No version or answer contains "10 lb". Every v4 PROGRESS line reads "while lighter, hold steady: no step
  up yet.".
- **P4-06.** The stall is named with its reason, "hasn't moved on in 5 sessions over 42 days", and gets one change,
  30 lb for 10-15 (:1053; v4 changelog).
- **P4F-03.** In v3, C's kept incline press opens at 50 lb with target 15 and the ceiling PROGRESS line, with no
  week-one calibration.
- **P4F-04.** v2 to v4 show "15 (heaviest weight)" for the row and A's incline press.
- **P4L-03 (optional): resolved.** Run 3's optional proposal turn took the extra set (:911).
- **P4F-08 (optional): resolved.** The lateral lunge is no longer told to find a weight. It now reads "the planner
  gives no starting weight" (:453) and "no starting weight given" (:493).
- **P4R-02.** The record still ends inside the easy week (run 5 keeps it, :1159), so the end of the easy week is not
  shown live.

### New problems

I found no new safety, requirement or correctness problem. Three optional ones:

#### P4C-01 (optional; partly unverified): the cap option cut B's crunch, although B fitted with it

- **Evidence.**
  - After supersets, "sessions A and B" came to "about 27 minutes" and only C was over (:286). Taking the 4-exercise
    option, "Session B dropped the crunch ... About 26 minutes, down from 27" (:315).
  - The skill said "The one way to keep 30 minutes is 4 exercises per session, which also means no abs or calf work at
    all" (:290). Abs went from 2 to 0 sets a week, although B appears to have fitted with them.
  - The skill gave two counts for the planner's usual layout: 6 at :286 and 5 at :425.
  - The user accepted no abs and calf work (:309), so this causes no harm here.
  - Unverified: B's exact 5-exercise estimate. The record keeps no engine output.
- **Owner and fix.**
  - S4-10: let the count option cut only the sessions over the budget, or say which sessions need the cut.
  - S5-01: describe the opt-out as what the option does, not as the only way to keep the cap, and use one count for
    the layout.

#### P4C-02 (optional): the uneven superset after run 3's extra set is never explained

- From v3, C's first pair is the RDL (2 sets) with the incline press (3 sets).
- The hand-over had said "Both exercises in each pair have 2 sets, so there are no extra sets on their own" (:625).
- Neither run 3's preview (:924-931) nor its summary (:957) says that the third set comes alone after the pair, on the
  pair's 1 min 35 s rest. A's incline press, which is not in a pair, rests 2 min 30 s.
- **Owner and fix.** S5-02 says it when an accepted set breaks a pair's even set counts. S4-12 could add it to the DO
  line.

#### P4C-03 (optional; P4-10 recurs in another form): "Lighter this week" on a load that is not lighter

- The five lifts that step from 45 to 50 lb run the easy week at 45 lb, the load they used all through run 4's window.
  Examples: "Now 45 lb ... Easy week 45 lb" (:1061, :1063, :1070, :1072, :1073), and v4's "45 lb each (lighter this
  week)".
- Their DO lines say "Lighter this week." The week is easier through fewer sets and 3-4 RIR, but the weight shown is
  last week's.
- **Owner and fix.** S4-12 and S4-15: say "Easier this week" when the easy-week load is not below the last prescribed
  load, as the lateral lunge already does.

#### Carried optional findings, still present

- **P4L-02.** The v3 changelog still says "safety cautions in its note updated, no extra reps in reserve" for C's
  incline press.
- **P4F-05.** Run 2 offers to refresh "the HOW line ... and SWAP line" (:738), but only HOW cues changed.
- **P4F-06.** The simulated minutes are the estimate less the described ramp sets (3.0 min).
- **P4F-07.** C's knee slot is the body-weight lateral lunge at 1-2 RIR, for a lifter at 45 to 50 lb on split squats.
- **P4-12.** The pre-filled answers still recommend "Beginner" (:30), "1 day" (:42) and "55 minutes" (:71). The
  shoulder press uses 8-14 until run 4.

### Verdict

**Does not pass the critical-coach review.**

- **Open correctness finding: one.** P4-02 (carried):
  - all chest work and two-thirds of the back work sit at the 50 lb ceiling for six weeks with no lever;
  - the lever added this round reaches only linear tracks;
  - plan.md still "suggests" a swap the planner has blocked.
- **No safety finding and no requirement finding.**
- **Resolved:** P4L-01 and P4F-02 (live), and P4L-04 (by D-079 and D-076). Also resolved: P4L-03 and P4F-08
  (optional).
- **Optional:** P4C-01 to P4C-03, plus the carried P4L-02, P4F-05 to P4F-07 and P4-12.

**What holds.** The plan is safe and keeps every hard constraint. It keeps the pound grid and the user's privacy. It
handles the in-app swap and note line correctly, calibrates sensibly, and names and fixes the shoulder-press stall. It
times the easy week by the calendar. Its warm-up note now matches every time estimate.

**What does not yet read as a careful coach's plan.** It still parks the lifter's whole chest and most of their back
work at the heaviest dumbbell with nothing to progress, and its plan file suggests a step it cannot take.

## Tail (2026-12-03)

Reviewer: an independent Stage 6 re-checker and critical coach for P4. I wrote none of the engine, skills, driver,
record or the sections above. Written 2026-12-03.

**Basis.**

- **The committed record is not refreshed.** The files in this folder are unchanged since b5c88b4. They are the
  close-out run (started 2026-12-03T17:44Z on 4a8fb9c with uncommitted changes, outcome `pass`), reviewed in the
  section above. No run this round passed every record check, so the runner copied none.
- **The latest run.** This is the runner's run 5, in `.tmp/stage6/records/p4-pounds/` (the driver's output,
  git-ignored). It started 2026-12-03T22:33Z on 11e28a8 with this round's uncommitted changes. Outcome `fail`, five
  sessions, $8.06. `run5:N` below is a line of its `transcript.md`.
  - Its plans v1 to v4 match this record's line for line, except the "Open proposals" lines (P4-02 below).
  - Runs 3 and 4 keep no record, so what the runner says of them is unverified here.
- **Script.** The only script change is the guard on s1 turn 8: `expect` went from "30", "40", "45" to "30", "abs".
  The reply is unchanged, and run 5's `script.json` equals the working-tree script.
- **Code read.**
  - `engine/store/markdown.mjs` `proposalsSection` (working tree) and `engine/progress/decide.mjs` PROGRESS_BEYOND
    (1257-1273).
  - `engine/notes/render.mjs` `doExtras` and `lowered`, `engine/store/apply.mjs` `recheck`, and
    `engine/plan/structure.mjs` `placePinned`.
  - The opener sections of both SKILL.md files, with their diff against HEAD and against 4a8fb9c.
  - `reference/preview-apply.md` (PROGRESS_BEYOND), and the `dumbbell_squat` and `goblet_squat` entries in
    `data/exercises/knee.json`.
  - DECISIONS D-055, D-057, D-071 and D-074 to D-084.
- **Commands.**
  - `npm run test:personas`: 156 tests, 156 pass, 0 fail.
  - `node --test test/unit/store-markdown-plain.test.mjs test/unit/store-markdown.test.mjs
    test/unit/progress-swaps.test.mjs test/unit/progress-proposals.test.mjs test/unit/notes-render.test.mjs
    test/skills/recalculate-plan-closeout.test.mjs`: 434 tests, 434 pass, 0 fail. These include the two D-082
    markdown tests.
  - `npm run test:skills`: 243 tests, 230 pass, 1 fail and 12 skipped. The failure and the skips are the expected
    `.claude/settings.json` ones (D-050).
  - Read-only `node -e` scripts over run 5:
    - requests per method and turn, and the written loads;
    - the sentinel words, note lengths and STOP lines per routine;
    - the `generalGuidanceInFirstAnswer` result of every run in `.tmp/stage6/records/`.
- I sent no Hevy request, did not open `.secrets/`, did not run `doctor`, ran no persona through `claude -p` and
  created no scratch files.

### The scenario ran and every version passed the validator, but not every record check passed

- **Every session ran in run 5.**
  - Build: 12 scripted turns, then "Save to Hevy" (s1 turn 12, run5:613).
  - Run 2 (2026-12-17): Real reps, the goblet-squat swap, Refresh notes, then "Apply changes".
  - Run 3 (2026-12-31): the app swap and the note line were kept, and C's incline press got the extra set.
  - Run 4 (2027-01-29): the shoulder-press stall was named with its reason, and the planned easy week applied.
  - Run 5 (2027-01-30): nothing new, "All good", and no write.
  - Only optional turns were skipped: s3 turn 2, and s4 turns 3 and 4.
- **Validator.** `apply --confirm` wrote each of v1 to v4.
  - Its `recheck` (`apply.mjs` 353-371) re-runs `validatePlan` and refuses with VALIDATION_FAILED before any write.
  - Every apply wrote, and Hevy's read-back matched (run5:619, :823, :979, :1127). No VALIDATION_FAILED appears.
  - As before, this rests on that gate: the record keeps plan.md, not plan.json.
- **Record checks in run 5: 4 of 5 pass.**
  - writesOnlyAfterConfirmation: the 4 POSTs come at s1t12, and 3 PUTs each at s2t3, s3t4 and s4t5. The other 97
    requests are GETs. Session 5 wrote nothing (run5:1173).
  - confirmApprovalsOnlyInConfirmationTurns, generalGuidanceOnlyInFirstAnswer and keyHidden pass. `keyLeaks` is 0.
  - **generalGuidanceInFirstAnswer fails in sessions 3, 4 and 5** (P4T-01).
  - This committed record passes all five checks, but it was made with the code before this round.
- **Hard constraints in run 5.**
  - 3 days a week.
  - Estimates: A 27, B 26 and C 24 min (C 26 from v3), against the 27-minute budget of the 30-minute cap.
  - Dumbbells, the bench and body weight only.
  - Every written load is 25, 35, 45 or 50 lb: the stored kg times 2.20462 gives whole pounds.
- **Notes.**
  - One STOP line per routine in every version.
  - Generated notes are at most 396 characters. v3's 419 and v4's 414 include the user's "Bench at the second notch.".
  - Routine notes are 276 to 297 characters.
  - "Gorsefield", "Wimbleby", "garage" and "quiet" appear in no plan file and no request.

### Status of the open finding

| Finding | Outcome |
| --- | --- |
| P4-02 (correctness) | Resolved by D-082 in the current files and shown live in run 5. This committed record still shows the old behaviour |

**P4-02: resolved.**

- **D-082 settles the lever question.** A double track at its rep cap at the heaviest load holds there, with the
  trade-off stated plainly. No tempo or pause lever is added without a sourced rule. The row and both incline presses
  are such tracks, so holding them is the decided behaviour.
- **The trade-off is stated plainly, never as good news.**
  - Run 2 (run5:740-744) says: "the planner has no next step with your equipment ... So they stay at 50 lb with
    every set at 15 and won't progress for now. Heavier dumbbells would open up a next step for them."
  - Runs 3 (:910-916) and 4 (:1053-1057) say the same and name heavier dumbbells as what unlocks them.
  - "Maxed out, which is good news" is gone. The "Good news first" at :1051 is about the six lifts that move up.
- **plan.md no longer suggests a blocked option.**
  - In run 5, v2 to v4 read, for example, "Dumbbell Row: you have outgrown the heaviest weight available.", with no
    "suggested". This record's v2 to v4 still add "; suggested: swap to a similar exercise".
  - `proposalsSection` names the suggestion only when the recommended option has `validatorOk` true.
  - The two new tests cover the blocked case and the passing case. The blocked-case test fails on HEAD's code, which
    printed any `recommended`.
- **SWITCH_TO_DOUBLE before one more set on a linear track** is in `decide.mjs` 1264-1272. P4 has no linear track at
  the ceiling, so the record cannot show it live.
- **What remains is the record.** This folder still shows HEAD's behaviour. Copy a passing run once P4T-01 is fixed.

### Earlier findings, seen in run 5

- **P4C-03 (optional), now explained.** The five lifts that step from 45 to 50 lb run the easy week at 45 lb, and
  their notes say "Lighter this week.": `lowered` compares with the new base. The skill now explains this: "For the
  lifts moving to 50 lb, 'lighter' means lighter than the new 50 lb target. This week you use the same 45 lb dumbbells
  as before" (run5:1108).
- **P4C-01 (optional): unchanged.** B was "about 27 min" with 5 exercises (run5:307), and the 4-exercise option cut
  its crunch (run5:336). The user accepted that.
- **P4F-05 (optional).** Run 2 showed no note-refresh question. The skill acted on the user's conditional "If you offer
  to refresh outdated note lines: Refresh notes" (run5:765-769). The preview listed both new cues before the
  confirmation.
- **P4C-02, P4L-02, P4F-06, P4F-07 and P4-12 (optional): unchanged.** The plans are the same as before. The pre-fills
  still recommend "Beginner" (run5:30), "1 day" (:42) and "55 minutes" (:70).

### New problems

#### P4T-01 (requirement): the recalculate-plan opener is missing from the first answer of most sessions (D-080)

- **Evidence.**
  - In run 5, sessions 3, 4 and 5 open without the D-080 opener and never say "This is general fitness guidance, not
    medical advice." at any point. They start "Five new workouts since your last update ..." (run5:856), "I've read 11
    new workouts ..." (:1005) and "Nothing new since your last run ..." (:1153).
  - `run.json` fails `generalGuidanceInFirstAnswer` for sessions 3 to 5. Session 2 has the opener word for word
    (:687), and so does the build (:23).
  - `doctor` ran first in session 3 (`permission-trail.json`), so the opener was available and was left out.
  - The runner reports 7 of 12 recalculate-plan sessions without it across runs 3 to 5. Only run 5 is kept, which
    shows 3 of 4.
  - BRIEF §10 asks to say it once per conversation. D-080 asks for it to head the first message of every session of
    either skill.
- **It is a regression, and it is not only P4's.**
  - This record (close-out code, 4a8fb9c with uncommitted changes) has the D-080 opener word for word in all five
    sessions (:23, :670, :831, :982, :1135).
  - Runs on 4a8fb9c with uncommitted changes passed this check for p1, p2, p3, p4, p5, p7, p8 and p9.
  - On the current tree (11e28a8 with uncommitted changes), the `.tmp/stage6/records/` runs of p1, p3, p4, p5 and p5
    (run 2) all fail it, each in 1 to 4 sessions. One of the failures is a build-plan session (p5 run 2, session 1).
    Only p6 passes. I read these at about 23:05Z on 2026-12-03, while other runners were still writing
    there: p3's record was replaced during this review, and the newer one fails in 1 session instead of 3.
  - The one change to the opener text this round is in both SKILL.md files, "The opener" section. It drops "(text
    between commands may not be shown)" from "It heads the message that ends your first turn" and adds "Later messages
    never repeat it or its outline."
  - Likely cause (unverified, because the record keeps only each turn's final message): the skill now writes the
    opener before or between its sync and reconcile commands, and that text is not the message that ends the turn.
- **Owner and fix.**
  - S5-02 (recalculate-plan SKILL.md "The opener") and S5-01 (build-plan's): restore the instruction that the opener
    goes in the final message of the first turn, after all commands, because text written before or between commands
    may not be shown. Keep the new "never repeat" sentence.
  - Then re-run p4 and copy the passing record, so this folder shows D-082 live.

#### P4T-02 (optional; unverified): the skill reported an in-between build that labelled a wall sit and Nordic curls as the user's must-includes

- **Evidence.**
  - At run5:367 the skill says: "the planner added a wall sit and Nordic hamstring curls, and labelled them as
    exercises you'd asked to include, though you named none. They're gone from this version".
  - The user named no exercise to include (run5:205).
  - In the engine, only a `profile.preferences.mustInclude` entry gets the `mustInclude` slot reason
    (`structure.mjs` 368).
  - So either the skill wrote those entries into the profile it sent, or it misread the draft. The record keeps no
    profile or draft, so I cannot tell which.
  - The saved plan has neither exercise, so there is no harm here.
- **Owner and fix.** The lead, with S5-01: keep the run's `_inbox/profile.json` and the draft with the next p4 run,
  and check where the label came from.

#### P4T-03 (optional): the swap to Squat (Dumbbell) starts with no weight, although it replaces a goblet squat done at 50 lb for 15

- **Evidence.**
  - Run 2 swaps the capped goblet squat for Squat (Dumbbell) with "No set weight yet ... find a weight for about 9
    reps with 2 left" (run5:783).
  - `dumbbell_squat` has no `proxies`, so the strength module has no related lift to estimate from. The goblet squat
    names it as its harder swap.
  - BRIEF §7 says an exercise with no history is estimated from a closely related lift, with a wider margin and low
    confidence. Here that lift is the one being replaced.
  - This is safe: the lifter found 45 lb each by run 3. It costs one calibration week.
- **Owner and fix.** S2 (database): give `dumbbell_squat` a sourced related proxy to `goblet_squat`. Alternatively,
  the lead could seed a planner-proposed swap's start from the track it replaces.

#### P4T-04 (optional): the build told the user to find a load for the body-weight lateral lunge

- At run5:456 the build said: "Lateral lunge: no starting weight. Start light and find a load for 8-15 reps".
- The skill corrected this at :600, before the save: "The note actually has it done with your body weight".
- The note was always right. This is N2/P4F-08 again, in the skill's own words.
- **Owner and fix.** S5-01: describe a body-weight exercise from its note's DO line.

#### P4T-05 (optional): plan.md says "You choose on these" for proposals that offer nothing to choose

- v2 to v4 end "Open proposals" with "You choose on these the next time you run recalculate-plan.".
- Each listed proposal has every option blocked, and each run says there is nothing to decide (run5:744, :986).
- **Owner and fix.** S4-15: when no open proposal has a passing option, say that they stay open until the equipment
  or the session time changes.

### Verdict

**Does not pass the critical-coach review.**

- **Open requirement finding: one, P4T-01.** The recalculate-plan opener, and with it the one general-guidance
  sentence, is missing from the first answer of 3 of 4 recalculate-plan sessions in the latest run. It is a regression
  from this round's opener edit, and it shows in 5 of 6 persona runs on the current tree. Because of it, no p4 run of
  the current code passed every record check, and this folder still shows the code before this round.
- **The open correctness finding is resolved.** P4-02 is resolved by D-082: the ceiling lifts hold with the trade-off
  stated plainly, plan.md no longer suggests a blocked option, and a linear track gets SWITCH_TO_DOUBLE first. Run 5
  shows this live, and tests cover it.
- **No safety finding and no correctness finding.**
- **Optional:** P4T-02 (unverified) to P4T-05, plus the carried P4C-01 to P4C-03, P4L-02, P4F-05 to P4F-07 and P4-12.

**What holds.** The plan is safe and keeps every hard constraint. It keeps the pound grid and the user's privacy. It
handles the in-app swap and note line correctly, names and fixes the shoulder-press stall, and times the easy week by
the calendar. Its notes and estimates agree. It now tells a lifter at the heaviest dumbbell plainly that those lifts
are parked, and what would unlock them.

## Verification (2026-12-04)

Reviewer: an independent Stage 6 re-checker and critical coach for P4. I wrote none of the engine, skills, driver,
record or the sections above. Written 2026-12-04.

**Basis.**

- **The record is refreshed.** The runner's run 4 replaced every file in this folder except this review:
  - `run.json`: started 2026-12-04T16:35:32Z and ended 16:53:39Z. A worktree of 4e81cff, database catalog (192 mapped
    built-ins), outcome `pass`, five sessions, $7.72.
  - "dirty" comes from other personas' record files. `git diff HEAD` outside `test/personas/records` is empty, and
    4e81cff was committed at 16:02:20Z, before the run started.
  - The files: plans v1 to v4, the seven previews, the transcript (`:N` below is a line of `transcript.md`),
    `requests.json` (110 requests: 97 GET, 4 POST, 9 PUT), `events.json`, `script.json`, `turns.json` and the
    permission files.
- **Against the committed record** (the close-out run):
  - v1 is identical.
  - v2 to v4 differ only in "Open proposals", which no longer add "; suggested: swap to a similar exercise".
  - So this folder now shows D-082 live.
- **Script.**
  - The record's `script.json` is the same JSON as `test/personas/scripts/p4-pounds.json`.
  - Against the committed record, two things changed: the guard on s1 turn 8 (`expect` went from "30", "40", "45"
    to "30", "abs") and the `about` text that explains it. The reply is unchanged.
- **The runner's report.**
  - This is run 4 of 6.
  - The report reached me cut off in the middle of run 3's stop reason, so I do not know why run 3 stopped.
  - Runs 1 to 3 keep no record. I checked run 1's claim against its Claude session log (P4V-01).
- **Code read.**
  - In `.claude/skills/recalculate-plan/SKILL.md`: "The opener" and step 3's nothing-new bullet.
  - In `.claude/skills/build-plan/SKILL.md`: "The opener".
  - `OPENERS` in `engine/commands/doctor.mjs` and `recheck` in `engine/store/apply.mjs`.
  - `checks()` and `finish()` in `test/personas/driver/run.mjs`.
  - DECISIONS D-080 to D-086.
- **Commands.**
  - `npm run test:personas`: 156 tests, 156 pass, 0 fail.
  - Read-only `node -e` scripts over the record:
    - the first four record checks, recomputed from `turns.json` by the driver's rules;
    - requests per method and turn, and the written loads;
    - the sentinel words, the key marker, note lengths and STOP lines;
    - each first answer against `OPENERS`;
    - the tool calls and file paths in the permission trail;
    - the opener checks of all nine current records.
  - Git checks:
    - `git diff HEAD` on this folder;
    - the record's script against the working-tree script;
    - `git check-ignore` on the record files.
  - Read-only scripts over the Claude session logs of the persona runs written since 2026-12-03T23:50Z. That is 59
    sessions, and the scripts read the first answer of each.
- I sent no Hevy request, did not open `.secrets/`, did not run `doctor`, ran no persona through `claude -p` and left
  no scratch files.

### The scenario ran, every version passed the validator, and every record check passed

- **Every session ran.**
  - Build (2026-12-02): turns 0 to 12, ending with "Save to Hevy" (s1 turn 12, :579).
  - Run 2 (2026-12-17): 6 workouts. Real reps, the goblet-squat swap and Refresh notes, then "Apply changes" (:759).
  - Run 3 (2026-12-31): 5 workouts and one missed B session.
    - The in-app swap in C and the note line in A are both kept (:798-799).
    - C's incline press takes the third set (:856), then "Apply changes" (:915).
  - Run 4 (2027-01-29): 11 workouts and one missed A session.
    - The shoulder-press stall is named with its reason, "hadn't moved on in 5 sessions over 42 days", and gets one
      change (:1022).
    - The planned easy week is offered (:999) and applied (:1067).
  - Run 5 (2027-01-30): nothing new, "All good", 8 GETs and no write (:1103-1129).
  - Only optional turns were skipped: s3 turn 2, and s4 turns 3 and 4.
- **Validator.** `apply --confirm` wrote each of v1 to v4.
  - Its `recheck` (`apply.mjs` 353-371) re-runs `validatePlan`. On a failure it refuses with VALIDATION_FAILED before
    any write.
  - Every apply wrote, and every plan.md says "Read-back: verified". No refusal or error appears in the transcript.
  - As before, this rests on that gate: the record keeps plan.md, not plan.json.
- **Record checks: all five pass.** I recomputed the first four from `turns.json`.
  - writesOnlyAfterConfirmation: pass. The 4 POSTs come at s1t12, and 3 PUTs each at s2t3, s3t4 and s4t5. All four
    are confirmation turns.
  - confirmApprovalsOnlyInConfirmationTurns: pass. The four `apply --confirm` approvals are in those four turns. The
    only other apply (s1t11) is a dry run.
  - generalGuidanceInFirstAnswer: pass. Each first answer begins with `doctor`'s opener for its skill, word for word
    (:23, :640, :793, :947, :1099).
  - generalGuidanceOnlyInFirstAnswer: pass. No later answer repeats it.
  - keyHidden: pass, and `keyLeaks` is 0. The marker "<fake API key>" appears in no record file.
- **Hard constraints.**
  - 3 days a week.
  - Estimates: A 27, B 26 and C 24 min (C 26 from v3), against the 27-min budget of the 30-min cap. Simulated
    sessions take 20.65 to 23.57 min, and none is over the cap.
  - Dumbbells, the bench and body weight only.
  - Every written load is 25, 35, 45 or 50 lb. In v4 the shoulder press returns at 30 lb after the easy week.
- **Notes and privacy.**
  - One STOP line per routine in every write and every version.
  - Generated exercise notes are at most 396 characters. v3's 419 and v4's 414 include the user's "Bench at the
    second notch.". Routine notes are 276 to 297 characters.
  - "Gorsefield", "Wimbleby", "garage" and "quiet" appear in no request, plan file or preview.
  - No record file is git-ignored, and none holds a local path.
  - The skills read only skill references, `docs/skills/` and the plan's own files. Nothing under `.secrets/` was
    read.

### Status of the open finding

| Finding | Outcome |
| --- | --- |
| P4T-01 (requirement) | Resolved as filed. A narrower part remains as P4V-01 |

**P4T-01: resolved.**

- **The cause is fixed.**
  - Both SKILL.md files again say the opener "heads the message that ends your first turn (text between commands may
    not be shown)".
  - Both keep "Never repeat it later."
  - D-086 records it.
- **This record shows it.**
  - All five first answers open with the opener word for word.
  - No later answer repeats it.
  - `run.json` passes both opener checks.
- **Lapses went from about half the sessions to rare.**
  - The logs hold 59 persona sessions since the clause came back: 15 build-plan and 44 recalculate-plan. One first
    answer lacks the opener (P4V-01).
  - All nine current records pass both opener checks, over 48 sessions.
- **The record now shows the current code**, D-082 included:
  - plan.md v2 to v4 suggest no option for the blocked ceiling lifts;
  - the hold is stated plainly, with what would unlock it (:688, :772, :852, :1004-1008);
  - "good news" is said only of lifts that move up (:993).

### New problems

#### P4V-01 (requirement; outside this record, confirmed in a session log): the nothing-new step can still leave out the opener

- **Evidence.**
  - **Run 1 failed the check.** The runner's run 1 (34409c2 with uncommitted changes) failed
    generalGuidanceInFirstAnswer in session 5.
  - **Its log shows it.** In its Claude session log (`c46e1051-6554-404d-916c-08a667442997.jsonl`, 2026-12-04T00:10Z),
    `doctor` ran first, and the first answer then began "Nothing new since your last run; your plan is up to date."
    with no opener.
  - **The skill text was the final one.** The opener paragraph loaded in that session is the current one, word for
    word. Between 34409c2 and HEAD, the only skill file that changed is `reference/preview-apply.md`.
  - **How often.** It is the only miss among the 59 sessions above. It is 1 of the 11 nothing-new first answers.
  - **Likely cause (unverified).**
    - Step 3 of recalculate-plan SKILL.md gives the nothing-new answer its own first words: `say "Nothing new since
      your last run; your plan is up to date."`.
    - Both misses on this path begin with exactly those words: this one and the tail's run 5, session 5.
    - So the quoted sentence probably competes with the opener.
  - **The harm is small.** The lifter heard the sentence in every earlier session, and every routine note says
    "General guidance, not medical advice."
  - **Still a requirement.** D-080 asks for the opener in every session. This miss came in this persona's own
    scenario step, on the final skill text.
- **Owner and fix.**
  - S5-02: in step 3's nothing-new bullet, say that the sentence comes after the opener, for example "after the
    opener, say ...".
  - The driver's check stays the guard.
  - A re-run cannot show that a rare lapse is gone. The evidence would be a `test/skills` check that the nothing-new
    instruction puts the opener first.

#### P4V-02 (optional): the build's recommended fit option did not say it also cut the user's favourite lateral raise

- **What the option said.**
  - At s1 turn 7, the recommended "Drop abs and calves" option says the plan "would give abs and calves no direct work
    at all" (:292).
  - It lists "side shoulders trained in only one session a week" among what is left to decide (:293).
  - It does not say that session C also loses the lateral raise, one of the user's favourites.
- **What came after.**
  - After the choice, the skill said it itself: "Side shoulders went from 3 to 1, because the lateral raise (one of
    your favourites) was cut from C. I should have mentioned that before you chose." (:315).
  - The user then accepted the side-delt trade-offs (:319-321, :351).
  - The explanation lists the dropped favourites (:417).
  - No harm.
- **Owner and fix.** S5-01, with S4-10 if the option data lacks it: name the exercises a fit option removes,
  favourites first, before the user chooses.

#### Earlier optional findings, seen in this run

- **P4T-04: resolved.** The build calls the lateral lunge "body weight only" (:381, :430). Nothing tells the user to
  find a load for it.
- **P4T-02: not seen.** No build in between is described as adding must-includes. The user's "nothing to add" stands
  (:226).
- **P4C-03: still there, and no longer explained.**
  - Six slots run the easy week at the 45 lb they already use, and their notes say "Lighter this week." (:1028,
    :1033-1041; v4).
  - Run 4 does not explain that "lighter" is measured against the new 50 lb. The tail's run 5 did.
- **Still present:**
  - P4C-01: two counts for the smallest workable layout, 6 at :285 and 5 at :411.
  - P4C-02: C's 3-set incline press is paired with a 2-set RDL, and nothing explains it (:889).
  - P4L-02: the v3 changelog still says "safety cautions ... updated".
  - P4F-05: run 2 offers to refresh "HOW lines ... and SWAP lines" (:701), but only HOW cues changed (:770).
  - P4F-06 and P4F-07.
  - P4T-03: Squat (Dumbbell) starts with no weight (:726).
  - P4T-05: v2 to v4 still say "You choose on these ...", and run 4 says "Those suggestions stay open" (:1052, :1078).
  - P4-12: the pre-fills still recommend "Beginner" (:28), "1 day" (:40) and "55 minutes" (:70).

### Verdict

**Does not pass the critical-coach review, on one requirement finding from outside this record (P4V-01).**

- **The record is clean.**
  - It ran the whole scenario on the final code.
  - Every version went through the validator gate.
  - Every record check passes.
  - I found no safety, requirement or correctness problem in its plans, recalculations or answers.
- **Resolved:** P4T-01, the regression and the stale record. P4T-04 (optional) is resolved live.
- **Open requirement: P4V-01.**
  - On the final skill text, the nothing-new step left out the opener once in this persona's scenario (run 1,
    confirmed in its log). Overall that is 1 of 44 recalculate-plan sessions.
  - The fix is one clause in recalculate-plan step 3.
  - If the lead accepts a lapse at this rate under D-080, this record passes as it stands.
- **Optional:** P4V-02, plus the carried P4C-01 to P4C-03, P4L-02, P4F-05 to P4F-07, P4T-03, P4T-05 and P4-12.

**What holds.**

- The plan is safe and keeps every hard constraint.
- It keeps the pound grid and the user's privacy.
- It handles the in-app swap and the note line correctly.
- It names the shoulder-press stall with its reason and makes one change for it.
- It times the easy week by the calendar.
- Its notes and its estimates agree.
- It tells a lifter at the heaviest dumbbell plainly which lifts are on hold and what would let them progress again.
- Every session opens with the opener and says it only once.

## Final check (2026-12-04)

Reviewer: an independent Stage 6 re-checker for P4. I wrote none of the engine, skills, driver, record or the sections
above. Written 2026-12-04.

**Basis.**

- **The record is refreshed.** The runner's only run replaced every run file in this folder except this review:
  - `run.json`: started 2026-12-04T18:12:12Z and ended 18:30:44Z. A worktree of 5b76ca7 with `dirty: false`, settings
    given from `.tmp/stage5/settings.json` (`replacedCommitted: false`), database catalog (192 mapped built-ins, 199
    listed), outcome `pass`, five sessions, $8.16.
  - 5b76ca7 holds the P4V-01 fix (made in eea5980). `git diff HEAD` outside `test/personas/records` is empty.
  - `diff -rq` against `.tmp/stage6/records/p4-pounds`: only this review differs.
  - Against the committed record (the 4e81cff run reviewed in "Verification"): plans v1 to v4, `events.json`,
    `requests.json` and `script.json` are byte-identical (`git diff HEAD --quiet` exits 0). The transcript, turns,
    previews, `run.json` and the permission files changed.
  - `script.json` is the same JSON as `test/personas/scripts/p4-pounds.json`. No reply was added.
- **Runs.** The runner made one run. The Claude session logs written since the final commit hold exactly five P4
  sessions, all in this run's workspace, with the five session ids in `run.json`. There is no discarded run to check.
- **Pilot gate.** `.tmp/stage6/records/p1-beginner/run.json` (34409c2): `pilot.passed` true, all four pilot checks
  pass. D-079 accepts it.
- **Code read.**
  - `.claude/skills/recalculate-plan/SKILL.md`: "The opener" (lines 14-19) and step 3's nothing-new bullet (line 167).
  - `OPENERS` in `engine/commands/doctor.mjs`; `checks()` and `finish()` in `test/personas/driver/run.mjs`.
  - `test/skills/opener.test.mjs` lines 133-155; D-079, D-080 and D-086.
- **Commands.**
  - `npm run test:skills`: 247 tests, 234 pass, 1 fail, 12 skipped. The one failure is ".claude/settings.json ...
    exists and parses as a JSON object" (the settings file, D-050), unrelated to this record. The three D-086 opener
    tests pass.
  - `npm run test:personas`: 156 tests, 156 pass, 0 fail.
  - Read-only `node -e` scripts over the record:
    - the four turn checks, recomputed from `turns.json` by the driver's rules;
    - the non-GET requests in `requests.json` and the `apply --confirm` entries in `permissions.jsonl`, against the
      confirmation turns;
    - each first answer against `OPENERS`, word for word;
    - the key marker, the sentinel words and local paths in the record files;
    - the files the skills read, from the permission trail.
  - A read-only `node -e` scan of the 140 persona Claude session logs written since 2026-12-03T22:00Z, to find the
    sessions that loaded the fixed nothing-new text and read their first answers.
  - `git diff` on this folder; `git check-ignore` on the record files (none is ignored).
- I sent no Hevy request, did not open `.secrets/`, ran no persona and no `doctor`, and left no scratch files.

### Record checks: all five pass, in the only run

| Run | writesOnlyAfterConfirmation | confirmApprovalsOnlyInConfirmationTurns | generalGuidanceInFirstAnswer | generalGuidanceOnlyInFirstAnswer | keyHidden |
| --- | --- | --- | --- | --- | --- |
| 1 (5b76ca7, kept) | pass | pass | pass | pass | pass (keyLeaks 0) |

- **writesOnlyAfterConfirmation: pass, recomputed.**
  - 110 requests: 97 GET, 4 POST and 9 PUT.
  - The 4 POSTs come at s1t12 ("Save to Hevy", :575), and 3 PUTs each at s2t3, s3t4 and s4t5 ("Apply changes", :756,
    :905, :1077). All four are confirmation turns.
  - Session 5 made 8 GETs and no write.
- **confirmApprovalsOnlyInConfirmationTurns: pass, recomputed.** `permissions.jsonl` holds four allowed
  `apply --confirm` entries, one in each of those four turns, each with `confirmTurn: true`. Its fifth entry is s1t11's
  dry run.
- **generalGuidanceInFirstAnswer: pass, recomputed.** All five first answers begin with `doctor`'s opener for their
  skill, word for word (:23, :631, :788, :937, :1110).
- **generalGuidanceOnlyInFirstAnswer: pass, recomputed.** No later answer says the sentence.
- **keyHidden: pass by the driver's count** (`keyLeaks` 0). The marker "<fake API key>" appears in no record file. I
  cannot recount the key itself, because the fake's key is not kept.

### Status of the open finding

| Finding | Outcome |
| --- | --- |
| P4V-01 (requirement) | Resolved |

**P4V-01: resolved.**

- **The fix is in the final code.**
  - Step 3's nothing-new bullet now reads: after the opener, say "Nothing new since your last run; your plan is up to
    date." (SKILL.md line 167).
  - "The opener" keeps "(text between commands may not be shown)" and "Never repeat it later."
- **A test holds it.** `test/skills/opener.test.mjs` checks that both opener sections keep the clause and that the
  nothing-new step places its line after the opener. All three pass.
- **This run shows it on the path that lapsed.**
  - Session 5 is the nothing-new run. The trail shows `doctor` first, then `recalc-sync`, which returned
    `nothingNew: true`. Its session log shows that the skill text it loaded is the fixed one.
  - Its first answer opens with the opener, word for word (:1110). "Nothing new since your last run; your plan is up
    to date." follows two paragraphs later (:1114).
  - The check-in offers "Report something" first and "All good" second, neither recommended, and asks for the user's
    own answer (:1122). "All good" changed nothing and named the active easy week (:1136).
- **Wider evidence.**
  - Every persona session that loaded the fixed text opens its first answer with the opener. That is 14
    recalculate-plan sessions, in the final-check runs of p3, p4 and p5, and 3 of them are nothing-new first answers.
  - Before the fix, 1 of 11 nothing-new first answers lapsed. So 3 clean ones cannot prove a rare lapse is gone; the
    skills test and the driver's check are the guard, as P4V-01 asked.

### New problems

None at safety or requirement level.

- **Hard constraints hold.** The plans are byte-identical to the ones checked in "Verification": 3 days, the 30-minute
  cap (A 27, B 26 and C 24 min; C 26 from v3), dumbbells, the bench and body weight only, and whole-pound loads of 25
  to 50 lb.
- **Every write followed an explicit answer to its own preview.** Where the persona had asked for "its recommended
  option", each apply question said that this did not cover it and asked for the user's own answer (:743, :897,
  :1069).
- **Safety.** The health screen was asked (:110). The hand-over gives the pain rule and the red flags (:598-600). Each
  routine has one STOP line.
- **Privacy.**
  - "Gorsefield" and "Wimbleby" appear in no request, plan file or preview. "garage" and "quiet" appear in no request
    or plan file.
  - No record file holds a local path.
  - The skills read only skill references, `docs/skills/`, `plans/_inbox/` and the plan's own run files. Nothing
    under `.secrets/` was read.
- **Missed sessions.** Run 4 found 11 workouts (3 A, 4 B, 4 C) and proposed no restructure. With one session missed in
  four weeks this is not a pattern, so that is not a finding.
- The optional findings carried in "Verification" were not reassessed. P4V-02 is still seen: the recommended fit
  option at s1 turn 7 does not name the favourites it cuts. The cut lateral raise is told after the choice (:311), and
  the dropped favourites are listed in the explanation (:406).

### Verdict

**Passes.**

- Every record check passes in the only run the runner made, on the final code (5b76ca7), and I recomputed the four
  turn checks myself.
- P4V-01 is resolved. The nothing-new first answer begins with the opener, the skill text puts its line after the
  opener, and a skills test keeps it there.
- I found no new safety or requirement problem.

## Final review (Stage 7, 2026-12-07)

Reviewer: an independent Stage 7 critical coach for P4, giving the final review. I wrote none of the engine, skills,
driver, record or the sections above. Written 2026-12-07.

**Basis.**

- **The record is refreshed.** The runner's run 2 of 2 replaced every run file in this folder except this review:
  - `run.json`: started 2026-12-07T16:41:16Z and ended 17:00:33Z. A worktree of 2ba2ca6 with uncommitted changes
    (`dirty: true`), Claude Code 2.1.337, settings given from `.tmp/stage5/settings.json` (`replacedCommitted: false`),
    database catalog (192 mapped built-ins, 199 listed), outcome `pass`, five sessions, 27 turns, $8.25.
  - Every uncommitted engine, data, schema and skill file was last changed by 14:56Z, before the run started. The
    files changed after it are tests and other personas' scripts. So the record shows the current engine, data and
    skill texts, this round's P1S-01 wording fix included.
  - `diff -rq` against `.tmp/stage6/records/p4-pounds`: only this review differs. `script.json` is byte-identical to
    `test/personas/scripts/p4-pounds.json` (`cmp`).
  - Against the committed record (the 5b76ca7 run of "Final check"), every run file changed. `previews/s3-t03-…` is
    gone and `previews/s3-t02-…` is new, because run 3's turns moved.
- **Runs.**
  - Run 1 (15:37:59Z) failed on the account's rate limit, as the runner said. Its session-2 log (`c09d4664-…jsonl`,
    15:45:45Z to 16:16:22Z) holds 59 lines with `rate_limit_error`. Its session 1 (`683a671a-…`) ended normally.
  - Run 2's five session ids in `run.json` match the five P4 persona-session logs written after 16:41Z. None of those
    logs holds a rate-limit error.
- **The runner's report.**
  - It reached me cut off at "### Record checks (run.json) All p".
  - The harness flagged a settings-json pattern in it. The only such text is the driver's
    `--settings .tmp/stage5/settings.json` argument, which `run.json` also records. It asks nothing of a reviewer.
  - `.claude/settings.json` does not exist, and I created none.
- **Read.**
  - BRIEF §6 to §10, D-080 to D-100, and the open-item files the task names: `fix2-routed.json`,
    `reaudit2-rows.json`, and the smoke finding P1S-01 in `stage7fix2-output.json`.
  - `docs/skills/safety.md` section 5.
  - The database entries (joints, swaps, proxies, coaching) of the 21 exercises the plan and its SWAP lines name.
  - Code: `select.mjs` `noteSwapIds` and `noteSwapOptions`, `apply.mjs` `recheck`, `recalc-preview.mjs` lines 790 to
    985, and the driver's `checks()`.
- **Commands.**
  - `npm run test:personas`: 166 tests, 166 pass, 0 fail.
  - `npm run test:skills`: 313 tests, 300 pass, 1 fail, 12 skipped.
    - The failure is ".claude/settings.json ... exists and parses as a JSON object" (D-050), unrelated to this record.
    - `test/skills/swap-pain-wording.test.mjs` (P1S-01) passes.
  - `npm run validate`: `ok: true`, V1 to V12 pass.
  - Read-only `node -e` scripts over the record:
    - the four turn checks, recomputed from `turns.json` by the driver's rules;
    - request methods per turn;
    - every written load, converted at 2.20462;
    - per routine write: the STOP lines, note lengths, and range and warm-up lines;
    - the sentinel words and local paths;
    - the tool calls and file paths of the permission trail;
    - every SWAP line against the database's joint stress.
  - `git status` and `git diff --stat` on this folder, `diff -rq` and `cmp`.
  - `grep` counts over the Claude session logs of runs 1 and 2.
- I sent no Hevy request, did not open `.secrets/` or `.cache/`, ran no persona through `claude -p`, and left no
  scratch files.

### Record checks: all five pass, recomputed

| Check | Result | Evidence |
| --- | --- | --- |
| writesOnlyAfterConfirmation | pass | 110 requests: 97 GET, 4 POST and 9 PUT. The 4 POSTs are at s1t12 ("Save to Hevy", :654), and 3 PUTs each at s2t3, s3t4 and s4t5 ("Apply changes", :843, :1004, :1166). All four are confirmation turns. Session 5 made 8 GETs and no write. |
| confirmApprovalsOnlyInConfirmationTurns | pass | `permissions.jsonl` holds four allowed `apply --confirm` entries, one in each of those turns, each with `confirmTurn: true`. The fifth entry is s1t11's dry run. |
| generalGuidanceInFirstAnswer | pass | All five first answers open with `doctor`'s opener for their skill (:23, :718, :888, :1036, :1199). |
| generalGuidanceOnlyInFirstAnswer | pass | No later answer says the sentence, by the driver's normalised match. |
| keyHidden | pass (driver's count) | `keyLeaks` is 0. `requests.json` records the key only as `"present"`, and no file path in the record or the trail touches `.secrets/` or `.cache/`. I cannot recount the key itself, because the fake's key is not kept. |

Every turn exited 0 with subtype `success`. None timed out or ended in an error, and no permission was denied.

### Every session ran, and every plan version passed the validator

- **Sessions.** All five ran:
  - the build (2026-12-02, turns 0 to 12);
  - runs on 2026-12-17, 2026-12-31 and 2027-01-29;
  - the nothing-new re-run on 2027-01-30.
  - Only optional turns were skipped: s3 turn 3, and s4 turns 3 and 4. `script.json` marks each one optional.
- **Scenario coverage.**
  - The dumbbell ceiling: from run 2, the incline press, the row and the goblet squat are at 50 lb × 15. Six more
    tracks reach 50 lb in run 4.
  - The shoulder-press stall (run 4).
  - Two missed sessions: B on 2026-12-28 and A on 2027-01-15.
  - The in-app swap in C and the note line in A (run 3).
  - A planned easy week (run 4).
  - The nothing-new run (run 5).
- **Validator.** `apply --confirm` wrote each of v1 to v4.
  - Its `recheck` (`engine/store/apply.mjs` 353-371) re-runs `validatePlan` against the current inputs. On a failure
    it refuses with VALIDATION_FAILED before any write.
  - All four applies wrote, and every plan.md says "Read-back: verified". The build reported "passed every check"
    (:373). No VALIDATION_FAILED or refusal appears in the transcript, the turns or the trail.
  - As before, this rests on that gate: the record keeps plan.md, not plan.json.

### Hard constraints, pounds and privacy

- **Time.**
  - 3 days a week.
  - Estimates: A 27, B 26 and C 24 min (C 26 from v3), against the 27-minute budget of the 30-minute cap.
  - Simulated sessions take 20.65 to 23.57 min, and none is over the cap.
- **Equipment.** Every exercise and every SWAP option uses only the dumbbells (5 lb steps up to 50 lb), the flat or
  incline bench, or body weight.
- **Loads.**
  - Every written load is 25, 35, 45 or 50 lb, sent as lb / 2.20462 exactly (D-099).
  - Empty loads are sent as null.
- **Notes.**
  - One STOP line in each of the 12 routine writes.
  - Generated exercise notes are at most 397 characters. The two over 400 (424 and 419) carry the user's own "Bench at
    the second notch.".
  - Routine notes are 334 to 355 of 600 characters.
- **Privacy.**
  - "Gorsefield" and "Wimbleby" appear in no request, plan file or preview.
  - "garage" and "quiet" appear only in the preview's conversation text, never in a request or a plan file.
  - No record file holds a local path.

### This round's decisions, live

- **P1S-01 and D-088 (SWAP lines and the pain route): they hold in the notes and in the conversation.**
  - I checked every SWAP option against the database's joint stress:
    - "A / B" lines name two exercises no harsher than the exercise at any region. These are the Bulgarian split
      squat, the incline press, the goblet and dumbbell squats, and the single-leg RDL.
    - "gentler:" marks option 2 exactly where option 1 loads a region more:
      - the RDL: the single-leg RDL is knee and ankle 1, against 0;
      - the bench press: the push-up is wrist 2, against 1;
      - the lateral lunge: the goblet squat is knee 2, against 1.
    - "none gentler" stands where the only available swap is harsher:
      - the seated shoulder press: the standing press is lower back 2, against 1;
      - the chest-supported row: the one-arm row loads the wrist and lower back more.
    - The one-name lines name the gentler exercise: the dumbbell row, and from v3 C's swapped-in incline press.
  - The conversation teaches the same:
    - option 1 for a busy or missing station, and option 2 for pain (:538, :540);
    - the three forms (:638-641);
    - the pain rule word for word from safety.md section 5, with the two "none gentler" exercises named (:683-685);
    - "either is fine" only for an unmarked line (:813);
    - "the swap to take if this exercise ever causes pain" for the one-name line (:982).
    - "no harder on any joint" and "use its swap" appear nowhere.
- **D-093.** The range line is in all 12 routine writes.
- **D-097.** "Warm-up: 5 min easy" matches `time.generalWarmupSec` 300.
- **D-087.**
  - The dumbbell bench press starts from the incline press, by an unverified ratio (provenance `estimate`, 1.1). The
    build says so (:473). The start is low confidence and carries the week-one calibration line.
  - The shoulder press's ratio to the barbell press is sourced (0.51), and its start is low confidence.
- **R-07-128.** Every starting weight names its basis, all before the save. The basis is one of:
  - the date, load and reps of the set, with its session count (:461-463);
  - the related lift with its set (:472-473);
  - "nothing to go on yet" (:477-479).
- **D-091 and D-096 do not arise for P4.**
  - The user chose intermediate, so no track is a beginner's linear main lift. The beginner-looking history only
    makes the loading conservative, as §7 says (:65, :458).
  - No pain was reported, so there is no build-back.

### Version by version

| Version | What changed | As a coach |
| --- | --- | --- |
| v1, build (2026-12-02) | Three full-body sessions of 4 exercises, 2 sets each, with a superset in each session. Each session has a knee, hip, push and pull lift, at 8-10 or 8-15 reps and 1-2 RIR. Row, incline press and goblet squat are capped at 50 lb with a calibration line. The shoulder press (35 lb) and the bench (50 lb) start from related lifts; the rest say "find your weight". | Sound and safe for 30 minutes. Push and pull get 6 sets each, as do knee and hip, and the hardest lifts come first. Volume is far below the intermediate band: nine muscles are under 10, side delts get 1 set, and abs and calves none. The build said so and priced the longer caps, and the user kept 30 minutes (§1). |
| v2, run 2 (2026-12-17) | The split squat, both RDLs, the single-leg RDL and the chest-supported row find working weights at 45 lb, with ranges widened to 8-13 for the 11 % step. The incline press and the row hold at 50 × 15. The goblet squat becomes Squat (Dumbbell), by the user's choice. The shoulder press aims for 9. | Correct double progression, with §6's wider range for a coarse step. The ceiling is stated plainly, with what would unlock it (D-082). |
| v3, run 3 (2026-12-31) | The user's in-app swap in C is kept on its own track, and so is the note line. C's incline press takes a third set within the cap (26 min). The squat finds 45 lb, and aims rise. | Correct: deliberate edits count as the user's intent, and extra volume goes only where time allows. One B session was missed; there is no scolding and no restructure, which suits 1 missed of 6. |
| v4, run 4 (2027-01-29) | Six tracks reach the top and step to 50 lb, with the range up to 15 at the ceiling. The shoulder press stalled for 5 sessions over 42 days and gets one change (10-15 at 30 lb), with that reason (:1148). The planned easy week comes at about 8 weeks: 1 set, 3-4 RIR, about 10 % under the next loads. | Correct and well timed: §6 plans an easy week every 4 to 8 weeks for an intermediate, and §9 asks for one change for a stall, with its reason. One missed A of 12 needs no restructure either. |
| run 5 (2027-01-30) | Nothing new. The opener comes first, then "Nothing new since your last run" (:1201). The check-in has no recommended answer. "All good" changes nothing, and the user is told to run again after the easy week. | Correct: with nothing new, §9 changes nothing. |

### New findings

#### P4S7-01 (correctness): the note-refresh question comes back on every run, and its refresh cannot change the two notes it counts

- **Evidence.**
  - **Asked every run.** Runs 2, 3 and 4 each offer to refresh "older" HOW and SWAP lines: two notes (:782), three
    (:952) and two again (:1102). Run 4 says they come "from an older version of the planner's data". Nothing in the
    database or the phrasebook changed during the record.
  - **The refresh changes nothing.** The user chose "Refresh notes" in runs 2 and 3.
    - In run 2 the skill reported it itself: "the preview counted two notes ... It now counts none. But ... it shows
      no changed HOW or SWAP line" (:826).
    - In run 3 only the squat's HOW changed (:987).
  - **The two notes.**
    - They are the ones that carry the STOP line: the Bulgarian split squat in A and the Romanian deadlift in C.
    - Their HOW lines are identical in v1 to v4. Each shows 2 of its entry's 3 cues: "Drive through front heel." and
      "Stop at a big stretch." are missing.
    - A's RDL has no STOP line and shows all 3 cues.
  - **Why the cue is dropped.** D-088's STOP line is 86 characters, and with it the full note goes over the
    400-character budget:
    - the split squat's note would be 423 characters, so the renderer drops a cue (397 written);
    - the RDL's would be 443, so it is compacted (365 written).
    - Without the STOP line, both fit in full (336 and 356).
  - **Cause (code reading; not reproduced in a test).**
    - `outdated()` (`engine/commands/recalc-preview.mjs` 975-985) compares the carried HOW with
      `renderExerciseNote(it.slot, { ...it.nctx, carried: {}, userOwned: [] })`.
    - `noteContext` sets `safetyLine: false` (line 886). But the note being judged is `pair.with`, the render with the
      STOP line (lines 803-804, 851).
    - So a HOW compacted to make room for the STOP line always counts as outdated.
    - A refresh clears the carried lines (`env.refreshNotes`, line 901) and renders again with the STOP line. The same
      compact HOW comes back, and the next run counts it again.
- **Harm.**
  - None to safety, and the plan itself is right.
  - But every recalculation asks a question that cannot change anything, and tells the user, wrongly, that their notes
    are outdated. §9 limits the check-in to questions that could improve the recalculation.
  - D-088's longer STOP line made this the usual case. It supersedes P4F-05.
- **Owner and fix.**
  - Owner: the recalc-preview notes step.
  - Render the comparison note with the same STOP placement as the note it judges: `safetyLine: true`, and
    `stopOutsideBudget` when `placed.mode` is `overBudget`.
  - Add a test that fails on the current code: a recalc preview of a plan whose STOP-bearing note had its HOW compacted
    only for the STOP line reports `notesOutdated` 0.
- **Resolution (Stage 7 last round, 2026-12-08).** Resolved (independent checker; checked on the code and the local
  fake, not by a new persona run), by the fix this finding names: `outdated()` (`engine/commands/recalc-preview.mjs`)
  renders the comparison note with the judged note's STOP placement (`safetyLine`, and `stopOutsideBudget` for
  `overBudget`). The test it asks for is `test/e2e/recalc-notes-outdated.test.mjs`: on a plan whose STOP holders' HOW
  lines left out a cue only for the STOP line, the first recalculation counts 0 (3 on the HEAD code) and a refresh
  changes no HOW or SWAP line; the unit case in `test/unit/cli-notes.test.mjs` counts 1 (2 on the HEAD code). The
  skill no longer calls the lines older (recalculate-plan `reference/preview-apply.md` section 6, "The notes refresh",
  guarded by `test/skills/coach-findings-wording.test.mjs`). Details in p2-intermediate's P2X-01 resolution.

#### P4S7-02 (optional): the build tells the user to go up 5 lb on a bench press already at the 50 lb dumbbell

- **Evidence.**
  - The starting-weights explanation groups the shoulder press with the dumbbell bench press: "For both: if you get
    more than 10 reps, go up 5 lb" (:475).
  - The bench starts at 50 lb per dumbbell, the heaviest the user owns. Its note says "set 1 over 10 -> keep it, add
    reps" (v1).
  - The hand-over's "Limits" list of lifts at 50 lb leaves the bench out (:679).
- **Harm.** None: the user has no heavier dumbbell, and Hevy shows the right instruction. But the explanation
  contradicts the note.
- **Owner and fix.** The build-plan skill text (`building.md` for starting weights, `saving.md` for the hand-over):
  give each lift's calibration from the engine's load output, and list every load at the equipment's top.

#### P4S7-03 (optional): run 3 says the user chose "Update Routine" for an edit made in the app before the workouts

- **Evidence.**
  - Run 3 says: "At the end of a session you chose 'Update Routine', which saved the swap to the routine" (:895).
  - `events.json` shows an in-app edit (`appEdit`, a swap) on 2026-12-18, before both C workouts (2026-12-23 and
    2026-12-30). The simulator did not run its `updateRoutine` operation.
  - The sentence is the wording `reconcile.md` gives class `mirror` (line 24).
  - The committed record's run worded it neutrally: "then saved that change to the routine".
- **Harm.** None: either way the swap is kept as the user's choice, which is right.
- **Owner and fix.** Either of two owners:
  - The reconcile owner. The cause is unverified: the routine matches its latest workout, so `mirror` wins, though the
    routine's `updated_at`, earlier than that workout, would show an app edit.
  - The skill text: say the swap was saved to the routine without saying how.

#### P4S7-04 (optional): Hevy's routine note still says "stop and swap" without "gentler"

- **Evidence.**
  - All 12 routine writes and plan.md (line 5) say "Pain: mild and steady is OK; sharp, rising or lingering means stop
    and swap."
  - Routine B holds two exercises whose SWAP line says "none gentler".
  - `docs/skills/safety.md` section 5 says that this "swap" means the gentler one. Every STOP line and the hand-over say
    "take the gentler swap or skip it today". The routine note itself does not say so.
  - Routine notes use 334 to 355 of their 600 characters, so the extra words fit.
- **Harm.** Low: each exercise note names its own pain route.
- **Owner and fix.** The notes phrasebook (`data/notes/en.json` `routine.pain`) and DESIGN 10.3, if the lead wants the
  routine note to match the STOP line.

### Status of earlier findings

- **P4V-01: still resolved.** Run 5's first answer opens with the opener (:1199), and the nothing-new line follows
  (:1201).
- **P4V-02 (optional): still present, and wider.**
  - The turn-7 rebuild dropped the biceps curl, one of the user's favourites, without saying so.
  - The recommended fit option did not name the lateral raise it cut (:297-301).
  - Both were told only after the choice (:328).
  - The trade-offs say "other exercises ranked higher" (:454). The actual cause was the 4-exercise count chosen to keep
    30 minutes.
  - The user had allowed fewer exercises and accepted the result.
- **P4F-05:** superseded by P4S7-01.
- **Still present, all optional:**
  - P4C-01: the smallest workable count is given as 6 (:293, :299), then as 5 (:381).
  - P4C-02: C's 3-set incline press is paired with a 2-set RDL, and nothing explains it (:980; v3).
  - P4C-03: six lifts run the easy week at the 45 lb they already used, and their notes say "Lighter this week." (v4;
    :1147, :1150). The preview explains it.
  - P4L-02: v3's changelog says "safety cautions in its note updated" for a lifter with no injury.
  - P4F-06: the simulator's minutes leave out the ramp sets.
  - P4F-07: the lateral lunge is a body-weight lift.
  - P4T-03: Squat (Dumbbell) starts with no weight, although it follows a goblet squat at 50 lb × 15 (:811).
  - P4T-05: plan.md v2 to v4 say "You choose on these" for holds that offer no choice.
  - P4-12: the pre-fills recommend "Beginner" (:30), "1 day" (:42) and "55 minutes" (:70).

### Not verified

- The validator's own output: the record keeps plan.md, not plan.json.
- How Hevy's app shows the unrounded kilogram values in pounds (D-099; PLATFORM-FACTS 5.1 item 5, the owner's app
  check). The API side is exact.
- P4S7-01's cause: it comes from code reading and the record. I did not reproduce it in a test.
- The simulator's strength model behind the logged sets.

### Verdict

**Does not pass the critical-coach review, on one correctness finding (P4S7-01). There is no safety or requirement
finding.**

- **The record is clean on safety and requirements.**
  - Every record check passes, and I recomputed four of them.
  - Every session ran on the current code.
  - Every version went through the validator gate.
  - The hard constraints, the pound grid and privacy hold.
- **This round's decisions hold live.**
  - D-088's SWAP lines and pain route, in the notes and in the conversation. P1S-01 is resolved on this path.
  - D-093's range line, D-097's warm-up minutes, D-087's labelled estimate and R-07-128's basis for every load.
  - D-091 and D-096 do not arise for this persona.
- **Open correctness finding: P4S7-01.**
  - The notes-refresh question comes back every run, and its refresh changes nothing in the two notes that carry the
    STOP line.
  - The fix is one render setting in `recalc-preview.mjs` `outdated()`, with a test.
- **Optional:**
  - New: P4S7-02 to P4S7-04.
  - Carried: P4V-02 (now wider), P4C-01 to P4C-03, P4L-02, P4F-06, P4F-07, P4T-03, P4T-05 and P4-12.

**As coaching.** For a 30-minute, dumbbell-only home lifter, this is what a careful coach would give:

- short full-body sessions, done in any order, inside the cap;
- conservative, calibrated starts in whole pounds;
- wider ranges for the coarse 5 lb step;
- plain words at the dumbbell ceiling;
- the user's app changes kept;
- one change for a stall, with its reason;
- a planned easy week at eight weeks;
- missed days met without scolding;
- a nothing-new run that changes nothing.

### Open findings re-checked (2026-12-09)

Re-check by an independent checker that wrote none of the fixes, the planner, the driver or the sections above, on
HEAD d143cfa. It was checked on the code, the tests and a deterministic reproduction, not by a new persona run, so this
record's transcript, previews and plan files still show the old behaviour.

**Commands.**

- `npm test`: 10460 tests, 10460 pass, 0 fail, 0 skipped (exit 0).
- `npm run validate`: `pass: true`, V1 to V12 pass, 0 errors, 91 warnings.
- `node --test ".tmp/recheck/*.test.mjs"`: 10 scratch scenarios, 10 pass (deleted afterwards). One drives this
  persona's engine scenario (`test/fixtures/engine/e2e-personas-p4-pounds.json`: the build, then 8 weekly
  recalculations) through `test/personas/driver/harness.mjs` and the local fake, once on HEAD and once on 671db3e, the
  last commit before the fix (exported with `git archive` into `.tmp/recheck/old/`). At every weekly run it reads
  `notesOutdated`, previews the same run again with `REFRESH_NOTES`, records the HOW and SWAP lines that refresh
  changes beyond the base preview, then re-runs the base preview, so the scenario goes on as
  `test/personas/p4-pounds.test.mjs` runs it.
- `grep`, `sed`, `diff` and `python3 -I` reads of the code, the skill text and the outputs. No Hevy request; nothing
  was applied outside the fake.

- **P4S7-01 (correctness): resolved.**
  - Fix (9faa59f, unchanged since), as this finding asks: `outdated()` (`engine/commands/recalc-preview.mjs` line 980)
    renders the comparison note with the judged note's STOP placement (`placement`, line 851: `safetyLine` on the STOP
    holder, `stopOutsideBudget` when `placed.mode` is `overBudget`). recalculate-plan's
    `reference/preview-apply.md` (the notes refresh, lines 496 to 502) no longer lets the skill call the lines older:
    it asks with the bare count and forbids "an older version of the planner's data".
  - Tests, all passing in the run above: `test/e2e/recalc-notes-outdated.test.mjs` (3 of 3: a plan whose STOP holders'
    HOW left out a cue only for the STOP line counts 0, and a refresh changes no HOW or SWAP line),
    `test/unit/cli-notes.test.mjs` "notesOutdated counts only lines a refresh would change ..." (3 of 3) and
    `test/skills/coach-findings-wording.test.mjs` "the notes refresh is offered with the engine's meaning only ..."
    (5 of 5).
  - Reproduction. The engine scenario's STOP holders are A's and C's Bulgarian split squat, whose HOW leaves out
    "Drive through front heel." (the cue this finding names), and B's goblet squat ("Drive through whole foot." left
    out). Each cue fits without the STOP line.
    - `notesOutdated` in weeks 1 to 8 on 671db3e: 2, 2, 2, 2, 2, 3, 2, 2.
    - On HEAD: 0, 0, 0, 0, 0, 2, 0, 0.
    - Notes a refresh changes, the same on both trees: 0, 0, 0, 0, 0, 2, 0, 0. In week 6, A's and C's split squat HOW
      regain "Drive through front heel.". After a refresh the count is 0 in every week, on both trees.
    - So this record's symptom is reproduced on 671db3e: a refresh offered every week, and changing nothing in 7 of
      the 8 (in week 6 it changes 2 of the 3 notes counted). On HEAD the count is what a refresh changes, in every
      week. This also answers this review's "Not verified" item on P4S7-01's cause: the symptom is reproduced on the
      code before the fix and gone on HEAD, on the same scenario. The probe records counts, not which notes.
  - The plan versions v1 to v9 of the scenario are identical on both trees, apart from the database version line.
- **The later generator changes (cbdedb6, 93ac5b4) and this record.**
  - The user chose "No special focus". The focus's order fallback and the priced plan without the focus run only with
    a focus (`engine/plan/allocate.mjs` `focusing` and line 342, `engine/plan/options.mjs` `G.profile.focus`,
    `engine/plan/layout.mjs` `plainOrder`).
  - On the engine path the build and all nine versions are unchanged, so nothing this record shows is affected.

### Verdict of the re-check (2026-12-09)

**No safety, requirement or correctness finding remains open in this record: P4S7-01 is resolved.**
