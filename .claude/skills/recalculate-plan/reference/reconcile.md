# Reconciliation: what changed in Hevy, and the engine's questions

Read this when `recalc-sync`'s report has routine changes or `questions`. The engine has already compared every plan
routine in Hevy with the copy it last wrote and sorted each difference; you explain the result and ask what it cannot
decide. Every answer is an option id recorded under `reconcile` in `plans/_inbox/answers.json`.

## Contents

1. Explaining the report
2. Asking the engine's questions
3. The question kinds
4. Deleted routines and folders
5. Safety answers and two answers on one exercise

## 1. Explaining the report

Each routine in `routines` has a `state` and `counts` by class. Turn them into one or two plain lines for the whole
plan, not a list per item:

| What the report says | What it means for the user | How to say it |
| --- | --- | --- |
| class `auto` | After a workout Hevy copies the weights and reps just logged into the routine (its "Update Routine Values" setting is on by default). The value matches the latest workout logged from that routine, so it is not an edit. | "Hevy copied your logged numbers into the routine after your workouts, as it does by default. That's normal: I'll set the plan's next targets." |
| class `display` | A ranged set shows a rep count; the plan keeps the range. | Nothing, unless asked. |
| class `mirror` | The user chose "Update Routine" at the end of a workout after reordering, adding, removing or swapping exercises or sets. | "You saved the changes from your last session to the routine; they count as your choice, and I'll ask about any that doesn't fit the plan." |
| class `edit` | The user changed the routine in the routine editor (or through another app connected to Hevy). | "You changed X in the app; that counts as your choice, and I'll ask if it doesn't fit the plan." |
| class `ambiguous` | A weight or reps change the engine cannot tell apart from a typo or an automatic update. | Asked as a `value` question. |
| class `stale` | Hevy shows an older layout than the plan's last write. | Asked as a `stale` question. |
| class `unmanaged` | An exercise the planner does not manage. | "I leave that one exactly as you have it." |
| state `deleted` | The routine no longer exists in Hevy. | Asked as a `deleted` question (section 4). |
| state `unexplained-update` | Hevy shows the routine as changed, but nothing visible through the API differs (most likely its routine-level note, which the API does not return). | One line; the `session-note` question follows only if this run writes that routine. |
| `repairs` | A workout the plan already used was edited or deleted in Hevy; the engine corrects its decisions. | "You edited your workout from <date>; I've corrected the plan to match." The preview lists the correction. |

Leave out `observations` (internal evidence) and the `info` lines that change nothing for the user. Never list item
keys, template ids or routine ids; name exercises as Hevy shows them and sessions by their routine title. Say a
change of the user's was "kept" only when no question of this run is about it (the report's `questions`, and later
the preview's `validator` questions); when one is, say that it comes up below.

An edit to an exercise the plan also has in another session holds for the session the user edited: from then on
that exercise progresses on its own there, and the other session keeps the plan's numbers. The same edit made in
every session that has the exercise keeps them together. "Put plan's back" on such an edit returns that session's
exercise to the plan's numbers; on an edit made alike in every session, it returns the exercise in all of them, so
say so before the user answers.

## 2. Asking the engine's questions

- Ask in the report's order (an interrupted save first), at most 4 questions per AskUserQuestion call. Each question
  arrives with `id`, `kind`, `header` (at most 12 characters), `text`, 2 to 4 `options` (`id`, `label`,
  `description`) and `recommended`.
- Word the `text`, labels and descriptions in the user's language, keeping their meaning, the exercise names, dates
  and numbers exactly. Put the recommended option first, its description starting "Recommended:". Map each answer
  back to its option id.
- Two exceptions carry no recommendation whatever the engine's `recommended` says (SKILL.md rule 9, D-051), because a
  question that times out can be submitted with its first option. An `injury-check` question is about an injury:
  describe every option neutrally, list the protective options first and "Doesn't bother it", the answer that clears
  the exercise, last. The `pending` question runs a write: "Not now" first (section 3).
- An option the engine did not offer is never added, except "Not now" on the `pending` question (section 3). When the
  user answers in "Other" with something none of the options covers, explain the choices again in plain chat and ask
  once more.
- A timed-out or empty answer, or one the tool submitted with the user marked away, is no answer, whatever option it
  names. An unanswered question works differently by where it came from:
  - A question of `recalc-sync`'s report (`deleted`, `baseline`, `folder`, `stale`, `removal`, `set-type`, `value`,
    `range-cleared`) left unanswered acts like "Not now": the routine it touches is skipped this run (nothing is
    written to it and its exercises wait), the rest of the run goes ahead, and it is asked again next run. Name that
    routine before the confirmation and in the summary.
  - A question the preview asks (`note-line`, `note-cleared`, `note-safety`, `session-note`, `validator`,
    `injury-check`, and progression's own) left unanswered means the preview prints no token, so nothing is written
    this run. Tell the user which question is open and that it comes back next run.
  - Where the engine offers "Not now", that answer skips only the routine it touches and lets the rest of the run go
    ahead. Say so in the summary.
- Every question text in one call must be unique, because answers come back keyed by the text. Engine texts repeat
  (a `value` question names only the session key; `note-safety` and the other note questions read the same for every
  exercise), so when wording a text add the session's routine title (from
  `node engine/cli.mjs plan-show --plan <id> --handover`) and, for a question with a `slot`, that exercise's name as
  `plan-show` lists it. Questions whose texts would still match go in separate calls. Never merge two question ids
  into one answer.

## 3. The question kinds

| Kind (header) | Raised when | How to present it |
| --- | --- | --- |
| `pending` (Update) | An earlier save was interrupted; the journal lists unwritten changes. The report then has `runId` null and no other question. | Ask before anything else, with no option recommended: "Not now" first (you add it: the engine may offer "Finish update" alone, every question needs at least 2 options, and a timed-out question must not run a write), then the engine's "Finish update" and "Discard it" when offered. Say what the save was from the text's written and remaining counts: the user confirmed it earlier, and finishing it writes only what is missing, never twice. Only an explicit "Finish update" (SKILL.md rule 1) runs the question's printed `command` exactly; the command may be days old and still valid. "Discard it" appears only while nothing was written yet: run the printed command with `--discard` in place of `--confirm`. "Not now", no answer or an away-submitted one runs nothing and ends the run; it is offered again next time. When `pendingApply.damaged` is true there is no command: say that the record of the interrupted save (its `file`) is damaged, that nothing more is sent, and stop. Once it is finished or discarded, run `node engine/cli.mjs recalc-sync --plan <id>` again and continue with its new `runId`. |
| `deleted` (Session) | A plan routine was deleted in Hevy. | Section 4. |
| `baseline` (Baseline) | A routine has no stored copy to compare with. | "Use plan version" writes the plan's version; "Keep Hevy's version" adopts Hevy's as the user's edits; "Not now" skips the routine this run. |
| `folder` (Folder) | A recreated routine needs the plan folder, which was deleted. | Section 4. |
| `validator` (Plan check) | An edit the user made in the app, or a value they set in an earlier run, breaks a plan rule. The text names the rule. | Explain the rule in one plain line (for example "a rest outside the range set for this kind of exercise", "two exercises in a superset that compete for the same muscles"). The options follow how strict the rule is: a safety rule (an injury, the health screen, sets to failure, the moderate prescription: section 5) offers "Put plan's back" and "Drop it" only ("Not now" in place of "Drop it" for the session's last managed exercise); another rule that cannot be kept offers "Put plan's back" first and "Keep mine unmanaged"; a precaution (`SUPERSET_HEAVY`) offers "Put plan's back" first and "Keep my change"; a preference offers "Keep my change" first, in the engine's order. When the text says the session would be reshaped to fit its time cap, say so before the user answers. When the text names a time margin (a session within the user's limit but past the time the plan allows), explain it in one line: the plan ends each session a few minutes before the limit so a slow set or a busy machine does not push it over; say how far over that line the session is, from the text's numbers. Such a session stays within the user's own limit, so "Keep my change" comes first, as the engine recommends, then "Put plan's back": kept, the planner records that estimate, so the question comes back only if the session grows longer. When the text says the session goes past the user's limit itself, the change cannot be kept: "Put plan's back" first, then "Keep mine unmanaged". A longer limit is the user's call and a check-in change ("Changes"), not an option of this question. Section 5 says what "Keep mine unmanaged" means in practice. When the same message also offers a change to that session (for example "Add a set" from a proposal), say how the two combine: accepted options apply one at a time, and one that no longer fits comes back blocked with its reason (D-033). |
| `injury-check` (Injury) | An exercise the planner does not know (one the user added) is in a session while an injury is reported at a region it was not cleared for. | Name the region in the conversation only. No option is recommended (section 2), whatever the engine's `recommended` says. Order: "Put plan's back" (restores the plan's exercise; offered only when the user swapped it in), then "Drop it" (removes it) or, when it is the session's last managed exercise, "Not now" (skips the routine this run), then "Doesn't bother it" (the user confirms it does not bother that area, and the plan keeps it). Ask it again if unanswered; never assume. |
| `stale` (Old layout) | Hevy holds an older layout of the routine. | "Re-apply plan" writes the plan's layout; "Keep Hevy's layout" adopts what Hevy has. |
| `removal` (Removed) | The user removed exercises or sets, usually with "Update Routine" after a session where they were skipped. | List what was removed. "Put them back" restores them; "Keep them out" adopts the removal; "Retire session" appears when nothing managed would be left. |
| `set-type` (Set types) | A failure set, drop set, or a warm-up after a working set, which the plan cannot hold. | The text names each set the plan cannot keep, by exercise, set number and kind: say them as given, never guess another. "Put plan's back" first, then the engine's second option: "Keep mine unmanaged" (that exercise stays as the user has it, no longer progressed by the planner; section 5), or "Drop it" when the text says the plan keeps every set short of failure (a safety question: section 5 gives its reason and options), or "Not now" in place of either when the session would be left with no exercise the planner manages. |
| `value` (Values) | Weight or reps changed in a way that may be a typo, a cleared value or an unusually large jump. | Show the exercise and the old and new values in the user's unit when the text gives them. When it gives only the session and a set count, say so plainly: name the routine, say that numbers there changed in a way no workout explains, and suggest a look at that routine in the Hevy app before choosing. "Keep Hevy's numbers" adopts them as the new target; "Use plan numbers" keeps the plan's. Never guess which exercise or values. |
| `range-cleared` (Rep ranges) | Hevy removed the rep ranges of a routine (asked once per plan). | "Restore ranges" keeps the plan's ranges; "Keep fixed reps" adopts fixed reps. Later runs apply the choice by themselves. |
| `note-line` (Note line) | The user edited a line of an exercise note that the plan also wants to change. | Show both versions. "Keep mine + new" keeps the user's line and adds the new one; "Use new line" replaces it; "Keep mine only" keeps the user's line alone. |
| `note-cleared` (Note) | The user emptied an exercise note. | "Leave it empty" or "Restore note", in the engine's order. The pain rule comes back on another exercise's note when one can carry it. |
| `note-safety` (Safety line) | The user deleted the pain-rule line (`STOP: sharp, rising or lingering pain -> stop; take the gentler swap or skip it today.`, with "Never hold your breath." added when the plan carries the breathing rule). | "Restore line" puts it back; "Not now" skips the routine this run. Explain why it matters: it is the pain rule seen at the gym. There is no option to leave it out. |
| `session-note` (Session note) | Hevy changed the routine in a way the API's reads do not show (most likely the routine-level note) and this run will write the routine. | "Re-send plan note" writes the plan's note again; "Skip session" leaves that routine alone this run; "Paste my note" asks the user, in plain chat, to paste the note's text, which goes in `freeText` under this question's id. Before they paste, remind them that shared routines and folders show the note, so it should hold nothing personal (no injuries or health details). |

## 4. Deleted routines and folders

- **`deleted`**: "Recreate it" makes a new routine with the plan's prescription in the plan folder. Say plainly that
  this is a new, permanent object in Hevy: the API cannot delete it, only the user can, in the app. It also appears in
  the preview's `writes` as permanent and is still sent only after the final "Apply changes". "Retire session" drops
  that session from the plan (the engine checks the plan still works and may offer a restructure). "Not now" skips it
  this run and asks again next time.
- **`folder`**: "Use My Routines" puts the recreated routine in Hevy's main routine list; "New plan folder" creates a
  new folder, also permanent; "Not now" skips the recreation this run.
- On a free Hevy account a recreated routine counts toward the 4-routine cap; if it would not fit, the preview fails
  with the free-account check, and the user can retire a session instead.

## 5. Safety answers and two answers on one exercise

- A rule about safety (an injury, the health screen, sets taken to failure, the moderate weights the plan keeps for
  some lifters) is never kept against the plan: the options are "Put plan's back" and "Drop it", or "Put plan's back"
  and "Not now" when the exercise is the last one the planner manages in that session ("Not now" skips that routine
  this run and the question comes back next run). Say why in one line, for example "that change loads an area we
  agreed to protect, so I can only put the plan's exercise back or drop it". Safety comes before preferences.
- When two questions touch the same exercise, the engine applies the more cautious answer; you do not need to
  reconcile them yourself, and you never pick an answer for the user.
- "Keep my change" records the user's choice as an accepted decision, so the exercise keeps progressing with their
  value. For a superset the user formed, its description says whether supersets are switched back on.
- "Keep mine unmanaged", in practice: the planner stops setting that exercise's weight, reps and note; it stays
  exactly as the user set it in Hevy and is no longer progressed or adjusted by the plan's rules. Say so in its
  description, and that the user can hand it back to the plan later by asking to undo that change (SKILL.md step 10).
- The moderate prescription: for some lifters (because of their health answers or their age) the plan keeps every set
  short of failure and every exercise at moderate weights (no heavy top set, no low-rep range). The engine decides when
  this applies, never you or the profile view: a `set-type` question about a failure or drop set, or a `validator`
  question about an app change or an earlier answer that breaks it (sets to failure, a lower rep range, a heavy top
  set), says so in its text, with who it is for and the rule it keeps (for example "Your health answers keep every set
  short of failure, so a failure or drop set cannot stay."). Give that reason in one line before the options, worded as
  the text gives it in the user's language. Never name or guess what lies behind a health answer, and never add a reason
  the text does not give. These are safety questions: "Put plan's back" first, then "Drop it" (the exercise with that
  set or range leaves the session, its history kept; any other set the question lists goes back to the plan's), or "Not
  now" when that exercise is the session's last managed one. "Keep mine unmanaged" is not offered for them, so never
  describe it. The user still decides between the engine's options.
