import dayjs from 'dayjs';
import { OmniFocusCliError } from './errors.js';

// The fields of a year-first date, as the date library reads them: separators
// may be dashes, slashes, or absent, and every part after the year is optional.
const YEAR_FIRST =
  /^\s*(\d{4})[-/]?(\d{1,2})?[-/]?(\d{1,2})?[Tt\s]*(\d{1,2})?:?(\d{1,2})?:?(\d{1,2})?/;

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function fieldsExist(input: string, parsed: dayjs.Dayjs): boolean {
  // Put common non-ISO dates in field order for validation only. Day.js still
  // determines which formats are accepted and how to interpret their zone.
  const ordered = input
    .trim()
    .replace(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})\b/, '$3-$1-$2')
    .replace(/^(\d{1,2})\s+([a-z]+)\s+(\d{4})\b/i, '$2 $1 $3')
    .replace(/^([a-z]+)\s+(\d{1,2}),?\s+(\d{4})\b/i, (_, name, day, year) => {
      const month = new Date(`${name} 1 2000 GMT`).getUTCMonth() + 1;
      return `${year}-${month}-${day}`;
    });
  const match = YEAR_FIRST.exec(ordered);
  if (!match) return true;
  const [year, month = 1, day = 1, hour, minute = 0, second = 0] = match
    .slice(1)
    .map((part) => (part === undefined ? undefined : Number(part)));
  if (year === undefined || month < 1 || month > 12) return false;
  if (day < 1 || day > daysInMonth(year, month)) return false;
  if ((hour ?? 0) > 23 || minute > 59 || second > 59) return false;

  // A local clock can skip an hour or part of one. Zoned times need not
  // match the host's clock, so compare only unqualified wall times.
  const suffix = ordered.slice(match[0].length);
  const local = /^(?:\.\d+)?\s*(am|pm)?$/i.exec(suffix);
  if (!local || hour === undefined) return true;
  const meridiem = local[1]?.toLowerCase();
  const hours = meridiem ? (hour % 12) + (meridiem === 'pm' ? 12 : 0) : hour;
  return parsed.date() === day && parsed.hour() === hours && parsed.minute() === minute;
}

/**
 * Parses a date or date-time into ISO 8601. A date or time that does not
 * exist, such as 2026-02-30 or 24:30, is rejected: the date parser would
 * otherwise roll it over into the next month or day and the caller would get a
 * different moment than it asked for.
 */
export function parseDateTime(input: string): string {
  const parsed = dayjs(input);
  if (!parsed.isValid() || !fieldsExist(input, parsed)) {
    throw new OmniFocusCliError(`Invalid date: ${input}`, 400);
  }
  return parsed.toISOString();
}
