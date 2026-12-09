# The check-in

Read this before step 5, and on a nothing-new run answered "All good" (section 1). The check-in asks only what the
logged workouts cannot show, in as few AskUserQuestion calls as the topics need (usually two), then short plain-chat
follow-ups for what the user reports. Every question can be skipped; a skipped answer leaves the decision to the
data. The pain-hold and Pain and health questions are asked again only after a timed-out, empty or away-submitted
answer; a decline the user types is accepted (section 1). Never ask what the sync already showed (sessions done,
weights lifted, dates).

## Contents

1. Which questions to ask
2. The questions: pain and health, recovery, effort, swaps
3. The questions: changes and body weight
4. Follow-ups: pain and injuries
5. Follow-ups: swaps
6. Follow-ups: schedule, time, equipment, goals, experience and health
7. Writing the answers

## 1. Which questions to ask

The sync report's `checkin` has two lists. `checkin.painHolds` holds the region of every active pain hold (lighter
loads the plan put on exercises that load a painful area): ask each region's question, always, also after "All good"
on a nothing-new run. `checkin.ask` holds the ids of the topics that apply this run: ask those, and no others.

| Topic id | Question (sections 2 and 3) |
| --- | --- |
| `pain` | Pain and health |
| `recovery` | Recovery |
| `sessionsFelt` | Effort |
| `swaps` | Swaps |
| `profileChanges` | Changes |
| `bodyWeightTrend` | Body weight (listed only for a lean goal whose trend Hevy's body measurements do not show) |

Read the shared safety text (`docs/skills/safety.md`, named in SKILL.md) before asking.

Keep each question to one line. Ask them in the order of sections 2 and 3, filling each AskUserQuestion call with up
to 4 questions, so most runs need two calls (three when several pain holds are active). When the user volunteers
something in passing ("my knee was sore on Tuesday"), follow it up even if they skipped the question. Use the labels
and descriptions below as written and add no hint that steers an answer (never "pick this if you've just come back
after a break").

**In plain chat** (no AskUserQuestion): number the questions and letter their options (a, b, c), so neither is
confused with a heading, and use that reply format every run. A reply example never fills in a pain-hold or Pain and
health answer: show its place ("1: your answer, 2: a, 3: a, ...") and say that those questions need the user's own
answer, since none has a default (SKILL.md rule 9).

Pain and health questions carry no recommended answer (D-051): their options are described neutrally and the answer
that reports nothing is never listed first, so nobody under-reports pain by taking the first option (a question that
times out can be submitted with its first option, and safety comes before brief §7's recommended default). A
timed-out or empty answer, or one the tool submitted with the user marked away, is asked again for the pain-hold and
Pain and health questions, and counts as `skipped` for every other question, whatever option it names.

**A decline the user types** ("I'd rather not say", "skip that", in "Other" or in chat) is their answer: accept it
without pressing and never ask that question again this run. It records nothing new:

- A pain-hold question declined: write no `checkin.pain` entry for that region; the hold and its lighter loads stay
  as they are (only a "Better" or "Gone" answer ends one).
- Pain and health declined: write no `checkin.pain` entry and no `profileChanges` for it. Say in one line that the
  pain rule still holds (stop any exercise that hurts and take its gentler swap or skip it today) and that they can
  report pain at any time.
- The health screen, asked again after a health change, declined: write each item the user did not answer as `null`
  in `health.screen` (section 7), so the plan stays conservative (`screen_declined`, the safety text's section 2).
- The nothing-new question (SKILL.md step 3) declined: go on as for "All good" below.
- Any other question declined: `skipped`, as for a skipped answer.

Name each declined question in the summary (section 7).

**A nothing-new run answered "All good"** (SKILL.md step 3):

- Active pain holds (`checkin.painHolds` not empty): ask only their region questions (section 2), write the answers
  file with them and run step 6's preview.
- An easy week in progress: run `node engine/cli.mjs plan-show --plan <id>`; when its `planState` is `EASY_WEEK`, say
  that the easy week is still on (the routines in Hevy hold its lighter version) and to run the update again once
  each session has been done once at the lighter level, about a week: that run returns to the planned loads.
  `REENTRY`: the plan is building back after a break, step by step.
- No pain hold and `reentryDue` null: stop and change nothing, with one encouraging line and when to run it next
  (preview-apply.md section 8, which also covers an easy week). When the user mentions missed sessions, say that the
  plan stays as it is and that, if sessions keep being missed, a later update may suggest fitting the plan to fewer
  days; never say that the misses don't count.
- `reentryDue` set (a long break before training again): say how long the break has been, write the answers file
  without check-in input and run step 6's preview: it returns kind `none` with the `REENTRY` proposal ("restart about
  N % lighter?"). Record the answer as a decision, preview again, and confirm and apply as usual when it prints a
  token; after a decline nothing changes in Hevy and only the answer is kept, so it is not offered again for this
  break.

## 2. The questions: pain and health, recovery, effort, swaps

Order: each active pain hold region, then Pain and health, Recovery, Effort, Swaps.

**Each region in `checkin.painHolds`** (header: the region's name, for example "Shoulder" or "Lower back"): "How is
your <region> now, compared with last time?" No option is recommended.

| Label | Description | `status` |
| --- | --- | --- |
| Worse | It hurts more; I'll ask what it feels like. | `worse` |
| About the same | No real change; the lighter loads stay on exercises that load it. | `same` |
| Better | Easing off; the weight builds back toward where it was, usually about half the gap at each step up. | `better` |
| Gone | No pain at all now. | `gone` |

Record each answer as a `checkin.pain` entry (`{"region", "status"}`, plus `quality` for `worse`). A timed-out or
empty answer is asked again; the lighter loads stay in place meanwhile. A typed decline: section 1.

**Pain and health** (header "Pain/health"; multiSelect on; no option recommended): "Any new pain, injury or health
change since last time, or a change in an old one?" When the profile view (section 7) holds stored injuries without
an active hold, name their areas in the question ("..., or a change in your knee?"), so a stored problem area is asked
about every run; the areas are named in the conversation only, never in Hevy.

| Label | Description | Next |
| --- | --- | --- |
| Something new | A new ache, pain or injury. | section 4, new pain |
| An old one changed | An area you told me about got better, worse or went away. | section 4, changed injury |
| Health change | For example a pregnancy, a heart condition, chest pain or dizziness with exertion, an operation, or new advice from a doctor to limit exercise. | section 6, health |
| Nothing new | No new pain, no injury change and no health change. | nothing |

"Nothing new" together with another choice: follow up the other choice. A timed-out or empty answer is asked again;
never record "no pain" or "no health change" for it. A typed decline: section 1.

**Recovery** (header "Recovery"): "How have recovery, sleep and energy been lately?"

| Label | Description | `recovery` |
| --- | --- | --- |
| About normal | Recommended: nothing stood out; your logged sessions decide. | `ok` |
| Good | Well rested and recovering well between sessions. | `good` |
| Poor | Tired, sleeping badly or sore for days; the plan may ease off. | `poor` |
| Skip | Leave it to the logged data. | `skipped` |

**Effort** (header "Effort"): "How did the sessions feel overall?"

| Label | Description | `sessionsFelt` |
| --- | --- | --- |
| About right | Recommended: challenging but doable. | `about_right` |
| Too easy | You could have done a lot more. | `too_easy` |
| Too hard | Struggling to finish, or wiped out afterwards. | `too_hard` |
| Skip | Leave it to the logged data. | `skipped` |

**Swaps** (header "Swaps"): "Any exercise you'd like to swap?"

| Label | Description | Next |
| --- | --- | --- |
| No swaps | Recommended: keep the current exercises. | nothing |
| Swap something | Tell me which one and why. | section 5 |

## 3. The questions: changes and body weight

Order: Changes, then Body weight.

**Changes** (header "Changes"; multiSelect on): "Has anything changed in your schedule, session time, equipment or
goals?"

| Label | Description | Next |
| --- | --- | --- |
| Nothing changed | Recommended: same days, time, equipment and goals. | nothing |
| Days or time | Training days per week, or how long a session can be. | section 6 |
| Equipment or gym | New gym, home setup, or something no longer available. | section 6 |
| Goals or level | Goals (lean, strength, mass), focus, or experience. | section 6 |

"Nothing changed" together with another choice: follow up the other choice.

**Body weight** (header "Body weight"; only when the goals include lean and the topic is in `checkin.ask`): "Over the
last few weeks, has your body weight gone down, stayed about flat or gone up?"

| Label | Description | `bodyWeightTrend` |
| --- | --- | --- |
| Not sure | Recommended if you haven't weighed in; it changes nothing. | `skipped` |
| Going down | Trending down. | `down` |
| About flat | Roughly the same. | `flat` |
| Going up | Trending up. | `up` |

Say once, plainly: fat loss is driven by nutrition, which this planner does not plan; the trend helps read whether
strength is holding while weight comes down.

## 4. Follow-ups: pain and injuries

**What you say back** about any pain, injury or health answer, a pain-hold region's (section 2) included: only what
the user said (now, or in an answer the plan records) or the plan records with a date (the safety text's section 1).
Never state how long a problem has lasted, when it began or how it is changing unless they told you; never work a
duration out from the dates of runs or check-ins. When a duration would change your advice (the safety text's section
5: pain that keeps coming back for more than a couple of weeks is worth having assessed), ask how long it has been,
and advise from their answer.

**New pain.** Ask in plain chat, one short message, these four things: where it is; which movements or exercises bring
it on; what it feels like (mild and steady, or sharp, getting worse, or lingering after training); and whether a
doctor or physio has advised anything. Then:

- **Red flags first.** Check what they describe against the full red-flag list of the safety text (its section 6),
  and name the red flags after every pain report, as that text says. A red flag they describe gets that section's
  words for its group, before anything else: an urgent sign (chest pain or pressure, fainting, feeling faint or
  dizziness, breathlessness out of proportion to the effort, palpitations, back pain with numbness around the groin,
  new bladder or bowel problems, weakness or numbness in both legs; chest symptoms and feeling faint are always urgent,
  in pregnancy too) means, for anyone, stop now, and call the local emergency number if it is happening now, otherwise
  see a doctor promptly before training again; a sign of the second group (sudden sharp joint pain with swelling,
  locking or giving way; numbness, tingling or weakness spreading into a limb; pain that wakes them at night or keeps
  getting worse) means a doctor or physio before training that area again. Only the pregnancy-specific signs (bleeding
  or fluid leaking from the vagina, regular painful contractions, calf pain or swelling, headache, muscle weakness,
  shortness of breath before starting) get "Stop, and call your midwife or maternity care provider now."; when an
  urgent sign comes with one, say the urgent words first, then these. If a professional has ruled training out for
  now, follow that advice and change nothing until they are cleared.
- **Region**: one of `shoulder`, `elbow`, `wrist`, `neck`, `lower_back`, `hip`, `knee`, `ankle`. Pain elsewhere that is
  not a red flag: say the planner can only protect these joint areas, and record the nearest one only if the user
  agrees it fits.
- **Quality** (`quality`): `mild`, `sharp`, `increasing` or `lingering`, from their description.
- **Exercises** (`exercises`): the template ids of the plan exercises they name, as
  `node engine/cli.mjs plan-show --plan <id>` lists them (`templateId`); none when they name none.
- **Movements**: run `node engine/cli.mjs taxonomy-terms --kind tags` and map the movements they describe to tag ids
  whose `group` is that region (`aggravatingTags`); a professional's restriction maps the same way
  (`restrictionTags`). Read the mapping back in plain words before writing the tags ("so: overhead pressing and
  dips?") and adjust it until the user agrees. When the advice holds something tags cannot say (a load limit, a time
  frame, a whole-body limit), set `adviceUnmapped` to true and ask which movements the professional ruled out; map
  those as `restrictionTags` the same way.
- **Severity**: `mild`, `moderate` or `severe` from their words; `moderate` when they give none; `excluded` for the
  area of a recent surgery until a professional clears it.
- **Clearance**: when the severity is `severe` or `excluded`, or `adviceUnmapped` is true, recommend clearance from a
  qualified professional yourself, in one or two plain sentences, as the safety text's section 3 says; the preview
  prints no such advice. The engine keeps the plan conservative from this answer. When the user says they have been
  cleared, record it as section 7's `health` item says.

Record it twice: in `checkin.pain` (`{"region", "status": "new", "quality", "exercises"}`) and as an item of
`profileChanges.injuries.upsert` (section 7), with `region`, `severity`, `aggravatingTags`, `restrictionTags`,
`adviceUnmapped`, `description` and `professionalAdvice` (null when none). The last two hold the user's own words (at
most 300 characters each); they stay local and never reach Hevy.

**Changed injury** (a problem area already in the profile, as section 7's profile view lists it, without an active
hold): ask which area and how it changed (better, same, worse, gone), then record it in `checkin.pain` with that
`status`. For `worse`, also ask what it feels like (`quality`) and run the red-flag check above. For `gone`, ask
whether to remove it from their profile; only on an explicit yes, put its region in `profileChanges.injuries.remove`
(section 7).

**Active pain hold answered "Worse"**: ask what it feels like (`quality`), run the red-flag check, and say plainly to
stop any exercise that hurts and take its gentler swap or skip it today (the pain rule, `docs/skills/safety.md` section
5: never option 1 of a SWAP line marked "gentler:" or "none gentler"). The engine recommends a joint-friendlier swap.

## 5. Follow-ups: swaps

1. Ask in plain chat which exercise and why. The reason is `pain`, `equipment` (busy, missing or broken), `dislike`
   or `other`.
2. Find the exercise's slot key (`slot`) in `node engine/cli.mjs plan-show --plan <id>`.
3. Run `node engine/cli.mjs shortlist --plan <id> --slot <key> --reason <reason>` with the user's reason (`pain`,
   `equipment`, `dislike` or `other`); with `pain` it lists only options no harsher on that area. Offer up to three
   of its options in the order listed, with a short reason from each option's `reasons`, plus "You choose" (the
   planner takes the first eligible swap). Without a reason from the user, ask once more; if they still give none,
   use `other`.
4. Add `{"kind": "SWAP", "slot": "<key>", "reason": "<reason>", "entryId": "<picked entry>"}` to `requests`, leaving
   out `entryId` for "You choose".
5. An empty shortlist means no suitable substitute fits their equipment and injuries (`NO_PAIN_SWAP`: the exercise
   is not in the planner's database, so no gentler swap can be picked): say so plainly, and that the exercise stays
   unless they would rather drop it or have the planner reduce it.
6. The preview settles every request: the swap is in its `changes`, or its `suggestions` say why none was made
   (`NO_ELIGIBLE_SWAP`, `SWAP_ENTRY_BLOCKED`), which you tell the user as reference/preview-apply.md section 6 says.

A swap wanted because of pain is also a pain report: ask section 4's new-pain questions for it and record both, so the
other exercises that load that area are protected too.

## 6. Follow-ups: schedule, time, equipment, goals, experience and health

Ask each with AskUserQuestion when it has a short list of answers, in plain chat otherwise. Each becomes a field of
`profileChanges`, written as section 7 says.

| Change | Ask | Field |
| --- | --- | --- |
| Days per week | how many days, and whether that is reliable week to week | `schedule` (`days`, `reliable`) |
| Session length | the longest a session can be, in minutes | `sessionCapMin` (15 to 180) |
| Exercises per session | a number from 3 to 12, or "you decide" | `exercisesPerSession` (a number or `"auto"`) |
| Equipment or gym | location; what they have (run `node engine/cli.mjs taxonomy-terms --kind items`; items come grouped, so ask group by group, multiSelect); what is no longer available; the smallest plate and dumbbell steps; a new gym | `equipment` (`location`, `items`, `exclude`, `grids`, `gymChanged` true for a new gym) |
| Goals | lean, strength, mass (multiSelect, at least one) | `goals` |
| Focus | a muscle or a lift to prioritise (`node engine/cli.mjs taxonomy-terms --kind focus`, or for a lift `node engine/cli.mjs exercise-search --q <slug>` with the lift's name as a hyphenated slug such as `bench-press`) | `focus` |
| Experience | beginner, intermediate, advanced, or back after a break (only when the user says so: a missed week is not one, and the planner offers a lighter restart by itself after a long break, `reentryDue`) | `experience` |
| Health | the health screen of the safety text (its section 2), asked again when the user reports a health change (the Pain and health question's "Health change", or in passing); or a professional's clearance obtained | `health` (section 7) |
| Plan type or supersets | only when the user asks for a different split or superset preference | `planType`, `supersets` |

A health change: first run section 4's red-flag check on what the user describes (an urgent sign such as chest pain or
pressure, fainting, feeling faint or dizziness gets its urgent words before anything else, in pregnancy too), then ask
the safety text's health screen again. A health-screen "yes" or a new pregnancy, surgery or medical advice: follow the
safety text (clearance from a qualified professional recommended, a more conservative plan, never a diagnosis); for a
recent operation, also record the affected area as an `excluded` injury (section 4). A change of days, time or plan
type can make the engine offer a restructure; it explains the options in the preview.

## 7. Writing the answers

- `checkin`: `{"pain": [...], "recovery": "...", "sessionsFelt": "...", "bodyWeightTrend": "..."}`, with `skipped` for
  every question not asked or skipped, and `pain` empty when nothing hurts.
- `profileChanges`: only the fields that changed, shaped as `schemas/profile.schema.json` says. Their stored values
  come from `node engine/cli.mjs plan-show --plan <id> --profile` (its `profile`: the plan's current profile and
  nothing else). Never open `plans/<id>/plan.json` (it also holds the logged workouts) and never show the profile
  raw. Never write `conservative`: the engine derives it. Leave `profileChanges` empty when nothing changed.
  - The list fields `injuries` (items keyed by `region`), `knownLifts` (keyed by `entryId`), `goals`, `optOuts` and
    `excludedMuscles` (each value its own key) can be written as `{"upsert": [items], "remove": [keys]}` (one of the
    two may be left out). The engine merges it into the stored list: every stored item not named stays where it is, an
    upserted item takes the place of every stored item with its key or is added at the end, and a removed key drops
    its items. A key both upserted and removed, or a removed key the stored list does not hold, is an input error.
  - Every other field, the objects `health`, `equipment`, `schedule` and `preferences` among them, replaces the
    stored field whole: take its stored value from the profile view, change only what the user reported, and write
    the whole field.
- `injuries`: always `{"upsert": [...], "remove": [...]}`, never the whole list, so no stored injury loses its
  protection by mistake. Upsert each new or changed injury as a whole item. When its region is already stored, the
  upserted item takes the place of that region's stored items: start from the stored item, change only what the
  user reported and keep its tags and advice (two stored items for one region: upsert both). A region goes in
  `remove` only when the user explicitly agreed to remove it (section 4, `gone`).
- `knownLifts` and `bodyweight`, when the user tells you a weight: record it as given, with its unit, never
  converted: a lift `{"entryId", "weight", "unit", "reps", "rpe", "date"}` (`unit` `kg` or `lb`, the weight per
  dumbbell or the pair total the way they log dumbbells), a body weight `{"value", "unit", "source": "interview",
  "date"}` with today's date. The engine derives the kilograms.
- `health`: the whole object: `screen` with every answer as the safety text's section 2 records them (`null` for
  one not answered), `flag` as the profile view shows it, and `clearance` `obtained` when the user reports clearance,
  as shown otherwise. Only `obtained` is yours to set; the engine re-derives `flag` and `clearance` (the safety text's
  section 8).
- An input error from `recalc-preview` (exit 2, `INPUT_SCHEMA` with a path such as `profileChanges.equipment.grids`
  or `profileChanges.injuries.remove[0]`): fix that field in the answers file, checking the profile view again for a
  stored key and asking the user again only for a value you lack, and run it again.
- In the summary, mention answers that were skipped or not sure, so the user knows the data decided those, and each
  question the user declined (section 1): nothing was recorded for it and the existing protections stay.
