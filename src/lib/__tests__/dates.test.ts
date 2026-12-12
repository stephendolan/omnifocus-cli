import { expect, it } from 'bun:test';
import { parseDateTime } from '../dates.js';

it('rejects skipped local times without applying local clock rules to explicit offsets', () => {
  const previous = process.env.TZ;
  try {
    process.env.TZ = 'America/New_York';
    for (const input of [
      '2026-03-08T02:30',
      '2026-03-08T02:30:00.123',
      '20260308T0230',
      '2026/3/8 2:30',
      '03/08/2026 02:30',
      '8 Mar 2026 02:30',
      'March 8, 2026 2:30 AM',
    ]) {
      expect(() => parseDateTime(input)).toThrow(`Invalid date: ${input}`);
    }
    expect(parseDateTime('2026-03-08T01:59')).toBe('2026-03-08T06:59:00.000Z');
    expect(parseDateTime('2026-03-08T03:00')).toBe('2026-03-08T07:00:00.000Z');
    expect(parseDateTime('2026-03-08T02:30-05:00')).toBe('2026-03-08T07:30:00.000Z');
    expect(parseDateTime('2026-03-08T02:30+0530')).toBe('2026-03-07T21:00:00.000Z');
    expect(parseDateTime('2026-03-08T02:30Z')).toBe('2026-03-08T02:30:00.000Z');
    expect(parseDateTime('2026-03-08 2:30 PM')).toBe('2026-03-08T18:30:00.000Z');
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});

it('checks the calendar before converting to UTC', () => {
  for (const input of ['2100-02-29T12:00:00Z', '02/29/2026', 'Feb 30 2026']) {
    expect(() => parseDateTime(input)).toThrow(`Invalid date: ${input}`);
  }
  expect(parseDateTime('2000-02-29T23:30-05:00')).toBe('2000-03-01T04:30:00.000Z');
  expect(parseDateTime('02/29/2028')).toBe(parseDateTime('Feb 29 2028'));
});
