import { useEffect } from 'react';

import { announce } from '@/components/ui/aria-live-region';
import { isTypingInInput, pickUpFocusedEvent } from '@/lib/keyboard-utils';
import { useCalendarStore } from '@/stores/calendar-store';
import { useUIStore } from '@/stores/ui-store';

import type { CalendarView } from '@/stores/calendar-store';

/** Whether something is open on top of the page that keys are meant for. */
function isOverlayOpen(): boolean {
  return ['dialog', 'alertdialog', 'menu', 'listbox'].some((role) =>
    document.querySelector(`[role="${role}"][data-state="open"]`),
  );
}

/**
 * Global keyboard shortcuts hook.
 *
 * Attaches a keydown listener on mount and cleans up on unmount.
 * Shortcuts are disabled while typing and while a dialog, drawer or menu is open. Those
 * close themselves on Escape, one at a time, so there is no shortcut for that.
 *
 * Shortcuts:
 * - Cmd/Ctrl+K → toggle search
 * - C → quick create event on current date
 * - T → toggle task panel
 * - M → month view
 * - W → week view
 * - D → day view
 * - A → agenda view
 * - ← / → → navigate prev/next
 * - . or Home → go to today
 * - ? → show keyboard shortcuts help
 * - Shift+Enter/Space → pick up focused event for keyboard move
 */
export function useKeyboardShortcuts(onToggleShortcutsHelp: () => void) {
  const setView = useCalendarStore((s) => s.setView);
  const navigate = useCalendarStore((s) => s.navigate);
  const toggleTaskPanel = useCalendarStore((s) => s.toggleTaskPanel);
  const toggleSearch = useUIStore((s) => s.toggleSearch);
  const openEventDrawer = useUIStore((s) => s.openEventDrawer);

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      const isMeta = e.metaKey || e.ctrlKey;

      // Cmd/Ctrl+K → search (always active, even when typing)
      if (isMeta && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        toggleSearch();
        return;
      }

      // Something closer to the focus may have used the key already
      if (e.defaultPrevented || isTypingInInput() || isOverlayOpen()) return;

      // Shift+Enter/Space → pick up the focused event for keyboard DnD
      if (e.shiftKey && (e.key === 'Enter' || e.key === ' ')) {
        if (pickUpFocusedEvent()) {
          e.preventDefault();
        }
        return;
      }

      // Skip if any modifier key is held (except for shortcuts that need it)
      if (isMeta || e.altKey) return;

      switch (e.key) {
        case 'c':
        case 'C':
          e.preventDefault();
          openEventDrawer({ defaultDate: useCalendarStore.getState().currentDate });
          break;

        case 't':
        case 'T':
          e.preventDefault();
          toggleTaskPanel();
          break;

        case 'm':
        case 'M':
          e.preventDefault();
          setView('month' as CalendarView);
          announce('Switched to month view');
          break;

        case 'w':
        case 'W':
          e.preventDefault();
          setView('week' as CalendarView);
          announce('Switched to week view');
          break;

        case 'd':
        case 'D':
          e.preventDefault();
          setView('day' as CalendarView);
          announce('Switched to day view');
          break;

        case 'a':
        case 'A':
          e.preventDefault();
          setView('agenda' as CalendarView);
          announce('Switched to agenda view');
          break;

        case 'ArrowLeft':
          e.preventDefault();
          navigate('prev');
          announce('Navigated to previous period');
          break;

        case 'ArrowRight':
          e.preventDefault();
          navigate('next');
          announce('Navigated to next period');
          break;

        case '.':
        case 'Home':
          e.preventDefault();
          navigate('today');
          announce('Navigated to today');
          break;

        case '?':
          e.preventDefault();
          onToggleShortcutsHelp();
          break;

        default:
          break;
      }
    }

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [setView, navigate, toggleTaskPanel, toggleSearch, openEventDrawer, onToggleShortcutsHelp]);
}
