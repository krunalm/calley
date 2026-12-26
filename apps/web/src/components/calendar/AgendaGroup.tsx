import { format } from 'date-fns';
import { Calendar, CheckCircle2, Circle, Clock, MapPin, Repeat } from 'lucide-react';
import { memo } from 'react';

import { Checkbox } from '@/components/ui/checkbox';
import { useDisplayPreferences } from '@/hooks/use-display-preferences';
import { useUserTimezone } from '@/hooks/use-user-timezone';
import { eventTimeLabel, timePattern, toCalendarDate } from '@/lib/calendar-dates';
import { isOptimistic, isSeries, occurrenceKey } from '@/lib/occurrence';
import { cn } from '@/lib/utils';

import type { CalendarCategory, Event, Task } from '@calley/shared';

// ─── AgendaEventItem ────────────────────────────────────────────────

interface AgendaEventItemProps {
  event: Event;
  /** The day it is listed under; an event over several days is listed under each. */
  day: Date;
  categoryColor?: string;
  onClick: (event: Event) => void;
}

export const AgendaEventItem = memo(function AgendaEventItem({
  event,
  day,
  categoryColor,
  onClick,
}: AgendaEventItemProps) {
  const timezone = useUserTimezone();
  const { timeFormat } = useDisplayPreferences();
  const color = event.color ?? categoryColor ?? 'var(--primary)';
  const timeLabel = eventTimeLabel(event, timezone, timeFormat, day);

  return (
    <button
      type="button"
      className="flex w-full items-start gap-3 rounded-[var(--radius)] p-3 text-left transition-colors hover:bg-[var(--accent-ui)]"
      style={{ borderLeft: `4px solid ${color}` }}
      onClick={() => onClick(event)}
      disabled={isOptimistic(event)}
      aria-label={`${event.title}, ${timeLabel}`}
    >
      <div className="mt-0.5 shrink-0">
        <Calendar className="h-4 w-4 text-[var(--muted-foreground)]" />
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="truncate font-medium">{event.title}</span>
          {isSeries(event) && (
            <Repeat
              className="h-3 w-3 shrink-0 text-[var(--muted-foreground)]"
              aria-label="Recurring"
            />
          )}
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--muted-foreground)]">
          <span className="flex items-center gap-1">
            <Clock className="h-3 w-3" />
            {timeLabel}
          </span>
          {event.location && (
            <span className="flex items-center gap-1">
              <MapPin className="h-3 w-3" />
              <span className="truncate">{event.location}</span>
            </span>
          )}
        </div>
      </div>
    </button>
  );
});

// ─── AgendaTaskItem ─────────────────────────────────────────────────

interface AgendaTaskItemProps {
  task: Task;
  categoryColor?: string;
  onToggle: (task: Task) => void;
  onClick: (task: Task) => void;
}

// Same mapping the task panel uses — a high-priority task should not be red
// in one list and a different red in another, nor low-priority blue here and
// green there.
const PRIORITY_COLORS: Record<string, string> = {
  high: 'text-[var(--color-danger)]',
  medium: 'text-[var(--color-warning)]',
  low: 'text-[var(--color-success)]',
  none: 'text-[var(--muted-foreground)]',
};

export const AgendaTaskItem = memo(function AgendaTaskItem({
  task,
  categoryColor,
  onToggle,
  onClick,
}: AgendaTaskItemProps) {
  const timezone = useUserTimezone();
  const { timeFormat } = useDisplayPreferences();
  const isPending = isOptimistic(task);
  const isDone = task.status === 'done';
  const color = categoryColor ?? 'var(--primary)';

  const timeLabel = task.dueAt
    ? format(toCalendarDate(task.dueAt, timezone), timePattern(timeFormat))
    : null;

  return (
    <div
      className={cn(
        'flex w-full items-start gap-3 rounded-[var(--radius)] p-3 transition-colors hover:bg-[var(--accent-ui)]',
        isDone && 'opacity-50',
      )}
      style={{ borderLeft: `4px solid ${color}` }}
    >
      <div className="mt-0.5 shrink-0">
        <Checkbox
          checked={isDone}
          onCheckedChange={() => onToggle(task)}
          disabled={isPending}
          className="h-4 w-4"
          aria-label={`Mark "${task.title}" as ${isDone ? 'incomplete' : 'complete'}`}
        />
      </div>
      <button
        type="button"
        className="min-w-0 flex-1 text-left"
        onClick={() => onClick(task)}
        disabled={isPending}
      >
        <div className="flex items-center gap-2">
          <span className={cn('truncate font-medium', isDone && 'line-through')}>{task.title}</span>
          {task.priority !== 'none' && (
            <span className={cn('shrink-0', PRIORITY_COLORS[task.priority])}>
              {isDone ? <CheckCircle2 className="h-3 w-3" /> : <Circle className="h-3 w-3" />}
            </span>
          )}
          {isSeries(task) && (
            <Repeat
              className="h-3 w-3 shrink-0 text-[var(--muted-foreground)]"
              aria-label="Recurring"
            />
          )}
        </div>
        {timeLabel && (
          <div className="mt-1 flex items-center gap-1 text-xs text-[var(--muted-foreground)]">
            <Clock className="h-3 w-3" />
            {timeLabel}
          </div>
        )}
      </button>
    </div>
  );
});

// ─── AgendaGroup ────────────────────────────────────────────────────

interface AgendaGroupProps {
  date: Date;
  events: Event[];
  tasks: Task[];
  categoryMap: Map<string, CalendarCategory>;
  isToday: boolean;
  /** Whether more items for this day may still be on their way. */
  isLoading: boolean;
  onEventClick: (event: Event) => void;
  onTaskClick: (task: Task) => void;
  onTaskToggle: (task: Task) => void;
}

export const AgendaGroup = memo(function AgendaGroup({
  date,
  events,
  tasks,
  categoryMap,
  isToday,
  isLoading,
  onEventClick,
  onTaskClick,
  onTaskToggle,
}: AgendaGroupProps) {
  const hasItems = events.length > 0 || tasks.length > 0;

  return (
    <div className="border-b border-[var(--border)]">
      {/* Date header */}
      <div
        className={cn(
          'sticky top-0 z-10 flex items-baseline gap-2 border-b border-[var(--border)] bg-[var(--background)] px-4 py-2',
          isToday && 'bg-[color-mix(in_srgb,var(--primary)_5%,transparent)]',
        )}
      >
        <span
          className={cn(
            'text-sm font-semibold',
            isToday ? 'text-[var(--primary)]' : 'text-[var(--foreground)]',
          )}
        >
          {format(date, 'EEEE')}
        </span>
        <span className="text-xs text-[var(--muted-foreground)]">
          {format(date, 'MMMM d, yyyy')}
        </span>
        {isToday && (
          <span className="rounded-full bg-[var(--primary)] px-2 py-0.5 text-[10px] font-medium text-[var(--primary-foreground)]">
            Today
          </span>
        )}
      </div>

      {/* Items */}
      <div className="px-4 py-2">
        {!hasItems && (
          <p className="py-2 text-center text-xs text-[var(--muted-foreground)]">
            {isLoading ? 'Loading…' : 'No events or tasks'}
          </p>
        )}

        {/* Events first, then tasks */}
        {events.map((event) => (
          <AgendaEventItem
            key={occurrenceKey(event)}
            event={event}
            day={date}
            categoryColor={categoryMap.get(event.categoryId)?.color}
            onClick={onEventClick}
          />
        ))}
        {tasks.map((task) => (
          <AgendaTaskItem
            key={occurrenceKey(task)}
            task={task}
            categoryColor={categoryMap.get(task.categoryId)?.color}
            onToggle={onTaskToggle}
            onClick={onTaskClick}
          />
        ))}
      </div>
    </div>
  );
});
