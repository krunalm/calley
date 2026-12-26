import { format, isSameDay } from 'date-fns';
import { Calendar, Clock, Copy, Download, MapPin, Pencil, Repeat, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';

import { RecurrenceScopeDialog } from '@/components/calendar/RecurrenceScopeDialog';
import { Button } from '@/components/ui/button';
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/Popover';
import { useCategoryMap } from '@/hooks/use-categories';
import { useDisplayPreferences } from '@/hooks/use-display-preferences';
import { useDeleteEvent, useDuplicateEvent } from '@/hooks/use-event-mutations';
import { useUserTimezone } from '@/hooks/use-user-timezone';
import { API_URL } from '@/lib/api-client';
import { eventTimeLabel, timePattern, toCalendarDate } from '@/lib/calendar-dates';
import { descriptionToText } from '@/lib/description';
import { isSeries } from '@/lib/occurrence';
import { useUIStore } from '@/stores/ui-store';

import type { TimeFormat } from '@/lib/calendar-dates';
import type { Event } from '@calley/shared';

interface EventDetailPopoverProps {
  event: Event;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The element to open next to, containing the `PopoverTrigger` */
  children: React.ReactNode;
}

/**
 * Details of an event with the actions on it. There is one per event on screen, so the
 * contents and their data are only set up once it is opened.
 */
export function EventDetailPopover({
  event,
  open,
  onOpenChange,
  children,
}: EventDetailPopoverProps) {
  const [isChoosingScope, setIsChoosingScope] = useState(false);

  return (
    <>
      <Popover open={open} onOpenChange={onOpenChange}>
        <PopoverAnchor asChild>{children}</PopoverAnchor>
        {open && (
          <EventDetails
            event={event}
            onClose={() => onOpenChange(false)}
            onDeleteSeries={() => setIsChoosingScope(true)}
          />
        )}
      </Popover>

      {isChoosingScope && (
        <DeleteSeriesDialog event={event} onClose={() => setIsChoosingScope(false)} />
      )}
    </>
  );
}

function DeleteSeriesDialog({ event, onClose }: { event: Event; onClose: () => void }) {
  const { mutate: deleteEvent } = useDeleteEvent();
  return (
    <RecurrenceScopeDialog
      open
      onClose={onClose}
      onConfirm={(scope) =>
        deleteEvent({
          eventId: event.id,
          scope,
          instanceDate: event.instanceDate ?? event.startAt,
        })
      }
      action="delete"
    />
  );
}

/** When the event takes place, naming both days if it ends on a later one. */
function describeWhen(event: Event, timezone: string, timeFormat: TimeFormat) {
  const start = toCalendarDate(event.startAt, timezone);
  const end = toCalendarDate(event.endAt, timezone);
  if (isSameDay(start, end)) {
    return {
      date: format(start, 'EEEE, MMMM d, yyyy'),
      time: eventTimeLabel(event, timezone, timeFormat),
    };
  }

  const date = `${format(start, 'EEE, MMM d')} – ${format(end, 'EEE, MMM d, yyyy')}`;
  if (event.isAllDay) return { date, time: 'All day' };
  const pattern = `MMM d, ${timePattern(timeFormat)}`;
  return { date, time: `${format(start, pattern)} – ${format(end, pattern)}` };
}

/** Download the event for use in another calendar app. */
async function downloadIcs(event: Event): Promise<void> {
  try {
    const res = await fetch(`${API_URL}/events/${event.id}/ics`, { credentials: 'include' });
    if (!res.ok) throw new Error(`Export failed (${res.status})`);
    const url = URL.createObjectURL(await res.blob());
    const link = document.createElement('a');
    link.href = url;
    link.download = `${event.title.replace(/[^\p{L}\p{N}\-_ ]/gu, '').trim() || 'event'}.ics`;
    link.click();
    URL.revokeObjectURL(url);
  } catch {
    toast.error('Failed to export event');
  }
}

interface EventDetailsProps {
  event: Event;
  onClose: () => void;
  onDeleteSeries: () => void;
}

function EventDetails({ event, onClose, onDeleteSeries }: EventDetailsProps) {
  const timezone = useUserTimezone();
  const { timeFormat } = useDisplayPreferences();
  const openEventDrawer = useUIStore((s) => s.openEventDrawer);
  const { mutate: deleteEvent } = useDeleteEvent();
  const { mutate: duplicateEvent } = useDuplicateEvent();
  const category = useCategoryMap().get(event.categoryId);

  const when = describeWhen(event, timezone, timeFormat);
  const description = descriptionToText(event.description);

  const handleEdit = () => {
    onClose();
    openEventDrawer({ eventId: event.id, instanceDate: event.instanceDate });
  };

  const handleDuplicate = () => {
    onClose();
    duplicateEvent({ eventId: event.id, instanceDate: event.instanceDate });
  };

  const handleDelete = () => {
    onClose();
    if (isSeries(event)) onDeleteSeries();
    else deleteEvent({ eventId: event.id });
  };

  return (
    <PopoverContent
      className="w-80 p-0"
      align="start"
      sideOffset={4}
      aria-label={`Details of ${event.title}`}
    >
      {/* Color bar */}
      <div
        className="h-2 rounded-t-[var(--radius)]"
        style={{ backgroundColor: event.color ?? category?.color ?? 'var(--primary)' }}
      />

      <div className="p-4">
        <h3 className="break-words text-sm font-semibold leading-tight">{event.title}</h3>

        <div className="mt-2 space-y-1.5 text-xs text-[var(--muted-foreground)]">
          <div className="flex items-center gap-2">
            <Calendar className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{when.date}</span>
          </div>
          <div className="flex items-center gap-2">
            <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{when.time}</span>
          </div>

          {event.location && (
            <div className="flex items-center gap-2">
              <MapPin className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">{event.location}</span>
            </div>
          )}

          {isSeries(event) && (
            <div className="flex items-center gap-2">
              <Repeat className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>Recurring event</span>
            </div>
          )}

          {category && (
            <div className="flex items-center gap-2">
              <span
                className="inline-block h-2.5 w-2.5 shrink-0 rounded-full"
                style={{ backgroundColor: category.color }}
              />
              <span>{category.name}</span>
            </div>
          )}
        </div>

        {description && (
          <p className="mt-3 line-clamp-3 whitespace-pre-line break-words text-xs text-[var(--muted-foreground)]">
            {description}
          </p>
        )}

        {/* Actions */}
        <div className="mt-4 flex items-center gap-1">
          <Button variant="outline" size="sm" onClick={handleEdit} aria-label="Edit event">
            <Pencil className="mr-1 h-3.5 w-3.5" />
            Edit
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={handleDuplicate}
            aria-label="Duplicate event"
          >
            <Copy className="mr-1 h-3.5 w-3.5" />
            Duplicate
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => void downloadIcs(event)}
            aria-label="Export as ICS"
          >
            <Download className="h-3.5 w-3.5" />
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={handleDelete}
            className="ml-auto text-[var(--destructive)] hover:bg-[var(--destructive)]/10 hover:text-[var(--destructive)]"
            aria-label="Delete event"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>
    </PopoverContent>
  );
}
