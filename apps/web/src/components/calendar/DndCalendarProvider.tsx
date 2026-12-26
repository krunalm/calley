import {
  DndContext,
  DragOverlay,
  MouseSensor,
  TouchSensor,
  useDndMonitor,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import { restrictToWindowEdges } from '@dnd-kit/modifiers';
import { format } from 'date-fns';
import { useCallback, useEffect, useState } from 'react';

import { RecurrenceScopeDialog } from '@/components/calendar/RecurrenceScopeDialog';
import { useDisplayPreferences } from '@/hooks/use-display-preferences';
import { useUpdateEvent } from '@/hooks/use-event-mutations';
import { useKeyboardDnd } from '@/hooks/use-keyboard-dnd';
import { useUpdateTask } from '@/hooks/use-task-mutations';
import { useUserTimezone } from '@/hooks/use-user-timezone';
import {
  dueOnDay,
  moveEvent,
  resizeEvent,
  timePattern,
  toCalendarDate,
} from '@/lib/calendar-dates';
import { calendarCollision, getDragShift, getDropTarget } from '@/lib/calendar-dnd';
import { registerEventPickUp } from '@/lib/keyboard-utils';
import { isSeries } from '@/lib/occurrence';

import type { CalendarShift } from '@/lib/calendar-dates';
import type { DragItem } from '@/lib/calendar-dnd';
import type { EditScope, Event, Task } from '@calley/shared';
import type { Collision, DragEndEvent, DragStartEvent } from '@dnd-kit/core';

/** A change of dates that is ready to be sent, apart from the scope for a series. */
type DateChange =
  | { kind: 'event'; event: Event; data: { startAt?: string; endAt?: string } }
  | { kind: 'task'; task: Task; data: { dueAt: string } };

/** What dropping `item` at the current position would change, if anything. */
function resolveDrop(
  item: DragItem,
  drag: { collisions: Collision[] | null; delta: { y: number } },
  timezone: string,
): DateChange | null {
  const target = getDropTarget(drag.collisions);
  if (!target) return null;

  if ('task' in item) {
    const { task } = item;
    const dueAt = dueOnDay(target.date, target.minutes, task.dueAt, timezone);
    return dueAt === task.dueAt ? null : { kind: 'task', task, data: { dueAt } };
  }

  const { event } = item;
  const shift = getDragShift(item, target, drag.delta.y);
  if (shift.days === 0 && shift.minutes === 0) return null;
  if (item.type === 'event-resize') {
    return { kind: 'event', event, data: { endAt: resizeEvent(event, shift, timezone) } };
  }
  return { kind: 'event', event, data: moveEvent(event, shift, timezone) };
}

/**
 * Lets events be moved and resized on the calendar, and tasks be dragged from the task
 * panel onto it. Wraps both, since a drag cannot leave the context it started in.
 */
export function DndCalendarProvider({ children }: { children: React.ReactNode }) {
  const timezone = useUserTimezone();
  const { timeFormat } = useDisplayPreferences();
  const { mutate: updateEvent } = useUpdateEvent();
  const { mutate: updateTask } = useUpdateTask();

  const [activeItem, setActiveItem] = useState<DragItem | null>(null);
  const [pendingChange, setPendingChange] = useState<DateChange | null>(null);

  // Activation constraints tell clicks from drags
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 5 } }),
  );

  const save = useCallback(
    (change: DateChange, scope?: EditScope) => {
      if (change.kind === 'event') {
        const { event, data } = change;
        updateEvent({
          eventId: event.id,
          data,
          ...(scope && { scope, instanceDate: event.instanceDate ?? event.startAt }),
        });
      } else {
        const { task, data } = change;
        updateTask({
          taskId: task.id,
          data,
          ...(scope && { scope, instanceDate: task.instanceDate ?? task.dueAt ?? undefined }),
        });
      }
    },
    [updateEvent, updateTask],
  );

  /** Save a change right away, or ask first which occurrences it is meant for. */
  const requestChange = useCallback(
    (change: DateChange) => {
      if (isSeries(change.kind === 'event' ? change.event : change.task)) setPendingChange(change);
      else save(change);
    },
    [save],
  );

  const handleDragStart = ({ active }: DragStartEvent) => {
    setActiveItem((active.data.current as DragItem | undefined) ?? null);
  };

  const handleDragEnd = (drag: DragEndEvent) => {
    setActiveItem(null);
    const item = drag.active.data.current as DragItem | undefined;
    const change = item && resolveDrop(item, drag, timezone);
    if (change) requestChange(change);
  };

  // ─── Keyboard ─────────────────────────────────────────────────────

  const describeEvent = useCallback(
    (event: Event, shift: CalendarShift) => {
      const { startAt } = moveEvent(event, shift, timezone);
      const pattern = event.isAllDay ? 'EEEE, MMMM d' : `EEEE, MMMM d, ${timePattern(timeFormat)}`;
      return format(toCalendarDate(startAt, timezone), pattern);
    },
    [timezone, timeFormat],
  );
  const dropEvent = useCallback(
    (event: Event, shift: CalendarShift) =>
      requestChange({ kind: 'event', event, data: moveEvent(event, shift, timezone) }),
    [requestChange, timezone],
  );
  const { picked, pickUp } = useKeyboardDnd({ describe: describeEvent, onDrop: dropEvent });

  // Lets the global keyboard shortcuts pick up the focused event on Shift+Enter
  useEffect(() => registerEventPickUp(pickUp), [pickUp]);

  return (
    <>
      <DndContext
        sensors={sensors}
        collisionDetection={calendarCollision}
        onDragStart={handleDragStart}
        onDragEnd={handleDragEnd}
        onDragCancel={() => setActiveItem(null)}
      >
        {children}

        {/* Only the ghost is kept inside the window: restricting the drag itself would
            stop a tall event from being moved the full distance of the pointer. */}
        <DragOverlay
          dropAnimation={null}
          modifiers={[restrictToWindowEdges]}
          zIndex={Number.MAX_SAFE_INTEGER}
        >
          {activeItem && <DragGhost item={activeItem} timezone={timezone} />}
        </DragOverlay>
      </DndContext>

      {picked && (
        <div className="fixed bottom-4 left-1/2 z-[var(--z-toast)] w-max max-w-[90vw] -translate-x-1/2 rounded-[var(--radius)] border border-[var(--border-strong)] bg-[var(--surface)] px-4 py-2 text-center text-sm shadow-[var(--shadow-md)]">
          <p className="font-medium">
            {picked.event.title} → {describeEvent(picked.event, picked.shift)}
          </p>
          <p className="text-xs text-[var(--muted-foreground)]">
            Arrow keys to move, Enter to drop, Esc to cancel
          </p>
        </div>
      )}

      <RecurrenceScopeDialog
        open={!!pendingChange}
        onClose={() => setPendingChange(null)}
        onConfirm={(scope) => pendingChange && save(pendingChange, scope)}
        action="edit"
        item={pendingChange?.kind ?? 'event'}
      />
    </>
  );
}

/** Follows the pointer, showing when the item would land. */
function DragGhost({ item, timezone }: { item: DragItem; timezone: string }) {
  const { timeFormat } = useDisplayPreferences();
  const [change, setChange] = useState<DateChange | null>(null);

  useDndMonitor({
    onDragMove: (drag) => setChange(resolveDrop(item, drag, timezone)),
  });

  const title = 'task' in item ? item.task.title : item.event.title;

  let landing: string | null = null;
  if (change) {
    const { data } = change;
    const at = 'dueAt' in data ? data.dueAt : (data.startAt ?? data.endAt);
    const isAllDay = change.kind === 'event' && change.event.isAllDay;
    const pattern = isAllDay ? 'EEE, MMM d' : `EEE, MMM d, ${timePattern(timeFormat)}`;
    const until = item.type === 'event-resize' ? 'Until ' : '';
    if (at) landing = until + format(toCalendarDate(at, timezone), pattern);
  }

  return (
    <div className="w-max max-w-[220px] rounded-[var(--radius-sm)] border border-[var(--primary)] bg-[var(--surface)] px-2 py-1 text-xs opacity-90 shadow-[var(--shadow-md)]">
      <div className="truncate font-medium">{title}</div>
      {landing && <div className="numeric text-[var(--muted-foreground)]">{landing}</div>}
    </div>
  );
}
