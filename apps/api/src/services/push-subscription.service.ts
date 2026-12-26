import { and, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import { sendNotification, setVapidDetails } from 'web-push';

import { db } from '../db';
import { userPushSubscriptions } from '../db/schema';
import { AppError } from '../lib/errors';
import { logger } from '../lib/logger';

import type { CreatePushSubscriptionInput } from '@calley/shared';

// ─── VAPID Configuration ────────────────────────────────────────────

const VAPID_PUBLIC_KEY = process.env.VAPID_PUBLIC_KEY || '';
const VAPID_PRIVATE_KEY = process.env.VAPID_PRIVATE_KEY || '';
const VAPID_SUBJECT = process.env.VAPID_SUBJECT || 'mailto:noreply@calley.app';

if (VAPID_PUBLIC_KEY && VAPID_PRIVATE_KEY) {
  setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);
  logger.info('VAPID keys configured for Web Push');
} else {
  logger.warn('VAPID keys not configured — Web Push notifications will be disabled');
}

// ─── Constants ──────────────────────────────────────────────────────

/**
 * Subscriptions retained per user.
 *
 * A subscription is created per browser profile and never expires on its own,
 * so without a cap a user who clears site data repeatedly accumulates dead
 * endpoints, and every notification fans out over all of them. Beyond the cap
 * the oldest are dropped — the browser in front of the user just registered.
 */
const MAX_SUBSCRIPTIONS_PER_USER = 20;

// A subscription is an outbound request destination, including on retries
// using rows registered before endpoint validation was introduced.
export function isTrustedPushEndpoint(endpoint: string): boolean {
  const url = URL.parse(endpoint);
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.hash) return false;
  const configured = process.env.PUSH_ALLOWED_ORIGINS?.split(',').map((origin) => origin.trim());
  if (configured?.includes(url.origin)) return true;
  if (url.port) return false;
  return (
    ['fcm.googleapis.com', 'android.googleapis.com'].includes(url.hostname) ||
    ['push.services.mozilla.com', 'push.apple.com', 'notify.windows.com'].some(
      (domain) => url.hostname === domain || url.hostname.endsWith(`.${domain}`),
    )
  );
}

// ─── Types ──────────────────────────────────────────────────────────

interface PushSubscriptionRow {
  id: string;
  userId: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  userAgent: string | null;
  createdAt: Date;
}

interface PushSubscriptionResponse {
  id: string;
  userId: string;
  endpoint: string;
  userAgent: string | null;
  createdAt: string;
}

// ─── Helpers ────────────────────────────────────────────────────────

function toResponse(row: PushSubscriptionRow): PushSubscriptionResponse {
  return {
    id: row.id,
    userId: row.userId,
    endpoint: row.endpoint,
    userAgent: row.userAgent,
    createdAt: row.createdAt.toISOString(),
  };
}

// ─── Service ────────────────────────────────────────────────────────

export class PushSubscriptionService {
  /**
   * Register a new push subscription for a user.
   * If a subscription with the same endpoint already exists, update it.
   */
  async subscribe(
    userId: string,
    data: CreatePushSubscriptionInput,
  ): Promise<PushSubscriptionResponse> {
    if (!isTrustedPushEndpoint(data.endpoint)) {
      throw new AppError(422, 'VALIDATION_ERROR', 'Unsupported push service origin');
    }
    const row = await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT id FROM users WHERE id = ${userId} FOR UPDATE`);
      // The endpoint identifies a browser, not a person. Whoever subscribed it last is
      // the one using it; an earlier account must stop receiving notifications there.
      await tx
        .delete(userPushSubscriptions)
        .where(
          and(
            eq(userPushSubscriptions.endpoint, data.endpoint),
            ne(userPushSubscriptions.userId, userId),
          ),
        );
      const keys = { p256dh: data.p256dh, auth: data.auth, userAgent: data.userAgent ?? null };
      const [registered] = await tx
        .insert(userPushSubscriptions)
        .values({ userId, endpoint: data.endpoint, ...keys })
        .onConflictDoUpdate({
          target: [userPushSubscriptions.userId, userPushSubscriptions.endpoint],
          set: keys,
        })
        .returning();
      // Retain the current device even when it is re-registering an old row.
      const excess = tx
        .select({ id: userPushSubscriptions.id })
        .from(userPushSubscriptions)
        .where(
          and(
            eq(userPushSubscriptions.userId, userId),
            ne(userPushSubscriptions.id, registered.id),
          ),
        )
        .orderBy(desc(userPushSubscriptions.createdAt), desc(userPushSubscriptions.id))
        .offset(MAX_SUBSCRIPTIONS_PER_USER - 1);
      await tx.delete(userPushSubscriptions).where(inArray(userPushSubscriptions.id, excess));
      return registered;
    });
    return toResponse(row);
  }

  /**
   * Remove a push subscription by ID with ownership check.
   */
  async unsubscribe(userId: string, subscriptionId: string): Promise<void> {
    const subscription = await db.query.userPushSubscriptions.findFirst({
      where: and(
        eq(userPushSubscriptions.id, subscriptionId),
        eq(userPushSubscriptions.userId, userId),
      ),
    });

    if (!subscription) {
      throw new AppError(404, 'NOT_FOUND', 'Push subscription not found');
    }

    await db
      .delete(userPushSubscriptions)
      .where(
        and(eq(userPushSubscriptions.id, subscriptionId), eq(userPushSubscriptions.userId, userId)),
      );

    logger.info({ userId, subscriptionId }, 'Push subscription deleted');
  }

  /**
   * List all push subscriptions for a user.
   */
  async listSubscriptions(userId: string): Promise<PushSubscriptionResponse[]> {
    const rows = await db.query.userPushSubscriptions.findMany({
      where: eq(userPushSubscriptions.userId, userId),
      orderBy: (s, { desc }) => [desc(s.createdAt)],
    });

    return rows.map((r) => toResponse(r as PushSubscriptionRow));
  }

  /**
   * Send a push notification to all subscriptions for a user.
   * Removes expired/invalid subscriptions automatically.
   */
  async sendPushToUser(
    userId: string,
    payload: { title: string; body: string; icon?: string; url?: string },
  ): Promise<void> {
    if (!VAPID_PUBLIC_KEY || !VAPID_PRIVATE_KEY) {
      logger.debug({ userId }, 'Web Push disabled — VAPID keys not configured');
      return;
    }

    const subscriptions = await db.query.userPushSubscriptions.findMany({
      where: eq(userPushSubscriptions.userId, userId),
    });

    if (subscriptions.length === 0) return;

    const payloadStr = JSON.stringify(payload);
    const expired: string[] = [];

    await Promise.allSettled(
      subscriptions.map(async (sub) => {
        if (!isTrustedPushEndpoint(sub.endpoint)) {
          logger.warn({ subscriptionId: sub.id }, 'Skipping untrusted push service');
          return;
        }
        try {
          await sendNotification(
            {
              endpoint: sub.endpoint,
              keys: {
                p256dh: sub.p256dh,
                auth: sub.auth,
              },
            },
            payloadStr,
            { timeout: 10_000 },
          );
        } catch (err: unknown) {
          const statusCode = (err as { statusCode?: number }).statusCode;
          if (statusCode === 404 || statusCode === 410) {
            // Subscription expired or unsubscribed — mark for removal
            expired.push(sub.id);
            logger.info({ subscriptionId: sub.id }, 'Push subscription expired, removing');
          } else {
            logger.warn({ statusCode, subscriptionId: sub.id }, 'Failed to send push notification');
          }
        }
      }),
    );

    // Clean up expired subscriptions in one statement rather than one round
    // trip per endpoint.
    if (expired.length > 0) {
      try {
        await db.delete(userPushSubscriptions).where(inArray(userPushSubscriptions.id, expired));
      } catch (err) {
        logger.warn({ err, count: expired.length }, 'Failed to prune expired push subscriptions');
      }
    }
  }

  /**
   * Get the public VAPID key for the frontend to use when subscribing.
   */
  getVapidPublicKey(): string {
    return VAPID_PUBLIC_KEY;
  }
}

export const pushSubscriptionService = new PushSubscriptionService();
