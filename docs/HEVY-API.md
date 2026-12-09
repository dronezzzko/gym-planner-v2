# Hevy public API digest

Source: `https://developers.hevy.com/openapi.json`, fetched 2026-11-20 (local copy `.cache/platform/hevy-openapi.json`, 43252 bytes, SHA-256 `40de75c410088e03af1d2ab6b81f079de62f900a9535445ef6f368ada45ee5cf`; a second fetch the same day returned identical bytes). The document declares `openapi` `3.0.0`, `info.title` "Hevy Public API Docs" and `info.version` `0.0.1`.

**This file is a digest, not the specification: where it and the OpenAPI document disagree, the OpenAPI document wins.** Descriptions are paraphrased; field names, enum values, numbers and example values are copied from the document. It records only what the OpenAPI document states; facts from the developer portal or from live calls belong in `docs/PLATFORM-FACTS.md`.

Coverage: 24 operations on 16 paths, 29 component schemas, 2 security schemes.

## Contents

- [How to read this digest](#how-to-read-this-digest)
- [Server and authentication](#server-and-authentication)
- [Endpoint index](#endpoint-index)
- Endpoints: [Workouts](#workouts-endpoints), [Users](#users-endpoints), [Routines](#routines-endpoints), [ExerciseTemplates](#exercisetemplates-endpoints), [RoutineFolders](#routinefolders-endpoints), [ExerciseHistory](#exercisehistory-endpoints), [Measurements](#measurements-endpoints)
- [Component schemas](#component-schemas)
- [Gotchas](#gotchas)

## How to read this digest

- **Required**: `yes` when the parent object's `required` array names the field, or when a parameter or request body has `required: true`. Every other field shows `no`, including all fields of objects that have no `required` array.
- **Nullable**: `yes` when the field has `nullable: true`. `no` means the document does not mark it nullable (OpenAPI 3.0 then does not allow `null`).
- **Type**: copied from `type` and `format`; `number` and `integer` are kept exactly as written. A linked name means the field is a `$ref` to that component schema, described under [Component schemas](#component-schemas).
- **Field paths**: `a.b` is property `b` of the inline object `a`; `a[]` stands for the items of array `a`.
- **Constraints**: `enum`, `default`, `maximum` and `readOnly`, as given. The document uses no other constraint keywords (no `minimum`, `minLength`, `maxLength`, `pattern` or `maxItems`).
- **Values** are in backticks. Strings are shown without quotes; `null` is JSON null. **Example** is the document's `example` value.
- **Description** paraphrases the document's text. A `—` means the document gives nothing for that column.

## Server and authentication

- Server: `https://api.hevyapp.com` (the only entry in `servers`). Every path starts with `/v1/`.
- Security scheme `apiKey`: `type: apiKey`, `in: header`, `name: api-key`.
- Security scheme `oauth`: `type: http`, `scheme: bearer`.
- Document-level `security`: `[{"apiKey":[]},{"oauth":[]}]`. Each array entry is an alternative, so either scheme alone satisfies it: an `api-key` request header, or an `Authorization: Bearer <token>` header.
- Operations with their own `security`: 0. Every operation therefore uses the document-level rule.
- Documented response codes, across all operations: `200`, `201`, `400`, `403`, `404`, `409`, `413`, `415`, `500`. None is `401` or `429`.
- The document states no rate limits: a case-insensitive search of it for `rate`, `throttl`, `quota` and `429` finds nothing. That is a fact about the document only, not about the API.

## Endpoint index

| Method | Path | Summary | Request body | Success response | Other documented codes |
| --- | --- | --- | --- | --- | --- |
| `GET` | [`/v1/workouts`](#get-v1workouts) | Lists workouts, one page at a time. | — | `200` `{ page, page_count, workouts: Workout[] }` | `400` |
| `POST` | [`/v1/workouts`](#post-v1workouts) | Creates a workout. | `PostWorkoutsRequestBody { workout: {…} }` | `201` `{ workout: Workout[] }` | `400` |
| `GET` | [`/v1/workouts/count`](#get-v1workoutscount) | Returns how many workouts the account has. | — | `200` `{ workout_count }` | — |
| `GET` | [`/v1/workouts/events`](#get-v1workoutsevents) | Lists, page by page, the workout updates and deletions since a given time, newest first. | — | `200` `PaginatedWorkoutEvents { page, page_count, events: (UpdatedWorkout or DeletedWorkout)[] }` | `500` |
| `GET` | [`/v1/workouts/{workoutId}`](#get-v1workoutsworkoutid) | Returns one workout in full, looked up by its id. | — | `200` `Workout` | `404` |
| `PUT` | [`/v1/workouts/{workoutId}`](#put-v1workoutsworkoutid) | Changes an existing workout. | `PostWorkoutsRequestBody { workout: {…} }` | `200` `Workout` | `400` |
| `GET` | [`/v1/user/info`](#get-v1userinfo) | Returns the profile of the authenticated user. | — | `200` `UserInfoResponse { data: UserInfo }` | `404` |
| `POST` | [`/v1/workouts/{workoutId}/images`](#post-v1workoutsworkoutidimages) | Attaches an image to a workout, placed after any media it already has. | `raw bytes` as `image/jpeg`, `image/png`, `image/webp` | `201` `Workout` | `400`, `404`, `413`, `415` |
| `GET` | [`/v1/routines`](#get-v1routines) | Lists routines, one page at a time. | — | `200` `{ page, page_count, routines: Routine[] }` | `400` |
| `POST` | [`/v1/routines`](#post-v1routines) | Creates a routine. | `PostRoutinesRequestBody { routine: {…} }` | `201` `{ routine: Routine }` | `400`, `403` |
| `GET` | [`/v1/routines/{routineId}`](#get-v1routinesroutineid) | Returns one routine, looked up by its id. | — | `200` `{ routine: Routine }` | `400` |
| `PUT` | [`/v1/routines/{routineId}`](#put-v1routinesroutineid) | Changes an existing routine. | `PutRoutinesRequestBody { routine: {…} }` | `200` `{ routine: Routine }` | `400`, `404` |
| `GET` | [`/v1/exercise_templates`](#get-v1exercise_templates) | Lists the exercise templates the account can use, one page at a time. | — | `200` `{ page, page_count, exercise_templates: ExerciseTemplate[] }` | `400` |
| `POST` | [`/v1/exercise_templates`](#post-v1exercise_templates) | Creates a custom exercise template. | `CreateCustomExerciseRequestBody { exercise: {…} }` | `200` `{ id }` | `400`, `403` |
| `GET` | [`/v1/exercise_templates/{exerciseTemplateId}`](#get-v1exercise_templatesexercisetemplateid) | Returns one exercise template, looked up by its id. | — | `200` `ExerciseTemplate` | `404` |
| `GET` | [`/v1/routine_folders`](#get-v1routine_folders) | Lists the account's routine folders, one page at a time. | — | `200` `{ page, page_count, routine_folders: RoutineFolder[] }` | `400` |
| `POST` | [`/v1/routine_folders`](#post-v1routine_folders) | Creates a routine folder at index 0; every existing folder's index goes up by one. | `PostRoutineFolderRequestBody { routine_folder: {…} }` | `201` `RoutineFolder` | `400` |
| `GET` | [`/v1/routine_folders/{folderId}`](#get-v1routine_foldersfolderid) | Returns one routine folder, looked up by its id. | — | `200` `RoutineFolder` | `404` |
| `GET` | [`/v1/exercise_history/{exerciseTemplateId}`](#get-v1exercise_historyexercisetemplateid) | Returns the recorded history of one exercise template. | — | `200` `{ exercise_history: ExerciseHistoryEntry[] }` | `400` |
| `GET` | [`/v1/body_measurements`](#get-v1body_measurements) | Lists the authenticated user's body measurements, one page at a time. | — | `200` `{ page, page_count, body_measurements: BodyMeasurement[] }` | `400` |
| `POST` | [`/v1/body_measurements`](#post-v1body_measurements) | Creates the body measurement entry for one date; answers 409 when that date already has an entry. | `BodyMeasurement` | `201` no body | `400`, `409` |
| `GET` | [`/v1/body_measurements/{date}`](#get-v1body_measurementsdate) | Returns the body measurement entry for one date. | — | `200` `BodyMeasurement` | `404` |
| `PUT` | [`/v1/body_measurements/{date}`](#put-v1body_measurementsdate) | Replaces the entry for a date: every field is written, and any field left out becomes `null`. | `PutBodyMeasurement` | `200` no body | `400`, `404` |
| `PUT` | [`/v1/body_measurements/{date}/image`](#put-v1body_measurementsdateimage) | Sets the progress picture of an existing body measurement entry, replacing any picture it already has. | `raw bytes` as `image/jpeg`, `image/png`, `image/webp` | `200` `BodyMeasurement` | `400`, `404`, `413`, `415` |

## Workouts endpoints

### GET /v1/workouts

Lists workouts, one page at a time.

- Tag: `Workouts`.
- Auth: `api-key` header or `Authorization: Bearer` token (document-level `security`, not overridden).

Parameters:

| Name | In | Type | Required | Constraints | Example | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `page` | query | `integer` | no | default `1` | — | Page to fetch; must be 1 or higher. |
| `pageSize` | query | `integer` | no | default `10`; maximum `10` | — | Items per page; at most 10. |

Request body: none.

Responses:

- `200`: One page of workouts. Body (`application/json`): `object` with these fields:
  - `page`: `integer`; example `1`. Page number of this response.
  - `page_count`: `integer`; example `5`. How many pages exist in total.
  - `workouts`: array of [Workout](#workout).
- `400`: The page size is not valid. Body: none documented.

### POST /v1/workouts

Creates a workout.

- Tag: `Workouts`.
- Auth: `api-key` header or `Authorization: Bearer` token (document-level `security`, not overridden).

Parameters: none.

Request body (required).

- `application/json`: [PostWorkoutsRequestBody](#postworkoutsrequestbody).

Responses:

- `201`: Workout created. Body (`application/json`): `object` with these fields:
  - `workout`: array of [Workout](#workout). The new workout, wrapped in an array that has one element.
- `400`: The request body is not valid. Body (`application/json`): `object` with these fields:
  - `error`: `string`. Error text.

### GET /v1/workouts/count

Returns how many workouts the account has.

- Tag: `Workouts`.
- Auth: `api-key` header or `Authorization: Bearer` token (document-level `security`, not overridden).

Parameters: none.

Request body: none.

Responses:

- `200`: Workout total. Body (`application/json`): `object` with these fields:
  - `workout_count`: `integer`; default `42`. Number of workouts on the account.

### GET /v1/workouts/events

Lists, page by page, the workout updates and deletions since a given time, newest first. It exists so a client can keep a local copy of the workouts current without downloading every workout again. The answer is one page of workout events, each an update or a deletion.

- Tag: `Workouts`.
- Auth: `api-key` header or `Authorization: Bearer` token (document-level `security`, not overridden).

Parameters:

| Name | In | Type | Required | Constraints | Example | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `page` | query | `integer` | no | default `1` | — | Page to fetch; must be 1 or higher. |
| `pageSize` | query | `integer` | no | default `10`; maximum `10` | — | Items per page; at most 10. |
| `since` | query | `string` | no | default `1970-01-01T00:00:00Z` | — | — |

Request body: none.

Responses:

- `200`: One page of workout events. Body (`application/json`): [PaginatedWorkoutEvents](#paginatedworkoutevents).
- `500`: Server-side failure. Body: none documented.

### GET /v1/workouts/{workoutId}

Returns one workout in full, looked up by its id.

- Tag: `Workouts`.
- Auth: `api-key` header or `Authorization: Bearer` token (document-level `security`, not overridden).

Parameters:

| Name | In | Type | Required | Constraints | Example | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `workoutId` | path | not specified (no `schema`) | yes | — | — | Workout id. |

Request body: none.

Responses:

- `200`: Request succeeded. Body (`application/json`): [Workout](#workout).
- `404`: No workout with that id. Body: none documented.

### PUT /v1/workouts/{workoutId}

Changes an existing workout.

- Tag: `Workouts`.
- Auth: `api-key` header or `Authorization: Bearer` token (document-level `security`, not overridden).

Parameters:

| Name | In | Type | Required | Constraints | Example | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `workoutId` | path | not specified (no `schema`) | yes | — | — | Workout id. |

Request body (required).

- `application/json`: [PostWorkoutsRequestBody](#postworkoutsrequestbody).

Responses:

- `200`: Workout updated. Body (`application/json`): [Workout](#workout).
- `400`: The request body is not valid. Body (`application/json`): `object` with these fields:
  - `error`: `string`. Error text.

### POST /v1/workouts/{workoutId}/images

Attaches an image to a workout, placed after any media it already has. A workout holds at most 3 images and videos combined.

- Tag: `Workouts`.
- Auth: `api-key` header or `Authorization: Bearer` token (document-level `security`, not overridden).

Parameters:

| Name | In | Type | Required | Constraints | Example | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `workoutId` | path | not specified (no `schema`) | yes | — | — | Workout id. |

Request body (required). The raw image file is the whole request body: at most 10 MB and 50 megapixels. The server turns it into a JPEG scaled to fit within 800x800 pixels.

- `image/jpeg`, `image/png`, `image/webp`: `string` (format `binary`).

Responses:

- `201`: Image attached; the body is the updated workout. Body (`application/json`): [Workout](#workout).
- `400`: The body is not a usable image, or the workout already holds 3 images and videos. Body (`application/json`): `object` with these fields:
  - `error`: `string`.
- `404`: No workout with that id. Body: none documented.
- `413`: Image exceeds 10 MB. Body: none documented.
- `415`: `Content-Type` is something other than `image/jpeg`, `image/png` or `image/webp`. Body: none documented.

## Users endpoints

### GET /v1/user/info

Returns the profile of the authenticated user.

- Tag: `Users`.
- Auth: `api-key` header or `Authorization: Bearer` token (document-level `security`, not overridden).

Parameters: none.

Request body: none.

Responses:

- `200`: Profile of the user the credentials belong to. Body (`application/json`): [UserInfoResponse](#userinforesponse).
- `404`: No such user. Body: none documented.

## Routines endpoints

### GET /v1/routines

Lists routines, one page at a time.

- Tag: `Routines`.
- Auth: `api-key` header or `Authorization: Bearer` token (document-level `security`, not overridden).

Parameters:

| Name | In | Type | Required | Constraints | Example | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `page` | query | `integer` | no | default `1` | — | Page to fetch; must be 1 or higher. |
| `pageSize` | query | `integer` | no | default `10`; maximum `10` | — | Items per page; at most 10. |

Request body: none.

Responses:

- `200`: One page of routines. Body (`application/json`): `object` with these fields:
  - `page`: `integer`; example `1`. Page number of this response.
  - `page_count`: `integer`; example `5`. How many pages exist in total.
  - `routines`: array of [Routine](#routine).
- `400`: The page size is not valid. Body: none documented.

### POST /v1/routines

Creates a routine.

- Tag: `Routines`.
- Auth: `api-key` header or `Authorization: Bearer` token (document-level `security`, not overridden).

Parameters: none.

Request body (required).

- `application/json`: [PostRoutinesRequestBody](#postroutinesrequestbody).

Responses:

- `201`: Routine created. Body (`application/json`): `object` with these fields:
  - `routine`: [Routine](#routine).
- `400`: The request body is not valid. Body (`application/json`): `object` with these fields:
  - `error`: `string`. Error text.
- `403`: Routine cap reached: a free account may hold 4 routines (routines that sit inside programs are not counted); more need Hevy Pro. Body (`application/json`): `object` with these fields:
  - `error`: `string`; example `routine-limit-exceeded`. Machine-readable error code.
  - `message`: `string`; example `Free accounts are limited to 4 routines. Upgrade to Hevy Pro (https://hevy.com/plans) to create more.`. Explanation meant for people.

### GET /v1/routines/{routineId}

Returns one routine, looked up by its id.

- Tag: `Routines`.
- Auth: `api-key` header or `Authorization: Bearer` token (document-level `security`, not overridden).

Parameters:

| Name | In | Type | Required | Constraints | Example | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `routineId` | path | not specified (no `schema`) | yes | — | — | Routine id. |

Request body: none.

Responses:

- `200`: The routine with that id. Body (`application/json`): `object` with these fields:
  - `routine`: [Routine](#routine).
- `400`: The request body is not valid. Body (`application/json`): `object` with these fields:
  - `error`: `string`. Error text.

### PUT /v1/routines/{routineId}

Changes an existing routine.

- Tag: `Routines`.
- Auth: `api-key` header or `Authorization: Bearer` token (document-level `security`, not overridden).

Parameters:

| Name | In | Type | Required | Constraints | Example | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `routineId` | path | not specified (no `schema`) | yes | — | — | Routine id. |

Request body (required).

- `application/json`: [PutRoutinesRequestBody](#putroutinesrequestbody).

Responses:

- `200`: Routine updated. Body (`application/json`): `object` with these fields:
  - `routine`: [Routine](#routine).
- `400`: The request body is not valid. Body (`application/json`): `object` with these fields:
  - `error`: `string`. Error text.
- `404`: No such routine, or it belongs to another user. Body (`application/json`): `object` with these fields:
  - `error`: `string`. Error text.

## ExerciseTemplates endpoints

### GET /v1/exercise_templates

Lists the exercise templates the account can use, one page at a time.

- Tag: `ExerciseTemplates`.
- Auth: `api-key` header or `Authorization: Bearer` token (document-level `security`, not overridden).

Parameters:

| Name | In | Type | Required | Constraints | Example | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `page` | query | `integer` | no | default `1` | — | Page to fetch; must be 1 or higher. |
| `pageSize` | query | `integer` | no | default `100`; maximum `100` | — | Items per page; at most 100. |

Request body: none.

Responses:

- `200`: One page of exercise templates. Body (`application/json`): `object` with these fields:
  - `page`: `integer`; default `1`. Page number of this response.
  - `page_count`: `integer`; default `5`. How many pages exist in total.
  - `exercise_templates`: array of [ExerciseTemplate](#exercisetemplate).
- `400`: The page size is not valid. Body: none documented.

### POST /v1/exercise_templates

Creates a custom exercise template.

- Tag: `ExerciseTemplates`.
- Auth: `api-key` header or `Authorization: Bearer` token (document-level `security`, not overridden).

Parameters: none.

Request body (required). Definition of the template to create.

- `application/json`: [CreateCustomExerciseRequestBody](#createcustomexerciserequestbody).

Responses:

- `200`: Template created. Body (`application/json`): `object` with these fields:
  - `id`: `integer`; example `123`. Id of the new template.
- `400`: The request body is not valid. Body (`application/json`): `object` with these fields:
  - `error`: `string`; example `Invalid request body`. Error text.
- `403`: Custom-exercise cap reached: a free account may hold 7 custom exercises; more need Hevy Pro. Body (`application/json`): `object` with these fields:
  - `error`: `string`; example `exceeds-custom-exercise-limit`. Machine-readable error code.
  - `message`: `string`; example `Free accounts are limited to 7 custom exercises. Upgrade to Hevy Pro (https://hevy.com/plans) to create more.`. Explanation meant for people.

### GET /v1/exercise_templates/{exerciseTemplateId}

Returns one exercise template, looked up by its id.

- Tag: `ExerciseTemplates`.
- Auth: `api-key` header or `Authorization: Bearer` token (document-level `security`, not overridden).

Parameters:

| Name | In | Type | Required | Constraints | Example | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `exerciseTemplateId` | path | not specified (no `schema`) | yes | — | — | Exercise template id. |

Request body: none.

Responses:

- `200`: Request succeeded. Body (`application/json`): [ExerciseTemplate](#exercisetemplate).
- `404`: No exercise template with that id. Body: none documented.

## RoutineFolders endpoints

### GET /v1/routine_folders

Lists the account's routine folders, one page at a time.

- Tag: `RoutineFolders`.
- Auth: `api-key` header or `Authorization: Bearer` token (document-level `security`, not overridden).

Parameters:

| Name | In | Type | Required | Constraints | Example | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `page` | query | `integer` | no | default `1` | — | Page to fetch; must be 1 or higher. |
| `pageSize` | query | `integer` | no | default `10`; maximum `10` | — | Items per page; at most 10. |

Request body: none.

Responses:

- `200`: One page of routine folders. Body (`application/json`): `object` with these fields:
  - `page`: `integer`; default `1`. Page number of this response.
  - `page_count`: `integer`; default `5`. How many pages exist in total.
  - `routine_folders`: array of [RoutineFolder](#routinefolder).
- `400`: The page size is not valid. Body: none documented.

### POST /v1/routine_folders

Creates a routine folder at index 0; every existing folder's index goes up by one.

- Tag: `RoutineFolders`.
- Auth: `api-key` header or `Authorization: Bearer` token (document-level `security`, not overridden).

Parameters: none.

Request body (required).

- `application/json`: [PostRoutineFolderRequestBody](#postroutinefolderrequestbody).

Responses:

- `201`: Folder created. Body (`application/json`): [RoutineFolder](#routinefolder).
- `400`: The request body is not valid. Body (`application/json`): `object` with these fields:
  - `error`: `string`. Error text.

### GET /v1/routine_folders/{folderId}

Returns one routine folder, looked up by its id.

- Tag: `RoutineFolders`.
- Auth: `api-key` header or `Authorization: Bearer` token (document-level `security`, not overridden).

Parameters:

| Name | In | Type | Required | Constraints | Example | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `folderId` | path | not specified (no `schema`) | yes | — | — | Routine folder id. |

Request body: none.

Responses:

- `200`: Request succeeded. Body (`application/json`): [RoutineFolder](#routinefolder).
- `404`: No routine folder with that id. Body: none documented.

## ExerciseHistory endpoints

### GET /v1/exercise_history/{exerciseTemplateId}

Returns the recorded history of one exercise template.

- Tag: `ExerciseHistory`.
- Auth: `api-key` header or `Authorization: Bearer` token (document-level `security`, not overridden).

Parameters:

| Name | In | Type | Required | Constraints | Example | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `exerciseTemplateId` | path | not specified (no `schema`) | yes | — | — | Exercise template id. |
| `start_date` | query | `string` (format `date-time`) | no | — | `2024-01-01T00:00:00Z` | Optional lower time bound for the history, in ISO 8601. |
| `end_date` | query | `string` (format `date-time`) | no | — | `2024-12-31T23:59:59Z` | Optional upper time bound for the history, in ISO 8601. |

Request body: none.

Responses:

- `200`: History entries for the template. Body (`application/json`): `object` with these fields:
  - `exercise_history`: array of [ExerciseHistoryEntry](#exercisehistoryentry).
- `400`: A parameter or a date format is not valid. Body: none documented.

## Measurements endpoints

### GET /v1/body_measurements

Lists the authenticated user's body measurements, one page at a time.

- Tag: `Measurements`.
- Auth: `api-key` header or `Authorization: Bearer` token (document-level `security`, not overridden).

Parameters:

| Name | In | Type | Required | Constraints | Example | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `page` | query | `integer` | no | default `1` | — | Page to fetch; must be 1 or higher. |
| `pageSize` | query | `integer` | no | default `10`; maximum `10` | — | Items per page; at most 10. |

Request body: none.

Responses:

- `200`: One page of body measurements. Body (`application/json`): `object` with these fields:
  - `page`: `integer`; example `1`.
  - `page_count`: `integer`; example `5`.
  - `body_measurements`: array of [BodyMeasurement](#bodymeasurement).
- `400`: `page` or `pageSize` is not valid. Body: none documented.

### POST /v1/body_measurements

Creates the body measurement entry for one date; answers 409 when that date already has an entry.

- Tag: `Measurements`.
- Auth: `api-key` header or `Authorization: Bearer` token (document-level `security`, not overridden).

Parameters: none.

Request body (required).

- `application/json`: [BodyMeasurement](#bodymeasurement).

Responses:

- `201`: Entry created; the response has no body. Body: none documented.
- `400`: The request body is not valid. Body (`application/json`): `object` with these fields:
  - `error`: `string`.
- `409`: That date already has an entry. Body (`application/json`): `object` with these fields:
  - `error`: `string`.

### GET /v1/body_measurements/{date}

Returns the body measurement entry for one date.

- Tag: `Measurements`.
- Auth: `api-key` header or `Authorization: Bearer` token (document-level `security`, not overridden).

Parameters:

| Name | In | Type | Required | Constraints | Example | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `date` | path | `string` (format `date`) | yes | — | `2024-01-15` | Entry date, as `YYYY-MM-DD`. |

Request body: none.

Responses:

- `200`: The entry for that date. Body (`application/json`): [BodyMeasurement](#bodymeasurement).
- `404`: No entry for that date. Body (`application/json`): `object` with these fields:
  - `error`: `string`.

### PUT /v1/body_measurements/{date}

Replaces the entry for a date: every field is written, and any field left out becomes `null`.

- Tag: `Measurements`.
- Auth: `api-key` header or `Authorization: Bearer` token (document-level `security`, not overridden).

Parameters:

| Name | In | Type | Required | Constraints | Example | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `date` | path | `string` (format `date`) | yes | — | `2024-01-15` | Date of the entry to change, as `YYYY-MM-DD`. |

Request body (required).

- `application/json`: [PutBodyMeasurement](#putbodymeasurement).

Responses:

- `200`: Entry updated. Body: none documented.
- `400`: The request body is not valid. Body (`application/json`): `object` with these fields:
  - `error`: `string`.
- `404`: No entry exists for that date. Body (`application/json`): `object` with these fields:
  - `error`: `string`.

### PUT /v1/body_measurements/{date}/image

Sets the progress picture of an existing body measurement entry, replacing any picture it already has.

- Tag: `Measurements`.
- Auth: `api-key` header or `Authorization: Bearer` token (document-level `security`, not overridden).

Parameters:

| Name | In | Type | Required | Constraints | Example | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `date` | path | `string` (format `date`) | yes | — | `2024-01-15` | Entry date, as `YYYY-MM-DD`. |

Request body (required). The raw image file is the whole request body: at most 10 MB and 50 megapixels. The server turns it into a JPEG scaled to fit within 900x1200 pixels.

- `image/jpeg`, `image/png`, `image/webp`: `string` (format `binary`).

Responses:

- `200`: Picture stored; the body is the updated entry. Body (`application/json`): [BodyMeasurement](#bodymeasurement).
- `400`: The date is not valid, or the body is not a usable image. Body (`application/json`): `object` with these fields:
  - `error`: `string`.
- `404`: No entry exists for that date. Body: none documented.
- `413`: Image exceeds 10 MB. Body: none documented.
- `415`: `Content-Type` is something other than `image/jpeg`, `image/png` or `image/webp`. Body: none documented.

## Component schemas

29 schemas, in document order. By role:

- Request bodies: [PostWorkoutsRequestBody](#postworkoutsrequestbody) (used by both `POST` and `PUT` workout), [PostRoutinesRequestBody](#postroutinesrequestbody), [PutRoutinesRequestBody](#putroutinesrequestbody), [PostRoutineFolderRequestBody](#postroutinefolderrequestbody), [CreateCustomExerciseRequestBody](#createcustomexerciserequestbody), [BodyMeasurement](#bodymeasurement) (`POST`) and [PutBodyMeasurement](#putbodymeasurement), plus the exercise and set parts of the workout and routine bodies.
- Responses: [Workout](#workout) with [WorkoutMedia](#workoutmedia), [Routine](#routine), [RoutineFolder](#routinefolder), [ExerciseTemplate](#exercisetemplate), [ExerciseHistoryEntry](#exercisehistoryentry), [BodyMeasurement](#bodymeasurement), [UserInfoResponse](#userinforesponse) with [UserInfo](#userinfo), and [PaginatedWorkoutEvents](#paginatedworkoutevents) with [UpdatedWorkout](#updatedworkout) and [DeletedWorkout](#deletedworkout).
- Enums: [CustomExerciseType](#customexercisetype), [MuscleGroup](#musclegroup), [EquipmentCategory](#equipmentcategory).
- Used by no operation: [Exercise](#exercise) and [Set](#set).

### PostWorkoutsRequestSet

`object`. Required properties: none.

Used by: [PostWorkoutsRequestExercise](#postworkoutsrequestexercise) `sets[]`.

| Field | Type | Required | Nullable | Constraints | Example | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `type` | `string` | no | no | enum: `warmup`, `normal`, `failure`, `dropset` | `normal` | Set type. |
| `weight_kg` | `number` | no | yes | — | `100` | Weight, in kilograms. |
| `reps` | `integer` | no | yes | — | `10` | Repetition count. |
| `distance_meters` | `integer` | no | yes | — | `null` | Distance, in meters. |
| `duration_seconds` | `integer` | no | yes | — | `null` | Duration, in seconds. |
| `custom_metric` | `number` | no | yes | — | `null` | Extra metric for the set; at present it holds steps or floors. |
| `rpe` | `number` | no | yes | enum: `6`, `7`, `7.5`, `8`, `8.5`, `9`, `9.5`, `10` | `null` | RPE (rating of perceived exertion) for the set. |

### PostWorkoutsRequestExercise

`object`. Required properties: none.

Used by: [PostWorkoutsRequestBody](#postworkoutsrequestbody) `workout.exercises[]`.

| Field | Type | Required | Nullable | Constraints | Example | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `exercise_template_id` | `string` | no | no | — | `D04AC939` | Id of the exercise template to use. |
| `superset_id` | `integer` | no | yes | — | `null` | Superset id. |
| `notes` | `string` | no | yes | — | `Felt good today. Form was on point.` | Free-text notes about the exercise. |
| `sets` | array of [PostWorkoutsRequestSet](#postworkoutsrequestset) | no | no | — | — | — |

### PostWorkoutsRequestBody

`object`. Required properties: `workout`.

Used by: [POST /v1/workouts](#post-v1workouts) request body; [PUT /v1/workouts/{workoutId}](#put-v1workoutsworkoutid) request body.

| Field | Type | Required | Nullable | Constraints | Example | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `workout` | `object` | yes | no | — | — | — |
| `workout.title` | `string` | yes | no | — | `Friday Leg Day 🔥` | Workout title. |
| `workout.description` | `string` | no | yes | — | `Medium intensity leg day focusing on quads.` | Free-text workout description. |
| `workout.start_time` | `string` | yes | no | — | `2024-08-14T12:00:00Z` | When the workout began. |
| `workout.end_time` | `string` | yes | no | — | `2024-08-14T12:30:00Z` | When the workout finished. |
| `workout.is_private` | `boolean` | no | no | default `false` | `false` | Whether the workout is private; optional, and taken as `false` when left out. |
| `workout.exercises` | array of [PostWorkoutsRequestExercise](#postworkoutsrequestexercise) | yes | no | — | — | — |

### PostRoutinesRequestSet

`object`. Required properties: none.

Used by: [PostRoutinesRequestExercise](#postroutinesrequestexercise) `sets[]`.

| Field | Type | Required | Nullable | Constraints | Example | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `type` | `string` | no | no | enum: `warmup`, `normal`, `failure`, `dropset` | `normal` | Set type. |
| `weight_kg` | `number` | no | yes | — | `100` | Weight, in kilograms. |
| `reps` | `integer` | no | yes | — | `10` | Repetition count. |
| `distance_meters` | `integer` | no | yes | — | `null` | Distance, in meters. |
| `duration_seconds` | `integer` | no | yes | — | `null` | Duration, in seconds. |
| `custom_metric` | `number` | no | yes | — | `null` | Extra metric for the set; at present it holds steps or floors. |
| `rep_range` | `object` | no | yes | — | — | Target rep range for the set, when one applies. |
| `rep_range.start` | `number` | no | no | — | `8` | Lower end of the rep range. |
| `rep_range.end` | `number` | no | no | — | `12` | Upper end of the rep range. |

### PostRoutinesRequestExercise

`object`. Required properties: none.

Used by: [PostRoutinesRequestBody](#postroutinesrequestbody) `routine.exercises[]`.

| Field | Type | Required | Nullable | Constraints | Example | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `exercise_template_id` | `string` | no | no | — | `D04AC939` | Id of the exercise template to use. |
| `superset_id` | `integer` | no | yes | — | `null` | Superset id. |
| `rest_seconds` | `integer` | no | yes | — | `90` | Rest time, in seconds. |
| `notes` | `string` | no | yes | — | `Stay slow and controlled.` | Free-text notes about the exercise. |
| `sets` | array of [PostRoutinesRequestSet](#postroutinesrequestset) | no | no | — | — | — |

### PostRoutinesRequestBody

`object`. Required properties: none.

Used by: [POST /v1/routines](#post-v1routines) request body.

| Field | Type | Required | Nullable | Constraints | Example | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `routine` | `object` | no | no | — | — | — |
| `routine.title` | `string` | no | no | — | `April Leg Day 🔥` | Routine title. |
| `routine.folder_id` | `number` | no | yes | — | `null` | Folder to put the routine in; `null` places it in the default "My Routines" folder. |
| `routine.notes` | `string` | no | no | — | `Focus on form over weight. Remember to stretch.` | Free-text notes on the routine. |
| `routine.exercises` | array of [PostRoutinesRequestExercise](#postroutinesrequestexercise) | no | no | — | — | — |

### PutRoutinesRequestSet

`object`. Required properties: none.

Used by: [PutRoutinesRequestExercise](#putroutinesrequestexercise) `sets[]`.

| Field | Type | Required | Nullable | Constraints | Example | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `type` | `string` | no | no | enum: `warmup`, `normal`, `failure`, `dropset` | `normal` | Set type. |
| `weight_kg` | `number` | no | yes | — | `100` | Weight, in kilograms. |
| `reps` | `integer` | no | yes | — | `10` | Repetition count. |
| `distance_meters` | `integer` | no | yes | — | `null` | Distance, in meters. |
| `duration_seconds` | `integer` | no | yes | — | `null` | Duration, in seconds. |
| `custom_metric` | `number` | no | yes | — | `null` | Extra metric for the set; at present it holds steps or floors. |
| `rep_range` | `object` | no | yes | — | — | Target rep range for the set, when one applies. |
| `rep_range.start` | `number` | no | yes | — | `8` | Lower end of the rep range. |
| `rep_range.end` | `number` | no | yes | — | `12` | Upper end of the rep range. |

### PutRoutinesRequestExercise

`object`. Required properties: none.

Used by: [PutRoutinesRequestBody](#putroutinesrequestbody) `routine.exercises[]`.

| Field | Type | Required | Nullable | Constraints | Example | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `exercise_template_id` | `string` | no | no | — | `D04AC939` | Id of the exercise template to use. |
| `superset_id` | `integer` | no | yes | — | `null` | Superset id. |
| `rest_seconds` | `integer` | no | yes | — | `90` | Rest time, in seconds. |
| `notes` | `string` | no | yes | — | `Stay slow and controlled.` | Free-text notes about the exercise. |
| `sets` | array of [PutRoutinesRequestSet](#putroutinesrequestset) | no | no | — | — | — |

### PutRoutinesRequestBody

`object`. Required properties: none.

Used by: [PUT /v1/routines/{routineId}](#put-v1routinesroutineid) request body.

| Field | Type | Required | Nullable | Constraints | Example | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `routine` | `object` | no | no | — | — | — |
| `routine.title` | `string` | no | no | — | `April Leg Day 🔥` | Routine title. |
| `routine.folder_id` | `number` | no | yes | — | `null` | Folder to put the routine in; `null` places it in the default "My Routines" folder. |
| `routine.notes` | `string` | no | yes | — | `Focus on form over weight. Remember to stretch.` | Free-text notes on the routine. |
| `routine.exercises` | array of [PutRoutinesRequestExercise](#putroutinesrequestexercise) | no | no | — | — | — |

### PostRoutineFolderRequestBody

`object`. Required properties: none.

Used by: [POST /v1/routine_folders](#post-v1routine_folders) request body.

| Field | Type | Required | Nullable | Constraints | Example | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `routine_folder` | `object` | no | no | — | — | — |
| `routine_folder.title` | `string` | no | no | — | `Push Pull 🏋️‍♂️` | Folder title. |

### BodyMeasurement

`object`. Required properties: `date`.

Used by: [GET /v1/body_measurements](#get-v1body_measurements) response 200 `body_measurements[]`; [POST /v1/body_measurements](#post-v1body_measurements) request body; [GET /v1/body_measurements/{date}](#get-v1body_measurementsdate) response 200; [PUT /v1/body_measurements/{date}/image](#put-v1body_measurementsdateimage) response 200.

| Field | Type | Required | Nullable | Constraints | Example | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `date` | `string` (format `date`) | yes | no | — | `2024-08-14` | — |
| `weight_kg` | `number` | no | yes | — | `80.5` | — |
| `lean_mass_kg` | `number` | no | yes | — | `65` | — |
| `fat_percent` | `number` | no | yes | — | `18.5` | — |
| `neck_cm` | `number` | no | yes | — | `38` | — |
| `shoulder_cm` | `number` | no | yes | — | `115` | — |
| `chest_cm` | `number` | no | yes | — | `95` | — |
| `left_bicep_cm` | `number` | no | yes | — | `35` | — |
| `right_bicep_cm` | `number` | no | yes | — | `35.5` | — |
| `left_forearm_cm` | `number` | no | yes | — | `28` | — |
| `right_forearm_cm` | `number` | no | yes | — | `28.5` | — |
| `abdomen` | `number` | no | yes | — | `85` | — |
| `waist` | `number` | no | yes | — | `80` | — |
| `hips` | `number` | no | yes | — | `95` | — |
| `left_thigh` | `number` | no | yes | — | `55` | — |
| `right_thigh` | `number` | no | yes | — | `55.5` | — |
| `left_calf` | `number` | no | yes | — | `37` | — |
| `right_calf` | `number` | no | yes | — | `37.5` | — |
| `picture_url` | `string` | no | yes | read-only | `https://d2l9nsnmtah87f.cloudfront.net/profile-images/username-0b9f4d6e-6a0f-4c8e-9f5d-2a1b3c4d5e6f.jpg` | Link to the progress picture; it is set by uploading through `PUT /v1/body_measurements/{date}/image`. |

### PutBodyMeasurement

`object`. Required properties: none.

Used by: [PUT /v1/body_measurements/{date}](#put-v1body_measurementsdate) request body.

| Field | Type | Required | Nullable | Constraints | Example | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `weight_kg` | `number` | no | yes | — | `80.5` | — |
| `lean_mass_kg` | `number` | no | yes | — | `65` | — |
| `fat_percent` | `number` | no | yes | — | `18.5` | — |
| `neck_cm` | `number` | no | yes | — | `38` | — |
| `shoulder_cm` | `number` | no | yes | — | `115` | — |
| `chest_cm` | `number` | no | yes | — | `95` | — |
| `left_bicep_cm` | `number` | no | yes | — | `35` | — |
| `right_bicep_cm` | `number` | no | yes | — | `35.5` | — |
| `left_forearm_cm` | `number` | no | yes | — | `28` | — |
| `right_forearm_cm` | `number` | no | yes | — | `28.5` | — |
| `abdomen` | `number` | no | yes | — | `85` | — |
| `waist` | `number` | no | yes | — | `80` | — |
| `hips` | `number` | no | yes | — | `95` | — |
| `left_thigh` | `number` | no | yes | — | `55` | — |
| `right_thigh` | `number` | no | yes | — | `55.5` | — |
| `left_calf` | `number` | no | yes | — | `37` | — |
| `right_calf` | `number` | no | yes | — | `37.5` | — |

### Set

`object`. Required properties: none.

Used by: [Exercise](#exercise) `sets[]`. No operation reaches it, directly or through other schemas.

| Field | Type | Required | Nullable | Constraints | Example | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `index` | `number` | no | no | — | `0` | Ordering index of the set within the workout. |
| `type` | `string` | no | no | — | `normal` | Set type; the text lists `normal`, `warmup`, `dropset` and `failure` (the schema itself has no `enum`). |
| `weight_kg` | `number` | no | yes | — | `100` | Weight lifted, in kilograms. |
| `reps` | `number` | no | yes | — | `10` | Reps recorded for the set. |
| `distance_meters` | `number` | no | yes | — | `null` | Distance recorded for the set, in meters. |
| `duration_seconds` | `number` | no | yes | — | `null` | Time recorded for the set, in seconds. |
| `rpe` | `number` | no | yes | — | `9.5` | RPE recorded for the set. |
| `custom_metric` | `number` | no | yes | — | `50` | Extra metric recorded for the set; at present only floors or steps on stair-machine exercises. |

### Exercise

`object`. Required properties: none.

Used by: nothing; no operation or other schema refers to it. No operation reaches it, directly or through other schemas.

| Field | Type | Required | Nullable | Constraints | Example | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `index` | `number` | no | no | — | `0` | Ordering index of the exercise within the workout. |
| `title` | `string` | no | no | — | `Bench Press (Barbell)` | Exercise title. |
| `notes` | `string` | no | no | — | `Paid closer attention to form today. Felt great!` | Free-text notes for this exercise. |
| `exercise_template_id` | `string` | no | no | — | `05293BCA` | Exercise template id; usable to fetch that template. |
| `superset_id` | `number` | no | yes | — | `0` | Superset the exercise belongs to; `null` means it is not in a superset. |
| `sets` | array of [Set](#set) | no | no | — | — | — |

### ExerciseHistoryEntry

`object`. Required properties: none.

Used by: [GET /v1/exercise_history/{exerciseTemplateId}](#get-v1exercise_historyexercisetemplateid) response 200 `exercise_history[]`.

| Field | Type | Required | Nullable | Constraints | Example | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `workout_id` | `string` | no | no | — | `b459cba5-cd6d-463c-abd6-54f8eafcadcb` | Workout id. |
| `workout_title` | `string` | no | no | — | `Morning Workout 💪` | Workout title. |
| `workout_start_time` | `string` | no | no | — | `2024-01-01T12:00:00Z` | Recorded workout start, as an ISO 8601 timestamp. |
| `workout_end_time` | `string` | no | no | — | `2024-01-01T13:00:00Z` | Recorded workout end, as an ISO 8601 timestamp. |
| `exercise_template_id` | `string` | no | no | — | `D04AC939` | Exercise template id. |
| `weight_kg` | `number` | no | yes | — | `100` | Weight, in kilograms. |
| `reps` | `integer` | no | yes | — | `10` | Repetition count. |
| `distance_meters` | `integer` | no | yes | — | `null` | Distance, in meters. |
| `duration_seconds` | `integer` | no | yes | — | `null` | Duration, in seconds. |
| `rpe` | `number` | no | yes | — | `8.5` | RPE (rating of perceived exertion). |
| `custom_metric` | `number` | no | yes | — | `null` | Extra metric for the set. |
| `set_type` | `string` | no | no | — | `normal` | Set type; the text lists `warmup`, `normal`, `failure` and `dropset` (the schema itself has no `enum`). |

### CustomExerciseType

Declared with `type: "enum"`, which is not an OpenAPI 3.0 type; the allowed values are its `enum` list. Example: `weight_reps`.

Values (8): `weight_reps`, `reps_only`, `bodyweight_reps`, `bodyweight_assisted_reps`, `duration`, `weight_duration`, `distance_duration`, `short_distance_weight`.

Used by: [CreateCustomExerciseRequestBody](#createcustomexerciserequestbody) `exercise.exercise_type`.

### MuscleGroup

Declared with `type: "enum"`, which is not an OpenAPI 3.0 type; the allowed values are its `enum` list. Example: `chest`.

Values (20): `abdominals`, `shoulders`, `biceps`, `triceps`, `forearms`, `quadriceps`, `hamstrings`, `calves`, `glutes`, `abductors`, `adductors`, `lats`, `upper_back`, `traps`, `lower_back`, `chest`, `cardio`, `neck`, `full_body`, `other`.

Used by: [CreateCustomExerciseRequestBody](#createcustomexerciserequestbody) `exercise.muscle_group`; [CreateCustomExerciseRequestBody](#createcustomexerciserequestbody) `exercise.other_muscles[]`.

### EquipmentCategory

Declared with `type: "enum"`, which is not an OpenAPI 3.0 type; the allowed values are its `enum` list. Example: `barbell`.

Values (9): `none`, `barbell`, `dumbbell`, `kettlebell`, `machine`, `plate`, `resistance_band`, `suspension`, `other`.

Used by: [ExerciseTemplate](#exercisetemplate) `equipment`; [CreateCustomExerciseRequestBody](#createcustomexerciserequestbody) `exercise.equipment_category`.

### ExerciseTemplate

`object`. Required properties: none.

Used by: [GET /v1/exercise_templates](#get-v1exercise_templates) response 200 `exercise_templates[]`; [GET /v1/exercise_templates/{exerciseTemplateId}](#get-v1exercise_templatesexercisetemplateid) response 200.

| Field | Type | Required | Nullable | Constraints | Example | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `id` | `string` | no | no | — | `b459cba5-cd6d-463c-abd6-54f8eafcadcb` | Exercise template id. |
| `title` | `string` | no | no | — | `Bench Press (Barbell)` | Exercise title. |
| `type` | `string` | no | no | — | `weight_reps` | Exercise type (a plain string here, with no `enum`). |
| `primary_muscle_group` | `string` | no | no | — | `chest` | Main muscle group worked (a plain string here, with no `enum`). |
| `secondary_muscle_groups` | array of `string` | no | no | — | — | Other muscle groups worked (plain strings, with no `enum`). |
| `equipment` | [EquipmentCategory](#equipmentcategory) | no | no | — | — | — |
| `is_custom` | `boolean` | no | no | — | `false` | `true` when the template is a user-created custom exercise. |
| `thumbnail_url` | `string` | no | yes | — | `null` | Link to the exercise's thumbnail image; `null` when it has none. |

### CreateCustomExerciseRequestBody

`object`. Required properties: none.

Used by: [POST /v1/exercise_templates](#post-v1exercise_templates) request body.

| Field | Type | Required | Nullable | Constraints | Example | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `exercise` | `object` | yes (non-standard) | no | — | — | — |
| `exercise.title` | `string` | no | no | — | `Bench Press` | Title for the new template. |
| `exercise.exercise_type` | [CustomExerciseType](#customexercisetype) | no | no | — | — | — |
| `exercise.equipment_category` | [EquipmentCategory](#equipmentcategory) | no | no | — | `barbell` | Equipment category of the template. |
| `exercise.muscle_group` | [MuscleGroup](#musclegroup) | no | no | — | `chest` | Main muscle group of the template. |
| `exercise.other_muscles` | array of [MuscleGroup](#musclegroup) | no | no | — | `["biceps","triceps"]` | Further muscle groups the template works. |

### RoutineFolder

`object`. Required properties: none.

Used by: [GET /v1/routine_folders](#get-v1routine_folders) response 200 `routine_folders[]`; [POST /v1/routine_folders](#post-v1routine_folders) response 201; [GET /v1/routine_folders/{folderId}](#get-v1routine_foldersfolderid) response 200.

| Field | Type | Required | Nullable | Constraints | Example | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `id` | `number` | no | no | — | `42` | Routine folder id. |
| `index` | `number` | no | no | — | `1` | Position of the folder in the folder list. |
| `title` | `string` | no | no | — | `Push Pull 🏋️‍♂️` | Folder title. |
| `updated_at` | `string` | no | no | — | `2021-09-14T12:00:00Z` | Last change to the folder, as an ISO 8601 timestamp. |
| `created_at` | `string` | no | no | — | `2021-09-14T12:00:00Z` | Folder creation time, as an ISO 8601 timestamp. |

### Routine

`object`. Required properties: none.

Used by: [GET /v1/routines](#get-v1routines) response 200 `routines[]`; [POST /v1/routines](#post-v1routines) response 201 `routine`; [GET /v1/routines/{routineId}](#get-v1routinesroutineid) response 200 `routine`; [PUT /v1/routines/{routineId}](#put-v1routinesroutineid) response 200 `routine`.

| Field | Type | Required | Nullable | Constraints | Example | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `id` | `string` | no | no | — | `b459cba5-cd6d-463c-abd6-54f8eafcadcb` | Routine id. |
| `title` | `string` | no | no | — | `Upper Body 💪` | Routine title. |
| `folder_id` | `number` | no | yes | — | `42` | Routine folder id. |
| `updated_at` | `string` | no | no | — | `2021-09-14T12:00:00Z` | Last change to the routine, as an ISO 8601 timestamp. |
| `created_at` | `string` | no | no | — | `2021-09-14T12:00:00Z` | Routine creation time, as an ISO 8601 timestamp. |
| `exercises` | array of `object` | no | no | — | — | — |
| `exercises[].index` | `number` | no | no | — | `0` | Ordering index of the exercise within the routine. |
| `exercises[].title` | `string` | no | no | — | `Bench Press (Barbell)` | Exercise title. |
| `exercises[].rest_seconds` | `integer` | no | yes | — | `60` | Rest between this exercise's sets, in seconds. |
| `exercises[].notes` | `string` | no | yes | — | `Focus on form. Go down to 90 degrees.` | The routine's notes for this exercise. |
| `exercises[].exercise_template_id` | `string` | no | no | — | `05293BCA` | Exercise template id; usable to fetch that template. |
| `exercises[].superset_id` | `number` | no | yes | — | `0` | Superset the exercise belongs to; `null` means it is not in a superset. |
| `exercises[].sets` | array of `object` | no | no | — | — | — |
| `exercises[].sets[].index` | `number` | no | no | — | `0` | Ordering index of the set within the routine. |
| `exercises[].sets[].type` | `string` | no | no | — | `normal` | Set type; the text lists `normal`, `warmup`, `dropset` and `failure` (the schema itself has no `enum`). |
| `exercises[].sets[].weight_kg` | `number` | no | yes | — | `100` | Weight lifted, in kilograms. |
| `exercises[].sets[].reps` | `number` | no | yes | — | `10` | Reps recorded for the set. |
| `exercises[].sets[].rep_range` | `object` | no | yes | — | — | Target rep range for the set, when one applies. |
| `exercises[].sets[].rep_range.start` | `number` | no | yes | — | `8` | Lower end of the rep range. |
| `exercises[].sets[].rep_range.end` | `number` | no | yes | — | `12` | Upper end of the rep range. |
| `exercises[].sets[].distance_meters` | `number` | no | yes | — | `null` | Distance recorded for the set, in meters. |
| `exercises[].sets[].duration_seconds` | `number` | no | yes | — | `null` | Time recorded for the set, in seconds. |
| `exercises[].sets[].custom_metric` | `number` | no | yes | — | `50` | Extra metric recorded for the set; at present only floors or steps on stair-machine exercises. |

### UserInfo

`object`. Required properties: none.

Used by: [UserInfoResponse](#userinforesponse) `data`.

| Field | Type | Required | Nullable | Constraints | Example | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `id` | `string` | no | no | — | `9c465af3-de7d-42bc-9c7c-f0170396358b` | User id. |
| `username` | `string` | no | no | — | `jhon` | Username. |
| `name` | `string` | no | no | — | `John doe` | Display name. |
| `url` | `string` | no | no | — | `https://hevy.com/user/jhon` | Link to the user's public profile. |
| `weight_unit` | `string` | no | no | enum: `kg`, `lbs` | `kg` | Weight unit the user prefers; `kg` when not set. |
| `distance_unit` | `string` | no | no | enum: `kilometers`, `miles` | `kilometers` | Distance unit the user prefers; `kilometers` when not set. |
| `is_pro` | `boolean` | no | no | — | `true` | `true` when the user currently has a Hevy Pro subscription. |

### UserInfoResponse

`object`. Required properties: none.

Used by: [GET /v1/user/info](#get-v1userinfo) response 200.

| Field | Type | Required | Nullable | Constraints | Example | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `data` | [UserInfo](#userinfo) | no | no | — | — | — |

### WorkoutMedia

`object`. Required properties: `type`, `url`.

Used by: [Workout](#workout) `media[]`.

| Field | Type | Required | Nullable | Constraints | Example | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `type` | `string` | yes | no | enum: `image`, `video` | `image` | — |
| `url` | `string` | yes | no | — | `https://d2l9nsnmtah87f.cloudfront.net/profile-images/username-0b9f4d6e-6a0f-4c8e-9f5d-2a1b3c4d5e6f.jpg` | Link to the image or video. |
| `thumbnail_url` | `string` | no | no | — | `https://d2l9nsnmtah87f.cloudfront.net/workout-videos/username-0b9f4d6e-6a0f-4c8e-9f5d-2a1b3c4d5e6f.jpg` | Link to the video's thumbnail; only videos carry it. |

### Workout

`object`. Required properties: none.

Used by: [GET /v1/workouts](#get-v1workouts) response 200 `workouts[]`; [POST /v1/workouts](#post-v1workouts) response 201 `workout[]`; [GET /v1/workouts/{workoutId}](#get-v1workoutsworkoutid) response 200; [PUT /v1/workouts/{workoutId}](#put-v1workoutsworkoutid) response 200; [POST /v1/workouts/{workoutId}/images](#post-v1workoutsworkoutidimages) response 201; [UpdatedWorkout](#updatedworkout) `workout`.

| Field | Type | Required | Nullable | Constraints | Example | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `id` | `string` | no | no | — | `b459cba5-cd6d-463c-abd6-54f8eafcadcb` | Workout id. |
| `title` | `string` | no | no | — | `Morning Workout 💪` | Workout title. |
| `routine_id` | `string` | no | yes | — | `b459cba5-cd6d-463c-abd6-54f8eafcadcb` | Id of the routine the workout belongs to. |
| `description` | `string` | no | yes | — | `Pushed myself to the limit today!` | Workout description. |
| `start_time` | `string` | no | no | — | `2021-09-14T12:00:00Z` | Recorded workout start, as an ISO 8601 timestamp. |
| `end_time` | `string` | no | no | — | `2021-09-14T12:00:00Z` | Recorded workout end, as an ISO 8601 timestamp. |
| `updated_at` | `string` | no | no | — | `2021-09-14T12:00:00Z` | Last change to the workout, as an ISO 8601 timestamp. |
| `created_at` | `string` | no | no | — | `2021-09-14T12:00:00Z` | Workout creation time, as an ISO 8601 timestamp. |
| `media` | array of [WorkoutMedia](#workoutmedia) | no | no | — | — | Images and videos on the workout, in the order they are shown. |
| `exercises` | array of `object` | no | no | — | — | — |
| `exercises[].index` | `number` | no | no | — | `0` | Ordering index of the exercise within the workout. |
| `exercises[].title` | `string` | no | no | — | `Bench Press (Barbell)` | Exercise title. |
| `exercises[].notes` | `string` | no | yes | — | `Paid closer attention to form today. Felt great!` | Free-text notes for this exercise. |
| `exercises[].exercise_template_id` | `string` | no | no | — | `05293BCA` | Exercise template id; usable to fetch that template. |
| `exercises[].superset_id` | `number` | no | yes | — | `0` | Superset the exercise belongs to; `null` means it is not in a superset. |
| `exercises[].sets` | array of `object` | no | no | — | — | — |
| `exercises[].sets[].index` | `number` | no | no | — | `0` | Ordering index of the set within the workout. |
| `exercises[].sets[].type` | `string` | no | no | — | `normal` | Set type; the text lists `normal`, `warmup`, `dropset` and `failure` (the schema itself has no `enum`). |
| `exercises[].sets[].weight_kg` | `number` | no | yes | — | `100` | Weight lifted, in kilograms. |
| `exercises[].sets[].reps` | `number` | no | yes | — | `10` | Reps recorded for the set. |
| `exercises[].sets[].distance_meters` | `number` | no | yes | — | `null` | Distance recorded for the set, in meters. |
| `exercises[].sets[].duration_seconds` | `number` | no | yes | — | `null` | Time recorded for the set, in seconds. |
| `exercises[].sets[].rpe` | `number` | no | yes | — | `9.5` | RPE recorded for the set. |
| `exercises[].sets[].custom_metric` | `number` | no | yes | — | `50` | Extra metric recorded for the set; at present only floors or steps on stair-machine exercises. |

### UpdatedWorkout

`object`. Required properties: `type`, `workout`.

Used by: [PaginatedWorkoutEvents](#paginatedworkoutevents) `events[]`.

| Field | Type | Required | Nullable | Constraints | Example | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `type` | `string` | yes | no | — | `updated` | Event kind; `updated` for this variant. |
| `workout` | [Workout](#workout) | yes | no | — | — | — |

### DeletedWorkout

`object`. Required properties: `type`, `id`.

Used by: [PaginatedWorkoutEvents](#paginatedworkoutevents) `events[]`.

| Field | Type | Required | Nullable | Constraints | Example | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `type` | `string` | yes | no | — | `deleted` | Event kind; `deleted` for this variant. |
| `id` | `string` | yes | no | — | `efe6801c-4aee-4959-bcdd-fca3f272821b` | Id of the workout that was deleted. |
| `deleted_at` | `string` | no | no | — | `2021-09-13T12:00:00Z` | When the workout was deleted (a date string). |

### PaginatedWorkoutEvents

`object`. Required properties: `page`, `page_count`, `events`.

Used by: [GET /v1/workouts/events](#get-v1workoutsevents) response 200.

| Field | Type | Required | Nullable | Constraints | Example | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `page` | `integer` | yes | no | — | `1` | Page number of this response. |
| `page_count` | `integer` | yes | no | — | `5` | How many pages exist in total. |
| `events` | array of one of [UpdatedWorkout](#updatedworkout), [DeletedWorkout](#deletedworkout) | yes | no | — | — | Workout events, each one an update or a deletion. |

## Gotchas

Facts from the document that are easy to miss. The sections above give the detail.

1. **Page sizes are small.** `pageSize` has `maximum` `10` (default `10`) on `GET` [`/v1/workouts`](#get-v1workouts), [`/v1/workouts/events`](#get-v1workoutsevents), [`/v1/routines`](#get-v1routines), [`/v1/routine_folders`](#get-v1routine_folders) and [`/v1/body_measurements`](#get-v1body_measurements), and `maximum` `100` (default `100`) on [`/v1/exercise_templates`](#get-v1exercise_templates). That `page` starts at 1 is stated only in prose (no `minimum`). Lists return `page` and `page_count` next to the items; [`GET /v1/exercise_history/{exerciseTemplateId}`](#get-v1exercise_historyexercisetemplateid) has no paging parameters.
2. **Wrappers differ by endpoint.** Request bodies are wrapped in `workout`, `routine`, `routine_folder` or `exercise`, but body measurements are sent unwrapped. `GET /v1/user/info` returns `{ data: UserInfo }`; routine `GET` by id, `POST` and `PUT` return `{ routine: Routine }`; `POST /v1/workouts` returns `{ workout: [Workout] }`, an array holding the one new workout. Workout `GET` by id and `PUT`, the image uploads, routine folders, templates by id and measurements by date return the object unwrapped.
3. **Create responses are uneven.** `POST /v1/exercise_templates` answers `200` (every other `POST` answers `201`) with only `{ id }`, and that `id` is typed `integer` (example `123`), while every other template id field is a `string` (examples `D04AC939`, `05293BCA`; `ExerciseTemplate.id` shows a UUID). `POST /v1/body_measurements` (`201`) and `PUT /v1/body_measurements/{date}` (`200`) document no response body.
4. **Template fields are renamed between create and read.** The create body uses `exercise_type`, `equipment_category`, `muscle_group` and `other_muscles`; [ExerciseTemplate](#exercisetemplate) returns `type`, `equipment`, `primary_muscle_group` and `secondary_muscle_groups`. On the read side only `equipment` refers to an enum schema; `type` and `primary_muscle_group` are plain strings, and `secondary_muscle_groups` is an array of plain strings.
5. **Some fields exist on one side only.** Routine-level `notes` is accepted by the `POST` and `PUT` routine bodies but is missing from the [Routine](#routine) response schema; workout `is_private` is request-only too. Routine and workout responses add `id`, `created_at`, `updated_at`, an `index` on every exercise and set, and the exercise `title`; workouts also add `routine_id` and `media`. `BodyMeasurement.picture_url` is `readOnly` although `BodyMeasurement` is also the `POST` body; the picture is set with [`PUT /v1/body_measurements/{date}/image`](#put-v1body_measurementsdateimage).
6. **Routine sets and workout sets differ.** Routine sets carry `rep_range` (`start`, `end`) and no `rpe`, and routine exercises carry `rest_seconds`. Workout sets carry `rpe` and no `rep_range`, and workout exercises have no `rest_seconds`. In the workout request `rpe` is nullable with enum `6`, `7`, `7.5`, `8`, `8.5`, `9`, `9.5`, `10`; no response schema gives `rpe` an enum.
7. **POST and PUT routine bodies are not identical.** [PutRoutinesRequestBody](#putroutinesrequestbody) marks `routine.notes`, `rep_range.start` and `rep_range.end` nullable; [PostRoutinesRequestBody](#postroutinesrequestbody) does not. Both accept `folder_id` (`number`, nullable; `null` means the default "My Routines" folder).
8. **Almost nothing is required.** `required` lists appear only on `PostWorkoutsRequestBody` (`workout`, and inside it `title`, `start_time`, `end_time`, `exercises`), `BodyMeasurement` (`date`), `WorkoutMedia` (`type`, `url`) and the three workout-event schemas. Routine, folder and template bodies have none (the template body's `exercise` carries a non-standard `required: true`, see item 15), so by the document even a routine's `title` and an exercise's `exercise_template_id` are optional.
9. **Numeric types drift.** The request schemas type `reps`, `distance_meters`, `duration_seconds` and `superset_id` as `integer`; the `Workout` and `Routine` responses type them `number`, and `ExerciseHistoryEntry` keeps `integer`. Folder ids are numbers (`RoutineFolder.id`, `folder_id`); workout, routine and template ids are strings.
10. **Units live in field names.** Weights are `weight_kg`, distances `distance_meters`, durations `duration_seconds`. `UserInfo.weight_unit` (`kg`, `lbs`) and `distance_unit` (`kilometers`, `miles`) give the user's preferred units. Body measurement fields mix `_cm` names with unsuffixed `abdomen`, `waist`, `hips`, `left_thigh`, `right_thigh`, `left_calf` and `right_calf`, whose unit is not stated; apart from `picture_url`, no measurement field has a description.
11. **No deletes, and PUT semantics are mostly unstated.** No path has a `DELETE` method; the document uses only `GET`, `POST` and `PUT`. Only `PUT /v1/body_measurements/{date}` states its semantics (every field is overwritten; omitted fields become `null`). `PUT /v1/routines/{routineId}` and `PUT /v1/workouts/{workoutId}` (which reuses `PostWorkoutsRequestBody`) say only that they update, so whether omitted fields are kept or cleared is not documented.
12. **Workout event feed.** [`GET /v1/workouts/events`](#get-v1workoutsevents) lists events newest first. `since` is a plain `string` with no `format` and no description, defaulting to `1970-01-01T00:00:00Z`. Each event is an `UpdatedWorkout` (with the full `workout`) or a `DeletedWorkout` (`id`, optional `deleted_at`), with no `discriminator`: `type` tells them apart, but `updated` and `deleted` appear only as examples, not as an enum.
13. **Errors.** Documented error bodies are `{ error: string }`. The two `403` cap errors add `message` and use the codes `routine-limit-exceeded` (free accounts: 4 routines; routines inside programs are not counted) and `exceeds-custom-exercise-limit` (free accounts: 7 custom exercises). `GET /v1/routines/{routineId}` lists `400` but no `404`; `GET /v1/workouts/events` lists only `200` and `500`.
14. **Image uploads send the raw file.** Both image endpoints take the image as the whole request body, typed `image/jpeg`, `image/png` or `image/webp` (no multipart type is listed), at most 10 MB and 50 megapixels. The server stores a JPEG scaled to fit 800x800 for workouts (at most 3 images and videos per workout) or 900x1200 for measurement pictures (replacing the previous one). `413` means too large; `415` means a wrong content type.
15. **Schema oddities.** `Exercise` is referenced by nothing and `Set` only by `Exercise`; `Workout` and `Routine` define their exercises and sets inline. `CustomExerciseType`, `MuscleGroup` and `EquipmentCategory` declare `type: "enum"`, which is not an OpenAPI 3.0 type. `CreateCustomExerciseRequestBody.exercise` uses `required: true` instead of a `required` list on its parent. The path parameters `workoutId`, `routineId`, `exerciseTemplateId` and `folderId` have no `schema`, although OpenAPI 3.0.0 says a parameter "MUST contain either a `schema` property, or a `content` property". `equipment_category` and `muscle_group` put `description` and `example` beside a `$ref`, and OpenAPI 3.0.0 says properties added to a reference "SHALL be ignored". The response fields `workout_count` (`default` `42`) and the template and folder lists' `page` and `page_count` (`default` `1` and `5`) use `default`, which OpenAPI defines as the value assumed when an input omits one. (OpenAPI 3.0.0 text: `https://github.com/OAI/OpenAPI-Specification/blob/main/versions/3.0.0.md`, Parameter Object and Reference Object.)
