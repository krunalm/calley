import { sql } from 'drizzle-orm';

import { db } from '../db/index';
import { logger } from '../lib/logger';

import type { Event, SearchResults, Task } from '@calley/shared';

/**
 * Timestamps from a raw query arrive as PostgreSQL text (`2026-04-01 10:00:00+00`),
 * which is not ISO 8601 and which Safari refuses to parse.
 */
function toISO(val: unknown): string {
  return new Date(val as string | Date).toISOString();
}

function toISOOrNull(val: unknown): string | null {
  return val === null || val === undefined ? null : toISO(val);
}

/** Also handles the array literal form, `{"2026-04-01 10:00:00+00",…}`. */
function toDateArray(val: unknown): string[] {
  if (Array.isArray(val)) return val.map(toISO);
  if (typeof val !== 'string') return [];
  return val.replace(/[{}"]/g, '').split(',').filter(Boolean).map(toISO);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function rowToEvent(row: any): Event {
  return {
    id: row.id,
    userId: row.userId,
    categoryId: row.categoryId,
    title: row.title,
    description: row.description ?? null,
    location: row.location ?? null,
    startAt: toISO(row.startAt),
    endAt: toISO(row.endAt),
    isAllDay: Boolean(row.isAllDay),
    color: row.color ?? null,
    visibility: row.visibility as 'public' | 'private',
    rrule: row.rrule ?? null,
    timezone: row.timezone ?? null,
    exDates: toDateArray(row.exDates),
    recurringEventId: row.recurringEventId ?? null,
    originalDate: toISOOrNull(row.originalDate),
    createdAt: toISO(row.createdAt),
    updatedAt: toISO(row.updatedAt),
    deletedAt: null,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function rowToTask(row: any): Task {
  return {
    id: row.id,
    userId: row.userId,
    categoryId: row.categoryId,
    title: row.title,
    description: row.description ?? null,
    dueAt: toISOOrNull(row.dueAt),
    priority: row.priority as Task['priority'],
    status: row.status as Task['status'],
    completedAt: toISOOrNull(row.completedAt),
    rrule: row.rrule ?? null,
    timezone: row.timezone ?? null,
    exDates: toDateArray(row.exDates),
    recurringTaskId: row.recurringTaskId ?? null,
    originalDate: toISOOrNull(row.originalDate),
    sortOrder: Number(row.sortOrder) || 0,
    createdAt: toISO(row.createdAt),
    updatedAt: toISO(row.updatedAt),
    deletedAt: null,
  };
}

export class SearchService {
  /**
   * Full-text search across events and tasks.
   *
   * Uses PostgreSQL tsvector/tsquery with the GIN indexes defined on
   * the events and tasks tables (idx_events_search, idx_tasks_search).
   *
   * Results are ranked by ts_rank (relevance) then by date proximity
   * to the current date.
   */
  async search(userId: string, query: string, limit: number = 20): Promise<SearchResults> {
    // Cheap empty check first — a blank query must not cost a database round
    // trip. The dictionary-driven check below handles the subtler cases.
    if (!query.trim()) {
      return { events: [], tasks: [] };
    }

    const tsQuery = await this.buildTsQuery(query);

    if (!tsQuery) {
      return { events: [], tasks: [] };
    }

    const [eventRows, taskRows] = await Promise.all([
      this.searchEvents(userId, tsQuery, limit),
      this.searchTasks(userId, tsQuery, limit),
    ]);

    const eventSlots = Math.max(Math.ceil(limit / 2), limit - taskRows.length);
    const events = eventRows.slice(0, eventSlots);
    const tasks = taskRows.slice(0, limit - events.length);
    logger.info({ userId, eventCount: events.length, taskCount: tasks.length }, 'Search executed');

    return { events, tasks };
  }

  /**
   * Build a prefix-match tsquery from a user-supplied search string, keeping
   * only tokens the english text-search dictionary considers meaningful.
   *
   * `to_tsquery` is fed `'token':* & 'token':*`. Building tokens in JS by
   * stripping punctuation was not enough: english stopwords make `to_tsquery`
   * raise a syntax error — a search for "the meeting" surfaced as a 500.
   * Filtering through `to_tsvector` drops stopwords and stems each token in the
   * query's own dictionary, so whatever survives is guaranteed to be a valid
   * tsquery operand — and stemmed prefix tokens are exactly what the indexed
   * lexemes can match.
   */
  private async buildTsQuery(query: string): Promise<string> {
    const rows = await db.execute(sql`
      SELECT COALESCE(
        string_agg(quote_literal(lexeme) || ':*', ' & '),
        ''
      ) AS tsquery
      FROM (
        SELECT DISTINCT lexeme
        FROM unnest(to_tsvector('english', ${query}))
      ) AS tokens
    `);

    const resultArray = Array.isArray(rows) ? rows : Array.from(rows as Iterable<unknown>);
    return String((resultArray[0] as { tsquery?: string } | undefined)?.tsquery ?? '');
  }

  private async searchEvents(userId: string, tsQuery: string, limit: number): Promise<Event[]> {
    const rows = await db.execute(
      sql`
        SELECT
          id, user_id AS "userId", category_id AS "categoryId",
          title, description, location,
          start_at AS "startAt", end_at AS "endAt", is_all_day AS "isAllDay",
          color, visibility, rrule, timezone, ex_dates AS "exDates",
          recurring_event_id AS "recurringEventId",
          original_date AS "originalDate",
          created_at AS "createdAt", updated_at AS "updatedAt",
          deleted_at AS "deletedAt",
          ts_rank(
            to_tsvector('english', title || ' ' || COALESCE(description, '')),
            to_tsquery('english', ${tsQuery})
          ) AS rank
        FROM events
        WHERE user_id = ${userId}
          AND deleted_at IS NULL
          AND to_tsvector('english', title || ' ' || COALESCE(description, ''))
              @@ to_tsquery('english', ${tsQuery})
        ORDER BY rank DESC, ABS(EXTRACT(EPOCH FROM (start_at - NOW()))) ASC
        LIMIT ${limit}
      `,
    );

    // db.execute with postgres-js returns an array-like ResultSet
    const resultArray = Array.isArray(rows) ? rows : Array.from(rows as Iterable<unknown>);
    return resultArray.map(rowToEvent);
  }

  private async searchTasks(userId: string, tsQuery: string, limit: number): Promise<Task[]> {
    const rows = await db.execute(
      sql`
        SELECT
          id, user_id AS "userId", category_id AS "categoryId",
          title, description,
          due_at AS "dueAt", priority, status, completed_at AS "completedAt",
          rrule, timezone, ex_dates AS "exDates",
          recurring_task_id AS "recurringTaskId",
          original_date AS "originalDate",
          sort_order AS "sortOrder",
          created_at AS "createdAt", updated_at AS "updatedAt",
          deleted_at AS "deletedAt",
          ts_rank(
            to_tsvector('english', title || ' ' || COALESCE(description, '')),
            to_tsquery('english', ${tsQuery})
          ) AS rank
        FROM tasks
        WHERE user_id = ${userId}
          AND deleted_at IS NULL
          AND to_tsvector('english', title || ' ' || COALESCE(description, ''))
              @@ to_tsquery('english', ${tsQuery})
        ORDER BY rank DESC, ABS(EXTRACT(EPOCH FROM (COALESCE(due_at, NOW()) - NOW()))) ASC
        LIMIT ${limit}
      `,
    );

    const resultArray = Array.isArray(rows) ? rows : Array.from(rows as Iterable<unknown>);
    return resultArray.map(rowToTask);
  }
}

export const searchService = new SearchService();
