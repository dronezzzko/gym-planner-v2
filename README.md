# Hevy gym planner

Builds a personal gym plan into your [Hevy](https://www.hevyapp.com) app and keeps it current as you train. You talk
to Claude in [Claude Code](https://code.claude.com/docs/en/overview) on your own computer; two Claude Code skills do the
rest:

- **`build-plan`** interviews you about your goals, schedule, session length, equipment and injuries, reads your Hevy
  workout history to pre-fill answers and set starting weights, shows you the plan, and saves it to Hevy (one routine
  folder, one routine per session, with coaching notes on every exercise) and to files on your computer.
- **`recalculate-plan`** reads the workouts you logged since the last run and updates the weights, rep targets and notes
  of that plan in Hevy and locally, after showing you every change.

Behind the skills sit an exercise database of 194 exercises mapped to Hevy's exercise library (database version
1.1.1), a coaching rules file with a cited source or a stated reason for every value, and one engine that does all the
maths, checks and Hevy requests. Nothing is saved to Hevy until you confirm the exact preview.

## Contents

1. [What you need](#what-you-need)
2. [Setup](#setup)
3. [Your Hevy API key](#your-hevy-api-key)
4. [Using the skills](#using-the-skills)
5. [Local-only mode (no API key)](#local-only-mode-no-api-key)
6. [Hevy's official MCP server](#hevys-official-mcp-server)
7. [Try it without a Hevy account](#try-it-without-a-hevy-account)
8. [Privacy](#privacy)
9. [Safety](#safety)
10. [How writes to Hevy are guarded](#how-writes-to-hevy-are-guarded)
11. [Tuning the coaching rules](#tuning-the-coaching-rules)
12. [Validating the database and running the tests](#validating-the-database-and-running-the-tests)
13. [Limitations](#limitations)
14. [Project layout](#project-layout)

## What you need

- **A computer** with macOS, Linux or Windows. So far the project has been run on macOS and, for its tests, on Linux in
  a container; Windows is supported by design but not yet verified ([Limitations](#limitations)).
- **Node.js 22 or newer**, installed so that the `node` command works in your terminal (on Windows, in PowerShell and,
  if you use it, in Git Bash). It is the only runtime: there are no packages to install.
- **Claude Code**, signed in with a Claude Pro, Max, Ultra, Team, Enterprise or Console account (the free claude.ai plan
  does not include Claude Code).
- **Git**, to download the project (or download it as a ZIP file instead). On Windows, Git for Windows is optional:
  the skills and the engine work in PowerShell. Only the full test suite needs git, and a copy downloaded with git
  ([running the tests](#validating-the-database-and-running-the-tests)).
- **To save plans to Hevy:** a Hevy Pro subscription and a personal Hevy API key (next section). Without one, the
  planner still builds your plan and saves it as files you can type into Hevy yourself
  ([local-only mode](#local-only-mode-no-api-key)).

## Setup

Each step says what you should see. Type the commands in a terminal: on macOS the **Terminal** app, on Windows
**PowerShell** (from the Start menu), on Linux your usual terminal.

### 1. Install Node.js

- **macOS and Windows:** download the LTS installer from https://nodejs.org/en/download and run it with the default
  options (on Windows this also puts `node` on your PATH). macOS users with Homebrew can run `brew install node` instead.
- **Linux:** follow the Linux instructions on https://nodejs.org/en/download. Your distribution's own package may be
  older than version 22.

Close the terminal, open a new one, and run:

```text
node --version
```

You should see `v22` or a higher number, such as `v24.11.0`. If the terminal says `node` is not found or not recognized,
the installer did not finish or the terminal was opened before it finished: reopen it, or reinstall.

### 2. Install or update Claude Code

Follow the official guide at https://code.claude.com/docs/en/setup. On 2026-11-26 its install commands were:

```text
curl -fsSL https://claude.ai/install.sh | bash
```

on macOS and Linux, and in Windows PowerShell:

```text
irm https://claude.ai/install.ps1 | iex
```

If Claude Code is already installed, update it first: `claude update` (Homebrew: `brew upgrade claude-code`; WinGet:
`winget upgrade Anthropic.ClaudeCode`). Then `claude --version` should print a version number. The skills were tested
with Claude Code 2.1.337 (the test personas' final runs through the real skills on 2026-12-07 and 2026-12-08; earlier
runs used 2.1.335 and 2.1.336), so use 2.1.337 or later. Their platform facts were checked against 2.1.329, and the
project's permission rules against 2.1.337.

### 3. Download the project

Put it in a folder whose full path has no spaces: paths with spaces have not been checked on Windows. Your home
folder usually works on macOS and Linux. On Windows your home folder (and `Documents` in it) contains your account
name, so if that name has a space, use a folder such as `C:\gym-planner` instead.

- **With git:** on the project's GitHub page, press **Code**, copy the HTTPS address, then in your terminal type
  `git clone`, a space, paste the address and press Enter. Git creates a folder named after the repository.
- **Without git:** on the same page choose **Code > Download ZIP** and unzip it.

Then move into the folder with `cd` followed by the folder's name, for example `cd gym-planner-v2`.

### 4. Check that the project runs

From inside the project folder, run:

```text
node engine/cli.mjs doctor
```

You should see one line of text that begins with `{"ok":true` (the spacing may differ). It also reports whether an API
key is set up yet, and whether each data file loaded: check that `taxonomy`, `database` and `rules` each show
`"ok":true`, so that `"ok":false` appears nowhere in the line. If it does, read the `message` next to it: at the
start, for example, `NODE_TOO_OLD` means Node.js is older than version 22; next to a data file, it names the broken
file (download the project again if you did not change that file). If you have npm, `npm run doctor` does the same.

### 5. Start Claude Code in the project folder

Always start Claude Code from the project folder itself, not from a folder above or below it:

```text
claude
```

The first time, Claude Code asks whether you trust this folder and lists the permission rules the project brings.
Accept it. Those rules let the planner's read-only steps run without asking you each time, and they make Claude Code
always ask you before the one command that can write to Hevy. Claude Code reads them only when it starts in this
folder, and applies the rules that skip prompts only after you trust the folder; without them you get a permission
prompt for every step, which is safe but slow.

### 6. Connect Hevy, or skip it

Set up your API key (next section), or skip it and use [local-only mode](#local-only-mode-no-api-key). You can also
just type `/build-plan`: the skill walks you through the key when it needs one.

## Your Hevy API key

### What the key is and what it can do

- It is a personal developer key from Hevy, and it needs **Hevy Pro**.
- It gives **read and write access to your Hevy data**: anyone who has it can read and change your Hevy data, so treat
  it like a password.
- The planner sends it **only to `api.hevyapp.com`**, in the `api-key` header. It never puts it on a command line, in a
  plan file, a note, a log or an error message; wherever it has to refer to the key it shows a masked form such as
  `****1a2b`.
- Never send the key to Hevy Support or post it anywhere.
- You can replace it at any time, which stops the old one working ([Replace a key](#replace-a-key)).

### Create a key

1. Open https://developers.hevy.com/api-key
2. Choose **Log in with Hevy**.
3. Choose **Generate API key**. Hevy shows this button only to Pro accounts that do not have a key yet; if the page
   already shows a key with **Revoke key**, you can use that one.

### Store it so it never passes through the chat (recommended)

1. In the project folder, run `node engine/cli.mjs key-file`. It creates the file `.secrets/hevy.env` (the `.secrets`
   folder is git-ignored, and on macOS and Linux readable only by your user account; the command never overwrites an
   existing file).
2. Open that file in a text editor:
   - macOS: `open -e .secrets/hevy.env` (Finder hides folders whose name starts with a dot; Cmd+Shift+. shows them)
   - Windows: `notepad .secrets\hevy.env`
   - Linux: any text editor, for example `nano .secrets/hevy.env`
3. Paste your key directly after `HEVY_API_KEY=` on the same line, then save and close the file.
4. Check it: `node engine/cli.mjs connect` should print a line that begins with `{"ok":true` and shows your masked key.

You can also ask Claude, in a session, to set up your key: it runs the same `key-file` step and tells you what to do
next, without ever seeing the key.

### Or use an environment variable

The planner reads `HEVY_API_KEY` first and the key file second, so a set variable wins. Set it in a way that keeps the
key out of your command history: on macOS, add the line `export HEVY_API_KEY=` followed by your key to `~/.zshrc` with
a text editor (on most Linux systems, `~/.bashrc`); on Windows, open Settings, search for "environment variables",
choose **Edit environment variables for your account** and add `HEVY_API_KEY`. Then close and reopen the terminal and
check it: `node engine/cli.mjs doctor` should print a line that begins with `{"ok":true` and shows
`"key":{"source":"env"` with your masked key, and `node engine/cli.mjs connect` should print a line that begins with
`{"ok":true`. Then start Claude Code again.

### Or paste it into the chat

If you prefer, paste the key when the skill offers it. Claude writes it to a temporary file that the engine moves into
`.secrets/hevy.env` and wipes at once, so no copy stays in the project outside `.secrets/`. It has still passed
through the conversation: it was sent to Claude, and Claude Code keeps session transcripts on your computer (under
`~/.claude/projects/`, 30 days by default). So replace the key once you are done (next part).

### Replace a key

Hevy has no button that swaps a key in one step. On https://developers.hevy.com/api-key choose **Revoke key**, then
**Generate API key**.

- Revoking stops every tool that uses the old key at once.
- Generating a new key needs active Hevy Pro. If your Pro has lapsed, do not revoke unless you accept losing API access.
- Then put the new key in place yourself, so that it never passes through the chat: replace the old value after
  `HEVY_API_KEY=` in `.secrets/hevy.env` (open it as in step 2 above), or update `HEVY_API_KEY` wherever you set it.
  If you paste the new key into a session instead, it is exposed in the same way as the old one, and you would need to
  replace it again.

## Using the skills

Start Claude Code in the project folder (setup step 5). Each skill works as a slash command and from plain requests.

Both skills ask multiple-choice questions, most of them with a recommended answer. A question that times out can be
submitted with its first option, so some questions have no recommended answer and list the most cautious option
first (DECISIONS D-051): the ones only you can answer, and the ones where a wrong pick could save something, give
consent or drop a protection. They are the health, pain, injury, severity and age questions, consent to custom
exercises, plan-name clashes, an interrupted save, "Replace the stored key?", the "anything to report?" check-in when
there are no new workouts, and the save and apply confirmations. An answer submitted on a timeout never saves
anything, and pain and health questions are asked again rather than assumed.

### Build a plan: `/build-plan`

Type `/build-plan`, or ask in your own words, for example "Build me a gym plan for Hevy" or "Make me a 3-day full-body
program for my home gym". The skill then:

1. Checks the setup and connects to Hevy (or offers local-only mode).
2. Reads your Hevy profile, workout history and body weight, and uses them to pre-fill answers it then asks you to
   confirm (units, days per week, session length, equipment, favourite exercises, apparent experience).
3. Interviews you in short batches: experience, goals, days and how reliable they are, session length, exercises per
   session, plan type, focus, injuries and a short health screen, equipment, and exercises you love, dislike, must
   include or must exclude. Most questions have a recommended answer (the exceptions are listed above), and "not
   sure" is always fine.
4. Summarises your profile and a neutral plan name back to you, and waits for your "looks right".
5. Builds and validates the plan, then explains it: the weekly structure, why these exercises, weekly sets per muscle,
   minutes per session, what was traded off, and every starting weight with its basis and confidence.
6. Shows a preview of exactly what it will create in Hevy. Nothing is saved yet.
7. Asks you: **Change something**, **Save to Hevy** or **Save locally only**, none of them marked recommended. Claude
   Code also asks your permission for the save command itself.
8. Creates the routine folder and one routine per session, reads them back to check them, and saves
   `plans/<plan-id>/plan.json` and a readable `plans/<plan-id>/plan.md`.
9. Hands over: where the plan is in Hevy, how to run a session, how progression works, the pain rule and red flags, and
   when to run `recalculate-plan`.

### Update a plan: `/recalculate-plan`

Run it any time; every week or two is ideal. Type `/recalculate-plan`, or `/recalculate-plan` followed by a plan id
(the folder name under `plans/`, for example `/recalculate-plan full-body-3x`), or ask "Update my Hevy plan from my
latest workouts". The skill:

1. Picks the plan (asks which one if you have several).
2. Syncs the workouts logged since the last run. If there is nothing new, it says so and changes nothing unless you
   report something.
3. Reconciles changes you made in the Hevy app: your own edits are kept, Hevy's automatic weight and rep updates are
   recognised, and anything ambiguous is asked about.
4. Asks a short check-in: new pain, injury or health changes (always asked, never assumed), then recovery and sleep,
   how hard sessions felt, swaps and schedule changes (these you can skip).
5. Shows the changes per exercise (old to new, with the reason) and asks **Change something**, **Apply changes** or
   **Not now**, none of them marked recommended.
6. Updates the routines in place in Hevy, reads them back, and saves a new local version with a changelog.

Every earlier version is kept: ask "undo the last change to my plan" to roll back. Hevy cannot delete a routine through
the API, so a routine the plan no longer needs is renamed as retired, and the skill tells you to delete it in the app.

### Training with the plan in Hevy

- Start each workout from the plan's routine, so the planner can match what you did to what was planned.
- Read the coaching notes on your phone: Hevy's watch apps do not show notes yet.
- Missed a day? Just do the next session.
- After a workout Hevy may copy what you logged into the routine ("Routine Settings > Update Routine Values" on the save
  screen). That is fine: the planner tells these automatic updates apart from your own edits.
- Edit plan routines in the phone app, not in hevy.com's routine editor, which may drop their notes and rep ranges.
- Turn on RPE tracking (Profile > Settings > Workouts > RPE Tracking) if the hand-over suggests it: logged effort makes
  recalculation more accurate.

### Where your plans are saved

Each plan lives in `plans/<plan-id>/`: `plan.json` (the full plan, its Hevy ids, progression state and the database and
rules versions), `plan.md` (the readable version), `history/` (every earlier version) and `runs/` (each preview, so
every change can be audited). The `plans/` folder is git-ignored.

## Local-only mode (no API key)

No key, no Hevy Pro, Hevy unreachable, or you would rather not connect? Choose local-only mode when the skill offers it
(or ask for it, for example "build my plan without connecting to Hevy").

- The interview, the plan, the validation and the explanation are the same. Without a connection there is no history
  to pre-fill; if your key works but you still want local files (for example on a free account), your history still
  pre-fills the interview and sets the starting weights.
- Without a connection, starting weights are left empty with a "find your working weight in the first session"
  instruction in each note, unless you tell the skill a few lifts you know (weight in kilograms or pounds, reps and
  roughly when).
- Saving writes `plans/<plan-id>/plan.json`, `plan.md` and `hevy-entry.md`. The last one lists, per routine, the exact
  Hevy exercise titles, sets, weights, rep ranges, rest timers, supersets and the note text to paste, so you can type
  the plan into the Hevy app by hand.
- Later, with a working key, the skill can create the folder and routines in Hevy for the same plan, and
  `recalculate-plan` works as usual from then on. If you already typed the routines in by hand, that would make a second
  copy, so the skill asks first.
- Until then, `recalculate-plan` on a local-only plan takes check-in changes only (pain, an easy week, swaps, schedule
  or equipment changes), because it cannot read your workouts. You take each step the notes' PROGRESS lines give
  yourself, a big weight step included: its line says the reps to restart at and when to step back.

## Hevy's official MCP server

People without an API key or Hevy Pro have another option: Hevy runs an official MCP server
(https://mcp.hevy.com/docs, introduced at https://www.hevyapp.com/hevy-mcp/) that connects Claude to your Hevy account
through sign-in with Hevy (OAuth), with no API key; Hevy says it works without Pro (free accounts are limited to 4
routines and 7 custom exercises). Connect it in claude.ai's connector settings by searching for Hevy, following Hevy's
guide at https://www.hevyapp.com/features/hevy-claude; Hevy's iOS app also offers the connection under Settings >
Integrations. Claude Code signed in with the same paid claude.ai plan should then list it under `/mcp`; that has not
been verified for this project. This project does not use it: its skills talk to Hevy's REST API with your personal
key.

## Try it without a Hevy account

Two dry runs replay what each skill does, against a local stand-in for Hevy's API with made-up data in a temporary
folder. They check the exact requests the engine would send to Hevy, and nothing leaves your computer:

| npm | Plain command | What it runs |
| --- | --- | --- |
| `npm run demo:build` | `node --test test/e2e/build-dry-run.test.mjs` | the `build-plan` steps: doctor, connect, catalog and history sync, summary, profile, generate, preview, apply without and with confirmation, hand-over |
| `npm run demo:recalc` | `node --test test/e2e/recalc-dry-run.test.mjs` | the `recalculate-plan` steps: sync, preview, apply |

Each ends with a summary of the tests run; you should see `fail 0`. `npm run test:e2e` (or
`node --test "test/e2e/**/*.test.mjs"`) runs these two and the other end-to-end runs, among them local-only mode with
no key, which checks that no request is sent to Hevy and that `plan.json`, `plan.md` and `hevy-entry.md` are written.

To try local-only mode with the real skill and no key:

1. Make sure no key is set up: `node engine/cli.mjs doctor` shows `"source":"none"` in its `key` part.
2. Start Claude Code in the project folder (setup step 5) and type `/build-plan`, then say you want to build the plan
   without connecting to Hevy (or choose local-only mode when the skill offers it).
3. Answer the interview, check the summary and the plan, and choose **Save locally only**.
4. You should find `plans/<plan-id>/plan.json`, `plan.md` and `hevy-entry.md`, and nothing was sent to Hevy.

## Privacy

- **Your data is stored only on your computer, in git-ignored folders:** `plans/` (your profile, injuries, health
  answers and plans), `.cache/` (your Hevy workout history, body weights and exercise catalog), `.secrets/` (your key)
  and `.tmp/`. Nothing there expires on its own, apart from old preview records: to remove your data, delete those
  folders. To disconnect from Hevy, delete `.secrets/hevy.env` (or unset `HEVY_API_KEY`), and revoke the key if you
  like ([Replace a key](#replace-a-key)). What Claude sees of your data is described next.
- **No telemetry.** The project's only network traffic is the engine's requests to `api.hevyapp.com` (none at all in
  local-only mode). Claude Code's own data handling is described at https://code.claude.com/docs/en/data-usage.
- **What Claude processes.** Your conversation with Claude (including the answers you type about goals, injuries and
  health) and the engine's compact summaries of your Hevy data (aggregates, shortlists and plan summaries) are
  processed by Claude, Anthropic's AI model, as part of your Claude Code session. Your raw workout history, raw routines,
  the exercise database and your key are never put into the conversation. When a recalculation updates your profile
  (a new injury, schedule or equipment), Claude reads only the stored profile, through
  `node engine/cli.mjs plan-show --plan <plan-id> --profile`, never the plan file with your logged sets.
- **Nothing personal goes into Hevy.** Routine titles, folder titles and notes are written only from the exercise
  database and fixed phrases; injuries, pain areas and health answers never appear in them.
- **Hevy's Developer Terms.** Hevy's terms (https://developers.hevy.com/terms) apply to everyone who uses its API. As
  read on 2026-12-05, they require Hevy's review and approval before an OAuth integration is made available to other
  Hevy users; this project has none, since each person uses their own key on their own data. They also say that if
  Hevy approves an AI feature, it may use Hevy data "only to generate a response or recommendation the user requests"
  and must tell users which AI providers receive the data and how long each keeps it. Whether running these skills
  with your own key counts as such an AI feature is not stated, and no approval from Hevy is recorded for this
  project: decide for yourself, or ask Hevy (the terms page names a developer contact). The AI provider that receives
  summaries of your Hevy data here is Anthropic (Claude), while you run the skills; how long Anthropic keeps Claude
  Code data depends on your account type and settings (https://code.claude.com/docs/en/data-usage), and the planner
  keeps your data on your computer as described above. The terms also forbid using Hevy data to train or fine-tune AI
  models, or letting providers do so, and sharing API credentials.

### Sharing shows your notes

Hevy notes and titles are not private. If you share a routine or the plan's folder, anyone who opens the link sees its
notes, without needing an account, and a public profile lets other Hevy users browse your routines (turn on Private
Profile in Hevy's settings to limit that to followers you approve). The planner keeps personal details out of
everything it writes, and suggests a neutral plan name because the name becomes the folder title; anything you add to
a note yourself is shared too.

## Safety

- The skills give **general fitness guidance, not medical advice**.
- A short **health screen** asks about a heart condition, chest pain or dizziness, a professional's advice to limit
  exercise, pregnancy and recent surgery. Any "yes", a severe injury or a restriction the planner cannot express means:
  get clearance from a qualified professional, and the plan is kept conservative (no high-skill or high-fatigue lifts,
  moderate weights for 8 reps or more with no heavy low-rep sets, at least 2 reps in reserve, no sets to failure, lower
  volume, one set fewer on the main strength lifts). It stays
  conservative while that answer stands: telling the planner you have been cleared records the clearance but does not
  change the plan. When the answer itself changes (a limit lifted, a surgery recovered from), report it in
  `recalculate-plan`'s check-in, which offers to rework the plan for it (nothing changes without your confirmation).
- **The pain rule**, printed in every routine: pain-free or mild, non-worsening discomfort is fine; sharp, increasing or
  lingering pain means stop that exercise and take its gentler swap. If its note names no gentler swap, or that swap
  hurts too, skip that exercise for today, carry on with the rest of the session under the same rule, and report the
  pain the next time you run `recalculate-plan`.
- **The SWAP line** in each exercise note names up to two exercises you can do instead. The first is for a busy or
  missing machine and can be harder on a joint; for pain, take only the gentler one, as the line shows:
  - "SWAP: A / B": neither is harder on a joint than the exercise, so either is fine, also for pain.
  - "SWAP: A / gentler: B": A when a station is busy; for pain, only B.
  - "SWAP: A / none gentler; if pain says stop, skip it today.": A when a station is busy; for pain, skip it today.
  - "SWAP: B": one swap, the gentle one.
  - "SWAP: none as gentle here; if pain says stop, skip it today.": no swap fits; for pain, skip it today.

  Each routine's STOP line says the same in short: "STOP: sharp, rising or lingering pain -> stop; take the gentler
  swap or skip it today."
- **Red flags: stop and get help.**
  - Urgent for anyone, pregnant or not: stop now and get medical help (if it is happening now, call your local
    emergency number; otherwise see a doctor promptly, before you train again): chest pain or pressure, fainting,
    feeling faint or dizziness, breathlessness out of proportion to the effort, palpitations; back pain with numbness
    around the groin, new bladder or bowel problems, or weakness or numbness in both legs.
  - See a doctor or physio before training that area again: sudden sharp joint pain with swelling, locking or giving
    way; numbness, tingling or weakness spreading into a limb; pain that wakes you at night or keeps getting worse.
  - In pregnancy, stop and call your midwife or maternity care provider: bleeding from the vagina, fluid leaking from
    the vagina, regular painful contractions, calf pain or swelling, headache, muscle weakness, or shortness of breath
    before starting. Chest pain and feeling faint or dizzy are urgent in pregnancy too (the first group).
- **Extra care** for anyone under 18, pregnant, 65 or over and new to training, or recovering from surgery: clearance
  advice and more conservative plans, with the same moderate weights and reps in reserve.
- Injuries are worked around, never diagnosed, and no rehab is prescribed.

The safety text the skills follow, with its sources, is in [`docs/skills/safety.md`](docs/skills/safety.md).

## How writes to Hevy are guarded

Nothing created in Hevy can be deleted through its API, so every write is guarded:

- **Dry run by default.** Previews never write to Hevy, and the save command without its confirm flag only lists what
  it would send.
- **Your explicit confirmation.** The skills save only after your own answer to the exact preview in front of you:
  "Save to Hevy", "Save locally only" or "Apply changes", or "Finish save" or "Finish update" for a save that was
  interrupted. Every new preview needs a new answer, and an answer the question tool fills in by itself when it times
  out never counts. A preview's token ties the save to that preview and expires after 24 hours.
- **Claude Code's permission prompt.** The project's settings make Claude Code ask you before the save command and
  before replacing a stored key, in Bash and PowerShell alike, and a check that runs before every shell command
  makes Claude Code ask before any other JavaScript it runs, apart from the planner's read-only steps and the test
  commands below.
- **The engine checks again** that the plan still passes its validator before it sends anything.

What these layers cannot see:

- **Changes to the project's own files.** In auto mode, Claude Code's default starting mode, and in accept-edits mode,
  Claude Code approves edits to files in the project folder without asking you
  (https://code.claude.com/docs/en/permission-modes). So an agent could change the engine, the check or the tests
  without a prompt, and a changed read-only step would then run under its allow rule. If you cloned the project with
  git, `git status` and `git diff` show what changed. To approve every edit yourself, press Shift+Tab until the status
  bar shows "manual mode on".
- **A script run through another program** that the check cannot look into, such as a shell script that calls `node`.
- **An agent that ignores the skill instructions**, which then only the permission prompts stop.

Keep permission prompts on (do not use bypass mode in this project), and read any prompt that mentions `apply`.

## Tuning the coaching rules

Every coaching default lives in one file, [`data/rules.json`](data/rules.json), so it can be tuned without touching
code. Its header gives `schemaVersion`, `rulesVersion`, `registryVersion` (the evidence registry version its sources
come from) and `generated`; `parameters` holds one record per setting, keyed by name, such as `rest.ranges` or
`volume.bands`. Every record has exactly these fields:

| Field | Meaning |
| --- | --- |
| `value` | the setting itself; keep the shape of the default (the loader checks each key's shape) |
| `unit` | what the value is measured in, such as `s` or `fractional sets per muscle per week` |
| `kind` | `evidence`, `heuristic`, `engineering`, `platform` or `brief` (below) |
| `rationale` | why this value, at most 300 characters |
| `sources` | evidence registry ids, such as `SRC-singer-2024#1` |
| `confidence` | `high`, `moderate`, `low`, or `null` for engineering values |
| `brief` | the brief clause it comes from, such as `§6 Rest`, or `null` |
| `facts` | platform fact ids from `docs/PLATFORM-FACTS.md`, such as `H-APP-8` |
| `dissent` | `null`, or a dissenting view kept as a note: `{"text": ..., "sources": [...]}` |

The kinds: **evidence** values cite at least one verified claim of the registry and set a confidence; **heuristic**
values answer an evidence question that has no verified source yet, so their confidence is `low` and the rationale says
so; **engineering** values are build choices with a rationale (sources may be empty, confidence `null`); **platform**
values come from Hevy facts and list them in `facts`; **brief** values are fixed by the brief's wording and name the
clause. Sources are ids from [`data/evidence/registry.json`](data/evidence/registry.json): a source id
(`SRC-wolf-2023`) or a claim id (`SRC-wolf-2023#1`), and only claims marked `verified` there may back a value
([`data/evidence/README.md`](data/evidence/README.md) explains the registry).

To change a value:

1. Edit its `value` in `data/rules.json`, keeping the same shape. For example, to give isolation exercises 75 to 120
   seconds of rest, change `"isolation": [60, 120]` in `rest.ranges` to `"isolation": [75, 120]`.
2. If the reason changes, update `rationale`, `sources`, `confidence` and `kind` to match. Raising `rulesVersion` is
   optional, but it lets each plan file show which rules built it.
3. Run the validation (`npm run validate`, or `node engine/cli.mjs db-validate`): its check V10 loads the rules file
   with its cross-key checks and checks every source against the registry. Its output should show `"pass":true`.
4. Run the tests (`npm test`, or `node --test "test/**/*.test.mjs"`). Some unit tests check shipped values on purpose
   and fail when you change one: update such a test only when the new value is what you want.
   A failing persona or end-to-end test shows what the change does to the test personas' plans.

New plans use the changed rules at once. The next `recalculate-plan` run brings each existing plan in line with them
and lists every resulting change in its preview before anything is saved. The exercise database lives in
`data/exercises/` and is checked by the same validation.

## Validating the database and running the tests

Every npm script runs `node` directly, so you can use either column. Run them from the project folder.

| npm | Plain command | What it does |
| --- | --- | --- |
| `npm test` | `node --test "test/**/*.test.mjs"` | the full test suite |
| `npm run test:unit` | `node --test "test/unit/**/*.test.mjs"` | unit tests of the engine's maths and rules |
| `npm run test:client` | `node --test "test/client/**/*.test.mjs"` | the Hevy client against recorded synthetic exchanges |
| `npm run test:db` | `node --test "test/db/**/*.test.mjs"` | the database validation checks |
| `npm run test:e2e` | `node --test "test/e2e/**/*.test.mjs"` | end-to-end runs against a local fake of Hevy's API, with exact request payloads |
| `npm run test:personas` | `node --test "test/personas/**/*.test.mjs"` | the persona plans and multi-week recalculations |
| `npm run test:skills` | `node --test "test/skills/**/*.test.mjs"` | checks of the skill files and the project's permission settings |
| `npm run validate` | `node engine/cli.mjs db-validate` | the database validation (checks V1 to V12); exits 0 only when it passes |
| `npm run doctor` | `node engine/cli.mjs doctor` | checks Node.js, the data files, the key setup and saved plans |
| `npm run demo:build` | `node --test test/e2e/build-dry-run.test.mjs` | the `build-plan` dry run ([above](#try-it-without-a-hevy-account)) |
| `npm run demo:recalc` | `node --test test/e2e/recalc-dry-run.test.mjs` | the `recalculate-plan` dry run |
| `npm run personas:skills` | `node test/personas/driver/run.mjs` | drives the real skills through `claude -p` sessions for each test persona; slow, uses your Claude account, and not part of `npm test` |

Tests use made-up data only, in temporary folders, and never contact Hevy. On Windows, if PowerShell says running
scripts is disabled when you type `npm`, use the plain command instead.

The full suite needs git on your PATH and a copy downloaded with git (not the ZIP file):
`test/personas/skill-driver.test.mjs` builds a scratch git repository, and one test in
`test/unit/sync-cache.test.mjs` asks git whether `plans/` is ignored. Without git, or in an unzipped copy, those tests
fail, so `npm test`, `npm run test:unit` and `npm run test:personas` report failures there; the database validation,
`npm run doctor` and both dry runs need only Node.js.

Maintainers also check the database against a synced Hevy catalog and Hevy's library snapshot, which a fresh copy of
the project does not have: `node engine/cli.mjs db-validate --catalog .cache/hevy/catalog.json --library
.cache/platform/templates-hevy-webapp-library-slim.json`. A release needs `npm test` and both validation modes to pass.

## Limitations

- **Checked live against Hevy's API, not yet in the Hevy app.** Every write is tested against a local fake of Hevy's
  API. On 2026-12-07, with the owner's consent, a live check also wrote one test folder and one test routine to a real
  Hevy account through the API and read them back (`docs/PLATFORM-FACTS.md` section 5.1). It confirmed that:
  - updating a routine replaces it completely (H-RT-7), which is why the planner always sends the complete routine;
  - Hevy's API does not return a routine's own note when it is read back (H-RT-9), so the local plan file keeps the
    only copy and the pain rule is also put in an exercise note;
  - rep ranges, empty weights, superset numbers, rest timers and unrounded kilogram weights come back exactly as sent
    (H-RT-5, H-APP-8, H-LM-2);
  - exercise notes of up to 5,000 characters, with non-Latin text, emoji, line breaks and "@", are kept intact; Hevy
    only trims blank space at a note's start and end, which the planner does not count as an edit (H-LM-5).

  Still to check, and treated cautiously until then:
  - in the Hevy app, which the live check has not looked at yet: how the app shows rep ranges, empty weights and
    supersets written through the API (H-APP-7, H-APP-8), whether it shows a routine's own note during a workout, and
    how much of a note a phone shows (H-APP-5): notes are kept to about 400 characters for reading mid-workout;
  - whether rep ranges written through the API stop Hevy's automatic weight and rep updates after a workout (H-APP-9):
    only a logged test workout can show it, and none has been logged, so the planner does not rely on it;
  - whether Hevy's official MCP server works from Claude Code (H-MCP-2).
- **Nothing created in Hevy can be deleted through its API.** Folders, routines and custom exercises the planner
  creates can be removed only in the Hevy app. That is why every save needs your confirmation.
- **Free accounts.** Personal API keys need Hevy Pro, so without Pro the planner saves plans locally only (or see
  [Hevy's official MCP server](#hevys-official-mcp-server)). Whether a key keeps working after Pro lapses is not
  documented; if it does, Hevy's free limits apply: 4 routines in total, counting the routines already in your
  account, and 7 custom exercises, so a plan that does not fit is saved locally only.
- **Linux is verified in a container only.** On 2026-12-08 the test suite and both dry runs passed on Linux (Debian 12
  on arm64, Node.js 22, in a `node:22` container: `npm test` 10,445 of 10,445, `npm run demo:build` 16 of 16,
  `npm run demo:recalc` 6 of 6). The skills themselves have not been run in a Claude Code session on Linux, and Linux
  on x86-64 has not been run.
- **Windows is not verified yet.** The commands are written to run unchanged in PowerShell and Git Bash, but the local
  Windows checks (`docs/PLATFORM-FACTS.md` section 5.4) are pending, including folder paths that contain spaces. The
  Claude Code checks ran on macOS on 2026-12-08: in auto mode the project's narrow allow rules stay active and Claude
  Code still asks before the one command that writes to Hevy, in every spelling tried.
- **Hevy's API is still experimental**, in Hevy's own words, and Hevy makes no stability promise. If an endpoint changes,
  the planner says so instead of guessing.
- **Hevy does not record whether a dumbbell weight is per dumbbell or the pair**, so the planner infers it from your
  history or asks.
- **Hevy's "Sets per Muscle Group" statistic counts differently** (it includes warm-ups and uses coarser muscle
  groups), so its numbers will not match the planner's.
- **A few exercises have no gentler swap** in the database (for example the bodyweight calf raise, already the lowest
  ankle stress of the calf exercises), and a note names no gentler swap whenever no exercise that is no harsher on
  any joint fits your equipment and is not already in that session: its SWAP line then names a swap for a busy
  station only and says "none gentler", or names none. When such an exercise hurts, skip it for that session (the
  pain rule above); after you report the pain, `recalculate-plan` offers lighter loads, a gentler swap where one fits,
  or dropping it (DECISIONS D-037, D-038, D-088).
- **Where the skills run:** in a local Claude Code session started in this project's folder. Project skills do not load
  in claude.ai projects' cloud threads.
- **Out of scope:** nutrition or supplement plans, medical or rehab programming, editing logged workouts, and anything
  beyond the conversation with Claude.

## Project layout

```text
.claude/skills/build-plan/        the build-plan skill (SKILL.md and reference files)
.claude/skills/recalculate-plan/  the recalculate-plan skill
.claude/settings.json             the project's permission rules and write-gate hook
docs/skills/                      text both skills share: safety, API key, local-only mode, engine reference
engine/                           the engine: cli.mjs and the modules it runs (Hevy client, history, loads, rules,
                                  generator, validator, reconciliation, progression, plan store, notes)
data/exercises/                   the exercise database, one file per movement group, plus manifest.json
data/rules.json                   the coaching rules
data/taxonomy.json                muscles, movement patterns, equipment and Hevy mappings
data/evidence/                    the evidence registry the database and rules cite
data/notes/en.json                the fixed English phrases of the Hevy notes
schemas/                          JSON schemas for the data and input files
test/                             the tests, the local fake of Hevy's API and synthetic fixtures
docs/                             the brief, design, decisions, platform facts and requirements
```

Created at run time and git-ignored: `plans/`, `.cache/`, `.secrets/` and `.tmp/`.

## License

Public domain ([The Unlicense](LICENSE)).
