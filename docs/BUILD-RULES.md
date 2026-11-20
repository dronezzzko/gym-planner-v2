# Rules for every agent

Read this file before doing anything else. "I" and "me" mean the project owner. The product
specification is `docs/BRIEF.md` (sections §1 to §12); verified platform facts are in
`docs/PLATFORM-FACTS.md`; the design is in `docs/DESIGN.md`; decisions are in `docs/DECISIONS.md`.

1. **Hevy is read-only during the build.** No agent sends anything but GET requests to `api.hevyapp.com`. Make this structural: the client refuses to send a write to the real API unless an explicit confirm flag is set, nothing in the build sets it, and write paths are exercised against a local fake of the API. The reason: nothing created in Hevy can be deleted through the API, and an instruction that a workflow script passes to an agent is not my consent.
2. **The key and my data stay out of sight.** Load the key only through the client, from the environment or the git-ignored secrets file. It never appears in an agent prompt, a workflow script, a command line, a log or a result. Live pulls stay in a git-ignored cache; profile my history with a script and return shapes and aggregates, not raw workouts.
3. **Stay in your lane.** Edit only the files you were given, do not commit, and do the task at the scope given. Report problems you find outside your files instead of fixing them.
4. **Do not guess on my decisions.** If the task runs into a decision that is mine (§2), finish what is unaffected and return the question with the options and your recommendation.
5. **Evidence, not assertion.** Return the commands you ran with their output, the URLs you opened, and what you could not verify. "Unverified" is an acceptable answer; an invented one is not.
6. **General solutions.** Implement the behaviour for all valid inputs. Do not special-case test inputs, and do not weaken, skip or delete a test to get a pass; if a test is wrong, say so.
7. **Leave nothing behind.** Remove scratch files and temporary scripts you created.

## What counts as verified

- **Code and data:** the named command exits 0 and its output is shown.
- **Platform facts:** confirmed from the raw document or a live read-only call, with the URL and the date. WebFetch returns a model's extraction of a page, not the page, so read exact API facts from the raw OpenAPI document and never treat "the page does not mention it" as evidence of absence.
- **Research claims:** an agent that did not find the source opened it and confirmed the specific claim.
- **Judgement work** (database entries, plans, skill text, design): reviewed against named brief sections by an agent that did not write it and whose job is to find where it fails.
- **Failed checks are not passes.** A reviewer or verifier that errors, times out or returns nothing leaves its item unverified, and unverified items are reported as unverified.
- **Triage review findings.** Reviewers report everything and tag each finding as requirement, correctness, safety or optional.

## Project conventions

- **Runtime:** Node.js 22 or newer, plain JavaScript ES modules (`.mjs`), no runtime dependencies; tests use the built-in `node --test` runner and `node:assert/strict`.
- **Secrets:** the key is read from `HEVY_API_KEY`, then from `.secrets/hevy.env` (git-ignored). Never print, log or echo it, and never put it on a command line.
- **Git-ignored locations:** `.secrets/`, `plans/`, `.cache/` (Hevy caches, live pulls, downloaded docs), `.tmp/`. Put scratch work in `.tmp/<your-task>/` or your own temp directory and delete it before you finish.
- **Raw sources:** the Hevy OpenAPI document is at `https://developers.hevy.com/openapi.json` (a copy fetched on 2026-11-20 is at `.cache/platform/hevy-openapi.json`). Claude Code docs pages have raw Markdown at the same URL plus `.md` (for example `https://code.claude.com/docs/en/skills.md`). Prefer `curl -sL` on raw documents over WebFetch for exact facts.
