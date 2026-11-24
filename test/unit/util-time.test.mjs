import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as time from '../../engine/util/time.mjs';

const { day, isoDay, parseInstant } = time;

const DAY_MS = 86_400_000;
const ZONES = ['Pacific/Kiritimati', 'Pacific/Pago_Pago', 'America/St_Johns', 'Asia/Kolkata', 'UTC'];
const FIRST_DAY = -719_528;
const LAST_DAY = 2_932_896;

const NOT_ISO_TEXT = [
  '',
  'not a date',
  '2026/11/21',
  'Nov 21 2026',
  '21.11.2026',
  '2026-1-21',
  '2026-11-1',
  ' 2026-11-21',
  '2026-11-21 ',
  '2026-11-21\n',
  '2026-11-21T',
  '2026-11-21T1:00:00Z',
  '2026-11-21TT10:00:00Z',
  '2026-11-21T10:00:00ZZ',
  '2026-11-21T10:00:00 Z',
  '2026-11-21T10:00:00+01:00Z',
  '2026-11-21T10:00:00.Z',
];

const FIELDS_OUT_OF_RANGE = [
  '2026-13-01',
  '2026-00-10',
  '2026-11-00',
  '2026-11-32',
  '2026-11-21T25:00:00Z',
  '2026-11-21T23:60:00Z',
  '2026-11-21T23:59:60Z',
  '2026-11-21T10:00:00+24:00',
  '2026-11-21T10:00:00-24:00',
  '2026-11-21T10:00:00+01:60',
];

const DAYS_THE_MONTH_LACKS = [
  '2026-02-29',
  '2026-02-30',
  '2026-04-31',
  '2026-06-31',
  '2026-09-31',
  '2026-11-31',
  '1900-02-29',
  '2100-02-29',
  '2026-02-29T12:00:00Z',
  '2026-11-31T10:00:00+01:00',
];

const NOT_STRINGS = [undefined, null, true, 0, 20778, 1_795_460_530_000, {}];

function show(value) {
  return typeof value === 'string' ? JSON.stringify(value) : String(value);
}

function utcMs(year, month, dayOfMonth, hour = 0, minute = 0, second = 0, ms = 0) {
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, dayOfMonth);
  date.setUTCHours(hour, minute, second, ms);
  return date.getTime();
}

function inEachTimeZone(fn) {
  const saved = process.env.TZ;
  try {
    for (const zone of ZONES) {
      process.env.TZ = zone;
      fn(zone);
    }
  } finally {
    if (saved === undefined) delete process.env.TZ;
    else process.env.TZ = saved;
  }
}

describe('day', () => {
  test('counts UTC calendar days from 1970-01-01', () => {
    assert.equal(day('1970-01-01'), 0);
    assert.equal(day('1970-01-02'), 1);
    assert.equal(day('2000-01-01'), 10957);
    assert.equal(day('2026-01-01'), 20454);
  });

  test('reads a bare date as midnight UTC', () => {
    assert.equal(day('2026-11-21'), 20778);
    assert.equal(day('2026-11-23'), 20780);
    assert.equal(day('2024-02-29'), 19782);
    assert.equal(day('2024-03-01'), 19783);
    assert.equal(day('2026-12-31'), 20818);
    assert.equal(day('2027-01-01'), 20819);
  });

  test('floors a timestamp to its UTC day', () => {
    assert.equal(day('2026-11-21T00:00:00.000Z'), 20778);
    assert.equal(day('2026-11-21T12:34:56Z'), 20778);
    assert.equal(day('2026-11-21T23:59:59.999Z'), 20778);
    assert.equal(day('2026-11-22T00:00:00.000Z'), 20779);
  });

  test('takes the UTC day of a timestamp with an offset, not the local date written in it', () => {
    assert.equal(day('2026-11-21T23:30:00-01:00'), 20779);
    assert.equal(day('2026-11-22T00:30:00+01:00'), 20778);
    assert.equal(day('2026-11-23T18:00:00+00:00'), 20780);
    assert.equal(day('2026-11-23T19:02:10.000Z'), 20780);
  });

  test('floors, not truncates, before 1970', () => {
    assert.equal(day('1969-12-31'), -1);
    assert.equal(day('1969-12-31T23:59:59.999Z'), -1);
    assert.equal(day('1900-02-28'), -25509);
    assert.equal(day('1900-03-01'), -25508);
  });

  test('returns integers', () => {
    for (const iso of ['2026-11-21', '2026-11-21T07:15:00+05:30', '1969-07-20T20:17:40Z']) {
      assert.ok(Number.isInteger(day(iso)), `${iso} gave ${day(iso)}`);
    }
  });

  test('does not depend on the local time zone', () => {
    inEachTimeZone((zone) => {
      assert.equal(day('2026-11-21'), 20778, zone);
      assert.equal(day('2026-11-21T23:30:00-01:00'), 20779, zone);
      assert.equal(day('2026-11-23T18:00:00+00:00'), 20780, zone);
    });
  });

  test('reads a date-time without an offset the same way in every time zone', () => {
    const days = [];
    const instants = [];
    inEachTimeZone(() => {
      days.push(String(day('2026-11-21T23:30:00')));
      instants.push(String(parseInstant('2026-11-21T23:30:00')));
    });
    assert.equal(new Set(days).size, 1, `day varies with the time zone: ${days.join(', ')}`);
    assert.equal(new Set(instants).size, 1, `parseInstant varies with the time zone: ${instants.join(', ')}`);
  });
});

describe('isoDay', () => {
  test('formats a day number as YYYY-MM-DD', () => {
    assert.equal(isoDay(0), '1970-01-01');
    assert.equal(isoDay(1), '1970-01-02');
    assert.equal(isoDay(10957), '2000-01-01');
    assert.equal(isoDay(20778), '2026-11-21');
    assert.equal(isoDay(20818), '2026-12-31');
    assert.equal(isoDay(20819), '2027-01-01');
  });

  test('handles leap days and the non-leap year 1900', () => {
    assert.equal(isoDay(19782), '2024-02-29');
    assert.equal(isoDay(19783), '2024-03-01');
    assert.equal(isoDay(-25509), '1900-02-28');
    assert.equal(isoDay(-25508), '1900-03-01');
  });

  test('formats days before 1970', () => {
    assert.equal(isoDay(-1), '1969-12-31');
    assert.equal(isoDay(-365), '1969-01-01');
  });

  test('is the inverse of day over 1967 to 2038', () => {
    assert.equal(isoDay(-1096), '1967-01-01');
    assert.equal(isoDay(25000), '2038-06-13');
    for (let n = -1096; n <= 25000; n += 1) {
      const text = isoDay(n);
      assert.match(text, /^\d{4}-\d{2}-\d{2}$/);
      if (day(text) !== n) assert.fail(`day(isoDay(${n})) = day("${text}") = ${day(text)}`);
    }
  });

  test('does not depend on the local time zone', () => {
    inEachTimeZone((zone) => {
      assert.equal(isoDay(20778), '2026-11-21', zone);
      assert.equal(isoDay(-1), '1969-12-31', zone);
    });
  });
});

describe('parseInstant', () => {
  const INSTANT = 1_795_460_530_000;

  test('parses the millisecond Z form Hevy uses for created_at and updated_at', () => {
    assert.equal(parseInstant('2026-11-23T19:02:10.000Z'), INSTANT);
    assert.equal(parseInstant('2026-11-23T19:02:10Z'), INSTANT);
  });

  test('parses the offset form Hevy uses for start_time to the same instant', () => {
    assert.equal(parseInstant('2026-11-23T19:02:10+00:00'), INSTANT);
    assert.equal(parseInstant('2026-11-23T20:02:10+01:00'), INSTANT);
    assert.equal(parseInstant('2026-11-23T14:02:10-05:00'), INSTANT);
    assert.equal(parseInstant('2026-11-23T15:32:10-03:30'), INSTANT);
  });

  test('keeps milliseconds', () => {
    assert.equal(parseInstant('2026-11-23T19:02:10.123Z'), INSTANT + 123);
    assert.equal(parseInstant('2026-11-23T19:02:10.123+00:00'), INSTANT + 123);
  });

  test('orders by instant where the text order disagrees', () => {
    const later = '2026-11-23T18:00:00.000Z';
    const earlier = '2026-11-23T19:00:00+02:00';
    assert.ok(earlier > later, 'the fixture must sort the wrong way as text');
    assert.equal(parseInstant(earlier), 1_795_453_200_000);
    assert.equal(parseInstant(later), 1_795_456_800_000);
    assert.equal(parseInstant(later) - parseInstant(earlier), 3_600_000);
  });

  test('returns integer milliseconds since the epoch', () => {
    assert.equal(parseInstant('1970-01-01T00:00:00Z'), 0);
    assert.equal(parseInstant('1970-01-01T00:00:00.000+00:00'), 0);
    assert.equal(parseInstant('1970-01-02T00:00:00.000Z'), DAY_MS);
    assert.ok(Number.isInteger(parseInstant('2026-11-23T19:02:10.000Z')));
  });

  test('agrees with day on the UTC day of an instant', () => {
    for (const iso of ['2026-11-23T19:02:10.000Z', '2026-11-21T23:30:00-01:00', '2026-11-22T00:30:00+01:00', '1969-12-31T23:59:59.999Z']) {
      assert.equal(Math.floor(parseInstant(iso) / DAY_MS), day(iso), iso);
    }
  });

  test('does not depend on the local time zone', () => {
    inEachTimeZone((zone) => {
      assert.equal(parseInstant('2026-11-23T19:02:10.000Z'), INSTANT, zone);
      assert.equal(parseInstant('2026-11-23T14:02:10-05:00'), INSTANT, zone);
    });
  });

  test('[SYN E4] w-101: started at 18:00 (offset form), saved 1 h 2 min 10 s later, routine changed 300 ms after the save', () => {
    const start = parseInstant('2026-11-23T18:00:00+00:00');
    const createdAt = parseInstant('2026-11-23T19:02:10.000Z');
    const routineUpdatedAt = parseInstant('2026-11-23T19:02:10.300Z');
    assert.equal(start, 1_795_456_800_000);
    assert.equal(createdAt, 1_795_460_530_000);
    assert.equal(routineUpdatedAt, 1_795_460_530_300);
    assert.equal(createdAt - start, 3_730_000);
    assert.equal(routineUpdatedAt - createdAt, 300);
  });

  test('[SYN E8] stale base: w-104 started before the routine write and was saved 400 ms before the routine changed', () => {
    const workoutStart = parseInstant('2026-11-28T17:40:00+00:00');
    const baseWrittenAt = parseInstant('2026-11-28T18:00:05.000Z');
    const workoutSavedAt = parseInstant('2026-11-28T18:45:30.000Z');
    const currentUpdatedAt = parseInstant('2026-11-28T18:45:30.400Z');
    assert.equal(workoutStart, 1_795_887_600_000);
    assert.equal(baseWrittenAt, 1_795_888_805_000);
    assert.equal(workoutSavedAt, 1_795_891_530_000);
    assert.equal(currentUpdatedAt, 1_795_891_530_400);
    assert.equal(baseWrittenAt - workoutStart, 1_205_000);
    assert.equal(currentUpdatedAt - workoutSavedAt, 400);
    assert.equal(day('2026-11-28T17:40:00+00:00'), 20785);
    assert.equal(day('2026-11-28T18:45:30.400Z'), 20785);
  });
});

describe('parseInstant and day: text that is not a valid ISO 8601 date or date-time', () => {
  const groups = [
    ['text in another format or with stray characters', NOT_ISO_TEXT],
    ['a month, day, hour, minute, second or offset out of range', FIELDS_OUT_OF_RANGE],
    ['a day the month does not have, instead of rolling it into the next month', DAYS_THE_MONTH_LACKS],
    ['a value that is not a string', NOT_STRINGS],
  ];
  for (const [what, inputs] of groups) {
    test(`gives NaN for ${what}`, () => {
      for (const input of inputs) {
        assert.ok(Number.isNaN(parseInstant(input)), `parseInstant(${show(input)}) = ${parseInstant(input)}`);
        assert.ok(Number.isNaN(day(input)), `day(${show(input)}) = ${day(input)}`);
      }
    });
  }

  test('still reads the real leap days', () => {
    assert.equal(day('2024-02-29'), 19782);
    assert.equal(day('2000-02-29'), 11016);
    assert.equal(parseInstant('2028-02-29T12:00:00Z'), Date.UTC(2028, 1, 29, 12, 0, 0));
  });
});

describe('parseInstant: the other ISO 8601 and RFC 3339 forms', () => {
  test('reads an offset written without a colon (+HHMM)', () => {
    assert.equal(parseInstant('2026-11-21T10:00:00+0100'), Date.UTC(2026, 10, 21, 9, 0, 0));
    assert.equal(parseInstant('2026-11-21T10:00:00-0530'), Date.UTC(2026, 10, 21, 15, 30, 0));
    assert.equal(parseInstant('2026-11-21T10:00:00+0000'), Date.UTC(2026, 10, 21, 10, 0, 0));
  });

  test('reads a lowercase t and z', () => {
    assert.equal(parseInstant('2026-11-21t10:00:00z'), Date.UTC(2026, 10, 21, 10, 0, 0));
    assert.equal(parseInstant('2026-11-21t10:00:00.250z'), Date.UTC(2026, 10, 21, 10, 0, 0, 250));
  });

  test('reads a space between the date and the time (RFC 3339 section 5.6)', () => {
    assert.equal(parseInstant('2026-11-21 10:00:00Z'), Date.UTC(2026, 10, 21, 10, 0, 0));
    assert.equal(parseInstant('2026-11-21 10:00:00+01:00'), Date.UTC(2026, 10, 21, 9, 0, 0));
  });

  test('truncates fractions beyond milliseconds, never rounding into the next second', () => {
    const base = Date.UTC(2026, 10, 21, 10, 0, 0);
    assert.equal(parseInstant('2026-11-21T10:00:00.5Z'), base + 500);
    assert.equal(parseInstant('2026-11-21T10:00:00.12Z'), base + 120);
    assert.equal(parseInstant('2026-11-21T10:00:00.123456Z'), base + 123);
    assert.equal(parseInstant('2026-11-21T10:00:00.1239Z'), base + 123);
    assert.equal(parseInstant('2026-11-21T10:00:00.9999Z'), base + 999);
    assert.equal(parseInstant('2026-11-21T10:00:00.999999999+00:00'), base + 999);
    assert.equal(day('2026-11-21T23:59:59.9999Z'), 20778);
  });

  test('reads the years 0000 to 0099 as written, not as 1900 to 1999', () => {
    assert.equal(parseInstant('0000-01-01'), utcMs(0, 1, 1));
    assert.equal(parseInstant('0001-01-01T00:00:00Z'), utcMs(1, 1, 1));
    assert.equal(parseInstant('0050-06-15T12:30:00+02:00'), utcMs(50, 6, 15, 10, 30));
    assert.equal(parseInstant('0099-12-31T23:59:59Z'), utcMs(99, 12, 31, 23, 59, 59));
    assert.equal(parseInstant('0099-12-31T23:59:59Z'), -59_011_459_201_000);
    assert.equal(day('0000-01-01'), FIRST_DAY);
    assert.equal(day('0000-02-29'), -719_469);
    assert.equal(day('0000-03-01'), -719_468);
    assert.equal(day('0099-12-31T23:59:59Z'), -683_004);
    assert.equal(day('0100-01-01'), -683_003);
  });

  test('reads the last day of 9999', () => {
    assert.equal(parseInstant('9999-12-31T23:59:59.999Z'), utcMs(9999, 12, 31, 23, 59, 59, 999));
    assert.equal(day('9999-12-31'), LAST_DAY);
    assert.equal(day('9999-12-31T23:59:59.999Z'), LAST_DAY);
  });
});

describe('isoDay: the days 0000-01-01 to 9999-12-31', () => {
  test('formats the first and the last day YYYY-MM-DD can write, and the years 0000 to 0099', () => {
    assert.equal(isoDay(FIRST_DAY), '0000-01-01');
    assert.equal(isoDay(-719_469), '0000-02-29');
    assert.equal(isoDay(-719_162), '0001-01-01');
    assert.equal(isoDay(-683_004), '0099-12-31');
    assert.equal(isoDay(-683_003), '0100-01-01');
    assert.equal(isoDay(LAST_DAY), '9999-12-31');
  });

  test('is the inverse of day at both ends of the range and across the years 0000 to 0100', () => {
    for (const [from, to] of [
      [FIRST_DAY, -683_003],
      [LAST_DAY - 800, LAST_DAY],
    ]) {
      for (let n = from; n <= to; n += 1) {
        const text = isoDay(n);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) assert.fail(`isoDay(${n}) = ${text}`);
        if (day(text) !== n) assert.fail(`day(isoDay(${n})) = day("${text}") = ${day(text)}`);
      }
    }
  });

  test('throws for a day number that is not finite or lies outside the years 0000 to 9999', () => {
    const outside = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, FIRST_DAY - 1, LAST_DAY + 1, -1e9, 1e9];
    for (const n of outside) {
      assert.throws(() => isoDay(n), Error, `isoDay(${n}) returned text instead of throwing`);
    }
  });
});

describe('time.mjs design rules (section 4 conventions)', () => {
  const PURE_MODULE_RULES = [
    [/\bDate\.now\b|\bDate\s*\(\s*\)|\bperformance\.now\b|\bprocess\.hrtime\b/, 'reads the clock'],
    [/\bMath\.random\b|\brandom(Bytes|UUID|Int)\b/, 'uses randomness'],
    [/\bprocess\.(env|cwd|chdir|argv|platform|exit|stdout|stderr)\b/, 'reads or changes the process environment'],
    [/\bconsole\.\w+/, 'prints'],
    [/\bfetch\s*\(/, 'uses the network'],
    [/['"](node:)?(fs|fs\/promises|child_process|http|https|net|dgram|tls|dns|os|worker_threads)['"]/, 'imports an I/O module'],
    [/['"]\.\/fsx\.mjs['"]/, 'imports the file module'],
  ];

  test('never reads the clock, randomness, the environment, files or the network, and never prints', () => {
    const text = fs.readFileSync(new URL('../../engine/util/time.mjs', import.meta.url), 'utf8');
    const code = text.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[\s;{}(),])\/\/.*$/gm, '$1');
    for (const [pattern, what] of PURE_MODULE_RULES) {
      assert.doesNotMatch(code, pattern, `time.mjs ${what}`);
    }
  });
});
