import { and, eq, gt, gte, inArray, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';

import { db } from '../db';
import { calendarCategories, eventExceptions, events, users } from '../db/schema';
import { AppError } from '../lib/errors';
import { buildIcs } from '../lib/ics';
import { logger } from '../lib/logger';
import { occurrenceStart } from '../lib/recurrence-rule';
import { sanitizeHtml } from '../lib/sanitize';
import { addLocalDays, dayStart, fromWall, localDay, toWall } from '../lib/zoned-time';
import { recurrenceService } from './recurrence.service';
import { reminderService } from './reminder.service';
import { sseService } from './sse.service';

import type { IcsEvent } from '../lib/ics';
import type { ExpandedInstance, SeriesDefinition } from './recurrence.service';
import type { CreateEventInput, EditScope, UpdateEventInput } from '@calley/shared';

// ─── Types ──────────────────────────────────────────────────────────

interface EventRow {
  id: string;
  userId: string;
  categoryId: string;
  title: string;
  description: string | null;
  location: string | null;
  startAt: Date;
  endAt: Date;
  isAllDay: boolean;
  color: string | null;
  visibility: string;
  rrule: string | null;
  timezone: string | null;
  exDates: Date[] | null;
  recurringEventId: string | null;
  originalDate: Date | null;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
}

interface EventResponse {
  id: string;
  userId: string;
  categoryId: string;
  title: string;
  description: string | null;
  location: string | null;
  startAt: string;
  endAt: string;
  isAllDay: boolean;
  color: string | null;
  visibility: string;
  rrule: string | null;
  timezone: string | null;
  exDates: string[];
  recurringEventId: string | null;
  originalDate: string | null;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

interface EventExceptionRow {
  id: string;
  recurringEventId: string;
  userId: string;
  originalDate: Date;
  overrides: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
}

interface EventExceptionResponse {
  id: string;
  recurringEventId: string;
  userId: string;
  originalDate: string;
  overrides: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

// ─── Helpers ────────────────────────────────────────────────────────

function toEventResponse(row: EventRow): EventResponse {
  return {
    id: row.id,
    userId: row.userId,
    categoryId: row.categoryId,
    title: row.title,
    description: row.description,
    location: row.location,
    startAt: row.startAt.toISOString(),
    endAt: row.endAt.toISOString(),
    isAllDay: row.isAllDay,
    color: row.color,
    visibility: row.visibility,
    rrule: row.rrule,
    timezone: row.timezone ?? null,
    exDates: (row.exDates ?? []).map((d) => d.toISOString()),
    recurringEventId: row.recurringEventId,
    originalDate: row.originalDate ? row.originalDate.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    deletedAt: row.deletedAt ? row.deletedAt.toISOString() : null,
  };
}

function toExceptionResponse(row: EventExceptionRow): EventExceptionResponse {
  return {
    id: row.id,
    recurringEventId: row.recurringEventId,
    userId: row.userId,
    originalDate: row.originalDate.toISOString(),
    overrides: row.overrides,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** The parts of an event that decide when a series occurs. */
function seriesOf(event: EventRow): SeriesDefinition {
  return {
    rrule: event.rrule!,
    start: event.startAt,
    timezone: event.timezone,
    exDates: event.exDates,
  };
}

// ─── Constants ─────────────────────────────────────────────────────

/** Maximum number of exDates a recurring event can accumulate. */
const MAX_EX_DATES = 500;

/** Maximum number of individually edited occurrences of a recurring event. */
const MAX_EXCEPTIONS = 500;

// ─── Service ────────────────────────────────────────────────────────

export class EventService {
  /**
   * List events within a date range for a user.
   * Includes regular events in range and expands recurring event
   * parents into individual instances using the recurrence service.
   */
  async listEvents(
    userId: string,
    start: string,
    end: string,
    categoryIds?: string[],
  ): Promise<EventResponse[]> {
    const startDate = new Date(start);
    const endDate = new Date(end);

    const conditions = [
      eq(events.userId, userId),
      isNull(events.deletedAt),
      // Event overlaps the query range, on half-open boundaries
      // [start, end): event.startAt < rangeEnd AND event.endAt > rangeStart.
      // Half-open matches the recurrence expansion filter, so a window and the
      // adjacent window each return exactly one copy of a boundary event
      // instead of both returning it (inclusive) or neither (exclusive).
      lt(events.startAt, endDate),
      gt(events.endAt, startDate),
    ];

    if (categoryIds && categoryIds.length > 0) {
      conditions.push(inArray(events.categoryId, categoryIds));
    }

    // Also find recurring parent events whose series may extend into the range.
    // A recurring event's parent may have a startAt before the range but generates
    // instances within the range. Every occurrence is at or after the parent's
    // startAt (rrule expansion is anchored on it), so parents that start after the
    // range end can never contribute and are excluded here — without this bound,
    // every non-deleted recurring series the user owns was fetched and expanded
    // on every calendar query. Series that end before the range cannot be
    // filtered in SQL (their end lives inside the RRULE string), so they are
    // fetched but expand to nothing.
    const nonRecurringConditions = [...conditions, isNull(events.rrule)];
    const recurringConditions = [
      eq(events.userId, userId),
      isNull(events.deletedAt),
      isNotNull(events.rrule),
      isNull(events.recurringEventId), // Only parent events
      or(
        lt(events.startAt, endDate),
        // …unless an early occurrence was moved to before the series begins.
        // Plain identifiers: the query builder would re-alias column references.
        sql`EXISTS (
          SELECT 1 FROM event_exceptions ex
          WHERE ex.recurring_event_id = ${events.id}
            AND ex.deleted_at IS NULL
            AND (ex.overrides->>'startAt')::timestamptz < ${end}::timestamptz
        )`,
      )!,
    ];

    if (categoryIds && categoryIds.length > 0) {
      recurringConditions.push(inArray(events.categoryId, categoryIds));
    }

    const [regularEvents, recurringParents] = await Promise.all([
      // Regular (non-recurring) events in range
      db.query.events.findMany({
        where: and(...nonRecurringConditions, isNull(events.recurringEventId)),
      }),

      // Recurring parent events (fetched regardless of date range for expansion)
      db.query.events.findMany({
        where: and(...recurringConditions),
      }),
    ]);

    const allEvents = [...regularEvents, ...recurringParents];

    // Deduplicate by id (recurring parents may overlap with range-based queries)
    const seen = new Set<string>();
    const deduped = allEvents.filter((e) => {
      if (seen.has(e.id)) return false;
      seen.add(e.id);
      return true;
    });

    const serialized = deduped.map((e) => toEventResponse(e as EventRow));

    // Fetch exception overrides for recurring parents
    const recurringParentIds = recurringParents.map((e) => e.id);
    const exceptions = await this.getExceptionOverrides(userId, recurringParentIds);

    // Expand recurring events into instances within the date range
    const expanded = recurrenceService.expandRecurringEvents(serialized, start, end, exceptions);

    return expanded as EventResponse[];
  }

  /**
   * Get exception overrides for recurring events within the given parent IDs.
   * Used by the recurrence expansion logic to apply per-instance overrides.
   */
  async getExceptionOverrides(
    userId: string,
    recurringEventIds: string[],
  ): Promise<EventExceptionResponse[]> {
    if (recurringEventIds.length === 0) return [];

    const exceptions = await db.query.eventExceptions.findMany({
      where: and(
        eq(eventExceptions.userId, userId),
        inArray(eventExceptions.recurringEventId, recurringEventIds),
        isNull(eventExceptions.deletedAt),
      ),
    });

    return exceptions.map((e) => toExceptionResponse(e as EventExceptionRow));
  }

  /**
   * Get a single event by ID with ownership check. With `instanceDate`, returns
   * that occurrence of a recurring event as it appears on the calendar.
   */
  async getEvent(
    userId: string,
    eventId: string,
    instanceDate?: string,
  ): Promise<EventResponse | ExpandedInstance> {
    const event = await db.query.events.findFirst({
      where: and(eq(events.id, eventId), eq(events.userId, userId), isNull(events.deletedAt)),
    });

    if (!event) {
      throw new AppError(404, 'NOT_FOUND', 'Event not found');
    }

    if (instanceDate && event.rrule) {
      return this.requireInstance(userId, event as EventRow, instanceDate);
    }

    return toEventResponse(event as EventRow);
  }

  /**
   * Create a new event.
   * Sanitizes description HTML. Optionally creates a reminder.
   */
  async createEvent(userId: string, data: CreateEventInput): Promise<EventResponse> {
    // Validate category belongs to user
    await this.validateCategory(userId, data.categoryId);

    // Sanitize description HTML if present
    const description = data.description ? sanitizeHtml(data.description) : null;

    // A series repeats on its owner's calendar, not in UTC.
    const timezone = data.rrule ? await this.getUserTimezone(userId) : null;
    if (data.rrule) {
      recurrenceService.validateRrule(data.rrule, new Date(data.startAt), timezone);
    }

    const event = await db.transaction(async (tx) => {
      const [inserted] = await tx
        .insert(events)
        .values({
          userId,
          categoryId: data.categoryId,
          title: data.title,
          description,
          location: data.location ?? null,
          startAt: new Date(data.startAt),
          endAt: new Date(data.endAt),
          isAllDay: data.isAllDay,
          color: data.color ?? null,
          visibility: data.visibility ?? 'private',
          rrule: data.rrule ?? null,
          timezone,
        })
        .returning();

      const inlineReminder = data.reminder
        ? await reminderService.insertInlineReminder(
            tx,
            userId,
            'event',
            inserted.id,
            { ...inserted, start: inserted.startAt },
            data.reminder,
          )
        : null;

      return { inserted, inlineReminder };
    });

    // Outside the transaction: the job must not run before the row is visible.
    if (event.inlineReminder) await reminderService.scheduleReminder(event.inlineReminder);

    logger.info({ userId, eventId: event.inserted.id }, 'Event created');

    const response = toEventResponse(event.inserted as EventRow);

    sseService.emit(userId, 'event:created', {
      id: response.id,
      title: response.title,
      startAt: response.startAt,
      endAt: response.endAt,
      categoryId: response.categoryId,
    });

    return response;
  }

  /**
   * Update an event. For recurring events, the `scope` parameter determines
   * how the edit is applied:
   *
   * - No scope (or non-recurring): Direct update of the event.
   * - 'instance': Creates an exception record for the single instance.
   * - 'following': Splits the series — original ends before instanceDate,
   *   new series starts from instanceDate with updates applied.
   * - 'all': Updates the parent event (all instances affected).
   *
   * Whenever `instanceDate` is given, `startAt`/`endAt` are the new times of THAT
   * occurrence — which is what the user was looking at when they made the edit.
   * For 'all' the series is moved by the same amount; taking them as the new start
   * of the series would delete every occurrence before the one edited.
   */
  async updateEvent(
    userId: string,
    eventId: string,
    data: UpdateEventInput,
    scope?: EditScope,
    instanceDate?: string,
  ): Promise<EventResponse | EventExceptionResponse> {
    const event = await db.query.events.findFirst({
      where: and(eq(events.id, eventId), eq(events.userId, userId), isNull(events.deletedAt)),
    });

    if (!event) {
      throw new AppError(404, 'NOT_FOUND', 'Event not found');
    }

    // Validate category if being changed
    if (data.categoryId) {
      await this.validateCategory(userId, data.categoryId);
    }

    // Sanitize description if provided
    const sanitizedData = { ...data };
    if (sanitizedData.description !== undefined && sanitizedData.description !== null) {
      sanitizedData.description = sanitizeHtml(sanitizedData.description);
    }

    if (event.rrule !== null && scope === 'instance') {
      return this.updateInstance(userId, eventId, sanitizedData, instanceDate);
    }
    if (event.rrule !== null && scope === 'following') {
      return this.updateFollowing(userId, eventId, sanitizedData, instanceDate);
    }
    return this.updateWhole(userId, eventId, sanitizedData, instanceDate);
  }

  /**
   * Delete an event. For recurring events, the `scope` parameter determines
   * how the deletion is applied:
   *
   * - No scope (or non-recurring): Soft delete the event, series included.
   * - 'instance': Adds the instance date to exDates on the parent.
   * - 'following': Sets UNTIL on the parent's RRULE to end before instanceDate.
   * - 'all': Soft deletes the parent and all exceptions.
   */
  async deleteEvent(
    userId: string,
    eventId: string,
    scope?: EditScope,
    instanceDate?: string,
  ): Promise<void> {
    const event = await db.query.events.findFirst({
      where: and(eq(events.id, eventId), eq(events.userId, userId), isNull(events.deletedAt)),
    });

    if (!event) {
      throw new AppError(404, 'NOT_FOUND', 'Event not found');
    }

    if (event.rrule !== null && scope === 'instance') {
      await this.deleteInstance(userId, eventId, instanceDate);
    } else if (event.rrule !== null && scope === 'following') {
      await this.deleteFollowing(userId, eventId, instanceDate);
    } else {
      await this.deleteAll(userId, eventId);
    }
    await reminderService.resyncItemReminders(userId, 'event', eventId);

    logger.info({ userId, eventId, scope }, 'Event deleted');
    sseService.emit(userId, 'event:deleted', { id: eventId, scope });
  }

  /**
   * Duplicate an event as a new standalone event.
   * Creates a copy without recurrence settings or parent linkage. For a recurring
   * event pass `instanceDate` to copy that occurrence rather than the first one.
   */
  async duplicateEvent(
    userId: string,
    eventId: string,
    instanceDate?: string,
  ): Promise<EventResponse> {
    const stored = await db.query.events.findFirst({
      where: and(eq(events.id, eventId), eq(events.userId, userId), isNull(events.deletedAt)),
    });

    if (!stored) {
      throw new AppError(404, 'NOT_FOUND', 'Event not found');
    }

    const event =
      instanceDate && stored.rrule
        ? await this.requireInstance(userId, stored as EventRow, instanceDate)
        : toEventResponse(stored as EventRow);

    const [duplicate] = await db
      .insert(events)
      .values({
        userId,
        categoryId: event.categoryId,
        title: event.title,
        description: event.description,
        location: event.location,
        startAt: new Date(event.startAt),
        endAt: new Date(event.endAt),
        isAllDay: event.isAllDay,
        color: event.color,
        visibility: event.visibility,
        // Duplicate is standalone: no recurrence, no parent link
        rrule: null,
        recurringEventId: null,
        originalDate: null,
      })
      .returning();

    logger.info({ userId, eventId: duplicate.id, sourceEventId: eventId }, 'Event duplicated');

    const response = toEventResponse(duplicate as EventRow);

    sseService.emit(userId, 'event:created', {
      id: response.id,
      title: response.title,
      startAt: response.startAt,
      endAt: response.endAt,
      categoryId: response.categoryId,
    });

    return response;
  }

  /**
   * Export a single event as an ICS (iCalendar) file.
   * Returns the .ics file content as a string.
   */
  async exportIcs(userId: string, eventId: string): Promise<string> {
    const event = await db.query.events.findFirst({
      where: and(eq(events.id, eventId), eq(events.userId, userId), isNull(events.deletedAt)),
    });

    if (!event) {
      throw new AppError(404, 'NOT_FOUND', 'Event not found');
    }

    const row = event as EventRow;
    // Dates and local times only mean something in a timezone: the series' own, or
    // for one-off all-day events the user's.
    const timezone = row.timezone ?? (await this.getUserTimezone(userId));
    const response = toEventResponse(row);
    const exceptions = row.rrule ? await this.getExceptionOverrides(userId, [eventId]) : [];

    const toIcs = (e: EventResponse): IcsEvent => ({
      uid: `${row.id}@calley.app`,
      title: e.title,
      description: e.description,
      location: e.location,
      start: new Date(e.startAt),
      end: new Date(e.endAt),
      isAllDay: e.isAllDay,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    });

    const edited: IcsEvent[] = [];
    for (const exception of exceptions) {
      const instance = recurrenceService.getInstance(
        response,
        exceptions,
        new Date(exception.originalDate),
      );
      if (!instance) continue;
      edited.push({
        ...toIcs(instance as EventResponse),
        updatedAt: new Date(exception.updatedAt),
        recurrenceId: new Date(instance.instanceDate),
      });
    }

    // Importers match exclusions by exact start, and the series may have changed its
    // time of day since they were recorded.
    const exDates = (row.exDates ?? []).map(
      (d) => new Date(occurrenceStart(row.startAt, timezone, localDay(d.getTime(), timezone))),
    );

    return buildIcs([{ ...toIcs(response), rrule: row.rrule, exDates }, ...edited], timezone);
  }

  // ─── Private Helpers ────────────────────────────────────────────────

  /**
   * Validate that a category belongs to the user.
   */
  private async validateCategory(userId: string, categoryId: string): Promise<void> {
    const category = await db.query.calendarCategories.findFirst({
      where: and(eq(calendarCategories.id, categoryId), eq(calendarCategories.userId, userId)),
    });

    if (!category) {
      throw new AppError(404, 'NOT_FOUND', 'Category not found');
    }
  }

  /** The zone new series repeat in. */
  private async getUserTimezone(userId: string): Promise<string> {
    const user = await db.query.users.findFirst({
      where: eq(users.id, userId),
      columns: { timezone: true },
    });
    return user?.timezone || 'UTC';
  }

  /** One occurrence of a series as it appears on the calendar, or 404. */
  private async requireInstance(
    userId: string,
    event: EventRow,
    instanceDate: string,
  ): Promise<EventResponse & ExpandedInstance> {
    const instance = recurrenceService.getInstance(
      toEventResponse(event),
      await this.getExceptionOverrides(userId, [event.id]),
      new Date(instanceDate),
    );
    if (!instance) {
      throw new AppError(404, 'NOT_FOUND', 'This occurrence no longer exists');
    }
    return instance as EventResponse & ExpandedInstance;
  }

  /**
   * Read an event for modification, holding a row lock until the transaction ends.
   *
   * Series edits are read-modify-write on `exDates` and `rrule`; without the lock
   * two at once each start from the same value and the second erases the first.
   */
  private async lockEvent(tx: Transaction, userId: string, eventId: string): Promise<EventRow> {
    const [event] = await tx
      .select()
      .from(events)
      .where(and(eq(events.id, eventId), eq(events.userId, userId), isNull(events.deletedAt)))
      .for('update');

    if (!event) {
      throw new AppError(404, 'NOT_FOUND', 'Event not found');
    }
    return event as EventRow;
  }

  /** Validate the occurrence a scoped request refers to and return its date. */
  private requireOccurrence(event: EventRow, instanceDate: string | undefined): Date {
    if (!instanceDate) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'instanceDate is required to change part of a recurring event',
      );
    }
    const date = new Date(instanceDate);
    if (!event.rrule || !recurrenceService.hasOccurrenceOn(seriesOf(event), date)) {
      throw new AppError(
        422,
        'VALIDATION_ERROR',
        'instanceDate is not an occurrence of this event',
      );
    }
    return date;
  }

  /**
   * Condition matching the override recorded for the occurrence on the local day of
   * `date`. By day rather than timestamp: the series may have changed its time of
   * day since the override was stored.
   */
  private exceptionOn(event: EventRow, userId: string, date: Date) {
    const tz = event.timezone ?? 'UTC';
    const day = localDay(date.getTime(), tz);
    return and(
      eq(eventExceptions.recurringEventId, event.id),
      eq(eventExceptions.userId, userId),
      isNull(eventExceptions.deletedAt),
      gte(eventExceptions.originalDate, new Date(dayStart(day, tz))),
      lt(eventExceptions.originalDate, new Date(dayStart(day + 1, tz))),
    );
  }

  /**
   * End time for an event that starts at `newStart` and lasts as long as
   * `start`–`end`. All-day events last calendar days, which DST can make 23 or 25
   * hours long.
   */
  private endAfter(
    newStart: Date,
    start: Date,
    end: Date,
    isAllDay: boolean,
    timezone: string | null,
  ): Date {
    if (!isAllDay) return new Date(newStart.getTime() + end.getTime() - start.getTime());
    const tz = timezone ?? 'UTC';
    const length = toWall(end.getTime(), tz) - toWall(start.getTime(), tz);
    return new Date(fromWall(toWall(newStart.getTime(), tz) + length, tz));
  }

  /** All-day events may start and end at the same instant; others may not. */
  private assertValidTimeRange(start: Date, end: Date, isAllDay: boolean): void {
    if (isAllDay ? end >= start : end > start) return;
    throw new AppError(422, 'VALIDATION_ERROR', 'End time must be after start time');
  }

  /**
   * Keep exDates and overrides pointing at the same occurrences after a series
   * moved by whole days. Returns the shifted exDates.
   */
  private async shiftExceptions(
    tx: Transaction,
    userId: string,
    event: EventRow,
    dayDelta: number,
  ): Promise<Date[]> {
    const exDates = event.exDates ?? [];
    if (dayDelta === 0) return exDates;

    const tz = event.timezone ?? 'UTC';
    const shift = (date: Date) => new Date(addLocalDays(date.getTime(), dayDelta, tz));

    const rows = await tx.query.eventExceptions.findMany({
      where: and(
        eq(eventExceptions.recurringEventId, event.id),
        eq(eventExceptions.userId, userId),
        isNull(eventExceptions.deletedAt),
      ),
    });
    for (const row of rows) {
      await tx
        .update(eventExceptions)
        .set({ originalDate: shift(row.originalDate) })
        .where(and(eq(eventExceptions.id, row.id), eq(eventExceptions.userId, userId)));
    }
    return exDates.map(shift);
  }

  /**
   * Update an event as a whole: a one-off event, or every occurrence of a series.
   * See `updateEvent` for how `instanceDate` changes the meaning of the times.
   */
  private async updateWhole(
    userId: string,
    eventId: string,
    data: UpdateEventInput,
    instanceDate?: string,
  ): Promise<EventResponse> {
    const userTimezone = data.rrule ? await this.getUserTimezone(userId) : null;

    const updated = await db.transaction(async (tx) => {
      const event = await this.lockEvent(tx, userId, eventId);
      const isAllDay = data.isAllDay ?? event.isAllDay;

      let startAt = data.startAt ? new Date(data.startAt) : event.startAt;
      let endAt = data.endAt ? new Date(data.endAt) : event.endAt;
      let rrule = event.rrule;
      let exDates = event.exDates ?? [];

      if (event.rrule && instanceDate && (data.startAt || data.endAt)) {
        const from = this.requireOccurrence(event, instanceDate);
        const to = data.startAt ? new Date(data.startAt) : from;
        const moved = recurrenceService.moveSeries(seriesOf(event), from, to);

        startAt = moved.start;
        rrule = moved.rrule;
        exDates = await this.shiftExceptions(tx, userId, event, moved.dayDelta);
        endAt = data.endAt
          ? this.endAfter(startAt, to, new Date(data.endAt), isAllDay, event.timezone)
          : this.endAfter(startAt, event.startAt, event.endAt, isAllDay, event.timezone);
      }
      if (data.startAt || data.endAt || data.isAllDay !== undefined) {
        this.assertValidTimeRange(startAt, endAt, isAllDay);
      }

      if (data.rrule !== undefined) rrule = data.rrule;
      const timezone = rrule ? (event.timezone ?? userTimezone ?? 'UTC') : null;
      if (data.rrule) recurrenceService.validateRrule(data.rrule, startAt, timezone);

      if (event.rrule && !rrule) {
        // No longer a series: what was recorded about its occurrences goes too, or
        // it would come back if the event is made to repeat again.
        exDates = [];
        await tx
          .update(eventExceptions)
          .set({ deletedAt: new Date() })
          .where(
            and(
              eq(eventExceptions.recurringEventId, eventId),
              eq(eventExceptions.userId, userId),
              isNull(eventExceptions.deletedAt),
            ),
          );
      }

      const [row] = await tx
        .update(events)
        .set({
          ...(data.title !== undefined && { title: data.title }),
          ...(data.description !== undefined && { description: data.description }),
          ...(data.location !== undefined && { location: data.location }),
          ...(data.categoryId !== undefined && { categoryId: data.categoryId }),
          ...(data.color !== undefined && { color: data.color }),
          ...(data.visibility !== undefined && { visibility: data.visibility }),
          startAt,
          endAt,
          isAllDay,
          rrule,
          timezone,
          exDates,
          updatedAt: new Date(),
        })
        .where(and(eq(events.id, eventId), eq(events.userId, userId), isNull(events.deletedAt)))
        .returning();
      return row as EventRow;
    });

    // Reminders are anchored to when the event happens, so they move with it.
    if (data.startAt !== undefined || data.rrule !== undefined) {
      await reminderService.resyncItemReminders(userId, 'event', eventId);
    }

    logger.info({ userId, eventId }, 'Event updated');

    const response = toEventResponse(updated);
    sseService.emit(userId, 'event:updated', { id: response.id });
    return response;
  }

  /**
   * Edit a single instance of a recurring event.
   * Stores only the delta (changed fields) in the event_exceptions table
   * rather than materializing a full event row. The expansion logic applies
   * these overrides when generating instances for the UI.
   */
  private async updateInstance(
    userId: string,
    eventId: string,
    data: UpdateEventInput,
    instanceDate?: string,
  ): Promise<EventExceptionResponse> {
    // Only the fields that were changed. The rule belongs to the series.
    const { rrule: _rrule, ...fields } = data;
    const changes: Record<string, unknown> = Object.fromEntries(
      Object.entries(fields).filter(([, value]) => value !== undefined),
    );

    const result = await db.transaction(async (tx) => {
      const event = await this.lockEvent(tx, userId, eventId);
      const date = this.requireOccurrence(event, instanceDate);

      const existing = (await tx.query.eventExceptions.findFirst({
        where: this.exceptionOn(event, userId, date),
      })) as EventExceptionRow | undefined;

      const parent = toEventResponse(event);
      const current = recurrenceService.getInstance(
        parent,
        existing ? [toExceptionResponse(existing)] : [],
        date,
      );
      if (!current) {
        throw new AppError(404, 'NOT_FOUND', 'This occurrence no longer exists');
      }

      // Built on top of earlier edits to the same occurrence, which stay.
      const overrides = { ...existing?.overrides, ...changes };
      const isAllDay = data.isAllDay ?? current.isAllDay;
      if (data.startAt && !data.endAt) {
        overrides.endAt = this.endAfter(
          new Date(data.startAt),
          new Date(current.startAt),
          new Date(current.endAt),
          isAllDay,
          event.timezone,
        ).toISOString();
      }
      this.assertValidTimeRange(
        new Date((overrides.startAt as string | undefined) ?? current.startAt),
        new Date((overrides.endAt as string | undefined) ?? current.endAt),
        isAllDay,
      );

      if (existing) {
        const [row] = await tx
          .update(eventExceptions)
          .set({ overrides, updatedAt: new Date() })
          .where(and(eq(eventExceptions.id, existing.id), eq(eventExceptions.userId, userId)))
          .returning();
        return row;
      }

      const recorded = await tx.$count(
        eventExceptions,
        and(eq(eventExceptions.recurringEventId, eventId), isNull(eventExceptions.deletedAt)),
      );
      if (recorded >= MAX_EXCEPTIONS) {
        throw new AppError(
          422,
          'VALIDATION_ERROR',
          'Too many individually edited occurrences on this recurring event',
        );
      }

      const [row] = await tx
        .insert(eventExceptions)
        .values({
          recurringEventId: eventId,
          userId,
          originalDate: new Date(current.instanceDate),
          overrides,
        })
        .returning();
      return row;
    });

    if (data.startAt !== undefined) {
      await reminderService.resyncItemReminders(userId, 'event', eventId);
    }

    logger.info(
      { userId, parentEventId: eventId, exceptionId: result.id, instanceDate },
      'Recurring event instance updated (exception override)',
    );
    sseService.emit(userId, 'event:updated', { id: eventId, scope: 'instance' });

    return toExceptionResponse(result as EventExceptionRow);
  }

  /**
   * Edit this and all following instances of a recurring event.
   * Splits the series: original series ends before instanceDate,
   * new series starts from instanceDate with updates applied.
   */
  private async updateFollowing(
    userId: string,
    eventId: string,
    data: UpdateEventInput,
    instanceDate?: string,
  ): Promise<EventResponse> {
    const result = await db.transaction(async (tx) => {
      const event = await this.lockEvent(tx, userId, eventId);
      const splitDate = this.requireOccurrence(event, instanceDate);
      const series = seriesOf(event);
      const { timezone } = event;
      const tz = timezone ?? 'UTC';

      const before = recurrenceService.occurrencesBefore(series, splitDate);
      // "This and following" from the first occurrence is the whole series. Splitting
      // would leave behind an original with nothing in it.
      if (before === 'none') return null;

      const { head, tail } = recurrenceService.splitSeriesAt(
        event.rrule!,
        event.startAt,
        splitDate,
        timezone,
      );
      if (tail === null) {
        throw new AppError(
          422,
          'VALIDATION_ERROR',
          'This series has no occurrences on or after the selected date',
        );
      }

      // The new series starts at the split occurrence unless the edit moves it.
      const isAllDay = data.isAllDay ?? event.isAllDay;
      const startAt = data.startAt ? new Date(data.startAt) : splitDate;
      const endAt = data.endAt
        ? new Date(data.endAt)
        : this.endAfter(startAt, event.startAt, event.endAt, isAllDay, timezone);
      this.assertValidTimeRange(startAt, endAt, isAllDay);

      const moved = recurrenceService.moveSeries(
        { ...series, rrule: tail, start: splitDate },
        splitDate,
        startAt,
      );
      const rrule = data.rrule !== undefined ? data.rrule : moved.rrule;
      if (data.rrule) recurrenceService.validateRrule(data.rrule, startAt, timezone);

      // Everything the user already did to the tail of the series has to move
      // with it. The old parent stops generating occurrences at UNTIL, so an
      // exclusion or a per-instance override left behind on it is dead state:
      // a deleted occurrence would reappear under the new series, and an edited
      // one would silently revert to the series defaults.
      const splitDayStart = dayStart(localDay(splitDate.getTime(), tz), tz);
      const exDates = event.exDates ?? [];
      const retained = exDates.filter((d) => d.getTime() < splitDayStart);
      const migrated = exDates.filter((d) => d.getTime() >= splitDayStart);

      await tx
        .update(events)
        .set({
          rrule: head,
          exDates: retained,
          updatedAt: new Date(),
          // Every earlier occurrence had already been deleted.
          ...(before === 'excluded' && { deletedAt: new Date() }),
        })
        .where(and(eq(events.id, eventId), eq(events.userId, userId), isNull(events.deletedAt)));

      const [created] = await tx
        .insert(events)
        .values({
          userId,
          categoryId: data.categoryId ?? event.categoryId,
          title: data.title ?? event.title,
          description: data.description !== undefined ? data.description : event.description,
          location: data.location !== undefined ? data.location : event.location,
          startAt,
          endAt,
          isAllDay,
          color: data.color !== undefined ? data.color : event.color,
          visibility: data.visibility ?? event.visibility,
          rrule,
          timezone: rrule ? tz : null,
          exDates: rrule ? migrated : [],
        })
        .returning();
      let newSeries = created as EventRow;

      // Re-point per-instance overrides at or after the split onto the new
      // series so the edits they carry keep applying.
      await tx
        .update(eventExceptions)
        .set({ recurringEventId: newSeries.id, updatedAt: new Date() })
        .where(
          and(
            eq(eventExceptions.recurringEventId, eventId),
            eq(eventExceptions.userId, userId),
            isNull(eventExceptions.deletedAt),
            gte(eventExceptions.originalDate, new Date(splitDayStart)),
          ),
        );

      if (rrule && moved.dayDelta !== 0) {
        const shifted = await this.shiftExceptions(tx, userId, newSeries, moved.dayDelta);
        const [row] = await tx
          .update(events)
          .set({ exDates: shifted })
          .where(and(eq(events.id, newSeries.id), eq(events.userId, userId)))
          .returning();
        newSeries = row as EventRow;
      }

      await reminderService.copyReminders(tx, userId, 'event', eventId, newSeries.id, startAt);
      return newSeries;
    });

    if (!result) return this.updateWhole(userId, eventId, data, instanceDate);

    await reminderService.resyncItemReminders(userId, 'event', eventId);
    await reminderService.resyncItemReminders(userId, 'event', result.id);

    logger.info(
      { userId, parentEventId: eventId, newSeriesId: result.id, instanceDate },
      'Recurring event series split',
    );
    sseService.emit(userId, 'event:updated', { id: eventId, scope: 'following' });

    return toEventResponse(result);
  }

  /**
   * Delete a single instance of a recurring event.
   * Adds the instance date to the parent's exDates and soft-deletes
   * any exception override for that instance from event_exceptions.
   */
  private async deleteInstance(
    userId: string,
    eventId: string,
    instanceDate?: string,
  ): Promise<void> {
    await db.transaction(async (tx) => {
      const event = await this.lockEvent(tx, userId, eventId);
      const date = this.requireOccurrence(event, instanceDate);
      date.setMilliseconds(0);

      await tx
        .update(eventExceptions)
        .set({ deletedAt: new Date() })
        .where(this.exceptionOn(event, userId, date));

      const tz = event.timezone ?? 'UTC';
      const exDates = event.exDates ?? [];
      const day = localDay(date.getTime(), tz);
      if (exDates.some((d) => localDay(d.getTime(), tz) === day)) return;

      if (exDates.length >= MAX_EX_DATES) {
        throw new AppError(
          422,
          'VALIDATION_ERROR',
          'Too many excluded dates on this recurring event. Consider deleting the series and creating a new one.',
        );
      }

      await tx
        .update(events)
        .set({ exDates: [...exDates, date], updatedAt: new Date() })
        .where(and(eq(events.id, eventId), eq(events.userId, userId), isNull(events.deletedAt)));
    });
  }

  /**
   * Delete this and all following instances of a recurring event.
   * Ends the parent's RRULE before instanceDate and soft deletes the overrides
   * from there on. If nothing is left before it, the series itself is deleted.
   */
  private async deleteFollowing(
    userId: string,
    eventId: string,
    instanceDate?: string,
  ): Promise<void> {
    const isWholeSeries = await db.transaction(async (tx) => {
      const event = await this.lockEvent(tx, userId, eventId);
      const splitDate = this.requireOccurrence(event, instanceDate);
      if (recurrenceService.occurrencesBefore(seriesOf(event), splitDate) !== 'some') return true;

      const tz = event.timezone ?? 'UTC';
      await tx
        .update(events)
        .set({
          rrule: recurrenceService.terminateSeriesAt(event.rrule!, splitDate, tz),
          updatedAt: new Date(),
        })
        .where(and(eq(events.id, eventId), eq(events.userId, userId), isNull(events.deletedAt)));

      const splitDayStart = dayStart(localDay(splitDate.getTime(), tz), tz);
      await tx
        .update(eventExceptions)
        .set({ deletedAt: new Date() })
        .where(
          and(
            eq(eventExceptions.recurringEventId, eventId),
            eq(eventExceptions.userId, userId),
            isNull(eventExceptions.deletedAt),
            gte(eventExceptions.originalDate, new Date(splitDayStart)),
          ),
        );
      return false;
    });

    if (isWholeSeries) await this.deleteAll(userId, eventId);
  }

  /**
   * Soft delete an event, along with all per-occurrence overrides if it recurs.
   */
  private async deleteAll(userId: string, eventId: string): Promise<void> {
    const now = new Date();

    await db.transaction(async (tx) => {
      await tx
        .update(eventExceptions)
        .set({ deletedAt: now })
        .where(
          and(
            eq(eventExceptions.recurringEventId, eventId),
            eq(eventExceptions.userId, userId),
            isNull(eventExceptions.deletedAt),
          ),
        );

      await tx
        .update(events)
        .set({ deletedAt: now })
        .where(and(eq(events.id, eventId), eq(events.userId, userId), isNull(events.deletedAt)));
    });
  }
}

export const eventService = new EventService();
