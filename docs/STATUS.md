# Build status

Updated: 2026-11-20. The product spec is `docs/BRIEF.md`; agent rules are `docs/BUILD-RULES.md`;
decisions are `docs/DECISIONS.md`. A fresh session resumes from this file.

## Stage checklist

- [x] Kickoff: `.gitignore`, `docs/BRIEF.md`, `docs/BUILD-RULES.md`, this file, `docs/DECISIONS.md`.
- [ ] Gate 1 (kickoff): API key route and permission rules asked; answer pending.
- [ ] Stage 1: verify the platform. Exit: `docs/PLATFORM-FACTS.md` complete, differences from §4 reported.
  - [ ] 1a: docs verification workflow (all §4 facts against raw docs, independent re-check).
  - [ ] 1b: read-only live profile and synthetic fixtures (needs the key; without it, fixtures from docs and live facts pending).
- [ ] Stage 2: evidence base (source registry, rules file draft), `docs/DESIGN.md`, `docs/REQUIREMENTS.md`, design review resolved.
- [ ] Stage 3: exercise database. Exit: the §5 validation script exits 0 on the whole database.
- [ ] Stage 4: engine. Exit: full test suite exits 0, including end-to-end dry runs asserting exact payloads.
- [ ] Stage 5: skills and docs. Exit: valid frontmatter, each SKILL.md under 500 lines, only existing files referenced, engine-only logic.
- [ ] Stage 6: persona validation. Exit: §12 item 4.
- [ ] Stage 7: acceptance audit. Exit: every requirement met or listed as not met with the reason.
- [ ] Live check (gate 5, only with the owner's consent).
- [ ] Finishing: cleanup, `docs/FINAL-REPORT.md`, final report in the conversation.

## Running

- Stage 1a workflow (started at kickoff).

## Next

- On the gate 1 answer: run 1b (live read-only profile through a GET-only script if a key exists; fixtures either way).

## Open questions for the owner

- Gate 1: how the Hevy API key will be provided; whether to add the build's permission rules to `.claude/settings.local.json`.

## Gates (stop only here)

1. Kickoff: API key and permission rules. 2. Platform blocker (personal keys retired, portal unreadable).
3. Scope or skill-name change. 4. Requirement conflict the §1 priority order does not settle.
5. Any write to the owner's Hevy account (the live check).
