# Saving and handing over (steps 1 and 8 to 11)

## Contents

1. Interrupted saves
2. Name clash with a local plan (`plan-new`)
3. The preview
4. A Hevy folder with the same name (`name-clash`)
5. Free accounts
6. Replacing a plan: notes and held routines
7. The confirmation
8. Apply outcomes
9. Saving locally only
10. A local-only plan, later in Hevy
11. Hand-over

## 1. Interrupted saves

`doctor` lists `pendingApply` entries (`planId`, `runId`, `written`, `remaining`, `command`), and `plan-preview`
returns `pendingApply` instead of a new preview while a save's journal is open. An open journal is a save the user
already confirmed that stopped partway; every id Hevy returned is recorded, so finishing it creates only what is
missing and never a duplicate, even days later.

Tell the user which plan, how many writes are done and how many remain, then ask (header `Unfinished`), in this
order and with no option marked recommended (a timed-out dialog can submit the first one; D-051):

| Label | When | Then |
| --- | --- | --- |
| Not now | always | change nothing; it is offered again next time |
| Finish save | always | the usual choice: it completes the save the user already confirmed; run the entry's `command` exactly as printed |
| Discard it | only when `written` is 0 | run the same command with `--discard` in place of `--confirm`: `node engine/cli.mjs apply --plan <id> --run <run> --token <token> --discard` |

Only an explicit "Finish save" (or "Discard it") runs anything; a timed-out or empty answer runs nothing, and so does
an answer the tool submitted on a timeout or with the user marked away, even when it names "Finish save": ask again in
plain chat. Never work around an open journal with a new preview or a new plan. After finishing, report the outcome
(section 8) and continue where the user wants: the hand-over for that plan, or the new plan.

An entry with `damaged` true has no `command`: the record of that save cannot be read (`file`). Run nothing for that
plan, tell the user plainly that it cannot be saved or finished until that file is repaired, and say which file.

## 2. Name clash with a local plan (`plan-new`)

`plan-new` answers `created: false` with `clash` (`planId`, `name`) and `choices` when a local plan already has the
name. Ask (header `Name taken`) "You already have a plan called X. What should I do?", in this order, with no option
marked recommended (the user's intent decides, and a timed-out dialog can submit the first option; D-051):

| Label | Description | Then |
| --- | --- | --- |
| Save as new version | A new plan "X (2)" in a new Hevy folder; the old plan and its routines stay as they are; the new folder and routines are permanent | `node engine/cli.mjs plan-new --profile plans/_inbox/profile.json --on-clash version`, then write the `name` it returns into `planName` |
| Replace it | The old plan's routines in Hevy are overwritten in place with the new plan: exercises, sets, weights, rest, supersets and the routine note, including changes you made in the Hevy app; text you added to exercise notes is kept; logged workouts are not touched; only extra sessions create new routines; the old versions stay in the local history | `node engine/cli.mjs plan-new --profile plans/_inbox/profile.json --on-clash replace` |
| Rename | Choose another name for the new plan | ask for the name, write it to `planName`, run `node engine/cli.mjs plan-new --profile plans/_inbox/profile.json` again |

A timed-out or empty answer is asked again and never picks an option. When the user wants to keep changes they made
to those routines in the app, say that `recalculate-plan` updates the plan from them instead. After "Save as new
version", every later `--profile` run must carry the new name: with the old one the preview stops with
`PLAN_NAME_CLASH`. `PLAN_NAME_CLASH` at a later step otherwise means another local plan took the name meanwhile: ask
again.

## 3. The preview

Run `node engine/cli.mjs plan-preview --plan <id>` (`--local-only` in local-only mode). It re-validates the draft
against the current profile, rules, database and catalog and stages a run; it never writes to Hevy. Read `questions`
first (section 4), then `validation`, the document's `warnings` and `writes`. A paused preview (`continue: true`)
staged nothing: wait as SKILL.md step 3 says and run it again. `INPUT_INVALID` with `details.need` `plan-generate`
(the profile changed since the draft): run `plan-generate` again (step 6). `CATALOG_EMPTY`: run `catalog-sync` first.
`pendingApply` instead of a preview: section 1.

Show, compactly and in this order:

1. **What is created, updated or retired** (`kind`, `writes`, `retire`): the folder title and each routine title
   (session order is in the titles, "A - Full Body", "B - ..."); for a replace, which routines are updated in place
   and which are created; and each title in `retire`, which is renamed "RETIRED - <title>" because the API cannot
   delete it: the user deletes it in the Hevy app after the save.
2. **Each routine's content** as you explained it at step 7 (`building.md` section 9): exercises in order with sets x
   reps or range, starting weight (empty: find your working weight), effort in the note's words, rest, warm-up sets
   and superset pairs. A lift with `backoff` is its top set and its back-off sets, each with its own reps and load
   ("1 x 3-5 at 57.5 kg, then 2 x 5-6 at 52.5 kg"; `building.md` section 9 item 2), never `sets` x `reps` at one
   weight; in a replace's `changes`, `from` and `to` give `backoff` the same way. Never call it exact or "as
   explained": the summary does not show the notes' text, which only the notes check below shows.
3. **The notes.** On a replace, `notes` lists each note line that changes (`slot`, `label`, `before`, `after`): show
   them grouped by routine. On a create, `notes` is empty: describe the routine note once by its parts (plan name and
   version, the warm-up with the lifts its ramp sets go before as `building.md` section 9 item 4 says, what to do
   after a missed day, the pain rule, the general-guidance line, a line to breathe out on the effort and never hold
   the breath when the profile has a medical reason (its `health.flag`, or
   `conservative.reasons` with `pregnancy`, `recent_surgery`, `minor` or `older_beginner`), and a 5-minute easy
   cool-down when its `health.flag` is true), without quoting it as exact, and the exercise notes' lines: DO (sets,
   reps, effort, rest; with a medical reason a braced lift's DO also says to breathe out as you lift), HOW (setup and
   cues), PROGRESS (the next step), SWAP (up to two exercises: option 1 for a busy or missing station, which may be
   harder on a joint, and option 2, the gentler one, marked "gentler:" when option 1 may be harsher, and then the only
   one for pain; `docs/skills/safety.md` section 5 gives every form), and the STOP line on one exercise per routine
   ("take the gentler swap or skip it today"; with a medical reason it also says never to hold the breath).
   Name each exercise whose SWAP line names none (its `SWAP_NONE` finding, `building.md` section 11). Never describe a
   SWAP line from `alternatives`.
4. **Permanence**: every write marked `permanent` creates something Hevy's API cannot delete; only the user can,
   in the app.
5. **The free-account check** when the account has no Pro (section 5).

**The notes check** (Hevy mode, once the preview has a `token`): ask (header `Notes`) "Before you decide, would you
like to read the exact notes?", `Show me` (Recommended: every note as Hevy will show it, with each lift's set layout;
nothing is sent or saved) first, then `Not needed`. A timed-out or empty answer counts as `Not needed`. Only on
`Show me`, first say in one line: to show them you run the save command without its confirm flag, so Claude Code asks
permission for it like for the save itself, but this run sends nothing and saves nothing, and saving waits for their
answer to the Save question. Then run `node engine/cli.mjs apply --plan <id> --run <run> --token <token>` (no
`--confirm`), read the `writePlan` file it names with the Read tool, and show in plain text, never as JSON or a file
path: one routine's notes in full (its routine note and every exercise note), then each other exercise's DO and SWAP
lines, and which exercise carries the STOP line in each routine. Never quote a weight from that file (`weight_kg` is
Hevy's stored kilograms, not what the user sees). Where the notes differ from what you said at step 7 (a set layout,
a last set to failure, a swap), say so plainly and give the notes' version before the Save question. After `Not needed`, a refused permission or a failed dry run, go on to the confirmation and say that the
exact notes appear in Hevy and in `plans/<id>/plan.md` after the save. A dry run is never a confirmation. In
local-only mode there is no notes check: `hevy-entry.md` holds the exact notes once the files are saved, before
anything is entered into Hevy.

**A failed preview** (exit 1, `VALIDATION_FAILED`): explain `details.findings` in plain words (which check, which
session or exercise), for example inputs that changed since the build, a translated note over its length
(`NOTE_OVER_BUDGET`: shorten that phrase), the free-account cap, or on a replace a note to shorten in the app (C26,
section 6). Fix the input and go back to step 6; never preview again unchanged. A `--local-only` preview that fails
although the build passed is the exception: section 9.

## 4. A Hevy folder with the same name (`name-clash`)

In Hevy mode the preview compares the plan name with the account's folders. A folder that is not this plan's own
raises a `name-clash` question (no token yet). Ask it with its options, recommended first:

| Option | Then |
| --- | --- |
| Rename plan | Recommended: ask for a new neutral name, write it to `planName`, run `node engine/cli.mjs plan-new --profile plans/_inbox/profile.json --plan <id>` (it re-stages the plan under the new name and id), then `plan-preview --plan <new id>` |
| Version it | the same two commands with the name the option carries |
| Use same name | `node engine/cli.mjs plan-preview --plan <id> --folder-clash same-name`; Hevy then holds two folders with that title |

A timed-out or empty answer is asked again and never takes the recommended option.

`PLAN_IN_HEVY` means the plan already has a folder or routines in Hevy, whose title the API cannot change: keep the
name.

## 5. Free accounts

When `connect` warned `HEVY_NOT_PRO`, say before the confirmation: without Pro, Hevy allows 4 routines in total
(existing ones count) and 7 custom exercises. If the plan does not fit (the preview fails the free-account check),
the save is not attempted: offer fewer sessions (a change to `schedule.days` or the plan type, back to step 6) or
local-only mode.

## 6. Replacing a plan: notes and held routines

On a replace the preview reads the plan's routines in Hevy. Text the user added to exercise notes in the app is kept:
the engine merges it and never overwrites it. Two cases need a plain explanation before the confirmation:

- `NOTE_AT_CAP` in `warnings` (`session`, `slot`, `labels`): that routine is held back this time, because the user's
  own text in that exercise's note is so long that the planner's updated lines cannot be written. Say which exercise's
  note to shorten in the Hevy app, which changes wait (from the preview's `changes` for that session) and, for any
  safety change, what to do meanwhile in plain words (for example no set to failure, a rep more in reserve, a lighter
  load). The rest of the plan is saved; `recalculate-plan` writes that routine once there is room.
- `NOTE_REFRESH_SKIPPED`: a note whose refresh is skipped for the same reason with no safety change waiting: mention
  it briefly.

## 7. The confirmation

Ask only after the preview has a `token` and `command` (no open questions, validation passed, no open journal). One
AskUserQuestion (header `Save`), no option marked recommended:

| Label | Description |
| --- | --- |
| Change something | Nothing is saved; tell me what to change. |
| Save to Hevy | Worded from the preview's `kind` and `writes` (below), ending "and saves the plan files on this computer." |
| Save locally only | Nothing goes to Hevy; the plan is saved as files you can enter by hand or send to Hevy later. |

Offer "Save locally only" in Hevy mode only for a preview of `kind` `create`, or of `kind` `replace` when the plan it
replaces is local-only (`plans-list` shows its `mode` `local-only`). For a `replace` of a plan in Hevy (`mode`
`hevy`), offer only "Change something" and "Save to Hevy", and say in one line why: its folder and routines are
already in Hevy, so it stays a Hevy plan, and the engine refuses a local-only save of it (`INPUT_INVALID`, flag
`--local-only`).

The "Save to Hevy" description says exactly what this preview's writes do, with the counts and titles from `writes`:

- `kind` `create`: "Creates the folder X and N routines in your Hevy account now (permanent; only the app can
  delete them)", adding "and the custom exercise E, logged as T (a type that can never be changed)" for each custom
  exercise the writes create: its `writes[]` row has `kind` `template`, and T is that row's `type` in the words of
  building.md section 7.
- `kind` `replace`: "Overwrites your routines A, B and C in place with the new plan (changes you made to them in the
  Hevy app and their routine notes are replaced; text you added to exercise notes is kept)", then "creates routine D"
  for each new routine (POST, permanent) and "renames E as retired" for each title in `retire`; the old versions stay
  in the local history.

List `Change something` first (a timed-out dialog can submit the first option), then the save options that apply. In
another language, translate the labels (standing rule 9) and accept the save label as you showed it. In local-only
mode offer `Change something` and `Save locally only`. Only "Save to Hevy" (or an unambiguous typed equivalent) leads to the
Hevy save; "Save locally only" leads to section 9. A timed-out, empty or unclear answer saves nothing, and so does an
answer the tool submitted on a timeout or with the user marked away, whatever label it carries: ask again in plain
chat. "Change something" goes back to step 6 or 7, and the new preview needs a new confirmation.

## 8. Apply outcomes

Run the preview's `command` exactly as printed:
`node engine/cli.mjs apply --plan <id> --run <run> --token <token> --confirm`. Claude Code asks the user's permission
for it; that prompt is expected.

| Result | What to say and do |
| --- | --- |
| exit 0, `applied: true`, `verification` `verified` | saved and read back from Hevy: everything matches; continue to the hand-over |
| exit 0, `applied: true`, `mode` `local-only` (`verification` `not_written`) | saved as files only (`files`): continue with section 9 |
| exit 0, `verification` `unverified` | saved, but these routines did not read back as sent (from `writes`, status not verified): name them and what differs; `recalculate-plan` checks them again next time |
| exit 6 (`PARTIAL_APPLY`, `WRITE_BUDGET_WAIT`) | some routines are saved and the rest wait; every id is recorded, so nothing will be duplicated. Tell the user how long the engine says to wait (`details.waitSec`, if given) and ask them to reply "Finish save" once it has passed; run the same command (`details.command`) only on that typed reply, never with `sleep` or another command to wait. Later is fine too, even on a later day: `doctor` then offers "Finish save" |
| exit 5 (`TOKEN_MISMATCH`, `RUN_STALE`, `RUN_SUPERSEDED`, `QUESTIONS_OPEN`, `VALIDATION_FAILED`, `VALIDATION_STAMP_MISSING`, `WRITE_GUARD`) | nothing was written: the preview is out of date (older than 24 hours, or something changed). Run `plan-preview` again, say what changed (or that nothing did) and ask again |
| exit 5 `JOURNAL_OPEN` | an interrupted save comes first (section 1) |
| exit 5 with `details.discard` | an interrupted save of which nothing reached Hevy can no longer be finished: offer `Not now` and `Discard it` (section 1), run that discard command only on "Discard it", then preview again |
| exit 5 `JOURNAL_NOT_DISCARDABLE` | part of that save may be in Hevy, so it can only be finished ("Finish save", section 1) |
| exit 2 `PLAN_NAME_CLASH` | nothing was written: another local plan took the name meanwhile; ask as section 2 says |
| exit 3 (`PLAN_LOCKED`, `PLAN_HASH_MISMATCH`, ...) | nothing was written. `PLAN_LOCKED`: another planner command is working on this plan; wait a minute and run the same command once more. Otherwise explain the message in plain words and stop |
| exit 4 (`HEVY_*`) | explain the engine's message in plain words; on a write it may say the change may or may not have been saved and that the planner checks before sending anything again: run the same command later. Offer local-only mode when Hevy stays unreachable, only while no part of the plan is in Hevy and no save is open |
| exit 70 | an internal error: say so plainly, report only what the output shows was done, and stop |

After an apply with `applied: true`, name each title in `retired`: those routines are now called "RETIRED - ..." and
hold no session of the plan; the user deletes them in the Hevy app (hand-over point 11).

Never resend a write by another route, never type a token by hand, and never reuse a token from another run.

The local files after a save: `plans/<id>/plan.json` (machine-readable: profile, sessions, prescriptions, Hevy ids,
progression state, notes, database and rules versions) and `plans/<id>/plan.md` (the plan in Markdown, every note's
text included; hand-over point 10 says how to describe it).

## 9. Saving locally only

In Hevy mode, run `node engine/cli.mjs plan-preview --plan <id> --local-only` first and show that nothing goes to
Hevy. The user's "Save locally only" confirms that local save only when this preview's `mode` is `local-only` and its
`writes` list is empty (standing rule 1); otherwise show what it would write and ask the confirmation again. Then run
that preview's `command`. It writes `plans/<id>/plan.json` (mode local-only), `plan.md` and `hevy-entry.md`. Walk the
user through entering it by hand from `hevy-entry.md` as `docs/skills/local-only.md` (at the repository root) describes,
then give the hand-over.

**A `--local-only` preview that fails although the build passed** (`VALIDATION_FAILED` on findings that
`plan-generate`, or the Hevy preview, did not raise): the local-only check resolves exercises without the user's Hevy
catalog, while `plan-generate` used the synced one, so a draft built from that catalog can fail it. Explain the
findings in plain words (section 3). Do not go back to step 6 unchanged: `plan-generate` would build the same draft
from the same catalog. Nothing was staged or saved. Offer only what can work:

- **Save to Hevy**, when the account is connected and can hold the plan (Pro, or the free-account check passes): run
  `node engine/cli.mjs plan-preview --plan <id>` again and ask the confirmation again (section 7). The earlier "Save
  locally only" answer confirms nothing for it.
- **A change that gives a different draft** (another exercise, plan type or session count), back to step 6. If the
  same failure comes back after it, do not try again.
- **Stop**: nothing is saved; the plan stays as a draft on this computer. Say plainly that a local-only save of this
  plan is not possible right now.

## 10. A local-only plan, later in Hevy

When the user now has a working key and `plans-list` shows their plan with `mode` `local-only`: run `connect`, then
`node engine/cli.mjs catalog-sync` (again while `data.continue` is true, waiting as SKILL.md step 3 says), because a
Hevy save checks every exercise against the user's own catalog (`CATALOG_EMPTY` means it has not been synced). Then
run `node engine/cli.mjs plan-preview --plan <id>`, which offers to create the folder and routines for it. An
exercise the catalog cannot match fails the preview's check: explain the finding as section 3 says. The
routines keep the plan's stored starting weights; once the user logs workouts with them, `recalculate-plan` sets the
weights from that history. If they already typed the routines in by hand, say that this creates a second copy that
the API cannot delete, and suggest deleting the hand-made copies in the app afterwards, or keeping them and not
creating these. Then confirm (section 7) and apply (section 8).

## 11. Hand-over

Run `node engine/cli.mjs plan-show --plan <id> --handover` and use its folder and routine titles and facts. For a
plan saved locally only, items 3, 4 and 6 to 8 change as "A local-only plan" below says. Keep it short and warm;
cover every point:

1. **Where it is.** In Hevy's Workout tab, under Routines: the folder (the plan name) with one routine per session;
   the letters in the titles give the order. In local-only mode: `plans/<id>/hevy-entry.md`.
2. **How to run a session.** Start the routine; each exercise's note shows DO (sets, reps, effort, rest), HOW (setup
   and cues), PROGRESS (when to add weight) and SWAP: option 1 for a busy or missing station, which may be harder on a
   joint, and option 2, the gentler one, the one to take for pain. Explain the forms as `docs/skills/safety.md` section
   5 does: "A / B" (either is fine for pain), "A / gentler: B" (only B for pain), "A / none gentler; if pain says stop,
   skip it today." (A only for a busy station; skip it if it hurts), and, when the build had `SWAP_NONE` findings, how
   many notes name none. One exercise per routine carries the STOP line (the pain rule: "stop; take the gentler swap or
   skip it today"). Log the weight and reps of every set (an empty weight: find your working weight as the DO line
   says); the rest timer runs by itself. Supersets: do the pair back to back, with no rest after the first exercise (its
   note says "Rest 0 s, go straight to the superset partner", or just "Rest 0 s") and the rest after the second; Hevy's
   Smart Superset Scrolling jumps to the partner. When one exercise of a pair has more sets, do its extra sets on their
   own after the last pair, resting as its timer says. Full body: if a day is missed, just do the next session; splits:
   do the sessions in order. Notes are read on the phone: Hevy's watch apps do not show them yet.
3. **How progression works**, in the active voice, so the user knows who does what: when an exercise meets its
   PROGRESS line (for double progression, every set at the top of the rep range at the target effort), the user takes
   that step at the next session of that exercise: they use the new weight, log it in Hevy as usual, and start again
   at the bottom of the range. `recalculate-plan` then reads what they logged and sets the next targets; if they would
   rather wait, it takes the same step from their logged sets at the next update. Where a PROGRESS line says
   `recalculate-plan` asks first, they wait for it. When `plan-show` gives any exercise a `backoff`, add one line: on
   those lifts progress follows the top set (its PROGRESS line), the user keeps the back-off sets as the routine shows
   them, and `recalculate-plan` works them out again from the new top set. The first week is calibration.
4. **When to run `recalculate-plan`.** Any time; every week or two is ideal. It reads the new workouts and updates
   weights, targets and notes, and changes nothing in Hevy without the user's confirmation.
5. **Safety.** The pain rule in the words of `docs/skills/safety.md` section 5, every sentence of it, so the user
   knows which swap is the one for pain and what to do when a note names no gentler swap or that swap hurts too, and
   its red flags (section 6). Never name an exercise of your own as the one to use for pain, and never option 1 of a
   line marked "gentler:" or "none gentler". When `plan-show` gives `breathing: true`, add one line: breathe out as
   you lift and never hold your breath, also on braced lifts; the routine note, the exercise note with the
   STOP line and the notes of braced lifts say so too. The general-guidance line was said once already; do not repeat
   disclaimers.
6. **RPE tracking.** When `rpe.suggestTracking` is true: suggest turning it on (Profile > Settings > Workouts > RPE
   Tracking), because logged effort gives recalculation better data; RPE is how hard a set felt, 10 meaning no rep
   left. When it is false: thank them for already logging RPE.
7. **Hevy's "Update Routine Values".** On the save-workout screen, Routine Settings > Update Routine Values makes
   Hevy copy what was just logged into the routine. Either way works: `recalculate-plan` recognises those automatic
   updates and sets the next targets; switching it off keeps the plan's numbers as written until the next
   recalculation.
8. **Editing.** Change routines in the phone app if needed (`recalculate-plan` treats deliberate edits as the user's
   choice and asks when unsure), but do not save plan routines from the hevy.com web editor, which can erase the
   routine note and rewrite exercise notes.
9. **Sharing.** Sharing a routine or the plan folder shows its titles and notes to anyone who opens the link, no
   account needed, and a public profile lets other Hevy users browse its routines; turning on Private Profile in
   Hevy's settings limits that to followers they approve. Nothing personal is in them, and personal details stay in
   `plans/<id>/` on this computer.
10. **Local copy.** `plans/<id>/plan.md` is the plan's record on this computer, with every note's exact text; some of
    its sections are technical. To change the plan or undo a change, the user asks for it in `recalculate-plan`:
    never point them to commands written in that file. Then the read-back status "unverified" (if any) and what it
    means.
11. **Retired routines** (only when the apply returned `retired`): name each one; it is renamed "RETIRED - <title>",
    holds no session of the plan, and the API cannot delete it, so delete it in the Hevy app.
12. **A key pasted in this session** (only then; SKILL.md standing rule 3 gives the same advice in your last message
    when the run ends any other way): recommend replacing it now that the run is over, as
    `docs/skills/api-key.md` section 5 (at the repository root) says: on https://developers.hevy.com/api-key
    "Revoke key", then "Generate API key";
    revoking stops every tool using the old key at once, generating needs active Pro (with lapsed Pro, do not revoke
    unless losing API access is acceptable). The new key should not pass through the chat: the user puts it into
    `.secrets/hevy.env` themselves (and updates `HEVY_API_KEY` if it is set), and when they say it is done, run
    `node engine/cli.mjs connect` to check it.

**A local-only plan** (saved as files only, in local-only mode or after "Save locally only"): `recalculate-plan`
cannot read the workouts the user logs (`docs/skills/local-only.md`), so nothing sets targets, notices missed reps or
proposes a change from them. Never promise otherwise:

- Item 3: the user takes each PROGRESS step themselves as the line says, a big step included. A local-only note never
  says `recalculate-plan` asks first: its big-step line names the next weight, the reps to restart at (the bottom of
  the range the set rows show) and when to step back, for example "all sets at 15 -> add 2.5 kg, restart at 8; a big
  step: under 8 twice -> step back.": once every set reaches the top they take that weight, restart at that number,
  and go back to the earlier weight if the reps fall under it in two sessions in a row. A lift with fixed reps steps
  back too (its line reads, for example, "all sets at 8 -> add 2.5 kg next time; under 8 twice in a row -> drop about
  10%.", in a shorter note "under 8 twice -> drop 10%"), and the planner, which never sees their logged sets, cannot do it for them, so say the rule in plain words:
  when any set falls short of those reps at a weight in two sessions in a row, they drop the weight by about 10% next
  time (at least one weight step; on a weighted bodyweight exercise the 10% counts body weight, as its line says) and
  build up again from there. A lift with a rep range steps back the same way and widens its range first (its line reads,
  for example, "all sets at 20 -> add 2.5 kg per dumbbell, restart at 12; under 12 twice in a row -> drop about 10%,
  then work up to 30 reps before the next step.", in a shorter note "under 12 twice -> drop 10%, up to 30 reps first"),
  so say that rule in plain words too: when most sets fall under the bottom of the range at a weight in two sessions in
  a row, a new heavier weight included, they drop the weight by about 10% (at least one weight step, so on light
  dumbbells back to the earlier weight) and work up to the reps the line names, past the top of the range, before they
  try the heavier weight again. A line without that number gives the drop alone; a note too long for the rule leaves it
  out, and it holds all the same; a heavier weight that still drops them under the range after that is a swap to ask for
  at a check-in. Only a ceiling line ("stay there; recalculate-plan looks for a next step.") waits: say that
  `recalculate-plan` cannot look for that step from logs it does not see, so the exercise stays at that limit until the
  user asks for a swap at a check-in, or until the plan is created in Hevy (section 10).
- Item 4: any time, `recalculate-plan` updates the plan from a check-in (pain or a health change, an easy week, a
  swap, a change of schedule, time, equipment or goals), then names the routines to edit by hand from the new
  `hevy-entry.md`.
- Item 6: logged RPE helps only once the plan is in Hevy. Item 7: either setting works, and the planner never sees
  it. Item 8: the planner cannot see edits made in the app; a change meant to stay in the plan goes through
  `recalculate-plan`.
- When anything said earlier in this conversation promised that `recalculate-plan` reads their logs (for example
  before "Save locally only" was chosen), correct it in one line.
