import { describe, expect, it, vi } from 'vitest';

vi.mock('../../db', () => ({ db: {} }));

import { isSessionExpired, SESSION_IDLE_TIMEOUT_MS, SESSION_MAX_AGE_MS } from '../session-policy';

describe('isSessionExpired', () => {
  const now = Date.parse('2026-06-01T00:00:00Z');
  const session = (idle: number, age: number) => ({
    lastActiveAt: new Date(now - idle),
    createdAt: new Date(now - age),
  });

  it.each([
    ['active and recent', 0, 1000, false],
    ['idle too long', SESSION_IDLE_TIMEOUT_MS + 1, SESSION_IDLE_TIMEOUT_MS + 1, true],
    ['active but past the maximum age', 0, SESSION_MAX_AGE_MS + 1, true],
  ])('%s', (_name, idle, age, expired) => {
    expect(isSessionExpired(session(idle, age), now)).toBe(expired);
  });

  it('treats unreadable dates as expired', () => {
    expect(isSessionExpired({ lastActiveAt: new Date(NaN), createdAt: new Date(now) }, now)).toBe(
      true,
    );
  });
});
