import { closestCenter, pointerWithin } from '@dnd-kit/core';
import { differenceInCalendarDays } from 'date-fns';

import { MINUTES_PER_DAY } from './calendar-dates';

import type { CalendarShift } from './calendar-dates';
import type { Event, Task } from '@calley/shared';
import type {
  Collision,
  CollisionDetection,
  DraggableSyntheticListeners,
  DroppableContainer,
} from '@dnd-kit/core';
import type { MouseEventHandler, TouchEventHandler } from 'react';

/** Height of a full day on the time grid, in pixels. */
export const GRID_HEIGHT = 48 * 48;

/** Dragging on the time grid moves in steps of this many minutes. */
const SNAP_MINUTES = 15;

/** What is being dragged. `day` is the day the grabbed piece of an event is drawn on. */
export type DragItem =
  | { type: 'event-move' | 'event-resize'; event: Event; day: Date }
  | { type: 'task-to-calendar' | 'task-reorder'; task: Task };

/** A day that items can be dropped on; `timed` when the position sets the time too. */
export interface DropDay {
  type: 'day';
  date: Date;
  timed: boolean;
}

function dropDay(container: DroppableContainer | undefined): DropDay | null {
  const data = container?.data.current;
  return data?.type === 'day' ? (data as DropDay) : null;
}

/**
 * The calendar day under the pointer, or for a task being reordered the closest other
 * task. A day on the time grid also reports the minute being pointed at.
 */
export const calendarCollision: CollisionDetection = (args) => {
  const [hit] = pointerWithin({
    ...args,
    droppableContainers: args.droppableContainers.filter((c) => dropDay(c)),
  });
  if (hit) {
    const rect = args.droppableRects.get(hit.id);
    const minutes =
      rect && args.pointerCoordinates
        ? ((args.pointerCoordinates.y - rect.top) / rect.height) * MINUTES_PER_DAY
        : 0;
    return [{ ...hit, data: { ...hit.data, minutes } }];
  }

  if (args.active.data.current?.type !== 'task-reorder') return [];
  return closestCenter({
    ...args,
    droppableContainers: args.droppableContainers.filter((c) => !dropDay(c)),
  });
};

/** Where on the calendar something was dropped, with the time when it has one. */
export function getDropTarget(
  collisions: Collision[] | null,
): { date: Date; minutes: number | null } | null {
  const hit = collisions?.[0];
  const day = dropDay(hit?.data?.droppableContainer);
  if (!hit || !day) return null;
  if (!day.timed) return { date: day.date, minutes: null };

  const minutes = Math.floor((hit.data?.minutes ?? 0) / SNAP_MINUTES) * SNAP_MINUTES;
  return { date: day.date, minutes: Math.min(Math.max(minutes, 0), MINUTES_PER_DAY - 1) };
}

/** How far an event was dragged: the days crossed and, on the time grid, the minutes. */
export function getDragShift(
  item: { day: Date; event: Pick<Event, 'isAllDay'> },
  target: { date: Date; minutes: number | null },
  deltaY: number,
): CalendarShift {
  const days = differenceInCalendarDays(target.date, item.day);
  if (item.event.isAllDay || target.minutes === null) return { days, minutes: 0 };
  const dragged = (deltaY / GRID_HEIGHT) * MINUTES_PER_DAY;
  return { days, minutes: Math.round(dragged / SNAP_MINUTES) * SNAP_MINUTES || 0 };
}

/**
 * The pointer half of a draggable's listeners. Calendar items are buttons that open on
 * Enter and are moved with Shift+Enter, so they must not start a drag on a key press.
 */
export function pointerListeners(listeners: DraggableSyntheticListeners) {
  return {
    onMouseDown: listeners?.onMouseDown as MouseEventHandler | undefined,
    onTouchStart: listeners?.onTouchStart as TouchEventHandler | undefined,
  };
}
