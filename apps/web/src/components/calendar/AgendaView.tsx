import { useVirtualizer } from '@tanstack/react-virtual';
import { addDays, eachDayOfInterval, format, isSameDay, subDays } from 'date-fns';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { calendarTaskFilter, useTaskActions } from '@/hooks/use-calendar-tasks';
import { useCategoryMap } from '@/hooks/use-categories';
import { useEventsByDate } from '@/hooks/use-events';
import { useTasksByDate } from '@/hooks/use-tasks';
import { useToday } from '@/hooks/use-today';
import { useUserTimezone } from '@/hooks/use-user-timezone';
import { dateKey, dayRange } from '@/lib/calendar-dates';
import { useCalendarStore } from '@/stores/calendar-store';
import { useUIStore } from '@/stores/ui-store';

import { AgendaGroup } from './AgendaGroup';
import { CalendarLoadError } from './CalendarLoadError';

import type { Event, Task } from '@calley/shared';

/** Number of days to load in each direction from the current date */
const DAYS_BACK = 7;
const DAYS_FORWARD = 30;
const LOAD_MORE_DAYS = 30;

/** Scrolling stops loading here: the API lists at most 400 days at a time. */
const MAX_DAYS_FORWARD = 390;

const NO_EVENTS: Event[] = [];
const NO_TASKS: Task[] = [];

export function AgendaView() {
  const currentDate = useCalendarStore((s) => s.currentDate);
  const setDate = useCalendarStore((s) => s.setDate);
  const openEventDrawer = useUIStore((s) => s.openEventDrawer);
  const timezone = useUserTimezone();
  const categories = useCategoryMap();
  const { openTask, toggleTask } = useTaskActions();
  const today = useToday();

  // How far scrolling has loaded, starting over when another date is chosen
  const [loaded, setLoaded] = useState({ from: currentDate, daysForward: DAYS_FORWARD });
  if (loaded.from !== currentDate) setLoaded({ from: currentDate, daysForward: DAYS_FORWARD });
  const { daysForward } = loaded;

  const days = useMemo(
    () =>
      eachDayOfInterval({
        start: subDays(currentDate, DAYS_BACK),
        end: addDays(currentDate, daysForward),
      }),
    [currentDate, daysForward],
  );
  const lastDay = days[days.length - 1];

  const range = dayRange(days[0], lastDay, timezone);
  const { eventsByDate, isLoading, isLoadingError, isPlaceholderData, refetch } = useEventsByDate(
    range.start,
    range.end,
  );
  const { tasksByDate } = useTasksByDate(calendarTaskFilter(range));

  // Each row is one day
  const rows = useMemo(
    () =>
      days.map((date) => {
        const key = dateKey(date);
        return {
          date,
          key,
          events: eventsByDate.get(key) ?? NO_EVENTS,
          tasks: tasksByDate.get(key) ?? NO_TASKS,
        };
      }),
    [days, eventsByDate, tasksByDate],
  );

  // Virtual scrolling
  const parentRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => parentRef.current,
    getItemKey: (index) => rows[index].key,
    estimateSize: (index) => {
      const row = rows[index];
      const itemCount = row.events.length + row.tasks.length;
      if (itemCount === 0) return 72; // empty day: header + "no items"
      return 52 + itemCount * 56; // header + items
    },
    overscan: 5,
  });

  // Bring the chosen date to the top — right away, and again once its events have
  // arrived and changed the height of the days above it.
  const settledDate = useRef<Date | null>(null);
  useEffect(() => {
    if (isLoading || settledDate.current === currentDate) return;
    virtualizer.scrollToIndex(DAYS_BACK, { align: 'start' });
    if (!isPlaceholderData) settledDate.current = currentDate;
  }, [currentDate, isLoading, isPlaceholderData, virtualizer]);

  // Infinite scroll: load more days when scrolling near the bottom, one batch at a time
  const handleScroll = () => {
    const el = parentRef.current;
    if (!el || isPlaceholderData || daysForward >= MAX_DAYS_FORWARD) return;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 400) {
      setLoaded({
        from: currentDate,
        daysForward: Math.min(daysForward + LOAD_MORE_DAYS, MAX_DAYS_FORWARD),
      });
    }
  };

  const openEvent = useCallback(
    (event: Event) => openEventDrawer({ eventId: event.id, instanceDate: event.instanceDate }),
    [openEventDrawer],
  );

  if (isLoading) return <AgendaViewSkeleton />;
  if (isLoadingError) return <CalendarLoadError onRetry={refetch} />;

  return (
    <div
      ref={parentRef}
      className="h-full overflow-auto"
      onScroll={handleScroll}
      role="list"
      aria-label="Agenda view"
    >
      <div
        className="relative w-full"
        style={{ height: `${virtualizer.getTotalSize()}px` }}
        role="presentation"
      >
        {virtualizer.getVirtualItems().map((virtualRow) => {
          const row = rows[virtualRow.index];
          return (
            <div
              key={row.key}
              data-index={virtualRow.index}
              ref={virtualizer.measureElement}
              className="absolute left-0 top-0 w-full"
              style={{ transform: `translateY(${virtualRow.start}px)` }}
              role="listitem"
            >
              <AgendaGroup
                date={row.date}
                events={row.events}
                tasks={row.tasks}
                categoryMap={categories}
                isToday={isSameDay(row.date, today)}
                isLoading={isPlaceholderData}
                onEventClick={openEvent}
                onTaskClick={openTask}
                onTaskToggle={toggleTask}
              />
            </div>
          );
        })}
      </div>
      {daysForward >= MAX_DAYS_FORWARD && (
        <div className="flex justify-center p-4" role="listitem">
          <Button variant="outline" onClick={() => setDate(lastDay)}>
            Continue from {format(lastDay, 'MMMM d, yyyy')}
          </Button>
        </div>
      )}
    </div>
  );
}

// ─── Skeleton ───────────────────────────────────────────────────────

function AgendaViewSkeleton() {
  return (
    <div className="h-full overflow-auto">
      {Array.from({ length: 7 }).map((_, i) => (
        <div key={i} className="border-b border-[var(--border)]">
          <div className="flex items-center gap-2 border-b border-[var(--border)] bg-[var(--background)] px-4 py-2">
            <div className="h-4 w-20 animate-pulse rounded bg-[var(--muted)]" />
            <div className="h-3 w-28 animate-pulse rounded bg-[var(--muted)]" />
          </div>
          <div className="space-y-2 px-4 py-2">
            {Array.from({ length: 2 }).map((_, j) => (
              <div key={j} className="flex items-start gap-3 rounded-[var(--radius)] p-3">
                <div className="h-4 w-4 animate-pulse rounded bg-[var(--muted)]" />
                <div className="flex-1 space-y-2">
                  <div className="h-4 w-40 animate-pulse rounded bg-[var(--muted)]" />
                  <div className="h-3 w-24 animate-pulse rounded bg-[var(--muted)]" />
                </div>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
