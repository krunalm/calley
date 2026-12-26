import { useDraggable } from '@dnd-kit/core';
import { format } from 'date-fns';
import { MapPin, Repeat } from 'lucide-react';
import { memo, useState } from 'react';

import { EventDetailPopover } from '@/components/events/EventDetailPopover';
import { PopoverTrigger } from '@/components/ui/Popover';
import { useDisplayPreferences } from '@/hooks/use-display-preferences';
import { useEventElement } from '@/hooks/use-event-element';
import { useUserTimezone } from '@/hooks/use-user-timezone';
import { eventTimeLabel, MINUTES_PER_DAY, timePattern, toCalendarDate } from '@/lib/calendar-dates';
import { GRID_HEIGHT, pointerListeners } from '@/lib/calendar-dnd';
import { isOptimistic, isSeries, occurrenceKey } from '@/lib/occurrence';
import { cn } from '@/lib/utils';

import type { DragItem } from '@/lib/calendar-dnd';
import type { PositionedSegment } from '@/lib/event-segments';

/** Shortest block drawn, in minutes, so that brief events stay readable. */
export const MIN_BLOCK_MINUTES = 15;

interface EventBlockProps {
  segment: PositionedSegment;
  /** The day this part of the event is drawn on. */
  day: Date;
  categoryColor?: string;
}

/** A timed event, or the part of one that falls on a single day, on the time grid. */
export const EventBlock = memo(function EventBlock({
  segment,
  day,
  categoryColor,
}: EventBlockProps) {
  const { event, column, columnCount } = segment;
  const timezone = useUserTimezone();
  const { timeFormat } = useDisplayPreferences();
  const [popoverOpen, setPopoverOpen] = useState(false);

  const color = event.color ?? categoryColor ?? 'var(--primary)';
  const isPending = isOptimistic(event);

  const toPx = (minutes: number) => (minutes / MINUTES_PER_DAY) * GRID_HEIGHT;
  const minutes = Math.max(segment.endMinutes - segment.startMinutes, MIN_BLOCK_MINUTES);
  const height = toPx(minutes);
  // Keep the last minutes of a day inside the grid
  const top = Math.min(toPx(segment.startMinutes), GRID_HEIGHT - height);
  const isCompact = height < 40;

  const timeLabel = eventTimeLabel(event, timezone, timeFormat, day);
  const compactLabel = segment.isStart
    ? format(toCalendarDate(event.startAt, timezone), timePattern(timeFormat))
    : timeLabel;

  // One event can have a block on several days, so the day is part of the id
  const dragId = `${occurrenceKey(event)}@${day.getTime()}`;
  const move = useDraggable({
    id: `move:${dragId}`,
    data: { type: 'event-move', event, day } satisfies DragItem,
    disabled: isPending,
  });
  const resize = useDraggable({
    id: `resize:${dragId}`,
    data: { type: 'event-resize', event, day } satisfies DragItem,
    disabled: isPending,
  });

  const buttonRef = useEventElement(event);

  return (
    <EventDetailPopover event={event} open={popoverOpen} onOpenChange={setPopoverOpen}>
      <div
        ref={move.setNodeRef}
        className={cn(
          'absolute z-10 flex cursor-grab flex-col overflow-hidden border border-[var(--border)] text-left transition-shadow duration-[var(--duration-fast)] hover:shadow-[var(--shadow-md)]',
          segment.isStart && 'rounded-t-[var(--radius-sm)]',
          segment.isEnd && 'rounded-b-[var(--radius-sm)]',
          (move.isDragging || resize.isDragging || isPending) && 'opacity-50',
        )}
        style={{
          top,
          height,
          left: `${(column / columnCount) * 100}%`,
          width: `calc(${100 / columnCount}% - 2px)`,
          backgroundColor: `color-mix(in srgb, ${color} 20%, var(--surface))`,
          borderLeft: `3px solid ${color}`,
        }}
        {...pointerListeners(move.listeners)}
      >
        <PopoverTrigger asChild>
          <button
            ref={buttonRef}
            type="button"
            className={cn(
              'flex min-h-0 flex-1 flex-col overflow-hidden rounded-[inherit] px-1.5 text-left',
              !isCompact && 'py-1',
            )}
            disabled={isPending}
            data-event-id={event.id}
            aria-label={`${event.title}, ${timeLabel}. Shift+Enter to move with keyboard.`}
          >
            {isCompact ? (
              <span className="flex w-full items-center gap-1 overflow-hidden leading-none">
                <span className="truncate text-[11px] font-medium">{event.title}</span>
                <span className="shrink-0 text-[10px] text-[var(--muted-foreground)]">
                  {compactLabel}
                </span>
              </span>
            ) : (
              <>
                <span className="w-full truncate text-xs font-semibold leading-tight">
                  {event.title}
                </span>
                <span className="text-[10px] leading-tight text-[var(--muted-foreground)]">
                  {timeLabel}
                </span>
                {event.location && height >= 64 && (
                  <span className="mt-0.5 flex w-full items-center gap-0.5 text-[10px] text-[var(--muted-foreground)]">
                    <MapPin className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                    <span className="truncate">{event.location}</span>
                  </span>
                )}
                {isSeries(event) && height >= 64 && (
                  <Repeat
                    className="mt-auto h-2.5 w-2.5 text-[var(--muted-foreground)]"
                    aria-label="Recurring"
                  />
                )}
              </>
            )}
          </button>
        </PopoverTrigger>

        {/* Dragging the bottom edge changes the end, so only the last part has one.
            The keyboard equivalent is the end time in the event form. */}
        {segment.isEnd && !isCompact && (
          <div
            ref={resize.setNodeRef}
            {...pointerListeners(resize.listeners)}
            aria-hidden="true"
            data-testid="event-resize-handle"
            className="absolute bottom-0 left-0 right-0 flex h-2.5 cursor-s-resize items-center justify-center"
          >
            <div className="h-[2px] w-6 rounded-full bg-current opacity-30" />
          </div>
        )}
      </div>
    </EventDetailPopover>
  );
});
