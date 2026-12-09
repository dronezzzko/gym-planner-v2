# Final report: Hevy gym planner

Date: 2026-12-09. Built on `main`; it goes to GitHub as a pull request into `main` once the final independent review
has passed (D-140). This report answers BRIEF §12 item 9 and gives the evidence for every other §12
item: for each, the command that was run and what it printed. The requirement-by-requirement record is
[`REQUIREMENTS.md`](REQUIREMENTS.md); every choice and deviation is in [`DECISIONS.md`](DECISIONS.md); platform facts
are in [`PLATFORM-FACTS.md`](PLATFORM-FACTS.md).

## What was built

- **Two Claude Code skills**, `build-plan` and `recalculate-plan` (`.claude/skills/`), usable as slash commands and
  from natural language. `build-plan` reads the user's Hevy profile and history, interviews them (goals, schedule,
  session length, equipment, injuries, a health screen, exercise preferences), builds and validates a plan, explains
  it with starting weights and their basis, previews exactly what will be created, and saves it to Hevy and locally
  only after an explicit "Save to Hevy" (or saves files to enter by hand in local-only mode). `recalculate-plan` syncs
  new workouts, tells Hevy's automatic updates from the user's own edits, asks a short check-in, recalculates loads,
  rep targets, sets and notes, previews every change and applies it only after an explicit "Apply changes"; it can
  roll back to a saved version.
- **One engine** (`engine/cli.mjs`, 89 files, Node.js 22+, zero dependencies) that does every calculation, check and
  Hevy request: the Hevy client (the only network code; reads paged, cached and retried; writes never retried and
  refused without a preview token and `--confirm`), history analysis, strength estimates and starting loads,
  the plan generator, the plan validator, progression and reconciliation, note rendering, the plan store and
  versions.
- **An exercise database** of 194 entries in 8 slices (`data/exercises/`, database version 1.1.1), each with muscles,
  pattern, equipment, joint profile, injury tags and cautions, swaps by reason, tiers with sources, coaching notes and
  its Hevy mapping; the §5 coverage rule (46 units) passes. Coaching rules with values, rationale and sources are in
  `data/rules.json`; the evidence registry is `data/evidence/registry.json`.
- **A permission layer** (`.claude/settings.json`): allow rules for read-only engine commands, ask rules and a
  PreToolUse write-gate hook for `apply` and `key-store --replace`, and deny rules for `.secrets/`.
- **Tests**: 10,472 tests in 203 files (unit, client, database, end-to-end against a local fake of Hevy's
  API with exact request payloads, persona harnesses, skill-text checks), plus 11 persona records of the real skills
  driven through `claude -p`.

## §12 definition of done, with evidence

### 1. A fresh clone works by following the README, with one deviation

On 2026-12-09 commit b64077a (the final code; later commits change documents only) was cloned into a temporary
folder and checked by following `README.md`'s setup steps in order, with no API key (`HEVY_API_KEY` unset, no
`.secrets/`), on macOS 27.3 (arm64):

| README step | Command | Exit | Result |
| --- | --- | --- | --- |
| 1. Node.js | `node --version` | 0 | v26.14.0 |
| 2. Claude Code | `claude --version` | 0 | 2.1.340 (Claude Code) |
| 3. Download | `git clone` of the repository (see the deviation below) | 0 | a working copy of b64077a |
| 4. Check that it runs | `node engine/cli.mjs doctor` | 0 | `{"ok":true,...}`; taxonomy 1.2.0, database 1.1.1 (194 entries) and rules 1.0.0 each `"ok":true`; key `"source":"none"` |
| 5. Start Claude Code | `claude` in the project folder | 0 | the trust dialog listed the 48 pre-approved rules and the hooks; after "Yes, I trust this folder" the session opened in auto mode |
| 6. Connect Hevy, or skip it | skipped (local-only mode) | | `doctor` shows key source `none`, as "Try it without a Hevy account" step 1 expects |
| Check the data | `npm run validate` | 0 | pass, release true, 0 errors, V1 to V12 pass |
| Dry run of `build-plan` | `npm run demo:build` | 0 | tests 16, pass 16, fail 0, skipped 0 |
| Dry run of `recalculate-plan` | `npm run demo:recalc` | 0 | tests 6, pass 6, fail 0, skipped 0 |
| End-to-end runs, local-only mode among them | `npm run test:e2e` | 0 | tests 166, pass 166, fail 0, skipped 0 |
| Every test | `npm test` | 0 | tests 10462, pass 10462, fail 0, skipped 0 |
| Try it without a Hevy account, steps 2 to 4 (the real skill) | `node test/personas/driver/run.mjs --persona p7-local-only --records <scratch>` | 0 | in the driver's own temporary clone of b64077a (`source: {mode: clone, dirty: false}`), Claude Code 2.1.340 ran `/build-plan` with p7's scripted answers and no key: outcome pass, 5 of 5 record checks, 0 key leaks, 0 requests to Hevy; after "Save locally only" it wrote `plan.json`, `plan.md` and `hevy-entry.md` and said "Nothing was sent to Hevy"; two `recalculate-plan` sessions followed (12 minutes, $5.20) |

The real-skill row answers the interview through the persona driver's scripted user, not by hand; the earlier p7
record of item 4 is the coach-reviewed run of the same script.

One deviation, which leaves R-01-038, R-12-003 and R-12-004 not met (see "Requirements not met"): README step 3
clones the project from GitHub, but `origin/main` holds only the initial commit (three files), because the build never
pushed (DECISIONS D-004); the clones above were made from the local repository instead. The owner asked on 2026-12-09
for a pull request once everything is done (D-140, amending D-138): after the final independent review the work is
pushed as a branch with a pull request into `main`. Until the owner merges it, README step 3 on GitHub gives the
initial commit only.

Linux (2026-12-08): in a `node:22` container (Docker Desktop 29.10.1; Debian 12, linux/aarch64, Node.js v22.23.5, git
2.39.5), as a non-root user, in a git clone of commit 1ac6987 made inside the container: `npm test` printed tests
10445, pass 10445, fail 0, skipped 0, exit 0; `npm run demo:build` 16 of 16 and `npm run demo:recalc` 6 of 6, each
exit 0 (`PLATFORM-FACTS.md` 5.4). That run is also the first on Node.js 22 itself; the Mac has v26.14.0. An
independent auditor repeated it on 2026-12-09 on commit cbdedb6 in the same image (`--network none`): `npm test`
10459 of 10459 with 0 skipped, `demo:build` 16 of 16, `demo:recalc` 6 of 6, `test:e2e` 166 of 166.

### 2. The database validates

- `npm run validate` (`node engine/cli.mjs db-validate`): `{"ok":true, ... "pass":true,"release":true,"errors":[],
  ... "counts":{"entries":194, ... "resolved":192,"unresolved":2 ...}, "status":{"V1":"pass", ... "V12":"pass"}}`,
  coverage 46 of 46 units.
- Catalog mode, after `node engine/cli.mjs catalog-sync` (GET only, the owner's key, 2026-12-08: 454 templates, 451
  built-in, 3 custom, 192 available, 2 unavailable and flagged, title drift 0):
  `node engine/cli.mjs db-validate --catalog .cache/hevy/catalog.json --library
  .cache/platform/templates-hevy-webapp-library-slim.json` printed pass, release true, 0 errors, V1 to V12 pass,
  mapping mode `catalog`: 192 entries matched by id, 0 by title, 2 flagged unresolved (Copenhagen side plank and
  reverse Nordic, which need a consented custom exercise).

### 3. Every test passes, including the end-to-end dry runs

`npm test` on macOS (Node.js v26.14.0) on the final tree: tests 10472, pass 10472, fail 0, cancelled 0, skipped 0,
exit 0. The suite includes the end-to-end dry runs that assert the exact request payloads (`test/e2e/`). On Linux, see
item 1.

### 4. Every persona was driven through the real skills and reviewed

The persona driver (`test/personas/driver/run.mjs`) drives the real skills with `claude -p` against the local fake of
Hevy's API and checks each record. Each record's `run.json` holds its outcome and five record checks: writes only after
the explicit confirmation; approvals only in confirmation turns; the "general fitness guidance, not medical advice"
opener in every session's first answer; and nowhere later; the key never shown. `review.md` in each record folder is
its critical-coach review. Command:
`for d in test/personas/records/*/; do jq -r '[.startedAt[0:10], .claude, .outcome, ([.checks[]|select(.pass)]|length)] | @tsv' $d/run.json; done`

| Record | Run (UTC) | Claude Code | Outcome | Record checks | Key leaks | Sessions |
| --- | --- | --- | --- | --- | --- | --- |
| p1-beginner (§11 persona 1) | 2026-12-07 | 2.1.337 | pass | 5 of 5 | 0 | 8 |
| p2-intermediate (§11 persona 2) | 2026-12-07 | 2.1.337 | pass | 5 of 5 | 0 | 6 |
| p3-advanced (§11 persona 3) | 2026-12-07 | 2.1.337 | pass | 5 of 5 | 0 | 5 |
| p4-pounds (§11 persona 4) | 2026-12-07 | 2.1.337 | pass | 5 of 5 | 0 | 5 |
| p5-returning (§11 persona 5) | 2026-12-08 | 2.1.337 | pass | 5 of 5 | 0 | 7 |
| p6-health-flag | 2026-12-07 | 2.1.337 | pass | 5 of 5 | 0 | 4 |
| p7-local-only | 2026-12-08 | 2.1.337 | pass | 5 of 5 | 0 | 3 |
| p8-name-clash | 2026-12-07 | 2.1.337 | pass | 5 of 5 | 0 | 4 |
| p9-app-edits | 2026-12-07 | 2.1.337 | pass | 5 of 5 | 0 | 6 |
| p10-paste-key | 2026-12-07 | 2.1.337 | pass | 5 of 5 | 0 | 2 |
| p11-german-skips | 2026-12-08 | 2.1.337 | pass | 5 of 5 | 0 | 2 |

Every plan version in those records passed the plan validator before it was saved. Each `review.md` holds every
review round of its record; the last verdict in the file is the one that counts (`grep -n -i verdict
test/personas/records/*/review.md`). In every record that last verdict names no open safety, requirement or
correctness finding (some list optional suggestions). For p2, p4, p6, p7 and p10 it is a re-check of 2026-12-09
(`### Verdict of the re-check (2026-12-09)`): their coach reviews had ended with correctness findings, which were fixed
afterwards, and an independent checker then re-checked each one on the current code, its tests and a deterministic
reproduction of the persona's scenario on the current tree and on 671db3e, the commit before the fixes, not by a new
persona run (so those records' transcripts and plan files still show the old behaviour; each section says so):

| Finding (records) | What it was | Fixed in | Covered by, and the re-check |
| --- | --- | --- | --- |
| P2X-01, P4S7-01, P6S-01 (p2, p4, p6) | `notesOutdated` counted a HOW line compacted for the STOP line | 9faa59f | `test/unit/cli-notes.test.mjs:283`, `test/e2e/recalc-notes-outdated.test.mjs`; in each scenario the count now equals the notes a refresh changes (p6: 3 and 3 before, 0 and 0 now) |
| P10F-01 (p10) | the single-leg press stepped 5 kg on the 2.5 kg leg-press station | 9faa59f | `test/db/station-steps.test.mjs`; the persona's build now differs from the record only in that line ("add 2.5 kg") and the database version |
| P7-S7-04 (p7) | local-only light-dumbbell rep-range lines without widening or step-back | ed8c018 | `test/unit/notes-double-local.test.mjs`, `test/e2e/build-local-only.test.mjs` (7 of 7); every stepped PROGRESS line now has its step-back |
| P7-S7-05 (p7) | the chin-up named as the negative pull-up's first swap option | ed8c018 | `test/unit/generator-select.test.mjs:296`; the line now names only the chest-supported row |

The generator's focus fixes of this last round (D-137, D-139), and the re-reading of each `COUNT_REDUCED` against the
session's final count that the final independent review asked for, are covered by unit tests
(`test/unit/generator-behaviour.test.mjs`, and the plan invariants of `test/unit/generator-harness.test.mjs`) rather
than a fresh skill run.
`npm run test:personas`, which replays each persona's engine flow with the plan validator: tests 166, pass 166,
fail 0, skipped 0.

### 5. Every requirement has a status and evidence

903 of 912 met, 9 not met and 0 unverified in `docs/REQUIREMENTS.md`, each row with its status and evidence; the rows not met are
listed with their reasons under "Requirements not met" below.

### 6. Nothing is unfinished

- `git grep -n -I -w -E 'TODO|FIXME|XXX|HACK|TBD' -- .` (whole words; `\b` inside `git grep -E` matches nothing on
  macOS, while the control `git grep -l -w -E function -- engine` lists 88 files) prints only lines that state the rule
  itself: this line, and requirement rows R-02-040, R-02-041 and R-12-016 in `docs/REQUIREMENTS.md`. No code, data,
  skill or other document holds such a marker.
- `git grep -n -E '\{ *skip *:' -- test` finds only environment guards (Windows, running as root, no POSIX file
  modes, a settings file not installed or that does not parse, a hook that does not load); none fires on macOS or in
  the Linux container (0 skipped in both runs).

### 7. Nothing leaked

- **The API key** (read from `HEVY_API_KEY`, length 36, never printed and never in any command's arguments: the pattern
  reaches `grep` through a file descriptor, `kp() { printf '%s\n' "$HEVY_API_KEY"; }` with `-f <(kp)`, and the control
  `grep -c -F -f <(kp) <(kp)` prints 1): `git grep -F -l -f <(kp) -- .` over the tracked files as they stand in the
  working tree that the final commit holds 0 files; the untracked files 0; `git grep` over each of the 79 commits up to
  854b82d 0 files; `git log --all --format=%B | grep -c -F -f <(kp)` 0 lines; `grep -r -F -l -f <(kp) .tmp .cache plans`
  0 files.
- **Ignored folders:** `git check-ignore -v` lists `plans/`, `.cache/`, `.secrets/` and `.tmp/` as ignored by
  `.gitignore`, and `git log --all --name-only` lists no file under any of them.
- **The owner's training data:** `node .tmp/datascan/classify.mjs`, a git-ignored scratch script the lead ran (it reads
  the owner's live pulls in `.cache/`, so it is not part of the tree, and it is deleted with the other scratch files
  when the work is handed over), builds patterns from `.cache/live/2026-11-20/` (every `id`, `workout_id`, `routine_id`
  and `folder_id` value of 6 or more characters, and every `title`, `name`, `description`, `notes` and `username` of 12
  or more), runs `git grep -F -l -f` with them over the tracked tree and each commit, checks every commit message, and
  prints counts, file names and per-match metadata, never a pattern. On 2026-12-09, over the working tree that the final
  commit holds and the 79 commits up to 854b82d, it printed: 454 patterns; 79 commits scanned; 0 commit-message lines;
  2,828 matches, 2,827 of them public Hevy exercise titles (built-in in the catalog synced on 2026-12-08, 451 titles),
  which the fixtures share by design; 0 id matches; and one other text match: `{kind: text, key: title, source:
  routines.json, length: 16, file: test/unit/catalog-search.test.mjs, lines: [87, 242], customTitle: true}`. Shown with
  that string masked, it is a toy entry `copenhagen_plank` found by searching "copenhagen": the standard two-word name
  of a well-known exercise, which is also the title of a custom exercise in the owner's account. It carries no personal
  or training data, so nothing was changed. Fixtures and persona records are synthetic (D-010).

### 8. Live status is reported honestly

`PLATFORM-FACTS.md` marks each of 68 facts: 39 confirmed from the docs, 19 confirmed live, 6 changed (each naming the
status of its current fact), 4 pending: H-APP-7 and H-APP-8 wait for the owner's look at the test routine in the
Hevy app (5.1 item 5), H-APP-9 for a test workout that was not consented (5.1 item 9), and H-MCP-2 for the
owner's claude.ai and Hevy accounts (5.2). The live check's API part ran with the owner's consent (below); its app part
waits for the owner.

### 9. Final report

This document.

## Verified live, verified locally, and against fixtures only

- **Live, read-only (Stage 1b, 2026-11-20, GET only):** the account, routines, folders, workouts, the events feed,
  templates and their shapes (H-RD-1 to H-RD-8, H-EX-1, H-EX-5, H-ACC-9). **Live, 2026-12-08:** the catalog sync
  above.
- **Live, with consent (gate-5 live check, API part, 2026-12-07; 20 requests to one folder and one routine titled
  "Gym planner test - delete me"):** folder create (201, wrapped `{routine_folder}`, numeric id, index 0); routine
  create (201, `{routine: object}`, string id; the routine-level note is not echoed and never returned by GET, so the
  local plan file is its only readable copy); every set value round-trips exactly (rep ranges, empty weights, fixed
  reps, superset ids, rest of 0 or null, weights to 7 decimals); PUT is a full replacement (omitted notes and rest
  are cleared; `rep_range: null` gives a 400 and writes nothing; leaving out `folder_id` keeps the folder); exercise
  notes of 400 to 5,000 characters, non-Latin text, emoji and line breaks come back intact, but leading and trailing
  spaces are trimmed; a note with "@" is accepted. The openapi.json hash is unchanged since Stage 1.
- **Locally, Claude Code 2.1.337 (2026-12-08, `PLATFORM-FACTS.md` 5.4), in a throwaway clone with a fake key:** in
  auto mode Claude Code asks before `apply` ("Rule Bash(node engine/cli.mjs apply *) from shared project settings
  overrides auto mode") and keeps the narrow read-only allow rules; `claude -p --permission-mode auto` denies `apply`
  in every spelling tried while `doctor` runs; Claude's Read of `.secrets/hevy.env`, and `cat` of it, are refused by
  the deny rule while the engine still reads the key; skill frontmatter `allowed-tools` or `hooks` causes no prompt;
  `${CLAUDE_PROJECT_DIR}` in a skill body is the folder Claude Code started in, and neither variable is set for Bash.
  Started in a subfolder, Claude Code applies none of the project's settings; README step 5 already says to start in
  the project folder, and the engine's own token and `--confirm` guard still refused the write.
- **Linux in a container (2026-12-08):** item 1.
- **Fixtures and the local fake only:** every write flow end to end (builds, recalculations, rollbacks,
  interrupted saves), Hevy's automatic updates and in-app edits, the persona runs, and how Hevy's apps display
  anything.

## Requirements not met

903 of the 912 requirements are met, 9 are not, and none is left unverified. Each row of `docs/REQUIREMENTS.md` has its status and evidence
(`grep -c '| met |' docs/REQUIREMENTS.md`). The 9 rows not met, with their reasons:

**Waiting for the owner's look at the test routine in the Hevy app** (the live check's app part, `PLATFORM-FACTS.md`
5.1 items 2, 5 and 7; "For the owner" item 1). The API side of each is confirmed live; how Hevy's apps show it is not:

- **R-01-009**: `build-plan` saves the plan to the user's Hevy account, so the plan lives in their Hevy app. The
  writes are confirmed live (a folder and a routine created, 2026-12-07); seeing them in the app is item 2.
- **R-01-021**: when `build-plan` finishes, the user has a plan they can start in Hevy at their next session.
  Every set value read back exactly as written; whether a started workout shows the rep ranges and empty weights
  usably is item 5.
- **R-07-108**: one pound-to-kg factor is chosen and documented (D-099, 2.20462), and the live check compares how the
  candidate factors display. Both values came back exactly; how they display in pounds is item 5.
- **R-08-003**: how much of a note a phone shows before truncation. Notes of up to 5,000 characters came back
  intact; what a phone shows is items 5 and 7.
- **R-11-100**: how `rep_range` round-trips, as sent, as read and as shown in the app. Sent and read are recorded;
  shown in the app is item 5.
- **R-11-101**: how empty weights behave. An empty weight comes back empty; how the app shows it is item 5.

**Waiting for the pull request (D-140), opened after the final independent review, and the owner's merge.** README
step 3 clones the project from GitHub, where `main` holds only the initial commit until the merge; the step-by-step
check of item 1 cloned the local repository instead:

- **R-01-038**: setup steps for non-developers, each with its expected result. Every step has one, but step 3 cannot
  be followed from GitHub yet.
- **R-12-003**: the fresh-clone proof follows the README alone, from a temporary directory. Every README step ran in
  fresh clones (item 1), but the clones came from the local repository, not from GitHub.
- **R-12-004**: the fresh-clone proof runs the README's setup steps with Node.js 22 or newer as the only
  prerequisite. Every step ran (item 1), and Node.js 22 itself in the Linux container, but step 3 as written needs
  the merge.

## Deviations from the brief, and why

- **Notes are not private (H-APP-10, D-012).** §4 says routine notes are private; Hevy shows them on shared links and
  public profiles. Nothing personal goes into any Hevy title or note; injuries and health answers stay in the local
  plan.
- **The pain rule lives in exercise notes (D-016, D-034, D-104).** The routine-level note is not readable through the
  API (confirmed live), so the STOP line sits on one exercise note per routine, as a fifth label after §8's four.
- **HOW and SWAP lines are re-rendered when their safety inputs change (D-105)**, beyond §8's "may refresh the DO and
  PROGRESS lines": a new caution or a named swap that is no longer available rewrites them, never text the user added.
- **Floor exercises without a gentler swap (D-037, accepted by the owner in D-096; D-132).** Seven entries that are
  already the gentlest option for their muscle have no joint-friendlier swap.
- **The SWAP line's first option may be harsher (D-088, which amends D-038 and D-133).** §8's "<option 1> /
  <joint-friendly option 2>": option 1 is for a busy or missing station; pain only ever goes to the gentler option 2,
  or "skip it today".
- **Related-lift starting weights may use labelled, conservative ratios (D-087)**, as §7 asks, with a wider safety
  margin, low confidence and week-one calibration, where no verified ratio exists.
- **The time cap and stated preferences outrank volume floors (D-090, D-100, D-101, D-116; §1's priority order).** A
  shortfall is always disclosed as a decision the user takes, never silent.
- **A focus muscle under a lean goal goes to three quarters of its band, not its top (D-100; R-06-004).** The rules
  file's lean evidence (hold volume at a recoverable level) is read as qualifying §6's "focus muscles sit at the top of
  the band". The owner kept it on 2026-12-08 (D-138).
- **Beginners can go above "about 6 to 10" sets where the structure puts the volume (D-138, the owner's answer;
  R-06-009).** Every full-body session holds a hip hinge, which trains the glutes directly, and a strength goal locks
  squats and deadlifts, so a beginner's four full-body sessions give the glutes 12 sets (17 with a strength goal at
  75 minutes). The plan shows each as a `VOLUME_ABOVE_CEILING` decision with its reason, which the user accepts.
- **A muscle counts as trained in a session at one fractional set, indirect sets included (D-018).** §6 says the
  remaining full-body slots "rotate through shoulders, arms, calves and trunk"; the plan adds a rotation slot only where
  nothing already trains the muscle, so rows and presses can cover the arms. The alternative, at least one direct slot
  per rotation group in every full-body plan (persona 1 would then need 7 exercises and about 55-minute sessions), was
  offered to the owner, who kept the current reading on 2026-12-08 (D-138).
- **A muscle focus gives way to the rest of the plan where time is short (D-101, D-137, D-139; the owner's answers of
  2026-12-09).** It never takes a weekly minimum that the plan without the focus reaches: in 44 of 6,864 swept focus
  plans one session keeps the order of the plan without the focus, so in 32 sessions the focus exercise does not open
  the session (§6's "freshest slot"), and `FOCUS_LIMITED` `order` names each. It may push a muscle that is short without the focus too still lower (a calves focus with two full-body days at
  60 minutes takes chest from 8 to 6 sets); the plan then prices the plan without the focus and its `restores` names
  the cost.
- **Safety questions have no recommended default (D-051).** §7 asks for a recommended default on every question; the
  pain, health-screen, severity, age, custom-exercise, interrupted-save and plan-replacement questions have none,
  because AskUserQuestion submits the highlighted option when it times out, which could answer a safety question for
  an absent user (§1: safety first).
- **A pain reduction ends only when the check-in reports the region better or gone (D-106)**, not automatically on
  the next run as §9's "temporary state that the next run reverses" would have it; an easy week is still reversed
  automatically.
- **A hold or a carry at a reported problem area keeps its load or time (D-136)**, against §6's "lower the loads"
  around an injury: its reserve is stated on its DO line ("Keep every set short of your limit."), because a carry or
  hold has no rep target from which a sourced load reduction could be computed.
- **Supersets keep big lifts first (D-092, D-098)**; an out-of-order pair is a disclosed last resort for time.
- **One ramp set per region at caps of 30 minutes or less (D-074).**
- **A flagged health screen keeps the whole plan moderate (D-052, D-069)**: no heavy low-rep sets, effort kept 2 or
  more reps from failure, breathing cues; clearance is recommended, nothing is diagnosed.
- **After a pain hold, weights return by half the remaining gap per pain-free session (D-096, the owner's choice).**
- **The project settings file was installed at the end (D-050)**, because its hook would have stalled the build's
  agents.
- **The fresh-clone check cloned the local repository**, not GitHub (item 1).
- Platform facts that changed against §4 (portal, read-side exercise types, notes visibility, permissions) are in
  `PLATFORM-FACTS.md` section 2.
- The 33 entries D-104 to D-136 record DESIGN 16.4's readings one to one. Seven of them depart from the brief's
  wording and are covered above: D-104, D-105, D-106, D-116, D-132, D-133 and D-136. The other 26 read what the brief
  leaves open, without departing from it: D-107 to D-115, D-117 to D-131, D-134 and D-135.

## Known limitations

- **The live check's app part is not done.** How Hevy's apps show what the API wrote (rep ranges, empty weights, long
  notes, the routine-level note, shared links) waits for the owner's look at the test routine; whether a rep range
  written through the API stops Hevy's automatic updates (H-APP-9) needs a logged test workout, which was not
  consented, so reconciliation never relies on it.
- **Not run on Windows.** The command forms are designed for PowerShell 5.1 (D-001); CC-WIN-1's checks need a Windows
  machine. Linux was run in an arm64 container only, not on x86-64 and not with the skills in a Claude Code session.
- **Skill runs were against a local fake**, not the real API; the real API was used only for reads and the consented
  live check.
- **Generator trade-offs**: a performance (bench) focus can push another muscle below its floor in some
  profiles (D-101: each shortfall is a decision, and the plan without the focus is priced); a muscle focus can stay
  below the top of its band where the time cap, a session's direct-set cap or the exercise count binds (D-100); in
  44 of the 6,864 swept muscle-focus plans, one session keeps the order of the plan without the focus, so that the
  focus exercise's first slot does not cost another muscle's minimum or the focus's own sets (D-137); a muscle focus
  may deepen a shortfall the plan without the focus has too, priced and disclosed (D-139); and beginners' glutes and
  quads can pass 10 sets where the structure puts them (D-138).
- **Two database entries have no Hevy template** (Copenhagen side plank, reverse Nordic): they are offered only with
  the user's consent to create a custom exercise.
- **Start Claude Code in the project folder.** Started in a subfolder, Claude Code applies none of the project's
  permission rules; the engine's preview token and `--confirm` still guard every write.

## Three most valuable next improvements

1. **Finish the live check's app part**, including one consented test workout, to settle whether API-written rep
   ranges are exempt from Hevy's automatic updates (H-APP-9); if they are, reconciliation can treat ranged exercises
   as a stable signal and ask fewer questions.
2. **Run the suite and the skills on Windows** (a Windows machine or CI runner), to replace the unverified portability
   with evidence, and add a CI job that runs the suite on Linux and Windows for every change.
3. **Give home gyms more progression levers**: harder dumbbell variations in the database and a sourced tempo rule,
   so a lift at the dumbbell ceiling has a next step (D-082 holds it there today).

## For the owner

1. **In the Hevy app**, open the routine "Gym planner test - delete me" (folder of the same name) and check, per
   `PLATFORM-FACTS.md` section 5.1 items 2, 5, 7, 8 and 10: that the folder and routine appear in the app's list; the
   exercise notes and whether the routine-level note shows anywhere; how many lines of a long note a phone shows;
   whether the editor shows "REP RANGE 8 to 12"; how an empty weight shows; how the two superset pairs are grouped; how
   the two 135 lb weights display; how a note edited in the app, and the routine saved once from hevy.com and once from
   the phone, come back through the API (item 8, which needs a read of the routine afterwards); and what a shared link
   to the routine and the folder shows when logged out. Then **delete the test routine and the test folder in the app**
   (the API cannot delete them).
2. **Replace the API key**: the key was pasted into the chat during the build, so revoke it and generate a new one at
   https://developers.hevy.com/api-key (Hevy Pro is needed to generate one), then put the new key in
   `.secrets/hevy.env` in place of the old value (and in `HEVY_API_KEY` if you set it).
3. **Hevy's Developer Terms**: before sharing the project with others, decide whether to ask Hevy first
   (`PLATFORM-FACTS.md` section 2, Owner decisions; recommended): the rewritten terms require Hevy's review before an
   OAuth integration is offered to other users, and say an approved AI feature uses Hevy data only for responses the
   user requests. Your own use with your own key is unaffected.
4. **Optional account checks** (`PLATFORM-FACTS.md` 5.2): the developer portal's login flow and whether Hevy's own
   Claude connector is listed; the planner does not depend on either.
5. **Merge the pull request**: by your instruction of 2026-12-09 (D-140), the work goes to GitHub as a branch with a
   pull request into `main`, opened once the final independent review has passed. Merging it makes README step 3's
   clone from GitHub work.
