# Decisions

Defaults chosen, ambiguities resolved and deviations from the brief, each with its reason.

| ID | Date | Decision | Reason |
| --- | --- | --- | --- |
| D-001 | 2026-11-20 | Runtime: Node.js 22 or newer, plain JavaScript ES modules, zero runtime dependencies, tests on the built-in `node --test` runner. | One command name (`node`) on macOS, Linux and Windows (Claude Code runs Bash commands through Git Bash on Windows, where `python3` is often missing); built-in `fetch`, test runner and JSON. Python 3 was the alternative: preinstalled more often, but its command name varies on Windows, its default file encoding there is not UTF-8, and python.org builds on macOS need a manual certificate step. Node 22 is the oldest release line still maintained on 2026-11-20. |
| D-002 | 2026-11-20 | The API key is read from `HEVY_API_KEY`, then from `.secrets/hevy.env` (a `HEVY_API_KEY=` line; a bare key on its own line is also accepted). | §10 asks for an environment variable first, then a git-ignored secrets file the user can fill in without the key passing through the conversation. |
| D-003 | 2026-11-20 | Replaced GitHub's Python `.gitignore` template with a project-specific file. | The template's unanchored `lib/`, `build/` and `dist/` patterns would silently ignore source directories with those names; the project is not Python. |
| D-004 | 2026-11-20 | Build on `main`; commit at the end of each stage after its exit check; never push. | The execution plan says to build on the default branch and commit per stage; pushing was not requested. |
| D-005 | 2026-11-20 | Hevy facts are read from the raw OpenAPI document at `https://developers.hevy.com/openapi.json` and from the developer portal's JavaScript bundle, which carries the portal text. | The portal at `https://developers.hevy.com/docs` is a JavaScript shell (`<div id="root">`); WebFetch output is an extraction, not the page. `help.hevyapp.com` answers `403` to scripted requests. |
| D-006 | 2026-11-20 | Stage 1 is split: docs verification runs while the key question is open; live read-only profiling and fixtures follow the answer. | Docs verification does not need the key; this keeps the run moving at gate 1. |
| D-007 | 2026-11-20 | Plan for 10 concurrent agents per workflow. | The Workflow tool caps concurrency at min(16, CPUs - 2); this machine has 12 CPUs. Other caps from the tool's description: 1,000 agents per run, 4,096 items per fan-out call. |
| D-008 | 2026-11-20 | Agent cost is scaled with per-agent reasoning effort (`low` for mechanical steps, `high` for design, appraisal and review). | The workflow `agent()` call takes an `effort` option but no model option, so "a smaller model for mechanical steps" is approximated by lower effort. |
