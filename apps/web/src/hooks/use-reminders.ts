import { useMutation } from '@tanstack/react-query';

import { apiClient } from '@/lib/api-client';
import { toastMutationError } from '@/lib/mutation-error';

import type { CreateReminderInput, Reminder } from '@calley/shared';

type ItemType = Reminder['itemType'];

interface ReplaceReminderVars {
  itemType: ItemType;
  itemId: string;
  /** Lead time of the reminder being replaced, if there was one. */
  previousMinutes: number | null;
  /** The new reminder, or null for none. */
  next: Pick<CreateReminderInput, 'minutesBefore' | 'method'> | null;
}

/** Change, add or remove the reminder chosen in the edit form. */
export function useReplaceReminder() {
  return useMutation({
    mutationFn: async ({ itemType, itemId, previousMinutes, next }: ReplaceReminderVars) => {
      // Looked up again rather than taken from the form: saving "this and following"
      // moves on to a new item, whose copied reminders have ids of their own.
      const current = await apiClient.get<Reminder[]>(
        `/reminders?itemType=${itemType}&itemId=${itemId}`,
      );
      // The new one first, so a failure leaves the old reminder standing.
      if (next) await apiClient.post('/reminders', { itemType, itemId, ...next });
      const outdated = current.filter((r) => r.minutesBefore === previousMinutes);
      await Promise.all(outdated.map((r) => apiClient.delete(`/reminders/${r.id}`)));
    },
    onError: (err) => toastMutationError(err, 'The reminder could not be changed'),
  });
}
