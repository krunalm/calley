import { API_URL, ApiError } from '@/lib/api-client';
import { queryKeys } from '@/lib/query-keys';

import type { User } from '@calley/shared';
import type { QueryClient } from '@tanstack/react-query';

/**
 * The signed-in user, or null when nobody is. Throws when the server could not say:
 * an outage must not be mistaken for being signed out.
 *
 * Calls fetch directly because the API client reacts to a 401 by redirecting, which is
 * the decision the route guards are here to make.
 */
export async function loadSessionUser(queryClient: QueryClient): Promise<User | null> {
  try {
    return await queryClient.ensureQueryData<User>({
      queryKey: queryKeys.user.me,
      queryFn: async () => {
        const res = await fetch(`${API_URL}/auth/me`, { credentials: 'include' });
        if (!res.ok) {
          throw new ApiError(res.status, {
            code: res.status === 401 ? 'UNAUTHORIZED' : 'SERVER_ERROR',
            message: `The server answered with an error (${res.status}).`,
          });
        }
        return res.json();
      },
      staleTime: 5 * 60 * 1000,
      retry: false,
    });
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) return null;
    throw err;
  }
}
