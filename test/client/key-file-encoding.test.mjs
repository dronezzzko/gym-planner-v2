// Tests that `.secrets/hevy.env` is read in every encoding a user can save it in (scan finding S7 paths, REVIEW-LOG
// S4-02-R4): Windows PowerShell 5.1's `>`, `Out-File` and `Set-Content -Encoding Unicode` write UTF-16LE with a
// byte-order mark, `-Encoding BigEndianUnicode` and Notepad's "UTF-16 BE" write UTF-16BE, and other tools can drop the
// mark. Such a file used to give FILE_NO_KEY_LINE, which the skills read as "the file is still the empty template".
// Every case runs in a temporary state folder with a synthetic key; nothing reads the repository's .secrets/ or
// contacts Hevy.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { makeTempState } from '../helpers/temp-state.mjs';
import { runCli } from '../helpers/run-cli.mjs';
import { createKeyFile, loadKey, storeKeyFromInbox } from '../../engine/hevy/key.mjs';
import { EngineError } from '../../engine/util/errors.mjs';

const SYNTHETIC_KEY = 'f4ke0016-u716-4e1c-8b0d-0123456789ab';
const SYNTHETIC_MASK = '****89ab';
const PASTED_KEY = 'f4ke0017-9a57-4e1c-8b0d-ba9876543210';

const UTF8_BOM = Buffer.from([0xef, 0xbb, 0xbf]);
const UTF16LE_BOM = Buffer.from([0xff, 0xfe]);
const UTF16BE_BOM = Buffer.from([0xfe, 0xff]);

function utf16le(text) {
  return Buffer.from(text, 'utf16le');
}

function utf16be(text) {
  return Buffer.from(text, 'utf16le').swap16();
}

// The encodings, each as the tool that writes it would save the text.
const ENCODINGS = [
  { label: 'UTF-16LE with a byte-order mark (PowerShell 5.1 ">", Out-File, Notepad "UTF-16 LE")', encode: (t) => Buffer.concat([UTF16LE_BOM, utf16le(t)]) },
  { label: 'UTF-16LE without a byte-order mark', encode: (t) => utf16le(t) },
  { label: 'UTF-16BE with a byte-order mark (PowerShell BigEndianUnicode, Notepad "UTF-16 BE")', encode: (t) => Buffer.concat([UTF16BE_BOM, utf16be(t)]) },
  { label: 'UTF-16BE without a byte-order mark', encode: (t) => utf16be(t) },
  { label: 'UTF-8 with a byte-order mark', encode: (t) => Buffer.concat([UTF8_BOM, Buffer.from(t, 'utf8')]) },
  { label: 'UTF-8 without a byte-order mark', encode: (t) => Buffer.from(t, 'utf8') },
];

function withState(label, fn) {
  const state = makeTempState({ label, setProcessEnv: false });
  try {
    return fn(state);
  } finally {
    state.cleanup();
  }
}

async function withStateAsync(label, fn) {
  const state = makeTempState({ label, setProcessEnv: false });
  try {
    return await fn(state);
  } finally {
    state.cleanup();
  }
}

function keyFilePath(state) {
  return path.join(state.paths.secrets, 'hevy.env');
}

function writeKeyBytes(state, bytes) {
  fs.mkdirSync(state.paths.secrets, { recursive: true });
  fs.writeFileSync(keyFilePath(state), bytes, { mode: 0o600 });
}

// key-file's own template, the key typed right after "HEVY_API_KEY=" as api-key.md tells the user, with CRLF endings.
function templateWithKey(state, key) {
  assert.equal(createKeyFile(state.paths).created, true);
  const template = fs.readFileSync(keyFilePath(state), 'utf8');
  assert.match(template, /^HEVY_API_KEY=$/m);
  return template.replace(/^HEVY_API_KEY=$/m, `HEVY_API_KEY=${key}`).replace(/\n/g, '\r\n');
}

describe('loadKey reads .secrets/hevy.env saved as UTF-16 in either byte order, or as UTF-8 (S4-02-R4)', () => {
  for (const { label, encode } of ENCODINGS) {
    test(`${label}: key-file's template with the key typed in gives the key from the file`, () => {
      withState('key-encoding-template', (state) => {
        writeKeyBytes(state, encode(templateWithKey(state, SYNTHETIC_KEY)));
        assert.deepEqual(loadKey({}, state.paths), { key: SYNTHETIC_KEY, source: 'file', problem: null });
      });
    });

    test(`${label}: one HEVY_API_KEY= line, or a bare key line, gives the key from the file`, () => {
      withState('key-encoding-line', (state) => {
        writeKeyBytes(state, encode(`HEVY_API_KEY=${SYNTHETIC_KEY}\r\n`));
        assert.deepEqual(loadKey({}, state.paths), { key: SYNTHETIC_KEY, source: 'file', problem: null });
        writeKeyBytes(state, encode(`${SYNTHETIC_KEY}\n`));
        assert.deepEqual(loadKey({}, state.paths), { key: SYNTHETIC_KEY, source: 'file', problem: null });
      });
    });

    test(`${label}: the empty template still gives FILE_NO_KEY_LINE, never a key`, () => {
      withState('key-encoding-empty', (state) => {
        createKeyFile(state.paths);
        const template = fs.readFileSync(keyFilePath(state), 'utf8').replace(/\n/g, '\r\n');
        writeKeyBytes(state, encode(template));
        assert.deepEqual(loadKey({}, state.paths), { key: null, source: 'none', problem: 'FILE_NO_KEY_LINE' });
      });
    });
  }

  test('UTF-16 comments in other scripts (Latin accents, Cyrillic, CJK) do not hide the key, with or without a mark', () => {
    const text = `# Schlüssel für Hevy\r\n# ключ Hevy\r\n# 鍵 Ā\r\nHEVY_API_KEY=${SYNTHETIC_KEY}\r\n`;
    for (const bytes of [utf16le(text), utf16be(text), Buffer.concat([UTF16LE_BOM, utf16le(text)]), Buffer.concat([UTF16BE_BOM, utf16be(text)])]) {
      withState('key-encoding-scripts', (state) => {
        writeKeyBytes(state, bytes);
        assert.deepEqual(loadKey({}, state.paths), { key: SYNTHETIC_KEY, source: 'file', problem: null });
      });
    }
  });

  test('a UTF-16 file cut off in the middle of a character still gives the key on its complete lines', () => {
    const text = `HEVY_API_KEY=${SYNTHETIC_KEY}\r\n#`;
    for (const bytes of [Buffer.concat([UTF16LE_BOM, utf16le(text)]), Buffer.concat([UTF16BE_BOM, utf16be(text)]), utf16le(text), utf16be(text)]) {
      withState('key-encoding-cut', (state) => {
        writeKeyBytes(state, bytes.subarray(0, bytes.length - 1));
        assert.deepEqual(loadKey({}, state.paths), { key: SYNTHETIC_KEY, source: 'file', problem: null });
      });
    }
  });

  test('the environment key still wins over a UTF-16 key file (D-002)', () => {
    withState('key-encoding-env', (state) => {
      writeKeyBytes(state, Buffer.concat([UTF16LE_BOM, utf16le(`HEVY_API_KEY=${SYNTHETIC_KEY}\r\n`)]));
      assert.deepEqual(loadKey({ HEVY_API_KEY: PASTED_KEY }, state.paths), { key: PASTED_KEY, source: 'env', problem: null });
    });
  });
});

describe('key-store reads a UTF-16 key file the way loadKey does (DESIGN 11.6)', () => {
  test('without --replace, a UTF-16 key file that holds a key is refused (KEY_FILE_EXISTS) and left as it was', () => {
    withState('key-encoding-store-refused', (state) => {
      const bytes = Buffer.concat([UTF16LE_BOM, utf16le(`HEVY_API_KEY=${SYNTHETIC_KEY}\r\n`)]);
      writeKeyBytes(state, bytes);
      fs.mkdirSync(state.paths.tmp, { recursive: true });
      fs.writeFileSync(path.join(state.paths.tmp, 'key-inbox.txt'), `${PASTED_KEY}\n`);
      assert.throws(
        () => storeKeyFromInbox(state.paths),
        (error) => error instanceof EngineError && error.code === 'KEY_FILE_EXISTS',
      );
      assert.ok(fs.readFileSync(keyFilePath(state)).equals(bytes), 'the stored key file is unchanged');
      assert.equal(fs.existsSync(path.join(state.paths.tmp, 'key-inbox.txt')), false, 'the inbox is wiped');
      assert.deepEqual(loadKey({}, state.paths), { key: SYNTHETIC_KEY, source: 'file', problem: null });
    });
  });

  test('without --replace, a UTF-16 empty template is filled with the pasted key', () => {
    withState('key-encoding-store-template', (state) => {
      createKeyFile(state.paths);
      const template = fs.readFileSync(keyFilePath(state), 'utf8').replace(/\n/g, '\r\n');
      writeKeyBytes(state, Buffer.concat([UTF16LE_BOM, utf16le(template)]));
      fs.mkdirSync(state.paths.tmp, { recursive: true });
      fs.writeFileSync(path.join(state.paths.tmp, 'key-inbox.txt'), `${PASTED_KEY}\n`);
      assert.deepEqual(storeKeyFromInbox(state.paths), { stored: true, masked: '****3210' });
      assert.deepEqual(loadKey({}, state.paths), { key: PASTED_KEY, source: 'file', problem: null });
    });
  });
});

describe('doctor reports a UTF-16LE key file as a stored key (the scan\'s reproduction)', () => {
  test('a key file written by PowerShell 5.1\'s ">" gives key.source "file", no problem, and only the masked key', async () => {
    await withStateAsync('key-encoding-doctor', async (state) => {
      writeKeyBytes(state, Buffer.concat([UTF16LE_BOM, utf16le(`HEVY_API_KEY=${SYNTHETIC_KEY}\r\n`)]));
      const result = await runCli(['doctor'], { state });
      assert.ok(result.json, `doctor printed no JSON document: ${result.stdout}${result.stderr}`);
      assert.equal(result.json.data.key.source, 'file');
      assert.equal(result.json.data.key.problem, null);
      assert.equal(result.json.data.key.masked, SYNTHETIC_MASK);
      assert.ok(!result.stdout.includes(SYNTHETIC_KEY) && !result.stderr.includes(SYNTHETIC_KEY), 'never the key');
    });
  });
});
