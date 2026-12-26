import { useDraggable } from '@dnd-kit/core';
import { differenceInCalendarDays, format } from 'date-fns';
import { Repeat } from 'lucide-react';
import { memo, useState } from 'react';

import { EventDetailPopover } from '@/components/events/EventDetailPopover';
import { PopoverTrigger } from '@/components/ui/Popover';
import { useDisplayPreferences } from '@/hooks/use-display-preferences';
import { useEventElement } from '@/hooks/use-event-element';
import { useUserTimezone } from '@/hooks/use-user-timezone';
import { eventTimeLabel, toCalendarDate } from '@/lib/calendar-dates';
import { pointerListeners } from '@/lib/calendar-dnd';
import { isOptimistic, isSeries, occurrenceKey } from '@/lib/occurrence';
import { cn } from '@/lib/utils';

import type { DragItem } from '@/lib/calendar-dnd';
import type { Event } from '@calley/shared';

interface EventPillProps {
  event: Event;
  /** The day this pill is shown on; an event over several days has one on each. */
  day: Date;
  categoryColor?: string;
}

/** An event on one line, for the month view and the all-day row. */
export const EventPill = memo(function EventPill({ event, day, categoryColor }: EventPillProps) {
  const timezone = useUserTimezone();
  const { timeFormat } = useDisplayPreferences();
  const [popoverOpen, setPopoverOpen] = useState(false);

  const color = event.color ?? categoryColor ?? 'var(--primary)';
  const isPending = isOptimistic(event);

  const { listeners, setNodeRef, isDragging } = useDraggable({
    id: `pill:${occurrenceKey(event)}@${day.getTime()}`,
    data: { type: 'event-move', event, day } satisfies DragItem,
    disabled: isPending,
  });

  const start = toCalendarDate(event.startAt, timezone);
  const startsToday = differenceInCalendarDays(day, start) === 0;
  const timeLabel = eventTimeLabel(event, timezone, timeFormat, day);

  const buttonRef = useEventElement(event);

  return (
    <EventDetailPopover event={event} open={popoverOpen} onOpenChange={setPopoverOpen}>
      <div
        ref={setNodeRef}
        className={cn(
          'group flex w-full cursor-grab items-center gap-1 rounded-[var(--radius-sm)] px-1.5 text-left text-[11px] leading-tight transition-opacity hover:opacity-80',
          (isDragging || isPending) && 'opacity-50',
        )}
        style={{
          backgroundColor: `color-mix(in srgb, ${color} 12%, transparent)`,
          borderLeft: `3px solid ${color}`,
        }}
        {...pointerListeners(listeners)}
      >
        <PopoverTrigger asChild>
          <button
            ref={buttonRef}
            type="button"
            className="flex min-w-0 flex-1 items-center gap-1 rounded-[var(--radius-sm)] py-0.5 text-left"
            disabled={isPending}
            data-event-id={event.id}
            aria-label={`${event.title}, ${timeLabel}. Shift+Enter to move with keyboard.`}
          >
            {!event.isAllDay && startsToday && (
              <span className="hidden shrink-0 font-mono text-[10px] text-[var(--muted-foreground)] sm:inline">
                {format(start, timeFormat === '24h' ? 'HH:mm' : 'h:mm')}
              </span>
            )}
            <span className="truncate font-medium">{event.title}</span>
          </button>
        </PopoverTrigger>
        {isSeries(event) && (
          <Repeat
            className="ml-auto h-2.5 w-2.5 shrink-0 text-[var(--muted-foreground)]"
            aria-label="Recurring"
          />
        )}
      </div>
    </EventDetailPopover>
  );
});
