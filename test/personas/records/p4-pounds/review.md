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
