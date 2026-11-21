# Build status

Updated: 2026-11-20. The product spec is `docs/BRIEF.md`; agent rules are `docs/BUILD-RULES.md`;
decisions are `docs/DECISIONS.md`. A fresh session resumes from this file.

## Stage checklist

- [x] Kickoff: `.gitignore`, `docs/BRIEF.md`, `docs/BUILD-RULES.md`, this file, `docs/DECISIONS.md`.
- [x] Gate 1 (kickoff): key pasted in chat and stored in `.secrets/hevy.env` (mode 600, git-ignored); build permission rules written to `.claude/settings.local.json` with the owner's approval.
- [x] Stage 1: verify the platform. Exit met 2026-11-21: `docs/PLATFORM-FACTS.md` complete (68 facts: 43 confirmed-docs, 11 confirmed-live, 6 changed, 8 pending-live-check, 0 unverifiable); differences reported to the owner.
  - [x] 1a: docs verification workflow `wf_c43f725d-cc2` (68 facts: 54 confirmed from docs, 5 changed, 9 pending live; committed f843733).
  - [x] 1b: live profile (`node tools/live-probe.mjs`, 52 GETs, raw data only in `.cache/live/2026-11-20/`), live-confirmed rows, 42 synthetic fixtures in `test/fixtures/hevy/` (privacy check: 0 matches with real data, key not present).
- [ ] Stage 2: evidence base (source registry, rules file draft), `docs/DESIGN.md`, `docs/REQUIREMENTS.md`, design review resolved.
  - [x] Evidence registry `data/evidence/registry.json` (wf_5f981d22-a37): 416 sources, 1,208 claims (1,148 verified, 41 unverified, 19 refuted); named-expert claims 272 verified, 12 unverified, 5 refuted. Lead spot-check 2026-11-21 of 9 claims, all supported: SRC-helms-2015-pyramid#1 (all six part titles), SRC-nippard-2022-chest#1, SRC-nippard-2024-sets#5, SRC-cavaliere-2017-after-every-workout#1, SRC-norton-2016-phat#1, SRC-norton-2017-legion#2, SRC-ramos-campo-2024#1 (PMID 38595233), SRC-maeo-2023 (PMID 35819335); the ACSM 2026 anchor exists as SRC-currier-2026 (PMID 41843416).
  - [x] `docs/REQUIREMENTS.md`: 912 atomic requirements from two independent enumerations and a merge.
  - [ ] Design: `docs/design/*.md` (5 judged), `docs/DESIGN.md`, `schemas/`, review and fixes (wf_ae13ebd9-21c, running).
  - [ ] Rules file drafted from the registry and reviewed (track B, after the schemas exist).
- [ ] Stage 3: exercise database. Exit: the §5 validation script exits 0 on the whole database.
- [ ] Stage 4: engine. Exit: full test suite exits 0, including end-to-end dry runs asserting exact payloads.
- [ ] Stage 5: skills and docs. Exit: valid frontmatter, each SKILL.md under 500 lines, only existing files referenced, engine-only logic.
- [ ] Stage 6: persona validation. Exit: §12 item 4.
- [ ] Stage 7: acceptance audit. Exit: every requirement met or listed as not met with the reason.
- [ ] Live check (gate 5, only with the owner's consent).
- [ ] Finishing: cleanup, `docs/FINAL-REPORT.md`, final report in the conversation.

## Running

- `wf_ae13ebd9-21c` stage1b-2a-design: generator judge, then `docs/DESIGN.md`, `schemas/*.json`, adversarial review and fix rounds.
- Done: `wf_388c3465-43b` stage3a-candidates: `.tmp/db/candidates.json`, 182 candidates (179 mapped to Hevy built-ins,
  3 flagged), all 46 coverage units pass on the candidates' flags; 12 entry-level findings left for the slice
  authors in `.tmp/db/candidate-findings.json` (exact joint/requires coverage, Cavaliere cautions, principle-level
  sources for 71 ratings, joint-friendly flags, archived-id aliases, snake_case ids per the entry schema).

## Next

- Plan for Stages 3-4 (from DESIGN.md section 14): workflow A = waves 1-4 (S4-01, S3-01, S4-17, S3-02, S4-02, S4-18,
  S4-08, S3-03, S4-07, S4-09, their test packages and reviews) plus the pilot slice push-horizontal; workflow B = the
  other 7 slices and waves 5-8; workflow C = S4-16 CLI, S3-12 manifest, S4-19 e2e/persona tests, full-suite fix loop.
  The rules file (`data/rules.json`, Stage 2B) runs alongside workflow A.
- Done earlier: the lead spot-check of the registry (weighted toward named attributions), then Stage 2 track B:
  the rules file drafted from the registry against `schemas/rules.schema.json`, reviewed independently; Stage 1 and
  Stage 2 exit checks; commit; then Stages 3 and 4 (disjoint files, can overlap).
- `tools/live-probe.mjs` is a build-time GET-only probe; Stage 4 rebuilds it on the engine client or removes it.
- Remove `.tmp/design/`, `.tmp/evidence/` and `.tmp/requirements/` after their consumers finish.

## Open items for the owner

- The API key was pasted into the conversation: once the build is done, revoke it and generate a new one at
  https://developers.hevy.com/api-key (revoking stops the old key at once; generating needs active Pro), then
  update `.secrets/hevy.env`.
- The owner's account already holds 24 routines in 2 folders with long notes; nothing in the build touches them.
- Hevy's Developer Terms §3 require written approval before "using Hevy Data in an AI feature"; whether personal
  use of these skills counts is the owner's call (PLATFORM-FACTS 4.1). The build continues; the README discloses it.
- At the live check (gate 5): consent for one private test workout (PLATFORM-FACTS section 2, Owner decisions), and
  §8's layout if the routine-level note is not visible during a workout.

## Gates (stop only here)

1. Kickoff: API key and permission rules. 2. Platform blocker (personal keys retired, portal unreadable).
3. Scope or skill-name change. 4. Requirement conflict the §1 priority order does not settle.
5. Any write to the owner's Hevy account (the live check).
