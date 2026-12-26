import { useCurrentUser } from '@/hooks/use-auth';

import type { TimeFormat } from '@/lib/calendar-dates';

/** The week start and clock format chosen in the profile settings. */
export function useDisplayPreferences(): { weekStartsOn: 0 | 1; timeFormat: TimeFormat } {
  const { data: user } = useCurrentUser();
  return { weekStartsOn: user?.weekStart ?? 0, timeFormat: user?.timeFormat ?? '12h' };
}
