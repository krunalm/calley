import { describe, expect, it } from 'vitest';

import { getDragShift, getDropTarget, GRID_HEIGHT } from '../calendar-dnd';

import type { Collision } from '@dnd-kit/core';

const collision = (timed: boolean, minutes: number) =>
  [
    {
      id: 'day',
      data: {
        minutes,
        droppableContainer: {
          data: { current: { type: 'day', date: new Date(2026, 2, 16), timed } },
        },
      },
    },
  ] as unknown as Collision[];
const HOUR = GRID_HEIGHT / 24;

describe('getDropTarget', () => {
  it('snaps to the quarter hour being pointed at', () => {
    expect(getDropTarget(collision(true, 9 * 60 + 29))?.minutes).toBe(9 * 60 + 15);
    expect(getDropTarget(collision(true, -5))?.minutes).toBe(0);
  });

  it('has no time on a day without a grid, and is nothing outside the calendar', () => {
    expect(getDropTarget(collision(false, 500))).toEqual({
      date: new Date(2026, 2, 16),
      minutes: null,
    });
    expect(getDropTarget([])).toBeNull();
  });
});

describe('getDragShift', () => {
  const item = { day: new Date(2026, 2, 15), event: { isAllDay: false } };
  const date = new Date(2026, 2, 17);

  it('counts days from the piece that was grabbed and minutes from the distance', () => {
    expect(getDragShift(item, { date, minutes: 600 }, HOUR * 1.55)).toEqual({
      days: 2,
      minutes: 90,
    });
  });

  it('moves by whole days only in the month view and for all-day events', () => {
    expect(getDragShift(item, { date, minutes: null }, 500)).toEqual({ days: 2, minutes: 0 });
    const allDay = { ...item, event: { isAllDay: true } };
    expect(getDragShift(allDay, { date, minutes: 600 }, 500)).toEqual({ days: 2, minutes: 0 });
  });
});
