import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/api-client', () => ({ apiClient: { get: vi.fn(), delete: vi.fn() } }));

import { apiClient } from '@/lib/api-client';

import { claimDevice, clearDeviceData, STORAGE_KEYS, unsubscribeDevicePush } from '../device-data';

const stored = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (key: string) => stored.get(key) ?? null,
  setItem: (key: string, value: string) => stored.set(key, value),
  removeItem: (key: string) => stored.delete(key),
});

describe('claimDevice', () => {
  beforeEach(() => stored.clear());

  it('keeps what belongs to the same user', () => {
    expect(claimDevice('ada')).toBe(false);
    stored.set(STORAGE_KEYS.recentSearches, '["dentist"]');
    expect(claimDevice('ada')).toBe(false);
    expect(stored.get(STORAGE_KEYS.recentSearches)).toBe('["dentist"]');
  });

  it('drops what another user left behind', () => {
    claimDevice('ada');
    stored.set(STORAGE_KEYS.recentSearches, '["dentist"]');
    expect(claimDevice('grace')).toBe(true);
    expect(stored.has(STORAGE_KEYS.recentSearches)).toBe(false);
    expect(claimDevice('grace')).toBe(false);
  });

  it('forgets everything on sign-out', () => {
    claimDevice('ada');
    clearDeviceData();
    expect(stored.size).toBe(0);
  });
});

describe('unsubscribeDevicePush', () => {
  const useServiceWorker = (serviceWorker: unknown) =>
    Object.defineProperty(navigator, 'serviceWorker', { value: serviceWorker, configurable: true });

  it('removes only the subscription of this browser', async () => {
    const unsubscribe = vi.fn();
    useServiceWorker({
      getRegistration: async () => ({
        pushManager: { getSubscription: async () => ({ endpoint: 'here', unsubscribe }) },
      }),
    });
    vi.mocked(apiClient.get).mockResolvedValue([
      { id: 'phone', endpoint: 'elsewhere' },
      { id: 'laptop', endpoint: 'here' },
    ]);

    await unsubscribeDevicePush();

    expect(unsubscribe).toHaveBeenCalled();
    expect(vi.mocked(apiClient.delete).mock.calls).toEqual([['/push-subscriptions/laptop']]);
  });

  it('never keeps someone from signing out', async () => {
    useServiceWorker({ getRegistration: () => Promise.reject(new Error('broken')) });
    await expect(unsubscribeDevicePush()).resolves.toBeUndefined();
  });
});
