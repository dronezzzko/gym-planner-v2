import fs from 'node:fs';
import path from 'node:path';
import { fail } from '../util/errors.mjs';
import { writeTextAtomic } from '../util/fsx.mjs';

/** @typedef {import('../util/fsx.mjs').StatePaths} StatePaths */

/**
 * @typedef {object} LoadedKey
 * @property {string | null} key
 * @property {'env' | 'file' | 'none'} source
 * @property {'FILE_NO_KEY_LINE' | 'FILE_UNREADABLE' | null} problem
 */

const KEY_VARIABLE = 'HEVY_API_KEY';
const SECRETS_FILE = 'hevy.env';
const INBOX_FILE = 'key-inbox.txt';
const PLAUSIBLE_KEY = /^[A-Za-z0-9-]{20,200}$/;
const MASK = '****';
const MASK_TAIL_FROM_LENGTH = 12;
const MASK_TAIL_LENGTH = 4;
const FRAGMENT_MIN_LENGTH = 32;
const LINE_BREAK = /\r\n|\r|\n/;
const KEY_ASSIGNMENT = /^(?:export\s+)?HEVY_API_KEY\s*=(.*)$/;
const TRAILING_COMMENT = /(?:^|\s+)#.*$/;
const UPPER_CASE_ESCAPE = /%[0-9A-F]{2}/g;
const SECRETS_DIR_MODE = 0o700;
const SECRETS_FILE_MODE = 0o600;
const NO_FOLLOW = fs.constants.O_NOFOLLOW ?? 0;
const ZERO_CHUNK_BYTES = 64 * 1024;
const ABSENT_CODES = new Set(['ENOENT', 'ENOTDIR']);
const UNLINK_RETRY_CODES = new Set(['EPERM', 'EBUSY']);
const UNLINK_RETRIES = 5;
const UNLINK_RETRY_DELAY_MS = 50;
const KEY_FILE_HEADER = [
  '# Hevy API key for the gym planner. The key goes right after "HEVY_API_KEY=" on the last line.',
  '# Get one at https://developers.hevy.com/api-key: "Log in with Hevy", then "Generate API key" (needs Hevy Pro).',
  '# Anyone who has the key can read and change your Hevy data, so keep this file private (git ignores it).',
];

/**
 * Finds the API key (D-002): `HEVY_API_KEY` of `env` first (trimmed; empty or blank counts as unset), then
 * `<paths.secrets>/hevy.env`. In that file the first `HEVY_API_KEY=` line with a value wins (optional `export`,
 * optional quotes, an optional trailing `# comment`); without one, the first line that is a bare plausible key.
 * Blank lines and `#` comment lines are skipped, a byte-order mark and CRLF are tolerated. Reads nothing else: not
 * `process.env`, not argv, no other file. In test mode `paths.secrets` is the temporary state folder's.
 * @param {Record<string, string | undefined | null>} env
 * @param {StatePaths} paths
 * @returns {LoadedKey} `problem` explains a `none` result when the secrets file exists but gave no key
 */
export function loadKey(env, paths) {
  const fromEnv = env?.[KEY_VARIABLE];
  if (typeof fromEnv === 'string' && fromEnv.trim() !== '') {
    return { key: fromEnv.trim(), source: 'env', problem: null };
  }
  const file = readSecretsFile(path.join(paths.secrets, SECRETS_FILE));
  if (file.status === 'missing') return { key: null, source: 'none', problem: null };
  if (file.status === 'unreadable') return { key: null, source: 'none', problem: 'FILE_UNREADABLE' };
  const key = keyFromFileText(file.text);
  if (key === null) return { key: null, source: 'none', problem: 'FILE_NO_KEY_LINE' };
  return { key, source: 'file', problem: null };
}

/**
 * @param {string} s
 * @returns {boolean} true for 20 to 200 characters of `[A-Za-z0-9-]` and nothing else (no whitespace)
 */
export function isPlausibleKey(s) {
  return typeof s === 'string' && PLAUSIBLE_KEY.test(s);
}

/**
 * @param {string | null} key
 * @returns {string} `"****"` plus the key's last 4 characters when it has at least 12, else `"****"`
 */
export function maskKey(key) {
  if (typeof key !== 'string' || key.length < MASK_TAIL_FROM_LENGTH) return MASK;
  return MASK + key.slice(-MASK_TAIL_LENGTH);
}

/**
 * Replaces, literally, every occurrence of the key, of its URL-encoded forms (`encodeURIComponent`, form encoding,
 * and both with lower-case escapes) and of any run of 32 or more characters that equals a substring of the key with
 * `maskKey(key)`; overlapping matches become one mask. Without a key the text is returned unchanged. Never throws for
 * string input; `null` and `undefined` give `""`.
 * @param {string} text
 * @param {string | null} key
 * @returns {string}
 */
export function redact(text, key) {
  const source = asText(text);
  if (typeof key !== 'string' || key === '' || source === '') return source;
  const needles = new Set(encodedForms(key));
  for (let start = 0; start + FRAGMENT_MIN_LENGTH <= key.length; start += 1) {
    needles.add(key.slice(start, start + FRAGMENT_MIN_LENGTH));
  }
  const spans = [];
  for (const needle of needles) addOccurrences(spans, source, needle);
  return replaceSpans(source, spans, maskKey(key));
}

/**
 * Creates `<paths.secrets>/hevy.env` (and the folder, owner-only) holding comment lines and an empty `HEVY_API_KEY=`
 * line, mode 0600 (ignored on Windows). Never overwrites: any existing entry at that path gives `created: false`.
 * @param {StatePaths} paths
 * @returns {{created: boolean, path: string}} `path` relative to the folder that holds `.secrets` (the repository
 *   root outside test mode), with `/` separators: `.secrets/hevy.env`
 */
export function createKeyFile(paths) {
  const file = path.join(paths.secrets, SECRETS_FILE);
  const shown = shownPath(paths.secrets, SECRETS_FILE);
  fs.mkdirSync(paths.secrets, { recursive: true, mode: SECRETS_DIR_MODE });
  let fd;
  try {
    fd = fs.openSync(file, 'wx', SECRETS_FILE_MODE);
  } catch (error) {
    if (error?.code === 'EEXIST') return { created: false, path: shown };
    throw error;
  }
  writeNewFile(fd, file, keyFileText(''));
  return { created: true, path: shown };
}

/**
 * Moves a pasted key from `<paths.tmp>/key-inbox.txt` into `<paths.secrets>/hevy.env` (atomic replace, mode 0600).
 * The inbox must be a regular file holding one plausible key (surrounding whitespace is ignored). Any existing entry
 * at the key file's path is refused unless `replace`. On every outcome, success or any error (a write failure
 * included), the inbox is overwritten in place with zeros and deleted before this returns or throws (a link is only
 * unlinked, never written through; a folder is left alone). If that deletion fails after a refusal, the refusal is
 * thrown; after a success, the deletion's error is.
 * @param {StatePaths} paths
 * @param {{replace?: boolean}} [opts]
 * @returns {{stored: boolean, masked: string}} `masked` is `maskKey` of the stored key, never the key
 * @throws {import('../util/errors.mjs').EngineError} KEY_INBOX_MISSING (no inbox, or not a regular file),
 *   KEY_IMPLAUSIBLE (the message never quotes the text), KEY_FILE_EXISTS; a write failure is rethrown as is
 */
export function storeKeyFromInbox(paths, opts = {}) {
  const inbox = path.join(paths.tmp, INBOX_FILE);
  const entry = lstatOrNull(inbox);
  if (entry === null) inboxMissing(paths, 'does not exist');
  let result;
  try {
    if (!entry.isFile()) inboxMissing(paths, 'is not a regular file');
    const key = readNoFollow(inbox).trim();
    if (!isPlausibleKey(key)) keyImplausible(paths);
    writeKeyFile(paths, key, opts?.replace === true);
    result = { stored: true, masked: maskKey(key) };
  } catch (error) {
    destroyInboxIfPossible(inbox);
    throw error;
  }
  destroyInbox(inbox);
  return result;
}

/**
 * Overwrites with zeros and deletes a `<paths.tmp>/key-inbox.txt` that an interrupted session left behind (a link
 * is removed without writing through it; a folder is left alone). Creates nothing.
 * @param {StatePaths} paths
 * @returns {{removed: boolean}}
 */
export function wipeStaleInbox(paths) {
  return { removed: destroyInbox(path.join(paths.tmp, INBOX_FILE)) };
}

function readSecretsFile(file) {
  let stats;
  try {
    stats = fs.statSync(file);
  } catch (error) {
    return { status: error?.code === 'ENOENT' ? 'missing' : 'unreadable' };
  }
  if (!stats.isFile()) return { status: 'unreadable' };
  try {
    return { status: 'read', text: fs.readFileSync(file, 'utf8') };
  } catch (error) {
    return { status: error?.code === 'ENOENT' ? 'missing' : 'unreadable' };
  }
}

function keyFromFileText(text) {
  let bareKey = null;
  for (const rawLine of text.split(LINE_BREAK)) {
    const line = rawLine.trim();
    if (line === '' || line.startsWith('#')) continue;
    const assignment = KEY_ASSIGNMENT.exec(line);
    if (assignment !== null) {
      const value = assignedValue(assignment[1]);
      if (value !== '') return value;
    } else if (bareKey === null && isPlausibleKey(line)) {
      bareKey = line;
    }
  }
  return bareKey;
}

function assignedValue(rawValue) {
  const value = rawValue.trim();
  const quote = value.charAt(0);
  if (quote === '"' || quote === "'") {
    const close = value.indexOf(quote, 1);
    return (close === -1 ? value.slice(1) : value.slice(1, close)).trim();
  }
  return value.replace(TRAILING_COMMENT, '').trim();
}

function asText(value) {
  if (typeof value === 'string') return value;
  return value === null || value === undefined ? '' : String(value);
}

function encodedForms(key) {
  const forms = [key, new URLSearchParams({ k: key }).toString().slice(2)];
  const component = uriComponentOrNull(key);
  if (component !== null) forms.push(component);
  return [...forms, ...forms.map((form) => form.replace(UPPER_CASE_ESCAPE, (escape) => escape.toLowerCase()))];
}

function uriComponentOrNull(key) {
  try {
    return encodeURIComponent(key);
  } catch {
    return null;
  }
}

function addOccurrences(spans, text, needle) {
  if (needle === '') return;
  for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + 1)) {
    spans.push([at, at + needle.length]);
  }
}

function replaceSpans(text, spans, mask) {
  spans.sort((a, b) => a[0] - b[0]);
  const parts = [];
  let cursor = 0;
  let index = 0;
  while (index < spans.length) {
    const start = spans[index][0];
    let end = spans[index][1];
    index += 1;
    while (index < spans.length && spans[index][0] < end) {
      end = Math.max(end, spans[index][1]);
      index += 1;
    }
    parts.push(text.slice(cursor, start), mask);
    cursor = end;
  }
  parts.push(text.slice(cursor));
  return parts.join('');
}

function keyFileText(key) {
  return `${[...KEY_FILE_HEADER, `${KEY_VARIABLE}=${key}`].join('\n')}\n`;
}

function shownPath(folder, name) {
  return `${path.basename(folder)}/${name}`;
}

function lstatOrNull(target) {
  try {
    return fs.lstatSync(target);
  } catch (error) {
    if (ABSENT_CODES.has(error?.code)) return null;
    throw error;
  }
}

function writeNewFile(fd, file, text) {
  let complete = false;
  try {
    if (process.platform !== 'win32') fs.fchmodSync(fd, SECRETS_FILE_MODE);
    fs.writeFileSync(fd, text, 'utf8');
    fs.fsyncSync(fd);
    complete = true;
  } finally {
    fs.closeSync(fd);
    if (!complete) removeIfPossible(file);
  }
}

function removeIfPossible(file) {
  try {
    fs.unlinkSync(file);
    return true;
  } catch {
    return false;
  }
}

function inboxMissing(paths, state) {
  const inbox = shownPath(paths.tmp, INBOX_FILE);
  fail(
    'KEY_INBOX_MISSING',
    `There is no pasted key to store: ${inbox} ${state}. Write the key to that file, then run key-store again.`,
    { file: inbox },
  );
}

function keyImplausible(paths) {
  const inbox = shownPath(paths.tmp, INBOX_FILE);
  fail(
    'KEY_IMPLAUSIBLE',
    `The text in ${inbox} does not look like a Hevy API key, so nothing was stored. The file must hold only the ` +
      'key: 20 to 200 letters, digits and hyphens on one line, copied from https://developers.hevy.com/api-key.',
    { file: inbox },
  );
}

function writeKeyFile(paths, key, replace) {
  const file = path.join(paths.secrets, SECRETS_FILE);
  if (!replace && lstatOrNull(file) !== null) {
    const shown = shownPath(paths.secrets, SECRETS_FILE);
    fail(
      'KEY_FILE_EXISTS',
      `A key file already exists at ${shown}, so nothing was stored. To overwrite it with the pasted key, write ` +
        `the key to ${shownPath(paths.tmp, INBOX_FILE)} again and run key-store --replace.`,
      { file: shown },
    );
  }
  fs.mkdirSync(paths.secrets, { recursive: true, mode: SECRETS_DIR_MODE });
  writeTextAtomic(file, keyFileText(key), { mode: SECRETS_FILE_MODE });
}

function readNoFollow(file) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | NO_FOLLOW);
  try {
    return fs.readFileSync(fd, 'utf8');
  } finally {
    fs.closeSync(fd);
  }
}

function destroyInbox(inbox) {
  const entry = lstatOrNull(inbox);
  if (entry === null || entry.isDirectory()) return false;
  if (entry.isFile()) overwriteWithZeros(inbox);
  unlinkWithRetry(inbox);
  return true;
}

function destroyInboxIfPossible(inbox) {
  try {
    return destroyInbox(inbox);
  } catch {
    return false;
  }
}

function overwriteWithZeros(file) {
  let fd;
  try {
    fd = fs.openSync(file, fs.constants.O_WRONLY | NO_FOLLOW);
  } catch {
    return false;
  }
  try {
    const { size } = fs.fstatSync(fd);
    const zeros = Buffer.alloc(Math.min(size, ZERO_CHUNK_BYTES));
    for (let at = 0; at < size; ) {
      const written = fs.writeSync(fd, zeros, 0, Math.min(zeros.length, size - at), at);
      if (written <= 0) return false;
      at += written;
    }
    fs.fsyncSync(fd);
    return true;
  } catch {
    return false;
  } finally {
    fs.closeSync(fd);
  }
}

function unlinkWithRetry(file) {
  for (let retry = 0; ; retry += 1) {
    try {
      fs.unlinkSync(file);
      return;
    } catch (error) {
      if (error?.code === 'ENOENT') return;
      const retryable = process.platform === 'win32' && UNLINK_RETRY_CODES.has(error?.code);
      if (!retryable || retry >= UNLINK_RETRIES) throw error;
      sleepSync(UNLINK_RETRY_DELAY_MS);
    }
  }
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
