# Build status

Updated: 2026-12-08. The product spec is `docs/BRIEF.md`; agent rules are `docs/BUILD-RULES.md`;
decisions are `docs/DECISIONS.md`. A fresh session resumes from this file.

## Stage checklist

- [x] Kickoff: `.gitignore`, `docs/BRIEF.md`, `docs/BUILD-RULES.md`, this file, `docs/DECISIONS.md`.
- [x] Gate 1 (kickoff): key pasted in chat and stored in `.secrets/hevy.env` (mode 600, git-ignored); build permission rules written to `.claude/settings.local.json` with the owner's approval.
- [x] Stage 1: verify the platform. Exit met 2026-11-21: `docs/PLATFORM-FACTS.md` complete (68 facts: 43 confirmed-docs, 11 confirmed-live, 6 changed, 8 pending-live-check, 0 unverifiable); differences reported to the owner.
  - [x] 1a: docs verification workflow `wf_c43f725d-cc2` (68 facts: 54 confirmed from docs, 5 changed, 9 pending live; committed f843733).
  - [x] 1b: live profile (`node tools/live-probe.mjs`, 52 GETs, raw data only in `.cache/live/2026-11-20/`), live-confirmed rows, 42 synthetic fixtures in `test/fixtures/hevy/` (privacy check: 0 matches with real data, key not present).
- [x] Stage 2: evidence base (source registry, rules file draft), `docs/DESIGN.md`, `docs/REQUIREMENTS.md`, design review resolved.
  - [x] Evidence registry `data/evidence/registry.json` (wf_5f981d22-a37): 416 sources, 1,208 claims (1,148 verified, 41 unverified, 19 refuted); named-expert claims 272 verified, 12 unverified, 5 refuted. Lead spot-check 2026-11-21 of 9 claims, all supported: SRC-helms-2015-pyramid#1 (all six part titles), SRC-nippard-2022-chest#1, SRC-nippard-2024-sets#5, SRC-cavaliere-2017-after-every-workout#1, SRC-norton-2016-phat#1, SRC-norton-2017-legion#2, SRC-ramos-campo-2024#1 (PMID 38595233), SRC-maeo-2023 (PMID 35819335); the ACSM 2026 anchor exists as SRC-currier-2026 (PMID 41843416).
  - [x] `docs/REQUIREMENTS.md`: 912 atomic requirements from two independent enumerations and a merge.
  - [x] Design: `docs/design/*.md` (5 judged), `docs/DESIGN.md`, `schemas/` (wf_ae13ebd9-21c, committed 8db09a9). Review: 81 findings, three fix rounds, 4 left open (closing round in wf_61583db5-8d2); 28 optional findings in `docs/REVIEW-LOG.md`; owner-flagged questions 11 and 12 settled as D-018 and D-019.
  - [x] Rules file `data/rules.json` drafted in 5 groups and merged (147 keys: 67 evidence, 12 heuristic, 8 brief, 7 platform,
    53 engineering; passes schema, loader, source checks and V10). Reviews: 40 findings, 28 fixed; 15 left because they
    sit in design files the rules fixer did not own.
  - [x] Closing round 2 (wf_58b96e3c-be1): all 18 findings and F-1 fixed (committed 4b67168); rules loader now 150 keys
    (rules-load, time, json-schema tests 507/507). Re-reviews then found finer edge cases (6, 6, 8 open); stopped by
    the bounded-loop rule. C2-NEW-6 resolved by the propagation; C2-NEW-5 routed to S3-02 (`.tmp/design-close-3/`).
  - [x] Final scoped round (wf_390e697e-9b9): C2-NEW-11 to -16 fixed, 3 regressions fixed; 3 left (C3-NEW-3/4/5,
    with specified fixes) applied in stage4c's design sync. Committed a50bf5a.
  - [x] Proposed decisions consolidated as D-021 to D-027 and D-029 to D-034.
- [x] Stage 3: exercise database. Exit met 2026-11-26 (lead run): runDbValidate all 12 checks pass, 0 errors, 193 entries in 8 slices,
  coverage 46/46 units; the CLI form `node engine/cli.mjs db-validate` is confirmed once S4-16 lands.
  - [x] Candidate list (182), pilot slice, registry addendum 1.1.0 (48 sources, 65 claims: 62 verified), 8 slices with
    193 entries (committed 8244407). Lead check: `runDbValidate` all 12 checks: V1-V11 pass, V12 (release bookkeeping)
    fails as expected before the manifest is finalised. Slice reviews: 199 findings, 29 left after 3 rounds each.
  - [x] Close round (wf_0817b67f-962): push-horizontal clean; C2-NEW-5 (V8) fixed and F-6 tests added (test/db 552/554,
    the 2 being the shipped-database tests); whole-DB review 14 findings (4 slices fixed, 5 multi-slice unrouted);
    manifest release drafted, but full validation fails V4 (bodyweight_calf_raise lost its joint-friendlier swap).
  - [ ] Remaining (`.tmp/db/open-after-3c.json`, `.tmp/db/whole-db-unrouted.json`): mostly engine and design gaps the
    slice reviews surfaced (carries' rest, effort and injury reserve; lunge timing; Nordic and GHR rep ranges; band
    entries; bodyweightFraction schema floor 0.3 too high for one-leg, head and arm movements; joint-friendlier and
    easier swap rules; the machine-stability tier rule; held-weight grid; a registry EMG claim), plus V4 and the release.
    Scheduled after stage4c, because they touch DESIGN.md, schemas and engine packages that stage4c is editing.
- [x] Stage 4: engine. Exit: full test suite exits 0, including end-to-end dry runs asserting exact payloads.
  - [x] Waves 1-8 implemented with independent tests and reviews (foundation 39b8b1f; waves 5-8 a6b931d, via the
    continuation wf_4733d463-ef8). Lead full-suite run: 6,476 tests, 6,321 pass, 154 fail: 151 in progress-*.test.mjs
    (the plan schema's new required slot field supersetSource, a design delta), 2 shipped-database (release and CLI
    pending), 1 reconcile-canonical.
  - [x] Design sync and delta (wf_1b94aac4-0e5, committed 30d1976): 148 readings and 3 patches folded into DESIGN.md,
    every package aligned and re-reviewed twice. Lead full-suite run: 7,294 tests, 7,292 pass (the 2 are the
    shipped-database tests). 49 findings left after two re-review rounds (bounded-loop rule): the 7 safety ones are
    fixed in stage4d; the other 42 are reported unless later runs expose them (`.tmp/stage4d/engine-open.json`).
  - [x] Stage 4d (wf_9f57d0c4-683, committed d666bc4): 20 design items settled (D-035 to D-049; D-037 narrows §5's
    "every entry offers a joint-friendlier swap" for floor entries: report as a deviation for the owner), safety
    fixes, registry 1.2.0. Full suite 7508/7522: 12 failures from D-040's kit grid (gridFor's owner S4-07 was not in
    the workflow), 2 shipped-database; DB V3 fails on the taxonomy item D-043 adds (S3-01 not in the workflow).
  - [x] Stage 4f integration close (wf_c4fae05a-96f, committed 85ae123): full suite 7557/7559, DB validation passes.
  - [x] Stage 4e (wf_a7d170a0-83a, committed 86ae1c6): CLI and every subcommand, write-gate hook, e2e dry runs with exact
    payloads, persona harness (83 tests), lunge timing. Suite 8621/8635: 2 fail (P3 stall assertion; settings file),
    12 skipped (settings, D-050). `node engine/cli.mjs db-validate` exits 0. CLI review: 4 items open (1 safety).
  - [x] Close (wf_fff9fb30-b87): REG-01 and CLI-06 fixed; CSR-01, CLI-08 and the P3 test only partly. Suite 8646/8659.
  - [x] Close 2 (wf_2e1dde43-e1c, lead fixes): CSR-01, determinism (test clock frozen; root cause of P3 variance),
    CLI-08, BP-04, RP-06, NEW-1, NEW-2. Lead run 2026-12-02: `npm test` 8688/8701 (1 fail + 12 skipped = settings
    file, D-050); `node engine/cli.mjs db-validate` ok. Stage 4 exit met except the settings test.
  - [ ] S4-16 CLI and write-gate hook; S4-19 end-to-end and persona tests; full-suite fix loop; follow-ups F-3 to F-5.
- [x] Stage 5: skills and docs. Exit: valid frontmatter, each SKILL.md under 500 lines, only existing files referenced, engine-only logic.
  - [x] Written (wf_8980d49a-26e): build-plan (138 lines + 3 reference files), recalculate-plan (224 + 3), docs/skills/
    (api-key, safety, local-only, engine), README, CLAUDE.md, settings draft `.tmp/stage5/settings.json`, test/skills/
    (159 tests: 138 pass, 9 fail, 12 skipped until settings are installed). Reviews: 48 then 41 findings; round-2
    fixes applied, not re-checked (`.tmp/stage5/result.json`).
  - [ ] Close (wf_fff9fb30-b87): skills aligned with the real CLI, open findings re-checked and fixed (10 safety first),
    skill tests green except the settings tests, which wait for the finishing step (D-050).
- [x] Stage 6: persona validation. Exit: §12 item 4. Met 2026-12-04.
  - [x] Pilot (wf_b835ae49-92a, committed f107172): real build-plan via claude -p for P1 against the fake with the drafted
    settings in the clone; passed (interview before generate; one apply --confirm asked by the ask rule and hook,
    approved only after "Save to Hevy"; writes at the fake only then); independently checked.
  - [x] Fan-out (wf_457424a8-85d): 9 personas (P1-P5 of §11, health flag, local-only, name clash, app edits), builds and
    multi-week recalculations through claude -p; every run's write checks passed (writes only after the persona's
    explicit confirmation, ask rule and hook active, keyLeaks 0). Reviews: 285 findings, 156 non-optional; one fix round
    and re-runs left 61 open (3 safety: P3 box squat depth and leg-curl cue under a knee caution, P6 health flag not
    conservative), P5 and P7 re-runs blocked by a restructure preview fault, and the suite at 8898/8949 (39 fail).
  - [x] Close round (wf_bca6c479-282): 38 suite regressions triaged and fixed, owner fixes, p3/p5/p6/p7 re-run and passing
    (committed dbf842f). Safety round (wf_5c574aa0-b91 plus two lead agents): P6-01 medical rule in recalculation and
    the validator, S1 app edits breaking it are safety class, P3-05 and grip audit (noteReplaces, V8), N6 knee tags,
    p7 N6 local-only note changes; decisions D-052 to D-066 (D-065 and D-066 are owner questions). Lead run:
    `npm test` 9205/9218 (1 fail + 12 skipped = settings file, D-050); db-validate ok (committed c1c090b).
  - [x] Final round (wf_7cd2f944-d09): 23 correctness findings plus follow-ups fixed; all 9 personas re-run with final
    coach reviews: 2 safety (breathing rule, calf-raise support) and 5 requirement findings fixed; 33 correctness open;
    decisions D-067 to D-076. Lead run: `npm test` 9368/9381 (settings file only); db-validate ok (committed b8e7364).
  - [x] Last round (wf_e0615f16-4be): the 32 correctness findings fixed; all 9 personas re-run to the end of their
    scenarios; re-checks: 0 safety, 4 requirement (the medical-advice opener lapses in some sessions), 13 correctness
    open; decisions D-077 to D-079. Lead run: `npm test` 9580/9593 (settings file only); db-validate ok (7d4baec).
  - [x] Close-out (wf_b9916740-d92): opener is engine output (D-080); 13 correctness findings fixed; all 9 personas
    re-run; p2, p7, p8, p9 pass the coach review clean; 0 safety, 0 requirement, 7 correctness open. D-055 amended,
    D-080 to D-084 (N16 settled by §1 priority). Lead run: `npm test` 9696/9709 (settings only); db-validate ok (b5c88b4).
  - [x] Tail (wf_acc65e66-9cb, resumed after a session restart): cool-down counted (D-081), equipment answer as given
    (D-085), opener said once, Fewer sets layout and D-084, ceiling hold (D-082). The re-runs showed the opener lapsing
    after a dropped clause; the lead restored it (D-086). Lead run: `npm test` 9799/9812 (settings only); db-validate ok
    (committed ec4f8e2).
  - [x] Verification part 1 (wf_2d4c02b9-073, cut off by a session restart): N18 ranking (D-086) fixed; p1, p2, p3, p5
    re-run on the final code and passing every record check. Lead run: `npm test` 9805/9818 (settings only); db-validate
    ok (committed 24c0c6c).
  - [x] Verification part 2 (wf_1b4b2eab-e2c): all 9 records pass every record check on the final code; p1, p2, p6,
    p7, p8, p9 pass the coach review clean. Fixed after it: N20 (superset pairs named in previews), the nothing-new
    opener placement with guard tests (P4V-01, P5T-01). Lead run: `npm test` 9812/9825 (settings only); db-validate ok
    (committed eea5980).
  - [x] Final check (wf_04fbecfa-233): p3, p4, p5 re-run on the final code (5b76ca7), first-run passes, no findings.
    Stage 6 exit met: all 9 persona records pass every record check and the critical-coach review with no open
    safety, requirement or correctness finding (committed a593fdf).
- [x] Stage 7: acceptance audit (its rounds below; the exit line follows them).
  - [x] Audit (wf_8cf36773-d3d): all 912 requirements checked with evidence, every not-met row confirmed by a second
    auditor: 796 met, 116 not met (23 wait on the live check, 26 on finishing steps, 7 on owner decisions, 60 gaps);
    statuses merged into docs/REQUIREMENTS.md (c574c53). Scans: unfinished work, real data, live-status pass with
    minor findings; paths has minor findings (Git for Windows in tests, UTF-16 key file, no Linux run).
  - [x] Fixes round 1 (wf_287fb71a-5cc): gaps fixed by owner (committed 0c09b31); evidence runs p10 pasted key, p11
    German with repeated skips, natural-language trigger evaluation all pass; re-audit merged: 840 met, 71 not met,
    1 unverifiable (2505161). Decisions D-087 to D-097; owner answers in D-096.
  - [x] Live check, API part (owner-consented 2026-12-07): 20 requests to one test folder and routine; results in
    PLATFORM-FACTS (fix round 2). Waiting on the owner: the app checks (5.1 items 5, 8, 10) and deleting the test folder
    and routine in the app.
  - [x] Fixes round 2 (wf_8e7d898a-5ef): D-091 to D-097 and D-088 wiring, focus volume, live facts in PLATFORM-FACTS;
    re-audit merged: 861 met, 50 not met, 1 unverifiable (committed 3a005bc). Decisions D-098 to D-100.
  - [x] Final round (wf_137333b4-9ed): P1S-01 safety wording and follow-ups, generator residuals, suite, all 11 personas
    re-run with final coach reviews, bounded fix rounds (stage7-last, stage7-micro), re-audits merged.
  - [x] Finishing round (2026-12-08): PLATFORM-FACTS 5.4 local checks (all but CC-WIN-1) and the Linux container run;
    generator focus fixes for R-06-047 and R-06-048 (D-137); owner answers D-138 (R-06-009 accepted as disclosed,
    R-06-004 lean focus kept at 0.75, D-018 kept, push after the final review, made a pull request by D-140); final re-audit of 47 rows
    merged, then a re-audit of the 19 rows this round touched; step-by-step fresh clone of cbdedb6 (FINAL-REPORT item 1).
    The Hevy Developer Terms question (R-02-045) stays with the owner (FINAL-REPORT, For the owner).
  - §12 item 7 key scan, 2026-12-02 (owner supplied the test key in chat; the lead wrote it to a scratch pattern file,
    never on a command line, then deleted it): `git grep -F -f <pattern>` over the tracked tree, every one of 38
    commits and all commit messages, plus untracked non-ignored files: 0 matches; the only copy is the git-ignored
    `.secrets/hevy.env`. Re-run at the end of Stage 7.
- [x] Stage 7: acceptance audit. Exit met: every requirement has a status and evidence in REQUIREMENTS.md, and
  FINAL-REPORT lists each row not met with its reason.
- [~] Live check (gate 5): API part done 2026-12-07 with the owner's consent; app part waits for the owner.
- [x] Finishing: `docs/FINAL-REPORT.md` (the §12 evidence); the pull request to origin (D-140) waits for the final
  independent review.

## Running

- Sessions ended again (2026-11-24, 2026-11-25). Resume is positional: a workflow whose agents run in dependency
  order loses its cache after the first unfinished call, so engine work continues in a fresh continuation script
  built from the journal instead of a resume; linear workflows are resumed.
- Done: `wf_61583db5-8d2` stage2-close (see Stage 2 above).
- Running: `wf_137333b4-9ed` stage7-final (task wffmi1h2c). The project `.claude/settings.json` is drafted in
  `.tmp/stage5/settings.json` (validated against the hooks docs; hook pipe-tested) and installed in the finishing step (D-050). Next: stage4e (S4-16 CLI and hook, S4-19 e2e and persona
  tests, full-suite loop) in parallel with Stage 5 (skills, settings, README, CLAUDE.md).
- Done: `wf_af74c343-117` stage3b-slices. Running: `wf_0817b67f-962` stage3c-db-close (task wofia0uhz).
- Done: `wf_4733d463-ef8` stage4b2-engine-continue (see Stage 4 above).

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

## Follow-ups handed back by agents

F-1 to F-7 are done (each checked against the tree on 2026-12-05); F-8 was done on 2026-12-08 (below).

- F-1 done (S4-09, S4-08, DESIGN 6b): the engineering rules key `time.carrySecPerMetre` (s/m, kind G, default 1) is in
  DESIGN 6b and 8.1 change 93, `schemas/rules.schema.json`, RULE_KEYS in `engine/rules/load.mjs`,
  `test/fixtures/engine/rules-defaults.json` and `data/rules.json`; `test/unit/time.test.mjs` times a distance carry
  with it.
- F-2 done (S4-02 to S4-03, safety): `engine/hevy/client.mjs` builds the request headers as a plain object inside its
  own try, with no `Headers` constructor, so an invalid character in the key cannot surface the value.
- F-3 done (S4-01, S4-17): DESIGN.md 4.1 gives `resolveInput`'s base folder and `withLock`'s clock, and 8.1 change 117
  records the exit codes 5.1 lacked and the fake's control names (12.1).
- F-4 done (S4-17 to S4-16): the e2e harness sets the engine's test clock `GYM_PLANNER_NOW` (`engine/main.mjs`) to the
  fake's clock (`test/e2e/build-harness.test.mjs`), and `engine/commands/_hevy.mjs` refuses or checks `HEVY_BASE_URL`
  before the key is read.
- F-5 done another way (S4-17 to S4-19): instead of a larger committed fixture, the persona driver lists every
  database-mapped built-in template on the fake (`extraTemplates`, `test/personas/driver/run.mjs`); each persona
  record's `run.json` shows catalog mode `database` with 199 built-ins listed.
- F-6 done (S3-01, S3-03): `test/db/taxonomy.test.mjs` compares the shipped taxonomy with the design tables (F-6a), and
  the "missing lazily loaded module never passes" test in `test/db/report.test.mjs` runs instead of skipping (F-6b).
- F-7 done (S3-12): the manifest holds real releases (1.0.0, then 1.1.0 in Stage 7), each with its content hash, and
  194 releasedIds; the 0.1.0 placeholder is gone.
- F-8 done 2026-12-08 (R-11-025): in a `node:22` container (Debian 12, arm64, Node.js 22.23.5), in a git clone of
  1ac6987, `npm test` 10445/10445 (0 skipped), `npm run demo:build` 16/16 and `npm run demo:recalc` 6/6, each exit 0
  (PLATFORM-FACTS 5.4). The other 5.4 local checks ran the same day; only the Windows one (CC-WIN-1) waits.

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
