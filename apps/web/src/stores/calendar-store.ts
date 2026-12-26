import { addDays, addMonths, addWeeks, isSameDay, subDays, subMonths, subWeeks } from 'date-fns';
import { toZonedTime } from 'date-fns-tz';
import { create } from 'zustand';

import { browserTimezone } from '@/lib/browser-timezone';
import { STORAGE_KEYS } from '@/lib/device-data';

export type CalendarView = 'month' | 'week' | 'day' | 'agenda';

const HIDDEN_CATEGORIES_KEY = STORAGE_KEYS.hiddenCategories;

function loadHiddenCategories(): Set<string> {
  try {
    const stored = localStorage.getItem(HIDDEN_CATEGORIES_KEY);
    if (stored) {
      return new Set(JSON.parse(stored) as string[]);
    }
  } catch {
    // Ignore parse errors
  }
  return new Set();
}

function saveHiddenCategories(ids: Set<string>) {
  try {
    localStorage.setItem(HIDDEN_CATEGORIES_KEY, JSON.stringify([...ids]));
  } catch {
    // Ignore storage errors
  }
}

/**
 * Returns "now" in the user's timezone. Uses the browser's detected timezone
 * as a default; callers can pass an explicit IANA timezone from the user profile.
 */
export function getNowInUserTimezone(tz: string = browserTimezone()): Date {
  return toZonedTime(new Date(), tz);
}

/** Ordered index for each view — used to determine slide direction */
const VIEW_ORDER: Record<CalendarView, number> = {
  month: 0,
  week: 1,
  day: 2,
  agenda: 3,
};

interface CalendarStore {
  /** The user's profile timezone, which decides what "today" is. */
  timezone: string;
  /** The day being shown, as a wall-clock date in `timezone`. */
  currentDate: Date;
  view: CalendarView;
  /** Animation direction for view transitions: 1 = forward, -1 = backward */
  viewDirection: number;
  selectedItemId: string | null;
  isTaskPanelOpen: boolean;
  isSidebarOpen: boolean;
  hiddenCategoryIds: Set<string>;

  setView: (view: CalendarView) => void;
  navigate: (direction: 'prev' | 'next' | 'today') => void;
  setDate: (date: Date) => void;
  /** Adopt the profile timezone, once known or when it is changed in settings. */
  setTimezone: (timezone: string) => void;
  selectItem: (id: string | null) => void;
  toggleTaskPanel: () => void;
  toggleSidebar: () => void;
  toggleCategoryVisibility: (categoryId: string) => void;
}

export const useCalendarStore = create<CalendarStore>((set, get) => ({
  timezone: browserTimezone(),
  currentDate: getNowInUserTimezone(),
  view: 'month',
  viewDirection: 1,
  selectedItemId: null,
  isTaskPanelOpen: false,
  isSidebarOpen: typeof window === 'undefined' || window.innerWidth >= 1024,
  hiddenCategoryIds: loadHiddenCategories(),

  setView: (view) => {
    const currentView = get().view;
    const direction = VIEW_ORDER[view] >= VIEW_ORDER[currentView] ? 1 : -1;
    set({ view, viewDirection: direction });
  },

  navigate: (direction) => {
    const { currentDate, view } = get();

    if (direction === 'today') {
      set({ currentDate: getNowInUserTimezone(get().timezone) });
      return;
    }

    const delta = direction === 'next' ? 1 : -1;

    let newDate: Date;
    switch (view) {
      case 'month':
        newDate = delta > 0 ? addMonths(currentDate, 1) : subMonths(currentDate, 1);
        break;
      case 'week':
        newDate = delta > 0 ? addWeeks(currentDate, 1) : subWeeks(currentDate, 1);
        break;
      case 'day':
      case 'agenda':
        newDate = delta > 0 ? addDays(currentDate, 1) : subDays(currentDate, 1);
        break;
      default:
        newDate = currentDate;
    }

    set({ currentDate: newDate });
  },

  setDate: (date) => set({ currentDate: date }),
  setTimezone: (timezone) => {
    const { timezone: previous, currentDate } = get();
    if (timezone === previous) return;
    // Someone looking at today keeps looking at today; any other day stays put.
    const wasToday = isSameDay(currentDate, getNowInUserTimezone(previous));
    set({ timezone, ...(wasToday && { currentDate: getNowInUserTimezone(timezone) }) });
  },
  selectItem: (id) => set({ selectedItemId: id }),
  toggleTaskPanel: () => set((s) => ({ isTaskPanelOpen: !s.isTaskPanelOpen })),
  toggleSidebar: () => set((s) => ({ isSidebarOpen: !s.isSidebarOpen })),
  toggleCategoryVisibility: (categoryId) => {
    const { hiddenCategoryIds } = get();
    const next = new Set(hiddenCategoryIds);
    if (next.has(categoryId)) {
      next.delete(categoryId);
    } else {
      next.add(categoryId);
    }
    saveHiddenCategories(next);
    set({ hiddenCategoryIds: next });
  },
}));
