const SUPPORTED_KEYWORDS = new Set([
  '$schema',
  '$id',
  '$defs',
  '$ref',
  'title',
  'description',
  'type',
  'enum',
  'const',
  'properties',
  'required',
  'additionalProperties',
  'patternProperties',
  'propertyNames',
  'items',
  'minItems',
  'maxItems',
  'uniqueItems',
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'minLength',
  'maxLength',
  'pattern',
  'format',
  'oneOf',
  'anyOf',
  'allOf',
  'if',
  'then',
  'else',
  'default',
  'examples',
]);
const TYPE_NAMES = {
  string: 'a string',
  number: 'a number',
  integer: 'an integer',
  boolean: 'true or false',
  null: 'null',
  object: 'an object',
  array: 'an array',
};
const LOCAL_DEFS_PREFIX = '#/$defs/';
const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:([Zz])|([+-])(\d{2}):(\d{2}))$/;
const MINUTES_PER_DAY = 1440;
const LAST_MINUTE_OF_DAY = MINUTES_PER_DAY - 1;
const MAX_LISTED_VALUES = 12;
const MAX_HINT_ERRORS = 3;

const compiledPatterns = new Map();

/**
 * Validates a value against a JSON Schema draft 2020-12 schema restricted to the keyword subset of DESIGN.md
 * section 6 ("Schema subset"). Every failure is reported, each with the path of the failing value: `$` (or
 * `opts.rootPath`) followed by `.name`, `["name"]` or `[index]` steps.
 * @param {object | boolean} schema
 * @param {any} value
 * @param {{rootPath?: string}} [opts]
 * @returns {{path: string, message: string}[]} empty when the value is valid
 * @throws {TypeError} when the schema uses a keyword, `format`, `type` or `$ref` outside the subset, or an invalid
 *   regular expression: the schema is broken, not the value
 */
export function validateJson(schema, value, opts = {}) {
  const rootPath = typeof opts?.rootPath === 'string' && opts.rootPath !== '' ? opts.rootPath : '$';
  const ctx = { root: schema, activeRefs: new Set() };
  const errors = [];
  check(schema, value, rootPath, ctx, errors);
  return errors;
}

function check(schema, value, at, ctx, out) {
  if (schema === true) return;
  if (schema === false) {
    out.push(problem(at, 'is not allowed here'));
    return;
  }
  if (!isObject(schema)) throw new TypeError(`validateJson: a schema must be an object or a boolean (value at ${at})`);
  for (const keyword of Object.keys(schema)) {
    if (!SUPPORTED_KEYWORDS.has(keyword)) {
      throw new TypeError(`validateJson: the schema keyword "${keyword}" is outside the supported subset (value at ${at})`);
    }
  }
  if (schema.$ref !== undefined) checkRef(schema.$ref, value, at, ctx, out);
  if (schema.type !== undefined) checkType(schema.type, value, at, out);
  if (schema.enum !== undefined) checkEnum(schema.enum, value, at, out);
  if (Object.hasOwn(schema, 'const') && !jsonEqual(schema.const, value)) {
    out.push(problem(at, `must be ${shortJson(schema.const)}`));
  }
  if (isObject(value)) checkObject(schema, value, at, ctx, out);
  else if (Array.isArray(value)) checkArray(schema, value, at, ctx, out);
  else if (typeof value === 'string') checkString(schema, value, at, out);
  else if (typeof value === 'number') checkNumber(schema, value, at, out);
  checkCombinators(schema, value, at, ctx, out);
}

function checkRef(ref, value, at, ctx, out) {
  if (typeof ref !== 'string' || !ref.startsWith(LOCAL_DEFS_PREFIX)) {
    throw new TypeError(`validateJson: only local "#/$defs/..." references are supported, not ${JSON.stringify(ref)}`);
  }
  const key = `${ref}\u0000${at}`;
  if (ctx.activeRefs.has(key)) throw new TypeError(`validateJson: the reference ${ref} loops without reaching a value`);
  ctx.activeRefs.add(key);
  try {
    check(resolvePointer(ctx.root, ref), value, at, ctx, out);
  } finally {
    ctx.activeRefs.delete(key);
  }
}

function resolvePointer(root, ref) {
  let target = root;
  for (const raw of ref.slice(2).split('/')) {
    const token = decodeURIComponent(raw).replace(/~1/g, '/').replace(/~0/g, '~');
    if (target === null || typeof target !== 'object' || !Object.hasOwn(target, token)) {
      throw new TypeError(`validateJson: the reference ${ref} does not resolve`);
    }
    target = target[token];
  }
  if (target !== true && target !== false && !isObject(target)) {
    throw new TypeError(`validateJson: the reference ${ref} does not point at a schema`);
  }
  return target;
}

function checkType(type, value, at, out) {
  const types = Array.isArray(type) ? type : [type];
  for (const name of types) {
    if (!Object.hasOwn(TYPE_NAMES, name)) throw new TypeError(`validateJson: unknown type ${JSON.stringify(name)}`);
  }
  if (!types.some((name) => hasType(value, name))) {
    out.push(problem(at, `must be ${types.map((name) => TYPE_NAMES[name]).join(' or ')}, not ${describe(value)}`));
  }
}

function hasType(value, name) {
  switch (name) {
    case 'string':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'integer':
      return Number.isInteger(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'null':
      return value === null;
    case 'object':
      return isObject(value);
    default:
      return Array.isArray(value);
  }
}

function checkEnum(list, value, at, out) {
  if (!Array.isArray(list)) throw new TypeError('validateJson: "enum" must be an array');
  if (list.some((allowed) => jsonEqual(allowed, value))) return;
  const shown = list.slice(0, MAX_LISTED_VALUES).map(shortJson).join(', ');
  const more = list.length > MAX_LISTED_VALUES ? `, and ${list.length - MAX_LISTED_VALUES} more` : '';
  out.push(problem(at, `must be one of ${shown}${more}, not ${shortJson(value)}`));
}

function checkObject(schema, value, at, ctx, out) {
  const keys = presentKeys(value);
  if (schema.required !== undefined) {
    for (const name of schema.required) {
      if (!keys.includes(name)) out.push(problem(at, `is missing the required property "${name}"`));
    }
  }
  const declared = isObject(schema.properties) ? schema.properties : {};
  const patternEntries = isObject(schema.patternProperties)
    ? Object.entries(schema.patternProperties).map(([source, sub]) => [compile(source), sub])
    : [];
  for (const name of keys) {
    const childAt = memberPath(at, name);
    let matched = false;
    if (Object.hasOwn(declared, name)) {
      matched = true;
      check(declared[name], value[name], childAt, ctx, out);
    }
    for (const [regex, sub] of patternEntries) {
      if (regex.test(name)) {
        matched = true;
        check(sub, value[name], childAt, ctx, out);
      }
    }
    if (!matched && schema.additionalProperties !== undefined) {
      if (schema.additionalProperties === false) out.push(problem(childAt, `"${name}" is not an allowed property`));
      else check(schema.additionalProperties, value[name], childAt, ctx, out);
    }
    if (schema.propertyNames !== undefined) {
      const nameErrors = [];
      check(schema.propertyNames, name, at, ctx, nameErrors);
      for (const error of nameErrors) out.push(problem(at, `has the property name "${name}", which ${error.message}`));
    }
  }
}

function checkArray(schema, value, at, ctx, out) {
  if (schema.minItems !== undefined && value.length < schema.minItems) {
    out.push(problem(at, `must have at least ${schema.minItems} ${plural(schema.minItems, 'item')}, not ${value.length}`));
  }
  if (schema.maxItems !== undefined && value.length > schema.maxItems) {
    out.push(problem(at, `must have at most ${schema.maxItems} ${plural(schema.maxItems, 'item')}, not ${value.length}`));
  }
  if (schema.uniqueItems === true) {
    for (let j = 1; j < value.length; j += 1) {
      const i = value.findIndex((item, index) => index < j && jsonEqual(item, value[j]));
      if (i >= 0) out.push(problem(itemPath(at, j), `repeats item ${i}; the items must be unique`));
    }
  }
  if (schema.items !== undefined) {
    if (Array.isArray(schema.items)) throw new TypeError('validateJson: "items" must be a schema, not an array');
    value.forEach((item, index) => check(schema.items, item, itemPath(at, index), ctx, out));
  }
}

function checkString(schema, value, at, out) {
  const needsLength = schema.minLength !== undefined || schema.maxLength !== undefined;
  const length = needsLength ? codePointLength(value) : 0;
  if (schema.minLength !== undefined && length < schema.minLength) {
    out.push(problem(at, `must be at least ${schema.minLength} ${plural(schema.minLength, 'character')} long, not ${length}`));
  }
  if (schema.maxLength !== undefined && length > schema.maxLength) {
    out.push(problem(at, `must be at most ${schema.maxLength} ${plural(schema.maxLength, 'character')} long, not ${length}`));
  }
  if (schema.pattern !== undefined && !compile(schema.pattern).test(value)) {
    out.push(problem(at, `must match the pattern ${schema.pattern}`));
  }
  if (schema.format !== undefined) checkFormat(schema.format, value, at, out);
}

function checkFormat(format, value, at, out) {
  if (format === 'date') {
    if (!isDate(value)) out.push(problem(at, `must be a calendar date written YYYY-MM-DD, not ${shortJson(value)}`));
    return;
  }
  if (format === 'date-time') {
    if (!isDateTime(value)) {
      out.push(problem(at, `must be a date-time with a time zone such as 2026-11-21T10:15:30Z, not ${shortJson(value)}`));
    }
    return;
  }
  throw new TypeError(`validateJson: the format ${JSON.stringify(format)} is outside the supported subset`);
}

function checkNumber(schema, value, at, out) {
  if (schema.minimum !== undefined && value < schema.minimum) out.push(problem(at, `must be at least ${schema.minimum}, not ${value}`));
  if (schema.maximum !== undefined && value > schema.maximum) out.push(problem(at, `must be at most ${schema.maximum}, not ${value}`));
  if (schema.exclusiveMinimum !== undefined && !(value > schema.exclusiveMinimum)) {
    out.push(problem(at, `must be greater than ${schema.exclusiveMinimum}, not ${value}`));
  }
}

function checkCombinators(schema, value, at, ctx, out) {
  if (schema.allOf !== undefined) {
    for (const sub of schemaList(schema.allOf, 'allOf')) check(sub, value, at, ctx, out);
  }
  if (schema.anyOf !== undefined) {
    const results = schemaList(schema.anyOf, 'anyOf').map((sub) => attempt(sub, value, at, ctx));
    if (!results.some((errors) => errors.length === 0)) {
      out.push(problem(at, `must match at least one of ${results.length} allowed forms${closestHint(results)}`));
    }
  }
  if (schema.oneOf !== undefined) {
    const results = schemaList(schema.oneOf, 'oneOf').map((sub) => attempt(sub, value, at, ctx));
    const matches = results.filter((errors) => errors.length === 0).length;
    if (matches === 0) {
      out.push(problem(at, `must match exactly one of ${results.length} allowed forms but matches none${closestHint(results)}`));
    } else if (matches > 1) {
      out.push(problem(at, `must match exactly one of ${results.length} allowed forms but matches ${matches}`));
    }
  }
  if (schema.if !== undefined) {
    const holds = attempt(schema.if, value, at, ctx).length === 0;
    const branch = holds ? schema.then : schema.else;
    if (branch !== undefined) check(branch, value, at, ctx, out);
  }
}

function schemaList(list, keyword) {
  if (!Array.isArray(list) || list.length === 0) throw new TypeError(`validateJson: "${keyword}" must be a non-empty array`);
  return list;
}

function attempt(schema, value, at, ctx) {
  const errors = [];
  check(schema, value, at, ctx, errors);
  return errors;
}

function closestHint(results) {
  const fewest = Math.min(...results.map((errors) => errors.length));
  const closest = results.find((errors) => errors.length === fewest);
  if (closest === undefined || closest.length === 0) return '';
  const shown = closest.slice(0, MAX_HINT_ERRORS).map((error) => `${error.path} ${error.message}`).join('; ');
  const more = closest.length > MAX_HINT_ERRORS ? `; and ${closest.length - MAX_HINT_ERRORS} more` : '';
  return ` (closest form: ${shown}${more})`;
}

function compile(source) {
  if (typeof source !== 'string') throw new TypeError('validateJson: a pattern must be a string');
  let regex = compiledPatterns.get(source);
  if (regex === undefined) {
    try {
      regex = new RegExp(source, 'u');
    } catch (error) {
      throw new TypeError(`validateJson: the pattern ${JSON.stringify(source)} is not a valid regular expression (${error.message})`);
    }
    compiledPatterns.set(source, regex);
  }
  return regex;
}

function isDate(text) {
  const match = DATE.exec(text);
  return match !== null && validCalendarDay(Number(match[1]), Number(match[2]), Number(match[3]));
}

function isDateTime(text) {
  const match = DATE_TIME.exec(text);
  if (match === null) return false;
  const [, year, month, dayOfMonth, hour, minute, second, zulu, sign, offsetHour, offsetMinute] = match;
  if (!validCalendarDay(Number(year), Number(month), Number(dayOfMonth))) return false;
  if (Number(hour) > 23 || Number(minute) > 59 || Number(second) > 60) return false;
  if (zulu === undefined && (Number(offsetHour) > 23 || Number(offsetMinute) > 59)) return false;
  if (Number(second) < 60) return true;
  const offset = zulu === undefined ? (sign === '-' ? -1 : 1) * (Number(offsetHour) * 60 + Number(offsetMinute)) : 0;
  const utcMinute = (((Number(hour) * 60 + Number(minute) - offset) % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  return utcMinute === LAST_MINUTE_OF_DAY;
}

function validCalendarDay(year, month, dayOfMonth) {
  if (month < 1 || month > 12 || dayOfMonth < 1) return false;
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  return dayOfMonth <= days;
}

function jsonEqual(a, b) {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, i) => jsonEqual(item, b[i]));
  }
  const keysA = presentKeys(a);
  const keysB = presentKeys(b);
  return keysA.length === keysB.length && keysA.every((key) => Object.hasOwn(b, key) && jsonEqual(a[key], b[key]));
}

function presentKeys(object) {
  return Object.keys(object).filter((key) => object[key] !== undefined);
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function codePointLength(text) {
  let length = 0;
  for (const _ of text) length += 1;
  return length;
}

function memberPath(at, name) {
  return IDENTIFIER.test(name) ? `${at}.${name}` : `${at}[${JSON.stringify(name)}]`;
}

function itemPath(at, index) {
  return `${at}[${index}]`;
}

function problem(path, message) {
  return { path, message };
}

function describe(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'an array';
  if (Number.isInteger(value)) return 'an integer';
  if (typeof value === 'number') return Number.isFinite(value) ? 'a number' : String(value);
  if (typeof value === 'object') return 'an object';
  if (typeof value === 'string') return 'a string';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  return typeof value;
}

function shortJson(value) {
  const text = JSON.stringify(value);
  if (text === undefined) return describe(value);
  return text.length > 60 ? `${text.slice(0, 57)}...` : text;
}

function plural(count, word) {
  return count === 1 ? word : `${word}s`;
}
