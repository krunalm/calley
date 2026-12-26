import { differenceInCalendarDays } from 'date-fns';

import { MINUTES_PER_DAY, minutesOfDay, toCalendarDate } from './calendar-dates';

import type { Event } from '@calley/shared';

/** The part of a timed event that falls on one day, in minutes from that midnight. */
export interface EventSegment {
  /** The event itself, with its real start and end — never the clipped times. */
  event: Event;
  startMinutes: number;
  endMinutes: number;
  /** Whether the event's own start / end falls on this day. */
  isStart: boolean;
  isEnd: boolean;
}

/**
 * Clip a timed event to a single calendar day in the user's timezone.
 *
 * An event crossing midnight appears on every day it spans, but a time grid draws one
 * day at a time. The clipping is kept beside the event rather than written into it:
 * dragging, resizing or opening a segment has to act on the whole event.
 *
 * Returns null for all-day events, which belong to the all-day row, and for events
 * that do not touch the day.
 */
export function segmentEventForDay(event: Event, day: Date, timezone: string): EventSegment | null {
  if (event.isAllDay) return null;

  const start = toCalendarDate(event.startAt, timezone);
  const end = toCalendarDate(event.endAt, timezone);
  const minutesFromDay = (date: Date) =>
    differenceInCalendarDays(date, day) * MINUTES_PER_DAY + minutesOfDay(date);

  const from = minutesFromDay(start);
  const to = minutesFromDay(end);
  if (to <= 0 || from >= MINUTES_PER_DAY) return null;

  return {
    event,
    startMinutes: Math.max(from, 0),
    endMinutes: Math.min(to, MINUTES_PER_DAY),
    isStart: from >= 0,
    isEnd: to <= MINUTES_PER_DAY,
  };
}

// ─── Overlap layout ─────────────────────────────────────────────────

export interface PositionedSegment extends EventSegment {
  /** Which of `columnCount` side-by-side columns the segment sits in. */
  column: number;
  columnCount: number;
}

/**
 * Place overlapping segments side by side.
 *
 * Segments are grouped into clusters that overlap each other directly or through a
 * neighbour, and everything in a cluster is drawn at the same width; sizing each
 * segment by its own neighbours alone made blocks of different widths collide.
 * `minimumMinutes` is the shortest block drawn, so short events count as that long.
 */
export function layoutSegments(
  segments: EventSegment[],
  minimumMinutes: number,
): PositionedSegment[] {
  const drawnEnd = (s: EventSegment) => Math.max(s.endMinutes, s.startMinutes + minimumMinutes);
  const sorted = [...segments].sort(
    (a, b) => a.startMinutes - b.startMinutes || drawnEnd(b) - drawnEnd(a),
  );

  const result: PositionedSegment[] = [];
  let cluster: PositionedSegment[] = [];
  let columnEnds: number[] = [];

  const closeCluster = () => {
    for (const segment of cluster) segment.columnCount = columnEnds.length;
    result.push(...cluster);
    cluster = [];
    columnEnds = [];
  };

  for (const segment of sorted) {
    if (columnEnds.every((end) => end <= segment.startMinutes)) closeCluster();
    const free = columnEnds.findIndex((end) => end <= segment.startMinutes);
    const column = free === -1 ? columnEnds.length : free;
    columnEnds[column] = drawnEnd(segment);
    cluster.push({ ...segment, column, columnCount: 1 });
  }
  closeCluster();

  return result;
}
