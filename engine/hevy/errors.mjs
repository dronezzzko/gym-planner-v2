import { EngineError } from '../util/errors.mjs';
import { HEVY_TEXT_MAX_CHARS } from './config.mjs';
import { redact } from './key.mjs';

/**
 * @typedef {{status: number, contentType?: string | null, bodyText?: string | null}} HttpAnswer
 * @typedef {{method?: string, pathTemplate?: string, key?: string | null}} RequestContext `key`, when given, is
 *   redacted from any of Hevy's text an error quotes; it never appears in the error itself
 */

const KEY_PAGE = 'https://developers.hevy.com/api-key';
const ROUTINE_BY_ID = '/v1/routines/{id}';
const RESOURCE_BY_TEMPLATE = Object.freeze({
  '/v1/routines/{id}': 'routine',
  '/v1/workouts/{id}': 'workout',
  '/v1/routine_folders/{id}': 'routine folder',
  '/v1/exercise_templates/{id}': 'exercise template',
  '/v1/exercise_history/{id}': 'exercise template',
});
const ROUTINE_LIMIT_CODE = 'routine-limit-exceeded';
const CUSTOM_EXERCISE_LIMIT_CODE = 'exceeds-custom-exercise-limit';
const SENTENCE_END = /[.!?…]$/;
const KEY_PROBLEM_TEXT = Object.freeze({
  'line-break': 'a line break',
  space: 'a space',
  invisible: 'an invisible character',
  special: 'a special character (such as an accented letter or a curly quote)',
});
const MAYBE_SAVED = 'so the change may or may not have been saved; nothing is sent again until the planner has checked.';

/**
 * Turns a Hevy answer that is not a success into a plain-language `HEVY_*` error (DESIGN.md 7.6, H-ACC-9). It
 * branches on the status and the content type, never on Hevy's wording; the only codes it reads are the two
 * documented free-account 403 codes. Hevy's `message` (else `error`) text is quoted only from a JSON body, redacted,
 * on one line and at most 300 characters. A 401 is always a wrong or revoked key; a 404 is "not found" only with a
 * JSON or empty body (an HTML "Cannot GET" page means the endpoint changed); any other 4xx is a rejected request,
 * never "not found"; a 5xx is a server error; anything else (a redirect included) means the endpoint changed.
 * @param {HttpAnswer} res
 * @param {RequestContext} ctx `pathTemplate` names the endpoint, such as `/v1/routines/{id}`, never a real id
 * @returns {EngineError} exit 4; `details: {method, path, status, localOnlyAvailable}`, `localOnlyAvailable` true
 *   for a read (section 5.2, local-only mode)
 */
export function translateHttpError(res, ctx) {
  const status = Number(res?.status);
  const info = { method: ctx?.method, pathTemplate: ctx?.pathTemplate, status };
  const body = jsonBody(res?.contentType, res?.bodyText);
  const text = body.ok ? hevyText(body.value, ctx?.key) : null;
  if (status === 401) return hevyError('HEVY_KEY_INVALID', info);
  if (status === 403) {
    const code = body.ok && isObject(body.value) ? body.value.error : null;
    if (code === ROUTINE_LIMIT_CODE) return hevyError('HEVY_ROUTINE_LIMIT', info, { text });
    if (code === CUSTOM_EXERCISE_LIMIT_CODE) return hevyError('HEVY_CUSTOM_EXERCISE_LIMIT', info, { text });
    return hevyError('HEVY_FORBIDDEN', info, { text });
  }
  if (status === 404) {
    if (!body.ok && !isBlank(res?.bodyText)) return hevyError('HEVY_ENDPOINT_CHANGED', info);
    return hevyError(info.pathTemplate === ROUTINE_BY_ID ? 'HEVY_ROUTINE_NOT_FOUND' : 'HEVY_NOT_FOUND', info);
  }
  if (status === 429) return hevyError('HEVY_RATE_LIMITED', info);
  if (status >= 400 && status <= 499) return hevyError('HEVY_REQUEST_REJECTED', info, { text });
  if (status >= 500 && status <= 599) return hevyError('HEVY_SERVER_ERROR', info);
  return hevyError('HEVY_ENDPOINT_CHANGED', info);
}

/**
 * Builds one `HEVY_*` error of DESIGN.md 7.6 with its plain-language message. The client uses it for failures that
 * have no HTTP answer (`HEVY_UNREACHABLE`, the repeated 429, a missing key); commands can use it for `HEVY_NO_KEY`
 * and for the `HEVY_NOT_PRO` warning text. On a write, `HEVY_SERVER_ERROR` and `HEVY_UNREACHABLE` say that the change
 * may have been saved, since Hevy may have applied it before the failure (7.5 step 5).
 * @param {string} code a `HEVY_*` code
 * @param {{method?: string, pathTemplate?: string, status?: number | null}} [info] without `method`, details are
 *   `{localOnlyAvailable: true}` alone
 * @param {{text?: string | null, still?: boolean, malformedKey?: boolean | string[]}} [opts] `text`: Hevy's text,
 *   already redacted; `still`: a 429 again after the 5-minute wait; `malformedKey`: the key was refused locally,
 *   unsent; a list of `line-break`, `space`, `invisible` and `special` names what it contains, never the key itself
 * @returns {EngineError}
 */
export function hevyError(code, info = {}, opts = {}) {
  const method = typeof info?.method === 'string' && info.method !== '' ? info.method.toUpperCase() : null;
  const pathTemplate = typeof info?.pathTemplate === 'string' && info.pathTemplate !== '' ? info.pathTemplate : null;
  const write = method !== null && method !== 'GET';
  const malformedKey = malformedKeyText(opts?.malformedKey);
  const message = messageFor(code, { write, pathTemplate, text: opts?.text ?? null, still: opts?.still === true, malformedKey });
  const details = method === null
    ? { localOnlyAvailable: true }
    : { method, path: pathTemplate, status: Number.isFinite(info?.status) ? info.status : null, localOnlyAvailable: !write };
  return new EngineError(code, message, details);
}

function messageFor(code, m) {
  switch (code) {
    case 'HEVY_NO_KEY':
      return (
        'No Hevy API key is set up yet. There are three ways to provide one: store it yourself in .secrets/hevy.env ' +
        '(the key-file command creates the file; paste the key after HEVY_API_KEY=), set the HEVY_API_KEY environment ' +
        'variable before starting Claude Code, or paste it into the conversation so the planner stores it for you. ' +
        `Get a key at ${KEY_PAGE} (needs Hevy Pro). Without a key the planner works in local-only mode.`
      );
    case 'HEVY_KEY_INVALID':
      return m.malformedKey === null
        ? `Hevy rejected the API key: it is wrong or was revoked. Create a new one at ${KEY_PAGE} (needs Hevy Pro).`
        : `The Hevy API key that is set up contains ${m.malformedKey}, so it was not sent. ` +
            `Copy the key again from ${KEY_PAGE} (needs Hevy Pro).`;
    case 'HEVY_NOT_PRO':
      return 'This account does not have Hevy Pro: Hevy allows 4 routines and 7 custom exercises, so a plan with more than 4 sessions cannot be saved.';
    case 'HEVY_ROUTINE_LIMIT':
      return withText("Hevy's free-account limit of 4 routines is reached.", m.text);
    case 'HEVY_CUSTOM_EXERCISE_LIMIT':
      return withText("Hevy's free-account limit of 7 custom exercises is reached.", m.text);
    case 'HEVY_FORBIDDEN':
      return m.text === null
        ? 'Hevy refused the request (403). API keys need an active Hevy Pro subscription.'
        : `Hevy refused the request (403): ${sentence(m.text)} API keys need an active Hevy Pro subscription.`;
    case 'HEVY_ROUTINE_NOT_FOUND':
      return 'This routine no longer exists in Hevy (it was probably deleted in the app).';
    case 'HEVY_NOT_FOUND':
      return notFoundMessage(m.pathTemplate);
    case 'HEVY_ENDPOINT_CHANGED':
      return "Hevy's API answered as if this endpoint no longer exists; nothing was changed. The planner may need an update.";
    case 'HEVY_REQUEST_REJECTED':
      return m.text === null
        ? 'Hevy rejected the request and saved nothing (it gave no reason).'
        : `Hevy rejected the request and saved nothing: ${sentence(m.text)}`;
    case 'HEVY_RATE_LIMITED':
      return m.still
        ? 'Hevy is still limiting requests after a 5-minute wait. Try again later.'
        : 'Hevy is limiting requests right now. Wait 5 minutes and run the step again.';
    case 'HEVY_SERVER_ERROR':
      return m.write
        ? `Hevy's servers had a problem while saving, ${MAYBE_SAVED}`
        : "Hevy's servers had a problem; nothing was changed. Try again in a few minutes.";
    case 'HEVY_UNREACHABLE':
      return m.write
        ? `Hevy could not be reached (offline or blocked) while saving, ${MAYBE_SAVED}`
        : 'Hevy could not be reached (offline or blocked). You can continue in local-only mode.';
    default:
      throw new TypeError(`hevyError: ${String(code)} is not a code of DESIGN.md 7.6`);
  }
}

function malformedKeyText(problems) {
  const generic = 'spaces or characters a key never has';
  if (problems === true) return generic;
  if (!Array.isArray(problems)) return null;
  const named = Object.keys(KEY_PROBLEM_TEXT).filter((problem) => problems.includes(problem)).map((problem) => KEY_PROBLEM_TEXT[problem]);
  if (named.length === 0) return generic;
  const listed = named.length === 1 ? named[0] : `${named.slice(0, -1).join(', ')} and ${named[named.length - 1]}`;
  return `${listed}, which a key never has`;
}

function notFoundMessage(pathTemplate) {
  if (pathTemplate !== null && Object.hasOwn(RESOURCE_BY_TEMPLATE, pathTemplate)) {
    return `Hevy has no ${RESOURCE_BY_TEMPLATE[pathTemplate]} with that id.`;
  }
  if (pathTemplate !== null && pathTemplate.endsWith('/{id}')) return 'Hevy has no item with that id.';
  return pathTemplate === null ? 'Hevy found nothing there.' : `Hevy found nothing at ${pathTemplate}.`;
}

function withText(lead, text) {
  return text === null ? lead : `${lead} ${sentence(text)}`;
}

function sentence(text) {
  return SENTENCE_END.test(text) ? text : `${text}.`;
}

function jsonBody(contentType, bodyText) {
  if (typeof bodyText !== 'string' || isBlank(bodyText)) return { ok: false };
  const type = typeof contentType === 'string' ? contentType.toLowerCase() : '';
  if (type !== '' && !type.includes('json')) return { ok: false };
  try {
    return { ok: true, value: JSON.parse(bodyText) };
  } catch {
    return { ok: false };
  }
}

function hevyText(value, key) {
  if (!isObject(value)) return null;
  const raw = nonBlankString(value.message) ?? nonBlankString(value.error);
  if (raw === null) return null;
  const oneLine = redact(raw, typeof key === 'string' ? key : null).replace(/\s+/g, ' ').trim();
  if (oneLine === '') return null;
  return oneLine.length > HEVY_TEXT_MAX_CHARS ? `${oneLine.slice(0, HEVY_TEXT_MAX_CHARS - 1)}…` : oneLine;
}

function nonBlankString(value) {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function isBlank(text) {
  return typeof text !== 'string' || text.trim() === '';
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
