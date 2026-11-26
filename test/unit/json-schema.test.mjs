// Tests for engine/util/json-schema.mjs `validateJson` (DESIGN.md 4.16 and section 6 "Schema subset": JSON Schema
// draft 2020-12 restricted to a listed set of keywords). Expected results come from the design and from draft 2020-12
// semantics, never from the implementation.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { validateJson } from '../../engine/util/json-schema.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const readJsonFile = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const SCHEMAS_DIR = path.join(REPO, 'schemas');

/** Runs validateJson and checks the result shape: an array of {path: string, message: string}. */
function errorsOf(schema, value, opts) {
  const result = opts === undefined ? validateJson(schema, value) : validateJson(schema, value, opts);
  assert.ok(Array.isArray(result), `validateJson returns an array, got ${typeof result}`);
  for (const item of result) {
    assert.equal(typeof item, 'object');
    assert.equal(typeof item.path, 'string', `path is a string: ${JSON.stringify(item)}`);
    assert.equal(typeof item.message, 'string', `message is a string: ${JSON.stringify(item)}`);
    assert.ok(item.message.length > 0, 'message is not empty');
  }
  return result;
}

const show = (value) => JSON.stringify(value);

function expectValid(schema, value, opts) {
  assert.deepEqual(errorsOf(schema, value, opts), [], `expected ${show(value)} to be valid`);
}

/** The path's identifier tokens, in order (the format of the path is not fixed by the design). */
const tokensOf = (p) => p.split(/[^A-Za-z0-9_]+/).filter(Boolean);

function hasSubsequence(tokens, wanted) {
  let i = 0;
  for (const token of tokens) if (i < wanted.length && token === wanted[i]) i += 1;
  return i === wanted.length;
}

/**
 * Expects at least one error. `at` lists the property names and indices that locate the failure, in order; some
 * error's path must contain them. `names` must each appear in some error's path or message.
 */
function expectInvalid(schema, value, { at, names = [], opts } = {}) {
  const errors = errorsOf(schema, value, opts);
  assert.ok(errors.length > 0, `expected ${show(value)} to be invalid against ${show(schema)}`);
  if (at !== undefined) {
    assert.ok(
      errors.some((e) => hasSubsequence(tokensOf(e.path), at.map(String))),
      `an error path locates ${at.join(' > ')}: ${show(errors)}`,
    );
  }
  for (const name of names) {
    assert.ok(errors.some((e) => e.path.includes(name) || e.message.includes(name)), `an error names ${name}: ${show(errors)}`);
  }
  return errors;
}

describe('validateJson: result shape', () => {
  test('a valid value gives an empty array', () => {
    expectValid({ type: 'object', properties: { a: { type: 'integer' } }, required: ['a'] }, { a: 1 });
  });

  test('an invalid value gives one {path, message} item or more', () => {
    const errors = expectInvalid({ type: 'string' }, 5);
    for (const e of errors) assert.deepEqual(Object.keys(e).sort(), ['message', 'path']);
  });

  test('the empty schema accepts everything', () => {
    for (const value of [null, 0, 'x', [], {}, true]) expectValid({}, value);
  });

  test('a false subschema rejects any value in its place', () => {
    expectInvalid({ type: 'object', properties: { never: false } }, { never: null }, { at: ['never'] });
    expectValid({ type: 'object', properties: { never: false } }, {});
  });
});

describe('validateJson: type', () => {
  const cases = [
    ['string', ['a', ''], [1, null, [], {}, true]],
    ['number', [1, 1.5, -2, 0], ['1', null, true, [], {}]],
    ['integer', [1, -3, 0, 1.0, 2 ** 40], [1.5, '1', null, true, [0]]],
    ['boolean', [true, false], [0, 'true', null, []]],
    ['null', [null], [0, '', false, {}]],
    ['object', [{}, { a: 1 }], [[], null, 'x', 1]],
    ['array', [[], [1, 'a']], [{}, 'a', null, 1]],
  ];
  for (const [type, good, bad] of cases) {
    test(`type ${type}`, () => {
      for (const value of good) expectValid({ type }, value);
      for (const value of bad) expectInvalid({ type }, value);
    });
  }

  test('an array of types accepts any listed type', () => {
    const schema = { type: ['string', 'null'] };
    expectValid(schema, 'x');
    expectValid(schema, null);
    expectInvalid(schema, 1);
    expectValid({ type: ['integer', 'null'] }, 3);
    expectInvalid({ type: ['integer', 'null'] }, 3.5);
    expectValid({ type: ['number', 'null'] }, 2.5);
  });
});

describe('validateJson: enum and const', () => {
  test('enum accepts exactly the listed values, null included', () => {
    const schema = { enum: ['a', 'b', null] };
    expectValid(schema, 'a');
    expectValid(schema, null);
    expectInvalid(schema, 'c');
    expectInvalid(schema, 'A');
  });

  test('enum compares structured values by deep equality', () => {
    const schema = { enum: [[1, 2], { x: 1, y: [true] }] };
    expectValid(schema, [1, 2]);
    expectValid(schema, { y: [true], x: 1 });
    expectInvalid(schema, [2, 1]);
    expectInvalid(schema, { x: 1 });
    expectInvalid(schema, { x: 1, y: [true], z: 0 });
  });

  test('enum and const are type-strict', () => {
    expectInvalid({ enum: [1] }, '1');
    expectInvalid({ enum: ['1'] }, 1);
    expectValid({ enum: [1] }, 1.0);
    expectInvalid({ const: true }, 1);
    expectInvalid({ const: null }, false);
    expectInvalid({ const: 0 }, false);
  });

  test('const compares by deep equality, ignoring key order', () => {
    expectValid({ const: 1 }, 1);
    expectInvalid({ const: 1 }, 2);
    expectValid({ const: { a: [1], b: 2 } }, { b: 2, a: [1] });
    expectInvalid({ const: { a: [1] } }, { a: [1], b: 1 });
    expectInvalid({ const: { a: [1] } }, { a: [1, 1] });
    expectValid({ const: null }, null);
  });
});

describe('validateJson: object keywords', () => {
  test('properties validate present keys only', () => {
    const schema = { type: 'object', properties: { a: { type: 'integer' }, b: { type: 'string' } } };
    expectValid(schema, {});
    expectValid(schema, { a: 1 });
    expectInvalid(schema, { a: 'x' }, { at: ['a'] });
  });

  test('required reports each missing key; a key holding null is present', () => {
    const schema = { type: 'object', required: ['first', 'second', 'third'] };
    expectValid(schema, { first: null, second: 0, third: '' });
    expectInvalid(schema, { first: 1 }, { names: ['second', 'third'] });
  });

  test('additionalProperties false rejects undeclared keys and names them', () => {
    const schema = { type: 'object', properties: { a: {} }, additionalProperties: false };
    expectValid(schema, { a: 1 });
    expectInvalid(schema, { a: 1, extraKey: 2 }, { names: ['extraKey'] });
  });

  test('an additionalProperties schema applies to every undeclared key', () => {
    const schema = { type: 'object', properties: { name: { type: 'string' } }, additionalProperties: { type: 'integer' } };
    expectValid(schema, { name: 'x', a: 1, b: 2 });
    expectInvalid(schema, { name: 'x', a: 1, b: 'two' }, { at: ['b'] });
  });

  test('patternProperties apply to matching keys, which are then not additional', () => {
    const schema = { type: 'object', patternProperties: { '^x_': { type: 'string' } }, additionalProperties: false };
    expectValid(schema, { x_a: 'ok', x_b: '' });
    expectInvalid(schema, { x_a: 1 }, { at: ['x_a'] });
    expectInvalid(schema, { y: 'ok' }, { names: ['y'] });
  });

  test('patternProperties patterns are not anchored', () => {
    const schema = { type: 'object', patternProperties: { _id: { type: 'string' } }, additionalProperties: false };
    expectValid(schema, { user_id: 'u', _idx: 'v' });
    expectInvalid(schema, { user_id: 7 }, { at: ['user_id'] });
  });

  test('a key matching both properties and patternProperties meets both schemas', () => {
    const schema = { type: 'object', properties: { aa: { minLength: 2 } }, patternProperties: { '^a': { maxLength: 3 } } };
    expectValid(schema, { aa: 'abc' });
    expectInvalid(schema, { aa: 'a' }, { at: ['aa'] });
    expectInvalid(schema, { aa: 'abcd' }, { at: ['aa'] });
  });

  test('propertyNames validates every key', () => {
    const schema = { type: 'object', propertyNames: { pattern: '^[a-z]+$', maxLength: 5 } };
    expectValid(schema, { abc: 1, xyz: [] });
    expectInvalid(schema, { Abc: 1 });
    expectInvalid(schema, { abcdef: 1 });
    expectValid(schema, {});
  });

  test('nested objects report the full path', () => {
    const schema = {
      type: 'object',
      properties: { outer: { type: 'object', properties: { inner: { type: 'object', properties: { leaf: { type: 'boolean' } } } } } },
    };
    expectInvalid(schema, { outer: { inner: { leaf: 'no' } } }, { at: ['outer', 'inner', 'leaf'] });
  });
});

describe('validateJson: array keywords', () => {
  test('items validates every element and the path carries its index', () => {
    const schema = { type: 'array', items: { type: 'integer' } };
    expectValid(schema, [1, 2, 3]);
    expectValid(schema, []);
    expectInvalid(schema, [1, 'x', 3], { at: ['1'] });
  });

  test('items reaches into nested objects', () => {
    const schema = { type: 'array', items: { type: 'object', properties: { a: { type: 'integer' } } } };
    expectInvalid(schema, [{ a: 1 }, { a: 'x' }], { at: ['1', 'a'] });
  });

  test('minItems and maxItems are inclusive bounds', () => {
    const schema = { type: 'array', minItems: 2, maxItems: 3 };
    expectValid(schema, [1, 2]);
    expectValid(schema, [1, 2, 3]);
    expectInvalid(schema, [1]);
    expectInvalid(schema, [1, 2, 3, 4]);
  });

  test('uniqueItems compares elements by deep equality', () => {
    const schema = { type: 'array', uniqueItems: true };
    expectValid(schema, []);
    expectValid(schema, [1, '1', [1], { a: 1 }]);
    expectInvalid(schema, [1, 2, 1]);
    expectInvalid(schema, [1, 1.0]);
    expectInvalid(schema, [[1], [1]]);
    expectInvalid(schema, [{ a: 1, b: 2 }, { b: 2, a: 1 }]);
    expectValid({ type: 'array', uniqueItems: false }, [1, 1]);
  });
});

describe('validateJson: number keywords', () => {
  test('minimum and maximum are inclusive', () => {
    const schema = { type: 'number', minimum: 0, maximum: 3 };
    expectValid(schema, 0);
    expectValid(schema, 3);
    expectValid(schema, 1.5);
    expectInvalid(schema, -1);
    expectInvalid(schema, 3.5);
  });

  test('exclusiveMinimum is a number and excludes the bound itself', () => {
    const schema = { type: 'number', exclusiveMinimum: 0 };
    expectValid(schema, 0.0001);
    expectValid(schema, 7);
    expectInvalid(schema, 0);
    expectInvalid(schema, -1);
  });
});

describe('validateJson: string keywords', () => {
  test('minLength and maxLength are inclusive', () => {
    const schema = { type: 'string', minLength: 3, maxLength: 3 };
    expectValid(schema, 'abc');
    expectInvalid(schema, 'ab');
    expectInvalid(schema, 'abcd');
    expectInvalid({ type: 'string', minLength: 1 }, '');
  });

  test('length counts Unicode code points (draft 2020-12, 6.3)', () => {
    expectValid({ type: 'string', maxLength: 1 }, '\u{1F600}');
    expectInvalid({ type: 'string', minLength: 2 }, '\u{1F600}');
    expectValid({ type: 'string', maxLength: 4 }, 'café');
  });

  test('pattern is an ECMA-262 regular expression and is not anchored', () => {
    expectValid({ type: 'string', pattern: 'b' }, 'abc');
    expectInvalid({ type: 'string', pattern: '^b' }, 'abc');
    expectValid({ type: 'string', pattern: 'c$' }, 'abc');
  });

  test('the one-line and no-@ patterns of the schemas', () => {
    const noAt = { type: 'string', pattern: '^[^@\\r\\n]*$' };
    expectValid(noAt, 'Feet planted, shoulder blades pinched');
    expectInvalid(noAt, 'mail me @ home');
    expectInvalid(noAt, 'two\nlines');
    expectInvalid(noAt, 'two\r\nlines');
    const trimmed = { type: 'string', pattern: '^\\S(.*\\S)?$' };
    expectValid(trimmed, 'a b');
    expectValid(trimmed, 'a');
    expectInvalid(trimmed, ' a');
    expectInvalid(trimmed, 'a ');
  });

  test('the registry source-id pattern of exercise.schema.json', () => {
    const schema = {
      type: 'string',
      pattern: '^SRC-[a-z][a-z0-9]*(-[a-z0-9]+)*-[0-9]{4}(-[a-z0-9]+)*(#[1-9][0-9]*)?$',
    };
    for (const ok of ['SRC-toy-2026#1', 'SRC-grgic-2018-rest', 'SRC-fitnessvolt-2024-chest#12']) expectValid(schema, ok);
    for (const bad of ['SRC-toy-2026#0', 'src-toy-2026', 'SRC-toy-26', 'SRC-toy-2026#']) expectInvalid(schema, bad);
  });
});

describe('validateJson: format', () => {
  test('format date accepts RFC 3339 full dates only, checking the calendar', () => {
    const schema = { type: 'string', format: 'date' };
    for (const ok of ['2026-11-21', '2024-02-29', '2026-12-31', '2026-01-01']) expectValid(schema, ok);
    for (const bad of ['2026-02-29', '2026-02-30', '2026-11-31', '2026-13-01', '2026-00-10', '2026-1-5', '2026-11-21T00:00:00Z', '', 'today']) {
      expectInvalid(schema, bad);
    }
  });

  test('format date-time accepts RFC 3339 date-times with an offset', () => {
    const schema = { type: 'string', format: 'date-time' };
    for (const ok of [
      '2026-11-21T10:15:30Z',
      '2026-11-21T10:15:30.123Z',
      '2026-11-21T10:15:30+01:00',
      '2026-07-06T17:05:12+00:00',
      '2026-07-06T18:05:01.412Z',
    ]) {
      expectValid(schema, ok);
    }
    for (const bad of [
      '2026-11-21T10:15:30',
      '2026-11-21',
      '2026-11-21T25:00:00Z',
      '2026-11-21T10:60:00Z',
      '2026-02-30T10:00:00Z',
      'not a time',
    ]) {
      expectInvalid(schema, bad);
    }
  });

  test('format applies to strings only', () => {
    expectValid({ format: 'date' }, 20261121);
    expectValid({ format: 'date-time' }, null);
  });
});

describe('validateJson: keywords apply to their own instance type', () => {
  test('object, array, string and number keywords ignore other types', () => {
    expectValid({ required: ['a'], properties: { a: { type: 'string' } }, additionalProperties: false }, 5);
    expectValid({ minItems: 2, items: { type: 'string' }, uniqueItems: true }, 'text');
    expectValid({ minLength: 5, pattern: '^z' }, 12);
    expectValid({ minimum: 10, exclusiveMinimum: 10 }, 'small');
  });
});

describe('validateJson: combinators', () => {
  test('allOf requires every subschema', () => {
    const schema = { allOf: [{ type: 'integer' }, { minimum: 2 }, { maximum: 4 }] };
    expectValid(schema, 3);
    expectInvalid(schema, 5);
    expectInvalid(schema, 2.5);
  });

  test('anyOf requires at least one subschema', () => {
    const schema = { anyOf: [{ type: 'string' }, { type: 'integer', minimum: 10 }] };
    expectValid(schema, 'x');
    expectValid(schema, 12);
    expectInvalid(schema, 3);
  });

  test('oneOf requires exactly one subschema', () => {
    const schema = { oneOf: [{ type: 'integer' }, { minimum: 0 }] };
    expectValid(schema, -5);
    expectValid(schema, 0.5);
    expectInvalid(schema, 5);
    expectInvalid(schema, -0.5);
  });

  test('if/then/else: then applies when if holds, else when it does not; if alone changes nothing', () => {
    const schema = {
      type: 'object',
      if: { properties: { kind: { const: 'a' } }, required: ['kind'] },
      then: { required: ['x'] },
      else: { required: ['y'] },
    };
    expectValid(schema, { kind: 'a', x: 1 });
    expectInvalid(schema, { kind: 'a', y: 1 }, { names: ['x'] });
    expectValid(schema, { kind: 'b', y: 1 });
    expectInvalid(schema, { kind: 'b', x: 1 }, { names: ['y'] });
    expectValid({ if: { type: 'string' } }, 5);
    expectValid({ if: { type: 'string' }, then: { minLength: 2 } }, 5);
    expectInvalid({ if: { type: 'string' }, then: { minLength: 2 } }, 'a');
    expectValid({ if: { type: 'string' }, else: { minimum: 0 } }, 'a');
    expectInvalid({ if: { type: 'string' }, else: { minimum: 0 } }, -1);
  });

  test('combinators nest inside properties and items', () => {
    const schema = {
      type: 'array',
      items: { type: 'object', properties: { v: { anyOf: [{ type: 'null' }, { type: 'integer', minimum: 1 }] } } },
    };
    expectValid(schema, [{ v: null }, { v: 3 }]);
    expectInvalid(schema, [{ v: null }, { v: 0 }], { at: ['1', 'v'] });
  });
});

describe('validateJson: $ref and $defs', () => {
  test('a local $ref resolves into $defs', () => {
    const schema = {
      type: 'object',
      properties: { a: { $ref: '#/$defs/positive' } },
      $defs: { positive: { type: 'integer', minimum: 1 } },
    };
    expectValid(schema, { a: 1 });
    expectInvalid(schema, { a: 0 }, { at: ['a'] });
  });

  test('$ref chains through several definitions', () => {
    const schema = {
      $ref: '#/$defs/outer',
      $defs: { outer: { type: 'array', items: { $ref: '#/$defs/inner' } }, inner: { type: 'string', maxLength: 2 } },
    };
    expectValid(schema, ['ab', '']);
    expectInvalid(schema, ['ab', 'abc'], { at: ['1'] });
  });

  test('a recursive $ref validates nested structures to any depth', () => {
    const schema = {
      $ref: '#/$defs/node',
      $defs: {
        node: {
          type: 'object',
          required: ['v'],
          additionalProperties: false,
          properties: { v: { type: 'integer' }, children: { type: 'array', items: { $ref: '#/$defs/node' } } },
        },
      },
    };
    expectValid(schema, { v: 1, children: [{ v: 2 }, { v: 3, children: [{ v: 4 }] }] });
    expectInvalid(schema, { v: 1, children: [{ v: 2 }, { v: 3, children: [{ v: 'four' }] }] }, {
      at: ['children', '1', 'children', '0', 'v'],
    });
  });

  test('keywords next to $ref apply as well (2020-12; rules.schema.json relies on it)', () => {
    const schema = {
      type: 'object',
      properties: { p: { $ref: '#/$defs/record', properties: { value: { type: 'string', maxLength: 3 } } } },
      $defs: {
        record: {
          type: 'object',
          required: ['value', 'unit'],
          additionalProperties: false,
          properties: { value: {}, unit: { type: 'string' } },
        },
      },
    };
    expectValid(schema, { p: { value: 'abc', unit: 'kg' } });
    expectInvalid(schema, { p: { value: 'abcd', unit: 'kg' } }, { at: ['p', 'value'] });
    expectInvalid(schema, { p: { value: 'abc', unit: 'kg', extra: 1 } }, { names: ['extra'] });
    expectInvalid(schema, { p: { value: 'abc' } }, { names: ['unit'] });
  });
});

describe('validateJson: annotations', () => {
  test('$schema, $id, title, description, default and examples never cause an error', () => {
    const schema = {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      $id: 'urn:test',
      title: 'T',
      description: 'D',
      default: 5,
      examples: [{ no: 'check' }],
      type: 'string',
    };
    expectValid(schema, 'a');
    expectInvalid(schema, 5);
  });
});

describe('validateJson: paths, rootPath and error collection', () => {
  const schema = {
    type: 'object',
    properties: { a: { type: 'integer' }, b: { type: 'array', items: { type: 'string' } }, c: { enum: ['x'] } },
  };

  test('every failure is reported, each at its own path', () => {
    const errors = expectInvalid(schema, { a: 'no', b: ['ok', 3], c: 'y' });
    assert.ok(errors.length >= 3, show(errors));
    assert.ok(errors.some((e) => hasSubsequence(tokensOf(e.path), ['a'])));
    assert.ok(errors.some((e) => hasSubsequence(tokensOf(e.path), ['b', '1'])));
    assert.ok(errors.some((e) => hasSubsequence(tokensOf(e.path), ['c'])));
    assert.equal(new Set(errors.map((e) => e.path)).size >= 3, true, 'distinct failures have distinct paths');
  });

  test('rootPath prefixes every path', () => {
    const errors = expectInvalid(schema, { a: 'no', b: ['ok', 3] }, { opts: { rootPath: 'profile' } });
    for (const e of errors) assert.ok(e.path.startsWith('profile'), `path ${e.path} starts with the root path`);
    assert.ok(errors.some((e) => hasSubsequence(tokensOf(e.path), ['profile', 'b', '1'])), show(errors));
    const rootError = errorsOf({ type: 'string' }, 1, { rootPath: 'answers' });
    assert.equal(rootError.length, 1);
    assert.ok(rootError[0].path.startsWith('answers'));
  });

  test('the same input always gives the same errors', () => {
    const value = { a: 'no', b: ['ok', 3], c: 'y' };
    assert.deepEqual(errorsOf(schema, value), errorsOf(schema, value));
  });

  test('neither the schema nor the value is modified', () => {
    const value = { a: 'no', b: ['ok', 3], c: 'y', nested: { deep: [1, { x: 2 }] } };
    const valueBefore = structuredClone(value);
    const schemaBefore = structuredClone(schema);
    errorsOf(schema, value);
    assert.deepEqual(value, valueBefore);
    assert.deepEqual(schema, schemaBefore);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// The repository's own schemas
// ---------------------------------------------------------------------------------------------------------------

const SUBSET_KEYWORDS = new Set([
  '$schema', '$id', '$defs', '$ref', 'title', 'description', 'type', 'enum', 'const', 'properties', 'required',
  'additionalProperties', 'patternProperties', 'propertyNames', 'items', 'minItems', 'maxItems', 'uniqueItems',
  'minimum', 'maximum', 'exclusiveMinimum', 'minLength', 'maxLength', 'pattern', 'format', 'oneOf', 'anyOf', 'allOf',
  'if', 'then', 'else', 'default', 'examples',
]);
const SCHEMA_MAPS = new Set(['properties', 'patternProperties', '$defs']);
const SUBSCHEMAS = new Set(['items', 'additionalProperties', 'propertyNames', 'if', 'then', 'else']);
const SCHEMA_LISTS = new Set(['oneOf', 'anyOf', 'allOf']);

/** Every keyword used in a schema position, with its JSON pointer, for the subset check of section 6. */
function keywordUses(schema, where, out) {
  if (typeof schema === 'boolean') return out;
  for (const [key, value] of Object.entries(schema)) {
    out.push({ key, value, where });
    if (SCHEMA_MAPS.has(key)) for (const [name, sub] of Object.entries(value)) keywordUses(sub, `${where}/${key}/${name}`, out);
    else if (SUBSCHEMAS.has(key)) keywordUses(value, `${where}/${key}`, out);
    else if (SCHEMA_LISTS.has(key)) value.forEach((sub, i) => keywordUses(sub, `${where}/${key}/${i}`, out));
  }
  return out;
}

const schemaFiles = fs.readdirSync(SCHEMAS_DIR).filter((name) => name.endsWith('.schema.json')).sort();

describe('the schemas in schemas/ stay inside the subset', () => {
  for (const name of schemaFiles) {
    test(`${name} uses only the keywords validateJson implements`, () => {
      const uses = keywordUses(readJsonFile(path.join(SCHEMAS_DIR, name)), '#', []);
      const unknown = uses.filter((u) => !SUBSET_KEYWORDS.has(u.key)).map((u) => `${u.where}: ${u.key}`);
      assert.deepEqual(unknown, []);
      const formats = uses.filter((u) => u.key === 'format' && !['date', 'date-time'].includes(u.value));
      assert.deepEqual(formats.map((u) => `${u.where}: ${u.value}`), []);
      const refs = uses.filter((u) => u.key === '$ref' && !String(u.value).startsWith('#/$defs/'));
      assert.deepEqual(refs.map((u) => `${u.where}: ${u.value}`), []);
    });
  }
});

/** The DESIGN.md 6a example entry, verbatim (its ids and "..." texts are placeholders that the schema accepts). */
function example6a() {
  return {
    id: 'bench_press_barbell', name: 'Bench Press (Barbell)', status: 'active',
    hevy: {
      status: 'resolved', templateId: '79D0BB3A', title: 'Bench Press (Barbell)', type: 'weight_reps',
      verifiedAt: '2026-11-20', snapshot: { equipment: 'barbell', primary: 'chest', secondary: ['triceps', 'shoulders'] },
      aliases: [], reviewOk: [],
    },
    muscles: { primary: ['chest'], secondary: ['triceps', 'front_delts'], emphasis: [] },
    movementPattern: 'push_horizontal', unilateral: false, liftFamily: 'bench_press', role: 'main', assistance: ['triceps'],
    longLength: { value: 'partial', note: 'Chest stretched at the bottom; range limited by the bar.', sources: ['SRC-example-2026#1'], confidence: 'low' },
    equipment: { class: 'barbell', requires: [['barbell'], ['flat_bench'], ['rack']], loadClass: null },
    implements: 1, bodyweightFraction: null, loadModel: 'standard', durationKind: null,
    setup: 'high', skill: 'moderate', stability: 'medium', fatigue: 'medium',
    smallestStep: { kg: 2.5, lb: 5, basis: 'two of the smallest plates' },
    failure: { lowRisk: false, note: 'Failure under a bar needs a spotter or safeties.' },
    portable: false, station: null, repsCap: 15, durationCapSec: null, distanceCapM: null,
    adjustments: ['grip', 'range'],
    tiers: {
      hypertrophy: { tier: 'upper', rationale: '...', confidence: 'moderate', sources: ['SRC-example-2026#2'], attributions: [], basis: 'general_practice', dissent: null },
      strength: { tier: 'top', rationale: '...', confidence: 'moderate', sources: ['SRC-example-2026#3'], attributions: [], basis: 'general_practice', dissent: null },
    },
    joints: { shoulder: 2, elbow: 1, wrist: 1, neck: 0, lower_back: 0, hip: 0, knee: 0, ankle: 0 },
    tags: ['horizontal_press', 'deep_shoulder_extension'],
    cautions: [{
      id: 'moderate_grip_controlled_lowering', region: 'shoulder', complaint: 'front-of-shoulder pain when pressing',
      modify: '...', avoid: '...', why: '...', noteText: 'Moderate grip, slow lowering.', confidence: 'low', sources: ['SRC-example-2026#4'],
      attributions: [], basis: 'general_practice', dissent: null,
    }],
    swaps: [
      { entryId: 'bench_press_dumbbell', reasons: ['same_stimulus_other_equipment', 'joint_friendlier'] },
      { entryId: 'chest_press_machine', reasons: ['joint_friendlier', 'easier'] },
      { entryId: 'push_up', reasons: ['home_minimal'] },
    ],
    proxies: [{ entryId: 'bench_press_dumbbell', kind: 'related', ratio: 0.8, confidence: 'low', sources: [] }],
    coaching: {
      setup: '...', cues: ['...', '...'], rom: '...', commonError: '...', progression: 'double',
      defaults: { hypertrophy: { repRange: [6, 10], rir: [1, 2], restSec: 150 }, strength: { repRange: [3, 5], rir: [1, 2], restSec: 180 } },
      rangeAlternatives: [[8, 12], [5, 8]],
    },
    note: { setup: 'Feet planted, shoulder blades pinched', cues: ['Lower to mid-chest', 'Press up and slightly back'] },
  };
}

describe('validateJson on exercise.schema.json', () => {
  const schema = readJsonFile(path.join(SCHEMAS_DIR, 'exercise.schema.json'));

  test('the DESIGN.md 6a example entry is valid', () => {
    expectValid(schema, example6a());
  });

  test('the unresolved Hevy form of [TAX 4.2] is valid', () => {
    const entry = example6a();
    entry.hevy = { status: 'unresolved', customTitle: 'Adductor Side Plank', type: 'duration', reason: 'no built-in adductor side plank' };
    expectValid(schema, entry);
  });

  test('bodyweightFraction 0.05 (the floor) and 0.07 (the head, SRC-karatsidis-2016#1) are valid (DESIGN.md 6a, 8.1 change 120)', () => {
    for (const fraction of [0.05, 0.07]) {
      const entry = example6a();
      entry.bodyweightFraction = fraction;
      expectValid(schema, entry);
    }
  });

  test('hardSets is optional and takes true or false (DESIGN.md 6a, 8.1 change 126)', () => {
    for (const hardSets of [true, false]) {
      const entry = example6a();
      entry.hardSets = hardSets;
      expectValid(schema, entry);
    }
  });

  const variants = [
    ['a missing required field', (e) => { delete e.fatigue; }, { names: ['fatigue'] }],
    ['an unknown top-level field', (e) => { e.extraField = true; }, { names: ['extraField'] }],
    ['skill "medium" (the scale is low, moderate, high)', (e) => { e.skill = 'medium'; }, { at: ['skill'] }],
    ['a resolved hevy block without templateId', (e) => { delete e.hevy.templateId; }, { at: ['hevy'] }],
    ['a hevy block that is neither form', (e) => { e.hevy = { status: 'pending' }; }, { at: ['hevy'] }],
    ['a customTitle of 251 characters', (e) => {
      e.hevy = { status: 'unresolved', customTitle: 'x'.repeat(251), type: 'reps_only', reason: 'r' };
    }, { at: ['hevy'] }],
    ['a non-plannable read-side type', (e) => { e.hevy.type = 'distance_duration'; }, { at: ['hevy'] }],
    ['joint stress 4', (e) => { e.joints.knee = 4; }, { at: ['joints', 'knee'] }],
    ['four primary muscles', (e) => { e.muscles.primary = ['chest', 'triceps', 'front_delts', 'lats']; }, { at: ['muscles', 'primary'] }],
    ['a cue with a line break', (e) => { e.coaching.cues[1] = 'Press\nup'; }, { at: ['coaching', 'cues', '1'] }],
    ['a note setup of 39 characters', (e) => { e.note.setup = 'x'.repeat(39); }, { at: ['note', 'setup'] }],
    ['an @ in a note cue', (e) => { e.note.cues[0] = 'Lower @ chest'; }, { at: ['note', 'cues', '0'] }],
    ['a caution noteText of 37 characters', (e) => { e.cautions[0].noteText = 'y'.repeat(37); }, { at: ['cautions', '0', 'noteText'] }],
    ['an empty requires clause', (e) => { e.equipment.requires = [['barbell'], []]; }, { at: ['equipment', 'requires', '1'] }],
    ['no swap', (e) => { e.swaps = []; }, { at: ['swaps'] }],
    ['a swap without a reason', (e) => { e.swaps[0].reasons = []; }, { at: ['swaps', '0', 'reasons'] }],
    ['a tier without a source', (e) => { e.tiers.strength.sources = []; }, { at: ['tiers', 'strength', 'sources'] }],
    ['a source id that is not a registry id', (e) => { e.tiers.strength.sources = ['PMID-123']; }, { at: ['tiers', 'strength', 'sources', '0'] }],
    ['a rep range of three numbers', (e) => { e.coaching.defaults.strength.repRange = [3, 5, 8]; }, { at: ['coaching', 'defaults', 'strength', 'repRange'] }],
    ['RIR 5', (e) => { e.coaching.defaults.hypertrophy.rir = [1, 5]; }, { at: ['coaching', 'defaults', 'hypertrophy', 'rir', '1'] }],
    ['rest above 300 s', (e) => { e.coaching.defaults.strength.restSec = 330; }, { at: ['coaching', 'defaults', 'strength', 'restSec'] }],
    ['bodyweightFraction 0.04, below the 0.05 floor (DESIGN.md 6a, 8.1 change 120)', (e) => { e.bodyweightFraction = 0.04; }, { at: ['bodyweightFraction'] }],
    ['bodyweightFraction 1.01', (e) => { e.bodyweightFraction = 1.01; }, { at: ['bodyweightFraction'] }],
    ['hardSets "no" (a boolean, DESIGN.md 6a, 8.1 change 126)', (e) => { e.hardSets = 'no'; }, { at: ['hardSets'] }],
    ['a smallest step of 0 kg', (e) => { e.smallestStep.kg = 0; }, { at: ['smallestStep', 'kg'] }],
    ['repsCap 31', (e) => { e.repsCap = 31; }, { at: ['repsCap'] }],
    ['an unknown adjustment', (e) => { e.adjustments = ['tempo']; }, { at: ['adjustments', '0'] }],
    ['an attribution to someone outside the four experts', (e) => {
      e.tiers.strength.attributions = [{ expert: 'Mike Israetel', claim: 'SRC-example-2026#3' }];
    }, { at: ['tiers', 'strength', 'attributions', '0', 'expert'] }],
    ['a dissent without sources', (e) => { e.tiers.strength.dissent = { text: 'Some disagree.', sources: [] }; }, { at: ['tiers', 'strength', 'dissent'] }],
  ];
  for (const [name, change, expectation] of variants) {
    test(`rejects ${name}`, () => {
      const entry = example6a();
      change(entry);
      expectInvalid(schema, entry, expectation);
    });
  }
});

describe('validateJson on the other schemas and their files', () => {
  test('data/exercises/manifest.json is valid against manifest.schema.json', () => {
    const schema = readJsonFile(path.join(SCHEMAS_DIR, 'manifest.schema.json'));
    expectValid(schema, readJsonFile(path.join(REPO, 'data', 'exercises', 'manifest.json')));
  });

  test('manifest.schema.json rejects a malformed hash, version, slice list or released id', () => {
    const schema = readJsonFile(path.join(SCHEMAS_DIR, 'manifest.schema.json'));
    const good = {
      schemaVersion: 1, databaseVersion: '1.0.0', contentHash: `sha256:${'a'.repeat(64)}`, taxonomyVersion: '1.1.0',
      registryVersion: '1.0.0', slices: ['knee', 'hip'], releases: [{ databaseVersion: '1.0.0', contentHash: `sha256:${'a'.repeat(64)}` }],
      releasedIds: ['squat_barbell'],
    };
    expectValid(schema, good);
    expectInvalid(schema, { ...good, contentHash: `sha256:${'A'.repeat(64)}` }, { at: ['contentHash'] });
    expectInvalid(schema, { ...good, databaseVersion: '1.0' }, { at: ['databaseVersion'] });
    expectInvalid(schema, { ...good, databaseVersion: '01.0.0' }, { at: ['databaseVersion'] });
    expectInvalid(schema, { ...good, slices: ['knee', 'knee'] }, { at: ['slices'] });
    expectInvalid(schema, { ...good, slices: ['Knee'] }, { at: ['slices', '0'] });
    expectInvalid(schema, { ...good, releases: [] }, { at: ['releases'] });
    expectInvalid(schema, { ...good, releasedIds: ['Squat'] }, { at: ['releasedIds', '0'] });
    expectInvalid(schema, { ...good, schemaVersion: 2 }, { at: ['schemaVersion'] });
  });

  test('data/taxonomy.json is valid against taxonomy.schema.json', () => {
    const schema = readJsonFile(path.join(SCHEMAS_DIR, 'taxonomy.schema.json'));
    expectValid(schema, readJsonFile(path.join(REPO, 'data', 'taxonomy.json')));
  });

  test('the 6b defaults fixture is valid against rules.schema.json ($ref with sibling properties)', () => {
    const schema = readJsonFile(path.join(SCHEMAS_DIR, 'rules.schema.json'));
    const raw = readJsonFile(path.join(REPO, 'test', 'fixtures', 'engine', 'rules-defaults.json'));
    expectValid(schema, raw);
    const missingLevel = structuredClone(raw);
    delete missingLevel.parameters['volume.bands'].value.advanced;
    expectInvalid(schema, missingLevel, { at: ['parameters', 'volume', 'bands', 'value'], names: ['advanced'] });
    const unknownKey = structuredClone(raw);
    unknownKey.parameters['volume.unknown'] = structuredClone(raw.parameters['volume.bands']);
    expectInvalid(schema, unknownKey, { names: ['volume.unknown'] });
    const extraField = structuredClone(raw);
    extraField.parameters['volume.bands'].note = 'not a record field';
    expectInvalid(schema, extraField, { at: ['parameters', 'volume', 'bands'], names: ['note'] });
  });
});
