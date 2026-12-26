import { and, count, eq, gt, gte, isNotNull, isNull, lt, or } from 'drizzle-orm';

import { db } from '../db';
import { eventExceptions, events, reminders, tasks } from '../db/schema';
import { AppError } from '../lib/errors';
import { logger } from '../lib/logger';
import { reminderQueue, withQueueTimeout } from '../lib/queue';
import { recurrenceService } from './recurrence.service';

import type { CreateReminderInput, ListRemindersQuery } from '@calley/shared';

// ─── Types ──────────────────────────────────────────────────────────

export interface ReminderRow {
  id: string;
  userId: string;
  itemType: string;
  itemId: string;
  minutesBefore: number;
  method: string;
  triggerAt: Date;
  sentAt: Date | null;
  createdAt: Date;
}

/** A transaction handle, or the pool itself. */
type Executor = Pick<typeof db, 'insert' | 'select'>;

type ItemType = 'event' | 'task';

/** When an item happens: once at `start`, or repeatedly if it has a rule. */
export interface ReminderAnchor {
  start: Date;
  rrule: string | null;
  timezone: string | null;
  exDates: Date[] | null;
}

interface ReminderResponse {
  id: string;
  userId: string;
  itemType: string;
  itemId: string;
  minutesBefore: number;
  method: string;
  triggerAt: string;
  sentAt: string | null;
  createdAt: string;
}

// ─── Helpers ────────────────────────────────────────────────────────

function toReminderResponse(row: ReminderRow): ReminderResponse {
  return {
    id: row.id,
    userId: row.userId,
    itemType: row.itemType,
    itemId: row.itemId,
    minutesBefore: row.minutesBefore,
    method: row.method,
    triggerAt: row.triggerAt.toISOString(),
    sentAt: row.sentAt ? row.sentAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  };
}

// ─── Constants ──────────────────────────────────────────────────────

/** Reminders pulled per page when rebuilding the queue after a restart. */
const REENQUEUE_PAGE_SIZE = 500;

/**
 * Reminders one item may carry.
 *
 * Each one is a durable row plus a delayed queue job, so an unbounded count is
 * an unbounded amount of scheduled work an authenticated caller can create
 * against a single event.
 */
const MAX_REMINDERS_PER_ITEM = 10;

const MINUTE_MS = 60 * 1000;

// ─── Service ────────────────────────────────────────────────────────

export class ReminderService {
  /**
   * When a reminder should next fire: `minutesBefore` ahead of the item, or — for a
   * recurring item — ahead of its next occurrence still far enough away. Null when
   * a series has no such occurrence left.
   *
   * A recurring item keeps a single reminder row that rolls from one occurrence to
   * the next (see `rollReminder`), so nothing has to be materialised per occurrence.
   */
  async nextTrigger(
    itemType: ItemType,
    itemId: string,
    anchor: ReminderAnchor,
    minutesBefore: number,
    after: Date = new Date(Date.now() + minutesBefore * MINUTE_MS),
  ): Promise<Date | null> {
    if (!anchor.rrule) return new Date(anchor.start.getTime() - minutesBefore * MINUTE_MS);

    const next = await this.nextOccurrence(itemType, itemId, anchor, after);
    return next && new Date(next.start.getTime() - minutesBefore * MINUTE_MS);
  }

  /** The next occurrence of a recurring item, with per-occurrence edits applied. */
  async nextOccurrence(itemType: ItemType, itemId: string, anchor: ReminderAnchor, after: Date) {
    // Edited task occurrences are rows of their own and already excluded from the
    // parent; edited event occurrences live in event_exceptions.
    const exceptions =
      itemType === 'event'
        ? await db.query.eventExceptions.findMany({
            where: and(
              eq(eventExceptions.recurringEventId, itemId),
              isNull(eventExceptions.deletedAt),
            ),
          })
        : [];

    return recurrenceService.nextOccurrence(
      { ...anchor, rrule: anchor.rrule! },
      exceptions.map((e) => ({
        ...e,
        originalDate: e.originalDate.toISOString(),
        createdAt: e.createdAt.toISOString(),
        updatedAt: e.updatedAt.toISOString(),
      })),
      after,
    );
  }

  /**
   * Insert the reminder chosen while creating an event or task. Runs inside the
   * caller's transaction; call `scheduleReminder` with the result after commit.
   */
  async insertInlineReminder(
    tx: Executor,
    userId: string,
    itemType: ItemType,
    itemId: string,
    anchor: ReminderAnchor,
    reminder: { minutesBefore: number; method: string },
  ): Promise<ReminderRow> {
    const next = await this.nextTrigger(itemType, itemId, anchor, reminder.minutesBefore);
    const [created] = await tx
      .insert(reminders)
      .values({
        userId,
        itemType,
        itemId,
        ...reminder,
        triggerAt: next ?? new Date(anchor.start.getTime() - reminder.minutesBefore * MINUTE_MS),
        // A series that is already over has nothing left to remind about.
        sentAt: next ? null : new Date(),
      })
      .returning();
    return created as ReminderRow;
  }

  /** Queue a stored reminder, tolerating an unavailable queue. */
  async scheduleReminder(reminder: ReminderRow): Promise<void> {
    if (reminder.sentAt) return;
    try {
      await this.enqueueReminderJob(reminder);
    } catch (err) {
      logger.warn({ err, reminderId: reminder.id }, 'Failed to enqueue reminder job');
    }
  }

  /**
   * Give `toId` the same reminders as `fromId`, for a series being split or an
   * occurrence becoming its own task. Runs inside the caller's transaction; call
   * `resyncItemReminders` for the new item after commit to set and queue the times.
   */
  async copyReminders(
    tx: Executor,
    userId: string,
    itemType: ItemType,
    fromId: string,
    toId: string,
    start: Date,
  ): Promise<void> {
    const source = await tx
      .select({ minutesBefore: reminders.minutesBefore, method: reminders.method })
      .from(reminders)
      .where(
        and(
          eq(reminders.userId, userId),
          eq(reminders.itemType, itemType),
          eq(reminders.itemId, fromId),
        ),
      );
    if (source.length === 0) return;

    await tx.insert(reminders).values(
      source.map((r) => ({
        ...r,
        userId,
        itemType,
        itemId: toId,
        triggerAt: new Date(start.getTime() - r.minutesBefore * MINUTE_MS),
      })),
    );
  }

  /**
   * Create a reminder for an event or task.
   * Computes triggerAt, inserts the reminder record, and enqueues a BullMQ delayed job.
   */
  async createReminder(userId: string, data: CreateReminderInput): Promise<ReminderResponse> {
    // 1. Resolve what the reminder is relative to (also the ownership check)
    const anchor = await this.requireAnchor(userId, data.itemType, data.itemId);

    // 2. Cap how many reminders one item can carry
    const [{ value: existingCount }] = await db
      .select({ value: count() })
      .from(reminders)
      .where(
        and(
          eq(reminders.userId, userId),
          eq(reminders.itemType, data.itemType),
          eq(reminders.itemId, data.itemId),
        ),
      );

    if (existingCount >= MAX_REMINDERS_PER_ITEM) {
      throw new AppError(
        422,
        'VALIDATION_ERROR',
        `An item can have at most ${MAX_REMINDERS_PER_ITEM} reminders`,
      );
    }

    // 3. Compute triggerAt
    const triggerAt = await this.nextTrigger(
      data.itemType,
      data.itemId,
      anchor,
      data.minutesBefore,
    );
    if (!triggerAt) {
      throw new AppError(422, 'VALIDATION_ERROR', 'This series has no upcoming occurrences');
    }

    // 4. Insert reminder record
    const [reminder] = await db
      .insert(reminders)
      .values({
        userId,
        itemType: data.itemType,
        itemId: data.itemId,
        minutesBefore: data.minutesBefore,
        method: data.method,
        triggerAt,
      })
      .returning();

    // 5. Enqueue BullMQ delayed job. If the queue refuses it (Redis down, etc.)
    //    the row written in step 4 must not survive as an orphan: it would sit
    //    unsent until some future restart re-enqueued it, while the client —
    //    seeing the request fail — retries and creates a duplicate. Remove the
    //    row and surface the failure so one attempt maps to one reminder.
    try {
      await this.enqueueReminderJob(reminder as ReminderRow);
    } catch (err) {
      try {
        await db
          .delete(reminders)
          .where(and(eq(reminders.id, reminder.id), eq(reminders.userId, userId)));
      } catch (cleanupErr) {
        logger.error(
          { err: cleanupErr, reminderId: reminder.id },
          'Failed to remove reminder row after enqueue failure',
        );
      }
      throw err;
    }

    logger.info(
      { userId, reminderId: reminder.id, itemType: data.itemType, itemId: data.itemId, triggerAt },
      'Reminder created',
    );

    return toReminderResponse(reminder as ReminderRow);
  }

  /**
   * Delete a reminder by ID with ownership check.
   * Removes the BullMQ job as well.
   */
  async deleteReminder(userId: string, reminderId: string): Promise<void> {
    const reminder = await db.query.reminders.findFirst({
      where: and(eq(reminders.id, reminderId), eq(reminders.userId, userId)),
    });

    if (!reminder) {
      throw new AppError(404, 'NOT_FOUND', 'Reminder not found');
    }

    // Remove the BullMQ job (use reminder ID as job ID)
    await this.removeReminderJob(reminder as ReminderRow);

    // Delete the reminder record
    await db
      .delete(reminders)
      .where(and(eq(reminders.id, reminderId), eq(reminders.userId, userId)));

    logger.info({ userId, reminderId }, 'Reminder deleted');
  }

  /**
   * List reminders for a specific event or task.
   */
  async listReminders(userId: string, query: ListRemindersQuery): Promise<ReminderResponse[]> {
    // Verify the parent item exists and belongs to the user
    await this.requireAnchor(userId, query.itemType, query.itemId, false);

    const result = await db.query.reminders.findMany({
      where: and(
        eq(reminders.userId, userId),
        eq(reminders.itemType, query.itemType),
        eq(reminders.itemId, query.itemId),
      ),
      orderBy: (r, { asc }) => [asc(r.triggerAt)],
    });

    return result.map((r) => toReminderResponse(r as ReminderRow));
  }

  /**
   * Re-synchronise an item's reminders after anything that decides when it happens
   * changed: its time, its rule, or which of its occurrences exist.
   *
   * `triggerAt` is derived state (SPECS §6.7), so it is recomputed here from the
   * stored item. One-off items keep reminders that were already sent; a recurring
   * item's reminders are re-armed whenever it has another occurrence coming up. An
   * item that was deleted or lost its due date has its jobs cancelled and its
   * records left in place.
   *
   * The database write is the durable part and happens first; queue failures are
   * logged and swallowed, since `reEnqueueMissedReminders` re-arms from the
   * stored `triggerAt` on the next startup. This never throws: the edit it
   * follows has already been committed.
   */
  async resyncItemReminders(userId: string, itemType: ItemType, itemId: string): Promise<void> {
    try {
      const rows = (await db.query.reminders.findMany({
        where: and(
          eq(reminders.userId, userId),
          eq(reminders.itemType, itemType),
          eq(reminders.itemId, itemId),
        ),
      })) as ReminderRow[];
      if (rows.length === 0) return;

      const anchor = await this.findAnchor(userId, itemType, itemId);

      for (const reminder of rows) {
        if (reminder.sentAt && !anchor?.rrule) continue;

        const triggerAt = anchor
          ? await this.nextTrigger(itemType, itemId, anchor, reminder.minutesBefore)
          : null;
        if (!triggerAt) {
          await this.removeReminderJob(reminder);
          continue;
        }
        if (!reminder.sentAt && triggerAt.getTime() === reminder.triggerAt.getTime()) continue;

        await this.rearm(reminder, triggerAt);
      }
    } catch (err) {
      logger.error({ err, itemType, itemId }, 'Failed to resync reminders');
    }
  }

  /**
   * Advance a recurring item's reminder past the occurrence that started at
   * `occurredAt`. When the series has no more occurrences the row stays sent.
   */
  async rollReminder(reminder: ReminderRow, anchor: ReminderAnchor, occurredAt: Date) {
    const earliest = Date.now() + reminder.minutesBefore * MINUTE_MS;
    const next = await this.nextTrigger(
      reminder.itemType as ItemType,
      reminder.itemId,
      anchor,
      reminder.minutesBefore,
      new Date(Math.max(earliest, occurredAt.getTime())),
    );
    if (next) await this.rearm(reminder, next);
  }

  private async rearm(reminder: ReminderRow, triggerAt: Date): Promise<void> {
    await db
      .update(reminders)
      .set({ triggerAt, sentAt: null })
      .where(and(eq(reminders.id, reminder.id), eq(reminders.userId, reminder.userId)));
    // Best effort: a job left behind for the old time finds the reminder not yet
    // due and does nothing (see processReminderJob).
    await this.removeReminderJob(reminder);
    await this.scheduleReminder({ ...reminder, triggerAt, sentAt: null });
  }

  /**
   * Re-enqueue all unsent reminders on server startup.
   * Finds reminders where sentAt IS NULL and triggerAt >= (now - 5 minutes).
   * Reminders with triggerAt in the past (within the 5-min grace window) get
   * delay=0 so they process immediately.
   *
   * Reminders of recurring items that lapsed for longer than that are moved on to
   * their next occurrence instead of being lost.
   */
  async reEnqueueMissedReminders(): Promise<void> {
    const fiveMinutesAgo = new Date(Date.now() - 5 * 60 * 1000);

    let total = 0;
    let enqueued = 0;
    let cursor: { triggerAt: Date; id: string } | null = null;

    // Paged by (triggerAt, id) rather than fetched in one go: this runs on
    // every boot across every user's pending reminders, and an instance
    // restarting into a large backlog would otherwise materialise the whole
    // table before enqueuing anything.
    for (;;) {
      const page: ReminderRow[] = (await db.query.reminders.findMany({
        where: and(
          isNull(reminders.sentAt),
          gte(reminders.triggerAt, fiveMinutesAgo),
          ...(cursor
            ? [
                or(
                  gt(reminders.triggerAt, cursor.triggerAt),
                  and(eq(reminders.triggerAt, cursor.triggerAt), gt(reminders.id, cursor.id)),
                )!,
              ]
            : []),
        ),
        orderBy: (r, { asc }) => [asc(r.triggerAt), asc(r.id)],
        limit: REENQUEUE_PAGE_SIZE,
      })) as ReminderRow[];

      if (page.length === 0) break;

      for (const reminder of page) {
        total++;
        try {
          await this.enqueueReminderJob(reminder);
          enqueued++;
        } catch (err) {
          logger.error({ err, reminderId: reminder.id }, 'Failed to re-enqueue reminder');
        }
      }

      if (page.length < REENQUEUE_PAGE_SIZE) break;
      const last = page[page.length - 1];
      cursor = { triggerAt: last.triggerAt, id: last.id };
    }

    logger.info({ total, enqueued }, 'Re-enqueued pending reminders');

    await this.rearmLapsedRecurringReminders(fiveMinutesAgo);
  }

  /**
   * Re-arm reminders of recurring items whose trigger time is in the past: the
   * server was down when they were due, or they were sent before reminders
   * followed a series past its first occurrence.
   */
  private async rearmLapsedRecurringReminders(before: Date): Promise<void> {
    for (const [itemType, table] of [
      ['event', events],
      ['task', tasks],
    ] as const) {
      let cursor = '';
      for (;;) {
        const page = await db
          .selectDistinct({ userId: reminders.userId, itemId: reminders.itemId })
          .from(reminders)
          .innerJoin(table, eq(reminders.itemId, table.id))
          .where(
            and(
              eq(reminders.itemType, itemType),
              lt(reminders.triggerAt, before),
              isNotNull(table.rrule),
              isNull(table.deletedAt),
              gt(reminders.itemId, cursor),
            ),
          )
          .orderBy(reminders.itemId)
          .limit(REENQUEUE_PAGE_SIZE);

        for (const { userId, itemId } of page) {
          await this.resyncItemReminders(userId, itemType, itemId);
        }
        if (page.length < REENQUEUE_PAGE_SIZE) break;
        cursor = page[page.length - 1].itemId;
      }
    }
  }

  // ─── Private Helpers ────────────────────────────────────────────────

  /**
   * Load what an item's reminders are relative to. Null when the item is missing,
   * deleted, or a task without a due date.
   */
  private async findAnchor(
    userId: string,
    itemType: string,
    itemId: string,
  ): Promise<ReminderAnchor | null> {
    if (itemType === 'event') {
      const event = await db.query.events.findFirst({
        where: and(eq(events.id, itemId), eq(events.userId, userId), isNull(events.deletedAt)),
        columns: { startAt: true, rrule: true, timezone: true, exDates: true },
      });
      return event ? { ...event, start: event.startAt } : null;
    }

    const task = await db.query.tasks.findFirst({
      where: and(eq(tasks.id, itemId), eq(tasks.userId, userId), isNull(tasks.deletedAt)),
      columns: { dueAt: true, rrule: true, timezone: true, exDates: true },
    });
    return task?.dueAt ? { ...task, start: task.dueAt } : null;
  }

  /**
   * As `findAnchor`, but throws when the item does not exist for this user or (by
   * default) has no time to be reminded of. Doubles as the ownership check.
   */
  private async requireAnchor(
    userId: string,
    itemType: string,
    itemId: string,
    needsTime = true,
  ): Promise<ReminderAnchor> {
    const anchor = await this.findAnchor(userId, itemType, itemId);
    if (anchor) return anchor;

    if (itemType === 'event') throw new AppError(404, 'NOT_FOUND', 'Event not found');

    const task = await db.query.tasks.findFirst({
      where: and(eq(tasks.id, itemId), eq(tasks.userId, userId), isNull(tasks.deletedAt)),
      columns: { id: true },
    });
    if (!task) throw new AppError(404, 'NOT_FOUND', 'Task not found');
    if (needsTime) {
      throw new AppError(
        422,
        'VALIDATION_ERROR',
        'Cannot create reminder for a task without a due date',
      );
    }
    return { start: new Date(0), rrule: null, timezone: null, exDates: null };
  }

  /** The queue's id for one firing of a reminder. */
  private jobId(reminder: ReminderRow): string {
    // Includes the time because BullMQ ignores `add` for an id it already holds —
    // even a finished one — and a recurring reminder fires many times.
    return `${reminder.id}-${reminder.triggerAt.getTime()}`;
  }

  /** Remove a reminder's queued job. Failures are logged, not propagated. */
  private async removeReminderJob(reminder: ReminderRow): Promise<void> {
    try {
      const job = await withQueueTimeout(reminderQueue.getJob(this.jobId(reminder)));
      if (job) await withQueueTimeout(job.remove());
    } catch (err) {
      logger.warn({ err, reminderId: reminder.id }, 'Failed to remove BullMQ job for reminder');
    }
  }

  /** Enqueue a BullMQ delayed job for a reminder's next firing. */
  private async enqueueReminderJob(reminder: ReminderRow): Promise<void> {
    await withQueueTimeout(
      reminderQueue.add(
        'send-reminder',
        {
          reminderId: reminder.id,
          userId: reminder.userId,
          itemType: reminder.itemType,
          itemId: reminder.itemId,
          method: reminder.method,
        },
        {
          jobId: this.jobId(reminder),
          delay: Math.max(0, reminder.triggerAt.getTime() - Date.now()),
        },
      ),
    );
  }
}

export const reminderService = new ReminderService();
