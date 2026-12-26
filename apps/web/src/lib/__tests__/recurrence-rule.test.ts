import { format } from 'date-fns';
import { describe, expect, it } from 'vitest';

import { buildRule, nthWeekdayOf, parseRule, previewRule } from '../recurrence-rule';

const LOS_ANGELES = 'America/Los_Angeles';
const START = '2026-03-10'; // the second Tuesday

const roundTrip = (rule: string, timezone = 'UTC') =>
  buildRule(parseRule(rule, START, timezone), timezone);
const preview = (rule: string, startDate = START, timezone = 'UTC') =>
  previewRule(parseRule(rule, startDate, timezone), startDate, 4).map((d) => format(d, 'MM-dd'));

describe('parseRule and buildRule', () => {
  it('starts a new rule weekly on the day the series starts', () => {
    expect(roundTrip('')).toBe('FREQ=WEEKLY;BYDAY=TU');
  });

  it.each([
    'FREQ=DAILY',
    'FREQ=DAILY;INTERVAL=3;COUNT=12',
    'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE,FR',
    'FREQ=MONTHLY',
    'FREQ=MONTHLY;BYDAY=-1FR',
    // Not what the start date would suggest: opening the builder must not change it
    'FREQ=MONTHLY;BYDAY=3WE',
    'FREQ=MONTHLY;BYMONTHDAY=15;COUNT=3',
    'FREQ=YEARLY;INTERVAL=4',
    'FREQ=WEEKLY;BYDAY=TU;UNTIL=20260401T235959Z',
  ])('leaves %s as it is', (rule) => {
    expect(roundTrip(rule)).toBe(rule);
  });

  it('counts the last day in the timezone of the user', () => {
    const draft = parseRule('FREQ=DAILY;UNTIL=20260316T065959Z', START, LOS_ANGELES);
    expect(draft).toMatchObject({ endType: 'until', until: '2026-03-15' });
    expect(buildRule(draft, LOS_ANGELES)).toBe('FREQ=DAILY;UNTIL=20260316T065959Z');
  });

  it('reads a date without a time as that very day', () => {
    expect(parseRule('FREQ=DAILY;UNTIL=20260315', START, LOS_ANGELES).until).toBe('2026-03-15');
  });

  it('starts over from a rule it cannot read', () => {
    expect(roundTrip('FREQ=NEVER')).toBe('FREQ=WEEKLY;BYDAY=TU');
  });
});

describe('nthWeekdayOf', () => {
  it.each([
    ['2026-03-10', { n: 2, weekday: 1 }],
    ['2026-03-24', { n: 4, weekday: 1 }],
    ['2026-03-31', { n: -1, weekday: 1 }],
    ['2026-02-22', { n: -1, weekday: 6 }],
  ])('describes %s', (date, expected) => {
    expect(nthWeekdayOf(date)).toEqual(expected);
  });
});

describe('previewRule', () => {
  it('lists the first days', () => {
    expect(preview('FREQ=WEEKLY;BYDAY=TU,TH')).toEqual(['03-10', '03-12', '03-17', '03-19']);
    expect(preview('FREQ=MONTHLY;BYDAY=-1FR')).toEqual(['03-27', '04-24', '05-29', '06-26']);
  });

  it('skips months without the day', () => {
    expect(preview('FREQ=MONTHLY', '2026-01-31')).toEqual(['01-31', '03-31', '05-31', '07-31']);
  });

  it('includes the last day and nothing after it', () => {
    expect(preview('FREQ=DAILY;UNTIL=20260312T065959Z', START, LOS_ANGELES)).toEqual([
      '03-10',
      '03-11',
    ]);
    expect(preview('FREQ=DAILY;COUNT=2')).toEqual(['03-10', '03-11']);
  });
});
