# Review log

Optional findings from independent reviews, logged and left as the execution plan directs (only requirement,
correctness and safety findings are fixed). Each line: finding id, then the problem as the reviewer stated it.

## Stage 2 design review (2026-11-21, workflow wf_ae13ebd9-21c)

- REQ-62: Several core questions have more than 4 possible answers (plan type has 5; days 1-7; session length; exercise count; focus), but the design does not say how they fit AskUserQuestion's 2-4 opti
- REQ-63: 'Version' creates a new plan named '<name> (2)' with no recorded link to the original plan, and the suffix can push a 57-60 character name past the 60-character planName limit.
- REQ-64: R-07-049's test needs a documented spread for 'weekly work stays even across muscle groups' in balanced plans; no such tolerance is defined.
- REQ-65: R-04-041/R-04-042 say every working set carries rep_range and R-08-010 says a null weight always comes with a 'find your working weight' instruction; duration types carry no rep_range and reps
- REQ-66: The pound factor and the minor defaults of 16.3 are documented only in DESIGN.md; R-07-108's and R-02-036's checks look in DECISIONS.md.
- REQ-67: The database has no 'banned' concept, so R-03-022's check (adequate evidence on any entry marked banned) has nothing to run on.
- REQ-68: R-04-083's check expects an offered list of the 8 creatable types; custom creation takes the type from the database entry, so no list is offered and none is designed.
- REQ-69: R-05-021's check expects a boolean long-length field; the design uses a three-value enum.
- REQ-70: Planned easy weeks exist only as a priority-4 suggestion when the user runs recalculation; the plan state records no schedule, so R-06-060's check ('the plan state schedules an easy week') can
- REQ-71: Loads are lowered (one more RIR) only at stress 2 or more; exercises with stress 1 at an affected area keep normal loads, while R-06-103 asks for lower loads on exercises that involve the area
- REQ-72: No check ties strength loading to about 80 % of 1RM; with the calibration margin, week-one strength loads land near 70-77 % of the estimate (for example 5 reps at 2-3 RIR with the 10 % beginne
- REQ-73: The stall proposal can recommend SWITCH_TO_DOUBLE, which is not one of the brief's four change kinds (rep range, variation, set count, easy week).
- REQ-74: Drop-off is used only when rirMin >= 2, so for most non-beginner targets (1-2 RIR) effort is never inferred from drop-off, which R-09-066 states unconditionally.
- REQ-75: R-09-084's second check expects a dry run to leave the plan directory unchanged; recalc-sync and recalc-preview write run folders under plans/<plan-id>/runs/.
- REQ-76: Every routine note ends with 'General guidance, not medical advice.', so previews that show routine notes repeat the disclaimer, against 'once and briefly'.
- REQ-77: The preflight reads process.versions.node directly with no seam, so R-11-031's 'mocked old version' unit test has no designed way to inject a version.
- REQ-78: Outputs are capped by list length but no byte bound is defined for R-02-016's 'under a fixed size bound' test.
- REQ-79: Each entry names a progression method, but methodFor derives the method from level, goal and role and ignores the entry's field, so the database can state a method the plan never uses.
- REQ-80: Entries sorted by id and 2-space formatting are stated, but db-validate does not check them, so a reviewer-unfriendly diff can pass.
- REQ-81: The date format for start_date and end_date is not specified, while R-04-025 requires full ISO 8601 date-times.
- REQ-82: The design names no tool or command for the gate-5 live check (the one consented write path against the real API, saving raw status and bodies to the cache), although Stage 4 must build it.
- COR-20: verifyRun reads runMaxAgeHours (24) from the Rules object, but it is not one of the rules keys. RULE_KEYS must equal section 6b exactly, and both 6b and rules.schema.json have 136 keys without
- COR-21: The flag-value pattern ^[A-Za-z0-9._:/-]{1,128}$ excludes '\', yet the portability table says flags accept '/' or '\'.
- COR-22: The shared caches .cache/hevy/workouts.json and write-budget.json are read, modified and written without a lock; only plans have locks. history-sync and recalc-sync for different plans, or Bas
- COR-23: The plan id is the slug of planName, matching ^[a-z0-9][a-z0-9-]{0,39}$. A Cyrillic, Greek or CJK name (the skills work in the user's language) produces an empty slug, and no fallback is defin
- COR-24: When the key is in HEVY_API_KEY, every Bash or PowerShell command Claude runs inherits it, so 'env', 'printenv' or 'node -e "console.log(process.env)"' would print it into the conversation. Th
- COR-25: The fixture database in the generator design's Appendix A uses tags that are not in 6a's closed movementTags list (squat, leg_press, row, vertical_pull, curl, face_pull, reverse_fly, anti_exte
- COR-27: The 6c plan-file example contradicts itself. The head track's rx.target is 7, while this version's only changelog item is LOAD_UP from target 10 to 6, the bottom of 6-10, as progression.target
