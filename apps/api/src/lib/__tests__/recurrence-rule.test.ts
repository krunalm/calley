import rruleLib from 'rrule';
import { describe, expect, it } from 'vitest';

import {
  forEachOccurrenceDay,
  occurrenceStart,
  parseRecurrenceRule,
  shiftRuleDays,
} from '../recurrence-rule';
import { addLocalDays, DAY_MS, fromWall, localDay, toWall } from '../zoned-time';

const { RRule } = rruleLib;

function expand(rrule: string, start: Date, from: Date, to: Date, tz = 'UTC'): string[] {
  const result: string[] = [];
  forEachOccurrenceDay(
    parseRecurrenceRule(rrule),
    start,
    tz,
    localDay(from.getTime(), tz),
    localDay(to.getTime(), tz),
    (day) => {
      result.push(new Date(occurrenceStart(start, tz, day)).toISOString());
    },
  );
  return result;
}

/** What rrule.js — a mature, independent implementation — produces for the same rule. */
function reference(rrule: string, start: Date, from: Date, to: Date): string[] {
  const rule = new RRule({ ...RRule.fromString(rrule).origOptions, dtstart: start });
  return rule.between(from, to, true).map((d) => d.toISOString());
}

describe('recurrence expansion agrees with rrule.js', () => {
  const rules = [
    'FREQ=DAILY',
    'FREQ=DAILY;INTERVAL=3',
    'FREQ=DAILY;COUNT=17',
    'FREQ=DAILY;INTERVAL=2;COUNT=40',
    'FREQ=DAILY;UNTIL=20270315T093000Z',
    'FREQ=DAILY;UNTIL=20270315T092959Z',
    'FREQ=DAILY;BYDAY=MO,WE,FR',
    'FREQ=DAILY;BYMONTH=1,6',
    'FREQ=DAILY;BYMONTHDAY=1,15,-1',
    'FREQ=WEEKLY',
    'FREQ=WEEKLY;INTERVAL=2',
    'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR',
    'FREQ=WEEKLY;INTERVAL=2;BYDAY=SU,TU',
    'FREQ=WEEKLY;INTERVAL=2;BYDAY=SU,TU;WKST=SU',
    'FREQ=WEEKLY;INTERVAL=3;BYDAY=FR;COUNT=9',
    'FREQ=WEEKLY;BYDAY=TU,TH;BYMONTH=2,3',
    'FREQ=MONTHLY',
    'FREQ=MONTHLY;INTERVAL=5',
    'FREQ=MONTHLY;BYMONTHDAY=31',
    'FREQ=MONTHLY;BYMONTHDAY=-1',
    'FREQ=MONTHLY;BYMONTHDAY=1,15,30',
    'FREQ=MONTHLY;BYDAY=2TU',
    'FREQ=MONTHLY;BYDAY=-1FR;COUNT=14',
    'FREQ=MONTHLY;BYDAY=5MO',
    'FREQ=MONTHLY;BYDAY=FR;BYMONTHDAY=13',
    'FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1',
    'FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=1,2',
    'FREQ=MONTHLY;BYMONTH=3,9;BYDAY=1SA',
    'FREQ=YEARLY',
    'FREQ=YEARLY;INTERVAL=4',
    'FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=29',
    'FREQ=YEARLY;BYMONTH=11;BYDAY=4TH',
    'FREQ=YEARLY;BYDAY=20MO',
    'FREQ=YEARLY;BYDAY=-1SU',
    'FREQ=YEARLY;BYMONTHDAY=10',
    'FREQ=YEARLY;BYMONTH=1,7',
  ];
  const starts = ['2026-01-31T09:30:00Z', '2024-02-29T09:30:00Z', '2026-06-10T09:30:00Z'];
  const windows = [
    ['2024-01-01T00:00:00Z', '2028-12-31T23:59:59Z'],
    ['2027-03-01T00:00:00Z', '2027-03-31T23:59:59Z'],
  ];

  it.each(rules)('%s', (rrule) => {
    for (const start of starts.map((s) => new Date(s))) {
      for (const [from, to] of windows.map((w) => w.map((d) => new Date(d)))) {
        expect(expand(rrule, start, from, to)).toEqual(reference(rrule, start, from, to));
      }
    }
  });
});

describe('recurrence expansion in a timezone', () => {
  it('keeps 09:00 New York across the end of daylight saving time', () => {
    expect(
      expand(
        'FREQ=WEEKLY;BYDAY=MO',
        new Date('2026-10-26T13:00:00Z'),
        new Date('2026-10-26T00:00:00Z'),
        new Date('2026-11-10T00:00:00Z'),
        'America/New_York',
      ),
    ).toEqual(['2026-10-26T13:00:00.000Z', '2026-11-02T14:00:00.000Z', '2026-11-09T14:00:00.000Z']);
  });

  it('reads weekdays on the local calendar', () => {
    // Monday 21:00 in New York is already Tuesday in UTC.
    expect(
      expand(
        'FREQ=WEEKLY;BYDAY=MO',
        new Date('2026-07-07T01:00:00Z'),
        new Date('2026-07-01T00:00:00Z'),
        new Date('2026-07-15T00:00:00Z'),
        'America/New_York',
      ),
    ).toEqual(['2026-07-07T01:00:00.000Z', '2026-07-14T01:00:00.000Z']);
    // Midnight Monday in Kolkata is still Sunday in UTC.
    expect(
      expand(
        'FREQ=WEEKLY;BYDAY=MO',
        new Date('2026-07-05T18:30:00Z'),
        new Date('2026-07-01T00:00:00Z'),
        new Date('2026-07-13T00:00:00Z'),
        'Asia/Kolkata',
      ),
    ).toEqual(['2026-07-05T18:30:00.000Z', '2026-07-12T18:30:00.000Z']);
  });

  it('includes the UNTIL day the user picked, east and west of UTC', () => {
    for (const tz of ['America/Los_Angeles', 'Asia/Tokyo']) {
      const start = new Date(fromWall(Date.UTC(2026, 3, 1, 20), tz));
      const until = new Date(fromWall(Date.UTC(2026, 3, 3, 23, 59, 59), tz))
        .toISOString()
        .replace(/[-:]|\.\d{3}/g, '');
      const days = expand(
        `FREQ=DAILY;UNTIL=${until}`,
        start,
        new Date('2026-03-01T00:00:00Z'),
        new Date('2026-05-01T00:00:00Z'),
        tz,
      );
      expect(days).toHaveLength(3);
    }
  });
});

describe('expansion does a bounded amount of work', () => {
  // Each of these kept rrule.js busy for seconds; one never returned.
  it.each([
    'FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30',
    'FREQ=DAILY;INTERVAL=7;BYDAY=TU',
    'FREQ=DAILY;INTERVAL=999;BYMONTH=2;BYMONTHDAY=29;COUNT=1000',
    'FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=30',
    'FREQ=MONTHLY;BYDAY=5MO;BYMONTHDAY=1;COUNT=2',
  ])('%s', (rrule) => {
    const started = performance.now();
    expand(
      rrule,
      new Date('1970-01-01T00:00:00Z'),
      new Date('9000-01-01T00:00:00Z'),
      new Date('9001-01-01T00:00:00Z'),
    );
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('skips ahead instead of walking from the start of an old series', () => {
    const days = expand(
      'FREQ=DAILY',
      new Date('0101-01-01T00:00:00Z'),
      new Date('2026-01-01T00:00:00Z'),
      new Date('2026-01-03T00:00:00Z'),
    );
    expect(days).toHaveLength(3);
  });
});

describe('parseRecurrenceRule', () => {
  it.each([
    'FREQ=DAILY;INTERVAL=-1',
    'FREQ=DAILY;INTERVAL=0',
    'FREQ=DAILY;COUNT=0',
    'FREQ=DAILY;COUNT=1\nRRULE:FREQ=DAILY',
    'FREQ=DAILY\r\nATTENDEE:mailto:x@example.com',
    'FREQ=DAILY;FREQ=WEEKLY',
    'FREQ=DAILY;BYHOUR=1,2,3',
    'FREQ=HOURLY',
    'FREQ=WEEKLY;BYDAY=2MO',
    'FREQ=WEEKLY;BYDAY=XX',
    'FREQ=MONTHLY;BYMONTHDAY=32',
    'FREQ=MONTHLY;BYDAY=6MO',
    'FREQ=DAILY;UNTIL=20260231',
    'FREQ=DAILY;UNTIL=tomorrow',
    'INTERVAL=2',
    '',
  ])('rejects %j', (rrule) => {
    expect(() => parseRecurrenceRule(rrule)).toThrow();
  });
});

describe('zoned time', () => {
  it('round-trips and resolves DST gaps and overlaps like RFC 5545', () => {
    const tz = 'America/New_York';
    // 02:30 does not exist on 2026-03-08: read with the offset before the gap.
    expect(new Date(fromWall(Date.UTC(2026, 2, 8, 2, 30), tz)).toISOString()).toBe(
      '2026-03-08T07:30:00.000Z',
    );
    // 01:30 happens twice on 2026-11-01: the first one.
    expect(new Date(fromWall(Date.UTC(2026, 10, 1, 1, 30), tz)).toISOString()).toBe(
      '2026-11-01T05:30:00.000Z',
    );
    for (const zone of ['Asia/Kolkata', 'Australia/Lord_Howe', 'Pacific/Apia', tz]) {
      for (let day = 0; day < 365; day += 5) {
        const wall = Date.UTC(2026, 0, 1, 12) + day * DAY_MS;
        expect(toWall(fromWall(wall, zone), zone)).toBe(wall);
      }
    }
  });

  it('adds calendar days, not 24-hour periods', () => {
    const start = Date.parse('2026-10-31T13:00:00Z'); // 09:00 EDT
    expect(new Date(addLocalDays(start, 1, 'America/New_York')).toISOString()).toBe(
      '2026-11-01T14:00:00.000Z', // 09:00 EST
    );
  });
});

describe('shiftRuleDays', () => {
  const tue = new Date('2026-03-10T10:00:00Z'); // second Tuesday of March 2026
  it.each([
    ['FREQ=WEEKLY', 2, 'FREQ=WEEKLY'],
    ['FREQ=WEEKLY;BYDAY=TU,FR', 1, 'FREQ=WEEKLY;BYDAY=WE,SA'],
    ['FREQ=WEEKLY;BYDAY=TU,SU', 1, 'FREQ=WEEKLY;BYDAY=MO,WE'],
    ['FREQ=MONTHLY;BYDAY=2TU', 2, 'FREQ=MONTHLY;BYDAY=2TH'],
    ['FREQ=MONTHLY;BYMONTHDAY=10', 5, 'FREQ=MONTHLY;BYMONTHDAY=15'],
    ['FREQ=DAILY;UNTIL=20260320T235959Z', 1, 'FREQ=DAILY;UNTIL=20260321T235959Z'],
    ['FREQ=MONTHLY;BYMONTHDAY=10,20', 1, null],
  ])('%s by %i day(s)', (rrule, days, expected) => {
    expect(shiftRuleDays(rrule, tue, 'UTC', days)).toBe(expected);
  });

  it('keeps "last" as last', () => {
    expect(
      shiftRuleDays('FREQ=MONTHLY;BYDAY=-1FR', new Date('2026-03-27T10:00:00Z'), 'UTC', 3),
    ).toBe('FREQ=MONTHLY;BYDAY=-1MO');
  });
});
