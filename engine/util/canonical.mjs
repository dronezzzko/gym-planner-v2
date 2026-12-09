import { createHash } from 'node:crypto';
import { fail } from './errors.mjs';

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const NON_ASCII = /[^\x00-\x7f]/g;

/**
 * Canonical JSON: object keys sorted by UTF-16 code units at every depth, no whitespace, `undefined` (and functions
 * and symbols) dropped from objects and written `null` in arrays, `-0` written `0`, `toJSON` honoured, so a value
 * and its JSON round trip give the same text. A top-level `undefined` is written `null`.
 * @param {any} value
 * @returns {string}
 * @throws {import('./errors.mjs').EngineError} NON_FINITE_NUMBER on NaN or ±Infinity (details.path names it)
 * @throws {TypeError} on BigInt, Map, Set or a circular structure
 */
export function canonicalJson(value) {
  return encode(value, '', '$', []) ?? 'null';
}

/**
 * @param {string} text
 * @returns {string} lowercase hex SHA-256 of the text's UTF-8 bytes
 */
export function sha256Hex(text) {
  if (typeof text !== 'string') throw new TypeError('sha256Hex expects a string');
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/**
 * @param {any} value
 * @returns {string} `"sha256:" + sha256Hex(canonicalJson(value))`
 */
export function contentHash(value) {
  return `sha256:${sha256Hex(canonicalJson(value))}`;
}

/**
 * JSON for stdout: key order kept, every non-ASCII UTF-16 code unit written as a `\u` escape of four lowercase hex
 * digits (U+00E9 becomes `\u00e9`).
 * @param {any} value
 * @returns {string}
 */
export function asciiJson(value) {
  const text = JSON.stringify(value) ?? 'null';
  return text.replace(NON_ASCII, (unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

function encode(input, key, at, ancestors) {
  let value = input;
  if (value !== null && typeof value === 'object' && typeof value.toJSON === 'function') value = value.toJSON(key);
  if (value instanceof Number || value instanceof String || value instanceof Boolean) value = value.valueOf();
  switch (typeof value) {
    case 'string':
      return JSON.stringify(value);
    case 'number':
      if (!Number.isFinite(value)) {
        fail('NON_FINITE_NUMBER', `A number at ${at} is not finite (${value}); nothing was saved or sent.`, { path: at });
      }
      return JSON.stringify(value);
    case 'boolean':
      return value ? 'true' : 'false';
    case 'bigint':
      throw new TypeError(`canonicalJson: the BigInt at ${at} has no JSON form`);
    case 'object':
      return value === null ? 'null' : encodeContainer(value, at, ancestors);
    default:
      return undefined;
  }
}

function encodeContainer(value, at, ancestors) {
  if (value instanceof Map || value instanceof Set) {
    throw new TypeError(`canonicalJson: the ${value.constructor.name} at ${at} has no JSON form`);
  }
  if (ancestors.includes(value)) throw new TypeError(`canonicalJson: circular structure at ${at}`);
  ancestors.push(value);
  let text;
  if (Array.isArray(value)) {
    const items = [];
    for (let i = 0; i < value.length; i += 1) items.push(encode(value[i], String(i), `${at}[${i}]`, ancestors) ?? 'null');
    text = `[${items.join(',')}]`;
  } else {
    const members = [];
    for (const name of Object.keys(value).sort()) {
      const encoded = encode(value[name], name, memberPath(at, name), ancestors);
      if (encoded !== undefined) members.push(`${JSON.stringify(name)}:${encoded}`);
    }
    text = `{${members.join(',')}}`;
  }
  ancestors.pop();
  return text;
}

function memberPath(at, name) {
  return IDENTIFIER.test(name) ? `${at}.${name}` : `${at}[${JSON.stringify(name)}]`;
}
