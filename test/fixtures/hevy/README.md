# Synthetic Hevy API fixtures

Recorded-exchange fixtures for the Hevy client, the local fake of the Hevy API and the fixture-based tests. They
run with no network and no key.

**All data here is synthetic.** Users, workouts, routines, folders, titles, notes, descriptions, ids, timestamps,
body measurements and every number in a set were invented for these files. Three things are real, and none of them
is the owner's data:

- **Built-in exercise templates** are copied verbatim (id, title, type, muscles, equipment, `is_custom`,
  `thumbnail_url`) from Hevy's public catalog as returned on 2026-11-20. Only 41 of the 451 built-ins are included
  (DECISIONS D-010). The two custom templates are invented.
- **Error responses** reproduce what Hevy returned to the read-only probes of 2026-11-20 (status and body text, and
  the content type where it was recorded), except the 429, whose shape comes from Hevy's documentation.
- **Field names, types, nullability and key order** follow the live shapes of 2026-11-20, then
  `docs/PLATFORM-FACTS.md`, `docs/HEVY-API.md` and the OpenAPI document (see "Shape authority" below).

## Format

Each file is one GET exchange:

```json
{
  "request": { "method": "GET", "path": "/v1/workouts", "query": { "page": "1", "pageSize": "10" } },
  "response": { "status": 200, "body": { "page": 1, "page_count": 3, "workouts": [] } }
}
```

- `request.query` holds every query parameter as a decoded **string**, exactly as it appears in the URL, and is `{}`
  when there is none. `request.path` has no query string. Match a request on method, path and query.
- `request.headers` appears only in `errors/invalid-api-key.json`. It holds the all-zero fake key used by the
  2026-11-20 probes, never a real key.
- `response.headers` appears only where the response is not JSON (the 401, the HTML 404 and the 429). A string `body`
  is raw text to send verbatim with that content type. Every other response is JSON, sent as
  `application/json; charset=utf-8`.
- Object keys are in the order Hevy returned them live (for example `rest_seconds` after `sets` in a routine
  exercise, and `rep_range` last in a routine set). JSON key order carries no meaning; it only helps byte-level diffs.

## Conventions

| Item | Value in the fixtures | Source |
| --- | --- | --- |
| `start_time`, `end_time`, `workout_start_time`, `workout_end_time` | `2026-07-06T17:05:12+00:00` (25 characters) | live maximum length 25; exact format assumed |
| `created_at`, `updated_at`, `deleted_at` | `2026-07-06T18:05:01.412Z` (24 characters) | live maximum length 24 (`deleted_at` not seen live); exact format assumed |
| Body measurement `date` | `2026-11-15` | live and OpenAPI |
| Workout, routine, user and custom-template ids | lowercase UUID v4 strings | live: 36-character strings; custom template ids were UUIDs |
| Built-in template ids | 8 characters, including the non-hex `32HKJ34K` | live catalog |
| Folder and body-measurement ids | integers | live |
| `index` on exercises and sets | 0-based, consecutive | OpenAPI examples; not verified live |
| `superset_id` | numbered from 0 within each workout or routine; `null` outside supersets | Hevy's web client (H-APP-8) |
| Workout `description` | `""`, except the 11-08 workout and the edited copy of the 10-27 workout | live: always a string, never null |
| Workout `media` | `[]` | live: always empty |
| `rpe` | `null`, or one of 6, 7, 7.5, 8, 8.5, 9, 9.5, 10 | H-RD-10 |
| Pound loads, ×0.45359237 | the exact decimal product, e.g. 225 lb = `102.05828325` | H-LM-2 |
| Pound loads, ÷2.20462 | the JavaScript double, e.g. 225 lb = `102.05840462301894` | Hevy's web app (H-LM-2); storage precision undocumented, so compare with a tolerance |

## Scenarios and files

### `user-kg/`: kilogram user, Pro, RPE on some sets

The story: from 2026-07-06 the user trains with two routines of their own, "Upper" and "Lower" (in "My Routines",
`folder_id` null), plus unplanned sessions. After 2026-08-07 there is a 66-day break. They return on 2026-10-12 at
lower loads and start logging RPE. A full pull of the workouts was taken on **2026-11-12T08:00:00Z**. After it, three
workouts were logged, the workout of 2026-10-27 was edited and the workout of 2026-11-03 was deleted. On 2026-11-19 a
planner created the folder "Full Body 3x - v1" with three routines, not yet used. Everything except the full pull was
recorded on 2026-11-20.

| File | Request | Carries |
| --- | --- | --- |
| `user-info.json` | `/v1/user/info` | `{data: {…}}` envelope; `weight_unit` kg, `distance_unit` kilometers, `is_pro` true |
| `workouts-page-1.json` | `/v1/workouts` page 1, pageSize 10 | 10 workouts, 2026-11-11 back to 2026-10-21, `page_count` 3; includes the pre-edit copy of the edited workout and the later-deleted workout |
| `workouts-page-2.json` | page 2 | 10 workouts, 2026-10-19 back to 2026-07-20; the 66-day gap falls inside this page |
| `workouts-page-3.json` | page 3 | 6 workouts, 2026-07-17 back to 2026-07-06 |
| `workouts-count.json` | `/v1/workouts/count` | `{workout_count: 26}`, recorded with the full pull |
| `workout-events-page-1.json` | `/v1/workouts/events` page 1, pageSize 10, `since` 2026-11-01T00:00:00Z | 9 `updated` events and 1 `deleted` event, newest first; `page_count` 2 |
| `workout-events-page-2.json` | the same, page 2 | 1 `updated` event |
| `workout-by-id.json` | `/v1/workouts/4a668d20-2e06-4749-9854-f3fec1d95072` | bare `Workout`: the edited workout as it is after the edit |
| `exercise-templates-page-1.json` | `/v1/exercise_templates` page 1, **pageSize 25** | 25 templates, `page_count` 2 |
| `exercise-templates-page-2.json` | page 2, pageSize 25 | 18 templates; 41 built-ins and 2 custom in all |
| `exercise-template-by-id.json` | `/v1/exercise_templates/b58f93c5-e752-4fa3-bb84-89e5dc516822` | bare `ExerciseTemplate`: the custom "Incline Cable Y Raise" |
| `exercise-history-D04AC939.json` | `/v1/exercise_history/D04AC939` | 40 entries, every Squat (Barbell) set of the current history: warm-ups, a failure set, a 0-rep set, RPE from October on |
| `exercise-history-D04AC939-since-2026-10-01.json` | the same with `start_date` 2026-10-01T00:00:00Z | the 20 entries from workouts that started on or after that date |
| `routine-folders-page-1.json` | `/v1/routine_folders` page 1, pageSize 10 | "Full Body 3x - v1" (id 2210457, index 0), then two empty folders, "Mobility" (id 2041718, index 1) and "Archive" (id 1802233, index 2) |
| `routine-folder-by-id.json` | `/v1/routine_folders/2210457` | bare `RoutineFolder` |
| `routines-page-1.json` | `/v1/routines` page 1, pageSize 10 | 5 routines: "Day 1 - Squat focus", "Day 2 - Hinge focus", "Day 3 - Press focus" (folder 2210457), "Upper" and "Lower" (`folder_id` null) |
| `body-measurements-page-1.json` | `/v1/body_measurements` page 1, pageSize 10 | 6 entries with `id` and `created_at`, newest date first; one entry has only `fat_percent` |

Key ids: "Upper" `8c78d01a-8bf0-4846-a21f-78ed5ebf1cc6`, "Lower" `67acf6ba-b6ed-49a6-bfe0-aacda663417d`, "Day 1"
`787f9088-eb5a-476c-9cc1-9967b7b20585`, "Day 2" `23e2f790-72b0-4f09-99e1-4cb4589dd4cb`, "Day 3"
`40267fe4-3c6b-4259-a2d3-5557ac8dd643`, edited workout `4a668d20-2e06-4749-9854-f3fec1d95072`, deleted workout
`663e0a20-02f1-42a6-b259-3d0931047c84`, custom templates `b58f93c5-e752-4fa3-bb84-89e5dc516822` ("Incline Cable Y
Raise", `weight_reps`, used) and `bfda897f-3734-4a6b-838e-d7128c2388de` ("Wall Tibialis Raise", `reps_only`, unused).

Applying the events to the full pull gives the current history: 28 workouts (26, minus the deleted one, plus three
new ones, with the edited one replaced). The exercise history and the "Upper" and "Lower" routines match that
current history.

Routines in `routines-page-1.json`:

- **The planner folder** ("Day 1" to "Day 3"): working sets carry `rep_range` with `reps` null; the one warm-up set
  carries a one-value range (`{start: 8, end: 8}`); some sets have `weight_kg` null (with a "find your working
  weight" note); Lateral Raise and Face Pull form a superset pair (`superset_id` 0, rest 0 on the first, 90 on the
  second), as do Bicep Curl and Triceps Rope Pushdown in "Day 2"; every exercise has a DO, HOW, PROGRESS and SWAP
  note of at most 400 characters, without "@"; Plank sets carry `duration_seconds`; Pull Up (Assisted) carries
  assistance in `weight_kg`; `updated_at` equals `created_at`.
- **"Upper" and "Lower"** (made in the app): Hevy's automatic update has rewritten the fixed-rep exercises to the
  weights and reps of the latest workout from each routine (2026-11-18 and 2026-11-16), warm-ups included, and
  `updated_at` follows that workout's save by under a second. Ranged exercises kept their own values (Lat Pulldown
  45 kg while 50 kg was logged). "Lower" also carries two shapes seen live: Leg Press sets with a range and numeric
  `reps` together, and Lying Leg Curl sets with an open range (`end` null). Hanging Leg Raise has `rest_seconds` null.
- No routine has a routine-level `notes` key, and unranged sets have no `rep_range` key (both as seen live).

### `user-lbs/`: pound user, no RPE anywhere

Ten workouts (Push, Legs, Pull) from 2026-10-01 to 2026-11-18, all without a routine. Every load was entered in
pounds. Workouts on 2026-10-01, 10-08, 10-15, 10-26 and 11-09 store `lb × 0.45359237`; workouts on 2026-10-05, 10-12,
10-19, 11-02 and 11-18 store `lb ÷ 2.20462`. One workout uses one factor throughout.

| File | Request | Carries |
| --- | --- | --- |
| `user-info.json` | `/v1/user/info` | `weight_unit` lbs, `distance_unit` miles, `is_pro` true |
| `workouts-count.json` | `/v1/workouts/count` | `{workout_count: 10}` |
| `workouts-page-1.json` | `/v1/workouts` page 1, pageSize 10 | 10 workouts, `page_count` 1, `rpe` null on every set |
| `exercise-templates-page-1.json` | `/v1/exercise_templates` page 1, pageSize 25 | 25 built-ins, `page_count` 2 |
| `exercise-templates-page-2.json` | page 2, pageSize 25 | 16 built-ins; no custom templates |
| `routines-page-1.json` | `/v1/routines` page 1, pageSize 10 | empty list (shape assumed, see below) |
| `routine-folders-page-1.json` | `/v1/routine_folders` page 1, pageSize 10 | empty list (shape assumed) |
| `body-measurements-page-1.json` | `/v1/body_measurements` page 1, pageSize 10 | 3 entries whose `weight_kg` are pound conversions (182, 183.5 and 185 lb) |

Pound loads: barbell (Bench Press 95 to 205 lb, Squat 135 to 245 lb with 225 lb stored both ways on 2026-10-05 and
2026-10-15, Deadlift 135 to 335 lb, Overhead Press 105 to 110 lb), dumbbell per dumbbell (Incline Bench Press 55 to 60
lb, Dumbbell Row 70 to 80 lb, Bicep Curl 30 to 35 lb, Lateral Raise 17.5 and 20 lb, Goblet Squat 60 and 70 lb) and
machine (Chest Press 150 to 160 lb, Leg Press 360 to 400 lb, Seated Leg Curl 90 to 100 lb, Leg Extension 110 lb, Lat
Pulldown 140 to 150 lb, Triceps Rope Pushdown 50 to 55 lb). **Exception on purpose:** Kettlebell Swing is logged in
whole kilograms (24 and 32 kg), as when a user switches one exercise to kg in the app (PLATFORM-FACTS 4.4, "Units per
exercise").

### `user-not-pro/`

| File | Request | Carries |
| --- | --- | --- |
| `user-info.json` | `/v1/user/info` | a kilogram user with `is_pro` false: the free-account path (H-ACC-5, H-LM-4) |

### `errors/`

| File | Request | Response | Source |
| --- | --- | --- | --- |
| `workouts-page-size-11.json` | `/v1/workouts` pageSize 11 | 400 `{"error": "pageSize must be less than or equal to 10"}` | live, 2026-11-20 |
| `routines-page-size-11.json` | `/v1/routines` pageSize 11 | 400, same text | live |
| `routine-folders-page-size-11.json` | `/v1/routine_folders` pageSize 11 | 400, same text | live |
| `body-measurements-page-size-11.json` | `/v1/body_measurements` pageSize 11 | 400, same text | live |
| `exercise-templates-page-size-101.json` | `/v1/exercise_templates` pageSize 101 | 400 `{"error": "pageSize must be less than or equal to 100"}` | live |
| `routine-not-found.json` | `/v1/routines/00000000-0000-0000-0000-000000000000` | 404 `{"error": "Routine not found"}` | live |
| `invalid-api-key.json` | `/v1/user/info` with an invalid `api-key` | 401, `text/html; charset=utf-8`, body `InvalidApiKey` | live probe with a fake key (H-ACC-9); Hevy answers the same to a missing, empty, fake or malformed key |
| `unknown-route.json` | `/v1/pinned_notes` | 404, `text/html; charset=utf-8`, Express page "Cannot GET /v1/pinned_notes" | live, byte-identical to the recorded body (PLATFORM-FACTS 4.2) |
| `rate-limited.json` | `/v1/workouts` page 1 | 429 with an empty body and no headers | **shape assumed** from Hevy's rate-limit page ("an HTTP 429 with an empty body and no Retry-After header", H-ACC-2); never observed, content type unknown |

### `routine-states/`: one routine through reconciliation

Routine `5b2ab5ff-3577-42c2-a208-dc0551a7797b`, "A - Full Body", in folder 2206981 ("Full Body 2x - v1"). It is
independent of the `user-kg` timeline but uses templates from the `user-kg` catalog. Each subdirectory answers the
same request, `GET /v1/routines/5b2ab5ff-3577-42c2-a208-dc0551a7797b`, at a later moment.

| File | Carries |
| --- | --- |
| `a-planner-written/routine.json` | As the planner saved it on 2026-11-10: Squat and Bench Press ranged 6-10 (80 and 60 kg), Leg Extension **fixed** 3 × 12 at 40 kg (no `rep_range`), Lat Pulldown ranged 10-15 with `weight_kg` null, Lateral Raise and Triceps Rope Pushdown as a superset (`superset_id` 0), DO/HOW/PROGRESS/SWAP notes |
| `a-planner-written/routine-folder.json` | `GET /v1/routine_folders/2206981`, bare folder |
| `b-after-auto-update/workout.json` | `GET /v1/workouts/20bcff1d-b7f3-4d90-a315-5184205af49f`: the workout logged from the routine on 2026-11-17 (`routine_id` set; Leg Extension 45 kg × 12, 12, 10; RPE on Squat and Bench Press; Lat Pulldown 50 kg) |
| `b-after-auto-update/workout-events-page-1.json` | `GET /v1/workouts/events`, `since` 2026-11-10T19:00:00Z: that workout as the only `updated` event |
| `b-after-auto-update/routine.json` | After Hevy's automatic update: only Leg Extension changed, to 45 kg × 12, 12, 10, the logged values; `updated_at` 0.3 s after the workout's `created_at`; ranged exercises unchanged (Lat Pulldown still null) |
| `c-after-app-edit/routine.json` | After an in-app edit on 2026-11-19, on top of b: Bench Press (index 1) swapped for Incline Bench Press (Dumbbell) with prefilled fixed sets (3 × 10 at 24 kg, no range, `notes` null, rest 150 kept); one Squat set removed (2 sets left, re-indexed); text appended to the Lat Pulldown note ("Use the V handle, not the wide bar."); Leg Extension keeps the values from b |
| `d-deleted/routine.json` | 404 `{"error": "Routine not found"}` after the routine was deleted in the app |

## Awkward cases and where they are

Dates below are `user-kg` workouts in 2026: 07-06 Upper, 07-08 Lower, 07-10 Evening, 07-13 Upper, 07-15 Lower, 07-17
Evening, 07-20 Upper, 07-22 Lower, 07-25 Morning, 07-28 Upper, 07-30 Lower, 08-07 Evening, then 10-12 Upper, 10-14
Lower, 10-16 Evening, 10-19 Upper, 10-21 Lower, 10-27 Evening (edited), 10-29 Upper, 11-02 Lower, 11-03 Afternoon
(deleted), 11-04 Upper, 11-06 Evening, 11-08 "Sunday cardio 🏃", 11-09 Lower, 11-11 Upper; after the full pull, only in
the events: 11-13 Evening, 11-16 Lower, 11-18 Upper.

| Case | Where |
| --- | --- |
| No RPE anywhere in one user's history | `user-lbs` (every set `rpe` null) |
| RPE on some sets, only 6, 7, 7.5, 8, 8.5, 9, 9.5, 10 | `user-kg` from 10-12 on, on the barbell lifts, Incline Bench Press (Dumbbell) and one failure set; all eight values occur; most accessory sets and every set before the gap have `rpe` null |
| Warm-up sets | first sets of Bench Press and Squat in every `user-kg` Upper and Lower workout; `user-lbs` Bench Press, Squat and Deadlift |
| Failure sets | last Bicep Curl set of every Upper workout (`rpe` null, except 10-19 with `rpe` 10); Push Up on 07-17; Squat on 07-30 |
| Drop sets | Triceps Rope Pushdown on 10-19, 11-04, 11-11 and 11-18; the "Upper" routine |
| Supersets | Lateral Raise + Triceps Rope Pushdown (`superset_id` 0) in every Upper workout; Incline Cable Y Raise + Face Pull on 07-25; Chest Dip (Weighted) + Pull Up on 11-06; the planner routines; `routine-states` |
| Custom exercise | Incline Cable Y Raise on 07-25, 10-27 and 11-13 |
| Gap of more than 60 days | 08-07 to 10-12 (66 days) |
| Return at lower loads | 10-12 Bench Press 50 kg (65 kg on 07-28), 10-14 Squat 60 kg (87.5 kg on 07-30), 10-16 Pull Up (Assisted) after weighted pull-ups, 11-06 Chest Dip (Weighted) +5 kg (+17.5 kg on 08-07) |
| `reps_only` sets with null weight | Pull Up (07-17, 11-06), Push Up (07-17, 08-07), Crunch (07-17, 08-07, 11-06), Hanging Leg Raise (every Lower workout, 11-08), Walking Lunge (11-08) |
| `bodyweight_weighted` (`weight_kg` is added load) | Pull Up (Weighted) 07-10 +10, 08-07 +12.5, 11-13 +5; Chest Dip (Weighted) 07-10, 08-07, 11-06 |
| `bodyweight_assisted` (`weight_kg` is assistance) | Pull Up (Assisted) 10-16 25 kg, 10-27 20 kg; planner "Day 3" 15 kg |
| Duration exercise | Plank in every Lower workout and on 11-08 (`duration_seconds` set, `reps` and `weight_kg` null); Stair Machine (Floors) on 07-25 and 11-08 with floors in `custom_metric`; Plank sets in "Lower" and "Day 3" |
| `short_distance_weight` | Farmers Walk on 07-10, 08-07, 10-16 and 11-08 (`weight_kg` and `distance_meters`, `reps` null) |
| Dumbbell work logged per dumbbell | Incline Bench Press (Dumbbell) 07-10 24 kg, 10-16 18 kg, 11-13 22 kg; Shoulder Press (Dumbbell) 07-25; Bulgarian Split Squat (Dumbbell); Lateral Raise and Bicep Curl (Dumbbell); all `user-lbs` dumbbell work |
| Unilateral work | Single Arm Cable Row on 07-10 (reps per side) and 10-27 (left and right logged as six separate sets, with an exercise note saying so); Bulgarian Split Squat (Dumbbell) 07-17, 10-16, 11-13; `user-lbs` Dumbbell Row |
| More than 12 reps, up to 30 | Standing Calf Raise up to 18, Lateral Raise up to 16, Push Up 18-30, Crunch 25-30, Walking Lunge 20; `user-lbs` Lateral Raise, Leg Extension, Goblet Squat, Kettlebell Swing |
| Typo outliers | 07-20 Lateral Raise (Dumbbell) set 2 at **1000 kg** (the other sets 10 kg); 08-07 Push Up set 2 with **300 reps** (the other sets 30 and 24) |
| Workout with and without `routine_id` | every Upper and Lower workout points at "Upper" or "Lower"; all other `user-kg` workouts and every `user-lbs` workout have `routine_id` null |
| Workout edited later (`updated` event) | 10-27 (`4a668d20-…`): the full-pull copy has title "Evening Workout", Single Arm Cable Row at 25 kg and `description` ""; the `updated` event and `workout-by-id.json` have "Back and shoulders", 27.5 kg, "Weights corrected after the session." and `updated_at` 2026-11-15T20:03:27.118Z |
| Workout deleted (`deleted` event) | 11-03 "Afternoon Workout" (`663e0a20-…`, 6 minutes, two Leg Extension sets): in the full pull; `deleted` event with `deleted_at` 2026-11-14T07:41:09.512Z |
| Extra: completed working set with 0 reps | Squat on 07-15, last set 82.5 kg × 0, with the note "Missed the last set." (sets saved before the iOS 3.2.5 zero-rep warning, PLATFORM-FACTS H-APP-7 and 4.4) |
| Extra: same exercise twice in one workout | 11-06: Bench Press (Barbell) at index 0 and again at index 3 |
| Extra: non-ASCII title, non-empty description | 11-08 "Sunday cardio 🏃", description "Easy pace." |
| Extra: non-hex built-in id; built-in with null thumbnail | Walking Lunge `32HKJ34K` (logged 11-08); Climbing `E23F1F2B` (`thumbnail_url` null, catalog only) |
| Extra: catalog-only types | Stair Machine (Steps) `steps_duration`, Running `distance_duration`, Warm Up and Climbing `duration`; Wall Tibialis Raise (custom, unused) |
| Extra: new workouts after a full pull | 11-13, 11-16 and 11-18 exist only as `updated` events |
| Extra: one pound load stored two ways | `user-lbs` Squat 225 lb as `102.05840462301894` (10-05) and `102.05828325` (10-15) |
| Extra: per-exercise unit | `user-lbs` Kettlebell Swing in whole kilograms |
| Extra: empty folders | `user-kg` "Mobility" and "Archive" |
| Extra: measurement without a weight | `user-kg` 2026-10-18 entry with only `fat_percent` |

## Shape authority, and where the live shape differs from the OpenAPI document

Order of authority: the live shapes recorded by `tools/live-probe.mjs` on 2026-11-20, then `docs/PLATFORM-FACTS.md`,
then `docs/HEVY-API.md`, then the OpenAPI document (`.cache/platform/hevy-openapi.json`). Where the live shape and the
OpenAPI document differ, these fixtures follow the live shape:

1. **Template `type` values.** Live read-side names are `bodyweight_weighted` and `bodyweight_assisted`, plus
   `floors_duration` and `steps_duration`. The OpenAPI type enum (create side) names `bodyweight_reps` and
   `bodyweight_assisted_reps` and lacks the stair types. The fixtures use the live names (DECISIONS D-015).
2. **Routine not found.** Live: `GET /v1/routines/{id}` for an unknown id answers 404 `{"error": "Routine not
   found"}`. The OpenAPI document lists only 200 and 400 for that route.
3. **Page-size errors.** Live: 400 with a JSON body `{"error": "pageSize must be less than or equal to 10"}` (100
   for templates). The OpenAPI document gives a bodiless 400 described as "Invalid page size" ("Invalid page or
   pageSize" for body measurements).
4. **`rep_range` on unranged routine sets.** Live GETs leave the key out (it was never `null`). The OpenAPI document
   lists it as a nullable property, and third-party reports said `rep_range: null`. The fixtures leave it out.
5. **Routine set combinations seen live** and kept here: a set with both a `rep_range` and numeric `reps`, and a
   range with `end` null. The OpenAPI document allows both but does not describe them.
6. **Body measurements.** Live entries carry `id` (integer) and `created_at`, which the OpenAPI `BodyMeasurement`
   schema lacks, and they leave out unset measurement fields instead of returning `null`.
7. **Workout `description`.** Live: always a string (empty when unset). The OpenAPI document makes it nullable.
8. **Key order.** Live routine exercises put `rest_seconds` after `sets`, and live routine sets put `rep_range` last;
   the OpenAPI property order differs.
9. **Catalog order.** Live templates come sorted by title, ignoring case, spaces and punctuation, with custom
   templates interleaved. The OpenAPI document states no order. The fixtures reproduce the live order.
10. **No routine-level `notes`.** Live routines had no `notes` key, consistent with the OpenAPI `Routine` schema.
    The request bodies accept one; whether a read ever returns it is still open (H-RT-9).

## Assumed shapes

Everything below is an assumption: not observed live, and either undocumented or documented only in the OpenAPI
document. Tests that depend on one should say so.

1. **Timestamp formats**: `+00:00` for start and end times, `.sssZ` for `created_at`, `updated_at` and `deleted_at`,
   inferred from the live maximum lengths (25 and 24 characters); the live format itself was not recorded.
2. **`deleted` events**: `{type: "deleted", id, deleted_at}` from the OpenAPI `DeletedWorkout`; the live events
   sample held only `updated` events.
3. **Event-feed semantics** (H-RD-4, undocumented): one event per workout holding its latest state; new workouts
   appear as `updated` (consistent with the live sample, which held only `updated` events, each with the full
   workout); a deleted workout yields only a `deleted` event; events are ordered newest first by event time
   (`updated_at`, or `deleted_at`); `since` is compared with the event time, so a workout that started before
   `since` and was edited after it appears. Duplicate events are not modelled.
4. **Workout list order**: newest first by `start_time` (implied by the portal's "five latest workouts" example,
   not verified live).
5. **Exercise history**: newest workout first, sets in index order within a workout; `start_date` compared with
   `workout_start_time`.
6. **Routine and folder list order**: not recorded live; the fixtures list the planner routines first and folders
   by `index`.
7. **Empty lists** (`user-lbs` routines and folders): `{"page": 1, "page_count": 0, "<key>": []}`. Neither the
   `page_count` of an empty list nor the answer to page 1 of an empty list has been observed.
8. **`index` is 0-based** (OpenAPI examples), not verified live.
9. **By-id envelopes**: bare `Workout`, `ExerciseTemplate` and `RoutineFolder`, and `{routine: …}` for a routine,
   are from the OpenAPI document. The live probe called no by-id route with the key except the routine not-found
   probe.
10. **List wrappers** `page` and `page_count` for workouts, routines, folders and templates come from the OpenAPI
    document; the probe read `page_count` and the list key from them but recorded their shape only for the events
    and body-measurement lists.
11. **The 429** (empty body, no headers): from Hevy's portal text only.
12. **The 401 for a real but revoked key**: assumed identical to the recorded fake-key 401 (H-ACC-9 found the same
    response for every bad key it tried).
13. **Body measurement with only `fat_percent`**: an OpenAPI field never seen live; leaving out `weight_kg` follows
    the live habit of omitting unset fields.
14. **Sets without reps or load**: duration, distance and floors sets have `reps` null, and `weight_kg` null where
    the type has no load. The OpenAPI document allows `null`; live history had no such sets.
15. **Non-null `rpe`, `distance_meters`, `duration_seconds` and `custom_metric` on workout sets**: OpenAPI types;
    live history had none.
16. **Workout exercise notes stay `null`** except three short ones (one on the deleted workout). Live workout notes
    were rare and short while routine notes were long, so routine notes are evidently not copied into workouts;
    workouts started from a routine therefore carry no note.
17. **Hevy's automatic update** (H-APP-1, H-APP-2): it rewrites the weight and reps of every set of a fixed-rep
    exercise, warm-ups included, to the logged values right after the workout is saved, and leaves ranged
    exercises alone. Whether API-written ranges earn that exemption is unverified (H-APP-9); no fixture models
    a ranged exercise being rewritten.
18. **The in-app swap** (state c): the swapped-in exercise keeps the set count and rest timer, has values prefilled
    from history as fixed reps with no range, and has `notes` null.
19. **`is_pro` false with a working key** (`user-not-pro`): whether the API serves a key after Pro lapses is
    undocumented (PLATFORM-FACTS 4.1).
20. **Pound precision**: the stored `weight_kg` for pound entries is the exact product or the JavaScript quotient;
    Hevy's storage precision is undocumented (H-LM-2).
21. **JSON content type** `application/json; charset=utf-8` for every JSON response: recorded live only on a JSON
    401 (the OAuth bearer probe); the other JSON responses were recorded without their headers.

## Not included

- **Write responses** (POST and PUT for routines, folders and custom templates): their live shapes are unconfirmed
  (H-RT-2, H-RT-3, H-RT-7, H-EX-6), and the local fake implements writes itself.
- **404s for a workout, template or folder by id**: Hevy documents no body for them and none was observed.
- **A page past `page_count`**: undocumented (H-RD-2, H-RT-9).
- **Workout media**, the **OAuth bearer 401** (out of scope; the client sends only `api-key`) and **per-exercise
  unit settings** (not in the API).
