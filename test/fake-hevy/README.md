# Local fake of the Hevy API

An in-memory stand-in for `https://api.hevyapp.com`, used by every test that exercises a Hevy write and by the
client, end-to-end and persona tests (`docs/DESIGN.md` section 12.1). It serves synthetic data only, listens on
`127.0.0.1`, and never contacts Hevy. Package S4-17; it imports no engine module, so the engine is never tested
against itself.

- `server.mjs`: `startFakeHevy`, the HTTP layer, request recording, fault injection, and a by-hand mode.
- `state.mjs`: the account (seeds, read and write semantics, the operations that stand in for the Hevy app).

## Starting it

```js
import { startFakeHevy, createFakeClock } from '../fake-hevy/server.mjs';

const fake = await startFakeHevy({ seed: 'user-kg', clock: createFakeClock('2026-11-21T09:00:00Z') });
// fake.url      'http://127.0.0.1:<port>'  (use it as HEVY_BASE_URL)
// fake.key      the key the fake accepts    (DEFAULT_FAKE_KEY unless opts.key was given)
// fake.control  FakeControl (below)
// fake.requests RecordedRequest[] (append-only; tests may truncate it with `requests.length = 0`)
await fake.close();
```

`startFakeHevy(opts)` takes `{seed?, key?, clock?, variants?, extraTemplates?, port?}`: `seed` defaults to `"empty"`,
`port` to 0 (any free port), `clock` to `createFakeClock()` (manual, starting at `DEFAULT_START`,
`2026-11-21T00:00:00.000Z`), `extraTemplates` to none (see Seeds).

By hand: `node test/fake-hevy/server.mjs --seed user-kg --port 4010 [--key K] [--now 2026-11-12T08:00:00Z]` prints
`{"url", "seed", "key"}` (the key's source, never its value) and runs until Ctrl+C. The default key is
`DEFAULT_FAKE_KEY` in `state.mjs`: a synthetic test key, not a real one.

Other exports: `createFakeClock(startIso?)` (`{now(): string, advance(ms)}`; `startIso` needs `Z` or an offset;
`advance` refuses negative values),
`DEFAULT_FAKE_KEY`, `DEFAULT_START`, `DEFAULT_VARIANTS`, `SEEDS`, `loadSeed(name)` (the seed's data, deep-copied).
`state.mjs` also exports `createFakeState` (the account without HTTP) and `expressErrorPage`.

## Seeds

| Seed | Content |
| --- | --- |
| `user-kg` | every file of `test/fixtures/hevy/user-kg/`: user info, the full pull (26 workouts) plus the events feed (3 new workouts, 1 edit, 1 deletion), 43 templates, 3 folders, 5 routines, 6 body measurements |
| `user-lbs` | `test/fixtures/hevy/user-lbs/`: a pounds user, 10 workouts, 41 built-in templates, 3 body measurements, no routines or folders |
| `user-not-pro` | the `user-not-pro` user info (`is_pro: false`) and the 41 built-in templates; nothing else |
| `empty` | a synthetic kg Pro user (`fixture_empty`) and the 41 built-in templates; nothing else |

Built-in templates are the same 41 in every seed (D-010: the full catalog stays in the git-ignored cache). The
built-in-only seeds carry them because every Hevy account sees the built-in catalog (H-EX-5); that the API serves a
key whose account lost Pro is itself an assumption (`user-not-pro`, fixture README assumption 19).
`extraTemplates` adds more built-ins to any seed, for a caller that needs more of that library than the 41: an array
of templates with the live list's eight keys (H-EX-1; `is_custom` false, `thumbnail_url` may be left out and is then
null). One whose id the seed already lists is left out, and each takes its place in the list's title order. The
Stage 6 persona driver passes every built-in the database maps (`test/personas/driver/run.mjs`).

**Time and the seeds.** Every read answers as of the fake's time: a seeded workout is visible from its `created_at`
and shows the latest version whose `updated_at` has passed, a seeded deletion takes effect at its `deleted_at`, and a
seeded body measurement appears at its `created_at`. Routines and folders have no history in the fixtures, so a seeded
routine or folder is visible from its `created_at` with its recorded content and `updated_at`, even while that
`updated_at` still lies ahead (at the full-pull clock below, `user-kg`'s Upper and Lower already show their state of
2026-11-18 and 2026-11-16). The last seeded timestamp is 2026-11-19T21:10:08.925Z in `user-kg` and
2026-11-18T18:30:20.293Z in `user-lbs`; from then on every seeded record is in its recorded state. At the default
clock everything in the fixtures has happened, so `user-kg` is the README's "current history" (28 workouts), and
every exchange in `user-kg/`, `user-lbs/`, `user-not-pro/` and `errors/` (with the `user-kg` seed) is answered byte
for byte (status, content type and body), except five. Four, `user-kg/` `workouts-page-1.json` to
`workouts-page-3.json` and `workouts-count.json`, were recorded at the full pull of
**2026-11-12T08:00:00Z** (fixture README): start the fake with `clock: createFakeClock('2026-11-12T08:00:00Z')` to get
them byte for byte, then advance the clock past 2026-11-19T21:10:08.925Z to see the rest. `errors/rate-limited.json`
needs `control.inject({method: 'GET', path: '/v1/workouts', outcome: {status: 429}})`. The `routine-states/` series
is not a seed (it uses its own ids); rebuild it through the API and `control` (a POST, `logWorkout`, `appEdit`,
`deleteRoutine`), which gives the same content with the fake's ids and timestamps.

Writes and control operations may run at any time, also before the last seeded timestamp (the `routine-states/`
rebuild starts on 2026-11-10); what they change joins the seeded timeline. An amended workout's version takes its
place by time, so a seeded edit or deletion recorded after it still happens at its own time; a folder created before
a seeded folder's `created_at` sits below that folder once it appears; and a change to a seeded routine whose recorded
`updated_at` lies ahead moves the fake's time past that `updated_at` (next paragraph).

**The fake's time** is the clock's `now()`, never earlier than a timestamp the fake itself wrote. Every timestamp the
fake writes comes from the clock: a write takes the fake's time, so records written at the same instant share it. A
change to an existing record (a PUT, an app edit, an amended or deleted workout, a deleted routine or folder) never
takes effect at or before that record's previous timestamp: when the fake's time has not passed it (the very instant
of the previous write, or a seeded routine whose recorded `updated_at` lies ahead), the fake first advances the clock
to 1 ms after it and applies the change at that time, so the record's `updated_at` always moves forward on a write
(R-09-090, DESIGN 7.5 step 6). A refused request or operation leaves the clock where it was. `logWorkout`'s routine
update takes the workout's `created_at` + 300 ms, or 1 ms after the routine's previous `updated_at` when that is
later, and advances the clock to it.

**Instants.** Every instant given to the fake (the clock's start and each `now()`, `--now`, `logWorkout`'s `startTime`
and `endTime`, an edited workout's `start_time` and `end_time`) must be an ISO 8601 date-time with `Z` or an offset,
such as `2026-11-20T10:00:00Z`; one without throws, because JavaScript would read it in the host's time zone and the
same test would give different data on different machines. Date query parameters are read as a server running in
UTC reads them (rows below), so they never depend on the host's time zone either.

**Ids** are deterministic: UUID-v4-shaped strings derived from the seed name and a per-kind counter (routines,
workouts, custom templates), folder ids counting up from the seed's highest folder id (from 1000001 when it has
none), and custom-template create responses counting 1, 2, 3. The same seed and the same calls give the same ids and
timestamps, byte for byte.

## What it reproduces

Status: **live** (confirmed by a live read, 2026-11-20, or by the gate-5 live check's API part, 2026-12-07,
summarised in PLATFORM-FACTS section 5.1), **documented** (OpenAPI or portal), **third-party** (reported by others,
not seen by us), **assumed** (our choice where nothing is known). Ids are PLATFORM-FACTS rows; "fixture A*n*" is
assumption *n* of `test/fixtures/hevy/README.md`. A test that relies on an assumed behaviour should say so; the live
check's remaining items (PLATFORM-FACTS section 5.1) can flip any of them.

| Behaviour | Status |
| --- | --- |
| Route matching first: an unknown path, or a method a path does not have (every DELETE and PATCH), gets 404 `text/html; charset=utf-8` with Express's page `Cannot <METHOD> <path>`, with or without a key | live for GET (H-ACC-9, PLATFORM-FACTS 4.2); assumed for other methods |
| Then the key: a missing or wrong `api-key` gets 401 `text/html; charset=utf-8`, body `InvalidApiKey`, before validation and lookup; an `Authorization` header is ignored | live (H-ACC-9); a revoked key answering the same is fixture A12 |
| Then the write windows: per kind, fixed windows that start with the first request: 20 `PUT /v1/routines/{id}`, 40 `POST /v1/routines`, 20 `POST /v1/routine_folders` per 5 minutes of fake time; over the limit 429 with an empty body and no content type | documented (H-ACC-2); counting every keyed attempt, before validation, is assumed |
| Envelopes and key order of every read: `{data}` user info, `{page, page_count, <list>}` lists, `{routine}` by id, bare workout, folder and template by id, `{exercise_history}`, `{workout_count}` | live and documented (H-RD-1 to H-RD-11; fixture README "Shape authority") |
| Page sizes: default and maximum 10, templates 100; above the maximum 400 `{"error": "pageSize must be less than or equal to 10"}` (or 100) | live (H-RD-2, H-RD-6, H-RD-7, H-RD-8, H-ACC-9); the same on the events feed is assumed |
| `page` or `pageSize` not an integer, or below 1: 400 `{"error": "<name> must be an integer"}` or `"... must be greater than or equal to 1"` | assumed |
| A page past `page_count` returns an empty list; an empty list is `{page: 1, page_count: 0, <list>: []}` | assumed (H-RD-2; fixture A7) |
| Workout list newest first by `start_time` | assumed (fixture A4) |
| Routine list: routines of each folder in folder order, then routines without a (live) folder, each group oldest `created_at` first | assumed (fixture A6) |
| Folder list by `index`; `index` is the folder's position among live folders | documented order rule (H-RT-2); positional index assumed |
| Templates sorted by title ignoring case, spaces and punctuation, custom ones interleaved | live (fixture README, shape authority 9) |
| Body measurements newest date first | assumed (H-RD-8) |
| `GET /v1/routines/{id}` unknown or deleted: 404 `{"error": "Routine not found"}` | live (H-ACC-9) |
| Other by-id misses (workout, template, folder never seen): 404 with no body | documented (H-RD-11, H-EX-7, H-RT-8) |
| A folder deleted in the app: 404 `{"error": "Routine folder not found"}` (the documented 404 description) | assumed (DESIGN 12.1, H-RT-8) |
| Events feed: one event per workout holding its latest state; `{type: "updated", workout}`, or only `{type: "deleted", id, deleted_at}` for a deleted workout; newest first by event time (`updated_at` or `deleted_at`); `since` (default `1970-01-01T00:00:00Z`) compared with the event time, inclusive; `since` is read as an ISO 8601 date or date-time, one without `Z` or an offset as UTC; anything else gets 400 `{"error": "since must be a valid date"}` | documented shapes (H-RD-4); semantics fixture A2 and A3; inclusive, the UTC reading and the 400 assumed |
| Exercise history: one entry per set (warm-ups included) of every live workout using the template, newest workout first, sets in order; `start_date` and `end_date` compared with `workout_start_time`, both inclusive, each read like `since` (an ISO 8601 date or date-time, no zone meaning UTC); an unknown template gives an empty list; any other date gets 400 `{"error": "Invalid request parameters or date format"}` | live fields (H-RD-5); order and filter fixture A5; the rest assumed |
| `POST /v1/routine_folders`: 201 with the folder wrapped as `{routine_folder: folder}`, `index` 0, every other folder one place down; `title` must be a string | live (H-RT-2, 2026-12-07: wrapped, `id` a number, `index` 0, the title echoed); the folder's other keys and the shift documented; variant `folderEnvelope: "bare"` gives the documented bare folder |
| `POST /v1/routines`: 201 `{routine}` with ids, `index` on exercises and sets, exercise `title` from the template, `rep_range` only on ranged sets (last key) | live (H-RT-3, H-RT-5, 2026-12-07: `{routine}` an object; the routine, exercise and set keys and every sent value as read back) |
| The routine-level `notes` is stored (see `snapshot()`) but not returned by any read or write response | live (H-RT-9, 2026-12-07: neither the POST answer nor a GET carries it); variant `routineNoteReadable` |
| A routine POST or PUT stores each exercise note trimmed at both ends (JavaScript's `trim()`), so every answer, read and `snapshot()` shows it trimmed; inside the note, line breaks, tabs, non-Latin text, emoji and `@` are kept; a null or omitted note is null. Notes edited through `control` (`appEdit`, `logWorkout`) are stored as given | live for PUT (H-LM-5, 5.1 item 7, 2026-12-07: two spaces at each end trimmed, the inner line breaks and tab kept); POST trimming the same way, whitespace other than spaces, and a note of only whitespace stored as `""` assumed; the app's own saves are unchecked (5.1 item 8) |
| `POST` without `folder_id`: 400 `{"error": "Invalid routine folder id: undefined"}`; a `folder_id` that is not a live folder: the same with the number | third-party (H-RT-3); the second assumed |
| `PUT /v1/routines/{id}` replaces the routine: omitted exercise fields become null, an omitted routine `notes` clears the stored note; an omitted `folder_id` keeps the folder; `created_at` kept, `updated_at` moves | live (H-RT-7, 5.1 item 6, 2026-12-07: 200 `{routine}`, the same id, the content as sent, removed exercises and sets gone, omitted exercise `notes` and `rest_seconds` cleared to null, a later `updated_at`, the folder kept without `folder_id`); clearing the routine-level note cannot be read back (H-RT-9); `created_at` kept assumed |
| PUT `folder_id`: omitted or equal to the routine's current folder id keeps the routine there, also when that folder was deleted in the app (`deleteFolder`); `null` moves it to My Routines; any other id that is not a live folder gets 400 `{"error": "Invalid routine folder id: <id>"}` and writes nothing | assumed (DESIGN 7.4 sends the plan's `folder_id` on every PUT; `docs/design/reconciliation-and-sync.md` treats a deleted plan folder as information that matters only for a recreation) |
| Request validation, strict at every level, the first problem reported as 400 `{"error": "..."}`: unknown key `Unrecognized key(s) in object: '<key>'`; `rep_range: null` `Expected object, received null`; a non-number where a number belongs `Expected number, received nan` | third-party (H-RT-7, PLATFORM-FACTS 4.2); `rep_range: null` live (5.1 item 6c, 2026-12-07: 400 JSON with that error, nothing written) |
| Other validation texts in the same style: `Required`, `Expected string, received <type>`, `Expected number, received null` (a null `rep_range` bound on POST, `notes: null` on POST), `Expected integer, received float` (`reps`, `superset_id`, `rest_seconds`, `distance_meters`, `duration_seconds`), `Invalid enum value. Expected ..., received '<x>'` (set `type`, template enums) | assumed |
| A template id not in the account's catalog: 400 `{"error": "Invalid exercise template id: <id>"}` | assumed |
| More than 150 sets in a routine: 400 `{"error": "A routine can have at most 150 sets"}` | assumed (H-LM-3: the limit is documented, the API's answer is not) |
| PUT on an unknown or deleted routine: 404 `{"error": "Routine doesn't exist or doesn't belong to the user"}` (after validation) | documented (H-RT-7) |
| A body that is not valid JSON: 400 Express HTML page `Bad Request`; a body without a JSON content type is ignored (then `Required`) | assumed (Express defaults; H-LM-5 notes the HTML 400) |
| `POST /v1/exercise_templates`: 200 `{"id": <integer>}`; the listed template gets a UUID id, `is_custom: true`, `thumbnail_url: null`, the read-side type (`bodyweight_reps` lists as `bodyweight_weighted`, `bodyweight_assisted_reps` as `bodyweight_assisted`) | documented (H-EX-6); read-side names live (H-EX-2, H-EX-5) |
| Free account (`is_pro: false`): a fifth routine gets 403 `{"error": "routine-limit-exceeded", "message": ...}`, an eighth custom exercise 403 `{"error": "exceeds-custom-exercise-limit", "message": ...}` (the documented example messages) | documented (H-LM-4) |
| No deletes, workout writes, measurement writes or pinned notes through HTTP | documented (H-LM-1, H-LM-6) |
| JSON responses as `application/json; charset=utf-8`, compact `JSON.stringify` | fixture A21 |

## Variants

`variants` (at start) or `control.setVariants(partial)` (any time); an unknown name or value throws.

| Variant | Default | Other values | Effect |
| --- | --- | --- | --- |
| `folderEnvelope` | `"wrapped"` | `"bare"` | `"wrapped"`: folder POST answers `{routine_folder: folder}`, as Hevy does (live, H-RT-2); `"bare"`: the bare folder, the 201 openapi.json documents, for tests of the client's envelope handling |
| `routineEnvelope` | `"object"` | `"array"`, `"empty"` | routine POST and PUT answer `{routine: [routine]}`, or an empty body with the same status (third-party, H-RT-3, H-RT-7) |
| `routineNoteReadable` | `false` | `true` | routines carry `notes` (after `folder_id`) in every response (not what Hevy does: H-RT-9 is settled live; kept for tests of a readable routine-level note) |
| `fillRangedReps` | `null` | `"start"` | a written ranged set with `reps` null stores `reps` = the range start (live: ranged sets with numeric `reps`, H-RT-9, [SYN E19]) |
| `dropOneSet` | `false` | `true` | a written routine loses the last set of its first exercise with sets, so the read-back differs from the request (13.3 `verification`) |
| `keepUpdatedAt` | `false` | `true` | a PUT leaves `updated_at` unchanged (13.3 `verification`, R-09-090) |

## Faults

`control.inject({method?, path?, times?, after?, outcome})` queues a fault; the first queued fault that matches a
request takes it. `method` defaults to any; `path` is an exact path, a template with `{name}` segments (`/v1/routines/{id}`)
or a RegExp, default any; `after` (default 0) lets that many matching requests through first, so
`{method: 'POST', path: '/v1/routines', after: 1, outcome: 'applyThenTimeout'}` hits the second routine POST; `times`
(default 1, or `Infinity`) is how many matching requests it then takes. Outcomes:

- `{status, body?, contentType?}`: that response instead of the real one (nothing is written). An object body is sent
  as JSON, a string as `text/html` unless `contentType` says otherwise, no body as an empty one.
- `"timeout"`: no response, nothing written; the connection stays open until the client gives up or `close()`.
- `"reset"`: the connection is destroyed, nothing written.
- `"applyThenTimeout"`: the request is handled (a write happens), then no response.
- `"applyThenEmpty"`: the request is handled; a success answers its status (201 for a folder or routine POST) with
  an empty body, a failure answers normally.

`control.clearFaults()` drops every queued fault. Faulted requests are recorded like any other.

## Recorded requests

Every request that reaches the fake is appended to `requests` as `{method, path, query, body, at, apiKey}`: `path`
without the query string, `query` the decoded parameters as strings, `body` the parsed JSON (the raw text if it is not
JSON, `null` when empty), `at` the fake's time, and `apiKey` only `"present"` or `"absent"`; the key's value is never
recorded.

## FakeControl: what the Hevy app does

Never reachable over HTTP. Each throws on a missing routine, workout, folder or template, or a malformed argument.

| Operation | Effect |
| --- | --- |
| `clock` | the FakeClock in use (`clock.advance(ms)` moves the fake's time) |
| `logWorkout({routineId?, startTime, endTime, exercises, updateRoutineValues = true, rangedExempt = true, structure = "keep", title?, description = ""})` | stores a workout as Hevy returns it (`created_at` and `updated_at` from the clock; `startTime` and `endTime` are ISO instants with `Z` or an offset, written back as `YYYY-MM-DDTHH:MM:SS+00:00`; title the routine's, else Morning, Afternoon or Evening Workout by the UTC hour) and returns it; it appears in lists, the count, exercise history and as an `updated` event. With `updateRoutineValues` and a live routine, Hevy's automatic update (H-APP-1): routine exercises are matched to logged ones by template, in order of occurrence; every set of each fixed exercise (no set with `rep_range`) takes the logged `weight_kg`, `reps`, `duration_seconds`, `distance_meters` and `custom_metric` by set index, warm-ups included; ranged exercises are left alone when `rangedExempt` (H-APP-2) or overwritten with their ranges removed when false (the H-APP-9 failure case). `structure: "update"` ("Update Routine", H-APP-3) rebuilds the routine from the workout: its exercise order, set counts, set types and supersets; a matched exercise keeps its notes, rest and set values (taking the logged values only under the update rule above), a new one gets null notes and rest and the logged values. The routine's `updated_at` becomes the workout's `created_at` + 300 ms (the fixture shows 308 ms), or 1 ms after its previous `updated_at` when that is later, whenever it is updated |
| `exercises` of `logWorkout` and `editWorkout` | Hevy's workout shape: `{exercise_template_id, superset_id?, notes?, sets: [{type?, weight_kg?, reps?, distance_meters?, duration_seconds?, rpe?, custom_metric?}]}`; camelCase (`templateId`, `supersetId`, `weightKg`, `distanceMeters`, `durationSeconds`, `customMetric`) is accepted too; missing values are null, `type` defaults to `normal` |
| `editWorkout(id, mutate)` | an amended workout: `mutate` gets a deep copy and edits it in place or returns a new one (or is a patch object merged at the top level); the fake keeps `id` and `created_at`, re-indexes, refills titles and sets a new `updated_at` (`start_time` and `end_time` must keep `Z` or an offset); the feed then holds one `updated` event with this state. The amended version takes its place by time: a seeded version recorded later still replaces it at its own `updated_at` |
| `deleteWorkout(id)` | deleted in the app: gone from lists, the count, history and GET by id (404); the feed holds only a `deleted` event |
| `appEdit(routineId, ops)` | editor changes, applied in order, then indexes renumbered and `updated_at` bumped; returns the routine. Ops (indexes 0-based, against the routine as edited so far): `{op: "swap", exercise, templateId, sets?}` (new template, `notes` null, rest and superset kept, the same set count and types prefilled with the values of the last logged sets of that template, null without history, no ranges; `sets` replaces them), `{op: "addExercise", templateId, at?, sets?, notes?, rest_seconds?, superset_id?}` (default: the last logged sets as fixed values, else one empty set), `{op: "removeExercise", exercise}`, `{op: "moveExercise", from, to}`, `{op: "addSet", exercise, at?, set?}` (default: a copy of the last set), `{op: "removeSet", exercise, set}`, `{op: "moveSet", exercise, from, to}`, `{op: "editSet", exercise, set, type?, weight_kg?, reps?, distance_meters?, duration_seconds?, custom_metric?, rep_range?}` (`rep_range: null` removes the range), `{op: "setRest", exercise, seconds}`, `{op: "setSuperset", exercise, supersetId}`, `{op: "editNote", exercise, text}`, `{op: "clearNote", exercise}` (null), `{op: "appendNote", exercise, text}` (a new line after the existing note), `{op: "rename", title}`, `{op: "moveToFolder", folderId}` (null for My Routines) |
| `webEditorSave(routineId, {repRangeMode = false})` | a save from hevy.com's editor: the routine note becomes null, every exercise note null, and every `rep_range` is dropped unless `repRangeMode` (PLATFORM-FACTS 4.4); `updated_at` bumped |
| `deleteRoutine(id)` | deleted in the app: GET 404 `{"error": "Routine not found"}`, left out of lists, PUT 404 |
| `deleteFolder(id)` | deleted in the app: GET 404 JSON, left out of the list, later folders move up, a routine POST into it gets 400; its routines stay as they are, still showing its id, and a PUT that keeps that id succeeds while a PUT moving another routine into it gets 400 (assumed; the PUT `folder_id` row above) |
| `setPro(boolean)`, `revokeKey()`, `setKey(key)` | `is_pro` in user info and the free-account limits; every keyed request 401 until `setKey`; `setKey` makes another key the valid one |
| `setVariants(partial)` | changes variants mid-test |
| `inject(fault)`, `clearFaults()` | see Faults |
| `snapshot()` | a deep copy at the fake's time: `{at, user, keyRevoked, variants, folders, routines (each with its stored routine-level notes), workouts, templates, bodyMeasurements, deleted: {folders, routines, workouts}}` |

## Harness helpers (`test/helpers/`)

- `temp-state.mjs`: `makeTempState({label?, setProcessEnv = true})` creates a fresh temporary folder for
  `GYM_PLANNER_STATE_DIR` (`plans/`, `.cache/`, `.secrets/`, `.tmp/` live under it, as `statePaths` resolves them).
  While it is active this process has `GYM_PLANNER_STATE_DIR` set to it and no `HEVY_API_KEY` or `HEVY_BASE_URL`;
  `cleanup()` deletes the folder and restores them (nested states restore in order). It offers `dir`, `env`, `paths`,
  `resolve`, `writeFile`, `writeInbox(name, value)` (returns the flag value `plans/_inbox/<name>`),
  `writeKeyFile(key)` (`.secrets/hevy.env`, mode 0600), `readJson`, `readText`, `exists`, `listFiles` and `fileHashes`;
  JSON is written UTF-8 with 2-space indents and a final LF.
- `run-cli.mjs`: `runCli(args, {state, fake?, key?, env?, cwd?, timeoutMs = 120000, input?, noStateDir?})` runs
  `node engine/cli.mjs <args>` (the absolute script path when `cwd` is not the repository root) with no shell and an
  environment built from scratch by `buildChildEnv`: `GYM_PLANNER_STATE_DIR`, `HEVY_BASE_URL` (the fake's URL, which
  must be `http://127.0.0.1:<port>` or `http://localhost:<port>`, DESIGN 4.3), `HEVY_API_KEY` when `key` is a string
  (a blank one included), `TZ=UTC`, plus `env` (a null value removes a variable) and, on Windows, `SystemRoot`,
  `windir` and `ComSpec`. `env` may not name `GYM_PLANNER_STATE_DIR`, `HEVY_BASE_URL` or `HEVY_API_KEY`, in any
  letter case: those come only from `state`, `fake` and `key`. It resolves to `{code, signal, timedOut, stdout,
  stderr, json, args}`, `json` being stdout parsed as one JSON document or null. A state is required. `noStateDir:
  true` exists only for the `BASE_URL_REFUSED` test: the child then runs outside test mode, where the engine resolves
  the repository's real `plans/`, `.cache/` and `.secrets/`, so it also requires `fake` and a non-blank `key` (the
  engine takes a key from the environment before the key file, so it never reads the real key, and any request goes
  to the fake, never to Hevy). Each refusal throws a `TypeError` before a child starts.
