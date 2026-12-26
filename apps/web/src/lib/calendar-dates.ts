import {
  addDays,
  addMinutes,
  differenceInCalendarDays,
  format,
  parseISO,
  startOfDay,
} from 'date-fns';
import { fromZonedTime, toZonedTime } from 'date-fns-tz';

import type { Event, User } from '@calley/shared';

/*
 * Throughout the calendar, a "calendar date" is a Date whose local fields hold the
 * wall-clock time in the user's *profile* timezone, which need not be the browser's.
 * These helpers are the only places that cross between that and real instants.
 */

export type TimeFormat = User['timeFormat'];

export const MINUTES_PER_DAY = 24 * 60;

/** Key used to group items by day. */
export function dateKey(date: Date): string {
  return format(date, 'yyyy-MM-dd');
}

/** The wall-clock time of a stored instant in `timezone`. */
export function toCalendarDate(iso: string, timezone: string): Date {
  return toZonedTime(parseISO(iso), timezone);
}

/** The instant of a wall-clock time in `timezone`, as the API expects it. */
export function toInstant(date: Date, timezone: string): string {
  return fromZonedTime(date, timezone).toISOString();
}

/** Range covering whole days from `first` to `last`, inclusive, in `timezone`. */
export function dayRange(first: Date, last: Date, timezone: string) {
  return {
    start: toInstant(startOfDay(first), timezone),
    end: toInstant(startOfDay(addDays(last, 1)), timezone),
  };
}

/** date-fns pattern for a time of day in the user's chosen format. */
export function timePattern(timeFormat: TimeFormat): string {
  return timeFormat === '24h' ? 'HH:mm' : 'h:mm a';
}

/** Label for a full hour in the time gutter. */
export function formatHour(hour: number, timeFormat: TimeFormat): string {
  if (timeFormat === '24h') return `${String(hour).padStart(2, '0')}:00`;
  return `${hour % 12 || 12} ${hour < 12 ? 'AM' : 'PM'}`;
}

/** Minutes since midnight of a wall-clock time. */
export function minutesOfDay(date: Date): number {
  return date.getHours() * 60 + date.getMinutes();
}

// ─── Moving items ───────────────────────────────────────────────────

/** How far an item was moved, in calendar days and minutes on the clock. */
export interface CalendarShift {
  days: number;
  minutes: number;
}

/** Move an instant along the user's calendar, so 9 AM stays 9 AM across a DST change. */
export function shiftInstant(iso: string, shift: CalendarShift, timezone: string): string {
  const local = toCalendarDate(iso, timezone);
  return toInstant(addMinutes(addDays(local, shift.days), shift.minutes), timezone);
}

/**
 * New times for an event moved by `shift`. Timed events keep their length; all-day
 * events keep covering whole days, so only whole days move them.
 */
export function moveEvent(
  event: Pick<Event, 'startAt' | 'endAt' | 'isAllDay'>,
  shift: CalendarShift,
  timezone: string,
): { startAt: string; endAt: string } {
  if (event.isAllDay) {
    const days = { days: shift.days, minutes: 0 };
    return {
      startAt: shiftInstant(event.startAt, days, timezone),
      endAt: shiftInstant(event.endAt, days, timezone),
    };
  }
  const startAt = shiftInstant(event.startAt, shift, timezone);
  const duration = Date.parse(event.endAt) - Date.parse(event.startAt);
  return { startAt, endAt: new Date(Date.parse(startAt) + duration).toISOString() };
}

/** Shortest length an event can be resized to. */
const MIN_EVENT_MINUTES = 15;

/** New end for an event whose bottom edge was dragged by `shift`. */
export function resizeEvent(
  event: Pick<Event, 'startAt' | 'endAt'>,
  shift: CalendarShift,
  timezone: string,
): string {
  const earliest = Date.parse(event.startAt) + MIN_EVENT_MINUTES * 60_000;
  const moved = Date.parse(shiftInstant(event.endAt, shift, timezone));
  return new Date(Math.max(earliest, moved)).toISOString();
}

/**
 * Due time for a task dropped on a day: at `minutes` past midnight when dropped on a
 * time slot, otherwise at the time it already had, or the end of that day.
 */
export function dueOnDay(
  day: Date,
  minutes: number | null,
  dueAt: string | null,
  timezone: string,
): string {
  const time =
    minutes ?? (dueAt ? minutesOfDay(toCalendarDate(dueAt, timezone)) : MINUTES_PER_DAY - 1);
  const due = startOfDay(day);
  due.setHours(Math.floor(time / 60), time % 60);
  return toInstant(due, timezone);
}

// ─── Labels ─────────────────────────────────────────────────────────

/**
 * How an event's time reads on one of the days it covers: an event running past
 * midnight says "until" on its last day rather than repeating both ends.
 */
export function eventTimeLabel(
  event: Pick<Event, 'startAt' | 'endAt' | 'isAllDay'>,
  timezone: string,
  timeFormat: TimeFormat,
  day?: Date,
): string {
  if (event.isAllDay) return 'All day';

  const start = toCalendarDate(event.startAt, timezone);
  const end = toCalendarDate(event.endAt, timezone);
  const pattern = timePattern(timeFormat);

  if (day) {
    const startsEarlier = differenceInCalendarDays(day, start) > 0;
    const endsLater = differenceInCalendarDays(end, day) > 0;
    if (startsEarlier && endsLater) return 'All day';
    if (startsEarlier) return `Until ${format(end, pattern)}`;
  }
  return `${format(start, pattern)} – ${format(end, pattern)}`;
}
