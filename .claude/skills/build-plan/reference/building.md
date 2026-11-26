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
   - `status` `infeasible` (section 5); `status` `error`: explain the findings that block and change the input they
     name.
3. Batch what you ask: up to 4 questions per AskUserQuestion call, blocking items first.
4. Write the answers into `plans/_inbox/profile.json` and run `plan-generate` again with `--profile`.
5. Stop when `status` is `ok` and `validation.passed` is true. Then explain (section 9). A change the user asks for
   after the explanation goes through this loop again.

Never change a load, set count, rest or exercise yourself to make a finding go away; only inputs, accepted decisions
and the edits of section 6 change the plan.

## 2. Missing inputs (`needsInput`)

- `bodyweight`: some bodyweight exercises need the user's body weight for their load. Ask for it in kilograms
  (`interview.md` section 9, "Kilograms only"); record `bodyweight` `{kg, source: "interview", date: asOf}`. If they
  know it only in pounds or would rather not say, leave it null: those exercises start with "find your working
  weight".
- `dumbbell_convention`: ask once for the whole plan (header `DB logging`): "When you log dumbbells in Hevy, is the
  weight for one dumbbell or both together?" `One dumbbell`, `Both together`, `Not sure`. Record
  `equipment.dumbbellConvention` `per_dumbbell`, `pair_total` or `unknown`; with `unknown` those exercises start with
  "find your working weight", never with a guess.

## 3. Sets the typo guard listed

A load's `setAside` and `possibleTypos` list single logged sets that looked like typos or outliers (for example
pounds entered as kilograms), each with `workoutId`, `exerciseIndex`, `setIndex`, `date`, `weightKg` and `reps`.
Name the exercise, the date, the reps and the weight as the engine printed it, and ask (header `Check set`):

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
`recommended`), each from one re-run with a changed input.

- Explain each open decision in plain words (section 11), with the numbers its `params` give, then ask with the
  options, recommended first, plus the ways out the finding allows:
  - **an engine option**: write every field of its `change` into the profile, replacing the stored value (a
    `change` may hold `supersets`, `exercisesPerSession`, `sessionCapMin`, `acceptedDecisions` or `excludedMuscles`);
    before applying `excludedMuscles`, confirm with the user that they want no direct work for those muscles. When
    the option sets `sessionCapMin` and its `change` holds no `acceptedDecisions`, remove any `CAP_OVERRIDE` item from
    `acceptedDecisions`.
  - **accept it as it is** (label `Accept this`): append `{code, scope, choice: "accept", at: asOf}` to
    `acceptedDecisions`, with `code` and the whole `scope` copied exactly from the finding. Accepting relaxes only
    that finding.
  - **change an answer** (label `Change my answers`): for example another plan type, more days or a longer cap.
- Order the recommendation by the brief's priorities: safety first, then the user's hard limits (time cap, days,
  equipment, injuries), then their preferences, then theoretical optimality. The time cap wins unless the user
  chooses otherwise.
- Never accept a decision for the user; a timed-out answer leaves it open and the plan unsaved.

**Superset decisions** come from a pair the user asked for (a `forcePair` override or a route-2 `pair` edit).
Say in plain words what the pair risks, then ask (header `Superset`) with these two options:

- `SUPERSET_HEAVY` (a heavy barbell lift, a very tiring exercise, or for a beginner two compounds that are not both
  stable, done back to back): a safety precaution, because fatigue from the partner makes the heavy lift less
  controlled. First `Undo the pair` (Recommended: the plan's own layout comes back), then `Accept this`.
- `SUPERSET_COMPETING` (the two work the same muscles, or load one joint heavily in both, so each takes away from the
  other) and `SUPERSET_DECLINED` (the profile says no supersets): rules on how the user trains, so their wish comes
  first: `Accept this` (Recommended: your pair stays; the rest of the plan is unchanged), then `Undo the pair`.
- A pair with several of these codes is asked once, in `SUPERSET_HEAVY`'s order when it is among them; accepting
  records one `acceptedDecisions` item per finding.
- `Undo the pair`: for a `forcePair` pair, remove it from `overrides.forcePair` and run `plan-generate` with
  `--profile`; for a route-2 pair, run `plan-evaluate` with an `{op: "unpair", slot}` edit on the latest `draftHash`.
- `Accept this` for a route-2 pair: accepting writes the profile, and a profile change rebuilds the draft without
  route-2 edits, so first add the pair to `overrides.forcePair` and run `plan-generate` with `--profile`, then record
  the acceptance with the scope that run's finding gives for the same pair. If that run raises another code for it,
  ask again.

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
`slot` keys come from the summary's `sessions[].exercises[].slot`; `draftHash` is the draft's content hash
(`sha256:` plus 64 hex digits) as the latest plan summary reports it. When the summary reports none, use route 1
instead (a swap by route 1 is below). Tell the user that a later `plan-generate` rebuilds from the profile and drops
route-2 edits. An edit the engine refuses names its safety reason: explain it.

**Swaps.** Run `node engine/cli.mjs shortlist --plan <id> --slot <key>` with `--reason pain`, `--reason equipment`,
`--reason dislike` or `--reason other` when the user gives one. Offer up to 4 of its `options` (each is already safe
for this user), then apply the pick by route 2 (`swap`) or by route 1, which needs both overrides: `ban` the old
entry and `pin` the new one to that session. Before a route-1 swap, tell the user that a ban removes the old exercise
from every session of the plan, not only this one; when they want it kept elsewhere, use route 2. With
`--reason pain` only options no harsher than the current exercise are listed; when there are none, say so and offer
to drop or modify the exercise instead.

## 7. Custom exercises (permanent; consent first)

Only when the user wants a database exercise their Hevy catalog lacks (`catalog-sync` lists it in `unavailable` with
reason `not_found`) may the plan create it as a custom exercise in Hevy. Ask first and say plainly: it is created in
their Hevy account, the API cannot delete it (only the app can), and free accounts are capped at 7 custom exercises.
On a clear yes, add its entry id to `consents.customExercises` and run `plan-generate` again; the preview then lists
the create. Never add consent on your own.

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
5. Keep it current. When `translation.missing` is above 0, and after any profile change, edit, swap, pin or new
   injury region, run `node engine/cli.mjs phrases --plan <id> --lang <tag>` again: it lists every key the plan now
   needs. Translate only
   the keys not yet in `plans/_inbox/phrasebook.json`, keep the earlier translations of keys it still lists, drop the
   keys it no longer lists (they would be `PHRASE_UNKNOWN`), and run `plan-generate` again with `--phrasebook`.

## 9. Explaining the plan

Plain language, short sections, numbers from the summary only:

1. **Weekly structure.** The split (`split.planType`, `split.kinds`) and the sessions by title, with what each one
   trains. Full body: any session can follow any other, and a missed day just means doing the next one. Splits: do
   the sessions in order. When a muscle is trained only once a week (`FREQUENCY_ONCE`), say so and why.
2. **The sessions.** Per session: each exercise with sets x reps, starting weight, effort (explain RIR once), rest,
   warm-up sets if written, superset partners, and one short reason from `because` (section 10); mention its
   `alternatives` briefly.
3. **Weekly sets per muscle.** A compact table from `weekly`: muscle, sets, and its band (`floor` to `ceiling`, with
   `target`); name focus and maintenance muscles. Say that sets are counted fractionally (a direct set counts 1, a set
   that trains the muscle indirectly counts 0.5) and that Hevy's own "Sets per Muscle Group" statistic counts
   differently (it includes warm-up sets and uses coarser muscle groups), so its numbers will not match.
4. **Session time.** Each session's `estMin` against the cap (`budget.capMin`; the plan aims a little under it).
5. **Trade-offs.** Every `tradeoff` and `info` finding in plain words (section 11), and each accepted decision with
   what it means.
6. **Starting weights.** Every load with its basis and confidence (section 12), before anything is saved.
7. **Experience versus history.** When the user's stated level and the history's apparent level differ, say which
   one the starting weights used and why (the more conservative of the two; the load basis carries the engine's
   note when it gives one).
8. **Lean goal.** Say plainly that fat loss is driven by nutrition, which this planner does not plan; the plan keeps
   loads heavy so muscle is kept.
9. **Conservative plan.** When the profile is conservative, name the reasons in plain words and what they change.

Close with AskUserQuestion (header `Plan`): `Looks good` (Recommended: on to the preview), `Swap an exercise`,
`Change something else`.

## 10. Why an exercise was chosen (`because`)

`because` names the first reason the exercise beat its runner-up. Say it in plain words:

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
| `only` | the only suitable option for this slot |
| `id` | a close call between equally good options |

An unknown code: explain from the exercise's strengths without inventing a reason.

Explain every reason only from `because`, `params` and the finding codes. Never name an expert, a study or a source,
never quote a tier, score or rating, and never add a citation, unless the engine's output gives it.

## 11. Finding codes in plain words

**Decisions** (block until decided): `VOLUME_BELOW_FLOOR` (a muscle gets fewer weekly sets than the low end of its
range; `cause` says why: time, balance, ceiling, session cap, sets or no suitable exercise); `VOLUME_ABOVE_CEILING`;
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
(how the plan fits the time), `VOLUME_BELOW_TARGET`, `FOCUS_LIMITED`, `MUSCLE_EXCUSED` (no safe direct exercise, so the
muscle is trained indirectly), `BALANCE_WAIVED` (balance relaxed around an injury), `CARDIO_LIMITED` (leg volume kept
low because of their cardio), `FREQUENCY_ONCE`, `FREQUENCY_SCHEDULE_ONCE`, `INJURY_MODIFIED` (an exercise adjusted for
an injury), `DISLIKED_USED`, `LOVED_NOT_USED`, `DAYS_CAPPED`, `AUTO_COUNT_RAISED`, `HIGH_SKILL_KEPT`.

`MUSCLE_ZERO` is a block: an edit left a major muscle with no work; undo or change the edit.

## 12. Starting weights: value, basis, confidence

Show every entry of `loads` before the preview, grouped by session:

- **Value** in the user's unit as the engine prints it. Dumbbell loads are per dumbbell. An empty value means "find
  your working weight": explain the `instruction` (start light, add weight set by set until the reps land in the
  range at the target effort, and log what you used); the first week is calibration in any case.
- **Basis** in plain words: which of their recent sessions it came from, a related lift, a known lift they told you,
  or no history. Say when a long break lowered it.
- **Confidence** as the engine gives it, with one line on what it means (low: expect to adjust in the first session).
- **Flags** in plain words, never as codes: for example a load rounded to what their equipment allows, a machine from
  their previous gym ("about 40 kg on your previous machine"), or a unit that differs from their account.
