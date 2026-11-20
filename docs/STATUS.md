# Build status

Updated: 2026-11-20. The product spec is `docs/BRIEF.md`; agent rules are `docs/BUILD-RULES.md`;
decisions are `docs/DECISIONS.md`. A fresh session resumes from this file.

## Stage checklist

- [x] Kickoff: `.gitignore`, `docs/BRIEF.md`, `docs/BUILD-RULES.md`, this file, `docs/DECISIONS.md`.
- [x] Gate 1 (kickoff): key pasted in chat and stored in `.secrets/hevy.env` (mode 600, git-ignored); build permission rules written to `.claude/settings.local.json` with the owner's approval.
- [ ] Stage 1: verify the platform. Exit: `docs/PLATFORM-FACTS.md` complete, differences from §4 reported.
  - [ ] 1a: docs verification workflow (all §4 facts against raw docs, independent re-check).
  - [ ] 1b: read-only live profile and synthetic fixtures. Live profile done 2026-11-20 with `node tools/live-probe.mjs` (52 GETs; raw data in `.cache/live/2026-11-20/`, aggregates in `profile-summary.json`); fixtures and live-confirmed rows in PLATFORM-FACTS.md pending.
- [ ] Stage 2: evidence base (source registry, rules file draft), `docs/DESIGN.md`, `docs/REQUIREMENTS.md`, design review resolved.
- [ ] Stage 3: exercise database. Exit: the §5 validation script exits 0 on the whole database.
- [ ] Stage 4: engine. Exit: full test suite exits 0, including end-to-end dry runs asserting exact payloads.
- [ ] Stage 5: skills and docs. Exit: valid frontmatter, each SKILL.md under 500 lines, only existing files referenced, engine-only logic.
- [ ] Stage 6: persona validation. Exit: §12 item 4.
- [ ] Stage 7: acceptance audit. Exit: every requirement met or listed as not met with the reason.
- [ ] Live check (gate 5, only with the owner's consent).
- [ ] Finishing: cleanup, `docs/FINAL-REPORT.md`, final report in the conversation.

## Running

- Stage 1a workflow `wf_c43f725d-cc2` (docs verification, API digest, PLATFORM-FACTS.md).

## Next

- After 1a: one workflow for 1b (fixtures, privacy check, live rows in PLATFORM-FACTS.md) plus Stage 2 track A
  (evidence research and verification into `data/evidence/registry.json`, requirements into `docs/REQUIREMENTS.md`,
  hard design questions into `docs/design/*.md`, `docs/DESIGN.md`, design review). Then the lead spot-checks the
  registry, then Stage 2 track B (rules file draft and review).
- `tools/live-probe.mjs` is a build-time GET-only probe; Stage 4 rebuilds it on the engine client or removes it.

## Open items for the owner

- The API key was pasted into the conversation: regenerate it in Hevy (Settings, Developer) once the build is done,
  then update `.secrets/hevy.env`.
- The owner's account already holds 24 routines in 2 folders with long notes; nothing in the build touches them.

## Gates (stop only here)

1. Kickoff: API key and permission rules. 2. Platform blocker (personal keys retired, portal unreadable).
3. Scope or skill-name change. 4. Requirement conflict the §1 priority order does not settle.
5. Any write to the owner's Hevy account (the live check).
