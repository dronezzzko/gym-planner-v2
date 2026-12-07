# Reconciliation and sync

Design for the hard question "Sync, exactly-once processing and telling Hevy's automatic routine updates from
deliberate edits" (key `reconciliation-and-sync`): how `recalculate-plan` syncs and reconciles (brief §9, "Sync" and
"Reconcile"). Dated 2026-11-21. Status: judge synthesis of three independent drafts (snapshot diff, event ledger,
causal attribution); not yet reviewed by an agent that did not write it (BUILD-RULES, "What counts as verified").

Sources: `docs/BRIEF.md` §1, §2, §4 ("Hevy rewrites routines by itself"), §7 (saving), §8, §9, §10, §11;
`docs/PLATFORM-FACTS.md` section 2 and rows H-APP-1/2/3/4/5/7/8/9/10, H-RT-3/7/8/9, H-RD-2/3/4/9/11, H-ACC-2/9,
H-LM-2/5, sections 4.2 and 4.4; `docs/HEVY-API.md` (events feed, `Routine`, `Workout`, routine POST and PUT, gotchas);
`docs/DECISIONS.md` D-001, D-010, D-012, D-013, D-015, D-016. Shape facts used (from PLATFORM-FACTS, Stage 1b): GET
returns no routine-level `notes` key; unranged sets have no `rep_range` key; some ranged sets carry a numeric `reps`
and some ranges have `end: null`; workout `start_time` uses an offset form while `created_at` and `updated_at` use a
millisecond `Z` form, so every timestamp is parsed, never compared as text. Examples use the synthetic fixtures in
`test/fixtures/hevy/` and Hevy's public catalog ids (D-010); nothing here comes from the owner's training data.

Provenance. The structure, alignment, classification table, per-exposure ledger and most examples start from the
snapshot-diff draft. Grafted from the event-ledger draft: the rule that a value change is adopted silently only when no
workout from that routine could have written it, the count check against known workout ids, the merge base being the
last generated lines (not the last pushed note), and question ids derived from content. Grafted from the
causal-attribution draft: the feasibility window (a workout saved after the routine's last change cannot explain it),
the stale-base case, `rest_seconds` null equal to 0, asking once per plan when ranges vanish with an automatic update,
the conservative correction default, and the read-back always becoming the baseline. Errors fixed that were in all
three drafts: a `400` on a routine GET was treated as "deleted" (PLATFORM-FACTS H-ACC-9: a 400 is never "not found"),
and the HTML "Cannot GET" 404 that means the endpoint changed was not separated from a real "Routine not found"
(treating it as deleted would offer to recreate every routine, creating permanent duplicates). Other fixes are listed
in section 8.

## 1. Decision summary

1. **Baseline and drift.** After every write the planner reads the routine back and stores its canonical form as the
   routine's baseline `B`; when a run adopts edits without writing, the current state becomes the baseline. Drift is a
   field-by-field diff of Hevy now (`C`) against `B`. Because both are server reads, server-side normalisation never
   shows up as drift. The exact payload sent is kept too, for verification and recovery.
2. **Automatic updates.** A value difference (weight, reps, duration or distance of one set) is Hevy's automatic
   update when the set equals, on every value field, the corresponding set of the newest workout from that routine that
   was saved after the baseline and no later than the routine's last change, in any recorded version of that workout
   (R-09-025: the latest workout logged with the routine). A value that only an older workout explains is asked about.
   Ranged and fixed sets are treated alike (D-016, H-APP-9). The plan's target wins.
3. **Unexplained values.** A value change no workout explains is adopted as the user's target only when nothing
   could have written it automatically and it is not suspicious: no workout from that routine performing that
   exercise was saved since the baseline, no unseen workout was deleted, the value was not cleared, the ratio is not
   typo-sized, and it is not harder than the plan's value by more than `MAX_ADOPTED_HARDER_CHANGE`. Otherwise the user
   is asked, with the easier option recommended (for assisted exercises more assistance is easier). So an automatic
   update from any workout saved since the baseline can be misread only as a question, never as a silently adopted
   edit (invariant I6). Reps shown on a set that keeps its rep range are display data, never a target (H-APP-7).
4. **Structure.** If Hevy's current structure (`[template, set types]` per exercise, in order) equals a feasible
   workout's, the change is the in-workout "Update Routine" choice: it is adopted, except that removed exercises and
   sets are asked about (recommended: put them back), because skipping something once is weak evidence of wanting it
   gone (brief §9: "Repeatedly skipped: ask why"). If that workout started before the baseline was written, it saved
   an old layout over the plan's update: ask, recommending re-applying the plan. Any other structural change is an
   editor edit and is adopted, as are rest, superset, title, folder and rep-range changes. The validator then runs on
   the adopted plan. An adopted rest, and a superset pair the user formed, stay the user's in later runs too
   (`restSource`, `supersetSource`, 2.4).
5. **Ranges cleared with an automatic update** are asked about once per plan, and the answer is remembered.
6. **Exercise notes** use a line-level three-way merge between the last generated lines, Hevy's note and the new
   generated lines. Our lines are found by exact text, so they are recognised wherever the user moved them. DO and
   PROGRESS lines are refreshed (§8); HOW and SWAP change only after a swap, when a safety input changes, when the
   user asks for a refresh, or when a kept line no longer fits its note's budget (`DESIGN.md` 10.6, evaluated in every
   run; a line the user edited or deleted is theirs and is not counted), and the STOP line follows its exercise
   (2.3.8). User lines stay where the
   user put them. Edited generated lines, cleared notes and deleted safety lines raise questions. User text is never
   cut, moved or rewritten without an answer.
7. **The routine-level note** is authoritative locally and re-sent with every write (H-RT-9, H-RT-7). When the
   routine's `updated_at` moved and nothing readable, no edit and no workout save explains it, the user is asked
   before the routine is written.
8. **Deleted routines.** A JSON or empty 404, or a 200 without `routine`, means deleted in the app: offer to recreate
   it (or retire the session, or not now). An HTML "Cannot GET" 404 means the endpoint changed, and a 400 is a request
   error: both abort the run, and neither ever offers recreation (H-ACC-9).
9. **Exactly once.** The unit is an exposure: the working sets one workout gave one planned track. Each exposure is
   attached to at most one decision for its whole life. A workout's performance fingerprint detects edits. An edit
   re-attaches its exposures to the same decision (never re-opens them), and a deletion detaches them. The track's
   latest affected decision is then re-decided: an easier result is applied, a harder one is reported and left to the
   next session, and decisions that newer ones superseded, or that were made under other rules, are only reported.
   A seeded property check (section 7) found no violation in 300 random sequences, while two mutants failed.
10. **Sync.** The events feed is read from a cursor with a 7-day overlap, a settle re-read and per-id dedupe. A count
    check runs against the known workout ids, with a full pull when it fails and every 14 days. A derived workout cache
    keeps bodies, earlier versions and tombstones. Pending work is "cache minus ledger", so a declined preview loses
    nothing. Any read failure aborts the run with nothing changed.
11. **Matching** goes by `routine_id` first (including ids of recreated routines): the session's planned exercises
    are aligned with the workout's. Then it goes by exercise wherever it was performed, choosing the track whose rep
    range best fits the median working reps. A second pass gives exercises swapped in this run their own sets.
12. **Writes** happen only in `apply` with the confirm flag (D-013). A write-ahead journal comes first. A fresh GET
    before each write must match the preview. Every write is read back and verified (the content and a later
    `updated_at`), and a mismatch marks the version unverified. Nothing is ever retried blindly, and a 400 is never
    resent.
    The commit is atomic, and partial commits are allowed. A run with nothing new sends only GETs and leaves the plan
    file untouched.
13. **Questions are data.** The engine emits them, and the skill asks them in AskUserQuestion batches. A routine with
    an unanswered question is not written, and its tracks keep their evidence open.

## 2. Algorithm

### 2.0 Terms, invariants and commands

| Term | Meaning |
| --- | --- |
| Session | One planned workout; one Hevy routine. `routineIdHistory` keeps the ids of earlier routines that held it. |
| Track | One planned exercise slot with its progression state; key such as `A0`. |
| `B(R)` | Baseline: the canonical read-back after the planner's last write to routine `R`, or the `C(R)` acknowledged at the last commit. Each baseline exercise also stores its `trackKey`. |
| `C(R)` | The canonical form of `R` as GET returns it in this run. |
| `D(R)` | The canonical form of the payload this run would send. |
| Candidate | A workout from `R` that could have changed `R` since `B` (2.3.6). |
| Exposure | The working sets one workout contributed to one track; key `<workoutId>@<trackKey>`. |
| Decision | One progression outcome for one track in one run; its `basis` is the exposure keys it consumed. |

Invariants (each has a test, section 7):

- **I1** An exposure key is attached to at most one decision for its whole life.
- **I2** Every live ledger entry carries the fingerprint of the workout version whose exposures are stored.
- **I3** A run that reports `nothingNew` sends only GET requests, leaves `plan.json` and the history untouched, and
  leaves the derived sync cache at a fixed point (an immediate second run leaves it byte-identical).
- **I4** After a committed write or acknowledgement, `B(R)` equals what Hevy held for `R`.
- **I5** Hevy writes happen only in phase 5, behind the confirm flag (D-013, BUILD-RULES 1).
- **I6** A value change on an exercise that a workout saved since the baseline performed is never adopted silently:
  it is either explained as automatic or asked about.
- **I7** No text the user added to an exercise note is removed, moved or rewritten without an answer.

Engine subcommands, each one simple `node` command with flags and file paths (D-001):

- `sync` runs phases 0 to 2 with GET requests only. It writes the derived caches and always writes the run folder
  `plans/<plan-id>/runs/<run-id>/` with `reconcile.json` (`nothingNew: true` included), so a check-in after "nothing
  new" has a run to preview against; `plan.json` is untouched either way. Safe to pre-approve.
- `preview --answers <file> --checkin <file>` runs phases 3 and 4. It is pure, and writes only the run folder.
- `apply --run <run-id> [--confirm]` runs phases 5 and 6. It is the only command that writes to Hevy, and
  `--confirm` is required whenever the run's proposal contains a Hevy write. A run that only adopts edits or records
  evidence commits through `apply` without a Hevy write.

The rule engine is a pure function owned by the progression design:
`decide(stateBefore, exposures, context, rules) -> {outcome, stateAfter, rule, reason}`. The skill words the engine's
questions, collects answers and check-in input, and explains the report (brief §2).

### 2.1 Phase 0: recover an interrupted apply

Runs only if `plans/<plan-id>/journal.json` exists (4.4).

1. For each entry that is not `verified`, request `GET /v1/routines/{id}` (or, for a `post` entry without an id,
   search the plan folder for the exact title created after `sentAt`, H-RT-3). Map the response with 2.2's status
   table. Then compare the canonical result `X` with the entry:
   - `written`: `writeDiffs(entry.desired, X, null)` is empty (2.5).
   - `not-written`: `X` has the entry's `preUpdatedAt` and `preHash`.
   - `unknown`: anything else. `deleted` is a JSON 404.
2. If every entry is `written`, commit the staged version with each read-back as its baseline. Nothing is recomputed,
   so progression cannot be applied twice.
3. Otherwise raise question `pending`:
   - "Finish update" (recommended) re-runs phase 5 for the remaining entries, each after a fresh pre-write check.
   - "Discard it" is offered only while no entry is `written` or `unknown` (`DESIGN.md` 8.1 change 24; otherwise
     `apply --discard` refuses with `JOURNAL_NOT_DISCARDABLE`, and only "Finish update" remains). It deletes the
     journal and commits nothing: the head, its baselines and every exposure stay as they were, so the next run decides
     them again.
   - An `unknown` entry is shown field by field and never resolved silently.

### 2.2 Phase 1: sync (GET only)

1. **User.** `GET /v1/user/info`, for `weight_unit` and `is_pro`; then `GET /v1/body_measurements` (all pages, H-RD-8)
   into the shared body-weight cache, so phase 4 uses the current body weight for weighted and assisted work and the
   report can say whether measurements already show the trend (`bodyWeight: {latestDate, trendCovered}`:
   `trendCovered` when at least two measurements in the last 28 days lie at least 14 days apart; the check-in then
   skips the body-weight question, R-09-045).
2. **Events.** Request `GET /v1/workouts/events?since=<cache.since>&page=p&pageSize=10` for `p = 1, 2, ...`:
   - Re-read `page_count` from every page. Stop after the last page, or at an empty page or a 404.
   - Settle check: fetch page 1 again. If it holds an `(id, timestamp)` pair not seen yet, read all pages again, at
     most `SETTLE_RETRIES` times. If the feed still moves, set `feedUnsettled` (information; the overlap catches it
     next run).
   - If `page_count > MAX_EVENT_PAGES`, skip the feed and do a full pull (step 4).
3. **Dedupe and cache update** (pure, 2.3.2):
   - Per workout id, keep the event with the later timestamp (`workout.updated_at`, or `deleted_at`). When the times
     are equal or missing, a deletion wins. Unknown event types and events without an id are counted and skipped.
   - Upsert each `updated` body (canonical, 2.3.1) whose `start_time` is at or after `CACHE_FROM`; older workouts only
     update `knownIds`. When the fingerprint differs from the cached one, move the old body to `previous`, keeping the
     last `VERSIONS_KEEP`.
   - A `deleted` event tombstones the cached workout and keeps its last body; for an id never seen, the tombstone
     records only `deleted_at`.
   - Update `knownIds`. Then advance the cursor: `since := max(since, floorToSecond(maxEventTs - EVENTS_OVERLAP_MS))`,
     written as `YYYY-MM-DDTHH:MM:SSZ`. The first value is `floorToSecond(activeFrom - EVENTS_OVERLAP_MS)`.
4. **Count check and full pull.** Request `GET /v1/workouts/count`.
   - When the count differs from `|knownIds|`, or `lastFullPullAt` is older than `FULL_PULL_EVERY_DAYS`, page through
     `GET /v1/workouts` (pageSize 10, up to `page_count`; H-RD-2).
   - Upsert every fetched workout whose `start_time` is at or after `CACHE_FROM`.
   - Only if the pull completed and the number fetched equals `workout_count`, tombstone every cached live id that was
     not fetched (`deleted_at: null`, source `full-pull`), and replace `knownIds`.
   - If the count still differs, report `countUnresolved` and continue.
5. **Routines.** Page through `GET /v1/routines` up to `page_count`, indexed by id, keeping the later `updated_at` when
   an id appears twice. Request `GET /v1/routines/{id}` for each active plan routine missing from the pages, and map
   the response:

   | Response | Status | Action |
   | --- | --- | --- |
   | 200 with a `routine` object | `present` | reconcile |
   | 200 without `routine`; 404 with a JSON body (live: `{"error":"Routine not found"}`) or an empty body | `deleted` | question `deleted` (H-RT-9, H-ACC-9) |
   | 404 with `text/html` or a "Cannot GET" body | `endpoint-changed` | abort the run with a plain message; never offer recreation |
   | 400 | `request-error` | abort the run and show Hevy's `error` text; a 400 is never "not found" (H-ACC-9) |
   | 401 | `key-invalid` | abort with the key message |
   | 429, 5xx or timeout, after the client's read retries | `transient` | abort; nothing has been written |

6. **Folder.** Request `GET /v1/routine_folders/{folderId}`. A 200 is information. A JSON 404 sets `folderDeleted`,
   which matters only when a routine must be recreated (folders are permanent, H-RT-8). Other responses map as above.
7. The cache is written atomically when its canonical content changed. Nothing else is written in phase 1.

### 2.3 Phase 2: reconcile (pure)

`reconcile(plan, cache, routines, {runId}) -> ReconcileReport`. It reads no clock and performs no I/O.

#### 2.3.1 Canonical forms

One function canonicalises a GET body and a request payload alike (`NRoutine`, 4.1); another canonicalises workouts.

- Exercises and sets are ordered by `index` when present, otherwise by array order (stable sort).
- `supersetId = superset_id ?? supersets_id`, relabelled 0, 1, 2 by first appearance. Supersets are compared only
  through partner sets, so renumbering by Hevy is not drift (H-APP-8).
- `restSeconds`: an integer, with `null` read as 0 (Hevy's client loads null as 0, "Off"; H-APP-8).
- `reps`, `rep_range.start`, `rep_range.end`, `duration_seconds` and `distance_meters` pass through `Math.round`;
  GET types them as `number` (H-RT-9), and a non-integral input is reported as `nonIntegral`. `weight_kg`, `rpe` and
  `custom_metric` become finite numbers or null.
- `repRange` is null when the key is absent, null, or has a null `start`; otherwise `{start, end}`, where `end` may be
  null.
- Notes: Unicode NFC, CRLF or CR to LF, trailing spaces and tabs removed from each line, the whole text trimmed, and
  an empty result becomes null. The routine-level note is `{readable: true, text}` when the key exists on the object
  and `{readable: false}` otherwise.
- Titles get NFC and a trim. Timestamps are parsed and re-serialised with `toISOString()`. `custom_metric` is left out
  of `NRoutine`, because floors and steps types are excluded from plans (H-EX-2). Unknown keys are ignored.
- Equality: weights within `WEIGHT_TOL_KG`; `null` equals only `null`; everything else is exact.
- Workouts (`NWorkout`, 4.2) keep `id`, `routineId`, `startTime`, `endTime`, `createdAt` and `updatedAt`, and for each
  exercise `templateId`, `supersetId` and every set's `type`, `weightKg`, `reps`, `durationSeconds`, `distanceMeters`,
  `rpe` and `customMetric`. Titles, descriptions, notes and media are dropped, which is less personal data on disk.
- **Fingerprint**: the SHA-256 hex digest (`node:crypto`) of the canonical JSON of the performance view
  `{routineId, startTime, endTime, exercises: [{templateId, supersetId, sets: [...]}]}`. Canonical JSON sorts object
  keys recursively, drops `undefined`, keeps array order and writes `-0` as `0`. A title, description, note or media
  edit therefore keeps the fingerprint (E16).

#### 2.3.2 Workout transitions (the ledger state machine)

Transitions compare the cache with the ledger in `plan.json`, not the raw feed, so work found in a run that ended
without a commit is still pending next time. Ids are processed in ascending order.

| Cache | Ledger entry | Transition | Effect at commit |
| --- | --- | --- | --- |
| live | none | `NEW`, or `PRE_PLAN` if `startTime < activeFrom` | match (2.3.3); ledger `matched` with the fingerprint and the plan version used, or `ignored` when no exposure results; `PRE_PLAN` changes nothing |
| live | `matched` or `ignored`, same fingerprint | `SAME` | none |
| live | `matched`, new fingerprint | `AMENDED` | re-match against the stored version; re-attach and detach; repair (2.3.9) |
| live | `ignored` or `deleted`, new fingerprint | `NEW` | as `NEW` (an undeleted id is reported as an anomaly) |
| tombstone | `matched` | `DELETED_AFTER_MATCH` | detach every exposure; repair (2.3.9); ledger `deleted` |
| tombstone | `ignored` | `DELETED_IGNORED` | ledger `deleted` |
| tombstone | `deleted`, or none and the id was known | `SAME` | none |
| tombstone without a body | none | `DELETED_UNSEEN` | flags every routine whose `B.updatedAt` is earlier than `deleted_at`, or every routine when `deleted_at` is missing (`unseenDeletion`, 2.3.7) |

#### 2.3.3 Matching performed work to planned tracks

For each `NEW` or `AMENDED` workout `W` that is not pre-plan:

1. `P` is the plan version active at `W.startTime` (the latest version applied at or before it). For `AMENDED`, use
   the version stored in the ledger, so old and new exposures are comparable.
2. `S` is the session of `P` whose current id or `routineIdHistory` contains `W.routineId`. It is none when the id is
   null or belongs to a routine outside the plan.
3. **By routine first.** If `S` exists, align `S`'s planned exercises (reference) with `W`'s exercises (2.3.4):
   - A matched pair is an exposure (`matchedBy: "routine"`); moved pairs count too.
   - A swap pair records `substituted {trackKey, by: templateId}`, and the performed exercise goes to step 4.
   - A removed planned exercise records `skipped` (input for §9's "repeatedly skipped").
   - An added performed exercise goes to step 4.
4. **Then by exercise, wherever it was performed.** For each exercise `e` not yet attached, in workout order:
   - If `W` already has an exposure for `e.templateId`, append `e`'s working sets to that exposure's `extras`. A
     workout has one exposure per template, so a back-off entry never counts twice or feeds a second track.
   - Otherwise the candidates are the active tracks of `P` with that template and no exposure from `W`. With no
     candidate, `e` is `unplanned`.
   - Pick by `FIT_ORDER`. Let `m` be the median reps of `e`'s working sets. `d` is 0 when `m` lies in the track's
     range (a fixed target `r` counts as `[r, r]`) and otherwise the distance to the nearer bound. Order by `d`, then
     `|m - midpoint|`; then, for a workout without a session `S` (step 2: a free workout, or one logged from a
     routine outside the plan), the session that plans the most of the workout's templates (each
     distinct template the workout performed with at least one set that is not a warm-up, counted once per session
     that holds it in any slot, managed or not), so two slots that fit the reps alike go to the session the workout
     was done as; then the smallest difference between the working sets `e` performed and the slot's planned working
     sets; then session order, then position. A duration or distance exercise has `d = 0`. Every key comes from the
     workout and the plan version alone, so a re-match of an `AMENDED` workout orders the candidates the same way.
     `matchedBy: "exercise"`, and the fit is recorded. (Stage 6 finding P9-01: a free workout done as session C fed
     the slots of session A, which plans the same exercises and comes first in session order.)
5. **Exposure content.**
   - `sets`: the working sets, meaning type not `warmup`, with `reps > 0`, or for duration and distance types a
     positive duration or distance.
   - `droppedSets`: the count of other non-warm-up sets, such as 0 or null reps (PLATFORM-FACTS 4.4).
   - `possiblePlaceholder`: every working set equals its set's target weight and range start, with `rpe` null.
     Ticking without typing logs exactly that, so the session is weak evidence (PLATFORM-FACTS 4.4).
   - `matchedBy`, the fit, `startTime`, and `decisionId: null` (open).
6. **Second pass** (after phase 3): for this run's `NEW` and `AMENDED` workouts, exercises left `unplanned` or
   `substituted` are matched again against tracks this run created from adopted swaps and additions. A kept swap
   therefore receives its own sets as the new track's first exposure (E7).
   - **Its own sets, even where another session plans the exercise** (Stage 6 finding P4F-03: the incline press the
     user swapped into C and saved fed A's incline press by exercise, and C's kept swap started with no exposure, at a
     week-one calibration). In a workout done as a session `S` (step 2), an exercise that step 4 gave a slot by
     exercise is one the user swapped in or added in `S`, since `S` did not plan it at that place. When this run keeps
     a swap or addition of that template in `S`, the exposure moves to `S`'s new slot while it is open (key, track and
     the ledger's `exposureKeys` change; `possiblePlaceholder` becomes false, as for every second-pass exposure), so
     the kept swap's track counts those sets, the other slot's does not, and the workout keeps one exposure per
     template. An exposure a decision has consumed stays with it (I1: exposures never move between decisions).
   - An exercise no exposure covers goes to the new slot of its template in the session the workout was done as
     first, then to the first such slot in routine order.
   - The same holds for the routine's earlier workouts since the baseline (`Kall`) whose sets are still open, as when
     an earlier run skipped the routine and the track that took them.
   - An `AMENDED` workout is re-matched against its stored version, which lacks the new slot: the slot that received
     the template takes it again (2.3.9) and the version's by-exercise exposure of that template is dropped, so the
     sets never return to the other slot.

#### 2.3.4 Exercise identity and alignment

```js
// Reference keys are ordinal: `${templateId}#${k}` (k-th occurrence). Other-side exercises take the key of the
// reference occurrence they match, or `${templateId}#new${q}`.
function assignKeys(ref, other) {
  const refKeys = ordinalKeys(ref), otherKeys = Array(other.length).fill(null);
  for (const T of templatesInFirstAppearanceOrder(ref, other)) {
    const r = indexesOf(ref, T), o = indexesOf(other, T);
    if (r.length && r.length === o.length) { o.forEach((j, q) => { otherKeys[j] = refKeys[r[q]]; }); continue; }
    // Counts differ: the order-preserving matching of size min(|r|,|o|) with the highest total similarity;
    // ties go to the lexicographically smallest index tuple on the longer side.
    if (r.length && o.length) for (const [i, j] of bestOrderPreservingMatching(r, o, sim)) otherKeys[j] = refKeys[i];
    let q = 0; for (const j of o) if (otherKeys[j] === null) otherKeys[j] = `${T}#new${q++}`;
  }
  return { refKeys, otherKeys };
}
// sim(a, b) = (a.sets.length === b.sets.length ? 2 : 0)
//           + for each set index j < min(len): [same type] + [same repRange] + [same weight within tolerance]
function align(ref, other) {
  const { refKeys, otherKeys } = assignKeys(ref, other);
  const refPos = new Map(refKeys.map((k, i) => [k, i]));
  const matched = otherKeys.flatMap((k, j) => (refPos.has(k) ? [j] : []));
  const anchors = lis(matched.map((j) => refPos.get(otherKeys[j]))).map((t) => matched[t]);
  const moved = matched.filter((j) => !anchors.includes(j));
  // Gaps run between consecutive anchors, with sentinels (-1, -1) and (ref.length, other.length). Inside each
  // gap, removed reference entries and added other entries are paired in order as swaps; leftovers stay
  // removed or added.
  return { refKeys, otherKeys, matched, moved, ...pairInGaps(anchors, removed, added) };
}
// lis(p): len[i] = 1 + max len[j] over j < i with p[j] < p[i]; the first j reaching the maximum wins, and the
// sequence ends at the first i with the maximal length (deterministic).
```

#### 2.3.5 Diff items (`B` against `C`)

- Routine level: `title`; `folder`; `routineNote`, only when readable on both sides.
- Exercise level: `moved`, `swap`, `removed`, `added`, `rest`, and `superset` (the partner set changed; a swapped-in
  exercise's partners are named by the key it replaced). Also `exerciseNote`.
- Set level, by position for `j < min(len)`: `setType`, `repRange`, and one `value` item per set listing every
  differing field of `VALUE_FIELDS`. Beyond that length: `setAdded` and `setRemoved`.
- A swap pair has no field items, because the new exercise is taken whole.

#### 2.3.6 Candidates

- `Kall(R)`: cached workouts, live or tombstoned with a body, whose `routineId` is `R`'s id or in its
  `routineIdHistory`, and that are `NEW` this run or have `createdAt >= B.updatedAt - SKEW_MS`. These are the workouts
  saved since the baseline.
- `K(R)`: the members of `Kall(R)` with `createdAt <= C.updatedAt + SKEW_MS`, the ones that could have written `C`.
  Both lists are sorted by `createdAt` descending, then id descending.
- Each candidate has **variants**: its current body, its earlier bodies (newest first, up to `VERSIONS_KEEP`), and for
  a deleted workout its last body. A workout edited or deleted after it updated the routine still explains what it
  wrote.
- `coincident(W)`: `|W.createdAt - C.updatedAt| <= SKEW_MS`, meaning the routine's last change happened at `W`'s
  save. In the shared fixture the routine changed 308 ms after the workout was saved (E1).

#### 2.3.7 Classification (ordered; the first applicable rule wins)

For a `value` item, the corresponding set in a workout variant is the set at the same index when that exercise has as
many sets as `C`'s, otherwise the set with the same ordinal among warm-up sets or among working sets. The workout's
exercise is found with `assignKeys(C.exercises, variant.exercises)`.

| Rule | Items | Condition | Class | Consequence |
| --- | --- | --- | --- | --- |
| U1 | any item on an exercise that is unmanaged in `B` | none | `unmanaged` | kept as Hevy has it; never classified further |
| V1 | `value` | the newest candidate in `K` that has a corresponding set (any of its variants) has it equal to `C`'s on every value field | `auto` (source `W`) | discarded: the plan's target is written (D-016) |
| V2 | `value` not V1 | with that same newest candidate, fields equal to it are automatic, the rest are residual (no such candidate: all residual). A match with an older workout is never automatic: R-09-025 and PLATFORM-FACTS H-APP-9 count a change as automatic only when it matches the latest workout logged with the routine, so an older match stays residual and is asked (V4 `workout-since-baseline`) | residual empty: `auto` | the automatic fields are discarded in every case |
| V3 | residual | `reps` is residual and the set is ranged in both `B` and `C` | `display` for `reps` | discarded, info line: ranged sets carry `reps: null` and the plan keeps the range (H-APP-7) |
| V4 | remaining residual | any reason: `workout-since-baseline` (a member of `Kall` contains this exercise with at least one set); `unseen-deleted-workout`; `value-cleared` (a field became null); `possible-typo` (new/old outside `[TYPO_RATIO_LOW, TYPO_RATIO_HIGH]`); `large-harder-change` (harder than `B` by more than `MAX_ADOPTED_HARDER_CHANGE`, by template type) | `ambiguous` | question `value` |
| V5 | remaining residual | none of the above | `edit` | adopted as the user's target; the track is pinned this run (2.5) |
| R1 | `repRange` from a range to null | the same set's reps are automatic: its `value` item is `auto`, or `reps` is among its automatic fields (V2) while another field is residual, as when the user typed a weight after Hevy's copy cleared the range; the range follows Hevy's copy of the reps, not the user's other field (Stage 6 finding P9 R-01) | by `policy.rangeClearedByAuto`: unset gives `auto-range` and question `range-cleared`; `restore` gives `auto`; `adopt` gives `edit`; the source is the workout the reps came from | the value item's residual field alone is the user's (V4 or V5), so "Keep Hevy's numbers" or an edit adopts it without the copied reps |
| R2 | other `repRange` | none | `edit` | adopted; the track's range changes |
| S1 | structural items (`moved`, `swap`, `removed`, `added`, `setAdded`, `setRemoved`, `setType`) | `sig(C) != sig(B)` and the first candidate `W` in `K` with `sig(variant) == sig(C)` started before `B.updatedAt` | `stale` (source `W`) | question `stale` |
| S2 | structural items | as S1, with `W` started at or after `B.updatedAt` | `mirror` ("Update Routine") | adopted; `removed` and `setRemoved` raise question `removal` |
| S3 | structural items | otherwise | `edit` | adopted, then validated |
| E1 | `rest`, `superset`, `title`, `folder` | none | `edit` | adopted; a write keeps the user's title and folder |
| N1 | `exerciseNote`; `routineNote` (readable) | none | `note` | merge (2.3.8) |

Here `sig(x)` is the canonical JSON of `[[templateId, [set types]], ...]` in order. "Harder" is by template type:
for `weight_reps`, `bodyweight_weighted`, `short_distance_weight` and `weight_duration` more weight is harder; for
`bodyweight_assisted` less weight (assistance) is harder (D-015); more reps, duration or distance is harder.

**Routine state:** `unchanged` (no items, `C.updatedAt <= B.updatedAt`), `touched` (no items, a coincident workout),
`unexplained-update` (no items, no coincident workout), `auto-only` (every item `auto`), `drifted`, `deleted`. The flag
**`unexplained`** is set when `C.updatedAt > B.updatedAt`, no member of `Kall` is coincident, and no item is `edit`,
`ambiguous`, `display`, `note` or `unmanaged`. Something changed the routine that GET cannot show, most likely the
routine-level note (H-RT-9) or the app's rep-range mode (H-APP-9). It raises question `session-note` only if this run
will write the routine (E14).

**Observations** (passive evidence for H-APP-9, reported and never used to classify): for each explaining workout
and each exercise whose logged values differ from `B`, add one to `rangedUpdated`, `rangedKept`, `fixedUpdated` or
`fixedKept`, by whether the exercise is ranged and whether `C` kept `B`'s values. This is option (b) of the owner
decision in PLATFORM-FACTS section 2: GET-only evidence collected in ordinary use.

#### 2.3.8 Notes: the line merge

Each managed exercise stores `lastGenerated`: label to line, holding our line for each label as the last committed run
left it: the generated line last written or, for a label that run wrote none of ours for, the line it rendered or
carried over (below; labels DO, HOW, PROGRESS and SWAP from §8, plus any safety label the note design defines,
localised with the plan).

```js
function mergeNote({ last, current, next, refreshable, safetyLabels, answers }) {
  const cur = normText(current);
  if (cur === null) return Object.keys(last).length ? askCleared() : { status: 'refreshed', note: join(next) };
  const lines = cur.split('\n');
  // 1. Our intact lines: exact text match with last[L], anywhere (first match per label).
  // 2. A line starting with "L:" for a label L not found intact is the user's edit of that line (first per label).
  // 3. Every other line is the user's.
  const out = [];
  for (const line of lines) {
    if (isIntact(line)) { out.push(refreshable.includes(L) && next[L] !== undefined ? next[L] : line); }
    else if (isModified(line)) {
      out.push(line);                                   // the user's version stays
      if (refreshable.includes(L) && next[L] !== last[L]) // the plan has something new to say
        resolve(answers[`note-line:${L}`], line, next[L]); // keep-mine-add-new | use-new | keep-mine-only
    } else out.push(line);                              // user line, kept in place
  }
  insertNewLabels(out, next, last);   // labels new in this version go after our last generated line
  for (const L of deletedLabels) if (safetyLabels.includes(L)) ask(`note-safety:${L}`); // others: reported only
  return { status, note: out.join('\n') };
}
```

- `refreshable` is `REFRESHABLE_LABELS` (DO and PROGRESS, §8), plus HOW or SWAP on a slot where one of
  `DESIGN.md` 10.6's triggers renders that line again in this run. The note step evaluates those triggers for every
  managed note in every run that builds a candidate, not only when the progression design's re-fit runs, and builds
  `next` as the note will be written: this run's DO and PROGRESS, and HOW and SWAP carried over at their written length
  unless a trigger renders them again, a note that no longer fits its budget being one (`DESIGN.md` 10.2). A
  carried-over HOW or SWAP whose `last` line rule 1 above does not find intact in `current` (the user edited or deleted
  it; `userOwned`, `DESIGN.md` 4.18 `userOwnedLabels`, empty for a cleared note) is the user's: it stays in `next`
  unchanged, so the merge keeps their version (E11c) or leaves the deleted line out (E11g), and it is not counted toward
  the budget, so the budget never renders it again and never raises `note-line` about it. The other triggers still apply
  to it (a changed caution set, a named swap leaving the pool, a dropped phrase, the character rules, a refresh the user
  asks for): the line is then rendered again and counted, the merge asks `note-line` about an edited line or leaves a
  deleted one out, and the commit stores the render (below; E11i, E11k). The preview computes `userOwned` from the
  routines it reads before the validator runs (2.5 step 2), and the validator's C14 measures each note with the same
  sets. For a swapped-in or added exercise, the merge runs with `last` set to the replaced exercise's lines (empty for
  an addition) and every label refreshable. A carried-over plan note is therefore replaced, while a user's own note
  keeps its text and gets the generated lines appended after it.
- After the commit, `lastGenerated[L]` is, for every label, `next[L]`: the line this run's note step gave it
  (rendered again or carried over), whether or not the merge wrote it, and the session's `generatedInputs` record
  what that HOW and SWAP were rendered from (`DESIGN.md` 10.6). This holds for every routine the commit settles,
  written or unwritten with all its items resolved; a skipped or partial routine keeps its stored lines (2.7), and so
  does every label of a note whose refresh the hard cap skips while its previous line stays intact in Hevy (below). Where
  the merge wrote our line, it is the text written: after "Keep mine and add new" it is the new line, so the next run
  finds it intact and treats the user's version as a user line (E11f). Where the merge wrote none of ours for the label
  (a carried-over line the user owns; a deleted line that a trigger rendered again, which is never re-added; a
  `note-line` answered "Keep mine only"), it is a line Hevy's note lacks, so the next run finds the label the user's
  again (`userOwned` for HOW and SWAP, out of the budget, with no trigger until one of `DESIGN.md` 10.6's inputs changes
  anew), inserts nothing for it, and raises `note-line` about an edited line only when the plan has a new version of it
  (E11c, E11g, E11i to k). Storing what was written instead would leave such a label with no line, and `insertNewLabels`
  would then add ours to the user's note at the next run.
- A cleared note (null or only whitespace, which may also be a conversion to a pinned exercise note, H-APP-4) raises
  `note-cleared`. "Leave it empty" is recommended, unless the note held a safety line or every managed note in the
  routine was cleared at once, the pattern of an editor that drops notes (PLATFORM-FACTS 4.4); then "Restore note" is
  recommended. Leaving it empty sets `noteMode: "user"`, and the planner writes nothing there until asked, with one
  exception: when no generated note of the routine can carry the STOP line, `placeStopLine` appends it after that
  note's text (`DESIGN.md` 10.1), and the option's description says so. So leaving every note of a routine empty still
  keeps the pain rule on one of its exercises.
- The 400-character budget applies to generated lines. User text is never counted, cut or moved. A merged note over
  `NOTE_HARD_CAP_CHARS` skips the refresh and is reported (the preview warning `NOTE_REFRESH_SKIPPED` with the session,
  the slot and the labels whose new lines were not written, `DESIGN.md` 5.3): the note is written as Hevy holds it,
  except that our intact STOP line is removed when `placeStopLine` moves it away. A skipped refresh never hides a
  safety change: when the note's stored DO line (`lastGenerated`) is missing or differs from this run's DO line (DO
  alone carries the effort target that C2, C3, C19 and an overlay set, and its stored line records no effort, so any
  change of it counts), or when its stored HOW or SWAP line's recorded inputs are no longer safe
  (`DESIGN.md` 10.6: a changed caution set, a named swap that no longer passes the pool, a dropped phrase), the
  validator's C14 reports `NOTE_AT_CAP`, which holds back that note's routine: it is not written this run (2.7: its
  baseline and `pushed` stay, the run's mandatory consequences are committed for it, only its own tracks' progression
  decisions and the options accepted on them wait, their exposures open, and the session is left pending a write), the
  preview's warnings name the session, the exercise and the lines, every other routine is written, and the next run
  writes the routine once the user has shortened that note in the app. The STOP line is never added to such a
  note, nor to any note it would take over the cap: whether Hevy's API accepts a note longer than the web editor's 10,000
  characters is unknown (H-LM-5 and H-APP-5, pending live check 5.1 item 7; the editor's cap is no evidence about the
  API either way), and a rejected PUT saves nothing of the routine (H-LM-3: any 400 on a routine write means "not
  saved"), so a write over the cap could lose the pain rule with everything else. `placeStopLine` therefore never
  passes over a note that already carries our intact STOP line (it stays, at no cost, whether or not the cap skips
  that note's refresh), and passes over every other note whose refresh the cap skips or that the line would take over
  the cap, measured as the merge writes it (`DESIGN.md` 4.18 `NoteWritten`, which the preview computes for every
  managed note, user-mode notes included, before the validator, 2.5 step 3; `DESIGN.md` 10.1); 10.1's order moves the
  line on to the next managed note that can take it, a note in the user's mode included. When no
  managed note of the routine can, the validator's C26 blocks the preview (`VALIDATION_FAILED`, naming the session
  and the notes to shorten in the app), so nothing of ours is written over the cap and no routine is left without the
  pain rule. The commit keeps, for a hard-capped note, the stored line and recorded
  inputs of every label whose previous line stays intact in Hevy, as for a skipped routine, so the next run finds our
  lines intact and raises no `note-line`, `note-safety` or `userOwned` for them (a trigger that fired in this run fires
  again and is reported again); only a label whose line is the user's (edited or deleted in the app) takes this run's
  `next[L]`, as in a written note, and a STOP line moved away is stored with the note it moved to.
- Unmanaged exercises are never touched, with one exception: our intact STOP line (a line equal to the stored one) is
  removed from the note of an exercise that is or becomes unmanaged, as when the line's place moves (below), because
  it is our generated line and the routine must carry it once, on the managed note `placeStopLine` names (an exercise
  the user swaps in the app can bring our note along, and "Keep mine unmanaged" then keeps it unmanaged). Exercises
  with `noteMode: "user"` are never touched either, except for that appended STOP line; their own text is never
  changed, moved or counted. Generated lines never carry personal details (D-012); user lines are the user's own text.
- **The STOP line** (the pain rule, `DESIGN.md` 10.1) sits on exactly one exercise per routine, the managed one
  `placeStopLine` names: the first generated note it fits; else the first generated note, with STOP outside its
  budget; else the first managed note in the user's mode, after the user's text; at each step, the third included,
  only a note that already carries our intact copy, capped or not, or one that can take the line within
  `NOTE_HARD_CAP_CHARS` as the merge writes it (above). When a reorder, swap or note-mode
  change moves that place, the merge drops our intact STOP line from the old note (it is our generated line, not the
  user's) and adds it to the new one; when the exercise that carried it is or becomes unmanaged, the payload builder
  drops it from that note instead (2.5 step 4) and the merge adds it where `placeStopLine` now puts it; a STOP line
  the user edited stays where it is, as their line.
- **Routine-level note.** When it is unreadable (the current state, H-RT-9), it is never compared: the local copy is
  authoritative, every write re-sends it (a PUT without it wipes it, H-RT-7), and `unexplained` is the only signal of
  an edit made in the app. It is rendered one sentence per line (`DESIGN.md` 10.3) so that, when the user pastes the
  note from the app ("Paste my note"), the same merge runs with the pushed routine-note lines as `last`: lines equal
  to a pushed line are ours and are refreshed, every other line is the user's and is kept in the session's
  `userRoutineLines`, sent after the generated lines at every later write. If GET ever returns the note, the merge
  runs on it directly.

#### 2.3.9 Exactly once: attach, detach, repair

```js
for (const t of transitions.filter((t) => t.kind === 'AMENDED' || t.kind === 'DELETED_AFTER_MATCH')) {
  const L = ledger[t.id];
  const fresh = t.kind === 'AMENDED' ? match(t.workout, versionUsed(L)).exposures : [];
  const freshKeys = new Set(fresh.map((e) => e.key));
  for (const k of L.exposureKeys) {
    const d = exposures[k].decisionId;
    if (d) touched.add(d);
    if (d && !freshKeys.has(k)) { L.detached[k] = d; exposures[k].detached = true; } // remembered
    if (!d && !freshKeys.has(k)) delete exposures[k];                              // was still open
  }
  for (const e of fresh) {                        // re-attach, NEVER re-open
    const prev = exposures[e.key];
    const d = (prev && !prev.detached ? prev.decisionId : null) ?? L.detached[e.key] ?? null;
    exposures[e.key] = { ...e, decisionId: d };
    if (d) { touched.add(d); delete L.detached[e.key]; addToBasis(d, e.key); }
  }
  L.exposureKeys = [...freshKeys];
}
for (const id of [...touched].sort()) {
  const D = decisions[id];
  if (tracks[D.trackKey].lastDecisionId !== id) { report(id, 'superseded'); continue; }
  if (D.source !== 'rule') { report(id, 'not-rule-based'); continue; }
  if (D.rulesVersion !== RULES_VERSION || D.engineVersion !== ENGINE_VERSION) { report(id, 'unverifiable'); continue; }
  const c = decide(D.stateBefore, attachedBasis(D), D.context, rules);
  if (sameOutcome(c.outcome, D.outcome)) repairState(D, c.stateAfter);   // silent; e.g. a streak counter
  else if (easier(c.outcome, D.outcome, D.templateType)) applyCorrection(D, c); // preview line, "safer"
  else report(id, 'kept', c.outcome);                                     // next session decides
}
```

- Repairs edit `D` in place and append to `D.repairs`. Exposures never move between decisions, which gives I1. A
  deleted workout's exposures stay detached, because Hevy has no undelete.
- When `D` is the track's latest decision, a repair also sets the track's state. This run's new decision for the
  track (if it has open exposures) starts from the repaired state.
- `easier` compares the outcome loads by template type (for assisted exercises, more assistance is easier), then the
  rep target (lower is easier), then the set count (fewer is easier).
- Each run makes at most one decision per track, and it consumes every open exposure of that track. A track pinned by
  an adopted value edit gets a decision with `source: "user-edit"`, whose outcome is the user's values, consuming its
  open exposures; the rep target is the one the rebase gave the track, so at an adopted heavier load whose reps the
  user left to the plan it is the range's floor, never the target aimed for at the old load (2.4 step 3, Stage 6
  finding FR-02). A change the user declines in the preview gets `source: "user-declined"`.
- An exposure the second pass moves to a kept swap's or addition's new slot (2.3.3 step 6) is open when it moves and
  is consumed once, by that slot's track. When its workout is later amended, the re-match against the stored version
  gives the template to that slot again and drops the version's by-exercise exposure of it, so the decision that
  consumed it is re-decided on the amended sets and no other track receives them.

#### 2.3.10 Questions

The engine emits questions as data; the skill asks them with AskUserQuestion (CC-AQ-1):

- At most 4 questions per call, 2 to 4 options each, headers of at most 12 characters, labels of 1 to 5 words without
  commas, the recommended option first. Open text goes in plain chat.
- Order: `pending`, `deleted`, `folder`, `validator`, `stale`, `removal`, `value`, `range-cleared`, the note
  questions, `session-note`.
- A question's id is `"q-" + sha256(canonical({kind, routineId, itemKeys, hash(C)})).slice(0, 12)`, so it is stable
  while Hevy's state is unchanged. `itemKeys` are the keys of the diff items that raised the question (2.3.5).
- **One `validator` question per value.** The validator's findings on this run's adopted edits are grouped by the diff
  items that cause them: findings with the same causing items form one question, which lists every code they fail (an
  adopted pair of Bench Press (Barbell), a database-main barbell lift, with a triceps pushdown fails
  `SUPERSET_COMPETING` and `SUPERSET_HEAVY`, and `SUPERSET_DECLINED` too under supersets "no"; one swap can fail C2 and
  C16 at once). A value that no diff item of this run raised, because `B` and `C` agree on it (a rest the user set or a
  pair the user formed in an earlier run, `DESIGN.md` 6c), is one question too, listing every code it fails; its
  `itemKeys` are those findings' strings `code + ":" + canonical(scope)`, sorted (for a user's rest, the one string
  `REST_OUTSIDE_RANGE:{"session":"B","slot":"B2"}`). A question's options follow the strictest class among
  its codes (the `validator` row below: safety, then another block, then `SUPERSET_HEAVY`, then the `decision` class),
  so it offers "Keep my change" only when every listed code may be kept, and "Keep my change" records an accepted
  decision for every listed code, each with its finding's scope. An `injury-check` is one question per slot, naming
  every reported region the slot is not cleared for, with `itemKeys` the one string `"INJURY_CHECK:" +
  canonical({regions, slot})`, regions sorted (`INJURY_CHECK:{"regions":["knee","lower_back"],"slot":"B4"}`), whether
  a swap of this run or a check-in raised it, and "Doesn't bother it" clears every region it names. So two such
  questions in one routine (a narrower `rest.ranges` rejecting the user's rests on two exercises; two exercises
  outside the database) get two ids and take two answers, each id stays the same while `C` is unchanged, and no value
  gets two questions with opposite recommendations.
- **Two answers on one exercise.** When an `injury-check` and a `validator` question touch the same slot, or two
  `validator` questions share a diff item, the more cautious answer applies to it: "Drop it", then "Put plan's back",
  then "Keep mine unmanaged", then "Keep my change" and "Doesn't bother it" ("Not now" skips the routine whatever else
  is answered); a "Keep my change" that does not apply records no decision.
- **An unanswered or timed-out question writes nothing for the routine it touches**: the routine is skipped (it gets
  no write entry, even when this run's re-fit changes how it renders, `DESIGN.md` 4.14 `planWrites`), its baseline
  stays, and its tracks keep their exposures open (CC-AQ-1: never treat a missing answer as consent).

| Kind | Header | Raised when | Options (recommended first) | Effect |
| --- | --- | --- | --- | --- |
| `pending` | Update | an open journal has unwritten entries (2.1) | "Finish update", "Discard it" (only while no entry is written or unknown) | 2.1 |
| `deleted` | Session | routine status `deleted` | "Recreate it", "Retire session", "Not now" | recreate: POST the plan's prescription (phase 5), with the old id kept in `routineIdHistory`; retire: the session leaves the plan (the validator runs); not now: the session is skipped this run |
| `folder` | Folder | a recreation needs the plan folder and it is deleted | "Use My Routines", "New plan folder", "Not now" | a new folder is permanent (H-RT-8) |
| `validator` | Plan check | an adopted edit fails a validator rule, or a value the user set in an earlier run fails one under this run's inputs or check-in: a rest (`restSource` `user`, `DESIGN.md` 6c) that a narrower `rest.ranges` rejects, or a pair the user formed in the app (`supersetSource` `user`) that C17 now rejects (rules and wording owned by the validator design); one question per value, listing every code it fails (above); its text says what the user did: each exercise changed, by name (counted when one has no known name), the superset formed or split in the app, the new exercise order, and it says "superset" only for an adopted pairing, never for edits of separate exercises (Stage 6 finding p9 C-02) | by the strictest class among the question's codes: (1) safety (injury, health, failure sets: C2, C3, C19; and the medical prescription whatever the code that carries it, D-052, `DESIGN.md` 8.12 `medicalPrescription`: a finding whose `params.problems` hold a `medical_*` problem, such as C18's `REP_SCHEME` on an app edit to heavy low reps under a medical reason; its text names the exercise, a finding of a track (`{trackId}`) being asked about that track's slots in the session of the edit, and gives the medical reason in plain words, the health answers or the age group, never a condition; C3's `HEALTH_EFFORT` and `HEALTH_EXCLUDED` and C19's refusal of failure under a medical reason give their reason in the same words, never "your injury or health answers" for a lifter whose age keeps the plan moderate, Stage 6 finding s1 F4): "Put plan's back" first, then "Drop it"; (2) any other code that cannot be kept (another block, or a `decision` rule other than those of 3 and 4): "Put plan's back" first, then "Keep mine unmanaged"; (3) C17's `SUPERSET_HEAVY` (a pair with a database-main barbell lift, a member above `superset.maxFatigue`, or a beginner's compound pair that is not a stable push and pull), a precaution about safety that the user may still take on: "Put plan's back" first, then "Keep my change"; (4) only `decision` rules on how the user trains (a rest outside `rest.ranges`, C16's `REST_OUTSIDE_RANGE`; a competing or declined superset pair, C17's `SUPERSET_COMPETING` or `SUPERSET_DECLINED`; a session whose estimate passes the margin the plan keeps under the user's cap but stays within the cap itself, or within an accepted `CAP_OVERRIDE`, C5's `CAP_TOO_SHORT` while the validator's `decisionFor` can record it, since the margin is the planner's allowance for error in its own estimate and the user may give it up for an edit of their own, `DESIGN.md` section 9 `decisionCovers`, Stage 6 finding P2-04; past the cap itself `CAP_TOO_SHORT` is class 2): "Keep my change" first, then "Put plan's back", except that "Put plan's back" comes first for `SUPERSET_DECLINED` when this run's check-in is what declined supersets (the user's newer answer); for the last managed exercise of a session, "Not now" replaces "Drop it" and "Keep mine unmanaged". A `CAP_TOO_SHORT` reason names the session, its estimate, the time the plan allows and the cap | "Keep my change" records an accepted decision for every listed code, each with its finding's code and scope and, for a finding that measures an amount (C5: the session's estimate in seconds), the `value` the validator's `decisionFor` records, which the question lists on that finding (`{code, scope, value}`), so the decision relaxes that finding and no longer session, in the candidate's profile (`DESIGN.md` section 9), so the exercise stays managed and keeps progressing with the user's value (R-09-029), and for `SUPERSET_DECLINED` it also sets `supersets` to `if_needed`, unless this run's check-in is what declined supersets: then it keeps only that pair and `supersets` stays `no` (progression design 2.16 step 3; the option's description says which); "Put plan's back" restores the head's value, or, for a value the user set in an earlier run, gives the plan's: the re-fit's rest (`restSource` `plan`), or the user's pair split by the split rule (progression design 2.22 step 4: every member's rest snapped into its class's range, `restSource` and `supersetSource` `plan`), in a `REFIT` item that the answer applies; every answer is applied in the run's next preview at the progression design's 2.16 step 3, before its safety swaps, trial and restructure (2.22), so when a split or the plan's rest takes its session past the cap, the candidate holds a restructure (2.22 step 5 (b)) instead of failing C5, and the engine prices "Put plan's back" on a value the user set in an earlier run when it offers it, by that trial: the question's text then says that the session would be reshaped to fit (progression design edge case 79); an unmanaged exercise is copied unchanged into every write, apart from our intact STOP line, which leaves its note (2.3.8), and never prescribed; a safety-class failure is never kept, because §1 puts safety above preferences; "Not now" skips the routine this run and asks again next run, because C6 and C26 need a managed exercise in every active session |
| `injury-check` | Injury | an exercise outside the database (a transient or unmanaged slot) while an injury is reported at a region it has not been cleared for (`DESIGN.md` 8.11); one question per slot, naming every such region | "Doesn't bother it", "Put plan's back" (when the baseline holds a plan exercise there), "Drop it" ("Not now" instead for the last managed exercise of a session) | "Doesn't bother it" adds every region the question names to the slot's `clearedRegions`; the question names the regions only in the local conversation |
| `stale` | Old layout | S1 items in a routine | "Re-apply plan", "Keep Hevy's layout" | the layout comes from `B`, or `C` is adopted |
| `removal` | Removed | S2 removals in a routine (one question lists them all) | "Put them back", "Keep them out"; "Retire session" replaces "Keep them out" when keeping them out would leave the session without a managed exercise | re-insert each removed exercise after its nearest preceding baseline neighbour and re-append removed sets, or adopt; retire: the session leaves the plan and its routine is retired (progression design 2.18), because a session needs a managed exercise (C6) to carry the pain rule (C26) |
| `value` | Values | V4 items on one exercise | "Keep Hevy's numbers" first when every residual field of the question is easier or equal and none is a typo or cleared; otherwise "Use plan numbers" first | keep: adopt the residual fields (V5 semantics, pinned); plan: the plan's target is written |
| `range-cleared` | Rep ranges | the first R1 item while the policy is unset (once per plan) | "Restore ranges", "Keep fixed reps" | stores `policy.rangeClearedByAuto`; later runs apply it silently, with a preview line |
| `note-line` | Note line | a user-edited line of a refreshable label that the plan also changes (DO or PROGRESS, or HOW or SWAP when `DESIGN.md` 10.6 renders it again) | "Keep mine + new", "Use new line", "Keep mine only" | 2.3.8 |
| `note-cleared` | Note | a managed note was emptied | "Leave it empty" or "Restore note" first (2.3.8) | leave: `noteMode: "user"`; the STOP line comes back after the note's text only when no generated note of the routine can carry it (2.3.8) |
| `note-safety` | Safety line | a safety-label line was deleted | "Restore line", "Not now" | restore: the STOP line is written again where `placeStopLine` puts it (`DESIGN.md` 10.1), which is another exercise when its old one is now in the user's note mode and a generated note can carry it; not now: the routine is skipped this run and asked again next run. "Leave it out" is not offered: the pain rule in an exercise note is safety text (§1, D-016, R-08-022) |
| `session-note` | Session note | `unexplained` and the routine will be written | "Re-send plan note", "Skip session", "Paste my note" | paste: the pasted text is merged against the pushed routine-note lines (2.3.8); the user's lines are kept in `userRoutineLines` and re-sent after the generated lines (the skill reminds them that shared links show notes, H-APP-10) |

### 2.4 Phase 3: answers and rebase (pure)

For each routine whose questions are all answered:

1. **Layout.**
   - The layout comes from `C`, or from `B` when `stale` is answered "Re-apply plan".
   - "Put them back" re-inserts each removed `B` exercise after the nearest preceding `B` exercise present in the list
     (at the start if there is none), and re-appends removed sets.
2. **Tracks.**
   - Exercises keyed to a `B` key keep their track.
   - Swap-ins and additions become new tracks with `needsTargets: true`. Their starting targets come from history
     (brief §7; the load-maths design caps them at the values Hevy prefilled, which are history, not prescriptions,
     PLATFORM-FACTS 4.4).
   - A swap records `replaces`. Adopted removals retire the track; its state is kept for history and rollback.
3. **Per set.**
   - Type, count and range come from the layout source, with adopted range edits applied.
   - Adopted values (V5, or "Keep Hevy's numbers") become that set's target, and the track is pinned for this run;
     the progression design maps a per-set target onto its track state.
   - **A heavier load restarts the reps** (Stage 6 finding FR-02: Chest Press (Machine) kept at the user's 40 kg went
     on aiming for 13, the target set at 35 kg, which the shared load relation puts out of reach at 40 kg). When the
     track's adopted load is harder than the load it had (heavier; less assistance for `bodyweight_assisted`) and no
     adopted value sets its working sets' reps, the rep target, and a top set's with it, restarts at the range's floor
     (the base range's, else the shown range's, kept inside the shown range), as the progression restarts it when the
     lifter logs a heavier load (`REBASED`, progression design 2.7) and as BRIEF §9 asks ("reset the rep target toward
     the bottom of the range"). An easier load, fixed reps the user adopted with the load, a back-off load alone, and a
     track that had no load keep their targets. Every adopted item of the track's group shows the restarted target in
     `to` and names the restart as `reason.params.targetRestart` `{from, to}`, so the preview and the changelog can
     tell it as the planner's step rather than the user's edit.
   - Every other value is the plan's current target, so automatic, display and "plan" values are discarded.
   - **An edit applies to the slots it was made on** (Stage 6 finding P2 N2; `DESIGN.md` 6c: slots share a track only
     while they prescribe the exercise the same way, and a slot holds no set count of its own). Once every routine is
     resolved, the active slots of each track that an adopted set count, range or value changed are grouped by how
     the run leaves them: a slot no adopted edit touched keeps the track as it was; an edited slot is keyed by the set
     count, ranges and back-off its adopted set-count and range edits give the track (values aside). The group of
     untouched slots keeps the track (when every slot was edited, the group of the first slot in session order does),
     and every other group moves to a new track (`tr-<templateId>-<n>`, the next free `n`): a copy of the track as the
     run found it, its progression state, counters and history included, with no pending proposal (that stays with the
     track's id) and covered by every overlay that covers the track, as the progression's own layout split does
     (progression design 2.22; Stage 6 finding p7 N2). The moved slots' open exposures go with them; the track is
     retired as a stand-in when only unmanaged slots still hold it. Within a group, set counts and ranges are applied
     in routine order, and the group's values merge as `DESIGN.md` 16.4 #27 says (the easiest adopted value, so slots
     the user edited alike in several sessions keep one load and no session is written heavier than the user set it
     there). So "Update Routine" adding a set to Leg Press in D, which shares its track with B's Leg Press, gives D's
     slot a track of its own with the extra set while B's prescription, its preview line and its changelog stay as
     they were, and a weight raised in one session never reaches another. The adopted item of a moved slot names the
     new track (`scope.trackId`), its paths cover the new track, the old track's slot list and every overlay extended,
     and it records `splitFrom`, the track its slot left, so "Put plan's back" can return the slot to the head's track
     (`DESIGN.md` 4.13 `Rebased`).
   - **An edit made under an overlay is an edit of the overlay's rendering** (Stage 6 finding p2-intermediate week 7:
     under the plan easy week, Hevy held D's Squat at 2 working sets, half the base's 4; "Update Routine" took it to 3,
     and the slot's own track got 3 sets as its base instead of 5). While an overlay of the head covers a track, the
     routine `B` holds the overlay's rendering of it (progression design 2.14: half the sets and 90 % of the load
     under an easy week, 80 % of the load under a pain reduction), so the user's change is read against `B` and
     applied to the track as the run found it, never taken as the base itself. It applies with the slot rule above:
     the slots are grouped by the counts this gives them.
     - *Set count*, when the covering overlays scale set counts (their smallest `setsBp` below 10000) or take sets off
       (`setsLess`, the reactive set cut `VOLUME_DOWN`, which Hevy holds one set fewer under): the base's
       count plus the routine's working sets less the working sets `B` holds (`found + routine − written`, at least
       1), on `rx.sets` and `base.sets`. A set added to an easy week's 2 of 4 gives 5, which the easy week renders at
       the 3 the user set; a set removed gives 3, never 1. Slots of one group count the user's change once, against
       the track as the run found it.
     - *Working and back-off loads*, when the covering overlays scale loads (their smallest `loadBp` below 10000) and
       `B`'s weight on the set is not the track's own load (an overlay not yet written leaves them equal, and the
       weight is then taken as written): the track's load moves by the user's change (`found + chosen − written`,
       in C), put on the grid in the easier direction, so a weight raised one step under an easy week raises the base
       one step and never lowers it to the easy week's weight. Safety first (BRIEF §1; `DESIGN.md` 16.4 #27, never a
       heavier set than one the user chose): an external load (`weight_reps`, `weight_duration`,
       `short_distance_weight`) then steps easier on its grid until the overlay renders it (`scaleLoad` with the
       overlays' smallest `loadBp`, rounded `easier` under a pain reduction and `nearest` otherwise, as `renderTrack`
       does) no heavier than the user set it, so 80 kg lowered to 60 kg under a pain reduction of a 100 kg squat gives
       77.5 kg, which the reduction writes as 60 kg. A body-weight load's rendering needs the body weight, which the
       rebase does not have, so an easier one (more assistance, less added weight) is the user's value itself, which
       the overlay renders easier still, and only a harder one moves the base by the user's change, which the overlay
       scales down. A back-off load is never rendered from the stored one (the overlay derives it from the rendered
       top set), so it moves by the user's change. The merge across slots (the easiest load) and the FR-02 restart
       then read the mapped loads, so a base raised this way restarts the rep target at the floor.
     - *Ramp sets*: a ramp weight the user set, or a ramp set the user added, is a share of the working weight the
       routine shows beside it (the user's adopted working weight in that slot, else `B`'s), not of the base load.
     - *Rep ranges, fixed reps, seconds and metres* are never scaled by an overlay (it renders the target at the
       range's floor, which Hevy does not hold), so they are taken as the user wrote them.
4. **Other fields.** Rest, superset partners, title and folder come from `C`. A slot whose rest this takes from `C` as
   the user's (an adopted `rest` item, or an exercise swapped in or added) gets `restSource: "user"` (`DESIGN.md` 6c),
   covered by the version's `ADOPTED_EDIT` item, so later runs keep it: the progression design's re-fit never changes
   it (apart from its split rule, 2.22 step 4: when a pair splits, every member's rest, the first member's 0 s and the
   last member's round rest, served only the pair and becomes the plan's straight-set rest), and a later check that
   rejects it is the validator's question (2.5); every other slot keeps its `restSource`. The same split rule applies when
   an adopted `superset` item ungroups a pair (the user splits it in the app or removes all but one member): every
   former member whose rest this edit did not change (no adopted `rest` item for it), the last one included, keeps no
   pair rest as a straight-set rest, so it gets the plan's straight-set rest for its class, its rest snapped into its
   class's `rest.ranges` on `rest.grid` as the re-fit snaps the plan's own rests, with `restSource: "plan"` (in the
   `ADOPTED_EDIT` item), never a 0 s or round rest for C16 to ask about; a rest the user changed in the same edit is
   theirs (`user`), asked about only when its class's range rejects it. An adopted `superset` item also sets each
   slot's `supersetSource` (`DESIGN.md` 6c): `user` on every member of a pair it forms or whose partners it changes
   (the user grouped them in the app), `plan` on a slot it leaves outside any pair; a swapped-in exercise takes the
   replaced slot's partners (2.3.5) and its `supersetSource`; every other slot keeps its `supersetSource`. The
   routine-level note is rendered from the plan (`DESIGN.md` 10.3) followed by the session's `userRoutineLines` (from a
   pasted note, 2.3.8).
5. **Deleted routines.** "Recreate it" queues a POST; "Retire session" removes the session; "Not now" skips it.
6. Run the second matching pass (2.3.3 step 6).

### 2.5 Phase 4: recalculate, merge, build payloads (pure)

1. Apply the exactly-once repairs (2.3.9). Then decide every active track with open exposures, giving pinned tracks
   their `user-edit` decision. The check-in answers enter as `context`. A correction is already in the rebased plan
   (2.4 runs the repairs first); its `CORRECTION` item is, with the `ADOPTED_EDIT` items, what explains the rebased
   plan's change from the head in the progression design's no-silent-change check (its 2.17), so a deleted or amended
   processed workout ends in a previewed correction, never in `SILENT_CHANGE`.
2. Run the plan validator on the rebased, recalculated plan (`DESIGN.md` section 9, "At recalculation"). Failures
   caused by adopted edits (an adopted edit of weights alone, a load or an assistance, causes only a failure whose
   check reads the load: C15's `LOAD_NOT_ROUND`, C23's `PROGRESSION_INVARIANT` and `RX_RENDER_FAILED`; C5's time and
   C13's set total are taken from ranges, sets, ramp sets and rests, so a weight the user set is never asked about,
   nor put back, for a session another edit made too long, Stage 6 finding p9 C-01), by a rest the user set in an earlier run (`restSource` `user`) that this run's inputs
   reject, or by a pair the user formed in the app in an earlier run (`supersetSource` `user`) that C17 now rejects
   under this run's inputs or check-in, become `validator` questions, one per value with every code it fails (2.3.10;
   an exercise outside the database without the needed clearance, `injury-check`), also when a check-in change or
   changed input of the same run is what makes the value fail: the progression design's 2.22 never swaps, re-fits or
   snaps what phase 3 adopted, nor a rest the user set or a pair the user formed (2.4; its steps 3 and 4 act on the
   head's own slots and values, apart from the re-fit's load drop for added reserve, which starts from an adopted load,
   and its split rule for the rests of a pair that splits, 2.4), so a deliberate edit is asked about, never reverted
   (R-09-029); the answers to these questions are applied in the run's next preview before the progression design's
   2.22 trial (its 2.16 step 3), so a "Put plan's back" whose split or plan's rest takes a session past its cap brings
   a restructure there, never a C5 failure here (2.3.10); a proposal option that
   would fail, alone when it is offered (the progression design's 2.12) or, once accepted, with the run's other
   accepted options applied before it, on the candidate as the progression design's step 10 builds it, re-fit included
   (its 2.16 step 9), is listed with `validatorOk: false` and is not applied; profile and check-in changes,
   inputs that changed since the head
   was validated (rules file, database, catalog) and this run's answers never reach this step unhandled for the head's
   own slots and values, because 2.22 has already put a passing option in the candidate (a safety swap, the re-fit, a
   restructure), and their effect on note lines is the note step's (step 3). Three failures fail the preview with
   `VALIDATION_FAILED`, whose `details.findings` name the check, the code and the scope (`DESIGN.md` 5.1), and the
   skill explains them: C26 when no managed note of a routine can take the STOP line within `NOTE_HARD_CAP_CHARS`
   (2.3.8; the session and the notes to shorten in the app are named); C14's `NOTE_OVER_BUDGET` when a translated
   phrase leaves a note over its budget even at level 3 (`DESIGN.md` 10.2; the slot and the phrases are named, and
   the skill supplies a shorter translation); and C20 when no option can pass under the free-account cap (four other
   routines already in the account, progression design 2.22 step 5). C14's `NOTE_AT_CAP`, for a note whose refresh
   that cap skips while it would hide a safety change (2.3.8), fails no preview: it holds back that note's routine,
   which is not written this run and is committed as 2.7 says, and is named in the preview's warnings with the session,
   the exercise and the lines, while every other routine is written, and the user shortens that note in the app. The
   preview finds the held routines on this step's candidate, which holds every decision, then gives the plan it stages
   the form 2.7 commits (`DESIGN.md` 4.14 `withholdDecisions`: each track only they carry that this run decided becomes
   the re-fit of the head's track, without this run's decision or an option accepted on it) and runs the validator
   again on that plan with the held set fixed: the set is that first validation's, recorded in `preview.json` (`held`)
   and passed to every later validation of the run, `apply`'s included, which never derives it again (`DESIGN.md`
   4.12, 4.19). Only the held routines' own tracks change, so no other routine's note does, and the stamp and `apply`
   cover the plan the commit keeps. Any
   other failure is an engine bug (exit 70), never a state the user can get stuck in.
3. Merge every managed exercise note (2.3.8). The note step evaluates `DESIGN.md` 10.6's triggers for each in every run
   that builds a candidate, whether or not the progression design's re-fit ran (a SWAP line whose named swap's template
   left the catalog is rendered again although `inputsHash` did not change), and measures each note as it will be
   written (`DESIGN.md` 10.2: a carried-over line the user edited or deleted, named in the note's `userOwned`, not
   counted; every line the merge may write counted, DO and PROGRESS at this run's render). After step 1 (the decisions
   and the progression design's re-fit, its 2.16 step 10) and before step 2, the preview computes from the routines it
   reads each managed note's `userOwned` and its `written` measure
   (`DESIGN.md` 4.18 `noteWritten`: whether the merge passes `NOTE_HARD_CAP_CHARS`, whether the note carries our intact
   STOP line, and its length with the STOP line on it), for every managed note, user-mode notes included. The
   validator's C14 and C26 at step 2 and this step get the same values and the head's `pushed`, and the run folder's
   `preview.json` records them for `apply`'s re-validation (`DESIGN.md` 4.12, 4.14; a routine changed since the
   preview is skipped, 2.6), so every check measures the same lines and places the STOP line on the same note as the
   note step, and the generated lines sent never exceed what they checked.
4. Build each routine's desired payload with the shared allow-list builder (H-RT-7):
   - send the complete routine and always the routine `notes`;
   - omit `rep_range` on unranged sets and send ranged sets with `reps: null` (H-APP-7);
   - set `custom_metric: null`, use the adopted `folder_id`, and number supersets from 0;
   - copy unmanaged exercises unchanged from `C`, except that our intact STOP line (a line equal to the stored one) is
     removed from their notes (2.3.8), so the routine carries it once, on the managed note `placeStopLine` names
     (`DESIGN.md` C26).
5. **Write decision.** `needWrite(R)` holds if `R` is recreated, or `writeDiffs(canon(D), C, B)` is non-empty, or the
   local routine note differs from the last pushed one. `writeDiffs` compares title, folder, exercise order and
   templates, rest, superset grouping, notes, set count, and each set's type, range, weight (with tolerance),
   duration, distance and reps. One tolerance applies: on a set sent with a range and `reps: null`, a numeric `reps`
   in `C` is accepted when it equals `B`'s reps at that position, meaning the server filled it at our last write and
   nothing changed it since. Stage 1b saw such sets; whether Hevy fills them on API writes is live check 5.1 item 4
   (E19). Routines that need no write are skipped, which also keeps writes under 20 PUTs per 5 minutes (H-ACC-2), and
   so are a routine that C14's `NOTE_AT_CAP` holds back (step 2) and one an unanswered question skips (2.3.10),
   whatever `needWrite` says.
6. If `needWrite(R)` and `R` is `unexplained`, raise `session-note` (2.3.10).
7. **Preview** (brief §9): each changed target as old to new with its reason, note diffs, adopted edits ("your change,
   kept"), corrections from 2.3.9 ("safer") and harder results that were kept, and the routines to be written.
   Automatic items collapse into one line per routine ("Hevy copied your last workout's numbers into Session A; the
   plan's targets are restored"), and display items into one line.

### 2.6 Phase 5: apply (the only write path)

Requires `--confirm` when the proposal contains a Hevy write (D-013).

1. Write `journal.json` atomically (temporary file, fsync, rename). It holds the staged next `plan.json` and, per
   routine, `{action, routineId, preUpdatedAt, preHash, desired, payload}`.
2. For each entry in session order, paced to at most 20 PUTs and 40 POSTs per 5 minutes (H-ACC-2):
   1. Request a fresh `GET /v1/routines/{id}`. If its `updated_at` differs from `preUpdatedAt`, or its canonical hash
      from `preHash`, mark the entry `changed-during-run` and skip it: the user trained or edited after the preview,
      and the next run reconciles that routine again. The other routines continue.
   2. Send the PUT (or, for a recreation, the POST, recording the new id in the journal as soon as Hevy returns it).
   3. Act on the response:
      - **2xx:** read the routine back. When `writeDiffs(canon(D), canon(readBack), null)` is empty (with the
        server-filled-reps tolerance) and, for a PUT, the read-back's `updated_at` is later than `preUpdatedAt`
        (R-09-090), the entry is `verified`; otherwise it is `mismatch` with the differing fields (`updated_at` when
        it did not move). The routine-level note is reported `not_readable` (H-RT-9, R-07-155). Either way the
        read-back becomes the baseline, because the write happened, and the result is recorded in the session's
        `pushed.verification`; any mismatch makes the committed version's `header.verification` `unverified`, which
        `plans-list`, `plan-show` and the next sync report until a later write verifies (R-09-091).
      - **400:** nothing was written (H-RT-7); show Hevy's `error` text and send nothing more for that entry, whatever
        the text says (the translator and the write path never branch on Hevy's wording, R-11-044, R-11-050; every
        PUT keeps the complete routine, R-04-015). A POST that fails this way, for example because the plan folder
        was deleted, raises the `folder` question at the next run.
      - **404:** the routine was deleted meanwhile; the next run reports it.
      - **403:** a free-account limit (H-LM-4): plain-language message, never retried.
      - **Timeout or 5xx:** GET first. Equal to `desired` means `written`; equal to the pre-write state means
        `not-written`; anything else is `unknown`. In the last two cases the apply stops, and phase 0 offers to finish
        next time. A POST without an id in its response is never re-sent: search the folder by exact title and
        `created_at` (H-RT-3).
3. Commit (2.7). Entries that ended `changed-during-run` or `failed` are partial: their baselines and `pushed` stay,
   each track that only such routines carry is committed as 2.7 commits a routine the run does not write (the re-fit
   of the head's track, its exposures open), a track that a written routine also carries keeps its decision, and the
   sessions are left pending a write (2.7). An entry left `not-written` or `unknown` stops the apply before any commit
   (above), and phase 0 finishes it.

### 2.7 Phase 6: commit (one atomic replace of `plan.json`)

The new state contains:

- **Prescriptions:** the rebased and recalculated prescriptions with merged notes.
- **Per session `pushed`:**
  - for written routines: the payload, the read-back as the baseline, the generated lines and their inputs (2.3.8),
    the routine note and its generated lines, and the verification result;
  - for unwritten routines whose items were all resolved: `C` as the baseline (acknowledged), and the generated lines
    and their inputs as 2.3.8 gives them, which differ from the stored ones only for a label whose line the merge did
    not write (the user deleted it, or kept only their own version); a note whose refresh the hard cap skipped keeps
    the stored lines of its intact labels in either kind of routine (2.3.8);
  - for skipped or partial routines, a routine that C14's `NOTE_AT_CAP` held back at the preview (2.5 step 2)
    among them: unchanged.
- **Ledger, exposures, decisions and tracks:** this run's transitions, matches, repairs and decisions, each decision
  with its `rulesVersion`, `engineVersion` and `context`.
- **A routine the run does not write** (one that C14's `NOTE_AT_CAP` holds back at the preview, 2.5 step 2, or one
  whose entry ends `changed-during-run` or `failed` at apply, 2.6): the run's mandatory consequences of `profile'`,
  the changed inputs and this run's answers (the progression design's 2.22 steps 3 to 5: the safety swaps, the re-fit,
  the restructure option) and its check-in transitions are committed in its slots and tracks as for every routine.
  Only the run's optional changes to the tracks that no written routine carries wait: each such track that this run
  decided (the progression design's 2.16 step 6) is committed as the re-fit of the head's track, that is its
  decision's `stateBefore` (the track as the run's steps before the decision left it: repairs, adopted edits, the body
  weight, re-entry and the check-in transitions) re-fitted as 2.22 step 4 re-fits it (under `profile'` and the run's
  inputs, against the head's stamp, so nothing changes while that stamp matches). Its decision is not recorded and its
  exposures stay open, so the next run decides them exactly once; an option accepted on such a track this run waits
  with it (its proposal stays open under its id and is offered again), and a proposal or question its decision raised
  is not made. A track that a written routine also carries commits its decision, and an option accepted on it, with
  that routine, which consumes the exposures of every slot of the track, the unwritten routine's included. One store
  function gives a plan this form (`DESIGN.md` 4.14 `withholdDecisions`):
  - the preview applies it to the routines it holds back, before its second validation (2.5 step 2): it names them on
    the candidate with every decision, gives the plan it stages this form, and validates and stamps that plan with the
    held set fixed (that first validation's, recorded in `preview.json`, which `apply` passes to its re-validation and
    never derives again), so the committed head passes the validator under `profile'`, and the next run, with the note
    shortened, needs no re-fit and writes the routine;
  - the commit applies it to the routines left unwritten at apply, which no preview could know of, then validates
    the result with the context of `apply`'s re-check (those sessions added to the held set, since none of their notes
    is sent) and stamps it when it passes, so the committed head passes the validator here too. Should it fail (a mix
    of withheld and committed changes that no preview checked), the writes already done are still committed, with
    the staged stamp, whose `planSha256` then no longer matches; the next run validates its candidate before anything
    is written, and the progression design's 2.22 step 5 trial turns a check the head's own slots fail into a
    restructure, never an engine error.
  (The tracks of a routine skipped by an unanswered question are not decided at all: the rebase leaves them out of the
  run's exposures, 2.4, 2.3.10, and the routine gets no write entry whatever its rendering.)
- **Pending writes** (`runtime.sync.pendingWrites`): the active sessions this commit leaves unwritten, a routine held
  back at the preview (any preview: a recalculation, a rollback or a rebuild) and one whose entry ended
  `changed-during-run` or `failed`. Every commit replaces the list, so a session leaves it once a later commit writes it
  or finds that it needs no write (2.5 step 5). While the list is not empty no run is "nothing new" (2.8): the next run
  builds a candidate and writes those routines, also when every track they carry committed its decision with a written
  routine and no exposure is open, and the skill explains again a routine that is still held back.
- **`sync.policy`** and **`sync.observations`**; `version + 1` with a changelog entry per change; `runCounter + 1`.

The order is: copy the old file to `history/v<NNNN>.json`, write the new `plan.json` (temporary file, fsync, rename;
on Windows retry a rename that fails with EPERM a few times), then delete the journal. Run ids come from `runCounter`,
never from a clock or a random source, so tests are deterministic. A rollback is a new forward version with an older
prescription; the ledger, exposures and decisions stay as they are.

### 2.8 Nothing new

`nothingNew` holds when all of these hold:

- every transition is `SAME`, `PRE_PLAN`, `DELETED_IGNORED` or `DELETED_UNSEEN`, or `NEW` for a workout that yields no
  exposure;
- every routine is `unchanged`, `touched` or `unexplained-update`, and none is `deleted`;
- no active routine is pending a write (`runtime.sync.pendingWrites` is empty, 2.7), so a routine the last commit held
  back or left unwritten is written by the next run even when none of its exposures is open;
- there is no journal, no open exposure and no due temporary state (for example an easy week to reverse, which belongs
  to the progression design).

The sync then reports "Nothing new since <date of the latest processed workout>; your plan is up to date", sends nothing
but GETs, writes its run folder with `nothingNew: true` and leaves `plan.json` untouched (I3). Check-in input is
evaluated afterwards, by the preview on that same run: with no check-in input, no request and no decision the preview's
kind is `none` (no token, no write), though it still lists a due `REENTRY` proposal (progression design 2.15), which the
report announces as `reentryDue`; with any of them, or once that proposal is accepted, it is a normal run. An
`unexplained-update` routine adds one information line. Workouts that changed nothing for the plan (for example cardio
only, or a deleted unmatched workout) are recorded at the next commit; until then they classify the same way on every
run. Anything the user asks for afterwards (new pain, a swap, a schedule change) is a normal run with their request as
the change, on the run id the sync wrote.

## 3. Parameters

| Name | Default | Unit | Kind | Rationale |
| --- | --- | --- | --- | --- |
| `SKEW_MS` | 300,000 (5 min) | ms | engineering; calibrate at live check 5.1 item 9 | Margin between Hevy's server timestamps (the shared fixture's routine changed 308 ms after the workout save); bounds candidates, feasibility and coincidence |
| `WEIGHT_TOL_KG` | 0.01 | kg | engineering | Absorbs the two pound conversions (0.0000728 kg at 135 lb, 0.00012 kg at 225 lb; E13) and storage rounding to 2 decimals; about 22 times smaller than 0.5 lb (0.2268 kg) |
| `VALUE_FIELDS` | `weightKg`, `reps`, `durationSeconds`, `distanceMeters` | fields | engineering | Weight and reps are H-APP-1 (confirmed-docs); duration and distance are an unverified extension (5.1 item 9) |
| `TYPO_RATIO_HIGH` / `TYPO_RATIO_LOW` | 1.5 / 0.5 | ratio new/old | engineering (data-quality guard) | Catches 100 to 1000 and 100 to 10; not a coaching limit |
| `MAX_ADOPTED_HARDER_CHANGE` | safe default until sourced: one load step of that exercise | kg | evidence-dependent: sourced in the rules file | The largest harder change adopted without a question; until the rules file sets it, the plan's own smallest increment |
| `EVENTS_PAGE_SIZE` | 10 | events per page | platform | API maximum (H-RD-4) |
| `EVENTS_OVERLAP_MS` | 604,800,000 (7 days) | ms | engineering | `since` semantics are undocumented (which timestamp, inclusive or not, H-RD-4); re-reads are idempotent |
| `since` format | `YYYY-MM-DDTHH:MM:SSZ`, floored to the second | text | engineering | The form of the documented default `1970-01-01T00:00:00Z` |
| `SETTLE_RETRIES` | 2 | re-reads | engineering | New events shift pages while paging |
| `MAX_EVENT_PAGES` | 50 | pages | engineering | Beyond 500 events a full pull is simpler and safer |
| `FULL_PULL_EVERY_DAYS` | 14 | days | engineering | Catches edits the feed misses if `since` compares another timestamp; bounds how late a correction can arrive |
| `VERSIONS_KEEP` | 3 | bodies per workout | engineering | Lets an automatic update be explained by the workout as first logged |
| `CACHE_FROM` | `activeFrom - SKEW_MS` | time | engineering | The cache holds the bodies needed for candidates and re-matching |
| `REFRESHABLE_LABELS` | DO, PROGRESS | labels | brief §8 | "may refresh the DO and PROGRESS lines" |
| `SAFETY_LABELS` | the labels the note design marks as safety (for example the pain rule) | labels | engineering hook | D-016 puts the pain rule in an exercise note; deleting it asks |
| `NOTE_BUDGET_CHARS` | 400, generated lines only | characters | engineering (H-APP-5: readability, not an API limit) | User text is never counted, cut or moved |
| `NOTE_HARD_CAP_CHARS` | 10,000 | characters | pending live check 5.1 item 7 | Hevy's web-editor client cap (H-APP-5; no API limit is documented, H-LM-5, so neither the cap nor its absence is assumed for the API); above it the refresh is skipped and reported, unless it would hide a safety change, which holds back that note's routine (C14's `NOTE_AT_CAP`), intact labels keep their stored lines, and the STOP line is never added there (our intact copy already there stays): `placeStopLine` moves it to the next managed note that can take it, the user's mode included, and with none C26 blocks the preview (2.3.8) |
| `FIT_ORDER` | distance of the median working reps to the range, then to the midpoint; then, for a workout no session matched by routine, the session that plans the most of the workout's templates; then the smallest gap between the working sets performed and the slot's planned working sets; then session order, then position (2.3.3 step 4) | order | engineering | Deterministic by-exercise match (E12); a free workout's sets go to the session it was done as (Stage 6 finding P9-01) |
| Similarity for repeated templates | 2 for equal set counts; +1 per set index for same type, same range, same weight | points | engineering | E18 |
| Working set | type not `warmup`, `reps > 0` (or a positive duration or distance) | rule | engineering | Zero-rep sets (PLATFORM-FACTS 4.4) |
| Correction policy | apply an easier result, report a harder one | rule | engineering (brief §1, safety first) | An edit that weakens past evidence must not leave an unsupported load; one that strengthens it waits for the next session |
| Correction scope | the track's latest decision | rule | engineering | Newer sessions supersede older evidence |
| Write pacing | at most 20 PUTs and 40 POSTs per 5 minutes | requests | platform (H-ACC-2) | Account limits shared with the user's other tools |
| `policy.rangeClearedByAuto` | unset: ask once per plan | setting | engineering | Whether automatic updates clear API-written ranges is unknown (H-APP-9) |
| Routine-note readability | detected per GET (the key is present) | flag | platform (H-RT-9) | Switches the routine note into the merge if GET ever returns it |
| Progression rule used in E9 | illustrative stand-in | rule | evidence-dependent: sourced in the rules file | Top of range on all sets: add a step; below range twice in a row: drop a step; otherwise hold |
| Minimum working sets for an exposure to count | none here | sets | evidence-dependent: sourced in the rules file | The rule engine decides; exposures only record sets |

No literature or web search was used: apart from the parameters marked evidence-dependent, nothing in this question
rests on training research.

## 4. Data structures

All ids, dates and values below are synthetic.

### 4.1 `NRoutine` (baseline, current, desired)

```json
{
  "title": "A - Upper",
  "folderId": 9001,
  "note": { "readable": false },
  "updatedAt": "2026-11-21T10:00:05.000Z",
  "exercises": [
    {
      "templateId": "79D0BB3A",
      "trackKey": "A0",
      "supersetId": null,
      "restSeconds": 180,
      "note": "DO: 3 x 6-10, stop 1-2 reps before failure. Rest 3 min.\nHOW: ...",
      "sets": [
        { "type": "normal", "weightKg": 80, "reps": null, "repRange": { "start": 6, "end": 10 },
          "durationSeconds": null, "distanceMeters": null }
      ]
    }
  ]
}
```

`trackKey` is stored only in baselines (null for an unmanaged exercise) and is ignored by every comparison.

### 4.2 Sync cache (`plans/<plan-id>/sync-cache.json`, derived, rebuildable with a full pull)

```json
{
  "schema": "sync-cache/1",
  "since": "2026-11-24T19:00:00Z",
  "lastFullPullAt": "2026-11-21T10:00:00.000Z",
  "knownIds": ["w-201", "w-205", "w-206"],
  "workouts": {
    "w-201": {
      "fingerprint": "fefa0ae1f4ac82e0ae73ac17c2e691ddf58f6a01a4031bf1d972508a3ffc63e4",
      "deleted": null,
      "body": { "id": "w-201", "routineId": "routine-A", "startTime": "2026-11-26T18:00:00.000Z",
                "endTime": "2026-11-26T18:58:00.000Z", "createdAt": "2026-11-26T19:00:00.000Z",
                "updatedAt": "2026-11-28T08:00:00.000Z",
                "exercises": [ { "templateId": "79D0BB3A", "supersetId": null,
                  "sets": [ { "type": "normal", "weightKg": 80, "reps": 10, "durationSeconds": null,
                              "distanceMeters": null, "rpe": null, "customMetric": null } ] } ] },
      "previous": [ { "fingerprint": "7b57436a4a9e8ce2648c04d755b788b21166b5ee3697783860fa57ab19dbb387", "body": {} } ]
    },
    "w-205": { "fingerprint": "...", "deleted": { "at": "2026-11-30T09:00:00.000Z", "source": "feed" }, "body": {} }
  }
}
```

### 4.3 `plans/<plan-id>/plan.json` (the parts this design reads and writes; the plan-file design owns the schema)

```json
{
  "schema": "plan/1",
  "planId": "upper-lower",
  "version": 7,
  "runCounter": 7,
  "activeFrom": "2026-11-21T10:00:00.000Z",
  "hevy": { "folderId": 9001 },
  "sessions": [
    {
      "key": "A", "routineId": "routine-A", "routineIdHistory": [], "status": "active",
      "prescription": {
        "title": "A - Upper",
        "routineNote": "Upper/Lower v7. Warm-up: 5 min easy, then ramp-up sets. Missed a day? Do the next session.",
        "exercises": [
          { "trackKey": "A0", "templateId": "79D0BB3A", "templateType": "weight_reps", "managed": true,
            "noteMode": "generated", "restSeconds": 180, "supersetGroup": null,
            "sets": [ { "type": "normal", "targetWeightKg": 80, "targetReps": null, "repRange": { "start": 6, "end": 10 } } ] }
        ]
      },
      "pushed": {
        "runId": "run-0006",
        "payload": { "routine": { "title": "A - Upper", "folder_id": 9001, "notes": "...", "exercises": [] } },
        "baseline": { "comment": "NRoutine of the read-back, 4.1" },
        "routineNote": "Upper/Lower v7. Warm-up: ...",
        "generatedLines": { "A0": { "DO": "DO: 3 x 6-10, stop 1-2 reps before failure. Rest 3 min.",
                                    "HOW": "HOW: ...", "PROGRESS": "PROGRESS: ...", "SWAP": "SWAP: ..." } }
      }
    }
  ],
  "tracks": {
    "A0": { "session": "A", "templateId": "79D0BB3A", "templateType": "weight_reps", "status": "active",
            "state": { "loadKg": 80, "belowStreak": 0 }, "lastDecisionId": "run-0003/A0" }
  },
  "ledger": {
    "w-201": { "status": "matched", "fingerprint": "fefa0ae1f4ac82e0...", "routineId": "routine-A",
               "startTime": "2026-11-26T18:00:00.000Z", "matchedVersion": 3,
               "exposureKeys": ["w-201@A0"], "detached": {} }
  },
  "exposures": {
    "w-201@A0": { "workoutId": "w-201", "trackKey": "A0", "matchedBy": "routine", "startTime": "2026-11-26T18:00:00.000Z",
                  "sets": [ { "type": "normal", "weightKg": 80, "reps": 10, "rpe": null } ],
                  "extras": [], "droppedSets": 0, "possiblePlaceholder": false, "decisionId": "run-0003/A0" }
  },
  "decisions": {
    "run-0003/A0": { "trackKey": "A0", "runId": "run-0003", "source": "rule", "rulesVersion": "2026.12.0",
                     "engineVersion": "1.0.0", "context": {}, "stateBefore": { "loadKg": 80, "belowStreak": 0 },
                     "basis": ["w-201@A0"], "outcome": { "loadKg": 80 }, "stateAfter": { "loadKg": 80, "belowStreak": 0 },
                     "reason": "within range",
                     "repairs": [ { "runId": "run-0004", "result": "corrected", "from": { "loadKg": 82.5 },
                                    "to": { "loadKg": 80 }, "reason": "w-201 edited: set 3 10 -> 7 reps" } ] }
  },
  "sync": {
    "policy": { "rangeClearedByAuto": null },
    "observations": { "rangedUpdated": 5, "rangedKept": 0, "fixedUpdated": 0, "fixedKept": 0 }
  }
}
```

`ledger.*.status` is `matched`, `ignored` or `deleted`. `detached` maps an exposure key that an edit removed to the
decision it belonged to, so the key re-attaches there if a later edit restores it. `decisions.*.source` is `rule`,
`user-edit`, `user-declined` or `check-in`. A repair never creates a new decision.

### 4.4 Journal (`plans/<plan-id>/journal.json`, exists only during an apply)

```json
{
  "schema": "journal/1", "runId": "run-0008", "fromVersion": 7, "toVersion": 8,
  "staged": { "comment": "the complete next plan.json; decisions tagged by session for partial commits" },
  "entries": [
    { "session": "A", "routineId": "routine-A", "action": "put", "preUpdatedAt": "2026-12-05T19:00:00.000Z",
      "preHash": "<sha256 of canonical C>", "desired": { "comment": "NRoutine" }, "payload": { "routine": {} },
      "status": "verified", "readBack": { "comment": "NRoutine" } },
    { "session": "C", "routineId": null, "action": "post", "desired": {}, "payload": { "routine": {} },
      "status": "pending", "newRoutineId": null, "sentAt": null }
  ]
}
```

`status` is `pending`, `verified`, `mismatch`, `changed-during-run`, `failed`, `written`, `not-written` or `unknown`.

### 4.5 `ReconcileReport` (engine to skill; compact, never raw workouts)

```json
{
  "schema": "reconcile-report/1", "planId": "upper-lower", "runId": "run-0007", "nothingNew": false,
  "pendingApply": null, "reentryDue": null,
  "sync": { "since": "2026-11-17T19:30:00Z", "eventPages": 1, "events": { "updated": 1, "deleted": 0, "unknown": 0 },
            "count": { "remote": 121, "expected": 121 }, "fullPull": false, "feedUnsettled": false },
  "workouts": [ { "id": "w-103", "transition": "NEW", "session": "B", "exposures": ["B0", "B2", "B4"],
                  "substituted": [ { "track": "B1", "by": "1E42FD5F" } ], "skipped": ["B3"], "unplanned": [] } ],
  "routines": [ { "session": "B", "routineId": "routine-B", "state": "drifted", "unexplained": false, "mirror": "w-103",
                  "counts": { "auto": 7, "mirror": 2, "edit": 0, "ambiguous": 0, "display": 0 },
                  "items": [ { "kind": "swap", "key": "C7973E0E#0", "from": "C7973E0E", "to": "1E42FD5F", "class": "mirror", "source": "w-103" },
                             { "kind": "removed", "key": "B8127AD1#0", "class": "mirror", "source": "w-103", "ask": true } ],
                  "notes": [], "routineNote": "unreadable" } ],
  "repairs": [],
  "questions": [ { "id": "q-3f2c9a1b7e04", "kind": "removal", "header": "Removed",
                   "text": "Your 24 Nov workout used Update Routine. It swapped Leg Press (Machine) for Hack Squat (Machine), which is kept, and removed Lying Leg Curl (Machine), which you skipped that day.",
                   "options": [ { "id": "put-back", "label": "Put them back" }, { "id": "keep-out", "label": "Keep them out" } ],
                   "recommended": "put-back" } ],
  "observations": { "rangedUpdated": 0, "rangedKept": 0, "fixedUpdated": 0, "fixedKept": 0 },
  "info": []
}
```

### 4.6 Answers (skill to engine)

```json
{ "schema": "reconcile-answers/1", "runId": "run-0007", "answers": { "q-3f2c9a1b7e04": "put-back" }, "freeText": {} }
```

## 5. Edge cases

| Area | Case | Handling |
| --- | --- | --- |
| Feed | Pages shift while paging; duplicates across pages | settle re-read; per-id dedupe (order-independent, E15) |
| Feed | `updated` and `deleted` for one id | the later timestamp wins; equal or missing timestamps: the deletion wins |
| Feed | Unknown event type, missing id, unparsable time | counted and skipped |
| Feed | `since` compares a timestamp that misses late-logged workouts | the count check finds them; a full pull every 14 days catches edits |
| Feed | 429, 5xx or a page failing after read retries | abort before any state change; reads back off (H-ACC-2) |
| Feed | Full pull interrupted | no tombstones are synthesised from an incomplete pull |
| Workouts | Title, description, note or media edited | same fingerprint: `SAME` (E16) |
| Workouts | Edited after it drove a decision | `AMENDED`: re-attach and repair (E9a, E9c) |
| Workouts | Deleted after it drove a decision | detach and repair (E9b) |
| Workouts | Logged and deleted between runs (never seen) | `DELETED_UNSEEN`: unexplained values on routines with an older baseline become `ambiguous` (E5) |
| Workouts | Edit removes an exercise, a later edit restores it | the key is remembered in `detached` and re-attaches to the same decision (property check) |
| Workouts | Saved offline and synced late | a candidate because it is `NEW` this run; pre-plan if it started before `activeFrom` |
| Workouts | Started before our write, saved after | values `auto`; a layout it saved over our update is `stale` (E8) |
| Workouts | Sets with 0 or null reps; ticked placeholders | `droppedSets`; `possiblePlaceholder` (PLATFORM-FACTS 4.4) |
| Workouts | Two plans in one account | separate ledgers and caches; a workout feeds each plan's tracks once |
| Matching | `routine_id` null, or a routine outside the plan | by exercise only (E12) |
| Matching | Same template twice in one workout | one exposure; later entries become `extras` (E12) |
| Matching | Workout from a recreated or retired routine | `routineIdHistory` keeps it matched to its session |
| Matching | Exercise swapped in the workout, "Keep Original Routine" | `substituted`; the performed exercise matches by exercise or is `unplanned` |
| Routines | 404 JSON or empty, or 200 without `routine` | `deleted` question (E3) |
| Routines | HTML "Cannot GET" 404; 400; 401 | abort with a plain message; never "deleted" (E3) |
| Routines | Missing from the list but found by id | the by-id result is used |
| Routines | Plan folder deleted | information; `folder` question only for a recreation |
| Routines | Moved to another folder, or renamed | `edit`, adopted; writes keep the user's folder and title |
| Routines | A routine the plan does not own appears in the plan folder | information; never written; its workouts match by exercise |
| Routines | Same template twice in a routine | similarity keying (E18) |
| Routines | `superset_id` or `supersets_id`; renumbered supersets | both keys accepted; partner comparison |
| Routines | `rest_seconds` null against 0 | equal |
| Routines | `rep_range` absent, null, or with `end: null` | canonicalised (2.3.1) |
| Drift | "Update Routine Values" toggle off | no value change; only observations move |
| Drift | Several workouts from one routine since the baseline | only the newest explains values automatically (R-09-025); a value that matches only an older workout (the toggle may have been off for the newest) is asked (V4) |
| Drift | Automatic update maps sets differently than assumed | unmatched values on a performed exercise are asked, never adopted (I6) |
| Drift | User types exactly the numbers they just lifted | read as automatic; low harm, because that performance is already evidence; shown in the preview |
| Drift | Ranges cleared together with automatic values | `range-cleared` once per plan (E4) |
| Drift | Reps shown on ranged sets with nothing to explain them | `display`, one info line (E20) |
| Drift | Editor change that mirrors the last workout's structure | read as "Update Routine": also adopted; only removals are asked |
| Drift | Exercise added in the app with values prefilled from history | new track with `needsTargets`; history values are not prescriptions |
| Drift | Assisted exercise | "harder" means less assistance (E5) |
| Drift | Changes made through Hevy's MCP connector or another tool | classified from content alone (PLATFORM-FACTS 4.2) |
| Drift | `updated_at` moved with nothing readable changed | `unexplained-update`; `session-note` before a write (E14) |
| Notes | CRLF or trailing spaces only | canonicalised: no user text detected (E11e) |
| Notes | Cleared, or converted to a pinned exercise note | `note-cleared` (E11d) |
| Notes | The user's version of a generated line plus our new line, next run | our line is found by exact text; the user's line is a user line (E11f) |
| Notes | A carried-over HOW the user rewrote, on a note near its budget when this run's DO grows | `userOwned` HOW: not counted, so not rendered again and no `note-line` question; the validator measures it the same way (2.3.8, E11c) |
| Notes | A line the user deleted that a later trigger renders again (a named swap leaves the pool), or a `note-line` answered "Keep mine only" | nothing of ours written; `lastGenerated` stores the render, so the next run neither re-adds the line nor asks again, whether or not the routine was written (2.3.8, E11i to k) |
| Notes | Saved from Hevy's web editor (notes may not round-trip, PLATFORM-FACTS 4.4) | every managed note cleared at once: "Restore note" recommended |
| Notes | Routine-level note edited in the app | invisible (H-RT-9); detectable only through `unexplained`; after a coincident workout save it cannot be detected (section 9, question 2); a pasted copy keeps the user's lines (2.3.8) |
| Notes | The STOP line's exercise moved, was swapped or switched to the user's note | the merge moves our intact STOP line to the slot `placeStopLine` now names (2.3.8) |
| Notes | Every managed note of a routine cleared, and each left empty | every note becomes a user-mode note; the STOP line is appended after the first one's text, the user's text unchanged (2.3.8) |
| Drift | Every exercise of a routine swapped in the app for exercises the validator rejects | the last managed exercise's `validator` question offers "Put plan's back" or "Not now", never "Keep mine unmanaged" (2.3.10) |
| Drift | Every exercise of a routine removed in the app | `removal` offers "Put them back" or "Retire session" (2.3.10) |
| Drift | A rest the user set in an earlier run, after a rules file narrows `rest.ranges` past it | `restSource` `user`: never re-fitted; the `validator` question, "Keep my change" first (2.3.10, 2.4) |
| Drift | A pair the user formed in the app in an earlier run, after a check-in, rules file or database release makes C17 reject it | `supersetSource` `user`: never split by the re-fit; one `validator` question listing every code it fails, "Put plan's back" first for `SUPERSET_HEAVY` or a check-in's "no supersets", and that answer splits it by the split rule (2.3.10, 2.4) |
| Drift | A pair ungrouped in the app with its timers left as they were | every former member gets the plan's straight-set rest, its rest snapped into its class's range; no C16 question (2.4) |
| Drift | One adopted edit that fails several checks (a competing pair that holds a database-main barbell lift) | one `validator` question listing every code, its options by the strictest class; "Keep my change" records every code (2.3.10) |
| Notes | A note whose merge passes `NOTE_HARD_CAP_CHARS` where the STOP line would go | the refresh is skipped, nothing is added there, and the STOP line goes to the next managed note that can take it, a user-mode note included; with none, C26 blocks the preview and nothing is written (2.3.8) |
| Notes | Our intact STOP line on a note whose merge with this run's lines passes `NOTE_HARD_CAP_CHARS` | the line stays there, at no cost, and the note is sent as Hevy holds it; C26 passes, even when no other note could take the line (2.3.8) |
| Notes | A note whose merge passes `NOTE_HARD_CAP_CHARS` while this run changes its DO line (a health flag turns "last set to failure" into "stop 2-3 reps before failure") or while its stored HOW or SWAP line's inputs are no longer safe (a new caution, a named swap now excluded) | C14's `NOTE_AT_CAP` holds back that routine: it is not written this run (its baseline and `pushed` stay, the run's mandatory consequences are committed for it, and only its own tracks' progression decisions and the options accepted on them wait, their exposures open, 2.7), the preview's warnings name the session, the exercise and the lines, and the plan's other routines are written with this run's changes (a health flag's normal sets and raised RIR floors); the session is left pending a write, so the next run writes the routine once the user has shortened that note in the app; a skipped refresh of other lines (PROGRESS, a HOW refreshed on request) is only reported (`NOTE_REFRESH_SKIPPED`) (2.3.8, 2.5 step 2) |
| Notes | The exercise that carries the STOP line swapped in the app for a custom template, its note with our STOP line brought along, then answered "Keep mine unmanaged" | our intact STOP line is removed from the unmanaged exercise's note, which is otherwise copied from `C` unchanged, and goes on the managed note `placeStopLine` names; C26 counts one copy across the routine (2.3.8, 2.5 step 4) |
| Drift | "Put plan's back" on a pair the user formed in an earlier run, or on a rest the user set, in a session at its time cap | the answer is applied before the progression design's 2.22 trial (its 2.16 step 3), so the split's or the plan's rest's added time is a C5 breach of the plan's own values there: a restructure with its priced options, never exit 70; the option said so when offered (2.3.10; progression design edge case 79) |
| Local | Nothing new, then the user reports pain or asks for a change | the run folder exists, so the preview runs on the same run id (2.8) |
| Writes | Routine changed between preview and PUT | the fresh GET skips it (`changed-during-run`) |
| Writes | PUT or POST 400 (for example `rep_range: null`, an unknown key, a folder id Hevy refuses) | nothing written; Hevy's message shown; nothing resent, whatever the message says |
| Writes | Timeout with no response | GET decides `written`, `not-written` or `unknown`; never a blind retry |
| Writes | POST response without an id | never re-POST; search by folder, exact title and `created_at` (H-RT-3) |
| Writes | Read-back differs from the payload, or `updated_at` did not move | `mismatch` reported with the fields; the read-back becomes the baseline; the version is marked `unverified` |
| Writes | Server fills `reps` on ranged sets | tolerated in verification and in the write decision (E19) |
| Writes | More writes than the rate window allows | paced; the apply waits |
| Writes | `is_pro` false: recreation hits the 4-routine cap | 403 shown in plain language, never retried (H-LM-4) |
| Local | Crash after a PUT, before the commit | phase 0 recovery (E17) |
| Local | Preview declined, or a dry run | no commit; the next run proposes the same changes (pending is "cache minus ledger") |
| Local | Sync cache lost | rebuilt by a full pull; earlier versions and deleted bodies are lost, which can only add questions |
| Local | No baseline (an older plan file, or `pushed` lost) | re-baseline mode: one question per routine, "Use the plan's version" or "Keep Hevy's version"; nothing is classified `auto` without a baseline |
| Units | Pounds user; one load stored two ways | weight tolerance: no false drift (E13) |

## 6. Worked examples (each becomes a unit test)

Every output below was computed with a throwaway reference implementation of sections 2.3 to 2.5 (Node 26,
`node examples.mjs`, exit 0, 20 example groups, all assertions passed), then checked by hand against the rules. The
scratch files were deleted afterwards (BUILD-RULES 7).

**Shared fixtures (E1 to E3).** `test/fixtures/hevy/routine-states/`: routine `5b2ab5ff-…` "A - Full Body" in folder
2206981. Tracks: A0 Squat (Barbell) `D04AC939`, A1 Bench Press (Barbell) `79D0BB3A`, A2 Leg Extension (Machine)
`75A4F6C4` (fixed 3 x 12 at 40 kg), A3 Lat Pulldown (Cable) `6A6C31A5` (`weight_kg` null), A4 Lateral Raise (Dumbbell)
`422B08F1` and A5 Triceps Rope Pushdown `94B7239B` (superset 0).

**Fixture F (synthetic; E4 to E20).** Plan `activeFrom` 2026-11-21T10:00:00.000Z. Each baseline was read back with
`updated_at` 2026-11-21T10:00:05.000Z. Folder 9001. All sets are `normal` with `reps: null` and a range, unless
noted. Load steps: barbell 2.5 kg, dumbbell 2 kg, Leg Press 5 kg, Pull Up (Assisted) 5 kg.

| Routine | Track | Template | Rest | Sets |
| --- | --- | --- | --- | --- |
| routine-A "A - Upper" | A0 | Bench Press (Barbell) `79D0BB3A` | 180 | 3 x 80 kg, 6-10 |
| | A1 | Bent Over Row (Barbell) `55E6546F` | 150 | 3 x 70 kg, 8-12 |
| | A2 | Incline Bench Press (Dumbbell) `07B38369` | 120 | 3 x 26 kg, 8-12 |
| | A3 | Lateral Raise (Dumbbell) `422B08F1`, superset 0 | 0 | 3 x 10 kg, 12-15 |
| | A4 | Bicep Curl (Dumbbell) `37FCC2BB`, superset 0 | 90 | 3 x 14 kg, 10-12 |
| routine-B "B - Lower" | B0 | Squat (Barbell) `D04AC939` | 180 | warm-up 60 kg, range 5-5; 3 x 100 kg, 5-8 |
| | B1 | Leg Press (Machine) `C7973E0E` | 120 | 3 x 160 kg, 10-12 |
| | B2 | Romanian Deadlift (Barbell) `2B4B7310` | 150 | 3 x 90 kg, 8-10 |
| | B3 | Lying Leg Curl (Machine) `B8127AD1` | 90 | 3 x 45 kg, 10-12 |
| routine-C "C - Upper 2" | C0 | Bench Press (Barbell) `79D0BB3A` | 120 | 3 x 65 kg, 10-12 |
| | C1 | Lat Pulldown (Cable) `6A6C31A5` | 120 | 3 x 60 kg, 10-12 |
| | C2 | Pull Up (Assisted) `2C37EC5E` (`bodyweight_assisted`) | 120 | 3 x 20 kg assistance, 6-10 |

The warm-up carries a one-value range, because exercises must not mix ranged and fixed sets (H-APP-2, PLATFORM-FACTS
4.4).

**E1. Automatic update of a fixed exercise; ranged exercises kept** (fixtures `a-planner-written` to
`b-after-auto-update`).

- Input:
  - `B` is `a-planner-written/routine.json` (`updated_at` 2026-11-10T19:30:12.481Z).
  - `C` is `b-after-auto-update/routine.json` (`updated_at` 2026-11-17T19:02:38.748Z).
  - Workout `20bcff1d-…` (`b-after-auto-update/workout.json`, `created_at` 2026-11-17T19:02:38.440Z) is `NEW`.
- Output:
  - Three `value` items on `75A4F6C4#0`, all `auto` with source `20bcff1d-…`: set 0 weight 40 to 45; set 1 weight 40
    to 45; set 2 weight 40 to 45 and reps 12 to 10.
  - State `auto-only`. The routine changed 308 ms after the save, so the workout is coincident and the change is
    explained. No question.
  - Observations: `rangedKept` 5, `fixedUpdated` 1. In this fixture the exemption held; that is fixture data, not a
    platform fact.
  - Matching, all `routine`: A0 80x10@8, 80x9@8.5, 80x8@9; A1 60x10@8, 60x9@8.5, 60x8@9; A2 45x12, 45x12, 45x10;
    A3 50x15, 50x13, 50x12; A4 8x20, 8x18, 8x16; A5 20x15, 20x14, 20x12.
  - `needWrite`: true, because the plan's targets replace the copied Leg Extension values.

**E2. In-app edits on top of an automatic update** (fixtures `a-planner-written` to `c-after-app-edit`).

- Input: `B` as in E1; `C` is `c-after-app-edit/routine.json` (`updated_at` 2026-11-19T07:12:09.660Z); the same
  workout is `NEW`. The plan's new DO line for Lat Pulldown drops the first-session clause:
  `DO: 3 x 10-15, stop 1-2 reps before failure. Rest 2 min.`
- Output:
  - The same three Leg Extension `value` items, `auto`.
  - `swap` `79D0BB3A#0` to `07B38369`: `edit` (`sig(C)` differs from the workout's, so it is not "Update Routine").
  - `setRemoved` `D04AC939#0` set 2: `edit`. `exerciseNote` `6A6C31A5#0`: `note`.
  - State `drifted`, not `unexplained`. No question.
- Rebase: Incline Bench Press (Dumbbell) becomes a new track with `needsTargets` and `replaces: "A1"`; its note is null,
  so it gets the full generated note. Squat keeps 2 sets.
- Lat Pulldown note: roles intact DO, HOW, PROGRESS and SWAP, then one user line. Merged result, 239 characters, no
  question:

  ```text
  DO: 3 x 10-15, stop 1-2 reps before failure. Rest 2 min.
  HOW: Pull the elbows down to the ribs, chest up, control the way up.
  PROGRESS: all sets at 15 -> add 5 kg, restart at 10.
  SWAP: Pull Up (Assisted)
  Use the V handle, not the wide bar.
  ```

**E3. Read statuses** (fixtures `d-deleted/routine.json` and `errors/unknown-route.json`):

| Response | Status |
| --- | --- |
| 404 `{"error":"Routine not found"}` | `deleted`: question `deleted`, "Recreate it" recommended |
| 404 `text/html` "Cannot GET …" | `endpoint-changed`: run aborted, no recreation offered |
| 400 JSON | `request-error`: run aborted |
| 200 `{}` (no `routine`) | `deleted` |
| 200 with `routine` | `present` |
| 401 `InvalidApiKey` | `key-invalid` |
| 503 | `transient` |

**E4. Automatic update on ranged sets (D-016).**

- Input:
  - w-101 from routine-A (start 2026-11-23T18:00:00+00:00, `created_at` 2026-11-23T19:02:10.000Z): Bench 82.5 x 10,
    9, 8; Row 70 x 12, 12, 11; Incline 26 x 12, 11, 10; Lateral 10 x 15, 14, 13; Curl 14 x 12, 11, 10.
  - `C` (`updated_at` 19:02:10.300Z): every set's `reps` is the logged value, Bench is at 82.5 kg, ranges are kept.
- Output:
  - 15 `value` items, all `auto` (source w-101): Bench sets 0 to 2 with weight 80 to 82.5 and reps; 12 reps-only items.
  - State `auto-only`; observations `rangedUpdated` 5, evidence that API-written ranges were not exempt in this
    scenario.
- **E4b.** As E4, but Bench's three sets come back without `rep_range`:
  - 15 `auto` values plus 3 `repRange` items classed `auto-range`; state `drifted`; question `range-cleared` with
    "Restore ranges" recommended.
  - With the policy stored as `restore`, the same input gives 3 `auto` range items and state `auto-only`, with no
    question. With `adopt`, they are 3 `edit` items.

**E5. Value edits with no workout since the baseline.** `C` is updated 2026-11-25T08:00:00.000Z, and
`MAX_ADOPTED_HARDER_CHANGE` is one load step (the safe default).

| Change in Hevy (all 3 working sets) | Class | Reasons | Recommended |
| --- | --- | --- | --- |
| Squat 100 to 97.5 kg | `edit`: adopted, B0 pinned | none | none |
| Squat 100 to 102.5 kg (one step harder) | `edit` | none | none |
| Squat 100 to 105 kg | `ambiguous` | `large-harder-change` | "Use plan numbers" |
| Squat 100 to 1000 kg | `ambiguous` | `possible-typo`, `large-harder-change` | "Use plan numbers" |
| Pull Up (Assisted) 20 to 15 kg (one step harder) | `edit` | none | none |
| Pull Up (Assisted) 20 to 10 kg | `ambiguous` | `large-harder-change` | "Use plan numbers" |
| Pull Up (Assisted) 20 to 25 kg (easier) | `edit` | none | none |
| Squat 100 to 90 kg, plus a `deleted` event for a never-seen id after the baseline | `ambiguous` | `unseen-deleted-workout` | "Keep Hevy's numbers" (easier) |

**E6. A value typed after a workout from the same routine** (partial split).

- Input:
  - w-102 from routine-B (`created_at` 2026-11-24T19:30:00.000Z): Squat warm-up 60 x 5, then 100 x 8, 7, 6; Leg Press
    160 x 12, 11, 10; RDL 90 x 10, 9, 9; Leg Curl 45 x 12, 11, 10.
  - `C` (`updated_at` 2026-11-25T08:00:00.000Z) holds the automatic update's values, after which the user typed 95 kg
    into Squat's last set.
- Output:
  - 12 `auto` items.
  - Squat set 3 is split: `reps` (null to 6) is automatic against w-102; the residual `weightKg` 100 to 95 is
    `ambiguous` with reason `workout-since-baseline`.
  - Question `value`, "Keep Hevy's numbers" recommended (95 kg is easier). The routine is not `unexplained`.

**E7. "Update Routine" with a swap and a skipped exercise.**

- Input:
  - w-103 from routine-B (start 2026-11-24T18:15:00+00:00, `created_at` 19:30:00.000Z): Squat warm-up 60 x 5, then
    102.5 x 8, 7, 6; Hack Squat (Machine) `1E42FD5F` 120 x 12, 11, 10; RDL 90 x 10, 9, 9; no Lying Leg Curl.
  - `C` (`updated_at` 19:30:00.600Z) has exactly that structure and those values. Hack Squat has fixed sets with no
    note.
- Output:
  - `swap` `C7973E0E#0` to `1E42FD5F`: `mirror` (source w-103), adopted.
  - `removed` `B8127AD1#0`: `mirror`, question `removal` with "Put them back" recommended.
  - 7 `value` items `auto`: Squat warm-up reps, Squat sets 1 to 3 with weight and reps, RDL 3.
- Matching pass 1: exposures B0 and B2; `substituted` B1 by `1E42FD5F`; `skipped` B3; `unplanned` `1E42FD5F`.
- Pass 2, after the swap is kept as a new slot B4 (the next free index of session B; keys are never renumbered, so B1
  keeps its old exposures): exposures B0 and B2 (`routine`) and B4 (`exercise`).
- **E7b, editor variant:** no workout, and `C` lacks Lying Leg Curl (`updated_at` 2026-11-26T09:00:00.000Z). One
  item, `removed` `B8127AD1#0`, class `edit`: adopted with no question (the validator may still ask).

**E8. Stale base.**

- Input:
  - `B` is routine-A as written at 2026-11-28T18:00:05.000Z, with Bench at 4 sets of 82.5 kg.
  - w-104 started at 2026-11-28T17:40:00+00:00, before that write, and was saved at 18:45:30.000Z. It logged the old
    layout: Bench 80 x 10, 9, 8, and the other exercises as in E4.
  - `C` (18:45:30.400Z) holds that layout and those values.
- Output:
  - `setRemoved` `79D0BB3A#0` set 3: `stale` (source w-104), question `stale` with "Re-apply plan" recommended.
  - 15 `value` items `auto`.

**E9. Exactly once** (illustrative rule from section 3; ranges and steps from fixture F).

- **a. Edit after a load increase.**
  - Run-0003 processed w-201 (Bench A0, 80 x 10, 10, 10): decision `run-0003/A0`, rule top of range, 80 to 82.5.
  - The user then corrects set 3 to 7 reps, so the transition is `AMENDED`. `w-201@A0` is re-attached to
    `run-0003/A0`, not re-opened.
  - Re-decided: within range, 80. That is easier than 82.5, so the correction is applied: A0's state becomes
    `{loadKg: 80, belowStreak: 0}`, with a preview line.
  - A title-only edit keeps the fingerprint: `SAME`.
- **b. Deletion after use.**
  - Run-0005 matched w-205 (Lateral A3, 10 x 11, 10, 10; below 12): hold 10, streak 1.
  - w-205 is deleted, and w-206 is logged (10 x 11, 11, 10). In run-0006, w-205 is `DELETED_AFTER_MATCH`: `detached`
    is `{"w-205@A3": "run-0005/A3"}`.
  - The re-decision with no exposures holds at 10 (the same outcome), so the repair is silent and the streak goes
    from 1 to 0. The new decision from w-206 gives streak 1, hold 10.
  - Without the repair, the streak would reach 2 and the load would drop to 8 kg, because of a workout that no longer
    exists.
- **c. Edit that strengthens the evidence.**
  - Run-0007 decided Row A1 from w-207 (70 x 12, 11, 10): within range, hold 70.
  - The edit corrects the sets to 12, 12, 12. The re-decision would give 72.5, which is harder, so it is `kept`:
    the track stays at 70, reported as "the corrected workout would raise Row to 72.5 kg; the next session decides".
- **d.** As (a), with a newer decision on A0: `superseded`, reported only.
- **e.** As (a), with `run-0003/A0` made under rules 2026.11.0 and the engine now on 2026.12.0: `unverifiable`,
  reported only.

**E10. Re-run with nothing new.**

- Run-0006 committed with cursor `since` 2026-11-24T19:00:00Z (the latest event, w-206's `updated_at`
  2026-12-01T19:00:00.000Z, minus 7 days).
- Run-0007 starts straight after. The feed re-delivers `updated` w-206 (same fingerprint), `deleted` w-205 (ledger
  `deleted`) and one event of type `created`.
- Output: transitions w-205 `SAME` and w-206 `SAME`; `unknown` 1; routine-A `unchanged`; `nothingNew` true.
- Only GETs are sent and `plan.json` is unchanged. The recomputed cursor is the same, 2026-11-24T19:00:00Z, so the
  sync cache is byte-identical.

**E11. Exercise-note merge.**

- `last` is the Squat note from `a-planner-written` (250 characters):

  ```text
  DO: 3 x 6-10, stop 1-2 reps before failure. Rest 3 min.
  HOW: Bar on the upper back, brace before each rep. Sit between the hips, knees track over the toes.
  PROGRESS: all sets at 10 -> add 2.5 kg, restart at 6.
  SWAP: Leg Press (Machine) / Goblet Squat
  ```

- The new DO line is `DO: 3 x 6-10, stop 2-3 reps before failure (easy week). Rest 3 min.`, which makes the
  generated note 262 characters.

| Variant (Hevy's note) | Result |
| --- | --- |
| a. `last` plus the line `Belt from set 2.` | merged, 279 characters: new DO, HOW, PROGRESS, SWAP, `Belt from set 2.` |
| b. DO line ends `Rest 3 min. Use the rack by the window.` | DO is user-modified and the plan changes DO: question `note-line:DO`; answered "Keep mine + new": the user's DO, then the new DO, then HOW, PROGRESS, SWAP (346 characters) |
| c. HOW rewritten to `HOW: Bar on the upper back. Brace hard. Sit between the hips, knees track over the toes.` | merged, 251 characters: new DO, the user's HOW, PROGRESS, SWAP; no question (HOW is not refreshable and the plan's HOW is unchanged); `userOwned` is HOW, so the budget counts only the new DO, PROGRESS and SWAP (162 characters) and never renders HOW again, however close the note is to 400 (`DESIGN.md` 10.2) |
| d. only spaces and a newline | `cleared`: question `note-cleared`, "Leave it empty" recommended (no safety line) |
| e. `last` with CRLF and two trailing spaces per line | canonicalised equal: `refreshed`, output is the new generated note (262 characters) |
| f. next run after b, plan unchanged (`lastGenerated.DO` is now the new DO) | roles: user, intact DO, HOW, PROGRESS, SWAP: `unchanged`, nothing to write |
| g. SWAP line deleted | refreshed, 221 characters: new DO, HOW, PROGRESS; `SWAP` reported as deleted, not re-added, and not counted toward the budget (`userOwned` is SWAP) |
| h. `last` also had `PAIN: sharp or worsening pain -> stop and use the swap.` (marked safety) and Hevy's note lacks it | question `note-safety:PAIN`, "Restore line" recommended |
| i. the run after g, in which the user reports losing machine access, so Leg Press (Machine) no longer passes the pool | `DESIGN.md` 10.6 renders SWAP again from the current pool, but the user deleted it: not re-added, reported only, no question; `lastGenerated.SWAP` becomes that render and `generatedInputs.swapIds` its swaps, whether or not the routine is written |
| j. the run after i, with nothing new for this note | `userOwned` is SWAP (its stored line is not in the note), no trigger fires (the recorded swaps pass the pool), nothing is inserted: `unchanged`, SWAP still absent, no question |
| k. a run after c in which a reported knee injury keeps Squat but changes its caution set | HOW is rendered again with the caution and the user's HOW is modified: question `note-line:HOW`; answered "Keep mine only": the user's HOW stays alone and none of ours is written, `lastGenerated.HOW` becomes that render and `generatedInputs.cautionIds` the new set; the next run with nothing new for this note asks nothing and adds no HOW |

**E12. Matching by exercise.**

- w-108 (`routine_id` null): Bench 70 x 11, 10, 10; Triceps Pushdown `93A552C6`.
  - The median is 10, so `d` is 0 for both A0 (6-10) and C0 (10-12). The midpoint distances are 2 and 1, so the
    exposure goes to **C0** (`exercise`).
  - The pushdown is `unplanned`.
- w-109 from routine-A: Bench 80 x 8, 8, 7; Row 70 x 12, 11, 10; then Bench 65 x 12, 12, 12.
  - Similarity with the planned A0 (3 x 80 kg, 6-10) is 8 for the first entry and 5 for the second, so the first
    entry is A0's exposure.
  - The second entry fills Incline's gap, so A2 is `substituted` by `79D0BB3A`, and its sets become A0's `extras`
    (65x12, 65x12, 65x12).
  - A1 is matched; A3 and A4 are `skipped`.

**E13. Pounds** (routine-C Bench, target 135 lb).

- The target is sent as 135 x 0.45359237 = 61.23496995 kg, and the read-back holds that value.
- **a.** The app logs 135 lb as 135 / 2.20462 = 61.235042773811365 kg, a difference of 0.0000728 kg, and the
  automatic update writes it. The Bench items carry only `reps`, `auto`; there is no weight item.
- **b.** A logged 140 lb (63.50300732098956 kg, 2.268 kg more) gives three `weightKg` and `reps` items, `auto`.

**E14. A change GET cannot show** (routine-C equal to its baseline in every readable field, `updated_at`
2026-11-27T12:00:00.000Z).

| Workouts from routine-C since the baseline | Result |
| --- | --- |
| none | `unexplained-update`: if routine-C will be written, question `session-note` ("Re-send plan note" recommended); otherwise one information line |
| one saved at 11:59:58.000Z | `touched`: no question |
| one saved at 11:40:00.000Z (20 minutes, beyond `SKEW_MS`) | `unexplained-update` |
| d. a workout saved at 11:00:00.000Z explains 9 `auto` values, and `updated_at` is 13:30:00.000Z | `auto-only` with `unexplained` set: the write needs `session-note` first |

**E15. Feed dedupe, cursor and count check.**

- Feed, in this order:
  - `updated` w-301 at 2026-11-27T07:00:00.000Z (edited);
  - `deleted` w-302 at 08:00:00.000Z;
  - `updated` w-301 at 2026-11-26T18:58:30.000Z;
  - `updated` w-302 at 2026-11-26T20:00:00.000Z;
  - one event of type `created`.
- Output: w-301 `updated` at 2026-11-27T07:00:00.000Z, and w-302 `deleted`. Reversing the feed gives the same result.
  `unknown` is 1.
- The next `since` is `2026-11-20T08:00:00Z`, the latest event minus 7 days, floored, because that is later than the
  previous 2026-11-14T10:00:00Z.
- `knownIds` held 120 ids including w-302. Adding w-301 and removing w-302 gives an expected count of 120. A remote
  `workout_count` of 121 triggers a full pull of ceil(121 / 10) = 13 pages.

**E16. Fingerprint test vector.**

- The canonical performance view of w-201 before its edit (522 characters):

  ```text
  {"endTime":"2026-11-26T18:58:00.000Z","exercises":[{"sets":[{"customMetric":null,"distanceMeters":null,"durationSeconds":null,"reps":10,"rpe":null,"type":"normal","weightKg":80},{"customMetric":null,"distanceMeters":null,"durationSeconds":null,"reps":10,"rpe":null,"type":"normal","weightKg":80},{"customMetric":null,"distanceMeters":null,"durationSeconds":null,"reps":10,"rpe":null,"type":"normal","weightKg":80}],"supersetId":null,"templateId":"79D0BB3A"}],"routineId":"routine-A","startTime":"2026-11-26T18:00:00.000Z"}
  ```

- Its SHA-256 is `7b57436a4a9e8ce2648c04d755b788b21166b5ee3697783860fa57ab19dbb387`.
- With the third `reps` set to 7, the SHA-256 is `fefa0ae1f4ac82e0ae73ac17c2e691ddf58f6a01a4031bf1d972508a3ffc63e4`.
- Changing the title, the description and `updated_at` leaves the first hash unchanged.

**E17. Interrupted apply.**

- Input: run-0008's journal holds a PUT for routine-A (Bench 80 to 82.5 kg), with `preUpdatedAt`
  2026-12-05T19:00:00.000Z.
- Phase 0's GET result decides the entry:
  - Bench at 82.5 kg (`updated_at` 20:10:02.000Z): `written`.
  - The pre-write content with the same `updated_at`: `not-written`.
  - A changed title: `unknown`.
  - A JSON 404: `deleted`.
- The last three raise `pending`.

**E18. Repeated template in a routine.**

- Input: routine-D holds Bench 3 x 100 kg (3-5), Row 3 x 70 kg (8-12), and Bench 2 x 80 kg (8-10). The user deletes
  the first Bench.
- The remaining Bench scores 8 against the back-off entry and 2 against the top-set entry, so the current keys are
  `55E6546F#0` and `79D0BB3A#1`. Result: one item, `removed` `79D0BB3A#0`.
- Ordinal-only keying would report 8 items (moved, removed, rest, 2 `repRange`, 2 `value`, `setRemoved`) and give the
  back-off's 80 kg to the top-set track.

**E19. Read-back tolerance and the write decision.**

- `D` is routine-A as desired (ranged sets, `reps: null`). The read-back carries numeric `reps` on every ranged set
  (6, 8, 8, 12 and 10 by exercise).
- `writeDiffs(D, readBack, null)` is empty, so the write is `verified` and the read-back becomes `B`.
- Next run, with `C` equal to `B`: `writeDiffs(D, C, B)` is empty, so there is no write.
- After an automatic update sets Bench's reps to 10, 9, 8: the diffs are `ex0.s0.reps`, `ex0.s1.reps` and
  `ex0.s2.reps`, so the routine is written.

**E20. Reps on ranged sets with nothing to explain them.** Routine-C shows Lat Pulldown reps 12, 12, 12 on its ranged
sets (`updated_at` 2026-11-26T09:00:00.000Z), and no workout exists. Result: 3 items classed `display`
(`displayFields: ["reps"]`), state `drifted`, not `unexplained`, no question, one information line. `writeDiffs`
reports `ex1.s0.reps`, `ex1.s1.reps` and `ex1.s2.reps`, so the write restores `reps: null`.

## 7. Test list

Unit tests (pure functions, `node --test`, `node:assert/strict`):

1. Canonicalisation:
   - `rest_seconds` null equals 0;
   - superset relabelling and partner comparison;
   - `rep_range` absent, null, or with `end` null; integer rounding with `nonIntegral`;
   - note normalisation (CRLF, trailing spaces, NFC, empty to null);
   - routine-note readability by key presence; the routine and workout timestamp forms parse to the same instant.
2. Fingerprint: E16's vector; title, description, notes and media edits keep it; `-0` writes as 0.
3. Alignment:
   - equal counts; moves through the LIS with first-found ties;
   - gap swaps; similarity matching for unequal counts (E18); `bestOrderPreservingMatching` tie order.
4. Diff item kinds, one fixture per kind (2.3.5).
5. Classification table: one fixture per rule V1 to V5, R1, R2, S1 to S3, E1, N1 and U1, each with its exact class,
   reasons and question, plus E4 to E8, E13, E14 and E20; a value that matches only an older workout (the newest has
   other values) is asked, never `auto` (R-09-025); identical drift on a ranged and a fixed exercise gets the same class.
6. Type-aware "harder" and "easier" for each read-side template type (D-015), including assisted.
7. Note merge: E11a to k, the commit included: after E11g, a run in which a named swap leaves the pool (E11i) and a
   run with nothing new (E11j) never re-add SWAP or ask, with the routine written and not written; after E11c, "Keep
   mine only" (E11k) is not asked again and adds no HOW in the next run; a deleted DO line is not re-added two runs
   later; `userOwned` of E11c (HOW), E11g (SWAP), an intact line the user moved (none) and E11d's cleared note (none);
   E2's Lat Pulldown note; a new label inserted after the last generated line; swapped-in and added exercises; the
   hard cap (a note whose merge passes `NOTE_HARD_CAP_CHARS` while this run renders new PROGRESS and HOW lines, the
   HOW at a `REFRESH_NOTES` request, and a removed exercise moves the STOP line toward it: `placeStopLine` passes it
   over, so Hevy's text of that note is sent unchanged and the STOP line goes to the next managed note that can take
   it, the preview's warnings list the skipped refresh (`NOTE_REFRESH_SKIPPED` with the session, the slot and the
   labels PROGRESS and HOW), and the commit keeps the stored DO, PROGRESS, HOW and SWAP lines and their inputs, so the
   next run finds them intact with no `note-line`, no `note-safety` and an empty `userOwned`; in a variant whose HOW
   the user had edited, that label takes this run's render as usual; in variants whose skipped refresh would hide a
   safety change, C14 reports `NOTE_AT_CAP` and the preview holds back that note's routine (not written, its `pushed`
   unchanged, named in the warnings with the session, the slot and the labels), while the plan's other routines are
   written with this run's changes: a health flag at check-in turns the stored DO line "DO: 3 x 10-15,
   last set to failure. Rest 1 min." (47 characters) into "DO: 3 x 10-15, stop 2-3 reps before failure. Rest 1 min."
   (56) on a 9,995-character note whose merge then reaches 10,004 (DO), a new injury's caution is missing from the
   stored HOW (HOW), and the stored SWAP names a swap the injury now excludes (SWAP); in a variant where our intact
   STOP line already sits on the capped note, first in 10.1's order, it stays there and the note is sent as Hevy holds
   it, also when that note's merge with the line passes the cap and no other managed note could take the line (a
   9,950-character note whose PROGRESS line grows by 60 characters: C26 passes and nothing is blocked); in a variant
   where every generated note is passed over and the first user-mode note holds about 10,000 characters, the line goes
   to the next user-mode note that can take it within the cap and is never appended over it; with no managed note of
   the routine able to take the STOP line within the cap and none carrying it, the preview fails C26 with
   `VALIDATION_FAILED` naming the session and its notes, and nothing is written); the STOP line moving after a reorder
   (the old copy removed, a user-edited copy kept), and off the exercise that carried it when the user swapped that
   exercise in the app for a custom template, its note brought along, and answered "Keep mine unmanaged": the
   unmanaged exercise's note is sent as `C` holds it less our intact STOP line, the line goes on the managed note
   `placeStopLine` names, and C26 counts one copy across the routine, with no exit 70; every note of a routine cleared
   and left empty (the STOP line appended to the first user-mode note, the user's text unchanged); a STOP line
   restored by `note-safety` when its old exercise is now in the user's mode; a pasted routine note split into
   refreshed generated lines and kept user lines.
8. Matching: E1 and E12; the second pass (E7); `droppedSets`; `possiblePlaceholder`.
9. Transitions: one fixture per row of 2.3.2; an undeleted id is reported as an anomaly.
10. Exactly once: E9a to e; re-attach after a remove-then-restore edit; at most one decision per track per run.
11. Feed: dedupe order independence (E15, shuffled and duplicated); cursor arithmetic and format; the settle re-read;
    unknown types.
12. Count check and full pull: expected-count arithmetic; no tombstones from an incomplete pull; tombstones only for
    cached live ids.
13. Read-status table (E3), including the HTML 404 and 400 cases that must never yield `deleted`.
14. `writeDiffs` with the server-filled-reps tolerance (E19); `needWrite` with the routine-note change.
15. Question ids stable across identical runs; AskUserQuestion limits (headers of 12 characters or fewer, 2 to 4
    options, labels without commas); two `validator` questions about rests the user set in an earlier run on two
    slots of one routine, raised by a narrower `rest.ranges` with no diff item, get different ids (their `itemKeys`
    are the findings' code and scope) and take different answers: "Keep my change" on one records
    `REST_OUTSIDE_RANGE` for that slot only, "Put plan's back" on the other gives it the re-fit's rest; two
    `injury-check` questions on two slots likewise. One value, one question: an adopted pair of Bench Press (Barbell)
    with a triceps pushdown, which competes and holds a database-main barbell lift, raises one `validator` question
    listing `SUPERSET_COMPETING` and `SUPERSET_HEAVY` (and `SUPERSET_DECLINED` under supersets "no"), "Put plan's back"
    first; its "Keep my change" records every listed code for the pair's `{session, slots}`, so the candidate passes
    C17 with no exit 70; an adopted swap that fails C2 and C16 raises one question with "Put plan's back" and "Drop it"
    only; an exercise outside the database with knee and lower-back injuries reported raises one `injury-check` naming
    both regions, whose "Doesn't bother it" clears both; the same slot with an `injury-check` answered "Drop it" and a
    `validator` question answered "Keep my change" is dropped and records no decision.
16. Nothing new (E10): only GETs, `plan.json` SHA-256 unchanged, and the cache byte-identical on the second run; the
    run folder exists, and a preview on it with a pain report produces a normal candidate (COR-4); after a 60-day gap
    with nothing new, the report's `reentryDue` is set and the preview of kind `none` lists the `REENTRY` proposal;
    once that proposal is accepted and applied, the next sync with nothing new reports `reentryDue` null (its gap now
    runs from the tracks' `reentryAt`, progression design 2.15).

Property test (seeded; in the build it becomes a test over the engine's own functions):

17. The design was checked with 300 random sequences of 40 steps. Steps were new workouts, value edits, title-only
    edits, exercise removals and restorations, deletions, and runs, each run followed at once by a re-run with the full
    overlap feed. Invariants checked:
    - I1 (one decision per exposure, for the whole life);
    - no attached exposure on a deleted workout;
    - every live ledger fingerprint current;
    - the re-run changes nothing.

    Result: 2,064 runs, 1,087 amendments, 420 deletions after use, 25 re-attachments, 0 violations. Two mutants show
    the check discriminates: re-opening amended exposures gave 2,374 violations, and forgetting detached keys gave 77.

Fixture-based tests against the local fake API (no network; BUILD-RULES 1):

18. The `routine-states` series, a to b to c to d, through `sync`, `preview` and `apply`, asserting the exact PUT
    bodies, the absence of any write in a dry run and without `--confirm`, and the `deleted` question at d.
19. Apply paths:
    - the pre-write GET skips a routine whose `updated_at` moved;
    - PUT and POST 400: nothing resent, whatever the message says;
    - PUT timeout, decided by GET;
    - a POST without an id is never re-POSTed;
    - read-back `mismatch` (content, or an `updated_at` that did not move) is reported, becomes the baseline and marks
      the version `unverified`; the routine note is reported `not_readable`;
    - pacing under 20 PUTs per 5 minutes;
    - a 403 on recreation;
    - a routine whose STOP line the hard cap moved off a capped note at the preview: `apply` re-validates with the
      `userOwned` and `written` recorded in `preview.json`, places the line on the same note, passes C14 with the
      capped note taken as sent, and sends exactly the payloads the preview checked (`DESIGN.md` 4.12, 4.14);
    - a routine that C14's `NOTE_AT_CAP` held back at the preview gets no journal entry: `apply` re-validates with
      the recorded `written` and `held`, holds back the same routine, writes the others, and the commit keeps the held
      routine's baseline and `pushed`, carries the run's re-fit in its slots and tracks so the committed head passes the
      validator, leaves its own tracks' exposures open with no decision recorded (an option accepted on one of them
      still open as a proposal), commits the decision of a track it shares with a written routine and lists the
      session in `pendingWrites`; the next run, with the note shortened and nothing else new, is not "nothing new"
      (also when the held routine shares every track with a written one and has no open exposure), needs no re-fit,
      writes the routine and decides its open exposures exactly once (2.5 steps 2 and 5, 2.7, 2.8);
    - a PUT that Hevy refuses (400) at apply while another routine is written: the commit keeps the refused routine's
      baseline and `pushed`, commits each track only it carries as the re-fit of the head's track with its exposures
      open, validates and stamps that plan (the refused session in the held set) and lists the session in
      `pendingWrites`; the next run, with nothing else new, needs no re-fit, writes that routine and decides those
      exposures exactly once (2.6 step 3, 2.7).
20. Phase 0 recovery: E17's three cases, "Finish update", and "Discard it" before any entry is written (nothing is
    committed; after a write `apply --discard` refuses with `JOURNAL_NOT_DISCARDABLE`, 2.1).
21. An unanswered question leaves its routine unwritten, with its baseline unchanged and its exposures open; a
    declined preview proposes the same changes next run. No answer leaves a session without a managed exercise: the
    last managed exercise's `validator` and `injury-check` questions offer "Not now" instead of "Keep mine unmanaged"
    and "Drop it", and a removal of every exercise offers "Retire session" instead of "Keep them out".
22. Privacy: reconciliation writes into Hevy only generated lines and text that was already in Hevy (D-012).
23. Adopted edits survive phase 4: with no profile change and unchanged inputs, an adopted 90-second rest on a compound
    (`rest.ranges` `[120, 180]`) is still 90 s after recalculation and raises a `validator` question for C16's range,
    with no `REFIT` item and no exit 70; "Keep my change" records `REST_OUTSIDE_RANGE` for that slot and the exercise
    stays managed, while "Put plan's back" writes the plan's rest; an adopted competing superset pair offers the same
    "Keep my change" (`SUPERSET_COMPETING`); an app swap to an exercise that fails the pool raises a `validator`
    question (or `injury-check`), never a `SAFETY_SWAP` (2.5 step 2; progression design 2.22). A rest adopted at 120 s
    inside `[120, 180]` gets `restSource` `user` (covered by the version's `ADOPTED_EDIT`), and a later run under a
    rules file with `[150, 210]` keeps 120 s and raises the same question, with no `REFIT` for it; its "Put plan's back"
    gives 150 s with `restSource` `plan` (2.3.10, 2.4; progression design edge case 75). An app edit that ungroups a
    pair the plan formed of two compounds under `[120, 180]`, a row first at 0 s and Chest Press (Machine) last at its
    round rest 90 s, leaving both timers as they were, gives both members 120 s (`restSource` `plan`) with no C16
    question; the same edit with the row's timer set to 150 s keeps 150 s as the user's with no question, and with it
    set to 90 s keeps 90 s as the user's and raises C16's question, "Keep my change" first; in each variant the chest
    press, whose timer the edit left at 90 s, gets 120 s (`plan`). An app edit that groups two exercises gives both
    `supersetSource` `user`; with unchanged inputs the next run keeps the pair with no question, and a later run whose
    check-in sets supersets to "no" raises C17's `validator` question for it, "Put plan's back" first, which splits it
    by the split rule, and whose "Keep my change" keeps that pair alone with `supersets` left at `no` (progression
    design edge case 78), while the plan's own pairs are split by the re-fit with no question; an adopted pair with a
    database-main barbell lift raises `SUPERSET_HEAVY` with "Put plan's back" first (2.3.10, 2.4). In a session at
    its time cap, that question's "Put plan's back" says when offered that the session would be reshaped to fit, and
    once answered the run's next preview applies it before the progression design's 2.22 trial: the candidate holds a
    `PROFILE_RESTRUCTURE` whose recommended option passes C5, with no exit 70; the same for "Put plan's back" on a rest
    the user set in an earlier run whose plan rest is longer (progression design edge case 79).
24. The note step runs in every run that builds a candidate: with profile, rules and database unchanged, a catalog
    re-sync that leaves only a template a SWAP line names unavailable gets that line rendered again, and a note whose
    carried-over HOW an overlay's longer DO line or a moved STOP line leaves without room is fitted as written (DO's
    and PROGRESS's short forms first, then HOW rendered again at the lowest level that fits), while the same note whose
    HOW the user rewrote in the app (`userOwned` HOW) keeps the user's HOW uncounted, with no HOW render and no
    `note-line` question; the merged notes pass C14 and C26, given the same `userOwned` and `written` (`DESIGN.md`
    10.2, 10.6).
25. Stage 6 findings (`test/unit/reconcile-classify.test.mjs`, `reconcile-rebase.test.mjs`,
    `reconcile-questions.test.mjs`):
    - P9 R-01: Hevy's copy clears a set's range and the user then types a weight: the reps stay automatic, the range
      follows the policy (`auto-range`, `auto` on restore, `edit` on adopt) sourced to the copy, the weight alone is
      residual; "Restore ranges" with "Keep Hevy's numbers" gives the user's heavier weight at the track's own range,
      its rep target restarted at the range's floor (FR-02); a range cleared while the user also typed the reps stays
      an R2 edit.
    - P2 N2: on a track two sessions share, a set added in one session only moves that slot to a track of its own
      (the head's state, the extra set, no pending proposal, its open exposure, every overlay of the track extended,
      the adopted item naming the new track and `splitFrom`), while the other slot keeps the head's track unchanged; a
      weight raised (or assistance raised) in one session only does the same; a set added in one session and one
      removed in the other give each slot its own count; the same set added in both keeps one track; a validator
      finding in the session the user did not edit is not the edit's.
    - P2-04: a `CAP_TOO_SHORT` within the cap itself (or an accepted `CAP_OVERRIDE`) is keepable: "Keep my change"
      first, the finding listed with the estimate the validator's `decisionFor` records as its `value`, the text and
      the option naming the estimate, the time the plan allows and the cap; past the cap itself, or with a code that
      cannot be kept, "Put plan's back" first and no value.
    - FR-02: 35 kg on 8-14 aiming for 13, a workout of 13, 13 and 14 reps, and the user's 40 kg kept with "Keep
      Hevy's numbers" (or set in the editor with no workout, V5) gives 40 kg aiming for 8, the adopted item showing
      13 -> 8 with `targetRestart`; "Use plan numbers" keeps 35 kg aiming for 13; a lighter weight keeps 13; fixed
      reps typed with the heavier weight are the user's target; less assistance on an assisted exercise restarts it
      and more keeps it; a raised top set restarts the top set's target, a back-off load alone does not; on a shared
      track raised in one session only, the slot's own track restarts and the other session's keeps its target.
    - P4F-03: Incline Bench Press (Dumbbell) swapped into C in place of Bench Press and saved, while A plans it as
      A2: the first pass credits A2 by exercise, and the rebase that keeps the swap moves the open exposure to C's new
      slot (A2 keeps none of the workout's sets); the same for an addition in C; with C left out by an unanswered
      question the sets stay A2's; with A and C both left out in the first run, the later run that keeps the swap
      moves the still-open exposure; an amended workout's exposure stays with the kept swap's decision and A2 gets no
      second exposure; a swap kept in B and the same exercise added in A in one run give the B workout's sets to B's
      slot, not A's.
    - p2-intermediate week 7 (edits under an overlay, 2.4 step 3): a 4-set Squat shared by B and C under an easy
      week, written at 2 sets of 90 kg: a set added in C gives C's slot its own track at 5 sets (rendered 3) while B
      keeps 4; a set removed gives 3; the same set added in both keeps one track at 5; a pain reduction, which keeps
      every set, or an easy week on another track leaves the routine's count; a range is taken as written; a weight
      raised one step (90 -> 92.5 kg) gives 102.5 kg with the target restarted, one lowered (87.5 kg) 97.5 kg, and
      80 -> 60 kg under a pain reduction 77.5 kg, each rendered no heavier than the user set it; an assisted pull-up
      under a pain reduction moves its base by a harder change and takes an easier one as set; a ramp weight is a
      share of the working weight shown; a back-off weight raised one step raises the base back-off one step.

## 8. Alternatives considered

- **An append-only, hash-chained event ledger with epochs and sagas** (the event-ledger draft). It gives the best
  audit trail, but a hash chain, seven entry kinds, epochs and replay are more machinery than a local single-user
  tool needs. An atomic plan file, a journal and per-exposure decisions give the same exactly-once guarantees (section
  7) with fewer concepts. Its adoption guard, count check and merge base were kept.
- **Timing-based causal attribution with 13 signatures** (the causal draft). Its feasibility window and stale-base
  rule were kept. Its confidence tiers, revert and near-match questions were dropped: they rest on unverified device
  clocks and tolerances. Its normalisation signature was dropped because it could let a write erase a real edit:
  `B` and `C` are both server reads, so no representation gap exists between them.
- **Adopting every unexplained value silently** (the snapshot draft's C3). Rejected: if Hevy's update maps sets
  differently than assumed, it adopts the update as the user's intent (I6).
- **Asking about every "Update Routine" change** (the snapshot draft's C4). Rejected: H-APP-3 treats structural
  changes as intent, so only removals are asked.
- **Adopting "Update Routine" removals silently** (the causal draft). Rejected: one skipped session would drop an
  exercise from the plan; §9 asks why before dropping.
- **A deletion of a never-seen workout counting as no effect** (the event-ledger draft). Rejected: that workout may
  have written the routine, so unexplained values become questions.
- **Moving user lines to the end of the note** (the event-ledger draft). Rejected: it rewrites the user's layout (I7).
- **Refreshing every intact generated line, including HOW and SWAP.** Not chosen: §8 permits refreshing DO and
  PROGRESS; HOW and SWAP change only on `DESIGN.md` 10.6's triggers (the exercise, a safety input, the user's request,
  or a line that can no longer stay).
- **Merging against the last pushed note.** Rejected: the pushed note can contain kept user lines. Identifying our
  lines by exact text also survives a user line that starts with the same label (E11f).
- **Asking a question for every correction** (the snapshot draft's evidence question). Replaced by a deterministic
  safe default: easier results are applied, harder ones reported.
- **Assuming answers for overflow questions** (the causal draft). Rejected: an unanswered question means the routine
  is left as it is (CC-AQ-1).
- **Writing only when a change other than restoring automatic values is due** (the causal draft's
  `AUTO_RESTORE_POLICY`). Not chosen: the plan file is the source of every target (D-016), and Hevy should show it.
  The cost is one PUT per trained routine per run, within 20 per 5 minutes.
- **Consuming whole workouts instead of exposures** (the causal draft). Rejected: it cannot express a partial commit
  (one routine skipped), and its bookkeeping misses a restore after a correction.
- **A processed-id set without fingerprints.** Rejected: it cannot tell an edit from a re-read, or repair a decision
  whose input changed.
- **Offering to link a same-title routine after a deletion** (the event-ledger draft). Deferred: rare, and "Recreate
  it", "Retire session" and "Not now" cover the requirement.
- **Webhooks.** Rejected: they report only new workouts and need a public URL (PLATFORM-FACTS 4.2).
- **Relying on the rep-range exemption.** Rejected by D-016 until live check 5.1 item 9.

## 9. Open questions

Each is settled only by the live check or the owner, and each has a safe default in force until then.

1. **What exactly does Hevy's automatic update write?** Open points: does it map logged sets to routine sets by index,
   include warm-ups, write duration and distance, keep or clear API-written rep ranges, and does editing a workout
   later re-apply it? (H-APP-1, H-APP-9; live check 5.1 item 9, which needs the owner's consent for a test workout,
   PLATFORM-FACTS section 2, "Owner decisions"; option (a) is recommended.) Safe default: set-index matching with a
   same-class ordinal fallback over every recorded version of the workout; any unmatched value on a performed
   exercise is asked (I6); cleared ranges are asked once per plan; observations collect evidence in ordinary use.
2. **Can GET return the routine-level note, and does editing it move `updated_at`?** (H-RT-9; 5.1 items 3, 4 and 6.)
   Safe default: the local copy is authoritative and re-sent with every write; the `session-note` question guards
   writes after an unexplained change. An edit made in the same window as a workout save cannot be detected, so the
   hand-over tells users to keep their own text in exercise notes (D-012, D-016 keep essential text out of the
   routine note).
3. **What does "Update Routine" copy:** structure only, or also set types, supersets, rest and values? (H-APP-3; 5.1
   item 9.) Safe default: the `[template, set types]` signature. Anything else it changes is classified as an editor
   edit and adopted, which fails toward the user's intent.
4. **Which timestamp does `since` compare, is it inclusive, and do edits to old workouts appear in the feed?** (H-RD-4;
   PLATFORM-FACTS 5.3.) Safe default: a 7-day overlap, a count check every run and a full pull every 14 days, so a
   correction from an edit the feed misses can arrive up to 14 days late.
5. **How far apart are a workout's `created_at` and the routine's `updated_at` after an automatic update, including
   offline saves?** (5.1 item 9.) Safe default: `SKEW_MS` = 5 minutes. A workout saved since the baseline, or first
   seen in this run, that falls outside the window can no longer explain values, so they become questions rather than
   silent adoptions (I6).
6. **Does a PUT read back with server-filled `reps` on ranged sets, and at what `weight_kg` precision for pound
   users?** (5.1 item 4.) Safe default: tolerate numeric `reps` on sets sent with a range and `reps: null`, and use
   `WEIGHT_TOL_KG` = 0.01. Any other read-back difference is reported as `mismatch`, and the read-back becomes the
   baseline.
