# Local-only mode

Shared by `build-plan` and `recalculate-plan` (BRIEF §10, DESIGN 5.2 "Local-only mode" and 11.8). The plan is built,
validated and explained exactly as usual, then saved as files on this computer for the user to enter into Hevy by hand.
Nothing is sent to Hevy.

## When to offer it

- There is no key, the account has no Hevy Pro, Hevy cannot be reached, or the user prefers not to connect.
- Engine signals: an `HEVY_*` error of a read, whose `details.localOnlyAvailable` is true (`connect` exit 4; for a
  passing problem such as `HEVY_RATE_LIMITED`, `HEVY_SERVER_ERROR` or `HEVY_UNREACHABLE`, offered next to trying again
  later, `docs/skills/engine.md` section 2); the warning `HEVY_NOT_PRO` when the plan's routines would not fit Hevy's
  free limit of 4 routines in total, counting the routines already in the account (the preview's free-account check
  shows it); or the user's choice "Save locally only" at the build confirmation.
- Never for a plan already in Hevy (mode `hevy`): there the engine's `localOnlyAvailable` does not apply, so say
  nothing changed and stop (`docs/skills/api-key.md` section 6).
- Offer it as a choice next to the API-key conversation (`docs/skills/api-key.md`), never as a failure. Hevy's official
  MCP server is another option for people without a key; the README describes it, and this planner does not use it.

## What changes in `build-plan`

- Not connected (no key, a key Hevy rejected, Hevy unreachable, or the user prefers not to connect): `catalog-sync`
  and `history-sync` need Hevy, so skip them; `history-summary` returns an empty summary, so nothing is pre-filled and
  every interview question is asked with its recommended default.
- Connected (the key works, but `HEVY_NOT_PRO` rules out the plan the user wants, or they want only local files): run
  the reads as usual, so the history still pre-fills the interview and sets the starting weights; only the save is
  local.
- Not connected, starting weights stay empty, and each exercise note says to find the working weight in the first
  session. If the user offers a few known lifts (weight, reps and when), record them in `knownLifts` as `interview.md`
  section 9 says, and the engine estimates from them: each `weight` with the `unit` the user gave (`kg` or `lb`), a
  dumbbell lift in the user's own dumbbell convention. You never convert units: the engine derives the kilograms, and
  the starting weights come in the unit of the interview's `Units` answer.
- Exercises resolve against the database's Hevy mapping without the user's catalog, so they are marked
  `available_unverified`; the user picks the exercise with the exact title shown when entering it in Hevy.
- Preview with `node engine/cli.mjs plan-preview --plan <id> --local-only`. It shows what would be saved and has no
  Hevy writes.
- Confirm with AskUserQuestion as usual (the save option reads "Save locally only"), then run the `apply` command the
  preview printed (`node engine/cli.mjs apply --plan <id> --run <run> --token <token> --confirm`; it asks the user's
  permission). It writes `plans/<id>/plan.json` (version 1, mode local-only), `plans/<id>/plan.md` (the readable
  plan) and `plans/<id>/hevy-entry.md` (what to type into Hevy).

## Entering the plan into Hevy by hand

Point the user to `plans/<id>/hevy-entry.md` and summarise the steps:

1. In the Hevy app, create a routine folder with the plan's name.
2. For each session, create a routine in that folder with the session's title.
3. Add each exercise by the exact Hevy title in the file, with its sets, reps or rep range, weight (empty where the
   file says to find it), rest timer and superset pairing as listed.
4. Paste each exercise note from the file into the exercise's notes, and the session note into the routine's notes.

## Later, with a working key

- `plan-preview --plan <id>` on a connected account offers to create the folder and routines for the same plan;
  `recalculate-plan` then works as usual.
- If the user already typed the routines in by hand, creating them through the API makes a second copy, and Hevy's API
  cannot delete anything: say so before they confirm, and suggest deleting the hand-made copies in the app afterwards
  (or keeping them and not creating the API copies).

## What changes in `recalculate-plan`

- `recalc-sync` on a local-only plan returns `LOCAL_ONLY_PLAN` information (and still writes its run folder): there
  are no workouts to read, so progression from logged sets does not run.
- `recalc-preview` accepts check-in-only answers: pain reports, an easy week, swaps and profile changes (schedule,
  time, equipment, goals). The `apply` that follows updates the local files only; tell the user which routines to edit
  by hand, from the new `hevy-entry.md`.
