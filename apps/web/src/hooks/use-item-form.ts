import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';

import { apiClient } from '@/lib/api-client';
import { queryKeys } from '@/lib/query-keys';

import type { Event, Reminder, Task } from '@calley/shared';

/**
 * Always fetched when a form opens and never while it is open: the form works on a
 * copy, and an old one from the cache could undo what was changed since.
 */
const FORM_QUERY = { staleTime: 0, gcTime: 0, refetchOnWindowFocus: false } as const;

/** The event to edit, as it is on the given occurrence of its series. */
export function useEventToEdit(eventId: string, instanceDate?: string) {
  return useQuery({
    queryKey: [...queryKeys.events.detail(eventId, instanceDate), 'form'],
    queryFn: async () => {
      const query = instanceDate ? `?instanceDate=${encodeURIComponent(instanceDate)}` : '';
      const [event, reminders] = await Promise.all([
        apiClient.get<Event>(`/events/${eventId}${query}`),
        apiClient.get<Reminder[]>(`/reminders?itemType=event&itemId=${eventId}`),
      ]);
      return { event, reminder: reminders[0] ?? null };
    },
    ...FORM_QUERY,
  });
}

/** The task to edit. */
export function useTaskToEdit(taskId: string) {
  return useQuery({
    queryKey: [...queryKeys.tasks.detail(taskId), 'form'],
    queryFn: async () => {
      const [task, reminders] = await Promise.all([
        apiClient.get<Task>(`/tasks/${taskId}`),
        apiClient.get<Reminder[]>(`/reminders?itemType=task&itemId=${taskId}`),
      ]);
      return { task, reminder: reminders[0] ?? null };
    },
    ...FORM_QUERY,
  });
}

/**
 * What a sheet was last opened with. Closing resets the store at once while the sheet is
 * still sliding out, which would flash an empty "new" form.
 */
export function useLastOpened<T extends { open: boolean }>(state: T): T {
  const [last, setLast] = useState(state);
  if (state.open && state !== last) setLast(state);
  return state.open ? state : last;
}
