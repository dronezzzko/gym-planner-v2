import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as canonical from '../../engine/util/canonical.mjs';
import * as errors from '../../engine/util/errors.mjs';

const { canonicalJson, sha256Hex, contentHash } = canonical;

const UTIL_MODULES = ['canonical', 'errors', 'fsx', 'time', 'args'];

async function findUtilExport(name) {
  for (const file of UTIL_MODULES) {
    let mod;
    try {
      mod = await import(new URL(`../../engine/util/${file}.mjs`, import.meta.url).href);
    } catch {
      continue;
    }
    if (typeof mod[name] === 'function') return mod[name];
  }
  return undefined;
}

const asciiJson = await findUtilExport('asciiJson');

function engineError(code) {
  return (err) => {
    assert.ok(err instanceof errors.EngineError, `expected an EngineError, got ${err && err.name}: ${err && err.message}`);
    assert.equal(err.code, code);
    assert.ok(typeof err.message === 'string' && err.message.trim().length > 0, `${code} has no message`);
    return true;
  };
}

const E16_CANONICAL =
  '{"endTime":"2026-11-26T18:58:00.000Z","exercises":[{"sets":[' +
  '{"customMetric":null,"distanceMeters":null,"durationSeconds":null,"reps":10,"rpe":null,"type":"normal","weightKg":80},' +
  '{"customMetric":null,"distanceMeters":null,"durationSeconds":null,"reps":10,"rpe":null,"type":"normal","weightKg":80},' +
  '{"customMetric":null,"distanceMeters":null,"durationSeconds":null,"reps":10,"rpe":null,"type":"normal","weightKg":80}' +
  '],"supersetId":null,"templateId":"79D0BB3A"}],"routineId":"routine-A","startTime":"2026-11-26T18:00:00.000Z"}';
const E16_SHA256 = '7b57436a4a9e8ce2648c04d755b788b21166b5ee3697783860fa57ab19dbb387';
const E16_THIRD_REPS_7_SHA256 = 'fefa0ae1f4ac82e0ae73ac17c2e691ddf58f6a01a4031bf1d972508a3ffc63e4';

function e16Set(reps) {
  return {
    type: 'normal',
    weightKg: 80,
    reps,
    durationSeconds: null,
    distanceMeters: null,
    rpe: null,
    customMetric: null,
  };
}

function e16View(thirdReps = 10) {
  return {
    routineId: 'routine-A',
    startTime: '2026-11-26T18:00:00.000Z',
    endTime: '2026-11-26T18:58:00.000Z',
    exercises: [{ templateId: '79D0BB3A', supersetId: null, sets: [e16Set(10), e16Set(10), e16Set(thirdReps)] }],
  };
}

function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const TEXT_PIECES = ['a', 'B', 'z', '_', '-', '1', '10', '2', ' ', '"', '\\', '\n', '\t', '\u00E9', '\u00DC', '\u03A9', '\u2013', '\u2028', '\u65E5', '\uFF01', '\u{1f4aa}', '\u{1f600}'];

function randomValue(rand, depth) {
  const pick = (list) => list[Math.floor(rand() * list.length)];
  const text = () => Array.from({ length: Math.floor(rand() * 4) }, () => pick(TEXT_PIECES)).join('');
  const roll = rand();
  if (depth <= 0 || roll < 0.45) {
    const kind = Math.floor(rand() * 7);
    if (kind === 0) return null;
    if (kind === 1) return rand() < 0.5;
    if (kind === 2) return Math.floor(rand() * 2001) - 1000;
    if (kind === 3) return Math.round((rand() * 400 - 200) * 1000) / 8;
    if (kind === 4) return rand() < 0.5 ? -0 : 0;
    return text();
  }
  if (roll < 0.7) {
    return Array.from({ length: Math.floor(rand() * 4) }, () => randomValue(rand, depth - 1));
  }
  const object = {};
  const size = Math.floor(rand() * 5);
  for (let i = 0; i < size; i += 1) {
    object[text()] = rand() < 0.15 ? undefined : randomValue(rand, depth - 1);
  }
  return object;
}

function shuffledCopy(rand, value) {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => shuffledCopy(rand, item));
  const keys = Object.keys(value);
  for (let i = keys.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [keys[i], keys[j]] = [keys[j], keys[i]];
  }
  const copy = {};
  for (const key of keys) copy[key] = shuffledCopy(rand, value[key]);
  return copy;
}

function oracleCanonical(value) {
  if (Array.isArray(value)) return '[' + value.map(oracleCanonical).join(',') + ']';
  if (value !== null && typeof value === 'object') {
    const keys = Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .sort();
    return '{' + keys.map((key) => JSON.stringify(key) + ':' + oracleCanonical(value[key])).join(',') + '}';
  }
  return JSON.stringify(Object.is(value, -0) ? 0 : value);
}

function codeOf(file) {
  const text = fs.readFileSync(new URL(`../../engine/util/${file}`, import.meta.url), 'utf8');
  return text.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[\s;{}(),])\/\/.*$/gm, '$1');
}

const PURE_MODULE_RULES = [
  [/\bDate\.now\b|\bDate\s*\(\s*\)|\bperformance\.now\b|\bprocess\.hrtime\b/, 'reads the clock'],
  [/\bMath\.random\b|\brandom(Bytes|UUID|Int)\b/, 'uses randomness'],
  [/\bprocess\.(env|cwd|chdir|argv|platform|exit|stdout|stderr)\b/, 'reads or changes the process environment'],
  [/\bconsole\.\w+/, 'prints'],
  [/\bfetch\s*\(/, 'uses the network'],
  [/['"](node:)?(fs|fs\/promises|child_process|http|https|net|dgram|tls|dns|os|worker_threads)['"]/, 'imports an I/O module'],
  [/['"]\.\/fsx\.mjs['"]/, 'imports the file module'],
];

describe('canonicalJson', () => {
  test('sorts object keys at every depth, inside arrays too', () => {
    const value = { b: 1, a: { d: [{ z: 1, y: 2 }], c: 3 } };
    assert.equal(canonicalJson(value), '{"a":{"c":3,"d":[{"y":2,"z":1}]},"b":1}');
  });

  test('orders keys by UTF-16 code units, not by locale', () => {
    const value = { b: 1, B: 2, a: 3, A: 4, _: 5, 1: 6, '\u00E9': 7, z: 8 };
    assert.equal(canonicalJson(value), '{"1":6,"A":4,"B":2,"_":5,"a":3,"b":1,"z":8,"\u00E9":7}');
  });

  test('compares astral characters by their surrogate code units, not by code point', () => {
    const value = { '\uFF01': 1, '\u{1F600}': 2, '\u03A9': 3 };
    assert.equal(canonicalJson(value), '{"\u03A9":3,"\u{1F600}":2,"\uFF01":1}');
  });

  test('sorts integer-like keys as text, not in the engine order JavaScript gives them', () => {
    const value = { b: 1, 10: 'x', 2: 'y', '-1': 'z' };
    assert.deepEqual(Object.keys(value), ['2', '10', 'b', '-1']);
    assert.equal(canonicalJson(value), '{"-1":"z","10":"x","2":"y","b":1}');
  });

  test('writes no whitespace and keeps array order', () => {
    const value = { list: [3, 1, 2], nested: [[], {}, [null, true, false]], text: 'a b\tc' };
    assert.equal(canonicalJson(value), '{"list":[3,1,2],"nested":[[],{},[null,true,false]],"text":"a b\\tc"}');
  });

  test('escapes strings and keys the way JSON does', () => {
    assert.equal(canonicalJson('quote " backslash \\ newline \n'), '"quote \\" backslash \\\\ newline \\n"');
    assert.equal(canonicalJson({ 'a"b': 1, 'c\\d': 2 }), '{"a\\"b":1,"c\\\\d":2}');
  });

  test('keeps non-ASCII characters as they are (the escaped form is asciiJson)', () => {
    assert.equal(canonicalJson({ name: '\u00DCbung \u2013 Knie' }), '{"name":"\u00DCbung \u2013 Knie"}');
  });

  test('drops undefined properties at every depth', () => {
    const value = { a: undefined, b: { c: undefined, d: 1 }, e: [{ f: undefined }] };
    assert.equal(canonicalJson(value), '{"b":{"d":1},"e":[{}]}');
  });

  test('writes negative zero as 0', () => {
    assert.equal(canonicalJson(-0), '0');
    assert.equal(canonicalJson({ x: -0, y: [-0, 0] }), '{"x":0,"y":[0,0]}');
  });

  test('formats numbers the way JSON does', () => {
    assert.equal(canonicalJson([0.1, 62.5, -5, 1e21, 1.5e-7, 13500, 6250, 2.20462]), '[0.1,62.5,-5,1e+21,1.5e-7,13500,6250,2.20462]');
  });

  test('serialises scalars', () => {
    assert.equal(canonicalJson(null), 'null');
    assert.equal(canonicalJson(true), 'true');
    assert.equal(canonicalJson(false), 'false');
    assert.equal(canonicalJson('x'), '"x"');
    assert.equal(canonicalJson(0), '0');
    assert.equal(canonicalJson({}), '{}');
    assert.equal(canonicalJson([]), '[]');
  });

  test('throws NON_FINITE_NUMBER for NaN and the infinities, wherever they sit', () => {
    const cases = [NaN, Infinity, -Infinity, { a: NaN }, [1, Infinity], { deep: { list: [0, -Infinity] } }];
    for (const value of cases) {
      assert.throws(() => canonicalJson(value), engineError('NON_FINITE_NUMBER'));
    }
  });

  test('names where the non-finite number sits in details.path, and gives the bug exit 70', () => {
    const cases = [
      [{ load: NaN }, ['load']],
      [[1, Infinity], ['1']],
      [{ sets: [{ kg: 60 }, { kg: 60 }, { kg: -Infinity }] }, ['sets', '2', 'kg']],
      [{ deep: { list: [0, NaN] } }, ['deep', 'list', '1']],
    ];
    for (const [value, steps] of cases) {
      assert.throws(
        () => canonicalJson(value),
        (err) => {
          engineError('NON_FINITE_NUMBER')(err);
          assert.equal(err.exit, 70);
          const where = err.details?.path;
          assert.equal(typeof where, 'string', `details.path is missing: ${JSON.stringify(err.details)}`);
          let from = 0;
          for (const step of steps) {
            const at = where.indexOf(step, from);
            assert.ok(at >= 0, `details.path ${where} does not name ${steps.join(' > ')}`);
            from = at + step.length;
          }
          return true;
        },
      );
    }
  });

  test('gives the same text whatever the insertion order', () => {
    const first = { name: 'Bench', sets: [{ reps: 8, kg: 60 }], meta: { b: 2, a: 1 } };
    const second = { meta: { a: 1, b: 2 }, sets: [{ kg: 60, reps: 8 }], name: 'Bench' };
    assert.equal(canonicalJson(first), canonicalJson(second));
  });

  test('does not change its input', () => {
    const value = { z: 1, a: { y: [3, 2, 1], b: -0 }, u: undefined };
    const before = structuredClone(value);
    const keysBefore = Object.keys(value);
    canonicalJson(value);
    assert.deepEqual(value, before);
    assert.deepEqual(Object.keys(value), keysBefore);
    assert.deepEqual(Object.keys(value.a), ['y', 'b']);
    assert.ok(Object.is(value.a.b, -0));
  });

  test('reproduces the [SYN E16] canonical performance view exactly (522 characters)', () => {
    const text = canonicalJson(e16View());
    assert.equal(text.length, 522);
    assert.equal(text, E16_CANONICAL);
  });

  test('matches the section 4.1 definition on 400 seeded random values, in any key order', () => {
    const rand = mulberry32(20261121);
    for (let i = 0; i < 400; i += 1) {
      const value = randomValue(rand, 4);
      const expected = oracleCanonical(value);
      assert.equal(canonicalJson(value), expected, `value #${i}`);
      assert.equal(canonicalJson(shuffledCopy(rand, value)), expected, `shuffled value #${i}`);
    }
  });
});

describe('sha256Hex', () => {
  test('matches the standard test vectors', () => {
    assert.equal(sha256Hex(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    assert.equal(sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    assert.equal(
      sha256Hex('The quick brown fox jumps over the lazy dog'),
      'd7a8fbb307d7809469ca9abcb0082e4f8d5651e46d3cdb762d02d0bf37c9e592',
    );
  });

  test('hashes the UTF-8 bytes of the text', () => {
    assert.equal(sha256Hex('\u00E9'), '4a99557e4033c3539de2eb65472017cad5f9557f7a0625a09f1c3f6e2ba69c4c');
  });

  test('returns 64 lowercase hex digits', () => {
    assert.match(sha256Hex('gym planner'), /^[0-9a-f]{64}$/);
  });

  test('gives the [SYN E16] fingerprints for the view and for the edited third set', () => {
    assert.equal(sha256Hex(E16_CANONICAL), E16_SHA256);
    assert.equal(sha256Hex(canonicalJson(e16View(7))), E16_THIRD_REPS_7_SHA256);
  });
});

describe('contentHash', () => {
  test('is "sha256:" followed by the hash of the canonical JSON', () => {
    const values = [{}, [], null, { b: [1, { d: 2, c: 3 }], a: 'x' }, 'text', 62.5];
    for (const value of values) {
      assert.equal(contentHash(value), 'sha256:' + sha256Hex(canonicalJson(value)));
    }
  });

  test('gives the hand-computed digests of simple values', () => {
    assert.equal(contentHash({}), 'sha256:44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a');
    assert.equal(contentHash([]), 'sha256:4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945');
    assert.equal(contentHash(null), 'sha256:74234e98afe7498fb5daf1f36ac2d78acc339464f950703b8c019892f982b90b');
  });

  test('gives the [SYN E16] fingerprint for the performance view', () => {
    assert.equal(contentHash(e16View()), 'sha256:' + E16_SHA256);
    assert.equal(contentHash(e16View(7)), 'sha256:' + E16_THIRD_REPS_7_SHA256);
  });

  test('ignores key order, undefined properties and the sign of zero', () => {
    assert.equal(contentHash({ a: 1, b: 2 }), contentHash({ b: 2, a: 1 }));
    assert.equal(contentHash({ a: 1, gone: undefined }), contentHash({ a: 1 }));
    assert.equal(contentHash({ load: -0 }), contentHash({ load: 0 }));
  });

  test('tells different values apart', () => {
    assert.notEqual(contentHash({ a: 1 }), contentHash({ a: 2 }));
    assert.notEqual(contentHash([1, 2]), contentHash([2, 1]));
    assert.notEqual(contentHash('1'), contentHash(1));
  });

  test('has the form sha256:<64 lowercase hex digits>', () => {
    assert.match(contentHash({ any: ['value'] }), /^sha256:[0-9a-f]{64}$/);
  });

  test('throws NON_FINITE_NUMBER for a non-finite number', () => {
    assert.throws(() => contentHash({ load: NaN }), engineError('NON_FINITE_NUMBER'));
    assert.throws(() => contentHash([Infinity]), engineError('NON_FINITE_NUMBER'));
  });
});

describe('asciiJson (stdout form)', () => {
  const lowerEscapes = (text) => text.replace(/\\u([0-9A-Fa-f]{4})/g, (_, hex) => '\\u' + hex.toLowerCase());

  test('is exported by an engine/util module', () => {
    assert.equal(typeof asciiJson, 'function', 'asciiJson is not exported by any engine/util module');
  });

  test('produces ASCII only and parses back to the same value', () => {
    const value = {
      name: '\u00DCbung \u2013 Knie',
      emoji: '\u{1F4AA}',
      cyrillic: '\u041F\u0440\u0438\u0432\u0435\u0442',
      cjk: '\u65E5\u672C',
      separator: 'a\u2028b',
      plain: 'ascii only',
      list: [1, 'caf\u00E9', null, true],
      '\u041A\u043B\u044E\u0447': 'key outside ASCII',
    };
    const text = asciiJson(value);
    assert.match(text, /^[\x00-\x7F]*$/);
    assert.deepEqual(JSON.parse(text), value);
  });

  test('escapes every non-ASCII code unit as a \\u escape with four hex digits, surrogate halves separately', () => {
    assert.ok(lowerEscapes(asciiJson({ s: 'caf\u00E9' })).includes('caf\\u00e9'));
    assert.ok(lowerEscapes(asciiJson({ s: '\u{1F600}' })).includes('\\ud83d\\ude00'));
    assert.ok(lowerEscapes(asciiJson({ s: 'a\u2028b' })).includes('a\\u2028b'));
    assert.ok(lowerEscapes(asciiJson({ '\u00FC': 1 })).includes('"\\u00fc"'));
  });

  test('keeps a lone surrogate ASCII and parseable', () => {
    const value = { high: 'x\ud83dy', low: '\ude00' };
    const text = asciiJson(value);
    assert.match(text, /^[\x00-\x7F]*$/);
    assert.deepEqual(JSON.parse(text), value);
  });

  test('leaves ASCII text readable', () => {
    const text = asciiJson({ ok: true, command: 'doctor', data: { plans: 0 } });
    assert.ok(text.includes('"command"'));
    assert.ok(text.includes('"doctor"'));
    assert.deepEqual(JSON.parse(text), { ok: true, command: 'doctor', data: { plans: 0 } });
  });

  test('is ASCII and carries the same data as JSON on 300 seeded random values', () => {
    const rand = mulberry32(5150);
    for (let i = 0; i < 300; i += 1) {
      const value = randomValue(rand, 4);
      const text = asciiJson(value);
      assert.match(text, /^[\x00-\x7F]*$/, `value #${i} is not ASCII`);
      assert.deepEqual(JSON.parse(text), JSON.parse(JSON.stringify(value)), `value #${i}`);
    }
  });
});

describe('canonical.mjs design rules (section 4 conventions)', () => {
  test('never reads the clock, randomness, the environment, files or the network, and never prints', () => {
    const code = codeOf('canonical.mjs');
    for (const [pattern, what] of PURE_MODULE_RULES) {
      assert.doesNotMatch(code, pattern, `canonical.mjs ${what}`);
    }
  });
});
