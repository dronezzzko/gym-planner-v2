# Progression, temporary states, plan versions, changelog and rollback

Design for the hard question "Progression state machine, temporary states, plan versions, changelog and rollback"
(key `progression-and-versions`): how `recalculate-plan` decides per-exercise and plan-level changes, how temporary
states are applied and reversed, and how plan versions, the changelog and rollback work (brief §9 "Recalculate",
"Preview" and "Apply"; §6 "Progression", "Recovery" and "Experience"; §7 "Saving"; §11 tests). Dated 2026-11-21.
Status: judge synthesis of two independent drafts (functional recompute; persisted state machine); not yet reviewed by
an agent that did not write it (BUILD-RULES, "What counts as verified").

Sources read: `docs/BUILD-RULES.md`; `docs/BRIEF.md` §1, §2, §6, §7, §8, §9, §10, §11; `docs/PLATFORM-FACTS.md`
section 2 and rows H-ACC-2, H-RT-3, H-RT-5, H-RT-7, H-RT-8, H-RT-9, H-LM-1, H-LM-2, H-LM-4, H-RD-4, H-RD-9, H-RD-10,
H-APP-1, H-APP-3, H-APP-6, H-APP-7, H-APP-9, H-APP-10 and sections 4.2 to 4.4; `docs/HEVY-API.md`; `docs/DECISIONS.md`
D-001 to D-017; the sibling designs `docs/design/reconciliation-and-sync.md` and
`docs/design/strength-and-starting-load.md` (for their interfaces); `test/fixtures/hevy/README.md`. Every example is
synthetic and uses only Hevy's public built-in template ids (D-010); nothing here comes from the owner's training data.

**Provenance.** The base is the persisted-state-machine draft: explicit per-track and plan states, one decision per
track per run judged against what the lifter saw, effort gating, per-exercise re-entry, pain holds, ranked stall
options, retire and reuse. Grafted from the functional-recompute draft: integer arithmetic in hundredths of the display
unit, the widened top of the range as a pure function of the load, the typo band with a confirmation question, the
handling of sets ticked without typing, render-only overlays proved by hash equality, the rule that a rules change alone
never changes a plan, and retire-last write order. Aligned with the sibling designs: exposures, exactly-once
processing, corrections, the journal and the commit come from reconciliation-and-sync; the e1RM relation, the RIR
reading and the gap discount come from strength-and-starting-load. Section 8.1 lists the errors found in both drafts
and how this design fixes them.

**Verification.** Every number in section 6 was computed by a scratch reference implementation (plain ES modules,
`node:crypto` only), run with `node` v26.13.1 and checked with `node:assert/strict`. The scratch folder was deleted
afterwards (BUILD-RULES rule 7). Parameters marked "evidence-dependent: sourced in the rules file" are placeholders
until the evidence registry supplies cited values.

## 1. Decision summary

1. **Persisted state, decided once per run.** The plan file stores each track's progression state (state, counters,
   best performance, ceilings) and the plan-level state (overlays, recent easy weeks, snoozes) next to the
   prescriptions they govern. A run calls one pure function per track, `decide(stateBefore, exposures, context, rules)`,
   the contract the reconciliation-and-sync design already uses. The core reads no clock except the `runAt` the shell
   passes. Recomputing the whole plan from all history on every run was rejected (section 8, A1).
2. **Judge each workout against what the lifter saw; decide once from all open exposures.** A change the lifter never
   saw cannot be failed. Results therefore do not depend on how often the skill runs: a month of workouts in one run
   gives the same prescription as one run per workout when the lifter followed each prescription (E9).
3. **Double progression by default, as §9 states it.** When every set reaches the top of the range and the effort is
   not harder than the target, add the smallest load step and restart at the bottom of the range (§8's "restart at
   8"). Within the range, keep the load and raise the target to one more than the weakest set. Below the range in two
   consecutive exposures, drop the load by 10 % and at least one step. A lighter load than prescribed is followed only
   when it happens twice in a row; a heavier one inside the typo band is adopted.
4. **Widening is a pure function of the load.** The top of the range at a load is the rep count at which the shared
   e1RM relation says the lifter still reaches the bottom of the range after the smallest step, capped per exercise at
   most at the validator's limit for its rep class (15 for compounds, `reps_only` included, and for isolation of a
   large muscle; 30 for small isolation; `DESIGN.md` 6a). It applies to double-progression tracks only, shows from the
   first session (10-21 for an 8 kg lateral raise) and narrows as loads grow. A step too large even at the cap becomes a
   proposal, never an automatic jump. Session time is estimated on the base range, so widening never changes it
   (`DESIGN.md` 8.3). Recalculation's own session estimates (the time gate of an extra set, `TIME_CAP`, and the local
   C5 when the validator cannot run) count the ramp sets the routine note describes instead of writing
   (`profile.warmupSets` false: 2 before the first upper-body and the first lower-body compound, at `time.warmupSetSec`
   each, less those a slot writes itself), from the shared helper `describedRampSets` (`DESIGN.md` 8.3, 8.5, D-062;
   Stage 6 finding P8-03), as the generator and the validator's C5 count them. They also count, once per session at
   `time.cooldownSec`, the cool-down the routine note prescribes under the health flag (`layout.mjs`
   `routineCooldown`, the predicate the note and every estimate share; D-081, Stage 6 finding P6L-01), read from the
   timed plan's own profile: the candidate's for the time gate, the local C5 of the re-fit's trial and the
   `KEEP_AS_IS` cap (`capToFit`), and the head's for the estimate the logged pace is measured against (2.13), since
   the head's note is the one the lifter trained on.
5. **Effort.** Logged RPE and failure sets are read the strength module's way. Without them, rep drop-off and a "too
   hard" check-in can hold a load increase but never cause one.
6. **Methods follow experience and goal** (§6 "Experience"). Beginners use linear loading on main lifts; after two
   resets the plan proposes switching to double progression. Intermediate and advanced strength goals use a top set
   plus back-off sets on main `weight_reps` lifts (barbell, Smith machine, machine or free weight), autoregulated by
   RPE when it is logged (median of three e1RMs, at most two steps down or one step up per run), with the back-off load
   derived from the top load by the e1RM relation. Everything else uses double progression.
7. **Judgement becomes one proposal.** A stall (three exposures without improvement over at least 14 days; four for a
   lean goal), repeated load drops, a step that is too coarse, repeated skips and pain each open one proposal with
   ranked options and one recommended change. Its id is derived from content, so a decline sticks. Sessions ticked
   without typing never make a stall; they raise a question instead.
8. **Plan level, in §1's priority order.** Pain leads to a reduction for the affected exercises. Poor recovery, a broad
   performance drop or many stalls lead to an easy week. Sessions over the time cap lead to shorter sessions, and missed
   sessions to fewer days, worded without scolding. A mass goal that is going well gets one more weekly set for up to
   two focus muscles, within the rule limits. Intermediate and advanced lifters are offered a planned easy week every
   6 weeks. Pain and re-entry proposals are always shown; of the other plan proposals, at most one per run.
9. **Temporary states are overlays.** An easy week or a pain reduction is rendered on top of an untouched base
   prescription. Sessions under it are evidence only, and reversing it restores the base byte for byte. An easy week
   expires after a week's sessions or 7 days, and the next run reverses it automatically (previewed like every
   change; R-09-072). A pain reduction is never reversed automatically: it ends when the check-in reports the region
   better or gone, and the load then builds back under a ceiling. That is a recorded deviation from §9's "the next run
   reverses" (`DESIGN.md` 16.4: safety first, and §10's pain rule needs the user's report); every run while a pain
   hold is active asks about that region. After a pain hold each pain-free step up closes half the remaining gap to the
   pre-hold load, at least one grid step, never above it (D-096, the owner's answer to D-065).
10. **Re-entry after a gap** applies the strength module's gap discount per exercise, keeps the old load as a ceiling
    and moves up by the smallest step (`progression.buildBackSteps`, default 1) until it is reached. Evidence from
    sessions already done after the gap wins over the discount; before the lifter trains again it is a proposal, shown
    even when nothing else is new. Each discounted track records when its gap was measured (`reentryAt`), so the same
    days are never discounted twice and an accepted re-entry is not offered again.
11. **Versions.** Every committed run is a version: `plan.json` is the head, and `history/vNNNN.json` holds the
    immutable earlier heads (the sync design's commit). Each version carries a semantic changelog, and a
    no-silent-change check rejects any candidate whose prescription changes are not all explained by it.
12. **Rollback** is a new forward version built from an older snapshot and pushed like any other change. Current safety
    knowledge always wins: the profile, injuries, pain holds, re-entry ceilings and the dates gaps are measured from
    come from the head, and the validator checks the result against the current profile. Scopes: everything,
    structure only, or loads (all exercises or one).
13. **Retire, reuse, un-retire.** A routine left redundant by a restructure is renamed `RETIRED - <title>` (the API has
    no delete) and the user is told to delete it in the app. A later new session reuses a retired routine before any
    POST, and a rollback un-retires it. Retire writes go last, so an interrupted apply never leaves a session without
    its routine.
14. **Idempotent.** Exactly-once processing belongs to the sync design. This design adds that `decide` is pure and
    replayable, proposal ids are derived from content, and a re-run with nothing new changes nothing: no version and
    no write.

## 2. Algorithm

### 2.1 Terms and units

| Term | Meaning |
| --- | --- |
| Session | One Hevy routine (key `A`, `B`, …). |
| Slot | One exercise entry in a session: the sync design's `trackKey` (`A0`), its unit of reconciliation and of exposure keys. |
| Track | The progression unit: one template, one method, one base rep range; id `tr-<templateId>-<n>`. Slots that prescribe the same template the same way share a track (squat in sessions A and C of a full-body plan); a heavy and a light day are two tracks. Open question 1. |
| Exposure | The working sets one workout gave one slot (sync design 2.3.3). It stays open until a decision consumes it. |
| In-force version | The plan version active when the workout started: the latest one applied at or before `start_time` (sync design 2.3.3). |
| Block | A stretch of a track at one prescribed load and range. A new block starts at a load change, a range or method change, the end of an easy week, re-entry and rollback. |
| Overlay | A temporary modifier rendered on top of the base prescription. |
| Proposal | A judgement change waiting for the user's choice: ranked options, one of them recommended. |
| C | Integer hundredths of the track's display unit (62.5 kg = 6250; 135 lb = 13500). Every load in this design is in C; conversion to `weight_kg` happens only in the payload builder (H-LM-2). |
| bp | Basis points (10000 = 100 %). |

### 2.2 Grids, the e1RM relation and the top of the range

- **Grid.** `{kind: "linear", base, step, max}` or `{kind: "list", loads}`, in C, built by the strength module from the
  database's smallest practical step and the user's equipment answers (its section 3.1 gives the defaults). It carries
  the unit and the per-dumbbell convention (PLATFORM-FACTS 4.4). `floor(x)` is the largest grid load at or below `x`
  (none below the lowest). `up(L, k)` is `k` loads above `floor(L)` (none past `max`). `below(L)` and `above(L)` are
  the nearest grid loads strictly below and above `L`. `nearestNotAbove(x, cap)` is `floor(x)` or `above(x)` (when at
  most `cap`), whichever is nearer `x`, ties to the lighter. `tol` is half the smallest gap between grid loads. Every
  prescribed load is a grid load; logged loads off the grid are evaluated as logged.
- **Effective load** `E(L)`: `L` for `weight_reps`; bodyweight plus `L` for `bodyweight_weighted`; bodyweight minus `L`
  for `bodyweight_assisted` (D-015). `harder(L)` is the next harder grid load: `up(L, 1)`, or `below(L)` for assisted
  work (less assistance); `easier(L)` is the next easier one. "Harder" and "easier" always compare effective loads.
- **Scaling a load** by a factor `f` below 1 (load drops, overlays, re-entry) scales the effective load and converts
  back: `L × f` for `weight_reps`; `E × f − bodyweight` (at least 0) for added load; `bodyweight − E × f` for
  assistance. Mode `easier` rounds to the grid in the easier direction (loads and added loads down, assistance up: the
  strength module's rule J4). Mode `nearest` takes the grid value nearest the scaled value that is not harder than `L`,
  ties to the easier. A bodyweight type with an unknown bodyweight moves one grid step easier instead. The grids, unit
  conversion and rounding come from the strength module's grid module (its 2.0).
- **e1RM relation**, shared with the strength module: `e1RM = L × (30 + reps + RIR) / 30` (Epley on effective reps;
  evidence-dependent: sourced in the rules file). Every load derived through this relation is one integer expression,
  floored once: rounding an intermediate e1RM can drop a whole grid step (test list, "no intermediate rounding").
- **Top of the range** for a double-progression track with base range `[lo, hi]`, target effort `[rirMin, rirMax]` and
  `cap = min(the entry's repsCap, the C18 limit of its rep class)` (`DESIGN.md` 6a and 9: `loadReps.maxReps`, 15, for
  compounds, `reps_only` included, and for isolation of a large muscle; `loadReps.smallIsolationMaxReps`, 30, for small
  isolation). It applies to `double` tracks only: linear tracks keep `[R, R]` and top sets keep their own range (2.9).

```text
top(L):
  if L is empty (CALIBRATING):
      return {top: hi, coarse: none}
  if the type is reps_only, or harder(L) does not exist:
      return {top: cap, coarse: NO_HEAVIER_LOAD}             (assisted at zero assistance: NO_ASSISTANCE_LEFT)
  if E(L) is unknown (bodyweight type, bodyweight not known):
      return {top: hi, coarse: none}
  need = ceil( (E(harder(L)) × (30 + lo + r) − E(L) × (30 + r)) / E(L) )      r = rirMin (progression.widenRir)
  if need > cap: return {top: cap, coarse: JUMP_TOO_LARGE}
  return {top: max(hi, need), coarse: none}
```

`need` is the rep count at `L`, at the target's minimum RIR, that the relation says a lifter needs to still reach `lo`
after the smallest step. The prescription's range is `[lo, top(rx.load)]`; it is stored with the track and written to
`rep_range`. It widens on light dumbbell work and narrows again as loads grow (E4: 10-21 at 8 kg, 10-19 at 10 kg, 10-15
at 20 kg). On a 60 kg bench press in 8-12 with 2.5 kg steps, `need` is 10, so the range stays 8-12 (E1). §6's "large
relative jump" is therefore defined by the rep range, not by a separate percentage. Because the cap never exceeds the
validator's limit for the rep class, a widened range always passes C18, and C23's `rx.repRange = [lo, top(rx.load)]`
can never contradict it; a light dumbbell press whose `need` passes 15 becomes `COARSE_STEP` at 15 instead (E4). The
session-time model reads the base range `[lo, hi]`, never the widened top (`DESIGN.md` 8.3), so widening never pushes a
session over the time cap. The one exception is a `reps_only` entry's `double` track: its top is the cap from week one
and never narrows (the type row above), its DO line shows `[lo, cap]` and its PROGRESS line tells the lifter to stay at
the cap, so every estimate times it on `[lo, cap]` (`layout.mjs` `timedRepRange`: the generator's fill and layout, the
validator's C5, recalculation's time gate, local C5 and re-fit, and the plan file's minutes; Stage 6 finding
p8-name-clash/final/P8-F01: crunches timed at 12-15 while the notes said 12-30 put a 60-minute session past its cap at the
top of the range).

### 2.3 Methods, states and transitions

Method, chosen when a track is created and re-evaluated only when the check-in changes the experience or the goals
(2.22):

| Lifter and exercise | Method |
| --- | --- |
| Beginner (the more conservative of stated and history-based experience, §7), a loaded main lift: database role `main`, or, whatever its database role, a compound anchor lift (the slot fills its session's knee, hip, push or pull anchor and the entry's pattern is compound; D-091); loaded means a load step in the user's kit (D-102 (b)) | `linear`: fixed reps `R`, range `[R, R]` |
| Intermediate or advanced, goals include strength (or the performance focus's heavy exposure), role `main`, read-side type `weight_reps` (barbell, Smith machine, machine or free weight; §6 ties top sets to strength goals, not to barbells) | `top_backoff` |
| Every other loaded exercise, and `reps_only` | `double` |
| `duration` | `duration` (a seconds step, 2.10) |
| `short_distance_weight`, `weight_duration` (loaded carries) | `carry`: distance or time first, then load (2.23) |
| `distance_duration`, `floors_duration`, `steps_duration`, unknown types | not planned (D-015) |

**A beginner's anchor lifts are main lifts** (D-091; BRIEF §6 Experience "beginners get ... linear progression";
R-06-057). The selection gives a beginner the simpler, more stable exercise (a leg press, a machine chest press, a
machine row) over the database-main barbell lift, so a rule that read the database role alone left a commercial-gym
beginner with no linear track at all. A loaded (`weight_reps`, `bodyweight_weighted`) entry of a compound pattern that
fills one of its session's knee, hip, push or pull anchors is therefore a main lift for a beginner, whatever its
database role (`methodFor`'s `anchor`, `structure.mjs` `compoundAnchor`); accessories (rotation, focus, count and
pinned slots that hold no anchor) keep double progression, and an unloaded anchor (a bodyweight back extension) stays
`double`. Loaded means a load step in the user's kit (D-102 (b)): `methodFor` is given the grid the track gets (the
build's `structure.mjs` `kitGrid`, as `assembleDraft` grids it; a swap-in's `gridForEntry`), and a grid of one load (a
`bodyweight_weighted` entry whose added-load kit is body weight alone, [0], D-067; one implement) has no step, so the
lift keeps double progression on its own range, for example the home-gym negative pull-up at 5-8, never a fixed linear
rep target with no load to step. The performance focus's volume exposure stays `double` (rule above), and DESIGN.md
8.12's medical prescription takes precedence: the track is linear at the medical rep floor, as a beginner's
database-main lift is (D-052). The generator's build (its 2.7), a recalculation swap-in (2.22 steps 3 and 6, a swap or
SKIP option's target, an app swap's targets) and a re-fit read the same rule: a swap-in fills an anchor when a slot it
takes is one (`origin.slotType` `anchor`): the slots of the replaced track for an option that swaps the track
(`PAIN`'s, `SKIP`'s `SWAP`, a stall's `SWAP_VARIATION`), for a safety swap the slot and the other slots of its track
that leave the pool with it (they share the new track), the slot for a swap request, and the replaced slot for an
exercise the user swapped in in the app (whose own slot the rebase marks `adopted`); a track the swap shares with an
earlier slot of the same run keeps that track's method, and the swap option's `method` says so. The re-fit (2.22 step
4) changes no method except under a medical reason, which keeps a linear track linear at the medical floor, so a plan
built before D-091 keeps its double-progression anchors until a restructure lays the plan out again. A light dumbbell
or machine anchor on a linear track takes its grid step after each successful session however large that step is
relative to the load (A16: linear loading has no step-size limit; a goblet squat at 10 kg moves to 12.5 kg), with
`LINEAR_RESET` after two failed sessions and, after two resets, the `LINEAR_EXHAUSTED` stall's `SWITCH_TO_DOUBLE` as
its protection (2.8); the coarse-step path (`COARSE_STEP`, a local plan's big step) is a double track's.

Track states (the method is orthogonal to the state):

| State | Meaning | Invariant |
| --- | --- | --- |
| `CALIBRATING` | No load: the note says "find your working weight" (§7, no relevant history at all). A low-confidence estimate is a load, not calibration. | `rx.load` is empty |
| `PROGRESSING` | Normal. | no open track proposal |
| `STALLED` | A track proposal is open (`STALL`, `COARSE_STEP`, `PROGRESS_BEYOND`, `AT_MINIMUM_LOAD`). Automatic rules keep running. | exactly one open proposal |
| `SKIP_REVIEW` | A `SKIP` question is open. | the question is open |
| `PAIN_HOLD` | A pain reduction covers the track; its exposures are evidence only. | a `PAIN_REDUCTION` overlay covers it; `rx.load` never rises |
| `RETIRED` | Removed by a swap, drop, restructure or rollback; kept for history and rollback. | no active slot references it |

Invariants checked after every transition: `rx.repRange = [lo, top(rx.load)]` on double tracks (`[lo, hi]` while the
load is empty); `top ≤ cap` (2.2); `lo ≤ target ≤ top`; a non-empty `rx.load` is a grid load; every active slot
references a track that is not retired.

| Id | From | Event | Guard | Action | To |
| --- | --- | --- | --- | --- | --- |
| T1 | (new) | created | load known (any confidence) | prescription from build-plan or the strength module | `PROGRESSING` |
| T2 | (new) | created | no load | `rx.load` empty | `CALIBRATING` |
| T3 | `CALIBRATING` | decision | a usable exposure, else a complete evidence-only one (2.11 "Calibration") | load := its anchor (`CALIBRATED`), then 2.7 (an evidence-only one: its anchor at the base effort, no 2.7) | `PROGRESSING` |
| T4 | `CALIBRATING` | decision | no usable load | `calibrationRuns` + 1; at 2, question `FIND_WORKING_WEIGHT` | `CALIBRATING` |
| T5 | `PROGRESSING` | decision | automatic outcome | apply it (2.7 to 2.10) | `PROGRESSING` |
| T6 | `PROGRESSING` | decision | stall, repeated reductions, coarse step, beyond bodyweight, minimum load | open the proposal (2.12) | `STALLED` |
| T7 | `PROGRESSING` | decision | `placeholderStreak` reaches 2 | question `TICKED_DEFAULTS` | `PROGRESSING` |
| T8 | `STALLED` | accept | the option passes the validator | apply the option; new block | `PROGRESSING`, or `RETIRED` (swap, drop) |
| T9 | `STALLED` | decline | none | snooze (2.12); `noProgress` := 0 | `PROGRESSING` |
| T10 | `STALLED` | decision | an improved exposure | withdraw the proposal | `PROGRESSING` |
| T11 | `PROGRESSING`, `STALLED` | skip | `skipStreak` reaches 2, not snoozed | open `SKIP` | `SKIP_REVIEW` |
| T12 | `SKIP_REVIEW` | decision | any exposure | `skipStreak` := 0; withdraw | previous state |
| T13 | `SKIP_REVIEW` | answer | the option passes the validator | swap: retire and create a track (T1 or T2); move: the slot moves; drop: retire | `RETIRED` or previous state |
| T14 | any active | check-in pain | the database rates this exercise's stress on the region moderate or high, or the user names the exercise | add a `PAIN_REDUCTION` overlay; open `PAIN` (a track whose entry fails the pool under the updated profile takes 2.22's safety swap instead) | `PAIN_HOLD` |
| T15 | `PAIN_HOLD` | check-in "better" or "gone" | none | remove the overlay; build back under a ceiling (2.14) | `PROGRESSING` |
| T16 | `PAIN_HOLD` | answer | the option passes the validator | swap or drop: retire; keep reduced: base load := the reduced load, overlay removed | `RETIRED` or `PROGRESSING` |
| T17 | any | adopted edit (sync design) | none | the user's values; new block; a `CALIBRATING` track with a load moves on; a heavier load the user set with the reps left to the plan restarts the target at the range's floor (the rebase's `targetRestart`, sync design 2.3.9; Stage 6 finding p9-app-edits FR-02), and the run's evidence-only decision keeps it | same, or `PROGRESSING` |
| T18 | any active | restructure, swap or drop accepted | none | none | `RETIRED` |
| T19 | `RETIRED` | rollback restores it | none | the target snapshot's prescription; new block (2.19) | `PROGRESSING`, or `PAIN_HOLD` carried from the head |
| T20 | `PROGRESSING` (linear) | decision | `resets` reaches 2 | open `STALL` (`LINEAR_EXHAUSTED`) | `STALLED` |

Plan states (derived, stored for the preview): `ACTIVE`; `EASY_WEEK` while a plan-scope easy-week overlay is active;
`REENTRY` while any track has a ceiling from a gap. A gap long enough for re-entry ends an active easy week (its
discount supersedes the easy week); a rollback leaves `REENTRY` only if a ceiling is carried from the head (2.19).

### 2.4 Evaluating an exposure

The sync design supplies the exposures (its 2.3.3): per workout and slot, the working sets (not warm-up, reps above 0),
`extras` from a second entry of the same template, `droppedSets`, `possiblePlaceholder`, `matchedBy`, the in-force
version and the `skipped` slots. For each track this design then evaluates:

1. **Working sets.** The exposure's sets and extras of type `normal` or `failure`; drop sets are excluded. A null
   weight means 0 added load on `bodyweight_weighted`, is ignored on `reps_only`, and makes the set unusable on other
   loaded types.
2. **Typo band.** `ref` is the in-force load, or else the track's last anchor; the band is skipped while the track has
   no exposure and its load is low-confidence. A set harder than both two grid steps above `ref` and 130 % of `ref`,
   or easier than 50 % of `ref`, is excluded and listed in a `PROBABLE_TYPO` question (for a weight load: above
   `max(up(ref, 2), ref × 1.30)` or below `ref × 0.50`). Bodyweight types compare effective loads when the bodyweight
   is known, and the stored values otherwise. "It was real" re-admits the set in this run. Fixing the workout in Hevy
   arrives as an amended workout (2.20).
3. **Anchor.** `A` is the most frequent load among the remaining sets (ties go to the harder load). The anchor group
   holds the sets within `tol` of `A`, in index order. A unilateral exercise logged as `2n` sets for `n` prescribed is
   paired, keeping the lower reps of each pair. The evaluated sets `S` are the first `n` of the group. With fewer than
   `ceil(n × progression.minUsableShare)` (share 0.5), the exposure is `INCOMPLETE` (evidence only). It is `partial`
   with fewer than `n`.
4. **Placeholder.** The sync design's `possiblePlaceholder` (every working set at its target weight and the range
   start, RPE null; PLATFORM-FACTS 4.4, H-APP-7). It applies to double-progression tracks only: on a linear track,
   exactly `R` reps is the expected result.
5. **Usable** for the decision: not `INCOMPLETE`; performed under an in-force version whose prescription for this track
   (method, load, range, sets) equals the head's (a workout logged late under an older, different prescription is
   evidence only; a `state` version in between changes nothing); not covered by an overlay in force at its
   `start_time` (evidence only: it counts toward the overlay's progress, adherence and gaps); and the track is not
   pinned by an adopted edit in this run (the sync design's `user-edit` decision consumes those exposures).

### 2.5 Effort

1. **Known RIR** per evaluated set, read as the strength module reads it (H-RD-10, PLATFORM-FACTS 4.4): a `failure` set
   is 0 RIR even when an RPE is logged; otherwise `floor(10 − RPE)` when RPE is logged, with RPE 6 counting as 4
   ("4+").
2. If any set has a known RIR: `harder` = the lowest known RIR is below `rirMin`. The check-in does not override
   logged effort.
3. Otherwise `harder` holds when the check-in for this run says sessions felt "too hard", or when the reps fell from the
   first to the last evaluated set by at least 2 and at least 25 % of the first (read as at most 1 RIR) while
   `rirMin ≥ 2`.
4. Effort can only hold a load increase; it never causes one. No study found maps drop-off to RIR (open question 2).

### 2.6 Classification

```text
classify(exposure):                      # anchor A, evaluated sets S, partial
  t = top(A)
  if more than half of S have reps < lo:           BELOW
  elif not partial and every rep in S >= t.top:   TOP, or TOP_HARD when harder (2.5)
  else:                                            IN_RANGE
```

### 2.7 Double progression: the period decision

`E` is the track's usable exposures in (`start_time`, workout id) order, each classified against the head prescription
`rx` (load `L`, range `[lo, ·]`, target `T`, `n` sets). "Easier" and "harder" compare effective loads (2.2).

```text
decideDouble(track, E):
  if E is empty: HOLD (NO_USABLE_EXPOSURE)
  # 1. Down: two consecutive exposures below the range
  tb = trailing BELOW count in E;  if every exposure in E is BELOW: tb += counters.belowStreak
  if tb >= 2:
      A = anchor of the last exposure
      to = the easier of scale(A, 0.90, easier) and easier(A)   # at least 10 % and at least one step (2.2)
      if to does not exist: open AT_MINIMUM_LOAD; HOLD
      else: LOAD_DOWN A -> to, target afterFailedStep(A, to)   (BELOW_RANGE_TWICE)
            # lo, except after a failed step up from the block's best (below); records the failed step (2.11)
  NB = the non-BELOW exposures of E;  if NB is empty: HOLD (BELOW_ONCE), belowStreak = tb
  # 2. Lighter than prescribed: followed only when it happens twice in a row
  if L is set and every exposure in NB is easier than L by more than tol:
      tl = trailing easier count in E;  if every exposure in E is easier: tl += counters.lighterStreak
      if tl < 2: HOLD (LIGHTER_ONCE), lighterStreak = tl
  # 3. Reference: the hardest load handled without falling below the range
  refA = the hardest anchor in NB;  G = the NB exposures within tol of refA;  g = the last of G
  if an exposure after g is BELOW at a load at least as hard as refA (within tol): HOLD (CONTRADICTED)
  atL = refA is within tol of L
  T' = atL ? T : lo;  up = none
  for x in G, in order:
      TOP      -> up = x
      TOP_HARD -> up = none                          # the latest evidence of too much effort holds
      IN_RANGE, not partial, not a placeholder, weakest rep >= T' -> T' = min(top(refA).top, weakest + 1)
  if up:
      if top(refA) is coarse: open COARSE_STEP (JUMP_TOO_LARGE) or PROGRESS_BEYOND (no harder load);
                              if not atL also REBASED L -> refA, target top(refA).top
                              elif T < top(refA).top: REPS_UP T -> top(refA).top (ALL_SETS_AT_TOP), the load held
      else: LOAD_UP refA -> harder(refA), target lo  (ALL_SETS_AT_TOP; plus USER_WENT_HEAVIER when not atL)
            while below a ceiling (2.14, 2.15): a pain build-back's ceiling (2.14, D-096): the grid load at or
            below refA + (ceiling - refA) / 2 (half the remaining gap, rounded in the easier direction), at least
            harder(refA), never above the ceiling; any other ceiling (a re-entry's, 2.15):
            up(refA, progression.buildBackSteps) capped at the ceiling, never less than one step (default 1 step,
            so a re-entry builds back by the smallest step, R-06-055)
  elif not atL: REBASED L -> refA, target T'         (USER_WENT_HEAVIER, USER_WENT_LIGHTER_TWICE, or CALIBRATED when L was empty)
  elif T' != T: REPS_UP T -> T'                      (TARGET_MET)
  else: HOLD (CONSOLIDATE when the last outcome in G was TOP_HARD, otherwise REPEAT)
then: rx.repRange = [lo, top(new load).top]
```

**Target at a ceiling or a coarse step** (Stage 6 findings P4F-04 and P4F-03). Every set at the top of the range at a
load with no heavier step (`NO_HEAVIER_LOAD`, `NO_ASSISTANCE_LEFT`, a `reps_only` cap) or with one too coarse to take
automatically (`JUMP_TOO_LARGE`) holds the load and opens the proposal, and the target becomes that top, as a re-based
load at the top gets it: the target is what the lifter does there, never the floor a step up to that load set. A local
plan showed "Target reps 8" for a dumbbell row done at 15 on every set at the heaviest dumbbell, and a kept app swap at
that dumbbell restarted at 8 although its own logged sets were at 15. A top reached with too much effort (`TOP_HARD`)
moves nothing, as before.

Properties (each a test): with one exposure per run this is classic double progression; when every workout followed the
prescription in force under one run per workout, a single run over the same log gives the same final prescription (E9,
P1 to P3); the target never falls within a block; a workout at the old load cannot cancel an increase unless it falls
below the range at that load (E9, P4 and P5). A `LOAD_UP` into a bodyweight-assisted load of zero also opens
`PROGRESS_BEYOND` with the unassisted template recommended (E15).

**Target after a failed step** (`afterFailedStep`; Stage 6 findings P1-03 and P9-02). When the load `A` the lifter
fell below the range at is harder than the block's best (`blockBest.load` easier than `A` by more than `tol`) and the
drop lands on that best load (`to` within `tol` of `blockBest.load`), the step up from the best did not hold: a step
up keeps the block's best (2.11), so it is the load the lifter held and how many reps they did there (a jump that
re-bases its range starts a new block and so has none, 2.12). The target is then
the best's reps per set, `floor(blockBest.sum / n)`, kept within `[lo, top(to).top]`, not `lo`, which on a light
dumbbell can sit ten or more reps short of failure, where §6 wants hypertrophy sets 0 to 3 reps from it. Every other
drop (a dip at a load the block held, or a drop to a load the block has no record at) restarts at `lo`. The same
`LOAD_DOWN` records the failed step (2.11 `RANGE_NOT_HELD`), which keeps `COARSE_STEP`'s `TAKE_THE_JUMP` blocked until
the lifter has improved (2.12).

### 2.8 Linear progression (true beginners, main lifts)

Range `[R, R]`, `n` sets, `steps` (`progression.linear.stepsLowerBody` and `stepsOther`, both 1 grid step by default:
the smallest step, as §5's gradual progression and R-05-065 ask; a rules author who raises the lower-body value needs
evidence and a recorded deviation). Per exposure: success = not partial, every evaluated set at least `R`, and not
harder (2.5); fail = some evaluated set below `R`; otherwise neutral.

```text
decideLinear(track, E):
  tf = trailing fails in E;  if every exposure in E failed: tf += counters.failStreak
  if tf >= 2: LINEAR_RESET A_last -> the easier of scale(A_last, 0.90, easier) and easier(A_last); resets += 1
              if resets reaches 2: open STALL (LINEAR_EXHAUSTED), recommended SWITCH_TO_DOUBLE
  the lighter-once rule of 2.7 step 2
  if no exposure succeeded: HOLD (failStreak carried)
  refA = the hardest successful anchor
  if a fail at or above refA (within tol) follows the last success at refA: HOLD (CONTRADICTED)
  else: LOAD_UP_LINEAR refA -> up(refA, steps)
```

`SWITCH_TO_DOUBLE`, when accepted, sets the method to double progression with the database's default range for the
exercise and goal (E7 uses 5-8), keeps the load, sets the target to `lo` and starts a new block.

### 2.9 Top set plus back-off (intermediate and advanced strength goals)

One top set (for example 3-5 reps, target `T`, effort `[rirMin, rirMax]`) and back-off sets with their own fixed range
`[bLo, bHi]` and effort `[bRirMin, bRirMax]` (`rx.topBackoff.backoff` and `backoffRir`, with the same conservative,
injury and health additions as the top set, the generator's 2.7). The back-off load follows the top load `L` by the
shared relation, from the top set's target (`T` reps at the middle of its effort) to the middle of the back-off range
at the middle of its effort: `floor(L × (60 + 2T + rirMin + rirMax) / (60 + bLo + bHi + bRirMin + bRirMax))`, one
integer expression floored once (2.2), then put on the grid in the easier direction and never above `L`. With the
defaults (5-6 at RIR 2-3) every back-off set is meant for 3 RIR at 5 reps and 2 at 6, whatever `T` is: about 91 % of
a 3-rep top load, 93 % of a 4-rep one and 96 % of a 5-rep one, where a fixed 90 % would leave 4.4 RIR at 5 reps after
a 4-rep top set and 5.6 after a 5-rep one, beyond `effort.rirCap` (computed with `node`). The back-off load is computed
again whenever `L` or `T` changes (every top-set decision, the re-fit, an overlay's render). Back-off sets never drive
progression. The top set is the heaviest working set (ties: the first by index).

- **The latest exposure's top set has a known RIR (2.5).** For each usable exposure whose top set has a known RIR, in
  order, append `floor(A × (30 + reps + RIR) / 30)` to `e1rmRecent` and keep the last 3. `eRef` is their median (the
  lower middle value when there are two). `raw = floor(eRef × 60 / (60 + 2T + rirMin + rirMax))`, the load for `T`
  reps at the middle of the target effort. The next top load is the grid floor of `raw`, clamped to between two grid
  loads below and one grid load above the latest top load (`TOP_SET_AUTOREG`). The median absorbs one unusual day; the clamp is a
  safety limit on autoregulation.
- **Otherwise** 2.7 runs on the top set alone (`n = 1`), with the top-set range `[lo, hi]` as both its base and its
  shown range: `top(L)` does not apply to top sets, so `t.top = hi` (a light top set at 25 kg in 3-5 stays 3-5 and
  still loads up after 5 reps, never 3-7 against C18's strength range `loadReps.strengthReps`). Two consecutive top
  sets without RPE add an observation suggesting RPE tracking (H-APP-6).

### 2.10 Bodyweight, assisted, reps-only and duration (D-015)

| Read-side type | Load | Rules |
| --- | --- | --- |
| `weight_reps` | external load | 2.7 to 2.9 |
| `bodyweight_weighted` | added load; null means 0 | harder = one step more; `top` uses bodyweight plus added load (bodyweight unknown: `top = hi`) |
| `bodyweight_assisted` | assistance | harder = one step less assistance; a load drop scales the effective load, so assistance rises and rounds up (2.2); reaching zero assistance opens `PROGRESS_BEYOND` (the unassisted template) |
| `reps_only` | none | range `[lo, cap]` (2.2: 15 for a compound such as a push-up, 30 only for small isolation, R-06-019); the top opens `PROGRESS_BEYOND` (harder variation, weighted variant or one more set); two exposures below the range open `AT_MINIMUM_LOAD` (easier variation) |
| `duration` | `duration_seconds` per set (fixed) | all sets at or above the prescribed time: +5 s, up to the database cap; at the cap, `PROGRESS_BEYOND`; never reduced automatically; stall rules use total seconds |
| `short_distance_weight`, `weight_duration` | load per hand or implement, plus distance or duration | `carry` (2.23) |

### 2.11 Counters, stalls, placeholders, skips and calibration

- `belowStreak`, `lighterStreak` and `failStreak` are as computed by the decision; any load change resets them.
- **Improvement walk**, over usable exposures that are neither partial nor placeholders, in order: an exposure improves
  when it is not `BELOW` and either its anchor is harder than `blockBest.load` by more than `tol`, or it is within `tol`
  and its total reps exceed `blockBest.sum`, or there is no `blockBest`. Improved: `blockBest := (A, total)`,
  `noProgress := 0`, `noProgressSince := none`. Not improved: `noProgress + 1`, and `noProgressSince` := this workout
  if none. `LOAD_UP`, `LOAD_UP_LINEAR`, an upward `REBASED`, and a longer hold or carry (`DURATION_UP`, `DISTANCE_UP`:
  every set reached the prescribed time or distance) keep `blockBest` (a harder load or a longer hold counts as
  progress) and set `noProgress := 0`, `noProgressSince := none`; such a step on a `STALLED` track withdraws its stall
  (T10). A lifter who holds exactly the prescribed time, which is all the note asks, never beats the block best's total
  seconds, so without the duration step a hold would stall in the very run that raises its time (Stage 6 finding
  P5F-01). `LOAD_DOWN`, `LINEAR_RESET`, a downward `REBASED`, a range or method change, a change of the working-set
  count, re-entry, the end of an easy week, an accepted stall's easy week (2.14) and rollback clear `blockBest` and
  `noProgress`. The block best is a total over the prescribed sets, so every change of a continuing track's working-set
  count starts a new block: an accepted `SET_COUNT` or `ADD_SETS` (`REMOVE_SETS` changes no count: it is the temporary
  set cut, whose end starts the new block, 2.14), a restructure that gives a continuing
  track (or the side a layout splits off it) another count (`continuedTrack`), and a count the sync adopted from an app
  edit that no "Put plan's back" took back (checked before the run's decisions against the head's track, or for a slot
  moved to a track of its own against the head track its adopted record names as `splitFrom`). Otherwise a 4-set best
  calls every 2-set session after a cut "no progress" however the reps rise, and a set added counts as progress with no
  gain (Stage 6 finding P5L-01: a rear-delt fly cut from 4 sets to 2 by `RETURN_TO_LEVEL` was called stalled and
  swapped away while its reps rose every session).
- **Stall**: in `PROGRESSING`, `noProgress ≥ 3` (4 when the goals include lean, where slower progress is expected in an
  energy deficit), at least 14 days from `noProgressSince` to the streak's last exposure, and no snooze: `STALL`
  (`NO_PROGRESS`). The streak's last exposure is the last one the run's improvement walk counted (usable, neither
  partial nor a placeholder); a run that counted none (only evidence-only exposures, such as an easy week's or an
  adopted edit's, or partial ones) added nothing to the streak and opens no `NO_PROGRESS` stall, and `lastExposureAt`,
  which evidence-only exposures move, never measures the span (Stage 6 finding P2F-01: four easy-week sessions alone
  reached the 14 days and opened a squat stall). The span counts whole UTC calendar days between the two workouts'
  dates (STR 2.0 day numbers), never elapsed time, so same-weekday sessions two weeks apart span 14 days at any clock
  time (Stage 6 P1F-01). Also `STALL` (`REPEATED_REDUCTIONS`) when two `LOAD_DOWN` or `LINEAR_RESET` happened within
  the track's last 6 exposures.
- **Failed step** (`RANGE_NOT_HELD`; Stage 6 findings P1-03 and P9-02): a `LOAD_DOWN` for `BELOW_RANGE_TWICE` from a
  load `A` the block never held (`blockBest` lighter than `A` by more than `tol`, or none) records the mark
  `{kind: "RANGE_NOT_HELD", load: A, lo, reps, at, workoutId, best}` in `counters.loadDowns`, whose element shape 4.1
  leaves open, beside the reduction events (it never counts toward `REPEATED_REDUCTIONS`): `lo` the range floor then,
  `reps` the reps the lifter reached at `A` (the weakest set of the last exposure below the range at that load, brought
  to the target's `rirMin` with the set's known RIR, at least 0; the last exposure only, so the mark does not depend on
  how the workouts were split into runs), `at` and `workoutId` that exposure's, and `best` the block's best `{load,
  sum}` before the step, which the drop is about to clear. A drop from a load the block held is a dip, not a failed
  step, and records nothing. One mark per track, the latest; an exposure that holds the range (not `BELOW`, not
  partial) at the marked load or a harder one removes it. `COARSE_STEP` reads it (2.12).
- **Placeholders**: `placeholderStreak` + 1 per placeholder exposure, 0 on a typed one. Placeholders never count toward
  `noProgress` and never raise the target. At 2: the `TICKED_DEFAULTS` question, once per streak. "Real reps" makes the
  streak's exposures count normally (the preview is recomputed); "ticked" leaves them out and the skill gives the
  logging tip.
- **Skips**: for a workout matched to a plan routine, every `skipped` slot (sync design) whose track was not performed
  elsewhere in that workout and is not in `PAIN_HOLD` adds 1 to the track's `skipStreak`; any exposure of the track,
  even an evidence-only one, resets it. At 2, `SKIP` opens. Workouts without a plan `routine_id` produce no skips.
- **Calibration**: T3 and T4. An empty load (a find-your-working-weight track) takes the anchor of its latest usable
  exposure with a load. Without one, the latest exposure that is evidence only but complete and loaded sets it (Stage 6
  finding p3-advanced/final/N10: a find-a-weight track logged once in the run that reported pain, then logged only under
  the pain reduction and an easy week, never got a weight and its note kept saying "find a weight"): an empty load has
  no prescription for a hold or an overlay to protect, and the weight the lifter chose is the evidence there is. That
  includes a track in `PAIN_HOLD` (T14 makes its exposures evidence only, and the reduction starts in the same run as
  the workouts logged before the report): the hold changes no load, but an empty one has none to keep. One logged under
  an overlay or an older prescription (`ctx.evidenceOnly`) is brought to the base effort by the shared relation, from
  its median evaluated set at that set's logged RIR to the same reps at `rirMin` (`floor(A × (30 + reps + rir) / (30 +
  reps + rirMin))` on the grid; an external load only, and an unknown RIR counts as `rirMin`, so without an RPE the load
  is the one logged). The overlay or the hold then renders on top of that base (2.14). It is a `REBASED` (`CALIBRATED`)
  at target `lo`, never a load up from evidence-only sets, and an incomplete exposure is no evidence.

### 2.12 Track proposals: options, ranking, re-anchoring, ids and budgets

| Proposal | Options (each checked by the validator when it is offered, on its own, on the candidate as 2.16 step 10 builds it, re-fitted when step 10 re-fits, and an accepted one again with the run's other accepted options applied before it on that candidate, 2.16 step 9; a blocked option stays listed with the reason and is never applied) |
| --- | --- |
| `STALL` (`NO_PROGRESS`, `REPEATED_REDUCTIONS`, `LINEAR_EXHAUSTED`) | `CHANGE_REP_RANGE`, `SWAP_VARIATION`, `SET_COUNT` +1 or −1, `EASY_WEEK` (track or plan scope), `SWITCH_TO_DOUBLE` (linear only) |
| `COARSE_STEP` | In this order: `SWAP_VARIATION` (a finer load step: strictly finer by the step both sides move, below); `SET_COUNT` +1; after a failed step to the jump's load (`jumpFailed`, below), `CHANGE_REP_RANGE` at the jump's load: the database's range alternative with a lower floor that the failed step's `reps` already meet (the highest such floor, ties to the first listed, within the cap; never on a track that works around a reported injury, `ctx.reserved`, as for a stall's range change), target its floor; and `TAKE_THE_JUMP`, one grid step up from the load the proposal opened at (`NO_HEAVIER_LOAD` when the grid has none). The first option that passes is recommended. The jump carries `expectedReps`, the reps the shared relation expects at the heavier load from the latest complete exposure at the top of the range at the current load: `floor(D × (e1RM / jump − 1) − rirMin)`, at least 0, with `e1RM = load × (D + reps + rir) / D` from its weakest set and that set's known RIR, else `rirMin` (external loads only: added and assisted loads move with body weight, so they carry none). When `expectedReps` falls below the range's floor, the jump as written (target `lo`) would fall below the range at once and the down rule would take it back (Stage 6 finding P9-02), so it carries a range the lifter can reach there instead: the database's lower-floor alternative that `expectedReps` meets, as above, else `[expectedReps, min(cap, max(lo, expectedReps + 2))]` when `expectedReps` is at least the lower of `loadReps.hypertrophyReps`' floor and `lo` and the range is at least two reps wide; its `repRange` and `target` (the new floor) are in the option, which, accepted, makes that range the track's base range and starts a new block, as a range change does. When no such range exists the jump stays at target `lo` with `expectedReps`, for the skill to state, and the down rule (2.7) protects. `jumpFailed` (a reason param `{load, lo, reps, at, improved}`, from the track's `RANGE_NOT_HELD` mark, 2.11) applies when the jump goes to the marked load or a harder one and the range floor is at least the mark's; `improved` holds when the lifter has since done more than their best before that step: the load the jump now starts from is harder than that best's, or it is that best's load and an exposure there (not `BELOW`, not partial, not a placeholder) has its weakest set × `n` above the best's total, so every set beats the old average and one extra rep is not enough. While a failed step applies and `improved` is false, `TAKE_THE_JUMP` is listed blocked (`JUMP_FAILED`, at target `lo`), so the lifter is offered the lower range at that load, a finer step or a set, never the same jump again until they improve (Stage 6 finding P1-03). The PROGRESS line's next step on a coarse track (4.8 `next`, `nextStep`) is the jump, restarting at the floor of the range it would carry once all sets reach the top of the range. A local-only plan (`hevy.mode` "local-only") never opens this proposal, since recalculate-plan reads no logged sets there, so its next step is the plain jump the lifter takes alone with the set rows they have: restarting at the shown range's floor, with the down rule (two sessions below it take the load back) as its protection, never at the floor of a range only an accepted `TAKE_THE_JUMP` would write, and its PROGRESS line never says recalculate-plan asks first (`nextStep` and `renderTrack` take `localOnly`; Stage 6 finding p7-local-only/final/FR-02) |
| `PROGRESS_BEYOND` | `SWAP_VARIATION` (harder, or the unassisted template; when no `harder` swap passes, `direction: "loaded"`: the entry's first `same_stimulus_other_equipment` swap that can pass the ceiling, one that carries a load, of another load class than a loaded track's, with a load step, so a reps-only or timed track gets a loaded exercise and a dumbbell at the heaviest dumbbell a barbell, cable or machine one the pool allows; Stage 6 findings P3-11 and P4-02); on a `linear` track, `SWITCH_TO_DOUBLE` (the lever within the equipment, Stage 6 finding p4-pounds/coach/P4-02: a linear track holds its fixed reps at the heaviest load for good, while the double progression's lever there is reps, its top the rep cap at a load with no heavier one, 2.2; the option keeps the exercise and the load and carries the range of the stall's `SWITCH_TO_DOUBLE`, shown at that load, so `[lo, cap]`); `SET_COUNT` +1. The first passing option in that order is recommended when the swap does not pass. A `double` track already climbs to the cap at its heaviest load, so its in-equipment levers are a harder variation the pool allows and one more set; a slower tempo or paused reps are no option, since no rule grounds them (`time.secPerRep`'s record: ordinary tempos need not be slowed for growth) |
| `AT_MINIMUM_LOAD` | `SWAP_VARIATION` (easier: the first `easier` swap that passes the pool, which V4 keeps from raising any joint's stress and, for an exercise whose sets are hard sets, from being a control drill, `DESIGN.md` 6a), `CHANGE_REP_RANGE` (lower) |
| `SKIP` | first the question "why?", then `SWAP` (database swaps; an unplanned exercise of the same movement pattern performed in the same workouts ranks first; priced as a swap request is, 2.22 step 6: the option names the first of the candidates whose swap the validator accepts, and only when none does is it blocked, naming the first, by that one's check; final coach finding P11F-01), `MOVE` (the generator finds room in another session within the time cap; a layout that keeps the exercise in every session that holds it now moves nothing and is not offered), `DROP` (only if volume and balance still pass the validator; otherwise `DROP_AND_REDISTRIBUTE`: the sessions laid out again without the exercise, its sets going to other exercises). Both are the generator's own layouts (its recommended passing one), which may put in a session an exercise that session does not hold now: the skipped exercise `MOVE` moves, or another exercise the layout brings in. Each option names every such exercise before the user chooses, in `added` (`{session, entryId}`, beside the generator's `removed`; D-071; final coach findings P11F-02 and P11L-01), and an accepted option applies only a layout that adds exactly what it named (laid out again with any other addition, nothing is applied, `OPTION_BLOCKED` `NO_FITTING_RESTRUCTURE`, and the `SKIP` stays open). Blocked, `MOVE` and `DROP_AND_REDISTRIBUTE` name the plan check a layout would break (C5 the session's time, C8 a muscle's weekly sets, ...) or `NO_FITTING_RESTRUCTURE`, never the generator's own failure codes. A `SKIP` none of whose options passes also offers a plain `DROP` (the exercise leaves every session that holds it and nothing takes its sets): it passes with the decisions it needs, listed on it (`effect.decisions`, such as a muscle left below its weekly floor) and recorded when the user takes it (BRIEF §1: adherence above the theoretical optimum), and is blocked only by a check no decision relaxes (C6 for a session's last exercise, C7 a major muscle left at zero, for example). A safety swap's `DROP_AND_REDISTRIBUTE` (2.22 step 3) is laid out the same way and names its additions and its block the same way. An accepted `MOVE` or `DROP` sets the affected sessions' `agreedCount` to their new counts in the same changelog item, so the validator's exact-count check (C6) holds by the user's choice (R-09-065, R-11-055). In plan.md a change the chosen layout made to another exercise is told as part of the new layout for the choice on the skipped exercise, never as if that exercise had been left out |
| `PAIN` | `SWAP` (the first candidate that passes the pool under the current profile and is no harsher than the exercise, `DESIGN.md` 6a "Swap reasons": a shared primary muscle and no region above: the entry's `joint_friendlier` swaps first, then its other swaps, the slot's `alternatives` and the generator's pick for the slot, each only when no harsher and never one the database ranks only as harder than the entry (`select.mjs` `isHarderSwap`, the test the SWAP line names its swaps by, `DESIGN.md` 10.1: one the entry lists only as `harder`, every reason of its swap record `harder`, or, one it does not list, one a chain of such rankings leads to, such as an exercise that lists the entry as `easier` with no tie by equipment; D-071, Stage 6 P7-04: a lifter stopping for pain is not offered the harder exercise; Stage 7 P7-S7-05); with none, which is common for a floor entry, already its muscles' lowest-stress option, `SWAP` is listed blocked with `NO_ELIGIBLE_SWAP` and the user keeps it reduced or drops it; a slot outside the database has no joint profile to compare, so its `SWAP` is always blocked, `NO_ELIGIBLE_SWAP` with cause `not_in_database`), `KEEP_REDUCED`, `DROP`. Recommended: the first option that passes (`validatorOk`), in the order `SWAP`, `DROP`, `KEEP_REDUCED` when the check-in reports sharp, increasing or lingering pain (`quality`), or pain that got `worse` (`status`), on the track's regions (§10's pain rule: stop and swap, and with no swap, stop; the skill also names the red flags), otherwise `KEEP_REDUCED`, `SWAP`, `DROP`; a blocked option is never recommended while another passes, and with none passing the first of the order is. `KEEP_REDUCED` is withheld (listed with `validatorOk: false`, `blockedBy: C2`) when the entry fails the injury pool under the profile updated in this run (2.22) |

**Stall ranking.** The first matching rule whose option passes gives the recommended option. An option kind accepted
for this track in its previous stall is not recommended again, though it stays listed.

| Rule | Recommended |
| --- | --- |
| Fatigue signs: `REPEATED_REDUCTIONS`, or at least `progression.stallRanking.fatigueHardExposures` (2) harder-than-target exposures in the streak, or check-in recovery "poor" | `SET_COUNT` −1 (at least 2 sets remain); if at least `signals.stalledShareForEasyWeek` (40 %) of active tracks are stalled, the plan-level `EASY_WEEK` proposal instead (2.13) |
| `LINEAR_EXHAUSTED` | `SWITCH_TO_DOUBLE` |
| The range top is within `progression.stallRanking.nearCapReps` (2) reps of the cap (2.2), or the track is at least `progression.stall.variationAfterWeeks` (12) weeks old | `SWAP_VARIATION` (same stimulus, preferring a finer load step), except on a kept exercise (below) younger than `variationAfterWeeks` |
| Weekly fractional sets of the primary muscle below `progression.stallRanking.lowVolumePosition` (0.5, the band's midpoint), and recovery not "poor" | `SET_COUNT` +1 |
| Otherwise | `CHANGE_REP_RANGE` to the database's next alternative range `[lo′, hi′]` |
| No rule's option passes (fallback) | The first passing option in list order, one not tried in the previous stall first; never a swap away from a kept exercise younger than `variationAfterWeeks` |

**Kept exercises** (Stage 6 finding P2F-04; §1: stated preferences rank above optimality; §6 Goals: a strength goal
trains its main lifts). An exercise the user loves (`preferences.loved`), or a strength goal's main lift (a `top_backoff`
or `linear` track while the goals include strength, the same "strength main lift" as the swap candidates below), is
never recommended away by `SWAP_VARIATION` before `progression.stall.variationAfterWeeks` (12 weeks of training on the
track): neither by the variation row nor as the fallback when the ranked range and set options are blocked (by the time
cap, the set limits) or absent. The swap stays listed for the user to choose. The fallback then recommends the next
passing option in list order (the stall's easy week, when it passes); when no other option passes, the recommendation
stays on the highest-ranked other option although it is blocked, so no passing option is recommended and the skill
recommends "Not now" (the stall waits; the user may still choose the swap). This is the one case where a stall
recommends a blocked option while another passes. Once the track is `variationAfterWeeks` old, the variation row
applies to it as to any track.

**The stall's easy week** (Stage 6 finding P2F-03; 2.13 `easyWeek.minGapDays`: "a fatigue signal within 14 days of an
easy week gets a set cut and a question about other causes, not a second easy week"). The stall's `EASY_WEEK` (track
scope) is listed blocked, `RECENT_EASY_WEEK`, while the plan's easy week or one covering the track is in force, or
within `easyWeek.minGapDays` of the end of the plan's last easy week (`lastEasyWeekEnd`) or of the last track-scope
easy week that covered the track (its `EASY_WEEK_ENDED` mark, 2.14). The block is checked again whenever the option is
priced or accepted (2.16 step 9), so a stored option so blocked passes again once the days are over, and accepting it
while the run's accepted plan easy week is in force applies nothing (`OPTION_BLOCKED`, `RECENT_EASY_WEEK`).

**When nothing passes** (Stage 6 finding p4-pounds/coach/P4-02; D-055: never name an option the planner may not
have). A proposal recommends a passing option whenever one passes; when none does, `recommended` (which the plan file's
schema requires) names a blocked option, and that is the sign that no option is suggested: the skill recommends "Not
now" and the plan file names no suggestion (as for a stall that waits, above). A `PROGRESS_BEYOND` on a double track
at the heaviest dumbbell with no swap past the ceiling and the set count blocked is such a proposal (a linear track
there has `SWITCH_TO_DOUBLE`).

**The ceiling hold** (D-082, Stage 6 finding p4-pounds/coach/P4-02; BRIEF §1, §6 Equipment). At the heaviest load of
the user's equipment a double track at its rep cap (`NO_HEAVIER_LOAD` with a `load` above 0, `top` the rep cap, 2.2)
holds there: the load stays, the target is the top (2.7), and its `PROGRESS_BEYOND` offers only what can pass the
ceiling (a harder or loaded swap the pool allows, one more set); a linear track there is offered `SWITCH_TO_DOUBLE`
before one more set. When no option passes, the hold is the answer and its trade-off is stated plainly from the
proposal itself (its reason's `load` and `top`, every option blocked): the lift has no next step within the
equipment, so it stays at that weight and those reps, and heavier weights (a check-in equipment change: heavier
dumbbells, or a gym) are what unlock it. It is never described as good news, and the plan file prints "suggested"
only for a recommended option that passes. No slower tempo, paused reps or rep extension past the cap is offered
instead: no rule grounds them (`time.secPerRep`'s record: ordinary tempos need not be slowed for growth; Schoenfeld
2015 shows similar growth across rep durations, which does not make tempo a progression); a sourced tempo or pause
progression is listed as a next improvement.

**An option blocked by time** (Stage 6 finding P5F-04; §6 Time budget: the cap wins unless the user decides otherwise;
D-066, which the owner confirmed in D-096 (3), so the planner's margin is never spent on an option). An option blocked by a
session's time, the validator's C5 when the option is priced or recalculation's own time gate (`TIME_CAP`, decide's
`SET_COUNT`) when the validator cannot run, carries the estimate that blocks it as `effect.overBudget` `{session,
estimatedSec, budgetSec, capMin, withinCap}`: `budgetSec` is what the planner plans for, the cap less its margin (`time.margin`),
and `withinCap` says the estimate still fits the user's cap itself. Such an option stays blocked; the skill says it
goes past the minutes the planner plans for, a margin under the user's cap, and says "past your limit" only when
`withinCap` is false. The field goes when the option passes or is blocked by another check.

**A range option's own range** (Stage 6 findings N7 and P1R-04; `DESIGN.md` 5.3: an option carries its own prescription
from the next session on, which the skill quotes and never derives). Every option that sets a base range
(`CHANGE_REP_RANGE` of a stall, of a `COARSE_STEP` at the jump's load and of `AT_MINIMUM_LOAD`, `TAKE_THE_JUMP` with a
reachable range, `SWITCH_TO_DOUBLE`) carries that base range as `baseRange` and, as `repRange`, the range the lifter is
given at the option's load from the next session on: the shown range of 2.3's invariants under the new base, `[lo′,
top(load)]` on a double track, where a coarse step widens the top (12-26 at 5 kg became 10-24 at 7.5 kg, not the base
10-15), the base range elsewhere. Taking the option sets `baseRange` as the track's base (an option stored before
options carried both has `repRange` as its base), so the staged track's range is the option's `repRange`. A stall's
range alternative that keeps the load changes nothing the lifter does unless its shown range moves by at least the
widening a coarse step gave the current shown range over its base (the shown top less the base top; 0 on a fine grid,
where any other range is a change): such an alternative, the same load and the same shown range included (D-071), is
not offered, and the next alternative is tried (Stage 6 finding p3-advanced/final/N7: the dumbbell lateral raise at
7.5 kg shown 12-26 on a base of 12-20 was offered 10-24 at the same 7.5 kg, a target below what the lifter already did;
the next alternative, 15-25, re-anchors to 5 kg, shown 15-30, a real change).

**Re-anchoring on a range change**: from the latest usable exposure, with `rMed` the median reps of `S` and `rir` that
set's known RIR (2.5) or `rirMin`: new load = `floor(A × (30 + rMed + rir) / (30 + lo′ + 1 + rirMin))` on the grid,
target `lo′`, new block. The `+ 1` is a one-rep buffer, so the median set lands inside the new range rather than on its
bottom (E6). The exposure is the run's latest one the improvement walk counts (neither partial nor a placeholder, whose
reps are the range's floor by construction), else its latest usable one; on a top-set track `S` is the top set alone,
so its own reps (Stage 6 finding P2F-02). Without such an exposure no range option is offered on a loaded track: the
range's floor is never assumed at the current load (`lo′` reps at `rx.load` put a 4-rep top set at 67.5 kg into 8-12 at
65 kg, about two reps beyond what the lifter could do there; from that top set it is 57.5 kg). A track without a grid
or with an empty load has no load to re-anchor (load null). `AT_MINIMUM_LOAD`'s lower range is not re-anchored: it
moves the range down at the lightest load, the load the proposal opened at, where the lifter fell below the range. A swap or a new track from a restructure takes its starting load from the strength module (its 2.0 names
`recalculate-plan` as a caller for swapped-in exercises); a volume increase and the method switch keep the load.

**Swap candidates** (`SWAP_VARIATION` of every track proposal, and `SWAP` of `PAIN` and `SKIP`). An accepted swap
replaces the exercise in every session that holds the track, so a candidate is one that no such session holds already
(Stage 6 finding p2-intermediate N1: a squat in sessions B and D was swapped to the leg press D already held), and the
target is checked again whenever the option is priced or accepted (2.16 step 9): one that a session of the track holds
by then (an app edit, another accepted option) blocks the option, `NO_ELIGIBLE_SWAP` with cause `in_session`, and its
proposal stays open. `same` and `finer` sort by the load step both sides move: the database step (`smallestStep`, per
implement) times 2 for a pair of implements, times the loaded stacks of an entry prescribed per stack
(`smallestStep.stacks`, 2 for the cable lateral raise, the cable reverse fly and the cable crossover fly; `implements`
stays 1 there, since the strength design reads 2 as dumbbell logging; Stage 6 findings p1-beginner N-7 and P1F-05) and
times 2 for a one-sided exercise, so a 2.5 kg step per dumbbell equals a 5 kg stack plate, as it does at the lifter's
loads (Stage 6 finding p1-beginner N-4); `finer` needs a strictly smaller step on that basis, so the per-stack cable
entries offer the dumbbell lateral raise, the reverse-fly machine and the pec deck as finer. On a strength main lift (a
`top_backoff` or `linear` track) a candidate that keeps the method (`methodFor` as a swap-in gets it: a `main` entry of a
loaded type) comes before the step order, so a stalled top-set squat goes to the Smith-machine squat before the leg
press and keeps the strength goal's main lift and its top set.

**Swap targets** (D-071; Stage 6 finding P1F-03; `DESIGN.md` 5.3 `swapTo`). Every swap option's effect names its
target, `{entryId, templateId, method}`: the `SWAP_VARIATION` of every track proposal, the `SWAP` of `PAIN` and `SKIP`
and each candidate of a `SAFETY_SWAP`. `method` is the progression method the exercise gets when swapped in, the one
the swap applies (`slotMethod` under the run's profile, as `prescribeSwapIn` gives it: a beginner's main lift
`linear`, a strength goal's main lift `top_backoff`, never a top set under a medical reason), so the preview's
`swapTo.method` can say a method change (double progression 3 x 8-12 becoming linear 3 x 8) before the user chooses.

**Ids.** `proposalId = "pr-" + the first 12 hex digits of sha256(canonical({kind, scope, trigger}))`, where canonical
JSON has sorted keys and no whitespace. The trigger is the first workout of the stall streak (`noProgressSince`), the
first skipped workout, the pain check-in's version, or for `COARSE_STEP`, `PROGRESS_BEYOND` and `AT_MINIMUM_LOAD` the
load at which it opened. The id is stable while the episode lasts, so a decline sticks; a new episode gets a new id.

**Declines** snooze the proposal: `STALL` for 3 more exposures (`noProgress := 0`); `SKIP` for 21 days;
`COARSE_STEP`, `PROGRESS_BEYOND` and `AT_MINIMUM_LOAD` until the load changes. A proposal left unanswered is deferred:
it stays open with the same id, and automatic rules keep running.

**Budgets.** Every `PAIN` proposal is shown. At most 3 other track proposals are shown per run, ordered `PAIN`,
`REPEATED_REDUCTIONS`, `STALL`, then `COARSE_STEP`, `PROGRESS_BEYOND` and `AT_MINIMUM_LOAD`, then `SKIP`, then track
id; the rest wait with the same ids. While a reactive plan-level `EASY_WEEK` proposal (poor recovery, a broad drop or
many stalls, 2.13) is offered in a run, the `STALL` proposals that run opened wait, and the easy week's reason names
their tracks (`params.held`), so the user hears which stalls it answers (§9). A planned easy week is due by the calendar
and answers no stall, so it holds none back: the run's new `STALL` is shown beside it (Stage 6 finding P4-06: held behind
a planned easy week, a stall's change waited until after the easy week, unexplained).

### 2.13 Plan-level signals and proposals

The window is the 28 days before `runAt`, starting no earlier than the plan's first apply; window signals need at least
14 days.

| Signal | Definition |
| --- | --- |
| `adherence` | plan sessions performed in the window ÷ `floor(daysPerWeek × windowDays / 7)`. A plan session is a workout with a plan `routine_id`, or with at least `signals.planSessionOverlap` (50 %) template overlap (Jaccard) with a session. |
| `missed` | expected minus performed |
| `longestBreak` | The window splits at its plan sessions into stretches without one (between two plan sessions, from the window's start to the first, from the last to `runAt`, or the whole window when it holds none). A stretch of L days held `round(L × daysPerWeek / 7) − 1` planned sessions between two plan sessions, `round(L × daysPerWeek / 7 − 1/2)` at the window's start or end (the unseen session beyond the edge counts as half a spacing outside it), and `round(L × daysPerWeek / 7)` for the whole window. The break is the stretch that held the most (ties: the longer, then the earlier) when it held at least a week's planned sessions (`daysPerWeek`), else none: a week's sessions missed in a row is one block of misses (a holiday, an ill week), while a session or two missed here and there is the schedule's own pattern. |
| `adherenceOutsideBreak`, `missedOutsideBreak` | `adherence` and `missed` with the break's sessions taken out of the expected count: performed ÷ (expected − the break's sessions), and (expected − the break's sessions) − performed, at least 0; equal to `adherence` and `missed` without a break; no adherence when nothing is expected outside the break |
| `overCap` | among the last 6 plan sessions lasting at most 3 × the cap (longer means a timer left running), at least 3 needed: the share lasting more than the cap × 1.10 |
| `broadDrop` | Eligible: active tracks with a usable exposure in the last 14 days and at least `previousExposures` (3) earlier usable exposures outside overlays. A track regresses when its latest exposure is `BELOW`, or its latest e1RM is below 95 % of the median of its previous `previousExposures` (3). `broadDrop` holds when at least 3 tracks are eligible, at least half of them regress, and the regressing tracks' latest exposures come from at least 2 different workouts (one bad day is not a trend). |
| `stalledShare` | stalled active tracks ÷ active tracks |
| `progressShare` | active tracks with an improved exposure in the window ÷ active tracks with any usable exposure in it |
| `plannedEasyDue` | intermediate or advanced, and at least `easyWeek.plannedEveryWeeks` (6) whole weeks of training since `trainingSince`: the latest of the end of the plan's last easy week (`lastEasyWeekEnd`, which only a plan-scope easy week sets, 2.14; else the plan's first apply), the returning block's start while the profile is returning or its end once it has ended (`runtime.snoozes.RETURNING_BLOCK`, `{since, ended}`, recorded by the runs that set and clear the flag), and the end of the latest break in the history (the plan session that ends a stretch between two plan sessions that held at least a week's planned sessions, `round(L × daysPerWeek / 7) − 1`, as `longestBreak` counts them). A break or a lighter returning block already gave the recovery a planned easy week is for (§6 "every 4 to 8 weeks of training"; Stage 6 finding CR-01). The planned `EASY_WEEK`'s reason carries the count, `params {weeks, since}` (`since` one of `easy_week`, `returning_block`, `break`, `plan_start`), so the skill words its reason from it |

The e1RM of an exposure here is the shared relation on its best evaluated set, with that set's known RIR or `rirMin`.

| Priority (§1) | Proposal | Fires when |
| --- | --- | --- |
| 1 Safety | `PAIN` (per track, 2.12) | the check-in reports pain |
| 1 Safety | `REENTRY` | a run with no new exposure (nothing new, or only check-in input, adopted edits or requests) while some active track's gap discount is above 0 (2.15) |
| 1 Load management | `EASY_WEEK` (reactive) | check-in recovery "poor", or `broadDrop`, or `stalledShare ≥ 0.40`; no plan easy week in force; and no plan easy week ended in the last 14 days (otherwise `VOLUME_DOWN`: `progression.volumeDownSetsLess` sets fewer, one by default, on the affected tracks as a temporary overlay, 2.14, and the skill asks what else is going on). A stall's easy week on one exercise (track scope) is that exercise's lighter week: it neither holds this back while it runs nor blocks it after it ends (Stage 6 finding P5F-05) |
| 2 Hard constraint | `RESTRUCTURE_SHORTER` (supersets, fewer sets or fewer exercises; the generator builds the options at the lifter's logged pace, supersets and fewer exercises holding the sets of the exercises they keep, below; of those that fit, one that keeps every exercise and needs only `VOLUME_BELOW_FLOOR` is recommended first, D-086; when none fits, the closest is recommended, D-084) | `overCap ≥ 0.50` |
| 3 Adherence | `RESTRUCTURE_FEWER_DAYS` | `adherenceOutsideBreak < 0.75` and `missedOutsideBreak ≥ 2` (`signals.adherence`): the shortfall must recur outside the window's longest break, since one block of missed sessions says nothing about whether the schedule fits (one missed week in a 21-day window, or two weeks in a row in 28 days, then back, offers nothing); suggests `max(1, round(daysPerWeek × adherenceOutsideBreak))` days a week, the days kept outside the break; the reason's `missed` is the whole window's. The generator lays each option out under the profile with `schedule.days` at those days, so taking one is that profile change (a `PROFILE_UPDATE` item naming `schedule`) together with the layout, as `RETURN_TO_LEVEL`'s is, and the next run counts adherence against the days the lifter keeps (Stage 7 audit R-11-091: the profile kept the old count and the same proposal came back) |
| 4 Optimality | `RETURN_TO_LEVEL` (the returning lifter's beginner band and conservative reason end) | the profile's `experience.returning` is true; at least `reentry.ceilingMaxDays` (28) days have passed since the profile became returning (the plan's first apply, or the version whose check-in set the flag); `adherence ≥ signals.adherence.threshold` (0.75) in the window; no `broadDrop`, no pain, no plan easy week in force (a track-scope one does not count, Stage 6 finding P5F-05) and no track under a re-entry ceiling. Its options are 2.22 step 5's restructure under the profile with `experience.returning` false (`volume.returningBandLevel` and the `returning` reason no longer apply, so the confirmed level's band and positions do), recommended first; decline and defer are offered, since the current plan still passes. Accepting an option is that profile change (2.22 step 1, a `PROFILE_UPDATE` item) together with the option. The evidence covers a reduced first block of two to four weeks, not a lasting reset (`volume.returningBandLevel`'s record), so the band ends when the user agrees, never by itself |
| 4 Optimality | `VOLUME_UP` | goals include mass; `adherence ≥ 0.90`; no `broadDrop` and at most 10 % of eligible tracks regressing; `progressShare ≥ 0.50`; check-in recovery "good" (a skipped answer is not "good"); no pain; no volume change in the last 21 days. One more weekly set for up to 2 focus muscles, each on that muscle's track with the lowest database fatigue cost (ties: lowest track id), only where weekly sets stay within the band and the session within the time cap, checked again with the run's other accepted options when accepted (2.16 step 9) |
| 4 Recovery | `EASY_WEEK` (planned) | `plannedEasyDue` and no reactive easy week |

A plan easy week, reactive or planned, spares every active track whose own easy week (track scope, a stall's) is in
force or ended within `easyWeek.minGapDays` (its `EASY_WEEK_ENDED` mark, 2.14): the proposal's reason lists them as
`params.spared` (track ids), so the skill says those exercises have had their lighter week and stay on their plan, and
the overlay it adds does not cover them (2.14). When it would spare every active track it is no easy week at all: the
reactive one is then answered as a fatigue signal within the gap is (`VOLUME_DOWN`, `FATIGUE_AFTER_RECENT_EASY_WEEK`),
and the planned one is not offered (Stage 6 finding p2-intermediate N1).

**Restructuring to the logged pace** (Stage 6 finding p3-advanced/final/N8; §9 "propose restructuring to fit real life";
§6 Lean "hold volume at a recoverable level"; `DESIGN.md` section 9: recalculation compares the estimate with logged
durations and reports both). Sessions that run long are not answered by a layout that is short only by the estimate. The
lifter's pace is the median, over the workouts `overCap` counts (the last 6 plan sessions with a duration, none past 3 ×
the cap), of each one's logged minutes over the estimate of the session it was done as (its routine's binding), on the
head the lifter trained on, timed under the head's profile (its cool-down included under the health flag, D-081); at
least 1, to a hundredth. `RESTRUCTURE_SHORTER`'s reason carries `{share, pace, sessions}`, `sessions` giving per session
the median logged minutes and the estimate (`loggedMin`, `estimatedMin`, to a tenth), so the skill shows them side by
side. The generator is asked for its layouts with `restructure: {holdVolume: true, pace}` (`DESIGN.md` 4.15
GeneratorApi, the generator design's 4.1), in §6's time-budget order: "Supersets" (`SUPERSETS`, when the profile allows
them if needed), "Fewer sets" and "Fewer exercises" (`FEWER_EXERCISES`). Supersets and fewer exercises keep the current
sets of every exercise they keep and leave the time they free as margin instead of refilling it, each session fitted
within the cap's budget divided by the pace. Fewer sets (`FEWER_SETS`, D-083, Stage 6 finding p3-advanced/closeout/N17:
§6 Time budget names fewer sets, and §6 Frequency and Balance favour keeping every exercise) keeps every current
exercise where it is and trims working sets evenly across each session, never below `sets.min` and never adding any,
until the session fits at the pace; it carries `removed` (empty), `decisions` and `paced` like the other layouts (the
generator adapter, `engine/commands/recalc-preview.mjs`, lays it out). Each option carries its sessions at that pace,
`effect.paced {pace, minutes, fits}` (its `effect.minutes` times the pace, to a tenth; `fits` when every session is
within the cap). A layout that fits ranks first. Of the fitting ones, one that removes no exercise (`removed` empty) and
whose decisions are only `VOLUME_BELOW_FLOOR` ranks before one that removes an exercise or brings `FREQUENCY_ONCE`,
`NEGLECTED_MISSING` or another decision; within each, `recommendedLayout`'s tiers choose (no accepted trade-off and no
muscle lowered, then no trade-off, then the rest), then the generator's order (D-086, Stage 6 finding
p3-advanced/tail/N18: BRIEF §6 states frequency and neglected areas as rules and the volume band as "roughly", and a
preference for supersets when time is short allows the pairing, not the removal of exercises; the last round's rule, the
tiers alone, recommended supersets that took exercises out, trained three muscles once a week and dropped the rear
delts' only direct exercise over "Fewer sets", which kept every exercise, because the generator lists supersets first).
Each option of this section's generated proposals (`RESTRUCTURE_SHORTER`, `RESTRUCTURE_FEWER_DAYS`, `RETURN_TO_LEVEL`)
also lists the superset pairs its layout makes, `effect.pairs` (`[{session, entryIds}]`: per active session of the
layout, each superset group of at least two database exercises that the plan's session of that key does not already
make, by entry id in slot order; absent when it pairs nothing new), so the skill names the pairs and cites a preference
the user stated for supersets only for that pairing, never as the reason to take the layout (D-086, N18). When none
fits, every
option says so (`fits` false), so a layout is never presented as the answer to sessions that run long when it does not
fit the lifter's real pace, and the recommended layout is the passing one whose longest session comes closest to the cap
at that pace, whatever it costs (D-084, Stage 6 finding p3-advanced/closeout/N16: BRIEF §1 ranks the time cap, a hard
constraint, above volume minimums; the last round's rule, the floor tiers first and the closest within them, recommended
supersets that left every session further past the cap than fewer exercises did). `recommendedLayout`'s rules then only
break a tie, before the generator's order. Its costs are in the option (`decisions`, every muscle it takes below its
weekly minimum; `volume`; `removed`, every exercise it takes out), which the skill states, with the cap question beside
it (raise the cap, or keep it); the plan as it is, which runs past the cap, is never recommended over a layout that
comes closer ("Not now" stays the user's choice). A layout that raises the cap is offered but never recommended (the
user's call). Without enough timed workouts (fewer than 3) the pace is unknown: the generator gets pace 1 and the
options carry no `paced`.

`PAIN`, `REENTRY`, `SAFETY_SWAP` and `PROFILE_RESTRUCTURE` proposals are always shown (the last two list the
alternatives to an option the candidate already holds, 2.22). Of the other plan proposals, at most one is shown per run,
the highest priority (so a reactive easy week comes first, and `RETURN_TO_LEVEL` comes before `VOLUME_UP`); the rest
are deferred and re-evaluated at the next run. An easy week of either scope or a restructure suppresses `VOLUME_UP`, so no set is added to an exercise during its lighter week. The trigger of
`RETURN_TO_LEVEL` is `{kind, since}`, with `since` the date the profile became returning, so a declined one waits out
its snooze and a new layoff that sets the flag again gets a new id. A declined plan proposal is snoozed for 14 days unless its signal
worsens (new pain, or the regressing share up by `progression.proposals.worsenShare`, 0.20). Ids: the trigger is
`{reason, headVersion}` for a reactive easy week, `{kind, floor(daysSinceFirstApply / 14)}` for window proposals, and
`{kind, since}` for `REENTRY`, where `since` is the latest gap start of any active track (its last exposure or its
`reentryAt`, whichever is later, 2.15), so a declined re-entry stays declined for that break, an accepted one is not
offered again (its tracks' gaps now start at their `reentryAt`), and a new break gets a new id. Only reason codes leave
the engine; the skill words them, without scolding (§9).

### 2.14 Overlays (temporary states)

An overlay is `{id, kind, scope, effects {setsBp, loadBp, rirAdd, setsLess?}, expires, progress {sessions}, appliedIn,
appliedAt, reason}` (4.3).

- **Render, never mutate.** For each covered track: sets = `max(1, ceil(max(1, sets − setsLess) × setsBp / 10000))`,
  `setsLess` the most sets a covering overlay takes off (0 when none does) and `setsBp` the smallest factor; load =
  `scale(L, loadBp, easier)` when any pain reduction covers the track (never rounded toward a painful load), otherwise
  `scale(L, loadBp, nearest)` (a coarse grid does not lose a whole dumbbell size, E10; for weight loads this is
  `nearestNotAbove(L × loadBp, L)`); effort `[min(cap, rirMin + rirAdd), min(cap, rirMax + rirAdd)]` (a pain
  reduction's `rirAdd` less the reserve the track owes it, below) with `cap` =
  `effort.rirCap` (4: Hevy's RPE scale starts at 6, "4+", so a target of 5 reps in reserve could not be logged), so an
  easy week on a base of 2-3 renders 4-4 and on 1-2 renders 3-4; target `lo`.
  Exercises, order, rep range and frequency are unchanged (§6 "Recovery"). Several overlays compose by the minimum of
  `setsBp` and `loadBp` and the maximum of `rirAdd`. Notes say what the set rows show and never give the cause
  (D-012): "Lighter" only when the rendered load is easier than the base's (lower, or more assistance), else "Easier"
  (the factor rounds back to the same dumbbell, the exercise has no weight, or its grid holds one load), and "this week"
  only when every covering overlay is an easy week, else "for now" (a pain hold has no end date). `renderTrack` gives
  the notes what that needs under an overlay: `baseLoad` (the base's `rx.load`, or null) and `overlayKinds` (the
  covering overlays' kinds, sorted and unique), beside `lighter` and the covering `overlays` ids (review finding
  p3-advanced/last/N9; `DESIGN.md` 10.1).
- **`EASY_WEEK`**: `{setsBp 5000, loadBp 9000, rirAdd 2}`, expires after `daysPerWeek` plan sessions performed under it,
  or 7 days after it was applied. Once expired it is a due temporary state, so the run is not "nothing new" (sync design
  2.8), and that run reverses it automatically: an `OVERLAY_REVERSED` changelog item (`auto: true`) shown in the
  preview like every other change, with no separate proposal and no snooze (§9 "a temporary state that the next run
  reverses"; R-09-072). On reversal the overlay moves to `plan.overlayHistory`, every covered track starts a new block
  (so the stall check gives the easy week a fair chance), and a plan-scope easy week sets `lastEasyWeekEnd := runAt`.
  The base was never touched, so the reversed payloads equal the pre-overlay payloads byte for byte (E10). The user can
  end it early (`END_EASY_WEEK`).
- **`VOLUME_DOWN`** (the reactive set cut, 2.13; Stage 7 audit R-09-071): `{setsBp 10000, loadBp 10000, rirAdd 0,
  setsLess}` on the tracks its accepted `REMOVE_SETS` option lists, `setsLess` the rules file's
  `progression.volumeDownSetsLess` (1 by default; R-06-001), which the proposal's picks read as well (each pick is the
  track's sets less it, keeping at least `sets.min`, the picks 2.13 checks) and the `OVERLAY_ADDED` item records, so
  each renders that many working sets fewer at its load and effort while its base keeps its sets: the original
  prescription stays in the plan file under the temporary one. It is the easy week's alternative when a
  fatigue signal comes within `easyWeek.minGapDays` of one, so it lasts as long (`easyWeek.expires`: `daysPerWeek`
  plan sessions performed under it, or 7 days), counts its sessions as an easy week does, is a due temporary state
  once expired, and the first run after that reverses it automatically (`OVERLAY_REVERSED`, `auto: true`, reason
  `VOLUME_DOWN_EXPIRED` with `by`), so the payloads return to the base's; every covered track then starts a new block.
  It sets `lastVolumeChange` when accepted (`VOLUME_UP` waits its cooldown), is not the plan's easy week (no
  `lastEasyWeekEnd`, no `EASY_WEEK_ENDED` mark), ends with a re-entry like an easy week (the gap was the rest), and
  `END_EASY_WEEK` does not end it. Exposures under it are evidence only, as under any overlay (2.4 step 5). Before the
  audit, `REMOVE_SETS` cut `rx` and `base` for good with no reversal, against §9.
- **The plan's easy week and a stall's** (Stage 6 findings P5F-02 and P5F-05). Only a plan-scope easy week is the
  plan's: it alone sets `lastEasyWeekEnd`, from which the planned easy week counts its weeks of training (2.13
  `trainingSince`) and the reactive one its `easyWeek.minGapDays`, and it alone counts as the plan's easy week in force
  (`planState.state` `EASY_WEEK`, the reactive easy week's and `RETURN_TO_LEVEL`'s "no plan easy week in force"). A
  stall's easy week on one exercise (track scope) is that exercise's lighter week: on reversal it leaves its end on each
  covered track as an `EASY_WEEK_ENDED` mark `{kind, at}` in `counters.loadDowns` (whose element shape 4.1 leaves open),
  which keeps that track's stall from offering another within `minGapDays` (2.12 "The stall's easy week") and the plan's
  next easy week from covering it: a plan easy week that starts while a track's own easy week is in force, or within
  `minGapDays` of its end, spares that track (its reason's `params.spared`; `coversTrack` leaves a spared track out, so
  it keeps or returns to its base prescription, its exposures count as usual, the plan's reversal starts no block on
  it, and the `OVERLAY_ADDED` item names it in `to.spared`; a layout that splits a spared track spares the split-off
  side too). A stalled squat's own easy week ended in the run that started the planned one, and the squat had four light
  weeks in a row (Stage 6 finding p2-intermediate N1). Accepting a
  stall's `EASY_WEEK` answers the stall as every other accepted option does: the track starts a new block at once, so
  the run that ends the easy week cannot reopen the stall from the count that began before it (its sessions are
  evidence only, 2.4 step 5, and a run that counts no exposure opens no stall, 2.11). An easy week of either scope
  suppresses `VOLUME_UP` while it is in force.
- **`PAIN_REDUCTION`**: `{setsBp 10000, loadBp 8000, rirAdd 2}` on the affected tracks, with no expiry: §1 puts safety
  first, and §10's pain rule needs the user's report. While it is active, every run's check-in asks about its region
  (better, same, worse or gone; `DESIGN.md` 11.4), so the next run can end it. "Better" or "gone" for the region ends
  it with a build-back: the base load becomes the reduced load, the old base load becomes a ceiling, and each `LOAD_UP`
  closes half the remaining gap to it (the pain build-back below; E11). "Same" keeps it. "Worse" keeps it,
  recommends `SWAP` and has the skill name the red flags (§10). Accepting `SWAP`, `DROP` or `KEEP_REDUCED` (base load
  := reduced load, no ceiling) also ends it.
- **A new injury and pain in the same region** are one complaint (Stage 6 finding P3-06). The re-fit's injury reserve
  (2.22 step 4) raises the base effort, which C2 requires, but while a pain reduction covers the track and renders it
  at or below the re-fit's cut load, the base keeps its load and the cut is owed (a `RESERVE_OWED` mark recording the
  reps in reserve it is for); the reduction's lower load stands in for that cut. Its effort likewise stands in for the
  reserve: the reduction's `rirAdd` renders only above the owed reserve (`max(0, rirAdd − owed)`), so the hold shows the
  pre-report effort plus `rirAdd` (1-2 becomes 3-4, as `pain.reduction` alone gives), not the re-fitted 2-3 plus 2.
  A held track the reserve has no load cut for (an empty load, or no rep target) owes the reserve all the same, so its
  hold also renders the pre-report effort plus `rirAdd` (a cable crunch with no load yet: 3-4, not 4-4). When the
  reduction ends with a build-back, the ceiling is the base load less the owed cut (the load the reserve calls for while
  the injury stays in the profile) and the mark is spent; "keep reduced" spends it too, on an empty load as well, so no
  mark outlives the hold. "Keep reduced" taken in the run that reports the injury and the pain (Stage 6 finding p7 N5)
  is settled as if the re-fit had come first: while the reductions rendered the pre-keep load at or below the reserve's
  cut of it, the cut was owed to them and the keep spends it, so the kept load is the reduced load with the re-fit's
  effort and no second cut; otherwise the reductions apply to the cut load. The `KEEP_REDUCED` option's `load` is priced
  through the same path (the keep and the re-fit on a trial copy), so the option quotes the load applied. An injury
  reported in an earlier run is the plan the lifter trains with, so a later pain report reduces from it and adds its
  full `rirAdd`.
- **The pain build-back** (D-096, the owner's answer to D-065, replacing the one-step rule). After a pain hold, each
  pain-free exposure that earns a step up (a `LOAD_UP` of 2.7 to 2.9: every set at the top of the range, a successful
  linear session, a top set at its target) closes half the remaining gap to the pre-hold load: from the anchor `A`
  toward the ceiling `C`, the grid load at or below `A + (C − A) / 2` (rounded in the easier direction: down for loads
  and added loads, up for assistance, 2.2), at least one grid step (`harder(A)`), and never above `C` (a ceiling off the
  grid, which only a changed grid leaves, caps at the grid load below it; with no grid load between `A` and it, the
  one step is taken, as the re-entry build-back takes it). Bench at 62.5 kg under an 80 kg ceiling on a 2.5 kg grid steps 70, 75, 77.5,
  then 80 (78.75 rounds back to 77.5, so the one-step minimum takes the last 2.5 kg); one grid step per exposure took
  seven. What earns a step is unchanged (an exposure below the range never moves up, and the down rules still apply),
  so the owner's "pain-free exposure" is one the period decision would load up from, and the hold's own exposures
  stay evidence only. The ceiling records that it is a pain build-back's (a `PAIN_BUILD_BACK` mark `{kind, at, load}` in
  `counters.loadDowns`, whose element shape 4.1 leaves open, as decide's other marks, `load` the ceiling it was set
  for), set when "better" or "gone" ends the last reduction on the track and the resulting ceiling is that hold's
  pre-hold load or an earlier hold's; a ceiling an earlier re-entry set above it keeps the re-entry rule. A mark whose
  `load` is not the track's ceiling (a ceiling a rollback carried from another version) is no pain build-back's; the
  medical re-fit, which moves the load and the ceiling by one relation, moves the mark with it. A later re-entry (2.15) on the track, and
  every clearing of its ceiling (reached, stale after `reentry.ceilingMaxDays`, "keep reduced"), drops the mark, so a
  re-entry's discount always builds back one step at a time, the slower of the two (§1 safety first). A plan saved
  before D-096 has no mark, so its build-back keeps one step until the ceiling clears. `nextStep`, the note's next
  load and the preview's base read the same rule, as they read `loadUpTo`.
- **§9's "temporary state that the next run reverses"** (the easy week and the set cut alike) is read as the first run after the temporary state has run its
  course: reversing at the very next run would end an easy week after one session for someone who runs the skill
  daily. A pain reduction is the exception, a recorded deviation (`DESIGN.md` 16.4): it is reversed by the first run
  whose check-in reports the region better or gone, never by the run alone (safety first, §1; §10's pain rule).

### 2.15 Re-entry after a gap

- For each active track with a load, `gapDays` runs from its **gap start** to its first exposure in this run, or to
  `runAt` when it has none. The gap start is the later of the track's last exposure (any, including evidence-only ones;
  if it was never performed, when its current load was set) and its `reentryAt`, the end of the gap that its last
  `REENTRY` measured (null before the first). So a load that a re-entry has already discounted is never discounted
  again for the same days; only a new gap after the re-entry discounts it further, from the discounted load.
  `d = gapDiscount(gapDays, patternTrainedRecently, olderAdult)` is the strength module's function (its
  2.7: 0 up to 21 days, then piecewise linear through 10 % at 56 days, 20 % at 182 and 30 % at 365; halved when the same
  movement pattern was trained within 21 days; × 1.5 for an older adult, by `ageYears` of 65 or more or by the range
  `65_plus` when the years were not asked, `isOlderAdult` in `DESIGN.md` 4.6; at most 40 %). One function serves
  starting weights and re-entry, as §7 asks.
- In a run with new workouts, each track with `d > 0` gets `rx.load := scale(L, 1 − d, easier)` (2.2; for a weight
  load, the grid floor of `L × (1 − d)`, or the lowest grid load if that is below it), `ceiling := L` (or the track's
  existing ceiling when that is higher, so a second break never lowers the pre-gap load the build-back aims at), target
  `lo`, `reentryAt :=` the end of the gap just measured (the track's first exposure in this run, or `runAt`), a new
  block and a `REENTRY` changelog item. The period decision then runs over the post-gap exposures against this
  discounted prescription, so evidence beats the assumption: a heavier exposure inside the range rebases up, a
  top-of-range exposure loads up, and an exposure below the range at the old load leaves the discounted load in place
  (E12).
- While `rx.load` is below its ceiling, `LOAD_UP` moves `progression.buildBackSteps` grid steps (default 1, the
  smallest step), capped at the ceiling and never less than one step. A re-entry drops a pain build-back's mark
  (2.14), so after a gap the whole build-back takes this rule. Reaching the ceiling clears it
  (`CEILING_CLEARED`); a ceiling older than `reentry.ceilingMaxDays` (28) days is cleared at the track's next decision
  (a re-entry ceiling's age counts from `reentryAt`).
- A run with no new exposure (nothing new, or a run whose only changes are check-in input, adopted edits or requests)
  while some active track's discount would be above 0 opens `REENTRY` ("restart about N % lighter?") and changes
  nothing unless the user accepts it (§9); accepting applies the second bullet's discount, ceiling, target, `reentryAt`
  (here `runAt`) and `REENTRY` item to every such track and closes the proposal as accepted. Later runs measure those
  tracks from `reentryAt`: a run with new workouts does not discount them again (E12), and a later run with nothing new
  offers no second `REENTRY` until a new gap of their own gives a discount above 0, which is a new break with a new id
  (2.13). A declined `REENTRY` stays declined for its break. The sync's report announces a due re-entry as `reentryDue`
  (counts only; null when this break's proposal was already declined), so the skill shows the proposal even after
  "nothing new" instead of stopping (`DESIGN.md` 11.4 step 3, 5.3).

### 2.16 The run (this design's part of the sync design's phase 4)

The engine subcommands are the sync design's (`sync`, `preview --answers <file> --checkin <file>`, `apply --run <id>
[--confirm]`), plus `rollback --to <version> [--scope all|structure|loads] [--track <id>]`, which writes a run folder
like `preview`, and the read-only `versions`. Each is one simple `node` command (D-001).

The `preview` core is pure and takes `runAt` as an input:

1. The sync design's exactly-once repairs (its 2.3.9), which call `decide` again (2.20).
2. Adopted edits pin their tracks: the sync design's `user-edit` decision (T17).
3. The updated profile, then this run's answers, then the rest of 2.22, in that order. First the updated profile (2.22
   step 1: `profile'` is the head profile with this run's `profileChanges`). Then this run's answers to `validator`
   and `injury-check` questions (the sync design's 2.3.10, raised by an earlier preview of the same run), applied to
   `profile'` and the candidate's slots: "Put plan's back" restores the head's value or, for a value the user set in
   an earlier run, gives the plan's (its rest snapped into its class's `rest.ranges` on `rest.grid` as the re-fit
   snaps it, its pair split by 2.22 step 4's split rule). For a slot the sync moved off a track that other sessions'
   slots share onto a track of its own (the sync design's 2.4 step 3: its adopted record names the new track and
   `splitFrom`, the head's track; Stage 6 finding P2 N2), the head's value is the head track's: when the answer lists
   that edit, or the edit pins the new track, and the head's track carries no other edit of this run, the slot goes
   back onto the head's track as the run has it, with the head slot's warm-up sets, and its open exposures follow it,
   so this run's decision of that track takes them; the new track keeps any other slot the user edited alike, and
   left with none is retired, its pin dropped and the overlays the split extended to it narrowed back. When the
   user edited every slot of the head's track and its id stayed with an edit that is not put back, the slot keeps its
   own track and gets the head track's set count, ranges or values there, so it never takes another session's edit.
   "Keep my change" records its decisions in `profile'`, each with the `value` the question lists for a finding that
   measures an amount (the validator's `decisionFor`: C5's estimate within the cap itself, Stage 6 finding P2-04), so
   the decision relaxes exactly that finding (`decisionCovers`) and the next preview does not ask it again, while a
   longer session is asked about anew
   (accepting `SUPERSET_DECLINED` also sets its `supersets` to `if_needed`, except when this run's `profileChanges`
   set `supersets` to `no`: that decline is the user's word on the plan and the answer keeps only their own pair, so
   `supersets` stays `no` in every re-run of the preview, whose answers file carries both; edge case 78), and "Drop
   it", "Keep mine unmanaged", "Doesn't bother it" and "Not now" act as that section says, so
   everything after them (2.22's pool, safety swaps, trial and restructure, the proposals' guards, the validator) sees
   the answered values. Then the changed inputs and 2.22 steps 2, 3 and 5: the pool recomputed for `profile'` and for
   the current database, rules file and catalog, the safety swaps for the head's slots that no longer pass it (never
   for an exercise the user swapped in or added in the app in this run, which the validator asks about, 2.22), and the
   restructure candidate for schedule, time, goal, experience, focus or conservative-reason changes and for checks the
   re-fitted head would still fail. The body weight read by the sync refreshes `bodyweight` on bodyweight-type tracks
   (a `BODYWEIGHT_UPDATE` item when it changes a rendered range).
4. Re-entry (2.15).
5. Check-in transitions first, for safety: pain (T14), "better" or "gone" (T15), the "too hard" effort flag; then the
   swaps the user asked for (2.22).
6. Per track, sorted by track id, for tracks with open exposures: the method's decision (2.7 to 2.10, 2.23), then
   counters, stall, skip and placeholder checks (2.11). The decision consumes every open exposure of the track, usable
   or not.
7. Overlay progress and expiry (2.14); an expired easy week is reversed here.
8. Plan-level signals and proposals, budgets and suppression (2.13).
9. Answers to proposals: accepted options, applied one at a time on the cumulative candidate in the order the run
   ranks their proposals (§1): those 2.13 always shows first (`PAIN`, `REENTRY`, `SAFETY_SWAP`,
   `PROFILE_RESTRUCTURE`), then the plan proposal (2.13's priority), then the other track proposals in 2.12's budget
   order, ties by proposal id; each checked again there by its own guards (`VOLUME_UP`'s band and time cap, 2.13) and
   by the validator on the candidate as step 10 will build it: with the options applied before it and, when step 10
   re-fits (2.22 step 4), re-fitted as 2.22 step 5's trial re-fits the head. That is the candidate each option was
   checked on when it was offered, on its own (2.12, `validatorOk`), so an option that fits only before the re-fit
   (rests snapped into a tuned `rest.ranges`, a plan pair split; edge case 81) is offered as blocked and never applied,
   and the check here catches the options that pass alone but fail together (two set increases in a session near its
   cap, C5, with or without a re-fit; two extra sets for one muscle, C8's ceiling; edge cases 80 and 81); the re-fit is
   deterministic and idempotent, so the candidate the last applied option passed is the one step 10 validates. An
   option that no longer passes is not applied: its proposal stays open under the same id, listed again with that
   option's `validatorOk: false` and `blockedBy`, so the preview says so and the user may choose again. Declines (snoozes), deferrals (same id, still open); the answers to `validator` and
   `injury-check` questions were applied at step 3.
10. Candidate: the re-fit (2.22 step 4: only when the profile or an input changed since the head was validated, and
    never of a value the user changed in the app in this run, of a rest the user set in an earlier one, `restSource`
    `user`, or of a pair the user formed, `supersetSource` `user`, apart from the load drop for added reserve and the
    split rule),
    invariants, then the plan validator, render every routine (base plus overlays) through the shared payload builder
    and the §8 note merge, the changelog, the no-silent-change check (2.17), and the write plan (2.18). The note step
    evaluates `DESIGN.md` 10.6's four triggers for every managed note in every run that builds a candidate, whether or
    not the re-fit ran, and measures each note as it will be written (`DESIGN.md` 10.2: carried-over HOW and SWAP at
    their written length, one the user edited or deleted in the app, `userOwned`, not at all), so `placeStopLine` and
    the compaction level use those lengths; the validator's C14 and C26 check the notes as the note step writes them
    (the same `DESIGN.md` 4.18 renderer and `placeStopLine`, given the head's `pushed` and the run's `userOwned` and
    `written`, which the preview computes from the routines it reads before the validator and records in
    `preview.json` for `apply`'s re-validation, the sync design's 2.5 step 3). A validator failure here is handled as
    `DESIGN.md` section 9 says: an adopted edit, a rest the user set in an earlier run that this run's inputs reject,
    or a pair the user formed in the app in an earlier run (`supersetSource` `user`) that C17 now rejects becomes a
    question (also when a check-in change or changed input of this run is what makes it fail), a proposal option is
    listed with `validatorOk: false`, and profile changes, check-in changes, changed inputs and this run's answers
    (step 3) never reach this step unhandled for the head's own slots and values, because 2.22 has already applied a
    passing option for every one they affect, and the note step renders again every note line they leave unsafe or too
    long; three failures fail the preview with `VALIDATION_FAILED`, whose `details.findings` name the code and the
    scope (`DESIGN.md` 5.1), and the skill explains them: C26 when no managed note of a routine can take the STOP line
    within `notes.hardCapChars`; C14's `NOTE_OVER_BUDGET` when a translated phrase leaves a note over budget even at
    level 3, which a shorter translation settles (`DESIGN.md` 10.2); and C20 when no option can pass (2.22 step 5).
    C14's `NOTE_AT_CAP`, for a note whose refresh that cap skips while it would hide a safety change (its stored DO
    line changes, or its stored HOW or SWAP line's recorded inputs are no longer safe, `DESIGN.md` 10.2), fails no
    preview: it holds back that note's routine, which is not written this run and is named in the preview's warnings,
    every other routine is written, and the user shortens that note in the app. The run commits for the held routine
    what the sync design's 2.7 says: this run's mandatory consequences of `profile'`, the changed inputs and the answers
    (2.22 steps 3 to 5: the safety swaps, the re-fit, the restructure option) and its check-in transitions are in its
    slots and tracks, so the committed head passes the validator under `profile'` and the next run needs no re-fit;
    each track that no written routine carries and that step 6 decided is committed as the re-fit of the head's track
    (its decision's `stateBefore` re-fitted by 2.22 step 4), so its decision and any option accepted on it this run
    wait, its exposures open, and the next run decides them once and offers that option's proposal again; a track that
    a written routine also carries commits its decision with that routine. The preview finds the held routines on the
    candidate with every decision, gives the plan it stages that form (`DESIGN.md` 4.14 `withholdDecisions`), and
    validates and stamps that plan with the held set fixed (`DESIGN.md` 4.19). Any other failure is an engine bug.

**Nothing new** is the sync design's definition (its 2.8), evaluated after the check-in: the sync always writes its run
folder, so a check-in that reports pain, a profile change or a request after "nothing new" is a normal run on the same
run id (`DESIGN.md` 5.2). A session the last commit left pending a write (the sync design's 2.7) makes a run that
builds a candidate, which writes it, also with no new workout or check-in input. This design's only "due temporary
state" is an expired easy week (2.14). A due planned easy
week, `REENTRY` and a changed rules file are suggestions only and change nothing unless the user asks; a preview of
kind `none` still lists a due `REENTRY` proposal (2.15), so the user can say yes.

**Rules policy.** A run with new inputs uses the current rules file and database and records their versions in its
decisions. A progression decision that differs only because of a rules change (for example a different range top at an
unchanged load) gets its own `RULES_UPDATE` changelog item. A rules, database or catalog change alone is nothing new;
the next run that builds a candidate (new workouts, check-in input, or the `APPLY_RULES` request) applies it, and 2.22
brings a head that the changed inputs no longer validate back to a passing candidate (safety swaps and `REFIT` items
with reason `INPUT_CHANGE`, or a `PROFILE_RESTRUCTURE`; a rest the user set that a changed `rest.ranges` rejects gets
C16's question instead, 2.22 step 4), so a changed input never leaves the plan stuck.

**Determinism.** No clock, randomness, locale or environment inside the core. Loads and steps are integers in C, and
ratios are single integer expressions. The shared gap discount uses the strength module's floating-point form, floored
to the grid with its 1e-9 tolerance. Iteration is over sorted keys. Hashes are SHA-256 (`node:crypto`) over canonical
JSON. Time guards use `max(runAt, the head's createdAt)`, so a skewed clock cannot move time backwards.

### 2.17 Versions and the changelog

- **Storage** (git-ignored `plans/<plan-id>/`; the sync design's commit, its 2.7). `plan.json` is the head;
  `history/vNNNN.json` is the head as it was at version `NNNN`, copied at the next commit and never edited. Every
  committed run is one version, including runs that only consumed workouts or opened a proposal; a run with nothing
  new commits nothing. Each snapshot is complete, so a rollback copies from one file and any version verifies alone.
- **The prescription part** of the head is what a rollback restores: sessions and slots, tracks (prescription and
  progression state, apart from the dates a gap is measured from, which stay the head's, 2.19), overlays and plan
  state. Everything else (the sync design's ledger, exposures, decisions,
  baselines and pushed payloads) is runtime and is never rolled back: rolling it back would apply progression twice.
- **Version header** (4.6): `version`, `parentVersion`, `kind` (`prescription` when the structure or a rendered payload
  changed apart from the routine note's version label, `state` otherwise), `source` (`build`, `recalc`, `rollback` or
  `rebuild`), `rollbackOf`, `createdAt`, `appliedAt`, `contentHash` (SHA-256 of the canonical prescription part),
  `parentHash`, `noteVersion` (the number the routine notes show: `version` for a `prescription` version, else the
  parent's, so a `state` version never changes a routine note and never writes; `DESIGN.md` 10.3), `verification`
  (the read-back result, `DESIGN.md` 7.5) and `changelog`. The generated routine-level note is not part of the
  prescription: it is rendered at payload time from the plan name, `noteVersion`, the split and the warm-up setting,
  so its version label is never a diff path. A hash mismatch stops the run and names the file; nothing is repaired
  silently, and the skill offers to restore the latest intact snapshot from `history/`. The default version list shows
  `prescription` versions.
- **Changelog items**: `{id, kind, scope, paths, from, to, reason {code, params}, rule, auto}`. Kinds: `LOAD_UP`,
  `REPS_UP`, `REBASED`, `LOAD_DOWN`, `LINEAR_RESET`, `TOP_SET_AUTOREG`, `CALIBRATED`, `METHOD_SWITCH`, `RANGE_CHANGE`,
  `SETS_CHANGE`, `SWAP`, `PROPOSAL_OPENED`, `OPTION_APPLIED`, `PAIN_HOLD`, `OVERLAY_ADDED`, `OVERLAY_REVERSED`,
  `REENTRY`, `CEILING_CLEARED`, `RESTRUCTURE`, `RETIRED`, `UNRETIRED`, `ADOPTED_EDIT`, `CORRECTION`, `RULES_UPDATE`,
  `ROLLBACK`, `PROFILE_UPDATE` (check-in profile changes, local only; scope names the changed fields, never their
  values), `REFIT` (2.22 step 4: cautions, effort, rest and ranges brought to the updated profile or changed inputs)
  and `BODYWEIGHT_UPDATE`. An item that adds or removes a session's managed exercise also covers that session's
  `agreedCount` path; an adopted pasted routine note is an `ADOPTED_EDIT` covering `userRoutineLines`, and an adopted
  app edit (the sync design's 2.4) is an `ADOPTED_EDIT` covering the paths it changed, a slot's `restSource` included
  when it adopts a rest or an ungroup gives the plan's rest, and its `supersetSource` when it adopts a superset change
  (`DESIGN.md` 6c). The preview's per-exercise lines (old → new, with the reason) come from the
  changelog.
- **Diff**: JSON-pointer operations `{op: add | remove | replace, path, from, to}` between the parent's and the
  candidate's prescription parts, sorted by path. Collections are keyed by stable ids (sessions by key, slots by slot
  key, tracks by track id); where the plan-file schema uses arrays, elements are matched by their key. `applyDiff(parent,
  diff)` must reproduce the candidate (checked on write). The diff backs the "show me everything" view and is computed
  on demand, not stored.
- **No-silent-change invariant**: every diff path under `/tracks/*/rx`, `/sessions` or `/overlays` must be covered,
  by prefix, by some changelog item's `paths`; otherwise the candidate is rejected as an engine bug (E17). The run
  checks two diffs against the head: the candidate's, against every item of the version; and the sync's rebased plan's,
  against the items of the rebase steps alone (2.16 steps 1 and 2): `ADOPTED_EDIT` for an adopted app edit and
  `CORRECTION` for an easier repair of a processed workout that was deleted or amended (2.20), whose re-decided track
  the rebase writes. No later item (a decision, an option) may explain a change the rebase made (Stage 7 audit
  R-09-001, R-09-010, R-09-015: with only `ADOPTED_EDIT` counted there, a deleted or amended workout ended the run
  with `SILENT_CHANGE`).

### 2.18 Write planning: retire, reuse, un-retire

A pure function from the head, the candidate and the routines a fresh GET reports deleted gives the journal entries
(the sync design's apply, its 2.6, performs and verifies them):

1. A candidate session bound to an active head routine: PUT when its rendered payload differs from what was last pushed
   (the sync design's `needWrite`).
2. A candidate session without an active routine: un-retire the retired routine of the same session key (PUT with the
   candidate's title and content); otherwise reuse a routine that leaves the plan in this apply, or else a retired
   routine of this plan (most recently retired first), by a PUT with the new title and content; otherwise POST, a
   permanent object that needs its own consent in the preview (H-LM-1).
3. A head session absent from the candidate whose routine was not reused: retire it with a PUT titled
   `RETIRED - <old title>`, in the same folder, with the last pushed exercises (no structural change that could fail)
   and the routine note "Retired by recalculate-plan. Delete this routine in the Hevy app." It is recorded in
   `hevy.retired[routineId] = {formerKey, title, retiredIn}`, and the summary tells the user to delete it in the app
   (§9; no delete endpoint, H-LM-1). Folders cannot be renamed (H-RT-8), so the folder title carries no version number.

Order: content, un-retire and reuse PUTs in session order, then POSTs, then retire PUTs last, so an interrupted apply
never leaves the user without a routine to train from. Every PUT sends the complete routine through the request
allow-list (H-RT-7: `rep_range` omitted on unranged sets, never null; ranged sets with `reps: null`, H-APP-7; the
routine-level note re-sent from the plan file, H-RT-9, D-016). Exercise notes go through the §8 merge, so text the
user added is never overwritten, and each is measured against `notes.hardCapChars` as the merge writes it
(`DESIGN.md` 4.12 `written`, 10.2), at recalculation, at rollback and at a rebuild (2.21) alike: the preview reads the
routines it updates. Writes are paced under 20 PUTs per 5 minutes (H-ACC-2). On a free account (H-LM-4) a
retired routine still counts toward the 4-routine cap: reuse comes first, and the validator blocks a plan that would
need a POST beyond the cap. Workouts later logged from a retired routine still match through the version that bound
that routine id at their `start_time`, and the summary repeats the delete reminder.

### 2.19 Rollback

`rollback --to vK [--scope all|structure|loads] [--track <id>]` runs after a fresh sync and builds a preview that is
applied like any other run:

1. **Target**: any committed version (the default list shows `prescription` versions).
2. **Candidate**: the target's prescription part, then from the head: the profile, injuries, equipment, time cap, Hevy
   bindings (folder, session-to-routine map, retired map), snoozes, and every `PAIN_HOLD` with its overlay for tracks
   present in the candidate. Easy-week overlays end; no other temporary state survives a rollback. Every track present
   in both keeps the head's `lastExposureAt` and `reentryAt`, the dates its gap is measured from (2.15), in every scope
   and whether or not the head holds a ceiling: workouts logged since the target stay evidence for gaps (step 6), so
   neither a gap the head already discounted nor training the head already saw is measured again from the target's
   older dates. A track with a re-entry ceiling in the head also keeps that ceiling, and its load is the lower of the
   target's and the head's: a layoff happened, whatever the version. Counters reset, so every track starts a new block;
   open proposals are cleared, and `STALLED` and `SKIP_REVIEW` become `PROGRESSING`.
3. **Scopes**: `structure` takes sessions, slots and tracks from the target, and loads and targets from the head for
   tracks present in both. `loads` takes the structure from the head, and loads and targets from the target for tracks
   present in both; `--track` limits it to one track ("undo that load change").
4. **Validator** against the current profile and inputs. The candidate first gets 2.22's re-fit (step 4) for them,
   shown as `REFIT` items, so a tuned rules file or a new database release alone never blocks a rollback; the payload
   equality of step 7 then holds for every routine the re-fit left unchanged. A restored rest the user set
   (`restSource` `user`, `DESIGN.md` 6c) stays theirs, as at recalculation: the re-fit never changes it, apart from
   2.22 step 4's split rule, which runs first. Here the re-fit splits every restored pair that C17 rejects under the
   current profile and inputs with no accepted decision for its slots, a pair the user formed in the app
   (`supersetSource` `user`) included, because a rollback takes no answers and a split needs none, never changes the
   profile and is the safe direction (the preview lists it, and the user may pair the exercises again in the app); the
   split gives every member the plan's straight-set rest, so neither a member's 0 s nor its round rest becomes a
   straight-set rest to keep. When the
   current `rest.ranges` reject a user rest that is still a straight-set rest after that and no accepted
   `REST_OUTSIDE_RANGE` covers its slot, the rollback, which takes no
   answers, records that decision in the candidate's profile and lists it in the preview ("your rest from vK, kept"),
   so confirming the rollback accepts it (`DESIGN.md` C16, 16.4 #18), and a tuned `rest.ranges` alone never blocks it
   either; `--scope loads` keeps the head's rests and pairs instead (and the split rule applies to them the same
   way). A conflict the re-fit cannot settle (an
   exercise now excluded by a new injury, missing equipment, a shorter time cap, the free-account cap) blocks the
   rollback and lists fixes, because safety and hard constraints beat restoration (§1).
5. **Writes**: 2.18 (un-retire, PUT, reuse or POST with consent, retire).
6. **Preview**: every change as a `ROLLBACK` item; a flag on any restored load heavier than the head's for that track;
   and a line saying that workouts logged since `vK` stay consumed and are not re-applied (they remain evidence for
   e1RM history, gaps and plan signals).
7. The new version has `source: rollback` and `rollbackOf: vK`. The ledger, exposures and decisions are untouched. Its
   payloads equal version K's rendered payloads in every field except the routine note's version label, which names
   the new version (`noteVersion`, §8 "plan name and version", R-08-018); the rollback e2e test compares with that
   label normalised (R-09-095).

### 2.20 Corrections to consumed workouts

The sync design owns detecting amended and deleted workouts and repairing decisions (its 2.3.9): it re-runs `decide`
from the stored `stateBefore`, basis and context. An easier result is applied as a `CORRECTION` (previewed): the
rebase writes the re-decided track (its three-way merge with the head), and the run's `CORRECTION` item, which covers
the track's `rx`, explains that change in both no-silent-change diffs (2.17), so the run ends in an update whose
payloads hold the corrected prescription; a harder one is reported and left to the next session; a superseded
decision, or one made under other rules, is only reported.
This design guarantees what that needs: `decide` is pure and deterministic, records its `rulesVersion` and
`engineVersion`, and recomputes the same outcome from the same inputs (E18).

### 2.21 Rebuilding through build-plan

When build-plan finds a plan with the same name and the user chooses to replace it by updating its routines in place
(§7), the new build is a version with `source: rebuild` in the same history. Sessions map onto the existing routines
by key (2.18), and their exercise notes go through 2.18's merge with the user's text, so the build's preview
(`plan-preview`) reads those routines and measures every managed note against `notes.hardCapChars` (`written`,
`DESIGN.md` 4.12, 10.2): a user note near 10,000 characters is passed over for the STOP line, blocks the preview
(C26) or holds back its routine (C14's `NOTE_AT_CAP`), as at recalculation (a rebuild, like a rollback, records no
progression decision, so the held routine's new prescription is committed and the session is left pending a write,
the sync design's 2.7); tracks that continue unchanged (same
template, method and base range) keep their state; new tracks start at T1 or T2; a rollback across the rebuild works
like any other. Versioning it under a new name or renaming it creates a new plan and folder, a permanent create that
needs consent; build-plan's design owns that conversation.

### 2.22 Profile changes, changed inputs and requests

The check-in (§9) may report new or changed injuries, health answers, schedule, time, equipment, goals, experience or
focus, and may ask for swaps. They arrive in the answers file (4.5) as `profileChanges` (a partial profile: each
present field replaces that field whole and is validated against `schemas/profile.schema.json`) and `requests`.
Independently, the rules file, the database or the user's catalog may have changed since the head was validated (its
stamp records their versions and hashes, `DESIGN.md` section 9): a tuned `rest.ranges` or time model, a database
release that raises an entry's joint stress or clears `failure.lowRisk`, a built-in template Hevy archived. The run
handles both in §1's order and never lets them reach the validator unhandled. Every step runs in every run that builds
a candidate; with no profile change and unchanged inputs, steps 1 to 5 change nothing (no head slot fails the pool,
step 4 is skipped, and the validated head fails no check that these steps handle). Note lines are not theirs: the note
step evaluates `DESIGN.md` 10.6's triggers in every run that builds a candidate (2.16 step 10), so it also renders
again a SWAP line whose named swap's template left the catalog, which `inputsHash` does not cover, and a carried-over
HOW that this run's DO, PROGRESS or STOP line leaves no room for (`DESIGN.md` 10.2). Steps 3 and 4 act on the head's
own slots and values, never on what the user changed in the app and this run adopts (the sync design's 2.4 rebase):
an exercise swapped in or added is not swapped away, and an adopted value (a rest, a superset, a set type, a range or
a load) is not changed. Nor is a rest the user set in an earlier run, or a superset pair the user formed in the app in
an earlier run: the slot's `restSource` `user` and `supersetSource` `user` (`DESIGN.md` 6c, set by that run's rebase)
keep them theirs in every later run, so they are not the head's own values.
That is the user's intent (R-09-029), so the validator checks it at 2.16 step 10 and a failure becomes a `validator`
question (`DESIGN.md` section 9), also when a check-in change or changed input of this run is what makes it fail. There
are two exceptions, both in step 4: its load drop for added reserve, which starts from an adopted load, and its split
rule: when a pair splits, every member's rest served only the pair (the first member's 0 s, the last member's round
rest) and becomes the plan's straight-set rest, because the user never set a straight-set rest there to keep. The
fields no app edit can set (a slot's caution set and extra reserve, a track's effort targets) are always the engine's:
a swapped-in or added exercise gets them under `profile'` when its track is created (T1, T2). Steps 1 to 3 and 5 run
at 2.16 step 3, with this run's answers to `validator` and `injury-check` questions applied right after step 1 and
before steps 2, 3 and 5 (so a value an answer gave back to the plan is the plan's own there, an answer's decision is in
`profile'` for them, and no answer changes a field that `profileChanges` set, step 1), and step 6 at 2.16 step 5,
all before any progression decision; step 4 runs on the candidate after the decisions (2.16 step 10), so it adjusts
the progressed loads and no decision can undo it:

1. **Updated profile.** `profile' = head profile + profileChanges`; the engine re-derives `conservative`,
   `health.flag` and `health.clearance` (`DESIGN.md` 8.12) and records one `PROFILE_UPDATE` item (local only). When the
   change moves the volume band (a changed level, the returning flag, a medical reason added or ended; RETURN_TO_LEVEL
   likewise, 2.13), every accepted volume decision (`VOLUME_BELOW_FLOOR`, `VOLUME_ABOVE_CEILING`) recorded without its
   amount is dropped with it (named in the item's `decisionsDropped`): it would relax any shortfall of its muscle under
   the new band, so the validator and the generator report the muscle again and the user is asked again (Stage 6
   finding P5-06, the lead's rule). One with its amount covers only that amount and stays; `UNDO_CHANGE` puts the
   dropped ones back with the field. An option that lists a decision deeper than the one held for the same code and scope
   (a shortfall accepted at the build that the layout deepens) records the deeper amount on the run's day. This
   run's answers to `validator` and `injury-check` questions are applied to `profile'` right after this step (2.16
   step 3), and none changes a field that `profileChanges` set: "Keep my change" on `SUPERSET_DECLINED` sets
   `supersets` to `if_needed` only when this run's check-in did not set it to `no`; when it did, the answer records the
   decision for the user's pair alone and `supersets` stays `no`, so step 4 still splits the plan's own pairs and no
   restructure forms new ones (R-07-072; edge case 78); and no answer touches a field the derivation reads. The
   candidate's `plan.json` carries `profile'`, so every later run, rollback (2.19) and validation uses it. A pain report
   becomes a profile injury only through `profileChanges.injuries`: for a `new` pain the skill asks the interview's
   injury follow-up (where, which movements aggravate it, any professional restriction) and writes the full injury
   list; for `gone` it asks whether to remove the problem area.
2. **Pool.** The generator's pool (its 2.2) is recomputed for `profile'` and the current database, rules file and
   catalog resolution. Methods are re-evaluated (`methodFor`) only when experience or goals changed.
3. **Safety swaps (mandatory).** Every active slot of the head whose entry no longer passes the pool (injury tag or
   stress, health, equipment lost, must-exclude, ban, a template no longer available in the catalog, a database
   change) cannot stay (an exercise the user swapped in or added in the app in this run is asked about instead, above):
   the candidate already holds the recommended replacement, and a `SAFETY_SWAP` proposal lists the alternatives.
   Candidates, first passing wins: the entry's database swaps in order that pass the pool and are not already in the
   session, `joint_friendlier` ones first when the cause is an injury or a joint-stress change and
   `same_stimulus_other_equipment` or `home_minimal` first when it is equipment; then the slot's `alternatives`; then
   the best pool entry for the slot by the generator's selection key. With no candidate the slot is dropped (`DROP`, or
   `DROP_AND_REDISTRIBUTE` when the validator needs the volume elsewhere), and the session's `agreedCount` follows; a
   drop that would leave a session without a managed exercise goes to step 5 instead (C6). The new track takes its
   starting load from the strength module (T1 or T2) and its prescription from the generator's rule for the slot (its
   2.7: the method, the range by its rule for a `double` track, whose entry's own default is the base range when it
   overlaps the category's range in fewer than two rep counts, the effort, the rest), with the replaced track's
   working sets, as step 6's requested swap does; the changelog item is `SWAP` with reason `PROFILE_CHANGE`, or
   `INPUT_CHANGE` when a changed database, rules file or catalog caused it. The user may pick another listed option;
   "decline" and "defer" are not offered, because keeping the exercise would fail C1, C2, C3 or C4 (the preview says
   why in general words).
4. **Re-fit (automatic).** When the profile or an input changed since the plan was validated (its stamp no longer
   matches `profile'` and the current inputs as `stampMatches`, `DESIGN.md` 4.12, checks it: `inputsHash` of `profile'`
   and the current inputs against the stamp's `inputsSha256`, and every slot of the plan's own templates still resolving
   as stamped; the head's stamp here, the target version's in a rollback, 2.19 step 4; otherwise the step is skipped),
   every continuing managed slot and its track are brought to what the generator would give them under
   `profile'` and the current rules file and database (its 2.7; `DESIGN.md` 8.10 step 4), so the checks that depend on
   the profile and those inputs hold without a restructure:
   - `cautionIds` and `extraRir` from the entry's stress at each reported region (C2);
   - each effort target of the track (`base.effort` and `rx.effort`): the generator's effort for its method, category
     and entry under `profile'`, with the conservative, injury and health adjustments (C2, C3, C19); a set typed
     `failure` that C3 or C19 now forbids becomes `normal`;
   - the plan's own straight-set rests (`restSource` `plan`, `DESIGN.md` 6c) snapped into their class's `rest.ranges`
     on `rest.grid`, the members of a pair the plan formed (`supersetSource` `plan`) to C17's rests, and a pair the plan
     formed that C17 no longer allows split into straight sets (C16, C17); a pair the user formed in the app
     (`supersetSource` `user`) is never split or changed here, its members' rests included, in the run that adopts it or
     a later one, so one that C17 now rejects is the validator's question, whose "Put plan's back" splits it
     (`DESIGN.md` C17; edge case 78); a rest the user set (`restSource` `user`), in this run or an earlier one, is
     never changed, below, with one exception, the **split rule**, which every split follows (this sub-step's, that
     "Put plan's back", a rollback's, 2.19 step 4, and an ungroup in the app, the sync design's 2.4): a superset
     member's rest served the pair, not straight sets (the first member's is 0 by layout, H-APP-8; the last member's
     is the round rest `R`, each member's own rest less its partner's work and changeover and at least 60 s, the
     generator's 2.8, so usually below its class's range on a compound: 90 s on the Chest Press (Machine) of the
     generator's 6.11), so every member of a pair that splits gets the plan's straight-set rest for its class, whoever
     set its rest: its rest snapped into its class's `rest.ranges` on `rest.grid` as above, which is the range's low
     end for the first member's 0 s and for a round rest below the range (120 s on a compound under `[120, 180]`),
     with `restSource` `plan` and `supersetSource` `plan`, in the split's `REFIT` item (only an ungroup in the app
     keeps a rest the user changed in that same edit as theirs, the sync design's 2.4); a split therefore never raises
     C16's question or records `REST_OUTSIDE_RANGE` for a rest it set;
   - rep ranges clamped to C18's limits and the track's `repsCap`, `top(L)` recomputed, and loads put back on the
     current grid in the easier direction (C15, C18, C23);
   - where a lower RIR bound rose by `k`, the load drops by the shared relation at the same target `t`, as a range change
     re-anchors (2.12): `floor(L × (30 + t + rirOld) / (30 + t + rirOld + k))` on the grid, in the easier direction for
     assistance, so a new injury or health flag also lowers the load (R-06-103, R-10-053); a bound that fell keeps the
     load, which progression then builds on.
   A value the user changed in the app in this run (above) stays as adopted: the set-type, rest, superset, range and
   grid sub-steps never change it, so one that a check rejects reaches the validator's question (an adopted 90-second
   rest on a compound with `rest.ranges` `[120, 180]` is asked about, never snapped to 120 s; "Keep my change" records
   `REST_OUTSIDE_RANGE`, which later re-fits respect too). Only the load drop
   applies to an adopted load, computed from it, because no check would otherwise lower it (R-06-103, R-10-053) and it
   builds on the user's value rather than restoring the plan's (R-09-029). A rest stays the user's after the run that
   adopts it: the rebase marks its slot `restSource` `user` (the adopting version's `ADOPTED_EDIT` covers it, 2.17), and
   the rest sub-step skips it in every later re-fit, so a later check that rejects it is the validator's question too
   (`DESIGN.md` section 9). A bench rest the user set to 120 s while compound rests were `[120, 180]` was adopted with
   no question; when a tuned rules file sets `[150, 210]`, the re-fit leaves 120 s and the validator raises C16's
   `validator` question: "Keep my change" first, which records `REST_OUTSIDE_RANGE` and keeps 120 s, then "Put plan's
   back", which gives the re-fit's 150 s as the plan's (`restSource` `plan`, a `REFIT` item with `auto: false`;
   `DESIGN.md` C16, 16.4 #18; edge case 75). The source returns to `plan` only when the plan itself sets the rest: "Put
   plan's back" on a rest the user set in an earlier run (in the run that adopts an edit it restores the head's rest and
   source), an exercise the engine swaps in (steps 3 and 6), a restructure option (step 5), the split rule above for
   every member of a pair that splits, or a rollback to a version in which the rest was the plan's (2.19). The split
   rule covers every way a member holds a `user` rest: the user swapped that member in the app (its rest, 0 s or the
   round rest, is taken from `C` as the user's, the sync design's 2.4) or set its timer while the pair stood; a later
   split (supersets "no" at the check-in, a tuned superset rule or a database release that C17 then rejects, a safety
   swap whose replacement competes with its partner, or "Put plan's back" on a pair the user formed) gives it its
   class's plan rest, with no C16 question and no `REST_OUTSIDE_RANGE` (edge cases 76 and 78).
   It is idempotent: a re-fitted plan re-fits to itself. Each changed track gets one `REFIT` item (`auto: true`) whose
   `paths` cover `/tracks/<id>/rx` and `/tracks/<id>/base` and the changed slot fields
   (`/sessions/<i>/slots/<j>/cautionIds`, `extraRir`, `restSeconds`, `restSource` when the split rule changes it,
   `supersetGroup` and `supersetSource`), with reason `PROFILE_CHANGE` (the
   changed fields' names, never their values) or `INPUT_CHANGE` (the rules, database or catalog versions); the preview
   shows them, as "safer" when they add reserve or a caution. A "Put plan's back" answer on a rest the user set in an
   earlier run adds a `REFIT` item of its own (`auto: false`, with the reason that made the rest fail) covering that
   slot's `restSeconds` and `restSource`, and one on a pair the user formed in an earlier run a `REFIT` item (`auto:
   false`) covering both members' `supersetGroup`, `supersetSource`, `restSeconds` and `restSource`. The re-fit's
   caution changes reach the notes through
   `DESIGN.md` 10.6's triggers, which the note step evaluates for every managed note in every run that builds a
   candidate (2.16 step 10), whether or not this step runs: a HOW line whose caution set changed, a SWAP line one of
   whose named swaps no longer passes the pool, and a carried-over line that the note's budget (measured as written,
   `DESIGN.md` 10.2) or the current rules file's character rules no longer accept are rendered again; a named swap that
   another slot's swap, a move or a restructure brings into the session is no reason to rewrite the line (the preview
   counts it in `notesOutdated`, and the user may ask for `REFRESH_NOTES`).
5. **Restructure.** The generator (`GeneratorApi`) re-runs on `profile'` with every continuing slot that still passes
   the pool pinned to its session where the session kind allows it when (a) the check-in changes days per week, plan
   type, the time cap, exercises per session, goals, experience, focus or the conservative reasons (8.12: a medical
   reason switches to the beginner band with lower floors), or (b) the head, after step 3 and a trial of step 4's
   re-fit, would still fail a check under `profile'` and the current inputs on its own slots and values (C5 after a
   tuned time model; C6 when step 3 found no replacement for a session's last exercise; C7 to C12 or C21 after a
   database release; C8 under new bands; C20 after a lapsed Pro subscription); a check that only a value the user set
   fails (C16 on a rest the user set, C17 on a pair the user formed) is the validator's question, never a restructure.
   Once this run's answer has put the plan's back on such a value (2.16 step 3: the rest snapped into its range, the
   pair split by the split rule), it is the plan's own value, so the trial includes it, and a C5 breach it causes is
   case (b): a split costs the time the pair saved, and the plan's rest may be longer than the user's, either enough
   to take a session the generator filled to its budget past the cap (edge case 79). When the validator offers
   "Put plan's back" on a value the user set in an earlier run, the engine runs this trial with that answer, so the
   question says when the session would then be reshaped to fit (the sync design's 2.3.10).
   Tracks that continue unchanged
   (same template, method and base range) keep their state, as a rebuild does (2.21); new tracks start at T1 or T2. A
   shared track that the layout splits (one exercise given different set counts in two sessions, so the generator makes
   a track per count) continues on both sides: the split-off track takes the head track's progression state with the
   layout's set count and no pending proposal, every overlay covering the head track covers it too (the `RESTRUCTURE`
   item lists those overlays' paths), and the per-exercise diff reads it as the same exercise continuing ("C: 3 -> 2
   sets"), not one removed and one added (Stage 6 finding p7-local-only N2). Each
   option lays its slots out afresh, so their rests and pairs are the generator's (`restSource` and `supersetSource`
   `plan`), listed with the option. Each generated option of a restructure (this step's and 2.13's) lists the order
   changes its layout makes in `effect.reordered`: per active session whose key the layout keeps, the exercises both
   hold, in the plan's order (`from`, which holds any order the user set in the app and the sync adopted) and the
   layout's (`to`), when they differ; absent when it keeps every such order; the skill names the changes before
   acceptance (Stage 6 finding P5-07). An order the user set in the app and the sync adopted (APP_REORDER) is recorded
   with its provenance, the session's database entries in the user's order (`runtime.snoozes.APP_ORDER`, runtime
   state like the returning block's dates), while the plan keeps that order: an accepted layout that changes it, or a
   later app order, ends or replaces the record. A change that reverses at least two exercises of the user's own order
   carries `byUser: true`, so the skill names it as the user's own app change, and every restructure is asked with the
   recorded orders (`orders`, `DESIGN.md` 4.15 `GeneratorApi`) for the generator to keep where the layout allows (the
   generator's and the skill's parts are theirs).
   "Drop it" sticks (Stage 6 finding s1/F1): an exercise the user dropped from a session with the validator's or the
   injury check's "Drop it" (2.16 step 3; this run's and earlier runs', `runtime.snoozes.DROPPED_BY_ANSWER`, until the
   exercise is in that session again) is never put back in that session by a layout: every restructure is asked with
   them (`exclude`), and the profile it lays out under bans each one no continuing slot holds (the generator's input
   only, never the plan's profile).
   The result is a `PROFILE_RESTRUCTURE` proposal whose options are the generator's priced options (its 2.12),
   recommended first, and the candidate holds the recommended option. Further options:
   - `KEEP_CURRENT` ("Keep the current plan"), listed only when the current plan, re-fitted, passes the validator under
     `profile'` and the current inputs (more days or a longer cap, for example); then "decline" and "defer" are offered
     too and keep the current plan for this run (a decline snoozes the proposal like any plan proposal, 2.13; a
     deferral leaves it open);
   - `UNDO_CHANGE` ("Undo the change"), for the changed fields other than injuries, health answers and age (schedule,
     time, exercises per session, plan type, goals, experience, focus, equipment, lifestyle and the like): the
     candidate keeps the head's values for those fields and the current plan, and records no `PROFILE_UPDATE` for
     them; offered only when the current plan passes under that profile, and never for injuries, health answers or age,
     whose safety effects (steps 3 and 4) always apply;
   - `KEEP_AS_IS` ("Keep it as is"), only for a case (b) breach that the changed inputs alone cause: the run has no
     case (a) change, every check the re-fitted head fails under `profile'` and the current inputs on its own slots and
     values is `decision`-class (C5, C8 to C12, C21), and each of those failures (code and scope) also occurs when the
     same trial (step 3 and step 4's re-fit) runs under the head's own profile and the current inputs, so no profile
     change of this run (a new injury, a health flag, a shorter cap, lost equipment) is what breaks it. It records the
     accepted decision that relaxes exactly each failing check (`CAP_OVERRIDE` at the new estimate, a `VOLUME_*`
     decision per muscle), as the user may at build (`DESIGN.md` section 9). A breach that a profile change causes never
     gets it: a new medical reason's beginner band must lower the volume (R-10-053), and a reported shorter cap is met
     or undone (`UNDO_CHANGE`), never overridden.
   Otherwise "decline" and "defer" are not offered, because the current plan would fail a check under `profile'` or the
   current inputs; the preview says why in general words. When no generator option passes (C20 with four other
   routines already in the account), the preview fails with `VALIDATION_FAILED` naming C20 and the skill explains the
   free-account cap and offers local-only mode (`DESIGN.md` 11.8). Accepted options set each session's `agreedCount`.
6. **Swap requests** (`{kind: "SWAP", slot, reason: "pain" | "equipment" | "dislike" | "other", entryId?}`; R-09-042):
   with an `entryId` (the skill used `shortlist`) that entry is used when it passes the pool; otherwise the first
   candidate of step 3's order (joint-friendlier first for `pain`, and for `pain` only a candidate that is no harsher
   than the exercise, as `PAIN`'s `SWAP` takes, 2.12; `DESIGN.md` 8.1 change 122). For `pain` the requested entry, too,
   must be no harsher: one that is harsher changes nothing and gives `NO_ELIGIBLE_SWAP` with cause `harsher` (the
   user picked that exercise, so no other is put in its place; `shortlist --reason pain` lists only no-harsher
   candidates, so this follows only a pick from outside the list), and a slot outside the database, whose stress is
   unknown, has no pain swap (`NO_ELIGIBLE_SWAP`, cause `not_in_database`). The new track's starting load comes from the
   strength module and its prescription from step 3's rule; the item is `SWAP` with reason `USER_REQUEST` and the user's reason as a parameter, so the diff
   shows it. With no eligible candidate nothing changes and the preview carries `NO_ELIGIBLE_SWAP` with the cause, which
   the skill explains.
7. **Other requests:** `END_EASY_WEEK`, `REENTRY`, `APPLY_RULES` (a run that applies changed inputs now, though nothing
   else is new), `REFRESH_NOTES` (renders HOW and SWAP of every managed note again, `DESIGN.md` 10.6) and
   `RESTORE_ROUTINE_NOTE {session}` (drops the session's `userRoutineLines`, `DESIGN.md` 10.3).

Every option above is checked by the validator before it is offered (`validatorOk`), so the candidate that reaches
2.16 step 10 passes, by construction, every check that a check-in change or a changed input can break on the head's
own slots and values (C1 to C12, C14 to C21, C23, C25 and C26, the notes of C14 and C26 through the note step of 2.16
step 10, which renders and places them under the current inputs, `DESIGN.md` 10.2 and 10.6); what the user changed in
the app in this run, and a rest the user set or a pair the user formed in an earlier one, is the validator's to ask
about (above), and the answers are applied before these steps (2.16 step 3), so their consequences are checked here
too; a check-in that changes nothing is "nothing new".

**What confirming the preview accepts.** The safety swaps, the re-fit and the restructure option that the candidate
holds are the consequences of the user's own report or of changed inputs, not judgement changes the engine chose: the
preview lists each with its alternatives, the user may pick another listed option first, and confirming the preview
accepts the options shown. This is how `DESIGN.md` 4.15's rule "no judgement change without an accepted proposal"
reads for them; every other judgement change still waits for an explicit decision.

### 2.23 Carries (`short_distance_weight`, `weight_duration`)

A carry track prescribes a load per hand or implement and a distance (`rx.distanceM`, `short_distance_weight`) or a
duration (`rx.durationSec`, `weight_duration`), with no reps and no RIR (R-04-082). Per exposure: success = every
working set at the prescribed load (within `tol`) reaches the prescribed distance or duration; fail = the load or the
distance or duration fell short on any set. Decision over the run's usable exposures:

- the latest exposure succeeded: add `progression.carry.distanceStepM` (5 m) or `durationStepSec` (5 s); at the
  database cap (`distanceCapM` or `durationCapSec`) instead add one grid step of load (`harder(L)`) and reset the
  distance or duration to the base prescription (`LOAD_UP`); at the cap with no heavier load, `PROGRESS_BEYOND`;
- two consecutive fails: `LOAD_DOWN` as 2.7 (at least 10 % and one step), distance or duration unchanged;
- otherwise `HOLD`. Stall, skip, typo and overlay rules apply as for double progression (an overlay scales the load).

The DO line states sets and distance or duration ("DO: 3 x 40 m. Rest 1 min 30 s."), and, when the slot carries the
injury reserve (a reported region at stress 2 or more, `extraRir`), the reserve phrase that stands in for the RIR a
carry does not prescribe ("DO: 3 x 15 m. Rest 1 min. Keep every set short of your limit.", `DESIGN.md` 10.1 and 8.1
change 133); the PROGRESS line states the next step ("PROGRESS: all sets done -> add 5 m; at 60 m -> add 2.5 kg, back to 40 m."). `distance_duration` (running,
rowing) stays unplanned (D-015).

## 3. Parameters

All are rules-file keys. "Evidence-dependent" means **evidence-dependent: sourced in the rules file**: the default is a
placeholder until the evidence registry supplies a cited value. "Engineering" means a build choice (§2: exact
thresholds are ours to choose and document).

| Name | Default | Unit | Class | Rationale |
| --- | --- | --- | --- | --- |
| `progression.e1rm` | `L × (30 + reps + RIR) / 30` | formula | evidence-dependent: sourced in the rules file | Shared with the strength module ("one formula, used both ways") |
| `progression.loadUpSteps` | 1 | grid steps | engineering | §9 "the smallest load step" |
| `progression.targetAfterLoadUp` | `lo` | reps | engineering | §8 "restart at 8"; makes batching invariance exact |
| `progression.belowToReduce` | 2 | consecutive exposures | brief (§9 "consecutive sessions") | The smallest count that is "consecutive" (§9) |
| `progression.loadDownBp` | 9000 (and at least 1 step) | bp | evidence-dependent: sourced in the rules file | §9 "reduce the load" |
| `progression.lighterToFollow` | 2 | consecutive exposures | evidence-dependent: sourced in the rules file | One bad day must not drop the plan |
| `progression.typoBand` | above `max(up(ref, 2), ref × 1.30)` or below `ref × 0.50` | load | engineering | Catches 600 for 60 without blocking normal self-progression |
| `progression.minUsableShare` | 0.5 (an exposure needs `ceil(n × 0.5)` evaluated sets) | share | engineering | Fewer sets is no evidence |
| `progression.repsCap` | per rep class (`DESIGN.md` 6a): compound 15 (`reps_only` included), isolation of a large muscle 15, small isolation 30; never above the validator's C18 limit for the class | reps | evidence-dependent: sourced in the rules file | §6 load and reps ("mostly 5 to 15 reps, up to 30 for small isolation exercises"; R-06-019) |
| `progression.widenRir` | `rirMin` (the target's harder end) | rule | engineering | The harder end of the target, so the top is not overstated |
| `effort.rir` | failure set 0; else `floor(10 − RPE)`; RPE 6 as 4 | RIR | platform fact (H-RD-10, PLATFORM-FACTS 4.4) | Same reading as the strength module: the low end of each of Hevy's RPE bands, a recorded reading of R-07-094 (`DESIGN.md` 16.4); for an integer target `k`, `floor(x) < k` exactly when `x < k`, so effort checks are the same either way |
| `effort.dropoffHard` | fall of at least 2 reps and 25 % of the first set, read as at most 1 RIR, gating only when `rirMin ≥ 2` | reps, bp | evidence-dependent: sourced in the rules file | No validated mapping found (open question 2); gate only |
| `effort.checkinTooHard` | non-RPE exposures of the run count as harder than the target | flag | engineering | §9 "infer effort … from the check-in" |
| `linear.steps` (`progression.linear.stepsLowerBody`, `stepsOther`) | 1 and 1 | grid steps | evidence-dependent: sourced in the rules file | Simple linear loading for true beginners (§6) by the smallest step (§5 gradual progression; R-05-065, R-06-055); a larger lower-body step needs cited evidence and a recorded deviation |
| `linear.failsToReset` | 2 | consecutive exposures | evidence-dependent: sourced in the rules file | |
| `linear.resetBp` | 9000 (and at least 1 step) | bp | evidence-dependent: sourced in the rules file | |
| `linear.resetsToStall` | 2 | resets | engineering | Then propose double progression |
| back-off load | the top load moved by the shared relation to the middle of the back-off range and effort (2.9); no rules key (the former `backoffBp` is retired) | — | engineering | Keeps every back-off set at its effort target whatever the top set's target; the range and effort come from `rx.topBackoff` |
| `topset.e1rmWindow` | 3, median (lower middle of 2) | exposures | engineering | Absorbs one unusual day |
| `topset.clamp` | 2 grid steps down, 1 up per run | grid steps | engineering | Safety limit on autoregulation |
| `duration.step` | 5 | seconds | engineering | Holds progress in small steps up to the database cap |
| `progression.carry` | distance step 5 m, duration step 5 s; load after the database cap | m, s | evidence-dependent: sourced in the rules file | Carries progress by distance or time (R-04-082), then load (2.23) |
| `stall.exposures` | 3 (4 when goals include lean) | exposures | evidence-dependent: sourced in the rules file | §9 "stalled for several sessions" |
| `stall.minSpanDays` | 14 | days | engineering | Three sessions in one week can be one bad week |
| `stall.repeatedReductions` | 2 within the last 6 exposures | load drops | engineering | A fatigue sign |
| `stall.ranking` | table in 2.12; its thresholds are `progression.stallRanking` (2 harder exposures, within 2 reps of the cap, band position 0.5) | rules | evidence-dependent: sourced in the rules file | One change per stall (§9) |
| `stall.variationAfterWeeks` | 12 | weeks | engineering | §6: advanced lifters get more variation |
| `stall.snoozeExposures` | 3 | exposures | engineering | A stall that persists comes back |
| `rangeChange.bufferReps` | 1 | reps | engineering | The median set lands inside the new range (E6) |
| `ticked.askAfter` | 2 | consecutive placeholder exposures | engineering | PLATFORM-FACTS 4.4: ticked sets are weak evidence |
| `skip.streak` | 2 | consecutive routine sessions | engineering | §9 "repeatedly skipped" |
| `skip.snoozeDays` | 21 | days | engineering | |
| `calibration.askAfterRuns` | 2 | runs | engineering | |
| `plan.windowDays`, `plan.minAgeDays` | 28, 14 | days | engineering | Rolling window, no calendar weeks, no time-zone edges |
| `plan.broadDrop` | at least 3 eligible tracks, at least half regressing (latest `BELOW`, or e1RM below 95 % of the median of the previous `previousExposures` (3)), across at least 2 workouts | tracks, exposures, bp | evidence-dependent for the 95 %: sourced in the rules file; engineering for the counts | §9 "a broad drop in performance" |
| `plan.stalledShareForEasyWeek` | 0.40 | share | engineering | Many stalls at once point to fatigue |
| `easyWeek.effects` | sets × 0.5 (ceil, at least 1), effective load × 0.9 (the nearest grid value not harder, 2.2), RIR + 2 (capped at `effort.rirCap`, 4, at both ends), target `lo`, same exercises and frequency | factors | evidence-dependent: sourced in the rules file | §6 "Recovery" |
| `easyWeek.expires` | `daysPerWeek` plan sessions, or 7 days | sessions, days | evidence-dependent: sourced in the rules file | About one microcycle |
| `easyWeek.plannedEveryWeeks` | 6 (intermediate and advanced) | weeks | evidence-dependent: sourced in the rules file | §6 "roughly every 4 to 8 weeks" |
| `easyWeek.minGapDays` | 14 | days | evidence-dependent: sourced in the rules file | Avoids back-to-back easy weeks |
| `pain.reduction` | effective load × 0.8 (rounded in the easier direction, 2.2), sets unchanged, RIR + 2 (capped at `effort.rirCap`) | factors | evidence-dependent: sourced in the rules file | §6 "Injuries": lower the loads, keep training |
| `buildBack.steps` (`progression.buildBackSteps`) | 1 per `LOAD_UP` below a re-entry ceiling, capped at it | grid steps | evidence-dependent: sourced in the rules file | Re-entry build-back; the smallest step (§9 "add the smallest load step", R-09-052) until evidence supports more |
| pain build-back share (`decide.mjs` `PAIN_BUILD_BACK_SHARE_BP`) | 5000 bp: half the remaining gap per `LOAD_UP` below a pain build-back's ceiling, at least one grid step, never above it | basis points | the owner's decision (D-096 (2)), not a tuned value | Replaces the one-step rule after a pain hold (2.14); a rules key for it waits on the rules file's owner |
| `reentry.discount` | the strength module's `gapDiscount` | fraction | evidence-dependent: sourced in the rules file (owned by the strength design) | §6 "restart below previous loads", §7 "discount for a long gap" |
| `reentry.ceilingMaxDays` | 28 | days | evidence-dependent: sourced in the rules file | A stale ceiling stops guiding the build-back; the same four weeks of use before `RETURN_TO_LEVEL` is offered (2.13), the outer end of a two-to-four-week re-entry block |
| `adherence.threshold` (`signals.adherence`) | below 0.75 with at least 2 missed, outside the window's longest break (2.13) | share, sessions | evidence-dependent: sourced in the rules file | §9 "missed sessions": when to propose fewer days |
| `signals.planSessionOverlap` | 0.5 (Jaccard) | share | engineering | A workout started outside the routine still counts as a plan session |
| `timeCap.tolerance` | over the cap × 1.10 in at least half of the last 6 sessions (at least 3); longer than 3 × the cap ignored | factor, share | engineering | The cap is a hard constraint (§6 "Time budget") |
| `volumeUp.increment` | +1 weekly set per focus muscle, at most 2 muscles per proposal | sets | evidence-dependent: sourced in the rules file | §9 "within the rule limits" |
| `volumeUp.gates` | adherence 0.90, regressing at most 0.10, progress 0.50, recovery "good", cooldown 21 days | shares, days | engineering | Only when going well and recovering well |
| `proposals.maxPlanPerRun`, `maxTrackPerRun`, `planSnoozeDays`, `worsenShare` | 1 (plus pain, re-entry, safety swaps and profile restructures), 3 (plus every pain item), 14, 0.20 | count, days, share | engineering | Keeps the check-in short (§9); a worsening signal returns early |
| `versions.retirePrefix` | `RETIRED - ` | text | platform fact (H-RT-8, H-LM-1) | No delete endpoint, folders cannot be renamed |
| `writes.pacing` | at most 20 PUTs per 5 minutes | requests | platform fact (H-ACC-2) | |

## 4. Data structures

The plan-file schema merges these shapes with the sync design's (its 4.3); values are synthetic.

### 4.1 Track (the `stateBefore` and `stateAfter` of a decision)

```json
{
  "trackId": "tr-79D0BB3A-1", "slots": ["A1", "C2"], "templateId": "79D0BB3A", "templateType": "weight_reps",
  "unit": "kg", "method": "double", "role": "main", "unilateral": false, "confidence": "high",
  "state": "PROGRESSING", "stateSince": 7,
  "base": { "sets": 3, "repRange": [8, 12], "effort": { "rirMin": 1, "rirMax": 2 } },
  "rx": { "load": 6250, "sets": 3, "repRange": [8, 12], "target": 8, "effort": { "rirMin": 1, "rirMax": 2 },
          "topSet": null, "backoff": null },
  "grid": { "kind": "linear", "base": 2000, "step": 250, "max": null },
  "repsCap": 15,
  "ceiling": null, "reentryAt": null,
  "counters": { "belowStreak": 0, "lighterStreak": 0, "failStreak": 0, "resets": 0, "noProgress": 0,
                "noProgressSince": null, "placeholderStreak": 0, "skipStreak": 0, "calibrationRuns": 0,
                "loadDowns": [] },
  "blockBest": { "load": 6000, "sum": 36 },
  "e1rmRecent": [],
  "lastAnchor": 6000, "lastExposureAt": "2026-11-17T17:05:12+00:00",
  "pending": null, "snooze": null, "remediesTried": []
}
```

Other methods: linear `"rx": {"repRange": [5, 5], …}` with `"linearSteps": 1`; top set
`"topSet": {"repRange": [3, 5], "target": 4}, "backoff": {"sets": 3, "repRange": [5, 6], "load": 16250}` with
`rx.load` as the top-set load (here 17500: floor(17500 × 71 / 76) = 16348 gives 162.5 kg on BAR, 2.9); bodyweight
types carry `"bodyweight": 8000` from the profile. `grid.kind` `list`
carries `"loads": [200, 400, …]`.

### 4.2 Decision result (`decide(stateBefore, exposures, context, rules)`)

```json
{
  "outcome": { "kind": "LOAD_UP", "load": 6500, "target": 8, "repRange": [8, 12], "sets": 3 },
  "stateAfter": { "$comment": "a track as in 4.1" },
  "rule": "progression.double.loadUp",
  "reason": { "code": "ALL_SETS_AT_TOP", "params": { "top": 12, "sets": 3, "basis": ["w-201@A1"] } },
  "proposals": [], "questions": [], "observations": [],
  "rulesVersion": "2026.12.0", "engineVersion": "1.0.0"
}
```

### 4.3 Overlay and plan state

```json
{
  "overlays": {
    "ov-0003": { "kind": "EASY_WEEK", "scope": "plan", "effects": { "setsBp": 5000, "loadBp": 9000, "rirAdd": 2 },
                 "expires": { "sessions": 3, "days": 7 }, "progress": { "sessions": 1 },
                 "appliedIn": 13, "appliedAt": "2026-11-21T10:00:00Z",
                 "reason": { "code": "BROAD_DROP", "params": { "regressing": 3, "eligible": 5 } } },
    "ov-0004": { "kind": "PAIN_REDUCTION", "scope": { "tracks": ["tr-7B8D84E8-1"] },
                 "effects": { "setsBp": 10000, "loadBp": 8000, "rirAdd": 2 }, "expires": null,
                 "progress": { "sessions": 0 }, "appliedIn": 13, "appliedAt": "2026-11-21T10:00:00Z",
                 "reason": { "code": "PAIN_REPORTED", "params": { "checkinVersion": 13 } } }
  },
  "$comment": "a set cut (VOLUME_DOWN) reads { kind: VOLUME_DOWN, scope: { tracks: [...] }, effects: { setsBp: 10000, loadBp: 10000, rirAdd: 0, setsLess: 1 }, expires: { sessions: 3, days: 7 }, ... }",
  "plan": { "state": "EASY_WEEK", "lastEasyWeekEnd": "2026-10-03T09:00:00Z", "lastVolumeChange": null,
            "pending": [], "snoozes": {}, "overlayHistory": [] }
}
```

The pain region and its details stay in the local plan file (§10); nothing personal reaches Hevy (D-012).

### 4.4 Proposal and question

```json
{
  "proposalId": "pr-cf7d4ebce70d", "kind": "STALL", "scope": { "trackId": "tr-6A6C31A5-1" },
  "trigger": { "since": "p1" }, "status": "open", "openedIn": 12,
  "reason": { "code": "NO_PROGRESS", "params": { "exposures": 3, "spanDays": 14 } },
  "options": [
    { "id": "CHANGE_REP_RANGE", "effect": { "repRange": [10, 15], "baseRange": [10, 15], "load": 5000, "target": 10 }, "validatorOk": true },
    { "id": "SWAP_VARIATION", "effect": { "templateId": "473CF5B8" }, "validatorOk": true },
    { "id": "SET_COUNT", "effect": { "sets": 4 }, "validatorOk": false, "blockedBy": "TIME_CAP" }
  ],
  "recommended": "CHANGE_REP_RANGE"
}
```

```json
{ "questionId": "q-3f09a1c2", "kind": "TICKED_DEFAULTS", "scope": { "trackId": "tr-6A6C31A5-1" },
  "options": ["REAL_REPS", "TICKED"], "default": "REAL_REPS" }
```

Question ids follow the proposal id rule with the prefix `q-`. A range option's `repRange` is the range shown at its
load from the next session on and `baseRange` the base range it sets (2.12); on the 50 kg cable pulldown the two agree,
while on a coarse dumbbell grid the shown top is wider.

### 4.5 Check-in and answers (the fields this design reads)

```json
{
  "checkin": {
    "pain": [ { "region": "shoulder", "status": "new", "quality": "mild", "exercises": ["7B8D84E8"] } ],
    "recovery": "ok", "sessionsFelt": "about_right", "bodyWeightTrend": "skipped"
  },
  "profileChanges": { "sessionCapMin": 45 },
  "decisions": { "pr-cf7d4ebce70d": { "action": "accept", "option": "CHANGE_REP_RANGE" } },
  "answers": { "q-3f09a1c2": "REAL_REPS" },
  "requests": [ { "kind": "END_EASY_WEEK" }, { "kind": "SWAP", "slot": "B2", "reason": "pain" } ]
}
```

`pain[].status` is `new`, `same`, `better`, `gone` or `worse`; `quality` is `mild`, `sharp`, `increasing` or
`lingering`; `recovery` is `good`, `ok`, `poor` or `skipped`; `sessionsFelt` is `too_easy`, `about_right`, `too_hard` or
`skipped`; `bodyWeightTrend` is `down`, `flat`, `up` or `skipped`. `profileChanges` is a partial profile: each present
field (`schedule`, `sessionCapMin`, `exercisesPerSession`, `equipment`, `goals`, `experience`, `focus`, `planType`,
`customSessions`, `injuries`, `health`, `population`, `lifestyle`, `supersets`, `warmupSets`, `preferences`) replaces
that profile field whole (2.22); this run's answers to `validator` questions are applied after it (2.16 step 3) and
never change a field it sets, so with `supersets` `no` in `profileChanges`, "Keep my change" on `SUPERSET_DECLINED`
keeps the user's pair and leaves `supersets` at `no` in every re-run of the preview. `action` is `accept`, `decline`
or `defer`; decline and defer are not offered for a `SAFETY_SWAP`, nor for a `PROFILE_RESTRUCTURE` unless it lists
`KEEP_CURRENT` (2.22 step 5), whose other option ids are the generator's options, `UNDO_CHANGE` and `KEEP_AS_IS`.
Requests: `END_EASY_WEEK`, `REENTRY`, `APPLY_RULES`, `REFRESH_NOTES`, `RESTORE_ROUTINE_NOTE {session}` and `SWAP
{slot, reason, entryId?}` (2.22).

### 4.6 Version header and changelog (fields this design adds to `plan.json`)

```json
{
  "version": 8, "parentVersion": 7, "kind": "prescription", "source": "recalc", "rollbackOf": null,
  "createdAt": "2026-11-21T09:00:00Z", "appliedAt": "2026-11-21T09:03:12Z",
  "contentHash": "sha256:9c1e…", "parentHash": "sha256:5d20…",
  "changelog": [
    { "id": "c1", "kind": "LOAD_UP", "scope": { "trackId": "tr-79D0BB3A-1", "slots": ["A1", "C2"] },
      "paths": ["/tracks/tr-79D0BB3A-1/rx"],
      "from": { "load": 6000, "target": 11 }, "to": { "load": 6250, "target": 8 },
      "reason": { "code": "ALL_SETS_AT_TOP", "params": { "top": 12, "sets": 3 } },
      "rule": "progression.double.loadUp", "auto": true }
  ],
  "hevy": {
    "folderId": 4242,
    "retired": { "33333333-3333-4333-8333-333333333333": { "formerKey": "C", "title": "RETIRED - C - Full Body", "retiredIn": 6 } }
  }
}
```

### 4.7 Write plan (journal entries handed to the sync design's apply)

```json
[
  { "op": "PUT", "kind": "content", "session": "B", "routineId": "r-b" },
  { "op": "PUT", "kind": "unretire", "session": "C", "routineId": "r-c" },
  { "op": "POST", "kind": "create", "session": "D", "consent": true },
  { "op": "PUT", "kind": "retire", "session": "E", "routineId": "r-e", "title": "RETIRED - E - Full Body" }
]
```

### 4.8 Preview lines (engine to skill)

```json
{
  "changes": [ { "id": "c1", "kind": "LOAD_UP", "trackId": "tr-79D0BB3A-1",
                 "from": { "load": 6000, "target": 11, "repRange": [8, 12] },
                 "to": { "load": 6250, "target": 8, "repRange": [8, 12] }, "reason": "ALL_SETS_AT_TOP" } ],
  "proposals": ["pr-cf7d4ebce70d"], "questions": [], "suggestions": [ { "code": "PLANNED_EASY_WEEK_DUE" } ],
  "writes": [ { "op": "PUT", "kind": "content", "session": "A" } ],
  "next": { "tr-79D0BB3A-1": { "allSetsAt": 12, "load": 6500, "restartAt": 8 } }
}
```

Loads are in C; the reporting layer formats them in the user's unit. `next` gives the notes renderer the real next step
for the PROGRESS line (§8).

While a track's load is empty (week one's find-your-working-weight, or a local-only plan) on a grid of two or more
loads, `next` is `{allSetsAt, load: null, restartAt, step: {min, max}}`: no next load, but the step in C that a step up
adds from any grid load (`progression.loadUpSteps` grid loads, or the linear steps); `min` equals `max` on an evenly
spaced grid and they differ on an uneven list (kettlebells 4, 6, 8, 12 kg: 2 to 4 kg); `allSetsAt` and `restartAt` are
null for a hold or a carry. It is null without a grid or on a grid with a single load (R-08-012, R-08-013; `nextStep`).

## 5. Edge cases

| # | Case | Handling |
| --- | --- | --- |
| 1 | Re-run with nothing new | Sync design 2.8: "nothing new", no version, no write, at any `runAt`. |
| 2 | Two previews from identical inputs | Byte-identical: pure core, canonical JSON, sorted iteration, integer loads. |
| 3 | New workouts that change nothing (cardio only, unplanned exercises) | A `state` version records them, with no Hevy write; the preview says the plan is unchanged. |
| 4 | Duplicate or overlapping feed events | The sync design dedupes; exposures are consumed at most once (its I1). |
| 5 | A consumed workout edited or deleted | 2.20: an easier corrected result is applied, a harder one is reported. |
| 6 | A workout logged late, performed under an older prescription that differs from the head's | Evidence only (an identical earlier prescription counts normally). |
| 7 | No `routine_id` (H-RD-9) | Matched by template (sync design); no skips; counts as a plan session at 50 % overlap. |
| 8 | Workout from a retired routine | Matched through the version that bound that routine id; delete reminder. |
| 9 | Same template twice in a workout | One exposure; the second entry's sets are `extras`, and the anchor group filters by load. |
| 10 | One template on two tracks (heavy and light days) performed off-routine | Sync design fit order: the range containing the median reps, then the nearer midpoint. |
| 11 | Ramp-up sets typed `normal` | Outside the anchor group (a different load), so ignored. |
| 12 | A typo load (600 for 60) | Excluded by the typo band; `PROBABLE_TYPO` question. |
| 13 | Null weight on a loaded exercise | Unusable set; all null means `INCOMPLETE`; a calibrating track counts runs (T4). |
| 14 | Zero-rep or null-rep sets | Dropped (PLATFORM-FACTS 4.4). |
| 15 | Failure set, with or without RPE | 0 RIR (failure beats RPE). |
| 16 | RPE on some sets only | The lowest known RIR decides; drop-off is not used. |
| 17 | No RPE anywhere (H-RD-10) | Drop-off and check-in gates only; an observation suggests RPE tracking (H-APP-6). |
| 18 | Sets ticked without typing (H-APP-7) | Placeholders: no stall, no target raise; question after 2. |
| 19 | Linear sets ticked without typing | Indistinguishable from exactly `R` reps: counted as success (accepted risk; fails are typed because the number differs). The hand-over asks for real reps. |
| 20 | Unilateral sets logged left and right | Paired, keeping the lower reps of each pair. |
| 21 | Per-exercise unit differs from the account (kettlebell in kg for a pound user) | The track's grid uses the inferred unit (strength module). |
| 22 | A pound load stored with either factor (H-LM-2) | Converted to C in the display unit; `tol` absorbs the rest. |
| 23 | Heavier than prescribed | Adopted (`REBASED`, `USER_WENT_HEAVIER`) inside the typo band. |
| 24 | Lighter than prescribed | Once: the plan keeps its load. Twice in a row: followed. |
| 25 | Top of the range, then below it at the same load, in one run | `HOLD` (`CONTRADICTED`). |
| 26 | Fewer sets than prescribed | Partial: no load-up, no target raise, no stall count; `BELOW` still possible. |
| 27 | Bodyweight unknown for weighted or assisted work | `top = hi`, no widening; a scaled load (drop, overlay, discount) moves one grid step easier. |
| 28 | Smallest step too coarse even at the cap | `COARSE_STEP` proposal; no automatic jump. |
| 29 | Heaviest dumbbell reached | `PROGRESS_BEYOND` at the cap. |
| 30 | Lightest load reached and still below the range | `AT_MINIMUM_LOAD`. |
| 31 | Assistance reaches zero | `PROGRESS_BEYOND` with the unassisted template recommended. |
| 32 | Hevy rewrote routine values after a workout (H-APP-1, H-APP-9) | The sync design classifies it as automatic; the plan's targets stay and are re-sent. |
| 33 | Deliberate edit in the app (H-APP-3) | Adopted by the sync design; the track is pinned for the run (T17); a swap retires the track and creates one whose start comes from the strength module (4.4: swapped-in exercises arrive prefilled). |
| 34 | Routine deleted in the app | Sync design: offer to recreate, retire the session or not now; recreation is a POST with consent. |
| 35 | Free account at its 4 routines (H-LM-4) | Reuse retired routines; the validator blocks a POST beyond the cap. |
| 36 | 429, timeout or crash during apply | Sync design journal and recovery; never retry a write blindly. |
| 37 | Workouts logged between preview and apply | Sync design: the routine changed since the preview is skipped and reconciled next run. |
| 38 | `plan.json` hand-edited or corrupted | Hash mismatch: refuse and name the file; offer to restore the latest intact snapshot from `history/` (2.17). |
| 39 | Rules or database file changed, or a template archived | Nothing new on its own; the next run that builds a candidate (new workouts, check-in input or `APPLY_RULES`) applies it: `RULES_UPDATE` items for progression decisions, and 2.22's safety swaps, `REFIT` items (reason `INPUT_CHANGE`) and restructure for whatever the head no longer passes; never an engine error. |
| 40 | Two runs at once | The sync design's lock. |
| 41 | Rollback that breaks today's constraints | The validator blocks it and lists fixes. |
| 42 | Rollback during an easy week | The easy week ends; pain holds stay. |
| 43 | Rollback during re-entry | Loads capped at the head's, ceilings kept, and every track keeps the head's `lastExposureAt` and `reentryAt` (2.19 step 2). |
| 44 | Rollback to a routine the user deleted | Reuse a retired routine, else POST with consent. |
| 45 | Many proposals at once | Budgets; the rest wait with the same ids. |
| 46 | A declined proposal | Snoozed; it returns after the snooze or when the signal worsens. |
| 47 | The user never answers | Nothing applied; the same ids next run; deferred proposals stay open while automatic rules run. |
| 48 | Easy week expired by time with no workouts | A due temporary state: that run reverses it automatically (`OVERLAY_REVERSED`, shown in the preview). |
| 49 | Training at full loads during an easy week | Still evidence only; the user can end it early. |
| 50 | Running the skill in the middle of an easy week | A `state` version (overlay progress); rendered payloads unchanged, so no Hevy write (E10). |
| 51 | Pain persists or worsens | The reduction stays; "worse" recommends `SWAP` and the red-flag guidance. |
| 52 | Long break, skill run before training again | The sync reports `reentryDue`; the skill does not stop at "All good" but shows the `REENTRY` proposal from a preview of kind `none` (`DESIGN.md` 11.4 step 3); nothing changes without a yes. |
| 53 | The lifter returned and trained before running the skill | Per-track gaps; post-gap evidence beats the discount (E12). |
| 54 | A month of workouts in one run | One decision per track over all exposures (E9). |
| 55 | Clock skew (`runAt` before the head) | Time guards use `max(runAt, the head's createdAt)`. |
| 56 | A track swapped in the app while its stall proposal is open | The proposal is withdrawn with the retired track. |
| 57 | Rebuild through build-plan (replace in place) | A `rebuild` version (2.21). |
| 58 | Check-in reports a new or changed injury | 2.22: the profile is updated; slots that no longer pass the pool take a previewed safety swap (or drop); slots that still pass are re-fitted (the region's caution, more reserve, a matching load); pain overlays as T14; never an engine error. |
| 59 | Check-in reports fewer days, a shorter cap or lost equipment | 2.22. Fewer days or a shorter cap: the recommended restructure is in the candidate; "keep the current plan", with decline and defer, only when it still passes the validator; otherwise "undo the change" keeps the old values and plan; never "keep it as is", because the breach comes from the user's own change. Lost equipment: the safety swaps are in the candidate with their alternatives, and no undo, decline or defer (the plan must fit the equipment the user has); a restructure, with its "undo the change", follows only when a check still fails after the swaps (step 5 (b)). |
| 60 | A swap asked for with no eligible substitute | `NO_ELIGIBLE_SWAP`, nothing changes, and the skill says why. |
| 61 | Nothing new from Hevy, then the user reports pain | The sync wrote its run folder, so the check-in is a normal run on the same run id (2.16). |
| 62 | A light dumbbell press whose `need` passes 15 | Capped at 15 with `COARSE_STEP` (2.2, E4); the range never passes the validator's limit. |
| 63 | A top set at a light load | `top = hi` of the top-set range (2.9); no widening into a hypertrophy range. |
| 64 | Check-in reports a moderate knee injury while a kept squat loads the knee at stress 2 | The squat passes the pool and stays; the re-fit adds the knee caution and one more rep in reserve and lowers the load to match (`REFIT`); C2 passes. |
| 65 | A health flag or a minor's age reported at check-in on an intermediate plan | The re-fit raises every RIR lower bound to 2 and removes failure targets and sets (C3, C19); the new medical reason re-runs the generator in the beginner band with lower floors (`PROFILE_RESTRUCTURE` with neither `KEEP_CURRENT`, `KEEP_AS_IS`, `UNDO_CHANGE` nor decline: the volume above the medical band is caused by the profile change, R-10-053). |
| 66 | A tuned rules file (rest ranges, the time model), a database release (a raised joint stress, a cleared `failure.lowRisk`) or an archived built-in | The next candidate is re-fitted (`REFIT`, `INPUT_CHANGE`), swaps what no longer passes the pool, and turns a remaining C5 or C8 breach into a `PROFILE_RESTRUCTURE` with `KEEP_AS_IS`; a rest the user set that the new ranges reject is asked about instead (edge case 75); never an engine error. |
| 67 | Fewer days reported, then the user does not want the restructure | Decline is not offered (the current plan fails C25 under the new profile); `UNDO_CHANGE` keeps the old days and plan. |
| 68 | `REENTRY` accepted after "nothing new", then another run before training | The accepted tracks' gaps start at their `reentryAt`, so no discount is due: no `reentryDue`, no second offer, no stacked discount (2.15). |
| 69 | `REENTRY` accepted after "nothing new", then the lifter trains and runs the skill | The gap runs from `reentryAt` to the new exposure: no second discount, the pre-gap ceiling stays, and the period decision runs against the discounted load (E12). |
| 70 | An app edit outside the rules (a 90-second rest on a compound) in a run whose profile and inputs are unchanged | The re-fit is skipped and never touches adopted values; the validator raises a `validator` question for C16's range (`REST_OUTSIDE_RANGE`, `DESIGN.md` section 9): "Keep my change" records the decision, so the exercise stays managed, keeps progressing with "Rest 1 min 30 s." in its DO line, and later re-fits leave that rest alone; "Put plan's back" restores the plan's rest; no `REFIT` item, no engine error. |
| 71 | A named swap of a kept exercise's SWAP line enters the session (another slot's swap, an app swap, a move or a restructure) | The carried-over SWAP line stays as written and passes C14 (its swaps still pass the pool); the preview counts the slot in `notesOutdated` (`DESIGN.md` 10.6). |
| 72 | A catalog re-sync leaves only a template that a kept exercise's SWAP line names unavailable (profile, rules and database unchanged) | the head's stamp still matches (`stampMatches` checks only the plan's own templates, and `inputsHash` none), so the re-fit is skipped; the note step, which evaluates `DESIGN.md` 10.6's triggers in every run that builds a candidate, renders that SWAP line again from the current pool (2.16 step 10); C14 passes, no engine error. |
| 73 | This run's DO line grows (an overlay's phrase, such as " Lighter this week." or " Easier for now.") or a reorder or drop moves the STOP line onto a note whose HOW is carried over | The note is measured as written (`DESIGN.md` 10.2): the carried-over HOW stays while DO's and PROGRESS's short forms make it fit, and is otherwise rendered again at the lowest level that fits; a HOW the user rewrote or deleted in the app (`userOwned`) is not counted, so it is never rendered again for the budget and raises no `note-line` question; `placeStopLine` and C14 use the same lengths and `userOwned`; C14 passes, no engine error. |
| 74 | A rollback to a version from before a break, after the re-entry was built back (`CEILING_CLEARED`) | Every track keeps the head's `lastExposureAt` and `reentryAt` (2.19 step 2), so the next run measures the gap from the head's dates: a lift trained days before gets no `REENTRY` and no discount (E12's rollback variant). |
| 75 | A rest the user set in the app inside its range (bench at 120 s while compound rests are `[120, 180]`), adopted with no question in an earlier run (`restSource` `user`); then a tuned rules file sets `[150, 210]` | The re-fit leaves 120 s (2.22 step 4 never changes a rest the user set) and the validator raises C16's `validator` question, "Keep my change" first: kept, `REST_OUTSIDE_RANGE` is recorded for the slot and the rest stays 120 s in this and every later run; "Put plan's back" gives the re-fit's 150 s as the plan's (`restSource` `plan`, a `REFIT` item with `auto: false`). Under `[90, 150]` instead, 120 s stays with no question. A rollback to a version holding the 120 s rest, under `[150, 210]` with no decision for the slot, keeps 120 s and records the decision, listed in its preview (2.19 step 4). No engine error (`DESIGN.md` C16, 16.4 #18). |
| 76 | A pair the plan formed (`supersetSource` `plan`) of two compounds under `rest.ranges` compound `[120, 180]`: a row first with rest 0 and Chest Press (Machine) last with its round rest 90 s (the generator's 6.11, session A); the user swapped the row for another row in the app (rest 0, `restSource` `user`, adopted in an earlier run); then "no supersets" at the check-in | The re-fit splits the pair, and the split rule (2.22 step 4) gives each member its rest snapped into the compound range: the row 120 s and the chest press 120 s, both `restSource` `plan` and `supersetSource` `plan`, in the split's `REFIT` item, so no C16 question and no `REST_OUTSIDE_RANGE`. The same holds when the chest press is the member the user swapped in (its inherited 90 s, `restSource` `user`: 120 s) or whose timer the user set to 150 s while paired (150 s, now the plan's). A rollback that restores the pair while supersets are declined splits it by the same rule before it records any `REST_OUTSIDE_RANGE` (2.19 step 4). |
| 77 | A returning lifter (beginner band, conservative reason `returning`) trains the plan for four weeks | 28 days after the first apply, with adherence of at least 0.75, no broad drop, no pain, no easy week and no re-entry ceiling, `RETURN_TO_LEVEL` is offered (2.13): its options are the restructure under the profile without `returning`, so an intermediate gets the 10-20 band and the conservative positions end; declining keeps the plan and snoozes the proposal. Nothing ends the flag without the user's answer. |
| 78 | A pair the user formed in the app and adopted in an earlier run with no decision (`supersetSource` `user`): Lat Pulldown (Cable) first with its timer Off and Chest Press (Machine) last at 90 s; then a change that C17 rejects: a database release raises the chest press's `fatigue` to `high`, above `superset.maxFatigue`, or the check-in sets supersets to "no" | The re-fit leaves the pair (2.22 step 4), and the validator raises one `validator` question for it, listing every code it fails (`SUPERSET_HEAVY`, or `SUPERSET_DECLINED`; the sync design's 2.3.10), "Put plan's back" first: for the fatigue limit because it is a precaution about safety, for "no" because this run's check-in declined supersets. "Put plan's back" splits the pair by the split rule (both members 120 s, `restSource` and `supersetSource` `plan`, a `REFIT` item with `auto: false`); "Keep my change" records each listed code for the pair's `{session, slots}`, and later runs keep the pair; under this run's "no" that is all it does: `supersets` stays `no` (the check-in's decline is the user's word on the plan, R-07-072; the answer, applied to `profile'` after 2.22 step 1, changes no field that `profileChanges` set), so the re-fit still splits the plan's own pairs and no restructure forms new ones, while a pair adopted under a "no" of an earlier run, the user's newer word, also sets `supersets` to `if_needed` when kept (2.16 step 3). A pair the plan formed that C17 rejects is split by the re-fit in the same runs with no question, and a rollback that restores the user's pair under the same change splits it, since it takes no answers (2.19 step 4). The answer is applied in the run's next preview at 2.16 step 3, right after 2.22 step 1 and before 2.22 steps 2, 3 and 5 (step 5's trial included), and "Put plan's back" is priced when offered (edge case 79). No engine error. |
| 79 | The pair of edge case 78, both members 4 × 8-12 (45 s of work a set), in a session at its budget (the generator fills sessions to it: its 6.11 A takes 2,520 s under a 45-minute cap), and "Put plan's back" answered; or a rest the user set in an earlier run, 90 s on a four-set compound, that a tuned `rest.ranges` of `[150, 210]` rejects, answered the same way | Transitions aside, the pair takes 4 × (45 + 15) + 4 × 45 + 3 × 90 = 690 s and its members split at 120 s each take 2 × (4 × 45 + 3 × 120) = 1,080 s, 390 s more; the plan's 150 s rest adds 3 × 60 = 180 s (computed with `node`). Either takes the session past its budget. The question said so when it offered "Put plan's back" (priced by 2.22 step 5's trial), and the next preview applies the answer at 2.16 step 3, before that trial, so the split or the plan's rest is the plan's own value there and the trial's C5 breach is case (b): the candidate holds the recommended `PROFILE_RESTRUCTURE` option (the generator's priced options: fewer sets or exercises, supersets where the rules allow them, a longer cap; `KEEP_AS_IS` with `CAP_OVERRIDE` under its conditions), and every later step of the run sees the longer session. No engine error. |
| 80 | Two accepted options that each pass alone but not together: a `STALL`'s `SET_COUNT` +1 and `VOLUME_UP`'s extra set on two compounds of 8-12 in one session at 2,300 s under a 2,520 s budget, where each added set costs 45 + 120 = 165 s (the generator's 2.8 time model) | 2.16 step 9 applies them one at a time in the run's order of their proposals, the plan proposal before the track proposal: `VOLUME_UP`'s set gives 2,465 s and is applied; with it the `STALL`'s `SET_COUNT` +1 gives 2,630 s and fails C5 (computed with `node`), so it is not applied, and the `STALL` proposal stays open under the same id, listed again with `validatorOk: false` and `blockedBy` C5; the preview says so, the candidate passes the validator, and the user may choose again (a decline, or another option). Two extra sets that together pass C8's ceiling for one muscle are handled the same way. No engine error. |
| 81 | An option that passes before the re-fit and not after it: a tuned rules file sets compound `rest.ranges` to `[150, 210]` (edge case 75) while a session holds three 3-set compounds of 8-12 at the plan's 120 s (`restSource` `plan`) and two isolation exercises, 2,250 s under a 45-minute cap (budget 2,520 s), and a `STALL` on one of the compounds offers `SET_COUNT` +1 | 2.22 step 5's trial re-fits the head (the three rests to 150 s, 180 s more): 2,430 s, which fits, so there is no restructure. The option is checked when it is offered, on its own, on the candidate as step 10 builds it, re-fit included (2.12): the extra set costs 45 + 150 s there, 2,625 s, past the budget (before the re-fit it would cost 45 + 120 s, 2,415 s, which fits), so it is offered with `validatorOk: false` and `blockedBy` C5 and never applied, even when the answers file accepts it, and the `STALL` proposal stays open under the same id with its other options. Under a 48-minute cap (budget 2,700 s) instead, the same re-fitted session takes a `SET_COUNT` +1 on either of two compounds (2,625 s, each offered as passing) but not on both (2,820 s): 2.16 step 9 applies the first in its order and lists the second again with `validatorOk: false` and `blockedBy` C5, its proposal open under the same id (before the re-fit both would fit, 2,580 s). Times computed with `node` from the engine's time model (the re-fit adds 180 s, one compound set 165 s before it and 195 s after it). Step 10's re-fit gives a candidate that passes the validator. No engine error. |

## 6. Worked examples (synthetic; each becomes a unit test)

Grids, in the unit shown: **BAR** linear from 20 kg in 2.5 kg steps; **STACK** linear 5 to 100 kg in 5 kg steps;
**DB** list 2, 4, …, 30 kg per dumbbell; **LBDB** list 5, 10, …, 100 lb per dumbbell; **ASSIST** linear 0 to 50 kg
in 5 kg steps; **BELT** linear 0 to 40 kg in 2.5 kg steps. Rules are the section 3 defaults. Workouts have no RPE and
all sets are `normal` unless stated.

**E1. Top of the range: add the smallest step, restart at the bottom.**
Bench Press (Barbell) `79D0BB3A`, BAR, double, 3 × 8-12, RIR 1-2, `repsCap` 15; in force 60 kg, target 11.
Exposure 60 × 12, 12, 12.
`top(60)`: need = ceil((6250 × 39 − 6000 × 31) / 6000) = ceil(9.625) = 10, so top = 12. Every set reaches 12 and there
is no drop-off: `TOP`.
**Output:** `LOAD_UP` 60 → 62.5 kg, target 11 → 8, range 8-12 (`top(62.5)`: need 10, top 12), reason
`ALL_SETS_AT_TOP`. PROGRESS line data: all sets at 12 → 62.5 kg, restart at 8 (§8's example).

**E2. Within the range: raise the target; a weaker session holds but still counts as progress.**
In force 62.5 kg, target 8, `blockBest` (60 kg, 36 reps).
Run 1: 62.5 × 10, 9, 9 → `IN_RANGE`; weakest 9 ≥ 8 → **`REPS_UP` 8 → 10**. Heavier than the block best → improved,
`blockBest` (62.5, 28), `noProgress` 0.
Run 2: 62.5 × 11, 10, 9 → weakest 9 < 10 → **`HOLD` (`REPEAT`)**; total 30 > 28 → improved, `blockBest` (62.5, 30),
`noProgress` 0.

**E3. Below the range twice: reduce.**
Squat (Barbell) `D04AC939`, BAR, 3 × 6-10, RIR 1-3; in force 102.5 kg, target 6.
Run 1: 102.5 × 5, 5, 4 → `BELOW` (3 of 3 below 6) → **`HOLD` (`BELOW_ONCE`)**, `belowStreak` 1.
Run 2: 102.5 × 5, 4, 4 → trailing 1 plus carried 1 = 2 → **`LOAD_DOWN` 102.5 → 90 kg, target 6**:
min(floor(92.25) = 90, below(102.5) = 100) = 90. The grid floor makes the cut 12.2 %, because 92.5 is above 92.25.
Both workouts in one run give the same `LOAD_DOWN` to 90.

**E4. Widen before adding load; a step that is too coarse.**
Lateral Raise (Dumbbell) `422B08F1`, DB, 3 × 10-15, RIR 1-2, `repsCap` 30; in force 8 kg, target 15.
`top(8)`: need = ceil((1000 × 41 − 800 × 31) / 800) = ceil(20.25) = 21: range shown 10-21. `top(10)` = 19,
`top(12)` = 17, `top(20)` = 15.
Run: 8 × 15, 15, 15 → `IN_RANGE` (15 < 21) → **`REPS_UP` 15 → 16**.
Later: 8 × 21, 21, 21 → `TOP` → **`LOAD_UP` 8 → 10 kg, target 10, range 10-19**.
Coarse step: Incline Bench Press (Dumbbell) `07B38369`, DB, 3 × 8-12, RIR 1-2, a compound, so its cap is 15 (`repsCap`
15; 2.2), in force 6 kg: need = ceil((800 × 39 − 600 × 31) / 600) = 21 > 15, so top = 15 and the step is coarse
(`JUMP_TOO_LARGE`): range 8-15, which C18 accepts. 6 × 15, 15, 15 → `TOP` at a coarse load → **no load change;
`COARSE_STEP` proposal** (`SWAP_VARIATION`, `SET_COUNT` +1, `TAKE_THE_JUMP`). The same press at 7.5 kg on a 2.5 kg
dumbbell grid (6-10, RIR 1-2) gives need = ceil((1000 × 37 − 750 × 31) / 750) = 19 > 15, so 6-15 and `COARSE_STEP`,
never 6-19.

**E5. Effort without RPE, and how logged effort wins.** Bench, 60 kg, 8-12, target 12, `top(60)` = 12.

| Logged | Target RIR | Effort evidence | Outcome | Decision |
| --- | --- | --- | --- | --- |
| 12, 12, 12 | 2-3 | none | `TOP` | `LOAD_UP` → 62.5 |
| 16, 13, 12 | 2-3 | drop 4 = 25 % of 16, read as at most 1 RIR < 2 | `TOP_HARD` | `HOLD` (`CONSOLIDATE`) |
| 16, 13, 12 | 1-2 | same evidence; 1 is not below 1 | `TOP` | `LOAD_UP` |
| 14, 12, 12 | 1-2 | drop 2 = 14.3 % < 25 % | `TOP` | `LOAD_UP` |
| 12, 12, 12, last set `failure` | 1-2 | 0 RIR < 1 | `TOP_HARD` | `HOLD` |
| 12, 12, 12, last set `failure` at RPE 9 | 1-2 | failure beats RPE: 0 RIR | `TOP_HARD` | `HOLD` |
| 12, 12, 12 at RPE 8, 8.5, 9 | 1-2 | RIR 2, 1, 1; lowest 1, not below 1 | `TOP` | `LOAD_UP` |
| 12, 12, 12 at RPE 8, 8.5, 9 | 2-3 | lowest 1 < 2 | `TOP_HARD` | `HOLD` |
| 12, 12, 12, check-in "too hard" | 1-2 | check-in | `TOP_HARD` | `HOLD` |
| 12, 12, 12 at RPE 8, 8, 8, check-in "too hard" | 1-2 | logged RIR 2 wins | `TOP` | `LOAD_UP` |

Isolation to failure: Bicep Curl (Dumbbell) `37FCC2BB`, DB, 3 × 10-15, RIR 0-2, `repsCap` 20, in force 12 kg:
`top(12)` = 17. 12 × 17, 17, 17 with the last set `failure` → 0 RIR is not below 0 → `TOP` → **`LOAD_UP` 12 → 14 kg,
target 10, range 10-16**. RPE 7.5 reads as 2 RIR and RPE 6 as 4.

**E6. A stall, one proposal, re-anchoring; and ticked sets that are not a stall.**
Lat Pulldown (Cable) `6A6C31A5`, STACK, 3 × 8-12, RIR 1-2; in force 55 kg, target 10 (`top(55)` = 12); `blockBest`
(55 kg, 27).
Exposures p1 (2026-11-02), p2 (11-09), p3 (11-16): 55 × 10, 9, 8 each (total 27; drop 20 %, no gate).
Not improved three times: `noProgress` 3, `noProgressSince` p1, 14 days → **`STALL` (`NO_PROGRESS`)**; the decision
itself is `HOLD` (`REPEAT`).
Id: canonical `{"kind":"STALL","scope":{"trackId":"tr-6A6C31A5-1"},"trigger":{"since":"p1"}}` →
**`pr-cf7d4ebce70d`**.
Ranking: no fatigue signs, not linear, top 12 is 3 below the cap 15, the track is younger than 12 weeks, lat sets at or
above the band's midpoint → recommended **`CHANGE_REP_RANGE` 8-12 → 10-15**. Re-anchor from the median set (9 reps,
RIR unknown, so `rirMin` 1): floor(5500 × (30 + 9 + 1) / (30 + 10 + 1 + 1)) = floor(5238.1) = 5238 → **50 kg,
target 10, range 10-15** (`top(50)`: need 15). Check: the median set's e1RM is 55 × 40 / 30 = 73.3, which predicts
floor(73.3 × 30 / 50 − 31) = 13 reps at 50 kg, inside 10-15.
Ticked variant: in force target 8; three exposures 55 × 8, 8, 8, RPE null, all at the target weight and the range start
→ `possiblePlaceholder` → `noProgress` stays 0, no stall, target not raised; `placeholderStreak` 1, 2, 3 →
**`TICKED_DEFAULTS` question at the second exposure**, asked once; decision `HOLD`.

**E7. Linear progression (beginner squat).** Squat (Barbell), BAR, 3 × 5, RIR 2-3, lower body: 1 step (2.5 kg,
`progression.linear.stepsLowerBody`).

| Run | In force | Logged | Output |
| --- | --- | --- | --- |
| 1 | 60 | 5, 5, 5 | `LOAD_UP_LINEAR` → **62.5** |
| 2 | 62.5 | 5, 5, 4 | **`HOLD`**, `failStreak` 1 |
| 3 | 62.5 | 5, 4, 4 | `LINEAR_RESET`: min(floor(56.25) = 55, below(62.5) = 60) = **55**, `resets` 1 |
| 4 | 55 | 5, 5, 5 | **57.5** |
| later | 75 (`resets` 1, `failStreak` 1) | 5, 4, 3 | `LINEAR_RESET` → **67.5**, `resets` 2 → **`STALL` (`LINEAR_EXHAUSTED`)**, recommended `SWITCH_TO_DOUBLE` (5-8 at 67.5 kg, target 5) |

One run with three fails at 65 → 57.5 (min(floor(58.5) = 57.5, below(65) = 62.5)). One run with two successes at 60 →
62.5 (one increment, not two). One run with a success at 60, then a self-chosen success at 65 → 67.5.

**E8. Top set plus back-off with RPE.** Deadlift (Barbell) `C6272009`, BAR; top set 1 × 3-5, target 4, RIR 1-2;
back-off 3 sets of 5-6 at RIR 2-3; in force top 180 kg; `e1rmRecent` [215, 218] kg.
- 180 × 5 at RPE 8 (2 RIR): e1RM floor(18000 × 37 / 30) = 22200 → recent [21500, 21800, 22200], median 21800;
  raw = floor(21800 × 60 / (60 + 8 + 3)) = 18422 → floor 182.5 → clamp [175, 182.5] → **`TOP_SET_AUTOREG` 180 →
  182.5 kg; back-off floor(18250 × 71 / 76) = 17049 → 170 kg** (2.9's relation; a fixed 90 % gave 162.5 kg).
- 180 × 5 at RPE 6 (4 RIR): e1RM 23400; the median is still 21800 → **182.5 kg** again, back-off 170 kg.
- Two hard days, 180 × 3 at RPE 10: e1RM 19800 each → recent [21800, 19800, 19800], median 19800 → raw 16732 →
  floor 165 → clamped to **175 kg** (two steps down at most); back-off floor(17500 × 71 / 76) = 16348 → **162.5 kg**.
- No RPE on the top set: 2.7 on the top set alone; `top(180)` for 3-5 is 5, so 180 × 5 is `TOP` → **182.5 kg,
  target 3**, back-off floor(18250 × 69 / 76) = 16569 → **165 kg** (the target fell to 3, so the share is 69 / 76).

**E9. Several workouts in one run equal one run per workout.** Bench, BAR, 3 × 8-12, RIR 1-2.

| Case | In force | Exposures in one run (load: reps) | One run | One run per workout |
| --- | --- | --- | --- | --- |
| P1 | 60, target 10 | 60: 11,10,10; 60: 12,11,11; 60: 12,12,12 | `LOAD_UP` → 62.5, target 8 | `REPS_UP` 11, `REPS_UP` 12, `LOAD_UP` → 62.5, target 8 |
| P2 | 60, target 11 | 60: 12,12,12; 62.5: 10,9,9; 62.5: 10,10,10 | `REBASED` → 62.5, target 11 | `LOAD_UP` → 62.5 target 8, `REPS_UP` 10, `REPS_UP` 11 |
| P3 | 60, target 11 | 60: 12,12,12; 62.5: 12,12,11; 62.5: 11,10,10 | 62.5, target 12 | the same |
| P4 unseen change | 60, target 11 | 60: 12,12,12; 60: 12,12,11 | `LOAD_UP` → 62.5, target 8 (the second workout could not test 62.5) | |
| P5 contradicted | 60, target 11 | 60: 12,12,12; 60: 8,7,7 | `HOLD` (`CONTRADICTED`), `belowStreak` 1 | |
| P6 lighter once | 62.5, target 9 | 60: 10,10,9 | `HOLD` (`LIGHTER_ONCE`), `lighterStreak` 1 | |
| P7 lighter twice | 62.5, target 9 | 60: 10,10,9; 60: 11,10,10 (or the second alone with `lighterStreak` 1 carried) | `REBASED` → 60, target 11 | |
| P8 heavier | 60, target 10 | 65: 9,9,8 | `REBASED` → 65, target 9 (`USER_WENT_HEAVIER`) | |
| P9 typo | 60, target 10 | 600: 12,12,12 | sets excluded (600 > max(65, 78)), `INCOMPLETE`, `HOLD`, `PROBABLE_TYPO` question | |
| P10 calibrating | empty load | 40: 10,9,8 | `REBASED` (`CALIBRATED`) → 40, target 9 | |

**E10. Easy week: render, mid-week run, exact reversal.**
Base: bench 62.5 kg × 3, 8-12, target 10, RIR 1-2; squat 100 × 3, 6-10, target 7, RIR 1-3; lateral raise 8 kg × 3
(DB), 10-21, target 16, RIR 1-2; lat pulldown 55 × 3 (STACK), 8-12, target 10, RIR 1-2. `EASY_WEEK`, plan scope, 3 days
a week (expires after 3 sessions or 7 days).

| Track | Rendered |
| --- | --- |
| Bench | 2 × **55 kg** (56.25: 55 and 57.5 are equally near, ties to the lighter), RIR 3-4, target 8 |
| Squat | 2 × **90 kg**, RIR 3-4 (3 + 2 capped at `effort.rirCap`), target 6 |
| Lateral raise | 2 × **8 kg** (7.2 is nearer 8 than 6, and 8 is not above the base), RIR 3-4, target 10, range 10-21 |
| Lat pulldown | 2 × **50 kg** (49.5 → 50), RIR 3-4, target 8 |

A run after one easy session: the overlay's progress goes 1 of 3, so the version is `state` and the rendered payloads
are unchanged → **no Hevy write**. After the third session: reversal; **the rendered payloads hash equal to the
pre-overlay payloads**, and every covered track starts a new block. Composition: a pain reduction on bench
`{10000, 8000, 2}` plus the easy week → bench **2 × 50 kg** (62.5 × 0.8 = 50, floor because pain), RIR 3-4.

**E11. Pain reduction and build-back.** Overhead Press (Barbell) `7B8D84E8`, BAR, in force 50 kg × 3, 6-10, target 8,
RIR 1-2. Check-in: new, mild, non-worsening pain in the shoulder while pressing; the database rates the press's
shoulder stress moderate.
→ **`PAIN_HOLD`**; rendered **40 kg × 3, RIR 3-4, target 6**, DO line "Lighter for now" with no cause (D-012; a hold has
no end date, so never "this week");
`PAIN` recommends `KEEP_REDUCED` (mild), with `SWAP` and `DROP` listed.
Next run, "same": exposures at 40 kg are evidence only; nothing changes.
Next run, "better": overlay removed; base load **40 kg, ceiling 50**, target 6.
Then 40 × 10, 10, 10 → **`LOAD_UP` half the gap → 45 kg** (40 + 10 / 2, D-096); 45 × 10, 10, 10 → **47.5 kg**
(45 + 5 / 2); 47.5 × 10, 10, 10 → 48.75 rounds back to 47.5, so the one-step minimum gives **50 kg**,
`CEILING_CLEARED`: three top-of-range exposures, where one grid step each (the rule before D-096) took four.

**E12. Re-entry after a gap.** Bench, BAR, 8-12, RIR 1-2, in every session of a 3-day full-body plan. Last bench
exposure 2026-09-01 at 80 kg. The lifter returns with a lower-body workout on 2026-10-15 and runs the skill on
2026-10-16 (`runAt` 09:00Z). No pressing within 21 days; no age factor.
`gapDays` = 45 → d = 0.10 × (45 − 21) / (56 − 21) = 0.0686 → 80 × 0.9314 = 74.51 → **72.5 kg, ceiling 80, target 8**
(`REENTRY`); bench had no exposure in that run, so **`reentryAt` = 2026-10-16T09:00Z**.
Next run: bench's gap now starts at `reentryAt`, so it is not discounted again; 72.5 × 12, 12, 12 → one step →
**75 kg**, target 8; then **77.5 kg**; then 77.5 × 12, 12, 12 → **80 kg**, `CEILING_CLEARED`.
Nothing-new variant (edge cases 52, 68 and 69): no workout at all; the run on 2026-10-16 reports `reentryDue` (gap 45
days), and the user accepts `REENTRY` → **72.5 kg, ceiling 80, `reentryAt` 2026-10-16T09:00Z**. A nothing-new run on
2026-10-23 (`runAt` 09:00Z): 7 days from `reentryAt`, d = 0 → **no `reentryDue` and no second offer** (measured from
2026-09-01 the gap would be 52 days, d = 0.0886, and a second acceptance would stack to 65 kg with ceiling 72.5).
Bench 72.5 × 12, 12, 12 on 2026-10-24, run on 2026-10-25: 8 days from `reentryAt` → no discount → **`LOAD_UP` to
75 kg, ceiling 80 kept** (from 2026-09-01 it would be 53 days: 72.5 → 65 kg, ceiling 72.5, and the pre-gap 80 lost).
No training until a nothing-new run on 2026-12-15 instead: 60 days from `reentryAt`, d = 0.1032, so `reentryDue` and a
new `REENTRY` (a new break, a new id with `since` 2026-10-16T09:00Z); accepted → 72.5 × 0.8968 = 65.02 → **65 kg with
ceiling 80 kept** (the higher of the two).
Variant, benched before running the skill: 80 × 6, 5, 5 on 2026-10-15 → `gapDays` 44, d = 0.0657, 80 × 0.9343 = 74.74
→ 72.5 kg; that exposure is `BELOW` → **`HOLD` at 72.5 kg** (`BELOW_ONCE`). With 80 × 9, 8, 8 instead →
**`REBASED` → 80 kg, target 9**, ceiling cleared.
Pattern variant: Incline Bench Press (Dumbbell) was trained within 21 days → d halved to 0.0343 → 77.26 → **75 kg**.
Rollback variant (edge case 74): the build-back reaches **80 kg, `CEILING_CLEARED`** after bench 77.5 × 12, 12, 12 on
2026-11-08 (head: ceiling null, `lastExposureAt` 2026-11-08, `reentryAt` 2026-10-16T09:00Z). A rollback on 2026-11-10
to the version from before the break (bench 80 kg, `lastExposureAt` 2026-09-01, `reentryAt` null) keeps the head's two
dates (2.19 step 2). A run on 2026-11-12 (`runAt` 09:00Z) after a lower-body workout: 4 days from 2026-11-08 → d = 0
→ **no `REENTRY`, bench stays 80 kg**. From the target's dates the gap would be 72 days, d = 0.10 + 0.10 × (72 − 56) /
(182 − 56) = 0.1127 → 80 × 0.8873 = 70.98 → 70 kg; keeping only the head's `reentryAt` would give 27 days, d = 0.0171
→ 78.63 → 77.5 kg (computed with `node`).

**E13. Plan-level signals.**
- Adherence: 4 days a week, 28-day window → expected 16, performed 10 → 0.625 < 0.75 and 6 missed; the misses are
  spread (its longest stretch without a plan session, 5 days, held round(5 × 4 / 7) − 1 = 2 sessions, under a week's 4),
  so no break and the same outside it → `RESTRUCTURE_FEWER_DAYS`, suggesting round(4 × 10 / 16) = **3 days**.
- One break: 3 days a week, 21 days from the first apply, the middle week missed (plan sessions 21, 19, 17, 7, 5 and 3
  days before the run) → 6 of 9 (0.67, 3 missed), but the 10 days from 17 to 7 days before held round(10 × 3 / 7) −
  1 = 3 sessions, a week's: outside the break 6 of 6 → **no proposal**. With a session also missed in each of the two
  other weeks (21, 17, 7 and 3 days before) → 4 of 6 outside the break (0.67, 2 missed) → `RESTRUCTURE_FEWER_DAYS`,
  suggesting round(3 × 4 / 6) = **2 days** (round(4 × 7 / 21) = 1 over the whole window would count the break).
- Time cap 60 minutes; the last six plan sessions lasted 58, 67, 71, 64, 69 and 200 minutes. 200 > 180 is ignored (timer
  left running); over 66: 67, 71 and 69 → 3 of 5 = 0.6 ≥ 0.5 → `RESTRUCTURE_SHORTER`.
- Both fire; one plan proposal per run and the time cap ranks higher → **`RESTRUCTURE_SHORTER` offered,
  `RESTRUCTURE_FEWER_DAYS` deferred**.
- Broad drop, five eligible tracks, e1RM series in C, oldest first:

  | Track | Series | Median of previous 3 | 95 % threshold | Regresses |
  | --- | --- | --- | --- | --- |
  | Bench | 8300, 8460, 8400, 7950 | 8400 | 7980 | yes |
  | Squat | 12000, 12100, 12100, 11200 | 12100 | 11495 | yes |
  | Row | 6600, 6700, 6800, 7000 | 6700 | 6365 | no |
  | Overhead press | latest exposure `BELOW` | | | yes |
  | Curl | 2200, 2240, 2250, 2260 | 2240 | 2128 | no |

  3 of 5 = 0.6 ≥ 0.5; the latest bench and press exposures come from an upper-body workout and the squat from a
  lower-body one (2 workouts) → **`EASY_WEEK` (`BROAD_DROP`)**, priority 1, ahead of both restructures in the same run.
- Volume: mass goal, chest focus; adherence 15 of 16 = 0.94; no broad drop, none regressing; progress share 0.6;
  recovery "good"; no pain; last volume change 30 days ago; chest at 14 weekly sets in a 10-20 band → **`VOLUME_UP`: +1
  set on the chest track with the lowest database fatigue cost**. The same inputs with recovery "skipped" → no proposal.

**E14. A pounds user.** Incline Bench Press (Dumbbell) `07B38369`, LBDB per dumbbell, 3 × 8-12, RIR 1-2, `repsCap` 15.
A history weight of 24.947610018960187 kg (stored as 55 ÷ 2.20462) → round(24.9476… × 2.20462 × 100) = **5500 (55
lb)**. `top(55)`: need = ceil((6000 × 39 − 5500 × 31) / 5500) = ceil(11.55) = 12 → 12.
55 × 12, 12, 12 → **`LOAD_UP` 55 → 60 lb, target 8**. Sent unrounded as 27.2155422 kg (× 0.45359237) or
27.215574566138386 kg (÷ 2.20462), whichever factor the client adopts (PLATFORM-FACTS section 2, "Pound conversion");
either displays as 60.00 lb.

**E15. Assisted and weighted pull-ups** (bodyweight 80 kg known).
- Pull Up (Assisted) `2C37EC5E`, ASSIST, 3 × 6-10, RIR 1-2, in force 25 kg assistance. Effective 55 → 60 kg with one
  step less assistance; `top`: need = ceil((6000 × 37 − 5500 × 31) / 5500) = 10 → 10.
  10, 10, 10 → **`LOAD_UP`: assistance 25 → 20 kg, target 6**.
  Two exposures below the range at 25 kg (5, 4, 4 and 5, 5, 4) → effective 55 × 0.9 = 49.5 kg, so at least 30.5 kg of
  assistance, rounded up → **`LOAD_DOWN` to 35 kg** (one step alone would give 30 kg; the easier of the two wins). An
  easy week at 25 kg renders **30 kg** (nearest to 30.5 without being harder), a pain reduction **40 kg** (44 kg
  effective, so at least 36 kg, rounded up).
  At 5 kg assistance (`top` 10, need 9), 10, 10, 10 → **`LOAD_UP` to 0 kg assistance and `PROGRESS_BEYOND`**, with
  Pull Up `1B2B1E7C` (`reps_only`) recommended.
- Pull Up (Weighted) `729237D1`, BELT, 3 × 6-10, RIR 1-2, in force 0 kg added, logged weight null (0 added).
  Effective 80 → 82.5; need = ceil((8250 × 37 − 8000 × 31) / 8000) = 8 → top 10.
  10, 10, 10 → **`LOAD_UP` to 2.5 kg added, target 6**. With bodyweight unknown, top = 10 and the output is the same.
  At 10 kg added, two exposures below the range → effective 90 × 0.9 = 81 → 1 kg added, floored → **bodyweight only
  (0 kg added)** (one step alone would give 7.5 kg; the easier of the two wins).

**E16. Duration.** Plank `C6C9B8A0`, 3 × 45 s, database cap 90 s.
45, 45, 50 s → every set at least 45 → **50 s**. 45, 40, 45 s → **`HOLD`** (never reduced automatically). 85 → **90 s**.
At 90 s with every set at least 90 → **`PROGRESS_BEYOND`** (a harder variation from the database).

**E17. Versions: changelog check, re-run, restructure, rollback, reuse.** Every version below is a `prescription`
version, so each write plan also renames the routine note's version label in every active routine (2.17 `noteVersion`,
`DESIGN.md` 10.3): a routine whose exercises are unchanged still gets a label-only PUT, in session order with the
content PUTs.
- v5: sessions A, B, C on routines r-a, r-b, r-c (3 days a week). v6 accepts `RESTRUCTURE_FEWER_DAYS`: C goes, its bench
  slot moves into B. **Write plan: PUT r-a (label only: "v6"), PUT r-b (content), then PUT r-c titled "RETIRED - C -
  Full Body" (retire, last)**; the retired routine's note is the retirement note, with no version label.
- v7: bench `LOAD_UP` 60 → 62.5. **Write plan: PUT r-a (label only: "v7"), PUT r-b (content and label)**. **Diff v6 →
  v7**: `replace /tracks/tr-bench/rx/load 6000 → 6250` and `replace
  /tracks/tr-bench/rx/target 12 → 8`; `applyDiff(v6, diff)` equals v7. With a `LOAD_UP` item whose `paths` include
  `/tracks/tr-bench/rx`, nothing is uncovered; **with an empty changelog both paths are reported and the candidate is
  rejected**.
- Re-run with nothing new: **no version and no write**; the head hash recomputed from a deep copy equals `contentHash`.
- **Rollback v7 → v5** (scope `all`), committed as v8: **PUT r-a (label only: "v8"), PUT r-b (v5 content), PUT r-c
  un-retired ("C - Full Body", v5 content)**. Every payload equals v5's except the routine note's version label ("v8"
  where v5's said "v5"); the e2e rollback test compares them with that label normalised (2.19, R-09-095). If the fresh
  GET shows r-c deleted in the app: **PUT r-a (label only), PUT r-b, then POST session C (consent required)**.
- From v7, a restructure to A, B, D: **PUT r-a and r-b (label, and content where it changed), then D reuses the
  retired r-c by a PUT with D's title and content; no POST**.
- From v5, a restructure that drops C and adds D in one apply: **PUT r-a and r-b (label), PUT r-c with D's content
  (reuse); no retire, no POST**.
- Safety carry-over, another plan: head v12 has `PAIN_HOLD` on the overhead press (rendered 40 kg) and a re-entry
  ceiling on bench (72.5 kg, ceiling 80); rolling back to v9 (press 50 kg, bench 80 kg) → **the press stays in
  `PAIN_HOLD` at 40 kg rendered; bench is min(80, 72.5) = 72.5 kg with the ceiling kept, and every track keeps the
  head's `lastExposureAt` and `reentryAt`**, so the next run does not discount bench again for the same gap (2.15).

**E18. A correction.** Head v7's bench `LOAD_UP` (60 → 62.5 kg, target 11 → 8) came from w12: 60 × 12, 12, 12 (state
before: 60 kg, target 11). The user edits w12 in Hevy: the third set becomes 10. Bench has no new exposure, so the
sync design re-runs `decide` from the stored state before: 12, 12, 10 → `IN_RANGE`, weakest 10 < 11 → `HOLD`, 60 kg,
target 11. The result is easier, so it is applied as **`CORRECTION`: bench 62.5 → 60 kg, target 8 → 11** (previewed).
Had bench already been performed at 62.5 kg in this run, the decision would be superseded and only reported.

## 7. Test list

All tests use the built-in runner (`node --test`, `node:assert/strict`) and synthetic data (D-010).

- **Methods (2.3, `methodFor`):** a beginner's database-main lift is `linear`; an intermediate's database-main
  `weight_reps` lift under a strength goal is `top_backoff` whether its class is barbell, Smith machine or machine; a
  database-main `bodyweight_weighted` lift and an accessory entry stay `double`; a performance focus's heavy exposure
  on a main `weight_reps` entry is `top_backoff`. D-091: a beginner's loaded accessory in a compound anchor is
  `linear` (5 reps with a strength goal, 8 otherwise and under a medical reason), in any other slot `double`; an
  unloaded or assisted anchor, the volume exposure and a trained lifter's accessory anchor stay `double`; D-102 (b): a
  lift whose grid holds one load (the home-gym negative pull-up on body weight alone) stays `double` at its own range
  in the build and as a swap-in, and with a step it is `linear`; persona 1 on
  the shipped database has every loaded anchor on a linear track and its accessories on double progression
  (R-06-057); a swap request, a `PAIN` or `SKIP` `SWAP` and an app swap into an anchor give the exercise swapped in a
  linear track, and into a rotation slot a double one, with the option's `method` saying which.

- **Grids and units:** `floor`, `up`, `below`, `above`, `nearestNotAbove` and `tol` on linear and list grids, with a
  maximum and below the lowest load; C conversion in kg and lb, including both pound factors (E14).
- **Top of the range:** every row of E1, E4, E14 and E15; coarse and no-heavier-load cases; unknown bodyweight;
  `reps_only` (a push-up range ends at 15, never 30); the cap by rep class (the 6 kg and 7.5 kg dumbbell presses of E4
  end at 15 with `COARSE_STEP`, so C18 and C23 agree on every assembled draft); an empty load gives `hi`; top sets are
  never widened (2.9).
- **Exposure evaluation:** working sets and extras; drop sets excluded; null weights by type; typo band at both edges;
  anchor ties and tolerance; unilateral pairing (the `user-kg` fixture logs left and right as six sets); the minimum
  usable count; `possiblePlaceholder` ignored on linear tracks; overlay, late-logged and pinned exposures are evidence
  only.
- **Effort:** every row of E5, including failure beating RPE, RPE 6 as 4 and RPE 7.5 as 2.
- **Decisions:** `decideDouble` for E1 to E4, E6 and E9 P1 to P10; `decideLinear` (E7, including the batch cases);
  `decideTopSet` (E8, including the clamp and the lower-middle median of two); bodyweight, assisted, `reps_only` and
  duration (E15, E16).
- **Counters:** the improvement walk (E2, E6), lean `+1`, the 14-day span, repeated reductions, placeholder streaks and
  the single question, skip streaks (reset by an evidence-only exposure, not counted under `PAIN_HOLD`), calibration
  (T3, T4).
- **Proposals:** every ranking row of 2.12; the re-anchor (E6); **no intermediate rounding**: a re-anchor whose new
  rep count plus buffer equals the logged count returns the same load (5500 → 5500; flooring the e1RM first gives
  5499, which drops a whole 5 kg stack step); ids are stable for the same trigger and change for a new episode (E6
  literal); snoozes; budgets and suppression; accepted options checked together (2.16 step 9, edge case 80): two
  accepted set increases in a session at its cap apply the first in 2.16 step 9's order (the plan proposal before a
  track proposal) and list the second again with `validatorOk: false` and `blockedBy` C5, its proposal open under the
  same id, the same for two extra sets past C8's ceiling for one muscle, a `PAIN` option applied before any optimality
  option, and the candidate passing the validator with nothing exiting 70; options checked on the re-fitted candidate
  (edge case 81): under a tuned compound `rest.ranges` of `[150, 210]`, a `SET_COUNT` +1 that fits before the re-fit
  (2,415 s under a 2,520 s budget) and not after it (2,625 s) is offered with `validatorOk: false` and `blockedBy` C5
  and is not applied when the answers file accepts it, its proposal open under the same id, and the re-fitted
  candidate (2,430 s) passes the validator with nothing exiting 70; under a 48-minute cap (2,700 s) two such options
  on two compounds, each offered as passing (2,625 s), are accepted together: the first is applied and the second is
  listed again with `validatorOk: false` and `blockedBy` C5 (2,820 s together). `SKIP` (P11F-01, P11F-02): its `SWAP`
  names the first candidate the validator accepts (a first candidate over the time cap gives way to the next; with
  none passing the first is named, blocked by C5), and accepting it swaps in the exercise named; a `MOVE` or
  `DROP_AND_REDISTRIBUTE` layout that puts in a session an exercise that session does not hold (a new one, or the
  plan's from another session) is not offered, the generator is asked with the exercises the plan does not hold
  banned, and plan.md tells a layout change to another exercise as part of the new layout for the choice on the
  skipped one. `VOLUME_DOWN` (R-06-001): the picks and the overlay take `progression.volumeDownSetsLess` sets off (at
  2 with `sets.min` 1, 3 -> 1 named, rendered and recorded; at 2 with `sets.min` 2, nothing is picked).
- **Plan level:** adherence, the longest break and the adherence outside it (one missed week, a week's sessions missed
  across two calendar weeks, a week missed at the window's start, two weeks in a row, two separate weeks, one session
  missed every week, no plan session in the window), `overCap` with the timer filter, `broadDrop` including the "one bad day" case (regressing
  tracks all in one workout → no proposal), `stalledShare`, `progressShare`, planned easy weeks, priority and the
  one-plan-proposal budget (E13); `RETURN_TO_LEVEL` for a returning profile 28 days after the first apply with
  adherence 0.80 (offered; accepted, the candidate holds the confirmed level's band and the `returning` reason is gone;
  declined, snoozed 14 days), not offered at 27 days, with adherence 0.70, during an easy week or while a re-entry
  ceiling holds, and ranked before `VOLUME_UP` (edge case 77).
- **Scaling (2.2):** load drops, overlays and discounts on weight, added and assisted loads in both modes, including the
  assisted cases of E15 (35, 30 and 40 kg of assistance) and the unknown-bodyweight fallback of one step.
- **Overlays:** render and compose (E10, E11), the nearest-not-above and floor rounding, effort capped at
  `effort.rirCap` at both ends (an easy week on 2-3 renders 4-4, E10's squat 1-3 renders 3-4, never 5), expiry by
  sessions and by days, the automatic reversal in the first run after expiry, reversal hash equality, the new block on
  reversal, pain never expiring, the pain build-back by half the remaining gap (E11; D-096), its mark set by the end of
  the hold and dropped by a later re-entry or any clearing of the ceiling.
- **Back-off loads (2.9):** E8's 170, 162.5 and 165 kg; for top targets 3, 4 and 5 at RIR 1-2 the back-off share is
  69/76, 71/76 and 73/76 and every back-off set is meant for 3 RIR at 5 reps and 2 at 6; the back-off load never
  exceeds the top load and is computed again after a top-set decision, a re-fit that raises the effort and under an
  overlay.
- **Re-entry:** E12 with the shared `gapDiscount` (45 and 44 days, the pattern factor), one-step build-back and the
  capped final step, a re-entry after a pain build-back dropping its mark (one step after the gap, D-096), ceiling
  expiry, the `REENTRY` proposal in a run with no new exposure, with and without check-in
  input (nothing new, and nothing new followed by a pain report), its id stable for one break, and `reentryDue` in the
  sync report after a 60-day gap. After an accepted `REENTRY` (E12's nothing-new variant): another nothing-new run gives
  no `reentryDue` and no second offer; a workout and a run give no second discount and keep the pre-gap ceiling (E12's
  next run); a new gap after `reentryAt` gives a new id and keeps the higher ceiling; a declined one gives no
  `reentryDue` for the rest of its break; a rollback keeps the head's `lastExposureAt` and `reentryAt` for every track
  in every scope, and its ceiling where the head has one; E12's rollback variant (accept `REENTRY`, build back to
  `CEILING_CLEARED`, roll back to the pre-break version, then run after a workout without bench) gives no `REENTRY`
  item and no discount.
- **Profile changes and requests (2.22):** a new knee injury swaps the slots that fail the pool, joint-friendlier
  first, in the candidate and passes C2 (no engine error); a shorter cap, fewer days and lost equipment each give a
  passing candidate with the recommended option and list "keep" only when the current plan passes, never
  `KEEP_AS_IS`, and lost equipment alone gives safety swaps with no `UNDO_CHANGE`; `KEEP_REDUCED`
  withheld when the entry fails the pool; a swap request with a pain reason picks a joint-friendlier swap, records
  `USER_REQUEST` and the reason, and with no eligible swap changes nothing (`NO_ELIGIBLE_SWAP`); a pain request whose
  `entryId` is harsher than the exercise changes nothing (`NO_ELIGIBLE_SWAP`, cause `harsher`), and one on a transient
  slot gives cause `not_in_database`; a `PAIN` proposal on an exercise with no no-harsher candidate (a bodyweight calf raise whose calf swaps all load the ankle more) lists `SWAP` blocked and recommends `DROP`
  for sharp pain and `KEEP_REDUCED` for mild, steady pain, and never a `SWAP` target harsher than the exercise
  (`DESIGN.md` 8.1 change 122); a pain swap request
  that turns a session's incline press into Chest Press (Machine), which the bench's SWAP line names, gives a candidate
  that passes C14 with the bench's SWAP line unchanged and counted in `notesOutdated` (edge case 71); an accepted `MOVE` or
  `DROP` updates `agreedCount`; "nothing new" followed by a pain report runs on the same run id. The re-fit (step 4):
  a moderate knee injury on a kept squat (stress 2) gives the caution, one more rep in reserve and a lower load, and
  passes C2; a new health flag on an intermediate plan gives RIR lower bounds of 2, no failure targets or sets, and a
  `PROFILE_RESTRUCTURE` into the beginner band with no decline and no `KEEP_AS_IS`; the same health flag on a plan
  whose routine A holds an exercise note with the user's text at the hard cap and the DO line "DO: 3 x 10-15, last set
  to failure. Rest 1 min." holds back routine A (C14's `NOTE_AT_CAP`, labels DO, in the preview's warnings; A's
  `pushed` unchanged and its own tracks' exposures open), while routines B and C are written with no failure sets and
  RIR lower bounds of 2; the committed head passes the validator under `profile'`, A's slots and tracks carrying the
  re-fit (no failure set, RIR lower bounds of 2) with only A's own tracks' decisions withheld (each such track equal to
  the re-fit of its decision's `stateBefore`, which holds no part of the withheld load step: a head at 100 kg whose
  decision would load up to 102.5 kg and whose re-fit drops the load for the added reserve commits the drop from
  100 kg), an option accepted on one of them left open as its proposal, while a track A shares with C commits its
  decision with C (the sync design's 2.7); nothing exits 70; and once that note is shortened the next run, with nothing
  else new (A is pending a write, so the run is not "nothing new", also when A shares every track with B or C and has
  no open exposure), needs no re-fit (the stamp matches), writes A with normal sets and RIR lower bounds of 2, decides
  A's open exposures exactly once and never exits 70 (`DESIGN.md` C14, 10.2); a
  tightened `rest.ranges`, a tuned
  time model, a database entry with a raised stress and a cleared `failure.lowRisk`, and an archived template each give
  `REFIT` items, a safety swap or a restructure with `KEEP_AS_IS`, and a passing candidate; the same tuned time model in
  a run that also reports a shorter cap gives no `KEEP_AS_IS`; the re-fit is idempotent and every `REFIT` path is
  covered (no `SILENT_CHANGE`); `UNDO_CHANGE` keeps the head's values and plan; decline and defer appear only beside
  `KEEP_CURRENT`. What the re-fit and the safety swaps leave alone: with no profile change and unchanged inputs the
  re-fit is skipped and the candidate has no `REFIT` item; an adopted 90-second rest on a compound (`rest.ranges`
  `[120, 180]`) with unchanged inputs stays 90 s and raises a `validator` question for C16's range (no `REFIT`, no exit
  70); answered "Keep my change", `REST_OUTSIDE_RANGE` is recorded for that slot, the exercise stays managed and keeps
  progressing with "Rest 1 min 30 s." in its DO line, and a later run under a tightened `rest.ranges` leaves it at 90 s;
  a rest adopted at 120 s inside `[120, 180]` in an earlier run is `restSource` `user` and stays 120 s under a rules
  file with `[150, 210]`, with no `REFIT` for it and C16's `validator` question instead: "Keep my change" records
  `REST_OUTSIDE_RANGE` and keeps 120 s in the next run too, "Put plan's back" gives 150 s with `restSource` `plan` (a
  `REFIT` item, `auto: false`, covering both paths), and under `[90, 150]` nothing is asked (edge case 75); a pair the
  plan formed of a row at 0 s and Chest Press (Machine) at its round rest 90 s under compound `[120, 180]`, whose row
  was swapped in in the app (`restSource` `user`), then "no supersets" at the check-in, is split with both members at
  120 s, `restSource` and `supersetSource` `plan`, no C16 question and no `REST_OUTSIDE_RANGE`, and the same with the
  chest press as the swapped-in member (edge case 76); a pair the user formed in the app in an earlier run is not split
  by the re-fit: a database release that puts a member above `superset.maxFatigue`, or "no supersets" at the
  check-in, raises one `validator` question for the pair with "Put plan's back" first, which splits it by the split
  rule, while "Keep my change" records every listed code and keeps the pair in the next run too (edge case 78), also
  when this run's check-in set supersets to "no": the re-run's `profile'` keeps `supersets` `no`, the accepted
  `SUPERSET_DECLINED` covers the user's pair alone, the re-fit splits the plan's own pairs and none is formed (2.16
  step 3, 2.22 step 1), while "Keep my change" on a pair adopted under an earlier run's "no" sets `supersets` to
  `if_needed`; in a
  session at its budget, "Put plan's back" on that pair, and on a rest the user set in an earlier run whose plan rest
  is longer, is priced when offered (the question says the session would be reshaped to fit) and, once answered,
  applied before 2.22 step 5's trial, so the next preview's candidate holds a `PROFILE_RESTRUCTURE` that passes C5 and
  nothing exits 70 (edge case 79); a "Put plan's back" that restores a head exercise which a new injury of the same
  run excludes is followed by that exercise's safety swap, since the safety swaps run after the answers (2.16 step 3);
  "Keep my change" on a session past the plan's time but within the cap itself records the estimate the question
  lists as the decision's `value`, so the candidate passes C5, and an estimate below the session's relaxes nothing
  (Stage 6 finding P2-04); on a set count changed in some sessions' routines only, which the sync moved to a track of
  their own (`splitFrom`): "Put plan's back" puts the slot back on the head's track with the head's sets, its open
  exposure decided there, the new track retired and an overlay the split extended narrowed back, also for a load the
  user raised (a pinned new track); "Keep my change" and "Keep mine unmanaged" leave the other sessions' slots on the
  head's track and its sets; for two sessions edited alike and answered in one, the other keeps the new track and its
  edit; and when every slot was edited and the head's track id stayed with another session's edit, the slot put back
  gets the head's set count on its own track, never that edit (Stage 6 finding P2 N2);
  an engine swap (a safety swap or a swap request) and a restructure option give their slots the plan's rest;
  an adopted failure set on a beginner plan is likewise asked about (C19), never turned `normal` by the re-fit; an
  exercise swapped in in the app that fails the pool raises a `validator` question, not a `SAFETY_SWAP`; an adopted
  heavier load in the same run as a new knee injury on that exercise drops from the adopted load (`REFIT`, "safer").
  The note step with the re-fit skipped (profile, rules and database unchanged): a catalog re-sync that leaves only a
  named swap's template unavailable renders that SWAP line again (edge case 72), and an overlay's longer DO line or a
  reorder that moves the STOP line onto a note with a carried-over HOW is fitted as written (edge case 73), while the
  same note whose HOW the user rewrote in the app leaves that HOW uncounted, with no HOW render and no `note-line`
  question; C14 passes given the same `userOwned`, and nothing exits 70.
- **Stage 6 close round (progression):** "keep reduced" in the run that reports the injury and the pain gives the
  pain-reduced load, the re-fit's effort, no `RESERVE_OWED` mark and an option load equal to the applied load (p7 N5);
  a new injury and new pain on an empty load owe the reserve (base 2-3, the hold 3-4) and "better" or "keep reduced"
  spend it (P3-06); a range option's `repRange` is the staged track's range on a coarse dumbbell grid and `baseRange`
  its base (N7, P1R-04); a two-week break, or a returning block that ended, restarts the planned easy week's count, and
  its reason carries the weeks (CR-01); the time gate counts the described ramp sets (P8-03); a band change drops the
  volume decisions accepted without an amount, `UNDO_CHANGE` puts them back, and an option's deeper amount replaces a
  held one (P5-06); an app order's provenance gives `byUser` and the generator's `orders` (P5-07); "Drop it" is passed
  to every later restructure as `exclude` and a ban (s1/F1); a per-stack step on two stacks counts both stacks (N-7).
- **Stage 6 final round (progression):** a run whose exposures are all evidence only (an easy week) opens no stall, and
  the next counted exposure measures the span to itself (P2F-01); a hold at its prescribed time whose latest exposure
  earns `DURATION_UP`, and a carry's `DISTANCE_UP`, end the streak and open no stall, and withdraw a stall in force
  (P5F-01); accepting a stall's easy week starts the track's block, and the run that ends it opens no stall (P5F-02); a
  track-scope easy week leaves `lastEasyWeekEnd` alone, marks `EASY_WEEK_ENDED` on its track and holds back no reactive
  plan easy week (P5F-05); a stall's `EASY_WEEK` is blocked `RECENT_EASY_WEEK` within `minGapDays` of the plan's or the
  track's easy week or while one is in force, priced again once the days pass, and refused when accepted after the
  run's plan easy week (P2F-03); a loved exercise or a strength goal's main lift younger than 12 weeks, its range and
  set options blocked or absent, is recommended the easy week and never the swap, and with nothing else passing no
  passing option (P2F-04); a range alternative at the same load that moves the shown range by less than the coarse
  step's widening is not offered (N7); every swap option carries the swapped-in method, a beginner's double track
  swapping to a linear main lift giving `swapTo.method` double to linear (P1F-03); the shipped per-stack cable entries
  offer their finer swaps (P1F-05); a swap the entry lists only as `harder` is never a PAIN candidate, the generator's
  pick included (D-071).
- **Stage 6 final round (this section's owner):** a top-set track whose run is evidence only opens no stall, and a
  stall's range change re-anchors from the top set alone (4 reps at 67.5 kg to 8-12 at 57.5 kg, never 65 kg), from the
  counted exposure before a ticked one, and `AT_MINIMUM_LOAD`'s lower range stays at the lightest load (P2F-02); a
  find-a-weight track logged once and then a pain report in the same run is calibrated at the logged load, held, and
  rendered under the reduction, with `KEEP_REDUCED` quoting the reduced load; a session logged only under an overlay
  calibrates at its load, at the base effort when its RPE is logged; an incomplete one does not (N10); every set at the
  top at a ceiling or a coarse step holds the load and sets the target to the top (`REPS_UP`, `ALL_SETS_AT_TOP`), the
  local plan's target included, and a kept app swap at the heaviest dumbbell opens at that ceiling with no week-one note
  (P4F-04, P4F-03); with nothing passing, the recommended option is a blocked one (P4-02); a local-only plan's coarse
  jump restarts at the shown floor (FR-02, p7); a kept heavier weight's restarted target survives the run (FR-02, p9);
  `RESTRUCTURE_SHORTER` at a logged pace of 1.6 carries the pace and the logged and estimated minutes, asks the
  generator for `{holdVolume: true, pace}`, recommends the layout that fits the cap at that pace, and the closest when
  none does (N8); an option blocked by C5 or `TIME_CAP` carries `overBudget` with `withinCap` (P5F-04); recalculation's
  time gate times a reps-only crunch on 10-30 (P8-F01).
- **Stage 6 close-out (this section's owner):** under the health flag the time gate counts the routine note's
  cool-down (one more press set at 2,931 s against a 2,880 s budget is blocked `TIME_CAP`, and passes at 2,631 s
  without the flag), a rules release that lengthens the cool-down makes the re-fitted flagged plan breach the local C5
  with `KEEP_AS_IS` at the cap every session fits (60), and the logged pace is measured against the estimate with the
  cool-down (38.3 minutes, pace 1.39) (P6L-01, D-081); when no layout fits at the pace, the closest is recommended
  though it takes a muscle below its floor or lowers its sets, a tie goes to the layout without a trade-off, and a
  layout that fits still ranks first (N16, D-084).
- **Carries (2.23):** distance then load on `short_distance_weight`, duration then load on `weight_duration`, the cap,
  two fails, overlays.
- **Versions:** the no-silent-change check (E17), `applyDiff` reproduces the candidate, hash chain failures name the
  file, the `state` and `prescription` kinds, `noteVersion` (a `state` version keeps every routine note and writes
  nothing; a `prescription` version renames the label in every routine note).
- **Write planning:** content, label-only, un-retire, reuse, POST with consent, retire-last order (E17: every
  `prescription` version writes each active routine, a `state` version writes none); free-account cap.
- **Rollback:** scopes `all`, `structure`, `loads` and `--track`, each keeping the head's `lastExposureAt` and
  `reentryAt`; safety carry-over (E17); validator block; the ledger untouched; payloads equal the target's except the
  routine note's version label; a restored `restSource` `user` rest that the current `rest.ranges` reject, with no
  decision for its slot in the head's profile, is kept, its `REST_OUTSIDE_RANGE` recorded and listed in the preview,
  and the candidate passes (2.19 step 4, edge case 75); a restored pair that the re-fit splits records no
  `REST_OUTSIDE_RANGE` for either member: the first member's 0 s and the last member's round rest become the plan's
  rests, snapped into their range (edge case 76); a restored pair the user formed that C17 now rejects is split the
  same way, with no question (edge case 78); `--scope loads` keeps the head's rests and pairs.
- **Corrections:** E18 (easier applied, harder reported, superseded reported) through the sync design's repair.
- **Properties** (fixed-seed generators in the test files, no dependencies): (1) a re-run with nothing new produces
  no version and no write, at any `runAt`; (2) identical inputs give byte-identical previews; (3) one run over a log
  equals one run per workout when the lifter followed each prescription; (4) targets never fall within a block; (5)
  every invariant of 2.3 holds after every transition; (6) `rx.load` never rises under `PAIN_HOLD` or an easy week;
  (7) reversing an overlay restores the pre-overlay payload hash; (8) every candidate passes the no-silent-change check;
  (9) every prescribed load is a grid load; (10) a proposal id is stable while its trigger holds; (11) with no profile
  change and unchanged inputs, 2.22 steps 1 to 5 add no `REFIT`, `SAFETY_SWAP` or `PROFILE_RESTRUCTURE`, whatever app
  edits the run adopts; (12) no track is discounted twice for the same days (the gap starts at the later of its last
  exposure and `reentryAt`), also across a rollback, which keeps the head's two dates (2.19 step 2).
- **Fixtures** (`test/fixtures/hevy/`): `user-kg` (a 66-day break → re-entry; RPE from October; warm-up, failure and
  drop sets; weighted and assisted pull-ups; plank durations; an edited and a deleted workout → corrections);
  `user-lbs` (no RPE → drop-off gates; a pound load stored both ways; a kettlebell logged in kg); `routine-states` (an
  automatic update is not an adoption; an app edit pins the track; a deleted routine); `user-not-pro` (the 4-routine
  cap → reuse, POST blocked).
- **Apply against the local fake API:** exact request payloads for a restructure (retire last), a rollback across a
  restructure (un-retire), a deleted routine (POST only with consent), and an easy week and its reversal.
- **Persona simulations (§11):** several weeks of synthetic logs per persona with progress, a stall, missed sessions,
  in-app edits, an easy week and its reversal, a rollback, and a final re-run with nothing new; assert the sequence of
  version kinds and changelog kinds.

## 8. Alternatives considered

| # | Alternative | Why not chosen |
| --- | --- | --- |
| A1 | Recompute the whole plan from all history on every run, with a decision log, an activation log and a content-addressed workout ledger (the functional-recompute draft's core) | Editing an old workout, or changing the rules or engine, silently re-derives the past; rollback needs recursive effective-set semantics and a "set aside" list; causes need four derivations per run; all per-set history is stored for good. Its strongest parts were grafted. |
| A2 | A per-workout fold inside a run | A later, slightly weaker workout at the same load erases an increase earned earlier in the same run, so results depend on how often the skill runs (E9 P4). |
| A3 | Restart target after a load increase = predicted reps at the new load minus 1 (persisted draft) | §8's own example restarts at the bottom; simpler; batching invariance becomes exact. |
| A4 | A fixed relative-jump threshold for widening (10 %) | Arbitrary; the range-aware `need` covers it with no extra parameter. |
| A5 | Widening as a transition shown only after the old top is reached (persisted draft) | The lifter reaches 15 reps and gets no load increase without warning; the stateless top is visible from the start. |
| A6 | Drop-off that pushes effort, or three drop-off bands | No validated mapping; one threshold that can only hold a load. |
| A7 | Following a lighter load at once (functional draft) | One bad day would drop the plan; twice in a row is followed. |
| A8 | Undo of a single decision through a decision log (functional draft) | Rollback scopes over snapshots (structure, loads, one track) cover the use cases without a second mechanism. |
| A9 | Exact rollback that sets later workouts aside, with "reinclude" (functional draft) | The same effect (later workouts are not re-applied) without the bookkeeping. |
| A10 | Keyframes plus chained diffs for versions | Full snapshots are tens of kilobytes; a rollback is a copy and every version verifies alone. |
| A11 | Automatic graduation from linear to double progression (persisted draft) | It changes the rep scheme, which §9 treats as a proposed change. |
| A12 | Re-entry only as a proposal when no workout happened for 14 days (functional draft) | Misses exercises not yet trained after the lifter returns; per-exercise gaps instead. |
| A13 | A private discount table (5, 10, 20 %) in this design (both drafts) | §7 and §6 describe one gap discount; the strength module owns it. |
| A14 | Rollback that clears every overlay and ceiling (persisted draft) | Drops pain holds and restores pre-layoff loads; safety comes first. |
| A15 | Retire writes first (persisted draft) | An interruption could leave a session without a routine to train from. |
| A16 | Linear progression only when one step is at most 5 % of the load (persisted draft) | Excludes most light beginner lifts that §6 assigns to linear loading. |
| A17 | Reversing pain reductions automatically at the next run | Safety first (§1); §10's pain rule needs the user's report. |
| A18 | Applying a planned easy week automatically, or at safety priority (persisted draft) | Planned easy weeks are routine (priority 4) and proposed. |
| A19 | Re-anchoring a range change on the first set at the new bottom (functional draft) or on the best set plus one rep (persisted draft) | With a steep drop-off the median set lands below the new range at once: on E6's 10, 9, 8 at 55 kg the functional rule keeps 55 kg in 10-15; on 12, 9, 8 both rules keep 55 kg. The median set plus one rep gives 50 kg in both cases. |

### 8.1 Errors found in the drafts, and the fix here

- **Functional recompute.** (1) A drop-off never gated a load increase, although §9 asks for effort to be inferred
  from drop-off when no RPE is logged (fixed: 2.5). (2) Its per-workout fold discarded an increase earned earlier in
  the same run (fixed: 2.7, E9 P4). (3) At the rep cap with a coarse step it added the load anyway, inviting a load
  that then fails twice (fixed: `COARSE_STEP` proposal, E4). (4) Weighted bodyweight at 0 kg added divided by zero in
  the widening formula, which sent the top to the cap (fixed: effective load, E15). (5) Exercises not yet trained
  after a return kept their old loads (fixed: per-exercise gaps, E12). (6) Its layoff example says 32 days for
  2026-10-20 to 2026-11-22, which is 33 calendar days, and its run protocol quotes 33 for the same case (the tier is
  the same either way).
- **Persisted state machine.** (1) T18 let `PAIN_HOLD` tracks decide `HOLD` or `LOAD_DOWN` while T26 made every exposure
  under an overlay evidence only (fixed: evidence only, 2.4). (2) Rollback cleared all overlays and ceilings while
  keeping `PAIN_HOLD`, whose invariant needs its overlay, and restored pre-layoff loads (fixed: 2.19). (3) Low-confidence
  estimates went to `CALIBRATING` with an empty load, contrary to §7 (fixed: T1, T2). (4) Linear loading required a step
  of at most 5 % (fixed: A16). (5) Planned easy weeks sat at safety priority with one plan proposal per run, so they
  could crowd out a time-cap restructure (fixed: priority 4). (6) A "too hard" check-in shifted drop-off bands by one
  and so almost never held a load (fixed: 2.5). (7) Section 14 cites "example P9", and P6, P9 and P10 are missing from
  its table (fixed: E9 lists P1 to P10). (8) Its own re-entry discount table differs from the strength module's (fixed:
  A13).
- **Both drafts.** Easy weeks, pain reductions and discounts multiplied the stored value, which for an assisted
  exercise is the assistance: "10 % lighter" removed assistance and made the exercise harder (fixed: scaling works on
  the effective load and rounds in the easier direction, 2.2; E15).

## 9. Open questions

Each has a safe default in force until it is settled.

1. **Track identity across the two designs.** This design shares one progression track across the slots that prescribe
   the same template the same way; the reconciliation-and-sync design keys tracks by slot (`A0`). Safe default: slots
   keep the sync design's keys for reconciliation and exposure keys (`<workoutId>@A0`); each slot references one
   progression track; one decision per track per run consumes the open exposures of all its slots, and its basis lists
   them. `DESIGN.md` settles the schema.
2. **Evidence for drop-off as effort.** Neither draft found a study mapping rep drop-off to reps in reserve. Safe
   default: drop-off only holds a load increase, at a fall of at least 2 reps and 25 % of the first set, and only for
   targets with `rirMin ≥ 2`. If the registry finds no source, the rules file labels the threshold an engineering
   heuristic with low confidence.
3. **Placeholder signature after the live check.** Whether a workout logged from an API-written ranged routine ticks to
   the range start (H-APP-7, H-APP-9; live check 5.1 item 9, which needs the owner's consent for a test workout).
   Safe default: the sync design's `possiblePlaceholder` signature (target weight and range start, no RPE), which
   never makes a stall and asks after two sessions.
