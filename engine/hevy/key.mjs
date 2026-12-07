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
const UTF8_BOM = Buffer.from([0xef, 0xbb, 0xbf]);
const UTF16LE_BOM = Buffer.from([0xff, 0xfe]);
const UTF16BE_BOM = Buffer.from([0xfe, 0xff]);
const KEY_ASSIGNMENT = /^(?:export\s+)?HEVY_API_KEY\s*=(.*)$/;
const MATCHING_QUOTES = /^(["'])(.*)\1$/s;
const TRAILING_COMMENT = /(?:^|\s+)#.*$/;
const UPPER_CASE_ESCAPE = /%[0-9A-F]{2}/g;
const SECRETS_DIR_MODE = 0o700;
const SECRETS_FILE_MODE = 0o600;
const NO_FOLLOW = fs.constants.O_NOFOLLOW ?? 0;
const READ_NO_FOLLOW = fs.constants.O_RDONLY | NO_FOLLOW;
const WRITE_NO_FOLLOW = fs.constants.O_WRONLY | NO_FOLLOW;
const ZERO_CHUNK_BYTES = 64 * 1024;
const ABSENT_CODES = new Set(['ENOENT', 'ENOTDIR']);
const GONE_OR_LINK_CODES = new Set(['ENOENT', 'ENOTDIR', 'ELOOP']);
const PERMISSION_CODES = new Set(['EACCES', 'EPERM']);
const UNLINK_RETRY_CODES = new Set(['EPERM', 'EBUSY']);
const UNLINK_RETRIES = 5;
const UNLINK_RETRY_DELAY_MS = 50;
const TEMP_NAME_ATTEMPTS = 100;
const KEY_FILE_HEADER = [
  '# Hevy API key for the gym planner. The key goes right after "HEVY_API_KEY=" on the last line.',
  '# Get one at https://developers.hevy.com/api-key: "Log in with Hevy", then "Generate API key" (needs Hevy Pro).',
  '# Anyone who has the key can read and change your Hevy data, so keep this file private (git ignores it).',
];

let tempSequence = 0;

/**
 * Finds the API key (D-002): `HEVY_API_KEY` of `env` first (trimmed, one pair of matching surrounding `"` or `'`
 * removed and trimmed again, so a Windows `set HEVY_API_KEY="..."` works; what is then empty counts as unset), then
 * `<paths.secrets>/hevy.env`. In that file the first `HEVY_API_KEY=` line with a value wins (optional `export`,
 * optional quotes, an optional trailing `# comment`); without one, the first line that is a bare plausible key.
 * Blank lines and `#` comment lines are skipped and CRLF is tolerated. The file may be UTF-8, with or without a
 * byte-order mark, or UTF-16 in either byte order, with or without one (Windows PowerShell 5.1 and Notepad can save
 * it so); another encoding reads as text without a key line (`FILE_NO_KEY_LINE`). Reads nothing else: not
 * `process.env`, not argv, no other file. In test mode `paths.secrets` is the temporary state folder's.
 * @param {Record<string, string | undefined | null>} env
 * @param {StatePaths} paths
 * @returns {LoadedKey} `problem` explains a `none` result when the secrets file exists but gave no key
 */
export function loadKey(env, paths) {
  const fromEnv = envKeyValue(env?.[KEY_VARIABLE]);
  if (fromEnv !== '') return { key: fromEnv, source: 'env', problem: null };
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
 * line, mode 0600 (ignored on Windows). Never overwrites: any existing entry at that path gives `created: false`. The
 * text is written in full to a temporary file beside it and hard-linked into place, so the key file never exists
 * half-written and an entry that appears meanwhile is kept; when linking fails for any other reason (a file system
 * without hard links), the file is created in place, still exclusively.
 * @param {StatePaths} paths
 * @returns {{created: boolean, path: string}} `path` relative to the folder that holds `.secrets` (the repository
 *   root outside test mode), with `/` separators: `.secrets/hevy.env`
 */
export function createKeyFile(paths) {
  const file = path.join(paths.secrets, SECRETS_FILE);
  const shown = shownPath(paths.secrets, SECRETS_FILE);
  if (lstatOrNull(file) !== null) return { created: false, path: shown };
  fs.mkdirSync(paths.secrets, { recursive: true, mode: SECRETS_DIR_MODE });
  return { created: createExclusive(file, keyFileText('')), path: shown };
}

/**
 * Moves a pasted key from `<paths.tmp>/key-inbox.txt` into `<paths.secrets>/hevy.env`, mode 0600. The inbox must be
 * a regular file holding one plausible key (surrounding whitespace is ignored). Without `replace`, a key file that
 * holds a key (as `loadKey` reads it) or cannot be read as a regular file is refused, a readable one that holds no key
 * (`key-file`'s template, `FILE_NO_KEY_LINE`) is atomically replaced, and a missing one is created the way
 * `createKeyFile` creates it, so one that appears meanwhile is refused; with `replace`, the file is atomically
 * replaced. On every outcome, success or any error (a write failure included), the inbox is overwritten in place with
 * zeros (made owner-writable first if it is read-only) and deleted before this returns or throws; the overwrite also
 * clears every other hard link to the inbox's data, so the pasted key is left nowhere. A symbolic link is only
 * unlinked, never written through; a folder is left alone; an inbox that is a hard link to the stored key file is
 * refused and only unlinked, so the stored key survives. If the overwrite or the deletion fails after a refusal, the
 * refusal is thrown; after a success, that failure is (an inbox that could not be overwritten is still deleted).
 * @param {StatePaths} paths
 * @param {{replace?: boolean}} [opts]
 * @returns {{stored: boolean, masked: string}} `masked` is `maskKey` of the stored key, never the key
 * @throws {import('../util/errors.mjs').EngineError} KEY_INBOX_MISSING (no inbox, not a regular file, or a hard link
 *   to the stored key file), KEY_IMPLAUSIBLE (the message never quotes the text), KEY_FILE_EXISTS; a write failure,
 *   or a failure to overwrite or delete the inbox after a success, is rethrown as is
 */
export function storeKeyFromInbox(paths, opts = {}) {
  const inbox = path.join(paths.tmp, INBOX_FILE);
  const keyFile = path.join(paths.secrets, SECRETS_FILE);
  const entry = lstatOrNull(inbox);
  if (entry === null) inboxMissing(paths, 'does not exist');
  let result;
  try {
    if (!entry.isFile()) inboxMissing(paths, 'is not a regular file');
    if (isKeyFile(entry, keyFile)) inboxMissing(paths, 'is a hard link to the stored key file');
    const key = readNoFollow(inbox).trim();
    if (!isPlausibleKey(key)) keyImplausible(paths);
    writeKeyFile(paths, key, opts?.replace === true);
    result = { stored: true, masked: maskKey(key) };
  } catch (error) {
    destroyInboxIfPossible(inbox, keyFile);
    throw error;
  }
  destroyInbox(inbox, keyFile);
  return result;
}

/**
 * Overwrites in place with zeros (made owner-writable first if it is read-only), which also clears every other hard
 * link to its data, and deletes a `<paths.tmp>/key-inbox.txt` that an interrupted session left behind. A symbolic
 * link, or a hard link to the stored key file, is removed without writing through it; a folder is left alone.
 * Creates nothing.
 * @param {StatePaths} paths
 * @returns {{removed: boolean}}
 * @throws the file system's error when the inbox cannot be overwritten or deleted; one that could not be overwritten
 *   is still deleted first
 */
export function wipeStaleInbox(paths) {
  return { removed: destroyInbox(path.join(paths.tmp, INBOX_FILE), path.join(paths.secrets, SECRETS_FILE)) };
}

function envKeyValue(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  const quoted = MATCHING_QUOTES.exec(trimmed);
  return quoted === null ? trimmed : quoted[2].trim();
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
    return { status: 'read', text: decodedKeyFile(fs.readFileSync(file)) };
  } catch (error) {
    return { status: error?.code === 'ENOENT' ? 'missing' : 'unreadable' };
  }
}

// The user edits the key file. Windows PowerShell 5.1's `>`, `Out-File` and `Set-Content -Encoding Unicode` (or
// `BigEndianUnicode`) and Notepad's "UTF-16 LE" and "UTF-16 BE" save it as UTF-16, everything else as UTF-8 (ASCII is
// UTF-8). A byte-order mark names the encoding; without one, a zero byte means UTF-16, because UTF-8 text never holds
// one, and the byte order is the one whose high bytes hold most of the zeros (an ASCII character's high byte is zero).
function decodedKeyFile(bytes) {
  if (startsWithBytes(bytes, UTF8_BOM)) return bytes.toString('utf8', UTF8_BOM.length);
  if (startsWithBytes(bytes, UTF16LE_BOM)) return bytes.toString('utf16le', UTF16LE_BOM.length);
  if (startsWithBytes(bytes, UTF16BE_BOM)) return utf16beText(bytes.subarray(UTF16BE_BOM.length));
  if (!bytes.includes(0)) return bytes.toString('utf8');
  let zerosAtEven = 0;
  let zerosAtOdd = 0;
  for (let at = 0; at < bytes.length; at += 1) {
    if (bytes[at] !== 0) continue;
    if (at % 2 === 0) zerosAtEven += 1;
    else zerosAtOdd += 1;
  }
  return zerosAtOdd >= zerosAtEven ? bytes.toString('utf16le') : utf16beText(bytes);
}

function startsWithBytes(bytes, prefix) {
  return bytes.length >= prefix.length && bytes.subarray(0, prefix.length).equals(prefix);
}

// A trailing odd byte is not a character and is dropped, as Node's own UTF-16LE decoding does.
function utf16beText(bytes) {
  const pairs = Buffer.from(bytes.subarray(0, bytes.length - (bytes.length % 2)));
  return pairs.swap16().toString('utf16le');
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
    return fs.lstatSync(target, { bigint: true });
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
    unlinkWithRetry(file);
    return true;
  } catch {
    return false;
  }
}

function createExclusive(file, text) {
  const temp = writeTempBeside(file, text);
  try {
    fs.linkSync(temp, file);
    return true;
  } catch (error) {
    if (error?.code === 'EEXIST') return false;
    return writeInPlaceExclusive(file, text);
  } finally {
    removeIfPossible(temp);
  }
}

function writeTempBeside(file, text) {
  const dir = path.dirname(file);
  const name = path.basename(file);
  for (let attempt = 1; ; attempt += 1) {
    tempSequence += 1;
    const temp = path.join(dir, `.${name}.new.${process.pid}.${tempSequence}.tmp`);
    let fd;
    try {
      fd = fs.openSync(temp, 'wx', SECRETS_FILE_MODE);
    } catch (error) {
      if (error?.code === 'EEXIST' && attempt < TEMP_NAME_ATTEMPTS) continue;
      throw error;
    }
    writeNewFile(fd, temp, text);
    return temp;
  }
}

function writeInPlaceExclusive(file, text) {
  let fd;
  try {
    fd = fs.openSync(file, 'wx', SECRETS_FILE_MODE);
  } catch (error) {
    if (error?.code === 'EEXIST') return false;
    throw error;
  }
  writeNewFile(fd, file, text);
  return true;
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
  const state = replace ? null : keyFileState(file);
  if (state === 'key' || state === 'unreadable') keyFileExists(paths);
  fs.mkdirSync(paths.secrets, { recursive: true, mode: SECRETS_DIR_MODE });
  if (replace || state === 'no-key') writeTextAtomic(file, keyFileText(key), { mode: SECRETS_FILE_MODE });
  else if (!createExclusive(file, keyFileText(key))) keyFileExists(paths);
}

// Reads the key file as loadKey does. 'missing' covers an entry that stat cannot find (a dangling link): it goes to the
// exclusive create, which keeps any entry it finds.
function keyFileState(file) {
  if (lstatOrNull(file) === null) return 'missing';
  const read = readSecretsFile(file);
  if (read.status !== 'read') return read.status;
  return keyFromFileText(read.text) === null ? 'no-key' : 'key';
}

function keyFileExists(paths) {
  const shown = shownPath(paths.secrets, SECRETS_FILE);
  fail(
    'KEY_FILE_EXISTS',
    `A key file already exists at ${shown}, so nothing was stored. To overwrite it with the pasted key, write ` +
      `the key to ${shownPath(paths.tmp, INBOX_FILE)} again and run key-store --replace.`,
    { file: shown },
  );
}

function readNoFollow(file) {
  const fd = fs.openSync(file, READ_NO_FOLLOW);
  try {
    return fs.readFileSync(fd, 'utf8');
  } finally {
    fs.closeSync(fd);
  }
}

function destroyInbox(inbox, keyFile) {
  const entry = lstatOrNull(inbox);
  if (entry === null || entry.isDirectory()) return false;
  let zeroingError = null;
  if (entry.isFile()) {
    try {
      overwriteWithZeros(inbox, keyFile);
    } catch (error) {
      zeroingError = error;
    }
  }
  unlinkWithRetry(inbox);
  if (zeroingError !== null) throw zeroingError;
  return true;
}

// A key file that cannot be examined counts as a different file, so the pasted key is still wiped.
function isKeyFile(stats, keyFile) {
  let keyStats;
  try {
    keyStats = fs.lstatSync(keyFile, { bigint: true });
  } catch {
    return false;
  }
  return keyStats.isFile() && keyStats.ino !== 0n && keyStats.dev === stats.dev && keyStats.ino === stats.ino;
}

function destroyInboxIfPossible(inbox, keyFile) {
  try {
    return destroyInbox(inbox, keyFile);
  } catch {
    return false;
  }
}

function overwriteWithZeros(file, keyFile) {
  const fd = openForZeroing(file, keyFile);
  if (fd === null) return;
  try {
    const { size } = fs.fstatSync(fd);
    const zeros = Buffer.alloc(Math.min(size, ZERO_CHUNK_BYTES));
    for (let at = 0; at < size; ) {
      const written = fs.writeSync(fd, zeros, 0, Math.min(zeros.length, size - at), at);
      if (written <= 0) throw new Error('The key inbox could not be overwritten: the file system wrote nothing.');
      at += written;
    }
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

function openForZeroing(file, keyFile) {
  try {
    return openInboxFile(file, WRITE_NO_FOLLOW, keyFile);
  } catch (error) {
    if (!PERMISSION_CODES.has(error?.code)) throw error;
    try {
      makeOwnerWritable(file, keyFile);
    } catch {
      throw error;
    }
  }
  return openInboxFile(file, WRITE_NO_FOLLOW, keyFile);
}

function makeOwnerWritable(file, keyFile) {
  const fd = openInboxFile(file, READ_NO_FOLLOW, keyFile);
  if (fd === null) return;
  try {
    fs.fchmodSync(fd, SECRETS_FILE_MODE);
  } finally {
    fs.closeSync(fd);
  }
}

// The caller's lstat ran before this open, so the descriptor is checked again: null when the entry has gone, has
// become a symbolic link or anything but a regular file, or has become a hard link to the stored key file since.
function openInboxFile(file, flags, keyFile) {
  let fd;
  try {
    fd = fs.openSync(file, flags);
  } catch (error) {
    if (GONE_OR_LINK_CODES.has(error?.code)) return null;
    throw error;
  }
  let usable = false;
  try {
    const stats = fs.fstatSync(fd, { bigint: true });
    usable = stats.isFile() && !isKeyFile(stats, keyFile);
  } finally {
    if (!usable) fs.closeSync(fd);
  }
  return usable ? fd : null;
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
