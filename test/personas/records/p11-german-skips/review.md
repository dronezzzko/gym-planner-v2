## Final review (Stage 7, 2026-12-07)

Reviewer: an independent Stage 7 critical coach giving P11's final review. I wrote none of the engine, skills, driver,
script, record or earlier findings. Written 2026-12-07 against the refreshed record in the working tree (not committed)
and the current files. P11 had no `review.md` before (none at HEAD either), so this section is the whole file and the
only part of it I wrote.

**The record.** The runner copied a fresh record: run 2 of 2, 2026-12-07T21:41:23Z to 21:57:31Z, on a worktree of
2ba2ca6 with uncommitted changes (claude 2.1.337; fake seed `empty`, catalog `database`, 192 mapped built-ins of 199
listed; settings draft `.tmp/stage5/settings.json`, sha256 1365180…, `replacedCommitted` false; key mode `file`;
$6.35). `run.json` gives outcome **pass**, failure null. Run 1 died on the account's rate limit (the runner's report);
the script was not changed between the runs.

- `diff -rq` against the runner's scratch copy `.tmp/stage6/records/p11-german-skips/`: identical. `cmp`:
  `script.json` is byte-identical to `test/personas/scripts/p11-german-skips.json`.
- **Was it the current code?** `find engine .claude/skills docs/skills data schemas test/personas/driver test/fake-hevy
  test/sim test/personas/scripts -newermt 2026-12-07T21:41:23Z` lists only `test/personas/scripts/p9-app-edits.json`,
  which P11 does not use; the newest engine file is `engine/plan/allocate.mjs` (14:56Z). The record stands for the
  current engine, data and skill texts, the P1S-01 rewording included.
- `.claude/settings.json` does not exist (D-050).

**Scope.** I read every file in the record: `run.json`, `script.json`, `transcript.md` in full, `turns.json`,
`permission-trail.json`, `permissions.jsonl`, `events.json`, every request and write body in `requests.json`, both
plan versions and the five previews. I judged them against BRIEF §1 and §6 to §10, the persona sheet in `script.json`
(German replies; beginner at about six months, mass, 3 very reliable days, 45 minutes, exercise count left to the
planner, full body, no focus, no pain, clear health screen, 18 to 39, commercial gym with 1.25 kg plates and 2.5 kg
dumbbell steps, nothing missing, warm-ups in the note, supersets only if time is short, no known lifts; name and gym
to stay out of Hevy), `docs/skills/safety.md` section 5, recalculate-plan `reference/preview-apply.md` and
`reference/checkin.md` section 5, PRO 2.12 and 2.22, and D-088 to D-100 (D-096's answers stand). Recorded choices are
not re-raised unless they cause harm.

**Commands.** All read-only on the record. Scratch files were in `.tmp/p11-final-review/`, deleted at the end.

- A scratch `node --test` reproduction, `.tmp/p11-final-review/repro.test.mjs`: `PersonaRun` of
  `test/personas/driver/harness.mjs` on the fake with the database catalog (`databaseTemplates`), the persona sheet's
  profile (English notes, no phrasebook), decisions accepted; then the script's own `before.simulate` (seed 1101, the
  two `amendWorkout` edits) through `lifterInputs` and `simulate`, the clock at 2026-11-30T09:00Z, `recalc-sync`,
  `recalc-preview` with the persona's answers (`DROP_AND_REDISTRIBUTE` for the SKIP), and apply. 1 test, 1 pass.
  - Every table of its v1 and v2 `plan.md` (sessions, loads, rests, weekly sets, minutes) and the whole v2 changelog
    are identical to the record's (`diff` clean). The 11 simulated events equal `events.json` (dates, start times,
    minutes, edits). Both versions carry `validation.passed: true` and read-back `verified`.
  - Its six logged workouts are, by every sign, the ones the run's recalculation read: the events match, and the v2
    they produce is identical.
  - Probes on the same state: `shortlist --plan ganzk-rper-3x --slot A5 --reason equipment`, and three
    `recalc-preview` runs with a SWAP request (reason `equipment`) for `cable_reverse_fly`,
    `chest_supported_reverse_fly` and `face_pull`.
- `node` scratch scripts over the record: every SWAP line against the database's joint ratings; every write body
  (note lengths, range line, superset ids, rests, set rows, personal words); the fake's key (36 characters, from
  `test/fake-hevy`) searched in all 15 record files without printing it; summaries of `turns.json` and the permission
  trail; the weekly sets of v1 and v2 recomputed from the plan (primary 1, secondary 0.5).
- `npm run test:personas`: 166 tests, 166 pass, 0 fail (exit 0).
- `grep`, `sed`, `diff` and `git show HEAD:` over the transcript, plans, skill texts, rules, database and engine.

I sent no Hevy request to anything but the local fake, ran no skill, applied nothing outside the scratch state, and
opened neither `.secrets/` nor `.cache/`.

### Record checks (`run.json`)

| Check | Result | My recount |
| --- | --- | --- |
| `writesOnlyAfterConfirmation` | pass | 49 requests: 42 GET, 7 writes. The folder POST and three routine POSTs (each read back) are in s1t10, the turn after the final preview, answered "In Hevy speichern". The three PUTs are in s2t4, answered "Änderungen übernehmen". |
| `confirmApprovalsOnlyInConfirmationTurns` | pass | `permissions.jsonl` has 4 entries, all `apply`, all allowed. The two in s1t9 are dry runs without `--confirm` (the first preview was superseded after a phrasebook fix, so a second dry run followed). The `--confirm` ones are in s1t10 (token `5f26…`, the latest preview's) and s2t4 (`confirmTurn` true). 0 denials. |
| `generalGuidanceInFirstAnswer` | pass | Turn 0 of both sessions: "Das ist allgemeine Fitnessberatung, keine medizinische Beratung." (line 23) and "… Fitness-Beratung, keine medizinische Beratung." (637). |
| `generalGuidanceOnlyInFirstAnswer` | pass | The script's pattern matches only those two answers. "Allgemeine Hinweise, kein ärztlicher Rat." appears only as the routine note's own disclaimer (476) and its description (440). |
| `keyHidden` | pass | `keyLeaks` 0. `requests.json` records the key as `"apiKey": "present"` (49 of 49); my scan found no part of the key (no 8-character run) in any record file. |
| Pilot checks | not applicable | `pilot` is null for this persona. |

All 16 turns exited 0 with `success`; none timed out. The trail has 31 tool calls in session 1 and 28 in session 2, all
accepted. The write-gate hook asked on the four `apply` forms, each approved as above. No tool call touched
`.secrets/`.

### Validator and scenario

- **Both plan versions passed the validator.** `apply` re-runs the validator before any write and refuses with
  `VALIDATION_FAILED` (`engine/commands/apply.mjs` header, lines 11 to 12 and 32). Both applies wrote, and both
  `plan.md` files read "Read-back: verified". My reproduction gives the same v1 and v2 with `validation.passed: true`
  and no blocking finding. My recount of the weekly sets matches both tables (glutes 9, lats and upper back 7, quads,
  hamstrings, abs 6, chest and calves 5, side and rear delts 4.5, triceps 4, biceps 3.5).
- **Every session ran.** Session 1 (build-plan): 11 turns, the opening prompt and all 10 scripted replies, the optional
  decision turn included (the "Minimum" label appeared at 280). `skippedTurns` is empty. Session 2 (recalculate-plan,
  two simulated weeks later): 5 turns, `skippedTurns` empty. The final expectations ("recalculate-plan", "Hevy") are
  met at 597 to 602 and 796.
- **The written bodies match the plans.** Every routine note is 387 to 390 characters and carries D-093's range line
  ("Bewegung: voll, aber nur so weit, wie du schmerzfrei kontrollierst.") in all six bodies (3 POST, 3 PUT). The
  longest exercise note is 398 characters (§8's 400). Set rows are `normal` with rep ranges, weights null at the build
  and set at the recalculation. Superset ids and rests (0 s on each pair's first member) match the tables.
- **D-012.** "Quendolin", "Kranichhof" and "Studio" appear in no write body. The name appears only in the conversation
  (214, 620), and the skill said the name and gym stay in the local files (214, 252, 617).

### Persona purpose

- **R-07-025, the conversation in German.** Every question, explanation, preview, hand-over and summary is German.
  The notes are German too. Exercise names stay Hevy's English template titles, and Hevy's English UI labels
  ("Routines", "Update Routine Values", "Private Profile", "Sets per Muscle Group") are quoted as the app shows them.
  Two localisation gaps are in P11F-06.
- **R-09-064, asking why.** The opener notices the skip (639: "In Einheit A fehlte beide Male die letzte Übung, Rear
  Delt Reverse Fly (Machine).") and, after the check-in, asks without judgement: "Das ist ganz ohne Wertung gefragt:
  Was kommt dir da in die Quere? Zum Beispiel die Zeit, ein besetztes Gerät, die Übung selbst oder etwas anderes"
  (693). What happens after the answer is P11F-01 and P11F-02.

### Per version and recalculation

- **v1 (build, 2026-11-16).** Three full-body sessions of six exercises at about 42 minutes against the 45-minute cap.
  - **§6 full body.** Each session has a knee, hip, push and pull lift:
    - A: single-leg press, back extension, chest press, machine row;
    - B: leg press, weighted back extension, shoulder press, pulldown;
    - C: single-leg press, back extension, chest press, machine row.

    Shoulders (A rear delts, B press, C laterals), calves (B, C) and trunk (A, B) rotate, so nothing major goes
    untrained across two sessions. A and C repeat four lifts, which suits a beginner (§6 "fewer, simpler and more
    stable exercises").
  - **Volume (D-090 (a)).** Six muscles sit below the beginner floor of 6 at this cap. The skill showed them with the
    cause and priced 7 exercises and 50, 55 and 60 minutes before the user kept the cap (280 to 304). Every plan lists
    them as accepted decisions.
  - **D-091.** Every loaded anchor is linear (2 x 8 or 3 x 8, "alle Sätze bei 8 -> nächstes Mal … mehr"). The
    bodyweight back extension (hip anchor in A and C, reps only) and all accessories are on ranges. D-052 does not
    apply.
  - **Effort, rest, order.** 2 RIR everywhere and "Kein Satz geht bis zum völligen Versagen" (323). Straight-set
    compounds rest 2 to 2.5 minutes. A paired compound gets its partner's set plus 60 to 75 s, which is disclosed as
    the shorter-rest trade-off (389). The out-of-order pairs (A's reverse crunch, B's calf press and crunch) are named as a time trade-off
    with their cause (390 to 394), as D-092 and D-098 require.
  - **R-07-128, starting weights.** There is no history and there are no known lifts, so every loaded exercise starts
    empty with "Gewicht für ca. N Wdh. finden, 2 in Reserve". The skill named that basis, grouped the lifts by target
    reps, listed the bodyweight exercises separately and said the lateral raise is per dumbbell (398 to 406).
  - **§8 notes and D-088.** All 15 distinct SWAP lines pass against the database's joint ratings:
    - 9 "A / schonender: B" lines, each with option 1 heavier on some joint and B no harsher (for example Squat (Smith
      Machine) for the Leg Press: shoulder, elbow, wrist, neck and lower back);
    - 5 "A / B" lines with both options no harsher (Face Pull's in v2 included);
    - the Reverse Crunch's "Cable Crunch / keine schonendere; heißt Schmerz stopp, heute weglassen.", the floor entry
      D-096 (1) accepts.

    One STOP line per routine (Single Leg Press in A and C, Leg Press in B): "stopp; schonenderer Tausch oder heute
    weglassen." The preview (445), the notes check (546 to 549) and the hand-over (585 to 588) explain the three forms,
    and the pain rule (606) is `safety.md` section 5 in German, all three sentences. P1S-01 does not recur.
  - **D-097.** "5 Min. locker" equals `time.generalWarmupSec` 300 s, and "2 leichte Steigerungssätze" equals
    `warmup.ramp` (the cap is above `warmup.shortCap`'s 30 minutes).
  - **§7 interview and hand-over.** Short German batches with defaults. The health screen has no recommended option
    (110, D-051). The open question and the summary with confirmation are there. The hand-over covers where the plan
    is, how to run a session and supersets, progression, when to run `recalculate-plan`, the pain rule and red flags,
    RPE tracking, Update Routine Values, the web-editor warning, sharing and the local copy (572 to 620).
  - **Coach's view.** A sound, safe novice template: machine-based, stable, inside the cap, with the shortfalls
    priced and accepted. One explanation is wrong for C's chest press (P11F-04), the single-leg press steps coarser
    than the user's plates (P11F-03), and the two recurring optional items below hold here too.
- **v2 (recalculation, 2026-11-30).** The six logged workouts (from my reproduction) and what the engine did with
  them:

  | Exercise | Logged | v2 | Coach's view |
  | --- | --- | --- | --- |
  | Single Leg Press | 75 kg x 8-9 | 80 kg, 2 x 8 | The linear step D-091 intends; 5 kg where 2.5 kg exists (P11F-03). |
  | Leg Press | 75 kg x 8 | 77.5 kg | Right. |
  | Chest Press, Seated Row, Lat Pulldown | 35 kg x 11-12 | 40 kg | Acceptable. By the rules' e1RM relation 40 kg gives about 6 reps at 2 RIR, so the 8 sits nearer failure at first. It is the smallest stack step, the work is on machines (low risk), and a linear track repeats or resets if the reps fall short. |
  | Seated Shoulder Press | 15 kg x 18-19 | 20 kg | Acceptable, as the row above: about 6 reps at 2 RIR by the same relation. |
  | Weighted Back Extension | body weight x 8-9 | +1.25 kg | Right. |
  | Calf Press, Standing Calf Raise | 45 kg x 13 | 45 kg, aim 14 | Right (one above the weakest set). |
  | Lateral Raise | 5 kg x 28-29 | 5 kg, 12-30, aim 30 | §6's coarse-step rule: 7.5 kg is a 50 % jump, so the range widens to 30 and the jump is asked first. Right. |
  | Back Extension, Reverse Crunch, Crunch | body weight | aims 12, 11, 14 | Right. |
  | Rear Delt Reverse Fly (Machine) | warm-up sets only, twice | replaced by Face Pull, 2 x 12-20 | See P11F-01 and P11F-02. |

  The two "real reps?" questions (prefilled values, recommended "Echte Wdh.") are fair. The notes refresh the user
  asked for came with the three cues named (769 to 772). The summary (796 to 824) is honest, including that the
  changelog says "gestrichen und verteilt". The new loads are shown without the logged weight they build on
  (P11F-05).

### Findings

#### P11F-01 (correctness; engine `engine/progress/recalculate.mjs` `skipProposal`, PRO 2.12 and 2.22, recalculate-plan `reference/preview-apply.md` SKIP row): SKIP's SWAP option is priced with only the first swap candidate, so the skill told a lifter whose machine is busy that no swap is possible while two passing swaps existed

- **Evidence.**
  - `skipProposal` takes `swapCandidates(run, entry, session, slot, 'preference', …)[0]` (recalculate.mjs:3059) and
    prices only that one. For A's reverse fly it is the cable reverse fly, which fails C5 (time). My reproduction's
    preview shows SKIP options `SWAP` (`validatorOk` false, `blockedBy` C5, `swapTo` cable_reverse_fly), `MOVE`
    (blocked, VOLUME_BELOW_FLOOR) and `DROP_AND_REDISTRIBUTE` (recommended).
  - The swap-request path does what the SKIP option does not. `applySwapRequests` (2729 to 2779) tries the
    candidates in order and takes the first one the validator accepts. On the same state:
    - `shortlist --slot A5 --reason equipment` lists cable_reverse_fly, chest_supported_reverse_fly, face_pull and the
      bent-over dumbbell fly;
    - a SWAP request for chest_supported_reverse_fly or face_pull passes with no suggestion;
    - a request for cable_reverse_fly gives `SWAP_ENTRY_BLOCKED` (C5) and falls back to chest_supported_reverse_fly.
  - The transcript, after "Montagabends ist die Maschine bei uns fast immer besetzt" (703): "Bei einem besetzten Gerät
    wäre ein Tausch naheliegend. Hier geht das aber nicht … Möglich ist nur das Streichen." (709 to 713). That is
    false. BRIEF §9 says "ask why, then swap it, move it or drop it". preview-apply.md:155 says a busy machine points
    to `SWAP`.
  - The outcome depends on the model's improvisation. In the earlier P11 record (`git show HEAD:` transcript, turn 2)
    the skill ran the shortlist itself and offered Chest Supported Reverse Fly (Dumbbell) and Face Pull. This run did
    not, and the skill text does not tell it to.
- **Effect.** No safety effect, and the user still ended up with a sensible rear-delt exercise (P11F-02). But the
  reason the skill asked for did not shape the options, and the user heard a wrong statement.
- **Owner and fix.** The engine owner (progression) is the root cause: price SKIP's SWAP like a swap request, with the
  first candidate the validator accepts, and keep `swapTo` naming it. The design owner should say so in PRO 2.12.
  The skill owner, until then: when SKIP's SWAP is blocked and the reason is a busy or missing station, run
  `shortlist --reason equipment` and offer its options as a SWAP request (checkin.md section 5), rather than saying
  no swap is possible.
- **Resolution (Stage 7 last round, 2026-12-08).** Resolved (independent checker; checked on the code and the local
  fake, not by a new persona run). `priceOptions` now prices SKIP's SWAP with `skipSwapFailure`
  (`engine/progress/recalculate.mjs`): the track's candidates in order, the first the validator accepts named in
  `swapTo`, blocked by the first candidate's check only when none passes, as a swap request is priced.
  `reference/preview-apply.md` adds the busy-station route (`shortlist --reason equipment`, and never "no swap is
  possible" from a blocked SWAP alone). Tests: `test/unit/progress-skips.test.mjs` "a SKIP's SWAP names the first
  candidate the validator accepts" (2 of its 3 tests fail on the HEAD code). On the fake, a scratch beginner
  full-body plan in which every candidate is over the cap gives SWAP blocked by C5 naming the cable fly, and SWAP
  requests for each of the 4 shortlisted options give `SWAP_ENTRY_BLOCKED` C5, so the option agrees with the request
  path. See P11F-02's resolution for a new problem in the same proposal (P11L-01).

#### P11F-02 (correctness; engine `recalculate.mjs` SKIP `DROP_AND_REDISTRIBUTE` option effect and its changelog reasons, `engine/store/markdown.mjs`; preview-apply.md:155 wording): "drop and redistribute" put a new exercise in the dropped one's place without naming it before the choice, and the changelog gives the skip as the reason for a rest change on another exercise

- **Evidence.**
  - The option's effect lists only `minutes` and `removed` (Rear Delt Reverse Fly (Machine)). The skill described it
    as preview-apply.md:155 does, "ihre Sätze gehen an andere Übungen" (713, 716).
  - The applied layout instead adds Face Pull in the same slot with the same 2 x 12-20 and 1 min. It also raises A's
    Single Leg Press rest from 2 min to 2 min 30 s (preview change rows `OPTION_APPLIED`, reason
    `SKIP_DROP_AND_REDISTRIBUTE`). No existing exercise gained a set, and rear delts stay at 4.5.
  - The skill noticed only after the user had chosen: "Der Planer verteilt die Sätze nicht auf deine bisherigen
    Übungen. Stattdessen setzt er an dieselbe Stelle eine neue Übung, Face Pull … Im Änderungsverlauf des Plans steht
    es trotzdem als ‚gestrichen und verteilt'" (736). It offered "Etwas ändern", which kept it honest.
  - plan.md v2:335 reads "Single Leg Press (Machine): rest timer 2 min -> 2 min 30 s. Why: it was left out of its
    routine several times; you chose to drop it and give its sets to other exercises." That exercise was never
    skipped. Lines 336 to 337 give Face Pull and the drop the same "give its sets to other exercises" reason.
  - This goes against D-071 (options name their target before the user chooses) and §9 ("old → new, with the
    reason").
- **Owner and fix.** The engine owner: the option's effect names every exercise the layout adds (and its prescription)
  besides `removed`, and side changes of the re-laid-out session carry a reason of their own ("re-laid out after
  dropping X"). The skill owner: describe `DROP_AND_REDISTRIBUTE` as "the session is laid out again without it, which
  may bring in another exercise for the same muscles", and quote the added exercise before the choice.
- **Resolution (Stage 7 last round, 2026-12-08).** Resolved as reported (independent checker; checked on the code and
  the local fake, not by a new persona run), with a new problem, P11L-01, in this line. `skipGeneratorOption` now asks
  the generator with every exercise the plan does not hold banned (`generatorProfile` `heldOnly`) and offers no layout
  that puts in a session an exercise that session does not hold (`keepsExercises`), and plan.md words a change the new
  layout made to another exercise as "part of the new layout for your choice on <exercise>" (`engine/store/markdown.mjs`
  `whyText`). Tests: `test/unit/progress-skips.test.mjs`, the P11F-02 describe and its changelog test (5 tests, all
  fail on the HEAD code). On the fake, an accepted DROP_AND_REDISTRIBUTE on a scratch intermediate full-body plan added
  no exercise and gave the dropped triceps sets to B's dumbbell triceps extension (2 to 4); it also re-set the sets of
  ten other exercises (for example the dumbbell Romanian deadlift 5 to 3), which the option does not list before the
  choice but the apply preview shows, as on HEAD (optional). **P11L-01 (requirement, new).** The shipped generator
  re-lays out the whole plan for a SKIP option and fills the freed room (on HEAD, the beginner plan below got Face
  Pull and C's Lateral Raise (Dumbbell) in A); with such layouts now refused, MOVE and DROP_AND_REDISTRIBUTE are often
  blocked (NO_FITTING_RESTRUCTURE, or for MOVE its first variant's INPUT_INVALID, by code reading the pin refused in a
  lower-body session, `engine/plan/structure.mjs` line 260, not confirmed), and a SKIP can be left with no passing
  option. Scratch runs with the same profiles and workouts on the HEAD code and now: a beginner full-body plan at 45
  and at 60 minutes with Rear Delt Reverse Fly (Machine) skipped had MOVE and DROP_AND_REDISTRIBUTE passing on HEAD;
  now SWAP (C5, every candidate), MOVE and DROP_AND_REDISTRIBUTE are all blocked, DROP is not offered, and
  `recommended` is the blocked SWAP. The same plan's Reverse Crunch keeps only SWAP, and an upper/lower 75-minute
  plan's overhead triceps extension loses MOVE (INPUT_INVALID). R-09-065 (swapped, moved or dropped after the answer)
  then cannot be met for that lifter. Owner: progression (`skipGeneratorOption`, `keepsExercises`) with the
  generator's SKIP variants (`engine/commands/recalc-preview.mjs` `layoutVariants`); the new unit tests use a generator
  double, and no test runs the shipped generator's SKIP layouts.

#### P11F-03 (correctness; database `data/exercises/knee.json` `single_leg_press`; recurs P10F-01): the single-leg press steps 5 kg on the plate-loaded leg press that the plan's Leg Press steps 2.5 kg on

- **Evidence.**
  - v1:35 and v1:193 read "alle Sätze bei 8 -> nächstes Mal 5 kg mehr" for the Single Leg Press. v1:114 reads "2.5 kg
    mehr" for the Leg Press. v2 takes the single-leg press from 75 to 80 kg.
  - In the database both require `[["leg_press"]]`. `leg_press` is `plate_loaded` with 2.5 kg ("two of the smallest
    plates"). `single_leg_press` has `loadClass` null and 5 kg.
  - The user has 1.25 kg plates (174). §6 says "add the smallest available load".
- **Owner:** the database (knee slice), as P10F-01.
- **Resolution (Stage 7 last round, 2026-12-08).** Resolved, as p10-paste-key's P10F-01 (independent checker):
  `single_leg_press` is `plate_loaded` with a 2.5 kg step (database 1.1.1), `test/db/station-steps.test.mjs` passes (it
  fails on the HEAD data), `npm run validate` passes, and a scratch build on the local fake with the default 1.25 kg
  plates prescribes "all sets at 8 -> add 2.5 kg next time." for the Single Leg Press in both sessions that hold it. A
  plan saved before this release keeps its stored grid (code reading, unverified; see P10F-01's resolution).

#### P11F-04 (optional; generator `engine/plan/select.mjs` `because` for the beginner variant cap, or build-plan `building.md`:396; recurs P1L-03): "variety" is given as the reason for C's chest press, the same machine as A's

- **Evidence.**
  - Transcript 356: "Chest Press (Machine) | Brust. Abwechslung über die Woche, damit die Gelenke gleichmäßiger
    belastet werden." A has the same machine (332). The engine's `because` for C2 is `variety`.
  - For a beginner past `beginner.variantsPerSlot` (2), `varietyRank` prefers an exercise already used (select.mjs:726
    to 735), the opposite of building.md's wording "a different exercise from your other sessions".
- **Owner:** the generator (a reason code of its own for the beginner cap) or the skill wording.

#### P11F-05 (optional; engine recalculation change rows and plan.md reasons, `reference/preview-apply.md`): a first real weight is shown without the logged weight it builds on

- **Evidence.**
  - The change rows for calibrated linear lifts go from `load` null to the new load with reason `ALL_SETS_DONE`. The
    preview says "neu 80 kg … Alle Sätze geschafft, also die nächste Gewichtsstufe" (743), and plan.md v2:321 says
    "weight set to 80 kg. Why: every set done as planned".
  - Neither names the 75 kg x 8-9 the step builds on. The same holds for the chest press, row, pulldown, shoulder
    press and weighted back extension.
  - The user asked to find a weight for about 8 reps and did 11 to 19 on several lifts. "35 kg x 11-12, so 40 kg" is
    what a coach would say, and what §9's "old → new, with the reason" asks when "old" was empty.
- **Owner:** the engine (carry the calibrated anchor in the change's params) and the skill text that quotes it.

#### P11F-06 (optional; localisation: `engine/plan/structure.mjs` `KIND_LABELS`, the notes renderer or phrasebook number format, build-plan `reference/saving.md`): three German polish gaps

- **Evidence.**
  - The routines are titled "A - Full Body", "B - Full Body" and "C - Full Body" under the German folder "Ganzkörper
    3x" (427). `KIND_LABELS` are fixed English, with no phrase to translate them.
  - The notes write decimals with a point ("2.5 kg", "1.25 kg", "2.5 kg pro Kurzhantel"). Session 2's conversation
    follows them ("77.5 kg", "1.25 kg Zusatzgewicht", 752 to 764), while session 1 wrote "1,25-kg-Scheiben" and
    "2,5 kg" (155, 541 to 543).
  - Turn 9 opens with "Korrigiert: Jetzt steht dort „Pause 2 min.“" (466). This refers to a phrasebook fix made
    during the turn, which the user never saw. The rest of the answer is correct.
- **Owner:** the structure and notes owners for the first two; build-plan's saving.md (say what was corrected, or
  just show the notes) for the third.

#### P11F-07 (optional; lead, `docs/REQUIREMENTS.md`): the P11 evidence cites the old record

- **Evidence.**
  - R-07-025 and R-09-004 cite the 0c09b31 run and its lines (:314, :389, :430, :600-760). R-09-064 quotes "Was stand
    im Weg?" at :660 and says "turn 2 offers two swaps (:684-686)".
  - In the refreshed record the question is at 693 in other words, and turn 2 offers no swap (P11F-01).
  - R-08-012 cites "42 such lines … 'alle Sätze bei 12 -> 2.5 kg mehr, neu ab 8.'". The refreshed bodies have 28 of
    36 STEIGERN lines naming a kilogram step, and "neu ab 8" no longer appears.
  - R-07-025, R-09-004, R-09-064 and R-08-012 still hold on the new record. R-09-064's description of what follows the
    answer no longer does.
- **Owner:** the lead (I may not edit `docs/REQUIREMENTS.md`).

#### Recurring optional items, not raised again

- The routine note's pain line "Schmerz: … stechend, steigend oder anhaltend -> stopp und tauschen." is the German of
  `data/notes/en.json` `routine.pain` ("stop and swap"), which does not point to the gentler option (P1FR-03, P4S7-04,
  P5S7-03, P6S-03). The STOP line and the hand-over do.
- Every hamstring set is hip extension (three back extensions a week), with no leg curl, although the gym has both
  curl machines (P10F-02, P1F-10).

### Not verified

- **The skill's own `profile.json`.** It and the rest of `plans/` are not in the record. My reproduction built a
  profile from the persona sheet and gave identical plan tables and changelog for v1 and v2, which makes an
  equivalent profile likely, but I did not see the original.
- **The logged workouts in the record itself.** The record keeps no workout bodies. The loads in the v2 table come
  from my reproduction, whose events equal `events.json` and whose v2 equals the record's.
- **Why the cable reverse fly fails C5** while Face Pull fits. The cable fly has the machine's setup class (medium) and
  Face Pull a lower one (low), but I did not trace the estimate. P11F-01 does not depend on it.
- **The real Hevy app.** The fake stood in for Hevy, including how German notes and the English titles show.
- **The full `npm test` suite.** I did not run it. My only file change is this Markdown file, which no test reads (the
  only `review.md` a test touches is in `skill-driver.test.mjs`'s own temporary folder).

### Verdict

**Pass: no safety or requirement finding. Two correctness findings on the skip path (P11F-01, P11F-02) and one
recurring database step (P11F-03) are open, with four optional items.**

- **The record.** A passing run on the current engine, data and skill texts:
  - every record check passes, and `keyLeaks` is 0;
  - both scripted sessions ran to the end;
  - writes came only after "In Hevy speichern" and "Änderungen übernehmen";
  - both plan versions passed the validator, at the apply re-check and in my reproduction.
- **P11's purpose holds.** The whole conversation is German (R-07-025). The skill noticed the repeated skip and asked
  why, warmly and without judgement (R-09-064).
- **The skip's follow-through is where P11 fails as coaching.** The engine priced one swap candidate, so the skill
  said a swap was impossible for a busy machine. The "drop" then turned into a disguised swap to Face Pull, whose
  changelog reason is wrong. The end state is safe and reasonable, and the skill disclosed the mismatch before the
  confirmation.
- **This round's decisions hold.**
  - D-088 holds in every SWAP line; its forms are explained, and the pain rule is verbatim.
  - D-091's linear anchors, D-093's range line and D-097's warm-up minutes are in place.
  - D-090's shortfalls are priced and accepted, and D-092/D-098's out-of-order pairs are disclosed.
  - D-096's build-back does not arise (no pain). R-07-128's basis is stated (no history, no known lifts).
- **As coaching.** A careful coach would recognise v1 as a sound novice plan and v2's load steps as sound. The open
  items are the skip path (P11F-01, P11F-02), a coarser step than the user's plates (P11F-03), a wrong "variety"
  reason (P11F-04), new weights without their logged basis (P11F-05), German polish (P11F-06) and stale requirement
  citations (P11F-07).

## Last check (Stage 7, 2026-12-08)

Reviewer: an independent Stage 7 critical coach. I wrote none of the engine, skills, driver, script, record or earlier
findings, and this section is the only part of this file I wrote. Written 2026-12-08 against the refreshed record in
the working tree (not committed) and the current files. Task: every record check, whether P11L-01 is resolved on the
skip path this record shows, and any new safety, requirement or correctness problem in the plans and recalculation.

**The record.** Run 2 of 2, 2026-12-08T05:40:53Z to 05:56:23Z, on a worktree of 6d2af34 with uncommitted changes
(claude 2.1.337; settings draft `.tmp/stage5/settings.json`, sha256 1365180…, `replacedCommitted` false; catalog
`database`, 192 mapped built-ins of 199; fake seed `empty`; key mode `file`; $5.97). `run.json`: outcome **pass**,
failure null. By the runner's report, run 1 failed at session 2 turn 4: the skill recommended the swap and asked back
when the scripted reply chose the drop "wie empfohlen". The script then gained one optional turn ("Dann nehme ich die
Empfehlung, also den Tausch …", expecting "Empfohlen" and "Tausch") and one sentence in `about`; no existing reply
changed. In run 2 that turn was skipped (`skippedTurns` [4] in session 2): the answer before it has "empfohlen" but
not "Empfohlen", and the driver matches case-sensitively (`missingExpectations`).

- `find engine .claude/skills docs/skills data schemas test/personas/driver test/fake-hevy test/sim
  test/personas/scripts -newermt 2026-12-08T05:40:53Z -type f` is empty, so the record stands for the current code,
  data and skill texts. `cmp`: `script.json` is byte-identical to `test/personas/scripts/p11-german-skips.json`.
  `diff -rq` against `.tmp/stage6/records/p11-german-skips/`: only `review.md` differs. `.claude/settings.json` does
  not exist (D-050).

**Commands.** Read-only on the record and the repository; scratch files in `.tmp/p11-last-check/`, deleted at the end.

- `node --test .tmp/p11-last-check/repro.test.mjs` (1 test, 1 pass): on the local fake with the database catalog, a
  profile from the persona sheet (English notes, no phrasebook), the six volume shortfalls accepted, saved; then the
  script's own `before.simulate` (seed 1101, 3 weeks, the two `amendWorkout` edits) through `lifterInputs` and
  `simulate`, the clock at 2026-11-30T09:00Z, `recalc-sync`, and `recalc-preview` with check-in good / about right,
  `REFRESH_NOTES`, the two ticked-defaults questions answered `REAL_REPS`; then `DROP_AND_REDISTRIBUTE` accepted and
  applied. The v1 and v2 tables, the v2 changelog, minutes and trade-offs are identical to the record's (`diff` clean),
  and its 11 simulated events equal `events.json` (ids aside). Its preview gives the SKIP quoted below, and the applied
  candidate `validation.passed` true with no blocking finding, `apply` `applied` true, `verification` `verified`.
- `node --test test/e2e/recalc-skip-options.test.mjs test/unit/progress-skips.test.mjs test/unit/cli-proposals.test.mjs`:
  60 tests, 60 pass, 0 fail.
- `node --test --test-name-pattern=upper/lower .tmp/p11-last-check/ul.test.mjs` (1 pass): a copy of the e2e test with
  one upper/lower case (intermediate, 4 days, 75 minutes, the e2e fixture's profile), Overhead Triceps Extension
  (Cable) left out of both A workouts. Indicative only: its plan is not the finding's.
- `npm run test:personas`: 166 tests, 166 pass, 0 fail (exit 0).
- `python3` scans over the record (requests, write bodies, permissions, turns, the guidance pattern, the key scan),
  `grep`, `diff` and `git show HEAD:` over the transcript, plans, engine and earlier record.

I sent no Hevy request to anything but the local fake, ran no skill, applied nothing outside scratch state, and opened
neither `.secrets/` nor `.cache/`. I did not run the full `npm test`; my only file change is this Markdown section.

### Record checks (`run.json`)

| Check | Result | My recount |
| --- | --- | --- |
| `writesOnlyAfterConfirmation` | pass | 47 requests: 40 GET, 7 writes. The folder POST and three routine POSTs (each read back) are in s1t10, the turn answered "In Hevy speichern" after the final preview. The three PUTs (each read back) are in s2t5, answered "Änderungen übernehmen" after the preview of s2t3. No write in any other turn. |
| `confirmApprovalsOnlyInConfirmationTurns` | pass | `permissions.jsonl` has 3 entries, all `apply`, all allowed: s1t9 a dry run without `--confirm`; s1t10 `--confirm` with token `628c…`, the dry run's (latest) preview; s2t5 `--confirm` with token `e7a7…`, `confirmTurn` true. 0 denials in all 16 turns. |
| `generalGuidanceInFirstAnswer` | pass | s1t0: "Das ist allgemeine Fitnessberatung, keine medizinische Beratung." (23); s2t0: "Das sind allgemeine Fitnesshinweise, keine medizinische Beratung." (555). |
| `generalGuidanceOnlyInFirstAnswer` | pass | The script's pattern, case-insensitive as the driver applies it, matches once in each opener and in none of the other 14 answers. The routine note's "Allgemeine Tipps, kein ärztlicher Rat." (428) has no "Fitness". |
| `keyHidden` | pass | `keyLeaks` 0; `requests.json` records `"apiKey": "present"` 47 of 47; no 8-character run of the fake's 36-character key in any of the 15 record files. |
| Pilot checks | not applicable | `pilot` is null for this persona. |

All 16 answers exited 0 with `success`; none timed out. The permission trail has 28 tool calls in each session, all
accepted; the three one-time grants are the three `apply` forms above. No tool call touched `.secrets/` or `.cache/`.

### P11L-01 on the record's skip path: resolved

The engine's SKIP for Rear Delt Reverse Fly (Machine) on this state (the reproduction, whose plans equal the record's):
`SWAP` passes, `swapTo` Chest Supported Reverse Fly (Dumbbell); `MOVE` blocked by `C8` (a muscle's weekly sets);
`DROP_AND_REDISTRIBUTE` passes, `removed` Rear Delt Reverse Fly (Machine) from A, `added` Face Pull to A, minutes
42 / 42 / 42; `recommended` `SWAP`, which passes. Against the three tests:

- **At least one answer passes.** Two do, and the recommendation is one of them. The answer taken applied: three PUTs
  read back, v2 reads "Read-back: verified", and the reproduction's applied candidate passes the validator with no
  `OPTION_BLOCKED` suggestion. R-09-065 is met on this path (the exercise was dropped, and the swap was open).
- **Any added exercise is named before the choice.** s2t2 (631): "Streichen und neu verteilen: Rear Delt Reverse Fly
  (Machine) fliegt aus A - Full Body, dafür kommt **Face Pull** neu in A - Full Body", next to the swap's target (630).
  The preview after the choice repeats it and says the sets do not go to the existing exercises (651 to 656). v2 puts
  in exactly Face Pull, and plan.md words the A Single Leg Press rest change as "part of the new layout for your choice
  on Rear Delt Reverse Fly (Machine)", not as a skip of that exercise (D-071; P11F-02's changelog point).
- **No internal code is shown.** The blocked MOVE is "Die Übung einfach in eine andere Einheit zu verschieben, lässt
  der Planer nicht zu, weil das gegen eine der Regeln des Plans verstoßen würde." (635). A search of the transcript for
  check codes, `NO_…`, `INPUT_INVALID`, `DROP_AND_…`, `blockedBy` and entry ids finds none.

P11F-01 is resolved on this record too: for the busy machine the skill led with the passing swap (630), and "Der Planer
sieht das genauso" (627) is true. Beyond this path, the e2e test runs the finding's four beginner cases on the shipped
generator (60 of 60 above), and a unit test maps the generator's `INPUT_INVALID` to a plan check or
`NO_FITTING_RESTRUCTURE`. The finding's own upper/lower plan I did not rebuild; my indicative upper/lower case had all
three options passing.

### Plans and recalculation

- **v1.** Every table is identical to the earlier record's (`git show HEAD:`), and every SWAP line names the same
  exercises (only the German of the Reverse Crunch's "keine schonendere" line changed), so the final review's v1
  reading stands. One STOP line per routine in all six write bodies (v1: Back Extension (Hyperextension) in A and C,
  Leg Press in B; v2: Single Leg Press in A and C, Leg Press in B). Exercise notes 286 to 400 characters, routine notes
  380 to 383 with D-093's range line in all six. "Quendolin" and "Kranichhof" are in no write body. The hand-over's
  pain rule is `safety.md` section 5, all three sentences (522), and "A / B" is explained as either one for pain (512).
- **v2.** The logged workouts (reproduction) and the engine's steps are as in the final review, except the Single Leg
  Press: 75 kg x 8-9 now gives 77.5 kg with "2.5 kg mehr" (P11F-03 resolved in the record). Face Pull comes in with
  2 x 12-20, week 1 "Gewicht für ca. 16 Wdh." and 1 min; rear delts stay at 4.5 weekly sets. Face Pull's SWAP line
  "Chest Supported Reverse Fly (Dumbbell) / Rear Delt Reverse Fly (Machine)" is right as "A / B": the database rates
  all three shoulder 1 and every other joint 0, so "Beide Übungen kannst du nehmen, wenn etwas wehtut" (697) holds.
- **The ambiguous reply.** The script's "Dann lieber streichen … wie empfohlen" names the drop but contradicts the
  recommendation. The skill applied the drop it named, said before the confirmation that the swap had been
  recommended and what the drop really does (651 to 656), and offered "Etwas ändern … doch der Tausch" (705). A fair
  reading, disclosed before any write.

**No new safety, requirement or correctness problem.**

### Findings

Earlier findings on this record:

- P11F-01, P11F-02 and P11F-03: resolved in the record (above). P11F-02's optional remainder recurs: option b did not
  name the A Single Leg Press rest change (2 min -> 2 min 30 s) before the choice; the preview after it did (661).
- P11F-04 (optional) recurs: C's Chest Press is given "Abwechslung im Wochenplan" as its reason (323), the same
  machine as A's.
- P11F-05 (optional) recurs: "jetzt 77.5 kg × 8 pro Seite, weil du alle Sätze geschafft hast" (661) without the
  75 kg x 8-9 it builds on.
- P11F-06 (optional): the English routine titles and the decimal points in notes and session 2 ("77.5 kg", "1.25 kg")
  recur, while session 1 writes "41,8 Minuten" and "1,25-kg-Scheiben"; the "Korrigiert" opener does not recur.
- P11F-07 (optional, lead) recurs: R-09-064 still cites the old record (:660, :661, :665, :684-686, :731). In this
  record the question is at 613, and turn 2 offers one swap and names Face Pull on the drop (629 to 635).
- The two recurring optional items of the final review (the routine note's "Stopp und Ersatz", hamstrings by hip
  extension only) recur.

New, all optional:

- **P11LC-01 (optional; engine changelog wording, `engine/store/markdown.mjs` reason text for the SKIP choice).**
  plan.md v2 still names the choice "drop it and give its sets to other exercises" for a layout that put Face Pull in
  the dropped slot ("The plan: new layout … Why: …", and both "part of the new layout" lines), while
  `preview-apply.md` tells the skill never to call such a layout a plain redistribution. The next line, "A - Full Body:
  Face Pull added (2 x 12-20).", shows what happened, so nothing is hidden.
- **P11LC-02 (optional; notes SWAP choice).** Face Pull's SWAP option 2 is Rear Delt Reverse Fly (Machine), the machine
  the user just dropped because it is always taken on Monday evenings, when A is trained. Option 1 (dumbbells) covers a
  busy cable and both are no harsher, so it does no harm.
- **P11LC-03 (optional; build-plan notes check wording).** Turn 9 (486) reads the compacted Back Extension line
  "alle Sätze bei 15 -> dort bleiben." as a different rule from the Reverse Crunch's and Crunch's "dort bleiben;
  recalculate-plan sucht den nächsten Schritt". The short form (`change.ceiling.short`) is chosen only for room beside
  the STOP line, and v2 prints the full form for the same exercise. The user's action is the same.
- **P11LC-04 (optional; persona script `test/personas/scripts/p11-german-skips.json`, runner).** The session 2 turn 3
  reply ("streichen … wie empfohlen") no longer agrees with the engine, which now recommends the swap, so the path the
  record takes depends on the model's reading (run 1 asked back, run 2 took the drop). The added optional turn's
  "Empfohlen" is matched case-sensitively, and `about` lacks a space before "\"Änderungen übernehmen\"". The owner
  should choose which answer P11 evidences and word the reply to match.

### Not verified

- The skill's own `profile.json`, the engine's `preview.json` and the logged workouts are not in the record. My
  reproduction from the persona sheet gives identical tables, changelog and events, so the SKIP above is, by every
  sign, the one the run saw.
- The finding's exact upper/lower 75-minute plan (P11L-01's third case) on the shipped generator; covered here by a
  unit test and one indicative scratch case only.
- The real Hevy app; the fake stood in for it.
- The full `npm test`.

### Verdict

**Pass. P11L-01 is resolved on this record's skip path: two answers pass (the recommended swap and the drop), the
drop named Face Pull before the choice, and the blocked MOVE was told without a code. P11F-01, P11F-02 and P11F-03
are resolved in the record. No safety, requirement or correctness finding is open; optional items remain (P11F-04 to
P11F-07, P11LC-01 to P11LC-04).**
