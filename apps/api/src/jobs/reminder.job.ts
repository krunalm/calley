import { Worker } from 'bullmq';
import { formatInTimeZone } from 'date-fns-tz';
import { and, eq, isNull, lte } from 'drizzle-orm';

import { db } from '../db';
import { events, reminders, tasks, users } from '../db/schema';
import { reminderNotificationEmail } from '../emails/reminder-notification';
import { sendEmail } from '../lib/email';
import { logger } from '../lib/logger';
import { bullmqConnection, QUEUE_NAMES, registerWorker } from '../lib/queue';
import { pushSubscriptionService } from '../services/push-subscription.service';
import { reminderService } from '../services/reminder.service';
import { sseService } from '../services/sse.service';

import type { ReminderAnchor, ReminderRow } from '../services/reminder.service';

// ─── Job Payload Type ──────────────────────────────────────────────

interface ReminderJobData {
  reminderId: string;
  userId: string;
  itemType: 'event' | 'task';
  itemId: string;
  method: 'push' | 'email' | 'both';
}

// ─── Helper: Resolve parent item info ──────────────────────────────

interface StoredItem {
  title: string;
  isDeleted: boolean;
  /**
   * When the item happens. Null when it still exists but currently has nothing to
   * fire against — a task whose due date was cleared.
   */
  anchor: ReminderAnchor | null;
}

/** What a notification says. */
interface ResolvedItemInfo {
  title: string;
  time: Date;
}

async function loadItem(
  userId: string,
  itemType: string,
  itemId: string,
): Promise<StoredItem | null> {
  const row =
    itemType === 'event'
      ? await db.query.events.findFirst({
          where: and(eq(events.id, itemId), eq(events.userId, userId)),
          columns: {
            title: true,
            startAt: true,
            deletedAt: true,
            rrule: true,
            timezone: true,
            exDates: true,
          },
        })
      : await db.query.tasks.findFirst({
          where: and(eq(tasks.id, itemId), eq(tasks.userId, userId)),
          columns: {
            title: true,
            dueAt: true,
            deletedAt: true,
            rrule: true,
            timezone: true,
            exDates: true,
          },
        });
  if (!row) return null;

  const start = 'startAt' in row ? row.startAt : row.dueAt;
  return {
    title: row.title,
    isDeleted: row.deletedAt !== null,
    anchor: start && {
      start,
      rrule: row.rrule ?? null,
      timezone: row.timezone ?? null,
      exDates: row.exDates ?? null,
    },
  };
}

// ─── Helper: Send email notification ───────────────────────────────

async function sendReminderEmail(
  user: { email: string; timezone: string | null },
  itemType: 'event' | 'task',
  itemInfo: ResolvedItemInfo,
  minutesBefore: number,
): Promise<void> {
  const timezone = user.timezone || 'UTC';

  const appBaseUrl = process.env.CORS_ORIGIN || 'http://localhost:3000';
  // The link points at the item's day on the user's own calendar. Formatting the
  // UTC instant on the server (UTC in every deployed container) sent users in
  // other timezones to the wrong — often previous — day.
  const dateParam = formatInTimeZone(itemInfo.time, timezone, 'yyyy-MM-dd');
  const appUrl = `${appBaseUrl}/calendar?date=${dateParam}&view=day`;

  const timeFormatted = formatInTimeZone(itemInfo.time, timezone, "EEE, MMM d 'at' h:mm a");

  const { html, text } = reminderNotificationEmail({
    itemType,
    title: itemInfo.title,
    time: timeFormatted,
    minutesBefore,
    appUrl,
  });

  await sendEmail({
    to: user.email,
    subject: `Reminder: ${itemInfo.title}`,
    html,
    text,
  });
}

// ─── Helper: Send push notification via Web Push ────────────────────

async function sendReminderPush(
  userId: string,
  timezone: string | null,
  itemType: 'event' | 'task',
  itemInfo: ResolvedItemInfo,
): Promise<void> {
  const appBaseUrl = process.env.CORS_ORIGIN || 'http://localhost:3000';
  const dateParam = formatInTimeZone(itemInfo.time, timezone || 'UTC', 'yyyy-MM-dd');
  const url = `${appBaseUrl}/calendar?date=${dateParam}&view=day`;

  await pushSubscriptionService.sendPushToUser(userId, {
    title: `Reminder: ${itemInfo.title}`,
    body: itemType === 'event' ? 'Upcoming event' : 'Task due soon',
    url,
  });
}

// ─── Job Processor ─────────────────────────────────────────────────

/**
 * How early a job may run relative to the stored trigger time. Covers clock skew
 * between the API, Redis and PostgreSQL.
 */
const EARLY_TOLERANCE_MS = 60_000;

/**
 * Process a single reminder job. Exported so the delivery rules can be unit
 * tested without standing up a BullMQ worker and a Redis connection.
 *
 * `isFinalAttempt` tells it that a failure will not be retried.
 */
export async function processReminderJob(
  data: ReminderJobData,
  isFinalAttempt = false,
): Promise<void> {
  const { reminderId, userId, itemType, itemId, method } = data;

  logger.info({ reminderId, userId, itemType, itemId, method }, 'Processing reminder job');

  // 1. Atomically claim the reminder BEFORE delivering it, so that two workers
  //    holding duplicate jobs (after a restart, or a stalled job retried) cannot
  //    both deliver. Marking sentAt up front also means a worker crash mid-delivery
  //    does not double-send; the trade-off — a crash losing one reminder — is the
  //    safer side of at-most-once for notifications.
  //
  //    The time check makes jobs left over from before a reschedule harmless: the
  //    reminder is not due yet, so there is nothing to claim.
  const [claimed] = (await db
    .update(reminders)
    .set({ sentAt: new Date() })
    .where(
      and(
        eq(reminders.id, reminderId),
        isNull(reminders.sentAt),
        lte(reminders.triggerAt, new Date(Date.now() + EARLY_TOLERANCE_MS)),
      ),
    )
    .returning()) as ReminderRow[];

  if (!claimed) {
    logger.info({ reminderId }, 'Reminder already sent, moved or deleted, skipping');
    return;
  }

  // Release the claim when this attempt cannot deliver, so a later attempt
  // still can. Failure to release is logged but not fatal: a failed release falls
  // back to at-most-once.
  const releaseClaim = async () => {
    try {
      await db.update(reminders).set({ sentAt: null }).where(eq(reminders.id, reminderId));
    } catch (err) {
      logger.error({ err, reminderId }, 'Failed to release reminder claim after error');
    }
  };

  // Set once the item is known to repeat: moves the reminder to its next occurrence.
  let roll: (() => Promise<void>) | null = null;

  try {
    // 2. Verify parent event/task exists and is not deleted
    const item = await loadItem(userId, itemType, itemId);

    if (!item || item.isDeleted) {
      logger.info({ reminderId, itemType, itemId }, 'Parent item deleted, skipping reminder');
      // The claim stands: the reminder is retired, which is the point.
      return;
    }

    // The item is still there but currently has no time to fire against — a task
    // whose due date was cleared. Release the claim so the reminder stays pending:
    // restoring the due date resynchronises it.
    const { anchor } = item;
    if (!anchor) {
      logger.info(
        { reminderId, itemType, itemId },
        'Item has no due date, leaving reminder pending until one is set',
      );
      await releaseClaim();
      return;
    }

    const info: ResolvedItemInfo = { title: item.title, time: anchor.start };

    if (anchor.rrule) {
      const occurredAt = new Date(claimed.triggerAt.getTime() + claimed.minutesBefore * 60 * 1000);
      roll = () => reminderService.rollReminder(claimed, anchor, occurredAt);

      const occurrence = await reminderService.nextOccurrence(
        itemType,
        itemId,
        anchor,
        new Date(occurredAt.getTime() - 1),
      );
      if (occurrence?.start.getTime() !== occurredAt.getTime()) {
        logger.info({ reminderId }, 'Occurrence no longer exists, moving on to the next one');
        await roll();
        return;
      }
      info.time = occurredAt;
      const title = occurrence.override?.overrides.title;
      if (typeof title === 'string') info.title = title;
    }

    // 3. Load the recipient's email + timezone once, for both channels.
    const user = await db.query.users.findFirst({
      where: eq(users.id, userId),
      columns: { email: true, timezone: true },
    });

    if (!user) {
      logger.warn({ userId }, 'User not found for reminder delivery');
      return;
    }

    // 4. Email first: it is the channel whose failure is retried, and a push that
    //    had already gone out would be repeated on every retry.
    if (method === 'email' || method === 'both') {
      await sendReminderEmail(user, itemType, info, claimed.minutesBefore);
    }
    if (method === 'push' || method === 'both') {
      try {
        await sendReminderPush(userId, user.timezone, itemType, info);
      } catch (err) {
        if (method === 'push') throw err;
        logger.error({ err, reminderId }, 'Reminder email sent but push failed');
      }
    }

    // 5. Emit reminder:fired on SSE for in-app toast
    sseService.emit(userId, 'reminder:fired', {
      reminderId,
      itemType,
      itemId,
      title: info.title,
    });

    logger.info({ reminderId, method }, 'Reminder sent successfully');
  } catch (err) {
    // Hand the reminder back so BullMQ's retry (this rethrow) can try again,
    // instead of a transient error permanently consuming it. Once retries are
    // exhausted a recurring reminder gives up on this occurrence only.
    if (isFinalAttempt && roll) await rollSafely(roll, reminderId);
    else await releaseClaim();
    throw err;
  }

  if (roll) await rollSafely(roll, reminderId);
}

/** Roll after delivery. A failure must not look like a failed delivery. */
async function rollSafely(roll: () => Promise<void>, reminderId: string): Promise<void> {
  try {
    await roll();
  } catch (err) {
    // The next start re-arms it (see ReminderService.reEnqueueMissedReminders).
    logger.error({ err, reminderId }, 'Failed to move reminder to its next occurrence');
  }
}

// ─── Worker ────────────────────────────────────────────────────────

export function startReminderWorker(): Worker {
  const worker = new Worker<ReminderJobData>(
    QUEUE_NAMES.REMINDERS,
    async (job) => processReminderJob(job.data, job.attemptsMade + 1 >= (job.opts.attempts ?? 1)),
    {
      connection: bullmqConnection,
      concurrency: 10,
    },
  );

  worker.on('completed', (job) => {
    logger.debug({ jobId: job.id }, 'Reminder job completed');
  });

  worker.on('failed', (job, err) => {
    logger.error(
      { jobId: job?.id, err: err.message, attemptsMade: job?.attemptsMade },
      'Reminder job failed',
    );
  });

  registerWorker(worker);
  return worker;
}
