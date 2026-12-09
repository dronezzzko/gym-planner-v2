# Critical-coach review: P7, local-only mode (no key), beginner, 3 days, 45 then 40 minutes, full body, home gym

Reviewer: a Stage 6 critical-coach agent that built none of the engine, skills, driver or record. Written 2026-12-02.

**Scope.** I read every file in this record:

- both plan versions and their hand-entry guides (`plans/home-start-3x-v1.md`, `-v1-hevy-entry.md`, `-v2.md`,
  `-v2-hevy-entry.md`)
- the two preview texts
- the transcript of three sessions: the build (local-only, "Save locally only"), a check-in-only recalculation a week
  later (new mild knee ache, cap cut to 40 minutes, "Apply changes"), and a re-run half an hour later with nothing new
- the requests at the fake (`requests.json`: none), `events.json` (none), the permission log and trail, `run.json` and
  the script

I judged each version against:

- BRIEF §6, and the full-body rule in particular
- §7 starting weights, §8 notes and §9 recalculation decisions
- §10 local-only mode
- the persona's hard constraints:
  - 3 very reliable days
  - a 45-minute cap, then 40 minutes
  - a home gym: dumbbells 2.5 to 30 kg in 2.5 kg steps, logged per dumbbell, an adjustable bench and a pull-up bar,
    nothing else
  - no injury at build, then a new mild, steady knee ache with no known trigger
- whether the plan reads as if a careful coach wrote it

**Other files I read, all synthetic or project docs:**

- Docs: DESIGN 8.3, 8.6, 8.17, 10.1, 11.8, 13.3, 13.5 and 14; DECISIONS D-018, D-021, D-028, D-037, D-038, D-044 and
  D-049; `.claude/skills/recalculate-plan/reference/preview-apply.md`.
- Database entries (joints, swaps, muscles, tiers, skill, stability), among them:
  - `dumbbell_squat`, `goblet_squat`, `dumbbell_split_squat`
  - `pull_up`, `chin_up`, the whole `pull-vertical` slice
  - `dumbbell_upright_row`, `dumbbell_curl`
  - `dumbbell_floor_press`, `dumbbell_bench_press`, `incline_dumbbell_press`, `incline_push_up`
  - `chest_supported_dumbbell_row`, `one_arm_dumbbell_row`
- Rules: `order.classes`, `time.margin`, `rest.ranges`, `superset.*`.
- Engine code:
  - `engine/plan/layout.mjs` (`orderedSlots`, `layoutSession`) and `structure.mjs` (rep ranges)
  - `engine/notes/render.mjs` (`findWeightText`, `loadChange`, `swapBody`)
  - `engine/progress/recalculate.mjs` (the `RESTRUCTURE` changelog item near line 1650, `offerPain`,
    `keepReduced`)
  - `engine/commands/recalc-preview.mjs` (`changesOf`)

**Commands.** I ran:

- `diff` over the plan versions and the entry guides
- a scratch Node script under `.tmp/p7-review/` (deleted) that read the database slices and measured note lengths
- `grep` over the docs and the engine

I ran no engine command and sent no Hevy request.

**Severity tags (BUILD-RULES):** requirement, correctness, safety, optional.

## What holds

- **Local-only mode (§10, DESIGN 11.8, 13.3 P7).**
  - The fake received zero requests in all three sessions (`requests.json` is `[]`), and `run.json` passes its three
    checks.
  - The build wrote `plan.json`, `plan.md` and `hevy-entry.md`.
  - The entry guide gives:
    - the folder title and the routine titles
    - the exact Hevy titles in order
    - every set row with its range
    - rest timers, superset partners and the notes to paste
  - The hand-over explains what recalculation can and cannot do without a key, and the double-copy risk of connecting
    later.
- **Hard constraints.**
  - 3 sessions a week.
  - v1: about 42 min each against 45, which is the `time.margin` minimum of 3 minutes.
  - v2: about 37 min each against 40.
  - Every exercise uses only the listed kit.
  - No injury at build. In v2 the knee ache is worked around (P7-02 and P7-15 qualify this).
- **Full-body rule (§6).**
  - Every session in both versions has:
    - a knee-dominant lift: Split Squat in A and C, Squat (Dumbbell) in B
    - a hip-dominant lift: Single Leg RDL in A, RDL in B and C
    - a push: Floor Press in A and C, Shoulder Press in B
    - a pull: Chest Supported Incline Row in A and C, Pull Up in B
  - No rotation group goes untrained across two consecutive sessions in either version, by D-018's 1.0-set
    threshold:
    - calves in B and C
    - abs in A and B
    - side delts in B and C
    - rear delts in A and C
    - arms indirectly in every session
- **Volume (§6, fractional counting).**
  - I recomputed both tables from the sessions, and every row matches. Some examples:
    - v1 biceps: rows 6 x 0.5 + pull-ups 4 x 0.5 + upright row 2 x 0.5 = 6
    - v1 upper back: 6 + 2 + reverse fly 4 x 0.5 = 10
    - v2 triceps: 6 x 0.5 + 4 x 0.5 = 5
  - v1 sits inside the beginner band of 6 to 10, except glutes at 12. That was an explained and accepted decision, the
    price of hamstring work in every session, and it is no coaching concern for glutes.
  - v2 puts abs, biceps and triceps at 5. The user accepted this as the cost of the 40-minute cap (see P7-01 on how
    it was shown).
- **Frequency.** Every major muscle is trained at least twice a week.
- **Balance.** Push and pull are comparable. Knee and hip are 6 against 6 in both versions.
- **Neglected areas.** All are covered: rear delts, upper back, hamstrings, calves and trunk.
- **Prescriptions.**
  - Load and reps: compounds 8-12; isolation 12-20, 12-15 or 15-30 (calves); trunk 10-20 and 12-30. All inside §6.
  - Effort: 2 RIR everywhere, which is conservative for a beginner.
  - Rest: compounds 2 to 2.5 min. Pairs rest 60 to 70 s after the round, and with the partner's work the round counts
    toward the compound's 2 minutes (DESIGN 8.3, 8.6).
  - Supersets are used because time is short, which matches the stated preference, and the user was told so.
- **Progression.** Double progression throughout. Light isolation lifts get widened ranges (12-20) because of the
  2.5 kg step (§6). The hand-over states the 2.5 kg per-dumbbell step.
- **Starting weights (§7).**
  - Every load is empty, with a "Start light: find a weight for about N reps with 2 left" instruction, and the user
    was told why.
  - The known goblet-squat lift was not used, because the plan has no goblet squat and D-028 allows no unsourced
    ratio. The skill offered the swap that would use it. This is correct and honest.
- **Notes (§8).**
  - All 19 notes in each version keep the DO / HOW / PROGRESS / SWAP layout, with one STOP line per routine.
  - The longest note is 380 characters in v1 and 387 in v2, against a budget of 400. I measured them with the scratch
    script.
  - The routine note carries the plan name and version, the warm-up, the missed-day rule, the pain rule and the
    general-guidance line.
  - Nothing personal appears: no sentinel (Brindlecote, Wexmoor), no "flat" and no knee report. The added cautions
    are general cues.
- **Safety (§10).** The pain rule, the red flags and the one-line "general guidance" note are all present. The skill
  handled the knee report with the pain rule and the warning signs, without diagnosing it.
- **Re-run (§9).** Session 3, with nothing new, changed nothing and wrote no version.

## Version by version

| Version | What changed | Coach's view |
| --- | --- | --- |
| v1, build (2026-11-23) | Three full-body sessions: 6, 7 and 6 exercises. Supersets throughout to fit 45 min. Every load is empty. Glutes are at 12 (accepted), and B has a 7th exercise (accepted) to lift biceps to the floor. | A safe, sensible home template. But B puts its squat last (P7-03). The pull-ups are probably out of reach for an untested beginner, with no way down (P7-04). The "biceps" exercise is an upright row (P7-05). Eight notes name no swap (P7-10). |
| v2, check-in only (2026-11-30) | Cap 45 to 40 min: sets cut in A, B and C, B reordered, pairs changed, Pull Up 4 to 2 sets alone. Knee: cautions added to the split squats, the single-leg RDL and the squat; Squat (Dumbbell) 2 to 3 RIR. Abs, biceps and triceps at 5 (accepted). | The hard constraints hold. But the user confirmed without seeing the new sessions (P7-01). The squat's note picks the load at 2 RIR while asking for 3 (P7-02). The knee handling was misexplained, and the cautions were left out of the hand-entry list (P7-06, P7-07). C's floor press lost its swap (P7-08). The changelog does not say what changed (P7-09). |
| Run 3 (2026-11-30, +30 min) | Nothing new and the knee about the same; no change. | Correct and idempotent. |

## Findings

### P7-01 (requirement): the 40-minute restructure was confirmed without a per-exercise preview of it

- **Evidence.**
  - The recalculation preview (session 2, turn 3, transcript lines 572 to 575) says: "The new 40-minute sessions aren't
    listed. The preview doesn't show which exercises or sets change in the rearrangement, so I can't show you the new
    sessions."
  - The user then answered "Apply changes". The per-routine list of what changed appeared only after the write (turn
    4, lines 602 to 615):
    - 4 to 3 sets on three exercises in A
    - B reordered and re-paired, Crunch 3 to 2 sets, Pull Up 4 to 2 sets and alone
    - three set cuts and two re-pairings in C
  - The note changes were shown neither before nor after; see P7-07.
  - The trade-off was described before confirmation only as "a bit less weekly work than the planner's usual minimum"
    for abs, biceps and triceps. The numbers (5 against a floor of 6) were never shown.
  - Cause in the engine:
    - `recalculate.mjs` records the restructure as one changelog item, with `from: null`,
      `to: {sessions: 3}` and scope `{sessions}`.
    - `recalc-preview.mjs` `changesOf` builds the preview's `changes` only from changelog items. So a restructure's
      set, order, pair and rest changes never reach `changes`.
    - The same item appears in v2's `plan.md` as "Plan restructured - sessions A, B, C: none -> sessions 3".
- **Why it matters.**
  - §9: "Preview. Show a compact per-exercise diff (old → new, with the reason) and the note changes. Apply only after
    confirmation."
  - The confirmation covered changes the user could not see.
  - A local-only user must re-type every change by hand, so the preview is their only way to judge the work before
    accepting it.
- **Owner.** S4-14, the restructure changelog: one item per changed slot, with from and to. S4-16 (`changesOf`)
  carries it into the preview. recalculate-plan should then present the changes and the `notes` list.
- **Resolution.** Open.

### P7-02 (safety): v2's knee-protected squat asks for 3 RIR but tells the lifter to pick the load at 2 RIR

- **Evidence.**
  - v2 `plan.md` line 157, Squat (Dumbbell), session B: "DO: 2 x 8-12, stop 3 reps before failure. Rest 0 s. Start
    light: find a weight for about 10 reps with 2 left."
  - The load is empty, so this "find a weight" sentence is the only thing that sets it.
  - A lifter who follows it chooses the same load as in v1, then stops a rep earlier. The knee sees the same load per
    rep.
  - The design's re-fit (DESIGN 8.17, REFIT) promises "a load lowered to match any added reserve". With an empty load
    there is nothing to lower.
  - `render.mjs` `findWeightText` takes `rir` from the track's stored week-one instruction, which still holds 2, and
    not from the slot's added reserve.
  - `keepReduced` (the accepted `KEEP_REDUCED` option) changes nothing when the reduced load is null.
  - The skill told the user "You still find the weight in the session, as before" (line 564).
- **Why it matters.**
  - §6 Injuries: "Remove or modify aggravating patterns, choose the best-tolerated variation, lower the loads".
  - The only load-setting instruction for the exercise the engine judged most knee-loading cancels the extra reserve
    meant to protect the knee.
  - The note also contradicts itself (3 left, then 2 left) on a phone mid-set.
  - The ache is mild and the size of the gap is small (about one rep). But it is the injury workaround that fails, in
    every local-only or no-history plan with a reported region.
- **Owner.** S4-14: the re-fit and `KEEP_REDUCED` must raise an empty track's week-one instruction `rir` by the added
  reserve. S4-12 should take the larger of the instruction's and the prescription's reserve when it renders.
- **Resolution.** Open.

### P7-03 (correctness): session B does its squat, the only knee-dominant lift, last

- **Evidence.**
  - v1 B order: RDL, Upright Row, Crunch, Shoulder Press, Pull Up, Standing Calf Raise, then **Squat (Dumbbell)** in
    7th place, after 19 working sets (v1 lines 96 to 104).
  - v2 B: RDL, Crunch, Shoulder Press, Standing Calf Raise, Pull Up, then the Squat in 6th place, now also the
    knee-protected lift.
  - In A and C the lower-body lifts come first.
  - Cause:
    - `orderedSlots` sorts anchors by demand, `2 x fatigue + skill`. The squat scores 5 (fatigue medium, skill low),
      against 6 for the RDL, the shoulder press and the pull-up (skill moderate).
    - `layoutSession` then places each pair at its earlier member, which pulls the upright row, crunch and calf raise
      ahead of the straight-set squat.
- **Why it matters.**
  - §6 Order: "The priority and most demanding lifts go first."
  - The heaviest bilateral lower-body lift of the session should not follow six exercises, including four sets of
    calf raises.
  - The warm-up's "ramp sets before the first lift of each half" go before the RDL, not the squat.
  - No coach would write B in this order.
- **Owner.** S4-10 (`layout.mjs`): order the anchors by their region and load, not by the skill rating, and place pairs
  so that a straight-set anchor is not pushed behind accessory pairs.
- **Resolution.** Open.

### P7-04 (correctness): 4 x 8-12 bodyweight pull-ups for an untested beginner, with no way down in the plan or the database

- **Evidence.**
  - v1 B prescribes Pull Up 4 x 8-12 at 2 RIR. That needs a 10- to 14-rep maximum.
  - The note has no fallback: "PROGRESS: all sets at 12 -> ask for a harder variation." and "SWAP: none fits your
    setup".
  - For a `reps_only` exercise without history the note adds no find-your-level line (`findWeightText` returns
    nothing for a type with no weight).
  - The skill saw the problem only in chat:
    - "if you can't yet do about 8 in a row, tell me" (line 352)
    - "if pull-ups turn out to be out of reach for now, run /recalculate-plan and ask for a swap" (line 449)
  - That promise cannot be kept with this kit:
    - `pull_up`'s swaps are the lat pulldown, the assisted machine, the band-assisted pull-up, the band pulldown and
      the weighted pull-up. Each needs a cable, a machine or bands, or is harder.
    - The `pull-vertical` slice has no bar-only regression (no eccentric or negative pull-up).
    - `chin_up` is not among the swaps, and its wrist stress of 2 would make it "harsher" under D-038 anyway.
  - The entry's own hypertrophy default is 6-10. The plan shows the beginner compound range, 8-12.
- **Why it matters.**
  - §6 Experience: beginners get simpler exercises they can do.
  - §7: handle bodyweight exercises correctly.
  - §1: a plan the user can start at their next session.
  - The plan files are what a local-only lifter has in Hevy. If they cannot do 8 pull-ups, lats and upper back lose
    4 of their sets in B, and nothing tells them what to do instead.
- **Owner.** `pull-vertical`:
  - add a bar-only regression, such as an eccentric pull-up or a flexed-arm hang
  - link the regression and the chin-up as easier swaps
  - S4-12 / S4-10 should give a `reps_only` exercise without history a week-one line, as the calibration template of
    DESIGN 10.1 already does for `reps_only` capacities: "set 1 under {lo} -> ask for an easier one".
- **Resolution.** Open.

### P7-05 (correctness): the 7th exercise accepted "to bring biceps up to the minimum" is a dumbbell upright row, the plan's harshest exercise

- **Evidence.**
  - The decision at build (line 261) says: "Session B gets a 7th exercise, which brings biceps up to the minimum." The
    user accepted it.
  - The exercise added is Upright Row (Dumbbell). B's other six cover the four anchors, trunk and calves, and biceps
    were at 5 before it.
  - In the database it has primary side delts and secondary traps and biceps, so its 2 sets credit biceps with 1.
  - Its shoulder stress is 3, the highest joint rating of any exercise in the plan. Its own joint-friendlier swap is
    the lateral raise, which C already has.
  - The explanation's "Why this one" says only "a change from your other sessions" (line 298).
  - Biceps and triceps get no direct set in either version.
  - In v2 both fall to 5, below the floor, while the upright row keeps its 2 sets.
  - Bicep Curl (Dumbbell) fits this kit, at shoulder 0 and elbow 1, and its 2 sets would give biceps 2 direct.
- **Why it matters.**
  - §5 and §6 favour a high stimulus for the joint cost, and simpler, more stable choices for beginners.
  - The user was told the slot fixes biceps, but it fixes them only by a half-credit from a shoulder-stress-3
    exercise.
  - A careful coach fills a biceps gap with a curl, or with chin-ups instead of pull-ups.
- **Owner.** S4-10: the fill should give a slot added for a muscle's shortfall to an exercise whose primary muscle is
  that muscle, in joint-cost order. build-plan should name the exercise when it presents such a decision.
- **Resolution.** Open.

### P7-06 (correctness): the recalculation misexplained the knee handling and called it a possible planner fault

- **Evidence.**
  - Before confirmation (line 568): "Split Squat: you didn't name any movements, so the planner only changed the
    dumbbell squat."
  - v2 in fact added knee cautions to:
    - both split squats: "Longer stance, pain-free depth." (v2 lines 33 and 209)
    - the single-leg RDL: "Hold a support, soft knee." (line 43)
    - the squat (line 158)
  - The squat alone got the extra reserve because the database rates its knee stress at 2, against 1 for the split
    squat. The user's answer did not decide it.
  - After apply (lines 595 to 600): "Your knee protection did not stay active ... the plan has no active lighter-load
    hold ... That looks like a fault in the planner".
  - The knee stays in the stored profile, and the cautions and 3 RIR stand. Run 3 confirms the knee is still saved
    (line 664).
  - Cause:
    - `preview-apply.md` line 200 describes `OVERLAY_REVERSED` only as "it ends and the planned loads return".
    - Under `KEEP_REDUCED`, `keepReduced` ends the overlay and keeps the reduction.
    - The changelog shows the overlay added and ended in the same version, and two Squat items whose from and to are
      identical (P7-09).
- **Why it matters.**
  - §1: the plan should read as if a careful coach wrote it.
  - Telling a lifter with a new knee ache that their protection "did not stay active" and that the planner may be
    faulty undermines trust in the safety handling.
  - It also told them something false about which exercises changed and why.
- **Owner.** recalculate-plan:
  - explain `KEEP_REDUCED` in `reference/preview-apply.md`: the overlay ends because the reduction becomes the plan's
    own while the injury stays in the profile
  - read the cautions from the preview's `notes` instead of inferring scope
- **Resolution.** Open.

### P7-07 (correctness): the local-only "what to change in Hevy by hand" list leaves out the knee cautions and most rest changes

- **Evidence.** The after-apply list (lines 602 to 615) names set counts, pairs and the squat's RIR. The diff of the
  entry guides shows changes it does not mention:
  - New HOW lines on both Split Squats, the Single Leg RDL and the Squat (the knee cautions).
  - Rest changes:
    - B Shoulder Press 1 min to 0 s
    - B Crunch 0 s to 1 min
    - B Squat 2 min 30 s to 0 s
    - C Floor Press 0 s to 1 min
    - C Single Leg Calf Raise 1 min to 0 s
    - C Lateral Raise 1 min to 1 min 10 s
  - C Floor Press's SWAP line (P7-08).
  - The routine notes' "v2" label.
- **Mitigation.** The list does say "Edit them from `hevy-entry.md`, which has the order, rest timers and notes".
  `hevy-entry.md` is a full listing and does not mark what changed.
- **Why it matters.**
  - §9 asks for the note changes to be shown.
  - In local-only mode the user's hand edits are the only way changes reach Hevy.
  - A lifter who works from the list keeps v1's notes, so the knee cautions never reach the phone.
- **Owner.** recalculate-plan: build the hand-entry list from the preview's `changes` and `notes` for every routine,
  cautions first. Optionally S4-15: mark changed lines in `hevy-entry.md`.
- **Resolution.** Open.

### P7-08 (correctness): v2 drops C's Floor Press swap while A's identical Floor Press keeps it

- **Evidence.**
  - v1: both Floor Press notes read "SWAP: Incline Push Ups".
  - v2: A still reads "SWAP: Incline Push Ups" (line 54), but C reads "SWAP: none fits your setup; ask when you run
    recalculate-plan." (line 229).
  - Incline Push Ups still fits this kit and is no harsher: shoulder, elbow and wrist are all at 1, the same as the
    floor press.
  - Nothing new entered session C.
  - DESIGN 10.1 keeps a carried-over line "while each still passes the pool and stays no harsher". The likely cause is
    that the restructure gave C's floor press a new slot without the old slot's alternatives. I did not verify this:
    `plan.json` is not in the record.
  - Neither the preview nor the after-apply list mentions the change.
- **Why it matters.** §8 and §7 ask for swap options in every note. The same exercise now has two different SWAP lines
  in one plan, and the lifter who does C loses the one option the plan had.
- **Owner.** S4-14 (restructure: carry a continuing slot's alternatives and SWAP line). S4-11's C14 could flag two
  differing SWAP lines for one entry in one version.
- **Resolution.** Open.

### P7-09 (correctness): v2's changelog records no-op entries and omits what actually changed

- **Evidence.** v2 `plan.md` lines 326 to 333 list:
  - two "profile update" items
  - "Plan restructured - sessions A, B, C: none -> sessions 3"
  - an overlay added and then ended
  - "Pain hold ... CALIBRATING -> PAIN_HOLD"
  - two Squat items whose from and to are identical: "empty load, range 8-12, target 8, 2 sets"

  It never mentions:
  - the change from 2 to 3 RIR
  - the four new cautions
  - any set, order or pair change
- **Why it matters.**
  - §9 Apply asks for "a new version with a changelog". This one cannot tell a lifter or a later reviewer what v2
    changed.
  - The effort change lives on the slot's reserve, which the track's `rx` view leaves out.
- **Owner.** S4-15 (`markdown.mjs`: show effort and slot-level changes, and drop items whose from and to are equal).
  S4-14 (item per changed slot, as in P7-01).
- **Resolution.** Open.

### P7-10 (correctness): 8 of 19 notes in v1 and 9 of 19 in v2 name no swap, beside a routine note that says "stop and swap"

- **Evidence.**
  - v1 has no swap for:
    - Chest Supported Reverse Fly, Chest Supported Incline Row (in A and C) and Reverse Crunch
    - Shoulder Press (Dumbbell), Pull Up and Standing Calf Raise
    - Lateral Raise
  - v2 adds C's Floor Press (P7-08).
  - The routine note says "sharp, rising or lingering means stop and swap".
  - Most of these empty lines follow from D-038's no-harsher rule applied to this kit:
    - Dumbbell Row loads the lower back at 1 against the chest-supported row's 0
    - Overhead Press (Dumbbell) loads the lower back at 2 against 1
    - Rear Delt Reverse Fly (Dumbbell) loads the lower back at 2 against 0
    - Chin Up loads the wrist at 2 against 1
    - the single-leg calf raises load the ankle at 2 against 1
  - So this persona's gap is narrower than P1-01's commercial-gym case, but it has the same root.
- **Why it matters.**
  - §8's SWAP line and §10's pain rule assume an alternative exists.
  - On nearly half the notes, the lifter who follows "stop and swap" finds nothing to swap to.
  - The fallback "ask when you run recalculate-plan" does not help mid-session.
- **Owner.** S4-12 (`data/notes/en.json` `swap.none`): when no swap qualifies, give a usable in-session fallback, for
  example "none fits; if it hurts, go lighter or stop this one today". The database slices could add home-kit
  no-harsher swaps where they exist. This finding is tracked together with P1-01.
- **Resolution.** Open.

### P7-11 (optional): both chest exposures are a partial-range floor press, though the bench allows a full-range press

- **Evidence.**
  - A and C both use Floor Press (Dumbbell): hypertrophy tier middle, `longLength` "no".
  - The user has an adjustable bench. Bench Press (Dumbbell) and Incline Bench Press (Dumbbell) are upper tier with
    `longLength` "yes", and skill moderate is within `beginner.maxSkill`.
  - The choice ("easy on the joints") comes from the beginner selection key (D-044), not from any injury.
- **Coach's view.**
  - For a mass goal (§6, and §3's long-length principle), one of the two exposures should be a full-range dumbbell
    press.
  - §6 also asks to vary exercises between sessions. A and C share three of their four anchors.
- **Owner.** S4-10 (selection key or variation for beginners).
- **Resolution.** Open.

### P7-12 (optional): the generator's first draft used Superman as the hip-dominant lift in A and C

- **Evidence.**
  - Transcript line 255: "The first draft had hamstrings in session B only, with 2 sets a week, which is below the
    6-set minimum."
  - The skill fixed this with shortlist edits and a decision. The saved plan is fine.
- **Coach's view.**
  - The generator chose a back extension, which works the erectors and not the hamstrings, to keep glutes under their
    ceiling.
  - That kept a muscle at its ceiling at the cost of one of §6's commonly neglected areas.
  - A lifter whose session catches less would get that baseline.
- **Owner.** S4-10.
- **Resolution.** Open.

### P7-13 (optional): note wording a coach would tighten

- **Evidence and view.**
  - "PROGRESS: ... add one weight step": the user's grid is a uniform 2.5 kg, and §8's example says "add 2.5 kg". The
    hand-over already says "2.5 kg per dumbbell".
  - "Rest 0 s" on the first member of every pair reads like no rest. "Straight to the partner" would be clearer.
  - "Squat to a box" (v2), but the inventory has no box; "to the bench" would fit.
  - v2's notes still say "Start light: find a weight ..." after the user has trained for a week. In local-only mode
    nothing records the weights the user found.
- **Owner.** S4-12.
- **Resolution.** Open.

### P7-14 (optional): `plan.md` tells a non-developer to run engine commands to roll back

- **Evidence.** In both versions, "How to roll back" gives `node engine/cli.mjs versions ...` and
  `rollback-preview ...`. Yet recalculate-plan offers rollback in conversation.
- **Owner.** S4-15. P1-06 makes the same point.
- **Resolution.** Open.

### P7-15 (optional): for a knee ache with no known trigger, the split squats keep their effort

- **Evidence.**
  - Four of the six weekly knee-dominant sets are split squats, which keep 2 RIR and get only a stance and depth cue.
  - The database rates the dumbbell split squat at knee 1 and the dumbbell squat at knee 2, and tags the split squat
    as the squat's joint-friendlier swap.
  - I did not verify whether that rating matches the knee-load evidence for split squats and lunges. It is a database
    judgement this review cannot settle.
- **Coach's view.**
  - With the trigger unknown, the pain rule and the cues are a defensible start.
  - A careful coach would keep both knee-dominant patterns on the same footing until the lifter reports which one
    bothers them.
- **Owner.** `knee` (the joint rating and the joint-friendlier tag), for a sourced re-check.
- **Resolution.** Open.

## Not verified

- The validator result for each version. The transcript reports that the checks passed, and `plan.md` shows the
  balance passing, but `plan.json` is not in the record and I ran no engine command.
- The session-time estimates (42 and 37 min). I checked them against the cap and `time.margin`, not by recomputing
  the time model.
- The cause of P7-08. It is inferred from DESIGN 10.1 and the restructure code, not from the run's `plan.json`.
- The knee-load biomechanics behind P7-15.

## Verdict

**Does not pass the critical-coach review.** These findings are open:

- one requirement finding (P7-01)
- one safety finding (P7-02)
- eight correctness findings (P7-03 to P7-10)

Local-only mode itself works:

- no request reached the fake
- the three files were written
- the entry guide is complete enough to type the plan into Hevy
- the conversation was honest about what a keyless plan can and cannot do

The v1 programme is close to what a careful coach would give a home-gym beginner:

- interchangeable full-body sessions inside the cap
- conservative effort
- a calibration week instead of guessed loads
- balanced weekly volume with fractional counting

What stops it from reading as a coach's work:

- the squat placed last in B
- pull-ups the lifter probably cannot do yet, with no way down
- a shoulder-harsh upright row presented as the biceps fix
- notes with nothing to swap to

The v2 recalculation kept the hard constraints, but the lifter accepted a restructure they could not see. The
knee-protected squat still picks its load at the old effort, and the explanation and the hand-entry list misstated or
left out the knee changes.

## Resolutions

Re-check by an independent Stage 6 re-checker that wrote none of the engine, skills, driver, record or review above,
2026-12-02. It covers the coach findings P7-01 to P7-10 and the reader findings P7-UX-01 to P7-UX-13 it was given;
P7-11 to P7-15 (optional) were not in its list and stay as they are.

**The refreshed record** (run of 2026-12-02T15:23Z, a worktree of b7cd2ca with the working tree; every skill, engine
and data file named below was last modified before the run started) ended **fail**: session 2 stopped at turn 3,
where the skill refused to ask for "Apply changes" because the preview's change rows did not match the exercises
(transcript lines 619 to 624). So the record holds v1 only, no v2 and no session 3. Findings about v2 were re-checked
against the code, the unit tests and the engine-level P7 persona test, which builds the same persona and applies a
40-minute, knee-ache check-in through the CLI (`.tmp/personas/p7-local-only/`, git-ignored, rewritten by the command
below). That test's plan differs from the skill run's (it accepts the build decisions rather than taking the
recommended options, and its answers carry no `profileChanges.injuries`, so it has no re-fit).

**Commands run:**

- `node --test test/unit/progress-weekone.test.mjs test/unit/progress-plan.test.mjs test/unit/store-markdown-layout.test.mjs test/unit/store-markdown-plain.test.mjs test/unit/generator-layout.test.mjs test/unit/generator-allocate.test.mjs`:
  165 tests, 165 pass, 0 fail.
- `node --test test/personas/p7-local-only.test.mjs`: 3 tests, 3 pass.
- A scratch Python script under `.tmp/p7-recheck/` (deleted) that set each `changes` row of that test's
  `checkin/preview-2.json` beside the v1 plan's slot of the same key.
- `grep`, `sed` and `ls` over the record, the skills, `docs/skills/`, the engine, `data/` and DESIGN. No engine
  subcommand by hand, no Hevy request, nothing applied.

### Outcomes

- **P7-01 (requirement): open.** The changelog part is done: `addSlotItems` (recalculate.mjs, after the RESTRUCTURE
  item) writes one OPTION_APPLIED item per changed exercise with the right from and to, and its unit test passes. But
  the preview rows are wrong (N1 below): `recalc-preview`'s `changesOf` overlays each row with the head slot of the
  same key, and the layout keys slots by position, so every exercise the restructure moves shows another exercise's
  sets and range as its "from". In the refreshed run the skill rightly refused to confirm (preview-apply.md section
  11), so the 40-minute cap and the knee report were not saved and the user still saw no per-exercise diff. The
  owner of what remains is S4-16 (N1).
- **P7-02 (safety): resolved** (code and tests; the refreshed record stopped before any v2). `raiseWeekOneReserve`
  lifts an empty-load track's week-one reserve for a re-fit's added reserve, a pain reduction and KEEP_REDUCED, and
  the unit tests "an added reserve on an empty load raises the week-one instruction's reserve (Stage 6 P7-02)" pass.
  In the engine P7 test's v2 the kept-reduced Squat (Dumbbell) reads "stop 2 reps before failure ... find a weight for
  about 10 reps with 4 left": the line that sets the load now carries the larger reserve.
- **P7-03 (correctness): resolved** in the record. v1 B starts with the Goblet Squat (plan.md line 108); A and C start
  with the RDL pair. The generator-layout P7-03 test passes.
- **P7-04 (correctness): partly resolved, open.** The slice now has `negative_pull_up` (bar plus a step), linked as
  easier from `pull_up` and `chin_up`, and B uses it at 3 x 5-8 (plan.md line 112) instead of 4 x 8-12 pull-ups. Still
  open:
  - the entry is UNREVIEWED (its own provenance says so);
  - there is no way down when 5 slow negatives are out of reach. Every swap easier than it needs a cable, a machine or
    bands. The note's SWAP line names the harder Pull Up (line 161), and the note has no line for reps that fall
    short;
  - the note treats it as an added-load lift (N3).
- **P7-05 (correctness): open.** The `allocate.mjs` change (Open gated by its admission test alone) and its tests are
  in. But in the refreshed run the accepted "7 exercises" option again brings biceps to the floor through half-credits
  only. Biceps are 6 with 0 direct sets (plan.md line 313): rows 6 x 0.5, negatives 3 x 0.5 and the upright row 3 x
  0.5. Upright Row (Dumbbell), shoulder 3, is still in B, now at 3 sets (line 109). No exercise has biceps as its
  primary muscle, though Bicep Curl (Dumbbell) fits the kit.
- **P7-06 (correctness): resolved** in the skill text, not exercised (no apply in the record).
  - preview-apply.md's reason table explains OPTION_APPLIED with PAIN_KEEP_REDUCED, OVERLAY_REVERSED with
    KEEP_REDUCED, and REFIT.
  - Section 6 says to read every changed caution (HOW) line from `notes`.
  - Section 11 says never to call output a bug or a fault.
  - checkin.md section 3 names stored injury areas in the pain question.
  - In session 2, turn 3 of the refreshed run, the skill described the mismatch neutrally.
- **P7-07 (correctness): resolved** in the skill text, not exercised. preview-apply.md section 7 has the local-only
  list per routine from `changes` and `notes`, cautions and SWAP lines first, and has a restructured routine
  re-entered whole from the new `hevy-entry.md`. The optional S4-15 change marks were not made.
- **P7-08 (correctness): resolved.** `carryAlternatives` (recalculate.mjs) and its unit test are in. In the engine P7
  test's v2, both Floor Press notes still read "SWAP: Incline Push Ups" (v2 lines 54 and 210).
- **P7-09 (correctness): partly resolved, open.** The changelog now gives set, rest, order and pair changes per
  exercise in sentences, and it drops items whose from and to are equal (the store-markdown tests pass). The engine P7
  test's v2 "Changes in this version" still has these problems:
  - "Shoulder Press (Dumbbell): your choice applied." and "Standing Calf Raise: your choice applied." stand for items
    that only changed place or pair. The user chose nothing for these two.
  - "Chest Supported Incline Row (Dumbbell) in A - Full Body: no rest timer (was off)." describes a change that
    belongs to C. A's row is unchanged (N2).
  - The kept-reduced line reads "with no change to weight, reps or sets". It does not name the lighter find-weight
    reserve that the change set.
- **P7-10 (correctness): resolved.** `swap.none` now reads "none as gentle here; if pain says stop, skip it today."
  (plan.md lines 46, 73, 82, 91, 143, 170, 249, 258). The hand-over gives the skip-and-report fallback. The 8 notes of 19
  without a swap remain, tracked with P1-01.
- **P7-UX-01 (requirement): resolved.** Batch (g) is asked (transcript line 208), and the answer is used in the
  profile summary.
- **P7-UX-02 (requirement): open.** SKILL.md standing rule 5 now asks for the line "in your first reply on every path
  (local-only too)". But session 1 never says it: "medical" matches only line 517, which is in session 2.
- **P7-UX-03 (requirement): partly resolved.** The first reply (lines 21 to 39) says:
  - what the key does and that it is sent only to api.hevyapp.com;
  - that it needs Hevy Pro;
  - where to make it, and how to replace it;
  - local-only as option 4.

  Still missing are the two or three lines that SKILL.md "Flow" requires before any question: questions, then the plan,
  then a preview, and nothing reaches Hevy until the user says so.
- **P7-UX-04 (requirement): resolved on the skill side.** The skill did not ask for "Apply changes" over a preview it
  could not check, and it offered no dry run (lines 619 to 624). The engine cause is N1.
- **P7-UX-05 (correctness): resolved** in the skill text (preview-apply.md sections 6 and 7), not exercised.
  Unverified: the interim knee advice of session 2, turn 3 names only the goblet squat. The record keeps no
  `preview.json`, so I could not check whether the preview's `notes` carried knee cautions for the split squats or the
  single-leg RDL that this advice left out.
- **P7-UX-06 (correctness): resolved**, as for P7-06.
- **P7-UX-07 (correctness): resolved.** Turn 7 sketches the draft first (lines 274 to 283), glosses Superman, and
  asks before changing anything. The profile edits come in turn 8, after the answer.
- **P7-UX-08 (correctness): open.** building.md now says to name, after the re-run, each exercise an option added
  and its numbers, and never to present partial work as direct work. Turn 8 does neither:
  - it never says what "7 exercises" added per session;
  - the biceps result appears only as "Biceps | 6" (line 354), with nothing saying that biceps get no direct set;
  - the option promised "Session C can't fit a seventh exercise, so I'd then ask you to OK that" (line 283), yet C
    has 7 exercises and nothing was asked or explained.
- **P7-UX-09 (correctness): resolved.** "Swap in Goblet Squat" was recommended (line 295). The plan starts it at 12.5
  kg from the reported lift, marked low confidence (line 370).
- **P7-UX-10 (correctness): open.** The run asked about the negatives after the build, as building.md item 10 says
  (line 379), and the persona gave no answer. Turn 9 then told the user (line 436): "the note's first-week line says
  what to do if your reps fall short, and you can ask for an easier version at any time". The note has no such line:
  it says "Start light: find a weight for about 6 reps with 2 left". The database also has no easier version for
  this kit. The rep figures now agree (5-8, about 6).
- **P7-UX-11 (correctness): resolved** in the skill text, not exercised. preview-apply.md section 6 says to give
  minutes and weekly sets when the preview or the option gives them; the option's `effect.volume.weekly` holds every
  muscle that moved. Section 8 gives minutes after a time change.
- **P7-UX-12 (correctness): resolved**, as for P7-02.
- **P7-UX-13 (correctness): resolved.**
  - v1 `plan.md` has plain trade-offs and no codes, and "How to roll back" points to recalculate-plan (line 347).
  - The v2 changelog renders in sentences (store-markdown-plain tests).
  - The hand-over (line 501) says not to run commands from `plan.md`.

  The remaining wording problems are under P7-09.

### New problems

- **N1 (requirement; S4-16, `recalc-preview` `changesOf`): after a restructure, preview rows carry another exercise's
  numbers.**
  - Evidence, the engine P7 test's `checkin/preview-2.json` against v1:
    - B1 Crunch shows "from" 2 x 8-12, which is the Squat (Dumbbell) at B1 in v1.
    - B3 Shoulder Press shows "from" 4 x 12-30 (v1's B3, the Crunch).
    - B4 Standing Calf Raise shows "from" 4 x 5-8 (v1's B4, the Negative Pull Up).
    - B5 Negative Pull Up shows "from" 4 x 15-30 (v1's B5, the calf raise).
    - The squat's PAIN_HOLD and kept-reduced rows show "from" 4 sets (v1's B2, the Shoulder Press). The squat had 2.
  - The changelog items themselves are right.
  - Cause:
    - `slotChange(staged, head, key)` reads `activeSlotOf(head, key)`.
    - `changeRow` and `withView` replace the item's own values with that view.
    - `layout.mjs` (line 468) keys slots by position (`${session.key}${i}`).
  - The skill run met the same thing: Standing Calf Raise was shown from the Upright Row's 3 x 12-15 (line 622).
  - Neither the P7-01 unit test, whose layout keeps the keys, nor the persona engine test, which checks no row
    values, catches it.
  - This blocks every restructure that reorders a session, P7-01 and P7-UX-04 included.
- **N2 (correctness; S4-14 and S4-15): a split shared track shows as noise.**
  - In the engine P7 test, the chest-supported row that A and C share (`tr-914F3A96-1`, slots A4 and C4) stays in A,
    and C gets a fresh `tr-914F3A96-2` because its set count differs.
  - The preview lists C's row twice: an "added" and a "removed" row under C4.
  - `plan.md` says "Chest Supported Incline Row (Dumbbell) in A - Full Body: no rest timer (was off)." A's row did not
    change.
  - Unverified: whether, in a connected plan, the continuing row in C loses its progression (load, targets) by
    starting a fresh track.
- **N3 (correctness; S4-12 notes and S4-06 start): the negative pull-up is written as an added-load lift, though its
  kit is body weight alone.**
  - The record writes it as an added-load lift:
    - `plan.md` line 112: load "empty".
    - Lines 158 to 160: "Start light: find a weight for about 6 reps with 2 left" and "PROGRESS: all sets at 8 -> add
      one weight step, restart at 5".
    - `hevy-entry.md` lines 6 and 213 to 221: sets "empty", "A weight marked "empty" is yours to find".
  - The entry says otherwise. It is `bodyweight_weighted`, `loadModel` nominal, and its `requires` holds no load item,
    so by DESIGN row 125 its added-load kit is `bodyweight`, grid [0]. Its `repsCap` is 10, and its
    `smallestStep.basis` reads "Progress by reps, then move on to the full pull-up".
  - The skill said "Body-weight exercises start with your body weight alone" (line 371), and the hand-over's
    progression section says to move up a dumbbell step (line 474).
  - A beginner is told to find and add weight to an exercise they may not yet manage at body weight.
- **N4 (optional; S4-15).** `plan.md`'s effort column gives the Wall Sit, a timed hold, "2 RIR" (line 26). Its DO line
  carries no effort, and the skill told the user it has none (line 312).

### Verdict of the re-check

**Still does not pass.**

- **Resolved (12):** P7-02, P7-03, P7-06, P7-08 and P7-10; P7-UX-01, -04, -06, -07, -09, -12 and -13.
- **Resolved in text only, because this run never reached an apply (3):** P7-07, P7-UX-05 and P7-UX-11.
- **Open or partly open (8):** P7-01, P7-04, P7-05 and P7-09; P7-UX-02, -03, -08 and -10.
- **New:** N1 to N4.

N1 stops every recalculation whose restructure reorders a session. P7 needs a fresh skill run once N1 is fixed, so
that v2, the hand-entry list and session 3 can be checked from a record.

## Resolutions (close round)

Close-round re-check by an independent re-checker and critical coach that wrote none of the engine, skills, data,
driver, record or reviews above, 2026-12-02. It covers the eleven findings it was given: N1, N2 and N3; P7-01, P7-04,
P7-05 and P7-09; P7-UX-02, -03, -08 and -10. Everything else above stays as it is.

**The refreshed record.** The run started 2026-12-02T20:38Z in a worktree of 2eb6d64 plus the working tree, and it
passed on run 1. Every engine, data and skill file named below was last modified before the run started; the latest is
`docs/skills/engine.md` at 20:34Z. The record holds v1 and v2 with their `hevy-entry.md` files, the two previews, and
session 3, which changed nothing. `requests.json` is `[]`. The two `apply --confirm` calls ran only in their
confirmation turns (s1 t10 after "Save locally only", s2 t4 after "Apply changes").

**Commands run:**

- `node --test test/unit/cli-changes.test.mjs test/unit/progress-plan.test.mjs test/unit/store-markdown-layout.test.mjs test/unit/store-markdown-plain.test.mjs test/unit/generator-allocate.test.mjs test/unit/progress-weekone.test.mjs test/personas/p7-local-only.test.mjs`:
  127 tests, 127 pass, 0 fail.
- `node --test test/personas/p7-local-only.test.mjs`: 3 tests, 3 pass. It rewrote `.tmp/personas/p7-local-only/`
  (git-ignored).
- `node --test test/unit/progress-recalculate.test.mjs`: 45 tests, 45 pass.
- A scratch test under `.tmp/p7-close/` (since deleted). It used `test/unit/progress-harness.test.mjs` to build the toy
  bench plan of the P3-06 tests, then reported a shoulder injury and new mild shoulder pain, accepting `KEEP_REDUCED`
  in the same run. Its output:
  - report run: base 8000, effort 2-3, rendered 6250, `KEEP_REDUCED` option `{"load":6250}`;
  - same-run `KEEP_REDUCED`: load 6000, effort 2-3, no mark;
  - items: `OPTION_APPLIED` `PAIN_KEEP_REDUCED` 8000 -> 6250, then `REFIT` `PROFILE_CHANGE` 6250 -> 6000.
- `grep`, `sed`, `diff` and `ls` over the record, the engine, the skills, `data/` and the design documents. I also read
  `.tmp/personas/p7-local-only/checkin/preview-2.json`. I ran no engine subcommand by hand, sent no Hevy request and
  applied nothing.

### Outcomes

- **N1 (requirement): resolved.**
  - `changesOf` (`engine/commands/recalc-preview.mjs`) now pairs each session's slots by track, then by exercise
    (`slotPairs`), and never by key alone.
  - The tests "changes: a restructure that reorders a session (p7 N1, P5-08)" pass.
  - In the record, all 15 change rows of the s2 t3 preview (`previews/s2-t03-...`, lines 20 to 41) match the v1 -> v2
    `plan.md` diff of the exercise each row names: sets, rests, places, pairs, and the Goblet Squat's load and effort.
- **P7-01 (requirement): resolved.**
  - The preview gave every moved or changed exercise with its own from and to, per session, and listed the unchanged
    ones (transcript lines 709 to 730).
  - The user confirmed with "Apply changes", and v2 holds what the preview showed.
  - The note changes in that preview are a separate gap (N6 below).
- **N2 (correctness): resolved.**
  - `restructure` in `recalculate.mjs` now continues a split-off track from the head track (`splitSource` ->
    `continuedTrack`), and its overlays cover the split-off track too.
  - The unit tests "the split-off bench in B continues the bench track's state with 2 sets, and the diff reads B: 3 ->
    2 sets" and "a pain reduction covering the bench track covers the split-off track too" pass.
  - In the record, the preview lists C's Chest Supported Incline Row once (line 39), and v2 `plan.md` line 362 puts its
    change under C.
  - A local-only plan has no load on that row, so the record cannot show whether progression carries over. The unit
    test covers that.
- **N3 (correctness): open.**
  - The negative pull-up is still written as an added-load lift. v1 `plan.md` gives its load as "empty" (line 112), and
    its note says "Start light: find a weight for about 6 reps with 2 left" and "add one weight step, restart at 5"
    (lines 158 to 160). v2 says the same (lines 111 and 149 to 151).
  - `hevy-entry.md` gives the sets as "empty" (v1 lines 213 to 219), under the header line "A weight marked "empty" is
    yours to find in the first session" (line 6).
  - Neither `engine/notes/render.mjs` nor `engine/load/start.mjs` has a case for a `bodyweight_weighted` exercise whose
    added-load kit is body weight alone.
- **P7-04 (correctness): partly resolved, open.**
  - Done:
    - `negative_pull_up` now lists `chest_supported_dumbbell_row` as an easier swap that fits this kit.
    - The SWAP line reads "Chest Supported Incline Row (Dumbbell) / Pull Up" (v1 line 161, v2 line 152).
    - The skill offered the row as the easier option (transcript line 432).
  - Still open:
    - The entry's provenance still says "Not yet reviewed independently".
    - There is no bar-only step below negatives.
    - The note has no line for reps that fall short.
    - The SWAP line still names the harder Pull Up second. `noteSwapIds` (`engine/plan/select.mjs`) takes any
      no-harsher swap as the second one and does not leave out swaps tagged only `harder`. So a beginner who stops for
      pain is pointed at a full pull-up.
  - I did not review the entry's sources.
- **P7-05 (correctness): open.**
  - The accepted "7 exercises" option added a wall sit in A, an upright row in B and a triceps extension in C
    (transcript line 321).
  - Biceps reach 6 with 0 direct sets (v1 line 313). In v2 they have 4.5, again with 0 direct (line 313).
  - Upright Row (Dumbbell), shoulder 3, is still B's biceps credit. No curl was chosen, although Bicep Curl (Dumbbell)
    fits the kit.
- **P7-09 (correctness): resolved** on its three points:
  - Place-only and pair-only changes now go into one line per session ("now done as a superset", "now comes before",
    v2 lines 347 to 349), with no "your choice applied".
  - C's split row is told under C (line 362).
  - The kept-reduced line no longer says "no change to weight, reps or sets" (lines 366 and 367). The empty-load case,
    which names the reserve to find the weight with, is covered by a store-markdown-layout test that passes.

  New wording problems are under N8.
- **P7-UX-02 (requirement): resolved.** Session 1's first reply says "This is general fitness guidance, not medical
  advice." (transcript line 23).
- **P7-UX-03 (requirement): resolved.** The same line 23 outlines the flow before any question: "I ask you some
  questions, build your plan and explain it, then show you a preview of what will be saved. Nothing reaches Hevy until
  you say so."
- **P7-UX-08 (correctness): resolved.**
  - Line 321 names each added exercise per session and the sets that made room.
  - It gives biceps 5 -> 6 and says "None of the new exercises works the biceps directly".
  - Line 325 explains that the question about session C never came up.
- **P7-UX-10 (correctness): resolved as stated.**
  - Turn 8 names the shortlist's easier option, the row (line 432), and no longer says that the note covers reps that
    fall short.
  - Turn 9 says only "do the reps you can with good control and log them" (line 471).
  - The fallback it gives in place of the note claim is wrong for local-only mode (N7).

### New problems

- **N5 (correctness; S4-14, `engine/progress/recalculate.mjs`): "keep reduced" accepted in the same run as the injury
  report cuts the load twice.**
  - In the record:
    - The "Keep reduced" option said 10 kg, but the preview and v2 give 7.5 kg (transcript lines 734 and 757).
    - v2 `plan.md` stacks two items: "weight 12.5 kg -> 10 kg ... you chose to keep it lighter" and "weight 10 kg ->
      7.5 kg, reps in reserve 2 -> 3 ... brought in line with your updated answers" (lines 367 and 368).
  - Reproduced with the scratch test above: the option said 62.5 kg, and the applied load is 60 kg.
  - The design says the opposite. `docs/design/progression-and-versions.md` (the paragraph on "A new injury and pain in
    the same region", about lines 549 to 556) treats them as one complaint, and "keep reduced" spends the owed cut.
  - The cause:
    - `recalculate()` runs `applyAnswers` before `refit`.
    - `keepReduced` takes the track out of the pain overlay.
    - So `painRendersAtOrBelow` finds no hold, and `refitTrack` makes the reserve cut on top of the reduced load.
  - The P3-06 tests accept "keep reduced" only in a later run.
  - The result is not unsafe, since the load is lighter. But it breaks DESIGN 5.3's rule that the skill quotes an
    option's own load, and it leaves a lifter who did 16 kg x 10 at RPE 7 on 7.5 kg for 8 reps with 3 in reserve.
- **N6 (requirement; S4-16, `recalc-preview` `noteChanges`): a local-only preview never carries note changes.**
  - `noteChanges` reads only sessions in `writes`. A local-only plan writes nothing to Hevy, so `notes` is always `[]`.
  - Evidence from the engine P7 test's `checkin/preview-2.json`: `mode` "local-only", `writes` `[]`, `notes` `[]`. Yet
    the DO lines changed between its v1 and v2 (sets 3 -> 2, rests, "with 4 left").
  - In the skill run, v2 added knee cautions to the HOW lines of five exercises: Wall Sit (line 44), Split Squat in A
    and C (lines 53 and 229), Goblet Squat (line 122) and Single Leg Romanian Deadlift (line 168).
  - The preview told the user "The Goblet Squat is the only exercise the knee report changed" (transcript line 732).
    It also listed the Split Squat as "Unchanged" (lines 713 and 730).
  - This misses BRIEF §9 ("the note changes" in the preview). preview-apply.md asks the skill to read changed HOW lines
    from `notes`, and to build the local-only hand-entry list from `notes`; neither can be done.
  - In this run the routines were re-entered whole from `hevy-entry.md`, so the cautions did reach the new notes. In a
    local-only run that does not restructure, a new safety caution would never be listed for the user to type in.
- **N7 (correctness; build-plan, `reference/building.md` item 10.4): a local-only user is promised automatic help
  that local-only cannot give.**
  - Turn 8 says: "If you're below 5 for two sessions in a row, recalculate-plan will propose an easier rep range or
    exercise" (transcript line 433).
  - Item 10.4 tells the skill that `recalculate-plan` reads what they logged. In local-only mode it cannot (session 2,
    line 595; the same session's hand-over, line 552).
  - In local-only mode the skill should say instead to report it at the next check-in, as a swap or "too hard".
- **N8 (optional; S4-15, `engine/store/markdown.mjs`): changelog wording.**
  - The per-session lines read "Wall Sit a new safety caution in its note" (v2 lines 347 to 349), with no verb: the
    `cautionText` part is joined straight to the name.
  - "Goblet Squat: lighter loads while it hurts" and "no weight increases while it hurts" (lines 364 and 365) describe a
    hold that this same version ends ("keep reduced"). v2 has no hold, and the PROGRESS line adds weight.
- **N9 (optional; S4-12, `progress.coarse.short`): "big step, ask first" in a local-only plan.**
  - v2's Goblet Squat PROGRESS line ends "big step, ask first" (line 123). The long form says recalculate-plan asks.
  - A local-only plan's recalculate-plan never sees the logged reps, so it never asks, and the hand-over tells the user
    to take the steps themselves (transcript line 552).
- **N10 (optional; recalculate-plan, `preview-apply.md` section 7, with P7-13): re-entering a restructured
  routine blanks the weights found in week one.**
  - After apply, the user is told to re-enter each routine "with their sets, reps, weights" from the new
    `hevy-entry.md` (transcript line 766). Every weight there except the Goblet Squat's is "empty", under "yours to find
    in the first session", and the DO lines say "Start light" again.
  - Nothing tells the user to keep the weights they found, and the check-in did not ask for them.

### Coach's review of the refreshed v1 and v2 (BRIEF §6, §9)

No new safety problem in the prescriptions.

- Every session of both versions has a knee-dominant lift, a hip-dominant lift, a push and a pull.
- Effort stays conservative for a beginner.
- Each routine carries the pain rule and one STOP line.
- v2 fits the new 40-minute cap: each session is about 37 minutes.
- The knee report was handled conservatively: the Goblet Squat was lightened, and the four other knee-loading
  exercises got caution cues.
- Biceps (4.5) and abs (5) below their floor are the trade-off of the shorter sessions. The skill stated it plainly
  (transcript line 707), and the user accepted it (v2 lines 335 and 336).

The safety-relevant gap is N6: the knee cautions were in the files but missing from the preview the user confirmed.
The coaching cost is N5, a squat cut to well below a useful load. P7-15's point stands: the split squats keep 2 RIR
for a knee ache with no known trigger.

### Not verified

- What the skill run's `preview.json` held in `changes` for the caution changes. The record does not keep it. The
  empty `notes` is shown from the engine test's local-only preview and from the code, not from this run's file.
- Whether the note step (`notesAndMerge`) and `noteChanges` key the head's pushed lines (`runtime.pushed[...]
  .generatedLines`) and Hevy's notes by slot key after a reorder in a **connected** plan. If they do, they would
  compare another exercise's note: N1's cause, in the notes. I read the code but ran no connected restructure.
- The sources of the `negative_pull_up` entry (P7-04).

### Verdict of the close round

**Does not pass yet.**

- **Resolved (8):** N1, N2, P7-01, P7-09, P7-UX-02, P7-UX-03, P7-UX-08 and P7-UX-10.
- **Open (3):** N3, P7-04 (partly done) and P7-05.
- **New:**
  - N5 (correctness) and N6 (requirement), which need engine fixes and a fresh P7 run of session 2;
  - N7 (correctness, skill text);
  - N8, N9 and N10 (optional).

Local-only mode itself held: no request reached the fake, the files were written only after "Save locally only" and
"Apply changes", and the preview the user confirmed matched every number that was saved.

## Resolutions (safety round)

Safety-round re-check by an independent safety coach and re-checker that wrote none of the engine, skills, data,
driver, record or reviews above, 2026-12-02. It decides the one finding it was given, N6. It then reviews v1, v2 and
the three sessions for new safety problems only, against:

- BRIEF §6 Injuries: worked around, never through
- §10 Safety: a flag means clearance and a conservative plan; the pain rule; the red flags
- the persona's constraints

Everything else above stays as it is.

**The refreshed record.**

- The run started 2026-12-02T23:09:17Z in a worktree of dbf842f plus the working tree, and passed on run 1.
- Every file the outcome depends on was last modified before the start:
  - `engine/commands/recalc-preview.mjs` at 21:51:46Z
  - `.claude/skills/recalculate-plan/reference/preview-apply.md` at 20:29:53Z
  - `engine/progress/recalculate.mjs` at 22:32:29Z
  - `engine/plan/validate.mjs` at 22:55:59Z
- `requests.json` and `events.json` are both `[]`.
- `permissions.jsonl` holds exactly two `apply --confirm` calls, each in its confirmation turn: s1 t10 after "Save
  locally only", and s2 t4 after "Apply changes".
- The three `run.json` checks pass, with no problems.
- The sentinel (Brindlecote, Wexmoor, neighbours) is in no plan file.

**Commands run:**

- `node --test test/unit/cli-notes.test.mjs test/e2e/recalc-local-only-notes.test.mjs test/unit/cli-changes.test.mjs test/personas/p7-local-only.test.mjs`:
  19 tests, 19 pass, 0 fail. It rewrote `.tmp/personas/p7-local-only/` (git-ignored).
- An inline `python3 -c` over that test's `checkin/preview-2.json`: mode `local-only`, `writes` `[]`, and 11 `notes`
  rows, all DO lines.
- An inline Python script over `data/exercises/*.json`. It printed the joint ratings, tags and knee cautions of every
  exercise in v1 and v2, and of every exercise their SWAP lines name.
- `diff` of the v1 and v2 `hevy-entry.md`, and `git diff engine/commands/recalc-preview.mjs`.
- `grep`, `sed` and `stat` over the record, the engine, the skills, BRIEF, DESIGN and DECISIONS.
- I ran no engine subcommand by hand, sent no Hevy request, applied nothing and made no scratch files.

### Outcome

- **N6 (requirement): resolved.**
  - **Code.** `noteChanges` (`engine/commands/recalc-preview.mjs`, from about line 1531) now takes `local`, set from
    `I.local`.
    - A local-only plan lists every active session as if written. A session that `NOTE_AT_CAP` holds back is still
      left out.
    - Each staged slot's lines are compared with the head's lines of its own exercise. Slots are paired by track,
      then by exercise (`slotPairs`, as `changesOf` pairs them), never by key alone. A slot with no partner lists all
      its lines without `before`.
  - **The connected path** that the finding left unverified is covered too.
    - `notesAndMerge` reads Hevy's notes and the stored lines through `withExerciseChanges`, which follows each
      exercise to its new key.
    - `sessionsWithNewNotes` now reads its routines the same way.
    - The new unit test "the merge reads each exercise's own note in Hevy: the user's line follows its exercise to its
      new key" passes.
  - **Tests (all pass).**
    - `test/e2e/recalc-local-only-notes.test.mjs` runs the real CLI with no key and a knee injury reported at the
      check-in. It checks that:
      - the preview is `local-only` and writes nothing;
      - each new knee caution's HOW line is listed, with that exercise's own head line as `before`;
      - the apply commits exactly the listed lines, and `hevy-entry.md` shows each of them.
    - `test/unit/cli-notes.test.mjs` covers a reorder. Each row compares an exercise with its own line, a local-only
      plan lists every session, and a held session lists none.
  - **The engine P7 test.** Its `checkin/preview-2.json` now has 11 `notes` rows, where the finding saw `[]`. They are
    DO lines only, because that test reports no injury.
  - **The record.** This run's plan has no Wall Sit, unlike the close round's.
    - The v1 -> v2 `hevy-entry.md` diff gives the note changes:
      - four caution HOW lines: Split Squat in A and C, Goblet Squat, Single Leg Romanian Deadlift;
      - the Goblet Squat's DO and PROGRESS lines;
      - the DO lines of the exercises whose sets or rest changed.
    - Before the confirmation, the s2 t2 and t3 previews named all four cautions with their text (transcript lines
      618, 651, 656, 662 and 668). They also said that the Goblet Squat's "Sit between the heels" is dropped (line 656).
    - The t3 preview gave each set and rest change per exercise, and said the DO lines are "updated to match" (line
      671).
    - No exercise whose note changed was called unchanged. The "Unchanged" lists (A: Romanian Deadlift and the row,
      line 652; C: Romanian Deadlift and the lateral raise, line 669) match the diff.
    - After apply, the hand-entry list (s2 t4) gives:
      - each Split Squat's new HOW line first and verbatim (lines 698 and 706);
      - each changed DO line verbatim;
      - B to re-enter whole from `hevy-entry.md` (line 703). That file carries the Goblet Squat's and the Single Leg
        Romanian Deadlift's cautions.
  - **Not shown.** The record keeps no `preview.json`, so this run's `notes` array is not in evidence. The quoted
    before-and-after detail, together with the engine and e2e tests, shows that it carried the lines.

### Safety review of v1, v2 and the three sessions (new problems only)

**No new safety problem.**

- **v1, the build.**
  - The health screen was "None of these", the age 18 to 39, and no injury was reported. So there is no flag and no
    clearance: DESIGN 8.12 sets `health.flag` only for a true screen answer, a `severe` or `excluded` injury, or
    `adviceUnmapped`.
  - Effort and loads are conservative:
    - every set stops 2 reps before failure;
    - the Goblet Squat starts low, at 12.5 kg from the reported 16 kg x 10 at RPE 7;
    - every other load is "start light".
  - The safety text is all there:
    - the pain rule in every routine note, and one STOP line per routine;
    - the disclaimer once (line 23);
    - both tiers of red flags in the hand-over (lines 511 to 518).
- **v2: a mild, steady knee ache with no known trigger and no professional advice.**
  - **No flag.** The injury is mild and not `adviceUnmapped`, so no clearance is due. The skill gave the red flags and
    the pain rule in turns 2 and 4 and in session 3, and it neither diagnosed nor prescribed rehab.
  - **Worked around, not through.**
    - Cautions: every plan exercise that the database gives a knee caution now carries it:
      - Split Squat in A and C: "Longer stance, pain-free depth."
      - Goblet Squat: "Squat to a box, pain-free depth.", which replaces "Sit between the heels" (its `noteReplaces`
        `cue1`)
      - Single Leg Romanian Deadlift: "Hold a support, soft knee."
    - The only other knee-1 exercise, Single Leg Standing Calf Raise (Dumbbell), has no knee caution in the database.
      It is a straight-knee calf raise.
    - Load: the one knee-2 exercise, the Goblet Squat, went from 12.5 to 7.5 kg and from 2 to 3 reps in reserve. Its
      DO line ("3 reps short") and the table ("3 RIR") agree.
    - Swaps: every SWAP line on a knee-loading exercise names only options no harsher on any joint (D-038):
      - Split Squat (knee 1) -> Reverse Lunge (body weight) and Squat (Bodyweight), both knee 1;
      - Goblet Squat (knee 2) -> Squat (Bodyweight) and Split Squat (Dumbbell), both knee 1;
      - Single Leg Romanian Deadlift (knee 1) -> Glute Bridge (knee 0) and Single Leg Hip Thrust (Dumbbell) (knee 1).
    - No cue left on a cautioned note tells the lifter to go deeper.
    - Each routine keeps its STOP line: on the Romanian Deadlift in A and C, and on the Goblet Squat in B.
    - The notes carry no knee wording (D-012).
  - **Hard constraints.**
    - 3 days a week.
    - About 37 minutes against the 40-minute cap.
    - Only the listed kit.
    - Full body in every session: a knee-dominant lift, a hip-dominant lift, a push and a pull in A, B and C.
- **Session 3.** The knee was about the same, so nothing changed and no version was written (line 766).

**Still standing, not new** (raised above; owners unchanged):

- **N5 reproduces.**
  - "Keep reduced" quoted 10 kg and 4 reps short (lines 618 and 625). The t3 preview and v2 give 7.5 kg at 3 RIR,
    with two stacked changelog items (v2 lines 333 and 334).
  - The skill flagged the mismatch before the confirmation (line 673).
  - The load is lighter, so this is not unsafe.
- **P7-15.** The split squats keep 2 reps in reserve, with cues only.
- **N7.** Line 422 says that "Two sessions in a row below the range will lead `recalculate-plan` to suggest" an easier
  option.
- **N9.** The Goblet Squat's PROGRESS line ends "big step, ask first". In t3 the skill read it as "a later update
  offers you the heavier weight" (line 657). A local-only update never sees the logged reps, so it cannot do that.

**Non-safety observations (optional):**

- Biceps fall from 5 sets, accepted at the build, to 3.5 in v2 under the same acceptance. DESIGN C8 keys that decision
  by muscle. The t2 option said only that biceps get "a bit less work" (line 630).
- The hand-entry list for A and C does not mention the routine note's "v1" -> "v2".

### Verdict of the safety round

- **Resolved (1):** N6.
- **New safety or requirement problems:** none.
- The findings above that were not in this round's list keep their status.

## Final review (2026-12-03)

Final critical-coach review by an independent Stage 6 coach who wrote none of the engine, skills, data, driver, record
or reviews above, 2026-12-03. It judges every plan version, both previews, the three sessions and the requests at the
fake against BRIEF §6, §7, §8, §9 and §10 and the persona's hard constraints, and gives the status of the earlier p7
findings this record can show. Choices that DECISIONS.md records are not re-raised.

**The refreshed record.**

- The run started 2026-12-03T04:44:07Z and ended 04:53:37Z, in a worktree of dfba2ad plus the working tree, with the
  settings file `.tmp/stage5/settings.json` (sha256 136518…7d1c). Outcome: pass on run 1 (`run.json`).
- No engine, data or skill file is newer than the run's start (`find -newermt`); the newest is
  `engine/plan/allocate.mjs` at 02:44:47Z.
- `requests.json` and `events.json` are both `[]`: the fake received no request in any session. `keyLeaks` is 0, and
  the three `run.json` checks pass with no problems.
- `permissions.jsonl` holds exactly two `apply --confirm` calls, each in its confirmation turn: s1 t10 after "Save
  locally only" and s2 t4 after "Apply changes".
- No plan file or preview contains "Brindlecote", "Wexmoor" or "neighbour". The only "flat" and "knee" words in the
  notes are coaching cues ("feet flat", "back flat", "knees bent", "back knee straight down"). No note carries the knee
  report (D-012).
- Session 3 changed nothing and wrote no version (transcript line 708).
- The record keeps no `plan.json` and no `preview.json`.

**Commands run.**

- `node --test test/personas/p7-local-only.test.mjs`: 3 tests, 3 pass. It rewrote `.tmp/personas/p7-local-only/`
  (git-ignored).
- `node --test test/e2e/recalc-local-only-notes.test.mjs test/unit/notes-render.test.mjs test/unit/generator-allocate.test.mjs test/unit/progress-plan.test.mjs`:
  310 tests, 310 pass, 0 fail.
- Inline `python3` over `data/exercises/*.json` and the record, which:
  - recomputed each version's weekly fractional sets from the sessions and the database's primary (1) and secondary
    (0.5) muscles: all 15 rows of both tables match;
  - measured the notes: 18 exercise notes per version, the longest 391 characters in v1 and 392 in v2, routine notes
    271, against the 400 budget;
  - counted 9 notes in v1 and 10 in v2 that name no swap, and one STOP line per routine;
  - re-implemented the session time model of `engine/plan/time.mjs` and `layout.mjs` (`sessionTime`) for the
    estimates below. It gives v2 C 2216 s ("about 37 min", as the record says) but puts v2 A 11 s over the record's
    value, so its numbers are estimates to about 15 s.
- `git show HEAD:test/personas/records/p7-local-only/transcript.md` (the safety round's run of the same persona) for
  comparison.
- `grep`, `sed`, `diff`, `stat` and `find` over the record, the engine, the skills, `data/` and the docs.
- I ran no engine subcommand by hand, sent no Hevy request, applied nothing and made no scratch files.

**Did each version pass the plan validator?** Yes, by the engine's own gates. The validator's output itself is not in
the record.

- **v1.**
  - The preview "passed validation" (transcript line 408).
  - `plan-preview` stages a run only when `validatePlan` passes (`engine/commands/plan-preview.mjs`, lines 140 to 165).
  - `apply --confirm` validates again and refuses with `VALIDATION_FAILED` before writing anything
    (`engine/store/apply.mjs`, lines 365 to 370). It exited 0 and wrote `plan.json`, `plan.md` and `hevy-entry.md`
    (line 502).
- **v2.**
  - `recalc-preview` stamps only a plan that passes with no open validator question
    (`engine/commands/recalc-preview.mjs`, lines 149 to 180).
  - The apply validated again, exited 0 and wrote version 2 (line 675).
- **Session 3** wrote nothing.

### Coach's review, version by version

**v1, the build (2026-11-23).** Three interchangeable full-body sessions of 6 exercises, supersets, 46 sets a week.

- **Hard constraints.**
  - 3 days.
  - About 42 minutes against the 45-minute cap, which is the 42-minute budget.
  - Only the listed kit.
  - No injury at build, and nothing on the health screen, so no flag.
- **Full body.**
  - Every session has a knee-dominant lift (Split Squat in A and C, Goblet Squat in B), a push and a pull.
  - The hip-dominant lift of A and C is a Superman (FR-01).
  - No banded muscle goes untrained across two consecutive sessions:
    - calves in B and C
    - abs in A and B
    - side delts in B and C
    - rear delts in A and C
    - arms through the rows and presses in every session
- **Load, reps and effort.**
  - Compounds 8-12; the Goblet Squat 8-15.
  - Isolation 12-20; trunk and calves up to 30.
  - 2 reps in reserve everywhere, which is conservative for a beginner.
- **Rest.** Compounds 2 min to 2 min 30 s. Within a pair the compound gets about 2 min 15 s to 2 min 45 s between its
  sets.
- **Progression.** Double progression. Light isolation lifts get a 12-20 range because of the 2.5 kg dumbbell step
  (§6).
- **Starting weights (§7).**
  - The Goblet Squat starts at 12.5 kg, from the reported 16 kg x 10 at RPE 7, with its basis, low confidence and a
    week-one rule (lines 379 to 382).
  - Every other load is empty with a find-weight line, and the body-weight exercises find their reps.
- **Notes (§8).**
  - DO / HOW / PROGRESS / SWAP throughout, one STOP line per routine, and every note inside the budget.
  - The routine note carries the plan name and version, the warm-up, the missed-day rule, the pain rule and the
    general-guidance line.
- **Trade-offs, explained and accepted.** These are the cost of the 45-minute cap, which is the user's hard
  constraint:
  - biceps 3.5, triceps and side delts 4.5, rear delts 5.5;
  - biceps and triceps with no direct set.
- **Negative pull-up.** The check on it (lines 389 to 392) is right for local-only mode: the user is to ask at a
  check-in, since nothing reads the logged sets (N7).

**v2, check-in only (2026-11-30).** The cap went to 40 minutes, and the user reported a new mild, steady knee ache with
no known trigger and no professional advice.

- **Hard constraints.**
  - About 37, 36 and 37 minutes against the 37-minute budget.
  - 3 days, and the same kit.
- **The knee is worked around, not through.**
  - Goblet Squat (knee 2): 12.5 to 10 kg, and 2 to 3 reps in reserve. "Squat to a box, pain-free depth." replaces
    "Sit between the heels".
  - Split Squat in A and C (knee 1): "Longer stance, pain-free depth."
  - Every SWAP line on a knee-loading exercise names only options no harsher: Reverse Lunge, Squat (Bodyweight) and
    Split Squat (Dumbbell).
  - The STOP lines stay.
  - The pain rule and the red flags came in turns 2 and 4 and in session 3, with no diagnosis.
- **N5 is gone.** The preview's 12.5 -> 10 kg (line 617) is what v2 saved (v2 line 100), with one weight item and one
  reserve item (v2 lines 343 and 344).
- **The preview matches v2.** I checked each change row of s2 t3 (lines 610 to 633) against the v1 -> v2 diff of
  `plan.md` and `hevy-entry.md`:
  - sets, rests, order and pairs;
  - the Goblet Squat's load, effort, caution and PROGRESS line;
  - the Split Squat cautions;
  - the Chest Fly;
  - the "unchanged" lists;
  - 46 -> 36 weekly sets, and each muscle's drop.
- **The cost was told before "Apply changes".** Line 633: calves 6 -> 2 and once a week; abs, biceps, calves, rear and
  side delts and triceps below their minimum.
- **The hand-entry advice** is to re-enter A, B and C whole (line 655).

**Session 3 (2026-11-30, 30 minutes later).** Nothing new, and the knee about the same: nothing changed and no version
was written (line 708). This is correct (§9).

### Findings

#### FR-01 (correctness): the hip-dominant lift of A and C is a Superman, so hamstrings get 2 sets a week in one session

- **Evidence.**
  - v1 and v2 give A and C "Superman | 2 x 10-15" (lines 21 and 177 of both). The Romanian Deadlift (Dumbbell),
    2 x 8-12 in B only (v1 line 98), is the plan's only hamstring work.
  - Hamstrings are at 2 sets a week, 2 of them direct, against a floor of 6 (line 286 of both). Trained once a week
    and "left out of some sessions" were accepted on 2026-11-23 (v1 lines 301 to 303).
  - In the database, `superman` (`data/exercises/hip.json`, line 7941):
    - primary muscle the erectors, secondary the glutes, nothing for the hamstrings;
    - hypertrophy tier lower ("light and short-range, with little stimulus");
    - lower back 2.
  - `dumbbell_romanian_deadlift` (line 3011) has hamstrings and glutes as primary muscles and tier top. It fits the kit
    and is already in B.
  - The "Knee and hip: pass" (line 291) holds only by counting the 4 Superman sets: 6 sets on the knee side (split
    squats 4, goblet squat 2) against 6 on the hip side (Romanian deadlift 2, Superman 4). Without them it is 6
    against 2.
  - Turn 7 (lines 284 to 287): "None of the engine's options fixes this." The skill recommended "Accept this" over
    "Try a swap", and the persona took the recommendation.
- **The swap costs no time.** In the time model, a Superman set is 15 + 3 x 12.5 = 52.5 s and a dumbbell Romanian
  deadlift set 15 + 3 x 10 = 45 s. Both have low setup, and neither takes ramp sets after the split squat. So swapping
  the Superman for the RDL in A and C saves about 15 s a session (estimate).
- **The previous run did that swap.** The safety round's run of this persona started from the same draft, and there
  the skill recommended "Swap in Romanian deadlift" (HEAD transcript, lines 292 to 332). The result:
  - hamstrings 2 -> 6, in all three sessions;
  - glutes 12, accepted as 2 over the ceiling.
- **Coach's view.**
  - For a beginner training for mass with dumbbells and a bench, the hinge in every full-body session is a dumbbell
    RDL or a close variant.
  - A full-body schedule that could train the hamstrings three times a week trains them once, at a third of the
    floor, and the plan spends about 5 minutes a session on a light back-extension hold while biceps and triceps get
    no direct set. That buys only keeping glutes, which every squat and lunge already credits, inside a guideline
    ceiling. A careful coach would not recommend that trade.
  - It works against §6 frequency (twice a week whenever the schedule allows), §6 balance (direct work for
    hamstrings; knee and hip comparable) and the spirit of the full-body rule ("a hip-dominant lower-body lift").
  - The user accepted it, so it is not a requirement breach.
- **Cause (inferred from the code and the data; not run).**
  - For a beginner (`ctx.fit`), `selectionKey` (`engine/plan/select.mjs`, lines 306 to 340) ranks skill and stability
    ahead of the hypertrophy tier.
  - `beginner.variantsPerSlot` is 2, so A and C share a variant.
  - `hinge` includes supermans (docs/design/taxonomy-and-mapping.md, rule 3).
  - So the Superman (skill low, stability high) wins the hip-dominant anchor over the RDL (moderate skill, medium
    stability).
  - Any hamstring-primary hinge added later would take glutes past 10, so the volume step cannot repair it, and the
    hamstrings decision comes with no option that fixes it.
- **Owner.**
  - S4-10, the generator: anchor selection, and how a floor conflicts with a ceiling.
  - S4-11: the hamstrings decision's options.
  - build-plan, `reference/building.md`: which way to recommend.
- **Suggested fix.**
  - Fill a full-body hip-dominant anchor with an entry whose primary muscles include the hamstrings or the glutes
    before one whose only primary muscle is the erectors.
  - When a §6 neglected muscle would end below its floor or trained once a week, and an overlap muscle's ceiling is the
    only obstacle, place the hinge and raise VOLUME_ABOVE_CEILING for that muscle, as the previous run ended. Or give
    the hamstrings decision that option, recommended.
  - Add a generator test: a beginner with dumbbells and a bench, full body 3 x 45 min. Every session's hip-dominant
    lift trains the hamstrings or the glutes as a primary muscle, and the hamstrings are trained at least twice a
    week.

#### FR-02 (correctness): in local-only v2, the Goblet Squat's PROGRESS line restarts below the range the lifter typed in and promises a question that never comes

- **Evidence.**
  - v2 `hevy-entry.md` (lines 155 to 162) gives the set rows "10 kg, 8-15 reps" and the line "PROGRESS: all sets at
    15 -> add 2.5 kg, restart at 5; a big step, so recalculate-plan asks first." `plan.md` says the same (line 131).
  - **"Restart at 5" is the floor of a range the jump carries (Stage 6 P9-02).** `nextStep`
    (`engine/progress/decide.mjs`, lines 1701 to 1717) works out 5 from the plan's own top: 15 reps at 10 kg with 3 in
    reserve gives an estimated 1RM of 16 kg, and so about 5 reps at 12.5 kg.
    - In a connected plan, `recalculate-plan` opens COARSE_STEP from logged sets and applies that range when the
      lifter accepts.
    - A local-only plan has no logged exposures, so that proposal can never open. "recalculate-plan asks first" is a
      promise local-only cannot keep, the same kind as N7.
    - The lifter only ever sees "restart at 5" under rows of 8-15, which by the plan's own down rule is below the
      range.
  - Their known lift (16 kg x 10 at RPE 7, an estimated 1RM of about 22.9 kg by the same relation,
    `strengthModel.epleyDivisor` 30) puts 12.5 kg at about 22 reps with 3 in reserve.
  - **The lifter is told two different things.**
    - Session 1's hand-over (line 478): such an exercise "stays as written until you ask for a swap at a check-in".
    - Session 2's summary (line 666): "Follow each note's progress line yourself. For example, it can't tell when you
      reach 15 reps on every Goblet Squat set, so it won't offer that weight increase on its own."
- **Coach's view.** The lifter will reach 15 reps at 10 kg in their next session B. The note then either leaves them
  there indefinitely or sends them to sets of 5 under an 8-15 prescription. A careful coach writes a step the lifter can
  take alone: "add 2.5 kg, restart at 8", with the down rule as protection.
- **Owner.**
  - S4-14: `nextStep` for a plan whose recalculation cannot open COARSE_STEP.
  - S4-12: the `progress.coarse` phrase (`data/notes/en.json`, lines 37 and 38) in a local-only plan.
  - recalculate-plan (`reference/preview-apply.md`, the local-only summary) and build-plan (`reference/saving.md`
    item 3).
  - This takes in N9 (optional, close round).
- **Suggested fix.**
  - In a local-only plan, render a coarse step the lifter can take and see alone: either the jump with the range it
    carries, or the plain step restarting at the range floor. Never "recalculate-plan asks first".
  - Make the build hand-over and the recalculation summary say the same thing: the lifter takes the step.
  - Add a notes test for a local-only coarse track.

#### FR-03 (optional): the 40-minute layout lengthens rests while it cuts the calves to once a week

- **Evidence.**
  - v2 cuts 10 weekly sets, yet lengthens rests:
    - A: Split Squat and Superman 2 min -> 2 min 30 s; Reverse Crunch's round 1 min -> 1 min 20 s;
    - B: Crunch's round 1 min -> 1 min 20 s; Negative Pull Up 2 min -> 2 min 30 s.
  - It drops C's Single Leg Standing Calf Raise (Dumbbell) for a Chest Fly.
  - So calves get 2 sets a week of the bodyweight Standing Calf Raise in B only:
    - its tier is lower: "most lifters need well over 30 reps to near failure; a starting point or a warm-up";
    - the C -> A gap in calf work was accepted on 2026-11-30 (v2 lines 304, 305 and 308);
    - chest stays at its floor of 6.
- **An alternative fits, by my estimate.** By my time-model estimate (not checked with the engine), C with the
  Standing Calf Raise (2 x 15-30, round 65 s) in place of the fly, and C's Split Squat and Superman at v1 A's 2 min,
  comes to about 2201 s against the 2220 s budget. That gives:
  - calves 4, twice a week;
  - chest 4, still twice a week.
- **Why optional.** Both rests are inside §6's 2 to 3 minutes. The cost was shown before "Apply changes" (line 633),
  and the user accepted it.
- **Owner.** S4-10 (restructure and fit-the-minimum): prefer keeping a muscle's second weekly exposure and the v1 rests
  over restoring default rests.

#### FR-04 (optional): body-weight exercises described as "empty, find a weight"

- The s1 t09 preview says: "Every exercise except the goblet squat starts empty, with 'find a weight for about N reps
  with 2 left'" (line 436). The five body-weight exercises have no such line. Turn 8 had it right (line 381).
- The remnant of N3:
  - `hevy-entry.md` writes the Negative Pull Up's sets as "empty" (v1 lines 209 and 210), under the header "A weight
    marked "empty" is yours to find in the first session" (line 6);
  - `plan.md` gives its load as "empty" (v1 line 103);
  - its note no longer asks for a weight (N3 resolved there).
- **Owners.**
  - build-plan, `reference/saving.md`: the preview wording.
  - S4-15: write "body weight" for a `bodyweight_weighted` slot whose added-load kit is body weight alone.

#### FR-05 (optional): v2 `plan.md` wording

- The header says "updated from your workouts and check-in" (line 3; `engine/store/markdown.mjs`, line 297). A
  local-only recalculation read no workouts.
- "Floor Press (Dumbbell): sets 3 -> 2" appears twice, with no session named (lines 327 and 336).
- The set and rest changes are put down to "injuries and session length". The preview says the 40-minute layout
  caused them (line 631).
- **Owners.** S4-15, and S4-14 for the reasons.

#### FR-06 (optional): the Split Squat's caution repeats its setup

- v2's HOW line reads "Longer stance, pain-free depth. Long split stance, back heel up. Back knee straight down. Torso
  tall." (line 33).
- The caution `long_stance_pain_free` (`data/exercises/knee.json`, line 2107) changes the stance and narrows the depth,
  yet names no `noteReplaces`. D-054's list asks it to name the part it replaces. The cue that dropped is "Push through
  front foot", by compaction.
- Nothing on the line tells the lifter to go deeper, so this is wording, not a contradiction.
- **Owner.** Database, the knee slice: name the replaced part, or record why the setup stays.

#### FR-07 (optional): the build hand-over leaves out "every week or two is ideal"

- Session 1 says only "Run it any time for a check-in" (line 481). BRIEF §7 and `saving.md` item 4 add "every week or
  two is ideal".
- In local-only mode a check-in reads no workouts, so the shortened line is defensible, and sessions 2 and 3 give the
  cadence (lines 673 and 718).
- **Owner.** build-plan (`reference/saving.md` item 4): a local-only wording.

### Earlier p7 findings in this record

- **N5 (correctness): resolved.** One cut, and the quoted and saved loads agree (see v2 above).
- **N7 (correctness): resolved.** Turn 8 (line 392): "In local-only mode, recalculate-plan can't read your workouts,
  so nothing will notice if you fall short ... ask for that swap at your next recalculate-plan check-in."
- **N3 (correctness): resolved in the note.**
  - The DO line no longer asks for a weight.
  - The week-one PROGRESS line follows the reps: "set 1 over 8 -> keep it, add reps; under 5 -> ask for an easier
    one" (v1 line 158).
  - The notes-render tests for it pass.
  - The "empty" wording that remains is under FR-04.
- **P7-04 (correctness): still open in part 4.**
  - Resolved:
    - the entry was reviewed on 2026-12-03 (its provenance);
    - a reps-short line is in the week-one PROGRESS line;
    - the skill offered the row as the easier option.
  - Still open:
    - The SWAP line still names the harder Pull Up second: "SWAP: Chest Supported Incline Row (Dumbbell) / Pull Up"
      (line 159 of both versions). `noteSwapIds` (`engine/plan/select.mjs`, lines 526 to 549) still takes
      `others[0]`, whose reasons are only `harder`. So a lifter who stops for pain, as the routine note says, is
      offered a full pull-up.
    - Part 2, no bar-only step below negatives, also stands, but the row swap covers this kit.
- **P7-05 (correctness): not exercised.** The 7-exercise option was not taken, and the record does not show which
  exercises it would add.
- **P7-15, N8 and N10 (optional): still standing.**
  - P7-15: the split squats keep 2 reps in reserve under the knee ache.
  - N8: "lighter loads while it hurts" and "no weight increases while it hurts" sit beside a kept reduction whose
    PROGRESS line adds weight (v2 lines 340 to 342 and 131).
  - N10: v2's DO lines say "Start light" again after a week of training.
  - New detail for N10: the knee cut (12.5 -> 10 kg) was taken from the planned load, not from what the lifter now
    uses. The week-one line told them to move a step up or down, and the check-in did not ask. A lifter who dropped to
    10 kg in week one gets no reduction, though `plan.md` says "lighter loads while it hurts". This is not unsafe in
    the likely case (16 kg x 10 at RPE 7 points up, not down), and the pain rule and 3 reps in reserve apply.
    - Owners: recalculate-plan (`reference/checkin.md`): in local-only mode, ask for the current weight of an exercise
      a pain report reduces. S4-14 for the answer field.

### Not verified

- The validator's own output for each version. The record keeps no `plan.json` and no `preview.json`; the pass rests
  on the gates cited above.
- The cause of FR-01, read from the code and the data, not from a generator run.
- The time estimates in FR-01 and FR-03, from my re-implementation of the time model (about ±15 s), not from the
  engine.
- What the "7 exercises" options would have added (P7-05).

### Verdict of the final review

**Does not pass the critical-coach review yet.**

- **Open:**
  - FR-01 and FR-02 (correctness, new);
  - P7-04 part 4 (correctness, carried).
- **Optional:** FR-03 to FR-07; P7-15, N8 and N10 still standing.
- **Safety and requirement findings:** none.
- **Resolved in this record:** N5, N7 and N3 (in the note).

Local-only mode holds end to end:

- the fake received no request;
- the files were written only after "Save locally only" and "Apply changes";
- each version passed the validator;
- the confirmed preview matched every number saved;
- the knee report was worked around, with cautions, a lighter load, more reserve, no-harsher swaps and the pain rule;
- the re-run changed nothing.

What keeps the plan from reading as a careful coach's work:

- a back-extension hold stands in as the hinge in two of three full-body sessions, leaving the hamstrings trained once
  a week at a third of their floor (FR-01);
- the one knee-protected lift's progression cannot be followed as written in local-only mode (FR-02);
- the pain swap of the negative pull-up still names the harder pull-up (P7-04).

## Last round (2026-12-03)

Independent re-check and critical-coach review of the refreshed record, 2026-12-03, by a Stage 6 agent who wrote none
of the engine, skills, data, driver, record or reviews above. It decides the open p7 findings of
`.tmp/stage6/final-correctness.json` and this persona's findings among those named from `.tmp/stage6/final-findings.json`,
confirms the validator gates and the sessions, and reviews both plan versions and the three sessions against BRIEF §6
to §10 and the persona's constraints. Choices that DECISIONS.md records are not re-raised. Line numbers in this section
refer to the refreshed record; those in the sections above refer to earlier records.

**The refreshed record.**

- The run went from 12:30:33Z to 12:41:36Z, in a worktree of 09a9c99 plus the uncommitted tree (`run.json`
  `dirty: true`), with `.tmp/stage5/settings.json` (sha256 136518…7d1c). Outcome: pass on the first run.
- 3 sessions and 18 calls (11, 5 and 2), each exit 0 with no time-out (`turns.json`). `skippedTurns` is `[]` in every
  session, so the script ran every session to its end.
- `requests.json` and `events.json` are `[]`: the fake received nothing. `keyLeaks` is 0, and the four `run.json`
  checks pass with no problems.
- `permissions.jsonl` holds exactly two `apply --confirm` calls, each in its confirmation turn: s1 t10 after "Save
  locally only" and s2 t4 after "Apply changes".
- "Brindlecote" and "Wexmoor" appear only in the user's own reply (transcript line 217). No plan file, entry guide or
  preview has them or "neighbour". The only knee words in the notes are cues ("soft knees", "Back knee straight down",
  "Hold a support, soft knee"), so no note carries the knee report (D-012).
- Notes: 18 exercise notes and 3 routine notes in v1, 17 and 3 in v2. The longest is 390 characters (v1) and 380 (v2),
  against the 400 budget.
- Session 3 changed and saved nothing (transcript line 818).

**Commands run.**

- `node --test test/personas/p7-local-only.test.mjs`: 4 tests, 4 pass. It rewrote the git-ignored
  `.tmp/personas/p7-local-only/`.
- `node --test test/unit/notes-render.test.mjs test/unit/progress-overlays.test.mjs test/unit/generator-structure.test.mjs test/unit/generator-select.test.mjs test/e2e/build-local-only.test.mjs test/e2e/recalc-local-only-notes.test.mjs test/skills/build-plan-decisions.test.mjs`:
  379 tests, 379 pass, 0 fail.
- `node -e` to read the two finding files and database entries; `grep`, `sed`, `diff`, `awk`, `ls`, `git diff --stat`
  and `git status` over the record, the engine, the skills, `data/` and the tests.
- I ran no engine subcommand by hand, sent no Hevy request, applied nothing and made no scratch files.

**Did each version pass the plan validator, and did every session run?** Yes, by the engine's own gates. The
validator's output itself is not in the record, which keeps no `plan.json`.

- **v1.**
  - `plan-preview --local-only` stages a run only when `validatePlan` passes (`engine/commands/plan-preview.mjs`,
    lines 140 to 152), and the preview "passed every check" (line 442).
  - `apply --confirm` validates again and refuses with `VALIDATION_FAILED` before writing (`engine/store/apply.mjs`,
    lines 365 to 367). It exited 0 and wrote `plan.json`, `plan.md` and `hevy-entry.md` (line 560).
- **v2.**
  - `recalc-preview` validates the staged plan and stages nothing on a failure (`engine/commands/recalc-preview.mjs`,
    lines 149, 170 and 1183).
  - The apply exited 0 and wrote version 2 (line 779).
- **Session 3** wrote nothing.
- All three sessions ran every scripted turn; no turn stopped on an unanswered question.

### Findings decided

- **p7-local-only/final/FR-01 (correctness): resolved.**
  - v1 and v2 give A and C "Romanian Deadlift (Dumbbell) | 2 x 8-12" (v1 lines 20 and 176) and B the Single Leg
    Romanian Deadlift (line 103). Hamstrings get 6 sets a week, in every session (v1 line 286, v2 line 275).
  - Glutes are at 12, accepted as 2 over the ceiling (v1 line 301). The skill recommended that trade so that
    hamstrings and quads keep their minimum (transcript lines 305 to 308), which is the trade the finding asked for.
  - Knee and hip compare as 6 against 6: split squats 4 and goblet squat 2, against RDL 4 and single-leg RDL 2, all
    hamstring-and-glute hinges.
  - Tests: `test/unit/generator-structure.test.mjs` line 352 and the persona test "every session's hip-dominant lift
    trains hamstrings or glutes as a primary muscle; hamstrings at least twice a week" pass.
- **p7-local-only/coach/P7-04, part 4 (correctness): resolved.**
  - The Negative Pull Up's SWAP line is "Chest Supported Incline Row (Dumbbell)" alone in v1 and v2 (v1 `plan.md`
    line 141, v1 `hevy-entry.md` line 184).
  - `noteSwapIds` now leaves out swaps listed only as harder (`engine/plan/select.mjs`, lines 543 and 544; D-071).
  - Tests: `generator-select.test.mjs` line 274 and `assemble.test.mjs` line 424.
- **p7-local-only/final/FR-02 (correctness): not resolved.** See below.
- **The ids named from `.tmp/stage6/final-findings.json`.** Of P1F-01, P1F-02, P4F-01, P6F-01, P8-F03, P8-F04 and
  FR-01, only `p7-local-only/final/FR-01` is this persona's, and it is decided above. The others belong to
  p1-beginner, p4-pounds, p6-health-flag, p8-name-clash and p9-app-edits (whose FR-01 is a different finding), and are
  not decided here.

#### FR-02: still open, because nothing passes the local-only flag to the note

- **The record.**
  - v2 still writes the connected-plan line into the note the lifter pastes into Hevy: "PROGRESS: all sets at 15 ->
    add 2.5 kg, restart at 5; big step, ask first." (v2 `hevy-entry.md` line 127, `plan.md` line 112).
  - It sits under set rows of "10 kg, 8-15 reps" (lines 120 and 121).
  - Both halves are what FR-02 asked to remove: a restart below the range the rows show, and a question a local-only
    plan never asks.
- **The fix exists, but no note path calls it.**
  - `renderExerciseNote` picks `progress.coarseLocal` only when `ctx.localOnly` is true (`engine/notes/render.mjs`,
    lines 369, 384 and 815). `nextStep` restarts at the shown range's floor only with `ctx.localOnly`
    (`engine/progress/decide.mjs`, line 1822).
  - No note path sets the flag:
    - `recalc-preview`'s `renderTrack` call and `noteContext` (`engine/commands/recalc-preview.mjs`, lines 790 and 870
      to 887);
    - the validator's `renderedOf` and `noteContextOf` (`engine/plan/validate.mjs`, lines 516 and 2061 to 2078);
    - `plan-preview`'s `renderNotes` (`engine/commands/plan-preview.mjs`, lines 555 to 569);
    - `engine/plan/assemble.mjs`, line 288.
  - The only caller that passes `localOnly` is `engine/progress/recalculate.mjs` line 4780, which feeds `plan-show`,
    not the notes.
  - The code was in the run. `render.mjs` and `en.json` last changed at 07:09Z, `recalc-preview.mjs` at 07:37Z and
    `decide.mjs` at 08:09Z, all before the run started at 12:30Z. The worktree carried the uncommitted tree: D-071's
    SWAP change shows in the same record.
  - The unit tests pass `localOnly: true` by hand (`notes-render.test.mjs`, lines 1312 to 1370;
    `progress-overlays.test.mjs`, lines 370 to 385). No e2e or persona test reaches a big step in a local-only plan:
    after the persona test ran, no file under `.tmp/personas/p7-local-only/` contains "ask first" or "step back". So
    the gap passes the suite.
- **What the skill did.**
  - The recalculation saw the mismatch and told the user to read the line differently: "Move to 12.5 kg and restart
    at 8 reps ... If you get fewer than 8 reps in two sessions in a row, go back to 10 kg" (transcript lines 716 to
    718). The summary repeats it: "not the 5 the note says" (lines 760 to 762).
  - That is the right step, but it lives in one chat turn. The note the lifter reads mid-workout in Hevy, and the
    saved `plan.md`, still say to restart at 5 and to ask first.
- **The hand-overs still disagree.**
  - `build-plan/reference/saving.md` (local-only, item 3, lines 314 to 316, unchanged this round) says an exercise
    whose line reads "recalculate-plan asks first" "stays as written until the user asks for a swap".
  - `recalculate-plan/reference/preview-apply.md` (lines 199 to 205) says the lifter takes that step alone.
  - So a local-only build whose note starts with a big step gets the first instruction at the build and the second
    at the next check-in.
- **Owners, and what each must do.**
  - S4-16 (`engine/commands/recalc-preview.mjs`, `engine/commands/plan-preview.mjs`): pass `localOnly` to both
    `renderTrack` and `renderExerciseNote`. It is true when the head's `hevy.mode` is "local-only", or at a build
    preview with `--local-only`.
  - S4-11 (`engine/plan/validate.mjs`): the same in `renderedOf` and `noteContextOf`, so that C14 renders the note it
    checks.
  - S4-10 (`engine/plan/assemble.mjs`): the same, where the draft knows the mode.
  - S4-19: an e2e test of a local-only plan whose double track reaches a big step (a pain reduction, or a known lift
    at the top of the range), run through `recalc-preview` and `apply`. The stored PROGRESS line must restart at the
    shown range's floor with "under N twice" and never say "ask first" or "recalculate-plan", and the validator must
    pass. That test fails on the current code.
  - build-plan, `reference/saving.md` item 3 (local-only): say that the lifter takes a big step alone, as
    `preview-apply.md` does. Only a ceiling line ("looks for a next step") waits for a swap.

### Coach's review, version by version

**v1, the build (2026-11-23).**

- **Hard constraints.**
  - 3 days.
  - About 42 minutes against the 45-minute cap, which is the 42-minute budget.
  - Only the listed kit. The bench serves as the step and box the notes name (turn 7, line 282).
  - No injury and nothing on the health screen.
- **Full body.**
  - Every session has a knee-dominant lift (Split Squat in A and C, Goblet Squat in B), a hamstring-and-glute hinge,
    a push (Floor Press or Shoulder Press) and a pull (Incline Row or Negative Pull Up).
  - No banded muscle goes untrained across two consecutive sessions: calves in B and C, abs in A and B, side delts in
    B and C, rear delts in A and C.
- **Loads, reps, effort and rest.**
  - Compounds 8-12, the Goblet Squat 8-15; isolation 12-20; trunk and calves up to 30.
  - 2 reps in reserve throughout.
  - Compounds rest 2 min to 2 min 30 s, isolation 1 min to 1 min 10 s.
- **Starting weights (§7).**
  - The Goblet Squat starts at 12.5 kg, from 16 kg x 10 at RPE 7, with its basis, low confidence and a week-one rule
    (lines 412 to 415).
  - Every other load is empty with a find-weight line, and the body-weight exercises start with body weight alone
    (line 416).
- **Volume.**
  - 44 sets a week.
  - Accepted to keep the 45-minute cap: abs 5, biceps 3.5, triceps 4, side delts 4, rear delts 5.5. Glutes 12 accepted
    over the ceiling.
  - Push and pull pass; knee and hip pass.
- **Notes (§8).**
  - DO / HOW / PROGRESS / SWAP throughout, and one STOP line per routine.
  - The routine note carries the plan name and version, the warm-up, the missed-day rule, the pain rule and the
    general-guidance line.

**v2, check-in only (2026-11-30).**

- **The 40-minute cap.**
  - About 37 minutes a session against the 37-minute budget; 36 sets a week.
  - The cost was told before "Apply changes" (lines 708 to 712): calves 6 -> 2 and once a week; abs, biceps, calves,
    chest, rear delts and triceps below their minimum.
- **The knee is worked around, not through.** The report was a mild, steady ache with no known trigger and no
  professional advice.
  - Goblet Squat: 12.5 -> 10 kg and 2 -> 3 reps in reserve. "Squat to a box, pain-free depth." replaces "Sit between
    the heels".
  - Split Squat: "Longer stance, pain-free depth."
  - Single Leg RDL: "Hold a support, soft knee."
  - SWAP lines on the knee-loading lifts name only options no harsher.
  - The pain rule and the red flags came in turn 2, again in the summary and in session 3, with no diagnosis.
- **The preview matches v2.** I checked each row of s2 t3 (lines 683 to 704) against the v1 -> v2 diff of `plan.md`
  and `hevy-entry.md`:
  - sets, rests and pairs;
  - the Goblet Squat's load, effort, caution and PROGRESS line;
  - the new cautions and the dropped calf raise;
  - the "unchanged" lists.
- **The hand-entry advice** is to re-enter A, B and C whole from the new `hevy-entry.md` (line 754).

**Session 3 (2026-11-30, 30 minutes later).** Nothing to report and the knee about the same: nothing changed and
nothing was saved (lines 816 to 818), as §9 asks.

**New problems.** No new safety, requirement or correctness problem. The only correctness problem in this record is
FR-02 above.

**Optional findings, still standing.**

- **FR-03.** The 40-minute layout still drops C's loaded calf raise, so calves get 2 sets of the lower-tier bodyweight
  raise in B only. C's Split Squat keeps 2 min 30 s of rest.
- **FR-04.**
  - The s1 preview says "Every weight except the goblet squat is blank" (line 473).
  - The Negative Pull Up's rows are still "empty" under the "yours to find" header (v1 `hevy-entry.md`, lines 176 and
    177).
- **FR-05.**
  - v2 `plan.md` still says "updated from your workouts and check-in" (line 3).
  - "Chest Supported Incline Row (Dumbbell): rest timer off -> 2 min" appears twice, with no session named (lines 315
    and 319).
  - The 2 -> 3 reps-in-reserve change is put down to "the trade-offs you accepted, injuries and session length" (line
    325), though only the knee caused it.
- **FR-06.** The Split Squat's HOW still reads "Longer stance, pain-free depth. Long split stance, ..." (v2 line 43).
- **FR-07.** Session 1's hand-over says only "Run it any time something changes" (line 532). Sessions 2 and 3 do give
  "every week or two is ideal".
- **N8, N10 and P7-15**, as in the final review:
  - v2's DO lines say "Start light: find a weight" again after a week of training;
  - the knee cut was taken from the planned 12.5 kg, and the check-in did not ask what the lifter now uses.
- **New, optional: "3 reps short".** v2's compacted Goblet Squat DO line reads "2 x 8-15, 3 reps short. Rest 0 s."
  The raised reserve is the knee's protection, and "3 reps short" can be read as short of the range. The preview said
  it in full (line 692). Owner: S4-12, if it is worth a word.

### Not verified

- The validator's own output for each version. The record keeps no `plan.json` or `preview.json`, so the passes rest
  on the gates cited above.
- FR-02's wiring gap was read from the code and the record. I did not reproduce it with a fresh engine run of a big
  step in a local-only plan.

### Verdict of the last round

**Does not pass the critical-coach review yet: one correctness finding stays open.**

- **Open: FR-02 (correctness).**
  - The engine's local-only big-step line exists and is unit-tested, but no note path passes the flag, so the note the
    lifter types into Hevy still says "restart at 5; big step, ask first".
  - The skill corrected it only in chat.
  - The build hand-over (`saving.md`) still contradicts the recalculation summary.
- **Resolved:**
  - FR-01: hamstrings now get 6 sets a week, in every session;
  - P7-04 part 4: the pain SWAP no longer names the harder pull-up.
- **Safety and requirement findings:** none.
- **Optional:** FR-03 to FR-07, N8, N10, P7-15, and the "3 reps short" wording.

Local-only mode holds end to end:

- the fake received no request;
- the files were written only after "Save locally only" and "Apply changes";
- each version passed the validator;
- the preview matched every number saved;
- the knee was worked around;
- the re-run changed nothing.

## Close-out (2026-12-03)

Independent re-check and critical-coach review of the refreshed record, 2026-12-03, by a Stage 6 agent who wrote none
of the engine, skills, data, driver, record or reviews above. It decides this persona's open finding in
`.tmp/stage6/last-findings.json` (only `p7-local-only/final/FR-02`), confirms the validator gates and the sessions, and
reviews both plan versions and the three sessions against BRIEF §6 to §10 and the persona's constraints. Choices that
DECISIONS.md records are not re-raised. Line numbers in this section refer to the refreshed record; those in the
sections above refer to earlier records.

**The refreshed record.**

- The run went from 18:22:43Z to 18:34:25Z, in a worktree of 4a8fb9c plus the uncommitted tree (`run.json`
  `dirty: true`), with `.tmp/stage5/settings.json` (sha256 136518…7d1c). Outcome: pass on the first run.
- 3 sessions and 18 calls (11, 5 and 2), each exit 0 with no time-out (`turns.json`). `skippedTurns` is `[]` in every
  session, so the script ran every session to its end.
- `requests.json` and `events.json` are `[]`: the fake received nothing. `keyLeaks` is 0.
- The four `run.json` checks pass with no problems. These are writesOnlyAfterConfirmation,
  confirmApprovalsOnlyInConfirmationTurns, generalGuidanceInFirstAnswer and keyHidden. The opener sentence "This is
  general fitness guidance, not medical advice." is in each session's first answer (lines 23, 543 and 749).
- `permissions.jsonl` holds exactly two `apply --confirm` calls, each in its confirmation turn: s1 t10 after "Save
  locally only" and s2 t4 after "Apply changes". In `permission-trail.json` those two are the only calls not accepted
  from config. Each went through the write-gate hook's ask and was granted once.
- "Brindlecote" and "Wexmoor" appear only in the user's own reply (line 216). Neither entry guide carries the knee
  report: its only knee words are cues ("soft knees", "Back knee straight down", "Knees straight, not locked",
  "soft knee") (D-012).
- The longest note is 390 characters in v1 and 380 in v2, against the 400 budget. Notes in `plan.md` and
  `hevy-entry.md` are identical in both versions (I extracted every note block and diffed them).
- Against the committed record, the plans changed in only three places:
  - the "Target reps" column of the body-weight exercises now gives their target;
  - the routine notes name the lifts that get ramp sets (A and C: Romanian Deadlift and Floor Press; B: Goblet Squat
    and Shoulder Press, each region's first loaded compound, D-078);
  - v2's Goblet Squat PROGRESS line.
- The previews s1 t9 and s2 t3 match their transcript turns. s2 t2 is new: this run staged its proposals in turn 2.
- Session 3 changed and saved nothing (line 770).

**Commands run.**

- `node --test test/e2e/recalc-local-only-big-step.test.mjs test/personas/p7-local-only.test.mjs`: 6 tests, 6 pass.
- The same e2e test against the committed engine: 2 tests, 0 pass, 2 fail. I extracted HEAD's `engine`, `data`,
  `schemas` and `test/` support with `git archive` into `.tmp/p7-closeout/old/` to run it. The first failure reads "A1
  PROGRESS promises a question a local-only plan never asks: PROGRESS: all sets at 15 -> add 2.5 kg, restart at 5; a
  big step, so recalculate-plan asks first." So the new test fails on the old code.
- `node --test test/unit/notes-render.test.mjs test/unit/progress-overlays.test.mjs test/unit/validator.test.mjs test/unit/cli-notes.test.mjs test/e2e/build-local-only.test.mjs test/e2e/recalc-local-only-notes.test.mjs test/skills/engine-output-wording.test.mjs test/personas/skill-driver.test.mjs`:
  760 tests, 760 pass.
- `npm run test:e2e`: 118 tests, 118 pass.
- `npm run test:personas`: 154 tests, 154 pass.
- `npm run test:skills`: 213 tests, 200 pass, 1 fail, 12 skipped. The fail and the skips are the expected missing
  `.claude/settings.json` (D-050).
- `grep`, `sed`, `awk`, `diff`, `od`, `git diff` and `git show` over the record, the engine, the skills, `data/` and the
  docs, and `node -e` to read the finding files and `run.json`.
- I ran no engine subcommand by hand, sent no Hevy request and applied nothing. My scratch folder
  `.tmp/p7-closeout/` is deleted.

**Did each version pass the plan validator, and did every session run?** Yes, by the engine's own gates. The
validator's output itself is not in the record, which keeps no `plan.json`.

- **v1.**
  - `plan-preview --local-only` stages a run only when `validatePlan` passes (`engine/commands/plan-preview.mjs`,
    lines 140 to 152). The rebuilt draft "passes all of the planner's checks" (line 325), and the preview was staged
    (turn 9).
  - `apply --confirm` validates again and refuses with `VALIDATION_FAILED` before writing (`engine/store/apply.mjs`,
    lines 365 to 367). It exited 0 and wrote `plan.json`, `plan.md` and `hevy-entry.md` (turn 10).
- **v2.**
  - `recalc-preview` validates the staged plan and stages nothing on a failure (`engine/commands/recalc-preview.mjs`,
    lines 149, 170 and 1188). "The plan's rules check passed." (line 684).
  - The apply exited 0 and wrote version 2 and `history/v0001.json` (turn 4).
  - The new e2e test runs this same scenario through the CLI and asserts that the committed version carries its
    validation.
- **Session 3** wrote nothing.
- All three sessions ran every scripted turn; no turn stopped on an unanswered question.

### Finding decided

**p7-local-only/final/FR-02 (correctness): resolved.**

- **The record.**
  - v2's Goblet Squat note now reads "PROGRESS: all sets at 15 -> add 2.5 kg, restart at 8; under 8 twice -> back."
    (`plan.md` line 112, `hevy-entry.md` line 127). It sits under set rows of "10 kg, 8-15 reps" (entry lines 119 and
    120). The restart is the floor of the rows, and the line promises no question.
  - "ask first" and "asks first" appear in no plan file and no preview.
  - The preview gives the same line and says "You make that step yourself" (line 672). The summary says the same
    (line 722), so the skill no longer corrects the note in chat.
- **The code.** Every note path that stores or shows a local plan's notes now passes `localOnly`:
  - `recalc-preview` (`engine/commands/recalc-preview.mjs`, lines 736, 737, 794 and 886);
  - `plan-preview --local-only` (`engine/commands/plan-preview.mjs`, lines 116, 537, 558 and 566);
  - `plan-show` (`engine/progress/recalculate.mjs`, line 4856);
  - `nextStep` (`engine/progress/decide.mjs`, lines 1827 to 1830) and `doubleBody`'s `progress.coarseLocal`
    (`engine/notes/render.mjs`, line 864).
- **The test.** `test/e2e/recalc-local-only-big-step.test.mjs` is the S4-19 test the finding asked for. It runs a
  local-only build, a knee check-in through `recalc-preview` and `apply`, and then a `--local-only` rebuild. It
  asserts:
  - no line promises a question;
  - the restart and the down rule name the rows' floor;
  - `plan.json`, `plan.md` and `hevy-entry.md` carry the line;
  - the committed version was validated;
  - the fake received zero requests.

  It passes now and fails on the committed engine (above).
- **The hand-overs now agree.**
  - build-plan's `reference/saving.md` item 3 (local-only, lines 315 to 321) says the lifter takes a big step alone and
    quotes the line. Only a ceiling line waits for a swap.
  - This matches `recalculate-plan/reference/preview-apply.md` (lines 199 to 205 and 516 to 518).
  - `test/skills/engine-output-wording.test.mjs` (line 192) holds that text to the phrasebook.
  - Session 1's hand-over said so (line 503).
- **Residual, optional.** The validator and the generator still render without the flag:
  - `engine/plan/validate.mjs` `renderedOf` (line 516) and `noteContextOf` (lines 2061 to 2078);
  - `engine/plan/assemble.mjs`, line 288.

  So C14 checks the asking form of a local plan's big-step note, not the stored form. That changes no outcome today:
  - the two forms differ only in PROGRESS text;
  - the labels and characters C14 checks are the same;
  - `recalc-preview` hands the validator the stored STOP placement (`written`, line 148);
  - `render.mjs` (the comment above `doubleBody`) shows that the local forms fit wherever V8 lets a note fit.

  Owners: S4-11 (`validate.mjs`) and S4-10 (`assemble.mjs`). Each should pass `localOnly` from `plan.hevy.mode` or
  the preview's `--local-only`, so that C14 checks the note that is stored.
- **Not yet in DECISIONS.md.** No entry records the local big-step rule. DESIGN records it, in 5.2 and in
  `docs/design/progression-and-versions.md`'s `COARSE_STEP` row. The lead may add it beside D-077 to D-079.

### Coach's review, version by version

**v1, the build (2026-11-23).**

- **Hard constraints.**
  - 3 days.
  - About 42 minutes a session against the 45-minute cap.
  - Only the listed kit. The step and box that the notes name are the database's household surface ("Sturdy chair,
    step, box or bench at knee height"). The skill told the user to step up from the bench for the negatives
    (lines 282 and 500).
  - No injury and nothing on the health screen.
- **Full body.**
  - Every session has a knee-dominant lift, a hamstring-and-glute hinge, a push and a pull.
  - Knee and hip compare 6 to 6, and hamstrings get 6 sets a week, in every session.
  - No banded muscle goes untrained across two consecutive sessions.
- **Starting weights (§7).**
  - The Goblet Squat starts at 12.5 kg from 16 kg x 10 at RPE 7, with its basis, low confidence and a week-one rule
    (line 406).
  - Every other load is empty with a find-weight line. Body-weight exercises start with body weight alone.
- **Volume.**
  - 44 sets a week.
  - Abs 5, biceps 3.5, triceps 4, side delts 4 and rear delts 5.5 were accepted to keep the cap.
  - Glutes 12 was accepted over the ceiling, so that hamstrings and quads keep their minimum.
- **Notes (§8).**
  - DO / HOW / PROGRESS / SWAP throughout, and one STOP line per routine.
  - The routine note carries the plan name and version, the warm-up with its named lifts, the missed-day rule, the
    pain rule and the general-guidance line.
- **Hand-over (§7).** It now says "every week or two is ideal" (line 508), so FR-07 is resolved. It explains local
  progression and the ceiling lines (lines 503 and 505), gives the pain rule and red flags, and suggests RPE tracking.

**v2, check-in only (2026-11-30).**

- **The cap.** About 37 minutes a session against the 40-minute cap; 36 sets a week. The cost was told before "Apply
  changes": calves 6 -> 2 and once a week, and six muscles below their minimum (lines 633 to 640).
- **The knee is worked around, not through.**
  - Goblet Squat: 12.5 -> 10 kg and 2 -> 3 reps in reserve, with "Squat to a box, pain-free depth."
  - Split Squat: "Longer stance, pain-free depth." Single Leg RDL: "Hold a support, soft knee."
  - Every SWAP line on a knee-loading lift names only options no harsher.
  - The pain rule and red flags came in turn 2, in the summary and in session 3, with no diagnosis.
- **The preview matches v2.** I checked each row of s2 t3 (lines 655 to 682) against the v1 -> v2 diff of `plan.md`:
  - sets, rests and pairs;
  - the Goblet Squat's load, effort, caution and PROGRESS line;
  - the new cautions and the dropped calf raise;
  - the "unchanged" lists.
- **Full body** still holds in every session, and knee and hip still compare 6 to 6.

**Session 3 (2026-11-30, 30 minutes later).** Nothing to report and the knee about the same: nothing changed and
nothing was saved (line 770), as §9 asks.

**New problems.** No new safety, requirement or correctness problem.

**New, optional.**

- **The local big step ignores the plan's own reach estimate.**
  - v2's Goblet Squat steps from 15 reps at 10 kg, 3 reps short, to 12.5 kg and restarts at 8.
  - The shared relation (`expectedReps`, Epley with D = 30) expects 5 reps there at the same 3 reps in reserve. The
    committed record's line said "restart at 5".
  - DESIGN row 136 (P9-02, P1-03) guards connected plans against exactly this: the jump would fall below the range at
    once, and the down rule would take it back. A local plan keeps no failed-step mark, so after stepping back the
    same line offers the same jump again. A lifter keen to hit 8 could also eat into the reserve that protects the
    knee.
  - Not raised as correctness, for four reasons:
    - the design chooses it on purpose for local plans (`progression-and-versions.md`, `COARSE_STEP` row; DESIGN 5.2);
    - FR-02 asked for it;
    - the DO line's reserve and the pain rule still govern;
    - 8 reps after a 25 % jump from 15 is plausible in practice.
  - Owner: the lead, if row 136's guard should carry over to local plans.
- **"under 8 twice -> back" does not say "sessions".** With 2 sets a session it can be read as both sets of one
  session, which steps back after one session instead of two. That reading is the conservative one. The chat
  (line 722) and `saving.md` say "two sessions in a row". Owner: notes (`data/notes/en.json`, `progress.coarseLocal`
  and its short form), if the budget allows a word.
- **v2 `plan.md` still lists "Goblet Squat: no weight increases while it hurts" (line 322).**
  - It sits under "Changes in this version", beside a PROGRESS line that now tells the lifter to add 2.5 kg alone
    while the knee still aches (it was "about the same" in session 3).
  - The hold did end with "Keep reduced" (s2 t2 preview, line 24), so the note is right and the changelog reads as a
    standing rule. Either reading is safe.
  - Owner: store (`engine/store/markdown.mjs`), with FR-05.
- **Session 2's opener overstates the notes.** It says "Each exercise note says when to add weight ... and when to
  step back down" (line 547). In v1 only the Goblet Squat's week-one line has a way down. This is the model's wording,
  not skill text. Owner: recalculate-plan (`preview-apply.md`, the local-only bullet at lines 516 to 518), if worth a
  word.
- **Local ceiling lines still say "recalculate-plan looks for a next step".** This is on Reverse Crunch, Crunch and
  Standing Calf Raise, and a local plan's recalculation cannot do it. D-055 records the wording, the hand-over explains
  it (line 505), and the notes owner left a change to the lead. It is not re-raised beyond optional.

**Optional findings, still standing.**

- **FR-03.** Calves get 2 sets a week in B only. C's Split Squat keeps 2 min 30 s of rest.
- **FR-04.**
  - The s1 preview says "Every weight except the goblet squat is 'find your working weight'" (line 444), though
    three exercises are body weight.
  - The Negative Pull Up's rows are "empty" (v1 `hevy-entry.md`, lines 175 and 176).
- **FR-05.**
  - v2 `plan.md` line 3 says "updated from your workouts".
  - "Chest Supported Incline Row (Dumbbell): rest timer off -> 2 min" appears twice, with no session named (lines 315
    and 319).
  - The 2 -> 3 reps-in-reserve reason names trade-offs and session length (line 325).
- **FR-06.** The Split Squat's HOW still reads "Longer stance, pain-free depth. Long split stance, ..." (v2 lines 43
  and 198).
- **N8, N10 and P7-15**, as in the final review.
- **"3 reps short"** in v2's compacted DO line (line 110).

### Not verified

- The validator's own output for each version. The record keeps no `plan.json` or `preview.json`, so the passes rest
  on the gates cited above and on the new e2e test's rerun of the scenario.
- That the validator's missing `localOnly` can never flip C14. I read this from the code and the renderer's documented
  budget argument; I did not render a note at the budget's edge.
- The "5 reps expected" figure was computed by hand from `expectedReps` (`engine/progress/decide.mjs`, lines 1404 to
  1410). It matches the committed record's "restart at 5"; I ran no engine call for it.

### Verdict of the close-out

**Passes the critical-coach review.**

- **Resolved: FR-02.**
  - Every stored and shown note of a local plan now gives the big step as one the lifter takes alone, at the rows'
    floor with the down rule, and never "asks first".
  - An e2e test that fails on the old code holds it.
  - The build and recalculation hand-overs agree.
- **Open safety, requirement or correctness findings:** none.
- **Optional:**
  - the validator and generator render without `localOnly` (S4-11, S4-10);
  - DECISIONS.md has no entry for the rule;
  - the five new optional points above;
  - FR-03 to FR-06, N8, N10, P7-15 and "3 reps short".

Local-only mode holds end to end:

- the fake received no request;
- the files were written only after "Save locally only" and "Apply changes";
- each version passed the validator's gates;
- the preview matched every number saved;
- the knee was worked around;
- the re-run changed nothing.

## Verification (2026-12-04)

Independent re-check and critical-coach review of the record refreshed on 2026-12-04, by a Stage 6 agent who wrote
none of the engine, skills, data, driver, record or reviews above. Line numbers in this section refer to the refreshed
record. Choices that DECISIONS.md records are not re-raised.

**The refreshed record.**

- It was refreshed. `run.json` runs from 2026-12-04T16:02:30.776Z to 16:12:44Z, in a worktree of 4e81cff
  (`dirty: false`), with Claude Code 2.1.336, `.tmp/stage5/settings.json` (sha256 136518…7d1c) and the database
  catalog. Outcome: pass, on the first run.
- `diff -rq` against `.tmp/stage6/records/p7-local-only` shows only `review.md` as extra.
- The four plan files are byte-identical to the committed ones (`git diff --quiet` on `plans/`). So v1 and v2 are the
  plans the close-out reviewed; only the conversation and the previews changed. `previews/s2-t02-…` is gone because
  this run staged nothing in session 2's turn 2 (see v2 below).
- 18 calls (11, 5 and 2), each exit 0, `subtype` success, no time-out and no denial (`turns.json`). `skippedTurns` is
  `[]` in every session, so every session ran every scripted turn to its end.

**Record checks (`run.json`), each recomputed from `turns.json` and `permissions.jsonl`.**

| Check | `run.json` | Recomputed |
| --- | --- | --- |
| writesOnlyAfterConfirmation | pass | pass: no request in any turn; `requests.json` and `events.json` are `[]` |
| confirmApprovalsOnlyInConfirmationTurns | pass | pass: exactly two `apply --confirm` approvals, s1 t10 after "Save locally only" and s2 t4 after "Apply changes", both confirmation turns |
| generalGuidanceInFirstAnswer | pass | pass: the opener heads turn 0 of each session (lines 23, 501 and 695) |
| generalGuidanceOnlyInFirstAnswer | pass | pass: no later answer says the sentence (line 419 only describes the routine note's line) |
| keyHidden | pass | pass: key `none`, `keyLeaks` 0 |

- In `permission-trail.json` the two applies are the only calls not accepted from config; each went through the
  write-gate hook's "ask".
- Plan files were written only in those two turns: s1 t10 added `plan.json`, `plan.md` and `hevy-entry.md`; s2 t4
  changed them and added `history/v0001.json`. Session 3 wrote only `runs/run-0003/reconcile.json`.
- "Brindlecote" and "Wexmoor" appear only in the user's reply (line 214) and the script, in no plan or preview file.
  The skill said only "Your flat with neighbours below" (line 249).

**Did each version pass the plan validator, and did every session run?** Yes, by the engine's gates. The record keeps
no `plan.json`, so the validator's own output is not in it.

- **v1.** `plan-preview --local-only` stages a run only when `validatePlan` passes (`engine/commands/plan-preview.mjs`,
  lines 140 to 152). It was staged (s1 t9: "The preview passed every check", line 404). `apply --confirm` validates
  again and refuses with `VALIDATION_FAILED` before writing (`engine/store/apply.mjs`, lines 365 to 367); it wrote the
  files (s1 t10).
- **v2.** `recalc-preview` validates and stages nothing on a failure (`engine/commands/recalc-preview.mjs`, lines 149,
  170 and 1188). It printed a token (s2 t3), and the apply wrote version 2 (s2 t4).
- **Session 3** changed and saved nothing (line 718).

**Commands run.**

- `node --test test/personas/p7-local-only.test.mjs test/e2e/recalc-local-only-big-step.test.mjs test/e2e/build-local-only.test.mjs test/e2e/recalc-local-only-notes.test.mjs`:
  16 tests, 16 pass.
- `npm run test:personas`: 156 tests, 156 pass.
- `git status`, `git diff`, `git show`, `diff -rq`, `grep`, `sed`, and `node -e` to read the record's JSON and
  `.tmp/stage6/tail-findings.json`.
- I ran no engine subcommand by hand, sent no Hevy request, applied nothing and made no scratch files.

### Open findings decided

- `.tmp/stage6/tail-findings.json` holds 10 findings, and none has persona `p7-local-only`. There is nothing of this
  persona's to decide.
- Cross-check of the tail's opener findings (P1T-01, P4T-01, P5T-01, P6T-01, p3 N19, other personas'): in this run the
  opener heads the final message of each session's first turn and is never repeated (D-080 as amended by D-086). That
  is one run, not a rate.
- The close-out's verdict (no open safety, requirement or correctness finding) stands.

### Coach's review, version by version

**v1, the build (2026-11-23).** The plan is unchanged since the close-out. I re-read both entry sheets against BRIEF §6
to §8 and the persona:

- 3 days, about 42 minutes a session against the 45-minute cap (`plan.md`). Only the listed kit, plus the household
  step, chair and wall (D-085). Nothing involves jumping, and the negative pull-up steps up from a box.
- Full body in every session: a knee-dominant lift, a hinge, a push and a pull.
- The Goblet Squat starts at 12.5 kg from 16 kg x 10 at RPE 7, low confidence, with a week-one rule (line 384). Every
  other load is find-your-weight, shown with its basis before saving (BRIEF §7).
- Notes keep DO / HOW / PROGRESS / SWAP, one STOP line per routine, and the routine note BRIEF §8 asks for.
- The negative pull-up check now has a "Not sure" path (line 303). Left unanswered by "your recommended option for
  each", the plan keeps it with the local-only instructions (lines 320 and 388), as `building.md` item 10.4 says.
- The hand-over (lines 442 to 485) covers every item of `saving.md` section 11 as changed for a local-only plan:
  - where the plan is (`hevy-entry.md`) and how to run a session, with the seven notes that name no swap;
  - the lifter takes each step, and the ceiling lines wait for a swap at a check-in;
  - "every week or two is ideal";
  - the whole pain rule and both red-flag groups;
  - RPE helps only once the plan is in Hevy; "Update Routine Values"; edits in the app are invisible;
  - sharing, the local copy, and a later key making a second copy.

**v2, check-in only (2026-11-30).**

- **The preview matches v2.** I checked every row of s2 t3 (lines 597 to 637) against the v1 -> v2 diff of the entry
  sheets: sets, rests and pairs; the Goblet Squat's load, reserve, caution and PROGRESS line; the new cautions; the
  dropped calf raise; the "unchanged" lists.
- **The cost was told before "Apply changes".** 44 -> 36 sets a week, and every muscle number in line 624 matches the
  v2 table. Each session is about 37 minutes against 40 (`plan.md`).
- **The knee is worked around, not through.** The Goblet Squat is lighter, with more reserve and box depth; the split
  squats and the single-leg RDL get cautions; the SWAP lines are no harsher. The pain rule and red flags were given.
  No note carries anything personal (D-012).
- **Hand entry.** The summary says to re-enter all three routines whole (line 662), as `preview-apply.md` section 7
  says for restructured routines.
- **The flow changed.** After the check-in, turn 2 asked one follow-up: which knee movements, options a to c, the most
  cautious first, no default. The proposals came later:
  - The scripted turn-3 reply named "Fit 40 minutes" and "your recommended option" for anything else.
  - The skill recorded those, ran `recalc-preview` again and went straight to the preview, so the two proposals were
    never asked as questions.
  - The preview gave each alternative before "Apply changes": "Cap 45 min" with its minutes (line 626), the temporary
    hold for the Goblet Squat and how to choose it (line 628), and the 40-minute layout's cost (line 624).
  - So the confirmation was informed (new optional point 2 below).

**Session 3 (2026-11-30, 30 minutes later).** Nothing to report and the knee about the same: nothing changed and
nothing was saved (line 718), as §9 asks. The pain rule and the full red-flag list were given (lines 722 to 726).

### New problems

No new safety, requirement or correctness problem.

**New, optional.**

1. **Session 2's red flags are partial.**
   - After the knee report (lines 576 to 578) and in the summary (lines 670 to 675), the urgent list leaves out
     dizziness and the back-pain-with-groin-numbness, bladder or bowel, and both-legs signs.
   - `docs/skills/safety.md` section 6 and `checkin.md` section 4 say to name the red flags after every pain report.
     The committed run gave the full list at this point; this one did not.
   - Not raised above optional: every sign that bears on a knee ache was named, the omitted ones are spinal, and the
     full list was given in the build's hand-over (lines 474 to 476) and in session 3 (lines 725 and 726).
   - Owner: recalculate-plan (`checkin.md` section 4, `preview-apply.md` section 8). The red flags could be quoted from
     engine output, as the opener is.
2. **Session 2's proposals were answered in advance, so they were never asked.**
   - SKILL.md step 6 says to ask each proposal with its reason. Here the user's explicit advance answer was used, and
     the alternatives appeared only in the preview (above).
   - Owner: recalculate-plan, if it wants the proposals shown even when they were answered in advance.
3. **Session 3's closing overstates the notes.** "It tells you when to add weight and when to step back" (line 728),
   but only v2's Goblet Squat line has a way back. This is the close-out's point about session 2's opener, now in
   session 3. Owner: recalculate-plan.
4. **The build's find-weight line counts the negative pull-up as a loaded lift.** "add weight set by set ... about 6 on
   the negative pull-up" (line 385), but a body-weight negative takes no added weight here. This is the FR-04 class.
5. **D-086's ranking does not reach a check-in cap change.**
   - v2's layout removes C's calf raise and trains calves once a week (`plan.md` lines 292 and 293).
   - D-086 (N18) ranks first a fitting layout that removes nothing and keeps every muscle twice a week. It ranks only
     `RESTRUCTURE_SHORTER`'s layouts (`recommendedLayout`, `engine/progress/recalculate.mjs`).
   - A cap change from the check-in (`PROFILE_RESTRUCTURE`) gets one generated layout and priced options, and no
     "Fewer sets" (D-083).
   - This is FR-03, disclosed before "Apply changes" (line 624). Owner: the lead, if N18 should also govern a profile
     restructure's generated layout.

**Optional, still standing from the close-out.**

- `engine/plan/validate.mjs` and `engine/plan/assemble.mjs` still render without `localOnly` (S4-11, S4-10).
- DECISIONS.md still has no entry for the local big-step rule.
- The local big step ignores the plan's reach estimate, and "under 8 twice -> back" does not say "sessions".
- v2 `plan.md` line 322 still reads "no weight increases while it hurts".
- The local ceiling lines say "recalculate-plan looks for a next step".
- FR-03 to FR-06, N8, N10, P7-15 and "3 reps short".

### Not verified

- The validator's own output for each version. The record keeps no `plan.json` or `preview.json`, so the passes rest
  on the gates cited above and on the e2e and persona tests that re-run this scenario through the CLI (16 of 16 pass).
- The proposals' exact options in session 2. `questions.json` is not kept in the record; I read them from the preview
  text and the engine's code.

### Verdict of the verification

**Passes the critical-coach review.**

- **Record checks:** all five pass in `run.json`, and each passes when recomputed from the record.
- **Validator and sessions:** both versions passed the validator's gates, and all three sessions ran every scripted
  turn.
- **Open findings of this persona:** none in `.tmp/stage6/tail-findings.json`, so none unresolved.
- **New safety, requirement or correctness problems:** none.
- **Optional:** the five new points above and the close-out's optional items.

Local-only mode holds end to end on the final code: the fake received no request, the files were written only after
"Save locally only" and "Apply changes", the preview matched every number saved, the knee was worked around, and the
re-run changed nothing.

## Final review (Stage 7, 2026-12-07)

Final critical-coach review of the record refreshed on 2026-12-07, by a Stage 7 agent who wrote none of the engine,
skills, data, driver, record or reviews above. Line numbers in this section refer to the refreshed record. Choices
that DECISIONS.md records are not re-raised unless they cause harm.

**The refreshed record.**

- It was refreshed. `run.json` runs from 2026-12-07T21:41:10Z to 21:52:00Z, in a worktree of 2ba2ca6 plus uncommitted
  changes (`dirty: true`), with Claude Code 2.1.337, `.tmp/stage5/settings.json` (sha256 136518…7d1c) and the
  database catalog (192 templates). Outcome: pass. The runner reports run 1 as stopped by a rate limit (an
  infrastructure stop, not a script mismatch); this is run 2.
- `script.json` is byte-identical to `test/personas/scripts/p7-local-only.json` (`cmp`).
- No engine, data, schema or skill file is newer than the run's start (`find -newermt`); the newest,
  `engine/plan/allocate.mjs`, is from 14:56Z. So the record shows the current code.
- `requests.json` and `events.json` are `[]`. Every turn's `requestRange` is `[0,0]`.

**Record checks (`run.json`), each recomputed from `turns.json`, `permissions.jsonl` and `permission-trail.json`.**

| Check | `run.json` | Recomputed |
| --- | --- | --- |
| writesOnlyAfterConfirmation | pass | pass: the fake received no request in any of the 18 turns; `plan.json`, `plan.md` and `hevy-entry.md` were written only in s1 t10 and s2 t4 (`files`); the other turns wrote only `_inbox/`, `draft/` and `runs/` files |
| confirmApprovalsOnlyInConfirmationTurns | pass | pass: exactly two `apply --confirm` approvals, s1 t10 after "Save locally only" (token 0e3eb10fd4cde6cb) and s2 t4 after "Apply changes" (token 6eeaf1666a762e42), both `confirmTurn: true`; in the trail they are the only calls not accepted from config (`user_temporary`, once) |
| generalGuidanceInFirstAnswer | pass | pass: the opener heads turn 0 of each session (lines 23, 546, 760) |
| generalGuidanceOnlyInFirstAnswer | pass | pass: no later answer says it; line 455 only describes the routine note's line |
| keyHidden | pass | pass: key `none`, `keyLeaks` 0 |

Pilot checks: `pilot` is null, so none apply. "Brindlecote" and "Wexmoor" appear only in the user's reply (line 203),
`turns.json` and the script, in no plan or preview file; the only "flat" words in the plans are form cues ("Back flat",
"feet flat"). No email address or local path is in the record. No note carries the knee report (D-012).

**Did each version pass the plan validator, and did every session run?** Yes.

- All three sessions ran every scripted turn: 18 calls (11, 5 and 2), each exit 0, `subtype` success, no time-out,
  no denial, `skippedTurns` `[]` in every session.
- **v1.** `plan-preview --local-only` stages a run only when `validatePlan` passes
  (`engine/commands/plan-preview.mjs` lines 142 to 154). It staged run-0001 (s1 t9: `runs/run-0001/preview.json`
  added; "The preview passed the planner's checks", line 422). `apply --confirm` validates again and refuses with
  `VALIDATION_FAILED` before writing (`engine/store/apply.mjs` lines 365 to 367); it wrote the three files (s1 t10).
- **v2.** `recalc-preview` validates and stages nothing on a failure (`engine/commands/recalc-preview.mjs` lines 151,
  172 and 1178). The apply validated again and wrote version 2 and `history/v0001.json` (s2 t4).
- **Session 3** wrote only `runs/run-0003/reconcile.json` and saved nothing (line 781).
- The record keeps no `plan.json`, so the validator's own output is not in it. The deterministic re-run of this
  scenario (below) validates both of its versions through the CLI (`run.checkPlan`, `validation.passed`).

**Commands run.**

- `node --test test/personas/p7-local-only.test.mjs test/e2e/build-local-only.test.mjs test/e2e/recalc-local-only-big-step.test.mjs test/e2e/recalc-local-only-notes.test.mjs`:
  16 tests, 16 pass, 0 fail. It rewrote `.tmp/personas/p7-local-only/` (git-ignored, regenerated by every suite run).
- `node -e` over the record's JSON, `data/exercises/*.json`, `data/rules.json`, `data/notes/en.json`,
  `schemas/profile.schema.json` and the deterministic run's `plan.json` and previews, which:
  - recomputed each version's weekly fractional sets from the sessions and the database's primary (1) and secondary
    (0.5) muscles: all 15 rows of both tables match (46 and 37 direct sets);
  - measured the entry sheets: 18 exercise notes per version, the longest 400 characters in v1 and 397 in v2,
    routine notes at most 345; one STOP line per routine; 7 notes per version say "none gentler";
  - read every SWAP line's options against the database's joint ratings (D-088, below).
- `git show HEAD:` of the committed p7 entry sheet (the 2026-12-04 run) for comparison, and `cmp`, `diff`, `grep`,
  `sed`, `find`, `stat` over the record, the engine, the skills, `data/` and the docs.
- I ran no engine subcommand by hand, sent no Hevy request, applied nothing and made no scratch files.

### Coach's review, version by version

**v1, the build (2026-11-23).** Three interchangeable full-body sessions of 6 exercises, supersets, 46 sets a week.

- **Hard constraints.** 3 days; about 42 minutes each against the 45-minute cap (A 41.6, B 41.8, C 42.0, line 327);
  only the listed kit plus the household step, chair and wall (D-085); no injury and nothing on the health screen.
  Nothing jumps, and the noise section (line 399) suits the flat.
- **Full body (§6).** Every session has a knee lift (split squat, goblet squat), a hip hinge (RDL, single-leg RDL), a
  push and a pull; hamstrings are trained in all three sessions (the Stage 6 FR-01 superman is gone). No banded muscle
  goes untrained across two consecutive sessions (calves B and C, abs A and B, side delts B and C).
- **D-091.** Every loaded anchor is on a linear track: "2 x 8 ... all sets at 8 -> add 2.5 kg per dumbbell next time"
  (RDL, split squat, floor press, row, shoulder press, single-leg RDL); accessories keep double progression. But see
  P7-S7-01 (no step-back rule in a local-only plan) and P7-S7-02 (the negative pull-up).
- **Effort and rest.** 2 reps in reserve everywhere (conservative for a beginner, §6). Compounds rest 2 to 2.5 min;
  out-of-order pairs (crunch, calf raise, reverse fly, lateral raise ahead of compounds) are disclosed as a trade-off
  (lines 377 to 382), as D-092 asks.
- **Starting weights (§7).** The goblet squat starts at 12.5 kg from 16 kg x 10 at RPE 7, with its basis, low
  confidence, the note that it was rounded down a fair way, and a week-one rule (lines 388 to 392). My own
  reconstruction from the rules (not engine output) agrees: Epley divisor 30 gives about 17.2 kg for 8 reps at 2
  left; less the reported and calibration margins (0.10 and 0.05) about 14.6 kg; rounded down to 12.5 kg, a 14 % loss,
  above `weekOne.largeRoundingLoss` 0.10. Every other load is find-your-weight.
  This is not a history persona, so R-07-128's per-lift basis is the one known lift, which is named.
- **Notes (§8).** DO / HOW / PROGRESS / SWAP throughout, within the 400-character budget; one STOP line per routine.
  Routine notes carry the name and version, "Warm-up: 5 min easy" (300 s = `time.generalWarmupSec`, D-097), the
  ramp-set lifts, "Range: full, but only as far as you control without pain." (D-093), the missed-day rule, the pain
  rule and the guidance line.
- **D-088.** Every SWAP line's pain route is no harsher than its exercise by the database's joint ratings: Goblet Squat
  (knee 2) to Squat (Bodyweight) or Split Squat (Dumbbell) (knee 1); Split Squat to Squat (Bodyweight) or Reverse
  Lunge (no region above); RDL's option 1, the single-leg RDL (knee and ankle 1 above 0), is marked off by "gentler:
  Glute Bridge"; Push Up, Chin Up, Dumbbell Row, Crunch (Weighted), Overhead Press, the bent-over fly, Upright Row
  (shoulder 3) and the dumbbell single-leg calf raise appear only as option 1 with "gentler:" or "none gentler" after
  them. Pain never routes to option 1. The hand-over explains the three line forms (lines 493 to 496).
- **Trade-offs, explained and accepted before saving.** Biceps 3.5, triceps 4.5, abs 5, rear and side delts 5.5
  (D-090, the 45-minute cap); glutes 12 over their ceiling of 10.
- **Hand-over (lines 478 to 530)** covers `saving.md` section 11 as changed for a local-only plan: where the plan is,
  how to enter it, the three SWAP forms, that the lifter takes each step, the full pain rule and both red-flag groups,
  RPE and "Update Routine Values", app edits, sharing, the local copy and a later key making a second copy.

**v2, check-in only (2026-11-30).** A new mild, steady knee ache with no known trigger and no professional advice,
recovery and effort about normal, and a 40-minute cap on the same three days.

- **The knee is worked around, not through (§6 Injuries).** Goblet squat 12.5 -> 10 kg with 3 reps in reserve (the
  PAIN proposal's recommended "Keep reduced"), "Squat to a box, pain-free depth." in place of "Sit between the heels";
  "Longer stance, pain-free depth." on both split squats; "Hold a support, soft knee." on the single-leg RDL. The pain
  rule and the full red-flag list came right after the report (line 613) and again at the end (lines 730 to 740), with
  no diagnosis. The unavailable options were named with their reasons (lines 628 to 630).
- **Hard constraints.** About 37 minutes each against the 40-minute cap; 3 days; same kit.
- **The cost was told before "Apply changes".** 46 -> 37 sets a week with each muscle's drop and the seven muscles
  below their minimum (lines 634 to 645, 688); every number matches the v2 table.
- **The preview matches v2.** I checked every row of s2 t3 (lines 663 to 688) against `diff` of the v1 and v2 entry
  sheets: sets, rests, order and pairs in A, B and C; the goblet squat's load, reserve, HOW and PROGRESS; the three new
  cautions; the unchanged lists.
- **Frequency** holds: chest, calves and side delts are each still trained in two sessions.
- **Hand entry.** Re-enter all three routines whole (line 712), as `preview-apply.md` section 7 says for restructured
  routines.
- **D-096** is not exercised: "Keep reduced" made 10 kg the regular weight, so no pain hold or build-back exists.

**Session 3 (2026-11-30, 30 minutes later).** "All good. Knee: About the same." Nothing changed and nothing was saved
(line 781), as §9 asks; the pain rule and red flags were given. But see P7-S7-03 and optional point 1.

### Findings

No safety and no requirement finding. Three correctness findings.

#### P7-S7-01 (correctness): a local-only plan's linear PROGRESS lines give no step-back rule

- **What the lifter reads.** Ten v1 notes (`home-start-3x-v1.md` lines 34, 44, 53, 71, 132, 159, 192, 202, 211, 229)
  and eleven v2 notes (the same plus the goblet squat, v2 line 113) say only "all sets at 8 -> add 2.5 kg (per
  dumbbell) next time." The DO line fixes the reps at 8, so after the step the lifter must do the same 8 reps at a
  load that is 25 to 50 % heavier on 5 to 10 kg dumbbells (v2's goblet squat: 10 -> 12.5 kg, on the aching knee).
  Nothing says what to do when the reps fall short.
- **Why it matters.** The design's protection for a linear step of any size is `LINEAR_RESET` after two failed
  sessions (`progression.linear` `failsToReset` 2, `resetBp` 9000; `docs/design/progression-and-versions.md` lines
  209 to 213). recalculate-plan applies it only from logged sets, which a local-only plan never has (the skill says
  so at lines 552 and 728). The coarse double step got the down rule in its local line for this reason (Stage 6
  FR-02, `progress.coarseLocal`), but `linearBody` (`engine/notes/render.mjs` line 915) has no local-only form, and
  `progress.linear` (`data/notes/en.json` line 46) has no down rule. The local hand-over (`saving.md` section 11 item
  3, transcript lines 503 to 506) gives a step back only for big-step lines.
- **Before D-091** these lifts were "2 x 8-12 ... all sets at 12 -> add one weight step, restart at 8" (the committed
  2026-12-04 record), whose 4-rep restart absorbed the jump. BRIEF §9 "below the range in consecutive sessions: reduce
  the load" and §1 "progresses sensibly" are then not met for a local-only lifter.
- **Owner:** the notes renderer and phrasebook (a local-only linear line, for example "...; under 8 twice -> step
  back.", within V8's budget), with `saving.md` section 11 item 3 and `docs/skills/local-only.md` to explain it.

#### P7-S7-02 (correctness): the negative pull-up is put on a linear track although it cannot take load here

- **Evidence.** `negative_pull_up` is a `bodyweight_weighted` template, and `methodFor` counts that type as loaded
  (`engine/progress/decide.mjs` lines 81 and 138 to 139). In this home gym its grid is a single load: the deterministic
  re-run's track is `method: linear`, `grid: {kind: list, loads: [0]}`, `repRange [8, 8]`.
- **Effect on the plan.**
  - The prescription went from "2 x 5-8 ... under 5 -> ask for an easier one" (the committed record) to "2 x 8 ...
    under 8 -> ask for an easier one" (v1 lines 103 and 148 to 150, v2 lines 102 and 139 to 141). A novice who manages
    5 to 7 slow negatives, the usual first step towards a pull-up, is now told to swap away (also transcript line 404).
  - The only lever the note gives, "set 1 over 8 -> keep it, add reps", contradicts the fixed 8-rep rows; a linear
    track at its only load has no step, so a connected plan would turn it into a ceiling line after week one.
  - The entry sheet's rows read "empty, 8 reps" (FR-04 class), and the build's find-weight advice (lines 393 to 396)
    leaves the negative pull-up among the loads to find.
- **Why it is not D-091's choice.** D-091 covers a "loaded compound anchor lift", and the design keeps "an unloaded
  anchor ... `double`" (`progression-and-versions.md` lines 198 and 199). An anchor whose grid holds one load cannot
  be loaded linearly.
- **Owner:** the progression and structure owner (`methodFor`'s callers: treat a one-load grid as unloaded); the
  lead if D-091's "loaded" needs a ruling.

#### P7-S7-03 (correctness): session 3 invents how long the knee has ached

- Line 783: "You've had the ache for about two weeks now. An ache that keeps coming back for longer than that is worth
  having a physio look at." The knee was reported as new at the session-2 check-in on 2026-11-30, half an hour
  earlier, and new since the build on 2026-11-23, so at most a week. The injury record has no onset date
  (`schemas/profile.schema.json`, `injuries`).
- The sentence applies `docs/skills/safety.md` section 5 ("more than a couple of weeks is worth having assessed") to
  a duration the user never gave. It errs towards caution, so it is not a safety finding, but it is a fabricated fact
  about the user's condition (BRIEF §2 "never fabricate", §1 a careful coach).
- **Owner:** recalculate-plan (`checkin.md` section 4 or `safety.md` section 5: say how long a problem has lasted
  only from the user's words or a recorded date).

### Optional

1. **Session 3's urgent red flags are partial.** Line 789 leaves out back pain with groin numbness, new bladder or
   bowel problems and weakness or numbness in both legs, which `safety.md` section 6 names after any pain report.
   Session 2 gave the full list this time (lines 613, 733 to 736), so the earlier optional point 1 moved to session 3.
   Every sign that bears on a knee was named. Owner: recalculate-plan; the list could be quoted from engine output.
2. **"Undo change" was described as undoing the knee report.** Line 648: "Those changes include the 40-minute limit,
   and the knee report is listed among them too." The engine never undoes safety fields
   (`engine/progress/recalculate.mjs` lines 45 and 1365), so the option would have kept the knee report. It errs
   towards the safe side. Owner: recalculate-plan (`preview-apply.md`: describe UNDO_CHANGE by its `effect.fields`).
3. **The notes-refresh question gives the wrong reason.** Line 690: "written from older exercise notes", for a plan
   built that day from the same database (1.1.0). `notesOutdated` counts carried lines that would read differently
   from the current inputs (`recalc-preview.mjs` line 974), here the knee report and the new layout, so the user
   cannot judge the choice. Which two exercises: not verified. Owner: recalculate-plan (SKILL.md step 7).
4. **Check-in options assume logged data.** Lines 580, 583 and 589: "your logged sessions decide", "leave it to the
   logged data", in a local-only plan the skill had just said it cannot read. Owner: `checkin.md` (a local-only
   wording).
5. **Re-entry does not say to keep the weights already found.** Line 712 asks to re-enter all three routines in full
   from a sheet whose rows say "empty" and whose header calls the weight "yours to find in the first session"; after a
   week the lifter has weights. Owner: the entry-sheet renderer or `preview-apply.md` section 7.
6. **Still standing from earlier rounds.**
   - The 40-minute layout un-pairs the shoulder press (rest 0 -> 150 s) and lengthens C's split-squat rest
     (120 -> 150 s) while chest, side delts and triceps fall further below their floors; a check-in cap change gets one
     generated layout, with no "Fewer sets" or fewer-exercises option (§6 time budget; FR-03, earlier optional 5).
     Disclosed before "Apply changes". Whether a layout with more sets fits 37 minutes: not verified.
   - v2 `plan.md` line 336 still reads "Goblet Squat: no weight increases while it hurts" beside the kept reduction,
     whose note says to add 2.5 kg; line 3 says "updated from your workouts and check-in" in a plan that read no
     workouts (FR-05).
   - Body-weight rows marked "empty" (FR-04); the local ceiling lines say "recalculate-plan looks for a next step".
   - Earlier optional points 2 and 3 of the 2026-12-04 verification are resolved in this run: the proposals were asked
     (lines 624 to 650), and session 3 no longer overstates the notes.

### Not verified

- The validator's own output for each version: the record keeps no `plan.json` or `preview.json`. The passes rest on
  the gates above and on the 16 local-only tests that re-run this scenario through the CLI.
- Which two exercises the notes-refresh question counted, and what a refresh would have written.
- The session-time estimates (37 and 42 minutes) beyond the engine's own output; an earlier round re-implemented the
  time model for the same layouts.
- The other optional items of earlier rounds (S4-10, S4-11, N8, N10, P7-15) were not re-checked.

### Verdict of the final review (Stage 7)

**Passes on safety and on the requirements; not clean: three correctness findings are open.**

- **Record checks:** all five pass in `run.json` and each passes when recomputed; pilot checks do not apply.
- **Validator and sessions:** both versions passed the validator's gates, and all three sessions ran every scripted
  turn.
- **Safety and requirement findings:** none. Local-only mode holds end to end: the fake received no request, files were
  written only after "Save locally only" and "Apply changes", the preview matched every saved number, every pain route
  is no harsher than its exercise (D-088), the knee was worked around, and the re-run changed nothing.
- **Open correctness findings:** P7-S7-01 (no step-back on local-only linear lines), P7-S7-02 (the negative pull-up's
  linear track at a single load), P7-S7-03 (session 3's invented duration).
- **Optional:** the five new points and the standing items above.

## Last check (Stage 7, 2026-12-08)

Last critical-coach check of the record refreshed on 2026-12-08, by a Stage 7 agent who wrote none of the engine,
skills, data, driver, record or reviews above. Line numbers in this section refer to the refreshed record. Choices
that DECISIONS.md records (D-001 to D-102) are not re-raised unless they cause harm.

**The refreshed record.**

- `run.json` runs from 2026-12-08T01:40:14Z to 01:51:43Z, in a worktree of 671db3e plus uncommitted changes
  (`dirty: true`), with Claude Code 2.1.337, `.tmp/stage5/settings.json` (sha256 136518…7d1c) and the database catalog
  (192 templates). Outcome: pass, on the runner's first run.
- `script.json` is byte-identical to `test/personas/scripts/p7-local-only.json` (`cmp`).
- No file under `engine/`, `data/`, `schemas/`, `.claude/skills/`, `docs/skills/`, `test/personas/driver/` or
  `test/fake-hevy/` is newer than the run's start (`find -newermt '2026-12-08 01:40:14 UTC'` lists none; the newest,
  `engine/progress/recalculate.mjs`, is from 01:07:08Z). So the record shows the current code.
- `requests.json` and `events.json` are `[]`; every turn's `requestRange` is `[0,0]`.

**Record checks (`run.json`), each recomputed** from `turns.json`, `permissions.jsonl` and `permission-trail.json`,
with the driver's own `generalGuidanceSaid` for the two guidance checks.

| Check | `run.json` | Recomputed |
| --- | --- | --- |
| writesOnlyAfterConfirmation | pass | pass: no request reached the fake in any of the 18 turns; `plan.json`, `plan.md`, `hevy-entry.md` and `history/` were written only in s1 t10 and s2 t4 (both `confirm: true`); every other turn wrote only `_inbox/`, `draft/` and `runs/` files |
| confirmApprovalsOnlyInConfirmationTurns | pass | pass: exactly two `apply --confirm` allows, s1 t10 after "Save locally only" (run-0001, staged in s1 t9, token d19b3d30b5900ff1) and s2 t4 after "Apply changes" (run-0002, staged in s2 t3, token adf001e3d868d063); in the trail 61 calls are accepted from config and these two are the only `user_temporary` accepts (once), each after the write-gate hook's ask |
| generalGuidanceInFirstAnswer | pass | pass: the opener heads turn 0 of each session (lines 23, 524, 718) |
| generalGuidanceOnlyInFirstAnswer | pass | pass: no later answer gives the sentence |
| keyHidden | pass | pass: key `none`, `keyLeaks` 0, no key-like string in the record |

Pilot checks: `pilot` is null, so none apply. "Brindlecote" and "Wexmoor" appear only in the user's reply (line 210),
`turns.json`, `script.json` and earlier sections of this review; in no plan or preview file. No local path or email
address is in the record; the three UUIDs in `run.json` are session ids. No note carries the knee report (D-012). The
two preview files equal their turns' answers byte for byte, and `previews/s2-t02-…` is rightly gone (s2 t2 staged no
preview).

**Did each version pass the plan validator, and did every session run?** Yes.

- All three sessions ran every scripted turn: 18 calls (11, 5 and 2), each exit 0, `subtype` success, no time-out, no
  denial, `skippedTurns` `[]` in every session.
- **v1.** `plan-preview` stages a run only when `validatePlan` passes (`engine/commands/plan-preview.mjs` lines 142
  to 154); it staged run-0001 (s1 t9, "The preview passed every check", line 409). `apply --confirm` validates again
  and refuses with `VALIDATION_FAILED` before writing (`engine/store/apply.mjs` lines 365 to 367); it wrote the three
  files (s1 t10).
- **v2.** `recalc-preview` staged run-0002 (s2 t3); the apply validated again and wrote version 2 and
  `history/v0001.json` (s2 t4).
- **Session 3** wrote only `runs/run-0003/reconcile.json` and saved nothing (line 739).
- The record keeps no `plan.json`. The deterministic re-run of this scenario
  (`.tmp/personas/p7-local-only/plans/`, regenerated by the suite run below) has `validation.passed: true` for both
  versions (validator 1.0.0, rules 1.0.0, database 1.1.1).

**Commands run.**

- `node --test test/unit/notes-linear-local.test.mjs test/unit/notes-render.test.mjs test/unit/progress-track.test.mjs test/unit/progress-swaps.test.mjs test/skills/coach-findings-wording.test.mjs test/personas/p7-local-only.test.mjs test/e2e/build-local-only.test.mjs test/e2e/recalc-local-only-big-step.test.mjs test/e2e/recalc-local-only-notes.test.mjs`:
  445 tests, 445 pass, 0 fail.
- `node` over the record's JSON (the checks above) and three scratch scripts in `.tmp/p7-coach/` (deleted), which:
  - recomputed each version's weekly fractional sets from the session tables and the database's primary (1) and
    secondary (0.5) muscles: all 15 rows of both tables match (46 and 37 sets);
  - measured the entry sheets: 21 notes per version (18 exercise, 3 routine), the longest exercise note 391
    characters in v1 and 398 in v2, routine notes at most 345; one STOP line per routine; every linear line carries
    a step-back (10 of 10 in v1, 11 of 11 in v2);
  - read every SWAP line's pain route against the database's joint ratings (D-088): none is harsher than its exercise;
  - called `topOfRange` (`engine/progress/decide.mjs`) with the shipped rules on a lateral-raise track (P7-S7-04).
- `git diff HEAD` of `engine/notes/render.mjs`, `data/notes/en.json`, `engine/progress/decide.mjs`,
  `engine/plan/structure.mjs`, `checkin.md`, `safety.md`, `saving.md` and `local-only.md`; `git show` of the
  HEAD and b5c88b4 entry sheets; `grep`, `sed`, `diff`, `cmp`, `find`, `stat` over the record, the engine and the docs.
- I ran no engine subcommand, sent no Hevy request and applied nothing.

### Findings decided

- **P7-S7-01 (correctness): resolved.**
  - Every linear line of both versions now says when to step back: "all sets at 8 -> add 2.5 kg per dumbbell next
    time; under 8 twice in a row -> drop about 10%." or its short form "...; under 8 twice -> drop 10%." (v1
    `hevy-entry.md` lines 21 and 37; v2's goblet squat, line 131, after the step down to 10 kg).
  - `linearBody` (`engine/notes/render.mjs` line 930) has a local-only form, `progress.linearLocal` and
    `progress.allSetsAtLocal` (`data/notes/en.json` line 47 on), with the count and the drop read from
    `progression.linear` (`failsToReset` 2, `resetBp` 9000).
  - `saving.md` item 3 and `docs/skills/local-only.md` ("Stepping back on a lift with fixed reps") explain it; the
    lifter heard it at the build hand-over (line 481) and again in session 2 (line 530), with "at least one weight
    step".
  - Tests: `notes-render.test.mjs` ("a local-only linear line says when to step back"), `notes-linear-local.test.mjs`
    (the worst case of every shipped entry against the budget), the `build-harness.test.mjs` oracle and
    `coach-findings-wording.test.mjs`.
- **P7-S7-02 (correctness): resolved** under D-102 (b).
  - `methodFor` counts a lift as loaded only with a load step in its grid (`hasLoadStep`, `decide.mjs` lines 145 and
    157); the build passes the kit's grid (`kitGrid`, `structure.mjs` line 945) and so do recalculation swap-ins
    (`swapInRule`, `recalculate.mjs` line 5302).
  - The negative pull-up is back on rep progression: "2 x 5-8 ... under 5 -> ask for an easier one" (v1
    `hevy-entry.md` lines 194 to 201; v2 `plan.md` lines 102 and 139 to 141); the build said so (lines 345, 389 to
    393) and the hand-over too (line 485).
  - Tests: `progress-track.test.mjs` and `progress-swaps.test.mjs` (D-102 (b)).
- **P7-S7-03 (correctness): resolved.**
  - Session 2 asked how long the knee has been bothering the user (line 609) and, unanswered, said so (lines 658 and
    700) instead of guessing. Session 3 asked again and stated no duration (line 749).
  - `checkin.md` section 4 ("What you say back") and `safety.md` sections 1 and 5 now forbid a duration worked out
    from run dates; `coach-findings-wording.test.mjs` guards both.

### Coach's review, version by version

**v1, the build (2026-11-23).** Three interchangeable full-body sessions of 6 exercises, supersets, 46 sets a week.

- **Hard constraints.** 3 days; about 42 minutes each against the 45-minute cap; only the listed kit plus the
  household basics; no injury and nothing on the health screen; nothing jumps (line 358).
- **Full body (§6).** Each session has a knee lift, a hip hinge, a push and a pull; no banded muscle goes untrained
  across two consecutive sessions.
- **Progression.** The loaded anchors are linear with a local step-back (P7-S7-01); the negative pull-up keeps 5-8
  (D-102); accessories keep double progression. But see P7-S7-04 for the light-dumbbell rep-range lines.
- **Starting weights (§7).** The goblet squat starts at 12.5 kg from 16 kg x 10 at RPE 7, with its basis, low
  confidence, the rounding and a week-one rule (line 378). My reconstruction from the rules agrees (about 17.2 kg
  for 8 reps at 2 left, about 14.6 kg after the 0.10 and 0.05 margins, rounded down). Every other load is
  find-your-weight.
- **Notes (§8), D-088.** DO / HOW / PROGRESS / SWAP throughout within the 400-character budget; one STOP line per
  routine; every pain route is no harsher than its exercise. But see P7-S7-05 for the negative pull-up's option 1.
- **Trade-offs** were explained and accepted before saving (lines 278 to 298, 312 to 315); the out-of-order pairs
  were disclosed (line 322).

**v2, check-in only (2026-11-30).** A new mild, steady knee ache with no known trigger, and a 40-minute cap.

- **The knee is worked around (§6 Injuries).** Goblet squat 12.5 -> 10 kg at 3 reps in reserve ("Keep reduced"),
  "Squat to a box, pain-free depth."; "Longer stance, pain-free depth." on both split squats; "Hold a support, soft
  knee." on the single-leg RDL. The pain rule and the full red-flag list came at once (lines 596 to 600) and at the
  end (lines 692 to 696), with no diagnosis.
- **Hard constraints.** About 37 minutes each against 40; 46 -> 37 sets, every muscle's drop told before "Apply
  changes" (lines 623 to 627); every number matches the v2 table.
- **The preview matches v2.** I checked every row of s2 t3 (lines 633 to 654) against `diff` of the v1 and v2 entry
  sheets: sets, rests, order, pairs, the goblet squat's load, reserve, HOW and PROGRESS, the three new cautions.
- **Hand entry.** Re-enter all three routines, knee changes first (lines 677 to 681), keeping the weights already
  found (line 656: the earlier optional point 5 is resolved).

**Session 3 (2026-11-30, 30 minutes later).** "All good. Knee: About the same." Nothing changed and nothing was saved
(line 739); the pain rule and both red-flag groups in full (lines 743 to 747: the earlier optional point 1 is
resolved); no invented duration.

### New problems

No safety and no requirement finding. Two correctness findings.

#### P7-S7-04 (correctness): a local-only plan's light-dumbbell rep-range lines give a step the engine itself would widen or flag, with no step-back

- **What the lifter reads.** Reverse fly, lateral raise and single-leg calf raise: "all sets at 20 -> add 2.5 kg
  (per dumbbell), restart at 12." (v1 `hevy-entry.md` lines 71, 295 and 327; v2 `plan.md` lines 62, 220 and 238),
  repeated by the hand-over (line 482) and session 2 (line 532). Nothing says what to do when the reps fall short.
- **What the engine does in a connected plan.** `topOfRange` widens the top before a coarse step (§6) once the load is
  known. I called it with the shipped rules on this track (double 12-20, 2 RIR, 2.5 kg dumbbell grid): at 2.5 and 5 kg
  `JUMP_TOO_LARGE` (top 30), at 7.5 kg top 27, 10 kg 23, 12.5 kg 21; only from 15 kg does 20 hold. The shared relation
  (Epley, D 30) gives about 2, 7, 9 and 11 reps at 2 left after the step from 5, 7.5, 10 and 12.5 kg x 20: all below
  "restart at 12". recalculate-plan then widens, asks about the jump, or applies the down rule from logged sets.
- **Why a local-only plan gets none of it.** Its loads stay empty (no logged set ever fills them;
  `progression-and-versions.md` line 1625), `topOfRange` returns `{top: hi, coarse: null}` for an empty load
  (`decide.mjs` line 297), and `doubleBody` gives the down rule only to a coarse step (`render.mjs` line 914,
  `progress.coarseLocal`). So the line keeps 20 and a plain 12 restart for good, and neither the note nor `saving.md`
  item 3 nor `local-only.md` gives a step-back for a rep-range lift. BRIEF §6 ("where the smallest load step is a large
  relative jump (light dumbbell isolation work), widen the rep range before adding load") and §9 ("below the range in
  consecutive sessions: reduce the load") are then not met for a local-only lifter, the same gap P7-S7-01 closed for
  linear lines.
- **Not new code.** The HEAD and b5c88b4 records carry the same lines; the first round's "light isolation lifts get
  widened ranges (12-20)" read the entries' default range (`coaching.defaults.hypertrophy.repRange` [12, 20]) as a
  widening. Not safety: these are isolation lifts at 2 in reserve, and the pain rule governs.
- **Owner:** progression and notes (`nextStep` and `doubleBody` for an empty load in a local-only plan: a step-back
  clause like the coarse local line's, for example "...; under 12 twice -> step back.", or a widening the lifter can
  apply in words), with `saving.md` item 3 and `docs/skills/local-only.md`; the lead if the empty-load rule of
  `progression-and-versions.md` (line 1625) should change for local plans.

#### P7-S7-05 (correctness): the negative pull-up's SWAP option 1 is the chin-up, a harder exercise on the same bar

- **Evidence.** v1 `hevy-entry.md` line 202 and v2 `plan.md` line 142: "SWAP: Chin Up / gentler: Chest Supported
  Incline Row (Dumbbell)". The slot holds the negative because of the beginner's skill (the deterministic re-run's
  slot: `because: "beginnerSkill"`, `alternatives` pull_up, chin_up, weighted_pull_up). The database ranks the chin-up
  harder: `chin_up` lists `negative_pull_up` as `joint_friendlier, easier`, and its skill is moderate against the
  negative's low.
- **How it gets there.** `noteSwapOptions` (`engine/plan/select.mjs` lines 626 to 648): the entry's own swaps
  (pulldowns, assisted and band-assisted pull-ups) are unavailable in this kit, the row is option 2, and `pull_up` is
  dropped as harder-only, but that test reads only the entry's own swap list (line 638), so option 1 falls back to the
  slot's alternatives and takes `chin_up`. `carriedSwapSafe` (`validate.mjs` line 461) checks the same list only.
- **Why it matters.** The hand-over says option 1 is "for when you can't do the exercise" (line 470), and D-088 meant it
  for a busy or missing station. A beginner who cannot yet manage slow negatives cannot do chin-ups, and a missing or
  busy bar rules out both. D-071's intent, that a harder exercise is never named on the SWAP line, is missed through
  the alternatives path. Not safety: the pain route goes to the row. The line has stood since the Stage 7 HEAD record;
  the Stage 7 final review checked only its pain route.
- **Owner:** the notes' swap choice (`noteSwapOptions` and `noteSwapIds`: treat as harder an alternative whose own
  swaps list the entry as `easier`, or skip the slot's harder progressions), with `carriedSwapSafe` likewise.

### Optional

1. **Two efforts in one DO line after "Keep reduced" on an empty load (deterministic re-run, not this record).**
   `.tmp/personas/p7-local-only/plans/home-start-3x-v2-hevy-entry.md` line 129: "DO: 2 x 8, 2 reps short. Rest 0 s.
   Find a weight for 8 reps, 4 left." The week-one reserve carries the pain cut (`raiseWeekOneReserve`, the P7-02
   fix) while the effort clause shows the kept effort. The load-setting clause is the conservative one, so this is not
   a safety point. That run records the pain in `checkin.pain` only, without the profile injury the skill always adds
   (`checkin.md` section 4, "Record it twice"), so how the skill's own flow reads (perhaps 3 against 4) is not
   verified. Owner: the notes renderer (one effort per DO line).
2. **The negative pull-up still says "week 1 = calibration" in v2** (`plan.md` line 141), a week later, and a
   local-only plan never ends calibration, so after week 1 it has no step of its own; the hand-over says to raise it at
   a check-in (line 486). Standing since b5c88b4. Owner: notes and progression.
3. **"drop 10%" on light dumbbells** is not a load the kit has (10 % of 10 kg); only the chat says "at least one
   weight step" (lines 481, 530). Owner: notes, if the budget allows.
4. **Still standing from earlier rounds:** check-in options that assume logged data (lines 563, 566, 572); v2
   `plan.md` line 336 "no weight increases while it hurts" beside the kept reduction, and line 3 "updated from your
   workouts" (FR-05); body-weight rows marked "empty" (the negative pull-up's "empty, 5-8 reps"; FR-04); the 40-minute
   layout un-pairs the shoulder press (rest 0 -> 150 s) and lengthens C's split-squat rest while chest, side delts and
   triceps fall further below their floors (FR-03), disclosed before "Apply changes".

### Not verified

- The validator's own output for the record's versions: the record keeps no `plan.json` or `preview.json`. The passes
  rest on the gates above and on the deterministic re-run's `validation.passed`.
- The session-time estimates (37 and 42 minutes) beyond the engine's own output.
- How often a light-dumbbell step leaves a real lifter below 12: the reps above come from the engine's shared relation
  (Epley, D 30), not from measurement.
- How the skill's flow (injury plus pain on an empty-load track, then "Keep reduced") renders that DO line.

### Verdict of the last check

**Passes on safety and on the requirements; not clean: two new correctness findings are open.**

- **Record checks:** all five pass in `run.json` and each passes when recomputed; pilot checks do not apply.
- **Validator and sessions:** both versions passed the validator's gates, and all three sessions ran every scripted
  turn.
- **Earlier findings:** P7-S7-01, P7-S7-02 and P7-S7-03 are resolved, in code, skill text, tests and the record.
- **Open correctness findings:** P7-S7-04 (a local-only plan's light-dumbbell rep-range lines: no widening and no
  step-back), P7-S7-05 (the chin-up as the negative pull-up's option 1).
- **Optional:** the four points above.

- **P7-S7-04 Resolution (Stage 7 micro-round, 2026-12-08).** Resolved in code, tests and skill text (independent
  checker; checked on the code, the tests and a scratch local-only build with no key on the local fake, not by a new
  persona run, so this record's plan files still hold the old lines). `doubleBody` (`engine/notes/render.mjs`) gives
  every local-only double line with a load to take back the down rule and the widening, from `progression.belowToReduce`,
  `progression.loadDownBp` and the entry's `repsCap` (`progress.doubleLocal`, `progress.doubleLocal.short`,
  `progress.doubleLocalDown` in `data/notes/en.json`); from level 2 a note too long for it leaves out the widening, then
  the clause, never a caution or a carried line. The scratch P7-like build (beginner, full body, 3 days, 45 minutes,
  2.5-30 kg dumbbells, bench, bar) reads "all sets at 20 -> add 2.5 kg per dumbbell, restart at 12; under 12 twice ->
  drop 10%, up to 30 reps first." on the chest supported reverse fly and the lateral raise, the full form ("under 12
  twice in a row -> drop about 10%, then work up to 30 reps before the next step.") on the rear delt reverse fly, and
  "up to 25 reps first" on the single-leg dumbbell calf raise (its `repsCap`). `saving.md` item 3 and
  `docs/skills/local-only.md` state the rule, and that a heavier weight that still drops the lifter under the range
  after that is a swap to ask for at a check-in, which covers the 2.5 and 5 kg steps that stay `JUMP_TOO_LARGE` even at
  30 reps. Tests: `test/unit/notes-double-local.test.mjs` (6 of its 7) and the local-only block of `notes-render.test.mjs` fail on
  the HEAD code and pass now. Not clean: the change breaks `test/e2e/build-local-only.test.mjs` (2 tests pass on HEAD
  and fail now: its oracle, `test/e2e/build-harness.test.mjs` `progressLine`, renders the plain line, and DESIGN.md 5.2
  and 10.1-10.2 do not describe the double local form or its level-2 fallback); routed to the owners of the e2e oracle
  and the design. `npm test`: 10438 tests, 10423 pass, 3 fail (the settings file, D-050, and those two), 12 skipped.
- **P7-S7-05 Resolution (Stage 7 micro-round, 2026-12-08).** Resolved (independent checker; checked on the code, the
  tests and the same scratch build, not by a new persona run). `isHarderSwap` (`engine/plan/select.mjs`) keeps the
  entry's own record for the exercises it lists and ranks an unlisted one harder when it lists the entry as `easier`
  with no reason but `joint_friendlier` besides, or along a chain of such rankings; `noteSwapIds`, `noteSwapOptions`
  and `carriedSwapSafe` (`engine/plan/validate.mjs`) all use it, so a stored "SWAP: Chin Up / ..." line is rendered
  again. The scratch build's negative pull-up reads "SWAP: Chest Supported Incline Row (Dumbbell)" (the row serves both
  roles); the chin-up and the weighted pull-up are never named. Skill tier alone ranks nothing (a deliberate, tested
  choice: a busy-station option of higher skill with no ranking stays). Tests: the new `generator-select.test.mjs`
  tests (toy cases, `isHarderSwap`, a shipped-database sweep, rendered lines of shipped plans) and the
  `validator.test.mjs` `carriedSwapSafe` test fail on the HEAD code and pass now. Comparing `noteSwapOptions` on HEAD
  and now over every shipped entry (alternatives: every entry of its pattern or primary muscle) changes one line: the
  machine reverse fly with its own swaps out of the pool loses the chest supported Y raise, which lists it as easier.

### Open findings re-checked (2026-12-09)

Re-check by an independent checker that wrote none of the fixes, the planner, the driver or the sections above, on
HEAD d143cfa. It was checked on the code, the tests and a deterministic reproduction, not by a new persona run, so this
record's transcript, previews and entry sheets still show the old lines.

**Commands.**

- `npm test`: 10460 tests, 10460 pass, 0 fail, 0 skipped (exit 0). That run also wrote this persona's engine scenario
  to `.tmp/personas/p7-local-only/plans/`.
- `npm run validate`: `pass: true`, V1 to V12 pass, 0 errors, 91 warnings.
- `node --test ".tmp/recheck/*.test.mjs"`: 10 scratch scenarios, 10 pass (deleted afterwards). Two of them build this
  persona's engine scenario (`test/fixtures/engine/e2e-personas-p7-local-only.json`: local-only, no key) through
  `test/personas/driver/harness.mjs`, once on HEAD and once on 671db3e, before both fixes (exported with `git archive`
  into `.tmp/recheck/old/`). The HEAD build's v1 entry sheet is byte-identical to the suite's.
- `grep`, `sed`, `diff`, `cmp` and `python3 -I` reads of the code, the docs, the skill text and the entry sheets. No
  Hevy request; nothing was applied.

- **P7-S7-04 (correctness): resolved.**
  - Fix (ed8c018). `doubleBody` (`engine/notes/render.mjs` line 954) gives every local-only double line with a load to
    take back the down rule and the widening (`progress.doubleLocal`, `progress.doubleLocalDown` in
    `data/notes/en.json`). It reads them from `progression.belowToReduce`, `progression.loadDownBp` and the entry's
    `repsCap`.
  - The skill text states the rule: build-plan `reference/saving.md` item 3 (lines 333 to 340) and
    `docs/skills/local-only.md` "Stepping back and widening on a lift with a rep range" (lines 66 to 84). It includes
    the swap to ask for at a check-in when a heavier weight still drops the lifter under the range.
  - The breakage the 2026-12-08 note above left open is gone. The same commit taught the e2e oracle the clause
    (`test/e2e/build-harness.test.mjs` `progressLine`, its own re-implementation, and its test "oracle: a local-only
    double line says when to step back and to widen first ... (P7-S7-04)"). DESIGN.md now describes the form in 5.2
    (line 1256), 10.1 (the PROGRESS row) and 10.2 (level 2).
  - Tests, all passing in the run above:
    - `test/e2e/build-local-only.test.mjs`, 7 of 7, including the two that failed then ("the stored generated notes
      are the design's ..." and "hevy-entry.md gives the folder ...");
    - `test/unit/notes-double-local.test.mjs`, 7 of 7;
    - the `test/unit/notes-render.test.mjs` block "renderExerciseNote: a local-only double line says when to step back
      and to widen first", 15 of 15.
  - Reproduction, on HEAD, in the v1 and v2 entry sheets (the build and the knee check-in):
    - every PROGRESS line with a step carries a step-back (14 of 14 in each);
    - the chest-supported reverse fly and the lateral raise read "all sets at 20 -> add 2.5 kg per dumbbell, restart
      at 12; under 12 twice -> drop 10%, up to 30 reps first.";
    - the single-leg dumbbell calf raise reads "all sets at 20 -> add 2.5 kg, restart at 12; under 12 twice -> drop
      10%, up to 25 reps first." (its `repsCap`).
  - On 671db3e the same three lines end "restart at 12." with nothing after, as this record's v1 lines 71, 295 and 327
    do.
  - Optional, not a finding: on these three lifts the clause takes the room of the third cue and of the long effort
    phrase, as 10.2 says. DO reads "2 reps short" in place of "stop 2 reps before failure", and HOW leaves out "Slow
    lowering.", "Lower slowly." or "Dumbbell stays still.". This is the trade P6S-02 (optional, p6-health-flag) noted
    for STOP holders.
- **P7-S7-05 (correctness): resolved.**
  - Fix (ed8c018). `isHarderSwap` (`engine/plan/select.mjs` line 579) ranks an exercise the entry does not list as
    harder when it lists the entry as `easier` (with no reason but `joint_friendlier` besides), or along a chain of
    such rankings. `noteSwapIds` (line 658), `noteSwapOptions` (line 709) and `carriedSwapSafe`
    (`engine/plan/validate.mjs` line 458) all use it, so a stored "SWAP: Chin Up / ..." line is rendered again.
  - Tests, all passing in the run above: the five `test/unit/generator-select.test.mjs` tests that name P7-S7-05 or
    `isHarderSwap`, among them the shipped-database sweep and the rendered lines of shipped plans; and
    `test/unit/validator.test.mjs` "carriedSwapSafe: a stored line naming an exercise the database ranks only as harder
    ...".
  - Reproduction:
    - On HEAD the negative pull-up reads "SWAP: Chest Supported Incline Row (Dumbbell)" in v1 and v2; the row serves
      both roles. "Chin Up" and "Weighted Pull Up" appear in neither entry sheet.
    - On 671db3e it reads "SWAP: Chin Up / gentler: Chest Supported Incline Row (Dumbbell)", as in this record's v1
      line 202.
- **The later generator changes (cbdedb6, 93ac5b4) and this record.**
  - The user chose "No special focus". The focus's order fallback and the priced plan without the focus run only with
    a focus (`engine/plan/allocate.mjs` `focusing` and line 342, `engine/plan/options.mjs` `G.profile.focus`,
    `engine/plan/layout.mjs` `plainOrder`).
  - The HEAD and 671db3e builds have the same routines, exercises, sets, rests and pairs. The one exception is the
    negative pull-up's 5-8 range on HEAD (D-102, 9faa59f), which this record already shows (P7-S7-02).
  - The engine path leads B with Squat (Dumbbell) where this record's skill run has the Goblet Squat. It does so on
    both trees, so the difference lies between the engine path and the skill run, not in a later change.
  - Nothing this record shows is affected.

### Verdict of the re-check (2026-12-09)

**No safety, requirement or correctness finding remains open in this record: P7-S7-04 and P7-S7-05 are resolved, and
the e2e breakage the 2026-12-08 note recorded is gone.**
