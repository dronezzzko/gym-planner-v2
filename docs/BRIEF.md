# Hevy gym planner: build brief

An exercise database plus two Claude Code skills, `build-plan` and `recalculate-plan`.

In this brief, "I" and "me" mean the project owner who commissioned the build, "the user" means a lifter who runs the finished skills, and "you" means whoever is doing the work.

## §1 Mission

Build a project that turns a person's goals, constraints and Hevy training history into a personal gym plan that lives in their Hevy app, and keeps that plan current as they train. It has three parts:

1. **Exercise database:** comprehensive, science-backed and injury-resilient, mapped to Hevy's exercise library.
2. **`build-plan`** (Claude Code skill): interviews the user, builds a personal plan, calculates starting weights from their Hevy workout history, and saves the plan to Hevy and locally.
3. **`recalculate-plan`** (Claude Code skill): can be run at any time. It reads the user's Hevy workout history and updates the weights, targets and notes of a plan created with `build-plan`, in Hevy and locally.

**Users and success.** The people who run these skills are lifters of every level, and most are not developers. Success means they finish the conversation with a plan they can start in Hevy at their next session: one that fits their time, equipment and injuries, progresses sensibly, and reads as if a careful, evidence-based coach wrote it for them.

**Priority order.** When requirements pull against each other, resolve them in this order: (1) safety, (2) the user's hard constraints (injuries, time cap, training days, equipment), (3) adherence and stated preferences, (4) theoretical optimality. Prefer simple, proven programming over cleverness. The best plan is the one the user actually follows.

**Out of scope:** nutrition or supplement plans; medical or rehab programming; creating or editing logged workouts in Hevy (history is read-only); multi-user or OAuth apps; any UI beyond the Claude Code conversation.

## §2 Principles that bind all work

- **Deterministic work in code, judgement in the skills.** API calls, history parsing, load maths, rounding, volume counting, time estimates, validation and diffs belong in tested scripts. The skills (Claude) run the conversation, make exercise-selection judgements, handle free-text preferences and explain the result. Their output must pass the validator before anything is saved. Scripts hand the skills compact summaries and filtered shortlists; the whole database or raw workout history never goes into the conversation.
- **Never fabricate** citations, expert attributions, API behaviour or test results. Label anything unverified as unverified.
- **Reality beats this brief.** §4 lists platform facts checked on 2026-11-20. Hevy says it makes no guarantees about the stability of its API, and Claude Code changes quickly, so confirm those facts against the live docs before designing. Where reality differs, follow reality and tell me what changed.
- **Whose decision.** Mine: anything that writes to my Hevy account, changes to scope or to the two skill names, and trade-offs between conflicting requirements. Yours: tech stack, file formats, architecture and exact thresholds; choose them and document the choice. Resolve minor ambiguities with a reasonable default and document it; ask me only for essential missing information.
- **My data.** Never commit my real training data; fixtures must be synthetic or anonymised. Key handling is in §10.
- **Complete work only.** Deliver a fully implemented and tested solution with no TODOs, stubs, placeholder implementations or unimplemented functionality, and do not claim completion while required work remains.

## §3 Evidence policy

The database and the plans must be grounded in (a) reliable research and (b) the publicly stated recommendations and the top-tier and upper-tier exercise selections of Eric Helms (3D Muscle Journey / 3DMJ), Layne Norton (BioLayne), Jeff Nippard and Jeff Cavaliere (ATHLEAN-X).

- **Hierarchy.** Systematic reviews, meta-analyses and position stands built on longitudinal training studies > individual controlled trials > acute, EMG or mechanistic studies > expert opinion. Record a confidence level with every recommendation and flag preprints as preprints.
- **Use each expert for what they are strongest at.** Helms: the priority order of programming variables (adherence first), volume, intensity and frequency guidance, RPE/RIR autoregulation, progression by training age. Nippard: exercise tier rankings and technique standards; his stated tier criteria are high tension in the stretched position, feels good and pain-free, and simple to progress. Norton: critical appraisal of evidence, strength-focused programming, and a load-management view of training around pain. Cavaliere: the physical-therapist lens, meaning joint-friendly variations, form cues, and shoulder and hip accessory work.
- **Disagreement.** When they disagree with each other or with the research, the higher-quality evidence wins. Keep the dissenting view as a note instead of deleting it. An expert's "never do this exercise" becomes a caution tag with a rationale and a confidence level, not an automatic ban, unless the evidence supports a ban.
- **Attribution integrity.** Attribute a recommendation to a named person only if you can link to where they said it; otherwise label it as general evidence-based practice. Open every source and check that it supports the claim it is attached to. Summarise in your own words. Do not copy paid programs, book content or long passages.
- **Cite at the right level.** Direct evidence rarely exists per exercise. Cite the principle (for example, loading a muscle at long lengths) and show how the entry follows from it, instead of hunting for a paper per exercise.
- **Anchors to start from** (verify, then extend): the ACSM 2026 position stand on resistance training prescription; Pelland et al. on weekly volume and frequency, including fractional set counting; Robinson et al. 2024 on proximity to failure; Singer et al. 2024 on rest intervals; Wolf et al. 2023 on range of motion and long muscle lengths; Keogh & Winwood 2017 on injury epidemiology in weight-training sports.

## §4 Platform facts (checked 2026-11-20; re-verify)

### Hevy

- **Docs:** `https://developers.hevy.com/docs`. This is Hevy's new developer portal, a JavaScript app; `https://api.hevyapp.com/docs` redirects to it. Check the portal for current authentication rules and rate limits (the OpenAPI document states no rate limits). If you cannot render the portal, ask me to export what you need instead of guessing.
- **Access:** base URL `https://api.hevyapp.com`, header `api-key: <key>`. Personal keys are created in the Hevy web app at `https://hevy.com/settings?developer` and require Hevy Pro. The portal also offers OAuth clients for multi-user products; that is out of scope. If personal API keys have been retired by the time you build, stop and tell me.
- **A Hevy "routine" is one workout session, not a whole program.** A plan with N distinct sessions is N routines grouped in one routine folder: create the folder (`POST /v1/routine_folders`), then one routine per session (`POST /v1/routines`) with its `folder_id`.
- **Routine payload:** `title`, `folder_id`, `notes`, and `exercises[]`, each with `exercise_template_id`, `superset_id`, `rest_seconds`, `notes` and `sets[]`. Each set has `type` (`warmup`, `normal`, `failure` or `dropset`), `weight_kg`, `reps`, `rep_range` (`start`, `end`), `duration_seconds` and `distance_meters`. Routine sets have no RPE or RIR field, so effort targets go in the notes.
- **Updates:** treat `PUT /v1/routines/{routineId}` as a full replacement, always send the complete routine, and confirm that behaviour in testing.
- **There are no delete endpoints** for routines, folders, exercise templates or workouts. Nothing you create can be removed through the API. So: dry run by default, explicit confirmation before every write, update existing routines in place, and never create throwaway objects in a real account.
- **Reads:** `GET /v1/user/info` (includes `weight_unit`, kg or lbs, and `is_pro`); `GET /v1/workouts` (at most 10 per page), `GET /v1/workouts/count`, and `GET /v1/workouts/events` with `since` as a change feed for incremental sync; `GET /v1/exercise_history/{exerciseTemplateId}` with optional `start_date` and `end_date`; `GET /v1/routines` and `GET /v1/routine_folders` (at most 10 per page); `GET /v1/exercise_templates` (at most 100 per page); `GET /v1/body_measurements` (includes `weight_kg`). Workouts carry `routine_id`, `start_time` and `end_time`; logged sets carry `rpe` when the user records it.
- **Exercise templates** expose `id`, `title`, `type` (for example `weight_reps`, `bodyweight_reps`, `bodyweight_assisted_reps`, `duration`), `primary_muscle_group`, `secondary_muscle_groups`, `equipment` and `is_custom`. Hevy's taxonomy is coarse: a single "shoulders" muscle group, and no separate equipment category for cables or Smith machines. The database needs a finer taxonomy mapped onto Hevy's. Built-in template ids appear to be shared across accounts and custom ones are per user; verify this.
- **Units:** all weights are stored in kilograms, whatever the user's display unit.
- **Limits:** 150 sets per routine. Custom exercises can be created (`POST /v1/exercise_templates`) but not deleted, so prefer built-in templates and create a custom one only with the user's consent.
- **Hevy rewrites routines by itself.** After a workout, Hevy by default overwrites the routine's stored weight and reps with what was just logged (the "Update Routine Values" toggle on the save-workout screen). Exercises with a rep range are exempt: their routine values are not auto-updated. Structural changes made during a workout (reordering, adding or removing exercises or sets) trigger an "Update Routine" or "Keep Original Routine" choice. Design for this on purpose: putting `rep_range` on working sets keeps the plan's targets stable between recalculations, and reconciliation must never mistake Hevy's automatic updates for deliberate edits. Confirm the behaviour in the live check.
- **Notes:** routine exercise notes are shown with the exercise every time the routine is used and are private to the user. That makes them the right home for coaching text.
- **Alternative access:** Hevy also runs an official OAuth-based MCP server (`https://mcp.hevy.com/docs`). Do not build on it, but mention it in the README as an option for people without an API key.

### Claude Code skills

- **Docs:** `https://code.claude.com/docs/en/skills` and `https://platform.claude.com/docs/en/agents-and-tools/agent-skills/best-practices`.
- A skill is a directory containing `SKILL.md` (YAML frontmatter plus instructions) and optional supporting files. Project skills live in `.claude/skills/<name>/SKILL.md`, and the directory name (or the `name` field) becomes the `/command`.
- Keep each `SKILL.md` under 500 lines. Move detail into reference files that are loaded on demand and into scripts that are executed, not read.
- The `description` decides when Claude loads the skill, so write it as what the skill does plus when to use it, with the key use case first: the skill listing truncates `description` plus `when_to_use` at 1,536 characters.
- `${CLAUDE_SKILL_DIR}` and `${CLAUDE_PROJECT_DIR}` are substituted inside the skill body; use them to call shared scripts.
- Run both skills in the main conversation (no `context: fork`): a forked skill does not see the conversation and cannot reliably interview the user.
- Once invoked, a skill's content stays in the conversation and is not re-read on later turns, and after context compaction only its first 5,000 tokens are re-attached. Write each skill body as standing instructions, and put the rules that must survive a long interview at the top: dry run by default, confirmation before every write, key masking and the safety rules.
- `allowed-tools` pre-approves tools only for the turn that invokes the skill; the grant clears on the user's next message. A multi-turn interview therefore needs another way to spare non-developers a permission prompt on every engine call, such as project permission rules. Decide and document it; keeping the command path that writes to Hevy outside any pre-approval is the safer default.
- Use the AskUserQuestion tool for structured questions: 1 to 4 questions per call, 2 to 4 options each, optional multi-select, and a free-text "Other" that is always available. Ask open questions in plain chat. Confirm the current limits.

## §5 Exercise database

**Scope.** Cover every major muscle group and movement pattern, with options across equipment (barbell, dumbbell, cable, machine, Smith machine, bodyweight, bands, kettlebell) and skill levels. Depth beats breadth: a well-curated set of roughly 150 to 250 entries with complete metadata is better than a thin dump of everything. Store it as versioned, human-reviewable data files, not buried in code.

**Each entry needs at least:**

- **Identity and mapping:** stable id, name, Hevy `exercise_template_id`, exact Hevy title and Hevy exercise type.
- **Anatomy and mechanics:** primary and secondary muscles at a finer grain than Hevy's (front, side and rear delts; lats versus upper back; and so on), movement pattern, bilateral or unilateral, and whether it loads the target muscle at long lengths.
- **Practicalities:** the specific equipment required, setup time, skill demand, stability, systemic fatigue cost, smallest practical load step, and whether taking it to failure is low-risk.
- **Rating:** a tier per goal (hypertrophy, strength) with a one-line rationale, a confidence level and sources, including expert attributions where verified.
- **Joint profile:** stress level per region (shoulder, elbow, wrist, neck, lower back, hip, knee, ankle) and cautions for common complaints: what to modify, what to avoid, and why.
- **Swaps:** an ordered list of substitutes that resolve to other entries, each tagged by reason (same stimulus with different equipment; joint-friendlier; home or minimal equipment; easier or harder).
- **Coaching:** setup, two to four execution cues, the range-of-motion standard, the most common error, default rep ranges, effort target and rest by goal, and the progression method.
- **A compact note template** for Hevy (§8).

**What "injury-resilient" means here.** Make it operational, not a slogan:

- Working premise, to verify and cite: most training injuries come from load-management errors, not from inherently dangerous exercises. Favour exercises that give a high stimulus for their joint and fatigue cost, are stable and easy to learn, can be loaded in small steps, and can be adjusted (grip, stance, range, handle) to stay pain-free.
- Every entry offers a joint-friendlier swap, and injury tags let the planner filter or modify exercises by the user's reported problem areas.
- The programming side is part of the definition too (§6): balanced work around each joint, controlled technique, a range of motion the user owns, conservative starting loads, gradual progression and easy weeks.

**Hevy mapping.** Resolve entries against the live catalog: fetch all templates with my key and match by id, then by exact title. At run time, sync the user's own catalog (built-in plus custom), cache it, and treat unresolved entries as unavailable. For exercises in the user's history that are not in the database, fall back to Hevy's own muscle and equipment metadata.

**Validation script** (must pass before release): the schema; every swap resolves; every muscle group and movement pattern has at least three options across at least two equipment classes, including one low-skill, joint-friendly option and one minimal-equipment option; every top-tier or upper-tier rating and every injury caution has a source; every note fits the length budget; every Hevy mapping is resolved or explicitly flagged.

## §6 Coaching rules (shared by both skills)

Keep these as documented defaults in one rules file with sources, so they can be tuned without touching code. Starting defaults, to verify and cite:

- **Volume.** Count hard sets per muscle per week fractionally (a direct set counts 1, an indirect set 0.5). Hypertrophy: roughly 10 to 20 for trained lifters; beginners start lower, at about 6 to 10. Focus muscles sit at the top of the band and maintenance muscles at the bottom. Strength: fewer, heavier sets on the main lifts.
- **Frequency.** Train each major muscle at least twice a week whenever the schedule allows, and warn the user when their chosen split gives only once.
- **Load and reps.** Strength work: mostly 1 to 6 reps at about 80% of 1RM or more. Hypertrophy work: mostly 5 to 15 reps, up to 30 for small isolation exercises.
- **Effort.** Hypertrophy sets end 0 to 3 reps from failure. Heavy compound lifts stay 1 to 3 reps short, and failure is reserved for low-risk isolation and machine work. Strength sets can stay further from failure. Beginners get conservative targets while they learn what "close to failure" feels like.
- **Rest.** About 2 to 3 minutes for compound lifts (3 to 5 for heavy strength sets) and 1 to 2 minutes for isolation work. Use antagonist or non-competing supersets when time is short.
- **Order and warm-up.** The priority and most demanding lifts go first, and the user's focus gets the freshest slot. Describe the warm-up in the routine note; if the user wants warm-up sets written into the routine, add ramp-up sets before the first heavy lift for each body region, typed as `warmup` so they are not counted as volume.
- **Balance.** Across the week, keep pushing and pulling volume comparable and knee-dominant and hip-dominant work comparable. Include direct work for commonly neglected areas (rear delts and upper back, hamstrings, calves, trunk) unless the user opts out, and do not let a focus area crowd out everything else.
- **Focus.** A muscle focus means more weekly volume and a better slot for that muscle. A performance focus (for example the bench press) means more frequent practice of that lift and its close variations plus targeted assistance, not only more sets.
- **Progression.** Double progression inside a rep range by default: reach the top of the range on all sets at the target effort, add the smallest available load, repeat. Where the smallest load step is a large relative jump (light dumbbell isolation work), widen the rep range before adding load. Simple linear loading for true beginners on main lifts; top-set and back-off or RPE-based loading for intermediate and advanced strength goals.
- **Recovery.** Reactive easy weeks when performance, pain or fatigue signals call for one, or planned roughly every 4 to 8 weeks for intermediate and advanced lifters. After a layoff, restart below previous loads and build back.
- **Experience.** Beginners get fewer, simpler and more stable exercises, lower volume and linear progression. Advanced lifters get more variation, autoregulation and volume only where it pays.
- **Goals.** "Mass" means a hypertrophy focus. "Strength" means main-lift specificity and heavy loading. "Lean" means keeping muscle while losing fat: keep loads heavy, hold volume at a recoverable level, never replace strength work with "toning" circuits, and say plainly that fat loss is driven by nutrition, which this tool does not plan. Multiple goals blend, for example heavy compound lifts first and hypertrophy work after.
- **Time budget.** Estimate each session's duration from warm-up, sets, rest and transitions, and keep it under the user's cap with a small margin. If the requested number of exercises cannot fit, say so and offer the trade-offs (supersets, fewer sets, fewer exercises). The time cap wins unless the user decides otherwise.
- **Full body every session** (when selected). Every session must train the whole body: a knee-dominant lower-body lift, a hip-dominant lower-body lift, an upper-body push and an upper-body pull, with the remaining slots rotating through shoulders, arms, calves and trunk so that nothing major goes untrained across any two consecutive sessions. Sessions are interchangeable and order-independent: if the user misses a day, the next session is still a complete full-body workout, and no muscle group is skipped or delayed. Vary exercises between sessions to spread joint stress. If the requested exercise count is too small to cover all four patterns, say so and propose the smallest count that does.
- **Injuries.** Work around them, never through them. Remove or modify aggravating patterns, choose the best-tolerated variation, lower the loads, and keep training everything that is unaffected. Do not diagnose and do not prescribe rehab.

## §7 `build-plan`

**Flow:** connect to Hevy → read profile and history → interview → build → validate → preview → confirm → save to Hevy and locally → hand over.

**Read first, then ask.** Pull the user's profile, workout history and body weight before the interview. Use them to pre-fill answers (units, typical days per week, session length, equipment actually used, favourite exercises, apparent training age) and present those as defaults to confirm. Do not ask for what the data already shows. If stated experience and the history disagree, use the more conservative of the two for loading and say why.

**Questionnaire.** A comprehensive walkthrough, but not an interrogation: every question must be able to change the plan. Ask in short topical batches, each question with a recommended default, a "not sure" path and a one-line explanation of any jargon. Use a knowledgeable, encouraging coach's tone, in the user's language.

Always ask, unless already confirmed from the data:

1. Training experience: beginner, intermediate, advanced, or returning after a break, each with a plain definition.
2. Goal, multiple selections allowed: lean, strength, mass.
3. Training days per week, and how reliable that schedule is.
4. Maximum session duration.
5. Number of exercises per session, or "you decide".
6. Focus on a specific muscle group or goal (for example arms, or maximising the bench press).
7. Any current injuries or pain: where, which movements aggravate it, and any restrictions from a professional. Add a short health screen (heart condition, chest pain or dizziness with exertion, pregnancy, recent surgery, medical advice to limit exercise).
8. Plan type: balanced (the planner picks the split that best fits the days available and keeps weekly work even across muscle groups), full body every session (rule in §6), upper/lower, push/pull/legs, or custom.
9. Equipment and location: commercial gym, home gym (what exactly) or limited equipment, plus the smallest plate and dumbbell steps available.
10. Exercises they love, dislike, or must include or exclude.

Ask only when useful: age range, sex, body weight if Hevy does not have it, sleep and stress, physical job, existing cardio, whether to write warm-up sets into the routines, whether supersets are acceptable.

Always finish with one open free-text question: anything else they want.

Summarise the profile back and get a confirmation before building.

**Building the plan.** A generator script produces a baseline plan from the confirmed profile, the database and the coaching rules, so results are reproducible and testable. The skill then adjusts that baseline for free-text preferences and nuance, and the validator (§11) has the final say. Explain the plan in plain language: the weekly structure, why these exercises, weekly sets per muscle, estimated session time and what was traded off.

**Starting weights.** Calculate them in code from the user's existing Hevy workout sessions:

- Estimate current strength per exercise from recent working sets: ignore warm-ups, weight recent sessions more heavily, use RPE when it was logged, treat sets above about 12 reps as less reliable, and guard against outliers and typos. Never require a 1RM test.
- Convert that estimate to a load for the prescribed rep range and effort target. Start slightly conservative, because the first week is calibration. Round down to a load the user can actually set up, in their own unit and equipment steps. The API stores kilograms, so a lifter who uses pounds must still see round pound values.
- No history for an exercise: estimate from a closely related lift with a wider safety margin and mark it low-confidence. No relevant history at all: leave the weight empty and put a first-session "find your working weight" instruction in the note; optionally ask for a few known lifts.
- Discount for a long gap since the exercise was last trained.
- Handle bodyweight, assisted and weighted-bodyweight exercises, per-dumbbell loads and unilateral work correctly.
- Show each starting weight with its basis and confidence before saving.

**Exercise notes.** For every exercise, write a clear, concise, compact description covering how to perform it, swap options and how to progress. Save it in the exercise notes in Hevy through the API and in the local copy. The format is in §8.

**Saving.** Preview everything first as a dry run. After explicit confirmation, create a routine folder named after the plan and one new routine per session, with rep ranges, set types, rest timers, supersets and notes. Record each id as soon as Hevy returns it, so an interrupted save can resume without creating duplicates, and read the routines back to verify them. Save locally a machine-readable plan file (profile, sessions, prescriptions, Hevy ids, progression state, generated notes, database and rules versions) and a readable Markdown version. If a plan with that name already exists, ask whether to replace it (by updating its routines in place), version it or rename it.

**Hand-over.** Tell the user where the plan is in Hevy, how to run a session, how progression works, when to run `recalculate-plan` (any time; every week or two is ideal) and the safety note. Suggest turning on RPE tracking in Hevy's settings, because it gives recalculation better data.

## §8 Hevy note format

Notes are read on a phone in the middle of a workout. Keep every exercise note inside a fixed budget (aim for 400 characters or fewer, and confirm Hevy's real limit and how much is visible before truncation) and in a fixed layout, so the user learns where to look:

```text
DO: 3 x 8-12, stop 1-2 reps before failure. Rest 2 min.
HOW: <setup>. <2-3 cues>.
PROGRESS: all sets at 12 -> add 2.5 kg, restart at 8.
SWAP: <option 1> / <joint-friendly option 2>
```

The routine-level note carries what applies to the whole session: plan name and version, the warm-up, the "missed a day? just do the next session" rule, and the stop rule for pain. Write notes in the user's language. `recalculate-plan` may refresh the DO and PROGRESS lines, but it must never silently overwrite text the user added to a note themselves; detect edits by comparing against the last generated note stored locally.

## §9 `recalculate-plan`

Purpose: the user can run this skill at any time and get an up-to-date plan in their Hevy app.

**Flow:** pick the plan → sync → reconcile → check in → recalculate → preview the diff → confirm → apply to Hevy and locally → summarise.

- **Pick the plan.** If more than one plan exists, ask which one to recalculate. If none exists, offer `build-plan`.
- **Sync.** Fetch workouts since the last run through the change feed, plus the current routines and profile. Match performed work to planned exercises by `routine_id` first, then by exercise wherever it was performed. Track which workouts have already been processed so progression is never applied twice. If there is nothing new, say so and change nothing unless the user asks.
- **Reconcile.** The user may have edited routines in the app (reordered or swapped exercises, changed sets, edited notes) or chosen "Update Routine" after a workout, and Hevy may have rewritten weight and reps by itself (§4). Detect drift between Hevy and the local copy, tell automatic updates apart from deliberate edits, treat deliberate edits as the user's intent, and ask when it is ambiguous. If a routine was deleted in Hevy, offer to recreate it.
- **Check in.** Ask the questions that could improve the recalculation, keeping them short, skippable and limited to what the data cannot show: new or changed pain or injuries; how recovery, sleep and energy have been; whether sessions felt too easy, about right or too hard; exercises they want swapped and why; changes to schedule, time, equipment or goals; the body-weight trend if the goal includes getting lean.
- **Recalculate** weights, rep targets, notes and, where warranted, sets and exercises, using the rule engine. Per exercise:
  - Top of the rep range reached on all sets at or under the target effort: add the smallest load step and reset the rep target toward the bottom of the range.
  - Within the range: keep the load and raise the rep target.
  - Below the range in consecutive sessions: reduce the load.
  - Stalled for several sessions: propose one change (rep range, variation, set count or an easy week) and give the reason.
  - Repeatedly skipped: ask why, then swap it, move it or drop it.
  - No RPE logged: infer effort from the rep drop-off across sets and from the check-in.
- **Across the plan:**
  - A broad drop in performance, or reports of poor recovery or pain: propose an easy week or a reduction, applied as a temporary state that the next run reverses.
  - Missed sessions, or sessions running over the time cap: propose restructuring to fit real life (fewer days, shorter sessions) without scolding.
  - Going well and recovering well: for mass goals, consider adding volume to focus muscles within the rule limits.
- **Preview.** Show a compact per-exercise diff (old → new, with the reason) and the note changes. Apply only after confirmation, and support a dry run.
- **Apply.** Update the existing routines in place through the API, read them back to verify, then update the local copy as a new version with a changelog. Keep earlier versions so any change can be rolled back. If a restructure leaves a routine redundant, the API cannot delete it: rename it as retired and tell the user to delete it in the app.

## §10 API key, privacy and safety

**API key.** The skills need the user's personal Hevy developer API key. Ask for it, and handle it like a password:

- Look for it in `HEVY_API_KEY`, then in a git-ignored local secrets file. Show the user how to create one (Hevy web app → Settings → Developer; requires Hevy Pro) and offer a way to store it themselves so that it never passes through the conversation.
- If the user prefers to paste the key into the chat, accept it. Afterwards, ask them to regenerate the key in Hevy's settings, and remind them that a stored copy then needs updating.
- Tell the user plainly what the key does: it gives read and write access to their Hevy data, it is sent only to `api.hevyapp.com`, and they can regenerate it at any time to replace the old one.
- Never write the key into plan files, notes, logs, command output, commits or error messages. Mask it everywhere.
- No key, no Pro subscription, or the API is unreachable: explain clearly, and offer a local-only mode that still builds the plan and saves it as files the user can enter into Hevy by hand.

**Privacy.** Training history, body measurements and injury information stay on the user's machine. Git-ignore plans, caches and secrets by default. No telemetry.

**Safety.** These skills give general fitness guidance, not medical advice. Say so once, briefly, without burying the user in disclaimers. If the health screen or the injury answers raise a flag, recommend clearance from a qualified professional and keep the plan conservative. Build in a simple pain rule (pain-free or mild, non-worsening discomfort is acceptable; sharp, increasing or lingering pain means stop and swap) and name the red flags that mean "see a professional". Take extra care with minors, pregnancy, older beginners and anyone returning from surgery.

## §11 Engineering and quality bar

- **Layout.** Skills in `.claude/skills/build-plan/` and `.claude/skills/recalculate-plan/`, each with a precise `description`, usable both as a slash command and from natural language. One shared engine (Hevy client, history analysis, load maths, rule engine, validator, diff) and one database, used by both skills and never duplicated. Plans in `plans/<plan-id>/`. A README covering setup, the API key, usage, limitations and how to tune the rules, and a short `CLAUDE.md` with the test and validation commands.
- **Runtime.** Pick one widely available runtime with zero or minimal dependencies that works on macOS, Linux and Windows. State the prerequisites and fail with a clear message when they are missing.
- **Hevy client.** One module owns all API access: pagination, local caching with incremental sync, timeouts, and polite retry with backoff on rate limiting and transient errors for reads only (never blindly retry a write; check what happened first). Translate Hevy's errors into plain language: invalid key, Pro required, routine or custom-exercise limit exceeded, routine not found.
- **Plan validator** (blocks saving). Every exercise resolves to a Hevy template; injury exclusions are honoured; session time is within the cap; the exercise count is as agreed; weekly sets per muscle sit within the profile's band, with no major muscle at zero unless the user excluded it; push/pull and knee/hip balance is within tolerance; the full-body rule holds when selected; no routine exceeds 150 sets; notes are within budget; loads are round numbers in the user's unit.
- **Tests.** Unit tests for the maths and the rules: strength estimates, rounding in kg and lb, progression decisions, time budget, volume counting, full-body coverage, drift detection and idempotent re-runs. Fixture-based tests for the client and for end-to-end dry runs that assert the exact request payloads without calling Hevy.
- **Persona runs.** Dry-run the full flow for at least these, and review each plan against the coaching rules as a critical coach would: (1) a beginner with no history, 3 days, 45 minutes, full body; (2) an intermediate with rich history, mass plus strength, bench focus, a cranky shoulder, 4 days; (3) an advanced lifter, lean, 5 to 6 days, knee pain; (4) a pounds user with a home gym of dumbbells and a bench, 30 minutes; (5) someone returning after a long layoff, 2 days a week. Then simulate several weeks of logged workouts for each (progress, a stall, missed sessions, in-app edits) and run `recalculate-plan`.
- **Live check.** With my consent, create at most one clearly labelled test folder and routine in my account, verify the round trip (including how `rep_range`, empty weights and long notes behave), and tell me to delete them in the app, because the API cannot.

## §12 Definition of done

The build is done when all of these hold, each shown by evidence (the command run and its output, or the file and line), not by assertion:

1. **Fresh clone.** From a fresh clone, with only the stated runtime prerequisites and a Hevy API key, both skills run end to end. Prove it by cloning into a temporary directory and following the README alone: setup, database validation, the test suite, a fixture-backed dry run of each skill, and local-only mode with no key.
2. **Database.** The validation script (§5) exits 0.
3. **Tests.** The full suite (§11) exits 0, including the end-to-end dry runs that assert exact request payloads.
4. **Personas.** Every persona build and every multi-week recalculation scenario (§11) passes the plan validator and the critical-coach review with no open requirement, correctness or safety finding.
5. **Requirements.** Every requirement in this brief is met, with evidence, or is explicitly listed as not met with the reason.
6. **Nothing unfinished.** No TODOs, stubs, placeholder implementations or unimplemented functionality in code, data, skills or docs.
7. **Nothing leaked.** No API key and no real training data in the working tree or the git history; plans, caches and secrets are git-ignored.
8. **Honest live status.** Each §4 fact is marked confirmed live, confirmed from the docs, or pending; the live check (§11) is either done with my consent or reported as pending.
9. **Final report** delivered: what you built, what is verified against the live API and what only against fixtures, where you deviated from this brief and why, known limitations, and the three most valuable next improvements.
