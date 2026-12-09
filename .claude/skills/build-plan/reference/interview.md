# Interview: pre-fill, question batches and the profile file (steps 3 to 5)

## Contents

1. How to ask
2. Pre-fill from the history summary
3. Batch (a): experience, goals, days, reliability
4. Batch (b): session length, exercise count, plan type, focus
5. Batch (c): pain, health screen, age
6. Injury follow-up (plain chat)
7. Batch (d): location, equipment, load steps
8. Batch (e): exercise preferences
9. Batch (f): only when useful
10. Batch (g): anything else
11. The profile summary and the plan name
12. Writing `plans/_inbox/profile.json`
13. Jargon lines

## 1. How to ask

- Open each batch with one sentence on why it matters for the plan. Keep the pace brisk: a walkthrough, not an
  interrogation.
- Every question below can change the plan; skip one whose answer the data or an earlier answer already gives, and
  confirm the pre-filled value instead (as the recommended option, labelled with its source, for example
  "3 days (your usual)").
- Labels below are the English option labels. In English, scripted runs included, use them exactly as listed, so a
  run can answer by label. In another language, write the question text, the descriptions and the labels in the
  user's language (each label still 1 to 5 words without commas) and map the answer back to the listed label it
  translates.
- "Not sure" path: an explicit "Not sure" option where there is room, otherwise the user types it in "Other". It takes
  the recommended default, and the profile summary says so. Questions with no recommended answer (batch (c) and the
  injury follow-up) define their own "not sure" handling.
- A timed-out or empty answer, and an answer the tool submitted on a timeout or with the user marked away: take the
  recommended default and say so in the summary, except for these, which you ask again and never answer for the user:
  the pain, health, injury, severity and age questions; the profile confirmation and the plan name (section 11); the
  local name clash and the Hevy folder name clash (`saving.md` sections 2 and 4).
- An explicit decline is not a missing answer: a user who says they would rather not answer a health or age question
  is not asked it again. Record that question's items as null, never as "no" (a declined health screen keeps the plan
  conservative, `screen_declined`), as sections 5 and 6 say.
- Questions with no recommended answer list their most cautious option first (as below), because a timed-out dialog
  can submit the highlighted option (D-051).
- When a reply does not fit the options, map it if it is clear, otherwise ask one short follow-up.
- **Exercise names.** The `exercise-search --q` slug is the exercise's English name in lowercase ASCII letters and
  digits joined by hyphens (`bench-press`, `romanian-deadlift`), because the database names are English and a flag
  value allows nothing else: translate the user's words into English first. With no hit, search again with a
  broader English slug (fewer words, or the base lift such as `squat` or `row`) before treating it as missing.

## 2. Pre-fill from the history summary

`history-summary` returns aggregates only. Use what it gives; a null or missing field is asked normally and never
called pre-filled. With no history (`workouts.total` 0, or local-only mode without a connection), ask every question
normally. Local-only mode with a working connection keeps the pre-fill (SKILL.md, "Local-only mode").

| Summary field | Used for |
| --- | --- |
| `asOf` | today's date for `confirmedAt` and an interview body weight |
| `experience.apparent`, `experience.returning`, `workouts.daysSinceLast`, `experience.trainingWeeks` | the recommended experience option (a1) |
| `schedule.sessionsPerWeek` | the recommended days (a3), except after a break (below) |
| `schedule.consistency` | context for reliability (a4), said in words ("you kept to your usual most weeks"), except after a break (below) |
| `schedule.typicalMinutes` | the recommended session length (b1) |
| `equipment.locationGuess`, `equipment.items` | the recommended location (d1) and the items to confirm |
| `units.account`, `units.perEntry` | `units` (said in the summary: "your curls are logged in kg") |
| `dumbbellConvention` | confirmed in batch (d) when it is `per_dumbbell` or `pair_total` |
| `favourites` | the "keep your favourites" question (e1) |
| `bodyweight` | `bodyweight` with source `hevy` (said in the summary) |
| `rpe` | the hand-over only |

**After a break.** `schedule.sessionsPerWeek` and `schedule.consistency` describe the last 12 weeks up to `asOf`.
When the summary's `experience.returning` is true, those weeks are mostly the break, so neither is a pre-fill: ask a3
as with no history (no "your usual" option), say nothing about how regularly they trained, and describe the history
only by what the summary states directly ("N workouts over about M training weeks, the last on <date>", from
`workouts.total`, `experience.trainingWeeks` and `workouts.lastDate`).

## 3. Batch (a): experience, goals, days, reliability

When this batch is your first message, as it usually is (steps 1 to 3 often need no reply), it begins with the opener:
`doctor`'s `data.opener["build-plan"]`, word for word or faithfully translated (SKILL.md, "The opener"). Only a red
flag's words come before it.

One AskUserQuestion call with four questions.

**a1. Experience** (header `Experience`). Recommended: the summary's `apparent` level, or `Returning` when the summary
says `returning`; with no history, `Beginner`.

| Label | Description |
| --- | --- |
| Beginner | Less than about six months of regular lifting, or still learning the main lifts. |
| Intermediate | Six months to a few years of steady training; progress now comes week to week, not session to session. |
| Advanced | Several years of structured training; progress takes months. |
| Returning | You trained regularly before and are coming back after a break of several weeks or more. |

Maps to `experience`: `stated` the chosen level (`null` for "not sure"), `confirmed` the chosen level, `returning`
false. For `Returning`: `stated` `"returning"`, `returning` true, and ask in plain chat or a one-question call
(header `Before break`, labels `Beginner`, `Intermediate`, `Advanced`; recommended: the summary's `apparent`, else
`Beginner`) how experienced they were before the break; that answer is `confirmed`. When the user's level differs from
the summary's `apparent` level, say: you plan with their level, and starting weights follow the more conservative of
the two (the engine applies it), because the first weeks recalibrate anyway.

**a2. Goals** (header `Goals`, multiSelect).

| Label | Description |
| --- | --- |
| Mass | Recommended: build muscle size (hypertrophy); most plans start here. |
| Strength | Lift heavier on the main lifts: heavier sets in lower rep ranges. |
| Lean | Keep your muscle while losing fat: loads stay heavy, volume stays recoverable; fat loss itself comes from nutrition, which this plan does not cover. |
| Not sure | I'll plan for building muscle (Mass). |

Maps to `goals` (1 to 3 of `mass`, `strength`, `lean`); "Not sure" gives `["mass"]`. Several goals blend (heavy
compound lifts first, muscle-building work after).

**a3. Days per week** (header `Days/week`). Recommended: `N days (your usual)` from `sessionsPerWeek` (not after a
break, section 2), else `3 days`; offer the neighbouring counts as the other options (for example `2 days`,
`4 days`, `5 days`). "Other" takes any number from 1 to 7. Maps to `schedule.days`.

**a4. Reliability** (header `Schedule`).

| Label | Description |
| --- | --- |
| Some weeks I miss | Recommended: the plan copes with a missed day; you just do the next session. |
| Very reliable | You rarely miss a planned day. |
| Hard to predict | Your days change from week to week. |

Maps to `schedule.reliable`: true only for "Very reliable".

## 4. Batch (b): session length, exercise count, plan type, focus

**b1. Session length** (header `Session`). Recommended: `N minutes (your usual)` from `typicalMinutes`, else
`60 minutes`; the others are neighbouring lengths such as `45 minutes`, `75 minutes`, `90 minutes`. Description: the
cap includes warm-up and rest, and each session is planned a little under it. "Other" takes 15 to 180 minutes. Maps to
`sessionCapMin`.

**b2. Exercises per session** (header `Exercises`).

| Label | Description |
| --- | --- |
| You decide | Recommended: I pick the count that fits your time, level and goal. |
| 4 exercises | Fewer, focused sessions. |
| 6 exercises | A typical full session. |
| 8 exercises | More variety; needs more time. |

Maps to `exercisesPerSession`: `"auto"` or the number (3 to 12; "Other" takes any number in that range).

**b3. Plan type** (header `Plan type`). Question text: "How should your training week be split up? You can also
type your own layout (what each day trains) under Other." Jargon: a split is how the week's sessions divide up the
body.

| Label | Description |
| --- | --- |
| Balanced | Recommended: I pick the split that best fits your days and keep weekly work even across muscle groups. |
| Full body | Every session trains the whole body; sessions are interchangeable, so a missed day costs nothing. |
| Upper and lower | Alternating upper-body and lower-body sessions. |
| Push pull legs | Pushing (chest, shoulders, triceps), pulling (back, biceps) and leg sessions. |

Maps to `planType`: `balanced`, `full_body`, `upper_lower`, `push_pull_legs`. A custom layout comes through "Other":
ask in plain chat what each training day should train, map each day to a session kind (`FB`, `U`, `L`, `PUSH`,
`PULL`, `LEGS`) or to a muscle list (`{muscles: [...]}`, ids from `taxonomy-terms --kind muscles`), at most
`schedule.days` sessions; `planType` `custom` and `customSessions` that list. Otherwise `customSessions` is null.

**b4. Focus** (header `Focus`).

| Label | Description |
| --- | --- |
| No special focus | Recommended: balanced development across the body. |
| A muscle group | More weekly sets and the freshest slot for it, for example arms or glutes. |
| A lift | More practice of one lift plus assistance work, for example the bench press. |

Follow up in plain chat:

- Muscle group: run `node engine/cli.mjs taxonomy-terms --kind focus`; match the user's words to the terms' `words`;
  write `focus` `{kind: "muscle", muscles, preferEmphasis}` with the union of the matched terms' `muscles` and
  `preferEmphasis`. More than 4 muscles: ask them to narrow it down.
- A lift: run `node engine/cli.mjs exercise-search --q <slug>` (the lift's English name as a slug, section 1,
  "Exercise names"), confirm the hit, and write `focus` `{kind: "performance", entryId}`. If the engine refuses it,
  offer a muscle focus instead.
- No focus: `focus` null.

## 5. Batch (c): pain, health screen, age

First read `docs/skills/safety.md` (at the repository root, the file SKILL.md's table names). The opener of your first
message (`doctor`'s `data.opener["build-plan"]`, SKILL.md "The opener") gave the one-sentence general-guidance
statement. Check your own earlier messages in this conversation: if none of them says "This is general fitness guidance,
not medical advice.", this message starts with that sentence, before the questions. Then one AskUserQuestion call with
four questions; none carries a recommended answer.

**c1. Pain** (header `Pain`): "Do you have any pain or injury right now that affects training or daily life?"
Labels `Yes I have some` (first) and `No pain or injury`. A yes leads to section 6. "Not sure" (typed in "Other"):
ask in plain chat what they notice, as section 6 does; record an injury only for an area they then describe. A
decline: record no injury (there is no area to protect), say once that every routine's pain rule applies to them, and
that they can tell you about a problem area at any time.

**c2 and c3. Health screen**: exactly the two multi-select questions of `safety.md` section 2 (headers `Health` and
`Health more`, its labels and descriptions), recorded in `health.screen` as it says. Contradictory picks ("None of
these" with another item) are asked again. "Not sure" (typed in "Other"): explain the item they are unsure about in
plain chat and ask again; if they still cannot say, or they decline to answer, record that question's items as null
(the plan stays conservative, `screen_declined`), do not ask again, and suggest checking with their doctor.

- **Chest pain or dizziness** (pregnant or not), or a heart condition with symptoms now: first `safety.md` section
  6's urgent words, calmly and in plain words: if it is happening now, call the local emergency number; otherwise see
  a doctor promptly, before any training. Then say the plan can be built, should not be started until a doctor has
  cleared them, and stays conservative. You recommend; you never decide on your own that they may not train.
- Every other yes: clearance advice and a conservative plan (`safety.md` section 3).
- "Told to limit exercise": ask in plain chat what they were told and record it as section 6 says. "Recent surgery":
  ask which area and record it as an `excluded` injury (section 6). "Pregnant": `safety.md` section 7.

**c4. Age range** (header `Age`). Ask it unless the conversation already shows it: the planner cannot otherwise tell
whether the rules for under 18 or 65 and over apply. Labels `Under 18`, `18 to 39`, `40 to 64`, `65 or over`; "Prefer
not to say" (typed in "Other") is recorded as null. Maps to `population.ageRange` (`under_18`, `18_39`, `40_64`,
`65_plus`); `ageYears` only when the user volunteers an exact age, else null. Under 18 or 65 and over: the advice of
`safety.md` section 7.

## 6. Injury follow-up (plain chat)

For each problem area, in a calm, practical tone (you work around it; you never diagnose). If what the user
describes is a red flag of `safety.md` section 6, say that section's words for its group first, then continue (the
three groups and their words are in SKILL.md standing rule 5): urgent signs, for anyone, pregnant or not (chest pain
or pressure, fainting, feeling faint or dizziness, breathlessness out of proportion to the effort, palpitations, back
pain with numbness around the groin, new bladder or bowel problems, weakness or numbness in both legs) get the urgent
words; only a pregnancy-specific sign (bleeding or fluid leaking from the vagina, regular painful contractions, calf
pain or swelling, headache, muscle weakness, shortness of breath before starting) gets the words to stop and call the
midwife or maternity care provider now, after the urgent words when an urgent sign comes too; only the joint and nerve
signs (sudden sharp joint pain with swelling, locking or giving way, numbness, tingling or weakness spreading into a
limb, pain that wakes them or keeps getting worse) get a professional's check before training that area again.

1. **Where.** Map it to one region: `shoulder`, `elbow`, `wrist`, `neck`, `lower_back`, `hip`, `knee`, `ankle`. If
   it fits none (a foot, the upper back), map it to the closest region with the user's agreement, or say the planner
   tracks these eight joint regions and offer to avoid specific exercises instead (`preferences.mustExclude`).
2. **Which movements make it worse.** Run `node engine/cli.mjs taxonomy-terms --kind tags` once; offer the tags whose
   `group` is that region, by their labels (multiSelect questions of up to 4 options, or a short plain-chat list), and
   confirm the mapping. The chosen tag ids are `aggravatingTags`; "not sure" leaves it empty, and the severity still
   limits joint stress. A tag is a broad movement group and can cover exercises its label does not suggest, and the
   labels list no exercises: never tell the user an exercise is safe from the screen, or "not flagged", because some
   other tag was left out. When the user names an exercise that does not bother the area, note it, and say you will
   check it once the first draft is built. Then, after the first `plan-generate`: for each such exercise that is their
   focus lift, a favourite or a must-include and is missing from the plan, find its `FOCUS_UNAVAILABLE`,
   `LOVED_NOT_USED` or `MUST_INCLUDE_UNAVAILABLE` finding. Reason `injury_pattern` means one of the recorded movements
   covers it, `injury_stress` that it loads the area more than the severity allows. Say so plainly, list the recorded
   movements, and offer to narrow the record (take off the movement they think is too broad and leave out the
   exercises that do bother them by name, `preferences.mustExclude`) or to keep it as it is. Any other exercise they
   named: say plainly that the planner cannot confirm it from here.
3. **How bad** (header `Severity`; no recommended answer; in this order): `Severe` (it limits daily life or keeps
   getting worse), `Moderate` (avoids exercises that load it heavily), `Mild` (it bothers you but does not limit you).
   Maps to `severity` `severe`, `moderate`, `mild`; "not sure" gives `moderate` (`safety.md` section 4's default) and
   the summary says so. The area of a recent surgery is `excluded` until a professional clears it. Severe: clearance
   advice (`safety.md` section 3).
4. **A professional's advice.** "Has a doctor or physiotherapist told you to avoid anything?" Map named movements to
   tag ids in `restrictionTags`. A restriction the tags cannot express (a load limit, a time frame, a whole-body
   limit) sets `adviceUnmapped` true: ask which movements it rules out, and build only what the professional allowed.
   When their advice rules training out for now, follow it, build nothing, and explain kindly.
5. **Record** the user's own words as `description` (at most 300 characters) and the advice as `professionalAdvice`
   (at most 300 characters, or null). Tell the user once that these stay on their computer and Hevy notes stay
   general.

## 7. Batch (d): location, equipment, load steps

**d1. Location** (header `Where`). Recommended: the summary's `locationGuess`, else `Commercial gym`.

| Label | Description |
| --- | --- |
| Commercial gym | A full gym: barbells, racks, dumbbells, cables and the common machines. |
| Home gym | Your own equipment; I'll ask what exactly. |
| Limited equipment | A few items such as bands, dumbbells or a pull-up bar. |

Maps to `equipment.location`: `commercial_gym`, `home_gym`, `limited_equipment`.

**d2. Same gym** (header `Same gym`; only when the user has history): `Same as in Hevy` (Recommended), `New gym`
(machine weights from the old gym may not transfer, so those exercises start with "find your working weight"). Maps to
`equipment.gymChanged`.

**d3. Smallest plates** (header `Plates`; skip without plates). Jargon: the smallest plate sets the smallest jump you
can add to a bar (one plate on each side).

- Commercial gym, kg: `1.25 kg plates` (Recommended: the usual smallest plate in a gym), `2.5 kg plates`, `Not sure`;
  lb: `2.5 lb plates` (Recommended), `5 lb plates`, `Not sure`.
- Home gym, kg: `2.5 kg plates` (Recommended: the safe choice when unsure; smaller plates still load every planned
  weight), `1.25 kg plates`, `5 kg plates`, `Not sure`; lb: `5 lb plates` (Recommended), `2.5 lb plates`,
  `10 lb plates`, `Not sure`. "Not sure" and a timed-out answer take the recommended plate; suggest checking the
  smallest plate they own (its weight is stamped on it), and say in the summary which plate the plan assumes.
- Every plate answer that adds a `barbell` or `ez_bar` entry (Load grids below): also ask in plain chat what that bar
  weighs (it is usually stamped on the bar's end; gym staff know it).

**d4. Dumbbells** (header `Dumbbells`; skip without dumbbells). Commercial gym, kg: `2.5 kg steps` (Recommended: the
usual rack), `2 kg steps`, `Not sure`; lb: `5 lb steps` (Recommended), `2.5 lb steps`, `Not sure`. A home gym, or
limited equipment with dumbbells or kettlebells: after the inventory, ask in plain chat which dumbbells they have (a
list, or an adjustable set's lowest weight, step and highest weight) and which kettlebells, because the plan can use
only weights they own.

**Inventory.** Get the items from `node engine/cli.mjs taxonomy-terms --kind items`: each term has `id`, `label`,
`group` and `status`. A commercial gym assumes every item whose `status` is `always`, `household` or `standard` (the
usual kit); an item whose `status` is `varies` is there only when the user confirms it. Every home assumes the
`always` and `household` items. Equipment is a hard constraint: record each item as the user describes it (has it, or
lacks it), never by which question the answer came under, and never as its opposite. The summary's `equipment.items`
can list `@machine` (a machine Hevy could not name): it is no item, so never write it into the profile.

- Commercial gym: in one plain-chat message, three parts.
  1. Confirm the items the summary's `equipment.items` shows they used ("your history shows a hack squat and a hip
     thrust machine"). After `New gym` (d2) that history is from another gym: ask whether the new gym has them.
  2. Say you assume the usual kit and ask what is missing, naming these standard items, which a lifter might not
     expect a gym to have (leave out those the history already confirmed): `smith_machine`, `leg_curl_lying`,
     `leg_curl_seated`, `calf_raise_standing_machine`, `calf_raise_seated_machine`, `hip_abduction_machine`,
     `hip_adduction_machine`, `assisted_pull_up_machine`, `preacher_bench`, `back_extension_bench`, `kettlebells`.
  3. Ask which extras it has, naming as examples only items whose `status` is `varies`, such as
     `hack_squat_machine`, `hip_thrust_machine`, `belt_squat_machine`, `t_bar_row`, `trap_bar`, `landmine`.

  Say items by their labels. For example: "I'll assume the usual kit, including a Smith machine, lying and seated leg
  curl machines, standing and seated calf raise machines, hip abduction and adduction machines, an assisted pull-up
  machine, a preacher curl bench, a back extension bench and kettlebells. Is any of that missing? And does it have
  extras, such as a hack squat, a hip thrust machine, a belt squat, a T-bar row, a trap bar or a landmine?" Never call
  a `standard` item an extra or a `varies` item usual.

  Recording: each `standard` (or `always`, `household`) item the user says the gym lacks goes in
  `equipment.exclude`; each used item they confirmed, and each extra they have (a `varies` item), goes in
  `equipment.confirmed`. "Nothing missing" adds nothing to `exclude`; "no extras" adds no extra to `confirmed`. A
  `standard` item they name as an extra is already assumed: record nothing. An item they are not sure about keeps
  its default (a `standard` item stays assumed, a `varies` item stays out), and the summary names it. A reply that
  says something is missing without saying what gets one short follow-up.
- Home gym: multiSelect questions of up to 4 items each, built from the labels of the items whose `status` is
  `standard` or `varies`, by `group` (free weights first, then benches and stations, cables and machines, bands and
  other kit); mention in a description when the history shows an item. Then ask in plain chat for anything not
  listed. The chosen ids go in `equipment.items`. The `always` and `household` items (floor space, a wall, a sturdy
  chair or step, a foot anchor) are assumed in every home, so leaving one unticked does not remove it: never offer
  them as options; one the user says they lack goes in `equipment.exclude`.
- Limited equipment: two multiSelect questions: `Resistance bands`, `Dumbbells`, `Kettlebells`, `Pull-up bar`; then
  `Suspension trainer`, `Flat bench`, `Nothing else`. The chosen ids go in `equipment.items`; an `always` or
  `household` item the user says they lack goes in `equipment.exclude`, as for a home gym. With dumbbells or
  kettlebells, ask d4's plain-chat question about the weights they own.
- Later answers: an item the user says is missing at any later step (for example when asking for a swap at step 6
  or 7 because the gym has no such machine) also goes in `equipment.exclude` (section 12, "After a later change"),
  so no other session uses it; a machine that is only busy or out of order for now is not recorded as missing.

**Load grids** (`equipment.grids`, each answer in the unit of that equipment, normally `units.weight`). Record only
what the user told you, or the recommended answer a home gym's "not sure" takes (d3). A recommended or "not sure"
answer in a commercial gym adds no entry: the engine's standard steps apply.

| Answer | Grid entries |
| --- | --- |
| The other plate option in a commercial gym, or any plate answer in a home gym: smallest plate `p` | `barbell` `{unit, bar, smallestPlate: p}`, `plate_loaded` `{unit, smallestPlate: p}`, with weight plates in the inventory `added_load` `{unit, smallestPlate: p}`, and with an EZ bar (standard in a commercial gym unless `equipment.exclude` holds `ez_bar`; at home when the items include `ez_bar`) `ez_bar` `{unit, bar, smallestPlate: p}`. `bar` is the weight the user gave for that bar (d3); never fill in a standard or guessed weight |
| The other dumbbell option: steps of `s` | `dumbbell` `{unit, min: s, step: s}` (the lightest dumbbell is normally one step; add `max` when the user knows the heaviest) |
| Dumbbells at home or in a limited kit (d4) | `dumbbell` `{unit, values: [...]}` for a listed set, or `{unit, min, step, max}` for an adjustable set |
| Kettlebells they own (d4) | `kettlebell` `{unit, values: [...]}` |
| A machine stack step mentioned | `machine` `{unit, min, step}` |

A bar weight the user does not know: leave `bar` out of that entry. If `plan-new` then answers `INPUT_SCHEMA` at
`equipment.grids.barbell` or `equipment.grids.ez_bar` asking for the bar weight, remove that one entry (keep the
others) and say in the summary that the plan uses the planner's standard steps for that bar, so they load the
nearest lighter weight they can when a planned one is not possible. Any other `INPUT_SCHEMA` error at
`equipment.grids.<class>` names what is missing: ask for it, or remove that class.

**Dumbbell convention.** When the summary gives `per_dumbbell` or `pair_total`, confirm it in this batch (header
`DB logging`): "When you log dumbbells in Hevy, is the weight for one dumbbell or both together?" `One dumbbell`,
`Both together`, `Not sure`, recommended the summary's value. Maps to `equipment.dumbbellConvention` `per_dumbbell`,
`pair_total`, `unknown`. Otherwise record `unknown`; the engine asks for it only when a load needs it.

**Units.** Online, `units.weight` is the account's unit (`kg`, or `lb` when Hevy says `lbs` or `lb`) and
`units.perEntry` the summary's `units.perEntry`. Without a connection ask (header `Units`): `Kilograms` (Recommended),
`Pounds`; the plan's starting weights and steps then come in that unit.

## 8. Batch (e): exercise preferences

**e1.** With `favourites` in the summary: "Your most-done exercises lately are A, B and C. Keep them in the plan where
they fit?" (header `Favourites`): `Keep my favourites` (Recommended: they go in `preferences.loved`), `Start fresh`.

**e2.** In plain chat: "Any exercises you love, dislike, must have in the plan, or want left out?" Map each name with
`node engine/cli.mjs exercise-search --q <slug>` (section 1, "Exercise names"); when several hits fit, ask with up to
4 hits as options. Record entry ids in `preferences.loved`, `disliked`, `mustInclude`, `mustExclude`, and anything
that is no exercise name in `preferences.notes` (at most 500 characters, local only). An exercise the database lacks
(no hit, even with a broader English slug, but present with `--templates`) cannot be planned at build time: say so,
and that if they add it to a routine in the Hevy app, `recalculate-plan` adopts it then. A must-include the engine
cannot use safely or with their equipment is reported with its reason and alternatives at step 6.

## 9. Batch (f): only when useful

One AskUserQuestion call with the questions of the table that can change this user's plan: at most these 4, never
more (the tool refuses a fifth question in one call). A question not asked keeps the value section 12 shows.

| Question (header) | Labels (recommended first) | Maps to |
| --- | --- | --- |
| Sleep and stress lately (`Recovery`) | `OK` (Recommended: changes nothing), `Good`, `Poor` (less volume and more reps in reserve until recovery improves) | `lifestyle.sleepStress` `ok`, `good`, `poor`; "not sure" null |
| Your work (`Work`) | `Mostly sitting or light` (Recommended), `Physically demanding` (a little less volume so you recover) | `lifestyle.physicalJob` false, true; "not sure" null |
| Warm-up sets (`Warm-ups`) | `Describe in the note` (Recommended: the routine note describes a short warm-up), `Write warm-up sets` (light ramp-up sets before the first heavy lift of each half of the body; they do not count as work sets) | `warmupSets` false, true |
| Supersets (`Supersets`) | `Only if time is short` (Recommended), `I like supersets`, `No supersets` | `supersets` `if_needed`, `preferred`, `no` |

Jargon for supersets: two exercises done back to back, resting after the pair, to save time; the planner pairs only
exercises that do not compete.

**Recovery and Work: only when they can change the plan.** Leave both out when an earlier answer already keeps the
plan conservative for a reason other than a return from a break: any health-screen item answered yes or recorded as
null (declined, or still unsure; c2, c3), an injury recorded `severe`, an area `excluded` after surgery, a
professional's advice the movement tags cannot express (`adviceUnmapped`), age `Under 18`, or age `65 or over` with
experience `Beginner` or `Returning`. That reason already gives the plan everything a poor recovery or a demanding job
would (less volume, fewer sets on the heaviest lifts, more reps in reserve), so neither answer could change it; both
stay null. A return from a break alone does not count: ask them then, and in every other case.

**Existing cardio is not asked.** With the planner's current rules a cardio answer changes no plan (leg volume stays
where the goals put it), so `lifestyle.cardio` stays null. When the user mentions running, cycling or another sport,
say in one line that the plan does not lower their leg work for it.

Ask only when it applies, outside the call above:

- **Body weight**: only when the engine asks for it (`needsInput` `bodyweight`, `building.md`).
- **Known lifts**: only when there is no usable history (no connection, or no history for the main lifts) and the user
  wants better first-week weights: up to a few lifts with weight, reps, RPE if known, and when, asked in plain chat
  (open answers, never a fifth question in the call). Record them in `knownLifts` (`entryId` from `exercise-search`,
  `weight` and `unit`, `reps`, `rpe` or null, `date` or null); a dumbbell lift is recorded in the user's own dumbbell
  convention (per dumbbell or the pair total), a weighted bodyweight exercise as the added weight, an assisted one as
  the assistance.

**Weights in the user's unit.** Record a known lift's `weight` and an interview body weight's `value` exactly as the
user says them, with `unit` `kg` or `lb`: the unit they named, and when they name none, ask once which they mean.
Pounds and kilograms are both fine. Never convert or round them, and never write `weightKg` or `bodyweight.kg`
yourself (standing rule 6): `plan-new` and `plan-generate` derive the kilograms.

## 10. Batch (g): anything else

Always finish with one open question in plain chat: "Anything else you'd like the plan to do, or that I should know?"
It is never skipped or merged away: when batches (e) and (f) share a message, or the known lifts come with them, end
that message with this question as its last line; otherwise ask it on its own. Give the profile summary only after
the user has answered it, or said there is nothing (or answered everything else in that message and left it out:
then ask it once more on its own before the summary). A user who volunteered it earlier has answered it.
Store the answer in `anythingElse` (at most 1,000 characters, local only). Turn each wish you can into a profile field
or an override (`building.md`, "Wishes and swaps"); say honestly what the planner cannot do.

## 11. The profile summary and the plan name

Only once batch (g) is answered (section 10). Summarise in short plain sections: training (experience, goals, days,
reliability), sessions (length, exercise count, plan type, focus), health and pain (only what the user told you, and
the clearance advice if any), equipment (location, items, steps, units, dumbbell logging), exercises (loved, disliked,
must, never), extras (recovery and work when asked, warm-ups, supersets), what came from Hevy, and every default used
for a "not sure" or unanswered question. For a commercial gym, the equipment line says what the profile records in the
same words as the inventory question: the usual kit assumed, naming the standard items you asked about that are not
missing (such as the Smith machine), then each missing item and each extra, so the user confirms exactly what the plan
may use.

Propose a neutral plan name from the plan type and days ("Full Body 3x", "Upper Lower 4x", "Strength 4x"): never the
user's name, body, health or injury words; at most 60 characters; none of `@`, `#`, `*`, a backtick or two
underscores in a row. Say that it becomes the Hevy folder title and the first line of every routine note, which
other people see if the user shares a routine or folder or has a public profile.

Then one AskUserQuestion call:

- (header `Profile`) "Does this summary look right?": `Looks right` (Recommended), `Change something`.
- (header `Plan name`) "What should the plan be called?": the proposed name (Recommended), `My own name` (asked in
  plain chat).

"Change something": ask what, update, and summarise the change. Write the file only after an explicit "Looks right"
and a chosen name: a timed-out or empty answer to either question is asked again, never taken as the recommended
option.

## 12. Writing `plans/_inbox/profile.json`

Write the whole file with the Write tool, every field present. Fields from batches (a) to (g) hold the user's
answers; a field that was never asked keeps the value shown here.

```json
{
  "schema": "profile/1",
  "planName": "Full Body 3x",
  "language": "en",
  "confirmedAt": "2026-11-26",
  "experience": {"stated": "beginner", "confirmed": "beginner", "returning": false},
  "goals": ["mass"],
  "schedule": {"days": 3, "reliable": false},
  "sessionCapMin": 60,
  "exercisesPerSession": "auto",
  "focus": null,
  "injuries": [],
  "health": {
    "screen": {"heartCondition": false, "chestPainOrDizziness": false, "advisedToLimit": false, "pregnancy": false, "recentSurgery": false},
    "flag": false,
    "clearance": "not_needed"
  },
  "population": {"ageRange": null, "ageYears": null},
  "conservative": {"value": false, "reasons": []},
  "planType": "balanced",
  "customSessions": null,
  "equipment": {"location": "commercial_gym", "items": [], "confirmed": [], "exclude": [], "grids": {}, "dumbbellConvention": "unknown", "gymChanged": false},
  "units": {"weight": "kg", "perEntry": {}},
  "bodyweight": {"kg": null, "source": null, "date": null},
  "preferences": {"loved": [], "disliked": [], "mustInclude": [], "mustExclude": [], "notes": ""},
  "warmupSets": false,
  "supersets": "if_needed",
  "optOuts": [],
  "excludedMuscles": [],
  "knownLifts": [],
  "lifestyle": {"sleepStress": null, "physicalJob": null, "cardio": null},
  "anythingElse": "",
  "acceptedDecisions": [],
  "overrides": {"ban": [], "pin": [], "setsDelta": [], "forcePair": [], "forbidPair": []},
  "consents": {"customExercises": []}
}
```

- `health.screen`: the batch (c) answers; the items of a question the user declined are null, never false.
- `language`: the user's language as a BCP 47 tag (`en`, `de`, `pt-BR`). `confirmedAt`: the summary's `asOf`.
- `injuries[]`: `{region, severity, aggravatingTags, restrictionTags, adviceUnmapped, description,
  professionalAdvice}` as section 6 records them. A problem reported later (at step 6 or 7) is added to the list;
  every earlier item stays as it was.
- `bodyweight` from Hevy: `{kg, source: "hevy", date}` as the summary gives it; from the interview, in the user's
  unit (section 9): `{value, unit, source: "interview", date: asOf}`, without `kg`.
- `knownLifts[]`: `{entryId, weight, unit, reps, rpe, date}` as section 9 records them, without `weightKg`.
- `strengthOverrides` is added only when the user answered a typo question (`building.md`).
- **Derived fields.** `conservative`, `health.flag` and `health.clearance` are derived by the engine, never chosen
  by you: write the values above (`clearance` `obtained` only when the user said a professional has cleared them).
  When `plan-new` answers `CONSERVATIVE_MISMATCH`, copy `error.details.derived.conservative` into `conservative` and
  `error.details.derived.health.flag` and `.clearance` into `health`, then run `plan-new` again. Explain any
  conservative reason in plain words (for example: "because you're coming back from a break, the first block starts
  a little lighter").
- After a later change (an answer at step 6 or 7), edit the same file, keeping every other field, and pass it with
  `--profile`; a new plan name goes through `plan-new` (`saving.md`), and the name `plan-new` returns is the
  `planName` from then on.

## 13. Jargon lines

Use these the first time a word comes up, in the user's language:

- **Set, rep:** one rep is one lift of the weight; a set is a group of reps done without a break.
- **Rep range (8-12):** do at least 8 reps and at most 12 with good form.
- **RIR (reps in reserve):** how many more reps you could have done; "1-2 RIR" means stop with one or two left in the
  tank.
- **To failure:** the last set goes until you cannot do another rep with good form; the planner writes it only on
  exercises where that is low-risk (machines, cables, small isolation lifts), never on the heavy compound lifts.
- **Top set, back-off sets:** one heavier set first (the top set), then a few lighter sets of a few more reps (the
  back-off sets); progress follows the top set.
- **RPE:** the same idea on a 6 to 10 scale; RPE 10 means nothing left, RPE 8 means about two reps left.
- **Compound, isolation:** a compound lift moves several joints (squat, row); an isolation exercise moves one
  (curl, leg extension).
- **Split:** how the week's sessions divide up the body.
- **Superset:** two exercises done back to back, resting after the pair.
- **Working set, warm-up set:** working sets count toward your training; warm-up sets prepare you and do not.
- **Double progression:** reach the top of the rep range on every set, then add the smallest weight step and start
  again at the bottom of the range.
- **Easy week (deload):** a lighter week that lets the body recover.
- **Weekly sets per muscle:** hard sets that train a muscle in a week; an exercise that trains it only partly counts
  as half a set.
