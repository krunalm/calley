import { describe, expect, it } from 'vitest';

import { layoutSegments, segmentEventForDay } from '../event-segments';

import type { Event } from '@calley/shared';

function makeEvent(overrides: Partial<Event> = {}): Event {
  return {
    id: 'evt1',
    userId: 'user1',
    categoryId: 'cat1',
    title: 'Late shift',
    description: null,
    location: null,
    startAt: '2026-03-15T23:00:00.000Z',
    endAt: '2026-03-16T01:00:00.000Z',
    isAllDay: false,
    color: null,
    visibility: 'private',
    rrule: null,
    timezone: null,
    exDates: [],
    recurringEventId: null,
    originalDate: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    deletedAt: null,
    ...overrides,
  };
}

const UTC = 'UTC';
const DAY_ONE = new Date(2026, 2, 15);
const DAY_TWO = new Date(2026, 2, 16);

describe('segmentEventForDay', () => {
  it('clips a cross-midnight event to each of its days, keeping the event itself whole', () => {
    const event = makeEvent();

    expect(segmentEventForDay(event, DAY_ONE, UTC)).toEqual({
      event,
      startMinutes: 23 * 60,
      endMinutes: 24 * 60,
      isStart: true,
      isEnd: false,
    });
    expect(segmentEventForDay(event, DAY_TWO, UTC)).toEqual({
      event,
      startMinutes: 0,
      endMinutes: 60,
      isStart: false,
      isEnd: true,
    });
  });

  it('places an event by the clock in the given timezone', () => {
    // 23:00–01:00 UTC is 19:00–21:00 in New York (EDT)
    const segment = segmentEventForDay(makeEvent(), DAY_ONE, 'America/New_York');
    expect(segment).toMatchObject({ startMinutes: 19 * 60, endMinutes: 21 * 60, isEnd: true });
  });

  it('returns null when the event has no overlap with the day', () => {
    expect(segmentEventForDay(makeEvent(), new Date(2026, 2, 20), UTC)).toBeNull();
  });

  it('returns null for an event ending exactly at the day midnight', () => {
    const event = makeEvent({
      startAt: '2026-03-15T22:00:00.000Z',
      endAt: '2026-03-16T00:00:00.000Z',
    });
    expect(segmentEventForDay(event, DAY_TWO, UTC)).toBeNull();
    expect(segmentEventForDay(event, DAY_ONE, UTC)).toMatchObject({ isEnd: true });
  });

  it('leaves all-day events to the all-day row', () => {
    expect(segmentEventForDay(makeEvent({ isAllDay: true }), DAY_ONE, UTC)).toBeNull();
  });
});

describe('layoutSegments', () => {
  const segment = (id: string, startMinutes: number, endMinutes: number) => ({
    event: makeEvent({ id }),
    startMinutes,
    endMinutes,
    isStart: true,
    isEnd: true,
  });
  const layout = (...segments: ReturnType<typeof segment>[]) =>
    Object.fromEntries(
      layoutSegments(segments, 30).map((s) => [s.event.id, [s.column, s.columnCount]]),
    );

  it('gives separate events the full width', () => {
    expect(layout(segment('a', 0, 60), segment('b', 60, 120))).toEqual({ a: [0, 1], b: [0, 1] });
  });

  it('gives everything in a chain of overlaps the same width', () => {
    // c overlaps b but not a; sized by its own neighbours it would be wider than b
    expect(layout(segment('a', 0, 60), segment('b', 30, 120), segment('c', 90, 150))).toEqual({
      a: [0, 2],
      b: [1, 2],
      c: [0, 2],
    });
  });

  it('counts a short event as long as it is drawn', () => {
    expect(layout(segment('a', 0, 5), segment('b', 10, 60))).toEqual({ a: [0, 2], b: [1, 2] });
  });
});
