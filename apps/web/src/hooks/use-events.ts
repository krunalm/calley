import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { addDays, isBefore, max, min, startOfDay } from 'date-fns';
import { useMemo } from 'react';

import { useUserTimezone } from '@/hooks/use-user-timezone';
import { apiClient } from '@/lib/api-client';
import { dateKey, toCalendarDate } from '@/lib/calendar-dates';
import { queryKeys } from '@/lib/query-keys';
import { useCalendarStore } from '@/stores/calendar-store';

import type { Event } from '@calley/shared';

export function useEvents(start: string, end: string) {
  return useQuery({
    queryKey: queryKeys.events.range(start, end),
    queryFn: () => {
      const params = new URLSearchParams({ start, end });
      return apiClient.get<Event[]>(`/events?${params.toString()}`);
    },
    staleTime: 5 * 60 * 1000,
    enabled: !!start && !!end,
    // Ranges overlap, so the previous one covers most of the next while it loads.
    placeholderData: keepPreviousData,
  });
}

/** All-day events first, then by start time. */
function byDisplayOrder(a: Event, b: Event): number {
  if (a.isAllDay !== b.isAllDay) return a.isAllDay ? -1 : 1;
  return Date.parse(a.startAt) - Date.parse(b.startAt);
}

/**
 * Groups events by every day they cover within the range (YYYY-MM-DD in the user's
 * timezone), leaving out hidden calendars, in display order.
 */
export function useEventsByDate(start: string, end: string) {
  const query = useEvents(start, end);
  const timezone = useUserTimezone();
  const hiddenCategoryIds = useCalendarStore((s) => s.hiddenCategoryIds);

  const eventsByDate = useMemo(() => {
    const map = new Map<string, Event[]>();
    if (!query.data) return map;

    const rangeStart = toCalendarDate(start, timezone);
    const rangeEnd = toCalendarDate(end, timezone);

    for (const event of query.data) {
      if (hiddenCategoryIds.has(event.categoryId)) continue;

      const add = (day: Date) => {
        const key = dateKey(day);
        const events = map.get(key);
        if (events) events.push(event);
        else map.set(key, [event]);
      };

      // An occurrence that was moved belongs on the day it was moved to (startAt), not
      // the day the series had it on (instanceDate).
      const eventStart = toCalendarDate(event.startAt, timezone);
      const eventEnd = toCalendarDate(event.endAt, timezone);
      add(eventStart);

      const lastMoment = min([eventEnd, rangeEnd]);
      let day = startOfDay(max([addDays(eventStart, 1), rangeStart]));
      while (isBefore(day, lastMoment)) {
        add(day);
        day = addDays(day, 1);
      }
    }

    for (const events of map.values()) events.sort(byDisplayOrder);
    return map;
  }, [query.data, timezone, start, end, hiddenCategoryIds]);

  return { ...query, eventsByDate };
}
