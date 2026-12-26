import { apiClient } from '@/lib/api-client';

import type { PushSubscription as PushSub } from '@calley/shared';

/*
 * What Calley keeps in this browser rather than on the server. It belongs to whoever
 * is signed in, so it must not outlive them on a shared machine.
 */

export const STORAGE_KEYS = {
  owner: 'calley_user_id',
  hiddenCategories: 'calley_hidden_categories',
  recentSearches: 'calley_recent_searches',
  notificationPreferences: 'calley-notification-prefs',
} as const;

/** Forget everything stored in this browser. In-memory state goes with the page reload. */
export function clearDeviceData(): void {
  try {
    for (const key of Object.values(STORAGE_KEYS)) localStorage.removeItem(key);
  } catch {
    // Storage unavailable — then there is nothing in it either
  }
}

/**
 * Note who is using this browser, dropping what a previous account left behind when
 * its session ended without signing out. Returns whether anything was dropped.
 */
export function claimDevice(userId: string): boolean {
  try {
    const previous = localStorage.getItem(STORAGE_KEYS.owner);
    if (previous === userId) return false;
    if (previous) clearDeviceData();
    localStorage.setItem(STORAGE_KEYS.owner, userId);
    return !!previous;
  } catch {
    return false;
  }
}

/** Longest signing out waits for push to be switched off. */
const PUSH_TIMEOUT_MS = 3000;

/**
 * Stop this browser receiving the signed-in user's reminders. Never throws and never
 * blocks for long: failing to do this must not keep someone from signing out.
 */
export async function unsubscribeDevicePush(): Promise<void> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;

  const unsubscribe = async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    const subscription = await registration?.pushManager?.getSubscription();
    if (!subscription) return;
    await subscription.unsubscribe();
    const stored = await apiClient.get<PushSub[]>('/push-subscriptions');
    const own = stored.find((s) => s.endpoint === subscription.endpoint);
    if (own) await apiClient.delete(`/push-subscriptions/${own.id}`);
  };

  await Promise.race([
    unsubscribe().catch(() => {}),
    new Promise<void>((resolve) => setTimeout(resolve, PUSH_TIMEOUT_MS)),
  ]);
}
