import { useDraggable } from '@dnd-kit/core';
import { differenceInCalendarDays, format } from 'date-fns';
import { Repeat } from 'lucide-react';
import { memo } from 'react';

import { Checkbox } from '@/components/ui/checkbox';
import { useTaskActions } from '@/hooks/use-calendar-tasks';
import { useCategoryMap } from '@/hooks/use-categories';
import { useToday } from '@/hooks/use-today';
import { useUserTimezone } from '@/hooks/use-user-timezone';
import { toCalendarDate } from '@/lib/calendar-dates';
import { pointerListeners } from '@/lib/calendar-dnd';
import { isOptimistic, isSeries } from '@/lib/occurrence';

import type { DragItem } from '@/lib/calendar-dnd';
import type { Task } from '@calley/shared';

const PRIORITY_COLORS: Record<string, string> = {
  high: 'var(--color-danger)',
  medium: 'var(--color-warning)',
  low: 'var(--color-success)',
  none: 'transparent',
};

interface TaskItemProps {
  task: Task;
  isSelecting?: boolean;
  isSelected?: boolean;
  onToggleSelect?: (taskId: string) => void;
}

export const TaskItem = memo(function TaskItem({
  task,
  isSelecting,
  isSelected,
  onToggleSelect,
}: TaskItemProps) {
  const { openTask, toggleTask } = useTaskActions();
  const timezone = useUserTimezone();
  const today = useToday();
  const category = useCategoryMap().get(task.categoryId);

  const isPending = isOptimistic(task);
  const isDone = task.status === 'done';

  // Can be dropped on a day of the calendar to schedule it
  const { listeners, setNodeRef, isDragging } = useDraggable({
    id: `schedule:${task.id}`,
    data: { type: 'task-to-calendar', task } satisfies DragItem,
    disabled: isSelecting || isPending,
  });

  const handleToggle = () => {
    if (isSelecting) onToggleSelect?.(task.id);
    else toggleTask(task);
  };
  const handleClick = () => {
    if (isSelecting) onToggleSelect?.(task.id);
    else openTask(task);
  };

  const due = task.dueAt ? toCalendarDate(task.dueAt, timezone) : null;
  const daysAway = due ? differenceInCalendarDays(due, today) : 0;
  const isOverdue = !isDone && daysAway < 0;

  return (
    <div
      ref={setNodeRef}
      className={`group flex items-start gap-2.5 rounded-[var(--radius)] px-2 py-1.5 transition-colors hover:bg-[var(--accent-ui)] ${
        isSelected ? 'bg-[var(--accent-soft)]' : ''
      } ${isDragging ? 'opacity-40' : ''}`}
      {...pointerListeners(listeners)}
    >
      {/* Category color stripe */}
      <div
        className="mt-1 h-4 w-1 shrink-0 rounded-full"
        style={{ backgroundColor: category?.color ?? '#94a3b8' }}
        aria-hidden="true"
      />

      {/* Checkbox: in select mode it toggles selection; otherwise toggles completion */}
      <Checkbox
        checked={isSelecting ? (isSelected ?? false) : isDone}
        onCheckedChange={handleToggle}
        aria-label={
          isSelecting
            ? `Select "${task.title}"`
            : `Mark "${task.title}" as ${isDone ? 'incomplete' : 'complete'}`
        }
        disabled={isPending}
        className="mt-0.5 shrink-0"
      />

      {/* Content */}
      <button
        type="button"
        className="min-w-0 flex-1 text-left"
        onClick={handleClick}
        disabled={isPending}
        aria-label={isSelecting ? `Select task: ${task.title}` : `Edit task: ${task.title}`}
      >
        <div className="flex items-center gap-1.5">
          {/* Priority indicator */}
          {task.priority !== 'none' && (
            <span
              className="inline-block h-2 w-2 shrink-0 rounded-full"
              style={{ backgroundColor: PRIORITY_COLORS[task.priority] }}
              title={`${task.priority} priority`}
              aria-label={`${task.priority} priority`}
            />
          )}

          {/* Title — smooth transition for strikethrough + fade on check-off */}
          <span
            className={`truncate text-sm transition-all duration-300 ${
              isDone
                ? 'text-[var(--muted-foreground)] line-through opacity-60'
                : 'text-[var(--foreground)]'
            }`}
          >
            {task.title}
          </span>

          {/* Recurring indicator */}
          {isSeries(task) && (
            <Repeat
              className="h-3 w-3 shrink-0 text-[var(--muted-foreground)]"
              aria-label="Recurring task"
            />
          )}
        </div>

        {/* Due date badge */}
        {due && (
          <span
            className={`tabular mt-0.5 inline-block text-xs ${
              isOverdue
                ? 'font-medium text-[var(--color-danger)]'
                : 'text-[var(--muted-foreground)]'
            }`}
          >
            {daysAway === 0 ? 'Today' : format(due, 'MMM d')}
          </span>
        )}
      </button>
    </div>
  );
});
