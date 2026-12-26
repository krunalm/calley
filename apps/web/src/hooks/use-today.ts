import { startOfDay } from 'date-fns';
import { toZonedTime } from 'date-fns-tz';
import { useEffect, useState } from 'react';

import { useUserTimezone } from '@/hooks/use-user-timezone';

/** Today on the user's calendar, moving on at their midnight rather than on reload. */
export function useToday(): Date {
  const timezone = useUserTimezone();
  const [today, setToday] = useState(() => startOfDay(toZonedTime(new Date(), timezone)));

  useEffect(() => {
    const update = () => {
      const next = startOfDay(toZonedTime(new Date(), timezone));
      setToday((current) => (current.getTime() === next.getTime() ? current : next));
    };
    update();
    const interval = setInterval(update, 30_000);
    return () => clearInterval(interval);
  }, [timezone]);

  return today;
}
