import { describe, expect, it } from 'vitest';

import {
  dayRange,
  dueOnDay,
  eventTimeLabel,
  formatHour,
  moveEvent,
  resizeEvent,
  shiftInstant,
} from '../calendar-dates';

const NEW_YORK = 'America/New_York';

describe('dayRange', () => {
  it('covers whole days in the given timezone, a short one at the DST change included', () => {
    const day = new Date(2026, 2, 8);
    expect(dayRange(day, day, NEW_YORK)).toEqual({
      start: '2026-03-08T05:00:00.000Z',
      end: '2026-03-09T04:00:00.000Z',
    });
  });
});

describe('shiftInstant', () => {
  it('keeps the time of day when moving across a DST change', () => {
    // 9 AM EST on Saturday to 9 AM EDT on Sunday
    expect(shiftInstant('2026-03-07T14:00:00.000Z', { days: 1, minutes: 0 }, NEW_YORK)).toBe(
      '2026-03-08T13:00:00.000Z',
    );
  });
});

describe('moveEvent', () => {
  it('moves both ends of an event running past midnight', () => {
    const event = {
      startAt: '2026-03-15T23:00:00.000Z',
      endAt: '2026-03-16T01:00:00.000Z',
      isAllDay: false,
    };
    expect(moveEvent(event, { days: 1, minutes: -30 }, 'UTC')).toEqual({
      startAt: '2026-03-16T22:30:00.000Z',
      endAt: '2026-03-17T00:30:00.000Z',
    });
  });

  it('moves an all-day event by whole days, to local midnight on both sides of DST', () => {
    const event = {
      startAt: '2026-03-07T05:00:00.000Z',
      endAt: '2026-03-08T04:59:59.000Z',
      isAllDay: true,
    };
    expect(moveEvent(event, { days: 2, minutes: 90 }, NEW_YORK)).toEqual({
      startAt: '2026-03-09T04:00:00.000Z',
      endAt: '2026-03-10T03:59:59.000Z',
    });
  });
});

describe('resizeEvent', () => {
  const event = { startAt: '2026-03-15T10:00:00.000Z', endAt: '2026-03-15T11:00:00.000Z' };

  it('moves the end', () => {
    expect(resizeEvent(event, { days: 0, minutes: 30 }, 'UTC')).toBe('2026-03-15T11:30:00.000Z');
  });

  it('never ends an event before it has begun', () => {
    expect(resizeEvent(event, { days: 0, minutes: -300 }, 'UTC')).toBe('2026-03-15T10:15:00.000Z');
  });
});

describe('dueOnDay', () => {
  const day = new Date(2026, 2, 20);

  it('is due at the slot it was dropped on', () => {
    expect(dueOnDay(day, 14 * 60 + 15, null, 'UTC')).toBe('2026-03-20T14:15:00.000Z');
  });

  it('keeps the time a task had when dropped on a day', () => {
    expect(dueOnDay(day, null, '2026-03-01T09:30:00.000Z', 'UTC')).toBe('2026-03-20T09:30:00.000Z');
  });

  it('is due at the end of the day when it had no due date', () => {
    expect(dueOnDay(day, null, null, 'UTC')).toBe('2026-03-20T23:59:00.000Z');
  });
});

describe('labels', () => {
  it('formats hours in both clocks', () => {
    expect([0, 9, 12, 13].map((h) => formatHour(h, '12h'))).toEqual([
      '12 AM',
      '9 AM',
      '12 PM',
      '1 PM',
    ]);
    expect(formatHour(9, '24h')).toBe('09:00');
  });

  it('describes an event on each of the days it covers', () => {
    const event = {
      startAt: '2026-03-15T23:00:00.000Z',
      endAt: '2026-03-17T01:00:00.000Z',
      isAllDay: false,
    };
    const labelOn = (day: number) => eventTimeLabel(event, 'UTC', '24h', new Date(2026, 2, day));
    expect(labelOn(15)).toBe('23:00 – 01:00');
    expect(labelOn(16)).toBe('All day');
    expect(labelOn(17)).toBe('Until 01:00');
    expect(eventTimeLabel(event, 'UTC', '12h')).toBe('11:00 PM – 1:00 AM');
    expect(eventTimeLabel({ ...event, isAllDay: true }, 'UTC', '12h')).toBe('All day');
  });
});
