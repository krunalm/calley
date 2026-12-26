import { useMemo } from 'react';

import { calendarTaskFilter } from '@/hooks/use-calendar-tasks';
import { useEventsByDate } from '@/hooks/use-events';
import { useTasksByDate } from '@/hooks/use-tasks';
import { dateKey } from '@/lib/calendar-dates';

import type { Event, Task } from '@calley/shared';

export interface DayColumnData {
  date: Date;
  allDayEvents: Event[];
  timedEvents: Event[];
  tasks: Task[];
}

/** Everything the week and day views show, split up by day. */
export function useDayColumns(days: Date[], range: { start: string; end: string }) {
  const { eventsByDate, isLoading, isLoadingError, refetch } = useEventsByDate(
    range.start,
    range.end,
  );
  const { tasksByDate } = useTasksByDate(calendarTaskFilter(range));

  const columns = useMemo(
    () =>
      days.map((date): DayColumnData => {
        const key = dateKey(date);
        const events = eventsByDate.get(key) ?? [];
        return {
          date,
          allDayEvents: events.filter((e) => e.isAllDay),
          timedEvents: events.filter((e) => !e.isAllDay),
          tasks: tasksByDate.get(key) ?? [],
        };
      }),
    [days, eventsByDate, tasksByDate],
  );

  return { columns, isLoading, isLoadingError, refetch };
}
