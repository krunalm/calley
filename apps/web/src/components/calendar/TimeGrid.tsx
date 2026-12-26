import { useDroppable } from '@dnd-kit/core';
import { addMinutes, format, startOfDay } from 'date-fns';
import { toZonedTime } from 'date-fns-tz';
import { memo, useEffect, useMemo, useRef, useState } from 'react';

import { QuickCreatePopover } from '@/components/events/QuickCreatePopover';
import { useDisplayPreferences } from '@/hooks/use-display-preferences';
import { useUserTimezone } from '@/hooks/use-user-timezone';
import {
  dateKey,
  formatHour,
  MINUTES_PER_DAY,
  minutesOfDay,
  timePattern,
  toCalendarDate,
} from '@/lib/calendar-dates';
import { GRID_HEIGHT } from '@/lib/calendar-dnd';
import { layoutSegments, segmentEventForDay } from '@/lib/event-segments';
import { occurrenceKey } from '@/lib/occurrence';
import { cn } from '@/lib/utils';

import { EventBlock, MIN_BLOCK_MINUTES } from './EventBlock';
import { TaskMarker } from './TaskMarker';

import type { TimeFormat } from '@/lib/calendar-dates';
import type { DropDay } from '@/lib/calendar-dnd';
import type { CalendarCategory, Event, Task } from '@calley/shared';

/** Length of the slots that new events are created in, in minutes. */
const SLOT_MINUTES = 30;
const SLOT_HEIGHT = (SLOT_MINUTES / MINUTES_PER_DAY) * GRID_HEIGHT;
const HOUR_HEIGHT = GRID_HEIGHT / 24;

/** Slot offered to keyboard users first, at 9 AM. */
const DEFAULT_SLOT = 9 * 60;

const HOURS = Array.from({ length: 24 }, (_, i) => i);

/** One background for all slots: a solid line on the hour, a dashed one on the half. */
const GRID_LINES: React.CSSProperties = {
  backgroundImage: [
    `linear-gradient(to bottom, transparent ${HOUR_HEIGHT - 1}px, var(--border) ${HOUR_HEIGHT - 1}px)`,
    `linear-gradient(to bottom, transparent ${SLOT_HEIGHT - 1}px, color-mix(in srgb, var(--border) 45%, transparent) ${SLOT_HEIGHT - 1}px)`,
  ].join(', '),
  backgroundSize: `100% ${HOUR_HEIGHT}px, 100% ${SLOT_HEIGHT}px`,
};

function toPosition(minutes: number): number {
  return (minutes / MINUTES_PER_DAY) * GRID_HEIGHT;
}

export interface TimeGridColumn {
  date: Date;
  timedEvents: Event[];
  tasks: Task[];
}

interface TimeGridProps {
  columns: TimeGridColumn[];
  categories: Map<string, CalendarCategory>;
  onTaskClick: (task: Task) => void;
  onTaskToggle: (task: Task) => void;
}

export const TimeGrid = memo(function TimeGrid({
  columns,
  categories,
  onTaskClick,
  onTaskToggle,
}: TimeGridProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const timezone = useUserTimezone();
  const { timeFormat } = useDisplayPreferences();

  // Auto-scroll to current time on mount
  useEffect(() => {
    if (!scrollRef.current) return;
    const now = toPosition(minutesOfDay(toZonedTime(new Date(), timezone)));
    scrollRef.current.scrollTop = Math.max(0, now - 200);
  }, [timezone]);

  return (
    <div ref={scrollRef} className="flex-1 overflow-y-auto overflow-x-hidden">
      <div className="relative flex" style={{ height: GRID_HEIGHT }} role="row">
        <TimeGutter timeFormat={timeFormat} />

        <div className="relative flex min-w-0 flex-1">
          {columns.map((column) => (
            <DayColumn
              key={dateKey(column.date)}
              column={column}
              categories={categories}
              timezone={timezone}
              timeFormat={timeFormat}
              onTaskClick={onTaskClick}
              onTaskToggle={onTaskToggle}
            />
          ))}

          <CurrentTimeIndicator timezone={timezone} timeFormat={timeFormat} />
        </div>
      </div>
    </div>
  );
});

// ─── Time Gutter ──────────────────────────────────────────────────────

const TimeGutter = memo(function TimeGutter({ timeFormat }: { timeFormat: TimeFormat }) {
  return (
    <div
      className="sticky left-0 z-10 w-14 shrink-0 border-r border-[var(--border)] bg-[var(--surface)]"
      aria-hidden="true"
    >
      {HOURS.map((hour) => (
        <div
          key={hour}
          className="relative border-b border-[var(--border)]"
          style={{ height: HOUR_HEIGHT }}
        >
          {hour > 0 && (
            <span className="numeric absolute -top-2.5 right-2 text-[10px] text-[var(--muted-foreground)]">
              {formatHour(hour, timeFormat)}
            </span>
          )}
        </div>
      ))}
    </div>
  );
});

// ─── Column ───────────────────────────────────────────────────────────

interface DayColumnProps {
  column: TimeGridColumn;
  categories: Map<string, CalendarCategory>;
  timezone: string;
  timeFormat: TimeFormat;
  onTaskClick: (task: Task) => void;
  onTaskToggle: (task: Task) => void;
}

const DayColumn = memo(function DayColumn({
  column,
  categories,
  timezone,
  timeFormat,
  onTaskClick,
  onTaskToggle,
}: DayColumnProps) {
  const { date, timedEvents, tasks } = column;

  const { setNodeRef, isOver } = useDroppable({
    id: `day-column:${dateKey(date)}`,
    data: { type: 'day', date, timed: true } satisfies DropDay,
  });

  const segments = useMemo(
    () =>
      layoutSegments(
        timedEvents.flatMap((event) => segmentEventForDay(event, date, timezone) ?? []),
        MIN_BLOCK_MINUTES,
      ),
    [timedEvents, date, timezone],
  );
  const markers = useMemo(() => layoutMarkers(tasks, timezone), [tasks, timezone]);

  return (
    <div
      ref={setNodeRef}
      role="gridcell"
      className={cn(
        'relative min-w-0 flex-1 border-r border-[var(--border)]',
        isOver && 'bg-[var(--accent-soft)]',
      )}
      style={GRID_LINES}
    >
      <NewEventLayer date={date} timeFormat={timeFormat} />

      {segments.map((segment) => (
        <EventBlock
          key={occurrenceKey(segment.event)}
          segment={segment}
          day={date}
          categoryColor={categories.get(segment.event.categoryId)?.color}
        />
      ))}

      {markers.map(({ task, top }) => (
        <TaskMarker
          key={occurrenceKey(task)}
          task={task}
          topPx={top}
          categoryColor={categories.get(task.categoryId)?.color}
          onClick={onTaskClick}
          onToggle={onTaskToggle}
        />
      ))}
    </div>
  );
});

// ─── Tasks ────────────────────────────────────────────────────────────

const MARKER_HEIGHT = 20;

/**
 * Position task markers at their due time without letting them cover each other. Tasks
 * default to the end of the day, so several at the same time is the normal case.
 */
function layoutMarkers(tasks: Task[], timezone: string): { task: Task; top: number }[] {
  const markers = tasks
    .flatMap((task) =>
      task.dueAt
        ? [{ task, top: toPosition(minutesOfDay(toCalendarDate(task.dueAt, timezone))) }]
        : [],
    )
    .sort((a, b) => a.top - b.top);

  let top = 0;
  for (const marker of markers) {
    marker.top = Math.max(marker.top, top);
    top = marker.top + MARKER_HEIGHT;
  }
  // Push back up whatever ended up below the end of the day
  let bottom = GRID_HEIGHT;
  for (const marker of [...markers].reverse()) {
    marker.top = Math.max(0, Math.min(marker.top, bottom - MARKER_HEIGHT));
    bottom = marker.top;
  }
  return markers;
}

// ─── Creating events ──────────────────────────────────────────────────

/**
 * Lets an event be created anywhere in a day's free space.
 *
 * It is a single button per day rather than one per half hour: those came to over 300
 * tab stops in a week. The pointer picks the slot by position, the keyboard with the up
 * and down arrows.
 */
function NewEventLayer({ date, timeFormat }: { date: Date; timeFormat: TimeFormat }) {
  const [slot, setSlot] = useState(DEFAULT_SLOT);
  const [showSlot, setShowSlot] = useState(false);
  const [open, setOpen] = useState(false);
  const slotRef = useRef<HTMLDivElement>(null);

  const slotTime = addMinutes(startOfDay(date), slot);
  const slotAt = (e: React.MouseEvent<HTMLButtonElement>) => {
    const y = e.clientY - e.currentTarget.getBoundingClientRect().top;
    const index = Math.floor(y / SLOT_HEIGHT);
    return Math.min(Math.max(index * SLOT_MINUTES, 0), MINUTES_PER_DAY - SLOT_MINUTES);
  };

  const handleClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    // The slot decides what opens, so the trigger must not toggle on its own
    e.preventDefault();
    // A click without a pointer comes from the keyboard and keeps the chosen slot
    if (e.detail > 0) setSlot(slotAt(e));
    setOpen(true);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    const step = e.key === 'ArrowUp' ? -SLOT_MINUTES : SLOT_MINUTES;
    setSlot((s) => Math.min(Math.max(s + step, 0), MINUTES_PER_DAY - SLOT_MINUTES));
    setShowSlot(true);
  };

  return (
    <QuickCreatePopover
      open={open}
      onOpenChange={setOpen}
      defaultDate={date}
      defaultTime={slotTime}
      anchor={
        <div
          ref={slotRef}
          className={cn(
            'pointer-events-none absolute inset-x-0',
            (showSlot || open) && 'bg-[var(--accent-soft)]',
          )}
          style={{ top: toPosition(slot), height: SLOT_HEIGHT }}
        />
      }
    >
      <button
        type="button"
        className="absolute inset-0 h-full w-full cursor-default focus-visible:outline-offset-[-2px]"
        onPointerMove={(e) => {
          if (e.pointerType !== 'mouse' || open) return;
          setSlot(slotAt(e));
          setShowSlot(true);
        }}
        onPointerLeave={() => setShowSlot(false)}
        onFocus={(e) => {
          if (!e.currentTarget.matches(':focus-visible')) return;
          setShowSlot(true);
          slotRef.current?.scrollIntoView({ block: 'nearest' });
        }}
        onBlur={() => setShowSlot(false)}
        onKeyDown={handleKeyDown}
        onClick={handleClick}
        aria-label={`Create event at ${format(slotTime, timePattern(timeFormat))} on ${format(date, 'EEEE, MMMM d')}. Up and down arrows change the time.`}
      />
    </QuickCreatePopover>
  );
}

// ─── Current Time Indicator ───────────────────────────────────────────

/**
 * The now-line.
 *
 * This is the one element in the app that gets to be loud, and the accent
 * is reserved for it and for primary actions. A calendar is read against
 * the present moment, so the present moment is anchored by a live clock
 * set in the numeric face, sitting in the hour gutter where the rest of
 * the day's figures live.
 *
 * Label and position share one `Date` and one timezone — the user's, the
 * same basis the hour gutter and the event blocks use — so the chip cannot
 * disagree with the line it labels, and neither can drift from the grid.
 */
function CurrentTimeIndicator({
  timezone,
  timeFormat,
}: {
  timezone: string;
  timeFormat: TimeFormat;
}) {
  const [now, setNow] = useState(() => new Date());

  // Tick on the minute boundary, not on whatever second we happened to mount.
  // A plain 60s interval started at :50 would leave a minute-resolution clock
  // showing the previous minute for 50 of every 60 seconds.
  useEffect(() => {
    let interval: ReturnType<typeof setInterval> | undefined;
    const timeout = setTimeout(
      () => {
        setNow(new Date());
        interval = setInterval(() => setNow(new Date()), 60_000);
      },
      60_000 - (Date.now() % 60_000),
    );
    return () => {
      clearTimeout(timeout);
      if (interval) clearInterval(interval);
    };
  }, []);

  const local = toZonedTime(now, timezone);

  return (
    <div
      className="pointer-events-none absolute left-0 right-0 z-20"
      style={{ top: toPosition(minutesOfDay(local)) }}
      aria-hidden="true"
    >
      <div className="relative flex items-center">
        <span className="numeric absolute right-full mr-1 rounded-[var(--radius-sm)] bg-[var(--color-accent)] px-1 py-px text-[10px] leading-none text-[var(--primary-foreground)] shadow-[var(--shadow-sm)]">
          {format(local, timePattern(timeFormat))}
        </span>
        <div className="h-[2px] flex-1 bg-[var(--color-accent)]" />
      </div>
    </div>
  );
}
