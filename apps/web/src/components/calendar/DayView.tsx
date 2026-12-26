import { addDays, format, isSameDay, startOfDay, subDays } from 'date-fns';
import { useMemo } from 'react';

import { useTaskActions } from '@/hooks/use-calendar-tasks';
import { useCategoryMap } from '@/hooks/use-categories';
import { useDayColumns } from '@/hooks/use-day-columns';
import { useToday } from '@/hooks/use-today';
import { useUserTimezone } from '@/hooks/use-user-timezone';
import { dayRange } from '@/lib/calendar-dates';
import { cn } from '@/lib/utils';
import { useCalendarStore } from '@/stores/calendar-store';

import { AllDayRow } from './AllDayRow';
import { CalendarLoadError } from './CalendarLoadError';
import { TimeGrid } from './TimeGrid';

export function DayView() {
  const currentDate = useCalendarStore((s) => s.currentDate);
  const timezone = useUserTimezone();
  const categories = useCategoryMap();
  const { openTask, toggleTask } = useTaskActions();
  const isToday = isSameDay(currentDate, useToday());

  const days = useMemo(() => [startOfDay(currentDate)], [currentDate]);
  // One day more on each side, so the neighbouring days are there when stepping to them
  const range = dayRange(subDays(days[0], 1), addDays(days[0], 1), timezone);
  const { columns, isLoading, isLoadingError, refetch } = useDayColumns(days, range);

  if (isLoading) return <DayViewSkeleton />;
  if (isLoadingError) return <CalendarLoadError onRetry={refetch} />;

  return (
    <div className="flex h-full flex-col" role="grid" aria-label="Calendar day view">
      {/* Day header */}
      <div className="flex shrink-0 border-b border-[var(--border)]" role="row">
        {/* Empty cell for time gutter alignment */}
        <div className="w-14 shrink-0 border-r border-[var(--border)]" />

        <div className="flex flex-1 items-center gap-3 px-4 py-3" role="columnheader">
          <div
            className={cn(
              'flex h-12 w-12 items-center justify-center rounded-full text-xl font-semibold',
              isToday && 'bg-[var(--primary)] text-[var(--primary-foreground)]',
            )}
            aria-current={isToday ? 'date' : undefined}
          >
            {format(currentDate, 'd')}
          </div>
          <div className="flex flex-col">
            <span
              className={cn(
                'text-sm font-semibold uppercase tracking-wider',
                isToday ? 'text-[var(--primary)]' : 'text-[var(--muted-foreground)]',
              )}
            >
              {format(currentDate, 'EEEE')}
            </span>
            <span className="text-xs text-[var(--muted-foreground)]">
              {format(currentDate, 'MMMM yyyy')}
            </span>
          </div>
        </div>
      </div>

      <AllDayRow columns={columns} categories={categories} />

      {/* Time grid — single column gets full width for detailed event blocks */}
      <TimeGrid
        columns={columns}
        categories={categories}
        onTaskClick={openTask}
        onTaskToggle={toggleTask}
      />
    </div>
  );
}

// ─── Skeleton ─────────────────────────────────────────────────────────

function DayViewSkeleton() {
  return (
    <div className="flex h-full flex-col">
      {/* Header skeleton */}
      <div className="flex shrink-0 border-b border-[var(--border)]">
        <div className="w-14 shrink-0 border-r border-[var(--border)]" />
        <div className="flex items-center gap-3 px-4 py-3">
          <div className="h-12 w-12 animate-pulse rounded-full bg-[var(--muted)]" />
          <div className="flex flex-col gap-1">
            <div className="h-4 w-20 animate-pulse rounded bg-[var(--muted)]" />
            <div className="h-3 w-16 animate-pulse rounded bg-[var(--muted)]" />
          </div>
        </div>
      </div>

      {/* Time grid skeleton */}
      <div className="flex flex-1 overflow-hidden">
        <div className="w-14 shrink-0 border-r border-[var(--border)]">
          {Array.from({ length: 12 }).map((_, i) => (
            <div key={i} className="h-24 border-b border-[var(--border)]" />
          ))}
        </div>
        <div className="flex-1">
          {Array.from({ length: 12 }).map((_, i) => (
            <div key={i} className="h-24 border-b border-[var(--border)]" />
          ))}
        </div>
      </div>
    </div>
  );
}
