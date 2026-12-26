import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lt, sql } from 'drizzle-orm';

import { db } from '../db';
import { calendarCategories, tasks, users } from '../db/schema';
import { AppError } from '../lib/errors';
import { logger } from '../lib/logger';
import { sanitizeHtml } from '../lib/sanitize';
import { addLocalDays, dayStart, localDay } from '../lib/zoned-time';
import { recurrenceService } from './recurrence.service';
import { reminderService } from './reminder.service';
import { sseService } from './sse.service';

import type { SeriesDefinition } from './recurrence.service';
import type { CreateTaskInput, EditScope, ListTasksQuery, UpdateTaskInput } from '@calley/shared';

// ─── Types ──────────────────────────────────────────────────────────

interface TaskRow {
  id: string;
  userId: string;
  categoryId: string;
  title: string;
  description: string | null;
  dueAt: Date | null;
  priority: string;
  status: string;
  completedAt: Date | null;
  rrule: string | null;
  timezone: string | null;
  exDates: Date[] | null;
  recurringTaskId: string | null;
  originalDate: Date | null;
  sortOrder: number;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
}

interface TaskResponse {
  id: string;
  userId: string;
  categoryId: string;
  title: string;
  description: string | null;
  dueAt: string | null;
  priority: string;
  status: string;
  completedAt: string | null;
  rrule: string | null;
  timezone: string | null;
  exDates: string[];
  recurringTaskId: string | null;
  originalDate: string | null;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

// ─── Helpers ────────────────────────────────────────────────────────

/** The parts of a task that decide when a series occurs. Needs a due date. */
function seriesOf(task: TaskRow): SeriesDefinition {
  return {
    rrule: task.rrule!,
    start: task.dueAt!,
    timezone: task.timezone,
    exDates: task.exDates,
  };
}

/** Columns that follow from a status change. */
function statusColumns(status: string) {
  return { status, completedAt: status === 'done' ? new Date() : null };
}

function toTaskResponse(row: TaskRow): TaskResponse {
  return {
    id: row.id,
    userId: row.userId,
    categoryId: row.categoryId,
    title: row.title,
    description: row.description,
    dueAt: row.dueAt ? row.dueAt.toISOString() : null,
    priority: row.priority,
    status: row.status,
    completedAt: row.completedAt ? row.completedAt.toISOString() : null,
    rrule: row.rrule,
    timezone: row.timezone ?? null,
    exDates: (row.exDates ?? []).map((d) => d.toISOString()),
    recurringTaskId: row.recurringTaskId,
    originalDate: row.originalDate ? row.originalDate.toISOString() : null,
    sortOrder: row.sortOrder,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    deletedAt: row.deletedAt ? row.deletedAt.toISOString() : null,
  };
}

// ─── Constants ─────────────────────────────────────────────────────

/** Maximum number of exDates a recurring task can accumulate. */
const MAX_EX_DATES = 500;

/**
 * Hard ceiling on a single task listing.
 *
 * The endpoint has no pagination, so without a limit one account with a large
 * backlog serialises its entire task table into a single response on every
 * poll. The panel virtualises well below this.
 */
const MAX_TASKS_PER_LIST = 1000;

/** SQL counterpart of `sortTaskResponses`, so the row limit keeps the right rows. */
const SQL_ORDER = {
  due_at: [asc(tasks.dueAt), asc(tasks.sortOrder), asc(tasks.id)],
  priority: [
    sql`array_position(ARRAY['high', 'medium', 'low']::text[], ${tasks.priority}::text)`,
    asc(tasks.sortOrder),
    asc(tasks.id),
  ],
  created_at: [desc(tasks.createdAt), desc(tasks.id)],
  sort_order: [asc(tasks.sortOrder), asc(tasks.createdAt), asc(tasks.id)],
};

// ─── Sorting ────────────────────────────────────────────────────────

const PRIORITY_RANK: Record<string, number> = { high: 0, medium: 1, low: 2 };

/**
 * Sort merged task rows in JS, mirroring the SQL orderings the endpoint used
 * to get from a single query.
 *
 * listTasks now runs two queries — point rows (one-offs and per-instance
 * exceptions, which take due-date filters directly) and recurring parents
 * (which must not, since their anchor date says nothing about which occurrences
 * land in the window) — so the database can no longer order the combined
 * result. Null due dates sort last under 'due_at', matching Postgres ASC.
 */
function sortTaskResponses(rows: TaskResponse[], sort: ListTasksQuery['sort']): TaskResponse[] {
  const byId = (a: TaskResponse, b: TaskResponse) => a.id.localeCompare(b.id);
  const bySortOrder = (a: TaskResponse, b: TaskResponse) => a.sortOrder - b.sortOrder;
  const byCreatedAtAsc = (a: TaskResponse, b: TaskResponse) =>
    a.createdAt === b.createdAt ? 0 : a.createdAt < b.createdAt ? -1 : 1;
  const byCreatedAtDesc = (a: TaskResponse, b: TaskResponse) =>
    a.createdAt === b.createdAt ? 0 : a.createdAt > b.createdAt ? -1 : 1;
  const byDueAt = (a: TaskResponse, b: TaskResponse) => {
    if (a.dueAt === b.dueAt) return 0;
    if (a.dueAt === null) return 1;
    if (b.dueAt === null) return -1;
    return a.dueAt < b.dueAt ? -1 : 1;
  };

  switch (sort) {
    case 'due_at':
      return rows.sort((a, b) => byDueAt(a, b) || bySortOrder(a, b) || byId(a, b));
    case 'priority':
      return rows.sort(
        (a, b) =>
          (PRIORITY_RANK[a.priority] ?? 3) - (PRIORITY_RANK[b.priority] ?? 3) ||
          bySortOrder(a, b) ||
          byId(a, b),
      );
    case 'created_at':
      return rows.sort((a, b) => byCreatedAtDesc(a, b) || byId(a, b) * -1);
    case 'sort_order':
    default:
      return rows.sort((a, b) => bySortOrder(a, b) || byCreatedAtAsc(a, b) || byId(a, b));
  }
}

// ─── Service ────────────────────────────────────────────────────────

export class TaskService {
  /**
   * List tasks for a user with optional filters.
   * Supports filtering by status, priority, due date range, and sorting.
   *
   * Two row kinds behave differently under a due-date filter and cannot share
   * one query:
   *
   * - Point rows — one-off tasks and per-instance exception rows (the rows
   *   `updateTask` with scope 'instance' creates). Their own dueAt is the
   *   whole story, so the filter applies directly. Exceptions are listed as
   *   standalone tasks: without them every single-instance edit vanished from
   *   every listing, which is how "edit this occurrence" used to make the
   *   task disappear.
   *
   * - Recurring parents. A parent whose anchor date is outside the window can
   *   still generate occurrences inside it (and vice versa), so parents are
   *   fetched without a due filter and, when a window was requested, expanded
   *   into instances within it. Without a window — the to-do list — a series
   *   appears once, as its current occurrence (see `currentOccurrence`).
   */
  async listTasks(userId: string, filters: ListTasksQuery): Promise<TaskResponse[]> {
    const commonConditions = [eq(tasks.userId, userId), isNull(tasks.deletedAt)];

    if (filters.status && filters.status.length > 0) {
      commonConditions.push(inArray(tasks.status, filters.status));
    }

    if (filters.priority && filters.priority.length > 0) {
      commonConditions.push(inArray(tasks.priority, filters.priority));
    }

    // Point rows: one-offs and exceptions — rrule is null on both.
    const pointConditions = [...commonConditions, isNull(tasks.rrule)];
    if (filters.dueStart) {
      pointConditions.push(gte(tasks.dueAt, new Date(filters.dueStart)));
    }
    if (filters.dueEnd) {
      // Half-open [dueStart, dueEnd), matching the event listing boundaries so
      // adjacent calendar windows neither double-report nor drop a task due
      // exactly on the seam.
      pointConditions.push(lt(tasks.dueAt, new Date(filters.dueEnd)));
    }

    // Recurring parents only — exceptions are fetched as point rows.
    const parentConditions = [
      ...commonConditions,
      isNotNull(tasks.rrule),
      isNull(tasks.recurringTaskId),
    ];

    const [pointRows, parentRows] = await Promise.all([
      db.query.tasks.findMany({
        where: and(...pointConditions),
        orderBy: SQL_ORDER[filters.sort] ?? SQL_ORDER.sort_order,
        limit: MAX_TASKS_PER_LIST,
      }),
      db.query.tasks.findMany({
        where: and(...parentConditions),
        orderBy: SQL_ORDER[filters.sort] ?? SQL_ORDER.sort_order,
        limit: MAX_TASKS_PER_LIST,
      }),
    ]);

    const hasDueRange = !!filters.dueStart || !!filters.dueEnd;

    let parentResults: TaskResponse[];
    if (hasDueRange) {
      // A missing bound is open-ended; the per-response expansion budget caps
      // the work an open window can cause.
      const start = filters.dueStart ?? new Date(0).toISOString();
      const end = filters.dueEnd ?? '9999-01-01T00:00:00.000Z';

      const expanded = recurrenceService.expandRecurringTasks(
        parentRows.map((t) => toTaskResponse(t as TaskRow)),
        start,
        end,
      );

      // Recast: expanded instances carry isRecurringInstance/instanceDate at
      // runtime, exactly like recurring event instances do.
      parentResults = expanded as TaskResponse[];
    } else {
      parentResults = parentRows.flatMap((t) => this.asCurrentOccurrence(t as TaskRow));
    }

    const merged = [...pointRows.map((t) => toTaskResponse(t as TaskRow)), ...parentResults];

    return sortTaskResponses(merged, filters.sort).slice(0, MAX_TASKS_PER_LIST);
  }

  /**
   * Get a single task by ID with ownership check.
   */
  async getTask(userId: string, taskId: string): Promise<TaskResponse> {
    const task = await db.query.tasks.findFirst({
      where: and(eq(tasks.id, taskId), eq(tasks.userId, userId), isNull(tasks.deletedAt)),
    });

    if (!task) {
      throw new AppError(404, 'NOT_FOUND', 'Task not found');
    }

    return toTaskResponse(task as TaskRow);
  }

  /**
   * Create a new task.
   * Optionally creates a reminder if specified.
   */
  async createTask(userId: string, data: CreateTaskInput): Promise<TaskResponse> {
    // Validate category belongs to user
    await this.validateCategory(userId, data.categoryId);

    // Sanitize description HTML if present
    const description = data.description ? sanitizeHtml(data.description) : null;

    // A series repeats on its owner's calendar, not in UTC.
    const timezone = data.rrule ? await this.getUserTimezone(userId) : null;
    if (data.rrule) {
      const start = data.dueAt ? new Date(data.dueAt) : undefined;
      recurrenceService.validateRrule(data.rrule, start, timezone);
    }

    const task = await db.transaction(async (tx) => {
      // Get the max sortOrder for this user's tasks
      const maxSortResult = await tx
        .select({ maxSort: sql<number>`COALESCE(MAX(${tasks.sortOrder}), -1)` })
        .from(tasks)
        .where(and(eq(tasks.userId, userId), isNull(tasks.deletedAt)));

      const nextSortOrder = (maxSortResult[0]?.maxSort ?? -1) + 1;

      const [inserted] = await tx
        .insert(tasks)
        .values({
          userId,
          categoryId: data.categoryId,
          title: data.title,
          description,
          dueAt: data.dueAt ? new Date(data.dueAt) : null,
          priority: data.priority ?? 'none',
          rrule: data.rrule ?? null,
          timezone,
          sortOrder: nextSortOrder,
        })
        .returning();

      const inlineReminder =
        data.reminder && inserted.dueAt
          ? await reminderService.insertInlineReminder(
              tx,
              userId,
              'task',
              inserted.id,
              { ...inserted, start: inserted.dueAt },
              data.reminder,
            )
          : null;

      return { inserted, inlineReminder };
    });

    // Outside the transaction: the job must not run before the row is visible.
    if (task.inlineReminder) await reminderService.scheduleReminder(task.inlineReminder);

    logger.info({ userId, taskId: task.inserted.id }, 'Task created');

    const response = toTaskResponse(task.inserted as TaskRow);

    sseService.emit(userId, 'task:created', {
      id: response.id,
      title: response.title,
      dueAt: response.dueAt,
      status: response.status,
    });

    return response;
  }

  /**
   * Update a task. For recurring tasks, the `scope` parameter determines
   * how the edit is applied (same pattern as events). When `instanceDate` is given,
   * `dueAt` is the new due time of that occurrence, whatever the scope.
   */
  async updateTask(
    userId: string,
    taskId: string,
    data: UpdateTaskInput,
    scope?: EditScope,
    instanceDate?: string,
  ): Promise<TaskResponse> {
    const task = await db.query.tasks.findFirst({
      where: and(eq(tasks.id, taskId), eq(tasks.userId, userId), isNull(tasks.deletedAt)),
    });

    if (!task) {
      throw new AppError(404, 'NOT_FOUND', 'Task not found');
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

    if (task.rrule !== null && scope === 'instance') {
      return this.updateInstance(userId, taskId, sanitizedData, instanceDate);
    }
    if (task.rrule !== null && scope === 'following') {
      return this.updateFollowing(userId, taskId, sanitizedData, instanceDate);
    }
    return this.updateWhole(userId, taskId, sanitizedData, instanceDate);
  }

  /**
   * Delete a task. For recurring tasks, the `scope` parameter determines
   * how the deletion is applied.
   */
  async deleteTask(
    userId: string,
    taskId: string,
    scope?: EditScope,
    instanceDate?: string,
  ): Promise<void> {
    const task = await db.query.tasks.findFirst({
      where: and(eq(tasks.id, taskId), eq(tasks.userId, userId), isNull(tasks.deletedAt)),
    });

    if (!task) {
      throw new AppError(404, 'NOT_FOUND', 'Task not found');
    }

    if (task.rrule !== null && scope === 'instance') {
      await this.deleteInstance(userId, taskId, instanceDate);
    } else if (task.rrule !== null && scope === 'following') {
      await this.deleteFollowing(userId, taskId, instanceDate);
    } else {
      await this.deleteAll(userId, [taskId]);
    }
    await reminderService.resyncItemReminders(userId, 'task', taskId);

    logger.info({ userId, taskId, scope }, 'Task deleted');
    sseService.emit(userId, 'task:deleted', { id: taskId, scope });
  }

  /**
   * Toggle task completion status (todo ↔ done).
   * Sets or clears completedAt accordingly.
   *
   * For a recurring task this completes one occurrence — `instanceDate`, or the
   * current one — and the series carries on.
   */
  async toggleTask(userId: string, taskId: string, instanceDate?: string): Promise<TaskResponse> {
    const task = await db.query.tasks.findFirst({
      where: and(eq(tasks.id, taskId), eq(tasks.userId, userId), isNull(tasks.deletedAt)),
    });

    if (!task) {
      throw new AppError(404, 'NOT_FOUND', 'Task not found');
    }

    const isDone = task.status === 'done';
    const newStatus = isDone ? 'todo' : 'done';

    if (task.rrule && task.dueAt && !isDone) {
      const occurrence = instanceDate ?? this.currentInstanceDate(task as TaskRow);
      if (occurrence) {
        return this.updateInstance(userId, taskId, { status: 'done' }, occurrence);
      }
    }

    const [updated] = await db
      .update(tasks)
      .set({
        ...statusColumns(newStatus),
        updatedAt: new Date(),
      })
      .where(and(eq(tasks.id, taskId), eq(tasks.userId, userId), isNull(tasks.deletedAt)))
      .returning();

    if (!updated) {
      throw new AppError(404, 'NOT_FOUND', 'Task not found');
    }

    logger.info({ userId, taskId, newStatus }, 'Task toggled');

    const response = toTaskResponse(updated as TaskRow);

    sseService.emit(userId, 'task:updated', {
      id: response.id,
      status: response.status,
      completedAt: response.completedAt,
    });

    return response;
  }

  /**
   * Reorder tasks by updating sortOrder for each task ID in order.
   */
  async reorderTasks(userId: string, ids: string[]): Promise<void> {
    await db.transaction(async (tx) => {
      for (let i = 0; i < ids.length; i++) {
        await tx
          .update(tasks)
          .set({ sortOrder: i, updatedAt: new Date() })
          .where(and(eq(tasks.id, ids[i]), eq(tasks.userId, userId), isNull(tasks.deletedAt)));
      }
    });

    logger.info({ userId, count: ids.length }, 'Tasks reordered');
    sseService.emit(userId, 'task:updated', { ids });
  }

  /**
   * Bulk complete tasks — marks all specified tasks as done. For recurring tasks
   * that is their current occurrence, as in `toggleTask`.
   */
  async bulkComplete(userId: string, ids: string[]): Promise<number> {
    const recurring = (await db.query.tasks.findMany({
      where: and(
        inArray(tasks.id, ids),
        eq(tasks.userId, userId),
        isNull(tasks.deletedAt),
        isNotNull(tasks.rrule),
        isNotNull(tasks.dueAt),
      ),
    })) as TaskRow[];
    const occurrences = recurring.flatMap((task) => {
      const instanceDate = this.currentInstanceDate(task);
      return instanceDate ? [{ id: task.id, instanceDate }] : [];
    });

    const skip = new Set(occurrences.map((o) => o.id));
    const plainIds = ids.filter((id) => !skip.has(id));
    const result =
      plainIds.length === 0
        ? []
        : await db
            .update(tasks)
            .set({ ...statusColumns('done'), updatedAt: new Date() })
            .where(
              and(inArray(tasks.id, plainIds), eq(tasks.userId, userId), isNull(tasks.deletedAt)),
            )
            .returning({ id: tasks.id });

    for (const { id, instanceDate } of occurrences) {
      await this.updateInstance(userId, id, { status: 'done' }, instanceDate);
    }

    const completed = result.length + occurrences.length;
    logger.info({ userId, count: completed }, 'Tasks bulk completed');
    if (result.length > 0) {
      sseService.emit(userId, 'task:updated', { ids: result.map((r) => r.id) });
    }
    return completed;
  }

  /**
   * Bulk delete tasks — soft deletes all specified tasks.
   */
  async bulkDelete(userId: string, ids: string[]): Promise<number> {
    const deleted = await this.deleteAll(userId, ids);
    logger.info({ userId, count: deleted.length }, 'Tasks bulk deleted');
    if (deleted.length > 0) sseService.emit(userId, 'task:deleted', { ids: deleted });
    return deleted.length;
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

  /** `instanceDate` of a recurring task's current occurrence, if it has one left. */
  private currentInstanceDate(task: TaskRow): string | null {
    return recurrenceService.currentOccurrence(seriesOf(task), new Date())?.toISOString() ?? null;
  }

  /**
   * A recurring parent as one entry of a to-do list: its current occurrence, or
   * nothing once every occurrence is done.
   */
  private asCurrentOccurrence(task: TaskRow): TaskResponse[] {
    const response = toTaskResponse(task);
    if (!task.dueAt) return [response];

    let instanceDate: string | null;
    try {
      instanceDate = this.currentInstanceDate(task);
    } catch (err) {
      // An unsupported rule from before validation: still show the task.
      logger.warn({ err, taskId: task.id }, 'Could not resolve the current occurrence of a task');
      return [response];
    }
    if (!instanceDate) return [];
    const instance = { ...response, dueAt: instanceDate, isRecurringInstance: true, instanceDate };
    return [instance];
  }

  /**
   * Read a task for modification, holding a row lock until the transaction ends.
   *
   * Series edits are read-modify-write on `exDates` and `rrule`; without the lock
   * two at once each start from the same value and the second erases the first.
   */
  private async lockTask(tx: Transaction, userId: string, taskId: string): Promise<TaskRow> {
    const [task] = await tx
      .select()
      .from(tasks)
      .where(and(eq(tasks.id, taskId), eq(tasks.userId, userId), isNull(tasks.deletedAt)))
      .for('update');

    if (!task) {
      throw new AppError(404, 'NOT_FOUND', 'Task not found');
    }
    return task as TaskRow;
  }

  /** Validate the occurrence a scoped request refers to and return its date. */
  private requireOccurrence(task: TaskRow, instanceDate: string | undefined): Date {
    if (!instanceDate) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'instanceDate is required to change part of a recurring task',
      );
    }
    const date = new Date(instanceDate);
    if (!task.rrule || !task.dueAt || !recurrenceService.hasOccurrenceOn(seriesOf(task), date)) {
      throw new AppError(422, 'VALIDATION_ERROR', 'instanceDate is not an occurrence of this task');
    }
    date.setMilliseconds(0);
    return date;
  }

  /**
   * Condition matching the exception row for the occurrence on the local day of
   * `date`. By day rather than timestamp: the series may have changed its time of
   * day since the exception was made.
   */
  private exceptionOn(task: TaskRow, userId: string, date: Date) {
    const tz = task.timezone ?? 'UTC';
    const day = localDay(date.getTime(), tz);
    return and(
      eq(tasks.recurringTaskId, task.id),
      eq(tasks.userId, userId),
      isNull(tasks.deletedAt),
      gte(tasks.originalDate, new Date(dayStart(day, tz))),
      lt(tasks.originalDate, new Date(dayStart(day + 1, tz))),
    );
  }

  /** The parent's exDates with `date` added, or null if it is already excluded. */
  private excludeDate(task: TaskRow, date: Date): Date[] | null {
    const tz = task.timezone ?? 'UTC';
    const exDates = task.exDates ?? [];
    const day = localDay(date.getTime(), tz);
    if (exDates.some((d) => localDay(d.getTime(), tz) === day)) return null;
    if (exDates.length >= MAX_EX_DATES) {
      throw new AppError(
        422,
        'VALIDATION_ERROR',
        'Too many excluded dates on this recurring task. Consider deleting the series and creating a new one.',
      );
    }
    return [...exDates, date];
  }

  /**
   * Keep exDates and exception rows pointing at the same occurrences after a series
   * moved by whole days. Returns the shifted exDates.
   */
  private async shiftExceptions(
    tx: Transaction,
    userId: string,
    task: TaskRow,
    dayDelta: number,
  ): Promise<Date[]> {
    const exDates = task.exDates ?? [];
    if (dayDelta === 0) return exDates;

    const tz = task.timezone ?? 'UTC';
    const shift = (date: Date) => new Date(addLocalDays(date.getTime(), dayDelta, tz));

    const rows = await tx.query.tasks.findMany({
      where: and(
        eq(tasks.recurringTaskId, task.id),
        eq(tasks.userId, userId),
        isNull(tasks.deletedAt),
        isNotNull(tasks.originalDate),
      ),
      columns: { id: true, originalDate: true },
    });
    for (const row of rows) {
      await tx
        .update(tasks)
        .set({ originalDate: shift(row.originalDate!) })
        .where(and(eq(tasks.id, row.id), eq(tasks.userId, userId)));
    }
    return exDates.map(shift);
  }

  /**
   * Update a task as a whole: a one-off task, or every occurrence of a series.
   * See `updateTask` for how `instanceDate` changes the meaning of `dueAt`.
   */
  private async updateWhole(
    userId: string,
    taskId: string,
    data: UpdateTaskInput,
    instanceDate?: string,
  ): Promise<TaskResponse> {
    const userTimezone = data.rrule ? await this.getUserTimezone(userId) : null;

    const updated = await db.transaction(async (tx) => {
      const task = await this.lockTask(tx, userId, taskId);

      let dueAt = task.dueAt;
      let rrule = task.rrule;
      let exDates = task.exDates ?? [];

      if (data.dueAt !== undefined) dueAt = data.dueAt ? new Date(data.dueAt) : null;
      if (task.rrule && task.dueAt && instanceDate && dueAt && data.dueAt) {
        const from = this.requireOccurrence(task, instanceDate);
        const moved = recurrenceService.moveSeries(seriesOf(task), from, dueAt);
        dueAt = moved.start;
        rrule = moved.rrule;
        exDates = await this.shiftExceptions(tx, userId, task, moved.dayDelta);
      }

      if (data.rrule !== undefined) rrule = data.rrule;
      const timezone = rrule ? (task.timezone ?? userTimezone ?? 'UTC') : null;
      if (data.rrule) {
        recurrenceService.validateRrule(data.rrule, dueAt ?? undefined, timezone);
      }
      if (!rrule) exDates = [];

      const [row] = await tx
        .update(tasks)
        .set({
          ...(data.title !== undefined && { title: data.title }),
          ...(data.description !== undefined && { description: data.description }),
          ...(data.priority !== undefined && { priority: data.priority }),
          ...(data.status !== undefined && statusColumns(data.status)),
          ...(data.categoryId !== undefined && { categoryId: data.categoryId }),
          dueAt,
          rrule,
          timezone,
          exDates,
          updatedAt: new Date(),
        })
        .where(and(eq(tasks.id, taskId), eq(tasks.userId, userId), isNull(tasks.deletedAt)))
        .returning();
      return row as TaskRow;
    });

    // Reminders are anchored to dueAt, so a reschedule has to move them too.
    if (data.dueAt !== undefined || data.rrule !== undefined) {
      await reminderService.resyncItemReminders(userId, 'task', taskId);
    }

    logger.info({ userId, taskId }, 'Task updated');

    const response = toTaskResponse(updated);
    sseService.emit(userId, 'task:updated', { id: response.id });
    return response;
  }

  /**
   * Edit a single instance of a recurring task.
   * Creates an exception record (new task linked to parent via recurringTaskId), or
   * updates the one made by an earlier edit.
   */
  private async updateInstance(
    userId: string,
    taskId: string,
    data: UpdateTaskInput,
    instanceDate?: string,
  ): Promise<TaskResponse> {
    const { result, isNew } = await db.transaction(async (tx) => {
      const parent = await this.lockTask(tx, userId, taskId);
      const date = this.requireOccurrence(parent, instanceDate);

      const existing = (await tx.query.tasks.findFirst({
        where: this.exceptionOn(parent, userId, date),
      })) as TaskRow | undefined;

      if (existing) {
        const [row] = await tx
          .update(tasks)
          .set({
            ...(data.title !== undefined && { title: data.title }),
            ...(data.description !== undefined && { description: data.description }),
            ...(data.dueAt !== undefined && { dueAt: data.dueAt ? new Date(data.dueAt) : null }),
            ...(data.priority !== undefined && { priority: data.priority }),
            ...(data.status !== undefined && statusColumns(data.status)),
            ...(data.categoryId !== undefined && { categoryId: data.categoryId }),
            updatedAt: new Date(),
          })
          .where(and(eq(tasks.id, existing.id), eq(tasks.userId, userId)))
          .returning();
        return { result: row as TaskRow, isNew: false };
      }

      const exDates = this.excludeDate(parent, date);
      if (!exDates) {
        throw new AppError(404, 'NOT_FOUND', 'This occurrence no longer exists');
      }
      await tx
        .update(tasks)
        .set({ exDates, updatedAt: new Date() })
        .where(and(eq(tasks.id, taskId), eq(tasks.userId, userId), isNull(tasks.deletedAt)));

      // The occurrence's own date — not the series' anchor date — is the default
      // due date for the exception.
      const dueAt = data.dueAt === undefined ? date : data.dueAt ? new Date(data.dueAt) : null;
      const [row] = await tx
        .insert(tasks)
        .values({
          userId,
          categoryId: data.categoryId ?? parent.categoryId,
          title: data.title ?? parent.title,
          description: data.description !== undefined ? data.description : parent.description,
          dueAt,
          priority: data.priority ?? parent.priority,
          ...statusColumns(data.status ?? parent.status),
          recurringTaskId: taskId,
          originalDate: date,
          sortOrder: parent.sortOrder,
        })
        .returning();

      if (dueAt && row.status !== 'done') {
        await reminderService.copyReminders(tx, userId, 'task', taskId, row.id, dueAt);
      }
      return { result: row as TaskRow, isNew: true };
    });

    // The series no longer covers this occurrence; the row does, with its own time.
    if (isNew) await reminderService.resyncItemReminders(userId, 'task', taskId);
    if (isNew || data.dueAt !== undefined) {
      await reminderService.resyncItemReminders(userId, 'task', result.id);
    }

    logger.info(
      { userId, parentTaskId: taskId, exceptionId: result.id, instanceDate },
      'Recurring task instance updated (exception)',
    );
    sseService.emit(userId, 'task:updated', { id: taskId, scope: 'instance' });

    return toTaskResponse(result);
  }

  /**
   * Edit this and all following instances of a recurring task.
   * Splits the series: original ends before instanceDate, new starts from instanceDate.
   */
  private async updateFollowing(
    userId: string,
    taskId: string,
    data: UpdateTaskInput,
    instanceDate?: string,
  ): Promise<TaskResponse> {
    const result = await db.transaction(async (tx) => {
      const task = await this.lockTask(tx, userId, taskId);
      const splitDate = this.requireOccurrence(task, instanceDate);
      const series = seriesOf(task);
      const { timezone } = task;
      const tz = timezone ?? 'UTC';

      const before = recurrenceService.occurrencesBefore(series, splitDate);
      // From the first occurrence this is the whole series; splitting would leave
      // behind an original with nothing in it.
      if (before === 'none') return null;

      const { head, tail } = recurrenceService.splitSeriesAt(
        task.rrule!,
        series.start,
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
      const dueAt = data.dueAt === undefined ? splitDate : data.dueAt ? new Date(data.dueAt) : null;
      const moved = recurrenceService.moveSeries(
        { ...series, rrule: tail, start: splitDate },
        splitDate,
        dueAt ?? splitDate,
      );
      const rrule = data.rrule !== undefined ? data.rrule : moved.rrule;
      if (data.rrule) {
        recurrenceService.validateRrule(data.rrule, dueAt ?? undefined, timezone);
      }

      // Exclusions and exception rows from the split on belong to the new series;
      // left behind they would be dead state and the occurrences would come back.
      const splitDayStart = dayStart(localDay(splitDate.getTime(), tz), tz);
      const exDates = task.exDates ?? [];
      const retained = exDates.filter((d) => d.getTime() < splitDayStart);
      const migrated = exDates.filter((d) => d.getTime() >= splitDayStart);

      const futureExceptions = and(
        eq(tasks.recurringTaskId, taskId),
        eq(tasks.userId, userId),
        isNull(tasks.deletedAt),
      );
      // Unlike an edited event, a completed or edited task is a row of its own, so
      // an original with nothing left to do still has history hanging off it.
      const isHeadEmpty =
        before === 'excluded' &&
        !(await tx.query.tasks.findFirst({
          where: and(futureExceptions, lt(tasks.originalDate, new Date(splitDayStart))),
          columns: { id: true },
        }));

      await tx
        .update(tasks)
        .set({
          rrule: head,
          exDates: retained,
          updatedAt: new Date(),
          ...(isHeadEmpty && { deletedAt: new Date() }),
        })
        .where(and(eq(tasks.id, taskId), eq(tasks.userId, userId), isNull(tasks.deletedAt)));

      const [created] = await tx
        .insert(tasks)
        .values({
          userId,
          categoryId: data.categoryId ?? task.categoryId,
          title: data.title ?? task.title,
          description: data.description !== undefined ? data.description : task.description,
          dueAt,
          priority: data.priority ?? task.priority,
          ...statusColumns(data.status ?? task.status),
          rrule,
          timezone: rrule ? tz : null,
          exDates: rrule ? migrated : [],
          sortOrder: task.sortOrder,
        })
        .returning();
      let newSeries = created as TaskRow;

      await tx
        .update(tasks)
        .set({ recurringTaskId: newSeries.id, updatedAt: new Date() })
        .where(and(futureExceptions, gte(tasks.originalDate, new Date(splitDayStart))));

      if (rrule && moved.dayDelta !== 0) {
        const shifted = await this.shiftExceptions(tx, userId, newSeries, moved.dayDelta);
        const [row] = await tx
          .update(tasks)
          .set({ exDates: shifted })
          .where(and(eq(tasks.id, newSeries.id), eq(tasks.userId, userId)))
          .returning();
        newSeries = row as TaskRow;
      }

      if (dueAt) {
        await reminderService.copyReminders(tx, userId, 'task', taskId, newSeries.id, dueAt);
      }
      return newSeries;
    });

    if (!result) return this.updateWhole(userId, taskId, data, instanceDate);

    await reminderService.resyncItemReminders(userId, 'task', taskId);
    await reminderService.resyncItemReminders(userId, 'task', result.id);

    logger.info(
      { userId, parentTaskId: taskId, newSeriesId: result.id, instanceDate },
      'Recurring task series split',
    );
    sseService.emit(userId, 'task:updated', { id: taskId, scope: 'following' });

    return toTaskResponse(result);
  }

  /**
   * Delete a single instance of a recurring task.
   * Adds the instance date to the parent's exDates.
   */
  private async deleteInstance(
    userId: string,
    taskId: string,
    instanceDate?: string,
  ): Promise<void> {
    await db.transaction(async (tx) => {
      const task = await this.lockTask(tx, userId, taskId);
      const date = this.requireOccurrence(task, instanceDate);

      await tx
        .update(tasks)
        .set({ deletedAt: new Date() })
        .where(this.exceptionOn(task, userId, date));

      const exDates = this.excludeDate(task, date);
      if (!exDates) return;
      await tx
        .update(tasks)
        .set({ exDates, updatedAt: new Date() })
        .where(and(eq(tasks.id, taskId), eq(tasks.userId, userId), isNull(tasks.deletedAt)));
    });
  }

  /**
   * Delete this and all following instances of a recurring task. If that is every
   * occurrence, the series itself is deleted.
   */
  private async deleteFollowing(
    userId: string,
    taskId: string,
    instanceDate?: string,
  ): Promise<void> {
    const isWholeSeries = await db.transaction(async (tx) => {
      const task = await this.lockTask(tx, userId, taskId);
      const splitDate = this.requireOccurrence(task, instanceDate);
      if (recurrenceService.occurrencesBefore(seriesOf(task), splitDate) === 'none') return true;

      const tz = task.timezone ?? 'UTC';
      await tx
        .update(tasks)
        .set({
          rrule: recurrenceService.terminateSeriesAt(task.rrule!, splitDate, tz),
          updatedAt: new Date(),
        })
        .where(and(eq(tasks.id, taskId), eq(tasks.userId, userId), isNull(tasks.deletedAt)));

      const splitDayStart = dayStart(localDay(splitDate.getTime(), tz), tz);
      await tx
        .update(tasks)
        .set({ deletedAt: new Date() })
        .where(
          and(
            eq(tasks.recurringTaskId, taskId),
            eq(tasks.userId, userId),
            isNull(tasks.deletedAt),
            gte(tasks.originalDate, new Date(splitDayStart)),
          ),
        );
      return false;
    });

    if (isWholeSeries) await this.deleteAll(userId, [taskId]);
  }

  /**
   * Soft delete tasks, along with the exception rows of any that recur. Returns the
   * ids of the requested tasks that were deleted.
   */
  private async deleteAll(userId: string, ids: string[]): Promise<string[]> {
    const deletedAt = new Date();

    return db.transaction(async (tx) => {
      await tx
        .update(tasks)
        .set({ deletedAt })
        .where(
          and(
            inArray(tasks.recurringTaskId, ids),
            eq(tasks.userId, userId),
            isNull(tasks.deletedAt),
          ),
        );

      const deleted = await tx
        .update(tasks)
        .set({ deletedAt })
        .where(and(inArray(tasks.id, ids), eq(tasks.userId, userId), isNull(tasks.deletedAt)))
        .returning({ id: tasks.id });
      return deleted.map((row) => row.id);
    });
  }
}

export const taskService = new TaskService();
