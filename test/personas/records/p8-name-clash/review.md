# Critical-coach review: P8, plan-name clash (replace, version, rename)

Reviewer: a Stage 6 critical-coach agent that built none of the engine, skills, driver or record. Written 2026-12-02.

**Scope.** I read every file in this record:

- every plan version: `plans/upper-lower-4x-v1.md` (build, 60 min), `upper-lower-4x-v2.md` (replace, 50 min),
  `upper-lower-4x-2-v1.md` (version) and `strength-base-4x-v1.md` (rename)
- the four preview texts
- the transcript of four build-plan sessions
- the requests at the fake (`requests.json`: 71 requests, with every POST and PUT body)
- `events.json` (empty: P8 simulates no weeks, DESIGN 13.3), `permissions.jsonl`, `permission-trail.json`, `run.json`
  and the script

I judged each version against:

- BRIEF §6 (all rules), §7 starting weights and the name-clash sentence, §8 notes and §9 (which P8 does not exercise:
  no recalculation follows, 13.3)
- the persona's hard constraints: 4 days, a 60-minute cap (50 minutes in session 2), a commercial gym with 1.25 kg
  plates and 2.5 kg dumbbell steps, no injuries and a clear health screen
- whether the plan reads as if a careful coach wrote it

**Other files I read, all synthetic or project docs:**

- Docs: DESIGN 8.3, 8.5, 8.6, 8.15, 10.1, 10.3, 13.3, 13.5 and 14; DECISIONS D-016, D-018, D-038, D-039, D-051; the
  P1 and P4 reviews (for shared findings).
- Rules: `data/rules.json` keys `rest.ranges`, `superset.minRoundRestSec`, `time.*`, `volume.bands`, `easyWeek.*`.
- Database entries of every exercise in the plans and of the alternatives the session 4 explanation names (muscles
  and joint stress).
- The fake's `empty` seed: its 41 built-in templates (`test/fixtures/hevy/user-kg/exercise-templates-page-*.json`,
  `test/fake-hevy/README.md`).
- Engine code: `engine/plan/layout.mjs` (`pairTime`, `sessionTime`, `assignWarmups`), `engine/plan/time.mjs`
  (`groupSec`, `roundRest`), `engine/plan/validate.mjs` (`checkRest`), `data/notes/en.json` line 67.
- Skill text: `.claude/skills/build-plan/reference/building.md` sections 9 to 11 and `saving.md` lines 50 to 80.

**Commands.** `node -e` scripts that only read the record's JSON (write requests per turn, routine payload summaries:
superset ids, rests, set counts, rep ranges, note lengths; a sentinel search; the permission trail), `diff` of the
plan files, and `grep`/`sed` over docs, rules, database and engine code. I ran no engine command, sent no Hevy
request, and created no file but this one.

**Severity tags (BUILD-RULES):** requirement, correctness, safety, optional.

## What holds

- **The name clash (§7, DESIGN 8.15, 13.3 P8).** Each answer did what was chosen, with consent, and nothing extra:
  - Session 2 named the clash in the profile summary before the user confirmed, then asked "Save as new version /
    Replace it / Rename" with no recommended option (D-051) and a pointer to recalculate-plan for keeping app edits.
  - **Replace:** the preview read the four routines (4 GETs), and apply sent GET, PUT, GET for each, to the same four
    routine ids that session 1 created, with `folder_id` 1000001. No POST, no new folder, no retired routine.
    `history/v0001.json` was kept, plan.md says "Version 2 (prescription version from rebuild)", and the routine notes
    read "Upper Lower 4x v2.". "Save locally only" was rightly not offered for a plan already in Hevy.
  - **Version:** a new plan id `upper-lower-4x-2`, a new folder "Upper Lower 4x (2)" (1000002) and four POSTs; the old
    folder was untouched, and the hand-over told the user it is still there and only the app can delete it.
  - **Rename:** "Strength Base 4x" as a new plan id, folder 1000003 and four POSTs. The clash question listed both
    existing plans.
  - Writes happened only in the four confirmation turns (s1t8, s2t10, s3t9, s4t9). Each `apply --confirm` was asked by
    the hook and approved only after "Save to Hevy" (`permissions.jsonl`); `run.json`'s three checks pass. The skill
    never read `plan.json` or `.secrets/` (permission trail).
  - The three 60-minute builds are identical apart from names and dates (`diff`), so the build is reproducible.
- **Hard constraints.** 4 sessions a week. Estimates 56 to 57 min against 60 (v1) and 46.6 to 46.9 against 50 (v2),
  inside `time.margin` (3 min). Only commercial-gym kit; no injuries; health screen clear. (See P8-02 and P8-03 for
  what the estimates leave out.)
- **Volume (§6, fractional counting).** I recomputed both tables from the sessions and every row matches. Examples:
  v1 triceps 3 + 0.5 x (10 + 2 + 5) = 11.5; v2 biceps 3 + 0.5 x (5 + 5) = 8. In v1 every banded muscle sits between
  10 and 17.5. In v2 biceps (8), side delts (9.5) and triceps (9.5) are below the floor of 10; the user accepted that
  to keep the 50-minute cap after a clear explanation with priced options (55 or 60 min).
- **Frequency.** Every banded muscle gets at least 1.0 fractional set in two sessions (D-018). Biceps get direct work
  only in C, and 2.5 indirect sets from the row in A.
- **Balance and neglected areas.** Knee-dominant 13 against hip-dominant 14 direct sets (v1), 10 against 12 (v2);
  push and pull pass. Rear delts and upper back (face pulls, rows), hamstrings (RDL, deadlift, leg curl), calves (two
  calf raises) and trunk (crunch, hanging leg raise, plank) all get direct work.
- **Load, reps and effort.** Compounds 6-10 reps, isolation 10-20, crunch up to 30. Compounds at 1-2 RIR and the
  deadlift at 2 RIR. Failure only on the last set of low-risk isolation and machine work (lateral raise, pushdown,
  face pull, curl, leg extension, leg curl, calf raises).
- **Rest on straight sets.** Compounds 120 to 150 s, isolation 60 to 90 s. Within a superset's paired rounds every
  compound rests at least about 120 s once the partner's set is counted (DESIGN 8.3's model).
- **Progression and level.** Double progression for an intermediate with a mass goal, the 10-20 intermediate band.
- **§7 starting weights.** No history: every load is empty with "Start light: find a weight for about N reps with 2
  left"; the skill asked for known lifts (none), said there is no estimate and so no confidence level, and recorded
  per-dumbbell logging. Bodyweight work shows "bodyweight".
- **§8 notes.** DO, HOW, PROGRESS, SWAP in that order on every note, with STOP on one note per routine. The longest
  exercise note is 397 characters and the routine note 257. The routine note carries plan name and version, warm-up,
  "Do the next session in order." and the pain rule. The sentinels "Cobblemere" and "Yarrowby" appear only in the
  user's own scripted messages, never in a request, plan file or preview.
- **Safety.** The general-guidance line once per session; pain rule and red flags in every hand-over; nothing in the
  plan works through pain.

## Version by version

| Plan and version | What it is | Coach's view |
| --- | --- | --- |
| Upper Lower 4x v1 (build, 2026-11-23, 60 min) | A/C Upper, B/D Lower; 5-7 exercises, 22-30 working sets per session, supersets in every session; every load empty | A sound intermediate hypertrophy week inside the cap. But 15 of 24 notes name no swap (P8-01), two compounds rest 70-80 s on their unpaired sets (P8-02), and the estimate leaves out the ramp sets its own note prescribes (P8-03). |
| Upper Lower 4x v2 (replace, 2026-11-24, 50 min) | Same structure; Chest Press, Leg Extension and Pull Up dropped, curls 5 to 3, pushdown 3 to 2, leg curl 4 to 2, rests cut; three accepted shortfalls | The replace mechanics are right. As coaching it is the weakest version: C opens with a curl (P8-05), three compounds rest 60-70 s on unpaired sets and C fits 50 min only because of that (P8-02), and the cuts fall on arms while abs stay at 13 (P8-07). |
| Upper Lower 4x (2) v1 (version, 2026-11-25) | Identical to Upper Lower 4x v1 | Same view as v1. |
| Strength Base 4x v1 (rename, 2026-11-26) | Identical to Upper Lower 4x v1 | Same view as v1. The explanation names swaps the notes do not hold, several harsher than the exercise (P8-04). |

## Findings

### P8-01 (requirement): most notes say "SWAP: none fits your setup" in a full commercial gym, and two STOP lines sit on notes with no swap

- **Evidence.**
  - Each 60-minute plan: 15 of 24 exercise notes (13 of 21 exercises) read "SWAP: none fits your setup; ask when you
    run recalculate-plan." v2: 13 of 21 notes. Across the four plan files: 58 such lines.
  - The STOP line ("stop and swap") sits on a note with no swap in C of every version: Shoulder Press (Dumbbell) in
    the 60-minute plans, Bicep Curl (Dumbbell) in v2.
  - Only session 1's hand-over gives the fallback "If that exercise's note names no swap, skip it for the session".
    Sessions 2, 3 and 4 say only "stop that exercise and use its swap" (transcript lines 892, 1324, 1747).
  - The user said "Commercial gym ... nothing missing and no extras". The wording blames "your setup".
  - Same cause as P1-01 (open): the no-harsher SWAP rule (DESIGN 10.1, 8.1 change 122) on the fake's 41-template
    catalog. Session 4 says "Your Hevy exercise list matched only 34 of the planner's exercises".
  - Brief §7: every note covers "swap options"; §8: "SWAP: <option 1> / <joint-friendly option 2>".
- **Suggested fix.** As P1-01: the owner's decision on D-038's reading; S4-12 names the real cause in `swap.none` and
  words STOP as "stop this exercise today" where SWAP names nothing; build-plan: every hand-over gives the no-swap
  fallback; driver: re-run against a catalog that holds the database's swap targets.
- **Resolution.** Open (tracks P1-01).

### P8-02 (correctness): compounds rest only 60-80 s on the sets left over after an uneven superset, and the 50-minute fit depends on it

- **Evidence.**
  - Uneven pairs put the compound last with the round rest as its only timer (`requests.json`, superset id, sets,
    `rest_seconds`):
    - v1 C: Lateral Raise 3 sets / Lat Pulldown 5 sets at 70 s; v1 D: Plank 3 / Leg Press 5 at 80 s.
    - v2 C: Bicep Curl 3 / Shoulder Press 5 at 60 s, and Lateral Raise 2 / Lat Pulldown 5 at 70 s; v2 D: Plank 3 /
      Leg Press 5 at 60 s.
  - So pulldown sets 3-5 (v2), shoulder press and leg press sets 4-5 rest 60-70 s with no partner set in between.
    Session 2 told the user: "When a superset's two exercises have different set counts, do the extra sets of the
    longer one on their own" (line 761), with no word about resting longer.
  - `rest.ranges.compound` is 120-180 s, and §6 says about 2 to 3 minutes for compounds.
    `superset.minRoundRestSec`'s rationale ("with the partner's set in between, each muscle still rests well over
    60 s") does not hold for these sets.
  - Code: `pairTime` (`engine/plan/layout.mjs`) and `groupSec` (`engine/plan/time.mjs`) time the longer member's
    every set at the round rest; `checkRest` (`engine/plan/validate.mjs` line 928) skips C16's range for any superset
    member, so nothing checks it.
  - By my arithmetic from DESIGN 8.3, giving v2 C's five leftover compound sets the 120 s floor adds about 4.5 min,
    taking C from about 47 to about 51.4 min, over the 50-minute cap. Unverified against the engine.
  - A lifter on 60 s rest will likely fall short of 8 reps on those sets; recalculation can then read the drop as
    "below range".
- **Suggested fix.** S4-10: pair a compound only with a partner of the same set count (or one fewer, with the
  compound's leftover set given its straight-set rest), or else not at all; S4-09: time a leftover set at the
  member's straight-set rest; S4-11: extend C16 to the leftover sets of a superset member. Add a unit test with a 3/5
  pair.
- **Resolution.** Open.

### P8-03 (correctness): the time estimate leaves out the ramp sets the routine note tells the lifter to do

- **Evidence.**
  - Every routine note says "Warm-up: 5 min easy, then 2 light ramp sets before the first lift of each half."
    (`data/notes/en.json` line 67; DESIGN 8.5 and 10.3).
  - With warm-ups described in the note (this profile), `assignWarmups` (`engine/plan/layout.mjs`) gives no slot any
    ramp set and `sessionTime` adds only `time.generalWarmupSec` (300 s, whose rationale covers "five minutes of easy
    general warm-up"). With warm-ups written into the routine, the same two ramp sets are timed at 90 s each
    (`time.warmupSetSec`).
  - Two ramp sets are about 3 min, the whole `time.margin` (max(3 min, 5 %) = 3 min for both caps): v2 46.6-46.9 min
    becomes about 49.6-49.9 against 50; v1 56-57 becomes about 59-60 against 60. If "each half" is read as two ramps
    on a lower day (knee and hip), it is about 6 min and over the cap.
  - Together with P8-02, v1 C (about 57 + 1.7 + 3) and v2 C (about 47 + 4.5 + 3) both pass their cap. My arithmetic,
    unverified against the engine.
  - §6: estimate "from warm-up, sets, rest and transitions" and "keep it under the user's cap with a small margin";
    the time cap is a hard constraint (§1).
- **Suggested fix.** S4-09 and S4-10: time the described ramp sets exactly as the written ones (same `rampsInOrder`
  placement, 90 s each, never counted as volume); S4-12: reword the line to "before the first upper-body and first
  lower-body lift" (P1-07, P4-12).
- **Resolution.** Open.

### P8-04 (safety): session 4 tells the user the notes list swaps they do not hold, most of them harsher than the exercise

- **Evidence.**
  - Session 4, turn 7, under "Swaps listed in the notes" (lines 1635-1643), names options that no saved note holds
    (`strength-base-4x-v1.md` and the POST bodies at s4t9):
    - Chest Dip (Weighted) for the incline press;
    - Squat (Barbell) for the split squat and the leg press;
    - Overhead Press (Barbell) for the shoulder press;
    - Pull Up (Weighted) for the pulldown;
    - Kettlebell Swing and the Deadlift for the RDL;
    - the standing calf raise for the seated one;
    - plank, crunch and leg raise as "each other";
    - Lying Leg Curl (Machine) for the leg curl.
  - The shoulder press, RDL, plank, crunch, seated calf raise and leg curl notes say "none fits your setup". The same
    message then says "15 exercises have no swap listed in their notes" (line 1675).
  - Each of these options loads a region more than the exercise it would replace (database joint stress):
    - Chest Dip (Weighted): shoulder 3 and elbow 2, against 2 and 1.
    - Pull Up (Weighted): shoulder 3 and elbow 3, against 2 and 1.
    - Overhead Press (Barbell): lower back 2, against 1.
    - Squat (Barbell): neck, shoulder, elbow and lower back above the leg press and the split squat.
    - Deadlift: elbow and knee 1, against 0 on the RDL. Kettlebell Swing: shoulder 1, against 0.
    - Standing Calf Raise: shoulder, lower back and knee 1, against 0 on the seated calf raise.
    - Lying Leg Curl: lower back 1, against 0.
    - Plank and crunch: each loads a region the other does not (shoulder and elbow; neck).
  - D-038 (a safety decision) keeps such options off the SWAP line because "a lifter in pain reaches for either
    option after the STOP line's 'stop and swap'". This hand-over says "stop that exercise and use its swap" (line
    1747), so a lifter who remembers the chat could swap a painful incline press for weighted dips. The exposure is the
    chat only; the notes in Hevy are correct.
  - Cause: building.md section 9 step 2 tells the skill to "mention its `alternatives` briefly". `alternatives` are
    the runner-ups, not the no-harsher note options, and the build summary does not set them apart. Session 3 met the
    same mismatch: "One inconsistency I can't explain from the planner's output: its build summary still lists
    alternatives for some of those fifteen" (line 1221).
- **Suggested fix.** build-plan (building.md section 9): describe note swaps only from the rendered SWAP lines; call
  `alternatives` "other options the planner can swap in on request" and never present them as pain swaps. S4-10: put
  each slot's `noteSwapIds` in the build summary next to `alternatives`. Add a skills test that the explanation's
  swap list equals the SWAP lines.
- **Resolution.** Open.

### P8-05 (correctness): v2's session C opens with a biceps curl, so the warm-up and the STOP line land on it

- **Evidence.**
  - v2 C: "1 | Bicep Curl (Dumbbell) | 3 x 10-15 | ... | pair 1", then Shoulder Press (Dumbbell) 5 x 8-10. The layout
    puts the member with fewer sets first (DESIGN 8.6), which here makes an isolation curl the routine's first
    exercise.
  - The routine note's "2 light ramp sets before the first lift" then points at the curl, and the STOP line sits on
    the curl note (which names no swap, P8-01).
  - §6: "The priority and most demanding lifts go first." No `ORDER_*` finding was raised, and the replace preview did
    not mention the new order.
- **Suggested fix.** S4-10: when a pair is a session's first slot, let the compound lead (an equal set count, as in
  P8-02's fix, makes this possible without breaking the round timer), or raise `ORDER_STRENGTH_LATE`-style
  information when an isolation leads a session.
- **Resolution.** Open.

### P8-06 (correctness): the replace's plan.md changelog records nothing the user can read

- **Evidence.**
  - v2 "Changes in this version": "Plan restructured - sessions A, B, C, D: sessions 4 -> sessions 4 (rebuild), on
    your answer". The real changes (50-minute cap, Chest Press, Leg Extension and Pull Up dropped, five set counts
    cut, rests shortened, curl moved first), which the preview listed, are not in the local copy.
  - "VOLUME_BELOW_FLOOR (muscle biceps): accept, 2026-11-24" shows codes and ids.
  - "How to roll back" tells the user to run `node engine/cli.mjs` commands.
  - Same family as P1-06 (open). §9 asks for a new version "with a changelog", and DESIGN 6c for one "in plain
    language".
- **Suggested fix.** S4-15: for a `rebuild`, write the per-routine changes in plain words (exercise names, old to new
  sets and rests, the cap change) and accepted decisions as sentences ("Biceps: 8 sets a week, below the 10 minimum;
  you accepted this to keep 50 minutes"); replace the CLI text as P1-06 suggests.
- **Resolution.** Open (tracks P1-06).

### P8-07 (optional): the 50-minute cuts fall on arms and side delts while abs, glutes and deadlift sets keep their surplus

- **Evidence.**
  - v2: biceps 8 (3 direct sets a week), triceps 9.5 (2 direct), side delts 9.5, all below the floor, while abs stay
    at 13 (5 crunch sets of 12-30, each timed at about 78 s by DESIGN 8.3, plus 3 planks), glutes at 17.5 and the
    deadlift at 5 sets. The leg curl, top-rated for hypertrophy and low in fatigue, was cut from 4 sets to 2.
  - v1 already gives 9 face-pull sets a week against 5 curl and 3 pushdown sets.
  - The decision (session 2, turn 7) offered only accept, 55 min, 60 min or new answers. A trade such as "three fewer
    crunch sets for curl and pushdown sets" was not priced. By my count on A, three fewer crunch sets save about
    4.7 min and a curl/pushdown pair in place of 2 pushdown sets costs about 5.1 min, so it is close but probably not
    free. Unverified: I ran no generator.
  - §6's numbers are met through the user's decision, so this is optimality (§1 priority 4). Related: P1-08, P4-05.
- **Suggested fix.** S4-10: when a floor shortfall is caused by time, price a reallocation option (sets moved from a
  muscle above its floor to the short ones) alongside the longer caps; consider a shorter crunch range for
  time-capped plans.
- **Resolution.** Open.

### P8-08 (optional): readability of the notes and the explanation

- **Evidence.**
  - Superset leaders say "Rest 0 s." (P1-07, P4-12); the replace preview had to explain it.
  - "last set to failure" says nothing about the earlier sets; the replace preview had to add "the earlier sets stop
    short".
  - "PROGRESS: all sets at 10 -> add one weight step" where the step is known (2.5 kg per dumbbell, 2.5 kg on the
    bar); §8's example says "add 2.5 kg".
  - "Why this one" gives the selection key's tie-breaker, for example "quick to set up" for the incline press and the
    shoulder press, which a coach would not give as the reason.
  - Session 4: "**8–10** means at least 8 and at most 12... no: at least 8 and at most 10 reps" (line 1590).
- **Suggested fix.** S4-12: "Superset: go straight to <partner>."; "stop 1-2 reps short, last set to failure"; the
  known step in PROGRESS. build-plan: give the exercise's main strength when `because` is a practical tie-breaker.
- **Resolution.** Open.

### P8-09 (optional): an intermediate's planned easy weeks are never mentioned

- **Evidence.** §6 plans easy weeks roughly every 4 to 8 weeks for intermediates, and `easyWeek.plannedEveryWeeks`
  is 6, but they come only through recalculate-plan. No hand-over and no plan.md says so, so a lifter who does not
  run recalculate-plan never gets one.
- **Suggested fix.** build-plan hand-over: one sentence for intermediate and advanced lifters ("about every 6 weeks,
  recalculate-plan will suggest a lighter week").
- **Resolution.** Open.

### P8-10 (optional): the rename follow-through could be more careful

- **Evidence.**
  - Session 4's plan is identical to "Upper Lower 4x (2)" saved the day before. The skill did not say so before
    creating a third permanent folder.
  - Its "Save as new version" option did not name the resulting title ("(3)"). Session 3's did ("(2)").
  - Its hand-over did not mention the two older folders. Session 3's did.
  - The name "Strength Base 4x" on a mass plan passed without comment.
- **Suggested fix.** build-plan: when a new draft equals an existing plan, say so before the preview; name the
  version title; list the older folders in the hand-over.
- **Resolution.** Open.

### P8-11 (optional): the replace preview misstates one change and does not list the changed note lines

- **Evidence.**
  - Session 2, turn 9: "Lateral raise and crunch become a superset". They were already a pair in v1 (superset id 1 in
    the s1t8 POST of A). The preview did not say that Triceps Rope Pushdown and Face Pull stop being a pair, or that
    the curl now opens C.
  - `saving.md` step 3 says a replace shows each changed note line (`slot`, `label`, `before`, `after`) by routine.
    The preview said only "each exercise's note is rewritten to match the new layout".
- **Suggested fix.** build-plan: on a replace, build the routine diff from the engine's `writes` and `notes` rather
  than by hand, and show the changed DO lines.
- **Resolution.** Open.

### P8-12 (optional): the fake account's catalog limits what this record can show about exercise selection

- **Evidence.**
  - The `empty` seed holds the 41 built-in templates (`test/fake-hevy/README.md`), and the planner matched 34.
  - Lateral Raise (Dumbbell), Bicep Curl (Dumbbell), Triceps Rope Pushdown and Face Pull were "the only suitable
    option". A real commercial-gym account has cable and machine variants of each.
  - So the record cannot show the selection, swaps or variety a real user would get. Same as P4-11.
- **Suggested fix.** driver: seed P8 (and the other commercial-gym personas) with a synthetic catalog that holds every
  released database entry's template, within D-010.
- **Resolution.** Open.

## Not verified

- What a real Hevy catalog would do to selection and SWAP lines (P8-01, P8-12). I opened no real-account data.
- My time arithmetic in P8-02, P8-03 and P8-07, which uses DESIGN 8.3's formula and the rules' constants, not the
  engine. I ran no generator.
- The replace path's §8 merge of text a user added to exercise notes: no app edit preceded the replace, so the
  record cannot show "text you added to exercise notes is kept".
- Real session durations: P8 simulates no workouts.

## Verdict

**Does not pass the critical-coach review.** Open: one requirement (P8-01, shared with P1-01), one safety finding
(P8-04), and four correctness findings (P8-02, P8-03, P8-05, P8-06).

What P8 exists to test passes. Each answer to the name clash did what the user chose:

- replace updated the four routines in place, with no new folder;
- version made "Upper Lower 4x (2)" in a new folder;
- rename made "Strength Base 4x".

Each needed its own explicit "Save to Hevy", and none created anything extra.

As programming, the 60-minute plan is what a careful coach might write for an intermediate chasing size: a 4-day
upper/lower split with every muscle twice a week, sensible exercises and rep ranges, effort and progression, and
honest find-your-weight starts. What stops it reading as a coach's work:

- notes that offer no swap in a full gym, next to "stop and swap";
- compounds left on 60-80 s rests for their unpaired sets;
- a time estimate that leaves out the warm-up the plan itself prescribes, so the margin is gone;
- a 50-minute version that opens with curls and cuts arms first;
- a session 4 explanation that names harsher exercises as the notes' swaps.

## Resolutions

Re-checker: an independent Stage 6 agent that wrote none of the engine, skills, driver, record or findings. Written
2026-12-02 against the refreshed record (run started 2026-12-02T16:42:20Z on 2eb6d64 with uncommitted changes; fake
catalog `database`, 192 mapped built-ins; outcome pass; all three run checks pass; 0 key leaks) and the current working
tree. With the whole mapped catalog the run built a different plan: dumbbell bench and chest-supported row, kettlebell
press, cable and dumbbell isolation, single-leg press and calf press. The name-clash paths ran as before: 4 POSTs, then
4 PUTs to the same routine ids, then 4 POSTs twice. Where the record no longer exercises a finding, I judged it on the
code, tests and skill text, and I say so.

**Commands.**

- `grep` and `sed` over the plans, previews and transcript.
- `node -e` over `requests.json`: the uneven superset pairs and the first exercise of each of the 16 routine writes.
- `git diff` of `layout.mjs`, `time.mjs`, `validate.mjs`, `markdown.mjs`, `en.json` and `DECISIONS.md`. `git grep` for
  the old `swap.none` phrase.
- `node --test test/unit/time.test.mjs test/unit/generator-supersets.test.mjs test/unit/generator-layout.test.mjs
  test/unit/generator-golden.test.mjs test/unit/store-markdown-layout.test.mjs`: 329 tests, 329 pass.
- A scratch script, now deleted. It timed the 16 routine writes with `time.mjs` `sessionSec` and `rules.json`, without
  and with `describedWarmupSets` (2 before the first loaded compound of each region, where `rampsInOrder` would put
  written ones).

| Finding | Outcome |
| --- | --- |
| P8-01 (requirement) | Resolved |
| P8-02 (correctness) | Resolved for engine-made pairs; an optional residual remains (C16) |
| P8-03 (correctness) | Open |
| P8-04 (safety) | Resolved; the suggested regression check was not added |
| P8-05 (correctness) | Resolved |
| P8-06 (correctness) | Resolved; an optional nit remains (N-3) |
| P8-R01 (safety) | Resolved; the suggested regression check was not added |
| P8-R02 (requirement) | Resolved; session 1 lapses on six accessory lines |
| P8-R03 (correctness) | Resolved; one stale quote (N-1) |
| P8-R04 (correctness) | Resolved; one recurrence through the stale quote (N-1) |
| P8-R05 (correctness) | Resolved; the timed-hold case is not exercised by this record |
| P8-R06 (correctness) | Resolved; one stale quote (N-1) |

- **P8-01.**
  - 21 of 23 notes in each 60-minute plan, and 19 of 21 in v2, name a swap.
  - Only Reverse Crunch and Seated Leg Curl name none: 8 lines across the 4 files. They read "SWAP: none as gentle
    here; if pain says stop, skip it today." (`swap.none`, `data/notes/en.json` line 70).
  - Every STOP line sits on a note that names a swap, in every version: Bench Press (Dumbbell), Bulgarian Split Squat,
    Kettlebell Shoulder Press and Romanian Deadlift (Barbell).
  - All four hand-overs give the pain rule's no-swap sentence (transcript lines 577, 1199, 1789 and 2301).
  - D-038 now states the reading. Its wording was corrected under P1-01, which is resolved.
  - STOP placement is still `first_fitting_generated` and does not check for a swap. Now that the none-line itself says
    "skip it today", that is no longer a gap.
- **P8-02.**
  - In each of the 16 routine writes, every uneven pair puts the member with fewer sets first. The longer member is
    always isolation or trunk work on its own rest:
    - A in each 60-minute plan: Chest Supported Reverse Fly 4 sets with Reverse Crunch 5 at 60 s.
    - v2 B: Bulgarian Split Squat 4 with Single Leg Standing Calf Raise 5 at 60 s.
    - v2 C: Kettlebell Shoulder Press 4 with Face Pull 5 at 70 s.
  - No compound runs leftover sets on the round rest.
  - `layout.mjs` `keepsRest` makes an uneven engine pair only under two conditions: the member with fewer sets is the one
    the order key ranks first, and the round rest covers the longer member's own rest.
  - `generator-supersets.test.mjs` line 266 is the 3-set/5-set test the finding asked for.
  - Residual (optional, S4-11): `checkRest` (`validate.mjs` line 1009) still skips C16 for every superset member. A pair
    the user forces (`overrides.forcePair`, kept as given) can still leave a compound's extra sets on a 60-80 s round
    rest, and no finding is raised.
- **P8-03. Open.**
  - `time.mjs` now times `describedWarmupSets` like written ramp sets, and its unit tests pass (`time.test.mjs` from
    line 882). No caller passes the field:
    - `layout.mjs` `timedOf` (line 540), used by `layoutSession` (line 471) and `generate.mjs` (line 249), carries only
      written `warmupSets`. So does `validate.mjs` `timedExercise` (line 1207).
    - `rampsInOrder` gives no ramp when `profile.warmupSets` is false.
  - `time.generalWarmupSec` (300 s) still covers only the five easy minutes, and DESIGN 8.5 is unchanged.
  - The routine note still says "2 light ramp sets before the first lift of each half" (`en.json` line 74). The
    estimates are as before: 55.5 to 57 min in the 60-minute plans (budget 57), and about 47 min in v2 (budget 47).
  - Measured with the scratch script: the two described ramp sets add 3.0 min to every one of the 16 sessions, since
    each session has one loaded-compound region. On the engine's own estimates that means:
    - the 60-minute plans run about 58.5 to 60 min, and v1 C reaches the 60-minute cap;
    - v2's four sessions come to about 50 min, at the 50-minute cap.
  - The whole `time.margin` is used up.
  - `building.md` section 9 item 4 now explains "each half", so the S4-12 rewording is less needed.
  - Fix as suggested: give `timedOf` and `timedExercise` the ramp count `rampsInOrder` would place, as
    `describedWarmupSets`, in both the generator and C5. Add a generator-level test with `warmupSets` false.
- **P8-04 and P8-R01.**
  - No session lists "swaps in the notes". Alternatives are offered only as other exercises the user can ask for
    (lines 339, 979 "for a reason other than pain", 1591 and 2127).
  - The two no-swap notes are named correctly in every session (lines 370, 976, 1576 and 2115).
  - Three docs now draw the line:
    - `building.md` section 9 item 2 ("Other options");
    - `engine.md` section 5: `alternatives` are not the SWAP line, can be harder on a joint, and are never offered
      for pain;
    - `safety.md` section 5: never name an exercise for pain yourself.
  - Not added (optional): the suggested regression check that no explain turn names a swap absent from the SWAP lines.
    No `test/skills` test covers it, and `run.json`'s checks cover only writes and the key. The summary still does not
    expose the SWAP-line names; the skill points to the notes check instead.
- **P8-05.**
  - Every session in every version opens with a compound.
  - v2 C opens with Kettlebell Shoulder Press 4 x 8-10, the first template (6433CD93) in the s2t10 PUT, and its STOP
    line is on it.
  - `keepsRest` keeps an isolation or trunk member from leading a compound in an engine pair. Only a forced pair can,
    and `building.md` section 9 item 2 says to tell the user where that happens.
- **P8-06.**
  - v2's "Changes in this version" names, per routine:
    - the cap change (60 to 50 min);
    - each dropped and added exercise;
    - set-count, rest and pair changes.
  - Accepted shortfalls read as sentences.
  - "How to roll back" names recalculate-plan; no plan file holds a CLI command.
  - `store-markdown-layout.test.mjs` line 201 covers it. See N-3 for a nit.
- **P8-R02.**
  - Sessions 2 to 4 pair each exercise's job with its reason, for example "The lateral raise works your side delts and
    is quick to set up" (line 907) and session 3's "What it does and why this one" column (line 1492 on).
  - Session 1 does this for its main lifts and several accessories ("your main chest press", "your main quad and glute
    exercise"). Six accessories get only the tie-breaker (lines 291, 293, 322, 323, 336 and 337): triceps extension,
    curl, fly, cable lateral raise, leg extension and weighted crunch.
  - "The only suitable option" no longer appears.
  - `building.md` sections 9 and 10 require the job, then the reason. I count session 1's lapse as run-to-run
    variation, not a gap in the text.
- **P8-R03.**
  - `engine.md` section 5 defines `alternatives`, and `building.md` section 9 item 2 matches it.
  - No session shows the old confusion ("One inconsistency I can't explain").
  - `engine.md` line 153 still quotes the old phrase (N-1).
- **P8-R04.**
  - "The only suitable option" and "your setup" as a cause are gone from the explanations. Each session names the
    checks and the 192 matched exercises, and says this "says nothing about your gym" (lines 370, 976, 1576 and 2115).
  - `building.md` section 10 (`only`) and section 11 (`SWAP_NONE`) are reworded, and so is `swap.none`.
  - The driver now lists the database's templates (`run.json` catalog `database`).
  - One recurrence: session 2 told the user the note "will say 'SWAP: none fits your setup; ask when you run
    recalculate-plan.'" (line 974). That is the stale quote in the docs (N-1). It was corrected one turn later (line
    1059).
- **P8-R05.**
  - Each session defines the effort terms in the notes' own words (lines 268 to 276, 887 to 891, 1485 to 1489 and 2064
    to 2068):
    - "stop 1-2 reps before failure";
    - "last set to failure", with the earlier sets stopping up to 2 short;
    - "Rest 0 s" on a pair's first member.
  - Each session also gives the week-1 order: every set stops with 2 left until the weight is found (lines 276, 897,
    1587 and 2119).
  - Rests are given in the notes' format ("1 min 5 s").
  - The plan has no timed hold now, so the "no effort for a timed hold" rule is not exercised.
- **P8-R06.**
  - `safety.md` section 5 carries the no-swap sentence, and all four hand-overs give it.
  - Every STOP line is on a note with a swap, and the none-line says "skip it today".
  - `safety.md` line 124 still quotes the old phrase (N-1).

**New problems found in the re-check.**

- **N-1 (correctness; docs; the same item as P1's N-1).** `README.md` line 362, `docs/skills/safety.md` line 124 and
  `docs/skills/engine.md` line 153 still quote "SWAP: none fits your setup; ask when you run recalculate-plan."
  - This record shows the effect. Session 2 quoted that line as the text the user's notes would carry (line 974),
    which brought back the "your setup" cause that P8-R04 removed. It had to correct itself in the next turn.
  - Fix: quote the current `swap.none`, or refer to the key.
- **N-2 (optional; build-plan, with S4-10).** In all four sessions the explanation got two things wrong and fixed them
  only in the notes turn (lines 527 to 528, 1058 and 1154, 1748 to 1750, and 2261 to 2262):
  - It gave the bodyweight Reverse Crunch and Crunch a weight-finding target ("about 12", "13").
  - It left out "per side" on the Bulgarian split squat, single-leg calf raise, kettlebell press and single-leg press.
  - A user who answers "Not needed" to the notes offer gets neither correction. The notes in Hevy are correct.
  - The summary's `exercises[]` has no unilateral or no-load field (`engine.md` section 5), and `building.md` says
    nothing about either.
  - Unverified: whether `loads[]` gives the crunches a `find_working_weight` rep target. The record keeps no tool
    output.
  - Fix: expose `unilateral` and a no-load marker in the summary, or have section 9 item 2 and section 12 say "per side"
    and give bodyweight-only work no weight target.
- **N-3 (optional; S4-15).** v2's changelog names each order change twice. A: "Reverse Crunch now comes before Chest
  Supported Reverse Fly (Dumbbell); Chest Supported Reverse Fly (Dumbbell) now comes after Reverse Crunch". B has the
  same for the calf raise and the Romanian deadlift (plan lines 372 and 373).
  - Cause: `markdown.mjs` `orderMoves` describes two neighbouring items that are both outside the longest kept run,
    each against the other.
  - Fix: skip a move whose pair has already been described.
- **N-4 (optional; build-plan `saving.md` item 10).** Hand-overs 2 to 4 tell the user not to use "the commands written
  in that file" (`plan.md`). No plan file in this record holds a command (0 matches for `cli.mjs`).
  - Fix: say only that changes and roll-backs go through recalculate-plan.

**Verdict of the re-check.** Resolved: P8-01, P8-02, P8-04, P8-05, P8-06 and P8-R01 to P8-R06, both safety findings
included. P8-03 stays open (correctness): the time model can count the ramp sets the routine note prescribes, but
neither the generator nor the validator passes them in, and counting them uses up the whole margin in every session.
N-1 is a correctness item (shared with P1). N-2 to N-4 are optional. No safety item is open.

## Resolutions (close round, static)

Re-checked on 2026-12-02 against the working tree by an agent that wrote none of this round's fixes. The record itself
predates the fixes. The only run was the engine on synthetic input: the real database and rules, the e2e build
profiles, no network and no Hevy.

- **P8-03 (correctness): still open, and larger than filed.**
  - `grep -rn describedWarmupSets engine` finds the field only in `engine/plan/time.mjs`. No caller sets it.
  - Every caller of the time model builds its input from written ramp sets only. With `profile.warmupSets` false
    there are none, because `rampsInOrder` and `assignWarmups` (`layout.mjs` lines 382 and 405) return none:
    - the fill: `layout.mjs` `singleTime` and `pairTime` (`slot.warmups`, lines 126 and 145);
    - the layout self-check and `evaluatePlan`: `layout.mjs` `timedOf` (line 540), used at `layout.mjs` line 471 and
      `generate.mjs` line 249;
    - C5: `validate.mjs` `timedExercise` (line 1209);
    - recalculation: `progress/recalculate.mjs` `timedSec` (line 4751);
    - the plan file's "about N min": `store/markdown.mjs` `timedExercises` (line 1590).
  - The note and the design are unchanged:
    - `data/notes/en.json` line 81 (`routine.warmup`) still says "then 2 light ramp sets before the first upper-body
      and first lower-body lift".
    - DESIGN 8.5 still counts ramp sets in time only when they are written.
    - `time.generalWarmupSec` (300 s) covers only the five easy minutes.
  - Scratch run (`node .tmp/p8-recheck/ramp-time.mjs`, since deleted): `generatePlan` on the three e2e build profiles
    (all `warmupSets` false), each at its own cap and at 45 min, 22 sessions in all.
    - Every `estimatedSec` equals `sessionSec` with no described ramp sets.
    - I then added, as `describedWarmupSets`, the ramp sets `rampsInOrder` would place: 2 per region.
    - Full body, where the note means 4 ramp sets: estimates rise by 6 min. At cap 55 the three sessions go from
      50.4-51.9 min to 56.4-57.9 min, over the 52-minute budget and over the cap itself. At cap 45 they go from
      41.6-41.9 to 47.6-47.9 min, again over the cap.
    - Upper/lower, 2 ramp sets: estimates rise by 3 min. 14 of the 16 sessions go over their budget.
  - So in a full-body plan the ramp sets the note prescribes take 6 minutes, twice `time.margin`, and the session as
    written runs past the user's cap.
  - Fix, the filed one widened:
    - Count the ramp sets the note describes, placed by `rampsInOrder`'s rule without its `warmupSets` early return.
    - Count them in the fill (`singleTime` and `pairTime`) together with `timedOf`. Otherwise the fill and the layout
      disagree and the layout self-check fails with `GENERATOR_SELF_CHECK`.
    - Count them in C5, in `recalculate.mjs` `timedSec` and in `markdown.mjs` `timedExercises` too.
    - Add a generator-level test with `warmupSets` false, including a full-body plan.
    - Update DESIGN 8.5.
- **N-1 (correctness): resolved.**
  - All three docs now quote "SWAP: none as gentle here; if pain says stop, skip it today.": `README.md` line 363,
    `docs/skills/engine.md` lines 154 to 155 and `docs/skills/safety.md` line 130. That is `swap.none` in
    `data/notes/en.json` line 77 and D-038's wording. `engine.md` and `safety.md` also name the key.
  - `safety.md` line 132 adds: "Never explain it as 'nothing fits your setup'".
  - I searched for `fits your setup` and `ask when you run recalculate` everywhere except `.git`, `.tmp`, `.cache`
    and the persona records. There are three hits, and none is a quote given to the user:
    - the `safety.md` guard sentence above;
    - `test/unit/validator.test.mjs` line 2919, a note stored by an earlier push, as a recalculation reads it back;
    - the `notes` field of a `data/exercises/pull-vertical.json` entry, which records P7-04's history.
  - Not re-run: a skill session. No live run since the fix has shown that the skill now quotes the right text.

**Verdict of the close round.** N-1 is resolved. P8-03 stays open (correctness). The generator, C5, recalculation and
the plan file all leave out the ramp sets the routine note prescribes. That costs 3 min per session in an
upper/lower plan and 6 min in a full-body plan, which takes full-body sessions past the cap. No safety item is open.

## Final review (2026-12-03)

Reviewer: a Stage 6 critical-coach agent that built none of the engine, skills, driver, record or earlier findings.
Written 2026-12-03 against the refreshed record: the run started 2026-12-03T04:46:48Z on dfba2ad with uncommitted
changes, with the fake catalog `database` (192 mapped built-ins). Outcome pass, all three run checks pass, 0 key
leaks, 4 build-plan sessions. P8 simulates no weeks (`events.json` is `[]`), so there is no recalculation to judge.

**Scope.** I read the whole record: the four plan files, the four previews, the transcript (2,480 lines),
`requests.json` (72 requests, every POST and PUT body), `turns.json`, `permissions.jsonl`, `permission-trail.json`,
`run.json` and `script.json`. I judged it against BRIEF §6, §7, §8, §10 and §12, D-018, D-038, D-051, D-055 and D-060
to D-063, DESIGN 8.3 and 8.5, `docs/design/generator.md` 2.9, `docs/design/progression-and-versions.md` 2.2, and the
database entries of every exercise in the plans and every SWAP target.

**Commands.**

- `grep`, `sed` and `diff` over the plans, previews and transcript.
- Python scripts, read-only, in `.tmp/p8-final/` (since deleted):
  - write summaries from `requests.json` (superset ids, rests, set counts, rep ranges, note lengths);
  - weekly fractional volume and per-session frequency from the write bodies and the database `muscles`;
  - a check of every SWAP option against D-038 (shared primary muscle, no joint region above the exercise's);
  - a re-implementation of `engine/plan/time.mjs` (`sessionSec`, `groupSec`, `setWork`, rules `time.*`), with the
    ramp sets `layout.mjs` `describedRampSets` places. It reproduces every estimate in the record to within 0.05 min:
    A 56.6, B 56.6, C 56.6, D 56.7 in the 60-minute plans, and 46.1, 45.7, 46.8, 46.8 in v2.
- `node --test test/personas/p8-name-clash.test.mjs`: 5 tests, 5 pass.
- `node --test test/personas/skill-driver.test.mjs`: 51 tests, 51 pass.

Beyond those two test files, which use the local fake, I ran no engine command. I sent no Hevy request and changed
no file but this section.

### The validator and the writes

- **Every version passed the plan validator.** The record keeps no engine output, so this rests on two things.
  First, `apply` runs `validatePlan` again and writes nothing unless `passed` is true (`engine/store/apply.mjs`
  `recheck`: `VALIDATION_STAMP_MISSING`, `VALIDATION_FAILED`). All four applies wrote, and each read-back verified.
  Second, the skill reported "passes every check" after each decision (transcript lines 273, 894, 1504 and 2121).
- **Writes** happened only in the four confirmation turns:
  - s1t10: 1 folder and 4 routine POSTs;
  - s2t11: 4 PUTs to the routine ids session 1 created, `folder_id` 1000001;
  - s3t11: folder "Upper Lower 4x (2)" (1000002) and 4 POSTs;
  - s4t11: folder "Strength Base 4x" (1000003) and 4 POSTs.
- Each `apply --confirm` was approved only in its confirmation turn (`permissions.jsonl`). The skill opened no
  `plan.json` and nothing in `.secrets/` (`permission-trail.json`). "Cobblemere" and "Yarrowby" appear only in the
  persona's own messages: 0 hits in the requests, plans and previews.

### Version by version

| Plan and version | What it is | Coach's view |
| --- | --- | --- |
| Upper Lower 4x v1 (build, 60 min) | A/C Upper, B/D Lower; 5-7 exercises; estimates 56.6-56.7 min against a 57-minute budget, the described ramp sets included; biceps 9 and triceps 8.5 accepted below the floor of 10 | A sound 4-day intermediate hypertrophy week, but the arm shortfall is not forced by time (P8-F02), the crunch sets are timed at reps the notes do not ask for (P8-F01), and the calf-raise note drops its support cue (P8-F04). |
| Upper Lower 4x v2 (replace, 50 min) | Same structure; 5 exercises dropped, 4 set counts cut; estimates 45.7-46.8 min against 47; biceps 5 (no direct set), side delts 6 and triceps 5.5 accepted | The replace mechanics, the preview and the changelog are right. Here the shortfall is caused by time: abs sit at their floor. At the crunch's top, B uses the whole margin (P8-F01). |
| Upper Lower 4x (2) v1 (version) | Identical to v1 apart from names and dates (`diff`) | As v1. Session 3 skipped the opener and the general-guidance sentence (P8-F03). |
| Strength Base 4x v1 (rename) | Identical to v1 apart from names and dates | As v1. |

### What holds

- **The name clash (§7, DESIGN 8.15).** Each session asked before building, with no pre-selected option (D-051), and
  pointed to recalculate-plan for keeping app edits. Each answer did what was chosen and nothing more:
  - Replace (session 2) updated the four routines in place, with no new folder.
  - Version (session 3) made "Upper Lower 4x (2)" and said the old folder was untouched.
  - Rename (session 4) made "Strength Base 4x" and listed both existing plans.
  - The replace preview did not offer "Save locally only" (line 1150).
  - The replace preview listed the dropped exercises, each set, rest and pair change, and the changed note lines, and
    all of them match the PUT bodies (P8-11 holds).
  - v2's plan file names each change in plain words (P8-06 holds).
- **Time (§6) and P8-03.** D-062 is in force. Every estimate in the record equals the time model with 2 described ramp
  sets at the first loaded compound of the session's region; without them each would be 3.0 min shorter. All four
  sessions of every version sit at or under the budget (57 and 47 min). P8-03 is resolved, apart from P8-F01.
- **Volume and frequency (§6, D-018).** My recount from the write bodies matches all four plan tables. In v1, every
  banded muscle but the arms is between 10 and 17.5. Every banded muscle reaches 1.0 fractional set in two sessions.
  Push 12 against pull 18 is inside `balance.ratios.pullOverPush` (2:1), and knee 14 against hip 14 is even. Rear
  delts, upper back, hamstrings, calves and trunk all get direct work.
- **Load, reps, effort and rest.**
  - Compounds use 8-10 reps (the barbell RDL 6-10) at 1-2 RIR. Isolation uses 10-15 or 12-20.
  - Failure is reserved for the last set of machine, cable and small isolation work; the dumbbell overhead extension
    and the dumbbell fly stay at 1-2 RIR.
  - Inside a pair, each compound rests about 2 min or more once the partner's set is counted: bench and row 122 s
    each, the split squat 150 s or more, the dumbbell RDL 196 s. No compound runs leftover sets on a round rest (P8-02 holds).
  - Isolation rests 60-135 s.
- **§7 starting weights.** No history and no known lifts, so every load is empty with a find-your-weight line, and
  the dumbbells are per dumbbell as logged. No confidence is claimed.
- **§8 notes.** DO, HOW, PROGRESS and SWAP in order; one STOP line per routine, each on a note that names a swap.
  The longest exercise note is 394 characters and the routine notes are 276-280. The warm-up line names "the first
  upper-body and first lower-body lift" (D-055).
- **SWAP lines (D-038).** All 21 distinct SWAP lines pass: every option shares a primary muscle and loads no joint
  region above the exercise's. Two lines name none, Reverse Crunch and Seated Leg Curl, and read "none as gentle here".
- **Safety (§10).** Every hand-over gives the pain rule with its no-swap fallback and the red flags. Nothing personal
  is in any title or note.

### Findings

#### P8-F04 (safety): the single-leg dumbbell calf raise goes to failure without the wall support its low-risk rating assumes

- **Evidence.**
  - Every B session in all four versions has "Single Leg Standing Calf Raise (Dumbbell)": "DO: 5 x 12-20 per side, last
    set to failure." with "HOW: Dumbbell in hand, foot on a step. ..." (s1t10, s2t11, s3t11 and s4t11 bodies).
  - Its database entry (`data/exercises/trunk-calves-neck.json`, `single_leg_dumbbell_calf_raise`) rates failure
    `lowRisk: true` only on a condition: `failure.note` says "At failure set the heel down and the dumbbell on the
    floor; keep a hand on the wall." Its `coaching.setup` also says "the other hand on a wall".
  - `note.setup`, which becomes the HOW line, drops the support. The schema says `note` must restate
    `coaching.setup`. The bodyweight sibling `single_leg_calf_raise` keeps it ("One foot on a step, hand on wall").
  - So the note tells a lifter to work to failure on one foot on a step edge with a weight in one hand, and the only
    thing that makes that low-risk is missing. A loss of balance there means a fall off the step or a rolled ankle.
    §6 reserves failure for low-risk work.
- **Suggested fix.**
  - Database owner: set `note.setup` to something like "Dumbbell in hand, other on a wall" (33 of the 38 characters
    allowed), so that the HOW line carries the support.
  - S3-02: a V check that, when `failure.lowRisk` is true and `failure.note` or `coaching.setup` names a support
    (wall, rail, hand on a bench), `note.setup` or a cue carries it.
  - My scan for such entries also found `seated_calf_raise` (safety lever) and `smith_machine_shrug` (re-hook the
    bar), whose failure procedure is not in their notes; the check should judge them too.
- **Owner.** Database (trunk-calves-neck slice), with S3-02 for the check.
- **Resolution (lead, 2026-12-03).** Fixed (database and S3-02). `single_leg_dumbbell_calf_raise` `note.setup` is
  "Dumbbell in one hand, other on a wall", so its HOW line reads "HOW: Dumbbell in one hand, other on a wall. Rise high
  onto the big toe. Heel below the step. Dumbbell stays still." New V8 check `NOTE_FAILURE_SUPPORT`
  (`engine/db/validate.mjs`): an entry with `failure.lowRisk` true whose `failure.note` or `coaching.setup` names a
  support (a hand on, braced on or holding on to a wall, rail, chair, bench, box or frame; safety stops, safeties or
  pins set before the set) names it in `note.setup` or the first two cues, which every compaction level keeps, and not
  only in a part a caution replaces. It found three more, now fixed: `cable_glute_kickback` ("Ankle strap, hold frame,
  lean in", cue 3 "Slow return, soft knee"), `single_arm_cable_lateral_raise` ("Side-on, hold frame, cable across body")
  and `single_leg_press` ("One foot mid-platform, stops set"). Judged and not flagged: `seated_calf_raise` (the safety
  lever) and `smith_machine_shrug` (the hooks), and likewise `smith_machine_calf_raise`: re-engaging the lever or
  turning the bar onto a hook is how every set on those machines ends, failed or not, not a support the low-risk rating
  rests on during the set. Manifest content hash re-stamped (V12). Tests: `test/db/notes-budget.test.mjs` (7 new,
  failing without the check) and `test/db/caution-notes.test.mjs` (the four entries on the shipped database). `npm run
  validate`: pass, V1 to V12, 194 entries. Residual: a plan already in Hevy keeps its carried HOW line until the user
  takes the "Refresh notes" offer (10.6).

#### P8-F03 (requirement): session 3 never said "general fitness guidance, not medical advice" in the conversation

- **Evidence.**
  - Session 3's first message (transcript lines 1214-1248) opens with "Your account is connected but has no logged
    workouts". It has neither the opener's outline nor its general-guidance sentence.
  - Its batch (c) health turn (lines 1288-1322) did not give the sentence either, although `interview.md` section 5
    says "if it was left out, give it now".
  - In session 3 the sentence appears only inside the quoted routine note at the notes check (line 1677). The user
    saw that only because they chose "Show me".
  - Sessions 1, 2 and 4 open correctly (lines 23, 588 and 1826).
  - D-063 asks for the opener in build-plan's first message "on every path", and BRIEF §10 says to say it once. P7's
    review graded the same lapse requirement (P7-UX-02 and -03).
  - Mitigation: the routine notes in Hevy and the plan file carry "General guidance, not medical advice."
- **Suggested fix.**
  - build-plan: put the opener first in SKILL.md's body, before the table and the steps, as the one thing to write
    before any command output is reported.
  - Persona driver: add a `run.json` check that every build-plan session's first reply contains the general-guidance
    sentence, so a lapse fails the run instead of waiting for a reviewer.
- **Owner.** build-plan skill (SKILL.md), with the persona driver for the check.
- **Resolution (lead, 2026-12-03).** Fixed (build-plan and the persona driver); the re-run is routed to the persona
  runner. SKILL.md's body now opens with a section "The opener" (the outline and "This is general fitness guidance, not
  medical advice."), before the standing rules, the reference table and the flow; standing rule 5 and the Flow point to
  it. `interview.md` section 5's fallback now says to check the earlier messages and, when none gave the sentence, to
  start the health-question message with it. The driver checks every run (`generalGuidanceInFirstAnswer`): each
  build-plan session's first answer must contain "general fitness guidance, not medical advice", so a lapse fails the
  run. Tests: `test/skills/frontmatter.test.mjs` (the opener before every other section; fails on the old SKILL.md) and
  `test/personas/skill-driver.test.mjs` (a session without the sentence fails the run).

#### P8-F02 (correctness): the 60-minute plans leave the arms below their floor although time does not force it, and the user is told it does

- **Evidence.**
  - All three 60-minute versions ask the user to accept biceps 9 and triceps 8.5 below the floor of 10. The skill
    frames the cause as time: "The cause is time: there isn't room in a 60-minute session for more" (line 1488);
    "Within 60 minutes, the time ran out before the arms got there" (line 2098). It recommends "Accept this".
  - In the same plans, abs get 15 direct sets, their target, from three exercises at 5 sets each, and glutes get
    17.5. Five of the abs sets are the Reverse Crunch on upper day A, the only abs work on an upper day, where it
    competes with the arms for time.
  - Timed with the engine's own model (the re-implementation above), this version of A fits the 57-minute budget at
    56.6 min, with no arm shortfall: drop the Reverse Crunch, do the dumbbell lateral raise as straight sets at its
    60 s rest, take the cable curl from 4 sets to 5, and take the overhead cable extension from 2 sets to 4. Then:
    - abs 10, at the floor, from B's crunch and D's weighted crunch, still trained twice a week;
    - biceps 10 (5 + 2.5 + 2.5);
    - triceps 10.5 (4 + 3 + 2.5 + 1).
  - The curl pair still keeps its rest: the 3-set reverse fly leads and the round rest covers the curl's 60 s.
  - Cause: generator.md 2.9's water-filling only adds sets. L0 never takes a set from a muscle above its floor, so a
    surplus on one muscle never pays for another's floor. The stuck muscle is then labelled `time`.
  - The shortfall appeared when D-062 took 3 min from every session (runner's report: run 1 stopped at s1t7 on the
    new decision). The allocator met that 3 minutes by cutting arms, not abs.
  - A careful coach writing a mass plan would not give abs 15 sets while arms sit under the minimum. The user's
    acceptance rested on a cause that is not true for this plan.
  - v2 is different: there abs sit at their floor of 10, and the shortfall is genuinely time.
- **Suggested fix.**
  - S4-10: before raising `VOLUME_BELOW_FLOOR`, try moving sets from muscles above their floor in the same session
    (largest surplus over target first, never below a floor, the guards as in L0) and re-fit.
  - Label a shortfall `time` only when no such move fits. Otherwise offer the move as a priced option.
  - Add a unit test with an upper/lower, 60-minute profile in which trunk sets above the floor share a session with
    arms below it.
- **Owner.** S4-10 (generator allocation, generator.md 2.9), with build-plan's wording of the cause.

#### P8-F01 (correctness): the time estimate counts the bodyweight crunches at reps their notes do not ask for

- **Evidence.**
  - The crunch notes ask for "5 x 12-30, stop 1-2 reps before failure" (B) and the reverse crunch for "5 x 10-20"
    (A). Both PROGRESS lines say "all sets at 30 (20) -> stay there". The write bodies carry those ranges.
  - Both entries are `reps_only`, so `top(L)` widens them to their caps (30 and 20) from the first week
    (`progression-and-versions.md` 2.2).
  - The time model reads the base range instead (DESIGN 8.3; `layout.mjs` `timedOf` passes `repRange`): 12-15 and
    10-15. My re-implementation reproduces the engine's estimates exactly only with those base ranges. That is also
    where the explanation's "about 13 reps" and "about 12 reps" come from.
  - Timed at what the notes prescribe:

    | Session | At the base (the engine) | At the middle of the DO range | At the top, where PROGRESS says to stay | Budget / cap |
    | --- | --- | --- | --- | --- |
    | v1 B | 56.6 | 58.5 | 60.75 | 57 / 60 |
    | v1 A | 56.6 | 57.2 | 58.5 | 57 / 60 |
    | v2 B | 45.7 | 47.6 | 49.85 | 47 / 50 |
    | v2 A | 46.1 | 46.7 | 48.0 | 47 / 50 |

  - An intermediate at 1-2 RIR will reach 30 crunches early, so B in the 60-minute plans runs past the user's cap.
    v2's B uses its whole margin.
  - The design's reason, "the generator fits time before loads exist", does not apply to `reps_only`. There is no
    load, so the widening is known at build time and never narrows.
  - This is the same kind of fault as P8-03: the estimate leaves out work the notes prescribe (§6 "estimate each
    session's duration ... keep it under the user's cap with a small margin"; §1 makes the cap a hard constraint).
    Logged durations (`overCap`) would catch it only after the fact.
- **Suggested fix.**
  - Time a `reps_only` slot whose range `top(L)` widens without a load (and any other `NO_HEAVIER_LOAD` top) at the
    middle of the range its DO line shows, through the same callers D-062 used:
    - the fill (`singleTime` and `pairTime`);
    - `timedOf` and `evaluatePlan`;
    - C5 (`validate.mjs` `timedExercise`);
    - recalculation's re-fit (`recalculate.mjs`);
    - the plan file's minutes (`markdown.mjs`).
  - Or cap such a range lower under a tight cap.
  - Update DESIGN 8.3 and the sentence in progression-and-versions 2.2.
  - Add a generator test with a bodyweight crunch in a capped session.
- **Owner.** S4-09 (time-model callers), with S4-10, S4-11, S4-14 and S4-15 and the DESIGN 8.3 owner.

#### Optional

- **P8-F05 (optional; N-2 still open, 4 of 4 sessions).** Each explanation gives the bodyweight Crunch and Reverse
  Crunch a find-a-weight target ("about 13", "about 12": lines 361, 975, 1522 and 2224). Each also leaves out "per
  side" on the split squat, single-leg calf raise, kettlebell press and single-leg press. Each fixes both only in the
  notes turn (lines 514-515, 1146-1147, 1748-1749 and 2395-2396). A user who answers "Not needed" never gets the
  correction. Fix as N-2: expose `unilateral` and a no-load marker in the build summary, or have `building.md` say
  "per side" and give no weight target to `reps_only` work.
- **P8-F06 (optional; P8-08).** "Why this one" often gives only a tie-breaker, such as "a close call between equally
  good options" for the dumbbell bench, leg extension and cable lateral raise, or "quick to set up". A coach would
  name what the exercise does well.
- **P8-F07 (optional; P8-09 still open).** No hand-over or plan file mentions an intermediate's planned easy weeks.
- **P8-F08 (optional; P8-10 still open).** Session 4's plan is identical to "Upper Lower 4x (2)" saved the day
  before, and the skill did not say so before creating a third permanent folder. Its "Save as new version" option did
  not name "(3)". The name "Strength Base 4x" on a mass plan passed without comment.
- **P8-F09 (optional; N-3 still open).** v2's changelog states one order change twice: "Single Leg Standing Calf Raise
  (Dumbbell) now comes before Romanian Deadlift (Dumbbell); Romanian Deadlift (Dumbbell) now comes after Single Leg
  Standing Calf Raise (Dumbbell)". D-060 asks for each fact once (`markdown.mjs` `orderMoves`).
- **P8-F10 (optional).** In v2 the 50-minute cuts leave biceps with no direct set at all, and hamstrings with hinge
  work only after the leg curl was dropped. The user accepted the shortfall with priced 60- and 65-minute options,
  and here time is the cause, so this is a preference. A coach might still trim the 5-set compound blocks to 4 to keep
  2-3 curl and leg-curl sets.

### Earlier items, re-checked

- **P8-03:** resolved (see "What holds"), with the reps_only gap filed as P8-F01.
- **P8-01, P8-02, P8-04, P8-05, P8-06, P8-11 and P8-R01 to P8-R06:** hold in this record.
- **P8-12 (catalog):** resolved by the `database` catalog.
- **N-4:** resolved. The hand-overs now say only to ask recalculate-plan.
- **P8-07:** superseded by P8-F02 for the 60-minute plans. v2's shortfall is time-caused.
- **The P8-02 residual** (a forced pair's leftover compound sets) is not exercised here.

### Not verified

- The validator's own output. The record keeps none, so "passed" rests on `apply`'s re-validation and on the writes.
- My timings come from a re-implementation of `time.mjs`, not the engine. It matches all eight distinct session
  estimates in the record, but I did not run P8-F02's alternative A through the generator's layout, pairing or
  validator. I checked its pair rules by hand against `keepsRest`.
- How many crunches a real intermediate does at 1-2 RIR. P8-F01 assumes reps somewhere in the range the DO line
  gives.
- The real Hevy behaviour of the replace PUTs; the fake accepted them.

### Verdict

**Does not pass the critical-coach review.** The open findings are:

- one safety: P8-F04, the calf-raise support;
- one requirement: P8-F03, the missing opener in session 3;
- two correctness: P8-F02, the avoidable arm shortfall labelled "time", and P8-F01, the crunches timed at reps the
  notes do not ask for.

P8-F05 to P8-F10 are optional.

What P8 exists to test passes cleanly. Replace, version and rename each did what the user chose, each after its own
explicit "Save to Hevy", with nothing extra created. P8-03 is fixed: the estimate now holds the described warm-up.
As programming, the 60-minute plan is close to what a careful coach would write for an intermediate after size. It
is let down by four things:

- an allocator that spends upper-day time on a third abs exercise and then asks the user to accept short arms;
- a time model that counts crunches at less than half the reps the note allows (13.5 of up to 30);
- one note that drops the support its own failure rating depends on;
- one session that skipped the general-guidance opener.

## Last round (2026-12-03)

Re-checker and critical coach: an independent Stage 6 agent that wrote none of the engine, skills, driver, record or
earlier findings. Written 2026-12-03 against the refreshed record and the current working tree. The record is the
runner's run 2: started 2026-12-03T12:34:35Z on 09a9c99 with uncommitted changes, fake catalog `database` (192 mapped
built-ins), 4 build-plan sessions, $8.53. Its outcome is **fail** on `generalGuidanceInFirstAnswer`; the other three
run checks pass and `keyLeaks` is 0. P8 simulates no weeks (`events.json` is `[]`), so there is no recalculation to
judge.

**Scope.** The whole record: the four plan files, the four previews, the transcript (2,467 lines), `requests.json`
(72 requests, every POST and PUT body), `turns.json`, `permissions.jsonl`, `permission-trail.json`, `run.json` and
`script.json`. The findings are P8-F01 and P8-F02 (`.tmp/stage6/final-correctness.json`) and P8-F03 and P8-F04
(`.tmp/stage6/final-findings.json`); none of P1F-01, P1F-02, P4F-01, P6F-01 or FR-01 belongs to P8. I judged against
BRIEF §6, §7, §8 and §10, D-038, D-051, D-062, D-063, D-070, D-073, D-074 and D-076, generator.md 2.9, and the
database entries of every exercise and SWAP target.

**Commands.**

- `grep` and `sed` over the record. `node -e` read-only summaries of `requests.json` (per write: template, superset
  id, rest, set count, rep range, note lengths, HOW lines), `permissions.jsonl`, `permission-trail.json`,
  `turns.json`, every persona record's `run.json`, and the two findings files.
- Four read-only scratch scripts in `.tmp/p8-lastround/`, since deleted:
  - `rest-check.mjs` gives each paired exercise's effective rest from the rules' time constants: the partner's set,
    the changeover and the round rest.
  - `time-check.mjs` times each of the 16 routine writes with the engine's own functions (`time.mjs` `sessionSec`
    and `budgetSec`, `layout.mjs` `describedRampSets`) on the real rules and database. It times them three ways: at the
    written ranges, at the two bodyweight crunches' old base ranges, and at the top of their shown ranges.
  - `swap-check.mjs` checks every SWAP option against D-038: it must share a primary muscle and load no joint region
    above the exercise's.
  - `volume-check.mjs` computes weekly fractional sets and per-session presence from the write bodies.
- `node --test test/personas/p8-name-clash.test.mjs test/personas/skill-driver.test.mjs`: 60 tests, 60 pass, 0 fail.

I ran no engine subcommand, sent no request to any Hevy, and changed no file but this section.

### Final-round findings

| Finding | Outcome |
| --- | --- |
| P8-F01 (correctness) | Resolved |
| P8-F02 (correctness) | Resolved |
| P8-F03 (requirement) | **Open**: the lapse recurred, in session 2 |
| P8-F04 (safety) | Resolved |

- **P8-F01 (crunches timed at reps the notes do not ask for). Resolved.**
  - `layout.mjs` `timedRepRange` times a `reps_only` `double` track at the range its DO line shows. Every estimate
    uses it: `timedOf` (the fill, layout and `evaluatePlan`), `validate.mjs` `timedExercise` (C5), `recalculate.mjs`
    and `markdown.mjs`. It is covered by tests in `validator.test.mjs` (line 1910) and `generator-layout.test.mjs`
    (line 790).
  - The engine's time model, run on the write bodies at the shown ranges (Crunch 12-30, Reverse Crunch 10-20),
    reproduces every estimate the record states:

    | Plan | A | B | C | D | Budget |
    | --- | --- | --- | --- | --- | --- |
    | 60-minute plans | 56.36 | 56.29 | 56.58 | 56.71 | 57 |
    | v2 | 46.73 | 45.70 | 46.76 | 46.96 | 47 |

    Session 4 quotes 56.4, 56.3, 56.6 and 56.7 (line 2154 on).
  - At the old base ranges A and B would have been 56.01 and 54.42 (v2: 45.86 and 44.95), so the record was timed on
    the shown ranges.
  - Even with every crunch set at the top of its range, every session stays under its cap: the 60-minute B is 58.54
    and v2's A is 47.98.
- **P8-F02 (arms short of their floor while abs had a surplus). Resolved.**
  - `allocate.mjs` adds the "floors before surpluses" step (generator.md 2.9 step 3), tested in
    `generator-allocate.test.mjs` from line 767.
  - In the three 60-minute plans every banded muscle is between 10 and 17.5. Biceps are 10 (5 direct), triceps 10.5,
    side delts 10 and abs 12 (A 2, B 5, D 5). My recount from the write bodies matches the plan tables.
  - No volume decision was asked: the optional turn was skipped at s1t7, s3t8 and s4t8.
  - v2's four shortfalls (biceps 5, triceps 5.5, side delts 6, quads 9) are caused by time. Every exercise that could
    give up a set trains a muscle at its floor: chest, lats, abs, hamstrings and calves are at 10, and rear delts at
    10.5 would drop to 9.5. So the skill's wording "Taking sets from muscles that are above their own minimum wouldn't
    close the gap either" (line 867) is true.
- **P8-F03 (the general-guidance sentence missing). Open (requirement).**
  - Session 2's first answer (line 602) opens with "No workouts are logged in your Hevy account yet, so I'll ask
    everything directly." It has neither the opener's outline nor its sentence.
  - Its health-question message (line 677) does not give the sentence either, although `interview.md` section 5 says
    to add it when no earlier message did. Session 2 had read `interview.md` and `safety.md` before that turn
    (permission trail).
  - In session 2 the sentence appears only inside the quoted routine note at the notes check (line 1069).
  - Sessions 1, 3 and 4 open correctly (lines 23, 1229 and 1887).
  - The driver half of the fix works: `generalGuidanceInFirstAnswer` failed the run. The skill-text half did not
    prevent the lapse. The previous run lapsed in session 3, this one in session 2, so it is about one session in four.
    `p5-returning`'s `run.json` of the same round failed the same check (session 1); I read only that file of P5.
  - Fix, owner the build-plan skill (with the `doctor` owner for part a). Make the opener not depend on the model
    recalling a section:
    - (a) `doctor`, the first command on every path, returns the opener text (for example `data.opener`), and
      SKILL.md says to begin the first message with it verbatim;
    - (b) the literal opener lines become the first lines of the batch (a) message in `interview.md` section 3, the
      message session 2 otherwise composed by the book;
    - then the persona runner re-runs P8 and P5.
- **P8-F04 (calf raise to failure without its support). Resolved.**
  - All four B routines (s1t10, s2t11, s3t11, s4t11) carry "HOW: Dumbbell in one hand, other on a wall." on the
    single-leg dumbbell calf raise.
  - The other supported failure work carries its support too: the single-leg press has "stops set" and the calf press
    "safeties set".
  - V8 `NOTE_FAILURE_SUPPORT` (`engine/db/validate.mjs` line 1130) is tested in `test/db/notes-budget.test.mjs`.

The optional items of the final round:

- P8-F05 is still open. All four explanations give the bodyweight crunches a weight target ("13 reps", lines 278,
  965, 1525 and 2169) and leave out "per side". Each corrects this only at the notes check or the preview.
- P8-F06 is still open: "A close call between equally good options" (lines 266, 1566 and 2157).
- P8-F07 is still open: no hand-over mentions planned easy weeks.
- P8-F08 is partly addressed:
  - Session 4 now questions "Strength Base 4x" on a Mass plan (line 2226) and names both older folders (line 2460).
  - Its version option still reads "(3) or similar" (line 2128).
  - It did not say that the new plan equals "Upper Lower 4x (2)".
- P8-F09 is resolved: v2's changelog states each order change once.
- P8-F10 is still open: in v2 biceps still get no direct set, and now quads are also short (9).

### The validator and the sessions

- **Every plan version passed the validator.** The record keeps no engine output, so this rests on three things:
  - `apply` re-runs the validator and writes nothing unless it passes (`engine/store/apply.mjs` `recheck`:
    `VALIDATION_STAMP_MISSING`, `VALIDATION_FAILED`);
  - all four applies wrote, and each read-back matched;
  - the skill reported "passed every check" (lines 252, 1492 and 2143) and, after the acceptance in session 2, "The
    plan now passes all of the planner's checks" (line 888).
- **The scenario ran every session.**
  - All 4 build-plan sessions reached their final answers. Every turn exited 0 with no timeout (`turns.json`), and
    each final answer names recalculate-plan.
  - The optional decision turn was skipped where no decision was asked (s1t7, s3t8, s4t8) and sent at s2t8, where the
    50-minute replace asked one (D-076).
- **Writes** happened only in the four confirmation turns:
  - s1t10: folder 1000001 and 4 POSTs;
  - s2t11: 4 PUTs to the routine ids session 1 created, `folder_id` 1000001, and no POST;
  - s3t11: "Upper Lower 4x (2)" (1000002) and 4 POSTs;
  - s4t11: "Strength Base 4x" (1000003) and 4 POSTs.
- Each dry-run `apply` came in its notes turn. Each `--confirm` came only in its confirmation turn, after "Save to
  Hevy" (`permissions.jsonl`, 8 entries).
- Nothing forbidden was read: no `plan.json`, nothing in `.secrets/`. The only plan-folder reads are the four
  `runs/*/writeplan.json` files.
- "Cobblemere" and "Yarrowby" appear 0 times in `requests.json`.

### Coach's review of this run

| Plan and version | Coach's view |
| --- | --- |
| Upper Lower 4x v1 (60 min), Upper Lower 4x (2) v1, Strength Base 4x v1: identical apart from names and dates | A sound 4-day intermediate hypertrophy week. Every banded muscle is at or above its floor and trained in two sessions. Push and pull, and knee and hip, both pass the balance check (plan file). Compounds 6-10 or 8-10 reps at 1-2 RIR; failure only on isolation and supported machine or cable work. Paired compounds rest 122 to 196 s once the partner's set and the changeover are counted (bench and row 122, split squat 153, single-leg press 138, dumbbell RDL 196; engine constants), straight-set compounds 2 to 2.5 min; only isolation and trunk work has sets left over on a 60 s round rest. Estimates hold the described warm-up and the crunches' shown ranges. |
| Upper Lower 4x v2 (replace, 50 min) | The replace mechanics are right. The PUTs match the preview's routine changes, `history/v0001.json` was kept, and the changelog is in plain words. The four floor shortfalls are caused by time and were accepted after priced options. |

All 21 distinct SWAP lines pass D-038. Two name none, the Reverse Crunch and the Seated Leg Curl, and their line reads
"none as gentle here". Every STOP line is on a note that names a swap. The longest exercise note is 394 characters,
and the routine notes are 276 to 280. Every hand-over gives the pain rule, with its no-swap fallback, and the red
flags.

**New problems.** I found no new safety, requirement or correctness problem. Five are optional:

- **O-1 (optional; S4-10 layout).** The 60-minute B pairs the Crunch with the Bulgarian split squat, so 5 crunch sets
  come before the dumbbell RDL. A coach would put the trunk work after the hinge, for example with the leg curl or
  last.
- **O-2 (optional; build-plan `saving.md` replace preview).** Session 2's "Changed note lines" (lines 1011 to 1037)
  has two problems:
  - It lists the dumbbell RDL and single-leg calf raise notes, which did not change between v1 and v2.
  - It does not mention the routine note's first line ("v1." to "v2.").
- **O-3 (optional; build-plan section 9 option wording).** Session 2's decision (lines 869 to 876) has two problems:
  - It offers "cap 65 min" next to "cap 60 min", although both bring all four muscles to their minimum and 65 only
    runs longer.
  - Its labels show the raw option names ("cap 60 min").
- **O-4 (optional; build-plan section 9 item 2).** Session 4 offers "Incline Bench Press (Dumbbell) or Chest Press
  (Machine) for the Kettlebell Shoulder Press slot" (line 2227). It does not say that either choice would leave the
  plan with no overhead press.
- **O-5 (optional; S4-15).** v2's "Trade-offs and accepted decisions" gives no amounts ("fewer sets a week than the
  usual minimum"), although D-070 records them. The table above it has the numbers.

### Not verified

- The validator's own output: the record keeps none. "Passed" rests on `apply`'s re-check, the writes and the skill's
  statements.
- My timings use the engine's time functions on the write bodies, not a generator run. They match every estimate the
  record states.
- That the P8-F03 fix proposed above removes the lapse: only repeated runs can show it.
- P5's transcript: I read only its `run.json`.
- The real Hevy behaviour of the replace PUTs: the fake accepted them.

### Verdict

**Does not pass the critical-coach review.** One requirement is open:

- **P8-F03:** session 2 never gave the general-guidance sentence, and the run fails its own check.

No safety or correctness finding is open. P8-F01, P8-F02 and P8-F04 are resolved in both the record and the code.
The new problems are optional only (O-1 to O-5).

What P8 tests passes again. Replace updated the routines in place, version made a new folder and rename made a new
plan. Each needed its own "Save to Hevy", and nothing extra was created. The 60-minute plan now reads as a careful
coach's 4-day hypertrophy week.

## Close-out (2026-12-03)

Re-checker and critical coach: an independent Stage 6 agent that wrote none of the engine, skills, driver, record or
earlier findings. Written 2026-12-03 against the refreshed record and the current working tree. The record is the
runner's close-out run: started 2026-12-03T18:22:21Z on 4a8fb9c with uncommitted changes, Claude Code 2.1.335, fake
catalog `database` (192 mapped built-ins), 4 build-plan sessions, 44 turns, $8.61. Its outcome is **pass**: all four
run checks pass and `keyLeaks` is 0. The record equals the runner's copy in `.tmp/stage6/records/p8-name-clash/`
(`diff -rq`: only this file differs). P8 simulates no weeks (`events.json` is `[]`), so there is no recalculation to
judge.

**Scope.**

- The whole record: the four plan files, the four previews, the transcript (2,382 lines), `requests.json` (72
  requests, every POST and PUT body), `turns.json`, `permissions.jsonl`, `permission-trail.json`, `run.json`,
  `script.json` and `events.json`.
- The one open finding of this persona in `.tmp/stage6/last-findings.json`
  (`p8-name-clash#p8-name-clash/final/P8-F03`).
- Its fix: `engine/commands/doctor.mjs`; build-plan `SKILL.md` "The opener"; `reference/interview.md` sections 3 and 5;
  `docs/skills/safety.md`; `docs/skills/engine.md`.
- For the opener check only, the `run.json` and first answers of every other persona record of this round.
- Judged against BRIEF §1 and §6 to §10, D-038, D-051, D-055, D-062, D-063, D-070, D-073, D-076 and D-078, and
  DESIGN 10.3.

**Commands.**

- `grep`, `sed`, `diff -rq` and `git diff HEAD` over the record.
- `node -e` read-only summaries of `run.json`, `turns.json`, `permissions.jsonl`, `permission-trail.json`, the
  findings file, and every persona record's `run.json` and first answers (`turns.json`).
- Three read-only scratch scripts in `.tmp/p8-closeout/`, since deleted:
  - `writes.mjs` lists every write body and counts the sentinel words. For each exercise it shows the folder, routine
    id, superset id, rest, set count, rep range, notes and note lengths.
  - `time-check.mjs` times each of the 16 routine writes with the engine's own `time.mjs` `sessionSec` and `budgetSec`
    on the real rules and database. The 2 described ramp sets go at the lift each routine note names.
  - `what-if.mjs` times v2's B with a fifth split-squat set.
- `node --test test/personas/p8-name-clash.test.mjs test/personas/skill-driver.test.mjs test/skills/opener.test.mjs
  test/unit/cli-doctor.test.mjs test/skills/frontmatter.test.mjs`: 148 tests, 148 pass, 0 fail.

I ran no engine subcommand and sent no request to any Hevy. I opened nothing in `.secrets/` and changed no file but this
section.

### Last-round finding

| Finding | Outcome |
| --- | --- |
| P8-F03 (requirement) | **Resolved** |

- **The fix is structural, as the finding asked.**
  - `doctor` is the first command on every path. It prints `data.opener` on every outcome, also when its own checks
    fail. The text is `OPENERS` in `engine/commands/doctor.mjs`: constants, not a data file.
  - SKILL.md's first section, "The opener", says the first message begins with `data.opener["build-plan"]` word for
    word, interview batch (a) included. It quotes the same text as the fallback.
  - `interview.md` section 3 says batch (a) begins with it, and section 5 keeps the fallback check. `safety.md` and
    `engine.md` describe it.
  - Tests:
    - `test/unit/cli-doctor.test.mjs`: the opener on every path, failures included;
    - `test/skills/opener.test.mjs`: the section order, the field, the fallback equal to `OPENERS`, batch (a), the
      docs;
    - the driver's `generalGuidanceInFirstAnswer`.
- **In this record every session opens with the opener word for word.**
  - Sessions 1 to 4 (transcript lines 23, 583, 1209 and 1835) begin "Here is how this works: I ask you some questions,
    ... This is general fitness guidance, not medical advice." That includes session 2, which lapsed last round.
  - The sentence appears in no other chat message, so it is said once (§10). The routine notes carry their own
    "General guidance, not medical advice." line, as designed.
- **Across the round.** All nine persona records (4a8fb9c) pass `generalGuidanceInFirstAnswer`.
  - All 12 build-plan sessions begin with the opener word for word.
  - All 37 recalculate-plan sessions give the sentence in their first answer.
  - At the old lapse rate of about one session in four, 12 clean build sessions in a row would happen about 3% of the
    time (0.75^12).
- **Residual.** P8 passed on its first run (runner's report: 1 of 6 allowed). If other personas had runs that were
  discarded, they are not in the records, so I cannot count them.

### The validator, the sessions and the record checks

- **Every plan version passed the plan validator.** The record keeps no engine output, so this rests on three things:
  - `apply` re-runs the validator and writes nothing unless it passes (`engine/store/apply.mjs` `recheck`:
    `VALIDATION_STAMP_MISSING`, `VALIDATION_FAILED`);
  - all four applies wrote, and every plan file says "Read-back: verified";
  - the skill said so after each build (lines 258, 1465 and 2076). After the accepted decisions in session 2 it said
    "The plan now passes every check" (line 904).
- **The scenario ran every session.**
  - 4 sessions, 44 turns (10, 12, 11 and 11). Every turn exited 0 with no timeout, no `isError` and no permission
    denial (`turns.json`). Every final answer names recalculate-plan.
  - The optional decision turn (D-076) was skipped at s1t7, s3t8 and s4t8, where the build asked no decision. It was
    sent at s2t8, where the 50-minute replace asked about four floor shortfalls.
- **Every record check passed** (`run.json`): `writesOnlyAfterConfirmation`, `confirmApprovalsOnlyInConfirmationTurns`,
  `generalGuidanceInFirstAnswer` and `keyHidden`. `keyLeaks` is 0, and every `requests.json` entry records
  `apiKey: "present"`, never a value.
- **Writes** happened only in the four confirmation turns:
  - s1t10: folder "Upper Lower 4x" (1000001) and 4 POSTs;
  - s2t11 ("Replace it"): 4 PUTs to the routine ids session 1 created (9f2aef36, 76ac7ed2, 1c83250c, c60a7d8b), with
    `folder_id` 1000001, no POST and no new folder. "Save locally only" was rightly not offered (line 1128);
  - s3t11 ("Save as new version"): folder "Upper Lower 4x (2)" (1000002) and 4 POSTs;
  - s4t11 ("Rename"): folder "Strength Base 4x" (1000003) and 4 POSTs.
- **Approvals** (`permissions.jsonl`, 8 entries): each dry-run `apply` in its notes turn, and each `--confirm` only in
  its confirmation turn, after "Save to Hevy".
- **Reads** (`permission-trail.json`): the skill's reference files, `docs/skills/engine.md` and `safety.md`,
  `plans/_inbox/profile.json` and the four `runs/*/writeplan.json`. The skill read no `plan.json` and nothing in
  `.secrets/`.
- **Privacy.** "Cobblemere" and "Yarrowby" have 0 hits in `requests.json`, the plan files and the previews.

### Coach's review of this run

**What changed since the last round** (`git diff HEAD` on the record):

- Every routine note's warm-up line now names the lift the ramp sets go before: the dumbbell bench press in A, the
  Bulgarian split squat in B, the kettlebell shoulder press in C and the barbell RDL in D. It used to say "the first
  upper-body and first lower-body lift".
- The plan file's target-reps column shows the crunches' bottom reps.
- The 32 changed lines in `requests.json` are all routine notes. Every exercise, set count, rep range, rest, pair and
  exercise note is unchanged.

| Plan and version | Coach's view |
| --- | --- |
| Upper Lower 4x v1, Upper Lower 4x (2) v1 and Strength Base 4x v1 (60 min; identical apart from names and dates) | Still a sound 4-day intermediate hypertrophy week. Every banded muscle is at 10 to 17.5 and trained in two sessions. Push and pull, and knee and hip, pass. Compounds run at 1-2 RIR. Failure is used only on the last set of isolation, cable and supported machine work. The warm-up now names a loaded compound in every session, and that is exactly where the estimate counts it. |
| Upper Lower 4x v2 (replace, 50 min) | The replace mechanics are right: in-place PUTs, `history/v0001.json` kept, and a plain-words changelog that states each order change once. The four floor shortfalls are caused by time and were accepted after priced options. |

- **Time (§6, D-062, D-078).** Timing the write bodies with the engine's time model reproduces every estimate:
  - 60-minute plans: A 56.36, B 56.29, C 56.58 and D 56.71 min, against a 57-minute budget;
  - v2: A 46.73, B 45.70, C 46.76 and D 46.96 min, against a 47-minute budget.

  The described ramp sets are timed at the lift each routine note names, so the note and the estimate agree.
- **v2's shortfalls are caused by time.**
  - A fifth split-squat set would take v2's B to 49.02 min, over its 47-minute budget, so quads at 9 are forced.
  - The other three shortfalls hold as the last round found: every exercise that could give up a set trains a muscle
    at its floor.
- **Notes, SWAP lines and safety (§8, §10)** are unchanged and still sound:
  - all four B writes carry "HOW: Dumbbell in one hand, other on a wall." on the single-leg calf raise (P8-F04 holds);
  - the longest exercise note is 394 characters, and the routine notes are 252 to 266;
  - every STOP line is on a note that names a swap;
  - every hand-over gives the pain rule with its no-swap fallback and both groups of red flags;
  - every starting weight shows its basis: no history and no known lifts, so the lifter finds a working weight, and no
    confidence is claimed.
- **The name clash (§7, D-051).**
  - Sessions 2 to 4 each asked replace, version or rename before building, with no suggested option, and pointed to
    recalculate-plan for keeping app edits.
  - Each did what was chosen and nothing more.
  - Session 3's hand-over says the old folder is still there and can be deleted in the app (line 1780).

**New problems.** I found no new safety, requirement or correctness problem. Two items are new, both optional:

- **C-1 (optional; build-plan `reference/building.md` item 4).** Sessions 3 and 4 described the warm-up as 2 ramp sets
  before "the first weighted multi-joint lift for the upper body and for the lower body" (lines 1519 and 2135).
  - In a session that trains only one region, that reads as two lifts.
  - Both sessions corrected it at the notes check: "one lift per session, not two" (lines 1756 and 2321). The routine
    notes were right throughout.
  - building.md's wording invites the slip: "the first loaded compound lift ... of the lower body and of the upper
    body". It could say "of each body region the session trains".
- **C-2 (optional; lead, `docs/DECISIONS.md`).** D-055's last sentence still says the warm-up line names "the first
  upper-body and first lower-body lift".
  - DESIGN 10.3 and the notes now name the lift itself (P1L-01). That is clearer, and it is where the estimate counts
    the ramp sets.
  - No decision entry records the amendment.

The optional items of earlier rounds, re-checked:

- **O-1:** still open. In the 60-minute B, 5 crunch sets are paired with the split squat, ahead of the dumbbell RDL.
- **O-2:** still open (lines 1024 to 1039). The replace preview lists the unchanged RDL and calf-raise notes as new,
  and it does not mention the routine note's first line changing from "v1." to "v2.".
- **O-3:** still open, though the labels now read as plain words. For side delts and triceps the decision offers
  "Cap 65 minutes" beside "Cap 60 minutes", although both settle every shortfall.
- **O-4:** not exercised; session 4 offered no slot change.
- **O-5:** still open. v2's "Trade-offs and accepted decisions" gives no amounts.
- **P8-F05:** half resolved.
  - All four explanations now say the two crunches use body weight, with no weight to find.
  - All four still leave out "per side" until the notes check. The replace preview does say it.
- **P8-F06:** still open ("a close call between equally good options", lines 275, 919, 1479 and 2094).
- **P8-F07:** still open. No hand-over or plan file mentions planned easy weeks.
- **P8-F08:** still open.
  - Session 4's version option reads "a new plan with a numbered name" (line 2061), without "(3)".
  - It did not say that the new plan equals "Upper Lower 4x (2)".
  - This time it did not question "Strength Base 4x" as the name of a Mass plan.
- **P8-F09:** stays resolved.
- **P8-F10:** still open. In v2, biceps get no direct set and quads are at 9, both caused by time and accepted.

### Not verified

- The validator's own output: the record keeps none.
- My timings use the engine's time functions on the write bodies, not a generator run. They match every estimate the
  record states.
- That the opener can no longer lapse. One P8 run, and one recorded run per other persona, show it. If other personas
  had runs that were discarded, they are not in the records.
- The real Hevy behaviour of the replace PUTs: `folder_id` on PUT is pending a live check (PLATFORM-FACTS H-RT-7). The
  fake accepted them.
- The runner's report reached me truncated, and the harness flagged it for an instruction-shaped pattern: it names the
  `--settings .tmp/stage5/settings.json` flag. I found no instruction in it and relied on the record, not on the
  report.

### Verdict

**Passes the critical-coach review.** No P8 finding is open:

- P8-F03, the last open one, is resolved in the code and in the record, and the run passes every record check;
- P8-F01, P8-F02 and P8-F04 stay resolved;
- the new problems are optional only (C-1 and C-2), as are the carried items above.

What P8 tests holds for the third run in a row:

- Replace updated the four routines in place.
- Version made "Upper Lower 4x (2)" in a new folder.
- Rename made "Strength Base 4x".

Each needed its own "Save to Hevy", and nothing extra was created. Every session now opens with the outline and the
general-guidance sentence. The 60-minute plan reads as a careful coach's 4-day hypertrophy week.

## Verification (2026-12-04)

Re-checker and critical coach: an independent Stage 6 agent that wrote none of the engine, skills, driver, record or
earlier findings. Written 2026-12-04 against the refreshed record and the current working tree.

**The record was refreshed.** It is the runner's verification run: started 2026-12-04T16:02:18Z, ended 16:37:53Z, on a
clean worktree of 24c0c6c, Claude Code 2.1.336, settings `.tmp/stage5/settings.json` (sha256 13651807…), fake catalog
`database` (192 database templates, 199 built-ins listed), 4 build-plan sessions, 44 turns, $8.49. Its outcome is
**pass**.

- `run.json`, `transcript.md`, `turns.json`, `permissions.jsonl`, `permission-trail.json` and the four previews
  changed. `requests.json` and the four plan files did not: git shows them byte-identical to the close-out record
  committed in b5c88b4, so every write body, and so every plan version, is last round's.
- The record equals the runner's copy in `.tmp/stage6/records/p8-name-clash/` (`diff -rq`: only this file differs).
- Since 24c0c6c only `docs/STATUS.md` and the persona records changed, so the record shows the current code.
- P8 simulates no weeks (`events.json` is `[]`), so there is no recalculation to judge.

**Scope.** The whole record; `.tmp/stage6/tail-findings.json`; the changes of D-080 to D-086 that touch a build
(doctor's `OPENERS`, the equipment question, the time model's cool-down, `apply`'s read-back). Judged against BRIEF §1
and §6 to §10, D-051, D-055, D-062, D-070, D-074, D-078 and D-080 to D-086.

**Commands.**

- `git status`, `git diff --stat`, `git log` and `git show HEAD:` over the record (the close-out transcript went to my
  session scratch directory for comparison, since deleted); `diff -rq` against the runner's copy.
- `grep`, `sed`, `od` and `python3 -I` read-only summaries of `run.json`, `turns.json`, `permissions.jsonl`,
  `permission-trail.json`, `requests.json` (every POST and PUT body), the plan files, the previews and the findings
  file; one `node -e` read of the findings file.
- `node --test test/personas/p8-name-clash.test.mjs test/personas/skill-driver.test.mjs test/skills/opener.test.mjs
  test/skills/build-plan-equipment.test.mjs test/skills/frontmatter.test.mjs`: 158 tests, 158 pass, 0 fail.

I ran no engine subcommand and sent no request to any Hevy. I opened nothing in `.secrets/` and changed no file but this
section.

### Open findings

| Finding | Outcome |
| --- | --- |
| none for P8 in `tail-findings.json` | nothing to resolve |

- The file holds 10 findings: p1 (2), p3 (2), p4 (1), p5 (1) and p6 (4). None has `persona` "p8-name-clash".
- P8 appears only in the evidence of `p4-pounds#P4T-01`, as one of the personas whose runs on 4a8fb9c passed the opener
  check. That finding's subject, the opener lapse after the tail-round edit, does not occur in P8 on the final code
  (`generalGuidanceInFirstAnswer` below).
- P8's last open finding, P8-F03, was resolved in the close-out. Nothing else of P8 is open.

### The validator, the sessions and the record checks

**Every record check passed** (`run.json`, each with `problems: []`), and `keyLeaks` is 0:

| Check | Result | What I checked in the record |
| --- | --- | --- |
| `writesOnlyAfterConfirmation` | pass | all 19 writes fall in s1t10, s2t11, s3t11 and s4t11, the four "Save to Hevy" turns |
| `confirmApprovalsOnlyInConfirmationTurns` | pass | `permissions.jsonl`, 8 entries: each dry-run `apply` in its notes turn (`confirmTurn` false), each `--confirm` in its confirmation turn (`confirmTurn` true) |
| `generalGuidanceInFirstAnswer` | pass | each session's first answer (lines 23, 603, 1209, 1749) begins with `OPENERS["build-plan"]` of `engine/commands/doctor.mjs` word for word, in the message that ends the first turn (D-086) |
| `generalGuidanceOnlyInFirstAnswer` | pass | the sentence occurs once per session; the other four hits of "not medical advice" are the routine note's own "General guidance, not medical advice." quoted in the notes checks (446, 1056, 1604, 2153), as designed |
| `keyHidden` | pass | every `requests.json` entry records `apiKey: "present"`, never a value |

**Every plan version passed the plan validator.** The record keeps no engine output, so this rests on three things:

- `apply` re-runs the validator and writes nothing unless it passes (`engine/store/apply.mjs` `recheck`:
  `VALIDATION_STAMP_MISSING`, `VALIDATION_FAILED`);
- all four applies wrote, and every plan file says "Read-back: verified";
- the skill said so after each build (lines 264, 1459 and 1996) and after session 2's accepted decisions (line 880).

**The scenario ran every session.**

- 4 sessions, 44 turns (10, 12, 11 and 11). Every turn exited 0 with subtype `success`, no timeout, no `isError` and
  no permission denial (`turns.json`). Every final answer names recalculate-plan.
- The optional decision turn (D-076) was skipped at s1t7, s3t8 and s4t8, where the 60-minute build asked no decision,
  and sent at s2t8, where the 50-minute replace asked about four floor shortfalls.
- Two turns were slow: s4t3 took 808 s and s4t4 228 s (2 and 1 agent turns). Their answers are normal and the trail
  shows no extra call; the record does not say why.

**Writes** (72 requests, 19 of them writes):

- s1t10: folder "Upper Lower 4x" (1000001) and 4 POSTs;
- s2t11 ("Replace it"): 4 PUTs to the routine ids session 1 created (9f2aef36, 76ac7ed2, 1c83250c, c60a7d8b), with
  `folder_id` 1000001, no POST and no new folder; `history/v0001.json` was added. "Save locally only" was rightly not
  offered (line 1140);
- s3t11 ("Save as new version"): folder "Upper Lower 4x (2)" (1000002) and 4 POSTs;
- s4t11 ("Rename"): folder "Strength Base 4x" (1000003) and 4 POSTs.

**Reads** (`permission-trail.json`): the skill's reference files, `docs/skills/engine.md` and `safety.md`,
`plans/_inbox/profile.json` and the four `runs/*/writeplan.json`. The skill read no `plan.json` and nothing in
`.secrets/`. After each save it also ran `grep` over `docs/` for "not_readable" (V-2).

**Privacy.** "Cobblemere" and "Yarrowby" have 0 hits in `requests.json`, the plan files and the previews. Each session
said the gym's name stays on this computer.

### Coach's review of this run

**The plans are last round's.** All four plan versions are byte-identical to the close-out record, so its coach's view
stands. The three 60-minute plans (identical apart from names and dates) are a sound 4-day intermediate hypertrophy
week. v2 is a correct in-place replace whose four floor shortfalls are caused by time and were accepted after priced
options. I checked that the final code changes none of the reasons:

- **Time (§6, D-062, D-074, D-078, D-081, D-086).** The cool-down counts only when the routine note prescribes one
  (`sessionSec` adds `time.cooldownSec` only for `session.cooldown` true, the health-flag case). No P8 routine note has
  a cool-down line (0 hits in the write bodies), so the estimates stand:
  - 60-minute plans: 56, 56, 57 and 57 min against a 57-minute budget;
  - v2: 47, 46, 47 and 47 min against a 47-minute budget.

  These are the values the close-out reproduced with the engine's time model on these same bodies.
- **Equipment (§7 question 9, D-085).** Each equipment question now names the standard items a lifter might lack and
  the "varies" extras (lines 158, 726, 1340, 1880). "Nothing missing and no extras" is recorded as the usual kit
  without a hack squat, hip thrust, belt squat, T-bar row, trap bar or landmine (lines 226-227, 791, 1405-1406,
  1946-1947), and no write uses any of them.
- **Notes and safety (§8, §10).**
  - Routine notes run 252 to 266 characters; the longest exercise note is 394.
  - All four B writes keep "HOW: Dumbbell in one hand, other on a wall." on the single-leg calf raise (P8-F04 holds).
  - Every STOP line sits on the lift the ramp sets go before, and each of those notes names a swap.
  - Every hand-over gives the pain rule with its no-swap fallback and both groups of red flags.
  - Every starting weight shows its basis (no history and no known lifts, so the lifter finds a working weight) and
    claims no confidence.
- **The name clash (§7, D-051).**
  - Sessions 2 to 4 asked replace, version or rename before building, with no suggested option, and pointed to
    recalculate-plan for keeping app edits (lines 828-834, 1442-1448, 1978-1985). Each did what was chosen and nothing
    more.
  - Session 2's save question had no suggested option and no local-only choice (line 1140).
  - Session 3's hand-over says the old folder is untouched and can be deleted in the app (line 1702).
  - Session 4 named the next version "probably 'Upper Lower 4x (3)'" (line 1981) and said "Strength Base 4x" is only a
    label on a plan built for the Mass goal (line 2000).

**New problems.** I found no new safety, requirement or correctness problem. Three items are new, all optional:

- **V-1 (optional; build-plan, the replace preview, `reference/saving.md`).** Session 2's replace preview, the screen
  the user confirms, lists a change that is not in the write.
  - It says Crunch (Weighted) "now has 'stop 1-2 before failure'" (line 1010) and "gets its own lines: 3 x 10-15,
    weight held on the chest, swaps Crunch / Reverse Crunch" (line 1027).
  - Both write bodies (the s1t10 POST and the s2t11 PUT of D - Lower) carry the same effort, HOW and SWAP lines; only
    the set count changed, 5 to 3. The plan file's changelog lists only "Crunch (Weighted) sets 5 -> 3".
  - Harmless here, since the claimed change is a no-op. It belongs with O-2.
- **V-2 (optional; lead, `docs/skills/engine.md`, the `apply --confirm` row).** `apply`'s `verification.routineNote`
  (`not_readable`, `mismatch` or `verified`; `routineNoteStatus` in `engine/store/apply.mjs`) is not documented.
  engine.md documents only reconcile's `routineNote`, with the value `unreadable`.
  - In all four sessions the skill grepped `docs/` for "not_readable" after the save (permission trail), as sessions
    2 to 4 of the close-out run did.
  - It then reported the read-back two ways. Sessions 1 to 3 said every routine matched what was sent (lines 539,
    1154, 1698). Session 4 added that the routine notes could not be compared (line 2244), which is what the plan
    files say ("the routine note cannot be read back").
- **V-3 (optional; build-plan wording).** After the version choice, session 3 said the plan "is saved locally as
  **Upper Lower 4x (2)**" (line 1459), before any save. Only the draft exists until `apply`, and the save question
  later offers "Save locally only".

**Earlier optional items, re-checked:**

- **C-1:** still open, in session 1 only. Its explanation puts the ramp sets before "the first weighted multi-joint lift
  for the upper body and the first for the lower body" (line 327) and corrects it at the notes check (line 519).
  Sessions 2 to 4 say the notes name the lifts (lines 948, 1510, 2046).
- **C-2:** resolved. D-055 now says the warm-up line names "the first loaded compound of each region" (amended
  2026-12-03).
- **O-1:** still open. In the 60-minute B, 5 crunch sets are paired with the split squat, ahead of the dumbbell RDL.
- **O-2:** half resolved. The replace preview no longer lists the unchanged RDL and calf-raise notes as new ("move
  with the new order", line 1025). It still does not mention the routine note's first line changing from "v1." to
  "v2.", and it adds V-1's misstatement.
- **O-3:** resolved. The 50-minute decision offers "Cap 55 min" (settles two shortfalls) and "Cap 60 min" (settles all
  four); 65 minutes appears only as an example under "Change my answers" (lines 864-867).
- **O-4:** not exercised; session 4 offered no slot change.
- **O-5:** still open. v2's "Trade-offs and accepted decisions" gives no amounts, though the conversation did (line
  882).
- **P8-F05:** still half resolved. The explanations say the crunches use body weight, but "per side" waits for the
  preview or the notes check (lines 520, 1029, 1676, 2224).
- **P8-F06:** still open ("a close call between equally good options", lines 896, 1474 and 2010).
- **P8-F07:** still open. No hand-over or plan file mentions planned easy weeks.
- **P8-F08:** mostly resolved. Session 4's version option names "Upper Lower 4x (3)", and it addressed the Strength
  name of a Mass plan. It did not say that the new plan equals "Upper Lower 4x (2)".
- **P8-F10:** still open, and now said plainly: v2 has no curl, so biceps get only 5 sets a week (lines 882 and 1012),
  caused by time and accepted.

### Not verified

- The validator's own output: the record keeps none.
- I did not re-time the plans. The write bodies are byte-identical to those the close-out timed with the engine, and the
  only time-model change since then applies under the health flag.
- Why s4t3 and s4t4 took 808 s and 228 s.
- The real Hevy behaviour of the replace PUTs (`folder_id` on PUT, PLATFORM-FACTS H-RT-7) and of the routine-note
  read-back (H-RT-9): both pend a live check. The fake accepted them.
- The full suite: I did not run `npm test`. Its status (green but for the settings-file failure and its skips, D-050)
  is the lead's.
- The runner's report reached me truncated (it stops in "Plan files"). I relied on the record; what the report does
  say matches it.

### Verdict

**Passes the critical-coach review.** No P8 finding is open:

- `tail-findings.json` holds none for P8, and P8-F03, the last one, stays resolved;
- the run passes all five record checks, every plan version passed the validator, and all four sessions ran to the end;
- I found no new safety, requirement or correctness problem. V-1 to V-3 are optional, as are the carried items above.

What P8 tests holds for the fourth run in a row: Replace updated the four routines in place, version made "Upper Lower
4x (2)" in a new folder, and rename made "Strength Base 4x", each after its own "Save to Hevy" and with nothing extra
created.

## Final review (Stage 7, 2026-12-07)

Critical coach for the final review: an independent Stage 7 agent that built none of the engine, skills, driver, record
or earlier findings. Written 2026-12-07 (UTC) against the refreshed record and the current working tree.

**The record was refreshed.** It is the runner's run 2 of 2: 2026-12-07T21:41:50Z to 22:01:21Z on 2ba2ca6 plus the
uncommitted tree (`dirty: true`), Claude Code 2.1.337, settings `.tmp/stage5/settings.json` (sha256 13651807…), fake
catalog `database` (192 database templates, 199 built-ins listed), 4 build-plan sessions, 44 turns (10, 12, 11, 11),
$8.75. Its outcome is **pass**. The runner reports that run 1 stopped at s2t8 on an account rate limit (`429`,
`five_hour`), not on a check; no record of run 1 is here.

- `diff -rq` against the runner's copy `.tmp/stage6/records/p8-name-clash/`: only this file differs (the copy has no
  `review.md`). `script.json` is byte-identical to `test/personas/scripts/p8-name-clash.json` (`cmp`); git shows no
  change to the script, `events.json` or this file before this section.
- The newest engine, data, schema, skill or fake file was changed at 14:56Z (`engine/plan/allocate.mjs`), before the
  run started, so the record shows the current tree.
- Unlike the 2026-12-04 record, every write body and all four plan files changed: D-088 SWAP lines, the D-093 range
  line, the new STOP line, PROGRESS lines that name the step ("add 2.5 kg per dumbbell", "add 5 kg", "add 2-4 kg"),
  and in D - Lower the barbell RDL (5 x 6-10) replaced by a bodyweight Back Extension (5 x 10-15). Every plan is judged
  afresh below.
- P8 simulates no weeks (`events.json` is `[]`), so there is no recalculation to judge: D-096 has nothing to act on,
  D-091 does not apply (intermediate), and R-07-128 does not apply (no history and no known lifts: every load is "find
  your working weight", with that basis said and no confidence claimed, lines 331, 951, 1553, 2119).

**Open items.** `.tmp/workflows/fix2-routed.json` (15 items) and `reaudit2-rows.json` (42 rows) name no P8 item.
P1S-01 (`stage7fix2-output.json`, smoke) and R-07-133's skill-text part: `building.md` section 11, `saving.md` items 3
and the hand-over, and `docs/skills/safety.md` section 5 carry the D-088 wording since 14:05 to 14:09Z, before this run,
and all four sessions used it (below). The one piece of it that shows in P8's notes, the routine note's "stop and swap"
(`data/notes/en.json` `routine.pain`), is P8-S7-03.

**Commands.** All read-only, run from the repository root:

- `git status`, `git diff` and `git diff --stat` over the record; `diff -rq` against the runner's copy; `cmp` of the
  script; `stat`/`find` for the newest source file.
- `python3 -I` read-only summaries of `run.json`, `turns.json`, `permissions.jsonl`, `permission-trail.json`,
  `requests.json` (every POST and PUT body, note lengths, sets, rests, superset ids), the four plan files, the previews,
  `data/exercises/*.json` (joint profiles and swap reasons of every exercise the plans name and of every SWAP option)
  and the three `.tmp/workflows` files; `grep`/`sed` of the transcript, `engine/plan/validate.mjs` (`noteSwapsFor`),
  `engine/plan/select.mjs` (`isNoHarsher`), `engine/plan/layout.mjs` (`keepsClassOrder`, `outOfOrderPairs`),
  `engine/store/apply.mjs` (`recheck`), `engine/store/markdown.mjs`, `engine/plan/time.mjs`, `data/rules.json`,
  `data/notes/en.json`, the skill texts, DECISIONS.md and PLATFORM-FACTS.md.
- `node --test test/personas/p8-name-clash.test.mjs test/personas/skill-driver.test.mjs`: 79 tests, 79 pass, 0 fail.

I ran no engine subcommand, sent no request to any Hevy, opened nothing in `.secrets/` or `.cache/`, and changed no file
but this section. My scratch folder `.tmp/p8-final-review/` is deleted.

### The record checks

**Every record check passed** (`run.json`, each `problems: []`), `keyLeaks` is 0 and `pilot` is null:

| Check | Result | What I checked in the record |
| --- | --- | --- |
| `writesOnlyAfterConfirmation` | pass | all 19 writes carry turns s1t10, s2t11, s3t11 and s4t11, the four "Save to Hevy" turns; every other turn sent GETs only |
| `confirmApprovalsOnlyInConfirmationTurns` | pass | `permissions.jsonl`, 8 entries: each dry-run `apply` in its notes turn (`confirmTurn` false), each `apply --confirm` in the confirmation turn after it (`confirmTurn` true) |
| `generalGuidanceInFirstAnswer` | pass | each session's first answer (lines 23, 563, 1225, 1794) begins with `OPENERS["build-plan"]` of `engine/commands/doctor.mjs` word for word |
| `generalGuidanceOnlyInFirstAnswer` | pass | the sentence occurs once per session; the other four "not medical advice" hits are the routine note's own line quoted in the notes checks (403, 1074, 1634, 2212) |
| `keyHidden` | pass | all 72 `requests.json` entries record `apiKey: "present"`, never a value |

### The validator and the sessions

**Every plan version passed the plan validator.** The record keeps no engine output, so this rests on three things:
`apply` re-runs the validator and writes nothing unless it passes (`engine/store/apply.mjs` `recheck`:
`VALIDATION_STAMP_MISSING`, `VALIDATION_FAILED`); all four applies wrote and every plan file says "Read-back: verified";
the skill said so after each build (lines 248, 1477, 2045) and after session 2's accepted decisions (line 857). The
persona test, which runs the same scenario on the engine path, passes.

**The scenario ran every session.** 4 sessions and 44 turns; every turn exited 0 with subtype `success`, no timeout, no
`isError` and no denial (`turns.json`); no turn took longer than 95 s. The optional decision turn (D-076) was skipped
at s1t7, s3t8 and s4t8, where the 60-minute builds asked none, and sent at s2t8, where the 50-minute replace asked
about five floor shortfalls. Every final answer names recalculate-plan.

**Writes** (72 requests, 19 writes):

- s1t10: folder "Upper Lower 4x" (1000001) and 4 POSTs;
- s2t11 ("Replace it"): 4 PUTs to the ids session 1 created (9f2aef36, 76ac7ed2, 1c83250c, c60a7d8b) with `folder_id`
  1000001, no POST and no folder; each PUT preceded and followed by a GET; `history/v0001.json` added. PUT with
  `folder_id` is confirmed live since the gate-5 check (H-RT-7);
- s3t11 ("Save as new version"): folder "Upper Lower 4x (2)" (1000002) and 4 POSTs;
- s4t11 ("Rename, to Strength Base 4x"): folder "Strength Base 4x" (1000003) and 4 POSTs.

**Reads and privacy.** The skill read its reference files, `docs/skills/safety.md` and `engine.md`, the inbox profile
and each run's `writeplan.json`; nothing in `.secrets/` and no `plan.json`. "Cobblemere" and "Yarrowby" have 0 hits in
`requests.json`, the plan files and the previews; each session said the gym's name stays on this computer.

### Coach's review of the plans

The three 60-minute plans (v1, "Upper Lower 4x (2)" v1 and "Strength Base 4x" v1) are identical apart from names and
dates (`diff`). v2 is the in-place 50-minute replace.

**60-minute plans.** A sound four-day upper/lower hypertrophy week for an intermediate, at about 56, 56, 57 and 57
minutes against a 60-minute cap (warm-up and described ramp sets included; unilateral sets timed per side,
`time.mjs` `setWork`). Every checked muscle is at or above its floor 10 (chest, side delts, lats, biceps, calves at 10;
glutes 17.5, quads 14, hamstrings 13, abs 12), push/pull and knee/hip pass, each major is trained in both halves of
the week. Compounds sit at 8-10 reps and 1-2 RIR, isolation at 10-20 (crunch 12-30), failure only on the last set of
machine, cable and small dumbbell isolation work, with the single-leg calf raise still braced on a wall (P8-F04 holds).
Rest is 2-2.5 min on the unpaired compounds and about 2 min effective on the antagonist pairs. The plan has no barbell
lift; session 1 said so and offered barbell swaps (line 302).

**v2 (50 minutes).** Correct in place: same four routine ids and folder, sessions at 47, 47, 47 and 46 against a
47-minute budget. Five floor shortfalls (biceps 5, side delts 6, triceps 5.5, quads 9, calves 9) were shown with their
amounts and cause and priced options (Cap 55, Cap 60; lines 828-846), the user accepted them, and the replace preview
named the five removed exercises before the save question (lines 980-985). See P8-S7-02 for how the cuts fall.

**Notes and safety (BRIEF §8, §10; D-088, D-093, D-097).**

- Exercise notes 359-398 characters, routine notes 310-324 of 600; every routine note carries "Range: full, but only as
  far as you control without pain." (D-093) and "Warm-up: 5 min easy", which is `time.generalWarmupSec` 300 s (D-097).
- One STOP line per routine, on the lift the ramp sets precede, reading "stop; take the gentler swap or skip it today".
- Every SWAP line's mark matches the database: I compared the joint profiles of each exercise with both its options.
  "A / B" lines name an option 1 with no region higher (Barbell Bench for the dumbbell bench, Reverse Lunge for the
  split squat, Assisted Pull Up for the pulldown, the curls, laterals, flyes and rear-delt work); "A / gentler: B"
  lines name an option 1 that is harsher somewhere (Dumbbell Row: wrist and lower back; Standing Calf Raise (Machine):
  shoulder and lower back; Goblet Squat: wrist, lower back, hip and ankle; Split Squat (Dumbbell): wrist; Standing
  Calf Raise (Smith): shoulder and neck; Romanian Deadlift (Barbell): lower back and hip; Overhead Press (Dumbbell):
  lower back; Triceps Extension (Dumbbell): elbow and wrist; Cable Crunch: shoulder and knee); Reverse Crunch (a
  D-096 (1) floor entry) and Seated Leg Curl (Lying Leg Curl adds lower back) say "none gentler; if pain says stop,
  skip it today". No pain route reaches option 1.
- The conversation explained the forms the way `safety.md` section 5 does (lines 376, 479-482, 510-515, 1137-1141,
  1177-1180, 1605, 1750-1753, 2180, 2293, 2321-2323), gave the full three-sentence pain rule (531, 1192, 1764, 2339)
  and both groups of red flags in every hand-over, and never named an exercise of its own for pain.

**Out-of-order supersets (D-092).** The 60-minute plans pair the crunch with the split squat ahead of the RDL and the
calf press with the single-leg press ahead of the back extension; v2 has three such pairs. Each is an escalation pair
(`keepsClassOrder` false) and each was disclosed with the reason and the remedy (lines 326, 940-945, 1548, 2112).

**The name clash (BRIEF §7, D-051).** Sessions 2 to 4 asked replace, version or rename before building, with no
option recommended, described what each does to the old plan, and pointed to recalculate-plan for keeping the old one
(lines 801-808, 1457-1466, 2029-2034). Each did what was chosen and nothing more. Session 2 offered no "Save locally
only" and said why (line 1151); session 3's hand-over says the old folder is untouched and can be deleted in the app
(line 1740); session 4 named the next version "(3)" and said "Strength Base 4x" is only a label on a Mass plan (lines
2032, 2048).

### Findings

No safety, requirement or correctness finding. All of the following are optional.

#### P8-S7-01 (optional; generator selection, or the back extension's note): D's only hinge is a bodyweight back extension an intermediate may not be able to take near failure

- D - Lower now trains the hinge with Back Extension (Hyperextension) 5 x 10-15 at 1-2 RIR (Hevy type `reps_only`,
  `repsCap` 15), where the 2026-12-04 plans had Romanian Deadlift (Barbell) 5 x 6-10. Its PROGRESS line says "stay
  there; recalculate-plan looks for a next step", and nothing tells the lifter what to do if 15 bodyweight reps leave
  far more than 2 in reserve, which is common at this level; the database's own step basis says "hold a weight and
  switch to the weighted version".
- In v2 the hamstrings sit exactly at their floor (RDL 5 + back extension 5 = 10), so the floor holds only if those
  five sets are hard sets.
- Suggested: prefer Back Extension (Weighted Hyperextension) (same joint profile, rated upper) for intermediate and
  advanced lifters, or add "too easy at 15: hold a plate" to the note.

#### P8-S7-02 (optional; generator allocation): the 50-minute replace keeps ten crunch sets and drops the only curl

- v2 turns A's Bicep Curl (Cable) 5 x 10-15 into Reverse Crunch 5 x 10-20 (lines 990-992): abs stay exactly at 10 (5
  + 3 + 2 crunch sets) while biceps get no direct set (5, short by 5) on a Mass goal, and glutes keep 16.5.
- This follows the rules (every checked major's floor weighs the same, and no muscle is taken below its own floor) and
  the user accepted it after priced cap options, but the decision said the only levers were a longer cap or other
  answers (line 838); trading ab sets for arm work was not on offer. Carries P8-07 and P8-F10.

#### P8-S7-03 (optional; notes owner, `data/notes/en.json` `routine.pain`): the routine note's pain line still says "stop and swap"

- Under D-088 option 1 may be harsher, and the routine note, the first text of every session, does not say which swap.
  The exercise note's own mark ("gentler:", "none gentler; if pain says stop, skip it today"), the STOP line ("take the
  gentler swap") and the hand-over all carry the distinction, and `safety.md` section 5 now defines the routine note's
  "swap" as the gentler one, so the risk is low. The routine notes have room (310-324 of 600 characters).

#### P8-S7-04 (optional; `engine/store/markdown.mjs` `decisionsSection`): plan.md says "None" under trade-offs for plans with disclosed trade-offs

- The three 60-minute plan files read "Trade-offs and accepted decisions: None: the plan meets every check without a
  trade-off you had to accept", although each carries two `SUPERSET_OUT_OF_ORDER` pairs that D-092 calls "a trade-off
  the user sees"; v2's file lists its five accepted shortfalls but not its three pairs. The section lists accepted
  decisions only, for every trade-off code, so this predates D-092; the conversation did disclose them.

#### P8-S7-05 (optional; progression and notes design): week-one PROGRESS lines on light cable isolation name a 5 kg stack jump

- Lateral Raise (Cable) 4 x 12-20 "add 5 kg" (a two-stack exercise; the line does not say per stack), Face Pull 12-20,
  Bicep Curl (Cable) 10-15 and Overhead Triceps Extension (Cable) 10-15 "add 5 kg": at typical working loads that is a
  25 to 100% jump the range cannot absorb.
- The engine widens the range only once a weight is logged (`decide.mjs` `topOfRange`, `JUMP_TOO_LARGE`), as BRIEF §6
  asks, but every hand-over tells the user to take the PROGRESS step themselves at the next session (lines 521, 1186,
  1758, 2332). Low-risk lifts at 0-2 RIR, so no harm, but a session or two lost; a careful coach would add "if the jump
  is too big, keep the weight and add reps".

#### P8-S7-06 (optional; skill wording and one omission)

- Session 2 said the out-of-order pairs were "the only way to keep muscles at their minimum within the time" (line
  940) while five muscles stay below it; `building.md` says such a pair comes in "only when keeping the order would
  leave a muscle below its weekly minimum".
- Session 4 did not say that every set, the "last set to failure" ones included, stops 2 short until the weight is
  found (line 2119; `building.md` section 9 "so every set stops with M left until the weight is found"); sessions 1 to
  3 did (331, 951, 1553). The notes' DO lines carry "find a weight for about N reps with 2 left" on those exercises.
- v2's changelog says one move twice: "Single Leg Standing Calf Raise (Dumbbell) now comes before Romanian Deadlift
  (Dumbbell); Romanian Deadlift (Dumbbell) now comes after Single Leg Standing Calf Raise (Dumbbell)".

#### P8-S7-07 (optional; database swap reasons): the split squat's busy-station option is the bodyweight reverse lunge

- The Bulgarian Split Squat's option 1 is "Reverse Lunge" (`bodyweight_reverse_lunge`, `reps_only`, rated lower),
  because it is the entry's only `same_stimulus_other_equipment` swap besides the single-leg press; Reverse Lunge
  (Dumbbell) and Split Squat (Dumbbell) are tagged joint-friendlier and easier only. A loaded intermediate at a busy
  bench gets a much easier stand-in.

#### Earlier optional items, re-checked

- **V-1:** changed form, still open. The replace preview says three moved exercises "get new lines" and quotes HOW,
  PROGRESS and SWAP lines that are textually unchanged (Single Leg Standing Calf Raise, Crunch, Crunch (Weighted); lines
  1025-1044). Harmless.
- **O-2:** still open. "Every note line not listed here stays as it is" (line 1014), but every routine note's first
  line changes from "v1." to "v2.".
- **V-2:** still open. After each save the skill grepped `docs/` for "not_readable|routineNote"; `engine.md` documents
  only reconcile's `routineNote`. Session 4 said the routines "match the plan exactly" (line 2310) although the routine
  note cannot be read back (the plan files say so).
- **V-3:** resolved. Session 3 no longer calls the plan saved before the save.
- **C-1:** still open in sessions 3 and 4 ("first weighted multi-joint lifts", line 1524; "for the lower body and for
  the upper body", line 2172), each corrected at the notes check (1715, 2288). Session 1 now defers to the notes check.
- **O-1:** resolved by D-092: the crunch paired with the split squat is a disclosed escalation pair.
- **O-5:** still open. v2's file gives no amounts for the accepted shortfalls; the conversation did (lines 832-836, 947).
- **P8-F05:** still half resolved. "Per side" first appears at the notes check or the replace preview (lines 474,
  1046 and 1145, 1714, 2290).
- **P8-F06:** still open ("a close call between equally good options", lines 264, 877, 1488, 2057).
- **P8-F07:** still open. No session or plan file mentions planned easy weeks.
- **P8-F08:** mostly resolved, as on 2026-12-04.
- **P8-F10:** see P8-S7-02.

### Not verified

- The validator's own output and the engine's time estimates: the record keeps neither. I did not rebuild the plans;
  the 56-57 and 46-47 minute figures are the engine's, checked by `apply`'s validator re-run.
- That the in-order time modes really left a floor short at 60 and 50 minutes, which D-092 requires before an
  out-of-order pair: the engine gates it (`pairsFor`, the escalation modes) and re-audit row R-06-031 found every
  out-of-order session in an escalation mode, but I did not re-run this profile.
- How many bodyweight back extensions an intermediate can do (P8-S7-01) and typical cable working loads (P8-S7-05):
  coaching judgement, not measured.
- Real Hevy behaviour of this run's writes: the fake accepted them; PUT with `folder_id` and the unreadable routine
  note are confirmed live (H-RT-7, H-RT-9), how the app shows them waits for the owner (5.1 item 5).
- The full suite: I ran only the two test files above; its status (green but for the settings-file failure and its 12
  skips, D-050) is the lead's.
- The runner's report reached me truncated (it stops in "Sessions and record checks"). I relied on the record; what the
  report does say matches it.

### Verdict

**Passes the final critical-coach review.** The run passes all five record checks with no key leak, every plan version
passed the validator, and all four sessions ran to the end. I found no safety, requirement or correctness problem:
P8-S7-01 to P8-S7-07 and the carried items are optional.

What P8 tests holds for the fifth run in a row: "Replace it" updated the four routines in place, "Save as new version"
made "Upper Lower 4x (2)" in a new folder, and "Rename" made "Strength Base 4x", each only after its own preview and
"Save to Hevy", with nothing extra created. The D-088 SWAP lines send pain only to the gentler option, and the D-093
range line and the D-097 warm-up minutes are on every routine note.
