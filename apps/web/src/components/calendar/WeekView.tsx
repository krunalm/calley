import {
  addWeeks,
  eachDayOfInterval,
  endOfWeek,
  format,
  isSameDay,
  startOfWeek,
  subWeeks,
} from 'date-fns';
import { useMemo } from 'react';

import { useTaskActions } from '@/hooks/use-calendar-tasks';
import { useCategoryMap } from '@/hooks/use-categories';
import { useDayColumns } from '@/hooks/use-day-columns';
import { useDisplayPreferences } from '@/hooks/use-display-preferences';
import { useToday } from '@/hooks/use-today';
import { useUserTimezone } from '@/hooks/use-user-timezone';
import { dayRange } from '@/lib/calendar-dates';
import { cn } from '@/lib/utils';
import { useCalendarStore } from '@/stores/calendar-store';

import { AllDayRow } from './AllDayRow';
import { CalendarLoadError } from './CalendarLoadError';
import { TimeGrid } from './TimeGrid';

export function WeekView() {
  const currentDate = useCalendarStore((s) => s.currentDate);
  const timezone = useUserTimezone();
  const { weekStartsOn } = useDisplayPreferences();
  const categories = useCategoryMap();
  const { openTask, toggleTask } = useTaskActions();

  const days = useMemo(
    () =>
      eachDayOfInterval({
        start: startOfWeek(currentDate, { weekStartsOn }),
        end: endOfWeek(currentDate, { weekStartsOn }),
      }),
    [currentDate, weekStartsOn],
  );

  // The weeks before and after too, so they are there when stepping to them
  const range = dayRange(subWeeks(days[0], 1), addWeeks(days[6], 1), timezone);
  const { columns, isLoading, isLoadingError, refetch } = useDayColumns(days, range);

  if (isLoading) return <WeekViewSkeleton />;
  if (isLoadingError) return <CalendarLoadError onRetry={refetch} />;

  return (
    <div className="flex h-full flex-col" role="grid" aria-label="Calendar week view">
      <WeekHeader days={days} />
      <AllDayRow columns={columns} categories={categories} />
      <TimeGrid
        columns={columns}
        categories={categories}
        onTaskClick={openTask}
        onTaskToggle={toggleTask}
      />
    </div>
  );
}

// ─── Week Header ──────────────────────────────────────────────────────

function WeekHeader({ days }: { days: Date[] }) {
  const setDate = useCalendarStore((s) => s.setDate);
  const setView = useCalendarStore((s) => s.setView);
  const todayDate = useToday();

  return (
    <div className="flex shrink-0 border-b border-[var(--border)]" role="row">
      {/* Empty cell for time gutter alignment */}
      <div className="w-14 shrink-0 border-r border-[var(--border)]" />

      {/* Day columns */}
      {days.map((day) => {
        const today = isSameDay(day, todayDate);
        return (
          <div
            key={day.toISOString()}
            className="flex flex-1 flex-col items-center border-r border-[var(--border)] py-2"
            role="columnheader"
          >
            <span
              className={cn(
                'text-[10px] font-semibold uppercase tracking-wider',
                today ? 'text-[var(--primary)]' : 'text-[var(--muted-foreground)]',
              )}
            >
              {format(day, 'EEE')}
            </span>
            <button
              type="button"
              onClick={() => {
                setDate(day);
                setView('day');
              }}
              className={cn(
                'mt-0.5 flex h-8 w-8 items-center justify-center rounded-full text-sm font-medium transition-colors hover:bg-[var(--accent-ui)]/10',
                today &&
                  'bg-[var(--primary)] text-[var(--primary-foreground)] hover:bg-[var(--color-accent-hover)]',
              )}
              aria-current={today ? 'date' : undefined}
              aria-label={format(day, 'EEEE, MMMM d, yyyy')}
            >
              {format(day, 'd')}
            </button>
          </div>
        );
      })}
    </div>
  );
}

// ─── Skeleton ─────────────────────────────────────────────────────────

function WeekViewSkeleton() {
  return (
    <div className="flex h-full flex-col">
      {/* Header skeleton */}
      <div className="flex shrink-0 border-b border-[var(--border)]">
        <div className="w-14 shrink-0 border-r border-[var(--border)]" />
        {Array.from({ length: 7 }).map((_, i) => (
          <div
            key={i}
            className="flex flex-1 flex-col items-center border-r border-[var(--border)] py-2"
          >
            <div className="h-3 w-6 animate-pulse rounded bg-[var(--muted)]" />
            <div className="mt-1 h-8 w-8 animate-pulse rounded-full bg-[var(--muted)]" />
          </div>
        ))}
      </div>

      {/* Time grid skeleton */}
      <div className="flex flex-1 overflow-hidden">
        <div className="w-14 shrink-0 border-r border-[var(--border)]">
          {Array.from({ length: 12 }).map((_, i) => (
            <div key={i} className="h-24 border-b border-[var(--border)]" />
          ))}
        </div>
        <div className="flex flex-1">
          {Array.from({ length: 7 }).map((_, i) => (
            <div key={i} className="flex-1 border-r border-[var(--border)]">
              {Array.from({ length: 12 }).map((_, j) => (
                <div key={j} className="h-24 border-b border-[var(--border)]" />
              ))}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
