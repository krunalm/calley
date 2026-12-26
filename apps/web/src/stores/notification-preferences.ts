import { create } from 'zustand';
import { persist } from 'zustand/middleware';

import { STORAGE_KEYS } from '@/lib/device-data';

interface NotificationPreferences {
  defaultReminderMinutes: string; // '0' | '5' | '15' | '30' | '60' | '1440' | 'none'
  defaultReminderMethod: string; // 'push' | 'email' | 'both' | 'none'
  emailNotifications: boolean;

  setDefaultReminderMinutes: (value: string) => void;
  setDefaultReminderMethod: (value: string) => void;
  setEmailNotifications: (value: boolean) => void;
}

export const useNotificationPreferences = create<NotificationPreferences>()(
  persist(
    (set) => ({
      defaultReminderMinutes: '15',
      defaultReminderMethod: 'push',
      emailNotifications: true,

      setDefaultReminderMinutes: (value) => set({ defaultReminderMinutes: value }),
      setDefaultReminderMethod: (value) => set({ defaultReminderMethod: value }),
      setEmailNotifications: (value) => set({ emailNotifications: value }),
    }),
    {
      name: STORAGE_KEYS.notificationPreferences,
    },
  ),
);

/**
 * What a new event or task starts with. The method "None" in the settings means no
 * reminder at all, and email is only used while email reminders are switched on.
 */
export function useReminderDefaults(): {
  minutes: string;
  method: 'push' | 'email' | 'both';
} {
  const minutes = useNotificationPreferences((s) => s.defaultReminderMinutes);
  const method = useNotificationPreferences((s) => s.defaultReminderMethod);
  const emailEnabled = useNotificationPreferences((s) => s.emailNotifications);

  return {
    minutes: method === 'none' ? 'none' : minutes,
    method: emailEnabled && (method === 'email' || method === 'both') ? method : 'push',
  };
}
