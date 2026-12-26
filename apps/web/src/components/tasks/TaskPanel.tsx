import { useDndMonitor } from '@dnd-kit/core';
import { arrayMove } from '@dnd-kit/sortable';
import { CheckSquare, ListChecks, Plus, Trash2, X } from 'lucide-react';
import { useCallback, useMemo, useState } from 'react';

import { CalendarLoadError } from '@/components/calendar/CalendarLoadError';
import { TaskPanelSkeleton } from '@/components/skeletons/CalendarSkeletons';
import { announce } from '@/components/ui/aria-live-region';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  useBulkCompleteTasks,
  useBulkDeleteTasks,
  useReorderTasks,
} from '@/hooks/use-task-mutations';
import { useGroupedTasks } from '@/hooks/use-tasks';
import { useCalendarStore } from '@/stores/calendar-store';
import { useTaskSelectionStore } from '@/stores/task-selection-store';
import { useUIStore } from '@/stores/ui-store';

import { TaskFilter } from './TaskFilter';
import { TaskGroup } from './TaskGroup';

import type { DragItem } from '@/lib/calendar-dnd';
import type { TaskFilter as TaskFilterType } from '@/types/filters';
import type { Task } from '@calley/shared';
import type { DragEndEvent } from '@dnd-kit/core';

export function TaskPanel() {
  const isOpen = useCalendarStore((s) => s.isTaskPanelOpen);
  const toggleTaskPanel = useCalendarStore((s) => s.toggleTaskPanel);
  const openTaskDrawer = useUIStore((s) => s.openTaskDrawer);

  const [showCompleted, setShowCompleted] = useState(false);
  const [priorityFilter, setPriorityFilter] = useState('all');

  // Selection state
  const isSelecting = useTaskSelectionStore((s) => s.isSelecting);
  const selectedIds = useTaskSelectionStore((s) => s.selectedIds);
  const toggleSelecting = useTaskSelectionStore((s) => s.toggleSelecting);
  const exitSelecting = useTaskSelectionStore((s) => s.exitSelecting);
  const toggleTaskSelect = useTaskSelectionStore((s) => s.toggleTask);
  const selectAll = useTaskSelectionStore((s) => s.selectAll);
  const clearSelection = useTaskSelectionStore((s) => s.clearSelection);

  // Bulk confirm delete dialog
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);

  // Mutations
  const reorderTasks = useReorderTasks();
  const bulkComplete = useBulkCompleteTasks();
  const bulkDelete = useBulkDeleteTasks();

  // Build filters
  const filters = useMemo<TaskFilterType>(() => {
    const f: TaskFilterType = { sort: 'sort_order' };
    if (priorityFilter !== 'all') {
      f.priority = [priorityFilter];
    }
    return f;
  }, [priorityFilter]);

  const { grouped, isLoading, isLoadingError, refetch } = useGroupedTasks(filters);

  // Everything that can be selected: what is on screen, so that a bulk action never
  // reaches a task that a filter has hidden since it was ticked
  const allTaskIds = useMemo(
    () => [
      ...grouped.overdue.map((t) => t.id),
      ...grouped.today.map((t) => t.id),
      ...grouped.upcoming.map((t) => t.id),
      ...grouped.noDate.map((t) => t.id),
      ...(showCompleted ? grouped.completed.map((t) => t.id) : []),
    ],
    [grouped, showCompleted],
  );
  const selected = useMemo(
    () => new Set(allTaskIds.filter((id) => selectedIds.has(id))),
    [allTaskIds, selectedIds],
  );
  const allSelected = allTaskIds.length > 0 && selected.size === allTaskIds.length;

  const handleNewTask = useCallback(() => {
    openTaskDrawer();
  }, [openTaskDrawer]);

  // ─── Reordering ─────────────────────────────────────────────────

  const { mutate: saveOrder } = reorderTasks;
  /** Put a task where another one of its group is now. */
  const moveTask = useCallback(
    (taskId: string, toIndexIn: (group: Task[], from: number) => number) => {
      const group = [grouped.today, grouped.noDate].find((g) => g.some((t) => t.id === taskId));
      if (!group) return;
      const from = group.findIndex((t) => t.id === taskId);
      const to = toIndexIn(group, from);
      if (to < 0 || to >= group.length || to === from) return;
      saveOrder(arrayMove(group, from, to).map((t) => t.id));
      announce(`${group[from].title} moved to position ${to + 1} of ${group.length}`);
    },
    [grouped, saveOrder],
  );

  const handleMoveByKey = useCallback(
    (task: Task, step: -1 | 1) => moveTask(task.id, (_, from) => from + step),
    [moveTask],
  );

  // Drags share one context with the calendar, which handles drops on a day
  useDndMonitor({
    onDragEnd: ({ active, over }: DragEndEvent) => {
      const item = active.data.current as DragItem | undefined;
      if (item?.type !== 'task-reorder' || over?.data.current?.type !== 'task-reorder') return;
      moveTask(item.task.id, (group) => group.findIndex((t) => t.id === over.id));
    },
  });

  // Bulk action handlers
  const handleBulkComplete = useCallback(() => {
    if (selected.size === 0) return;
    bulkComplete.mutate(Array.from(selected), {
      onSuccess: () => exitSelecting(),
    });
  }, [selected, bulkComplete, exitSelecting]);

  const handleBulkDeleteConfirm = useCallback(() => {
    if (selected.size === 0) return;
    bulkDelete.mutate(Array.from(selected), {
      onSuccess: () => {
        exitSelecting();
        setShowDeleteConfirm(false);
      },
    });
  }, [selected, bulkDelete, exitSelecting]);

  const handleSelectAll = useCallback(() => {
    if (allSelected) {
      clearSelection();
    } else {
      selectAll(allTaskIds);
    }
  }, [allSelected, allTaskIds, clearSelection, selectAll]);

  if (!isOpen) return null;

  return (
    <aside
      className="flex h-full w-[300px] shrink-0 flex-col border-l border-[var(--border)] bg-[var(--background)] max-lg:fixed max-lg:inset-y-0 max-lg:right-0 max-lg:z-[var(--z-modal)] max-lg:w-full max-lg:max-w-[400px] max-lg:shadow-lg sm:max-lg:w-[360px]"
      role="complementary"
      aria-label="Task panel"
    >
      {/* Header */}
      <div className="flex items-center justify-between border-b border-[var(--border)] px-3 py-2.5">
        <h2 className="text-sm font-semibold text-[var(--foreground)]">Tasks</h2>
        <div className="flex items-center gap-1">
          {/* Multi-select toggle */}
          <Button
            variant={isSelecting ? 'default' : 'ghost'}
            size="icon"
            className="h-7 w-7"
            onClick={toggleSelecting}
            aria-label={isSelecting ? 'Exit select mode' : 'Enter select mode'}
            aria-pressed={isSelecting}
          >
            <ListChecks className="h-4 w-4" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7"
            onClick={handleNewTask}
            aria-label="Create new task"
          >
            <Plus className="h-4 w-4" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7"
            onClick={toggleTaskPanel}
            aria-label="Close task panel"
          >
            <X className="h-4 w-4" />
          </Button>
        </div>
      </div>

      {/* Selection toolbar (shown when selecting) */}
      {isSelecting && (
        <div className="flex items-center justify-between border-b border-[var(--border)] bg-[color-mix(in_srgb,var(--primary)_5%,transparent)] px-3 py-1.5">
          <div className="flex items-center gap-2">
            <button
              type="button"
              className="text-xs text-[var(--primary)] hover:underline"
              onClick={handleSelectAll}
            >
              {allSelected ? 'Deselect all' : 'Select all'}
            </button>
            <span className="text-xs text-[var(--muted-foreground)]">{selected.size} selected</span>
          </div>
          <div className="flex items-center gap-1">
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7 text-[var(--color-success)]"
              onClick={handleBulkComplete}
              disabled={selected.size === 0 || bulkComplete.isPending || bulkDelete.isPending}
              aria-label="Complete selected tasks"
            >
              <CheckSquare className="h-4 w-4" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7 text-[var(--color-danger)]"
              onClick={() => setShowDeleteConfirm(true)}
              disabled={selected.size === 0 || bulkComplete.isPending || bulkDelete.isPending}
              aria-label="Delete selected tasks"
            >
              <Trash2 className="h-4 w-4" />
            </Button>
          </div>
        </div>
      )}

      {/* Filters */}
      <div className="pt-2">
        <TaskFilter
          showCompleted={showCompleted}
          onShowCompletedChange={setShowCompleted}
          priorityFilter={priorityFilter}
          onPriorityFilterChange={setPriorityFilter}
        />
      </div>

      {/* Task Groups */}
      <div className="flex-1 overflow-y-auto px-1">
        {isLoading ? (
          <TaskPanelSkeleton />
        ) : isLoadingError ? (
          <CalendarLoadError onRetry={refetch} subject="Tasks" />
        ) : (
          <>
            <TaskGroup
              label="Overdue"
              tasks={grouped.overdue}
              variant="overdue"
              isSelecting={isSelecting}
              selectedIds={selected}
              onToggleSelect={toggleTaskSelect}
            />
            <TaskGroup
              label="Today"
              tasks={grouped.today}
              onMove={handleMoveByKey}
              isSelecting={isSelecting}
              selectedIds={selected}
              onToggleSelect={toggleTaskSelect}
            />
            <TaskGroup
              label="Upcoming"
              tasks={grouped.upcoming}
              isSelecting={isSelecting}
              selectedIds={selected}
              onToggleSelect={toggleTaskSelect}
            />
            <TaskGroup
              label="No date"
              tasks={grouped.noDate}
              onMove={handleMoveByKey}
              isSelecting={isSelecting}
              selectedIds={selected}
              onToggleSelect={toggleTaskSelect}
            />
            {showCompleted && (
              <TaskGroup
                label="Completed"
                tasks={grouped.completed}
                defaultExpanded={false}
                variant="completed"
                isSelecting={isSelecting}
                selectedIds={selected}
                onToggleSelect={toggleTaskSelect}
              />
            )}

            {/* Empty state */}
            {!grouped.overdue.length &&
              !grouped.today.length &&
              !grouped.upcoming.length &&
              !grouped.noDate.length && (
                <div className="flex flex-col items-center justify-center py-12 text-center">
                  <p className="text-sm text-[var(--muted-foreground)]">No tasks yet</p>
                  <Button variant="link" className="mt-1 text-sm" onClick={handleNewTask}>
                    Add a task
                  </Button>
                </div>
              )}
          </>
        )}
      </div>

      {/* Bulk delete confirmation dialog */}
      <Dialog open={showDeleteConfirm} onOpenChange={setShowDeleteConfirm}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              Delete {selected.size} task{selected.size !== 1 ? 's' : ''}?
            </DialogTitle>
            <DialogDescription>
              This will delete the selected tasks, with every occurrence of the repeating ones. This
              action cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowDeleteConfirm(false)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={handleBulkDeleteConfirm}
              disabled={bulkDelete.isPending}
            >
              Delete {selected.size} task{selected.size !== 1 ? 's' : ''}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </aside>
  );
}
