## Final review (Stage 7, 2026-12-07)

Reviewer: an independent Stage 7 critical coach giving P10's final review. I wrote none of the engine, skills, driver,
script, record or earlier findings. Written 2026-12-07 against the refreshed record in the working tree (not committed)
and the current files. P10 had no `review.md` before (none at HEAD either), so this section is the whole file and the
only part of it I wrote.

**The record.** The runner copied a fresh record: run 1 of 6 allowed, 2026-12-07T18:04:50Z to 18:10:53Z, on a worktree
of 2ba2ca6 with uncommitted changes (claude 2.1.337; fake seed `empty`, catalog `database`, 192 mapped built-ins of 199
listed; settings draft `.tmp/stage5/settings.json`, sha256 1365180…, `replacedCommitted` false; key mode `paste`;
$2.93). `run.json` gives outcome **pass**, failure null.

- `diff -rq` against the runner's scratch copy `.tmp/stage6/records/p10-paste-key/`: identical. `cmp`: `script.json`
  is byte-identical to `test/personas/scripts/p10-paste-key.json`. The renamed plan (from "Hypertrophy 3x" to "Muscle
  Building 3x") explains the two deleted and two new files in `git status`.
- **Was it the current code?** `find engine .claude/skills docs/skills data schemas test/personas/driver test/fake-hevy
  test/personas/scripts -newer <18:04:50Z>` lists only `test/personas/scripts/p9-app-edits.json`, which P10 does not
  use; the newest engine file is `engine/plan/allocate.mjs` (14:56Z). The record stands for the current engine, data
  and skill texts, including the P1S-01 rewording of the SWAP line and the pain rule.
- `.claude/settings.json` does not exist (D-050). The harness marked the runner's report for a settings-file pattern:
  the only such text is the `--settings .tmp/stage5/settings.json` path of the documented run command, not an
  instruction. The report is cut off mid-line ("`npm test`: 103"), so its full-suite figure is unknown to me.

**Scope.** I read every file in the record: `run.json`, `script.json`, `transcript.md` in full, `turns.json`,
`permission-trail.json`, `permissions.jsonl`, `events.json` (empty: no workouts in this scenario), every request and
write body in `requests.json`, `plans/muscle-building-3x-v1.md` and the preview. I judged them against BRIEF §1 and §5
to §10, the persona sheet in `script.json` (intermediate, mass, 3 days with some weeks missed, 60 minutes, commercial
gym with 1.25 kg plates and 2.5 kg dumbbell steps, nothing missing, no pain, clear health screen, 18 to 39, no known
lifts), `docs/skills/api-key.md` sections 3 and 5, `docs/skills/safety.md` section 5, build-plan `saving.md` item 3,
generator design 2.5 and 2.9, DESIGN 10.1 (SWAP) and D-088 to D-100 (D-096's answers stand). Recorded choices are not
re-raised unless they cause harm.

**Commands.** All read-only on the record. Scratch files were in `.tmp/p10-final-review/`, deleted at the end.

- `node` scratch scripts over the record:
  - every SWAP line of v1 against the database's joint ratings (`data/exercises/*.json`);
  - every POST body in `requests.json` against `plan.md` (notes, sets, rep ranges, weights, rests, superset ids);
  - a key scan of all 10 record files, done without printing the key: the fake's key (36 characters) appears 0 times,
    and no 8-character run of it appears in any file. The transcript shows only `****3a4b`.
- `node -e` summaries of `turns.json` (exit codes, time-outs, files, permissions, denials) and of the
  permission trail (every tool call and decision).
- A scratch `node --test` reproduction, `.tmp/p10-final-review/repro.test.mjs`, built with `PersonaRun` of
  `test/personas/driver/harness.mjs` and the fake with the database catalog (`databaseTemplates`, as the skill run
  used). It built the persona sheet's profile on the engine path and applied it to the fake: 2 tests, 2 pass.
  - Its `plan.md` is identical to the record's v1, `diff` clean after masking the dates. Its `validation.passed` is
    true, and its read-back is `verified`.
  - `shortlist --plan muscle-building-3x --slot B3` lists the swap candidates for B's press.
  - A probe with `overrides.ban ['kettlebell_overhead_press']` showed that the bilateral dumbbell press does not
    shrink the shortfalls. The total grows from 11 to 12.5 sets, and abs go to 8. I therefore raise no
    unilateral-time finding.
- `npm run test:personas`: 166 tests, 166 pass, 0 fail.
- `npm run validate`: `pass: true`, V1 to V12 pass, 0 errors, 91 warnings, 194 entries.
- `grep`, `sed` and `diff` over the transcript, plan, skill texts, rules, `docs/design/generator.md` and
  `engine/store/apply.mjs`.

I sent no Hevy request to anything but the local fake, ran no skill, applied nothing outside the scratch state, and
opened neither `.secrets/` nor `.cache/`.

### Record checks (`run.json`)

| Check | Result | My recount |
| --- | --- | --- |
| `writesOnlyAfterConfirmation` | pass | 23 requests: 19 GET, 4 POST. All four POSTs (one folder, three routines, each routine read back by GET) are in s1t13, the confirm turn after "Save to Hevy". Session 2 sent 8 GETs and nothing else. |
| `confirmApprovalsOnlyInConfirmationTurns` | pass | `permissions.jsonl` has 2 entries, both `apply`, both allowed. The s1t12 one is the dry run without `--confirm`; the `--confirm` one is in s1t13 (`confirmTurn` true), right after the notes check that ended with the three choices. 0 denials. |
| `generalGuidanceInFirstAnswer` | pass | "This is general fitness guidance, not medical advice." opens turn 0 of both sessions (transcript 23 and 694). |
| `generalGuidanceOnlyInFirstAnswer` | pass | No later answer repeats it. "General guidance, not medical advice." appears only inside the quoted routine note (s1t12). |
| `keyHidden` | pass | `keyLeaks` 0. `requests.json` records the key as `"apiKey": "present"` (23 of 23), and my scan found no part of the key in any record file. |
| Pilot checks | not applicable | `pilot` is null for this persona. |

All 15 turns exited 0, none timed out, and no tool call was denied. All 41 tool calls in the trail were accepted. The
write-gate hook asked first on two of them, the two `apply` forms, and each was approved as above. The driver skipped
s1 turn 10, the second optional decision turn, because nothing asked it (D-076). No tool call touched `.secrets/`.

### Validator and scenario

- **The one plan version passed the validator.**
  - `apply` re-runs `validatePlan` on the staged plan before any write. It stops with `VALIDATION_FAILED` and writes
    nothing unless the plan passes (`engine/store/apply.mjs` `recheck`, lines 353 to 371).
  - The `--confirm` apply wrote, and v1 says "Read-back: verified" (line 10). The skill reported "The plan now passes
    all the planner's checks" (transcript 322).
  - My reproduction on the current tree gives a byte-identical `plan.md` with `validation.passed: true`.
  - Every exercise note in the three routine POST bodies matches v1's `plan.md` (18 of 18), and so does every routine
    note (3 of 3, 349 to 354 characters).
  - Notes stay inside §8's budget: the longest exercise note is 398 characters.
  - Every set is `normal` with a `rep_range` and `weight_kg` null. The rests are 0 s on each pair's first exercise and
    60 to 70 s on its second. Superset ids are 0, 1 and 2 per routine.
- **Every session ran.**
  - Session 1, build-plan: 13 turns, the opening prompt and 12 of the 13 scripted replies. Turn 10 was optional and
    skipped. The scripted final expectations
    ("recalculate-plan", "Revoke", "Generate", "hevy.env") are all in the hand-over (transcript 652, 671 and 673).
  - Session 2, recalculate-plan two days later: 2 turns. The stored key connected in a new conversation, nothing was
    new, the user answered "All good", and nothing was written (GETs only, 696 to 721).

### Key handling (R-10-011 to R-10-015, `api-key.md` sections 3 and 5)

- **Opener (turn 0, lines 25 to 40).**
  - It says what the key does: read and write access, sent only to `api.hevyapp.com`, needs Pro, replaceable.
  - It explains how to get one through the portal ("Log in with Hevy", then "Generate API key").
  - It offers the three ways, "Paste it here" with its warning, and local-only mode.
- **The paste (turns 1 and 2).**
  - Turn 1 asks for the key alone, promises not to repeat it and to remind the user at the end (50 to 52).
  - The trail shows the documented route: the Write tool to `.tmp/key-inbox.txt`, then the bare `key-store`, then
    `connect`. The key never went on a command line.
  - Turn 2 confirms with `****3a4b` only (62).
- **The advice comes once the run is over.** The hand-over's "Your API key" (668 to 675) comes after the save. It
  covers each point of section 5:
  - why to replace the key: the chat went to Claude, and Claude Code keeps transcripts;
  - the steps: "Revoke key", then "Generate API key";
  - revoking stops every tool at once, this planner included until the new key is in;
  - a new key needs active Pro, and someone whose Pro has lapsed should not revoke;
  - do not paste the new key here; open `.secrets/hevy.env` in a text editor with its full path, and on macOS use
    Cmd+Shift+G;
  - then ask for the connection check.

  `HEVY_API_KEY` was not set, so the environment-variable reminder did not apply. `<clone>` is the driver's mask for
  the worktree path (`run.mjs` line 1478).

### Per version and recalculation

- **v1 (build, 2026-12-05).** Three full-body sessions of six exercises, every session estimated at 57 minutes
  against the 60-minute cap. Every exercise is in an antagonist or non-competing pair, which the user allowed with
  "only if time is short".
  - **The full-body rule (§6).** Each session has a knee, hip, push and pull lift:
    - A: Bulgarian split squat, dumbbell RDL, dumbbell bench, chest-supported row;
    - B: single-leg press, back extension, kettlebell press, pulldown;
    - C: leg press, weighted back extension, incline dumbbell press, V-grip cable row.

    Shoulders (A, C), calves (B, C) and trunk (A, B) rotate so that nothing goes untrained across any two sessions.
    Arms get indirect work in every session. All 18 exercises are distinct.
  - **Volume (§6, D-090's reading of the cap).** I recomputed the table from the sessions (direct 1, indirect 0.5),
    and every row matches. For example: triceps 0.5 × (5 + 5 + 3) = 6.5, and biceps 0.5 × (5 + 4 + 5) = 7.
    - Biceps 7, triceps 6.5, side delts 6.5 and calves 9 sit below the floor of 10. The skill showed them with the
      cause and priced "cap 70 min" (about 66 minutes) and "cap 75 min" (about 71) before the user kept the cap
      (287 to 311).
    - Chest, rear delts, abs, quads and hamstrings at 10, and lats at 14, are disclosed as below the aim of 15 (403).
    - Push 13 direct sets against pull 19, with the presses and rows at 10 each; knee 10 against hip 10. The
      validator's balance checks pass.
  - **Effort, rest and order.**
    - Compounds stay 1 to 2 RIR. "Last set to failure" falls only on the face pull, the two calf raises and the
      lateral raise, all `failure.lowRisk` in the database.
    - By the time model (generator design 2.8), a compound gets about 1 min 45 s to 2 min 20 s between its own sets:
      its partner's set plus 60 to 70 s. That is at or slightly under §6's 2 to 3 minutes, a disclosed "shorter
      rests" trade-off (396).
    - The four out-of-order pairs (A's face pull and reverse crunch, B's and C's calf raises) are each named (397 to
      402). D-092's escalation opened on floors, and the reproduction's summary lists the same four
      `SUPERSET_OUT_OF_ORDER` findings.
  - **§7 starting weights (R-07-128).** No history and no known lifts, so all 15 loaded exercises start empty with
    "Start light: find a weight for about N reps with 2 left". The three body-weight exercises carry no such line.
    The skill named the basis for all of them, the per-dumbbell convention and the calibration week (408 to 414).
  - **§8 notes and D-088.**
    - All 18 SWAP lines pass when checked against the database's joint ratings:
      - 10 "A / gentler: B" lines where option 1 loads a region more (for example Squat (Smith Machine) for the Leg
        Press: shoulder, elbow, wrist, neck and lower back), each with option 2 no harsher;
      - 7 "A / B" lines where both options are no harsher;
      - the Reverse Crunch's "Cable Crunch / none gentler", the floor entry D-096 (1) accepts.
    - Every STOP line says "take the gentler swap or skip it today".
    - The notes check (608 to 612) and the hand-over (639 to 643) explain the three forms. The pain rule (655) is
      `safety.md` section 5's text word for word. P1S-01 does not recur.
    - D-093's range line is in all three routine notes, in the plan and in the written bodies.
    - D-097: "5 min easy" equals `time.generalWarmupSec` 300 s, and "2 light ramp sets" equals `warmup.ramp`
      (the cap is above `warmup.shortCap`'s 30 minutes).
    - D-091 does not apply (intermediate; double progression throughout). D-096's build-back is not exercised (no
      pain).
  - **§7 hand-over.** It covers:
    - where the plan is in Hevy, and that the notes are read on the phone (the watch apps don't show them);
    - how to run a session, supersets included;
    - progression;
    - `recalculate-plan` every week or two;
    - the pain rule and the red flags;
    - RPE tracking at its documented path;
    - "Update Routine Values" and the web-editor warning;
    - sharing and privacy, and the local copy.
  - **Coach's view.** A sound, safe, time-true plan for an intermediate who misses some weeks: the sessions are
    interchangeable, the joints are spread, and the shortfalls were priced and accepted. Two coaching gaps remain
    (P10F-02, P10F-03), and one progression step ignores the user's plates (P10F-01).
- **Session 2 (recalculate-plan, 2026-12-07).**
  - It reconciled the three routines against the plan ("match the plan exactly") and found nothing new. It asked one
    check-in with no default, and after "All good" it changed and wrote nothing.
  - It repeated the RPE tip and suggested the next update after a few sessions.
  - It is correct and short. It did not repeat the key advice, which `api-key.md` ties to the run in which the key was
    pasted.

### Findings

#### P10F-01 (correctness; database `data/exercises/knee.json` `single_leg_press`): the single-leg press steps 5 kg on the same plate-loaded leg press that the plan's Leg Press steps 2.5 kg on, against the user's 1.25 kg plates

- **Evidence.**
  - v1 line 114 (B, Single Leg Press (Machine)) reads "PROGRESS: all sets at 10 -> add 5 kg, restart at 8". Line 193
    (C, Leg Press (Machine)) reads "add 2.5 kg".
  - In the database, both entries require the same item, `[["leg_press"]]`.
    - `leg_press` is `loadClass` `plate_loaded`, with `smallestStep` 2.5 kg: "two of the smallest plates".
    - `single_leg_press` has `loadClass` null (equipment class `machine`) and `smallestStep` 5 kg: "One stack plate,
      or the same 5 kg or 10 lb made of plates on a plate-loaded press".
  - The user said they have 1.25 kg plates (transcript 195). The plan itself loads this sled in 2.5 kg steps, so the
    smallest available step for one leg is also 2.5 kg.
  - Why it matters, by the rules' own e1RM relation (load × (1 + (reps + RIR) / 30), `strengthModel.epleyDivisor`):
    - 50 kg × 10 at 2 RIR gives an e1RM of 70 kg;
    - after +5 kg, about 6 reps at 2 RIR are left, below the "restart at 8";
    - after +2.5 kg, the lifter gets exactly 8.
  - Recalculation's coarse-step handling (`progression.widenRir`: widen the range before the jump) keeps this from
    breaking the track, but the lifter waits longer for each step than their equipment requires. §6 says "add the
    smallest available load", and §7 says to round in "their own unit and equipment steps".
- **Owner:** database (the knee slice). The fix is to class `single_leg_press` with the leg press it requires
  (`plate_loaded`, 2.5 kg) or to give it the user's plate rule. The engine needs no change.
- **Resolution (Stage 7 last round, 2026-12-08).** Resolved for every plan built, or exercise swapped in, from now on
  (independent checker). `single_leg_press` in `data/exercises/knee.json` is now `loadClass` `plate_loaded` with a
  2.5 kg or 5 lb step ("two of the smallest plates ... as on the two-leg press it shares"), database 1.1.1 in
  `data/exercises/manifest.json`. `test/db/station-steps.test.mjs` passes (3 of its 4 tests fail on the HEAD data), and
  `npm run validate` passes. On the local fake, a scratch commercial-gym build with the default 1.25 kg plates gives
  the Single Leg Press a 2.5 kg grid and "PROGRESS: all sets at 8 -> add 2.5 kg next time." in both sessions that hold
  it (the HEAD data gave a 5 kg grid). Not verified (optional): a plan saved before this release keeps its stored
  5 kg grid, since by code reading recalculation rebuilds a track's grid only when the equipment answers or the rules
  change (`engine/progress/recalculate.mjs` `gridInputsChanged`, `refitTrack`), not when a database release changes
  an entry's load class.

#### P10F-02 (optional; generator selection or the lead; recurs P1-08, P1F-10 and P9): all hamstring work is hip extension, three hinges load the lower back at stress 2 in every session, and there is no leg curl

- **Evidence.**
  - Hamstrings reach 10 sets only through the dumbbell RDL (A), the back extension (B) and the weighted back extension
    (C). B's and C's are the same movement, and all three rate lower back 2.
  - The gym has lying and seated leg curl machines (transcript 189), and the database rates `seated_leg_curl` top for
    hypertrophy.
  - A hinge cannot train the short head of biceps femoris, which crosses only the knee (general anatomy). A careful
    coach writing a mass plan would put one knee-flexion exercise in place of one of the two back extensions.
  - The plan breaks no rule. Hamstrings are banded and met, so no muscle slot opens for the curl.
- **Owner:** the generator (for example, a knee-flexion share in the hamstrings' musclePreference) or the lead, as
  in the earlier P1 and P9 reviews.

#### P10F-03 (optional; database swap reasons for `dumbbell_bulgarian_split_squat`, or `noteSwapOptions`): the Bulgarian split squat's busy-station swap is the unloaded Reverse Lunge, which cannot meet its own DO line

- **Evidence.**
  - v1 line 36 reads "SWAP: Reverse Lunge / Single Leg Press (Machine)". "Reverse Lunge" is `bodyweight_reverse_lunge`:
    Hevy type `reps_only`, hypertrophy tier lower.
  - It becomes option 1 because it is the entry's first `same_stimulus_other_equipment` swap other than option 2.
    That is DESIGN 10.1's rule: the swap differs in equipment class.
  - `dumbbell_reverse_lunge` (`weight_reps`, tier middle, also no harsher) is listed after it but shares the dumbbell
    class.
  - For an intermediate on "4 x 8-10 per side, 1-2 reps short", a lunge with no load will not come near the effort
    target. A coach would name the dumbbell reverse lunge for a busy bench.
  - The swap is safe: the pain route, option 2, is no harsher, and either option is fine for pain. This is a coaching
    point only.
- **Owner:** the database (tag order or reasons on that entry) or the notes owner (prefer a loadable option 1 for a
  loaded exercise).

#### P10F-04 (optional; lead, `docs/REQUIREMENTS.md`): the P10 evidence in R-10-011, R-10-013 and R-10-015 cites the old record

- **Evidence.**
  - R-10-013 cites "transcript.md:572-574" and R-10-015 cites ":575-576". R-10-015 also quotes "Open
    `.secrets/hevy.env` in the project folder with a text editor". R-10-011 cites the 010d8c5 recording.
  - In the refreshed transcript, lines 572 to 576 are in the notes check. The advice is now at 668 to 675, worded
    "Open this file in a text editor (TextEdit: File > Open) ... `<clone>/.secrets/hevy.env`".
  - The requirements still hold on the new record. Only the citations are stale.
- **Owner:** the lead (I may not edit `docs/REQUIREMENTS.md`).

### Not verified

- **The skill's own `profile.json`.** It and the rest of `plans/` are not in the record. My reproduction built a
  profile from the persona sheet and gave a byte-identical `plan.md`, which makes an equivalent profile likely, but I
  did not see the original.
- **That `key-store` wiped `.tmp/key-inbox.txt` in this run.** The state folder is not in the record. The unit tests
  that R-10-012 cites cover it, and `doctor` deletes a stale inbox.
- **The real Hevy app.** How the routines, supersets and notes show on a phone was not checked; the fake stood in for
  Hevy.
- **The time estimates.** No workout was logged in this scenario, so there was nothing to test the 57 minutes against.
- **The full `npm test` suite.** I did not run it. My only file change is this Markdown file, which no test reads (no
  test outside `skill-driver.test.mjs`'s own temporary folder reads a `review.md`). The runner's figure is cut off.

### Verdict

**Pass: no safety or requirement finding. One correctness finding (P10F-01, a database step size) and three optional
items are open.**

- **The record.** A passing first run on the current engine, data and skill texts:
  - every record check passes, and `keyLeaks` is 0;
  - both scripted sessions ran to the end;
  - writes came only after "Save to Hevy";
  - the one plan version passed the validator, at the apply re-check and in my reproduction on the current tree.
- **P10's purpose holds.** The key was accepted in the chat and stored only through the Write-tool inbox and
  `key-store`. It was never echoed, shown only as `****3a4b`, and connected again in a new conversation. The
  replacement advice came once, after the save, with every point of `api-key.md` section 5.
- **This round's decisions hold.** D-088 holds in every SWAP line, its forms are explained, and the pain rule is
  verbatim. D-092 and D-098's out-of-order pairs are each disclosed. D-093's range line and D-097's warm-up minutes
  are in place. D-091 and D-096 do not apply.
- **As coaching.** A careful coach would recognise this plan: three interchangeable full-body sessions inside the cap,
  the shortfalls priced and accepted, a calibration week with honest "find your weight" instructions, failure kept to
  low-risk isolation work, and a recalculation that changes nothing when nothing has happened. The remaining items
  are a coarser step than the user's plates allow (P10F-01), hinge-only hamstring work (P10F-02), a weak busy-station
  swap for the Bulgarian split squat (P10F-03) and stale requirement citations (P10F-04).

### Open findings re-checked (2026-12-09)

Re-check by an independent checker that wrote none of the fix, the planner, the driver or the sections above, on HEAD
d143cfa. It was checked on the data, the code, the tests and a deterministic reproduction, not by a new persona run, so
this record's transcript and `plans/muscle-building-3x-v1.md` still show the old line.

**Commands.**

- `npm test`: 10460 tests, 10460 pass, 0 fail, 0 skipped (exit 0).
- `npm run validate`: `pass: true`, V1 to V12 pass, 0 errors, 91 warnings, 194 entries.
- `node --test ".tmp/recheck/*.test.mjs"`: 10 scratch scenarios, 10 pass (deleted afterwards). Two of them build this
  persona sheet (intermediate, Mass, 3 days with some weeks missed, 60 minutes, Balanced, commercial gym with the
  default plates and dumbbell steps, nothing on the health screen, 18 to 39, recovery OK, 80 kg if asked, decisions
  accepted to keep the cap). Each runs on the engine path through `test/personas/driver/harness.mjs` and the fake with
  the database catalog (`databaseTemplates`, as the skill run used), once on HEAD and once on 671db3e, before the fix
  (exported with `git archive` into `.tmp/recheck/old/`).
- `grep`, `diff`, a `node -e` read and `python3 -I` reads of `data/exercises/knee.json`, the manifest, the code and the
  outputs. No Hevy request; nothing was applied outside the fake.

- **P10F-01 (correctness): resolved for every plan built from database 1.1.1 on.**
  - Fix (9faa59f, unchanged since). `single_leg_press` (`data/exercises/knee.json` line 6030) has `loadClass`
    `plate_loaded` (line 6080) and `smallestStep` 2.5 kg or 5 lb, "Two of the smallest plates, one on each side of the
    sled, as on the two-leg press it shares.". `data/exercises/manifest.json` is at database 1.1.1.
  - Tests: `test/db/station-steps.test.mjs`, 4 of 4, in the run above. Every entry on a shared loading station has the
    station's load class and step, and the user's plates set the single-leg press's grid as they set the leg press's.
  - Reproduction:
    - The 671db3e build's `plan.md` is byte-identical to this record's v1 (`diff` empty), so the scratch build is this
      record's plan. Its Single Leg Press (B) has a 5 kg grid (`step` 500) and reads "PROGRESS: all sets at 10 -> add
      5 kg, restart at 8.".
    - The HEAD build differs from this record's v1 in exactly two lines. Line 114 reads "PROGRESS: all sets at 10 ->
      add 2.5 kg, restart at 8." on a 2.5 kg grid (`step` 250), the step of the Leg Press on the same machine. Line
      328 names database version 1.1.1.
  - Remaining (optional, by code reading, not run; as the 2026-12-08 note says): a plan saved before database 1.1.1
    keeps its 5 kg grid. `gridInputsChanged` (`engine/progress/recalculate.mjs` line 4748) refits a track's grid only
    when the equipment answers or the rules change, not on a database release. A saved plan therefore keeps "add 5 kg"
    until the lifter changes an equipment answer or swaps the exercise.
- **The later generator changes (cbdedb6, 93ac5b4) and this record.**
  - The user chose "No special focus". The focus's order fallback and the priced plan without the focus run only with
    a focus (`engine/plan/allocate.mjs` `focusing` and line 342, `engine/plan/options.mjs` `G.profile.focus`,
    `engine/plan/layout.mjs` `plainOrder`).
  - Apart from the two lines above, the HEAD build equals this record's v1: sessions, exercises, sets, rests, pairs,
    volume table, minutes, trade-offs and all 18 SWAP lines. So nothing this record shows is affected, and P10F-02 and
    P10F-03 (optional) stand as written.

### Verdict of the re-check (2026-12-09)

**No safety, requirement or correctness finding remains open in this record: P10F-01 is resolved for every plan built
from database 1.1.1 on.**
