import { fail } from './errors.mjs';

const FLAG_TOKEN = /^--([a-z][a-z0-9-]*)$/;
const FLAG_NAME = /^[a-z][a-z0-9-]*$/;
const PLAIN_VALUE = /^[A-Za-z0-9._:/-]{1,128}$/;
const PATH_VALUE = /^[A-Za-z0-9._:/\\-]{1,128}$/;
const FLAG_TYPES = new Set(['boolean', 'string', 'path']);

/**
 * @typedef {'boolean' | 'string' | 'path'} FlagType
 *   `boolean`: bare `--name`; `string`: `--name value`; `path`: like `string`, also accepting `\`, normalised to `/`
 * @typedef {object} FlagDef
 * @property {FlagType} type
 * @property {boolean} [required]
 * @property {readonly string[]} [values] the only values allowed
 * @property {RegExp} [pattern] a further check on the value (after `\` is normalised for paths)
 * @typedef {Record<string, Record<string, FlagType | FlagDef>>} FlagSpec
 *   subcommand name -> flag name (without `--`) -> definition; `{}` for a subcommand without flags
 */

/**
 * Parses `<subcommand> [--flag value | --flag ...]`. The subcommand comes first; every later argument is a flag of
 * that subcommand or the value of the flag before it. Values match `^[A-Za-z0-9._:/-]{1,128}$` (path flags also
 * accept `\`) and never start with `-`. Messages never repeat what was typed, so a mistyped secret is not echoed.
 * @param {string[]} argv the arguments after the script path
 * @param {FlagSpec} spec
 * @returns {{sub: string, flags: Record<string, string | true>}}
 * @throws {import('./errors.mjs').EngineError} USAGE
 */
export function parseArgs(argv, spec) {
  if (!Array.isArray(argv)) throw new TypeError('parseArgs expects an array of arguments');
  if (spec === null || typeof spec !== 'object') throw new TypeError('parseArgs expects a flag spec');
  const subcommands = Object.keys(spec);
  const sub = argv[0];
  if (typeof sub !== 'string' || !Object.hasOwn(spec, sub)) {
    usage(
      `Start with a subcommand: node engine/cli.mjs <subcommand> [--flag value ...]. Subcommands: ${subcommands.join(', ')}.`,
      { subcommands },
    );
  }
  const defs = flagDefs(sub, spec[sub]);
  const allowed = [...defs.keys()].map((name) => `--${name}`);
  /** @type {Record<string, string | true>} */
  const flags = {};
  for (let index = 1; index < argv.length; index += 1) {
    const match = typeof argv[index] === 'string' ? FLAG_TOKEN.exec(argv[index]) : null;
    const name = match === null ? null : match[1];
    const def = name === null ? undefined : defs.get(name);
    if (def === undefined) {
      const known = allowed.length === 0 ? `${sub} takes no flags` : `the flags of ${sub} are ${allowed.join(', ')}`;
      usage(`Argument ${index + 1} is not a flag of ${sub}: ${known}.`, { subcommand: sub, position: index + 1, allowed });
    }
    if (Object.hasOwn(flags, name)) usage(`--${name} is given more than once.`, { subcommand: sub, flag: `--${name}` });
    if (def.type === 'boolean') {
      flags[name] = true;
      continue;
    }
    flags[name] = flagValue(sub, name, def, argv[index + 1]);
    index += 1;
  }
  for (const [name, def] of defs) {
    if (def.required === true && !Object.hasOwn(flags, name)) {
      usage(`${sub} needs --${name}.`, { subcommand: sub, flag: `--${name}` });
    }
  }
  return { sub, flags };
}

function usage(message, details) {
  fail('USAGE', message, details);
}

function flagDefs(sub, entry) {
  const defs = new Map();
  for (const [rawName, rawDef] of Object.entries(entry ?? {})) {
    const name = rawName.replace(/^--/, '');
    const def = typeof rawDef === 'string' ? { type: rawDef } : rawDef;
    if (!FLAG_NAME.test(name) || def === null || typeof def !== 'object' || !FLAG_TYPES.has(def.type)) {
      throw new TypeError(`parseArgs: the spec of ${sub} has an invalid flag ${rawName}`);
    }
    defs.set(name, def);
  }
  return defs;
}

function flagValue(sub, name, def, raw) {
  const details = { subcommand: sub, flag: `--${name}` };
  if (typeof raw !== 'string' || raw.startsWith('-')) usage(`--${name} needs a value.`, details);
  const isPath = def.type === 'path';
  if (!(isPath ? PATH_VALUE : PLAIN_VALUE).test(raw)) {
    const characters = isPath ? 'letters, digits and . _ : / \\ -' : 'letters, digits and . _ : / -';
    usage(`The value of --${name} may hold only ${characters}, 1 to 128 characters.`, details);
  }
  const value = isPath ? raw.replace(/\\/g, '/') : raw;
  if (def.values !== undefined && !def.values.includes(value)) {
    usage(`--${name} must be one of: ${def.values.join(', ')}.`, { ...details, values: [...def.values] });
  }
  if (def.pattern !== undefined && !def.pattern.test(value)) {
    usage(`The value of --${name} does not have the expected form.`, details);
  }
  return value;
}
