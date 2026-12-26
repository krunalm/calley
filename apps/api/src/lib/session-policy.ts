import { and, gt, inArray } from 'drizzle-orm';

import { db } from '../db';
import { sessions } from '../db/schema';

const DAY_MS = 24 * 60 * 60 * 1000;

/** A session unused for this long is ended. */
export const SESSION_IDLE_TIMEOUT_MS = 7 * DAY_MS;

/**
 * A session is ended this long after login however active it is. Lucia extends
 * `expiresAt` on use, so without this a stolen but active session never expires.
 */
export const SESSION_MAX_AGE_MS = 90 * DAY_MS;

/** Whether the idle or the absolute limit has passed. Unreadable dates count as expired. */
export function isSessionExpired(
  session: { lastActiveAt: Date | string; createdAt: Date | string },
  now = Date.now(),
): boolean {
  const idle = now - new Date(session.lastActiveAt).getTime();
  const age = now - new Date(session.createdAt).getTime();
  return !(idle <= SESSION_IDLE_TIMEOUT_MS && age <= SESSION_MAX_AGE_MS);
}

/** Which of the given sessions could still authenticate a request. */
export async function findLiveSessionIds(ids: string[]): Promise<Set<string>> {
  const now = Date.now();
  const rows = await db
    .select({ id: sessions.id })
    .from(sessions)
    .where(
      and(
        inArray(sessions.id, ids),
        gt(sessions.expiresAt, new Date(now)),
        gt(sessions.lastActiveAt, new Date(now - SESSION_IDLE_TIMEOUT_MS)),
        gt(sessions.createdAt, new Date(now - SESSION_MAX_AGE_MS)),
      ),
    );
  return new Set(rows.map((row) => row.id));
}
