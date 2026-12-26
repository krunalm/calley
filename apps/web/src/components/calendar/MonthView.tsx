import {
  addMonths,
  eachDayOfInterval,
  endOfMonth,
  endOfWeek,
  format,
  isSameDay,
  isSameMonth,
  startOfMonth,
  startOfWeek,
  subMonths,
} from 'date-fns';
import { motion, useReducedMotion } from 'framer-motion';
import { useMemo } from 'react';

import { calendarTaskFilter, useTaskActions } from '@/hooks/use-calendar-tasks';
import { useCategoryMap } from '@/hooks/use-categories';
import { useDisplayPreferences } from '@/hooks/use-display-preferences';
import { useEventsByDate } from '@/hooks/use-events';
import { useTasksByDate } from '@/hooks/use-tasks';
import { useToday } from '@/hooks/use-today';
import { useUserTimezone } from '@/hooks/use-user-timezone';
import { dateKey, dayRange } from '@/lib/calendar-dates';
import { staggerContainer, staggerItem } from '@/lib/motion';
import { useCalendarStore } from '@/stores/calendar-store';

import { CalendarLoadError } from './CalendarLoadError';
import { DayCell } from './DayCell';

import type { Event, Task } from '@calley/shared';

// Stable, so that a memoised cell without items stays untouched
const NO_EVENTS: Event[] = [];
const NO_TASKS: Task[] = [];

export function MonthView() {
  const currentDate = useCalendarStore((s) => s.currentDate);
  const timezone = useUserTimezone();
  const { weekStartsOn } = useDisplayPreferences();
  const categories = useCategoryMap();
  const { openTask, toggleTask } = useTaskActions();
  const today = useToday();
  const prefersReducedMotion = useReducedMotion();

  // The grid covers whole weeks, so the month's first and last carry spill-over days
  const monthKey = startOfMonth(currentDate).getTime();
  const days = useMemo(
    () =>
      eachDayOfInterval({
        start: startOfWeek(monthKey, { weekStartsOn }),
        end: endOfWeek(endOfMonth(monthKey), { weekStartsOn }),
      }),
    [monthKey, weekStartsOn],
  );
  const weeks = Array.from({ length: days.length / 7 }, (_, i) => days.slice(i * 7, i * 7 + 7));
  const dayNames = weeks[0].map((day) => format(day, 'EEE'));

  // The months before and after too, so they are there when stepping to them
  const range = dayRange(subMonths(days[0], 1), addMonths(days[days.length - 1], 1), timezone);
  const { eventsByDate, isLoading, isLoadingError, refetch } = useEventsByDate(
    range.start,
    range.end,
  );
  const { tasksByDate } = useTasksByDate(calendarTaskFilter(range));

  if (isLoading) return <MonthViewSkeleton dayNames={dayNames} />;
  if (isLoadingError) return <CalendarLoadError onRetry={refetch} />;

  return (
    <div className="flex h-full flex-col" role="grid" aria-label="Calendar month view">
      {/* Day headers */}
      <div className="grid grid-cols-7 border-b border-[var(--border)]" role="row">
        {dayNames.map((name) => (
          <div
            key={name}
            className="border-r border-[var(--border)] px-2 py-1.5 text-center text-xs font-semibold text-[var(--muted-foreground)]"
            role="columnheader"
          >
            <span className="hidden sm:inline">{name}</span>
            <span className="sm:hidden">{name.charAt(0)}</span>
          </div>
        ))}
      </div>

      {/* Grid with staggered reveal */}
      <motion.div
        className="flex flex-1 flex-col"
        variants={prefersReducedMotion ? undefined : staggerContainer}
        initial={prefersReducedMotion ? false : 'initial'}
        animate="animate"
      >
        {weeks.map((week, weekIdx) => (
          <motion.div
            key={weekIdx}
            className="grid flex-1 grid-cols-7"
            role="row"
            variants={prefersReducedMotion ? undefined : staggerItem}
          >
            {week.map((day) => {
              const key = dateKey(day);
              return (
                <DayCell
                  key={key}
                  date={day}
                  isToday={isSameDay(day, today)}
                  isCurrentMonth={isSameMonth(day, currentDate)}
                  events={eventsByDate.get(key) ?? NO_EVENTS}
                  tasks={tasksByDate.get(key) ?? NO_TASKS}
                  categories={categories}
                  onTaskClick={openTask}
                  onTaskToggle={toggleTask}
                />
              );
            })}
          </motion.div>
        ))}
      </motion.div>
    </div>
  );
}

function MonthViewSkeleton({ dayNames }: { dayNames: string[] }) {
  return (
    <div className="flex h-full flex-col">
      {/* Day headers skeleton */}
      <div className="grid grid-cols-7 border-b border-[var(--border)]">
        {dayNames.map((day) => (
          <div
            key={day}
            className="border-r border-[var(--border)] px-2 py-1.5 text-center text-xs font-semibold text-[var(--muted-foreground)]"
          >
            {day}
          </div>
        ))}
      </div>
      {/* Grid skeleton */}
      <div className="flex flex-1 flex-col">
        {Array.from({ length: 6 }).map((_, weekIdx) => (
          <div key={weekIdx} className="grid flex-1 grid-cols-7">
            {Array.from({ length: 7 }).map((_, dayIdx) => (
              <div
                key={dayIdx}
                className="min-h-[100px] animate-pulse border-b border-r border-[var(--border)] p-1 sm:min-h-[120px]"
              >
                <div className="mb-1 h-4 w-4 self-end rounded-full bg-[var(--muted)]" />
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
