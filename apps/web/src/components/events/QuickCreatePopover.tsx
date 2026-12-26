import { addHours, endOfDay, format, startOfDay } from 'date-fns';
import { CalendarDays, CheckSquare } from 'lucide-react';
import { useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from '@/components/ui/Popover';
import { useCategoryList } from '@/hooks/use-categories';
import { useDisplayPreferences } from '@/hooks/use-display-preferences';
import { useCreateEvent } from '@/hooks/use-event-mutations';
import { useCreateTask } from '@/hooks/use-task-mutations';
import { useUserTimezone } from '@/hooks/use-user-timezone';
import { timePattern, toInstant } from '@/lib/calendar-dates';
import { cn } from '@/lib/utils';
import { useUIStore } from '@/stores/ui-store';

interface QuickCreatePopoverProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The date for the new item */
  defaultDate: Date;
  /** Optional time (for week/day view slot clicks) */
  defaultTime?: Date;
  /** What to open next to, when that is not the trigger itself */
  anchor?: React.ReactNode;
  /** The button that opens it */
  children: React.ReactNode;
}

type ItemType = 'event' | 'task';

export function QuickCreatePopover({
  open,
  onOpenChange,
  defaultDate,
  defaultTime,
  anchor,
  children,
}: QuickCreatePopoverProps) {
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      {anchor && <PopoverAnchor asChild>{anchor}</PopoverAnchor>}
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      {open && (
        <QuickCreatePopoverContent
          onOpenChange={onOpenChange}
          defaultDate={defaultDate}
          defaultTime={defaultTime}
        />
      )}
    </Popover>
  );
}

/**
 * Inner content that mounts fresh each time the popover opens,
 * ensuring state always resets to defaults.
 */
function QuickCreatePopoverContent({
  onOpenChange,
  defaultDate,
  defaultTime,
}: Omit<QuickCreatePopoverProps, 'open' | 'anchor' | 'children'>) {
  const timezone = useUserTimezone();
  const { timeFormat } = useDisplayPreferences();
  const openEventDrawer = useUIStore((s) => s.openEventDrawer);
  const openTaskDrawer = useUIStore((s) => s.openTaskDrawer);
  const { mutate: createEvent } = useCreateEvent();
  const { mutate: createTask } = useCreateTask();
  const categories = useCategoryList();

  const [title, setTitle] = useState('');
  const [itemType, setItemType] = useState<ItemType>('event');
  const titleRef = useRef<HTMLInputElement>(null);

  const defaultCategory = categories.find((c) => c.isDefault) ?? categories[0];

  // From a time slot, an event lasts an hour and a task is due at that time. From a day,
  // an event covers all of it, midnight to end of day as the event form stores it, and a
  // task is due at its end.
  const start = defaultTime ?? startOfDay(defaultDate);
  const end = defaultTime ? addHours(defaultTime, 1) : endOfDay(defaultDate);
  const due = defaultTime ?? end;

  const pattern = timePattern(timeFormat);
  const eventLabel = defaultTime
    ? `${format(start, pattern)} – ${format(end, pattern)}`
    : 'All day';
  const timeLabel = itemType === 'event' ? eventLabel : `Due ${format(due, pattern)}`;

  const handleSubmit = () => {
    const trimmed = title.trim();
    if (!trimmed || !defaultCategory) return;

    if (itemType === 'event') {
      createEvent({
        title: trimmed,
        startAt: toInstant(start, timezone),
        endAt: toInstant(end, timezone),
        isAllDay: !defaultTime,
        categoryId: defaultCategory.id,
        visibility: 'private',
      });
    } else {
      createTask({
        title: trimmed,
        dueAt: toInstant(due, timezone),
        priority: 'none',
        categoryId: defaultCategory.id,
      });
    }

    onOpenChange(false);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    // An Enter that only confirms an input method's suggestion is not a submit
    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
    e.preventDefault();
    handleSubmit();
  };

  const handleMoreOptions = () => {
    onOpenChange(false);
    const defaults = { defaultDate, defaultTime, defaultTitle: title.trim() };
    if (itemType === 'event') openEventDrawer({ ...defaults, defaultAllDay: !defaultTime });
    else openTaskDrawer(defaults);
  };

  return (
    <PopoverContent
      className="w-72 p-3"
      align="start"
      sideOffset={4}
      onOpenAutoFocus={(e) => {
        e.preventDefault();
        titleRef.current?.focus();
      }}
    >
      {/* Title input */}
      <Input
        ref={titleRef}
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        onKeyDown={handleKeyDown}
        placeholder={itemType === 'event' ? 'Event title' : 'Task title'}
        aria-label={itemType === 'event' ? 'New event' : 'New task'}
        className="mb-2 text-sm"
        maxLength={200}
      />

      {/* Type toggle */}
      <div className="mb-2 flex gap-1">
        <button
          type="button"
          className={cn(
            'flex flex-1 items-center justify-center gap-1.5 rounded-[var(--radius-sm)] px-2 py-1.5 text-xs font-medium transition-colors',
            itemType === 'event'
              ? 'bg-[var(--primary)] text-[var(--primary-foreground)]'
              : 'bg-[var(--muted)] text-[var(--muted-foreground)] hover:bg-[var(--accent-ui)]',
          )}
          onClick={() => setItemType('event')}
          aria-pressed={itemType === 'event'}
        >
          <CalendarDays className="h-3.5 w-3.5" />
          Event
        </button>
        <button
          type="button"
          className={cn(
            'flex flex-1 items-center justify-center gap-1.5 rounded-[var(--radius-sm)] px-2 py-1.5 text-xs font-medium transition-colors',
            itemType === 'task'
              ? 'bg-[var(--primary)] text-[var(--primary-foreground)]'
              : 'bg-[var(--muted)] text-[var(--muted-foreground)] hover:bg-[var(--accent-ui)]',
          )}
          onClick={() => setItemType('task')}
          aria-pressed={itemType === 'task'}
        >
          <CheckSquare className="h-3.5 w-3.5" />
          Task
        </button>
      </div>

      {/* Time display */}
      <div className="mb-3 text-xs text-[var(--muted-foreground)]">
        <span className="font-medium">{format(defaultDate, 'EEE, MMM d')}</span>
        {' · '}
        <span>{timeLabel}</span>
      </div>

      {/* Actions */}
      <div className="flex items-center justify-between">
        <button
          type="button"
          className="text-xs text-[var(--primary)] hover:underline"
          onClick={handleMoreOptions}
        >
          More options
        </button>
        <Button size="sm" onClick={handleSubmit} disabled={!title.trim() || !defaultCategory}>
          Save
        </Button>
      </div>
    </PopoverContent>
  );
}
