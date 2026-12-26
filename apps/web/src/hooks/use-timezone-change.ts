import { useEffect, useRef } from 'react';

import { useUserTimezone } from '@/hooks/use-user-timezone';
import { browserTimezone } from '@/lib/browser-timezone';
import { useCalendarStore } from '@/stores/calendar-store';

/**
 * Keeps "today" and the day being shown on the user's profile timezone — once the
 * profile has loaded, and whenever it is changed in the settings.
 *
 * The browser's own timezone can change too (the user travels). Everything is shown
 * in the profile timezone, so no times change, but the wall-clock date held in the
 * store was built from the old offset and has to be taken again.
 */
export function useTimezoneChange() {
  const timezone = useUserTimezone();
  const setTimezone = useCalendarStore((s) => s.setTimezone);
  const navigate = useCalendarStore((s) => s.navigate);
  const lastBrowserTimezone = useRef(browserTimezone());

  useEffect(() => setTimezone(timezone), [timezone, setTimezone]);

  useEffect(() => {
    const interval = setInterval(() => {
      const current = browserTimezone();
      if (current === lastBrowserTimezone.current) return;
      lastBrowserTimezone.current = current;
      navigate('today');
    }, 60_000);

    return () => clearInterval(interval);
  }, [navigate]);
}
