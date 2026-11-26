# Engine reference (`engine/cli.mjs`)

Shared by `build-plan` and `recalculate-plan`: every subcommand with its flags, input files, the output fields the
skills read, and the exit codes (DESIGN section 5). The engine is executed, never read.

## Contents

1. Command form
2. Output and exit codes
3. Paused reads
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
  `key-store --replace` always ask the user.

## 2. Output and exit codes

stdout is one ASCII JSON document: `{"ok": true, "command", "engine", "data", "warnings", "truncated"}` or
`{"ok": false, "command", "engine", "error": {"code", "message", "details"}}`. Never show it raw; explain from it. Lists
are capped (search 10, shortlist 8, unavailable entries 20, findings 40, errors 50), and `truncated` gives how many were
left out. No output holds the database, the rules file, raw workouts, raw routines or the key.

| Exit | Meaning | What the skill does |
| --- | --- | --- |
| 0 | done, including dry runs, "nothing new" and a plan that still needs a decision | continue |
| 1 | a check failed: `db-validate`, or a preview whose plan fails validation (`VALIDATION_FAILED`, `details.findings`) | explain the findings, change the inputs, run again |
| 2 | usage or input error (`INPUT_SCHEMA` with the JSON path, `PLAN_NAME_PERSONAL`, `CONSERVATIVE_MISMATCH`, ...) | fix the flag or the inbox file named, run again |
| 3 | environment or data error (`NODE_TOO_OLD`, `RULES_INVALID`, `DB_INVALID`, `PLAN_LOCKED`, `CACHE_CORRUPT`, ...) | explain in plain words and stop; except `PLAN_LOCKED`: wait a minute and try once more |
| 4 | Hevy access problem, nothing written (`HEVY_*`, section 7) | explain; `HEVY_NO_KEY`, `HEVY_KEY_INVALID`: `docs/skills/api-key.md`; when `details.localOnlyAvailable` is true, offer local-only mode in `build-plan` or for a local-only plan; for a plan already in Hevy, say nothing changed and its routines in Hevy are as they were, and stop |
| 5 | write refused by the guard, nothing written (`TOKEN_MISMATCH`, `RUN_STALE`, `RUN_SUPERSEDED`, `QUESTIONS_OPEN`, `VALIDATION_FAILED`, `JOURNAL_OPEN`, `KEY_FILE_EXISTS`, ...) | run the preview again (in a recalculation, `RUN_STALE` and `RUN_SUPERSEDED` need a new `recalc-sync` first), show it, and ask for confirmation again: a new token never inherits the earlier answer; `JOURNAL_OPEN`: an interrupted save is open (`doctor`'s `pendingApply`): offer to finish it, and run its command only after the user answers "Finish save" or "Finish update"; `KEY_FILE_EXISTS`: `docs/skills/api-key.md` |
| 6 | partial write or a wait, the journal is open (`PARTIAL_APPLY`, `WRITE_BUDGET_WAIT`) | explain; in this conversation, after the user's confirmation, run the same printed command (`details.command`) again, once `details.waitSec` has passed when it is given; in a later conversation (even days later), only after the user answers "Finish save" or "Finish update" |
| 70 | internal error (a bug) | say so plainly, report only what the output shows was done, and stop |

## 3. Paused reads

A read subcommand stopped by its 90-second deadline or by Hevy's request budget has not failed: it prints `ok: true`,
exits 0, and its `data` holds `continue: true` and `waitSec`. Run the same command again while `continue` is true (after
about `waitSec` seconds when it is above 0, telling the user why). A paused `recalc-sync` writes no run folder yet.

## 4. Subcommands

Every subcommand except `apply` is read-only towards Hevy.

**Setup and key**

| Command | Use | `data` the skill reads |
| --- | --- | --- |
| `doctor` | first call of every run; deletes a stale key inbox | `node`, `data` (`taxonomy.ok`, `database.ok`, `rules.ok`, each with `version`; any `ok` false means a data file is broken even though the command itself prints `ok: true`: explain its `message` and stop), `key` (`source` env, file or none; `masked`; `problem` `FILE_NO_KEY_LINE`, `FILE_UNREADABLE` or null), `plans`, `pendingApply[]` (`planId`, `runId`, `written`, `remaining`, `command`), `cache` |
| `key-file` | creates the `.secrets/hevy.env` template; never overwrites | `created`, `path` |
| `key-store [--replace]` | moves `.tmp/key-inbox.txt` into the key file and wipes the inbox on every outcome; `--replace` overwrites a stored key and asks the user | `stored`, `masked`; warning `KEY_ENV_OVERRIDES` |
| `connect` | checks the key with Hevy | `mode`, `account` (`weightUnit`, `distanceUnit`, `isPro`), `key` (`source`, `masked`); warnings `HEVY_NOT_PRO`, `KEY_ENV_OVERRIDES`; on `HEVY_NO_KEY`, `details.keyProblem` |

**Hevy reads and lookups**

| Command | Use | `data` the skill reads |
| --- | --- | --- |
| `catalog-sync [--force]` | the user's exercise catalog | `refreshed`, `templates`, `builtIn`, `custom`, `available`, `unavailable[]` (`entryId`, `reason`), `titleDrift` |
| `history-sync [--full]` | workouts and body weights | `workouts`, `new`, `amended`, `deleted`, `fullPull`, `complete`, `continue`, `waitSec`, `lastWorkoutDate` |
| `history-summary [--as-of D]` | the interview's pre-fill (aggregates only) | `asOf`, `workouts` (`total`, `last84Days`, `lastDate`, `daysSinceLast`), `experience` (`returning`, `trainingWeeks`, `apparent`), `schedule` (`sessionsPerWeek`, `consistency`, `typicalMinutes`), `equipment` (`locationGuess`, `gymSessions`, `of`, `items`), `units` (`account`, `perEntry`), `dumbbellConvention`, `rpe` (`share`, `suggestTracking`), `favourites`, `bodyweight` |
| `taxonomy-terms --kind tags\|muscles\|patterns\|items\|focus` | map the user's words to ids | `terms[]` (`id`, `label`, `group`); focus terms also `words`, `muscles`, `preferEmphasis` |
| `exercise-search --q <slug> [--pattern P] [--muscle M] [--class C] [--templates]` | find database entries, or with `--templates` the user's own templates | `hits[]` (`entryId`, `name`, `pattern`, `class`, `skill`, `available`; or `templateId`, `title`, `type`, `isCustom`, `inDatabase`) |

**Building a plan**

| Command | Use | `data` the skill reads |
| --- | --- | --- |
| `plan-new --profile plans/_inbox/profile.json [--on-clash replace\|version] [--plan <id>]` | stage the confirmed profile; `--plan` re-stages a plan under a new name | `created`, `planId`, `name`, `renamedFrom`, `clash`, `choices` |
| `plan-generate --plan <id> [--profile F] [--phrasebook F] [--as-of D]` | build the draft | plan summary (section 5) |
| `plan-evaluate --plan <id> --edits plans/_inbox/edits.json` | score the user's edits to the draft | plan summary |
| `shortlist --plan <id> --slot <key> [--reason R]` | swap candidates for one slot; `--reason pain` lists only options no harsher than the current exercise | `slot`, `current`, `options[]` (`entryId`, `name`, `reasons`, `keyDiff`) |
| `phrases --plan <id> [--lang L]` | the fixed note phrases to translate | `lang`, `phrases[]` (`key`, `en`, `placeholders`, `maxLength`) |
| `plan-preview --plan <id> [--local-only] [--folder-clash same-name]` | validate and preview the save; issues the token | preview (section 5) |

**Recalculation, plans and versions**

| Command | Use | `data` the skill reads |
| --- | --- | --- |
| `plans-list` | which plans exist | `plans[]` (`planId`, `name`, `version`, `mode`, `lastRunAt`, `sessions`, `verification`, `pendingApply`) |
| `recalc-sync --plan <id> [--as-of D]` | sync and reconcile; always writes the run folder once finished | `runId`, `nothingNew`, `pendingApply`, `questions[]`, `observations`, `info`, `verification`, `bodyWeight` (`latestDate`, `trendCovered`), `checkin.ask` (the check-in topics to ask), `checkin.painHolds` (the regions of active pain holds, always asked), `reentryDue` |
| `recalc-preview --plan <id> --run <run> --answers plans/_inbox/answers.json [--phrasebook F]` | recalculate from the answers and preview the diff | preview, plus `notesOutdated` |
| `rollback-preview --plan <id> --to <version> [--scope all\|structure\|loads] [--track <trackId>]` | preview an undo to an earlier version | preview |
| `plan-show --plan <id> [--version N] [--handover]` | the plan in the user's unit; `--handover` adds folder and routine titles and hand-over facts | sessions, prescriptions, open proposals, verification; with `--handover` also `rpe` (`share`, `suggestTracking`) |
| `versions --plan <id> [--all]` | the version list for an undo | `versions[]` (`version`, `kind`, `source`, `createdAt`, `appliedAt`, `summary`) |
| `export --plan <id>` | rewrite `plan.md` and `hevy-entry.md` | `files` |

**Writing (the only command that can change Hevy)**

| Command | Use | `data` the skill reads |
| --- | --- | --- |
| `apply --plan <id> --run <run> --token <token>` | dry run: changes nothing, writes only `runs/<run>/writeplan.json` | `dryRun`, `writePlan`, `wouldWrite[]`, `localCommit` |
| `apply --plan <id> --run <run> --token <token> --confirm` | the save, only after the user's explicit confirmation of this preview | `applied`, `version`, `verification`, `writes[]` (`op`, `kind`, `title`, `status`), `retired`, `partial` |
| `apply --plan <id> --run <run> --token <token> --discard` | drop an interrupted save, only when nothing was written yet | `discarded` |

Run `apply` exactly as the preview's `command` prints it. Never type a token by hand or reuse one from another run.
Every new preview, and so every new token, needs the user's new explicit confirmation before `--confirm`.

**Maintenance**

| Command | Use | `data` |
| --- | --- | --- |
| `db-validate [--catalog P --library P] [--checks V1:V3]` | the §5 database validation; exit 1 when it fails | `pass`, `errors[]`, `warnings`, `coverage`, `counts`, `ran` |

## 5. Output shapes

- **Plan summary** (`plan-generate`, `plan-evaluate`): `status` (`ok`, `needsDecision`, `infeasible`, `error`),
  `split`, `budget` (`capMin`, `budgetMin`), `sessions[]` (`key`, `title`, `estMin`, `exercises[]` with `slot`,
  `entryId`, `name`, `sets`, `reps`, `warmups`, `load`, `effort`, `restSec`, `superset`, `because`, `alternatives`),
  `weekly` (per muscle `sets`, `floor`, `target`, `ceiling`, `class`), `sides`, `balance`, `findings[]` (`code`,
  `severity`, `scope`, `params`, `accepted`), `options[]` (`label`, `change`, `status`, `decisions`, `minutes`,
  `recommended`), `loads[]` (`slot`, `value`, `basis`, `confidence`, `instruction`, `flags`, `setAside`,
  `possibleTypos`), `needsInput[]` (`need` `bodyweight` or `dumbbell_convention`, `slots`), `translation`, `validation`
  (`passed`, `blocking`), `draftHash`. A chosen option's `change` is written into the profile, then `plan-generate` runs
  again. `draftHash` names the draft: copy it unchanged from the latest plan summary into `edits.json`.
- **Preview** (`plan-preview`, `recalc-preview`, `rollback-preview`): `runId`, `token`, `mode` (`hevy` or
  `local-only`), `kind` (`create`, `replace`, `prescription`, `state` or `none`), `changes[]` (`slot`, `name`, `from`,
  `to`, `reason`), `notes[]`, `proposals[]` (`id`, `kind`, `scope`, `reason`, `options[]` with `id`, `label`,
  `validatorOk`, `blockedBy`; `recommended`; `held`), `questions[]`, `writes[]` (`op`, `kind`, `title`, `permanent`),
  `retire`, `warnings[]` (among them `NOTE_AT_CAP`: a routine held back this run; `NOTE_REFRESH_SKIPPED`; and
  `ROUTINE_CHANGED_SINCE_SYNC` with `session`: the user changed that routine in Hevy after the sync, so this run does
  not write it and the next run reads the change), `validation`, `pendingApply`, `command`. There is no `token` or
  `command` while questions are open, validation fails or a journal is open; `kind` `none` means nothing to change.
- **Engine questions** (in `questions`, from `recalc-sync` and the previews): `id`, `kind`, `header` (at most 12
  characters), `text`, 2 to 4 `options` (`id`, `label`, `description`), `recommended`. Ask them in the order given, at
  most 4 per AskUserQuestion call, in the user's language, with the recommended option first; in a recalculation the
  chosen option ids go into the answers file.

## 6. Input files

| File | Written for | Content |
| --- | --- | --- |
| `plans/_inbox/profile.json` | `plan-new`, `plan-generate --profile` | the confirmed profile (`schemas/profile.schema.json`), including `planName` and `strengthOverrides` |
| `plans/_inbox/edits.json` | `plan-evaluate` | `{schema: "edits/1", planId, draftHash, edits[]}` with `swap`, `sets`, `move`, `pair` and `unpair` edits; `draftHash` copied from the latest plan summary |
| `plans/_inbox/answers.json` | `recalc-preview` | `{schema: "answers/1", planId, runId, reconcile, freeText, checkin, profileChanges, decisions, answers, requests}` |
| `plans/_inbox/phrasebook.json` | `plan-generate`, `recalc-preview` | `{schema: "phrasebook/1", lang, phrases}` |
| `.tmp/key-inbox.txt` | `key-store` | a pasted key, one line (`docs/skills/api-key.md`) |

The engine copies each inbox file it uses into the run or draft folder. Never edit `plan.json`, `draft/` or `runs/` by
hand: change the inputs and run the command again.

## 7. Error codes to explain

| Code | Plain meaning |
| --- | --- |
| `HEVY_NO_KEY` | no API key is set up yet (`docs/skills/api-key.md`) |
| `HEVY_KEY_INVALID` | Hevy rejected the key: wrong or revoked |
| `HEVY_NOT_PRO` (warning) | no Hevy Pro: at most 4 routines and 7 custom exercises |
| `HEVY_ROUTINE_LIMIT`, `HEVY_CUSTOM_EXERCISE_LIMIT` | a free-account limit is reached |
| `HEVY_FORBIDDEN` | Hevy refused the request; API keys need active Pro |
| `HEVY_ROUTINE_NOT_FOUND` | the routine was probably deleted in the app |
| `HEVY_NOT_FOUND` | Hevy has nothing with that id |
| `HEVY_ENDPOINT_CHANGED` | Hevy's API changed; nothing was changed; the planner may need an update |
| `HEVY_REQUEST_REJECTED` | Hevy rejected the request and saved nothing |
| `HEVY_RATE_LIMITED` | Hevy is limiting requests: wait 5 minutes, then run the step again |
| `HEVY_SERVER_ERROR`, `HEVY_UNREACHABLE` | Hevy had a problem or could not be reached; on a read nothing changed, on a write the change may or may not be saved and nothing is sent again until the planner has checked |
| `PLAN_NAME_PERSONAL`, `PLAN_NAME_MARKUP` | the plan name names something personal or holds a character Hevy notes cannot carry: propose a neutral name |
| `PLAN_NAME_CLASH`, `PLAN_IN_HEVY` | another local plan has the name, or the plan is already in Hevy and cannot be re-staged |
| `PHRASE_PERSONAL` | a translated phrase copies the user's own words: translate it again in general terms |
| `PLAN_LOCKED` | another planner command is working on this plan: wait a minute and try once more |
