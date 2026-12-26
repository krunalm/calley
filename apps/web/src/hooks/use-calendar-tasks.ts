import { useCallback } from 'react';

import { useToggleTask } from '@/hooks/use-task-mutations';
import { useUIStore } from '@/stores/ui-store';

import type { TaskFilter } from '@/types/filters';
import type { Task } from '@calley/shared';

/**
 * Only unfinished tasks are shown on the calendar: completed ones keep their place in
 * the task panel, where they are expected, without burying the days' remaining work.
 */
const CALENDAR_TASK_STATUSES = ['todo', 'in_progress'];

/** Filter for the tasks shown on the calendar between two instants. */
export function calendarTaskFilter(range: { start: string; end: string }): TaskFilter {
  return { dueStart: range.start, dueEnd: range.end, status: CALENDAR_TASK_STATUSES };
}

/** Opening and ticking off a task, aimed at the occurrence that was clicked. */
export function useTaskActions() {
  const openTaskDrawer = useUIStore((s) => s.openTaskDrawer);
  const { mutate: toggleTask } = useToggleTask();

  const openTask = useCallback(
    (task: Task) => openTaskDrawer({ taskId: task.id, instanceDate: task.instanceDate }),
    [openTaskDrawer],
  );
  const toggle = useCallback(
    (task: Task) => toggleTask({ taskId: task.id, instanceDate: task.instanceDate }),
    [toggleTask],
  );

  return { openTask, toggleTask: toggle };
}
