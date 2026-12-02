# Preview, proposals, apply, summary and rollback

Read this at step 6. `recalc-preview` recalculates the plan from the synced workouts and the answers file and shows
the result without writing anything; `rollback-preview` does the same for an undo; `apply` writes a previewed run.

## Contents

1. The preview loop
2. Questions the preview asks
3. Proposals
4. When the preview fails
5. Held routines and notes at the cap
6. Showing the diff
7. Confirm, dry run and apply
8. The summary
9. Rollback
10. A plan in another language

## 1. The preview loop

- Keep the run id from `recalc-sync` for the whole run. Before each `recalc-preview`, rewrite
  `plans/_inbox/answers.json` (SKILL.md gives its skeleton) with every answer given so far in this run plus the new
  ones:
  - `reconcile`: question id to option id for the reconciliation kinds (reference/reconcile.md), wherever asked;
    `answers`: the same for progression's questions (section 2); `freeText`: question id to text (a pasted routine
    note, an entered weight).
  - `checkin` and `profileChanges`: reference/checkin.md section 7 (only the fields that change, from the
    `plan-show --plan <id> --profile` view; `injuries` as `upsert` and `remove`, which keep every stored injury not
    named; never `conservative`: the engine derives it).
  - `decisions`: proposal id to `{"action": "accept", "option": "<option id>"}`, or `{"action": "defer"}` /
    `{"action": "decline"}` where section 3 allows them.
  - `requests`: `SWAP` (`{"kind": "SWAP", "slot": "B2", "reason": "pain"}`, reason `pain`, `equipment`, `dislike` or
    `other`, optional `entryId`; reference/checkin.md section 5), `REFRESH_NOTES` (SKILL.md step 7),
    `RESTORE_ROUTINE_NOTE` with `session` (the user wants the plan's routine-level note back in place of their own
    lines), `END_EASY_WEEK` (the user wants an active easy week to end early), `REENTRY` (after a break, the user asks
    for the lighter restart, also after declining the offer earlier) and `APPLY_RULES` (the user asks to apply the
    planner's updated rules or exercise data now, though nothing else is new).
- The preview gives `kind`, `changes`, `notes`, `proposals`, `questions`, `writes`, `retire`, `warnings`,
  `validation`, `notesOutdated`, and, once nothing is open, `token` and `command`. Kind `prescription`: routines in
  Hevy change. Kind `state`: only the local plan records change (processed workouts, decisions); nothing is written to
  Hevy. Kind `none`: nothing to change, no token, unless `pendingApply` is present: then an interrupted save is open,
  nothing was recalculated, and the `pending` question comes first (SKILL.md step 3).
- Ask open `questions` before `proposals`, together at most 4 per AskUserQuestion call. A re-run can raise new ones (an
  accepted swap can bring a note question); keep going until the preview prints a token or returns kind `none`.
- While one of the preview's own `questions` stays unanswered there is no token, so nothing is written this run. Tell
  the user which question is open and that it comes back next run. A question of the sync report left unanswered does
  not hold the token back: it skips only the routine it touches, like "Not now" (reference/reconcile.md section 2), so
  name that routine before the confirmation and in the summary. Where the engine offers "Not now", that answer skips
  only the routine it touches and lets the rest go ahead.

## 2. Questions the preview asks

Reconciliation kinds (`note-line`, `note-cleared`, `note-safety`, `session-note`, `validator`, `injury-check` and the
others of reference/reconcile.md) are asked as that file says, answers under `reconcile`. Progression's own questions
go under `answers`, their recommended (default) option first:

| Kind | Raised when | Options |
| --- | --- | --- |
| `TICKED_DEFAULTS` | An exercise was logged several times in a row at exactly the routine's grey placeholder numbers, without RPE: ticking a set without typing logs those numbers. | `REAL_REPS` ("Real reps": you really did them; they count normally), `TICKED` ("Just ticked": left out). For `TICKED`, add the tip: type the reps you actually did before ticking a set. |
| `PROBABLE_TYPO` | A logged set looks like a typo (for example pounds entered as kilograms). Show the date, exercise and logged value. | `TYPO` ("A typo": left out), `IT_WAS_REAL` ("It was real": counted). |
| `FIND_WORKING_WEIGHT` | An exercise still has no working weight after more than one recalculation. | `KEEP_CALIBRATING` ("Keep finding it": the note keeps its find-your-working-weight instruction), `ENTER_A_WEIGHT` ("Enter a weight"): ask in plain chat for the weight they used for the plan's reps, in the unit they log it, per dumbbell or as the pair's total the way they log dumbbells, the added weight for a weighted bodyweight exercise or the assistance for an assisted machine; write the number alone in `freeText` under the question id. A number the engine cannot read keeps the question open. |

## 3. Proposals

Each proposal has `id`, `kind`, `scope`, `reason` (a code with params), `options` (each with `id`, `label`,
`validatorOk` and maybe `blockedBy`), `recommended` and maybe `held`. The engine decides which proposals to show and
how many; never add one or hold one back.

**How to present one.** One line on what the data shows (the reason, with the numbers its params give), one line on
the proposed change and what it means, then the question. A plateau, a skipped exercise or a missed week is normal
training life: no scolding, no guilt. Every number you say comes from the proposal (its reason params and options),
never from this file: the planner's rules can be tuned. For example, with params that give three sessions over two
weeks: "Your bench press has stayed at 80 kg for 8 reps for three sessions over two weeks. That's a normal plateau. I
suggest a new rep range with a slightly heavier weight: a fresh range often gets things moving again."

**Options.**

- Offer only options with `validatorOk` true, the recommended one first. Mention a blocked option in one line when
  the user might expect it, with its reason in plain words (for example `TIME_CAP`: "an extra set would take the
  session past your time limit"); never offer it as a choice. When no option passes, explain why and leave the
  proposal unanswered (deferred).
- Up to 4 options: the recommended, then other passing options in the engine's order, then "Not now" (`defer`) and
  "No thanks" (`decline`) as room allows and as this table allows them.
- `SAFETY_SWAP`: no keep, decline or defer: keeping the exercise would break a safety or equipment check; say why in
  general words. `PAIN`: offer only its own options. `PROFILE_RESTRUCTURE`: only its listed options (`KEEP_CURRENT`
  "keep the current plan" appears only when the current plan still works; `UNDO_CHANGE` "undo the change";
  `KEEP_AS_IS` "keep it as is").
- Record `{"action": "accept", "option": "<id>"}`, `{"action": "defer"}` or `{"action": "decline"}` under the
  proposal's id. An unanswered proposal is deferred: it stays open and the automatic rules keep running.
- A decline pauses it for a while: a stall for a few more sessions of that exercise, a skip or a plan-wide proposal
  for a few weeks unless things get worse. Say so in one line, in those general words unless the proposal's params
  give the length.
- `held: true`: it waits with a held routine (section 5); name it and ask nothing about it.
- Accepted options apply one at a time in a fixed order. One that no longer fits with the others comes back shown as
  blocked with the reason and stays open: explain it, and ask again only if another option would suit the user.

| Kind | What it means | Options and framing |
| --- | --- | --- |
| `STALL` | No progress for several sessions over a couple of weeks or more (`NO_PROGRESS`), the weight lowered more than once recently, a sign of fatigue (`REPEATED_REDUCTIONS`), or simple session-to-session weight jumps have run their course (`LINEAR_EXHAUSTED`). | One change: `CHANGE_REP_RANGE` (a new range, weight re-set to match), `SWAP_VARIATION` (a similar exercise, often with finer weight steps), `SET_COUNT` (one set more or fewer), `EASY_WEEK`, `SWITCH_TO_DOUBLE` (double progression: add reps within a range, then weight). |
| `COARSE_STEP` | The next weight step is a big jump for this exercise (light dumbbell work, for example). | `SWAP_VARIATION` (finer steps), `SET_COUNT` (+1), `TAKE_THE_JUMP` (go up and restart at the bottom of the range). |
| `PROGRESS_BEYOND` | The user has outgrown the heaviest load available, or the assistance has reached zero. | `SWAP_VARIATION` (a harder version, or the unassisted exercise), `SET_COUNT` (+1). Frame it as good news. |
| `AT_MINIMUM_LOAD` | The lightest load available is still too heavy for the rep range. | `SWAP_VARIATION` (an easier version), `CHANGE_REP_RANGE` (a lower range). |
| `SKIP` | The exercise was left out of its routine several times in a row. | First ask why, warmly, in plain chat ("no judgement: what's getting in the way?"). Then `SWAP`, `MOVE` (to another session, within its time limit), `DROP` or `DROP_AND_REDISTRIBUTE` (its sets go to other exercises). Lead with the engine's recommendation unless the reason clearly points to another passing option (busy equipment or dislike: `SWAP`; no time: `MOVE` or `DROP`), and say why. If the reason is pain, handle it as a pain report (reference/checkin.md) and defer the `SKIP`. |
| `PAIN` | Pain reported where this exercise loads. | `SWAP` (only a swap no harsher on that area), `KEEP_REDUCED` (lighter loads, more reps in reserve), `DROP`, in the engine's order: for sharp, increasing, lingering or worse pain it recommends stopping (swap, else drop), and you state the pain rule. A `SWAP` blocked with `NO_ELIGIBLE_SWAP` means this is already the gentlest option for that area. |
| `REENTRY` | A break since the last session. | Restart about N % lighter and build back step by step; accept recommended. |
| `EASY_WEEK` | Recovery reported poor, performance dropping across exercises, many stalls (reactive), or one is simply due after a stretch of hard training weeks (planned). | A lighter week (fewer sets, slightly lighter loads, more reps in reserve) for one week's sessions; the run after it returns to the planned loads by itself. Frame it as part of good training. An active easy week can end early with the `END_EASY_WEEK` request. |
| `RESTRUCTURE_SHORTER` | Recent sessions ran over the time limit. | The engine's options (supersets, fewer sets, fewer exercises) with their minutes: "let's fit the plan to the time you really have". |
| `RESTRUCTURE_FEWER_DAYS` | Fewer sessions done than planned over recent weeks. | A plan for the suggested days a week: "a plan you can keep up beats a perfect one you can't". |
| `RETURN_TO_LEVEL` | A returning lifter's lighter first block is done and training is going well. | Move back to the normal volume for their level, or stay; the user decides. |
| `VOLUME_UP` | Mass goal, training and recovery going well. | A little more weekly volume for focus muscles, within the plan's limits, as the proposal's options give it. |
| `SAFETY_SWAP` | An exercise no longer fits a new injury, health answer, lost equipment, or Hevy's catalog. | The plan already holds the recommended replacement; the options are the alternatives. |
| `PROFILE_RESTRUCTURE` | A check-in change (days, time, plan type, exercise count, goals, experience, focus), or a new injury or health answer that makes the plan more conservative, needs a new layout. | The generator's options with their minutes and trade-offs, plus `KEEP_CURRENT`, `UNDO_CHANGE` or `KEEP_AS_IS` where listed. |

## 4. When the preview fails

`VALIDATION_FAILED` (exit 1) lists the blocking `details.findings` (`code`, `scope`, `params`). For each, say in plain
words which check failed, what caused it and what would fix it, then change the answer that caused it and preview
again. Never work around a check.

- `NOTE_OVER_BUDGET`: a translated note is too long for its budget: shorten the translation (section 10).
- The pain-rule check (C26) naming notes to shorten: the user's own text fills every exercise note of that routine to
  Hevy's note-length limit, so no note can take the pain-rule line. Ask them to shorten one of the named
  notes in the Hevy app, then run the preview again.
- The free-account check (C20): the plan needs more routines than a free Hevy account holds (4): retire a session
  instead of recreating one, or keep fewer sessions.
- Any other code: describe it from its code and scope (the engine reference named in SKILL.md lists them).

## 5. Held routines and notes at the cap

**`NOTE_AT_CAP`** (`{session, slot, labels}` in `warnings`; D-027). Before asking for confirmation, explain:

- That routine is not updated this run: one of its exercise notes, with the user's own text, is at Hevy's
  note-length limit, and refreshing it would hide a change that matters for safety. Every other routine is
  written as usual.
- Which exercise's note to shorten in the Hevy app (the slot's exercise in that session).
- Which changes wait: the preview's `changes` for that session (its effort, sets, a caution or a swap), the safety ones
  in plain words (for example "no set to failure", "stop a few reps short of failure", "a lighter weight"), so the
  user can follow them in that session until a later run writes the routine.
- Its own exercises' progression, and its proposals marked `held`, wait for the run that writes it: name them and ask
  nothing about them.
- Every later run explains it again until the routine is written; such a run is never "nothing new".

**`NOTE_REFRESH_SKIPPED`** (`{session, slot, labels}`): a note at the limit is sent as Hevy holds it, so the named
lines were not refreshed; nothing that matters for safety is hidden. Suggest shortening it so its lines can be
updated again.

**`ROUTINE_CHANGED_SINCE_SYNC`** (`{session}`): the user changed that routine in Hevy after this run read it, so it is
not written this run, even if `writes` still lists it (`apply` skips it). Before the confirmation say, for example:
"You changed Upper A in Hevy after I read it, so I'll leave it alone this time; the next run picks up your change."
Leave that session out of what will be written and out of the summary's changes. When its `changes` include a safety
change (a lighter load, a caution, a swap), state it in plain words so the user can follow it in that session
meanwhile.

**`FOLDER_NAME_KEPT`** (`{folderTitle, words, created}`): the plan folder's title holds words that match what the user
reported, and anyone they share the folder or its routines with can see it. Before the confirmation, say so from the
warning's message (when `created` is true, the new folder this run creates gets that title, and a folder cannot be
deleted through the API), and suggest renaming the folder in the Hevy app.

Any other warning: explain it from its message in plain words before the confirmation.

## 6. Showing the diff

Group by session (its routine title). One line per changed exercise: its name, old to new exactly as the engine's
`from` and `to` give them (in the user's unit), and the reason in plain words. Count unchanged exercises in one line.

```text
Upper A
- Bench Press (Barbell): 80 kg x 8-12 -> 82.5 kg, start at 8 reps. All sets reached 12.
- Seated Cable Row (Machine): 55 kg, aim for 11 reps (was 10). Same weight, more reps.
- Notes: DO and PROGRESS lines updated to match.
Lower A: unchanged.
Unchanged elsewhere: 9 exercises.
```

- Notes: give HOW and SWAP changes in full (they change only after a swap, for safety, or on request); for DO and
  PROGRESS lines say they were updated to match, unless the effort or set count changed.
- Edits from the app: "your change, kept". Re-fits (`REFIT`): "safer" or "updated to your new answers", with what
  changed. Safety swaps: the new exercise, why in general words, and the alternatives.
- Requested swaps: the new exercise and the user's reason; or, with `NO_ELIGIBLE_SWAP`, why none was possible: "no
  swap that is gentler on that area fits your equipment" (cause `harsher` for the user's pick: "the one you picked
  loads that area more, so I kept the current exercise"; cause `not_in_database`: "I have no joint data for that
  exercise, so I can't pick a gentler swap").
- `retire`: the routines to be retired; their title starts "RETIRED - " and the user deletes them in the app.
- `writes`: which routines get updated, leaving out any session named by `ROUTINE_CHANGED_SINCE_SYNC` or held back by
  `NOTE_AT_CAP` (section 5); flag a permanent create (`permanent: true`).
- Deferred proposals in one line. Kind `state`: say that nothing changes in Hevy.

Reason wording, by changelog kind (describe any other code from its kind and params; never guess a cause):

| Kind | Plain words |
| --- | --- |
| `LOAD_UP` | all sets reached the top of the range at the target effort: next weight step, reps back to the bottom of the range |
| `REPS_UP` | reps went up at this weight: aim one rep higher |
| `LOAD_DOWN` | sessions in a row below the range: a little lighter to get back into it |
| `REBASED` | the target moved to the weight actually used |
| `LINEAR_RESET` | a step back after missed reps, to build up again |
| `TOP_SET_AUTOREG` | the top set adjusted from the effort logged |
| `CALIBRATED` | a working weight found |
| `RANGE_CHANGE`, `SETS_CHANGE`, `METHOD_SWITCH`, `SWAP` | from an accepted proposal or a request: name which |
| `OVERLAY_ADDED`, `OVERLAY_REVERSED` | an easy week or pain reduction starts; it ends and the planned loads return |
| `PAIN_HOLD` | lighter where it hurts; the Hevy note says only "Lighter this week", never why |
| `REENTRY`, `CEILING_CLEARED` | restarting lighter after a break; back to the weight from before the break |
| `RESTRUCTURE`, `RETIRED`, `UNRETIRED` | sessions reshaped, retired, or brought back |
| `ADOPTED_EDIT` | your change in the app, kept |
| `CORRECTION` | corrected after a logged workout was edited or deleted |
| `REFIT` | brought in line with your updated answers or the planner's updated rules |
| `PROFILE_UPDATE` | your check-in answers saved in the local plan only |
| `BODYWEIGHT_UPDATE` | body weight updated for bodyweight exercises |
| `RULES_UPDATE`, `ROLLBACK` | the planner's rules updated; restored from an earlier version |

## 7. Confirm, dry run and apply

- Show the diff, then any held or skipped routine and the other warnings (section 5), then name permanent writes ("a
  new routine or folder cannot be deleted through Hevy's API"), then ask SKILL.md step 8's question: "Change
  something" first, "Apply changes", "Not now", no option marked recommended, because a question that times out can be
  submitted with its first option (D-051). The "Apply changes" description says what is written: the routines named in
  `writes`; for kind `state` only the local plan's records; for a local-only plan the local plan files.
- Only an explicit "Apply changes" runs the write (SKILL.md rule 1). A timed-out or empty answer, or one the tool
  submitted with the user marked away, runs nothing whatever label it names: ask again in plain chat and wait.
- "Apply changes": run the preview's `command` exactly. The result gives `applied`, `version`, `verification`,
  `writes` and `retired`. Report the read-back: "verified" means Hevy holds exactly what was sent; otherwise name the
  routines that did not match: the version is marked unverified and the next run checks them again. A write with
  status `changed-during-run` was left alone because the routine changed in Hevy just before the write: say so as in
  section 5; the next run picks it up.
- Exit 5, nothing written:
  - `RUN_SUPERSEDED` (the plan changed since the sync; `recalc-preview` raises it too) or `RUN_STALE` (the preview is
    too old to apply): previewing the same run again cannot work. Start again at SKILL.md step 3 with a new
    `recalc-sync`, write its new `runId` into the answers file, keep the check-in answers, profile changes and
    requests, keep an earlier reconcile answer or decision only where its question or proposal id comes back, and ask
    the new report's questions. For an undo, run `rollback-preview` again instead (section 9). Show the new preview
    and ask for confirmation again: a new token never inherits the earlier answer.
  - `JOURNAL_OPEN`: an interrupted save is open: run `recalc-sync` for its `pending` question and settle it first.
    `JOURNAL_NOT_DISCARDABLE`: part of that save was already written, so it can only be finished ("Finish update").
  - `TOKEN_MISMATCH`, `QUESTIONS_OPEN`, `VALIDATION_STAMP_MISSING`, the re-check's `VALIDATION_FAILED` or any other
    code: preview again with the same answers file, show it and ask for confirmation again.
- Exit 6 (`PARTIAL_APPLY`, `WRITE_BUDGET_WAIT`): some routines may already be updated and the save is held open;
  every id is recorded, so nothing is written twice. Tell the user how long the engine says to wait (`details.waitSec`,
  if given) and ask them to reply "Finish update" once it has passed; run the same command (`details.command`) only on
  that typed reply, never with `sleep` or another command to wait. Later is fine too, even on a later day: the
  `pending` question (SKILL.md step 3) resumes it.
- A local-only plan: the apply writes `plans/<id>/plan.md` and `plans/<id>/hevy-entry.md`; say where they are, that
  the changes are typed into Hevy by hand, and which routines to edit, from the new `hevy-entry.md`.
- "Not now": nothing changes in Hevy or locally, and the next run starts from the same workouts. When this run held a
  pain report, an injury (`profileChanges.injuries`) or a health change:
  - say plainly that the report is not saved either, so Hevy keeps the old loads and you will ask about it again next
    time;
  - give the pain rule in the safety text's words and the changes to follow in the affected sessions meanwhile, from
    the preview's `changes` for those exercises, in plain words (for example "use the lighter weight", "stop a few
    reps short of failure", "do the swap instead"), as for a held routine (section 5);
  - name the red flags from the safety text; for a red flag already described, repeat its advice;
  - then close with the summary (section 8).
- A dry run on request: the same command without `--confirm`. Report its `wouldWrite` lines (method, routine title,
  exercise and set counts) and its `writePlan` path (`writeplan.json`, which lists every request in full). Nothing is
  sent or saved.

## 8. The summary

A few short lines, encouraging and specific:

- What changed and why: the biggest changes first, the rest counted.
- Retired routines: "Delete 'RETIRED - ...' in the Hevy app; Hevy's API can't delete routines."
- A held routine: the note to shorten, and the changes to follow meanwhile.
- A routine skipped by an unanswered or "Not now" question: it stays as it is in Hevy, and the question comes back next
  run.
- Proposals deferred or declined, check-in answers that were skipped (the data decided those), and check-in
  questions the user declined (nothing was recorded for them; the existing protections stay).
- A key pasted in this session (SKILL.md rule 3; also when the run stopped early, was not applied or found nothing
  new): recommend replacing it now that the run is over, as `docs/skills/api-key.md` section 5 says (revoke, then
  generate, then the user puts the new key in `.secrets/hevy.env` themselves, never in the chat).
- When pain came up: the pain rule in the safety text's words ("Pain-free or mild, non-worsening discomfort is fine.
  Sharp, increasing or lingering pain means stop that exercise and use its swap.") and the red flags.
- RPE tracking (RPE: rate of perceived exertion, how hard a set felt): run
  `node engine/cli.mjs plan-show --plan <id> --handover`; when its `rpe.suggestTracking` is true, say that logging
  RPE gives the planner better data, and that it is turned on at Profile > Settings (gear icon) > Workouts > RPE
  Tracking, in one line.
- The next run: any time; every week or two is ideal. After an easy week, the next run returns to the planned loads.

## 9. Rollback

1. Run `node engine/cli.mjs versions --plan <id>` and show the recent versions with their date and summary (`--all`
   adds the local-only record versions, rarely needed).
2. Ask which version, and what to undo (header "Undo"): "Everything" (recommended; `--scope all`), "Exercises only"
   (`--scope structure`: that version's sessions and exercises with today's weights), "Weights only" (`--scope loads`:
   today's exercises with that version's weights and targets). One exercise's weight change: `--scope loads --track
   <trackId>`, with the track id `plan-show --plan <id>` lists for it.
3. Run `node engine/cli.mjs rollback-preview --plan <id> --to <version>` with the chosen flags. It reads Hevy first
   (GET only) and takes no answers. A `pendingApply` in its result: settle the interrupted save first (SKILL.md step
   3).
4. Show every change (old to new), flag any restored weight heavier than today's (`ROLLBACK_HEAVIER_LOAD`), the
   re-fits to the current profile, rests kept from that version ("your rest from version N, kept"), supersets split,
   and that the workouts logged since then stay counted and are not applied twice. `NOTE_QUESTION_HELD`: a routine
   whose note line the user edited is held back, because a rollback asks nothing; the next recalculation asks and
   writes it. `ROUTINE_DELETED`: a routine Hevy no longer has is left out; the next recalculation asks whether to
   recreate it.
5. A conflict (`VALIDATION_FAILED`): an exercise now excluded by an injury, missing equipment, a shorter time limit or
   the free-account cap blocks the rollback. Say what blocks it and the fixes: safety and hard limits come before
   restoring an old version.
6. A held routine (`NOTE_AT_CAP`): that routine stays as it is in Hevy, which note to shorten, and the next run writes
   it (section 5).
7. Confirm and apply as section 7; summarise as section 8.

## 10. A plan in another language

The plan's notes are in the user's language. A phrase without a translation is written in English, so after a preview
that brings a swap or a new injury region, and when the preview fails with `NOTE_OVER_BUDGET`, run
`node engine/cli.mjs phrases --plan <id> --lang <code>` (the plan's language) and translate every listed phrase within
its `maxLength`, keeping its placeholders and including every `region.<id>` label it lists. Keep the wording general,
never the user's condition: the engine refuses personal phrases (`PHRASE_PERSONAL`). Write
`plans/_inbox/phrasebook.json` as `{"schema": "phrasebook/1", "lang": "<code>", "phrases": {"<key>": "<text>"}}` and add
`--phrasebook plans/_inbox/phrasebook.json` to every later `recalc-preview` of this run (without the flag the preview
falls back to the plan's stored phrasebook). An `INPUT_INVALID` or `PHRASE_PERSONAL` on the phrasebook lists the
phrases to fix in `details.problems`.
