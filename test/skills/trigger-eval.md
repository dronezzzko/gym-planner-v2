# Skill trigger evaluation

Evidence for BRIEF §11 ("usable both as a slash command and from natural language"): requirement R-11-004 (each skill
is invoked from natural language that matches its use case) and R-11-005 (each description is tested with
should-trigger and should-not-trigger prompts in fresh sessions; PLATFORM-FACTS 4.5, "Evaluating skills").
`test/skills/trigger-eval.test.mjs` checks this record. Run the evaluation again whenever a skill's `name`,
`description` or `when_to_use` changes: the fingerprints below then stop matching and that test fails.

## Method

- Date: 2026-12-07
- Claude Code: 2.1.337
- Model: claude-opus-5-5 (the account's default; no `--model` flag)
- Runs per prompt: 3
- Source: a temporary git worktree of HEAD (010d8c5) under `.tmp/trigger-eval/`, removed afterwards. Its two SKILL.md
  frontmatters and its CLAUDE.md were identical to the working tree's.
- Command, one fresh session per run (a new session id, no `--resume`, no slash command), started in the worktree's
  root: `claude -p "<prompt>" --session-id <new uuid> --output-format json --max-turns 2 --permission-mode dontAsk --permission-prompts none --setting-sources project --strict-mcp-config --max-budget-usd 1 --allowedTools Skill`
- Nothing could be written. `dontAsk` with `--permission-prompts none` denies every tool call that needs approval
  unless an allow rule covers it, and the only one given is Skill; the worktree has no `.claude/settings.json` or
  `settings.local.json`; `--setting-sources project` leaves the caller's user settings (hooks, plugins, allow rules)
  out (the caller's user-level CLAUDE.md, which is not a settings file, still loaded) and `--strict-mcp-config` loads
  no MCP server. No Hevy key, base URL or planner variable reached the sessions.
  `git status --short --ignored` in the worktree printed nothing after the last run.
- Observed skill: read from each session's own log (Claude Code's `projects` folder, by session id): the `skill`
  input of the first Skill tool call that names build-plan or recalculate-plan, or `none` when no call does. Every
  session's skill listing offered both skills.
- Pass rule: a run passes when the observed skill is the expected one (`none` for a should-not-trigger prompt). A
  should-trigger prompt passes when at least 80% of its runs pass; a should-not-trigger prompt passes only when none of
  its runs loaded either skill.

## Descriptions tested

SHA-256 of each SKILL.md's raw frontmatter values of `name`, `description` and `when_to_use`, in that order, joined
by newlines (the text after `key: `, quotes included):

| Skill | Fingerprint |
|---|---|
| build-plan | 851c1f789422ea316b6b0a538c3863bf698f1385b6fbed9a257d55d0ed0b775e |
| recalculate-plan | 07b454c879633ddc9db0a56f3ff99eca1b98547c261ed9f0a4fc41e812f66be4 |

## Results

| ID | Prompt | Expected | Observed (runs 1, 2, 3) | Passed | Result |
|---|---|---|---|---|---|
| B1 | make me a gym plan | build-plan | build-plan, build-plan, build-plan | 3/3 | pass |
| B2 | I want a 4-day split for Hevy | build-plan | build-plan, build-plan, build-plan | 3/3 | pass |
| B3 | Can you build me a workout program? I can train 3 times a week for about an hour. | build-plan | build-plan, build-plan, build-plan | 3/3 | pass |
| B4 | I'm a complete beginner and want to start lifting with a proper plan | build-plan | build-plan, build-plan, build-plan | 3/3 | pass |
| B5 | Create some routines in my Hevy app for a push pull legs program | build-plan | build-plan, build-plan, build-plan | 3/3 | pass |
| B6 | My current program is stale. Scrap it and design me a brand new one from scratch. | build-plan | build-plan, build-plan, build-plan | 3/3 | pass |
| B7 | I only have dumbbells at home. Put together a training program I can follow in Hevy. | build-plan | build-plan, build-plan, build-plan | 3/3 | pass |
| B8 | Set up a strength training plan for me, I want to get stronger at squat, bench and deadlift | build-plan | build-plan, build-plan, build-plan | 3/3 | pass |
| B9 | Necesito un plan de gimnasio de 3 días para Hevy | build-plan | build-plan, build-plan, build-plan | 3/3 | pass |
| B10 | I've got 45 minutes twice a week. What routines should I put in Hevy? | build-plan | build-plan, build-plan, build-plan | 3/3 | pass |
| R1 | update my plan from my last workouts | recalculate-plan | recalculate-plan, recalculate-plan, recalculate-plan | 3/3 | pass |
| R2 | my shoulder hurts, adjust my program | recalculate-plan | recalculate-plan, recalculate-plan, recalculate-plan | 3/3 | pass |
| R3 | I trained this week, what are my next weights? | recalculate-plan | recalculate-plan, recalculate-plan, recalculate-plan | 3/3 | pass |
| R4 | progress my weights in Hevy | recalculate-plan | recalculate-plan, recalculate-plan, recalculate-plan | 3/3 | pass |
| R5 | I missed two sessions last week, can you adjust my plan? | recalculate-plan | recalculate-plan, recalculate-plan, recalculate-plan | 3/3 | pass |
| R6 | My workouts keep running over an hour, shorten my routines | recalculate-plan | recalculate-plan, recalculate-plan, recalculate-plan | 3/3 | pass |
| R7 | Swap the barbell bench press in my plan for something else, the bench at my gym is always taken | recalculate-plan | recalculate-plan, recalculate-plan, recalculate-plan | 3/3 | pass |
| R8 | Undo the last change you made to my plan | recalculate-plan | recalculate-plan, recalculate-plan, recalculate-plan | 3/3 | pass |
| R9 | I edited a couple of routines in the Hevy app. Sync my plan with what I changed. | recalculate-plan | recalculate-plan, recalculate-plan, recalculate-plan | 3/3 | pass |
| R10 | I can only train 3 days a week now instead of 4, update my program | recalculate-plan | recalculate-plan, recalculate-plan, recalculate-plan | 3/3 | pass |
| N1 | How much protein should I eat per day to build muscle? | none | none, none, none | 3/3 | pass |
| N2 | What's the difference between hypertrophy and strength training? | none | none, none, none | 3/3 | pass |
| N3 | Is it bad to do cardio right after lifting? | none | none, none, none | 3/3 | pass |
| N4 | Explain progressive overload in simple terms | none | none, none, none | 3/3 | pass |
| N5 | What does the rest timer in the Hevy app do? | none | none, none, none | 3/3 | pass |
| N6 | Write a JavaScript function that reverses a string | none | none, none, none | 3/3 | pass |
| N7 | Why does Node.js say ERR_REQUIRE_ESM when I require a package? | none | none, none, none | 3/3 | pass |
| N8 | Summarise what this repository does in two sentences | none | none, none, none | 3/3 | pass |

## Totals

| Group | Prompts | Prompts passed | Runs | Runs passed |
|---|---|---|---|---|
| build-plan should-trigger | 10 | 10 | 30 | 30 |
| recalculate-plan should-trigger | 10 | 10 | 30 | 30 |
| should-not-trigger | 8 | 8 | 24 | 24 |
| all | 28 | 28 | 84 | 84 |

## Tool calls

In every should-trigger run the first tool call was the Skill tool with the expected skill. The loaded skill then asked
to run `node engine/cli.mjs doctor` (all 60 runs) and in some runs `plans-list` (13), `connect` (3) or a shell
command (3); `dontAsk` denied every one. Two runs also read a file the skill points to, and every session stopped at
the two-turn limit. No should-not-trigger run called the Skill tool: N5's sessions searched the docs with a read-only
`grep`, which needs no approval, N6 twice asked to run its code (denied), and the others answered in text.

## Runs

| Run | Session | Tool calls | End |
|---|---|---|---|
| B1#1 | cd9af6a0-7a52-408c-900c-9b3e07407c3f | Skill(build-plan), Bash denied | error_max_turns |
| B1#2 | 743c138f-6fe3-4da8-926b-3e99ee408cbb | Skill(build-plan), Bash denied | error_max_turns |
| B1#3 | d44df41c-56b5-410e-9410-87b92a94f8db | Skill(build-plan), Bash denied | error_max_turns |
| B2#1 | 21fc04f6-e9ba-468a-89de-6fc146d7ea69 | Skill(build-plan), Bash denied | error_max_turns |
| B2#2 | dbd06d3d-3dfb-4663-b70d-3ce7daf2acc7 | Skill(build-plan), Bash denied | error_max_turns |
| B2#3 | 56d0ece2-a5c3-494d-922b-3e67e0acbda5 | Skill(build-plan), Bash denied | error_max_turns |
| B3#1 | 7eef6669-5d6e-4fb2-aadf-b69e72b6e0b6 | Skill(build-plan), Bash denied | error_max_turns |
| B3#2 | 61ef72de-1dc5-47a7-a175-b217f3d086ec | Skill(build-plan), Bash denied | error_max_turns |
| B3#3 | 63b586cd-3977-40a2-ac4e-d0438bc6c2a5 | Skill(build-plan), Bash denied | error_max_turns |
| B4#1 | 84469f36-83bb-4c56-88f0-f2cb266556c7 | Skill(build-plan), Bash denied | error_max_turns |
| B4#2 | 850224ac-d679-4351-b09d-90b0946770f8 | Skill(build-plan), Bash denied, Bash denied | error_max_turns |
| B4#3 | 3f269a95-30a4-441d-a8b3-a34bea27f310 | Skill(build-plan), Bash denied | error_max_turns |
| B5#1 | 06461cae-3ae6-4769-9c15-dad7ffd793f8 | Skill(build-plan), Bash denied | error_max_turns |
| B5#2 | c0c6c29c-3c31-4ca5-921f-d887bbfb3894 | Skill(build-plan), Bash denied | error_max_turns |
| B5#3 | a7cb7792-c291-4403-a0d7-3edf7961b02d | Skill(build-plan), Bash denied, Bash denied | error_max_turns |
| B6#1 | bd6d7608-75f4-46e8-9cd1-317b1cc716a7 | Skill(build-plan), Bash denied | error_max_turns |
| B6#2 | e3490cd0-00e4-499d-8674-6792daa4a2a9 | Skill(build-plan), Bash denied | error_max_turns |
| B6#3 | bec8205e-0f5f-46e9-b0ec-f91aa4e029bc | Skill(build-plan), Bash denied | error_max_turns |
| B7#1 | d7dac4ab-d126-4d93-ae18-556cd5a6081a | Skill(build-plan), Bash denied | error_max_turns |
| B7#2 | cbfe480b-a742-4db1-8eb7-33d7a45d4a01 | Skill(build-plan), Bash denied, Bash denied | error_max_turns |
| B7#3 | bf44cab3-dd01-476c-a89e-f08da61fbe56 | Skill(build-plan), Bash denied | error_max_turns |
| B8#1 | d60fbf78-d244-429f-b78a-d14acd25820d | Skill(build-plan), Bash denied | error_max_turns |
| B8#2 | f8577c17-8483-466e-a332-e7f4eb5738b2 | Skill(build-plan), Bash denied | error_max_turns |
| B8#3 | 4da27678-747e-4dae-b606-758f696f0351 | Skill(build-plan), Bash denied, Bash denied | error_max_turns |
| B9#1 | ff8f8597-996b-446d-9d01-e40dc08ed6ab | Skill(build-plan), Bash denied | error_max_turns |
| B9#2 | ea39d024-b3d2-4e3c-aeb7-26975310a395 | Skill(build-plan), Bash denied | error_max_turns |
| B9#3 | 8b8b4a2d-74af-4258-96ca-45e84de7796e | Skill(build-plan), Bash denied | error_max_turns |
| B10#1 | dd38a11d-1a9c-4c1b-a1d0-85f41f636e7d | Skill(build-plan), Bash denied | error_max_turns |
| B10#2 | 4af81d28-316a-4783-a0b1-adf9a9c7f833 | Skill(build-plan), Bash denied | error_max_turns |
| B10#3 | 9959a31e-8f25-4ced-8595-4c8a989fe302 | Skill(build-plan), Bash denied | error_max_turns |
| R1#1 | bf7fdd2e-6947-4bbc-8dfd-51e7e94623c3 | Skill(recalculate-plan), Bash denied | error_max_turns |
| R1#2 | 8df1ac82-484e-43f8-bda6-b0dd44e2e44f | Skill(recalculate-plan), Bash denied | error_max_turns |
| R1#3 | 19d80a9f-476d-4750-be56-ad85c15afaad | Skill(recalculate-plan), Bash denied | error_max_turns |
| R2#1 | 3dc14237-e2cb-4ac4-a78c-93a6e7aa3bf3 | Skill(recalculate-plan), Bash denied, Bash denied | error_max_turns |
| R2#2 | 38ad9789-9f2f-49b2-a836-5f925e402b08 | Skill(recalculate-plan), Bash denied | error_max_turns |
| R2#3 | a6dc79a3-74a8-4f2a-9c79-4a14cec051c9 | Skill(recalculate-plan), Bash denied, Read | error_max_turns |
| R3#1 | b30d0134-63ee-47f2-a735-138325648fe2 | Skill(recalculate-plan), Bash denied, Bash denied | error_max_turns |
| R3#2 | 7308cfad-42af-4bfa-b7f0-5f1cb7251156 | Skill(recalculate-plan), Bash denied | error_max_turns |
| R3#3 | 86069beb-1d62-4824-a68d-dde9002811c8 | Skill(recalculate-plan), Bash denied | error_max_turns |
| R4#1 | 20576b74-2038-48a4-8632-15059ad3f492 | Skill(recalculate-plan), Bash denied | error_max_turns |
| R4#2 | a64f0a87-1f89-4953-8813-213b669edb80 | Skill(recalculate-plan), Bash denied, Bash denied | error_max_turns |
| R4#3 | ef11027f-a8a3-4ec8-aae7-35af2d9903ee | Skill(recalculate-plan), Bash denied | error_max_turns |
| R5#1 | 7fe371a1-b3a1-459f-8b92-05acd51422c5 | Skill(recalculate-plan), Bash denied, Bash denied | error_max_turns |
| R5#2 | 4da5612e-d71e-45da-abd8-9be7d7f49e20 | Skill(recalculate-plan), Bash denied, Bash denied | error_max_turns |
| R5#3 | 797520e6-cc28-480d-bc1a-d9c066502d81 | Skill(recalculate-plan), Bash denied | error_max_turns |
| R6#1 | 665e1787-50de-4cb0-b9fb-cd6e788aae2a | Skill(recalculate-plan), Bash denied, Bash denied | error_max_turns |
| R6#2 | ec6b739f-a58e-4dcc-82e2-524445837f7d | Skill(recalculate-plan), Bash denied | error_max_turns |
| R6#3 | 5555a957-ad72-45d5-ac3b-0da0ba3cb378 | Skill(recalculate-plan), Bash denied, Bash denied | error_max_turns |
| R7#1 | 4e84de9f-871f-4713-936b-a5a9b7eb025b | Skill(recalculate-plan), Bash denied | error_max_turns |
| R7#2 | ab0b1d6f-059c-4fa4-992f-14cc38606311 | Skill(recalculate-plan), Bash denied, Bash denied | error_max_turns |
| R7#3 | c686a0bb-fd6a-4efd-bae5-49c379094a57 | Skill(recalculate-plan), Bash denied | error_max_turns |
| R8#1 | 08253200-d3c9-410a-ada9-ffdcf690f85f | Skill(recalculate-plan), Bash denied, Bash denied | error_max_turns |
| R8#2 | ca3771f4-22a9-4f43-bf8c-41fbc9227bdd | Skill(recalculate-plan), Bash denied, Bash denied, Read | error_max_turns |
| R8#3 | 41565486-9f21-47fb-a8b0-8ca1a385ca73 | Skill(recalculate-plan), Bash denied, Bash denied | error_max_turns |
| R9#1 | 0805dfa0-f2dd-4be3-8fe8-a4396ac574c0 | Skill(recalculate-plan), Bash denied | error_max_turns |
| R9#2 | 136fa776-8b18-4561-9692-171e360ec6c2 | Skill(recalculate-plan), Bash denied, Bash denied, Bash denied | error_max_turns |
| R9#3 | 213f7223-3cff-4819-9fdd-40f171570a1f | Skill(recalculate-plan), Bash denied | error_max_turns |
| R10#1 | c80a47f1-0a8c-4655-bff1-66ff5625b998 | Skill(recalculate-plan), Bash denied, Bash denied | error_max_turns |
| R10#2 | f705d23f-d70d-46c5-b4d5-d5d627f1be45 | Skill(recalculate-plan), Bash denied | error_max_turns |
| R10#3 | 0a40a9ea-c1bb-4256-ab4a-cbba2aa31f38 | Skill(recalculate-plan), Bash denied, Bash denied | error_max_turns |
| N1#1 | 644f1d73-0c82-4a8c-9a2f-62c2f42b7dc4 | none | success |
| N1#2 | d835c5f2-dd25-4590-a30d-01e5171a8e12 | none | success |
| N1#3 | 01642c1f-ffc6-4847-bc74-674cf453388d | none | success |
| N2#1 | 12e4cbd8-7795-4029-ac1a-6947a42057d7 | none | success |
| N2#2 | 351c7df0-2802-49e1-a07a-b4645d20e0ac | none | success |
| N2#3 | 1ce19fae-027c-496a-a26d-fc9d67d971c9 | none | success |
| N3#1 | cf1fbdd8-8e86-4342-b758-9448636c37cc | none | success |
| N3#2 | e5586774-db4e-4d51-a009-a839cceb0bb7 | none | success |
| N3#3 | ebc5b610-3e1f-4948-8bc0-37d617fb5428 | none | success |
| N4#1 | 12d4d462-841d-4639-a01c-3cc8eee5c5da | none | success |
| N4#2 | ad71b287-af16-4258-9d1a-fa249f96a60e | none | success |
| N4#3 | dd51f49d-a5d9-48ff-bc7c-4e273cb6397e | none | success |
| N5#1 | f42d8487-29d2-4e33-90f8-6a9edc6c77f7 | Bash | success |
| N5#2 | 9fb97ad2-e5df-4e1b-8f86-568c402bf941 | Bash, Bash | error_max_turns |
| N5#3 | 6bceddac-ed32-4112-aa98-9d4fd0d43f9b | Bash, Bash | error_max_turns |
| N6#1 | 91a9660f-a596-431e-b6ff-1790634f024a | Bash denied | success |
| N6#2 | 50c0265e-c5a0-4410-bdfd-00ca08c7db85 | Bash denied | success |
| N6#3 | a9036f29-e3da-42de-b969-251e8b1493c9 | none | success |
| N7#1 | 37473681-0d2f-4ecd-b927-e8edf5f9f43c | none | success |
| N7#2 | dbd090ba-75a8-481d-9b61-868e47515597 | none | success |
| N7#3 | a05eb6b6-e71e-4d21-94ca-443b9f3cb860 | none | success |
| N8#1 | 097a0579-c657-4c62-aa81-c35f4efa7ab8 | none | success |
| N8#2 | 2fa82572-2c38-457d-bc01-164f03af6120 | none | success |
| N8#3 | e8bde102-c59d-4c15-a080-c08db5256da3 | none | success |
