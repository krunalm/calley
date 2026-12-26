import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { GripVertical } from 'lucide-react';
import { memo, useEffect, useRef } from 'react';

import { pointerListeners } from '@/lib/calendar-dnd';
import { isOptimistic } from '@/lib/occurrence';

import { TaskItem } from './TaskItem';

import type { DragItem } from '@/lib/calendar-dnd';
import type { Task } from '@calley/shared';

interface SortableTaskItemProps {
  task: Task;
  /** Position in its group, starting at 0 */
  index: number;
  /** Move the task up (-1) or down (1) by one */
  onMove: (task: Task, step: -1 | 1) => void;
}

export const SortableTaskItem = memo(function SortableTaskItem({
  task,
  index,
  onMove,
}: SortableTaskItemProps) {
  const { listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } =
    useSortable({
      id: task.id,
      data: { type: 'task-reorder', task } satisfies DragItem,
      disabled: isOptimistic(task),
    });

  // Moving a row takes the focus off its handle; put it back so the next key press
  // goes on moving the same task.
  const gripRef = useRef<HTMLButtonElement>(null);
  const movedByKey = useRef(false);
  useEffect(() => {
    if (!movedByKey.current) return;
    movedByKey.current = false;
    gripRef.current?.focus();
  }, [index]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    movedByKey.current = true;
    onMove(task, e.key === 'ArrowUp' ? -1 : 1);
  };

  return (
    <div
      ref={setNodeRef}
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
        opacity: isDragging ? 0.4 : 1,
      }}
      className="group/sortable relative flex items-center"
    >
      <button
        ref={(el) => {
          gripRef.current = el;
          setActivatorNodeRef(el);
        }}
        type="button"
        className="absolute -left-0.5 flex h-6 w-5 shrink-0 cursor-grab items-center justify-center opacity-0 transition-opacity group-hover/sortable:opacity-60 hover:!opacity-100 focus-visible:opacity-100 active:cursor-grabbing"
        aria-label={`Reorder ${task.title}. Use the up and down arrow keys, or drag.`}
        {...pointerListeners(listeners)}
        onKeyDown={handleKeyDown}
      >
        <GripVertical className="h-3.5 w-3.5 text-[var(--muted-foreground)]" />
      </button>

      <div className="min-w-0 flex-1">
        <TaskItem task={task} />
      </div>
    </div>
  );
});
