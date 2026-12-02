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
