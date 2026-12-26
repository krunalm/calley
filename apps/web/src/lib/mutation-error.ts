import { toast } from 'sonner';

import { ApiError } from '@/lib/api-client';

/** Codes whose message is written for the person who made the request. */
const EXPLAINED_CODES = new Set(['NOT_FOUND', 'CONFLICT', 'FORBIDDEN', 'INVALID_RRULE']);

/**
 * Tell the user a change failed. Says why when the server gave a usable reason, and
 * stays quiet when the API client has already shown a message for the same failure.
 */
export function toastMutationError(err: unknown, fallback: string): void {
  if (err instanceof ApiError) {
    const { status, error } = err;
    if (status === 0 || status === 401 || status === 429) return;
    if (EXPLAINED_CODES.has(error?.code) || status === 422) {
      toast.error(error.message || fallback);
      return;
    }
  }
  toast.error(fallback);
}
