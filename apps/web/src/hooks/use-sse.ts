import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { toast } from 'sonner';

import { API_URL, verifySession } from '@/lib/api-client';
import { queryKeys } from '@/lib/query-keys';

/** Maximum reconnect delay in ms (30 seconds) */
const MAX_RECONNECT_DELAY = 30_000;

/** Base reconnect delay in ms */
const BASE_RECONNECT_DELAY = 1_000;

/**
 * How long to gather pushed changes before refetching. The stream also echoes this
 * tab's own edits, and one user action can cause several messages.
 */
const REFRESH_DELAY = 150;

const { events, tasks, categories } = queryKeys;

/** Which cached data each pushed message makes out of date. */
const STALE_AFTER: Record<string, readonly (readonly string[])[]> = {
  'event:created': [events.all],
  'event:updated': [events.all],
  'event:deleted': [events.all],
  'task:created': [tasks.all],
  'task:updated': [tasks.all],
  'task:deleted': [tasks.all],
  // Events and tasks reference categories
  'category:updated': [categories.all, events.all, tasks.all],
  'category:deleted': [categories.all, events.all, tasks.all],
};

/**
 * Hook that establishes an SSE connection to the backend and
 * invalidates relevant TanStack Query caches on server-pushed events.
 *
 * Must be used inside a QueryClientProvider.
 * Call once at the app root level (e.g., in the authenticated layout).
 */
export function useSSE() {
  const queryClient = useQueryClient();

  useEffect(() => {
    let source: EventSource | undefined;
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
    let refreshTimer: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;
    let isReconnect = false;
    const stale = new Set<readonly string[]>();

    function markStale(keys: readonly (readonly string[])[]) {
      for (const key of keys) stale.add(key);
      refreshTimer ??= setTimeout(() => {
        refreshTimer = undefined;
        for (const queryKey of stale) queryClient.invalidateQueries({ queryKey });
        stale.clear();
      }, REFRESH_DELAY);
    }

    function connect() {
      // withCredentials ensures the session cookie is sent with the request.
      const es = new EventSource(`${API_URL}/stream`, { withCredentials: true });
      source = es;

      es.onopen = () => {
        failures = 0;
        // Whatever changed while disconnected was never pushed here.
        if (isReconnect) markStale([categories.all, events.all, tasks.all]);
        isReconnect = true;
      };

      for (const [type, keys] of Object.entries(STALE_AFTER)) {
        es.addEventListener(type, () => markStale(keys));
      }

      es.addEventListener('reminder:fired', (e) => {
        try {
          const data = JSON.parse(e.data) as { title: string; itemType: string };
          const label = data.itemType === 'task' ? 'Task' : 'Event';
          toast.info(`${label} reminder: ${data.title}`, { duration: 8000 });
        } catch {
          toast.info('You have a reminder', { duration: 8000 });
        }
      });

      es.onerror = () => {
        es.close();
        failures++;
        // The stream cannot tell a network blip from being signed out elsewhere, and
        // the server closes it when a session ends.
        void verifySession();

        // Exponential backoff with jitter
        const backoff = BASE_RECONNECT_DELAY * Math.pow(2, failures - 1);
        const delay = Math.min(backoff + Math.random() * 1000, MAX_RECONNECT_DELAY);
        reconnectTimer = setTimeout(connect, delay);
      };
    }

    connect();

    return () => {
      clearTimeout(reconnectTimer);
      clearTimeout(refreshTimer);
      source?.close();
    };
  }, [queryClient]);
}
