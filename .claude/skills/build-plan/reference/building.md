# Building and explaining the plan (steps 6 and 7)

## Contents

1. The build loop
2. Missing inputs (`needsInput`)
3. Sets the typo guard listed
4. Decisions and their options
5. Sessions that cannot fit (`infeasible`)
6. Wishes and swaps
7. Custom exercises (permanent; consent first)
8. Another language: the phrasebook
9. Explaining the plan
10. Why an exercise was chosen (`because`)
11. Finding codes in plain words
12. Starting weights: value, basis, confidence

## 1. The build loop

1. Run `node engine/cli.mjs plan-generate --plan <id>`; after any profile change add
   `--profile plans/_inbox/profile.json`, and for a plan in another language add
   `--phrasebook plans/_inbox/phrasebook.json` (section 8). An `INPUT_SCHEMA` error names the JSON path to fix.
2. Read the plan summary in this order and handle each part before running again:
   - `needsInput` (section 2), then the `setAside` and `possibleTypos` sets in `loads` (section 3);
   - every finding with severity `decision` and `accepted` false (section 4), together with `options`;
   - after the first run with an injury recorded: each exercise the user said does not bother it (`interview.md`
     section 6, step 2);
   - `status` `infeasible` (section 5); `status` `error`: explain the findings that block and change the input they
     name.
3. Batch what you ask: up to 4 questions per AskUserQuestion call, blocking items first.
4. Write the answers into `plans/_inbox/profile.json` and run `plan-generate` again with `--profile`.
5. Stop when `status` is `ok` and `validation.passed` is true. Then explain (section 9). A change the user asks for
   after the explanation goes through this loop again.

Never change a load, set count, rest or exercise yourself to make a finding go away; only inputs, accepted decisions
and the edits of section 6 change the plan.

## 2. Missing inputs (`needsInput`)

- `bodyweight`: some bodyweight exercises need the user's body weight for their load. Ask for it in the unit they
  use (`interview.md` section 9, "Weights in the user's unit"); record `bodyweight`
  `{value, unit, source: "interview", date: asOf}`, never converted. If they would rather not say, leave `bodyweight`
  as it was (`kg` null): those exercises start with "find your working weight".
- `dumbbell_convention`: ask once for the whole plan (header `DB logging`): "When you log dumbbells in Hevy, is the
  weight for one dumbbell or both together?" In this order: `Not sure` (Recommended: those exercises start with
  "find your working weight"), `One dumbbell`, `Both together`. Record `equipment.dumbbellConvention` `unknown`,
  `per_dumbbell` or `pair_total`; a timed-out or empty answer records `unknown`, never a guess, because a wrong
  convention halves or doubles those starting weights.
- The engine keeps listing a need whose answer stays open (`bodyweight` null, `dumbbellConvention` `unknown`): once the
  question was asked once, do not ask it again; those exercises start with "find your working weight".

## 3. Sets the typo guard listed

A load's `setAside` and `possibleTypos` list single logged sets that looked like typos or outliers (for example
pounds entered as kilograms), each with `workoutId`, `exerciseIndex`, `setIndex`, `date`, `weightKg` and `reps`.
Name the set by the load's exercise, the date, the reps and its place in that workout (`setIndex` counts from 0).
`weightKg` is the kilograms Hevy stores, also for an account in pounds: give it only labelled as Hevy's stored value
(for a pounds account, say it is not the number they typed), never converted. Then ask (header `Check set`):

| Label | Meaning | Record in `strengthOverrides` |
| --- | --- | --- |
| It was a typo | Recommended: the cautious choice; the set stays out of the estimate. | `excludeSets` gets `{workoutId, exerciseIndex, setIndex}` |
| It was real | The set counts, which can raise that starting weight. | `keepSets` gets the same reference |
| Whole workout wrong | Every set of that workout is ignored. | `excludeWorkoutIds` gets the `workoutId` |

"Not sure" counts as "It was a typo". `strengthOverrides` is `{excludeWorkoutIds: [], excludeSets: [], keepSets: []}`
with only the user's answers; keep earlier answers when you add new ones.

## 4. Decisions and their options

A `decision` finding blocks the save until the user decides; `tradeoff` and `info` findings are only explained
(section 11). The engine's `options` are priced alternatives (`label`, `change`, `status`, `decisions`, `minutes`,
`recommended`), each from one re-run with a changed input, for the plan as a whole: an option settles a finding only
when its `decisions` no longer name that finding's code (with its muscle, session or exercise). The plan without the
focus (`change` `{focus: null}`, never recommended) may carry `restores`: each muscle below its minimum that the focus
costs sets, with its weekly `sets` without the focus and `withFocus` in this plan. Say that cost plainly when you
explain that muscle's `VOLUME_BELOW_FLOOR` ("the calves focus takes chest from 8 to 6 sets a week; without the focus
chest gets 8"), so the user can weigh it against the focus.

- **The draft first.** The user has not seen the draft yet: before the first decision, sketch it in two or three
  lines from the summary (the split, each session by its title with what it trains, its minutes against the cap).
  Name an exercise the user has not met yet with a few words on what it is ("Superman, a back-extension hold lying on
  the floor").
- **Ask before you change anything.** Never try a fix of your own (a profile change or a route-2 edit) before the user
  has chosen, and never describe a change as made before it is.
- Explain each open decision in plain words (section 11) from its finding and the numbers its `params` give (what is
  short or over, and by how much; a muscle below its minimum and why as "Below the minimum" says, after this list),
  then ask with the engine's options that settle it, recommended first, each with what it changes, plus these ways
  out:
  - **an engine option**: write every field of its `change` into the profile, replacing the stored value (a
    `change` may hold `supersets`, `exercisesPerSession`, `sessionCapMin`, `acceptedDecisions` or `excludedMuscles`);
    before applying `excludedMuscles`, confirm with the user that they want no direct work for those muscles. When
    the option sets `sessionCapMin` and its `change` holds no `acceptedDecisions`, remove any `CAP_OVERRIDE` item from
    `acceptedDecisions`.
  - **accept it as it is** (label `Accept this`; only for a finding whose `decision` is not null, so never for
    `CAP_TOO_SHORT`, section 5): append the finding's `decision` record to `acceptedDecisions` exactly as the summary
    gives it, every field unchanged (`code`, the whole `scope`, `choice`, `value` when it has one, `at`); never build
    or edit a record yourself. When `acceptedDecisions` already holds an item with the same `code` and `scope` (a
    smaller amount accepted earlier), the new record replaces it. The `value` is the amount the user accepts (for
    example the weekly sets under the minimum), so a deeper shortfall later comes back as a new decision. Accepting
    changes nothing else in the plan; say in plain words what it means for the user (for example "biceps stay one set
    a week under the minimum"), never "the finding is relaxed". If the next run shows that finding with `accepted`
    false again and the same record, the engine does not let it be accepted: say so and offer the options or a change
    of answers. When it shows again with a larger `value` than the one accepted, another change deepened it: say by
    how much and ask again.
  - **trim the extra** (label `Trim a set`; only for `VOLUME_ABOVE_CEILING`): one set fewer on the exercise in the plan
    that trains that muscle most directly, as `overrides.setsDelta` `{session, entryId, sets}` with its current `sets`
    less one (route 1, section 6); run `plan-generate` with `--profile` and repeat, one set at a time, while the
    finding stays. Say which exercise and session lose a set.
  - **change an answer** (label `Change my answers`): for example another plan type, more days or a longer cap.
- Order the recommendation by the brief's priorities: safety first, then the user's hard limits (time cap, days,
  equipment, injuries), then their preferences, then theoretical optimality. So:
  - The time cap wins unless the user chooses otherwise. An option whose `change` raises `sessionCapMin` is never
    listed first and never recommended, even when the engine marks it `recommended`: lead with an option that keeps
    the cap or with `Accept this`, and offer the longer cap as a choice, saying how long the sessions would then run
    (its `minutes`) against the cap the user set. `CAP_TOO_SHORT` follows section 5.
  - `VOLUME_BELOW_FLOOR`: recommend, in this order, an engine option that keeps the cap and settles it without a
    decision the plan does not already have (its `change` holds no `sessionCapMin`, its `decisions` no longer name
    this finding, and every decision they name is already open in the current summary); then the swap of "A neglected
    muscle held down by another muscle's limit" (after this list), when that applies; otherwise `Accept this`.
  - `VOLUME_ABOVE_CEILING`: accepting it means more weekly work for that muscle than the planner's upper limit. When
    the profile is conservative (`conservative.value` true), that limit is lower for a reason (a health answer,
    returning, age): `Trim a set` comes first and is recommended. Otherwise name the exercise `Trim a set` would take
    the set from: when it gives another muscle direct work (as "After the re-run" checks it) and that muscle's `sets`
    are at its `floor` or less than one set above it, `Accept this` comes first and is recommended, because the trim
    would take that muscle under its minimum and a minimum comes before a surplus (Stage 6 FR-01, P8-F02): say so,
    naming that muscle. In any other case list `Trim a set` and `Accept this` by the order above, and say which costs
    what.
- Never accept a decision for the user; a timed-out answer leaves it open and the plan unsaved.
- **Before the pick**, describe an option only by what its numbers show: never promise a kind of exercise or direct
  work it does not name (an added exercise that trains a muscle only partly is not "a biceps exercise"), and never
  promise a later question or step ("I'd then ask you to OK that"). An option's `decisions` are what that option
  alone would leave open; only the re-run shows what is left.
- **After the re-run**, open your next message with what each chosen option changed, before anything else, also when
  the user chose several options at once or approved further decisions in advance. For each option:
  - each exercise it added, removed or moved, by session (compare the sessions with the previous summary);
  - the weekly sets of each muscle it was chosen for, before and after, and the minutes it moved;
  - whether each added exercise is direct work for that muscle: run
    `node engine/cli.mjs exercise-search --q <slug> --muscle <muscle id>` with the exercise's slug (`interview.md`
    section 1, "Exercise names") and the muscle's id from `weekly`. It is direct work only when the added exercise's
    `entryId` is among the hits (that muscle is one of its primary muscles); otherwise it trains the muscle partly,
    at half a set per set. When no added exercise is direct work, say the muscle reaches its number through partial
    credit only;
  - anything you said about it before the pick that turned out otherwise (a question you said would follow, a
    decision that is gone or new), in plain words.

**Below the minimum** (`VOLUME_BELOW_FLOOR`; `params` `sets`, `floor`, `cause`). Give the muscle's weekly sets, its
minimum and how far short it is, then the cause only as its `cause` gives it, in these words (Stage 6 P8-F02: a user
accepted a shortfall "for time" that time did not force):

| `cause` | Say | Never say |
| --- | --- | --- |
| `time` | at this cap and this many exercises, the sessions that train it have no time for another set of it, and moving sets to it from muscles above their own minimum in those sessions could not bring it to its minimum either (the planner tries that, never taking a muscle under its own minimum) | that the cap alone forces it when an option that keeps the cap settles it: then the limit is the number of exercises, as that option shows |
| `balance` | another set would make pushing and pulling, or knee and hip work, more uneven than the plan allows | that time is short |
| `ceiling` | another set from any exercise that could give it one would take a muscle that exercise also trains over the top of its range | which muscle, unless `weekly` shows one at its `ceiling` or less than one set under it: name that one as the likely limit |
| `session_cap` | the sessions that train it already give it, or a muscle its exercises also train, the most direct sets one session should; more training days, not more time, would add them | that a longer cap would help |
| `sets` | its exercises already have the most sets each takes, and no other exercise for it could be added | that time is short |
| `no_exercise` | no exercise that trains it fits the plan's limits | which limit (as for `only`, section 10) |
| `limits` | the plan's limits together, with no single cause | one cause |
| none (a route-2 edit's `plan-evaluate`) | the edit left it there: name the edit | any other cause |

`VOLUME_BELOW_TARGET` (a trade-off) carries the same `cause` values: say them the same way, but `time` without the
moved sets, because the planner moves sets only to settle a minimum; a muscle that gave sets to another muscle's
minimum is below its own target for `time`.

**A neglected muscle held down by another muscle's limit** (Stage 6 FR-01). When a `VOLUME_BELOW_FLOOR` has `cause`
`ceiling` and its muscle is a commonly neglected area (`rear_delts`, `upper_back`, `hamstrings`, `calves`, `abs`) or
is trained in one session where the schedule allows two (a `FREQUENCY_ONCE` decision for it), its minimum and its
twice-a-week work come before the other muscle's upper limit, unless the profile is conservative (item 4): §6 asks
for direct work for these areas and for each muscle twice a week, and the muscle that would go over is one the plan's
other lifts already work. No engine option moves a ceiling, so:

1. Before you ask, find the swap: in each session that may train the muscle (in a split, a session of a kind that
   trains it) but gives it no direct work, a slot whose exercise does not train it directly and whose `alternatives`,
   or whose options from `node engine/cli.mjs shortlist --plan <id> --slot <key> --reason other`, hold one that does
   (direct work as "After the re-run" checks it with `exercise-search ... --muscle`); take the first such exercise
   listed there.
2. Ask with `Swap in <name>` first (Recommended: which exercise it replaces in which sessions, and that the muscle
   then gets direct work there), then `Accept this`, then `Change my answers`. Before the pick give no numbers: say
   that the other muscle may then go over the top of its range and that the rebuild shows the new weekly sets.
3. On the pick, apply it by route 1 (section 6, "Swaps"): `pin` the new exercise to each of those sessions and `ban`
   the old one, telling the user that the ban removes it from every session; when they want it kept in another
   session, pin only. Never by a route-2 edit: accepting the `VOLUME_ABOVE_CEILING` that may follow writes the
   profile, and a profile change rebuilds the draft without route-2 edits. That decision then follows the
   `VOLUME_ABOVE_CEILING` rule above.
4. When no slot holds such an exercise, recommend `Accept this` and say that no swap in the plan gives it direct
   work. On a conservative profile the other muscle's upper limit is lower for a reason: recommend `Accept this` and
   list the swap second, saying that it would take that muscle over its lower limit.

**Superset decisions** come from a pair the user asked for (a `forcePair` override or a route-2 `pair` edit).
Say in plain words what the pair risks, then ask (header `Superset`) with these two options:

- `SUPERSET_HEAVY` (a heavy barbell lift, a very tiring exercise, or for a beginner two compounds that are not both
  stable, done back to back): a safety precaution, because fatigue from the partner makes the heavy lift less
  controlled. First `Put plan's back` (Recommended: the plan's own layout comes back; D-021), then `Accept this`.
- `SUPERSET_COMPETING` (the two work the same muscles, or load one joint heavily in both, so each takes away from the
  other) and `SUPERSET_DECLINED` (the profile says no supersets): rules on how the user trains, so their wish comes
  first: `Accept this` (Recommended: your pair stays; the rest of the plan is unchanged), then `Put plan's back`.
- One pair is one question, even with several codes or in several sessions (a `forcePair` of two exercises that
  share more than one session), in `SUPERSET_HEAVY`'s order when it is among them; accepting appends each finding's
  own `decision` record to `acceptedDecisions` as "Accept this" above says, one per finding, each with its own scope.
- `Put plan's back`: for a `forcePair` pair, remove it from `overrides.forcePair` and run `plan-generate` with
  `--profile`; for a route-2 pair, run `plan-evaluate` with an `{op: "unpair", slot}` edit on the latest `draftHash`.
- `Accept this` for a route-2 pair: accepting writes the profile, and a profile change rebuilds the draft without
  route-2 edits, so first add the pair to `overrides.forcePair` and run `plan-generate` with `--profile`, then append
  the `decision` record that run's finding gives for the same pair. If that run raises another code for it, ask
  again.

## 5. Sessions that cannot fit (`infeasible`)

`CAP_TOO_SHORT` means a session cannot fit the time cap even at its leanest. Say so plainly, give the shortest cap
that works when the options show it (`minutes`), and offer the options (a longer cap, fewer exercises, supersets).
The time cap only changes when the user picks an option that changes it.

## 6. Wishes and swaps

Turn free-text wishes into engine inputs. Prefer route 1, because a later rebuild keeps it.

**Route 1: profile answers and overrides**, then `plan-generate --profile plans/_inbox/profile.json`:

| Wish | Profile field |
| --- | --- |
| never use an exercise | `overrides.ban` (entry id) |
| put an exercise in a given session | `overrides.pin` `{session, entryId}` |
| a fixed number of sets for an exercise | `overrides.setsDelta` `{session, entryId, sets}` |
| always or never pair two exercises | `overrides.forcePair` or `overrides.forbidPair` (pairs of entry ids) |
| no direct work for a commonly neglected area (rear delts, upper back, hamstrings, calves, trunk) | `optOuts` (group ids from the finding or `taxonomy-terms`) |
| no work for a muscle at all | `excludedMuscles` (confirm first: the plan will not train it) |
| loves, dislikes, must, never | `preferences` (`interview.md` section 8) |
| more or less time, days, supersets, warm-up sets | the profile field itself |

**Route 2: edit the current draft**, for a one-off tweak: write `plans/_inbox/edits.json`
`{schema: "edits/1", planId, draftHash, edits: [...]}` with `{op: "swap", slot, entryId}`,
`{op: "sets", slot, sets}`, `{op: "move", slot, toIndex}`, `{op: "pair", slots: [a, b]}` or
`{op: "unpair", slot}`, then run `node engine/cli.mjs plan-evaluate --plan <id> --edits plans/_inbox/edits.json`. The
`slot` keys come from the summary's `sessions[].exercises[].slot`; `draftHash` is copied unchanged from the latest
plan summary (`plan-generate` or `plan-evaluate`). Each run edits the latest draft, so the file holds only the new
edits. Tell the user that a later `plan-generate` rebuilds from the profile and drops route-2 edits; in a translated
plan every change goes by route 1, because only `plan-generate` takes the phrasebook (section 8). An edit the engine
refuses names its safety reason: explain it.

**Swaps.** Run `node engine/cli.mjs shortlist --plan <id> --slot <key>` with `--reason pain`, `--reason equipment`,
`--reason dislike` or `--reason other` when the user gives one. Offer up to 4 of its `options` (each is already safe
for this user), then apply the pick by route 2 (`swap`) or by route 1, which needs both overrides: `ban` the old
entry and `pin` the new one to that session. Before a route-1 swap, tell the user that a ban removes the old exercise
from every session of the plan, not only this one; when they want it kept elsewhere, use route 2. With
`--reason pain` only options no harsher than the current exercise are listed; when there are none, say so and offer
to drop or modify the exercise instead.

## 7. Custom exercises (permanent; consent first)

Only when the user wants a database exercise their Hevy catalog lacks (`catalog-sync` lists it in `unavailable` with
reason `not_found`) may the plan create it as a custom exercise in Hevy. That `unavailable` item, and an
`exercise-search` hit for the exercise, give `customType`: the exercise type it would be created with. Ask first and
say plainly: it is created in their Hevy account with an exercise type, the way Hevy logs its sets, and name its own
type from `customType` in these words (never another type, and never one you work out yourself):

| `customType` | Say |
| --- | --- |
| `weight_reps` | weight and reps |
| `reps_only` | reps only, no weight |
| `bodyweight_reps` | bodyweight reps, with any added weight logged as the weight |
| `bodyweight_assisted_reps` | bodyweight reps, with the assistance logged as the weight |
| `duration` | time only, such as a timed hold |
| `weight_duration` | weight and time |
| `distance_duration` | distance and time |
| `short_distance_weight` | weight and distance |

Then say that type can never be edited afterwards, not even in the app (only deleting the exercise there and creating
it again changes it); the API cannot delete it (only the app can); and free accounts are capped at 7 custom
exercises. An exercise with no `customType` cannot be created: say so, and plan without it. The preview's `writes[]`
row that creates it (`kind` `template`) gives the same type as `type`: name it again in the save option (saving.md
section 7).
Ask (header `Custom`, no option recommended, since a timed-out dialog can submit the first one: D-051) with `Not now`
first, then `Create it`. Only on a clear "Create it" add its entry id to `consents.customExercises` and run
`plan-generate` again; the preview then lists the create. Never add consent on your own, and a timed-out answer adds
none.

## 8. Another language: the phrasebook

Notes are written by the engine from fixed phrases. For a language other than English:

1. Run `node engine/cli.mjs phrases --plan <id> --lang <tag>` (the profile's `language`).
2. Translate each phrase's `en` text: keep every placeholder exactly as written, stay within its `maxLength`, use none
   of `@`, `#`, `*`, a backtick or two underscores in a row, keep each label unique and ending in its one `:`, and
   translate the `region.<id>` labels too. Keep exercise names as the Hevy titles unless you know the name the user's
   Hevy app shows. Keep every phrase general: nothing about the user.
3. Write `plans/_inbox/phrasebook.json` `{schema: "phrasebook/1", lang, phrases: {<key>: text}}` with only the keys
   `phrases` listed, and run `plan-generate --plan <id> --phrasebook plans/_inbox/phrasebook.json`.
4. Fix what the engine reports and run again: `PHRASE_UNKNOWN` (a key it did not ask for), `PHRASE_LABEL`,
   `PHRASE_REGION_MISSING` (a region label is missing), `PHRASE_PERSONAL` (the phrase echoes the user's own words:
   translate it in general terms), `NOTE_OVER_BUDGET` (a note is too long: shorten the phrases it names).
5. Keep it current. Make every change (profile answers, swaps, pins, a new injury region) by route 1 (section 6)
   and run `plan-generate` with `--profile`; it keeps the phrasebook already validated. Whenever its
   `translation.missing` is above 0, run `node engine/cli.mjs phrases --plan <id> --lang <tag>` again: it lists every
   key the new draft needs. Translate only the keys not yet in `plans/_inbox/phrasebook.json`, keep the earlier
   translations of keys it still lists, drop the keys it no longer lists (they would be `PHRASE_UNKNOWN`), and run
   `plan-generate` again with `--phrasebook`.

## 9. Explaining the plan

Plain language, short sections, numbers from the summary only:

1. **Weekly structure.** The split (`split.planType`, `split.kinds`) and the sessions by title, with what each one
   trains. Full body: any session can follow any other, and a missed day just means doing the next one. Splits: do
   the sessions in order. When a muscle is trained only once a week (`FREQUENCY_ONCE`), say so and why.
2. **The sessions.** Per session, each exercise with:
   - **Its job and why this one:** what it does in that session in plain words (the movement or muscle it serves, for
     example "your main chest press" or "a hip hinge for the hamstrings"), then the `because` reason (section 10) as
     why it won over the next option. One reason per exercise, never two that contradict each other.
   - **Sets x reps** as the summary gives them, warm-up sets if written (`warmups`), and the starting weight
     (section 12). `load` is the first working set's weight.
   - **A top set with back-off sets** (an exercise with `backoff`): one heavier top set, then lighter back-off sets
     of their own reps. `reps` and `load` are the top set's; `backoff` gives the back-off sets' `sets`, `reps` and
     `load`. Show it as the note's DO line does, with both loads: "1 x 3-5 at 57.5 kg, then 2 x 5-6 at 52.5 kg"
     (`reps` at `load`, then `backoff.sets` x `backoff.reps` at `backoff.load`). The summary's `sets` counts the top
     set and the back-off sets together, as a preview's `changes` do (`plan-show`'s `sets` is the top set alone), so
     never write `sets` x `reps` for such a lift, and never say all its sets use one weight. An exercise without
     `backoff` uses its `reps` and `load` on every working set.
   - **Effort in the note's own words.** An `effort` that starts at 0 ("0-2 RIR") is written in the note as "last set
     to failure": the last set goes to failure and the earlier ones stop just short of it (up to its upper number of
     reps in reserve). Any other effort ("1-2 RIR") is written "stop 1-2 reps before failure". An empty starting
     weight adds "find a weight for about N reps with M left" to the same line: in the first session that comes first,
     so every set stops with M left until the weight is found. A timed hold or a carry (`reps` in seconds or metres)
     has no effort target in its note: show none (its note may still say to keep every set short of the limit).
     Explain RIR and "to failure" the first time (`interview.md` section 13).
   - **Rest** as the note writes it: seconds under a minute, otherwise minutes and seconds (95 is "1 min 35 s").
   - **Supersets** (`superset`, the same number on both members): the first member's rest is 0 and its note says
     "Rest 0 s, go straight to the superset partner" (or just "Rest 0 s" in a shortened note); the second member's
     rest comes after the pair. When the two have different set counts, the member with more sets does its extra sets
     on its own after the last pair, with its own rest between them. The member with fewer sets is listed first, so a
     lighter exercise can open a pair and the session: say so where that happens.
   - **Other options.** `alternatives` are other exercises the planner weighed for that slot
     (`docs/skills/engine.md` section 5): mention them only as swaps the user can ask for now. They are not the
     note's SWAP line and can be harder on a joint: never call them the swaps in the notes or in Hevy, and never offer
     them for pain. The summary does not name the SWAP lines' exercises; which notes name none is in section 11
     (`SWAP_NONE`), and the preview can show every line.
3. **Weekly sets per muscle.** A compact table from `weekly`: muscle (by its label from
   `node engine/cli.mjs taxonomy-terms --kind muscles`, never the id), sets, and its band (`floor` to `ceiling`, with
   `target`); name focus and maintenance muscles. A `class` `minor` muscle has no band of its own (the bigger lifts
   train it); `excluded` and `excused` ones get no direct work (the user's choice, or no safe exercise). Say that sets
   are counted fractionally (a direct set counts 1, a set that trains the muscle indirectly counts 0.5) and that
   Hevy's own "Sets per Muscle Group" statistic counts differently (it includes warm-up sets and uses coarser muscle
   groups), so its numbers will not match.
4. **Session time and warm-up.** Each session's `estMin` against the cap (`budget.capMin`; the plan aims a little
   under it); it already counts the warm-up below. With warm-up sets written into the routines (the profile's
   `warmupSets`), the routine note says "Warm-up: 5 min easy; ramp sets are in the routine." Otherwise it names the
   lifts the light ramp sets go before, as in "Warm-up: 5 min easy, then 2 light ramp sets before Single Leg Press
   (Machine) and before Chest Press (Machine)." for a session of Single Leg Press (Machine), Lateral Raise (Dumbbell),
   Chest Press (Machine) and Seated Row (Machine). They are, in that session's order, the first loaded compound lift
   (a multi-joint lift done with a weight) of the lower body and of the upper body, so an isolation lift (such as that
   lateral raise) or a bodyweight exercise (such as a back extension) earlier in the session takes none, and the ramp
   sets can come at the second or third exercise. At a session cap of 30 minutes or less the line reads "then 1 light
   ramp set before ..." (D-074); a session with no loaded compound lift reads "Warm-up: 5 min easy." Say it that way,
   never "before your first upper-body lift" or "wherever that comes". The summary does not list those lifts, so name
   one as taking the ramp sets only as a routine note names it (the notes check, `saving.md` section 3), never by
   your own reading of the exercises.
5. **Trade-offs.** Every `tradeoff` and `info` finding in plain words (section 11), one sentence for all findings of
   one code, and each accepted decision with what it means.
6. **Starting weights.** Every load with its basis and confidence (section 12), before anything is saved.
7. **Experience versus history.** When the user's stated level and the history's apparent level differ, say which
   one the starting weights used and why (the more conservative of the two; the load basis carries the engine's
   note when it gives one).
8. **Lean goal.** Say plainly that fat loss is driven by nutrition, which this planner does not plan; the plan keeps
   loads heavy so muscle is kept.
9. **Conservative plan.** When the profile is conservative, name the reasons in plain words and what they change.
   With `health_flag`, `pregnancy`, `recent_surgery`, `minor` or `older_beginner` among `conservative.reasons`, the
   engine keeps every lift moderate whatever the goals: no top sets, rep ranges from 8 up, and at least 2 reps in
   reserve on every set. When the goals include strength, say so and why: that reason calls for moderate loads, so
   the plan has no heavy low-rep sets for as long as the reason stands (never "to start"; `docs/skills/safety.md`
   sections 3 and 7).
10. **Bodyweight lifts that need a base of strength.** When the plan gives a beginner, or anyone whose history does not
    show it, an exercise done for reps against their own body weight that many people cannot do yet (a pull-up,
    chin-up, negative pull-up, dip or Nordic curl, for example):
    1. First run `node engine/cli.mjs shortlist --plan <id> --slot <key> --reason other` and note its options whose
       `reasons` include `easier`.
    2. Ask once in plain chat whether they can already do the bottom of its rep range (the summary's `reps`) in a
       row, and say in the same message what you would offer if not: those easier options by name, or, with none,
       that the planner has no easier version of it that fits this plan.
    3. If they cannot: offer an easier option (route 2 `swap`, or route 1, section 6); with none, offer another option
       from that list, or keeping it.
    4. If they keep it, or do not answer, the plan keeps it: they do the reps they can with good control and log them.
       What happens next depends on the mode:
       - **Hevy mode:** `recalculate-plan` reads what they logged; two sessions in a row below the range at the
         lightest load bring a proposal of a lower rep range or, when one fits, an easier exercise.
       - **Local-only mode** (connected or not): `recalculate-plan` cannot read their logged workouts
         (`docs/skills/local-only.md`), so nothing notices the missed reps by itself. Say so, and what they do instead:
         if they stay below the bottom of the range two sessions in a row, they ask for a swap of that exercise at the
         next `recalculate-plan` check-in, naming the easier options from step 1 (with none, say that the planner has
         no easier version of it that fits this plan: they keep doing the reps they can, or swap it at a check-in for
         another option from that list). Never promise a proposal, a lower rep range or any other change from what
         they log.

    State a fallback only from what the engine gave: the shortlist's `easier` options and the summary. Never say that
    the exercise's note says what to do when the reps fall short, and never offer an easier version later that the
    shortlist did not name. The summary does not hold the notes' text; only the notes check (`saving.md` section 3) or,
    in local-only mode, `hevy-entry.md` shows it. Use the summary's rep range whenever you name a number.

Never call any of this "exact" or "as saved": the summary does not show the notes' text.

Close with AskUserQuestion (header `Plan`): `Looks good` (Recommended: on to the preview), `Swap an exercise`,
`Change something else`.

## 10. Why an exercise was chosen (`because`)

`because` names the first reason the exercise beat its runner-up. Say it in plain words, after the exercise's job in
the session (section 9 item 2), so the reason reads as a coach's choice ("your main chest press; picked over the
barbell bench because it is quicker to set up"):

| Code | Plain reason |
| --- | --- |
| `lock` | a main lift your goal or focus asks for |
| `injury` | the option easiest on the area you told me about |
| `adjustable` | easy to adjust (grip, stance, range) to stay comfortable |
| `disliked` | the alternatives are on your dislike list |
| `variety` | a different exercise from your other sessions, to spread the load on your joints |
| `loved` | one of your favourites |
| `pattern` | covers the movement this slot needs |
| `beginnerSkill`, `beginnerStability` | simple and stable to learn |
| `cautiousFamiliarity`, `familiarity` | you already know it from your training |
| `tier` | rated highly for your goal in the planner's exercise database |
| `setup` | quick to set up |
| `jointStress` | lighter on the joints than the alternatives |
| `fatigue` | gives the work for less overall fatigue |
| `skill`, `stability` | easier to do well |
| `loadStep` | can be progressed in small steps |
| `adjustments` | most ways to adjust it |
| `pinned` | you asked for it |
| `only` | the only exercise left for this slot once your Hevy exercise list, your equipment, your limits and the plan's other exercises were taken into account |
| `id` | a close call between equally good options |

An unknown code: explain from the exercise's strengths without inventing a reason.

`only` does not say which of those narrowed the choice: never name one as the cause ("your setup", "your equipment"),
and never suggest the user's gym is missing something they said it has. When `catalog-sync` listed `unavailable`
exercises, you may add the fact behind it: their Hevy exercise list matched N of the planner's exercises (N being its
`available`), and only those can be planned or named as swaps. Without a connection (local-only mode, no catalog
synced), leave the Hevy exercise list out of this and of `SWAP_NONE` (section 11).

Explain every reason only from `because`, `params` and the finding codes. Never name an expert, a study or a source,
never quote a tier, score or rating, and never add a citation, unless the engine's output gives it.

## 11. Finding codes in plain words

**Decisions** (block until decided): `VOLUME_BELOW_FLOOR` (a muscle gets fewer weekly sets than the low end of its
range; its `cause` says why, in the words of section 4, "Below the minimum"); `VOLUME_ABOVE_CEILING` (a muscle gets
more weekly sets than the top of its range; section 4);
`COUNT_TOO_SMALL` (too few exercises per session to cover what the plan needs); `COUNT_REDUCED`; `CAP_TOO_SHORT`;
`COVERAGE_GAP` (in a full-body plan two sessions in a row leave a major muscle untrained); `NEGLECTED_MISSING` (too
little direct work for a commonly neglected area); `BALANCE_OUT_OF_TOLERANCE` (pushing and pulling, or knee and hip
work, are too uneven); `PATTERN_WAIVED`; `FREQUENCY_ONCE` when it is a decision; `SPLIT_DOES_NOT_FIT` (the plan type
does not fit the days; offer the nearest fit); `MUST_INCLUDE_UNAVAILABLE`, `MUST_INCLUDE_NO_SLOT`,
`MUST_INCLUDE_OVER_COUNT` (a must-have exercise cannot be used, with the reason and the safe alternatives);
`FOCUS_UNAVAILABLE`; `MUSCLE_NOT_SCHEDULED`; `SUPERSET_HEAVY`, `SUPERSET_COMPETING`, `SUPERSET_DECLINED` (a pair the
user asked for; section 4, "Superset decisions"); `REST_OUTSIDE_RANGE` (a rest outside the usual range for that kind
of exercise).

**Trade-offs and information** (explained, never blocking): `SUPERSETS_USED`, `REST_SHORTENED`, `MAIN_SETS_REDUCED`
(how the plan fits the time), `VOLUME_BELOW_TARGET` (its `cause` as section 4, "Below the minimum", says),
`FOCUS_LIMITED`, `MUSCLE_EXCUSED` (no safe direct exercise, so the muscle is trained indirectly), `BALANCE_WAIVED`
(balance relaxed around an injury), `PATTERN_WAIVED`, `CARDIO_LIMITED` (leg volume kept low because of their cardio),
`FREQUENCY_ONCE`, `FREQUENCY_SCHEDULE_ONCE`, `INJURY_MODIFIED` (an exercise adjusted for an injury), `DISLIKED_USED`,
`LOVED_NOT_USED`, `DAYS_CAPPED`, `AUTO_COUNT_RAISED`, `HIGH_SKILL_KEPT`, `SWAP_NONE` and `SUPERSET_OUT_OF_ORDER`
(both below), `ORDER_STRENGTH_LATE` and `ORDER_FOCUS_LATE` (a main lift or the first focus exercise comes after other
work in that session; name the exercise and what comes before it).

**`FOCUS_LIMITED`** says how the focus gives way to the rest of the plan; explain it in plain words. With scope
`muscle` (`params.sets` and `params.target`, the focus muscle's weekly sets and its goal): `floors` names muscles that
would drop below their weekly minimum if the focus got more; `without` is the focus muscle's weekly sets in the plan
without the focus; `order` names the sessions where the focus exercise does not go first, because putting it first
would cost the time another muscle's minimum or the focus's own sets need (that session also has `ORDER_FOCUS_LATE`:
name the exercise there). With scope `entryId` (a lift to get better at, such as the bench press): the plan practises
it in `params.exposures` sessions instead of `params.wanted`, to keep the time cap or other muscles' minimums.

**`SUPERSET_OUT_OF_ORDER`** (scope `session` and `slots`, the pair; `params.slot` the exercise moved, `params.ahead`
the bigger lifts it now comes before): to fit the time cap, the planner paired that exercise (an isolation or core
exercise) with its partner, so it now comes before the bigger lifts in `ahead`. The plan otherwise keeps the big lifts
first; such a pair comes in only when keeping the order would leave a muscle below its weekly minimum, the focus below
its target or a decision open. Name the exercises by their summary names (the slots' `name` in `sessions`), as for
`ORDER_STRENGTH_LATE`. A longer session cap, or fewer exercises per session, can remove it (route 1); never suggest
unpairing it with a route-2 edit, which would take the session over the cap.

**`SWAP_NONE`** (scope `session` and `slot`): that exercise's note names no swap at all. A SWAP line names only
exercises that pass every check: in the user's Hevy exercise list, possible with their equipment and within their
limits, not already in that session, and never one the database lists only as a harder variation of it. Option 1,
for a busy or missing station, may be harder on a joint; only the gentler option is for pain, so a note whose every
passing exercise is harsher names option 1 and says "none gentler" (`docs/skills/safety.md` section 5), which is not
`SWAP_NONE`. Say it once for all of them: how many notes name none, which exercises, and what the line means. The
engine does not say which check ruled out each option, so never name one as the cause ("your setup", "your
equipment"), and never say the user's gym lacks something; the fact about their Hevy exercise list in section 10 may
be added. Explain the note's own wording for it the same way: no option passed those checks, which says nothing about
their gym. Then say what to do if one of those exercises hurts: the pain rule's third sentence
(`docs/skills/safety.md` section 5). A later recalculation can name one.

**Blocks** (`severity` `block`) are never accepted: `MUSCLE_ZERO` means an edit left a major muscle with no work (undo
or change the edit); for any other block, say in plain words which session or exercise its `scope` names and change
the input it points to, without inventing a cause.

## 12. Starting weights: value, basis, confidence

Show every entry of `loads` before the preview. Give each load its value, basis, what it came from and confidence
together, for example "face pull 15 kg: from your Seated Cable Row (Machine), 55 kg x 10 on 2 December, a related
pulling exercise, low confidence". Group loads that share both basis and confidence into one line, each still naming
what it came from; never let a heading such as "from your own sessions" stand for loads whose basis it does not name.

- **Value** in the user's unit as the engine prints it. Dumbbell loads are per dumbbell. An empty value means "find
  your working weight": explain the `instruction` (`find_working_weight`: start light, add weight set by set until
  the reps land near its `reps` at its `rir`, and log what you used). A value with `instruction` `calibrate` is a
  first guess: more reps than `upIfRepsAbove` means go up a step, fewer than `downIfRepsBelow` go down. The first
  week is calibration in any case. The value is the first working set's, so for a lift with `backoff` it is the top
  set's: give its back-off load (`backoff.load` on that exercise's line in `sessions`) with it, with the same basis
  and confidence, because the engine sets the back-off load from the top set's (section 9 item 2).
- **Basis** in plain words: `own_history` their recent sessions of this exercise, `variant` the same movement with
  other equipment, `related` a related lift, `reported` a known lift they told you, `no_history` nothing to go on
  (`needs_input`: section 2). Say when a long break lowered it. The basis says what the value was worked out from,
  not that it equals what they did: never say "as in your history". A start can sit below their logged numbers on
  purpose (a conservative start, a timed hold kept to the plan's length): call it a deliberately easy start.
- **What it came from** (`basedOn`, on every load that rests on a set): name the set and, for `variant` or `related`,
  the lift. `basedOn.set` is the set the estimate is anchored on as logged (or the lift the user reported): its
  `date`, its `load` as given (text in the plan's unit, such as "82.5 kg", "10 kg added" or "25 kg assistance"), its
  `reps`, `seconds` or `metres`, and its `rpe` when one was logged; `basedOn.sessions` is how many sessions the
  estimate used; `basedOn.lift` is the related or variant lift by its Hevy title. For example "Incline Bench Press
  (Dumbbell) 24 kg: from your Bench Press (Barbell), 82.5 kg x 6 on 21 November (2 sessions), low confidence", or
  "Bench Press (Barbell) 75 kg: from your own sets, 80 kg x 8 at RPE 8.5 on 28 November (3 sessions)". For a
  `variant` or `related` load say that the planner scaled that lift's strength to this exercise by a ratio between
  the two (`basedOn.ratio`; quote it only when asked, as given); with the flag `estimated_ratio` that ratio is the
  planner's own estimate, not a measured one, which is why the start is cautious, the confidence low and week one
  calibrates it. A `reported` load names the lift the user told you (its load and reps, and its date when they gave
  one). A load without `basedOn` (no history, an open question) rests on no set: give its basis alone. Quote every
  figure as given: never work out a ratio, a percentage or a converted weight, and never name a lift or set
  `basedOn` does not give.
- **Confidence** as the engine gives it, with one line on what it means (low: expect to adjust in the first session).
- **Flags** in plain words, never as codes, with the direction: `large_rounding_loss` rounded down noticeably to a
  weight their equipment allows, so the first sets may feel light; `rounded_up_to_minimum` their lightest weight is a
  little above the planned start but within the estimate, so it starts there; `below_equipment_minimum` even their
  lightest weight is above the estimate, so it starts with "find your working weight"; a machine from their previous
  gym ("about 40 kg on your previous machine"); a unit that differs from their account; `estimated_ratio` the ratio
  from the related lift is the planner's estimate (above); `lowered_for_injury` it starts one weight step lighter
  (one step more assistance) than the estimate because it loads an area they reported; `injury_at_lightest_load` it
  would have started a step lighter for that area but is already at the lightest weight their equipment gives, so it
  starts there (the pain rule holds as on every exercise). Any other flag: say what its name says, without guessing
  more.
- **At the heaviest weight they have** (flag `above_equipment_maximum`): the engine's estimate is above the heaviest
  weight their equipment gives that lift, so it starts there and the sets may feel light. It cannot go up: in the
  first week, more reps than `upIfRepsAbove` mean keep the weight and add reps; it then progresses by reps, and at
  the top of its range it stays at that weight while `recalculate-plan` looks for a next step. Name a harder
  variation as that step only when `node engine/cli.mjs shortlist --plan <id> --slot <key> --reason other` lists an
  option whose `reasons` include `harder`; otherwise say the lift stays at that weight, at the top of its range, until
  heavier weights are available. Never describe adding a step above what they own. In local-only mode
  `recalculate-plan` cannot read their logs, so it looks for no next step by itself: say that the lift stays at that
  weight until they ask, at a `recalculate-plan` check-in, for a swap (to that harder variation, when the shortlist
  names one). When its basis is `own_history` or `variant`, their own logs went past the heaviest weight they told
  you about: ask once in plain chat whether they have heavier ones; if they do, add them to that equipment's entry in
  `equipment.grids` (`interview.md` section 7, "Load grids") and run `plan-generate` again with `--profile`.
- **A known lift left unused.** When an exercise the user gave a known lift for (`knownLifts`) is not in the plan but is
  in a slot's `alternatives`, and that slot's load has nothing to go on (`no_history`), say so and recommend swapping
  it in (section 6), because their lift then sets its starting weight. Otherwise, when no load's basis is `reported`,
  say plainly that the plan does not use the lift they gave.
