import { useDroppable } from '@dnd-kit/core';
import { memo, useState } from 'react';

import { dateKey } from '@/lib/calendar-dates';
import { occurrenceKey } from '@/lib/occurrence';
import { cn } from '@/lib/utils';

import { EventPill } from './EventPill';

import type { DropDay } from '@/lib/calendar-dnd';
import type { CalendarCategory, Event } from '@calley/shared';

const MAX_VISIBLE_ALL_DAY = 3;

interface AllDayColumn {
  date: Date;
  allDayEvents: Event[];
}

interface AllDayRowProps {
  columns: AllDayColumn[];
  categories: Map<string, CalendarCategory>;
}

export const AllDayRow = memo(function AllDayRow({ columns, categories }: AllDayRowProps) {
  const [expanded, setExpanded] = useState(false);

  if (columns.every((c) => c.allDayEvents.length === 0)) return null;
  const canCollapse = columns.some((c) => c.allDayEvents.length > MAX_VISIBLE_ALL_DAY);

  return (
    <div
      className="flex max-h-[40%] shrink-0 overflow-y-auto border-b border-[var(--border)]"
      role="row"
    >
      {/* Label for time gutter alignment */}
      <div
        className="flex w-14 shrink-0 flex-col items-end gap-1 border-r border-[var(--border)] px-1 py-1"
        role="rowheader"
      >
        <span className="text-[10px] text-[var(--muted-foreground)]">all-day</span>
        {expanded && canCollapse && (
          <button
            type="button"
            className="text-[10px] font-medium text-[var(--primary)] hover:underline"
            onClick={() => setExpanded(false)}
          >
            Less
          </button>
        )}
      </div>

      {columns.map((column) => (
        <AllDayCell
          key={dateKey(column.date)}
          column={column}
          categories={categories}
          expanded={expanded}
          onExpand={() => setExpanded(true)}
        />
      ))}
    </div>
  );
});

interface AllDayCellProps {
  column: AllDayColumn;
  categories: Map<string, CalendarCategory>;
  expanded: boolean;
  onExpand: () => void;
}

function AllDayCell({ column, categories, expanded, onExpand }: AllDayCellProps) {
  const { date, allDayEvents: events } = column;
  const { setNodeRef, isOver } = useDroppable({
    id: `all-day:${dateKey(date)}`,
    data: { type: 'day', date, timed: false } satisfies DropDay,
  });

  const visible = expanded ? events : events.slice(0, MAX_VISIBLE_ALL_DAY);
  const overflow = events.length - visible.length;

  return (
    <div
      ref={setNodeRef}
      role="gridcell"
      className={cn(
        'flex min-w-0 flex-1 flex-col gap-0.5 border-r border-[var(--border)] px-0.5 py-1',
        isOver && 'bg-[var(--accent-soft)]',
      )}
    >
      {visible.map((event) => (
        <EventPill
          key={occurrenceKey(event)}
          event={event}
          day={date}
          categoryColor={categories.get(event.categoryId)?.color}
        />
      ))}
      {overflow > 0 && (
        <button
          type="button"
          className="rounded-[var(--radius-sm)] px-1 text-left text-[10px] text-[var(--muted-foreground)] hover:bg-[var(--accent-ui)] hover:text-[var(--foreground)]"
          onClick={onExpand}
          aria-label={`Show ${overflow} more all-day event${overflow === 1 ? '' : 's'}`}
        >
          +{overflow} more
        </button>
      )}
    </div>
  );
}
