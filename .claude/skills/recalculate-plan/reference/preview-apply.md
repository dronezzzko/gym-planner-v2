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
11. When the preview does not add up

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
  `validation`, `notesOutdated`, `suggestions` (what the run did not do and why, such as a swap request it could not
  make: section 6, "Requested swaps"), and, once nothing is open, `token` and `command`. Kind `prescription`: routines
  in Hevy change. Kind `state`: only the local plan records change (processed workouts, decisions); nothing is written
  to Hevy. Kind `none`: nothing to change, no token, unless `pendingApply` is present: then an interrupted save is
  open, nothing was recalculated, and the `pending` question comes first (SKILL.md step 3). A kind `none` preview
  still carries `suggestions`: when one says a request of the user's changed nothing, tell them why before you stop.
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
how many; never add one or hold one back. A suggestion it keeps back for now (a stall behind an easy week, or one past
the few it shows per update) waits by the planner's rules, never because the preview missed it: when you learn of one
(an `EASY_WEEK`'s `held`, or `plan-show` listing it as open after the save), say that a later update offers it, never
that you could not ask about it.

**How to present one.** One line on what the data shows (the reason, with the numbers its params give), one line on
the proposed change and what it means, then the question. A plateau, a skipped exercise or a missed week is normal
training life: no scolding, no guilt. Every number you say comes from the proposal (its reason params and options) or
that exercise's own prescription, never from another exercise and never from this file: the planner's rules can be
tuned.

- The reason's params say what the data shows, and nothing more. A `STALL` gives, by its code: `NO_PROGRESS` the
  sessions without progress (`exposures`) and the days they span (`spanDays`, said in days, never turned into weeks);
  `REPEATED_REDUCTIONS` how often the weight was lowered (`reductions`); `LINEAR_EXHAUSTED` the resets (`resets`).
  No param gives a weight, reps or seconds the lifter logged, so never say what they lifted, did or held.
- A weight, range or hold you name beside the reason is the plan's, said as the plan's: that exercise's row `to` in
  this run's `changes` (its `base.to` when `to` is lighter, section 6), else its `load`, `sets` and `reps` in
  `plan-show --plan <id>`.
- Describe a range option (`CHANGE_REP_RANGE`, `SWITCH_TO_DOUBLE`) by its own `load`, `repRange` and `target` against
  that prescription: "the same weight" when its `load` is the current one, and "a new range" or "a fresh range" only
  when its load or its range differs from the current ones.

For example, with `exposures` 3 and `spanDays` 15, and a `CHANGE_REP_RANGE` at 82.5 kg with 6-10 and `target` 6: "Your
bench press (80 kg for 8-12 in the plan) hasn't moved on in three sessions over 15 days. That's a normal plateau. I
suggest a lower range with a heavier weight, 82.5 kg for 6-10, restarting at 6: a fresh range often gets things moving
again." Call it "the planner", never "the engine", and say options in plain words ("a similar exercise with smaller
weight steps", not "a finer-stepped variation").

**Options.**

- Offer only options with `validatorOk` true, the recommended one first. Mention a blocked option in one line when
  the user might expect it, with its reason in plain words (for example `NO_ELIGIBLE_SWAP` on a swap: "no similar
  exercise fits, or the one that would is already in that session"; `RECENT_EASY_WEEK`: "an easy week is running or
  ended only recently, so another one is not the answer now"); never offer it as a choice. When no option passes,
  explain why and leave the proposal unanswered (deferred).
- When `recommended` names a blocked option while another option passes, the planner's pick waits (a stall whose
  best change does not fit now, for example). Put "Not now" first, marked Recommended, and say which change the
  planner would pick and why it cannot be made now; then the passing options in the engine's order, none marked, then
  "No thanks" as room allows. Never make another passing option the recommendation. `PAIN` and `SAFETY_SWAP` keep
  their own options (below).
- An option blocked by the session's time (`TIME_CAP`, or the time check `C5`): the planner plans each session a
  margin under the user's limit, for its own estimate's error, and this option would go past what it plans for. Say
  "past your N-minute limit" only when the option's `overBudget` has `withinCap` false (N is its `capMin`); with
  `withinCap` true, say that it would still fit inside their N-minute limit but not inside the planner's margin for
  that session (`overBudget.session`). Without `overBudget`, say "past the time the planner plans for that session",
  never that it passes their limit. The margin is never spent on an option: if the user wants that change anyway, a
  longer time limit is theirs to report (the check-in's time change).
- An option for one exercise can carry what that exercise gets from the next session if it is chosen: `load` (text in
  the user's unit, quoted as given), `repRange`, `target` (the reps to restart at), `expectedReps` (the reps the
  planner expects at that weight, given when they fall below the range) and `sets` (a set-count option's new count).
  Quote these for that option, never the current range or this run's `changes`.
- A range option (`TAKE_THE_JUMP` with a `repRange`, `CHANGE_REP_RANGE`, `SWITCH_TO_DOUBLE`) re-bases the range. Its
  `repRange` is the range the routine shows from the next session on at the option's weight, the one the note's DO
  line and Hevy's set rows will hold. Its top can sit above the exercise's usual range, because a big next weight step
  raises it (section 6, a rep range that moves with the weight). Quote it as given. Never give the option another
  range, and never work one out: no "the reps build back toward 12" when the option gives 6-19.
- A swap option carries no numbers: it changes the exercise. Its `swapTo` gives `name`, the exercise it swaps in as
  Hevy shows it, and `method` (`from`, `to`) when the new exercise progresses another way (for example `top_backoff`
  to `double`: a heavy top set with lighter back-off sets becomes straight sets in a rep range). Name that exercise,
  and say that change, before the user chooses. Only for a swap option without `swapTo`, say that it swaps in a
  similar exercise, which the next preview names before anything is saved; never name one yourself.
- Up to 4 options: the recommended, then other passing options in the engine's order, then "Not now" (`defer`) and
  "No thanks" (`decline`) as room allows and as this table allows them (`RETURN_TO_LEVEL` also gets "More days or
  time", below; a blocked recommendation puts "Not now" first, above).
- `SAFETY_SWAP`: no keep, decline or defer: keeping the exercise would break a safety or equipment check; say why in
  general words. `PAIN`: offer only its own options. `PROFILE_RESTRUCTURE`: only its listed options (`KEEP_CURRENT`
  "keep the current plan" appears only when the current plan still works; `UNDO_CHANGE` "undo the change";
  `KEEP_AS_IS` "keep it as is").
- Record `{"action": "accept", "option": "<id>"}`, `{"action": "defer"}` or `{"action": "decline"}` under the
  proposal's id. An unanswered proposal is deferred: it stays open and the automatic rules keep running.
- A decline pauses it for a while: a stall for a few more sessions of that exercise; `COARSE_STEP`,
  `PROGRESS_BEYOND` and `AT_MINIMUM_LOAD` until that exercise's weight changes; a skip or a plan-wide proposal for a
  few weeks unless things get worse. Say so in one line, in those general words unless the proposal's params give the
  length. Give "Not now" and "No thanks" one plain sentence each on what happens next: "Not now" asks again at the
  next update while the plan carries on as it is; "No thanks" is not asked again for that time.
- `held: true`: it waits with a held routine (section 5); name it and ask nothing about it.
- Accepted options apply one at a time in a fixed order. One that no longer fits with the others comes back shown as
  blocked with the reason and stays open: explain it, and ask again only if another option would suit the user.

| Kind | What it means | Options and framing |
| --- | --- | --- |
| `STALL` | No progress for several sessions over a couple of weeks or more (`NO_PROGRESS`), the weight lowered more than once recently, a sign of fatigue (`REPEATED_REDUCTIONS`), or simple session-to-session weight jumps have run their course (`LINEAR_EXHAUSTED`). | One change: `CHANGE_REP_RANGE` (another range at the weight the option gives, which can be the current one: its `load`, `repRange` and `target`, above), `SWAP_VARIATION` (a similar exercise, often with finer weight steps), `SET_COUNT` (one set more or fewer), `EASY_WEEK` (a lighter week for this exercise alone, see below), `SWITCH_TO_DOUBLE` (double progression: add reps within a range, then weight). See below. |
| `COARSE_STEP` | Every set is already at the top of the range, and the next weight step is a big jump for this exercise (light dumbbell work, for example). | `SWAP_VARIATION` (a similar exercise with smaller weight steps), `SET_COUNT` (+1), `CHANGE_REP_RANGE` (only after an earlier step up did not hold: the next weight up with a lower range), `TAKE_THE_JUMP` (the next weight up from the next session, with the range and restart reps the option gives). See below. |
| `PROGRESS_BEYOND` | The user has outgrown the heaviest load available, the assistance has reached zero, or an exercise without a weight has reached its most reps or seconds. | `SWAP_VARIATION` (a harder version, the unassisted exercise, or, when no harder one exists, a similar exercise that can go heavier: one that takes added weight, or the same movement on other equipment the user has), `SWITCH_TO_DOUBLE` (only for an exercise with fixed reps: the same weight with a rep range to climb, by its own `load`, `repRange` and `target`), `SET_COUNT` (+1). Say it plainly, never as good news. See below. |
| `AT_MINIMUM_LOAD` | The lightest load available is still too heavy for the rep range. | `SWAP_VARIATION` (an easier version), `CHANGE_REP_RANGE` (a lower range). |
| `SKIP` | The exercise was left out of its routine several times in a row. | First ask why, warmly, in plain chat ("no judgement: what's getting in the way?"). Then `SWAP`, `MOVE` (to another session, within its time limit), `DROP` (it leaves the plan's routines; nothing takes its sets) or `DROP_AND_REDISTRIBUTE` (the sessions are laid out again without it, which can bring in another exercise). `MOVE` and `DROP_AND_REDISTRIBUTE` name what they change: before the user chooses, name every exercise in the option's `added` (put in a routine that does not have it now: the exercise `MOVE` moves, and any exercise either brings in) and `removed`, each by name and routine title ("Reverse Crunch moves from A - Full Body to C - Full Body; Lateral Raise (Dumbbell) joins A - Full Body"); never name one these lists do not give, and never call a layout that brings in an exercise a plain redistribution of sets. A `DROP` offered with `decisions` (when no other option passes) leaves what they name below the plan's aim, a muscle below its weekly minimum for example: say so before the user chooses. Lead with the engine's recommendation unless the reason clearly points to another passing option (busy equipment or dislike: `SWAP`; no time: `MOVE` or `DROP`), and say why. Busy or missing equipment, or a dislike: a swap is the way forward, and never call one impossible from a blocked `SWAP` alone (see below). If the reason is pain, handle it as a pain report (reference/checkin.md) and defer the `SKIP`. |
| `PAIN` | Pain reported where this exercise loads. | `SWAP` (only a swap no harsher on that area), `KEEP_REDUCED` (lighter loads, more reps in reserve), `DROP`, in the engine's order: for sharp, increasing, lingering or worse pain it recommends stopping (swap, else drop), and you state the pain rule. A `SWAP` blocked with `NO_ELIGIBLE_SWAP` means the planner has no gentler exercise to put there: none fits that area and the equipment (this is already the gentlest option), or the one that would is already in that session. |
| `REENTRY` | A break since the last session. | Restart about N % lighter and build back step by step; accept recommended. |
| `EASY_WEEK` | Recovery reported poor, performance dropping across exercises, many stalls (reactive), or one is simply due after a stretch of hard training weeks (planned). | A lighter week (fewer sets, slightly lighter loads, more reps in reserve) for one week's sessions, the whole plan (a `STALL`'s own `EASY_WEEK` covers one exercise, below); the run after it returns to the planned loads by itself. Frame it as part of good training. An active easy week can end early with the `END_EASY_WEEK` request. See below. |
| `VOLUME_DOWN` | The signals of a reactive easy week (`POOR_RECOVERY`, `BROAD_DROP`, `MANY_STALLS`) came soon after an easy week (the plan's, or one on every exercise), so another one is not the answer yet. | `REMOVE_SETS` ("Remove sets", recommended): a temporary set cut, one working set fewer on the exercises the signal touches, at the same weights and effort, for as long as an easy week lasts; the plan's own sets come back by themselves after it. See below. |
| `RESTRUCTURE_SHORTER` | Recent sessions ran over the time limit. | The engine's layouts in its order, "Supersets" (`SUPERSETS`), "Fewer sets" (`FEWER_SETS`) and "Fewer exercises" (`FEWER_EXERCISES`), each with what it costs and whether it fits at the user's own pace, and, when none fits, the time limit question (`capQuestion`): "let's fit the plan to the time you really have". See below. |
| `RESTRUCTURE_FEWER_DAYS` | Sessions missed again and again over recent weeks; one block of missed sessions (a holiday, an ill week) never raises it on its own. | A plan for the suggested days a week: "a plan you can keep up beats a perfect one you can't". See below. |
| `RETURN_TO_LEVEL` | A returning lifter's lighter first block is done and training is going well. | Move back to the normal volume for their level, or stay; the user decides. See below. |
| `VOLUME_UP` | Mass goal, training and recovery going well. | A little more weekly volume for focus muscles, within the plan's limits, as the proposal's options give it. |
| `SAFETY_SWAP` | An exercise no longer fits a new injury, health answer, lost equipment, or Hevy's catalog. | The plan already holds the recommended replacement; the options are the alternatives. A `DROP_AND_REDISTRIBUTE` among them (no swap fits and the plan needs the exercise's sets elsewhere: the sessions are laid out again without it) can bring in another exercise: name every exercise in its `added` and `removed`, each with its routine title, as for a `SKIP`'s. |
| `PROFILE_RESTRUCTURE` | A check-in change (days, time, plan type, exercise count, goals, experience, focus), or a new injury or health answer that makes the plan more conservative, needs a new layout. | The generator's options with their trade-offs (and their minutes when the options give them), plus `KEEP_CURRENT`, `UNDO_CHANGE` or `KEEP_AS_IS` where listed. |

**The kinds that need more than one line:**

- A `STALL`'s `EASY_WEEK` covers that exercise alone: for one week it gets fewer sets, more reps in reserve and, where
  it has a weight, a lighter one, in every session that has it, while every other exercise goes on as planned (and can
  step up). Say so before the user chooses, in the description and in the option ("Easy week: one lighter week for the
  plank only, then back to its plan"), never "both sessions", "your sessions" or a lighter week for the plan. A lighter
  week for the whole plan is only ever the `EASY_WEEK` proposal. Blocked with `RECENT_EASY_WEEK`: Options above.
- `COARSE_STEP` opens only when every set is already at the top of the range (the reason's `top`), so `TAKE_THE_JUMP`
  applies at once, from the next session: never describe it as a later step ("when you reach the top"). Quote the
  current range as this run's `changes` give it for that exercise; when it changed in this run, say so ("the range is
  now 12-25, it was 12-20"). Describe `TAKE_THE_JUMP` only from the option's own numbers (Options above), before the
  user chooses: the next weight (`load`); with `repRange`, the range the routine shows from the next session on: its
  bottom comes down to the reps the lifter can do at the heavier weight, and its top leaves room to add reps before the
  next big step ("12-25 at 5 kg becomes 6-19 at 7.5 kg, restarting at 6 reps"); the reps to restart at (`target`), never
  the current range's bottom; with `expectedReps` and no `repRange`, that the planner expects only about that many reps
  at the heavier weight, below the range. If the reps then fall below the range in sessions in a row, the planner brings
  the weight back down. When the reason's params carry `jumpFailed` (an earlier step up to that weight did not hold the
  range; `reps`, the reps reached there; `at`, the last of those sessions), say so before the user chooses, and what
  differs this time: `CHANGE_REP_RANGE` keeps the heavier weight with a lower range those reps already meet (its own
  `repRange`, `load` and `target`); `TAKE_THE_JUMP` blocked with `JUMP_FAILED` is not repeated until the lifter has done
  more at the current weight than before that step (`improved`); with `improved` true, say that they have. When no
  option passes, say the weight stays where it is, with the reps at the top of the range, for now.
- A load in a proposal's reason params (`load`, also inside `jumpFailed`) is text in the exercise's unit, as Hevy
  shows it ("35 lb per dumbbell"): quote it as given, never convert it.
- A note's PROGRESS line at a ceiling reads, for example, "all sets at 15 -> heaviest weight, so stay there;
  recalculate-plan looks for a next step." ("least assistance, so stay there; ..." on an assisted exercise, "stay there;
  ..." on one without a weight; shorter notes "heaviest weight, stay there", "least assistance, stay there" or "stay
  there"). It means: stay at that limit (that weight, the least assistance, or no weight at all) with the reps at the
  top of the range, and this update looks for a next step (`PROGRESS_BEYOND`). A line that names the next weight and
  adds "a big step, so recalculate-plan asks first" ("big step, ask first") means: once every set reaches that number,
  this update offers the jump (`COARSE_STEP`). Say so when such a proposal is shown for that exercise, so the note and
  the choice never read as two different instructions. "ask for a harder variation" and "ask for an easier one" appear
  only in a week-one calibration line ("week 1 = calibration: set 1 over 12 -> ask for a harder variation; ..."): the
  next update reads set 1's logged reps and the planner sets the next step from them; a swap the user wants now goes
  through the check-in's swap question.
- In a local-only plan this skill reads no logged sets, so no `COARSE_STEP` or `PROGRESS_BEYOND` ever opens there.
  Its big-step line reads, for example, "all sets at 15 -> add 2.5 kg, restart at 8; a big step: under 8 twice -> step
  back." ("under 8 twice -> back"), and the lifter takes that step alone: once every set reaches the top, the weight
  the line names, restarting at its number (the bottom of the range the set rows show), and back to the earlier weight
  if the reps fall under that number in two sessions in a row. The planner writes that line in every local-only note,
  so a note that still reads "recalculate-plan asks first" ("ask first") was typed in from an earlier version: it is
  taken the same way, restarting at the bottom of the range its set rows show (this skill cannot ask), and when this
  run's `notes` change that line, the user types the new one in (section 7). Every other rep-range line with a weight to
  take back says when to step back too, and to widen the range first, for example "all sets at 20 -> add 2.5 kg per
  dumbbell, restart at 12; under 12 twice in a row -> drop about 10%, then work up to 30 reps before the next step."
  ("under 12 twice -> drop 10%, up to 30 reps first"): when most sets fall under that number in two sessions in a row,
  a new heavier weight included, the next session is about 10% lighter (at least one weight step), and the lifter works
  up to the reps it names before trying the heavier weight again. A line without that number gives the drop alone; a
  note too long for the rule leaves it out, and it holds all the same (docs/skills/local-only.md). Only a ceiling line
  ("looks for a next step") waits, for a swap the user asks for at a check-in.
- `PROGRESS_BEYOND`: say plainly what holds the exercise, from the reason's `code` and `params`, and never call a
  limit a weight limit unless the reason says so. Every set at the top is a result you may praise (SKILL.md rule 10);
  the limit itself is a trade-off, never good news, a win or "maxed out":
  - `NO_HEAVIER_LOAD` with a `load` above zero: it has reached the heaviest weight available for it (`load`, as given,
    such as "50 lb per dumbbell");
  - `NO_HEAVIER_LOAD` with no `load` or a `load` of zero (such as "0 kg added"): it has reached the most reps this
    exercise allows (`top`); with a `cap` as well (a carry), the most time or distance;
  - `AT_DURATION_CAP`: the most seconds it allows (`cap`);
  - `NO_ASSISTANCE_LEFT`: the user no longer needs the assistance.

  Once per run, list every exercise held at such a limit (this preview's `PROGRESS_BEYOND` proposals and the open ones
  in `node engine/cli.mjs plan-show --plan <id>`'s `proposals`), each with what holds it, the same list wherever you
  mention it. A swap option that passes is the way forward: name the exercise its `swapTo` gives (a harder version,
  the unassisted exercise, or a similar exercise that can take more weight); a passing `SWITCH_TO_DOUBLE` keeps the
  exercise and its weight and lets the reps climb a range (Options above). Say what would open more options only
  for an exercise with no passing swap, once per run, and only what its options show: heavier weights (a check-in
  equipment change) only for an exercise held by its weight (the first case above); a longer session (a check-in time
  change) only when its `SET_COUNT` is blocked by the session's time (`TIME_CAP` or `C5`, worded as Options above
  says). Never offer heavier weights for an exercise held by its reps, seconds or assistance. Do not repeat that
  explanation in later messages of the run, the summary included (section 8). When no option passes, say the exercise
  stays where its note says ("stay there"): at that limit, with the reps (or seconds) at the top, for now.

  **The ceiling hold** (D-082): an exercise held by the heaviest weight (the first case above) whose options all fail
  holds there. State the trade-off plainly, once per run, with that list: it has no next step within their equipment,
  so it keeps training at that weight (the reason's `load`, as given) with every set at the top (`top`, when the
  reason gives it; else its reps in `plan-show`), without progressing; heavier weights unlock it (a check-in
  equipment change: heavier dumbbells, for example, or a gym). Never call it good news, never promise that the
  planner finds another way, and offer no slower tempo, paused reps or reps past the top: the planner has no rule
  for them.
- `SKIP` for a busy or missing station (or an exercise the user dislikes): offer the swap. A passing `SWAP` names in
  `swapTo` the exercise the planner priced: lead with it and name that exercise. A blocked `SWAP` says only that what
  the planner priced for it does not fit; another exercise may still fit. So never tell the user a swap is impossible
  from it: run `node engine/cli.mjs shortlist --plan <id> --slot <key> --reason equipment` (`--reason dislike` for a
  dislike) and, when it lists options, offer up to two of them in its order, each named, then the `SKIP`'s passing
  options as room allows (no "You choose" here: a named pick is tried first, then the planner's own swaps). A swap
  picked there is a `SWAP` request with that reason and the picked `entryId` (reference/checkin.md section 5), and the
  `SKIP` is left unanswered; the next preview makes that swap or the next one that fits, or its `suggestions` say why
  none could be made (section 6, "Requested swaps"). Say that no swap fits only when that shortlist is empty or the
  request's `NO_ELIGIBLE_SWAP` says so, and then offer the `SKIP`'s passing options.
- `EASY_WEEK`: give its reason from its code and params (`PLANNED`, due after a stretch of hard weeks;
  `POOR_RECOVERY`; `BROAD_DROP`; `MANY_STALLS`), naming the exercises when the params or the open proposals name them;
  never add a cause of your own. A reactive easy week's `held` lists the tracks of exercises that stalled this run
  (`plan-show --plan <id>` gives each exercise's `trackId`): their stall proposals wait, because the easy week comes
  first and a stall after hard weeks often eases with it. Name each with its weight from this run's `changes` or
  `plan-show`, give no session count (the preview gives none), say that the easy week comes first, and that if the
  exercise still has not moved afterwards a later update offers a change for it. A planned easy week holds no stall
  back, so a `STALL` can appear beside it: present each as its own choice. When every stalled exercise you can name
  is held only at a limit (an open `PROGRESS_BEYOND` or `COARSE_STEP`), say plainly that a lighter week does not change
  that limit, so the user can weigh it.
- `VOLUME_DOWN` (a set cut): give its reason from its code as for `EASY_WEEK` above, and say why it is not an easy
  week: one ended only recently (the preview's `suggestions` also hold `FATIGUE_AFTER_RECENT_EASY_WEEK`). Before the
  user chooses, describe `REMOVE_SETS` as temporary: one working set fewer on the number of exercises its reason's
  `tracks` gives (the next preview names each, section 6), the same weights and effort, until each session has been
  done once with it, about a week; the update after that brings the plan's own sets back by itself. Never present it
  as a lasting cut of the plan's sets, and never as an easy week (`END_EASY_WEEK` does not end it). Then ask in plain
  chat, warmly and once, whether anything else is going on (sleep, stress, illness, a busy stretch), since tiredness
  this soon after an easy week often has a cause outside training; a pain or health change it brings up is a
  check-in answer (reference/checkin.md), and anything else changes nothing in this run.
- A new layout's options (`RESTRUCTURE_SHORTER`, `RESTRUCTURE_FEWER_DAYS`, `RETURN_TO_LEVEL`, `PROFILE_RESTRUCTURE`)
  can carry, besides `profile` (the profile change it makes) and `decisions` (the trade-offs accepting it records):
  `volume`, the weekly working sets before and after (`setsBefore`, `setsAfter`) and, for each muscle in `weekly`, its
  weekly sets before and after (half sets come from indirect work), with the muscles that gain (`raised`) and lose
  (`lowered`) sets; `minutes`, each session's estimated minutes under that layout, by session key; `reordered`, the
  sessions whose exercise order changes, each with the order before and after by `entryId` (`plan-show` names them)
  and `byUser: true` when the order it changes is one the user set in the Hevy app; `removed`, the exercises the layout
  takes out of a session, each with `session` (the session key; `plan-show` gives its routine title) and `name` (the
  exercise as Hevy shows it): a session the layout no longer has lists all of its exercises, and an empty list means it
  keeps every exercise where it is; on a `SKIP`'s `MOVE` or `DROP_AND_REDISTRIBUTE` and a `SAFETY_SWAP`'s
  `DROP_AND_REDISTRIBUTE`, `added`, the exercises the layout puts in a session that does not hold them now, each with
  `session` and `name` (the `SKIP` row above says how to give them); on a `RESTRUCTURE_SHORTER`, `RESTRUCTURE_FEWER_DAYS` or `RETURN_TO_LEVEL` option,
  `pairs`, the superset pairs the layout makes that the plan does not already have, each with `session` (the session
  key), `entryIds` (the paired exercises by `entryId`, in order) and `names` (their Hevy titles, in the same order;
  name each pair from these), absent when it pairs nothing new; and, on a `RESTRUCTURE_SHORTER` option, `paced` (below). Give what an option carries, in plain words: the
  muscles in `lowered` as a cost, every exercise in `removed` by name and routine title ("Romanian Deadlift (Barbell)
  leaves Lower A"; an exercise can leave one session and stay in another, so never say it leaves the plan), every pair
  in `pairs` by name and routine title, the minutes against the time limit (the option's own `profile.sessionCapMin`
  when it raises it), and every session in `reordered`, all before the user chooses. Never estimate what an option does
  not give, never name an exercise as going that `removed` does not list, and never name a pair that `pairs` does not
  list.
- A `reordered` entry with `byUser: true` changes an order the user set in the Hevy app themselves: before the user
  chooses, say that it was their own change and that this layout changes it ("In Full Body A you moved Bent Over Row
  first in the app; this layout puts Leg Press first again"). Then say how they can keep their order, from what the
  proposal offers: another passing option with no `byUser` entry for that session leaves their order as it is (name it);
  "Not now" or "No thanks", where offered, keeps the current plan with their order; and after saving this layout they
  can move the exercises back in the Hevy app, and the next update keeps that as their change (it asks only if the order
  breaks one of the plan's rules). Add no option of your own for it (D-063). Without `byUser`, say only that the order
  changes, never whose order it was.
- `RESTRUCTURE_SHORTER`: first what the data shows, from the reason's params: each session's logged minutes beside
  the planner's estimate (`sessions`, `docs/skills/engine.md` section 5). Then each option in the engine's order, by
  its label: "Supersets" (`SUPERSETS`) pairs exercises; "Fewer sets" (`FEWER_SETS`) keeps every exercise in its
  session (its `removed` is empty) and trims working sets evenly across each session, never below the planner's
  minimum for an exercise and never adding one; "Fewer exercises" (`FEWER_EXERCISES`) takes exercises out. Give each
  option's cost from its `decisions`, `volume` and `removed` (for "Fewer sets", the sets it takes: `volume.setsBefore`
  and `setsAfter`, and the muscles in `lowered`), and its minutes only when the option gives them (never estimate). An
  option's `minutes` are the planner's estimates; its `paced` gives the same sessions at the pace the user's sessions
  really run: `pace` (the reason's), `minutes` (each session at that pace, by session key) and `fits` (true when every
  session then stays within their time limit). Say per option whether it fits, with its longest session in
  `paced.minutes` against the limit ("at your pace its longest session would take about 65 minutes, past your 60").
  The planner recommends a layout that fits when one does; of those that fit, one that keeps every exercise and only
  takes muscles below their weekly minimum comes before one that removes an exercise, trains a muscle only once a week
  or leaves a neglected area without its direct work (D-086), so say that when you give its reason. When every option
  that carries `paced` has `fits` false, say so plainly before any recommendation: none of these layouts fits their
  limit at the pace their sessions run. The planner's pick (`recommended`) is then the layout that comes closest to the
  limit at their pace, whatever it costs (D-084: the time limit comes before the weekly minimums). Before the user
  chooses, state its whole cost: every muscle its `decisions` take below the weekly minimum, with its weekly sets before
  and after where `volume.weekly` gives them, every exercise in its `removed` by routine title, and its longest session
  at their pace against the limit. Keep it first, marked Recommended, as the engine gives it; "Not now" (the plan stays
  as it is, further past the limit) comes after the passing layouts as room allows, never first and never marked
  recommended over a layout that comes closer.
  Without `paced` (too few timed sessions to know their pace), say that the minutes are the planner's estimates, not
  their time. A preference the user stated covers only what it is about (D-086): their "supersets are fine when time
  is short" covers the pairing alone. Cite it only beside the pairs the option makes, naming each pair from its
  `pairs` by name and routine title ("in A - Upper, Bench Press (Barbell) with Bent Over Row (Barbell): you said
  supersets are fine when time is short"); never in the option's label, beside "Recommended" or as a reason to take
  the layout, since it does not cover what else the layout does (the exercises in its `removed`, the muscles its
  `decisions` train only once a week or leave below their minimum, the sets it takes), which stay costs. Without
  `pairs`, say only that the layout pairs exercises; never name a pair yourself.
- A `RESTRUCTURE_SHORTER` with `capQuestion` (no layout fits at their pace; `docs/skills/engine.md` section 5): ask
  it in the same AskUserQuestion call as the layouts, as its own question with its `header`, its `text` and its two
  options' `label` and `description` as given. Every number in it is its own (`capMin` the limit, `pace` their pace,
  `layoutMin` the recommended layout's longest session at that pace, `planMin` the plan's as it is, the raise in
  `RAISE_CAP`'s `profileChanges.sessionCapMin`): never work one out. Neither answer is recommended (`recommended` is
  null: a longer session is the user's call), so "Keep" (`KEEP_CAP`) goes first, since a question that times out can
  be submitted with its first option; a timed-out, empty or away-submitted answer keeps the limit. With no passing
  layout (`layoutMin` null) ask it alone. "Raise" (`RAISE_CAP`): write its `profileChanges` into the answers'
  `profileChanges`, record no decision for the proposal (its layouts were measured against the old limit), preview
  again and present what that preview offers for the new limit. "Keep": record the layout answer as usual. Without
  `capQuestion`, a longer time limit is still the user's call: mention that they can report it (the check-in's
  "Changes").
- `RESTRUCTURE_FEWER_DAYS`: give the whole trade-off from the option's label and `decisions` (the muscles trained only
  once a week, the muscles below their usual minimum). When the user said in this run that the days are unchanged
  ("Nothing changed" in the check-in) or that the missed sessions were a one-off or are behind them ("back to training
  this week"), start from their answer ("You told me 3 days still works"), then put "Not now" first, marked
  Recommended, and say why; the planner's pick comes second.
- `RETURN_TO_LEVEL`: describe each option only from what it gives (the bullet above), never predicting its effects
  ("more sets"): the experience change in its `profile`; the weekly sets before and after, in total and for each
  muscle in `volume.weekly`, and the muscles that lose sets; each session's minutes against the time limit; and the
  muscles its `decisions` leave below the normal range's minimum. The options give no effort, sets to failure or
  rests: say that accepting re-plans the sessions for the normal level, so those can change too, that the next
  preview shows each of them before anything is saved, and that "Change something" there can still take the choice
  back. When `decisions` show that the current days and session time cannot reach the normal range, say so plainly,
  and that more days or longer sessions are the other way. Options in this order, up to 4: the recommended layout;
  the engine's other passing options in its order (one that raises the session cap gives its minutes and volume
  against the longer limit, and is never recommended, since a longer session is the user's call); "More days or
  time" (yours) when `decisions` leave muscles below the normal minimum; then "Not now" and "No thanks" as room
  allows. "More days or time" is the check-in's "Days or time" change: ask it as reference/checkin.md section 6 says,
  write it into `profileChanges`, record no decision for this proposal, and preview again; the planner lays the plan
  out for the new days or time, and you present the choices it then offers.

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
updated again. With `DO` among the labels, the note in Hevy keeps its old DO line and so its old aim (any other DO
change would have held the routine back): give that exercise's new rep target from the diff for the user to follow
(`plan.md` has it too).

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

Build it only from the latest preview, the one whose token you will ask about: its `changes`, `notes` and `writes`,
never an earlier round's preview, a proposal's text or a dry run. Group by session (its routine title). One line per
changed exercise: its name; every field that differs between the engine's `from` and `to` (weight, sets, rep range,
rep target, effort, back-off sets and weight, rest), old to new exactly as given, in the user's unit; and a reason in
plain words for each of those changes, the rep range's included. Loads come as text in the user's unit, a back-off
load included; a value given as a bare number without its unit is never converted or guessed: say that it changes
and that the routine shows the new figure. A row is one exercise, named by its `name`: an added exercise has `from`
null, a removed one `to` null, and after a restructure two rows can share a slot key (one exercise removed there,
another added), each with its own values. Every old value (the "was", the left side of "->") comes from that
exercise's own row `from`, never from another row (a similar exercise in the same session included), a proposal,
`plan-show` or an earlier preview; a field its `from` does not give gets no old value. Name the exercises that did not
change, per session in one line (those `plan-show --plan <id>` lists for the session with no row in `changes`), or
count them where a session has many.

```text
Upper A
- Bench Press (Barbell): 80 kg x 8-12 -> 82.5 kg, start at 8 reps. All sets reached 12.
- Seated Cable Row (Machine): 55 kg, aim for 11 reps (was 10). Same weight, more reps.
- Lateral Raise (Dumbbell): 6 kg, range 12-20 -> 12-25. The next dumbbell is a big jump at this weight, so the range
  goes higher first: add reps, then the jump.
- Notes: DO and PROGRESS lines updated to match.
Lower A: unchanged (Squat, Leg Curl, Calf Raise).
Unchanged elsewhere: 9 exercises.
```

- **A rep range that moves with the weight** (a double-progression row, such as `LOAD_UP`, `LOAD_DOWN`, `REBASED` or
  `CALIBRATED`, whose range top changes): the top is set so that, once every set reaches it, the next weight step
  still leaves at least the bottom of the range. A next step that is big for this weight (light dumbbells, a coarse
  machine stack) raises the top, so there is room to add reps before the jump; at a heavier weight the same step is
  relatively smaller, so the top comes down. Say it in those words with the old and new range, for example "8-12 ->
  8-14: the next step on this machine is a big jump at 35 kg, so you get more room before it". A range changed by an
  accepted proposal (`RANGE_CHANGE`) or a re-fit (`REFIT`) takes that row's reason instead.
- **A rep target that moves several reps at once** (`REPS_UP`): the new target is one more than the weakest set logged
  at this weight, never above the top of the range; say so rather than "one rep higher".
- **Where a rep target shows in Hevy**: Hevy's set rows hold only the rep range, so a new rep target reaches Hevy on
  the exercise note's DO line, after the range ("DO: 3 x 8-12 (aim for 11), ..."). For a row that changes only the
  target, say that the note in Hevy shows the new aim and the set rows keep the range; never say the sets change. A
  target at the bottom of the range (for example after a weight increase or during a lighter week) shows no aim: the
  range and PROGRESS's "restart at" give it. While an exercise is in its first week, its note says how to find or
  calibrate the weight instead. Every target is in `plan.md`'s "Target reps" column.
- **An easy week or a pain hold** (an `OVERLAY_ADDED` or `PAIN_HOLD` row, a row whose `from` or `to` carries
  `lighter: true`, or exercises that `plan-show` marks `lighter`; that flag marks every exercise an easy week or a
  pain hold covers, whatever its weight): a row's `from` and `to` are what the routine holds, so `to` is the easier
  version: more reps in reserve, for an easy week fewer sets, and a lighter weight only where its `load` differs from
  `base.to`'s (a dumbbell that rounds back to the same size, an exercise without a weight, or a machine with one
  setting keeps its weight). The note marks it at the end of the DO line, as the `notes` show: "Lighter this week."
  where the weight is lower, "Easier this week." where it is not, and under a pain hold, which has no end date,
  "Lighter for now." or "Easier for now."; its PROGRESS line holds steady while it lasts ("while lighter, hold
  steady: no step up yet." or "while easier, hold steady: no step up yet."). Say "lighter" only where the weight is
  lower, and "this week" only for an easy week. The row's `base` (`{from, to}`) is the plan's own prescription
  without it, the one that comes back after it. Before the confirmation show both, labelled: the numbers while it
  lasts from `to`, and the ones after the easy week (or once the hold ends) from `base.to`; never present `base` as
  this week's weights. A set cut (`VOLUME_DOWN`, section 3) is the same kind of temporary state, also marked
  `lighter: true`: its `OVERLAY_ADDED` rows (`to.kind` `VOLUME_DOWN`, `to.setsLess` the sets it takes off) show
  `to` with fewer sets at the same weight and effort, and `base.to` with the plan's own sets, which come back when
  it ends. Its note reads "Easier for now." with "while easier, hold steady: no step up yet.", because the weight
  stays; tell the user it lasts until each session has been done once with it, about a week, never that it is
  open-ended.
- **Building back after pain**: under a pain hold a `base.to` with `buildsBack: true` does not come back at once. Once
  the pain is better, the weight builds back from this week's lighter weight toward that `load`, the reps restarting
  at its `target`: each session that earns a step up closes about half the remaining gap to that weight, at least one
  weight step, never past it (D-096; where the plan was already building back from a break to a higher weight, it
  keeps that build-back's one step at a time, as `plan.md` says per exercise); the same holds for the `ceiling` a
  `PAIN_HOLD` row's `to` gives after a "Better" answer. Say "back toward <that weight>, about half the remaining gap at
  each step up", never that it returns next session, never "a step at a time", and never "back to what you lifted
  before" unless the two are the same.
- **A restructure** (a `RESTRUCTURE` row, from an accepted restructure or `RETURN_TO_LEVEL` option): show per session
  what the rows give. A `RESTRUCTURE` row alone gives only the number of sessions, not the new sessions: say so plainly
  before the confirmation, give what is known (the option's label, its profile change and its accepted trade-offs),
  and say that the whole layout is in `plan.md` and the routines once saved and that an undo (SKILL.md step 10)
  restores the earlier version. Session minutes and weekly sets: give them when the preview or the option does,
  against the time limit. Never offer a dry run as a way to see more.
- Notes: give HOW and SWAP changes in full (they change only after a swap, for safety, including a caution that replaces
  one of the exercise's own cues, or on request); for a SWAP line, say which exercise is the one for pain, by the forms
  of `docs/skills/safety.md` section 5 ("A / gentler: B": only B; "A / none gentler": none, skip it); for DO and
  PROGRESS lines say they were updated to match, unless the effort or set count changed. A caution cue about going
  lighter (a HOW line added for a reported area, such as "Lighter weight, no rocking." or "No rocking; lighter if it
  aches.") means: keep to the routine's weight, which already holds any reduction the plan made, and go a step lighter
  if that area complains; it never means a cut the diff does not show.
- **The notes refresh** (`notesOutdated` above 0, SKILL.md step 7): the engine gives a count and no reason: on that
  many exercises a HOW (setup and cues) or SWAP line would read differently if the planner wrote it again now. Ask
  with that much ("On 2 exercises the HOW or SWAP line would read differently if written again now. Refresh them?"),
  and give a reason only where the engine's output names one: never "older planner text", "an older version of the
  planner's data", wording that is out of date, or a safety reason. No safety change waits for this question: the
  planner rewrites such a line by itself (the Notes item above). After "Refresh notes", report only the HOW and SWAP
  changes the new preview's `notes` show; when it shows none, say that no line changed, never that the lines were
  refreshed.
- Edits from the app: "your change, kept". Re-fits (`REFIT`): "safer" or "updated to your new answers", with what
  changed: read the changed HOW (caution) and DO lines in `notes` for every exercise, so each exercise a new injury or
  answer touches is named, not only those whose numbers changed. Safety swaps: the new exercise, why in general words,
  and the alternatives.
- Requested swaps: every `SWAP` request of the answers file is either a swap in `changes` or a line in the preview's
  `suggestions`; say which for each, never leaving one out. A swap: the new exercise and the user's reason; when it is
  not the exercise the user picked, say so: the planner could not use their pick (it does not fit their equipment,
  injuries or exclusions, it is already in that session, or `SWAP_ENTRY_BLOCKED` names the check it would break) and
  took the next fitting one. A request that changed nothing has a `NO_ELIGIBLE_SWAP` suggestion (its `name` is the
  exercise): say that the exercise stays as it is and why, from its `cause`: `no_pool_safe_swap` "no other exercise fits
  your equipment and injuries there" (for a pain swap: "no swap that is gentler on that area fits your equipment");
  `harsher` "the one you picked (`entryName`) loads that area more, so I kept the current exercise"; `not_in_database`
  "I have no joint data for that exercise, so I can't pick a gentler swap"; the code of a plan check: every fitting swap
  would break it (`TIME_CAP` or `C5`: the session's time, section 3; any other, one of the plan's checks, without
  guessing which); `slot_not_found`: your request named no exercise of the plan, so fix its `slot` from `plan-show` and
  preview again. For pain, the pain rule still holds for the exercise that stays.
- `retire`: the routines to be retired; their title starts "RETIRED - " and the user deletes them in the app.
- `writes`: which routines get updated, leaving out any session named by `ROUTINE_CHANGED_SINCE_SYNC` or held back by
  `NOTE_AT_CAP` (section 5); flag a permanent create (`permanent: true`).
- Deferred proposals in one line. Kind `state`: say that nothing changes in Hevy.

Reason wording, by changelog kind (describe any other code from its kind and params; never guess a cause):

| Kind | Plain words |
| --- | --- |
| `LOAD_UP` | all sets reached the top of the range at the target effort: next weight step, reps back to the bottom of the range; with reason `COARSE_STEP_TAKE_THE_JUMP`, the jump the user chose |
| `REPS_UP` | reps went up at this weight: the new target is one more than the weakest set logged at this weight |
| `LOAD_DOWN` | sessions in a row below the range: a little lighter to get back into it; after a jump the user took (this conversation shows it), say the jump was too big for now and the weight builds up again from here |
| `REBASED` | the target moved to the weight actually used |
| `LINEAR_RESET` | a step back after missed reps, to build up again |
| `TOP_SET_AUTOREG` | the top set adjusted from the effort logged |
| `CALIBRATED` | a working weight found from the weight logged (or entered) |
| `RANGE_CHANGE`, `SETS_CHANGE`, `METHOD_SWITCH`, `SWAP` | from an accepted proposal or a request: name which |
| `OPTION_APPLIED` | by reason: `PAIN_KEEP_REDUCED`, the lighter setting becomes the plan's own (the temporary hold for that exercise ends; the injury stays in the profile with its cautions); `VALIDATOR_ANSWER` with `to.managed` false, kept as the user has it and no longer managed by the planner; with `to.regions`, the user said it does not bother that area; `RESTORE_ROUTINE_NOTE`, the plan's routine note is back |
| `OVERLAY_ADDED`, `OVERLAY_REVERSED` | an easy week, a pain reduction or a set cut (`to.kind` `VOLUME_DOWN`: one set fewer at the same weight, about a week) starts; it ends: by reason `PAIN_BETTER` or `PAIN_GONE`, the hold ends and the weight builds back toward its weight before the hold: each session that earns a step up closes about half the remaining gap to it, at least one weight step, never past it; `KEEP_REDUCED`, the hold ends because the lighter setting became the plan's own (the injury stays stored and keeps its cautions); an easy week's end, the planned loads return; `VOLUME_DOWN_EXPIRED`, the set cut has run its course and the plan's own sets return. Reason `OVERLAY_PROGRESS` only counts the sessions done under an easy week or set cut: nothing to say unless asked |
| `PAIN_HOLD` | easier where it hurts until the pain is better; the Hevy note says only "Lighter for now." (or "Easier for now." where the weight stays), never why |
| `REENTRY`, `CEILING_CLEARED` | restarting lighter after a break; back to the weight from before the break |
| `RESTRUCTURE`, `RETIRED`, `UNRETIRED` | sessions reshaped, retired, or brought back |
| `ADOPTED_EDIT` | your change in the app, kept |
| `CORRECTION` | corrected after a logged workout was edited or deleted |
| `REFIT` | brought in line with your updated answers or the planner's updated rules |
| `PROFILE_UPDATE` | your check-in answers saved in the local plan only |
| `BODYWEIGHT_UPDATE` | body weight updated for bodyweight exercises |
| `RULES_UPDATE`, `ROLLBACK` | the planner's rules updated; restored from an earlier version |

## 7. Confirm, dry run and apply

- Show the diff, then any held or skipped routine and the other warnings (section 5), then what section 11 names when
  the preview does not add up, then name permanent writes ("a new routine or folder cannot be deleted through Hevy's
  API"), then ask SKILL.md step 8's question: "Change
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
- A local-only plan: the apply writes `plans/<id>/plan.md` and `plans/<id>/hevy-entry.md`; say where they are and
  that the changes are typed into Hevy by hand, then list per routine every line to change, from the confirmed
  preview's `changes` and `notes`: new or changed caution (HOW) and SWAP lines first, then DO and PROGRESS lines,
  then sets, targets, loads and rests. A routine the run restructured (a `RESTRUCTURE` row) is re-entered whole from
  the new `hevy-entry.md` (order, supersets, rests and every note): say so instead of listing part of it.
- "Not now": nothing changes in Hevy or locally, and the next run starts from the same workouts. When this run held a
  pain report, an injury (`profileChanges.injuries`) or a health change:
  - say plainly that the report is not saved either, so Hevy keeps the old loads and you will ask about it again next
    time;
  - give the pain rule in the safety text's words and the changes to follow in the affected sessions meanwhile, from
    the preview's `changes` for those exercises, in plain words (for example "use the lighter weight", "stop a few
    reps short of failure", "do the swap instead"), as for a held routine (section 5);
  - name the red flags from the safety text; for a red flag already described, repeat its advice;
  - then close with the summary (section 8).
- A dry run only when the user asks for one, never to check a preview yourself (the preview's `notes` already give
  the note lines). Say first that Claude Code may ask to approve an `apply` command and that a dry run sends and saves
  nothing; then run the same command without `--confirm` and report its `wouldWrite` lines (method, routine title,
  exercise and set counts) and its `writePlan` path (`writeplan.json`, which lists every request in full). For a
  local-only plan there is nothing to send, so the preview already shows everything: say so instead of offering one.

## 8. The summary

A few short lines, encouraging and specific: the praise goes to results the confirmed preview shows, never to
consistency or attendance (SKILL.md rule 10).

- What changed and why, the biggest changes first. Name the changed exercises instead of counting them, grouped by
  kind of change (heavier, more reps at the same weight, a new range, a swap), each exercise once: one the plan has in
  two sessions is named once with both ("Chest Press, A and C"); where a kind covers most of a session, name the
  exceptions instead ("every exercise in B except Calf Press"). Never give a number of exercises or changes. Every
  name and number comes from the confirmed preview's `changes`, the list you showed.
- Exercises held at a limit that this run already explained (section 3, `PROGRESS_BEYOND`): one line naming them,
  each with what holds it, and a pointer back ("Incline Bench Press and Dumbbell Row stay at 50 lb, your heaviest
  dumbbells, as above"; "Hanging Leg Raise stays at its most reps, as above"), never the explanation again.
- A local-only plan: the lifter takes every PROGRESS step themselves, a big step included (its line names the weight,
  the reps to restart at and when to step back; section 3); never say that this skill notices, offers or asks about a
  step, and never that an exercise waits for a swap unless its line is a ceiling ("looks for a next step").
- Stalls an easy week holds back (section 3, `EASY_WEEK`'s `held`): one line naming them; the easy week comes first,
  and a later update offers a change if they still have not moved.
- After a change of days or session time: each session's estimated minutes against the new limit, read from the
  saved `plan.md` ("Estimated minutes per session"), and the muscles now below their usual minimum (its weekly sets).
- Any instruction section 11 gave about note lines to ignore, again.
- Retired routines: "Delete 'RETIRED - ...' in the Hevy app; Hevy's API can't delete routines."
- A held routine: the note to shorten, and the changes to follow meanwhile.
- A routine skipped by an unanswered or "Not now" question: it stays as it is in Hevy, and the question comes back next
  run.
- Proposals deferred or declined, check-in answers that were skipped (the data decided those), and check-in
  questions the user declined (nothing was recorded for them; the existing protections stay).
- A key pasted in this session (SKILL.md rule 3; also when the run stopped early, was not applied or found nothing
  new): recommend replacing it now that the run is over, as `docs/skills/api-key.md` section 5 says (revoke, then
  generate, then the user puts the new key in `.secrets/hevy.env` themselves, never in the chat).
- When pain came up: the pain rule in the safety text's words, all three sentences (`docs/skills/safety.md` section
  5: stop that exercise and take its gentler swap, never option 1 of a SWAP line marked "gentler:" or "none gentler";
  with no gentler swap, or when that swap hurts too, skip it for today), and the red flags.
- RPE tracking (RPE: rate of perceived exertion, how hard a set felt): run
  `node engine/cli.mjs plan-show --plan <id> --handover`; when its `rpe.suggestTracking` is true, say that logging
  RPE gives the planner better data, and that it is turned on at Profile > Settings (gear icon) > Workouts > RPE
  Tracking, in one line.
- The next run: any time; every week or two is ideal. While an easy week runs (one starts this run, or `plan-show`
  gives `planState` `EASY_WEEK`): once each session has been done once at the lighter level, about a week; that run
  returns to the planned loads, so waiting longer keeps the user training light. A stall's easy week started this run
  is timed the same way, and only that exercise returns to its plan; so is a set cut (`VOLUME_DOWN`) started this
  run, after which the plan's own sets return.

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

## 11. When the preview does not add up

The checks (`validation`) test the plan against its rules; they do not prove that every line shown matches what will
be written. Before the confirmation, read the latest preview's `changes`, `notes` and `writes` against each other and
against the user's answers in this run. It does not add up when, for example:

- a note line contradicts the diff: a PROGRESS step several weight steps larger than the steps the diff shows for that
  exercise, a PROGRESS line naming a step up while an easy week or pain hold covers the exercise (it should say to
  hold steady), a DO line marked "Lighter" where the diff keeps the weight, a DO line whose effort or set count
  differs from the diff with no easy week or pain hold to explain it (section 6), or one note giving two different
  efforts;
- a change sits on an exercise it cannot belong to (a weight on a bodyweight exercise, numbers that belong to another
  exercise of the session);
- a change or the changelog records the opposite of an answer from this run (a "Put plan's back" listed as kept);
- the result does not follow an answer from this run (a reconcile answer replaced by an accepted restructure).

Then:

- Never call the preview safe, or say "the checks pass" as if they covered it; never rebuild the diff yourself (from a
  dry run, a write plan or your own reading); never call it a bug or a fault, ask the user to report it or point them
  to a maintainer. Say plainly and neutrally what does not match and what it means for them.
- **Which exercise or which numbers get written is unclear** (changes on the wrong exercises, numbers you cannot
  match to one exercise): this preview cannot be checked, so do not ask for confirmation. Say so, change nothing and
  close with the summary; the workouts stay for the next run. That close is the only one: ask no question of your
  own and offer no other way through in this run (such as answering a proposal differently and previewing again).
  When the run held a pain, injury or health report, give what section 7's "Not now" gives for it.
- **Note lines that contradict the diff, while the routines' own numbers are right**: before the confirmation, name
  every affected line by exercise and session (all of them, not a sample), say which value to follow at the gym (the
  more careful one: the routine's weight rather than a jump the line names, more reps in reserve, the smaller step;
  for example "keep the weight in the routine; the next update sets the next one"), and name what "Change something"
  can do about it when an answer causes it (for example skipping the easy week). Ask the confirmation as usual, no
  option favoured, and repeat the instruction in the summary.
- **A result that does not follow an answer**: say so before the confirmation, with the reason the preview gives or
  that it gives none, and what "Change something" can do (for example declining the restructure to keep the answer).
  When the changes or the changelog record it the other way, say that the saved history (`plan.md`'s changes) will
  show it that way too.
