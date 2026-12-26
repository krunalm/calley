import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import { apiClient } from '@/lib/api-client';
import { toastMutationError } from '@/lib/mutation-error';
import { applyOptimisticEdit, isInScope, optimisticId } from '@/lib/occurrence';
import { queryKeys } from '@/lib/query-keys';

import type { CreateEventInput, EditScope, Event, UpdateEventInput } from '@calley/shared';
import type { QueryClient } from '@tanstack/react-query';

type EventsCache = [readonly unknown[], Event[]][];

/** Fields that say when an event happens, and so belong to one occurrence. */
const DATE_FIELDS = ['startAt', 'endAt', 'isAllDay', 'rrule'] as const;

/** Snapshot the event range caches for rollback. */
function snapshotEventCaches(queryClient: QueryClient): EventsCache {
  return queryClient
    .getQueriesData<Event[]>({ queryKey: queryKeys.events.all })
    .filter((entry): entry is [readonly unknown[], Event[]] => Array.isArray(entry[1]));
}

/** Rewrite every cached range, returning what they held before. */
async function updateEventCaches(queryClient: QueryClient, update: (events: Event[]) => Event[]) {
  await queryClient.cancelQueries({ queryKey: queryKeys.events.all });
  const snapshot = snapshotEventCaches(queryClient);
  for (const [key, events] of snapshot) queryClient.setQueryData(key, update(events));
  return { snapshot };
}

function restoreEventCaches(queryClient: QueryClient, snapshot: EventsCache | undefined) {
  for (const [key, events] of snapshot ?? []) queryClient.setQueryData(key, events);
}

/** `/events/:id` with the occurrence and scope a change is aimed at. */
function eventPath(eventId: string, scope?: EditScope, instanceDate?: string): string {
  const params = new URLSearchParams();
  if (scope) params.set('scope', scope);
  if (instanceDate) params.set('instanceDate', instanceDate);
  const qs = params.toString();
  return `/events/${eventId}${qs ? `?${qs}` : ''}`;
}

export function useCreateEvent() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: CreateEventInput) => apiClient.post<Event>('/events', data),
    onMutate: async (data) => {
      const now = new Date().toISOString();
      const placeholder: Event = {
        id: optimisticId(),
        userId: '',
        categoryId: data.categoryId,
        title: data.title,
        description: data.description ?? null,
        location: data.location ?? null,
        startAt: data.startAt,
        endAt: data.endAt,
        isAllDay: data.isAllDay ?? false,
        color: data.color ?? null,
        visibility: data.visibility ?? 'private',
        rrule: data.rrule ?? null,
        timezone: null,
        exDates: [],
        recurringEventId: null,
        originalDate: null,
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
      };
      return updateEventCaches(queryClient, (events) => [...events, placeholder]);
    },
    onSuccess: () => {
      toast.success('Event created');
    },
    onError: (err, _vars, context) => {
      restoreEventCaches(queryClient, context?.snapshot);
      toastMutationError(err, 'Failed to create event');
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.events.all });
    },
  });
}

interface EventTargetVars {
  eventId: string;
  scope?: EditScope;
  /** The occurrence of a series that was edited; the times sent with it are its own. */
  instanceDate?: string;
}

export function useUpdateEvent() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      eventId,
      data,
      scope,
      instanceDate,
    }: EventTargetVars & { data: UpdateEventInput }) =>
      apiClient.patch<Event>(eventPath(eventId, scope, instanceDate), data),
    onMutate: ({ eventId, data, scope, instanceDate }) =>
      updateEventCaches(queryClient, (events) =>
        applyOptimisticEdit(events, { id: eventId, scope, instanceDate }, data, DATE_FIELDS),
      ),
    onSuccess: () => {
      toast.success('Event updated');
    },
    onError: (err, _vars, context) => {
      restoreEventCaches(queryClient, context?.snapshot);
      toastMutationError(err, 'Failed to update event');
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.events.all });
    },
  });
}

export function useDeleteEvent() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ eventId, scope, instanceDate }: EventTargetVars) =>
      apiClient.delete(eventPath(eventId, scope, instanceDate)),
    onMutate: ({ eventId, scope, instanceDate }) =>
      updateEventCaches(queryClient, (events) =>
        events.filter((event) => !isInScope(event, { id: eventId, scope, instanceDate })),
      ),
    onSuccess: () => {
      toast.success('Event deleted');
    },
    onError: (err, _vars, context) => {
      restoreEventCaches(queryClient, context?.snapshot);
      toastMutationError(err, 'Failed to delete event');
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.events.all });
    },
  });
}

/** Copies an event as a new one-off; for a series, the given occurrence. */
export function useDuplicateEvent() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ eventId, instanceDate }: Omit<EventTargetVars, 'scope'>) =>
      apiClient.post<Event>(
        `/events/${eventId}/duplicate${
          instanceDate ? `?instanceDate=${encodeURIComponent(instanceDate)}` : ''
        }`,
      ),
    onSuccess: () => {
      toast.success('Event duplicated');
      queryClient.invalidateQueries({ queryKey: queryKeys.events.all });
    },
    onError: (err) => toastMutationError(err, 'Failed to duplicate event'),
  });
}
