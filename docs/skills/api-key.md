# The API-key conversation

Shared by `build-plan` and `recalculate-plan` (BRIEF §10, DECISIONS D-002 and D-014, DESIGN 11.6). Use it when
`doctor` or `connect` shows no working key (`HEVY_NO_KEY`, `HEVY_KEY_INVALID`, a `key.problem`), or when the user asks
about the key or pastes one. Both skills follow the whole file, its rules that always hold included.

## Contents

- Rules that always hold
- 1. Explain once, plainly
- 2. How to get one
- 3. Offer three ways
- 4. Results of `connect`
- 5. After a key was pasted
- 6. No key, no Pro or no access

## Rules that always hold

- The key is a password. Never ask for it in chat unless the user picks "Paste it here". Never repeat, print, log or
  store it anywhere except through `key-store`, and never put it on a command line, in a note, a plan file or a message.
- Never open, read, list or edit anything in `.secrets/`, and never read `.tmp/key-inbox.txt` back after writing it.
- Show only the masked form the engine prints (`****` and the last 4 characters).
- Run every engine command yourself; never ask the user to run one.
- A key the user pastes without being asked (for example "here's my key: ..." or "I made a new one, here it is")
  counts as choosing "Paste it here", in both skills, at any step and also while the current key works: follow that
  section's steps at once (step 1 asks first when a key is already stored), never repeat the key or ask for it again.
- Whenever a key was pasted into this conversation, asked for or not, give section 5's advice before the
  conversation ends, however the run ends: saved, saved locally, "Not now", "Keep current key", stopped on an error,
  or the user stops. A pasted key Hevy rejected (`HEVY_KEY_INVALID` from the `connect` right after storing it, with no
  `KEY_ENV_OVERRIDES` warning) does not work, so it needs no revoking: say that instead.
- An answer AskUserQuestion submitted on its timeout (it sends the highlighted option and marks the user away) never
  writes, replaces or stores a key: ask again in plain chat.

## 1. Explain once, plainly

- The key gives read and write access to the user's Hevy data: anyone who has it can read and change their Hevy data.
- The planner sends it only to `api.hevyapp.com`.
- It needs Hevy Pro.
- Never send it to Hevy Support or post it anywhere.
- It can be replaced any time on https://developers.hevy.com/api-key: "Revoke key", then "Generate API key". Revoking
  stops every tool that uses the old key at once, and generating a new key needs active Pro.

## 2. How to get one

1. Open https://developers.hevy.com/api-key
2. Choose "Log in with Hevy".
3. Choose "Generate API key" (offered only to Pro accounts that have no key yet). If the page already shows a key with
   "Revoke key", the user can use that key, or replace it as section 1 says.

Never point to Hevy's web-app settings page or Hevy's older help article: keys are made on the developer portal now.

## 3. Offer three ways (one AskUserQuestion)

Header `API key`, question "How would you like to give the planner your Hevy API key?":

| Label | Description |
| --- | --- |
| Store it myself | Recommended: you paste the key into a private file on this computer; it never passes through this chat. |
| Environment variable | You set HEVY_API_KEY yourself, close and reopen the terminal, then start Claude Code again. For people who already use one. |
| Paste it here | Quickest, but the key passes through this chat, so you should replace it afterwards. |

### Store it myself

1. Run `node engine/cli.mjs key-file`. It creates `.secrets/hevy.env` in the project folder, a template with an empty
   `HEVY_API_KEY=` line (`created: false` means the file was already there; it is never overwritten).
2. Give the user the file's full path (the project folder followed by the `path` that `key-file` printed) and tell them
   to open it from a text editor's File > Open (TextEdit on macOS, Notepad on Windows, any editor on Linux), paste the
   key right after `HEVY_API_KEY=` on the same line, save and close. Folders whose name starts with a dot can be hidden
   in the Open window: on macOS press Cmd+Shift+G there and paste the full path (or Cmd+Shift+. to show such folders);
   on Windows and Linux paste the full path into the Open window's file name or location box. Claude never opens the
   file.
3. When they say it is done, run `node engine/cli.mjs connect`.

`doctor`'s `key.problem` (or `connect`'s `details.keyProblem`) `FILE_NO_KEY_LINE` means the file holds no key the
planner can read, usually because it is still the empty template: ask them to paste the key after `HEVY_API_KEY=` and
save. If they say the key is already there, ask them to check that it is on that line, not on a line starting with `#`,
and to save the file again as UTF-8 (in Notepad: File > Save as, Encoding "UTF-8"): the planner reads UTF-8 and UTF-16
files, and another encoding hides the key. `FILE_UNREADABLE` means the path exists but cannot be read as a file (a
folder, or no permission): ask them to check it.

### Environment variable

Claude Code takes `HEVY_API_KEY` from the terminal it was started in, and an open terminal does not see a variable set
afterwards. So the user sets it, closes and reopens the terminal (on Windows, a new PowerShell window), starts Claude
Code again in the project folder, and then types `/build-plan` (or `/recalculate-plan`) again, or runs
`claude --continue` to resume this conversation. Typing it at a prompt leaves it in the shell history; a text editor
avoids that: on macOS add the line `export HEVY_API_KEY=` plus the key to `~/.zshrc` (on most Linux systems
`~/.bashrc`); on Windows open Settings, search "environment variables", choose "Edit environment variables for your
account" and add `HEVY_API_KEY` under user variables. The variable wins over the key file (D-002), so a replaced key
must be updated where it is set.

To remove the variable: delete the `export HEVY_API_KEY=` line from `~/.zshrc` or `~/.bashrc`, or on Windows remove
`HEVY_API_KEY` in "Edit environment variables for your account"; then close and reopen the terminal and start Claude
Code again as above.

### Paste it here

1. When a key is already stored (`doctor`'s `key.source` is `file`, or `connect` warned `KEY_ENV_OVERRIDES`), first ask
   (header `Stored key`) "Replace the stored key?" with "Keep current key" first (nothing is written; the stored key
   stays) and "Replace it" second (the pasted key takes its place), neither marked recommended: only the user knows
   which key is the right one, and a timed-out dialog can submit the first option (D-051). A timed-out or empty answer
   is asked again in plain chat; it never replaces the key.
2. Write exactly the key, on one line and nothing else, to `.tmp/key-inbox.txt` at the repository root with the Write
   tool.
3. Run `node engine/cli.mjs key-store`; after "Replace it", run `node engine/cli.mjs key-store --replace` (this form
   always asks the user's permission). A key file that is still the empty template (`FILE_NO_KEY_LINE`) is filled by
   the bare `key-store`.
4. `key-store` moves the key into `.secrets/hevy.env` and wipes the inbox on every outcome, success or error. Then run
   `node engine/cli.mjs connect`.

Outcomes: `KEY_IMPLAUSIBLE` (the text was not a key: 20 to 200 letters, digits and hyphens): ask them to copy it again;
`KEY_INBOX_MISSING`: the inbox was not written, write it again; `KEY_FILE_EXISTS`: a key is already stored, so ask
"Replace the stored key?" as step 1 says; `key-store` has already wiped the inbox, so after "Replace it" write the
same pasted key to `.tmp/key-inbox.txt` again (step 2) before `node engine/cli.mjs key-store --replace`, without
asking the user for it again. The warning `KEY_ENV_OVERRIDES` means `HEVY_API_KEY` is set and keeps winning until the
user removes it, as "Environment variable" says. Never echo the key back, not even to confirm it.

## 4. Results of `connect`

| Result | What to say and do |
| --- | --- |
| `ok: true` | "Connected" with the masked key and its source; continue |
| `HEVY_NO_KEY` | section 3 |
| `HEVY_KEY_INVALID` | Hevy rejected the key: it is wrong or was revoked; make a new one (section 2) and store it again |
| warning `HEVY_NOT_PRO` | the account has no Pro: Hevy then allows 4 routines in total, counting the routines already in the account, and 7 custom exercises; in `build-plan` offer a plan whose routines fit (the preview checks the count) or local-only mode; for a plan already in Hevy, say that recreating a routine or adding a session may not fit; a key that still works is not blocked |
| `HEVY_RATE_LIMITED` | Hevy is limiting requests: wait about 5 minutes (`docs/skills/engine.md` section 3 says how), then run `connect` again |
| `HEVY_UNREACHABLE`, `HEVY_SERVER_ERROR` | Hevy could not be reached or had a problem: nothing changed; offer to try again in a few minutes and, in `build-plan` (or for a local-only plan), local-only mode as the other choice; for a plan already in Hevy, say its routines in Hevy are as they were, and stop if it does not pass |
| `HEVY_FORBIDDEN`, other `HEVY_*` | explain in plain words (`HEVY_FORBIDDEN`: Hevy's API needs active Pro); in `build-plan` (or for a local-only plan) offer local-only mode; for a plan already in Hevy, say nothing changed and its routines in Hevy are as they were, and stop |

## 5. After a key was pasted

Give this advice once the run is over: in `build-plan`'s hand-over or `recalculate-plan`'s summary, or in your last
message when the run ends before them (an error, "Not now", "Keep current key", a switch to local-only mode, or the
user stopping). Never give it while steps that use the key remain: revoking stops them at once. Recommend replacing
the key, because it passed through the conversation (it was sent to Claude, and Claude Code keeps session transcripts
on this computer): on https://developers.hevy.com/api-key choose "Revoke key", then "Generate API key". Say plainly
that revoking stops every tool using the old key at once, and that generating a new key needs active Pro, so someone
whose Pro has lapsed should not revoke unless they accept losing API access.

The new key should not pass through the chat: the user puts it into `.secrets/hevy.env` themselves, in place of the old
value after `HEVY_API_KEY=` (opened as "Store it myself" says), and updates `HEVY_API_KEY` too if it is set; then run
`node engine/cli.mjs connect`. If they paste the new key here anyway, say plainly that it is then exposed the same way
again, and follow "Paste it here" (`key-store --replace`, which asks permission).

## 6. No key, no Pro or no access

In `build-plan`, and for a local-only plan, offer local-only mode (`docs/skills/local-only.md`): the plan is built and
saved as files to enter into Hevy by hand. For a plan already in Hevy, local-only mode does not apply: say nothing
changed and its routines in Hevy are as they were, that `recalculate-plan` works again once the key does, and stop.
People without a key or Pro can also use Hevy's official MCP server with Claude (sign-in through Hevy, no key); the
README describes it, and this planner does not use it.
