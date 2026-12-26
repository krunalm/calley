import { useCallback, useEffect, useState } from 'react';

import { announce } from '@/components/ui/aria-live-region';

import type { CalendarShift } from '@/lib/calendar-dates';
import type { Event } from '@calley/shared';

interface KeyboardDndOptions {
  /** Describes where an event would land, for the hint and screen readers. */
  describe: (event: Event, shift: CalendarShift) => string;
  /** Called when the event is dropped somewhere else. */
  onDrop: (event: Event, shift: CalendarShift) => void;
}

const NO_SHIFT: CalendarShift = { days: 0, minutes: 0 };

const KEY_SHIFTS: Record<string, CalendarShift> = {
  ArrowUp: { days: 0, minutes: -30 },
  ArrowDown: { days: 0, minutes: 30 },
  ArrowLeft: { days: -1, minutes: 0 },
  ArrowRight: { days: 1, minutes: 0 },
};

/**
 * Moving calendar events with the keyboard: the arrow keys change the time by 30
 * minutes or the day by one, Enter or Space drops, Escape cancels.
 */
export function useKeyboardDnd({ describe, onDrop }: KeyboardDndOptions) {
  const [picked, setPicked] = useState<{ event: Event; shift: CalendarShift } | null>(null);

  const pickUp = useCallback((event: Event) => {
    setPicked({ event, shift: NO_SHIFT });
    announce(
      `Picked up "${event.title}". Use arrow keys to move, Enter to drop, Escape to cancel.`,
      'assertive',
    );
  }, []);

  useEffect(() => {
    if (!picked) return;
    const { event, shift } = picked;

    function handleKeyDown(e: KeyboardEvent) {
      const step = KEY_SHIFTS[e.key];
      const isDrop = e.key === 'Enter' || e.key === ' ';
      if (!step && !isDrop && e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();

      if (step) {
        const next = {
          days: shift.days + step.days,
          // An all-day event has no time to change
          minutes: event.isAllDay ? 0 : shift.minutes + step.minutes,
        };
        setPicked({ event, shift: next });
        announce(describe(event, next));
        return;
      }

      setPicked(null);
      if (!isDrop) {
        announce(`Cancelled moving "${event.title}"`, 'assertive');
      } else if (shift.days === 0 && shift.minutes === 0) {
        announce(`Dropped "${event.title}" at its original position`, 'assertive');
      } else {
        onDrop(event, shift);
        announce(`Dropped "${event.title}" at ${describe(event, shift)}`, 'assertive');
      }
    }

    // Capture phase so we intercept before other handlers
    document.addEventListener('keydown', handleKeyDown, true);
    return () => document.removeEventListener('keydown', handleKeyDown, true);
  }, [picked, describe, onDrop]);

  return { picked, pickUp };
}
