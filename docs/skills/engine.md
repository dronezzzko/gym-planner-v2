# Engine reference (`engine/cli.mjs`)

Shared by `build-plan` and `recalculate-plan`: every subcommand with its flags, input files, the output fields the
skills read, and the exit codes (DESIGN section 5). The engine is executed, never read.

## Contents

1. Command form
2. Output and exit codes
3. Paused reads and waits
4. Subcommands
5. Output shapes
6. Input files
7. Error codes to explain

## 1. Command form

- Every call is exactly `node engine/cli.mjs <subcommand> [--flag value ...]`, run from the repository root: one
  command, never `cd`, `&&`, `;`, pipes, redirects, quotes, environment prefixes, `npm` or `npx`.
- Flag values match `^[A-Za-z0-9._:/-]{1,128}$` (path flags also accept `\`). Free text and JSON never go on the command
  line: write them to a file in `plans/_inbox/` with the Write tool and pass its path.
- `Cannot find module ... engine/cli.mjs` means Claude Code was not started in the project folder: ask the user to
  start it there. "command not found", "The term 'node' is not recognized" or exit 127 means Node.js is missing: point
  to the README's setup steps (Node.js 22 or newer from https://nodejs.org, then reopen the terminal and Claude Code).
- The project's permission rules pre-approve the read-only subcommands in exactly this form; `apply` and
  `key-store --replace` always ask the user. That permission prompt never replaces the user's answer to the skill's
  own confirmation question.

## 2. Output and exit codes

stdout is one ASCII JSON document: `{"ok": true, "command", "engine", "data", "warnings", "truncated"}` or
`{"ok": false, "command", "engine", "error": {"code", "message", "details"}}`; a check that fails but still reports
(`db-validate`, exit 1) prints `ok: false` with both `data` and `error`. Never show it raw; explain from it. Each
warning is `{code, message, ...}`. Lists are capped (search hits 10, shortlist options 8, unavailable entries 20,
findings, changes and notes 40, errors 50), and `truncated` gives how many were left out. No output holds the
database, the rules file, raw workouts, raw routines or the key.

| Exit | Meaning | What the skill does |
| --- | --- | --- |
| 0 | done, including dry runs, "nothing new", a paused read (section 3) and a plan that still needs a decision | continue; `doctor` also exits 0 when a data file is broken (its row in section 4) |
| 1 | a check failed: `db-validate`, or a preview whose plan fails validation (`VALIDATION_FAILED`, `details.findings`) | explain the findings, change the inputs, run again |
| 2 | usage or input error (`INPUT_SCHEMA` with the JSON path, `INPUT_INVALID`, `PLAN_NAME_PERSONAL`, `CONSERVATIVE_MISMATCH`, `PLAN_NOT_FOUND`, `RUN_NOT_FOUND`, ...) | fix the flag or the inbox file named, run again |
| 3 | environment or data error (`NODE_TOO_OLD`, `RULES_INVALID`, `DB_INVALID`, `PLAN_LOCKED`, `PLAN_HASH_MISMATCH`, `CACHE_CORRUPT`, ...) | explain in plain words and stop; except `PLAN_LOCKED`: wait a minute and try once more |
| 4 | Hevy access problem, nothing written (`HEVY_*`, section 7) | explain by the code: `HEVY_NO_KEY`, `HEVY_KEY_INVALID`: `docs/skills/api-key.md`; `HEVY_RATE_LIMITED`: wait about 5 minutes as section 3 says, then run the same step again; `HEVY_SERVER_ERROR`, `HEVY_UNREACHABLE`: offer to try again in a few minutes. For a plan already in Hevy (mode `hevy`), say nothing changed and its routines in Hevy are as they were, and stop when the problem does not pass: local-only mode never takes over such a plan, whatever `details.localOnlyAvailable` says. In `build-plan`, or for a local-only plan, `details.localOnlyAvailable` true (every read) means local-only mode can be offered, as a choice next to trying again, never as the only way on |
| 5 | write refused by the guard, nothing written (`TOKEN_MISMATCH`, `RUN_STALE`, `RUN_SUPERSEDED`, `QUESTIONS_OPEN`, `VALIDATION_STAMP_MISSING`, `VALIDATION_FAILED`, `WRITE_GUARD`, `JOURNAL_OPEN`, `JOURNAL_NOT_DISCARDABLE`, `KEY_FILE_EXISTS`, ...) | run the preview again (in a recalculation, `RUN_STALE` and `RUN_SUPERSEDED` need a new `recalc-sync` first), show it, and ask for confirmation again: a new preview has a new token and needs the user's new explicit confirmation before `apply --confirm`, never the earlier answer; `JOURNAL_OPEN`: an interrupted save is open (`doctor`'s `pendingApply`): offer to finish it, and run its command only after the user answers "Finish save" or "Finish update"; a refusal with `details.discard` (an open save of which nothing reached Hevy): offer "Discard it" and run that command only after that answer; `JOURNAL_NOT_DISCARDABLE`: part of it may be in Hevy, so it can only be finished (`details.command`), after the user's "Finish save" or "Finish update"; `KEY_FILE_EXISTS`: `docs/skills/api-key.md` |
| 6 | partial write or a wait, the journal is open (`PARTIAL_APPLY`, `WRITE_BUDGET_WAIT`) | explain; never start a new preview instead. Run the same printed command (`details.command`) again only after the user's explicit "Finish save" or "Finish update" (in this conversation or a later one, even days later), and once `details.waitSec` has passed when it is given (section 3) |
| 70 | internal error (a bug) | say so plainly, report only what the output shows was done, and stop |

An answer AskUserQuestion submitted on its timeout (it sends the highlighted option and marks the user away) never
runs `apply`, whatever option it names: ask again in plain chat and wait for a typed reply.

## 3. Paused reads and waits

A read subcommand stopped by its 90-second deadline or by Hevy's request budget has not failed: it prints `ok: true`,
exits 0, and its `data` holds `continue: true`, `waitSec` and, when known, `reason` (`deadline`, `window` or
`rate-limited`). Run the same command again while `continue` is true: at once when `waitSec` is 0. When `waitSec`
(or an exit-6 `details.waitSec`) is above 0, tell the user that Hevy's request limit needs a pause of about that
long, ask them to reply (for example "go on") once it has passed, then run the command again. Never wait with `sleep`
or any other command (section 1). A paused `recalc-sync` writes no run folder yet; a paused `plan-preview` stages
nothing.

## 4. Subcommands

Every subcommand except `apply` is read-only towards Hevy.

**Setup and key**

| Command | Use | `data` the skill reads |
| --- | --- | --- |
| `doctor` | first call of every run; deletes a stale key inbox | `opener` (first): `{"build-plan": text, "recalculate-plan": text}`, the lines your skill's first message begins with, word for word (SKILL.md, "The opener"); printed on every outcome, also with `ok` false when `doctor` itself fails (then `data` holds only `opener`, `node` and `staleKeyInboxRemoved`; explain the `error` and stop); `node`; `data` (in the document `data.data`): `taxonomy`, `database` and `rules`, each `{version, ok, problem, message}` (`database` also `entries`): any `ok` false means that data file is broken although the command prints `ok: true` and exits 0: explain its `message` and stop; `key` (`source` `env`, `file` or `none`; `masked`; `problem` `FILE_NO_KEY_LINE`, `FILE_UNREADABLE` or null); `plans` (how many); `pendingApply[]` (`planId`, `runId`, `written`, `remaining`, `command`; `damaged: true` and `file` when the save record cannot be read); `cache` (`catalogAgeDays`, `workouts` and `workoutsProblem`, each only when known); `staleKeyInboxRemoved`; warning `KEY_INBOX_NOT_REMOVED` |
| `key-file` | creates the `.secrets/hevy.env` template; never overwrites | `created`, `path`, `staleKeyInboxRemoved`; warning `KEY_INBOX_NOT_REMOVED` |
| `key-store [--replace]` | moves `.tmp/key-inbox.txt` into the key file and wipes the inbox on every outcome; `--replace` overwrites a stored key and asks the user | `stored`, `masked`; warning `KEY_ENV_OVERRIDES` |
| `connect` | checks the key with Hevy (one read) | `mode` (`online`), `account` (`weightUnit`, `distanceUnit`, `isPro`), `key` (`source`, `masked`), `staleKeyInboxRemoved`; warnings `HEVY_NOT_PRO`, `KEY_ENV_OVERRIDES`, `KEY_INBOX_NOT_REMOVED`; on `HEVY_NO_KEY`, `details.keyProblem` |

`KEY_INBOX_NOT_REMOVED`: a key pasted in an earlier session is still in `.tmp/key-inbox.txt` and could not be deleted.
Never read it; ask the user to delete that file in the project folder themselves, and give `docs/skills/api-key.md`
section 5's advice, since that key passed through a conversation.

**Hevy reads and lookups**

| Command | Use | `data` the skill reads |
| --- | --- | --- |
| `catalog-sync [--force]` | the user's exercise catalog | `refreshed`, `templates`, `builtIn`, `custom`, `available`, `unavailable[]` (`entryId`, `reason`, and `customType` only on an exercise the plan may create as a custom exercise once the user agrees: the exercise type it would be created with, in Hevy's names (`weight_reps`, `reps_only`, `bodyweight_reps`, `bodyweight_assisted_reps`, `duration`, `weight_duration`, `distance_duration`, `short_distance_weight`), which can never be changed afterwards), `titleDrift` |
| `history-sync [--full]` | workouts and body weights | `workouts`, `new`, `amended`, `deleted`, `fullPull`, `complete`, `continue`, `waitSec`, `lastWorkoutDate` (absent with no workout) |
| `history-summary [--as-of D]` | the interview's pre-fill (aggregates only) | `asOf`, `workouts` (`total`, `last84Days`, `lastDate`, `daysSinceLast`), `experience` (`returning`, `trainingWeeks`, `apparent`), `schedule` (`sessionsPerWeek`, `consistency`, `typicalMinutes`), `equipment` (`locationGuess`, `gymSessions`, `of`, `items`), `units` (`account`, `perEntry`), `dumbbellConvention`, `rpe` (`share`, `suggestTracking`), `favourites`, `bodyweight`; without workouts every estimate is null |
| `taxonomy-terms --kind tags\|muscles\|patterns\|items\|focus` | map the user's words to ids | `terms[]` (`id`, `label`, `group`); item terms also `status`: `always` or `household` (assumed at every location), `standard` (assumed in a commercial gym, where one the user lacks goes in `equipment.exclude`) or `varies` (in a commercial gym only when the user confirms it, in `equipment.confirmed`); at home and with limited equipment only the items the user lists (`equipment.items`) join the `always` and `household` ones; never call a `standard` item an extra; focus terms also `words`, `muscles`, `preferEmphasis` |
| `exercise-search --q <slug> [--pattern P] [--muscle M] [--class C] [--templates]` | find database entries, or with `--templates` the user's own templates | `hits[]` (`entryId`, `name`, `pattern`, `class`, `skill`, `available`, and `customType` as `catalog-sync` gives it; or `templateId`, `title`, `type`, `isCustom`, `inDatabase`); `--templates` without a synced catalog: no hits and warning `CATALOG_MISSING` |

**Building a plan**

| Command | Use | `data` the skill reads |
| --- | --- | --- |
| `plan-new --profile plans/_inbox/profile.json [--on-clash replace\|version] [--plan <id>]` | stage the confirmed profile; `--plan` re-stages a plan under a new name | `created`, `planId`, `name`, `renamedFrom`, `clash` (`planId`, `name`), `choices`; `CONSERVATIVE_MISMATCH` carries `details.derived` |
| `plan-generate --plan <id> [--profile F] [--phrasebook F] [--as-of D]` | build the draft | plan summary (section 5) |
| `plan-evaluate --plan <id> --edits plans/_inbox/edits.json` | score the user's edits to the draft | plan summary; an edits file for another plan or an older draft is `INPUT_INVALID` |
| `shortlist --plan <id> --slot <key> [--reason R]` | swap candidates for one slot (`R`: `pain`, `equipment`, `dislike` or `other`); `--reason pain` lists only options no harsher than the current exercise | `slot`, `current`, `options[]` (`entryId`, `name`, `reasons`, `keyDiff`); warnings `NO_PAIN_SWAP`, `NO_SWAP_FITS` |
| `phrases --plan <id> [--lang L]` | the fixed note phrases to translate | `lang`, `source` (`draft`, `run` or `head`), `phrases[]` (`key`, `en`, `placeholders`, `maxLength`); English: an empty list; warning `LANGUAGE_NOT_PLAN` for a language other than the plan's |
| `plan-preview --plan <id> [--local-only] [--folder-clash same-name]` | validate and preview the save; issues the token | preview (section 5); a custom-exercise write (`writes[]` `kind` `template`, also in `recalc-preview` and `rollback-preview`) gives its `title` and `type`, the exercise type it creates (named as in `catalog-sync`'s `customType`), which can never be changed afterwards; warning `NOTHING_TO_PREVIEW` for a saved plan with no rebuild staged |

**Recalculation, plans and versions**

| Command | Use | `data` the skill reads |
| --- | --- | --- |
| `plans-list` | which plans exist | `plans[]` (`planId`, `name`, `version`, `mode`, `lastRunAt`, `sessions`, `verification`, `pendingApply`); a plan whose file cannot be read is `{planId, problem: {code, message}}` |
| `recalc-sync --plan <id> [--as-of D]` | sync and reconcile; always writes the run folder once finished | `runId`, `mode`, `nothingNew`, `pendingApply`, `workouts`, `routines[]` and `info[]` (both explained in section 5, "Reconcile report"), `repairs`, `questions[]`, `observations`, `verification`, `bodyWeight` (`latestDate`, `trendCovered`), `checkin.ask` (the check-in topics to ask), `checkin.painHolds` (the regions of active pain holds, always asked), `reentryDue` (`tracks`, `gapDays`, `discountPct`, or null); an open save gives `runId` null, `pendingApply` and the `pending` question only |
| `recalc-preview --plan <id> --run <run> --answers plans/_inbox/answers.json [--phrasebook F]` | recalculate from the answers and preview the diff | preview, plus `notesOutdated` and `suggestions` (section 5), also on kind `none`; `notesOutdated` counts the exercise notes whose HOW or SWAP line a refresh (`REFRESH_NOTES`) would write differently, never one shortened only to make room for the STOP line, which a refresh shortens the same way |
| `rollback-preview --plan <id> --to <version> [--scope all\|structure\|loads] [--track <trackId>]` | preview an undo to an earlier version (`--track` only with `--scope loads`) | preview; warnings `NOTE_QUESTION_HELD`, `ROUTINE_DELETED` |
| `plan-show --plan <id> [--version N] [--handover]` | the plan as the user trains it, in the user's unit | `planId`, `name`, `version`, `headVersion`, `mode`, `planState` (`ACTIVE`, `REENTRY`, or `EASY_WEEK` while a plan-level easy week runs; a stall's easy week on one exercise leaves it as it is and marks only that exercise `lighter`), `verification` (`status`, `routines`), `sessions[]` (`key`, `title`, `kind`, `exercises[]` with `slot`, `entryId`, `templateId`, `trackId`, `name` (the exact Hevy title), `managed`, `sets`, `reps`, `load`, `effort`, `restSec`, `warmups`, `backoff`, `superset`, `lighter`), `proposals[]` (the open ones: `id`, `kind`, `scope`, `slots`, `name`, `reason`, `options[]` with `id`, `validatorOk`, `blockedBy` and `swapTo` as in the preview (section 5), `recommended`); with `--handover` also `folder` (`title`, `inHevy`), `routines[]` (`session`, `title`, `inHevy`), `retired`, `fullBody`, `supersets`, `files` (`plan`, `manualEntry`), `rpe` (`share`, `suggestTracking`) and `breathing` (true when the profile carries the breathing rule: the hand-over's safety point adds its line) |
| `plan-show --plan <id> --profile` | the stored profile, for the check-in's `profileChanges` (section 6); not with `--version` or `--handover` | `planId`, `version`, `profile` (the head's profile alone: no sessions, runtime or logged sets) |
| `versions --plan <id> [--all]` | the version list for an undo | `versions[]` (`version`, `kind`, `source`, `createdAt`, `appliedAt`, `summary`; or `version` and `problem` for a damaged snapshot) |
| `export --plan <id>` | rewrite `plan.md` and `hevy-entry.md` | `files` |

**Writing (the only command that can change Hevy)**

| Command | Use | `data` the skill reads |
| --- | --- | --- |
| `apply --plan <id> --run <run> --token <token>` | dry run: changes nothing, writes only `runs/<run>/writeplan.json` | `dryRun`, `writePlan`, `wouldWrite[]` (`method`, `path`, `title`, `exercises`, `sets`, `payloadSha256`), `localCommit`, `mode` |
| `apply --plan <id> --run <run> --token <token> --confirm` | the save, only after the user's explicit confirmation of this preview | `applied`, `version`, `verification`, `writes[]` (`op`, `kind`, `title`, `status`, `id`), `retired`, `partial`, `mode` (`hevy` or `local-only`), `files` (`plan.json` and `plan.md`, plus `hevy-entry.md` for a local-only plan) |
| `apply --plan <id> --run <run> --token <token> --discard` | drop an interrupted save of which nothing reached Hevy, only after the user answers "Discard it" | `discarded: true` and `runId`; `discarded: false` and `reason` (exit 0) when no save of that run is open; `JOURNAL_NOT_DISCARDABLE` (exit 5) when part of it may be in Hevy |

Run `apply` exactly as the preview's `command` prints it. Never type a token by hand or reuse one from another run.
Every new preview, and so every new token, needs the user's new explicit confirmation before `--confirm`.

**Maintenance**

| Command | Use | `data` |
| --- | --- | --- |
| `db-validate [--catalog P --library P] [--checks V1:V3]` | the §5 database validation; exit 1 with `VALIDATION_FAILED` when it fails, still printing its report | `pass`, `release`, `status`, `errors[]`, `warnings` (a count), `pending`, `coverage` (null when check V6 did not run), `counts`, `ran` |

## 5. Output shapes

- **Plan summary** (`plan-generate`, `plan-evaluate`): `status` (`ok`, `needsDecision`, `infeasible`, `error`),
  `split` (`planType`, `kinds`), `budget` (`capMin`, `budgetMin`), `sessions[]` (`key`, `title`, `estMin`,
  `exercises[]` with `slot`, `entryId`, `name`, `sets`, `reps`, `warmups`, `load`, `effort`, `backoff` (after a top
  set: the back-off sets' own `sets`, `reps` and lighter `load`), `restSec`, `superset`, `because`, `alternatives`),
  `weekly` (per muscle `sets`, `floor`, `target`, `ceiling`, `class`), `sides`, `balance`, `findings[]` (`code`,
  `severity`, `scope`, `params`, `accepted`, `decision`), `options[]` (`label`, `change`, `status`, `decisions`,
  `minutes`, `recommended`, and for the plan without the focus `restores`: `muscle`, `sets`, `withFocus`), `loads[]` (`slot`, `value`, `basis`, `basedOn`, `confidence`, `instruction`, `flags`,
  `setAside`, `possibleTypos`), `needsInput[]` (`need` `bodyweight` or `dumbbell_convention`, `slots`), `translation`
  (`lang`, `missing`), `validation` (`passed`, `blocking`), `draftHash`.
  - A load's `basis` is the kind of source (`own_history`, `variant`, `related`, `reported`, or the result's status
    when nothing was estimated, such as `no_history` or `needs_input`); `basedOn`, present when the load rests on a
    set, says which: `set` (`date`, `load` as text in the plan's unit with `added` or `assistance` for bodyweight
    exercises, `reps`, `seconds`, `metres`, `rpe`, each only when known), the set the estimate is anchored on as
    logged, or the lift the user reported; `sessions`, how many sessions the estimate used; and for a `variant` or
    `related` source `lift` (that lift's exact Hevy title) and `ratio` (the ratio the planner applied, D-028, D-087).
    Name the set and the lift when you give each starting weight (`.claude/skills/build-plan/reference/building.md`
    section 12), quoting them as given.
  - A session's `estMin`, an option's `minutes` and `CAP_TOO_SHORT`'s `params.estimatedSec` (in seconds) include the
    5-minute general warm-up and, when the routine note describes the warm-up instead of writing warm-up sets
    (`warmupSets` not true), the light ramp sets the note asks for before the lifts it names, the first loaded compound
    lift of each region (upper body, lower body) in the session's order, at 90 s each: 2 per region, or 1 at a session
    cap of 30 minutes or less (the cap the plan is built for, an accepted `CAP_OVERRIDE` included), less any ramp sets
    that lift writes itself (D-062 as amended by D-074). They are time only: `sets` and `weekly` never count them. The
    summary does not list those lifts; the routine note names them (`.claude/skills/build-plan/reference/building.md`
    section 9 item 4). A reps-only exercise progressed in a rep range (crunches, push-ups, pull-ups and the like) is
    timed on the whole range its note's DO line shows, up to its most reps, not on its base range, so its session
    estimates longer than the base range alone would give.
  - A finding's `severity` says what the user can do with it: `block` is never relaxed (change the inputs);
    `decision` blocks the save until the user accepts it (its `decision` record, below, appended to the profile's
    `acceptedDecisions`) or picks an option that removes it; `tradeoff` and `info` are shown and never block.
    `accepted` true means the profile already holds that acceptance.
  - Each open decision finding (`severity` `decision`, `accepted` false) carries `decision`, the record "Accept this"
    appends to `acceptedDecisions`: `{code, scope, choice: "accept", value, at}`, `at` the build's day and `value`
    only where the finding measures an amount (how many weekly sets a muscle is under its floor,
    `VOLUME_BELOW_FLOOR`, or over its ceiling, `VOLUME_ABOVE_CEILING`). Append it exactly as given, never rebuilt
    from the finding's code and scope: its `value` accepts that shortfall or excess and no deeper one, so a later
    plan with fewer sets for that muscle, or the higher minimum after `RETURN_TO_LEVEL`, asks again. `decision` is
    null when no acceptance can settle the finding, as for `CAP_TOO_SHORT`, which only a cap option or a shorter
    session settles.
  - An exercise's `alternatives` are the names of up to three other exercises the generator ranked next for its slot,
    from the user's pool (equipment, exclusions, injuries and health limits). They are not its note's SWAP line and
    are never checked against its joint stress, so one can be harsher on a joint than the exercise. Mention them only
    as other options the planner weighed, for a swap the user wants for a reason other than pain (a `swap` edit can take
    one); never as the exercise's swap or for pain, which `shortlist --reason pain` serves. An empty list (a pinned
    exercise, for example) says nothing about the SWAP line.
  - The note's SWAP line names up to two exercises that fit the user's setup and are not already in that session, never
    one the database lists only as a harder variation of the exercise, taken first from its own database swaps, so they
    can differ from `alternatives` (DESIGN 10.1; D-088, which amends D-038; D-071). Option 1, named first, is for a busy
    or missing station and may be harder on a joint than the exercise; it is a swap for pain only on a line that shows
    it is no harsher either. Option 2, named last, is the joint-friendly one, no harsher on any joint than the exercise,
    and the swap for pain. The line says which: "SWAP: A / B" (option 1 is no harsher either, so either serves for
    pain), "SWAP: A / gentler: B" (only B, marked "gentler:", for pain), "SWAP: A / none gentler; if pain says stop,
    skip it today." (A only for a busy station; pain skips the exercise), "SWAP: B" (one swap, the gentle one). The
    summary does not list those names; the `info` finding `SWAP_NONE` (scope `session` and `slot`) marks each exercise
    whose SWAP line names none: no other exercise passes those checks at all. That line reads "SWAP: none as gentle
    here; if pain says stop, skip it today." (the phrase `swap.none` in `data/notes/en.json`; its translation in another
    language), so pain that says stop means leaving that exercise out for the day. Explain each form as
    `docs/skills/safety.md` section 5 does, and never tell a user in pain to take option 1 of a line marked "gentler:"
    or "none gentler". After the save, `plans/<id>/plan.md` holds every note.
  - `SUPERSET_OUT_OF_ORDER` (`tradeoff`; scope `session` and `slots`, the pair's two slot keys in Hevy's order;
    `params` `slot`, the exercise moved ahead, with its `entryId`, and `ahead`, the slot keys of the bigger lifts it
    now comes before): to fit the time cap the planner paired that exercise (an isolation or core exercise) with its
    partner, so it now comes before those bigger lifts. The plan otherwise keeps the big lifts first: such a pair comes
    in only when the in-order plan would leave a muscle below its weekly minimum, the focus below its target (D-098) or
    a decision open (D-092). A longer session cap, or fewer exercises per session, can remove it (a profile change);
    unpairing it by a route-2 edit would take the session over the cap. Name the exercises by the summary's names for
    those slots.
  - A chosen option's `change` is written into the profile, then `plan-generate` runs again.
  - A load line's `flags` name what shaped the start. `above_equipment_maximum`: the estimate lies past the heaviest
    weight the user listed for that equipment by at least one weight step, so the start is that heaviest weight,
    confidence `low` and week one calibrates. A start can also sit at the heaviest weight without the flag (an
    estimate past it by less than a step rounds down to it). Either way the plan's reps may be too few to reach the
    effort target at that weight. The planner then prefers (D-075) a higher rep range for a rep-range exercise, else a
    harder variation in its place (its `because` is `reach`), else keeping the exercise with the trade-off finding
    `START_HELD_AT_MAXIMUM` (scope `session` and `slot`; `params` `entryId`, `repsCap`, the most reps it may reach, and
    `repRange`, the range that would reach the target at that weight, or null when none up to `repsCap` does). Quote
    the exercise's `reps` as the summary gives them, never a range you worked out. For a flagged start or that
    finding, ask once whether heavier weights are available (a changed `equipment.grids`, then `plan-generate` with
    the changed profile). Otherwise, for an exercise kept at that weight, say it stays there, at the top of its range,
    until heavier weights are available. Promise no harder variation the plan does not name.
  - `setAside` and `possibleTypos` list single logged sets (`workoutId`, `exerciseIndex`, `setIndex`, `date`,
    `weightKg`, `reps`). `weightKg` is the kilograms Hevy stores, also for an account in pounds, and you never convert
    it: name the set to the user by exercise, date and reps, and give the kilogram figure only labelled as Hevy's
    stored value. The answers go into `strengthOverrides` as `{workoutId, exerciseIndex, setIndex}`.
  - `draftHash` names the draft: copy it unchanged from the latest plan summary into `edits.json`.
- **Preview** (`plan-preview`, `recalc-preview`, `rollback-preview`): `runId`, `token`, `mode` (`hevy` or
  `local-only`), `kind` (`create`, `replace`, `prescription`, `state` or `none`), `changes[]` (`slot`, `name`, `from`,
  `to`, `reason`; in a recalculation or rollback also `kind` and, under an easy week or a pain hold, `base`),
  `notes[]` (`slot`, `label`, `before`, `after`), `proposals[]` (`id`, `kind`, `scope`, `slots`, `name`, `reason`,
  `options[]` with `id`, `label`, `validatorOk`, `blockedBy`, `swapTo` and the option's own values below;
  `recommended`; `held`; `capQuestion`, below), `questions[]`, `writes[]` (`op`, `kind`, `title`, `permanent`;
  `session` in a recalculation), `retire`, `validation`, `pendingApply`, `command`.
  - In a recalculation or rollback each `changes[]` row is one exercise, before and after: rows are paired by
    exercise, never by position, so a restructure that reorders a session never mixes two exercises' numbers. `slot`
    is the exercise's key after the change (before it, for a removed one), so two rows can share a key when one
    exercise left that place and another took it; read each row's own `name`. An added exercise has `from` null, a
    removed one `to` null.
  - A row's `reason` is its change's code. A `REPS_UP` with reason `ALL_SETS_AT_TOP` sets the target to the top of the
    range: every set reached it at a weight with no step the planner takes by itself (no heavier weight, no
    assistance left to take away, the most reps, or a weight jump too big to take without asking), and that
    exercise's `PROGRESS_BEYOND` or `COARSE_STEP` proposal says what can come next. An `ADOPTED_EDIT` (reason
    `APP_EDIT`) that keeps a heavier weight the user set in the app, with the reps left to the plan, restarts the
    target at the bottom of the range (`to.target`): say the weight is theirs and the restart is the planner's.
  - `base` (`from`, `to`) is the plan's own prescription without the easy week or pain hold, the one that comes back
    when it ends. Under a pain hold a side of `base` carries `buildsBack: true`: its `load` is where the weight builds
    back to once the pain is better, and its `target` the bottom of the range. Say it builds back from this week's
    lighter weight: each session that earns a step up closes about half the remaining gap to that weight, at least
    one weight step, never past it (D-096; under a higher weight a break's build-back had already set, one step at a
    time, as `plan.md` says per exercise); never that the old weight returns at once.
  - An option of an exercise's proposal carries what taking it prescribes from the next session on: `load` (text in
    the exercise's unit), `repRange`, `target` (the reps it restarts at), `sets`, and `expectedReps` (the reps the
    heavier load of a jump is expected to allow, given when they fall below the range). `TAKE_THE_JUMP`,
    `CHANGE_REP_RANGE` and `SWITCH_TO_DOUBLE` move the range itself, so quote these values, never the current range,
    and never work numbers out yourself. `repRange` is the range the user is given at the option's load: where the
    next weight step is large, its top is raised there, so it can be wider than the base range the option sets (for
    example 10-24 where the option sets 10-15). Quote it as it is.
  - A swap option (`SWAP_VARIATION`, `SWAP`, and a safety swap's `SWAP_2` and on) carries `swapTo`: `name`, the exact
    Hevy title of the exercise it puts in the exercise's place (`entryId` its id), and `method` (`from`, `to`, each
    `linear`, `top_backoff`, `double`, `duration` or `carry`) when the progression method changes with the swap. The
    exercise swapped in gets the method a build would give it for this lifter, so give the change with its one-line
    reason from `method.to`: `linear`, a main lift for a beginner: fixed reps, and the weight goes up once every set
    reaches them; `top_backoff`, a main lift for a strength goal: one heavy top set, then lighter back-off sets;
    `double`, a rep range: reps first, then weight; `duration`, a hold timed in seconds; `carry`, a loaded carry:
    distance or time first, then weight. For example a beginner's machine chest press swapped for the Smith machine
    bench press (`double` to `linear`) becomes a main lift with fixed reps. Name that exercise, and the change of
    method, when you offer the option, before the user chooses. A swap option without `swapTo` (one blocked with
    `NO_ELIGIBLE_SWAP`, below, for example) names no exercise; never name one yourself. `plan-show`'s open proposals
    carry the same `swapTo`.
  - A generated option (a restructure, such as `RETURN_TO_LEVEL`) carries `profile` and `decisions`, plus `volume`
    (`setsBefore` and `setsAfter`: working sets a week; `raised` and `lowered`: the muscles whose weekly sets change;
    `weekly`: for each of them `[before, after]`), `minutes` (each session's estimated minutes under its layout, by
    session key, counted as the plan summary's `estMin` is), `reordered` (`session`, `from`, `to`: the entry ids of
    the exercises that session keeps, in their old and new order; `byUser: true` when the old order is one the user
    set in the app, which this layout does not keep: say it changes the user's own order) and `removed` (`session`,
    `entryId`, `name`: each exercise the layout takes out of a session, `name` its exact Hevy title, in the plan's
    order; a session the layout no longer has lists all of its exercises; empty when the layout keeps every exercise
    where it is), on a `SKIP`'s `MOVE` or `DROP_AND_REDISTRIBUTE` and a `SAFETY_SWAP`'s `DROP_AND_REDISTRIBUTE` also
    `added` (`session`, `entryId`, `name`: each
    exercise the layout puts in a session that does not hold it now, `name` its exact Hevy title, in the layout's
    order; empty when it puts in none; below), and on a `RESTRUCTURE_SHORTER`, `RESTRUCTURE_FEWER_DAYS` or
    `RETURN_TO_LEVEL` option `pairs`
    (`session`, `entryIds`, `names`: each superset pair the layout makes that the plan's session of that key does not
    already have, `entryIds` the paired exercises in their order in the session and `names` their exact Hevy titles in
    the same order; absent when the layout pairs nothing new). Use them to say what the user gains and what they give
    up, in numbers, and name every exercise in `removed` and every pair in `pairs` (its exercises by `names`), each
    with its routine title, before the user chooses; an exercise can leave one session and stay in another, so say it
    leaves that session, never the plan. Never name a pair that `pairs` does not list.
  - A `SKIP`'s `MOVE` and `DROP_AND_REDISTRIBUTE` are generated options: the planner lays the sessions out again, which
    can bring in an exercise a session does not have now. Besides `minutes` and `removed` each carries `added` (above:
    for `MOVE` the skipped exercise in the session it moves to, and for either any other exercise the layout brings in).
    Name every exercise in `added` and `removed`, each with its routine title, before the user chooses; taking the
    option puts in exactly those. Blocked, their `blockedBy` is the plan check a layout would break (`C5` the session's
    time; any other, one of the plan's checks) or `NO_FITTING_RESTRUCTURE` (no layout fits; for `MOVE`, no other session
    can take the exercise). A `SKIP` none of whose other options passes also offers `DROP` (the exercise leaves every
    routine that has it, and nothing takes its sets), which passes and is then `recommended` (unless it would leave a
    routine with no exercise of the plan, `C6`, or a major muscle with no sets at all, `C7`); it carries `decisions`
    (each `{code, scope, value}`, as a generated option's below, such as a muscle left below its weekly minimum) when
    taking it needs them: state each as what the drop gives up before the user chooses.
  - A `SAFETY_SWAP`'s `DROP_AND_REDISTRIBUTE` (offered when no swap fits and dropping the exercise would break a volume
    or balance check) is laid out the same way: it carries `added` and `removed`, which you name the same way, and,
    blocked, the same `blockedBy`.
  - A generated option's `decisions` are the accepted decisions taking it records, each `{code, scope, value}`, with
    `value` only where the finding measures an amount (as in the plan summary's `decision`). A shortfall the profile
    accepted earlier that this layout deepens is listed again with its new amount: present it as a trade-off of this
    option, like a new one.
  - A `RESTRUCTURE_SHORTER` proposal's `reason.params` give `share` (the share of recent sessions that ran over the
    time limit) and, when enough sessions were logged with their times, `pace` (how much longer the user's sessions
    take than the planner's estimate: logged minutes over estimated, the median, at least 1) and `sessions` (by
    session key: `loggedMin`, the median logged minutes, and `estimatedMin`, the planner's estimate). Name each session
    by its routine title and give both numbers, for example "Upper A took about 58 minutes against the 45 the planner
    estimated". The options' `minutes` are the planner's estimates too, not the time at the user's pace: never present
    them as the time the user will take. With a known `pace`, each option also carries `paced` (`pace`; `minutes`, each
    session's estimate times that pace, by session key; `fits`, true when every session is then within the time
    limit): say per option whether it fits at the user's pace, with its longest session there against the limit.
    Without `pace` the options carry no `paced`. The layouts come in the engine's order: `SUPERSETS` ("Supersets",
    when the profile allows them if needed), `FEWER_SETS` ("Fewer sets": every exercise stays in its session, so its
    `removed` is empty, and the working sets are trimmed evenly across each session, never below the planner's
    minimum for an exercise, until the session fits at the pace) and `FEWER_EXERCISES` ("Fewer exercises"), none
    adding working sets to the exercises it keeps; a layout that would leave the sessions as they are, or repeat an
    earlier option, is not offered, so a proposal can have a single layout, and with none it is not raised. Its
    `recommended` is a layout that fits at the pace when one does. When no option has `fits` true, say so before any
    recommendation: `recommended` is then the passing layout whose longest session comes closest to the limit at that
    pace, whatever it costs (D-084), so state every muscle its `decisions` take below the weekly minimum and every
    exercise in its `removed` before the user chooses; "Not now" (the plan as it is, further past the limit) is never
    recommended over it. The proposal then carries `capQuestion`, the time limit question to ask beside it: `kind`
    (`SESSION_CAP`), `header`, `text`, `capMin` (the limit the layouts were measured against), `pace`, `layoutMin`
    (the recommended layout's longest session at the pace; null when no layout passes), `planMin` (the plan's as it
    is, at the pace), `options` (`RAISE_CAP`, with `label`, `description` and `profileChanges` `{sessionCapMin}`: the
    limit at which the recommended layout fits at the pace, or the plan as it is when no layout passes, rounded up;
    `KEEP_CAP`, with `label` and `description`) and `recommended` null: a longer session is the user's call, so
    neither answer is recommended. Quote its text and numbers as given. "Raise" goes into the answers'
    `profileChanges` as given, with no decision for the proposal, and the next preview lays the plan out for the new
    limit. Without `capQuestion` (a layout fits, the pace is unknown, or the limit cannot go higher), a longer time
    limit is the user's call to report at the check-in.
  - An `EASY_WEEK` option covers what its proposal covers: its effect's `scope`, which the preview does not print, is
    `track` in an exercise's proposal and `plan` in the plan-level one. In a `STALL` (its `scope` holds `trackId`;
    `slots` and `name` give the exercise) it is a lighter week for that exercise alone: for one week of training its
    sets are cut, its weight lowered and its reps in reserve raised, while every other exercise and session keeps its
    prescription. Describe it that way before the user chooses, naming the exercise ("one lighter week for the leg
    press only"), never as a lighter week for the sessions. Only the plan-level `EASY_WEEK` proposal (kind
    `EASY_WEEK`, `scope` empty) makes every session lighter.
  - A plan-level `EASY_WEEK` proposal raised by recovery, a broad drop or many stalls lists in `reason.params.held`
    the exercises (track ids, named by `plan-show`'s `trackId`) whose stall it holds back this run: name them, since
    their own change waits until after the easy week. A planned easy week (reason `PLANNED`) holds none, so a stall
    can be shown beside it; its `reason.params` give `weeks`, the whole weeks trained since `since`: `easy_week` (the
    last easy week ended), `returning_block` (the lighter block for a returning lifter began or ended), `break` (the
    user came back from a break of at least a week's planned sessions) or `plan_start` (the plan was first saved).
    Word the reason from them, for example "6 weeks of training since your break".
  - An option blocked with `NO_ELIGIBLE_SWAP` has no swap that passes: none fits the setup, none is as gentle for a
    reported pain, the planner has no joint data for the exercise, or the one it named is already in a session of
    that exercise. Say no swap fits now; never name one yourself.
  - A stall's `EASY_WEEK` blocked with `RECENT_EASY_WEEK`: an easy week covering that exercise (the whole plan's or
    its own) is running or ended recently, so another lighter week is not the answer yet. Say so in plain words ("you
    had a lighter week recently").
  - `recommended` can name a blocked option (`validatorOk` false, with its `blockedBy`) when nothing the planner would
    recommend passes: for example a stall of an exercise the user loves, or of a strength goal's main lift, whose only
    passing option swaps it away. The planner's advice is then to wait: recommend "Not now" (`defer`, where that kind
    of proposal offers it), offer the passing options without marking any of them recommended, and name the blocked
    one in a line with its reason. It also names a blocked option when no option passes at all, such as a
    `PROGRESS_BEYOND` at the heaviest weight (`NO_HEAVIER_LOAD` with a `load` above 0) with no swap and no set left:
    nothing is suggested (`plan.md` names no suggestion for it either), and the exercise holds there (D-082). Say
    plainly that it has no next step within the user's equipment, so it stays at that `load` with every set at the
    top, and that heavier weights unlock it (a check-in equipment change); never call it good news.
  - `suggestions[]` (a recalculation's preview only, kind `none` included): what the run did not do and why, each
    `{code, params, name?, entryName?}` in the run's order, at most 40 (`truncated.suggestions`); `name` is the exact
    Hevy title of the exercise it is about and `entryName` that of the exercise the user picked, each absent when
    nothing names one. A swap request that changed nothing gives `NO_ELIGIBLE_SWAP` with `params.cause`:
    `slot_not_found` (no exercise of the plan has the request's `slot`: check it in `plan-show` and fix the request),
    `not_in_database` (the planner has no joint data for the exercise, so it cannot pick a gentler swap), `harsher` (the
    exercise the user picked loads the painful area more, so the current one stays and no other is put in its place),
    `no_pool_safe_swap` (no other exercise fits their equipment, injuries and exclusions), or the code of the plan check
    that every fitting swap would break (`TIME_CAP` or `C5`: the session's time). `SWAP_ENTRY_BLOCKED` (`entryId`,
    `blockedBy`): the exercise the user picked would break that check, so the planner took the next fitting swap, which
    `changes` shows, or none, and then a `NO_ELIGIBLE_SWAP` follows. `FATIGUE_AFTER_RECENT_EASY_WEEK` (`reason`) and
    `PLANNED_EASY_WEEK_DUE` come with the proposal they explain (`VOLUME_DOWN`, `EASY_WEEK`); a
    `FATIGUE_AFTER_RECENT_EASY_WEEK` without a `VOLUME_DOWN` proposal means no set could come off: say in one line that
    the planner saw the signs of fatigue and changes nothing for them this run. Codes about an answer the engine could
    not use (`ANSWER_SUPERSEDED`, `ANSWER_NOT_APPLIED`, `ANSWER_UNKNOWN`, `OPTION_UNKNOWN`, `OPTION_BLOCKED`,
    `DECLINE_NOT_OFFERED`, `PROPOSAL_NOT_OPEN`, `SESSION_NOT_FOUND`, `ENTERED_WEIGHT_UNREADABLE`): fix the answers file
    where it holds your mistake and preview again; otherwise say in plain words what did not happen. Any other code is
    internal evidence, like `observations`: say nothing about it. Never show a code.
  - The document's `warnings` hold, among others, `NOTE_AT_CAP` (a routine held back this run),
    `NOTE_REFRESH_SKIPPED`, `FOLDER_NAME_KEPT` and `ROUTINE_CHANGED_SINCE_SYNC` with `session` (the user changed that
    routine in Hevy after the sync, so this run does not write it and the next run reads the change). There is no
    `token` or `command` while questions are open, validation fails or a save is open (`pendingApply` set, `kind`
    `none`: settle that save first); `kind` `none` without `pendingApply` means nothing to change. A `permanent` write
    (a POST: a new folder, routine or custom exercise) cannot be deleted through Hevy's API.
- **Reconcile report** (`recalc-sync`): each `routines[]` row is one plan routine as Hevy holds it now, compared with
  the copy the planner last wrote. Never show its ids or keys; name sessions by routine title and exercises as
  `plan-show` lists them.
  - `session`, `routineId`; `state`: `unchanged`, `touched` (a workout was saved from it, nothing differs),
    `auto-only` (only Hevy's automatic copies differ), `drifted` (something to explain), `unexplained-update` or
    `deleted`; `unexplained` (true when Hevy marks the routine changed and nothing the API reads explains it);
    `counts` (the changes by class: `auto`, `auto-range`, `display`, `mirror`, `stale`, `edit`, `ambiguous`,
    `unmanaged`, `note`); `items[]` (`kind`, `key`, `class`). The `recalculate-plan` skill's reconciliation reference
    says how to word each class; `auto-range` is a rep range Hevy's copy cleared, asked once as `range-cleared`, and
    `note` an exercise note the user changed (`notes` below).
  - `mirror` and `stale`: the id of the workout whose "Update Routine" (or older layout) explains the routine's
    `mirror` (or `stale`) changes, else null. Not shown; the classes say what to explain.
  - `notes[]`: one row per exercise note the user changed in the app (class `note`), with `slot`, `key`, `cleared`
    (the note was emptied), `edited` and `deleted` (the note's labels, such as `HOW`, whose plan line the user edited
    or deleted), `userOwned` (`HOW` or `SWAP` lines that are now the user's: no longer the plan's line as written)
    and `userLines` (how many lines of the note are the user's own). What the engine does: the user's own lines and
    the plan lines they edited stay as they wrote them, and a plan line they deleted is not added back; nothing is
    asked at this step. Say it in one line, for example "You edited the note of Bench Press in the app; your lines
    stay as you wrote them." The preview then asks `note-line` when the plan wants to change a line the user edited,
    `note-cleared` for an emptied note, and `note-safety` for a deleted pain-rule line, the one line that is never
    left out without asking.
  - `routineNote`: `unreadable`, the usual case, means Hevy's API does not return the routine-level note, so the
    planner cannot see changes to it and sends its own copy with each update of that routine; `readable` means it
    could read it. Say nothing about it unless the `session-note` question comes up.
  - `observations` (here and at the top level): internal evidence; never show it.
  - `info[]` holds lines that need no answer, each `{code, params}`:

| Info code (`params`) | Plain meaning | What to say |
| --- | --- | --- |
| `NOTHING_NEW` (`lastWorkoutAt`) | no workout is new or changed since the last update | "Nothing new since" and the date of `lastWorkoutAt`, as the `recalculate-plan` flow says |
| `AUTO_RESTORED` (`session`, `count`, `source`) | Hevy copied the numbers of a logged workout into that routine, as its "Update Routine Values" setting does by default; the plan writes its own next targets over them | one line for the whole plan, with the class `auto` changes; nothing to decide |
| `DISPLAY_REPS` (`session`, `count`) | Hevy shows a rep count on sets that have a rep range; the plan keeps the range | nothing, unless asked |
| `UNEXPLAINED_UPDATE` (`session`) | Hevy marks the routine changed, but nothing the API reads differs: most likely its routine-level note | one line; the `session-note` question follows only when this run writes that routine |
| `PENDING_WRITES` (`sessions`) | the last update left these routines unwritten (held back for a note at Hevy's limit, or changed in Hevy during the save); this run writes them unless something holds them back again | name them by routine title: their waiting changes come with this update, or the preview says what still holds them |
| `WORKOUT_UNDELETED` (`workoutId`) | a workout that was deleted is back in Hevy and is read again like a new one | nothing, unless the user asks why it counts again |
| `UNSEEN_DELETION` (`count`) | workouts were logged and deleted between updates, so some routine changes cannot be traced to a workout | nothing on its own; it is why a `value` question asks |
| `FOLDER_DELETED` | the plan's folder was deleted in Hevy | with the `folder` question when a routine must be recreated; otherwise one line |
| `LOCAL_ONLY_PLAN` | a local-only plan: nothing was read from Hevy, so changes come from the check-in alone | say so once |
| `APPLY_OPEN` (`runId`) | an interrupted save is open | the `pending` question, the only one in the report |

- **Engine questions** (in `questions`, from `recalc-sync` and the previews): `id`, `kind`, `header` (at most 12
  characters), `text`, `options` (`id`, `label`, `description`), `recommended`; the sync's questions also carry
  `session`, `sessions` and `items`, and a `validator` question also `slots`, `codes` and `findings` (`code`, `scope`,
  and `value` when "Keep my change" is offered for a session over the time the plan allows but within the user's
  limit: the estimate in seconds), which the engine records itself when the user answers. Ask them in the order
  given, at most 4 per AskUserQuestion call, in the user's language. `recommended` is the engine's suggestion; the
  skills' reference files say where none is shown (an `injury-check` question is about an injury and carries none).
  The `pending` question (an interrupted save) can hold a single option, "Finish update", when the save cannot be
  discarded: add "Not now", which runs nothing, because AskUserQuestion needs at least 2 options. In a recalculation
  the chosen option ids go into the answers file: `reconcile` for the reconciliation kinds (the sync's, `validator`,
  `injury-check` and the note kinds), `answers` for progression's own (`TICKED_DEFAULTS`, `PROBABLE_TYPO`,
  `FIND_WORKING_WEIGHT`); proposals go into `decisions`.

## 6. Input files

| File | Written for | Content |
| --- | --- | --- |
| `plans/_inbox/profile.json` | `plan-new`, `plan-generate --profile` | the confirmed profile (`schemas/profile.schema.json`), including `planName` and `strengthOverrides`; known lifts and an interview body weight in the user's unit (section 6) |
| `plans/_inbox/edits.json` | `plan-evaluate` | `{schema: "edits/1", planId, draftHash, edits[]}` with `swap`, `sets`, `move`, `pair` and `unpair` edits; `draftHash` copied from the latest plan summary |
| `plans/_inbox/answers.json` | `recalc-preview` | `{schema: "answers/1", planId, runId, reconcile, freeText, checkin, profileChanges, decisions, answers, requests}` |
| `plans/_inbox/phrasebook.json` | `plan-generate`, `recalc-preview` | `{schema: "phrasebook/1", lang, phrases}` |
| `.tmp/key-inbox.txt` | `key-store` | a pasted key, one line (`docs/skills/api-key.md`) |

`profileChanges` holds only the profile fields that change. Their stored values come from
`node engine/cli.mjs plan-show --plan <id> --profile` (`profile`, nothing else of the plan). Never open
`plans/<id>/plan.json`: it also holds the plan's logged sets.

- The list fields `injuries` (items keyed by `region`), `knownLifts` (by `entryId`), `goals`, `optOuts` and
  `excludedMuscles` (each value its own key) may be `{"upsert": [items], "remove": [keys]}`, which the engine merges
  into the stored list: every stored item not named stays in order, an upserted item takes the place of the stored
  items with its key or is added at the end, and a removed key drops its items. `INPUT_SCHEMA` (exit 2) names
  `profileChanges.<field>.upsert[i]` or `.remove[i]` for an upserted item that does not fit the profile schema, a key
  both upserted and removed, or a removed key that repeats or is not stored.
- Write `injuries` only this way, so a stored injury cannot drop out of the plan's protection by mistake: upsert the
  new or changed injury whole (a changed one starts from its stored item), and remove a region only when the user
  says that problem has gone.
- Every other field, the objects `health`, `equipment`, `schedule` and `preferences` among them, replaces the stored
  field whole: start from its stored value and change only what the user reported. `health` is the whole object
  (`screen`, `flag`, `clearance`; the engine re-derives `flag` and `clearance`, `docs/skills/safety.md` section 8).

Weights the user gives are recorded with their unit, never converted: a known lift as `knownLifts[]`
`{entryId, weight, unit, reps, rpe, date}`, a body weight from the interview or check-in as `bodyweight`
`{value, unit, source: "interview", date}` (`unit` `kg` or `lb`). `plan-new`, `plan-generate --profile` and
`recalc-preview` derive `weightKg` and `bodyweight.kg` from them. Hevy's own body weight stays
`{kg, source: "hevy", date}` as `history-summary` gives it.

The engine copies each inbox file it uses into the run or draft folder. Never edit `plan.json`, `draft/` or `runs/` by
hand: change the inputs and run the command again.

## 7. Error codes to explain

| Code | Plain meaning |
| --- | --- |
| `HEVY_NO_KEY` | no API key is set up yet (`docs/skills/api-key.md`) |
| `HEVY_KEY_INVALID` | Hevy rejected the key: wrong or revoked |
| `HEVY_NOT_PRO` (warning) | no Hevy Pro: at most 4 routines in total (counting the account's existing ones) and 7 custom exercises |
| `HEVY_ROUTINE_LIMIT`, `HEVY_CUSTOM_EXERCISE_LIMIT` | a free-account limit is reached |
| `HEVY_FORBIDDEN` | Hevy refused the request; API keys need active Pro |
| `HEVY_ROUTINE_NOT_FOUND` | the routine was probably deleted in the app |
| `HEVY_NOT_FOUND` | Hevy has nothing with that id |
| `HEVY_ENDPOINT_CHANGED` | Hevy's API changed; nothing was changed; the planner may need an update |
| `HEVY_REQUEST_REJECTED` | Hevy rejected the request and saved nothing |
| `HEVY_RATE_LIMITED` | Hevy is limiting requests: wait about 5 minutes, then run the step again |
| `HEVY_SERVER_ERROR`, `HEVY_UNREACHABLE` | Hevy had a problem or could not be reached; on a read nothing changed, on a write the change may or may not be saved and nothing is sent again until the planner has checked |
| `PLAN_NAME_PERSONAL`, `PLAN_NAME_MARKUP` | the plan name names something personal or holds a character Hevy notes cannot carry: propose a neutral name |
| `PLAN_NAME_CLASH`, `PLAN_IN_HEVY` | another local plan has the name, or the plan is already in Hevy and cannot be re-staged |
| `PHRASE_PERSONAL` | a translated phrase copies the user's own words: translate it again in general terms |
| `PLAN_LOCKED` | another planner command is working on this plan: wait a minute and try once more |
| `PLAN_HASH_MISMATCH` | a plan file was changed outside the planner: name it, say nothing was repaired, and that the earlier versions in `plans/<id>/history/` are untouched |
| `CACHE_CORRUPT` | a stored Hevy cache cannot be read: `node engine/cli.mjs history-sync --full` rebuilds it |
