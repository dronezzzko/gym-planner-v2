const MS_PER_DAY = 86_400_000;
const MIN_YEAR = 0;
const MAX_YEAR = 9999;
const INSTANT =
  /^(\d{4})-(\d{2})-(\d{2})(?:[Tt ](\d{2}):(\d{2})(?::(\d{2})(?:[.,](\d+))?)?(?:([Zz])|([+-])(\d{2})(?::?(\d{2}))?)?)?$/;

/**
 * Milliseconds since the epoch. Accepts `YYYY-MM-DD` (midnight UTC) and ISO 8601 / RFC 3339 date-times with `Z` or
 * an offset (`+HH:MM`, `+HHMM`, `+HH`); a date-time without an offset is read as UTC, never as local time. Fractions
 * beyond milliseconds are truncated.
 * @param {string} iso
 * @returns {number} NaN when the text is not such a timestamp or names an impossible date or time
 */
export function parseInstant(iso) {
  if (typeof iso !== 'string') return NaN;
  const match = INSTANT.exec(iso);
  if (match === null) return NaN;
  const [, yearText, monthText, dayText, hourText, minuteText, secondText, fraction, , sign, offsetHourText, offsetMinuteText] =
    match;
  const year = Number(yearText);
  const month = Number(monthText);
  const dayOfMonth = Number(dayText);
  const hour = Number(hourText ?? 0);
  const minute = Number(minuteText ?? 0);
  const second = Number(secondText ?? 0);
  const offsetHour = Number(offsetHourText ?? 0);
  const offsetMinute = Number(offsetMinuteText ?? 0);
  if (month < 1 || month > 12 || dayOfMonth < 1 || dayOfMonth > daysInMonth(year, month)) return NaN;
  if (hour > 23 || minute > 59 || second > 59 || offsetHour > 23 || offsetMinute > 59) return NaN;
  const millis = fraction === undefined ? 0 : Number(fraction.slice(0, 3).padEnd(3, '0'));
  const offsetMinutes = sign === undefined ? 0 : (sign === '-' ? -1 : 1) * (offsetHour * 60 + offsetMinute);
  const minutesOfDay = hour * 60 + minute - offsetMinutes;
  return daysFromCivil(year, month, dayOfMonth) * MS_PER_DAY + (minutesOfDay * 60 + second) * 1000 + millis;
}

/**
 * The UTC calendar day number [STR 2.0]: `floor(parseInstant(iso) / 86 400 000)`; day 0 is 1970-01-01.
 * @param {string} iso
 * @returns {number} NaN when `iso` does not parse
 */
export function day(iso) {
  return Math.floor(parseInstant(iso) / MS_PER_DAY);
}

/**
 * @param {number} dayNumber a UTC day number (a fraction is floored)
 * @returns {string} `YYYY-MM-DD`
 * @throws {RangeError} when the day is not finite or falls outside the years 0000 to 9999
 */
export function isoDay(dayNumber) {
  if (typeof dayNumber !== 'number' || !Number.isFinite(dayNumber)) {
    throw new RangeError('isoDay needs a finite day number');
  }
  const date = new Date(Math.floor(dayNumber) * MS_PER_DAY);
  const year = date.getUTCFullYear();
  if (Number.isNaN(year) || year < MIN_YEAR || year > MAX_YEAR) {
    throw new RangeError('isoDay: the day lies outside the years 0000 to 9999');
  }
  return date.toISOString().slice(0, 10);
}

function isLeapYear(year) {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInMonth(year, month) {
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
}

// Proleptic Gregorian days since 1970-01-01 (H. Hinnant's days_from_civil); unlike Date.UTC it does not map the
// years 0 to 99 onto 1900 to 1999.
function daysFromCivil(year, month, dayOfMonth) {
  const y = month <= 2 ? year - 1 : year;
  const era = Math.floor(y / 400);
  const yearOfEra = y - era * 400;
  const dayOfYear = Math.floor((153 * ((month + 9) % 12) + 2) / 5) + dayOfMonth - 1;
  const dayOfEra = yearOfEra * 365 + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100) + dayOfYear;
  return era * 146_097 + dayOfEra - 719_468;
}
