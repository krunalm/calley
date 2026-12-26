import {
  addMonths,
  eachDayOfInterval,
  endOfMonth,
  endOfWeek,
  format,
  isSameDay,
  isSameMonth,
  startOfMonth,
  startOfWeek,
  subMonths,
} from 'date-fns';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { memo, useEffect, useState } from 'react';

import { Button } from '@/components/ui/button';
import { useDisplayPreferences } from '@/hooks/use-display-preferences';
import { useToday } from '@/hooks/use-today';
import { cn } from '@/lib/utils';
import { useCalendarStore } from '@/stores/calendar-store';

export const MiniCalendar = memo(function MiniCalendar() {
  const currentDate = useCalendarStore((s) => s.currentDate);
  const setDate = useCalendarStore((s) => s.setDate);
  const setView = useCalendarStore((s) => s.setView);
  const { weekStartsOn } = useDisplayPreferences();
  const todayDate = useToday();
  const [displayMonth, setDisplayMonth] = useState(() => startOfMonth(currentDate));

  useEffect(() => {
    setDisplayMonth(startOfMonth(currentDate));
  }, [currentDate]);

  const monthStart = startOfMonth(displayMonth);
  const monthEnd = endOfMonth(displayMonth);
  const calendarStart = startOfWeek(monthStart, { weekStartsOn });
  const calendarEnd = endOfWeek(monthEnd, { weekStartsOn });

  const days = eachDayOfInterval({ start: calendarStart, end: calendarEnd });

  function handlePrev() {
    setDisplayMonth((d) => subMonths(d, 1));
  }

  function handleNext() {
    setDisplayMonth((d) => addMonths(d, 1));
  }

  function handleDayClick(day: Date) {
    setDate(day);
    setView('day');
  }

  return (
    <div className="px-2 py-2">
      {/* Header */}
      <div className="mb-1 flex items-center justify-between">
        <Button
          variant="ghost"
          size="icon"
          className="hit-target h-6 w-6"
          onClick={handlePrev}
          aria-label="Previous month"
        >
          <ChevronLeft className="h-3.5 w-3.5" />
        </Button>
        <span className="text-xs font-medium select-none">{format(displayMonth, 'MMM yyyy')}</span>
        <Button
          variant="ghost"
          size="icon"
          className="hit-target h-6 w-6"
          onClick={handleNext}
          aria-label="Next month"
        >
          <ChevronRight className="h-3.5 w-3.5" />
        </Button>
      </div>

      {/* Day labels */}
      <div className="grid grid-cols-7 text-center">
        {days.slice(0, 7).map((day) => (
          <span
            key={day.getDay()}
            className="text-[10px] font-medium uppercase tracking-wide text-[var(--muted-foreground)]"
          >
            {format(day, 'EEEEEE')}
          </span>
        ))}
      </div>

      {/* Day grid */}
      <div className="grid grid-cols-7 text-center">
        {days.map((day) => {
          const selected = isSameDay(day, currentDate);
          const today = isSameDay(day, todayDate);
          const inMonth = isSameMonth(day, displayMonth);

          return (
            <button
              key={day.toISOString()}
              onClick={() => handleDayClick(day)}
              className={cn(
                'numeric hit-target-row mx-auto flex h-6 w-6 items-center justify-center rounded-full text-[11px] transition-colors duration-[var(--duration-fast)]',
                !inMonth && 'text-[var(--muted-foreground)]',
                inMonth && !selected && !today && 'hover:bg-[var(--accent-ui)]',
                today && !selected && 'font-medium text-[var(--primary)]',
                selected && 'bg-[var(--primary)] text-[var(--primary-foreground)]',
              )}
              aria-label={format(day, 'EEEE, MMMM d, yyyy')}
              aria-current={today ? 'date' : undefined}
            >
              {format(day, 'd')}
            </button>
          );
        })}
      </div>
    </div>
  );
});
