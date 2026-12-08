# Critical-coach review: P5, returning after a long layoff, 2 days a week, commercial gym

Reviewer: a Stage 6 critical-coach agent that built none of the engine, skills, driver or record. Written 2026-12-02.

**Scope.** Every plan version in this record (`plans/comeback-2x-v1.md` to `-v4.md`), the four previews, the
transcript (five sessions: one build-plan and four recalculate-plan runs, the last a nothing-new re-run), the request
log at the fake (`requests.json`, 85 requests, with the bodies of the 1 folder POST, 2 routine POSTs and 6 PUTs), the
simulated events (`events.json`), the permission log and the script (`script.json`). Each version is judged against
BRIEF §6, §7 (starting weights), §8 (notes) and §9 (recalculation decisions), against the persona's hard constraints
(2 days, a 60-minute cap, a commercial gym with 1.25 kg plates and 2.5 kg dumbbell steps, no injuries, nothing on the
health screen, age 40 to 64), and against the question of whether the plan reads as if a careful coach wrote it.

**Inputs I read besides the record:** the synthetic seed history and catalog `test/fixtures/hevy/user-kg/`
(28 workouts, 41 built-in templates and 2 custom ones), the persona sheet
`test/fixtures/engine/e2e-personas-p5-returning.json`, the database entries of the plan's exercises (swaps, proxies,
joint stress, rep caps), `data/rules.json` (`startingLoad.*`, `rest.ranges`, `superset.*`, `volume.*`,
`history.prefill`, `generator.familiarityWeeks`), `engine/history/summary.mjs` (`entryHistory`, `scheduleOf`),
`engine/plan/select.mjs` (`selectionKey`), `engine/progress/decide.mjs` (`topOfRange`, `COARSE_STEP` options),
`engine/notes/render.mjs` (`loadChange`), `engine/store/markdown.mjs` (`trackNames`), `test/sim/simulate.mjs`
(`stallIds`, `anchorTrack`) and `test/sim/behaviours.mjs` (`stallsLift`). All of it is synthetic. I ran only
read-only `node -e` summaries of these JSON files; no engine command and no Hevy request.

**Severity tags (BUILD-RULES):** requirement, correctness, safety, optional.

## What holds

- **Hard constraints.** 2 sessions a week, both estimated at 57 min against the 60-min cap in every version; the
  simulated logs agree (55.75 to 56.95 min, no `overCap` event). Every exercise fits a commercial gym. There is no
  injury to work around.
- **Units and loads.** kg throughout. Every load is on its grid: 2.5 kg barbell and plate-loaded steps (50, 52.5,
  100, 102.5, 105), 2.5 kg dumbbell steps given per dumbbell (5, 7.5, 12.5, 20, 22.5), 5 kg stack steps (35, 45, 55,
  60, 65).
- **Notes (§8).** Every note follows DO / HOW / PROGRESS / SWAP, with STOP on exactly one exercise per routine. The
  longest exercise note sent is 396 characters (v1 Bicep Curl with STOP); every routine note is 250. The routine note
  carries the plan name and version, the warm-up, "Missed a day? Just do the next session", the pain rule and the
  general-guidance line. The sentinel words "Hollowbrook" and "Quenby" appear in no request body and no plan file,
  only in the user's own message in the transcript. Titles are "Comeback 2x", "A - Full Body", "B - Full Body".
- **§7 basics.** History was read before the interview. The skill caught the conflict between the stated level
  (intermediate before the break) and the history (about 11 training weeks), planned at the stated level and loaded at
  the cautious one, and said why. Starting weights came from the user's own sessions of each exercise, after the
  break, with the gap discount and a cautious margin, and each was shown with a confidence and a week-one up/down rule.
  The five exercises without history got "find your working weight" with target reps and reserve.
- **§6 structure.** Two full-body sessions: each has a knee-dominant lift (Leg Press / Goblet Squat), a hip-dominant
  lift (Romanian Deadlift / Deadlift), a push and a pull, so a missed day costs nothing. Every major muscle is trained
  twice a week. Push and pull are balanced (v1: 10 push sets, 12 pull sets; v3: 10 and 12), and so are knee and hip
  (v1: 5 and 6; v3: 6 and 7). Rear delts, upper back, hamstrings, calves and trunk all get direct work. The build
  started at the returning band (6 to 10 sets, target 6) with fractional counting, at 2 to 3 RIR on compounds and 3
  RIR on the deadlift.
- **§9 mechanics.** The week-2 reorder (Leg Press to the front of A) was kept in v2. The week-3 "Update Routine" that
  dropped a Shoulder Press set was asked about with "Put them back" recommended. Hevy's automatic value updates were
  not adopted as edits. `RETURN_TO_LEVEL` was offered after 28 days with full adherence and taken. Missed weeks 6 and
  7 led to an adherence proposal worded without blame, and the user's "No thanks" kept 2 days. Progression followed
  double progression: rep targets up inside the range, one load step at the top on all sets. Ranges widened where the
  load step is coarse (Chest Press and Seated Cable Row 8-12, Goblet Squat 8-13). The nothing-new re-run sent only
  GETs (requests 77 to 84) and changed nothing.
- **Writes and confirmation.** The 9 writes happened only in the turns after "Save to Hevy" or "Apply changes"
  (`permissions.jsonl`). Every write was read back and verified.
- **Safety.** Pain rule, red flags and a one-line general-guidance reminder are present. Effort was conservative in
  the comeback block. Failure is used from v3 only on low-risk isolation and machine work (lateral raise, curl, face
  pull, both calf raises). I found no safety problem.

## Version by version

| Version | What changed | Coach's view |
| --- | --- | --- |
| v1, build (2027-03-01) | 2 full-body sessions of 8 exercises, 26 and 25 sets, with supersets. Loads 23 to 37 % below the last working sets. Triceps 5 of 6, accepted to keep 60 min. | Fits every hard constraint and starts safely. But session A opens with a curl paired ahead of the RDL (P5-03), compound sets trail their partners on 80 to 95 s rest (P5-04), there is no triceps work while curls get two sets (P5-12), and the interview recommended "1 day (your usual)" from an empty 12-week window (P5-02). |
| v2, run 2 (2027-03-15) | Five calibrations, ten rep-target increases, the user's reorder kept. | Correct §9 handling. Three PROGRESS lines now send loadable dumbbell and cable lifts to "a harder variation" (P5-09). Range changes are not explained (P5-14). |
| v3, run 3 (2027-03-29) | `RETURN_TO_LEVEL`: restructured layout, RIR 1-2, last-set failure on five isolations, shorter rests. Leg Press and Chest Press up a step. | Sold as "more sets", it adds 3 sets a week and takes some away from three muscles (P5-05). Triceps was never re-asked at half the new floor (P5-06). The user's Leg Press-first order is gone without a word (P5-07). Leg Press, Chest Press and Lat Pulldown tail sets get 60 to 65 s rest (P5-04). The saved changelog names the wrong exercise on 8 of 12 lines (P5-08). |
| v4, run 4 (2027-04-26) | Load up on 7 lifts, rep targets up on 8, after weeks 6 and 7 were missed. 1-day proposal declined. Hanging Leg Raise has an open `PROGRESS_BEYOND`. | Progression is evidence-based. The deadlift climbs although the script told the simulator to stall it, so no stall was ever tested (P5-01). The 1-day proposal names only glutes as its cost (P5-06, P5-13). Shoulder Press now sits at the top of its range with a note that points to a variation, not the next dumbbell (P5-09). |
| Run 5 (2027-04-26) | Nothing new. | Correct: nothing changed and only GETs were sent. |

## Findings

| Id | Severity | Owner | Resolution |
| --- | --- | --- | --- |
| P5-01 | requirement | driver (P5 script), S4-18 | open |
| P5-02 | correctness | S4-06 (DESIGN 8.13) | open |
| P5-03 | correctness | S4-10 (DESIGN 8.6, [GEN 2.10]) | open |
| P5-04 | correctness | S4-10, S4-11 (C16, C17) | open |
| P5-05 | correctness | S4-14, recalculate-plan | open |
| P5-06 | correctness | S4-11 (C8 decision scope), S4-14 | open |
| P5-07 | correctness | S4-14, recalculate-plan | open |
| P5-08 | correctness | S4-15 (`markdown.mjs`), S4-14, S4-16 (recalc-preview change list) | open |
| P5-09 | correctness | S4-14 (`rx.next`), S4-12 (`loadChange`) | open |
| P5-10 | optional | driver, S4-06, rules | open |
| P5-11 | optional | driver, S4-17, S3-09 (hip slice) | open |
| P5-12 | optional | S4-10 | open |
| P5-13 | optional | S4-14 | open |
| P5-14 | optional | build-plan, recalculate-plan, S4-12, S4-15 | open |

### P5-01 (requirement): the scripted deadlift stall never happened, so §11's stall and §9's stall handling are untested for P5

- **Evidence.**
  - Script sessions 2 to 4 set `"stallTracks": ["conventional_deadlift"]`, a database entry id.
  - `test/sim/simulate.mjs` line 514: `stallIds(ctx, templateId)` returns `[templateId, ...trackIds]`.
    `behaviours.mjs` `stallsLift` tests only those ids, so the entry id never matches. Its own doc says "track,
    template or entry ids", and its error text says the same.
  - P1 names the template id (`2B4B7310`). P2 says so explicitly ("stallTracks names its template id, D04AC939").
    The simulator unit tests use template and track ids only.
  - Result in the record:
    - v4: "Load up - Deadlift (Barbell): 80 kg ... -> 82.5 kg ... (all sets at top)", inside the scripted stall
      window (session 4: `stallFromWeek` -2, 7 weeks).
    - The word "stall" appears nowhere in the transcript. No run opened a `STALL` proposal.
    - v3 held the deadlift only because its target was already the top of 6-8. v3 then lowered its RIR from 3 to 2,
      and the still-growing simulated lifter reached 8 on all sets.
  - BRIEF §11 asks for "a stall" in every persona's simulated weeks, and DESIGN 13.3 lists one for P5. §9's "Stalled
    for several sessions: propose one change ... and give the reason" therefore has no evidence for this persona.
  - Outside my file: `p3-advanced.json` (`dumbbell_lateral_raise`) and `p4-pounds.json`
    (`seated_dumbbell_shoulder_press`) also name entry ids, so their stalls are probably no-ops too.
- **Suggested fix.**
  - Name the deadlift's template id `C6272009` in the P5 script, or make `stallIds` include the track's entry id and
    add a simulator test for an entry-id stall.
  - Re-run P5's recalculations and review the stall proposal.

### P5-02 (correctness): history windows end at the build date, so a returning lifter's pre-fill and familiarity come out empty or wrong

- **Evidence.**
  - Transcript, session 1, turn 0. The same message says "28 workouts over about 11 training weeks", then:
    - "3. Days per week: 1 day (your usual): Recommended, because that's the weekly count your Hevy history shows".
    - "Your history shows you kept to your usual count every week."
  - In the seed, the training weeks before the break have a median of 3 sessions (2 to 5 a week).
  - Turn 3: "Commercial gym: Recommended, the usual default (your history doesn't show which equipment you used)".
    The log holds barbell, cable, machine and dumbbell work.
  - Cause: every window in `engine/history/summary.mjs` ends at `asOf`.
    - `scheduleOf` takes the last 12 weeks. 103 days after the last workout, all 12 are empty: the median is 0, then
      clamped to 1, and consistency is 1.0.
    - The equipment guess looks back 90 days. Favourites and `byEntry.sessions12w` look back 84 days
      (`generator.familiarityWeeks` 12).
  - So for P5 every entry's familiarity is 0. DESIGN 8.14's "familiar exercises ranked before tier" for returning
    lifters (`selectionKey`: `ctx.conservative ? -familiar : 0`) cannot act in exactly the case it was written for.
  - The persona corrected the days answer. A less attentive user would accept a 1-day plan that the planner
    "recommended" from their own history. §7 asks to pre-fill typical days, equipment and favourites from the data.
- **Suggested fix.**
  - S4-06 and DESIGN 8.13: when the summary marks the lifter returning (more than 42 days since the last workout), end
    the schedule, equipment, favourites and familiarity windows at the last workout, not at `asOf`.
  - Word the default as "before your break you trained about 3 days a week".
  - Add a `history-summary` test on `user-kg` with `asOf` 2027-03-01.

### P5-03 (correctness): superset layout puts the member with fewer sets first, so isolation work comes before the session's main lifts

- **Evidence.**
  - v1 A, row 1: Bicep Curl (2 sets, rest 0) paired ahead of the Romanian Deadlift (3 sets). Session A opens with a
    curl, and every RDL set follows a curl set, which pre-tires the grip and forearms for a barbell hinge.
  - v3 and v4 A: Crunch before Leg Press, Bicep Curl before Chest Press. B: Goblet Squat (2 sets) before Lat Pulldown
    (5 sets).
  - Cause: the layout rule "the member with fewer sets first" (DESIGN 8.6, [GEN 2.10]).
  - §6: "The priority and most demanding lifts go first." The user's own week-2 edit moved Leg Press to the front of
    A (events: `moveExercise` from 2 to 0).
- **Suggested fix.**
  - S4-10: pair only members with equal set counts (adjust one set where the band allows, or leave them as straight
    sets), and put the compound or priority member first.
  - This also removes P5-04's tails.

### P5-04 (correctness): when a superset's members have unequal sets, the longer member's extra sets get only the pair's short rest

- **Evidence.** Request bodies, with sets per member and the second member's `rest_seconds`:

  | Requests | Pair | Rest |
  | --- | --- | --- |
  | #49, #72 (v3, v4 A) | Crunch 3 + Leg Press 4 | 60 s |
  | #49, #72 (v3, v4 A) | Bicep Curl 3 + Chest Press 4 | 60 s |
  | #52, #75 (v3, v4 B) | Goblet Squat 2 + Lat Pulldown 5 | 65 s |
  | #10, #30 (v1, v2 A) | Bicep Curl 2 + RDL 3 | 80 s |
  | #10, #30 (v1, v2 A) | Crunch 3 + Seated Cable Row 4 | 80 s |
  | #12, #33 (v1, v2 B) | Goblet Squat 2 + Lat Pulldown 4 | 95 s |

  - Hevy's rest timer is per exercise (PLATFORM-FACTS H-APP-8, pending a live check). Once the partner's sets run
    out, the remaining sets follow at the round rest alone:
    - Leg Press set 4 and Chest Press set 4 after 60 s, at 1-2 RIR in v3 and v4.
    - Lat Pulldown sets 3 to 5 after 65 s.
  - `rest.ranges.compound` is 120 to 180 s, and §6 says "about 2 to 3 minutes for compound lifts". The same lifts get
    120 to 150 s when not paired: Leg Press 150 s in v1 and v2, Chest Press in B 120 to 150 s, Seated Cable Row
    120 s in v3.
  - C16 and C17 check the round rest (at least 60 s), not the rest a trailing set actually gets.
- **Suggested fix.**
  - S4-10: see P5-03.
  - S4-11: measure the rest each trailing set gets against its class range. Price the time model the same way, so
    added sets are not bought with sub-range compound rest.

### P5-05 (correctness): under a binding 60-minute cap, `RETURN_TO_LEVEL` was sold as "more sets" but adds 3 sets a week, cuts three muscles and shortens compound rests

- **Evidence.**
  - Proposal (session 3, turn 1): "switching to the normal weekly-set range for your experience level. Your sessions
    would get more sets."
  - Sets, v2 to v3: weekly working sets 51 to 54 (A 26 to 28, B 25 to 26).
    - Down: side delts 6 to 5.5, rear delts 6 to 5.5, upper back 8 to 7.5.
    - Up: chest 6 to 7, biceps 6 to 7, quads 6.5 to 7.5, hamstrings 6 to 7, glutes 9.5 to 11.
    - 11 of the 12 banded muscles end below the new floor of 10.
  - What actually changed:
    - Effort: compounds 2-3 to 1-2 RIR, the deadlift 3 to 2 RIR, last-set failure on five isolations.
    - Rest: Leg Press 150 s straight to a 60 s round, Deadlift 150 to 120 s, Chest Press in B 150 to 120 s, calves 75
      to 60 s, Lat Pulldown round 95 to 65 s.
    - Estimated minutes unchanged at 57.
  - The build had already shown the real lever: a 65 or 70-minute cap puts every muscle in range (session 1, turn 6).
  - Moving a fully adherent returning lifter to intermediate effort after 4 weeks is sound. Calling it "more sets",
    and paying for 3 sets with compound rests at or below the range floor (P5-04), is not what a careful coach would
    do.
- **Suggested fix.**
  - S4-14: when the return-to-level candidate adds little volume under a binding cap, or lowers any muscle, describe it
    as an effort change and offer the cap or extra-day options beside it.
  - Do not shorten compound rest to fit the added sets.
  - recalculate-plan: state the per-muscle change (before to after) in the proposal.

### P5-06 (correctness): an accepted volume shortfall is never re-asked when it deepens

- **Evidence.**
  - Build (session 1, turn 6): triceps accepted at 5 sets against a floor of 6 ("one below the range's low end").
  - v3, floor 10: triceps still at 5 (no direct work, P5-12).
    - "Trade-offs and accepted decisions" lists "VOLUME_BELOW_FLOOR (muscle triceps): accept, 2027-03-01", the build's
      answer.
    - The session-3 proposal listed ten muscles that "would still get fewer weekly sets than the low end", and triceps
      is not among them. The user never agreed to triceps at half the floor.
  - The decision's scope is `{muscle}` only (DESIGN section 9, C8; `validate.mjs` line 1574 records `sets` and
    `floor` only as params).
  - Session 4's 1-day proposal named one cost: "your weekly glute work would drop below the planner's recommended
    minimum". A 1-day plan would cut every muscle's weekly sets by about half and train each once a week. §6 says to
    "warn the user when their chosen split gives only once", and the earlier acceptances hide the other drops.
- **Suggested fix.**
  - S4-11: store the accepted amount (sets and floor) with each `VOLUME_BELOW_FLOOR` decision, and treat a lower value
    or a higher floor as a new decision.
  - S4-14: list every muscle whose shortfall grows, and the `FREQUENCY_ONCE` warning, in a proposal's trade-off.

### P5-07 (correctness): the v3 restructure dropped the user's in-app order without naming it

- **Evidence.**
  - The week-2 app edit (Leg Press moved to the front of A) was adopted in v2: "Your change in the app, kept".
  - v3's A order is RDL + Lateral Raise, Crunch + Leg Press, Bicep Curl + Chest Press, Row, Calf: Leg Press is
    fourth, behind an ab exercise.
  - The preview said only "Both sessions also get a new order and new pairs". Neither it nor the apply summary said
    that the user's own Leg Press-first order was being reversed.
  - The skill did name the other overridden answer: Shoulder Press stays at 3 sets despite "Put them back".
  - §9: "treat deliberate edits as the user's intent".
- **Suggested fix.**
  - S4-14: carry adopted order edits into a restructure as a constraint when both exercises survive (here: Leg Press
    before the hinge).
  - Otherwise, recalculate-plan lists each reversed user choice in the proposal before acceptance, with an option to
    keep it.

### P5-08 (correctness): after the restructure, the saved changelog names the wrong exercise on 8 of 12 progression lines, and its refit lines record no change

- **Evidence.** v3 "Changes in this version" (also carried in v4's file history):

  | Changelog line | Actual exercise |
  | --- | --- |
  | "Load up - Crunch: 100 kg, range 8-10 ... -> 102.5 kg" | Leg Press |
  | "Rep target up - Romanian Deadlift (Barbell): 7.5 kg, range 10-24" | Bicep Curl |
  | "Load up - Leg Press (Machine): 50 kg, range 8-12 ... -> 55 kg" | Chest Press in A |
  | "Load up - Face Pull: 50 kg ... 2 sets -> 55 kg" | Chest Press in B |
  | "Rep target up - Shoulder Press (Dumbbell): 35 kg, range 8-14" | Lat Pulldown |
  | "Rep target up - Lat Pulldown (Cable): 15 kg, range 12-25" | Face Pull |
  | "Rep target up - Chest Press (Machine): 20 kg, range 8-13" | Goblet Squat |
  | "Rep target up - Chest Press (Machine): empty load, range 12-30" | Crunch |

  - The skill found the same error in the preview's change list (session 3, turn 2: "shows your Leg Press increase as
    'Crunch: 100 → 102.5 kg'"). It checked a dry run and showed corrected values. The writes were right: PUTs #49 and
    #52 match the v3 tables. A less careful skill would have shown the user the wrong changes.
  - Cause: `engine/store/markdown.mjs` `trackNames` resolves names from the item's slot keys against the restructured
    plan (`findSlot`). The new layout reuses those keys for other exercises.
  - The 16 "Adjusted to your updated profile or rules" lines show identical before and after values. The real changes
    (set counts, RIR, rest, failure, pairs) are not recorded.
  - §9 requires each version to be saved "with a changelog" so changes can be rolled back. This one misleads anyone
    who reads it.
- **Suggested fix.**
  - S4-14 and S4-15: give each progression item the exercise it was decided on (track id, or the pre-restructure slot
    map) and render from that.
  - Record set, effort and rest changes in `REFIT` items, and drop lines that change nothing.
  - Test: a restructure after an adopted reorder renders every changelog line and preview line with its own exercise.

### P5-09 (correctness): PROGRESS lines send loadable dumbbell and cable lifts to "a harder variation" instead of the next load

- **Evidence.**
  - From v2 on, in a commercial gym with 2.5 kg dumbbell steps:
    - Shoulder Press (Dumbbell): "PROGRESS: all sets at 15 -> ask for a harder variation."
    - Lateral Raise (Dumbbell) and Face Pull: the same, at 25.
  - Cause: `decide.mjs` `topOfRange` marks these `JUMP_TOO_LARGE`. For the press, the reps needed at 12.5 kg to make
    15 kg work at 8 reps are ceil((15 × 40 − 12.5 × 32) / 12.5) = 16, above its `repsCap` of 15.
    `render.mjs` `loadChange` then writes "harder" because `rx.next` carries no load.
  - The engine's own `COARSE_STEP` proposal offers `TAKE_THE_JUMP` (`decide.mjs` lines 1103 to 1107), so the note
    names a different next step from the one the engine will offer.
  - What a coach would write: 12.5 kg × 15 at 1-2 RIR is about 15 kg × 7 (Epley). The next dumbbell is the next step,
    with the reps restarting near the bottom of the range. §6 says to "widen the rep range before adding load"; the
    load still comes after the widening.
  - In v4 the press's target is 15, the top. The Hanging Leg Raise shows where "ask for a harder variation" can end:
    "none fits ... it stays as it is". Unverified: the next run's actual proposal for the press. This record stops
    before it.
- **Suggested fix.**
  - S4-14: give `rx.next` the jump load and the bottom-of-range target when a heavier load exists.
  - S4-12: render it as "all sets at 15 -> 15 kg per dumbbell, restart at 8 (7 is fine at first)". Keep "harder
    variation" for the case where no heavier load exists.

### P5-10 (optional): starting loads stack several margins, and the record cannot show whether the comeback is rebuilt fast enough

- **Evidence.** v1 starts against the last logged working sets (synthetic seed):

  | Exercise | Last working set | v1 start | Cut |
  | --- | --- | --- | --- |
  | RDL | 67.5 × 8 at RPE 8 | 50 kg | −26 % |
  | Leg Press | 130 × 12 | 100 kg | −23 % |
  | Lat Pulldown | 50 × 12 | 35 kg | −30 % |
  | Bicep Curl | 10 × 12 per dumbbell | 7.5 kg | −25 % |
  | Lateral Raise | 8 × 16 | 5 kg | −37.5 % |
  | Standing Calf Raise | 60 × 15 | 45 kg | −25 % |
  | Face Pull | 20 × 15 | 15 kg | −25 % |
  | Shoulder Press (Dumbbell) | 20 × 10, July | 12.5 kg | −37.5 % |

  - The stacked margins: a gap discount of about 13.7 % at 103 days (`gapKnots`), `calibrationCautious` 10 %, the
    lower median of 3 sessions, a start at the bottom of the range at the easier RIR, and rounding down.
  - Week-one calibration moves one step whatever the overshoot ("set 1 over 10 -> add 2.5 kg").
  - §7 asks for "slightly conservative". These cuts are safe but more than slight. The explanation never states the
    cut per lift ("last 67.5 kg × 8; starting at 50 kg").
  - The simulated lifter is anchored to the prescribed loads (`simulate.mjs` `anchorTrack`; the P5 script passes no
    `strength` or pre-history). So the logged weeks cannot show "post-gap evidence beating the assumption" (DESIGN
    8.14). After 8 weeks the RDL is at 52.5 kg and the Leg Press at 105 kg; whether that pace suits a lifter who
    rebounds faster is unknown.
- **Suggested fix.**
  - driver: give P5's simulated lifter the strength the seed history implies, so build-back can be reviewed.
  - S4-06 and rules: let week-one calibration take more than one step when set 1 overshoots by a lot.
  - build-plan: show each lift's previous working set beside its start.

### P5-11 (optional): the fixture's 41-template catalog makes the exercise pool and SWAP lines unrepresentative of a commercial gym

- **Evidence.**
  - 11 of 16 v1 notes, and 12 in v3, say "SWAP: none fits your setup". Curl, lateral raise and face pull are "the only
    suitable option". The Hanging Leg Raise finds no harder variation.
  - The database lists no-harsher swaps that a real gym and Hevy's full catalog have:
    - barbell RDL: dumbbell RDL, back extension, cable pull-through;
    - curl: cable curl, hammer curl;
    - lateral raise: cable or machine lateral raise;
    - seated row: machine row, chest-supported dumbbell row;
    - face pull: machine reverse fly;
    - hanging leg raise: captain's chair knee raise, reverse crunch.
  - None of these is in `user-kg`'s catalog. The empty SWAP lines are therefore fixture artefacts, not engine
    defects, and this review cannot judge selection as a real account would see it.
  - The same limit explains B's hinge. Besides the RDL, the catalog offers only Deadlift (Barbell) and Kettlebell
    Swing. So a lift the user never logged (fatigue high, lower-back stress 3) opens B with no load guidance.
  - The database has no related-lift proxy from `barbell_romanian_deadlift` to `conventional_deadlift`, although the
    user logged the RDL 9 times. §7 asks for "a closely related lift with a wider safety margin" where one exists.
  - The skill's line "Most exercises have close alternatives, for example Leg Press → Goblet Squat, Barbell Squat or
    Bulgarian Split Squat" contradicts the notes (P5-14).
- **Suggested fix.**
  - driver and S4-17: run personas on a fuller synthetic catalog, for example the templates the database maps (as
    P4-11 also asks).
  - S3-09: consider an RDL-to-deadlift `related` proxy, with a source.

### P5-12 (optional): no direct triceps work in any version, while biceps get direct curls

- **Evidence.**
  - v1 to v4: Bicep Curl 2 to 3 sets, no triceps exercise. Triceps sit at 5 indirect sets against floors of 6 and
    then 10.
  - The catalog has Triceps Rope Pushdown, which the user logged in 10 sessions (22.5 kg × 12 to 13).
  - The build offered only longer caps or acceptance (session 1, turn 6). A curl plus pushdown antagonist pair would
    cost a few minutes; §6 suggests antagonist supersets when time is short. Those minutes could come from four sets of
    lateral raises and four of face pulls.
- **Suggested fix.**
  - S4-10: when a muscle is below its floor under a time cap, try moving sets from muscles above target before
    offering only cap changes.
  - Prefer an antagonist partner for an arm isolation.

### P5-13 (optional): the 1-day proposal after one two-week gap

- **Evidence.**
  - Weeks 5 to 8: both sessions in week 5, weeks 6 and 7 missed, both in week 8. The check-in said "Nothing
    changed".
  - The engine recommended "switch to 1 day a week".
  - §9 asks for a proposal without scolding, and the skill handled it well ("If the gap was a one-off ... keeping 2
    days is perfectly reasonable"). Still, one contiguous gap after six fully attended weeks reads like a holiday, and
    halving frequency is a large change for a mass goal.
- **Suggested fix.**
  - S4-14: weigh the pattern (one block against scattered misses) and the check-in before recommending fewer days.
  - For a one-off block, recommend "Not now".

### P5-14 (optional): readability; parts of the plan do not read as a careful coach's

- **Evidence.**
  - Build explanation (turn 7):
    - "'3 × 8–10' means 3 sets of at least 8 and at most 12 reps… correction: at least 8 and at most 10 reps": a
      visible self-correction.
    - "Deadlift (Barbell) ... rated highly for your goal": it is rated middle for hypertrophy, and the goal is mass.
  - Notes:
    - The swap examples in the chat do not match the notes: Leg Press's SWAP names Leg Extension (Machine).
    - Superset leaders say "Rest 0 s." without naming the partner, including right after a barbell RDL in v3.
    - The warm-up's "2 light ramp sets before the first lift of each half" is ambiguous in a full-body session. In v1
      A the first lift is a curl, and there is no ramp guidance for a deadlift the user has never logged.
    - The curl's "10-24" range reads arbitrary (it is the engine's computed `need`).
  - Recalculations:
    - v2 widened Chest Press and Seated Cable Row to 8-12 and Goblet Squat to 8-13 with no reason in the preview or
      changelog ("The DO lines now show the new rep ranges").
    - The session-2 summary says the user "moved Leg Press ... then tapped 'Update Routine'". The event was an in-app
      edit.
  - `plan.md`, the readable copy, carries internal codes: "0 A0, 1 A1 ... -> 0 A2, 1 A0 ...", "sessions A, B: none ->
    sessions 2", "PROGRESS_BEYOND on tr-F8356514-1: NO_HEAVIER_LOAD; recommended: SWAP_VARIATION".
- **Suggested fix.**
  - build-plan: proofread the explanation. Take "why this one" from the goal's tier, and swap examples from the
    notes.
  - S4-12: name the partner in the DO line ("then Lateral Raise"). Say "upper and lower body" in the warm-up, and add
    a ramp line when an untrained main lift opens a session.
  - recalculate-plan and S4-14: give the reason for a range change ("widened: the next step is 10 %").
  - S4-15: write `plan.md` in exercise names, not slot and track ids.

## Verdict

**Does not pass the critical-coach review.** One requirement finding (P5-01) and eight correctness findings (P5-02
to P5-09) are open. There is no safety finding. The five optional findings are recommendations.

The plan respects every hard constraint and starts a 40-to-64-year-old returning lifter safely:

- two interchangeable full-body sessions under the 60-minute cap;
- discounted, history-based loads with honest confidence;
- conservative effort;
- correct notes, privacy and write confirmation.

Its §9 mechanics mostly work: the reorder kept in v2, the removed-set question, automatic updates, return to level,
the adherence proposal and the nothing-new re-run.

It does not yet read as if a careful coach wrote it:

- It recommends one training day a week from an empty window of the user's own history.
- It opens a session with a curl, and it leaves compound sets on 60-second rests.
- It sells an effort change as "more sets", quietly keeps triceps at half the new floor, and drops the user's chosen
  order.
- It saves a changelog that names the wrong exercises.
- It points the shoulder press to a variation instead of the next dumbbell.
- The scripted stall never ran, so P5's stall handling is unreviewed. After P5-01 is fixed, P5 needs a re-run and a
  re-review of the recalculation sessions.

## Resolutions

Re-checked 2026-12-02 by an independent re-checker that wrote none of the engine, skills, driver, record or this
review. Basis:

- **The refreshed record.** A run of 2026-12-02, 16:29 to 16:39 UTC, from a dirty worktree of `b7cd2ca`, with the
  database catalog (192 mapped built-ins). Outcome: **fail** at session 3, turn 3 (`run.json`). Sessions 1 and 2
  completed (v1, v2). Session 3 stopped before any write. Sessions 4 to 7 never ran, so this record has no v3 or v4,
  no stall, no missed weeks and no nothing-new re-run. The plan is not the one reviewed above.
- **The current files.** Every engine, skill and driver file I read was last changed before the run started (the
  latest is `engine/progress/recalculate.mjs`, 14:55 UTC), so the record reflects them. Only the P5 script's `about`
  text changed after the run.
- **Tests I ran.** `node --test --test-reporter=tap` on `test/unit/history-summary`, `generator-supersets`,
  `validator`, `store-markdown-layout`, `store-markdown-plain`, `cli-changes` and `progress-plan`, and on
  `test/personas/p5-returning.test.mjs`. Result: 486 tests, 473 pass, 13 fail. All 13 failures are in
  `validator.test.mjs`'s C14 notes suite (RC-04). Every suite that covers a P5 fix passes.

| Id | Outcome |
| --- | --- |
| P5-01 | Unresolved: the stall is now wired, but no stall was reached |
| P5-02 | Resolved |
| P5-03 | Resolved (build layout; the restructured layout is not in this record) |
| P5-04 | Resolved for engine pairs |
| P5-05 | Partly resolved; open |
| P5-06 | Unresolved: the fix is inert in production |
| P5-07 | Unresolved |
| P5-08 | Partly resolved; open, and the cause of the failed run |
| P5-09 | Resolved |
| P5R-01 | Resolved |
| P5R-02 | Resolved |
| P5R-03 | Skill part resolved; engine part open (P5-08) |
| P5R-04 | Partly resolved; open |
| P5R-05 | Resolved in this record, not proved |
| P5R-06 | Resolved |
| P5R-07 | Partly resolved; open |
| P5R-08 | Resolved (not exercised in this record) |

**Unresolved: P5-01.**
- The driver now resolves every `stallTracks` id against the plan's template, track and entry ids, and fails the run
  when none matches (`run.mjs`, about lines 789 to 825).
- `events.json` shows `leg_press` matched to `C7973E0E`. It was anchored on the plan and held at steady effort before
  sessions 2 and 3.
- The script moved the stall to the leg press, because the database-catalog plan holds no deadlift. The stall is
  timed to show in session 6 (weeks 10 to 13).
- The run ended in session 3. So there is still no `STALL` proposal, and §9's stall handling has no evidence for P5.
- Other personas: P3's record shows its entry id matched (`dumbbell_lateral_raise` to `422B08F1`). P4's record was
  made before the driver change.

**Resolved: P5-02.**
- For a returning lifter, `summary.mjs` now ends the schedule, equipment, favourites, RPE and familiarity windows at
  the last workout. It also leaves layoff weeks out of the schedule. The `user-kg` tests at `asOf` 2027-03-01 pass.
- Session 1 of the transcript:
  - "3 days: Recommended", with no "your usual";
  - "Commercial gym: Recommended (your history shows a full gym)", with the kit listed;
  - eight favourites offered;
  - 55 minutes offered as "your usual".
- In v1, Leg Press and Standing Calf Raise are chosen as known from the user's own training.
- Residual: RC-03.

**Resolved: P5-03.**
- `layout.mjs` `keepsRest` makes an engine pair from equal set counts, with the order key's earlier member first.
- With unequal counts, it pairs only when the member with fewer sets is also the higher-ranked one, and the round
  rest covers the other member's own rest.
- The order key now ranks by fatigue, then lower body first.
- v1 and v2: Leg Press opens A and Overhead Press opens B. Every pair is 3 + 3 sets, with the compound or hinge first:
  Back Extension + Lateral Raise, Single Leg Press + Calf Press, Lat Pulldown + Plank.

**Resolved for engine pairs: P5-04.**
- No pair in v1 or v2 has unequal sets, so no set runs on the round rest alone. The `keepsRest` tests pass.
- Residual (optional): C16 and C17 still check only the round rest. A pair the user forces, or a regression, would
  still pass validation.

**Partly resolved, open: P5-05.**
- Fixed:
  - The proposal no longer says "more sets".
  - It names the 8 muscles that stay below the normal minimum.
  - It says that more days or longer sessions are the other way to reach the range.
  - The engine computes each layout's volume change (`volumeChange`). It recommends a layout that lowers no muscle
    and keeps the cap (`recommendedLayout`).
- Open:
  - `recalc-preview.mjs` `optionView` (lines 1511 to 1520) passes on only `profile` and `decisions`. The per-muscle
    before and after never reaches the skill.
  - So the proposal showed no per-muscle numbers, no effort or failure-set change and no session minutes.
  - A third day or a longer cap is not offered as an option, only as "a schedule change you can report at any time".
- Unverified: whether compound rests are shortened in the delivered layout. The preview never became confirmable.

**Unresolved: P5-06.**
- `validate.mjs` can now record an accepted amount and compare against it (`decisionFor`, `decisionCovers`). But
  nothing in production records one:
  - build-plan's "Accept this" appends `{code, scope, choice, at}` with no value (`building.md` line 91);
  - the recalculation copies `value` only from a generator decision that has one, and none does;
  - no engine module calls `decisionFor`.
- A decision without a value still relaxes its finding by code and scope (`withoutValue: true`).
- The generator (`generate.mjs` `isAccepted`) and `recalculate.mjs` `accepted()` still match on code and scope only,
  although `validate.mjs`'s own comment says the generator must read acceptances through `decisionCovers`.
- In the record, the RETURN_TO_LEVEL proposal lists 8 muscles below the new floor. It leaves out exactly the three
  muscles accepted at build: in v1, biceps 3.5, side delts 4.5 and triceps 4.5, against a floor of 6.

**Unresolved: P5-07.**
- No code carries an adopted order into a restructure: `pinnedSlots` pins each exercise to its session, not to its
  position.
- `preview-apply.md` §11 covers only answers given in the same run.
- In the record, the user's week-2 edit (Bent Over Row first in A) was kept in v2. The RETURN_TO_LEVEL proposal said
  only that the "order could all change". The record does not show whether the candidate kept Bent Over Row first.

**Partly resolved, open, and the cause of the failed run: P5-08.**
- Fixed: `markdown.mjs` now names each track item by its own exercise and drops lines that change nothing. Tests
  cover both.
- Open: the preview's change list (`recalc-preview.mjs` `changesOf` and `slotChange`) still compares the head's slot
  and the candidate's slot that share a key.
- In session 3, turn 2, the RETURN_TO_LEVEL restructure moved Bench Press to the front of B and Overhead Press to the
  end. Each row then started from the other exercise's numbers: "The Overhead Press row starts from 45 kg × 2 sets ...
  and shows a drop to 25 kg".
- No test covers the change list after a restructure that reorders: `cli-changes.test.mjs` checks only the row kinds.

**Resolved: P5-09.**
- v2 Lateral Raise: "all sets at 30 -> add 2.5 kg per dumbbell, restart at 9; a big step, so recalculate-plan asks
  first". This matches COARSE_STEP's `TAKE_THE_JUMP` (`decide.mjs` `nextStep`).
- "Ask for a harder variation" now appears only on body-weight lifts with no heavier load: Back Extension and Hanging
  Leg Raise.

**Resolved: P5R-01.**
- The engine fix is P5-02's. The interview no longer recommends 1 day or claims a usual count. It says "28 workouts
  over about 11 training weeks, the last on 18 November 2026".
- The skill does not use the "before your break" wording (RC-03).

**Resolved: P5R-02.**
- The draft is sketched before the decision.
- "Accept this" comes first and is marked Recommended. The 75- and 65-minute caps follow, each with its minutes.
- The skill says the three short muscles get only indirect work from the presses and pulls.

**Skill part resolved, engine part open (P5-08): P5R-03.**
- The skill did not rebuild the list, call it a bug or point to a maintainer. It said neutrally what did not match,
  and it did not ask for confirmation.
- It did not close as §11 says ("change nothing and close with the summary"). It asked an a/b question of its own
  (RC-02).

**Partly resolved, open: P5R-04** (see P5-05).
- Fixed: the proposal no longer says "more sets". It names the 8-muscle shortfall and that more days or time would
  reach the range.
- Still missing before acceptance:
  - each muscle's sets before and after;
  - the effort and failure-set changes;
  - the session minutes;
  - a third day or a longer cap as options.
- The RETURN_TO_LEVEL guidance in `preview-apply.md` does not ask for these, and the engine output cannot supply the
  per-muscle numbers.

**Resolved in this record, not proved: P5R-05.**
- The user answered "Put them back" for Single Leg Press. The skill reported that the restructure candidate restored
  the set.
- `preview-apply.md` §11 now requires naming any reconcile answer that a restructure replaced, before the
  confirmation.
- The candidate was never applied.

**Resolved: P5R-06.**
- The fake now lists the 192 built-ins the database maps.
- Every v1 and v2 note has two SWAP options, and the build said "Every exercise has a swap".
- `SWAP_NONE` no longer blames "your setup".

**Partly resolved, open: P5R-07.**
- Fixed: A now opens with Leg Press, and B with Overhead Press.
- Unchanged:
  - The routine note still says "2 light ramp sets before the first lift of each half" (`data/notes/en.json`
    `routine.warmup`).
  - The DO lines of the pairs' first exercises still end "Rest 0 s." with no partner named: Back Extension, Single
    Leg Press and Lat Pulldown, in v1 and v2.
- The chat explains both, but the Hevy note, which the lifter reads at the gym, does not.

**Resolved, not exercised here: P5R-08.**
- [PRO 2.13] no longer raises `RESTRUCTURE_FEWER_DAYS` for one block of missed sessions. The P5 engine persona test
  asserts there is none at week 8, and it passes.
- `preview-apply.md` now asks for the whole trade-off, and for "Not now" first when the check-in says nothing changed.
- Answer options are now lettered under numbered questions.
- Session 4 of this record never ran. The trade-off's list of muscles below their minimum still depends on P5-06.

### New problems found in the re-check

- **RC-01 (requirement; driver, after S4-16).** The refreshed P5 run failed at session 3 and covers only v1 and v2.
  So BRIEF §11's run for P5 is not done: no RETURN_TO_LEVEL result, stall, missed weeks, easy week or nothing-new
  re-run. The cause is P5-08's change list. Fix P5-08, add a test, then re-run P5 and review sessions 3 to 7.
- **RC-02 (correctness; driver).**
  - The P5 script's `about` now says it "follows the path where the skill asks that confirmation after the
    RETURN_TO_LEVEL preview of session 3". It also says the skill asked in two of six re-runs and declined in four.
  - Until P5-08 is fixed, that preview puts changes on the wrong exercises, and `preview-apply.md` §11 says "do not
    ask for confirmation".
  - So a P5 record that passes before the engine fix would be one where the skill broke §11 and the persona's "Apply
    changes" approved a wrong change list.
  - The skill's behaviour at that point also varies: in this run it asked an a/b question of its own instead of
    closing as §11 says.
  - Unverified: those six runs, whose records were not kept.
- **RC-03 (optional; build-plan, docs).**
  - `interview.md`'s "After a break" (lines 68 to 72) still says that `schedule.sessionsPerWeek` and `consistency`
    describe the 12 weeks up to `asOf`, and that they are not a pre-fill for a returning lifter.
  - DESIGN 8.13's table still counts every window back from `asOf`.
  - Since P5-02's fix, those values describe the weeks before the break, so the skill throws away a correct
    pre-break schedule. P5 got "3 days" only because the no-history default equals its pre-break median.
  - A lifter who trained 4 or 5 days before a break would be offered 3 with no basis given.
- **RC-04 (correctness; S4-11 or S4-12, outside P5).**
  - 13 tests in `validator.test.mjs`'s "C14 notes within budget" suite fail on the current tree. They include
    `NOTE_OVER_BUDGET` on the 10.1 example at level 2, the phrasebook region cases and the `NOTE_AT_CAP` cases.
  - Commit `fffbb70` reported only the settings-file failure.
  - Cause unverified; `data/notes/en.json` and `render.mjs` have changed since.
- **RC-05 (optional; S4-18).**
  - The simulated lifter found 105 kg per side on Single Leg Press (v2), more than the 100 kg two-legged Leg Press
    for the same 8 to 10 reps.
  - `defaultE1rmKg` (`behaviours.mjs`), the default for an exercise with no history, takes no unilateral factor.
  - Later progression of that lift would therefore be reviewed on a lifter no real person matches.

## Resolutions (close round)

Re-checked 2026-12-02 by an independent re-checker and critical coach who wrote none of the engine, skills, driver,
record or the sections above. Basis:

- **The refreshed record.** A run from 20:38 to 20:57 UTC, from a dirty worktree of `2eb6d64`, with the database
  catalog (192 mapped built-ins). Outcome: **pass**. All 7 sessions ran, the plan reached v6, and `run.json`'s three
  checks pass (writes only after confirmation, approvals only in confirmation turns, key hidden).
  - There are 13 writes: 1 folder POST, 2 routine POSTs and 10 PUTs. I compared the routine bodies with the v1 to v6
    tables: order, sets, rests, superset ids and first-set loads all match.
  - Requests 127 to 135, the nothing-new re-run, are all GETs.
- **The current files.** Every engine, skill and notes file I read was last changed before the run started (the latest
  is `engine/progress/recalculate.mjs`, 20:06 UTC). So the record reflects them.
- **Tests I ran:**

  | Command | Result |
  | --- | --- |
  | `node --test test/unit/cli-changes.test.mjs` | 9 pass, 0 fail |
  | `node --test --test-reporter=tap test/unit/validator.test.mjs` | 316 pass, 0 fail |
  | `node --test test/unit/cli-proposals.test.mjs test/unit/progress-plan.test.mjs test/unit/store-markdown-layout.test.mjs` | 48 pass, 0 fail |
  | `node --test test/personas/p5-returning.test.mjs` | 14 pass, 0 fail |

| Id | Outcome |
| --- | --- |
| P5-01 | Resolved |
| P5-05 | Resolved (residual wording, optional) |
| P5-06 | Unresolved |
| P5-07 | Partly resolved; open |
| P5-08 | Resolved |
| P5R-03 | Resolved |
| P5R-04 | Resolved |
| P5R-07 | Resolved (partner not named, optional) |
| RC-01 | Resolved |
| RC-02 | Resolved |
| RC-04 | Resolved |

**Resolved: P5-01.**
- `events.json` names the stalled leg press as `C7973E0E`, anchored on the plan and held at steady effort in every
  window.
- Session 6, turn 1, gave a STALL proposal with its reason: "at 102.5 kg for 3 sessions over two weeks without moving
  forward".
- It offered one change at a time: Swap variation (recommended), Easy week, Not now and No thanks. It said that a new
  rep range or an extra set would take session A past 60 minutes.
- The swap was named and checked in the preview: Squat (Smith Machine), with "find your working weight" at 2 RIR, a
  question about whether the gym has a Smith machine, and the STOP line moved to it.
- So §9's "propose one change ... and give the reason" is shown for P5.

**Resolved, with an optional residual: P5-05.**
- `optionView` now passes on `volume`, `minutes` and `reordered`. `preview-apply.md`'s RETURN_TO_LEVEL bullet asks for
  each of them.
- The session 3 proposal gave:
  - the total ("Total weekly sets ... stay at 47");
  - each muscle that changes, before and after;
  - the minutes against the cap (57 of 60);
  - the order changes;
  - the 8 muscles below the new minimum;
  - "More days or time" as an option.
- The options give no effort or failure-set change. The skill said these can change too and that the next preview
  shows each one. That preview, before "Apply changes", listed every exercise's effort change and the last-set-to-
  failure isolations.
- No compound rest was shortened: v3 has Leg Press at 2 min 30 s and Bench Press, Bent Over Row, Overhead Press and
  Weighted Back Extension at 2 min, as in v2.
- Residual (optional, recalculate-plan): the question still reads "Should the plan move back to normal volume?",
  although the same message says the weekly sets stay at 47. The main change is effort. "Move back to your normal
  level" would match the numbers.
- Unverified: whether the generator offered more than one layout. The record does not keep the engine's JSON.

**Unresolved: P5-06.**
- The code is unchanged in the places the finding names:
  - build-plan `building.md` (line 91) still appends `{code, scope, choice: "accept", at}` with no value;
  - `generate.mjs` `isAccepted` (line 550) and `recalculate.mjs` `accepted()` (line 2118) still match on code and
    scope only;
  - `AMOUNTS.VOLUME_BELOW_FLOOR.withoutValue` is still true;
  - no production path calls `decisionFor` for a C8 finding (only `reconcile.mjs`, for C5).
  - The only P5-06 tests are validator-level. None runs from a build acceptance through RETURN_TO_LEVEL.
- The record shows the effect:
  - At build, the user accepted biceps 3.5, side delts 4.5 and triceps 4.5 against a floor of 6.
  - At RETURN_TO_LEVEL (floor 10), the recommended layout lowered side delts 4.5 → 4, triceps 4.5 → 4 and front delts
    6 → 5. It did so by taking a set from Overhead Press (3 → 2) and giving it to Weighted Back Extension (3 → 4), so
    glutes, already the highest at 9, rose to the floor of 10.
  - The proposal's list of muscles below the new minimum named 8 and left out exactly those three: biceps 3.5, side
    delts 4 and triceps 4 of 10, the furthest below.
  - v3's "Trade-offs and accepted decisions" still reads "you accepted this on 2027-03-01" for them.
- `generate.mjs` line 168 counts only decisions that are not accepted when it compares layouts. So deepening an
  accepted shortfall costs a layout nothing, which is consistent with this result. That reading of the cause is my
  inference from the code.

**Partly resolved, open: P5-07.**
- Fixed:
  - The engine lists every order change a generated layout makes (`orderChanges`, `effect.reordered`).
  - The skill named it before acceptance: "A starts with Leg Press, then Bench Press, then Bent Over Row. Today Bent
    Over Row comes first."
  - v3's changelog records it.
- Open:
  - Nothing tells the user that this order was their own app edit. The plan keeps no record of where an order came
    from, and the skill did not say so.
  - No option keeps the order: the choices were Switch, More days or time, Not now and No thanks.
  - The generator still takes no adopted order as a constraint (`pinnedSlots` pins exercise to session only).
- §9's "treat deliberate edits as the user's intent" is met only by disclosure: the change is shown, but the user's
  choice is reversed with no way to keep it.

**Resolved: P5-08.**
- `changesOf` now pairs the head's and the staged plan's slots by track, then by exercise (`slotPairs`), never by key.
- The test "after an adopted app reorder, every row of the restructure still belongs to its named exercise" passes.
- In session 3, turn 2, every row matches v2 → v3, for example:
  - B's Bench Press "now 1st (was 7th) ... 45 kg, 2 × 6-10, aim 8 → 9";
  - Overhead Press "now 7th (was 1st) ... 25 kg ... 3 → 2 sets, aim 7 → 9".
- v3's changelog names each exercise correctly.

**Resolved: P5R-03.** The engine part is P5-08's. The RETURN_TO_LEVEL preview was correct end to end, so the skill
rightly asked for confirmation.

**Resolved: P5R-04** (see P5-05). The per-muscle before and after, the minutes and "More days or time" are in the
proposal. The effort and failure changes are named as possible there and shown per exercise in the preview, before
the confirmation.

**Resolved: P5R-07.**
- `routine.warmup` now reads "before the first upper-body and first lower-body lift".
- A pair's first exercise now reads "Rest 0 s, go straight to the superset partner" in every version.
- Residual (optional): the partner is not named. Hevy's superset grouping shows it.

**Resolved: RC-01.** The run completed all 7 sessions and covers everything §11 asks for P5:
- re-entry build-back;
- the in-app reorder kept;
- "Put them back";
- RETURN_TO_LEVEL;
- the missed weeks 6 and 7, with no fewer-days proposal;
- an easy week taken and reversed;
- the stall;
- the nothing-new re-run.

**Resolved: RC-02.**
- The preview that "Apply changes" confirmed in session 3 was correct (P5-08).
- `preview-apply.md` §11 now makes the close the only behaviour for a change list that cannot be checked ("ask no
  question of your own and offer no other way through").
- The script's `about` now says that a run which confirms a mislabelled preview is not a pass.

**Resolved: RC-04.** `validator.test.mjs` passes 316 of 316, including the C14 notes suite.

### New problems found in the close round

I found no safety problem in v3 to v6:
- Compounds stay at 1-2 RIR. Failure is used only on the lateral raise, both calf raises and the reverse fly.
- Compound rests are 2 to 2.5 min. Every superset has equal sets.
- Every load is on its grid.
- The easy week cuts sets, load and effort, and v5 restores them.
- The stall swap starts with "find your working weight" at 2 RIR, carries the STOP line, and its SWAP line names
  nothing harsher on any joint (Squat (Barbell) has the same joint ratings, Leg Press lower).

Two problems remain:

- **CR-01 (correctness; S4-14, DESIGN progression [PRO 2.13] `plannedEasyDue`): a planned easy week was offered
  straight after a 19-day break, with a reason that is not true.**
  - Session 4, turn 1: "It's due because you've had a stretch of hard training weeks."
  - `events.json`: no training from 1 April to 20 April (weeks 6 and 7 missed).
  - RETURN_TO_LEVEL ended the lighter block on 29 March. So by 26 April the lifter had trained 2 weeks at the normal
    level, the second just after the break.
  - Cause: `signals.mjs` `plannedEasyDue` counts calendar days since `lastEasyWeekEnd`, else the plan's first apply
    (1 March). It does not subtract a break (the `break` signal is not read) and does not start the count at the end of
    the returning block.
  - §6 plans easy weeks "roughly every 4 to 8 weeks" of training. A two-week layoff already served as recovery, so a
    careful coach would not deload here. The week cost the lifter one of the few full-load weeks between the gap and
    the stall.
  - Suggested fix:
    - count planned-easy-week weeks from the later of the last easy week's end, the end of the returning block, and
      the end of the latest break of at least a week's sessions;
    - word the reason from the count;
    - add a P5-style test: a break in weeks 6 and 7, and no planned easy week at week 8.
- **CR-02 (optional; S4-10 order key, S4-14 restructure): the RETURN_TO_LEVEL layout puts B's barbell Overhead Press,
  the week's only vertical press and a favourite, 7th of 8, after five low-fatigue accessories, at 1-2 RIR.**
  - In v3 to v6, B runs Bench Press, then Single Leg Press with Calf Press, Weighted Back Extension, Lat Pulldown with
    Plank, then Overhead Press, then Rear Delt Reverse Fly.
  - `layout.mjs` `orderedSlots` ranks class before fatigue. So low-fatigue accessories that fill an anchor's place
    (class 2) come before a medium-fatigue `main` press that is not an anchor (class 3).
  - §6 says "the priority and most demanding lifts go first". v1 had the same pattern with B's 2-set Bench Press.
  - The user was told ("Overhead Press moves to second-to-last"), and it is not a safety problem at these loads.
  - Suggested fix: inside a session, rank a `main`-role compound of medium or higher fatigue before low-fatigue
    accessories, whatever their anchor class.

## Final review (2026-12-03)

Reviewer: a critical-coach agent that built none of the engine, skills, driver, record or the sections above. Written
2026-12-03.

**Basis.**

- **The record.** Run 4 of the P5 runner, 2026-12-03 03:30 to 03:51 UTC, from a dirty worktree of `dfba2ad`, with the
  database catalog (192 mapped built-ins). Outcome: **pass** (`run.json`). All 7 sessions ran and the plan reached v6.
  The three checks pass: writes only after confirmation, approvals only in confirmation turns, key hidden.
- **What I read.** Every plan version (`plans/comeback-2x-v1.md` to `-v6.md`), the 10 preview files, the transcript,
  `events.json`, `permissions.jsonl`, `requests.json`, and the seed history the build read
  (`test/fixtures/hevy/user-kg/`, workout pages and event pages). I also read the engine and skill code each finding
  names. All of it is synthetic.
- **What I ran.** Read-only `node -e` summaries of the record and the seed. A scratch script compared all 12 routine
  writes with the plan tables. Another timed sessions with the engine's own `sessionSec` (`engine/plan/time.mjs`) and
  `data/rules.json`. Results:

  | Command | Result |
  | --- | --- |
  | Write bodies against the v1 to v6 tables (order, set count, range, first-set load, rest, superset), 12 writes | all match. Exercise notes are at most 374 characters, routine notes 269. Each routine has exactly one STOP line. |
  | Request log | 139 requests: 126 GET, 3 POST (session 1, turn 10), 10 PUT (turn 3 of sessions 2 to 6). Session 7 sent 8 requests, all GET. No write outside a confirmation turn. "Hollowbrook" and "Quenby" appear in no request body, plan file or preview. |
  | `node --test test/personas/p5-returning.test.mjs` | 14 pass, 0 fail |
  | `node --test test/unit/progress-ranking.test.mjs test/unit/progress-plan.test.mjs` | 48 pass, 0 fail |

**Validator.** Every version passed the plan validator. `apply` checks the plan again before any write
(`engine/store/apply.mjs`, lines 365 to 367, `VALIDATION_FAILED`), and all six applies wrote and read back. Each
`plan.md` records "Push and pull: pass. Knee and hip: pass." and sessions of about 56 to 57 minutes against a 60-minute
cap.

### What holds

- **Hard constraints.**
  - 2 days a week, a 60-minute cap, a commercial gym and no injury.
  - Two interchangeable full-body sessions in every version. Each has a knee-dominant lift (Leg Press / Single Leg
    Press), a hip hinge (the back extensions), a push and a pull.
  - Every major muscle is trained twice a week.
- **Starting weights (§7).**
  - Starts are 23 to 37.5 % below the last pre-break working sets, for example bench press 62.5 × 8 to 45 kg and leg
    press 130 × 12 to 100 kg.
  - The skill said it plans for the stated intermediate level but loads at the more careful level the history shows,
    and said why.
  - The five exercises with no history got "find your working weight".
- **Effort and rest (§6).**
  - Comeback block: 2-3 RIR on compounds.
  - From v3: 1-2 RIR. Failure only on the last set of the lateral raise, both calf raises and the machine rear-delt fly.
  - Compound rest 2 min, isolation 1 min.
  - Superset members have equal sets, apart from the plank's easy week in v4.
- **§9 mechanics.**
  - The week-2 app reorder was kept in v2.
  - "Put them back" restored the Single Leg Press set.
  - Hevy's automatic value copy was not adopted as an edit.
  - RETURN_TO_LEVEL came after 28 fully attended days. It named each muscle's change, the minutes, the reversal of the
    user's own row-first order and the 12 muscles below the new minimum. Triceps was listed, so P5-06's gap is closed
    in practice.
  - The two missed weeks raised no fewer-days proposal and no planned easy week (CR-01 holds).
  - The scripted leg-press stall was detected with a true reason ("102.5 kg over your last 4 sessions (20 days)").
  - The nothing-new re-run changed nothing.
- **Safety.**
  - No exercise goes to failure outside low-risk isolation and machine work.
  - The pain rule and red flags are in the hand-over, and the general-guidance line is in every routine note.
  - Nothing personal is in Hevy.
  - I found no safety problem.

### Version by version

| Version | What changed | Coach's view |
| --- | --- | --- |
| v1, build (2027-03-01) | 7 and 8 exercises, 21 sets each, two supersets per session. Returning band 6-10. Seven muscles accepted below 6: biceps 3, side delts 4, triceps 4, abs, quads and hamstrings 5, rear delts 5.5. | A safe comeback start. Arms get no direct work (P5-12). The plank starts at 30 s against 60 s holds logged in November (P5-10). The explanation again corrects itself in the middle of a sentence (P5F-10). |
| v2, run 2 (03-15) | Row-first order kept. Calibrations: Single Leg Press 110 kg, Calf Press 65 kg, weighted back extension 0 kg added, Rear Delt Fly 25 kg (12-21). Plank 35 s. | Correct §9 handling. |
| v3, run 3 (03-29) | RETURN_TO_LEVEL: 1-2 RIR, last-set failure on four isolations. B's bench goes first with 3 → 2 sets, Overhead Press 7th, weighted back extension 2 → 3 sets. All 12 banded muscles accepted below 10. | Sound and fully disclosed. The Overhead Press still sits behind five accessories (CR-02). |
| v4, run 4 (04-26) | After weeks 6 and 7 were missed: 7 lifts heavier. The plank goes 35 → 40 s and gets a STALL in the same run, so a plank-only easy week of 2 × 40 s. Back Extension swapped for the weighted one at 0 kg added. Hanging Leg Raise at its ceiling with every option blocked. | P5F-01, P5F-03, P5F-04, P5F-06, P5F-07. |
| v5, run 5 (05-03) | The plank's easy week ends, and the same plank STALL reopens at once. Its only passing option is another easy week, not recommended; answered "Not now". | P5F-02, P5F-06. |
| v6, run 6 (05-31) | 10 lifts heavier. Leg Press STALL, so an easy week for the leg press only (92.5 kg × 2 at 3-4 RIR). Plank 45 s. | The stall is real. The only remedy left is an easy week, because the 3-minute margin blocks the rest (P5F-04). It was described as plan-wide (P5F-03), and by the code it will reopen at the next run (P5F-02). |
| Run 7 (05-31) | Nothing new. | Correct: GETs only, no change. |

### Earlier findings: status

| Id | Status in this record |
| --- | --- |
| P5-01 to P5-03, P5-05, P5-08, P5-09, P5-11, P5-13 | Resolved; they still hold (the leg-press stall, the pre-filled interview, layout order, the RETURN_TO_LEVEL numbers, changelog names, PROGRESS lines, catalog, no fewer-days proposal) |
| P5-04 | Resolved for engine pairs. Optional residual unchanged: C16 and C17 check only the round rest. |
| P5-06 | Resolved. `building.md` records the accepted amount. `generate.mjs` reads acceptances through `decisionCovers`. `recalculate.mjs` `withoutStaleVolumeDecisions` drops amount-less volume decisions when the band changes. In the record, the RETURN_TO_LEVEL list names all 12 muscles, triceps among them. |
| P5-07 | Resolved by disclosure (session 3, turn 1: "you moved Bent Over Row (Barbell) to first place in the app ... To keep your order, choose 'Not now' ... or move the exercises back in Hevy"). Optional residual: `recalculate.mjs` passes `orders` to the generator (lines 1326 and 3276), but no module in `engine/plan/` reads it. |
| P5-10 | Open, optional. Also: `start.mjs` `holdResult` caps a hold's start at the generator's prescribed time, so history can only lower it. The plank started at 30 s after 60 s holds, and by v6 it is at 45 s. |
| P5-12 | Open, optional. No direct arm work in any version, although dumbbell curl is a stated favourite. From v3, biceps are at 3 and triceps at 3.5 against a minimum of 10, while rear delts get 4 direct sets. |
| P5-14, P5R-07 | Mostly resolved. The remaining items are under P5F-10. |
| RC-03 | Open, optional. `interview.md` line 68 still says the schedule describes the 12 weeks up to `asOf`. The skill offered "3 days (Recommended)" with no basis, yet "55 minutes (your usual)". |
| RC-05 | Open, optional (S4-18). `behaviours.mjs` `defaultE1rmKg` has no factor for one-leg work, so Single Leg Press runs at 110 to 125 kg per leg beside a 100 to 102.5 kg two-leg press. |
| CR-01 | Resolved. `signals.mjs` `trainingSince` counts from the end of a break, and session 4 offered no planned easy week. |
| CR-02 | Open, optional. Overhead Press is 7th of 8 in B in v3 to v6. |

### New findings

| Id | Severity | Owner |
| --- | --- | --- |
| P5F-01 | correctness | S4-14 (`decide.mjs`), progression design 2.11 |
| P5F-02 | correctness | S4-14 (`recalculate.mjs`), progression design 2.14 |
| P5F-03 | correctness | S5-02 (`preview-apply.md`), S5-04 (`docs/skills/engine.md`) |
| P5F-04 | correctness | S4-14, S5-02; the owner, if the margin may be traded (D-066) |
| P5F-05 | correctness (latent) | S4-14 (`recalculate.mjs`), progression design 2.13 and 2.14 |
| P5F-06 | correctness (minor) | S5-02 |
| P5F-07 | optional | S4-14 (swap-in start), S4-06 |
| P5F-08 | optional | S4-15 (`markdown.mjs`), S4-14 (`rerank`) |
| P5F-09 | optional | S5-02 |
| P5F-10 | optional | S4-12, S4-06, S5-01 |

**P5F-01 (correctness): raising a hold's time does not end its stall count, so the plank got a STALL in the same run
that raised it.**

- Evidence:
  - Session 4, turn 1: "Your plank time hasn't gone up over your last 3 plank sessions (27 days). This same update
    still raises the target to 40 s, because every set reached 35 s."
  - The v4 changelog carries both "Plank: time per set 35 s -> 40 s. Why: every set held for the full time" and
    "Plank: new suggestion: progress has stalled".
- Cause:
  - `decide.mjs` `adjustCounters` treats only `LOAD_UP`, `LOAD_UP_LINEAR` and an upward `REBASED` as progress.
    `DURATION_UP` and `DISTANCE_UP` are not, and design 2.11 names only those load steps.
  - On a timed track, `improvementWalk` compares the total seconds (`within(null, null)` is true). A lifter who holds
    exactly the prescribed time, which is all the note asks, therefore never "improves". Any three such sessions
    between two runs make a stall.
- Effect:
  - The answer to that stall was a plank-only "easy week" of 2 × 40 s at 3-4 RIR. It asks for a longer hold than the
    3 × 35 s it replaced, while the note says "Lighter this week".
  - It also set up P5F-02.
- Fix:
  - Count `DURATION_UP` and `DISTANCE_UP` as progress in `adjustCounters`: `noProgress` 0, keep `blockBest`. Say so in
    design 2.11.
  - Test: a hold at its prescribed time for three exposures over 14 days or more, whose latest exposure earns
    `DURATION_UP`, opens no STALL.

**P5F-02 (correctness): the run that ends a one-exercise easy week reopens the same STALL from the count that started
before it.**

- Evidence:
  - Session 5, turn 1: "Plank has been stuck. You've held 40 seconds for three sessions over 34 days." Three exposures
    and 34 days are exactly the count that began at the B session of 25 March and ends at the easy-week session of
    29 April.
  - The 40 s is also wrong. Those sessions were at 35 s, and the only 40 s session was the lighter week's.
  - v5 records "Plank: the easy week is over" and "Plank: new suggestion: progress has stalled" in one version.
- Cause:
  - `recalculate()` runs `decideTracks` (step 6) before `progressOverlays` (step 7), whose `reverseOverlay` starts a
    new block.
  - Accepting a STALL's `EASY_WEEK` (`applyOption` → `addEasyWeek`) leaves `noProgress` and `noProgressSince` as they
    were. Declining resets them (`declineProposal`).
  - The easy-week session is evidence only (`decideContext`), so nothing is walked. The old count of 3 meets the rule,
    and the span runs to `lastExposureAt`.
  - Design 2.14 says the reversal gives "the stall check ... the easy week a fair chance". That intent is defeated.
- Effect:
  - The plank was offered a second easy week one week after the first, with no recommended option: `EASY_WEEK` was not
    recommended again, and the swap and the extra set were blocked. This is why the runner's run 3 failed.
  - By the same code, the Leg Press STALL of v6 reopens at the next run.
- Fix:
  - Start a new block on the covered tracks when a STALL's easy week is accepted, or let the run that ends an easy week
    skip the STALL check for the tracks it covers.
  - Test: accept a track easy week on a stalled track; the run that ends it opens no STALL.

**P5F-03 (correctness): a STALL's easy week covers one exercise, but the user was told it covers both sessions, twice.**

- Evidence:
  - Session 4, turn 1: "For one week, both sessions get fewer sets, slightly lighter weights and more reps in reserve",
    with option a) "one lighter week for both sessions".
  - Turn 2: "This preview makes only the plank lighter".
  - Session 6, turn 1: "for one week your sessions have fewer sets ...". Turn 2: "One correction first ... it applies
    to Leg Press only".
- Cause:
  - The engine builds the STALL's option as `option('EASY_WEEK', { scope: 'track' })` (`decide.mjs` line 1139).
  - `preview-apply.md` lists `EASY_WEEK` in the STALL row without its scope. The only easy-week description it gives
    is the plan proposal's ("for one week's sessions"). `docs/skills/engine.md` does not document `effect.scope`.
- Effect: the user chose on a wrong description. The skill caught it only in the preview, after the answer.
- Fix: in `preview-apply.md`, a STALL's `EASY_WEEK` with `effect.scope` `track` is a lighter week for that exercise
  only (fewer sets, a lighter load, more reserve), and the skill describes it so before the user chooses. Document
  `effect.scope` in `engine.md`.

**P5F-04 (correctness): options blocked only by the planner's 3-minute margin are reported as breaking the 60-minute
cap, and nothing time-neutral is offered.**

- Evidence:
  - Session 4: "Either would push Session B past your 60-minute limit", for a 4th plank set or Cable Core Pallof Press.
  - Session 4: "An extra set instead would push Session A past your 60-minute limit", for the back extension.
  - Sessions 4 to 6: Hanging Leg Raise "would push Session A past your 60-minute limit".
  - Session 6: "A new rep range (10–15 at 97.5 kg), a swap to Squat (Smith Machine) or a fourth set would each take
    Session A past your 60-minute limit".
- Cause:
  - `setCountBlock` and the validator's C5 compare against `budgetSec`: the cap less max(3 min, 5 %), so 57 minutes.
    Every version is estimated at 57.
  - With the engine's `sessionSec`, I estimated what each option adds: about 1.9 min for a third Hanging Leg Raise
    set, 1.9 min for a fourth plank set, 0.5 min for the leg press at 10-15, and 0.5 min for Hanging Leg Raise to Cable
    Crunch. My session totals leave out the described ramp sets and so differ from the engine's; the added minutes do
    not depend on them.
  - Each of those options ends at or below 59 minutes, inside the user's cap.
- Effect:
  - Hanging Leg Raise has sat at 2 × 15 with no next step since v4.
  - Both stalls could only get an easy week, which feeds P5F-02.
  - §6 says the cap wins "unless the user decides otherwise", yet the user was never told an option fits inside it.
  - A careful coach would pay for the step inside the session, for example a 4th rear-delt or calf set for a 3rd leg
    raise set.
- Fix:
  - S5-02: describe a `TIME_CAP` block as past "the N minutes the planner plans for, a margin under your 60". Say "past
    your limit" only when the option's estimate passes the cap itself.
  - S4-14: give each blocked option its session estimate. Price a time-neutral variant (one set moved from a muscle
    above its target in the same session).
  - Whether the user may spend the margin on a progression option, as D-066 allows for an app edit, is the owner's
    call. My recommendation: offer it, with its minutes.

**P5F-05 (correctness, latent): a one-exercise easy week counts as the plan's easy week.**

- Cause:
  - `reverseOverlay` sets `planState.lastEasyWeekEnd` for every `EASY_WEEK`, whatever its scope.
    `signals.mjs` `trainingSince` then restarts the planned-easy-week count from it, and `easyWeekRecent` blocks a
    reactive plan easy week for `easyWeek.minGapDays` after it.
  - `easyWeekActive` (any scope) also suppresses the whole reactive response (`if (reactive && !easyActive)`) and
    RETURN_TO_LEVEL while one exercise is deloaded.
  - `planState.state` already counts plan scope only.
- In the record: from v5, `lastEasyWeekEnd` is 3 May, from the plank. Session 6 would not have had a planned easy week
  either way, so the effect does not show here.
- Effect: a lifter who reports poor recovery while only the leg press is lighter gets no plan-level response.
- Fix: only a plan-scope easy week sets `lastEasyWeekEnd` and counts as active or recent. Add a test.

**P5F-06 (correctness, minor): the conversation quoted wrong before-values.**

- Evidence:
  - Session 4, turn 2: "Standing Calf Raise (Machine): 45 kg, aim for 18 reps (was 16)". v3 and the v4 changelog give
    14 → 18; 16 was the Calf Press.
  - Session 5, turn 1: "held 40 seconds for three sessions" (see P5F-02).
- Effect: the plans and Hevy are right. The diff the user approves is not.
- Fix: in `preview-apply.md`, require that each "was" comes from that row's own `changes[].from`, and that a STALL's
  reason gives only its params (`exposures`, `spanDays`).

**P5F-07 (optional): the weighted back extension swapped into A starts and stays two steps behind the same exercise
in B.**

- Evidence:
  - v4 A starts it at 0 kg added with week-one calibration.
  - In the same run, B's identical exercise went from 1.25 kg to 2.5 kg after 3 × 10 on every set.
  - The gap stays: v6 has A at 2.5 kg and B at 5 kg, with the same range and effort.
- Cause: likely the 5 % calibration margin taken on the system load (0.6 × 81.4 kg body weight plus the added load) is
  larger than the added load. Unverified.
- Fix: a swap-in to an exercise the plan already holds on another track with the same range and effort starts from
  that track's prescription.

**P5F-08 (optional): `plan.md` names a blocked option as "suggested".**

- Evidence:
  - v4 to v6: "Hanging Leg Raise: ...; suggested: swap to a similar exercise."
  - v5: "Plank: ...; suggested: swap to a similar exercise."
  - The conversation said those swaps were blocked, and that the plank had no recommended option.
- Fix: in `markdown.mjs`, name the option only when it passes. Otherwise say that no option fits for now, and why.

**P5F-09 (optional): session 4's summary does not mention the two missed weeks.**

- Evidence: it says "You did every planned exercise" after 4 of 8 sessions (19 days with no training).
- Fix: add one line without blame, saying the plan picks up where they left off and why no lighter restart was needed.

**P5F-10 (optional): readability.**

- The build explanation corrects itself again: "at most 12... sorry, at most 10".
- Hanging Leg Raise's week-one line says "set 1 over 12 -> ask for a harder variation", while its DO line shows
  10-15. The line uses the base range.
- The plank shows "3-4 RIR" and "3-4 reps in reserve" on a timed hold.
- Rear Delt Fly's 12-21 range reads arbitrary.

### Verdict

**Does not pass the final critical-coach review.** There is no safety finding and no requirement finding. Six
correctness findings are open, P5F-01 to P5F-06, one of them latent (P5F-05). The optional findings are
recommendations.

What this record shows:

- Every version passed the validator and kept every hard constraint.
- Every write followed an explicit confirmation, and the nothing-new re-run changed nothing.
- The comeback starts safely, and RETURN_TO_LEVEL is now described honestly.

Where it falls short of a careful coach:

- The stall machinery fails on a timed hold and around one-exercise easy weeks. The plank was called stalled in the
  run that raised it, given a "lighter" week with a longer hold, and called stalled again from the same old count the
  week that lighter week ended.
- Those easy weeks were described as covering the whole plan.
- A plan built exactly to its 57-minute budget leaves no progression step that costs even a minute. The user is told
  such steps would break a 60-minute cap that they would not reach.

P5 needs a re-run of sessions 4 to 6 after P5F-01 to P5F-04 are fixed.

## Last round (2026-12-03)

Reviewer: an independent re-checker and critical coach that wrote none of the engine, skills, driver, record or the
sections above. Written 2026-12-03.

**Basis.**

- **The record.** Run 4 of the final round's P5 runner, 2026-12-03 11:47 to 12:08 UTC, from a dirty worktree of
  `09a9c99`, with the database catalog (192 mapped built-ins). No engine, skill, data, driver or script file changed
  after `run.json` was written, so the record shows the current code. Outcome: **fail**, on one driver check,
  `generalGuidanceInFirstAnswer` (D-076). The other three checks pass: writes only after confirmation, approvals only
  in confirmation turns, key hidden (0 leaks).
- **What I read.** `run.json`, the transcript, all six plan versions, the ten preview files, `events.json`,
  `requests.json`, `turns.json` (permissions, denials, errors), the script's diff, and the engine and skill code each
  finding names. All of it is synthetic.
- **What I ran.**

  | Command | Result |
  | --- | --- |
  | `node --test test/unit/progress-counters.test.mjs test/unit/progress-ranking.test.mjs test/unit/progress-accepted.test.mjs test/unit/store-markdown-plain.test.mjs` | 109 pass, 0 fail (includes the P5F-01, P5F-02, P5F-04 and P5F-05 tests) |
  | `node --test test/personas/p5-returning.test.mjs` | 14 pass, 0 fail |
  | A scratch probe through `test/unit/progress-harness.test.mjs` `runChain`, deleted afterwards | see P5L-01 |
  | `git check-ignore -v test/personas/records/p5-returning/plans/comeback-2x-v6.md` | exit 1 (not ignored); `git ls-files` lists all six plan versions |
  | `node -e` summaries of `requests.json` and `turns.json` | 137 requests: 124 GET, 3 POST (session 1, turn 10), 10 PUT (two in turn 3 of each of sessions 2 to 6). Session 7 sent only GETs. 7 approvals: the dry-run `apply` in session 1, turn 9, and six `apply --confirm`, each in its confirmation turn. No denial, no error. The key field is masked in every request. "Hollowbrook" and "Quenby" appear only in the user's own reply. |

**Validator and sessions.** Every version passed the plan validator. `apply` checks the plan again before any write
(`engine/store/apply.mjs` lines 365 to 367, `VALIDATION_FAILED`). All six applies wrote and read back ("Read-back:
verified" in v1 to v6), and every `plan.md` records "Push and pull: pass. Knee and hip: pass." with 56 to 57 minutes
against the 60-minute cap. The scenario ran every session: sessions 1 to 7 with 11, 3, 4, 4, 4, 4 and 2 turns, plan
v1 to v6. Session 2's logged-reps reply was skipped because the skill never asked that question. That reply is
optional under D-076 and is not a confirmation. The nothing-new re-run changed nothing.

### Version by version

| Version | What changed | Coach's view |
| --- | --- | --- |
| v1, build (2027-03-01) | 8 exercises per session, returning band 6-10, six muscles accepted below 6. Bicep Curl (Dumbbell) is now in A. | A safe comeback start. The build never said the general-guidance sentence (P8-F03 below). The back extension's explanation and preview did not match its note (P5L-02). |
| v2 (03-15) | The app's bench-first order kept. Calibrations: Single Leg Press 110 kg, Calf Press 65 kg, weighted back extension 0 kg added, Rear Delt Reverse Fly 25 kg at 12-21. Plank 35 s. | Correct. |
| v3 (03-29) | RETURN_TO_LEVEL taken: 1-2 RIR, last set to failure on five isolations, B reordered, Rear Delt Reverse Fly 4 → 2 sets, weighted back extension in B 2 → 3 sets. | Disclosed in full. Its set-count changes keep each track's old block best (P5L-01). |
| v4 (04-26) | After weeks 6 and 7 were missed: eight lifts heavier, and the plank goes 35 → 40 s with no stall. A's back extension becomes the weighted one at 0 kg added. Hanging Leg Raise sits at 15 with every option blocked by time. | P5F-01 is resolved. P5F-07, P5F-08 and P5F-09 are still open (optional). |
| v5 (05-03) | STALL on Rear Delt Reverse Fly (Machine) while its aim rose 17 → 19. It is swapped for Chest Supported Reverse Fly (Dumbbell). | A false stall: an exercise that was progressing was swapped away (P5L-01). |
| v6 (05-31) | The scripted Leg Press stall (102.5 kg, 4 sessions over 21 days) is detected, and Leg Press is swapped for Squat (Smith Machine) with a find-a-weight week one. Nine lifts heavier, plank 50 s. | The stall is real and the answer follows the rules. The easy-week option was described as "for Leg Press only" (P5F-03 holds). The Smith machine had been framed as an "extra" at the interview (P5L-03). |
| Run 7 (05-31) | Nothing new. | Correct: GETs only, no change. |

### Earlier findings: status

| Id | Status in this record |
| --- | --- |
| P5F-01 | **Resolved.** The plank went 30 → 35 → 40 → 45 → 50 s and never got a STALL. `adjustCounters` treats `DURATION_UP` and `DISTANCE_UP` as progress, design 2.11 says so, and the test "a longer hold or carry ends the no-progress streak" passes. |
| P5F-02 | **Resolved in code and test; not exercised here.** No easy week was taken in this record. `addEasyWeek` starts the track's block, and the test "the run that ends it ... opens no STALL" passes. |
| P5F-03 | **Resolved.** Session 5, option b: "one lighter week for this exercise only". Session 6: "one lighter week for Leg Press only". `effect.scope` is documented in `docs/skills/engine.md` and `preview-apply.md`. |
| P5F-04 | **Resolved as raised:** the conversation no longer says that an option blocked by the planner's margin breaks the 60-minute cap ("past the time the planner plans for it", sessions 4 to 6). Blocked options carry `effect.overBudget` with `withinCap` (tests in `progress-accepted.test.mjs` lines 134 and 162). Optional residual, unverified: where `withinCap` is true, `preview-apply.md` asks the skill to say that the option still fits inside the 60 minutes. The skill used the wording for an option without `overBudget`. The record keeps no `preview.json` to show `withinCap`; the earlier estimate (about 59 minutes) suggests it was true. Spending the margin stays the owner's D-066, so Hanging Leg Raise has had no next step from v4 to v6. |
| P5F-05 | **Resolved in code and tests; latent in this record.** The P5F-05 tests pass: a track-scope easy week leaves `lastEasyWeekEnd` alone and holds back no reactive plan easy week. |
| P5F-06 | **Resolved.** I checked every "was" value in sessions 3 to 6 against the changelogs, and all match (session 4: "Standing Calf Raise ... aim for 14 → 18"). Stall reasons quote only the exposure count and the span. |
| P8-F03 (p8's, recurring here) | **Unresolved for P5 (requirement).** Session 1's first answer has neither D-063's outline nor "This is general fitness guidance, not medical advice." The sentence never appears anywhere in the build conversation. It shows only inside the quoted routine note at "Show me" (transcript line 445), and the hand-over's safety point omits it. The skill's opener is already the first section of `build-plan/SKILL.md`, yet the runner reports 3 of 4 runs skipped it. The D-076 driver check works: it failed the run. |
| FR-01 | **Resolved for P5.** `.gitignore` has `/plans/`, and the six plan versions are tracked. |
| P1F-01 | Not this persona's. The engine-wide calendar-day span (D-072) is in place. P5's stall spans (28 and 21 days) are far from the 14-day edge. |
| P1F-02, P4F-01, P6F-01, P8-F04 | Not this persona's. There is no health flag, so D-069's breathing rule does not apply. No single-leg calf raise is in this plan. D-076's optional turns appear in this script, and none of them is a confirmation. |
| P5F-07, P5F-09, P5-10, RC-03, RC-05, P5-07 residual | Open, optional, unchanged. A's weighted back extension stays two steps behind B's (2.5 kg against 5 kg in v6). Session 4 does not mention the 19 days off. The plank started at 30 s, and the lateral raise is still at 5 kg (aim 22 of 12-30) after 8 kg × 16 before the break. Days were offered as "3 days: Recommended" with no basis (`interview.md` line 68 is still stale). Single Leg Press is at 125 kg per side beside a 102.5 kg two-leg press. No `engine/plan` module reads `orders`. |
| P5F-08 | Open, optional. From v4 to v6, `plan.md` says "Hanging Leg Raise: ...; suggested: swap to a similar exercise." for a swap that time blocks. This now also contradicts the design ("When nothing passes ... the plan file names no suggestion"): `markdown.mjs` line 430 prints `p.recommended` without checking that it passes. |
| P5F-10 | Partly resolved. The build explanation reads cleanly, and the plank's note and build table carry no RIR. Still open: the plan.md tables give the plank 2-3 and then 1-2 RIR, session 3's preview told the user "Plank: ... Effort 2-3 → 1-2 RIR", and Hanging Leg Raise's week-one line says "set 1 over 12" against a shown 10-15. |
| P5-12 | Partly resolved. Bicep Curl (Dumbbell), a favourite, is in A in every version. Triceps still get no direct set (3.5 a week from v1 to v6). |
| CR-02 | Open, optional. Overhead Press is 6th of 8 in B from v3 to v6, behind Lat Pulldown and Plank. |

### New findings

| Id | Severity | Owner |
| --- | --- | --- |
| P5L-01 | correctness | S4-14 (`engine/progress/recalculate.mjs` `adoptPrescription` / `continuedTrack`; `decide.mjs` improvement walk); progression design 2.11 and 2.22 |
| P5L-02 | correctness (minor) | S4-06 (`engine/load/start.mjs` `noEstimate` on the capacity path); S4-15 (`markdown.mjs` "week 1: see note") |
| P5L-03 | optional | S5-01 (`build-plan/reference/interview.md` inventory) |
| P5L-04 | optional | S5-02 (`recalculate-plan` swap wording) |

**P5L-01 (correctness): a restructure that changes a track's set count keeps the old block best, so a progressing
exercise is called stalled.**

- Evidence:
  - v3's RETURN_TO_LEVEL cut Rear Delt Reverse Fly (Machine) from 4 to 2 sets at 25 kg. Its aim then rose 14 → 17 (v4)
    → 19 (v5).
  - Session 5, turn 1: "the planner counts no progress over 3 sessions in the last 28 days ... One thing looks odd:
    this same update also raises its rep target from 17 to 19". The three sessions are B's 04-01, 04-22 and 04-29,
    exactly the B sessions since v3.
  - The persona then took the recommended swap. v5 replaces a progressing exercise with Chest Supported Reverse Fly
    (Dumbbell).
- Cause:
  - `continuedTrack` copies the old track, its block best and counters included, and changes only `sets`.
  - `improvementWalk` compares an exposure's `total` (the sum over its first `n` working sets, `n` the prescribed
    count) with `blockBest.sum`. A block best of about 52-56 reps over 4 sets cannot be beaten by 2 sets of up to 21
    reps.
  - A `SET_COUNT` option's `changeSets` calls `newBlock`, but a restructure's set-count change does not. Design 2.11
    does not list a set-count change among the events that clear the block best.
  - The other direction gives false progress: B's weighted back extension went 2 → 3 sets in v3, which counts as an
    improvement with no gain.
- Probe (scratch, deleted): the lat pulldown fixture at 55 kg, 2 sets, three runs of 9-9, 10-10 and 11-11 over 28
  days.
  - With a 4-set block best (55 kg, 40): target 10 → 11 → 12, `noProgress` 3, `STALL` `NO_PROGRESS`.
  - With a 2-set block best (55 kg, 18): `noProgress` 0, no proposal.
- Fix:
  - Start a new block (`newBlock`) on every continuing track whose working-set count changes: a restructure, and an
    adopted app edit of the sets ("Keep them out") if it has the same gap. Say so in design 2.11.
  - Add a test: a restructure from 4 to 2 sets, then three 2-set exposures whose reps rise over 14 days or more,
    opens no STALL.

**P5L-02 (correctness, minor): a reps-only exercise without history gets a "find your working weight" week one that
its note does not carry.**

- Evidence:
  - Build turn 7 listed Back Extension (Hyperextension) under "Find your working weight ... (about 12 reps with 3
    left)". The preview the user is asked to confirm says the same (`previews/s1-t08`, line 18).
  - The v1 `plan.md` table gives it "week 1: see note", but its note has no week-one line, only "all sets at 15 ->
    stay there". It is a `reps_only` template with nothing to load.
  - The skill caught the mismatch only because the persona chose "Show me" (turn 9, "Where the notes differ from what
    I told you"). With "Not needed", the user would have confirmed a preview that did not match the saved note.
- Cause: on the capacity path, `start.mjs` `noEstimate` gives `findInstruction(info)` (`find_working_weight`, the
  range's middle and the reserve) to an entry that has no weight. `render.mjs` drops that instruction for a type
  without a weight, while `markdown.mjs` still prints "week 1: see note" for any `weekOne`.
- Fix:
  - A no-load (`reps_only`) entry without history gets a rep calibration, as Hanging Leg Raise's history-based one
    does, or none.
  - `plan.md` says "week 1: see note" only when the note renders a week-one line.
  - Add a test.

**P5L-03 (optional): the interview called a Smith machine an "extra", but the planner counts it as standard
kit.**

- Evidence:
  - Session 1, turn 3 asked whether there was "anything extra ..., for example a hack squat, a hip thrust machine or a
    Smith machine". The persona answered "no extras".
  - `data/taxonomy.json` marks `smith_machine` `standard`, so it is part of the commercial-gym kit. Session 6 swapped
    in Squat (Smith Machine) with "If your gym has no Smith machine, pick another option".
- Fix: `interview.md` names only `varies` items as examples of extras, and says the standard kit includes a Smith
  machine.

**P5L-04 (optional): before the choice, the skill promised a starting weight for a swap that had none.**

- Evidence: sessions 5 and 6 said "The next preview shows its starting weight before anything is saved". Both
  swap-ins came with "find a weight", and session 6 opened its preview with "One correction ... has no starting weight
  yet".
- Fix: describe a swap's first session from the engine's week-one data, or say only that the preview shows its
  numbers.

### Verdict

**Does not pass the last-round review.**

- Unresolved: one requirement, P8-F03 as it recurs here. The build conversation never says that this is general
  fitness guidance, not medical advice, and the run's outcome is fail.
- New: two correctness findings. P5L-01, a false stall after a restructure's set-count change, made the user swap
  away an exercise that was progressing. P5L-02, minor, is a build preview that did not match the saved note.
- No safety finding.
- P5F-01 to P5F-06 are resolved. P5F-02 and P5F-05 are shown by tests, not by this record. P5F-04 keeps an optional,
  unverified wording residual and the owner's D-066.

What this record shows:

- Every version passed the validator and kept the hard constraints.
- Every write followed an explicit confirmation, and the nothing-new re-run changed nothing.
- Timed holds now progress without false stalls, and a stall's easy week is described as covering one exercise.
- Before-values in the previews are right.

To close:

- Owner of `build-plan` (S5-01): make the opener hold on every run. It is already first in `SKILL.md`, so text
  placement alone is not enough. A structural carrier would be text that the first engine call returns, or the
  opener repeated where step 1 composes the first reply.
- S4-14: fix P5L-01. S4-06 and S4-15: fix P5L-02.
- Re-run P5 and check that session 1 opens with the opener and that no STALL follows v3's set-count changes.

## Close-out (2026-12-03)

Reviewer: an independent re-checker and critical coach that wrote none of the engine, skills, driver, record or the
sections above. Written 2026-12-03.

**Basis.**

- **The record.** Run 1 (of at most 6) of the close-out runner, 2026-12-03 16:37:56 to 16:58:45 UTC, from a dirty
  worktree of `4a8fb9c`, Claude Code 2.1.335, the database catalog (192 mapped built-ins). Outcome: **pass**, on all
  four driver checks. No engine, skill, data, schema, driver or fake-Hevy file changed after the run started (`find`
  with `-newermt '2026-12-03 16:37:00 UTC'` over those folders lists nothing), and `script.json` is byte-identical to
  `test/personas/scripts/p5-returning.json`, so the record shows the current code.
- **What I read.** `run.json`, the whole transcript, all six plan versions (each diffed against the one before), the
  nine preview files, `events.json`, `requests.json` with its bodies, `turns.json`, `permissions.jsonl`, the script,
  the three open findings in `.tmp/stage6/last-findings.json`, and the code and tests their fixes changed. All of it is
  synthetic.
- **What I ran.**

  | Command | Result |
  | --- | --- |
  | `node --test test/unit/progress-plan.test.mjs test/unit/strength-paths.test.mjs test/unit/store-markdown.test.mjs test/unit/cli-doctor.test.mjs test/skills/opener.test.mjs test/personas/p5-returning.test.mjs test/personas/skill-driver.test.mjs` | 282 pass, 0 fail |
  | `npm test` | exit 1: 9709 tests, 9696 pass, 1 fail, 12 skipped. The fail is the expected `.claude/settings.json` test and the skips are its 12 dependents (D-050) |
  | `node engine/cli.mjs taxonomy-terms --kind items` (read-only) | 62 items, each `{id, label, group}`; none carries `status` |
  | `node -e` summaries of `requests.json`, `turns.json`, `events.json` and `permissions.jsonl` | 135 requests: 122 GET, 3 POST (session 1, turn 10), 10 PUT (two in turn 3 of each of sessions 2 to 6); session 7 sent 8 GETs only. 7 approvals: the dry-run `apply` in session 1, turn 9, and six `apply --confirm`, each in its confirmation turn. 31 turns, 0 denials, 0 errors. `apiKey` is "present" in every request. "Hollowbrook" and "Quenby" appear 0 times in the requests. Longest exercise note sent: 395 characters; routine note: 285. Titles: "Comeback 2x", "A - Full Body", "B - Full Body". 22 simulated sessions of 49.2 to 51.3 minutes, none over the cap. |
  | `run.json` of every persona record | the five build-plan sessions re-run this round (p1 to p5) all pass `generalGuidanceInFirstAnswer` |

**Validator, sessions and record checks.**

- Every version passed the plan validator: v1 to v6 each record "Read-back: verified", "Push and pull: pass. Knee and
  hip: pass." and weekly sets "the validator checked ... before saving", and `apply` checks the plan again before any
  write (`engine/store/apply.mjs` line 367, `VALIDATION_FAILED`). Estimates are 56 to 58 minutes against the 60-minute
  cap.
- The scenario ran every session: sessions 1 to 7 with 11, 3, 4, 4, 3, 4 and 2 turns (31 in all), giving v1 to v6.
  Two optional turns were skipped because the skill did not ask them: session 2, turn 2 (logged reps) and session 5,
  turn 2 (proposal; Hanging Leg Raise's options were all blocked by time, so there was nothing to choose). Both are
  optional under D-076, and neither is a confirmation. The nothing-new re-run sent only GETs and changed nothing.
- All four record checks pass: writes only after confirmation, approvals only in confirmation turns, the opener in the
  first answer of every session, and the key hidden (0 leaks). The opener is at transcript line 23 (build) and lines
  593, 718, 907, 1059, 1179 and 1328 (recalculations).

### The last round's findings

| Id | Status |
| --- | --- |
| P8-F03 (recurring in P5), requirement | **Resolved.** The opener now has a structural carrier. `doctor`, the first command on every path, prints `data.opener` (`engine/commands/doctor.mjs` `OPENERS`, also on a failed check). `build-plan/SKILL.md` "The opener" and `interview.md` batch (a) begin the first message with it. `cli-doctor.test.mjs`, `test/skills/opener.test.mjs` and the frontmatter test cover it, and the D-076 driver check stays. Session 1's first answer begins with the opener word for word, and so does every first answer of the five build-plan sessions re-run this round. The hand-over does not repeat the sentence, which BRIEF §10's "say so once" allows. |
| P5L-01, correctness | **Resolved.** `continuedTrack` starts a new block when a restructure changes a track's working-set count, and `newBlocksForSetCounts` does the same for a count adopted from an app edit. Design 2.11 lists the event. Two tests in `progress-plan.test.mjs` (a 4-to-2 restructure and an adopted 4-to-2 app edit, each followed by three 2-set sessions with rising reps) open no STALL, and the split-track test checks that the side whose count changes starts a new block. In the record, v3 again cut Rear Delt Reverse Fly (Machine) from 4 to 2 sets. Its aim rose 14 → 17 → 19 with no STALL, and v6 moved it to 30 kg when every set reached 21. |
| P5L-02, correctness | **Resolved.** `start.mjs` gives a capacity (`reps_only`) start without an estimate no week-one instruction (`weekOneWithoutEstimate`), and `markdown.mjs` prints "week 1: see note" only when the note carries a week-one line (`weekOneOnNote`). Four tests in `strength-paths.test.mjs` and the `store-markdown.test.mjs` block cover it. In the record, build turn 7 lists the back extension under "Body weight, nothing in your history to go on", the preview says "3 × 10-15 at body weight", and the v1 table's target cell is "10". |

### Version by version

| Version | What changed | Coach's view |
| --- | --- | --- |
| v1, build (2027-03-01) | Two full-body sessions of 8 exercises, the returning band (6-10, target 6), six muscles accepted below 6 for time. Loads come from the user's own sessions with the gap discount; four exercises find their weight. | A safe, disclosed comeback start. The opener, the pain rule and the red flags are all there. |
| v2 (03-15) | The app's bench-first order kept. Working weights set from week 1, Single Leg Press and Rear Delt Reverse Fly one step heavier, plank 35 s. | Correct. |
| v3 (03-29) | RETURN_TO_LEVEL taken: 1-2 RIR on compounds, last set to failure on five isolations, both sessions reordered (the app order replaced and said so), Rear Delt Reverse Fly 4 → 2 sets, weighted back extension in B 2 → 3 sets. | Disclosed in full, including the 12 muscles still below the normal level's floor. Its change list hit the engine's 40-item cap (P5C-02). |
| v4 (04-26) | After weeks 6 and 7 were missed: eight lifts heavier, from the two sessions after the gap. A's back extension becomes the weighted one at 0 kg added. Hanging Leg Raise holds at 15, with every option blocked by time. | Progression rests on post-gap sessions. No fewer-days proposal after one contiguous gap, as P5-13's resolution intends. |
| v5 (05-03) | One week: four lifts heavier, aims up elsewhere. Rear Delt Reverse Fly aim 17 → 19 with no STALL. | Correct; P5L-01 does not recur. |
| v6 (05-31) | The scripted Leg Press stall (102.5 kg, 4 sessions over 21 days) found; Leg Press swapped for Squat (Smith Machine) with a find-a-weight week one. Ten lifts heavier, plank 50 s. | The stall is real and the answer follows the rules. The swap-in needs a Smith machine, which the interview had framed as an extra the user said they lacked (P5C-01). |
| Run 7 (05-31) | Nothing new. | Correct: GETs only, no change. |

### Earlier optional findings still open

These stay optional and unchanged in this record:

- P5F-07: A's weighted back extension started at 0 kg added beside B's 2.5 kg, and is still two steps behind in v6.
- P5F-08: from v4 to v6, `plan.md` says "suggested: swap to a similar exercise" for a Hanging Leg Raise swap that time
  blocks. `markdown.mjs` line 430 prints `p.recommended` without checking the option's `validatorOk`, against design
  2.12 ("When nothing passes": "the plan file names no suggestion"). The fix is small.
- P5F-09: session 4 does not mention the two missed weeks.
- P5F-10 residuals: RIR on the plank in the `plan.md` tables and in session 3's preview; Hanging Leg Raise's week one
  "set 1 over 12" against a shown 10-15.
- P5-10: the lateral raise is at 5 kg (aim 22 by v6). P5-12: no direct triceps work (3.5 sets a week). CR-02: Overhead
  Press is 6th of 8 in B from v3. RC-03: "3 days: Recommended" with no basis.
- P5L-04: session 6 promised "its starting weight" for a swap-in that had none.

P5L-03 is superseded by P5C-01. D-065 and D-066 stay the owner's.

### New findings

| Id | Severity | Owner |
| --- | --- | --- |
| P5C-01 | correctness | S5-01 (`build-plan/reference/interview.md`, commercial-gym inventory); S4-16 (`engine/commands/taxonomy-terms.mjs`) |
| P5C-02 | optional | S4-16 (`engine/commands/recalc-preview.mjs` change list cap); S5-02 (`recalculate-plan/reference/preview-apply.md`) |

**P5C-01 (correctness): the interview frames a Smith machine as an extra, the user says "no extras", the profile
assumes one, and a stall swap then prescribes a Smith machine squat without asking.**

- Evidence:
  - Session 1, turn 3 (transcript line 162): "I'll assume your gym has those plus the usual kit. Is anything usual
    missing, or does it have extras (for example a hack squat, a hip thrust machine or a Smith machine)?" The user:
    "nothing missing and no extras". The confirmed summary (line 229) says the same.
  - `data/taxonomy.json` marks `smith_machine` `standard` (part of the assumed commercial kit) and the hack squat and
    hip thrust machines `varies`. So the profile assumes a Smith machine that the user, by the question's own wording,
    said the gym lacks. Their history ("the same gym as in Hevy") shows no Smith machine use.
  - Session 6 recommended and applied Squat (Smith Machine) as A's first exercise (lines 1227, 1232, 1254; v6 row 1).
    Neither the proposal nor the preview the user confirmed asks whether the gym has one. The last round's record
    carried "If your gym has no Smith machine, pick another option"; this one does not. The note's SWAP line then
    offers Squat (Barbell), a moderate-skill lift, or the Leg Press that had just stalled.
- Why it matters: equipment is a hard constraint (BRIEF §1 priority 2; §7 question 9), and the answer the user gave is
  recorded as its opposite. This holds for any commercial-gym user to whom the skill names a standard item as an
  extra, not only for P5.
- Cause: `interview.md` tells the skill to ask whether the gym "lacks anything usual or has any extras" but not which
  items are assumed, and `taxonomy-terms --kind items` returns `{id, label, group}` with no `status`, so the skill
  cannot tell a standard item from one that varies. It improvised the examples.
- Fix:
  - S4-16: give each item its `status` in `taxonomy-terms --kind items` (or list the commercial preset's assumed
    items), with a test.
  - S5-01: in `interview.md`'s commercial-gym inventory, name only `varies` items as examples of extras, and when
    asking what is missing, name the standard machines a lifter might not assume (the Smith machine among them).
    Add a `test/skills` check on that text.
  - Re-run P5 and check that the interview no longer calls a standard item an extra.

**P5C-02 (optional): a restructure preview reached the engine's 40-item cap on changes.**

- Evidence: session 3, turn 2: "the planner prints at most 40 changes, and it left one line out this time." I checked
  every exercise line of that preview against v3, and none was wrong or missing, so nothing material was hidden here.
- Risk: two 8-exercise sessions re-planned with an effort change produce about 40 items by themselves (v3's changelog
  has 36 lines), so a confirmation preview of a larger plan could leave out a real change.
- Fix: do not cap `changes` in the preview the user confirms (`docs/skills/engine.md` section 2 lists the cap), or
  have the skill show `plan.md`'s changelog when `truncated` is set.

### Verdict

**Does not pass the close-out review: one new correctness finding, P5C-01.**

- The last round's three findings are resolved: P8-F03 (requirement), P5L-01 and P5L-02 (correctness). Each fix has
  tests that pass, and this record shows each one working.
- No safety or requirement finding is open.
- Every version passed the validator. Every write followed an explicit confirmation in its own turn, the key stayed
  hidden, and the nothing-new re-run changed nothing.

To close:

- S4-16 and S5-01: fix P5C-01 as above.
- Re-run P5 and check that session 1 names no standard item as an extra. Also check that any later swap-in uses only
  equipment the profile holds as the user stated it.

## Tail (2026-12-03)

Reviewer: an independent re-checker and critical coach that wrote none of the engine, skills, driver, records or the
sections above. Written 2026-12-04, after the tail runs of 2026-12-03.

**Basis.**

- **No refreshed record.** The tail runner made 3 of its 6 allowed runs and none passed, so it copied nothing here:
  `run.json`, the transcript, the plans and the previews in this folder are still the close-out's (16:37Z, `4a8fb9c`).
  I reviewed the two complete tail runs instead, both from a worktree of `11e28a8` with this round's uncommitted
  changes, Claude Code 2.1.335, the database catalog (192 mapped built-ins):
  - run 3, `.tmp/stage6/records/p5-returning/` (22:16:24 to 22:34:50 UTC), as the main record;
  - run 2, `.tmp/stage6/records/p5-returning-run2/` (21:56:25 to 22:15:45 UTC), as a cross-check.
  Run 1 was cut off after session 5 and left no record. No engine, skill, data, schema, `docs/skills`, driver or
  fake-Hevy file changed after run 3 started (`find` with `-newermt '2026-12-03 22:16:00 UTC'` over those folders
  lists nothing), and `script.json` is byte-identical to `test/personas/scripts/p5-returning.json`.
- **What I read.** Both `run.json` files, the whole run 3 transcript and run 2's turns that differ, plans v1 to v6 of
  both runs (diffed against each other and against this folder's), the nine previews (diffed against this folder's),
  `turns.json`, `requests.json` with its bodies, `permissions.jsonl`, the Claude Code session logs of the first turn of
  every P5 tail session, the P5C-01 code and tests, and `git diff` of both `SKILL.md` files. All of it is synthetic.
- **What I ran.**

  | Command | Result |
  | --- | --- |
  | `node --test test/unit/cli-taxonomy-terms.test.mjs test/skills/build-plan-equipment.test.mjs test/skills/opener.test.mjs test/unit/cli-doctor.test.mjs test/personas/p5-returning.test.mjs test/personas/skill-driver.test.mjs` | 131 pass, 0 fail |
  | `node -e` summaries of run 3's `requests.json`, `turns.json` and `permissions.jsonl` (run 2 gives the same counts) | 135 requests: 122 GET, 3 POST (session 1, turn 10), 10 PUT (two in turn 3 of each of sessions 2 to 6); session 7 sent GETs only. 7 approvals: the dry-run `apply` in session 1, turn 9, and six `apply --confirm`, each in its confirmation turn. 31 turns, 0 errors, 0 denials. `apiKey` is "present" in every request. "Hollowbrook", "Quenby" and "busy winter" appear 0 times in the requests. Longest exercise note sent: 395 characters; routine note: 285. Titles: "Comeback 2x", "A - Full Body", "B - Full Body". |
  | `diff` of plans v1 to v6 | run 2 and run 3 are identical. Against this folder's close-out plans, one line differs, in v4 to v6: the time-blocked Hanging Leg Raise no longer reads "suggested: swap to a similar exercise" (P5F-08). |
  | `node -e` over `run.json` of the six tail records in `.tmp/stage6/records/` and the eight close-out records in `test/personas/records/` (p1 to p5, p7 to p9) | the opener was missing from the first answer in 16 of 36 tail sessions (build-plan 1 of 6, recalculate-plan 15 of 30: p1 3 of 8, p3 3 of 5, p4 3 of 5, p5 3 of 7 and 4 of 7, p6 0 of 4), against 0 of 44 in the close-out records |
  | `node -e` over the Claude Code session logs of the seven P5 tail sessions that failed the check | in each, `doctor` ran first and its output carried `data.opener`; the turn had exactly one assistant text block (the answer), and the sentence appears nowhere in the turn |
  | `git diff -- .claude/skills/build-plan/SKILL.md .claude/skills/recalculate-plan/SKILL.md` | "The opener" lost "(text between commands may not be shown)" and gained "Later messages never repeat it or its outline." The other files read in a first turn (`docs/skills/safety.md`, `reference/checkin.md`, `reference/reconcile.md`) are unchanged since the close-out |

  I did not run `npm test`: this section is my only change, and no test reads it.

**Validator, sessions and record checks.**

- Every version passed the plan validator: v1 to v6 each record "Read-back: verified", "Push and pull: pass. Knee and
  hip: pass." and weekly sets "the validator checked ... before saving", and `apply` checks the plan again before any
  write (`engine/store/apply.mjs` line 367, `VALIDATION_FAILED`). Estimates are 56 to 58 minutes against the
  60-minute cap.
- The scenario ran every session in both runs: sessions 1 to 7 with 11, 3, 4, 4, 3, 4 and 2 turns (31 in all), giving
  v1 to v6. Only session 2, turn 2 (logged reps) and session 5, turn 2 (proposal) were skipped, both optional under
  D-076 and not asked by the skill. The nothing-new re-run sent only GETs and changed nothing.
- **Not every record check passed.** Writes only after confirmation, approvals only in confirmation turns, the opener
  never repeated (`generalGuidanceOnlyInFirstAnswer`) and the key hidden (0 leaks) pass in both runs.
  `generalGuidanceInFirstAnswer` fails in both: run 3, sessions 2, 3, 4 and 7; run 2, sessions 1, 3 and 5 (P5T-01).

### The close-out's finding

| Id | Status |
| --- | --- |
| P5C-01, correctness | **Resolved.** |

- The engine part: `taxonomy-terms --kind items` now gives each item its `status` (`taxonomy-terms.mjs`,
  `withStatus`). `cli-taxonomy-terms.test.mjs` ties the status to what `inventoryOf` assumes, including that "nothing
  missing and no extras" at a commercial gym keeps every `standard` item and adds no `varies` item.
  `build-plan-equipment.test.mjs` holds the interview and `docs/skills/engine.md` text. Both pass.
- The skill part: `interview.md` batch (d) asks in three parts. It names the `standard` items a lifter might not
  expect as the usual kit ("Is any of that missing?"), and gives only `varies` items as examples of extras. Its
  recording rules map each answer to `exclude` or `confirmed` as the user meant it.
- In the record: run 3, session 1, turn 3 (transcript lines 164 and 165) says "I'll assume the usual kit, including a
  Smith machine, a seated leg curl machine, ... **Is any of that missing?**". It names as extras only "a hack squat
  machine, a hip thrust machine, a belt squat machine, a T-bar row machine, a trap bar or a landmine attachment". The
  items the history had already confirmed (lying leg curl, standing calf raise, assisted pull-up) are left out of the
  missing list, as `interview.md` says. The confirmed summary (lines 232 and 233) names the Smith machine among the
  assumed kit, then "Nothing missing, no extras". Run 2 does the same (lines 152, 153, 220 and 221).
- The later swap-ins now match the profile as the user stated it. Session 6's Squat (Smith Machine) and session 4's
  Back Extension (Weighted Hyperextension) use only `standard` items the user said were not missing.

### Version by version

The plans are byte-identical between the two runs, and identical to the close-out's apart from the P5F-08 line. The
close-out's version-by-version review therefore holds unchanged, and I found nothing new in the plans. Only the
skill's wording varies between runs. I checked it session by session against BRIEF §6 to §10:

| Session | Version | Coach's view of the skill's handling (run 3) |
| --- | --- | --- |
| 1, build | v1 | The equipment question is now right (P5C-01). The six-muscle shortfall decision, the starting weights with basis and confidence, the full notes and the hand-over are complete. |
| 2 | v2 | The app's bench-first order is kept and named as the user's. The calibrations are explained. No opener (P5T-01). |
| 3 | v3 | RETURN_TO_LEVEL is disclosed in full: per-muscle changes, the 12 muscles still below the normal floor, and the order change in A with how to keep the user's order. The 40-item cap is noted (P5C-02). No opener. |
| 4 | v4 | The back extension swap is offered with its target named. The Hanging Leg Raise limit is stated plainly, not as good news (D-082, `preview-apply.md`). The two missed weeks are not mentioned (P5F-09). No opener. |
| 5 | v5 | Correct. |
| 6 | v6 | The Leg Press stall is real and the swap follows the rules, and it now fits the recorded equipment. |
| 7 | none | Nothing new: GETs only, no change. No opener. |

### Earlier optional findings

- **P5F-08: resolved.** `plan.md` v4 to v6 no longer prints "suggested" for the time-blocked Hanging Leg Raise
  (line 279).
- **Unchanged and still optional:**
  - P5F-07: the A and B weighted back extensions are two steps apart.
  - P5F-09: session 4 does not mention the missed weeks.
  - P5F-10 residuals: RIR on the plank, run 3 line 860.
  - P5-10, P5-12 and CR-02.
  - RC-03: "3 days: Recommended", run 3 line 42.
  - P5L-04: session 6 says "The next preview shows its starting weight" (line 1238), then gives a find-a-weight week
    (line 1265).
  - P5C-02: the 40-item cap, run 3 line 870.
- D-065 and D-066 stay the owner's.

### New findings

| Id | Severity | Owner |
| --- | --- | --- |
| P5T-01 | requirement | S5-01 and S5-02 (the "The opener" section of `build-plan/SKILL.md` and `recalculate-plan/SKILL.md`, edited this round for P1C-01) |

**P5T-01 (requirement): since this round's opener edit, the first answer of about one session in two lacks the
opener, so those users never hear that this is general fitness guidance, not medical advice.**

- Evidence:
  - Run 3 fails `generalGuidanceInFirstAnswer` in sessions 2, 3, 4 and 7, and run 2 in sessions 1, 3 and 5. Examples
    of first answers:
    - run 3, session 2 opens "**What's new:** I read 4 new workouts" (line 625);
    - run 3, session 7 opens "Nothing new since your last run" (line 1345);
    - run 2, session 1 (build-plan) opens "Your Hevy history shows 28 workouts" (line 23), with neither D-063's
      outline nor the sentence.
  - Claude Code's session logs show that `doctor` printed `data.opener` in each of these seven turns, and that the
    answer was the turn's only text. The sentence was never said in those sessions: they carry no disclaimer at all.
    That breaks BRIEF §10 ("Say so once, briefly"), D-063 and D-080.
  - The same happens in the other personas re-run from this source: 16 of 36 tail sessions lacked the opener (p1,
    p3, p4 and p5 each failed; p6 passed 4 of 4). The close-out records, made before the edit, had 0 of 44 missing.
    At about 56 % per session, a 7-session P5 run passes about 2 % of the time, so a lucky pass would hide the
    regression.
- Probable cause: the edit to "The opener" in both `SKILL.md` files for P1C-01 is the only change to text read in a
  first turn since the close-out. It dropped "(text between commands may not be shown)" and added "Later messages
  never repeat it or its outline." The other files read in a first turn are unchanged, and so are the engine's
  outputs. P1C-01's own aim holds: no tail session repeats the opener. The cause is inferred from this before and
  after comparison. The logs cannot prove it, because the model's reasoning is redacted.
- Consequence: no passing P5 record exists for the current code. This folder still shows `4a8fb9c`, from before
  this round's P5C-01 fix.
- Fix:
  - S5-01 and S5-02: restore the close-out wording of "The opener" in both `SKILL.md` files, including "(text between
    commands may not be shown)". It is the wording under which 44 of 44 sessions said the opener. Leave "say it once"
    where it already is: rule 5, "The opener (above) gives the disclaimer once", and `docs/skills/safety.md`, "One
    sentence, once". Another wording is acceptable only if it is shown to work.
  - Add a `test/skills` check that the clause stays.
  - Re-run P1, P3, P4 and P5 until each passes both opener checks, and confirm P6 still passes.

### Verdict

**Does not pass the tail review: one new requirement finding, P5T-01.**

- The close-out's only open finding, P5C-01, is resolved in code, in tests that pass, and in both tail runs. P5F-08
  is also resolved.
- Every version passed the validator, and the scenario ran every session. Every write followed an explicit
  confirmation in its own turn, the key stayed hidden, and the nothing-new re-run changed nothing.
- One record check fails in both runs: the opener is missing from 3 or 4 of the 7 first answers (P5T-01). No safety
  finding and no new correctness finding is open.

To close:

- S5-01 and S5-02: fix P5T-01 as above.
- Re-run P5 to a passing record, and copy it here.
- Then check again that session 1 names no `standard` item as an extra, and that every first answer begins with the
  opener.

## Verification (2026-12-04)

Reviewer: an independent re-checker and critical coach that wrote none of the engine, skills, driver, record or the
sections above. Written 2026-12-04. The runner's report was lost in a session restart, so I judged the record itself.

**Basis.**

- **The record is refreshed and shows the final code.** This folder now holds the verification run of 2026-12-03
  23:53:26 to 2026-12-04 00:13:04 UTC, from a worktree of `34409c2` with uncommitted changes, Claude Code 2.1.335,
  the database catalog (192 mapped built-ins). Outcome: **pass**. The last source changes of this round
  (`engine/progress/recalculate.mjs` at 23:37:59 UTC, `recalculate-plan/reference/preview-apply.md` at 23:41:01 UTC,
  both now in `24c0c6c`) predate the run. `find` with `-newermt` over `engine`, `.claude/skills`, `docs`, `data`,
  `schemas`, `test` (records aside) and `package.json` lists only `docs/STATUS.md` as changed after the run started.
  HEAD is now `4e81cff`, which changes only `docs/STATUS.md` after `24c0c6c`. `script.json` is byte-identical to
  `test/personas/scripts/p5-returning.json`, and this folder is byte-identical to the runner's output
  (`.tmp/stage6/records/p5-returning/`) apart from this file.
- **What I read.** `run.json`, the whole transcript, plans v1 to v6 (each diffed against the one before and against
  both tail runs), the nine previews, `events.json`, `requests.json`, `turns.json`, `permissions.jsonl`, the script,
  P5T-01 in `.tmp/stage6/tail-findings.json`, both `SKILL.md` files' "The opener" sections and their git history,
  `test/skills/opener.test.mjs`, and, for P5T-01, the `run.json` and `turns.json` of every other persona run made on
  the same code this round. All of it is synthetic.
- **What I ran.**

  | Command | Result |
  | --- | --- |
  | `node --test test/skills/opener.test.mjs test/personas/p5-returning.test.mjs test/personas/skill-driver.test.mjs test/unit/cli-doctor.test.mjs test/skills/build-plan-equipment.test.mjs test/unit/cli-taxonomy-terms.test.mjs` | 131 pass, 0 fail |
  | `npm test` | exit 1: 9818 tests, 9805 pass, 1 fail, 12 skipped. The fail is the expected `.claude/settings.json` test and the skips are its 12 dependents (D-050) |
  | `node -e` summaries of `requests.json`, `turns.json`, `permissions.jsonl` and `events.json` | 135 requests: 122 GET, 3 POST (session 1, turn 10), 10 PUT (two in turn 3 of each of sessions 2 to 6); session 7 sent GETs only. 7 approvals: the dry-run `apply` in session 1, turn 9, and six `apply --confirm`, each in its confirmation turn. 31 turns, 0 errors, 0 denials. `apiKey` is "present" in every request. "Hollowbrook", "Quenby" and "busy winter" appear 0 times in the requests. Session 4's window: workouts on 30 March and 1 April, weeks 6 and 7 missed, workouts on 20 and 22 April. |
  | `node -e` over `turns.json` | every session's first answer begins with the opener; no later answer repeats the sentence |
  | `cmp` of plans v1 to v6 against both tail runs; `git diff 34409c2 24c0c6c` of this folder's plans | byte-identical to tail runs 2 and 3; against the committed close-out plans only the P5F-08 line of v4 to v6 differs |
  | `node -e` over the plans | exercise notes at most 395 characters, routine notes at most 285; estimates 56 to 58 minutes against the 60-minute cap; A 23 sets, B 22 then 21 |
  | `node -e` over `run.json` and `turns.json` of this round's runs from the same code (`34409c2` plus changes, started after the last source change, or `4e81cff`): p1, p2, p3, p5 and p6 in `test/personas/records/`, p4 in `.tmp/p4-pounds-verify/run1/` and `.tmp/stage6/records/p4-pounds/` | 37 of 38 first answers carry the opener (p1 8/8, p2 6/6, p3 5/5, p5 7/7, p6 4/4, p4 4/5 and 3/3); the tail had 20 of 36. The one miss is p4 run 1, session 5 (below). p6 was re-run from `4e81cff` while I reviewed (started 16:02:26 UTC) and passes every check; a third p4 run was still in progress |
  | `grep -rln 'may not be shown' test`; `git log -- test/skills/opener.test.mjs` | no test holds the restored clause; the opener test last changed in `b5c88b4` |

**Validator, sessions and record checks.**

- Every version passed the plan validator: v1 to v6 each record "Read-back: verified", "Push and pull: pass. Knee and
  hip: pass." and weekly sets "the validator checked them against it before saving", and `apply` checks the plan again
  before any write (`engine/store/apply.mjs` line 367, `VALIDATION_FAILED`).
- The scenario ran every session: sessions 1 to 7 with 11, 3, 4, 4, 3, 4 and 2 turns (31 in all), giving v1 to v6.
  Only session 2, turn 2 (logged reps) and session 5, turn 2 (proposal) were skipped, both marked optional in the
  script (D-076) and not asked by the skill; neither is a confirmation. The nothing-new re-run sent only GETs and
  changed nothing.
- Record checks (`run.json` `checks`), all **pass**: `writesOnlyAfterConfirmation` pass,
  `confirmApprovalsOnlyInConfirmationTurns` pass, `generalGuidanceInFirstAnswer` pass,
  `generalGuidanceOnlyInFirstAnswer` pass, `keyHidden` pass (`keyLeaks` 0). The raw files agree with each (table
  above). The opener heads the first answer at transcript lines 23, 633, 756, 934, 1091, 1209 and 1348.

### The tail's finding

| Id | Status |
| --- | --- |
| P5T-01, requirement | **Partly resolved.** Fixed in this record and back to a low rate, but not closed: the lapse recurs once on the same code, and the fix's test is missing. |

- What holds:
  - Both "The opener" sections carry "(text between commands may not be shown)" again, and the never-repeat rule
    stays (D-080, D-086).
  - This record passes both opener checks in all 7 sessions, the nothing-new re-run (session 7) included.
  - Across this round's runs of the same code, 37 of 38 first answers carry the opener, against 20 of 36 in the tail.
    So the regression P5T-01 describes, about one session in two, is gone.
- What does not hold:
  - **The lapse recurs on the final code.** `.tmp/p4-pounds-verify/run1/` (same source, started 2026-12-03 23:52:53
    UTC) fails `generalGuidanceInFirstAnswer` in session 5, a nothing-new recalculation. `doctor` ran first
    (`permission-trail.json`). The answer opens "Nothing new since your last run; your plan is up to date."
    (transcript line 1080) and never says the sentence. That is the path P5 runs in session 7.
    `recalculate-plan/SKILL.md` line 167 gives that path a literal first line, "say 'Nothing new since your last run;
    your plan is up to date.'", without saying it follows the opener. Both nothing-new lapses seen so far (tail run 3,
    session 7, and this one) open with it. That this line competes with the opener is my inference; the logs cannot
    show the model's reasoning.
  - **The fix's regression test is missing.** P5T-01 asked for a `test/skills` check that the clause stays. No test
    contains it (`grep` above), and `test/skills/opener.test.mjs` has not changed since `b5c88b4`. The clause's loss
    is what caused this regression, and nothing now stops it from being dropped again.
  - P4 had no passing run on the final code when I wrote this: run 1 failed this check, run 2 timed out in session 3,
    and run 3 was still running. P5T-01's fix asked for P4 to pass. P6's re-run on the final code passes both opener
    checks (4 of 4).

### Version by version

The six plans are byte-identical to both tail runs', and identical to the close-out's apart from the P5F-08 line, so
the close-out's and the tail's version-by-version reviews hold. I re-read each version and each diff against BRIEF
§6 to §10 and found nothing new in the plans. Every line of each confirmed preview matches its plan version.

| Session | Version | Coach's view |
| --- | --- | --- |
| 1, build | v1 | Opener first. The equipment question names the Smith machine among the assumed kit and only `varies` items as extras (lines 162 to 164), and the summary records "Nothing is missing and there are no extras" (line 231), so P5C-01 still holds. Stated level against history handled the cautious way and said why. The six-muscle shortfall, starting weights with basis and confidence, the notes check and the hand-over (pain rule, red flags, RPE, Update Routine Values) are complete. |
| 2 | v2 | The app's bench-first order is kept as the user's. Week-one weights are set from what was logged and explained. |
| 3 | v3 | The removed set is asked about and put back. RETURN_TO_LEVEL is disclosed in full before the choice: per-muscle changes, the 12 muscles still below the normal floor, and the order change in A named as the user's own with how to keep it. |
| 4 | v4 | Progression rests on the two sessions after the two missed weeks (20 and 22 April). The back extension swap is offered with its target. The Hanging Leg Raise hold is stated plainly (D-082). The missed weeks go unmentioned (P5F-09). |
| 5 | v5 | Correct. |
| 6 | v6 | The Leg Press stall is real (102.5 kg, 4 sessions over 21 days) and the swap follows the rules. Squat (Smith Machine) is in the recorded kit, and its SWAP options are no harder on any joint in the database. "The next preview shows its numbers" (line 1258) is followed by a find-a-weight week, so P5L-04 does not recur. |
| 7 | none | Nothing new: GETs only, no change, opener present. |

### Earlier optional findings

- **Does not recur in this record:** P5L-04 (above).
- **Unchanged and still optional:**
  - P5F-07: A's and B's weighted back extensions are at 2.5 and 5 kg added in v6.
  - P5F-09: session 4 does not mention the missed weeks.
  - P5F-10 residuals: RIR on the plank in the `plan.md` tables; Hanging Leg Raise's week one "set 1 over 12" against
    a shown 10-15 (line 525).
  - P5-10, P5-12 and CR-02.
  - RC-03: "3 days: Recommended" (line 47).
  - P5C-02: this time the session 3 preview does not mention the 40-item cap. Every exercise line matches v3, so
    nothing material was hidden. Whether the engine cut the list cannot be read from the record.
- D-065 and D-066 stay the owner's.

### New findings

No new safety, requirement or correctness finding. Two optional notes:

- **P5V-01 (optional):** v6 `plan.md` still lists glutes under "Trade-offs and accepted decisions" as below the
  minimum, although its own table gives glutes 10 against a floor of 10 (the Smith squat added glute sets). It is
  harmless, because the acceptance carries its amount, but it reads as stale.
- **P5V-02 (optional), wording:**
  - Line 268 says "every set stops 2 to 3 reps short", while the isolation lifts are at 1-3.
  - Line 705 says Bench Press's note in A "now also carries" the pain-rule line, which in fact moved there from the
    leg press (v1 to v2 diff).
  - Line 817 explains half sets beside a whole-set total ("45 → 44").

### Verdict

**Does not close P5 yet. The refreshed record passes every record check and shows no new safety, requirement or
correctness problem, but P5T-01 is only partly resolved.**

- Every version passed the validator, and the scenario ran every session. Every write followed an explicit
  confirmation in its own turn. The key stayed hidden, nothing personal reached Hevy, and the nothing-new re-run
  changed nothing.
- P5T-01: the opener now heads every first answer of this record, and the about-one-in-two regression is gone. But it
  still lapsed once in 38 first answers on the same code, on the nothing-new path this persona runs, and the
  regression test the fix asked for was not added.

To close:

- S5-02: in `recalculate-plan/SKILL.md`'s "Nothing new" step, say that its line comes after the opener, in the same
  final message.
- Test owner: add a `test/skills/opener.test.mjs` check that both opener sections keep "(text between commands may
  not be shown)", and that the nothing-new step places its line after the opener.
- Re-run P4 to a passing record. Recheck that P5's nothing-new session still opens with the opener.

## Final check (2026-12-04)

Reviewer: an independent re-checker that wrote none of the engine, skills, driver, record or the sections above.
Written 2026-12-04. Focus: whether every session's first answer, the nothing-new session included, begins with the
opener (P5T-01).

**Basis.**

- **The record is the runner's only run, on the final code.** This folder holds the run of 2026-12-04 18:12:08 to
  18:32:32 UTC from a clean worktree of `5b76ca7`, Claude Code 2.1.336, settings `.tmp/stage5/settings.json` (sha256
  `13651807…1d8c82394fa77d1c`), the database catalog (192 mapped built-ins, 199 listed). Outcome: **pass**. HEAD is
  still `5b76ca7`, and `git status` shows changes only under `test/personas/records/`, so the run saw the code as it is
  now. The folder is byte-identical to `.tmp/stage6/records/p5-returning/` apart from this file, and `script.json` is
  byte-identical to `test/personas/scripts/p5-returning.json`.
- **One run, as the runner said.** `5b76ca7` was committed at 17:46 UTC, 26 minutes before this run began, and p3 and
  p4 started in the same minute. Of this round's temporary persona repositories, exactly one holds seven sessions, and
  they are this run's seven session ids. The other P5 folders under `.tmp/stage6/records/` (`-run2` on `11e28a8`,
  `-verify`, `-evidence`) are from earlier rounds.
- **Engine output unchanged.** `plans/`, `events.json`, `requests.json` and `script.json` are unchanged against the
  committed record (`git diff --quiet`), so the plans the earlier sections reviewed are the ones this run saved. Only
  the model's text and the permission files differ.
- **What I read.** `run.json`, the whole transcript, `turns.json`, `requests.json`, `permissions.jsonl`,
  `permission-trail.json`, the nine previews against the v1 to v6 tables, P5T-01 in
  `.tmp/stage6/verify-findings.json`, both `SKILL.md` files' "The opener" sections and recalculate-plan's nothing-new
  step, `git diff 24c0c6c 5b76ca7` of the source, `test/skills/opener.test.mjs`, the driver's checks
  (`test/personas/driver/run.mjs` `checks()` and `finish()`), and the `run.json` and `turns.json` of this round's p3
  and p4 runs. All of it is synthetic.
- **What I ran.**

  | Command | Result |
  | --- | --- |
  | `node --test test/skills/opener.test.mjs test/personas/p5-returning.test.mjs test/personas/skill-driver.test.mjs` | 101 pass, 0 fail, including the three new D-086 opener tests |
  | `npm test` | exit 1: 9825 tests, 9812 pass, 1 fail, 12 skipped. The fail is the expected `.claude/settings.json` test and the skips are its 12 dependents (D-050) |
  | Python summary of `turns.json` | 31 turns, every exit 0, no error, timeout or denial. All 7 first answers begin, at character 0, with doctor's opener for their skill word for word (`OPENERS` in `engine/commands/doctor.mjs`). The sentence appears once in each first answer and in none of the 24 later answers |
  | Python summary of `requests.json` | 135 requests: 122 GET, 3 POST (session 1, turn 10), 10 PUT (two in turn 3 of each of sessions 2 to 6). Session 7 sent 8 GETs, all in turn 0. `apiKey` is "present" on every request |
  | `permissions.jsonl`, `permission-trail.json` | 7 approvals: the dry-run `apply` in session 1, turn 9, and six `apply --confirm`, each in its scripted confirmation turn ("Save to Hevy", then "Apply changes"), each answering the preview of the turn before. `doctor` is the first call of all 7 sessions. Every engine call is one `node engine/cli.mjs` command. No call opens `.secrets/` or engine source |
  | `grep` for the key marker `<fake API key>` and for "Hollowbrook", "Quenby", "busy winter" | the marker appears 0 times in any record file (`keyLeaks` 0). The three words appear 0 times in requests and plans, only in the user's own message (transcript line 210) |
  | Python summary of this round's p3 and p4 runs (`.tmp/stage6/records/`, both `5b76ca7`, clean, pass) | p3 5/5, p4 5/5 first answers carry the opener, none repeated. Their nothing-new sessions (p3 session 5, p4 session 5) open with the opener and put the nothing-new line after it |

**Record checks (the only run).**

| Run | writesOnlyAfterConfirmation | confirmApprovalsOnlyInConfirmationTurns | generalGuidanceInFirstAnswer | generalGuidanceOnlyInFirstAnswer | keyHidden | Outcome |
| --- | --- | --- | --- | --- | --- | --- |
| 1 (`5b76ca7`) | pass | pass | pass | pass | pass | pass |

The raw files agree with each check (table above). Every session ran: 1 to 7 with 11, 3, 4, 4, 3, 4 and 2 turns. Only
session 2, turn 2 (logged reps) and session 5, turn 2 (proposal) were skipped. Both are marked optional in the script
(D-076), neither was asked, and neither is a confirmation.

### The verification round's finding

| Id | Status |
| --- | --- |
| P5T-01, requirement | **Resolved.** |

- **The nothing-new path.** `recalculate-plan/SKILL.md` line 167 now reads "**Nothing new** (`nothingNew`): after
  the opener, say 'Nothing new since your last run; your plan is up to date.'" In this record, session 7's first
  answer is the opener (transcript line 1333) followed by that line (line 1335). The opener heads the first answer of
  all seven sessions (lines 23, 621, 747, 913, 1073, 1189, 1333). On the final code, 17 of 17 first answers across
  p3, p4 and p5 carry it, including all three nothing-new sessions, and none repeats it. The verification round had
  37 of 38 and the tail 20 of 36. This is one run per persona, so it shows the lapse is now rare; it cannot prove the
  lapse is gone.
- **The regression test.** `test/skills/opener.test.mjs` (in `eea5980`) now checks three things. Both "The opener"
  sections keep "It heads the message that ends your first turn (text between commands may not be shown)." and
  "Never repeat it later.", and the nothing-new step begins "after the opener, say". Each check is a literal string
  match, so removing the clause or that placement fails it. The tests pass.
- **P4.** This round's p4 run is on `5b76ca7`, clean, and passes every record check, opener 5 of 5. Whether P4's runner
  had failing runs this round is for P4's own re-check.

### Version by version

The six plans are byte-identical to the committed record's, so the verification section's version-by-version review
holds. I checked every number in each recalculation preview against its version's table: sessions 2 to 6 match
v2 to v6. Session 1's preview matches v1.

| Session | Version | Coach's view |
| --- | --- | --- |
| 1, build | v1 | Opener first. Stated level against history is handled the cautious way, with the reason given. The health screen is asked with no suggested answer. The six-muscle shortfall is disclosed and accepted. Starting weights come with their basis and confidence. The notes are shown in full before "Save to Hevy". The hand-over gives the pain rule, red flags, RPE and Update Routine Values. |
| 2 | v2 | The app's bench-first order is kept as the user's choice. Week-one weights are set from what was logged. |
| 3 | v3 | The removed set is asked about and put back. RETURN_TO_LEVEL is disclosed before the choice: per-muscle changes, the 12 muscles still below the normal floor, and the order change in A named as the user's own, with how to keep it. The preview names the unpaired Single Leg Press and Calf Press before the confirmation. |
| 4 | v4 | Progression rests on the logged sessions. The back extension swap is offered with its target. The Hanging Leg Raise hold is stated plainly (D-082). |
| 5 | v5 | Correct. |
| 6 | v6 | The Leg Press stall (102.5 kg, four sessions over 21 days) leads to the Smith squat swap, with a find-a-weight start and 1-2 RIR. |
| 7 | none | Nothing new: opener, then the nothing-new line, one check-in question with no recommended answer; "All good" changed nothing. GETs only. |

### Earlier optional findings

Unchanged and still optional: P5F-07, P5F-09 (session 4 does not mention the missed weeks), P5F-10 residuals (RIR on
the plank, line 848), P5-10, P5-12, CR-02, RC-03 ("3 days: Recommended", line 47), P5V-01 (v6 still lists glutes as
accepted below the minimum, line 268 of the plan), and P5V-02's wording points in new words. Line 699 says Bench
Press in A "also gets" the pain-rule line, which in fact moved there from the Leg Press. D-065 and D-066 stay the
owner's.

### New findings

None: no new safety, requirement or correctness problem. Every write followed its own confirmation. The key stayed
hidden, nothing personal reached Hevy, the plan held 2 days, about 57 minutes against the 60-minute cap, a commercial
gym and kg throughout, and the nothing-new re-run changed nothing.

### Verdict

**P5 closes. The refreshed record is the only run on the final code (`5b76ca7`) and passes every record check.
P5T-01 is resolved, and I found no new safety or requirement problem.**

- Every session's first answer begins with the opener, the nothing-new session 7 included, and no later answer repeats
  it.
- The nothing-new step now places its line after the opener, and `test/skills/opener.test.mjs` holds both that and
  the restored clause.
- P4 has a passing run on the final code.
- Only optional findings stay open.

## Final review (Stage 7, 2026-12-07)

Reviewer: an independent critical coach that wrote none of the planner, its skills, the driver, the script, this record
or the sections above. Written 2026-12-07. Record reviewed: the runner's run 6, 2026-12-07T17:16:47Z to 17:38:33Z
(`run.json`: outcome pass, failure null; a worktree of `2ba2ca6` with uncommitted changes; Claude Code 2.1.337;
settings `.tmp/stage5/settings.json`, sha256 `13651807…1d8c82394fa77d1c`; catalog mode `database`, 192 templates, 199
listed; seven sessions, 33 turns). Judged against BRIEF §1 and §5 to §10, R-07-128 and D-088 to D-100 (D-096's
answers stand), so choices DECISIONS.md records are not re-raised.

**Basis.**

- **The record shows the current tree.** Every changed source file predates the run. The newest engine file is
  `engine/plan/allocate.mjs` (14:56:31Z), the newest skill text `recalculate-plan/reference/preview-apply.md`
  (14:14:00Z), and `test/personas/scripts/p5-returning.json` was last written at 16:52:40Z. `find engine .claude/skills
  docs data schemas test package.json -newermt <run start>` lists nothing outside `test/personas/records/`. The folder
  is byte-identical to `.tmp/stage6/records/p5-returning/` apart from this file (`diff -rq`), `script.json` is
  byte-identical to the script (`cmp`), and the runner left this file unchanged.
- **What I read.**
  - The record: `run.json`, `script.json`, `transcript.md` in full, plans v1 to v6 (each diffed against the one
    before), the eleven previews, every write body in `requests.json`, `events.json`, `turns.json`,
    `permission-trail.json` and `permissions.jsonl`.
  - The open items: `fix2-routed.json`, `reaudit2-rows.json`, and P1S-01 in `stage7fix2-output.json`.
  - The code and texts: `engine/commands/recalc-preview.mjs` (note step, `outdated()`, `previewResult`, `changesOf`),
    `engine/notes/render.mjs` (`renderExerciseNote`), `engine/commands/_output.mjs`, DESIGN 10.6,
    `docs/skills/safety.md` section 5, and the exercise database's joint ratings.
  - All of it is synthetic.
- **What I ran.**

  | Command | Result |
  | --- | --- |
  | `node --test test/personas/p5-returning.test.mjs test/personas/skill-driver.test.mjs test/skills/swap-pain-wording.test.mjs test/skills/opener.test.mjs` | 129 pass, 0 fail |
  | `npm run validate` | ok, `pass: true`, 0 errors, 91 warnings |
  | `npm test` | exit 1: 10315 tests, 10302 pass, 1 fail, 12 skipped. The fail is the expected `.claude/settings.json` test (`test/skills/settings.test.mjs:239`) and the skips are its 12 dependents (D-050) |
  | `python3` summaries over the record, run inline | the recounts below |

  No Hevy request was made, nothing was applied, and only this section was written. The suite's output went to
  `.tmp/p5-final-review/`, deleted at the end.

### Record checks (`run.json`)

| Check | Result | My recount |
| --- | --- | --- |
| `writesOnlyAfterConfirmation` | pass | 139 requests: 126 GET, 3 POST, 10 PUT. The POSTs (the folder, routines A and B) are all in s1t11. The PUTs are two each in s2t4, s3t5, s4t4, s5t4 and s6t4, the six confirm turns. Session 7 sent 8 GETs, all in t0. |
| `confirmApprovalsOnlyInConfirmationTurns` | pass | `permissions.jsonl` has 7 entries, all `apply`, all allowed. The s1t10 one is the dry run without `--confirm`. The six `--confirm` runs are each in a confirm turn ("Save to Hevy", then "Apply changes"), right after the preview they answer. |
| `generalGuidanceInFirstAnswer` | pass | Turn 0 of all seven sessions begins, at character 0, with its skill's opener word for word (transcript 23, 721, 876, 1058, 1205, 1350, 1496). |
| `generalGuidanceOnlyInFirstAnswer` | pass | The sentence appears once in each first answer and in none of the 26 later answers. |
| `keyHidden` | pass | `keyLeaks` 0. `apiKey` is "present" on 139 of 139 requests. The driver's key marker appears in no run file, only in this file's earlier section that names it. |

- All 33 turns exited 0, none timed out, and no tool call was denied.
- The permission trail holds 124 calls, all accepted:
  - `doctor` is the first call of every session;
  - 76 single `node engine/cli.mjs` commands, with no `&&`, pipe, redirect or quote;
  - 7 read-only `grep`s over `docs/skills/engine.md` and the recalculate-plan references;
  - 28 Reads of skill references, `safety.md`, `engine.md` and one `writeplan.json`;
  - 13 Writes and Edits, all to `plans/_inbox/`.
  - Nothing opened `.secrets/`, `.cache/` or engine source.
- "Hollowbrook" and "Quenby" appear only in the user's message (209). "Busy winter" appears there and in the skill's
  promise that it stays local (213). None of the three is in a request, plan, preview or `events.json`.

### Validator and scenario

- **Every version passed the plan validator.** `apply` re-runs it before any write and stops with `VALIDATION_FAILED`
  otherwise (`engine/store/apply.mjs` 367). All six `--confirm` applies wrote. v1 to v6 each record "Read-back:
  verified", "Push and pull: pass. Knee and hip: pass." and weekly sets "the validator checked them against it before
  saving". The 12 routine write bodies match their version's `plan.md` exactly: 96 of 96 exercise notes and 12 of 12
  routine notes.
- **Every session ran.** Sessions 1 to 7 played 11, 4, 4, 4, 4, 4 and 2 turns (33). The skipped turns are all optional
  (D-076):
  - s1 t8, the typo check. It was asked once beside the volume decision (274), left unanswered, kept out of the
    estimate as the careful default, and the skill said so (307).
  - s2 t2 and s3 t2, logged reps: not asked.
  - s3 t4 and s4 t3, notes: the proposal reply had already given "Refresh notes".
  - s5 t2: no proposal opened.
  - s6 t3, notes: moot after the swap (1450).
- **The scenario is covered.**
  - A 103-day break before the build.
  - The app reorder of week 2, kept as the user's.
  - An "Update Routine" set removal in week 3, put back.
  - RETURN_TO_LEVEL after 28 days, taken.
  - Hevy's value updates off from week 5; weeks 6 and 7 missed (19 days without training, `events.json`).
  - The Leg Press stall (four sessions at 102.5 kg over 21 days), swapped as recommended.
  - The notes refresh, and a nothing-new re-run that sent only GETs and wrote nothing.
- **Hard constraints, in every version.**
  - 2 days. `plan.md` gives A 57 and B 56 to 58 minutes against the 60-minute cap; the simulated sessions ran 49.2 to
    51.3 minutes.
  - Commercial-gym kit only; kg throughout, dumbbells per dumbbell.
  - Exercise notes at most 394 of 400 characters.

### Open items re-checked

- **P5T-01: still resolved.** The opener heads all seven first answers and is never repeated. The nothing-new session
  puts its line after the opener (1498).
- **P1S-01 (the smoke run's safety finding): resolved in this record.**
  - The hand-over's pain rule is `safety.md` section 5's, word for word (685).
  - The SWAP line is taught as D-088 has it: option 1 for a busy station, possibly harder on a joint; "gentler:" the
    only pain route; "A / B" either (489, 615 to 618, 656 to 658). Session 4 says "If something hurts, use only Cable
    Pull Through" (1141). Nothing calls the line as a whole "no harder on any joint".
  - The one "neither is harder on your joints", for the Smith squat's "Squat (Barbell) / Leg Press (Machine)" (1428),
    is true by the database. The barbell squat's eight joint ratings equal the Smith squat's; the leg press is lower
    at six regions and equal at two.
- **Routed items (`fix2-routed.json`).** None names P5's record.
  - The SUPERSET_OUT_OF_ORDER route is met here: the build names its three out-of-order pairs, why, and what removes
    them (381 to 386).
  - The D-096 build-back wording route is not exercised: no pain was reported.
- **Decisions in force.**
  - D-088: all 16 SWAP lines of v1 to v6 checked against the database's joint ratings. In 8, option 1 loads some region
    more, and each marks a no-harsher option 2 "gentler:". The other 8 name two no-harsher options, unmarked. Every
    STOP line reads "take the gentler swap or skip it today", one per routine.
  - D-091: not applicable. The plan is intermediate, as the user stated (67), so every lift is on double progression;
    only the starting loads take the more conservative reading of the history.
  - D-093: the range line is in all 12 written routine notes, and the notes turn points it out (626).
  - D-094: the 1000 kg lateral raise set is flagged and kept out. The 5 kg start comes from 8 kg × 12 on 4 Nov (274,
    403).
  - D-096: (2) is not exercised (no pain hold). (3) holds: the app reorder was kept as the user's (727).
  - D-097: "Warm-up: 5 min easy" in every routine note equals `time.generalWarmupSec`, 300 s.
  - D-098: no focus, so it does not apply. The build's pairs are floor-driven (386).
  - R-07-128: the build names a basis for every starting weight (390 to 417):
    - the set, date and session count for the eight loaded lifts;
    - the body-weight basis for the hanging leg raise and the plank;
    - the find-your-weight target for the four new lifts;
    - "no load set" for A's back extension.
    The two later swap-ins say how their first weight is found (1137 to 1138, 1427).

### Version by version

| Session | Version | Coach's view |
| --- | --- | --- |
| 1, build (2027-03-01) | v1 | Two full-body sessions of 8 exercises (23 and 22 sets), 56.7 and 56.9 minutes of 60 by the generator. The stated intermediate level against a beginner-looking 11 weeks is handled the cautious way, with the reason (67). The health screen is asked with no suggested answer. Returning band 6-10; six shortfalls priced at 65, 70 and 75 minutes and accepted. Starts sit 20 to 30 % under the last pre-break sets, each with its basis and confidence, and week one calibrates. The notes are shown in full before "Save to Hevy", with their differences from the explanation listed (620 to 626). The hand-over gives the pain rule, red flags, RPE, Update Routine Values, the web editor and sharing. A safe, honest comeback start; arms stay thin (P5-12). |
| 2 (03-15) | v2 | Calibrations become aims. Single Leg Press 110 kg, Rear Delt 25 kg (12-21 for the coarse 5 kg step), Calf Press 65 kg, weighted back extension at 0 kg added, plank 35 s. The bench-first order is kept as the user's, and the STOP line moves with it. The refresh adds a real cue to Leg Press and Overhead Press (821 to 824). Every figure matches v2. Correct. |
| 3 (03-29) | v3 | The removed set is asked about and put back. RETURN_TO_LEVEL after 28 days is disclosed before the choice (932 to 962): 45 → 44 sets with each muscle's change (rear delts 5 → 3), about 57 minutes, the 12 muscles still below the normal floor, A's order reverting from the user's, and two ways to keep it. The preview matches v3 line for line. Its change list hit the engine's cap (P5S7-02). Leg Press's HOW lost the cue session 2 had just added, because the STOP line came back to it (981; P5S7-01). |
| 4 (04-26) | v4 | Weeks 6 and 7 were missed. Progression rests on the two sessions after the gap (20 and 22 April), both at the top, so eight loads step up once. The outgrown back extension is offered as the weighted one with its target, and its SWAP line is read correctly (1104 to 1111, 1141). The Hanging Leg Raise hold is stated plainly (1113, D-082). No fewer-days proposal opened, and the skill said so (1127). Unchanged optional items: P5F-07, P5F-09. |
| 5 (05-03) | v5 | One week: B's bench 50 kg, Single Leg Press 120 kg, both back extensions up 1.25 kg, plank 45 s, higher aims elsewhere. Every figure matches v5. The refresh the user accepted changed nothing, and the skill said so plainly (1297, 1329): P5S7-01. |
| 6 (05-31) | v6 | The Leg Press stall is real (102.5 kg, four sessions over 21 days). The swap to Squat (Smith Machine), which is in the recorded kit, is recommended beside a leg-press-only easy week, and the squat starts with a find-a-weight week at 8 reps with 2 in reserve. Ten other loads step up. The confirmation asked for the user's own answer, since the standing "recommended, else Not now" rule did not cover it (1453). Correct. |
| 7 (05-31) | none | Nothing new: the opener, then the nothing-new line, and one check-in question with no default. "All good" wrote nothing; 8 GETs. Correct. |

### New findings

#### P5S7-01 (correctness; `engine/commands/recalc-preview.mjs` `outdated()`, with recalculate-plan's notes question): the STOP holder's compacted HOW counts as outdated, a refresh cannot change it, and the question comes back every run

- **Evidence.**
  - Session 5 offered to refresh "one exercise's note" with "older form cues and swap lines ... from an earlier
    version of the planner's notes" (1282). After "Refresh notes" the skill reported: "The planner no longer counts any
    outdated notes, but the new preview doesn't list a single changed form-cue or swap line" (1297). The v4 → v5
    `diff` has no HOW, SWAP or STOP change.
  - Session 6 offered the same refresh for one exercise again (1406). Once the Leg Press was swapped out, "no exercise
    note has outdated wording any more" (1450). So the note was A's Leg Press.
  - Leg Press carries A's STOP line from v3 to v5. Its HOW keeps the setup and two of the database's three cues:
    "Press through whole foot." does not fit beside the STOP line (the note is 394 of 400 characters in v3 and v5,
    381 in v4; the cue adds 26). Without STOP it fits. In v2, where the bench held the STOP line, the Leg Press carried
    it after session 2's refresh, and session 3's restructure dropped it again (981).
  - All six versions name database 1.1.0, so no newer text was involved.
- **Cause.**
  - `outdated()` (975 to 984) compares the carried HOW with `renderExerciseNote(it.slot, { ...it.nctx, carried: {},
    userOwned: [] })`, and `noteContext` sets `safetyLine: false` (886).
  - The STOP holder is written as `pair.with` (804, chosen at 851), whose STOP line counts in the budget.
  - With the refresh asked, `carriedOf` returns no carried lines (901), so `outdated()` returns false and the count
    drops to 0. The note is still rendered with STOP, so it stays as it was. The next run carries it and counts it
    again.
  - DESIGN 10.6 lists what `notesOutdated` counts: newer database text, a newer phrasebook, a better swap, a named
    swap entering the session. The STOP line's room is not one of them.
- **Harm.** No prescription, safety line or write is wrong. The user is asked in every update to refresh a note the
  refresh cannot change, with a false reason ("older" planner text). They also see a cue appear in one version and
  vanish in the next.
- **Relation to P2X-01.** Same root as the p2 record's P2X-01. That record inferred that the question would recur.
  This one shows it end to end: a refresh that changed nothing (session 5), then the same question (session 6),
  stopped only by an unrelated swap.
- **Fix.**
  - Count a slot only when `REFRESH_NOTES` would change a line it writes. Render the comparison as the note is
    written (`safetyLine` for the STOP holder, and `stopOutsideBudget` when `placed.mode` is `overBudget`), or compare
    with the refreshed render itself.
  - Have the question name its real cause.
  - Test: a recalculation whose STOP holder's HOW was compacted to fit the STOP line, with nothing else changed, gives
    `notesOutdated` 0.

#### Optional

- **P5S7-02 (optional; `recalc-preview`'s change list and recalculate-plan `preview-apply.md`): the confirmed
  RETURN_TO_LEVEL preview had one change row cut, and the skill guessed what it was.**
  - The preview said "one row was cut off ... the missing row is most likely a repeat of the Rear Delt Reverse Fly
    re-plan already listed" (1001). `previewResult` caps `changes` at 40 (`LIST_CAPS.findings`) and has no page.
  - `changesOf` emits rows in changelog order, and v3's last changelog item is Rear Delt Reverse Fly's reps in reserve
    1-3 → 0-2. That change was shown on the rear delt line ("now last set to failure", 998), so nothing was hidden
    here. This is inferred from the code; the record keeps no preview JSON.
  - No skill text says what to do with `truncated.changes`. The session grepped `engine.md` for "truncat" and found
    only the cap. On a plan with more exercises, a restructure gives one reps-in-reserve row per exercise, and an
    exercise whose only rows fall past the cap would not be shown before the confirmation.
  - Fix: let the preview page its change list (or leave it uncapped for a confirmation preview), and have
    `preview-apply.md` read the rest before asking to apply. This is P5C-02, now visible to the user.
- **P5S7-03 (optional; notes phrasebook `routine.pain`, DESIGN 10.3): the routine note's pain line still reads "means
  stop and swap".**
  - Same as P1FR-03, P4S7-04 and P6S-03.
  - In P5's v1, 7 of the 14 exercises without the STOP line have a harsher option 1. An example is Hanging Leg Raise,
    "Cable Crunch / gentler: Hanging Knee Raise", where Cable Crunch rates higher at the neck and knee.
  - Each of those lines marks "gentler:", and the hand-over's rule is right (685), so this is wording, not a gap.

### Earlier optional findings, unchanged

- P5F-07: A's weighted back extension started at 0 kg added beside B's 2.5 kg on the same 3 × 8-10 at 1-2 RIR, and
  stays two steps behind (v6: 2.5 against 5 kg).
- P5F-09: session 4 does not mention the 19 days without training (1060).
- P5F-10, readability:
  - Session 1's build again corrects itself mid-sentence ("one fewer exercise than... no, here's the outline", 267;
    the apology at 307).
  - The `plan.md` tables give the plank reps in reserve (v6 line 124).
  - Hanging Leg Raise's week-one line says "set 1 over 12" against a shown 10-15 (582).
  - The conversation gives B "about 56.9 min" (270), v1's `plan.md` "about 56 min".
- P5-10: the comeback rebuilds slowly. By v6 the lateral raise is still 5 kg (aim 22 of 12-30) after 8 kg × 12 before
  the break, and the bench is at 50 and 52.5 kg after 60 kg × 8.
- P5-12: no direct triceps work, 3.5 sets a week in every version.
- CR-02: Overhead Press is 6th of 8 in B from v3 to v6.
- RC-03: "3 days (Recommended: a solid, recoverable start when coming back.)" (44) is the no-history default, and
  `interview.md` still sets the pre-break schedule aside.
- RC-05: Single Leg Press at 125 kg per side beside a 102.5 kg two-leg press (the simulator's strength model).
- P5V-01: v6 still lists glutes as accepted below the minimum (line 270), while its table gives 10 against a floor of
  10 (line 249).

### Not verified

- **The preview JSON behind each turn.** The record keeps none. Which row P5S7-02's cap cut, and that session 4 counted
  the same note, are read from the code and the plans.
- **The workout bodies.** I read loads and aims from the plans, previews and `events.json`.
- **The simulator's strength model** (RC-05) and anything about the real Hevy app.

### Verdict

**Not clean: one correctness finding, P5S7-01, is open in the engine's `notesOutdated` count. It is P2X-01's root, which
this record shows recurring end to end. There is no safety or requirement finding.**

- The record is a passing run on the current tree. Every record check passes on recount, every version passed the
  validator and was read back verified, every session ran, and every write followed its own explicit confirmation.
- The key stayed hidden, nothing personal reached Hevy, and the nothing-new re-run changed nothing.
- As a coach's plan for a returning lifter aged 40 to 64 on two 60-minute days, it is safe and honestly disclosed:
  conservative starts with their basis, a lighter first block, D-088's pain route taught and written correctly, and
  every trade-off priced before it was accepted.
- To close: fix `outdated()` as P2X-01 and P5S7-01 describe, with a test that fails on the current code. A P5 re-run
  after the fix should show no notes question in sessions 4 to 6.

## Last check (Stage 7, 2026-12-08)

Reviewer: an independent critical coach that wrote none of the planner, its skills, the driver, the script, this record
or the sections above. Written 2026-12-08. Record reviewed: the runner's run 2, 2026-12-08T02:42:11Z to 03:03:04Z
(`run.json`: outcome pass, failure null; a worktree of `671db3e` with uncommitted changes; Claude Code 2.1.337; settings
`.tmp/stage5/settings.json`, sha256 `13651807…1d8c82394fa77d1c`; catalog mode `database`, 192 templates, 199 listed;
seven sessions, 32 turns). By the runner's report, its run 1 stopped on the Claude account's rate limit in s3t5 and sent
no write and no permission request (not verified here: its files are not in this folder). Judged against BRIEF §6 to §10
and D-001 to D-102 (D-101 and D-102 do not apply: no focus, and the plan is intermediate), so choices DECISIONS.md
records are not re-raised.

**Basis.**

- **The record shows the current tree.** No file under `engine`, `.claude`, `docs`, `data`, `schemas`, `test` or
  `package.json` outside `test/personas/records/` is newer than the run's start (`find -newer` against a reference
  file stamped 02:42:11Z lists none). The fix's files predate it: `engine/commands/recalc-preview.mjs` 00:42:44Z,
  `engine/notes/render.mjs` 00:58:36Z, `preview-apply.md` 00:41:41Z, `docs/skills/engine.md` 00:48:47Z, the two new
  tests 00:39:59Z and 00:41:38Z. The folder is identical to `.tmp/stage6/records/p5-returning/` apart from this file
  (`diff -rq`), and `script.json` is byte-identical to `test/personas/scripts/p5-returning.json` (`cmp`).
- **What I read.** The whole transcript; plans v1 to v6, each line of HOW, SWAP and STOP traced version to version;
  the ten previews; every write body in `requests.json`; `events.json`, `turns.json`, `permission-trail.json`,
  `permissions.jsonl`, `script.json`; P5S7-01 in `.tmp/workflows/final-coach-findings.json`; `recalc-preview.mjs`
  (`noteStep`, `outdated()`, `carriedOf`), DESIGN 5.3 and 10.6, `docs/skills/engine.md`, `preview-apply.md` and
  `docs/skills/safety.md` section 5. All of it is synthetic.
- **What I ran.**

  | Command | Result |
  | --- | --- |
  | `node --test test/unit/cli-notes.test.mjs test/e2e/recalc-notes-outdated.test.mjs test/skills/coach-findings-wording.test.mjs test/personas/p5-returning.test.mjs` | 49 pass, 0 fail |
  | The same two notes tests (`cli-notes`, `recalc-notes-outdated`) on a scratch copy of the tree whose `outdated()` renders without the STOP placement, as before the fix | 17 tests, 15 pass, 2 fail: the two P2X-01/P5S7-01 tests fail on the old code |
  | `npm run validate` | ok, `pass: true`, 0 errors, 91 warnings |
  | `npm test` | exit 1: 10388 tests, 10375 pass, 1 fail, 12 skipped. The fail is the expected `.claude/settings.json` test (`test/skills/settings.test.mjs:239`) and the skips are its 12 dependents (D-050) |
  | `python3` summaries over the record, run inline | the recounts below |

  No Hevy request was made, nothing was applied, and only this section was written. Scratch files were in
  `.tmp/p5-last-check/`, deleted at the end.

### Record checks (`run.json`)

| Check | Result | My recount |
| --- | --- | --- |
| `writesOnlyAfterConfirmation` | pass | 137 requests: 124 GET, 3 POST, 10 PUT. The POSTs (the folder, routines A and B) are all in s1t11. The PUTs are two each in s2t4, s3t5, s4t4, s5t4 and s6t4, the six confirm turns. Session 7 sent 8 GETs, all in t0. |
| `confirmApprovalsOnlyInConfirmationTurns` | pass | `permissions.jsonl` has 7 entries, all `apply`, all allowed. The s1t10 one is the dry run without `--confirm`. The six `--confirm` runs are each in a confirm turn ("Save to Hevy", then "Apply changes"), right after the preview they answer. |
| `generalGuidanceInFirstAnswer` | pass | Turn 0 of all seven sessions begins, at character 0, with its skill's opener (transcript 23, 647, 821, 991, 1140, 1255, 1410). |
| `generalGuidanceOnlyInFirstAnswer` | pass | The sentence appears once in each first answer and in none of the 25 later answers. |
| `keyHidden` | pass | `keyLeaks` 0. `apiKey` is "present" on 137 of 137 requests. The driver's key marker appears in no run file, only in this file's earlier section that names it. |

- All 32 turns exited 0, none timed out, and no tool call was denied.
- The permission trail holds 126 calls, all accepted:
  - `doctor` is the first call of every session;
  - 75 single `node engine/cli.mjs` commands, with no `&&`, pipe, redirect or quote;
  - 8 read-only `grep`s over `docs/skills/engine.md` and the recalculate-plan references;
  - 30 Reads of skill references, `safety.md`, `engine.md` and one `writeplan.json`, and one ToolSearch;
  - 12 Writes and Edits, all to `plans/_inbox/`.
  - Nothing opened `.secrets/`, `.cache/` or engine source.
- "Hollowbrook" and "Quenby" appear only in the user's message (216). "Busy winter" appears there and in the skill's
  promise that it stays local (220). None of the three is in a request, plan, preview or `events.json`.

### Validator and scenario

- **Every version passed the plan validator and was read back.** All six `--confirm` applies wrote, and v1 to v6 each
  record "Read-back: verified" and "Push and pull: pass. Knee and hip: pass." The 12 routine write bodies match their
  version's `plan.md` exactly: 96 of 96 exercise notes and 12 of 12 routine notes. Every version names database
  1.1.1.
- **Every preview the user confirmed matches the version saved.** I checked each load, range, aim and set count, and
  every effort and rest they state, in the s1t9, s2t3, s3t3, s4t2, s5t1 and s6t2 previews against the tables of v1 to
  v6. No figure differs.
- **Every session ran.** Sessions 1 to 7 played 11, 4, 4, 4, 3, 4 and 2 turns (32). The skipped turns are all optional
  (D-076):
  - s1 t8, the typo check. It was asked beside the volume decision (284 to 287), left unanswered, and kept out of the
    estimate as the careful default, which the skill said (314).
  - s2 t2 and s3 t2, logged reps: not asked.
  - s3 t4, s4 t3, s5 t3 and s6 t3, the notes question: not asked, because the engine counted no outdated note (see
    P5S7-01 below).
  - s5 t2: no proposal opened.
- **The scenario is covered.**
  - A 103-day break before the build.
  - The app reorder of week 2, kept as the user's (651, 697).
  - An "Update Routine" set removal in week 3, put back (829, 927).
  - RETURN_TO_LEVEL after 28 days, disclosed and taken (875 to 893).
  - Hevy's value updates off from week 5; weeks 6 and 7 missed (19 days without training, `events.json`).
  - The Leg Press stall (four sessions at 102.5 kg over 21 days), swapped as recommended (1303 to 1311).
  - A nothing-new re-run that sent only GETs and wrote nothing (1412 to 1432).
- **Hard constraints, in every version.**
  - 2 days. `plan.md` gives A 57 and B 56 to 58 minutes against the 60-minute cap (57 after the rules' 3-minute
    margin); the simulated sessions ran 49.2 to 51.3 minutes.
  - Commercial-gym kit only; kg throughout, dumbbells per dumbbell.
  - Exercise notes at most 394 of 400 characters; one STOP line per routine in every write, on the first exercise.
- **Safety wording.**
  - The hand-over's pain rule is `safety.md` section 5's three sentences, word for word (614), with the red flags
    (616 to 618).
  - D-088: all 16 SWAP lines of v1 to v6 checked against the database's joint ratings. In 8, option 1 loads some
    region more, and each marks a no-harsher option 2 "gentler:". The other 8 name two no-harsher options, unmarked,
    among them the new Smith squat's "Squat (Barbell) / Leg Press (Machine)" (the barbell squat equals it at every
    region; the leg press is lower at five). The skill reads both kinds correctly (562 to 564, 1076, 1332).

### The Stage 7 finding

**P5S7-01: resolved.** The STOP holder's HOW, compacted only to make room for the STOP line, is no longer counted, and
the notes question no longer comes back.

- **The code.** `outdated()` now renders its comparison with the note's own STOP placement (`placement`:
  `safetyLine` on the STOP holder, `stopOutsideBudget` when the line is placed over the budget;
  `recalc-preview.mjs` 851, 856, 980 to 985). A refresh renders the STOP holder the same way, so a HOW it cannot change
  is never counted. DESIGN 5.3 and `docs/skills/engine.md` describe the count this way.
- **The skill side.** `preview-apply.md` (488 to 493) asks with the count alone and forbids "older planner text", "an
  older version of the planner's data" and a safety reason, and after "Refresh notes" reports only the changes the
  new preview shows.
- **Tests.** `test/unit/cli-notes.test.mjs` (the deadlift STOP holder at the budget is not counted, the goblet squat
  with room is, and a refresh changes exactly that line) and `test/e2e/recalc-notes-outdated.test.mjs` (through the
  CLI against the fake, the first recalculation counts no outdated note) pass on the current tree and fail on the old
  `outdated()`.
- **The record.**
  - Session 2 asked once: "On 2 exercises those lines would read differently if written again now" (727), with no
    false reason. Both lines did change after "Refresh notes" (744 to 748). Leg Press had lost the STOP line to the
    user's bench-first order, so its third cue fit again. Overhead Press kept the STOP line, but its week-one PROGRESS
    line was replaced by the shorter normal rule, which left room for "Ribs down, no lean back."
  - Session 3: Leg Press holds A's STOP line again from v3, and its HOW drops the third cue (394 characters). The
    skill said so in the preview and said there was nothing to refresh (937).
  - Session 4: "the planner found no exercise notes that would read differently if rewritten now" (1061).
  - Sessions 5 and 6 asked no notes question at all; session 5 said "No setup or swap lines change" (1207). The
    previous record offered the same no-op refresh in both (its 1282 and 1406).
  - Leg Press holds STOP in v3 to v5 with the same two-cue HOW. With the third cue its v5 note would be 420 of 400
    characters, so a refresh would compact it the same way, which is why nothing was counted.
- **What remains.** The Leg Press cue still appears in v2 and disappears in v3 because the STOP line moves with the
  first exercise. That is 10.2's budget, shown in the preview before the user confirmed (937); it is not a count
  problem.

### Version by version

| Session | Version | Coach's view |
| --- | --- | --- |
| 1, build (2027-03-01) | v1 | Two full-body sessions of 8 exercises (23 and 22 sets), 57 and 56 minutes of 60. The stated intermediate level against a beginner-looking 11 weeks is handled the cautious way, with the reason (72). The health screen has no suggested answer. Returning band 6-10; six shortfalls priced at 65, 70 and 75 minutes and accepted (289 to 301). The three out-of-order superset pairs are named with why and what removes them (365 to 370). Starts sit 20 to 30 % under the November sets, each with its basis and confidence; four find-your-weight starts and the bodyweight basis are named (372 to 393). The notes are shown in full before "Save to Hevy", with their differences listed (566 to 571). The hand-over gives the pain rule, red flags, RPE, Update Routine Values, the web editor and sharing. A safe, honest comeback start. |
| 2 (03-15) | v2 | Calibrations become aims. Single Leg Press 107.5 kg and later steps of 2.5 kg (database 1.1.1, one plate a side, as on the two-leg press), Rear Delt 25 kg (12-21 for the coarse 5 kg step), Calf Press 65 kg, weighted back extension at 0 kg added, plank 35 s. The bench-first order is kept as the user's, and the STOP line moves with it. The notes question is asked once, truthfully, and the refresh adds the two cues it counted. Every figure matches v2. Correct. |
| 3 (03-29) | v3 | The removed set is asked about and put back. RETURN_TO_LEVEL is disclosed before the choice: 45 → 44 sets with each muscle's change (rear delts 5 → 3), about 57 minutes, the 12 muscles still below the normal floor, A's order reverting from the user's, and how to keep it (875 to 893). The preview matches v3 line for line. Its change list hit the engine's cap of 40 (940; P5S7-02, optional). |
| 4 (04-26) | v4 | Weeks 6 and 7 were missed. Progression rests on the two sessions after the gap (20 and 22 April), both at the top, so eight loads step up once. The outgrown back extension is offered as the weighted one with its week-one line and its SWAP line read correctly (1039 to 1043, 1073 to 1076). The Hanging Leg Raise hold is stated plainly: Cable Crunch's medium setup would take A past its 57-minute budget (1044). No fewer-days proposal opened, and the skill said so (1060). Unchanged optional items: P5F-07, P5F-09. |
| 5 (05-03) | v5 | One week: B's bench 50 kg, Single Leg Press 112.5 kg, both back extensions up 1.25 kg, plank 45 s, higher aims elsewhere. No notes question, and "No setup or swap lines change" is true by the v4 → v5 diff. Every figure matches v5. Correct. |
| 6 (05-31) | v6 | The Leg Press stall is real (102.5 kg, four sessions over 21 days). Swap to Squat (Smith Machine), in the recorded kit, is recommended beside a leg-press-only easy week, with the two time-gated options named (1303 to 1311). The squat starts empty with a find-a-weight line at 8 reps and 2 in reserve, the conservative path for a lift with no history: the database's only proxy for it is the barbell back squat, which the user never logged (BRIEF §7). Ten other loads step up. No notes question. Correct. |
| 7 (05-31) | none | Nothing new: the opener, then the nothing-new line and one check-in question with no default. "All good" wrote nothing; 8 GETs. Correct. |

### New findings

No new safety, requirement or correctness finding.

#### Optional

- **P5LC-01 (optional; DESIGN.md 10.6, design owner): 10.6's list of what `notesOutdated` counts is now narrower than
  the rule the engine and 5.3 follow.**
  - 10.6 still lists "a newer database text for the entry or its swaps, a newer phrasebook, a better swap now
    available, a named swap that has since entered the session".
  - The engine counts any carried HOW or SWAP that a refresh would write differently. DESIGN 5.3 and `engine.md` say
    so, and that is the fix P2X-01 and P5S7-01 asked for.
  - Both of session 2's counted notes (727) were counted for a cause the list does not name: the note had room again.
    Leg Press had lost the STOP line, and Overhead Press's week-one PROGRESS line had been shortened.
  - The question's wording is right, so the user is not misled. Fix: name "room the note has again (the STOP line
    moved, or the DO or PROGRESS line got shorter)" in 10.6's list, or say the list gives examples.
- **P5S7-02 (optional), unchanged:** `recalc-preview` still caps `changes` at 40 with no page, and no skill text says
  what to do with `truncated.changes`. This time the skill said one row was cut and that the rows shown cover every
  exercise (940); every figure it gave matches v3.
- **P5S7-03 (optional), unchanged:** the routine note's pain line still reads "means stop and swap" (v6 lines 112 and
  211), next to 8 SWAP lines whose option 1 is harsher. Each of those marks "gentler:", and the hand-over's rule is
  right (614).

### Earlier optional findings, unchanged

- P5F-07: A's weighted back extension started at 0 kg added in v4 beside B's 2.5 kg on the same 3 × 8-10, and stays two
  steps behind (v6: 2.5 against 5 kg).
- P5F-09: session 4 does not mention the 19 days without training (993).
- P5F-10, readability:
  - The `plan.md` tables give the plank reps in reserve (v6 line 124).
  - Hanging Leg Raise's week-one line says "set 1 over 12" against a shown 10-15 (543).
  - The conversation gives B "about 57 minutes" (277, 335); v1's `plan.md` "about 56 min".
- P5-10: the comeback rebuilds slowly. By v6 the lateral raise is still 5 kg (aim 22 of 12-30) after 8 kg × 12 before
  the break, and the bench is at 50 and 52.5 kg after 60 kg × 8.
- P5-12: no direct triceps work, 3.5 sets a week in every version.
- CR-02: Overhead Press is 6th of 8 in B from v3 to v6.
- RC-03: "3 days: Recommended" (47) is the no-history default.
- RC-05: Single Leg Press at 112.5 kg per side beside v5's 102.5 kg two-leg press (the simulator's strength model).
- P5V-01: v6 still lists glutes as accepted below the minimum (line 270), while its table gives 10 against a floor of
  10 (line 249).

### Not verified

- **The preview JSON behind each turn.** The record keeps none. That sessions 3 to 6 counted 0 outdated notes is read
  from the skill's words (937, 1061, 1207), the skipped notes turns, the plans and the code; that session 2 counted
  Leg Press and Overhead Press is read from the refresh's result (744 to 748).
- **The workout bodies.** I read loads and aims from the plans, previews and `events.json`.
- **The simulator's strength model** (RC-05) and anything about the real Hevy app.

### Verdict

**Clean: P5S7-01 is resolved, and there is no safety, requirement or correctness finding.**

- The record is a passing run on the current tree. Every record check passes on recount, every version passed the
  validator and was read back verified, every confirmed preview matches its version, and every write followed its own
  explicit confirmation.
- The notes question was asked once, when two lines really would change, and never again.
- The key stayed hidden, nothing personal reached Hevy, and the nothing-new re-run changed nothing.
- As a coach's plan for a returning lifter aged 40 to 64 on two 60-minute days, it is safe and honestly disclosed:
  conservative starts with their basis, a lighter first block, D-088's pain route taught and written correctly, and
  every trade-off priced before it was accepted. The open items are optional.
