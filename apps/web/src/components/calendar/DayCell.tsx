import { useDroppable } from '@dnd-kit/core';
import { format } from 'date-fns';
import { memo, useState } from 'react';

import { QuickCreatePopover } from '@/components/events/QuickCreatePopover';
import { dateKey } from '@/lib/calendar-dates';
import { occurrenceKey } from '@/lib/occurrence';
import { cn } from '@/lib/utils';
import { useCalendarStore } from '@/stores/calendar-store';

import { EventPill } from './EventPill';
import { MoreIndicator } from './MoreIndicator';
import { TaskPill } from './TaskPill';

import type { DropDay } from '@/lib/calendar-dnd';
import type { CalendarCategory, Event, Task } from '@calley/shared';

const MAX_VISIBLE_ITEMS = 3;

interface DayCellProps {
  date: Date;
  isToday: boolean;
  isCurrentMonth: boolean;
  events: Event[];
  tasks: Task[];
  categories: Map<string, CalendarCategory>;
  onTaskToggle: (task: Task) => void;
  onTaskClick: (task: Task) => void;
}

export const DayCell = memo(function DayCell({
  date,
  isToday,
  isCurrentMonth,
  events,
  tasks,
  categories,
  onTaskToggle,
  onTaskClick,
}: DayCellProps) {
  const setDate = useCalendarStore((s) => s.setDate);
  const setView = useCalendarStore((s) => s.setView);
  const [quickCreateOpen, setQuickCreateOpen] = useState(false);

  const { setNodeRef, isOver } = useDroppable({
    id: `day-cell:${dateKey(date)}`,
    data: { type: 'day', date, timed: false } satisfies DropDay,
  });

  const visibleEvents = events.slice(0, MAX_VISIBLE_ITEMS);
  const visibleTasks = tasks.slice(0, MAX_VISIBLE_ITEMS - visibleEvents.length);
  const overflowCount = events.length + tasks.length - visibleEvents.length - visibleTasks.length;

  const openDay = () => {
    setDate(date);
    setView('day');
  };

  return (
    <div
      ref={setNodeRef}
      className={cn(
        'flex min-h-[100px] min-w-0 flex-col border-b border-r border-[var(--border)] p-1 sm:min-h-[120px]',
        !isCurrentMonth && 'bg-[var(--muted)]/30',
        isOver && 'bg-[var(--accent-soft)]',
      )}
      role="gridcell"
      aria-label={format(date, 'EEEE, MMMM d, yyyy')}
    >
      {/* Date number */}
      <button
        type="button"
        onClick={openDay}
        className={cn(
          'numeric hit-target-row mb-0.5 flex h-6 w-6 items-center justify-center self-end rounded-full text-xs transition-colors duration-[var(--duration-fast)] hover:bg-[var(--accent-ui)]',
          !isCurrentMonth && 'text-[var(--muted-foreground)]',
          isToday &&
            'bg-[var(--primary)] text-[var(--primary-foreground)] hover:bg-[var(--color-accent-hover)]',
        )}
        aria-current={isToday ? 'date' : undefined}
      >
        {format(date, 'd')}
      </button>

      {/* Items */}
      <div className="flex min-w-0 flex-col gap-0.5">
        {visibleEvents.map((event) => (
          <EventPill
            key={occurrenceKey(event)}
            event={event}
            day={date}
            categoryColor={categories.get(event.categoryId)?.color}
          />
        ))}

        {visibleTasks.map((task) => (
          <TaskPill
            key={occurrenceKey(task)}
            task={task}
            categoryColor={categories.get(task.categoryId)?.color}
            onToggle={onTaskToggle}
            onClick={onTaskClick}
          />
        ))}

        {overflowCount > 0 && <MoreIndicator count={overflowCount} onClick={openDay} />}
      </div>

      {/* Whatever space is left creates an event, on busy days too */}
      <QuickCreatePopover
        open={quickCreateOpen}
        onOpenChange={setQuickCreateOpen}
        defaultDate={date}
      >
        <button
          type="button"
          className="min-h-2 w-full flex-1 cursor-default rounded-[var(--radius-sm)]"
          aria-label={`Create event on ${format(date, 'MMMM d')}`}
        />
      </QuickCreatePopover>
    </div>
  );
});
