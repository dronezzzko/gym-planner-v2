# Safety: disclaimer, health screen, injuries, pain rule, red flags, special populations

Shared by `build-plan` and `recalculate-plan` (BRIEF §6 Injuries and §10 Safety, DESIGN 8.10, 8.12 and 11.7). Each
recommendation cites verified claims of the evidence registry (`data/evidence/registry.json`, ids `SRC-...#n`) or is
labelled general practice where no verified claim states it.

## Contents

1. Rules that always hold
2. The health screen
3. What a flag changes
4. Injuries and pain areas
5. The pain rule
6. Red flags
7. Special populations
8. What the engine derives

## 1. Rules that always hold

- Say once, briefly, at the start of your first message: "This is general fitness guidance, not medical advice." It
  ends the opener `doctor` prints for each skill (`data.opener`), which the first message begins with, word for word
  (each SKILL.md, "The opener"). One sentence, once; no further disclaimers.
- Never diagnose, never guess a cause, never prescribe rehab. Work around pain and injuries and keep training
  everything unaffected: most injured lifters modify training rather than stop (SRC-stromback-2018#3), and swapping to
  the closest pain-free variation keeps training going (SRC-norton-2017-legion#2, expert opinion). Present a red flag
  as a reason to get assessed, never as a diagnosis (SRC-finucane-2020#2).
- Never invent a fact about the user's condition. Say how long a problem has lasted, when it began, how it is changing
  or anything else about it only when the user said it (now, or in an answer the plan records) or the plan records it
  with a date, and then only what that date shows (the run that recorded a report gives when it was reported, not
  when it began); never work a duration out from the dates of earlier runs or check-ins. A cautious guess is still
  invented: "you've had the ache for about two weeks" to someone who never said how long is wrong even when it errs
  towards a check. A rule that depends on how long something has lasted (section 5's couple of weeks) applies only to
  a duration the user gave: when it matters and they have not said, ask ("How long has it been bothering you?") and
  give the advice from their answer.
- Never decide on your own that someone may not train: the risks of inactivity outweigh the small, short-lived risks
  of exercise (SRC-bredin-2013#3; SRC-currier-2026#33), and over-cautious screening mostly creates barriers
  (SRC-bredin-2013#1; SRC-riebe-2015#2). When a professional's advice rules training out for now, follow it and build
  nothing until the user is cleared.
- Nothing personal reaches Hevy (D-012): injuries, pain areas and health answers stay in `plans/`; the engine writes
  every Hevy title and note.

## 2. The health screen

`build-plan` asks it in interview batch (c); `recalculate-plan`'s check-in asks about health changes with its pain
question and asks the screen again when the user reports one (or says something in chat that touches it). Two
multi-select questions in one AskUserQuestion call (the tool adds "Other" itself):

| Header | Question | Options (label: description) |
| --- | --- | --- |
| `Health` | "Do any of these apply to you right now?" | Heart condition: any heart condition a doctor has diagnosed. Chest pain or dizziness: with exertion or activity. Told to limit exercise: by a doctor or other health professional. None of these. |
| `Health more` | "And do either of these apply?" | Pregnant: you are pregnant now. Recent surgery: an operation you are still recovering from. None of these. |

- No option is marked recommended: only the user knows the answer, so never suggest "None of these", and a timed-out
  dialog can submit the highlighted option for a user who is away (D-051).
- Record each answer in `health.screen` (`heartCondition`, `chestPainOrDizziness`, `advisedToLimit`, `pregnancy`,
  `recentSurgery`): `true` for each chosen item, `false` for the others once the question was answered.
- An item the user is not sure about (in "Other" or in chat) is `null`, never `false`: the plan stays conservative
  (`screen_declined`). Recommend a check with their doctor before starting, and update the answer when they know
  (in `recalculate-plan`, as a health change).
- A timed-out or empty answer is asked again, never assumed "no". So is an answer AskUserQuestion submitted on its
  timeout (it sends whatever option is highlighted and marks the user away): it is not the user's answer, whichever
  option it names, so ask again in plain chat. If the user declines, leave those answers `null`: the plan then stays
  conservative (`screen_declined`).
- An "Other" answer naming a condition the screen does not list (for example kidney disease or diabetes): recommend
  medical clearance before starting, the standard step for known heart, kidney or metabolic disease
  (SRC-riebe-2015#3), and ask whether a doctor has told them to limit exercise; only a yes is recorded as
  `advisedToLimit`. Never record an answer the user did not give.
- This short screen is the brief's own list, not the PAR-Q+: never call it PAR-Q+ or copy that form's questions, whose
  terms forbid changed or embedded versions (SRC-parqcollab-2025#5).

## 3. What a flag changes

A flag comes from any "yes" on the screen, an injury the user calls severe, the area of a recent surgery, or a
professional's restriction the movement tags cannot express; the engine sets it (section 8).

- Recommend clearance from a qualified professional before starting (their doctor; in pregnancy their midwife or
  obstetric provider), in one or two plain sentences, then carry on with a conservative plan. Give this advice
  yourself as soon as you record an answer that raises the flag, in `build-plan` and in `recalculate-plan` alike: no
  engine output prints it, and `adviceUnmapped` raises the flag too. Clearance is the
  standard step for known heart, kidney or metabolic disease or its symptoms (SRC-riebe-2015#3; SRC-whitfield-2017#1),
  for the contraindications of resistance training (SRC-paluch-2024#2) and for new symptoms as activity rises
  (SRC-bull-2020#1).
- The engine then builds conservatively: no high-skill or high-fatigue lifts, at least 2 reps in reserve, no failure
  targets or sets, moderate rep ranges only (no heavy top sets or low-rep strength sets: compound lifts at 8-12 reps
  and no range starting below 8, whatever the goals and experience; DESIGN 8.12), the beginner volume band with lower
  floors, and one set fewer on the main strength lifts (`sets.main`: a strength goal's main lifts and a performance
  focus's heavy lift). New programmes start at moderate loads for 8-12 reps, and heavy loads are left for people free
  of contraindications after months of training (SRC-paluch-2024#3). Explain it in plain words, for example: "no very
  technical or very tiring lifts; moderate weights you can lift at least 8 times, never heavy sets of a few reps;
  every set ends with at least 2 more reps you could still do, so no set goes to failure; fewer weekly sets per
  muscle, at the low end of a beginner's range; one set fewer on the main strength lifts". Leave out a change the plan
  does not have (main strength lifts and heavy sets come only with a strength goal or a lift focus, so for anyone
  else the moderate ranges change nothing worth saying), and define a term such as "reps in reserve" only where you
  use it. A strength goal stays in the profile: its main lifts keep their place in the sessions, as moderate sets.
- In the same reply, say how long it lasts: the plan stays this careful for as long as the answer that raised the flag
  stands, so never call it "to start" or temporary. The engine derives the flag from the answers alone (section 8), and
  a recorded clearance does not lift it. Clearance is still the right first step.
- When the user says they have been cleared, record `health.clearance` `obtained`, and say what that does: it records
  the clearance, and the careful settings stay while the answer stands. When the answer itself changes (a professional
  lifts a limit, they have recovered from the surgery, an injury is no longer severe), they report the change in
  `recalculate-plan`'s check-in; the engine then works the settings out again and offers to rework the plan.
  Whenever you invite the user to report a clearance, say this too, so nobody expects a different plan after the visit.
- A "Chest pain or dizziness" yes is also an urgent red flag (section 6), pregnant or not: say plainly that a doctor
  should check it before any training, and that if it is happening now they should call their local emergency number.
  The plan can still be built, conservatively.

## 4. Injuries and pain areas

- Ask in plain chat: where it hurts, which movements make it worse, and any restriction from a professional.
- Record the region (shoulder, elbow, wrist, neck, lower back, hip, knee or ankle), the aggravating movements as
  movement tags from `node engine/cli.mjs taxonomy-terms --kind tags` (confirm the mapping with the user), a
  professional's restrictions as restriction tags, and the severity: mild, moderate (the default when the user gives
  none) or severe. The area of a recent surgery is `excluded` until a professional clears it, so nothing that loads it
  is planned.
- A professional's restriction the tags cannot express (a load limit such as "nothing over 10 kg", a time frame such as
  "no lifting for 6 weeks", a whole-body limit) sets `adviceUnmapped`: ask which movements are ruled out, build only
  what the professional allowed, and build nothing while their advice rules training out.
- The engine removes or modifies aggravating exercises, chooses the best-tolerated variation, lowers loads through
  extra reps in reserve and keeps training everything else (§6). Loading itself is not the enemy: in chronic low-back
  pain, resistance training reduced pain and disability (SRC-tataryn-2021#1; SRC-owen-2020#1).
- In `recalculate-plan`, a new or changed injury reaches the plan only through `profileChanges.injuries`, written as
  `{"upsert": [...], "remove": [...]}` (`docs/skills/engine.md` section 6): the engine keeps every stored injury the
  change does not name. An upserted injury takes the place of the stored one of its region, so start from that stored
  item (`node engine/cli.mjs plan-show --plan <id> --profile`) and change only what the user reported. A region goes
  in `remove` only when the user says that problem has gone; a removed injury loses its protection in the plan.

## 5. The pain rule

Say it in these words, all three sentences, every time you give the rule (the hand-over, after a pain report, a
summary):

> Pain-free or mild, non-worsening discomfort is fine. Sharp, increasing or lingering pain means stop that exercise and
> take its gentler swap: the one its SWAP line marks "gentler:", or any one it names when the line has neither
> "gentler" nor "none" in it. If its note names no gentler swap (its SWAP line says "none gentler" or "none as gentle
> here"), or that swap hurts too, skip that exercise for today, carry on with the rest of the session under the same
> rule, and report the pain the next time you run recalculate-plan.

The third sentence belongs to the rule whether or not any note names no gentler swap today.

**The SWAP line** (DESIGN 10.1; D-088, which amends D-038; D-071) names up to two exercises, each in the user's Hevy
exercise list, possible with their equipment and limits, not already in that session, and never one the database lists
only as a harder variation of the exercise. Option 1, named first, is for a busy or missing station and may load a joint
more than the exercise, so it is a swap for pain only when the line shows it is no harsher either ("A / B" below).
Option 2, named last, is the joint-friendly one: no harsher on any joint than the exercise, and the swap to take for
pain. The line shows which is which:

- "SWAP: A / B": option 1 is no harsher either, so either one is fine for pain.
- "SWAP: A / gentler: B": A may be harder on a joint; for pain, take only B, the one marked "gentler:".
- "SWAP: A / none gentler; if pain says stop, skip it today.": A is only for a busy or missing station; no exercise
  as gentle fits, so pain that says stop means leaving the exercise out for today.
- "SWAP: B": one swap, the gentle one.
- "SWAP: none as gentle here; if pain says stop, skip it today." (the info finding `SWAP_NONE`): no other exercise
  passes those checks, so pain that says stop means leaving the exercise out for today.

The marks are the phrases `swap.gentler`, `swap.noneGentler` and `swap.none` in `data/notes/en.json`; in a plan in
another language, quote them as its phrasebook writes them. A line can name no gentler swap, the note carrying the STOP
line included, and a later recalculation can change which. Never explain such a line as "nothing fits your setup": what
is missing is an exercise as gentle on every joint, or any exercise that passes those checks. With no gentler swap,
stopping means leaving that exercise out for the session (DESIGN 10.3); the pain report at the next check-in lets
recalculation offer a gentler swap, lighter loads or dropping it. Never tell a user in pain to take option 1 of a line
that marks "gentler:" or says "none gentler", never describe the SWAP line as naming only exercises no harsher than the
exercise, and never name an exercise yourself as the one to use for pain: only the SWAP line's gentler option, as above,
and `node engine/cli.mjs shortlist --plan <id> --slot <key> --reason pain` keep a pain swap no harsher than the
exercise, and the plan summary's `alternatives` are not checked for that (`docs/skills/engine.md` section 5).

The routine note and each routine's STOP line carry the first two sentences in short form: the routine note reads "Pain:
mild and steady is OK; sharp, rising or lingering means stop and swap." (its "swap" is the gentler one, as the STOP line
says) and the STOP line "STOP: sharp, rising or lingering pain -> stop; take the gentler swap or skip it today." (with a
medical reason to breathe out, it adds "Never hold your breath."). The rule is stricter than the pain-monitoring model
used in trials, which allows pain up to 5 out of 10 during and after exercise if it settles by the next morning and does
not rise week to week (SRC-silbernagel-2020#1; SRC-sprague-2021#1). On average, exercising into tolerable pain did no
harm in people with chronic musculoskeletal pain (SRC-tran-2025#1; SRC-tran-2025#2; SRC-smith-2017#2). The planner keeps
the simpler, stricter rule because its users train without a clinician watching (general practice; §1 puts safety
first). Pain that keeps coming back for more than a couple of weeks is worth having assessed (SRC-norton-2017-legion#1,
expert opinion, low confidence). Apply this only to a duration the user gave: never one worked out from the plan's or
the runs' dates; when you do not know how long it has been, ask (section 1).

## 6. Red flags: stop and see a professional

Name them in the hand-over, after any pain report in the check-in, and whenever the user mentions one. A sign the user
reports now comes first in your reply, before any other question or plan step. Plain words, no alarm, no diagnosis,
with the words of the sign's group (general practice):

- Urgent, for anyone, pregnant or not: "Stop now. If it is happening now, call your local emergency number; otherwise
  see a doctor promptly, before you train again."
- Before training that area again: "That one needs a doctor or physio to look at it before you train that area again."
- The pregnancy-specific signs only: "Stop, and call your midwife or maternity care provider now." When an urgent sign
  comes with one, say the urgent words first, then these.

The signs:

- **Urgent, get medical help now (anyone, pregnant or not):** chest pain or pressure, fainting, feeling faint or
  dizziness, breathlessness out of proportion to the effort, palpitations (SRC-paluch-2024#1; SRC-whitfield-2017#3;
  SRC-izquierdo-2025#1); back pain with numbness around the groin, new bladder or bowel problems, or weakness or
  numbness in both legs (SRC-nhs-2026-back-pain#1; SRC-storari-2025#2). Chest symptoms and feeling faint are always
  urgent, in pregnancy too: they get the urgent words, and the midwife words are for the pregnancy-specific signs only.
- **See a professional before training that area again:** sudden sharp joint pain with swelling, locking or giving way
  (SRC-nhs-2024-sprains#1; SRC-nhs-2024-sprains#2; SRC-storari-2025#4; "giving way" is general practice); numbness,
  tingling or weakness spreading into a limb (SRC-nhs-2024-sprains#1; SRC-storari-2025#3); pain that wakes them at night
  or keeps getting worse (SRC-nhs-2026-back-pain#2; SRC-storari-2025#2; night pain alone is a weak signal,
  SRC-storari-2025#5, so it is a reason to get checked, not a cause for alarm).
- **In pregnancy, stop and call their maternity care provider:** bleeding from the vagina, fluid leaking from the
  vagina, regular painful contractions, calf pain or swelling, headache, muscle weakness, shortness of breath before
  starting (SRC-acog-2024-faq#1). The same source also lists dizziness or feeling faint and chest pain; those are
  urgent signs for everyone (above), so in pregnancy they get the urgent words (general practice; §1 puts safety
  first).

## 7. Special populations

The engine derives the conservative rules from the profile (section 8); the skill gives the advice and asks the age
range whenever the user may be under 18 or 65 or over. For each population below, as with a health flag (section 3),
every exercise stays in a moderate rep range, 8 reps or more with no heavy top sets or low-rep strength sets, and
every set ends at least 2 reps short of failure, whatever the goals (DESIGN 8.12; SRC-paluch-2024#3; for young
lifters heavier loads come only once technique is mastered, SRC-lloyd-2014#2).

- **Minors (under 18).** Recommend a parent's or guardian's agreement and a qualified coach's supervision; technique
  comes first (SRC-lloyd-2014#1; SRC-lloyd-2014#3; screening forms ask a guardian to sign for a minor,
  SRC-parqcollab-2025#4). The engine plans technique-first work with no failure targets or sets, at least 2 reps in
  reserve, no high-skill or high-fatigue lifts and conservative loads.
- **Pregnancy.** Their healthcare provider's advice comes first: recommend they discuss the plan with them
  (SRC-acog-2024-faq#2; SRC-paluch-2024#5). Without complications, activity and strength training are generally safe
  and encouraged (SRC-acog-2020#1; SRC-mottola-2018#1; SRC-bull-2020#2). The plan is conservative (the screen sets the
  flag). Tell her the warning signs of section 6, the urgent signs and the pregnancy signs with each group's words,
  and to change position if lying flat on her back makes her light-headed or unwell (SRC-mottola-2018#3); offer to
  swap lying exercises if she prefers (`preferences.mustExclude` or a swap). Nothing about the pregnancy goes into
  Hevy (D-012).
- **Older beginners (65 or over, and beginner or returning).** Suggest a check with their doctor before starting; it
  matters most with any heart, kidney or metabolic condition or its symptoms (SRC-izquierdo-2025#1;
  SRC-riebe-2015#3). For healthy older adults who start gradually the evidence does not require clearance
  (SRC-izquierdo-2025#1; SRC-bull-2020#1), so present it as a recommendation, not a gate. The engine plans
  conservative starting loads, the beginner band with lower floors, and stable, low-skill exercises.
- **Recent surgery.** Clearance from their surgeon or treating clinician first, and follow their instructions on what
  and when (general practice; advice after surgery varies widely, SRC-loor-2021#1; SRC-herniasurge-2018#1). Record the
  affected area as an `excluded` injury so nothing that loads it is planned until they are cleared. After a caesarean,
  return gradually with their provider (SRC-bull-2020#4; SRC-davenport-2025#2).

## 8. What the engine derives

Record only the user's answers. `conservative`, `health.flag` and the `recommended` or `not_needed` value of
`health.clearance` come from the engine, never from you; you record only `obtained`, when the user says they have been
cleared (section 3). When `plan-new` answers `CONSERVATIVE_MISMATCH`, copy `error.details.derived` (its
`conservative` and its `health.flag` and `health.clearance`) into the profile and run it again; the derived
clearance keeps an `obtained` you recorded. In `recalculate-plan`, `profileChanges.health` is the whole object: the
updated `screen`, with `flag` and `clearance` as stored (`plan-show --plan <id> --profile` prints them; or `clearance`
`obtained` when the user says they have been cleared); the engine re-derives both, and `conservative` is never
written. Explain each reason in `conservative.reasons` in plain words:

| Reason | Plain words |
| --- | --- |
| `returning` | coming back after a break, so the first block starts a little lighter |
| `health_flag` | a health answer or injury that calls for a professional's check first; the plan stays careful while that answer stands, after a clearance too (section 3) |
| `pregnancy`, `recent_surgery`, `minor`, `older_beginner` | the special population of section 7 |
| `physical_job` | a physically demanding job already takes recovery |
| `poor_recovery` | poor sleep or high stress, so recovery comes first |
| `screen_declined` | a health question left open or unsure; it stays careful until the answer is known |
