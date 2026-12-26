import { AppError } from '../lib/errors';
import { logger } from '../lib/logger';
import {
  buildRruleString,
  endRuleBefore,
  forEachOccurrenceDay,
  MAX_COUNT,
  MAX_INTERVAL,
  occurrenceStart,
  parseRecurrenceRule,
  parseRruleParts,
  shiftRuleDays,
} from '../lib/recurrence-rule';
import { fromWall, localDay, toWall } from '../lib/zoned-time';

import type { RecurrenceRule } from '../lib/recurrence-rule';

// ─── Types ──────────────────────────────────────────────────────────

/**
 * Minimal event shape needed for recurrence expansion.
 * Matches the EventResponse returned by EventService.
 */
export interface RecurrableEvent {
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
  /** IANA zone the series repeats in; null/absent for one-offs (treated as UTC). */
  timezone?: string | null;
  exDates: string[];
  recurringEventId: string | null;
  originalDate: string | null;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

export interface ExceptionOverride {
  id: string;
  recurringEventId: string;
  userId: string;
  originalDate: string;
  overrides: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface ExpandedInstance extends RecurrableEvent {
  isRecurringInstance: true;
  instanceDate: string;
}

/**
 * Minimal task shape needed for task recurrence expansion.
 * Matches the TaskResponse returned by TaskService.
 */
export interface RecurrableTask {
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
  /** IANA zone the series repeats in; null/absent for one-offs (treated as UTC). */
  timezone?: string | null;
  exDates: string[];
  recurringTaskId: string | null;
  originalDate: string | null;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

export interface ExpandedTaskInstance extends RecurrableTask {
  isRecurringInstance: true;
  instanceDate: string;
}

/** What defines when a series happens, as stored on its parent row. */
export interface SeriesDefinition {
  rrule: string;
  start: Date;
  timezone: string | null;
  exDates?: Date[] | null;
}

// ─── Constants ──────────────────────────────────────────────────────

const MAX_INSTANCES_PER_SERIES = 1000;

/**
 * Ceiling on the number of expanded instances a single listing response may
 * contain, across every series. The per-series cap alone cannot bound the
 * response: a calendar range over a user with hundreds of recurring series
 * would happily expand to hundreds of thousands of instances.
 */
const MAX_INSTANCES_PER_RESPONSE = 2000;

/**
 * Longest a single listing may spend expanding, in ms. Each series is already
 * bounded; this bounds a user who owns thousands of them, because expansion runs
 * on the one thread that serves everybody.
 */
const MAX_EXPANSION_MS = 2000;

/** How far ahead to look for a series' next occurrence. */
const LOOKAHEAD_DAYS = 366 * 50;

// ─── Service ────────────────────────────────────────────────────────

export class RecurrenceService {
  /**
   * Terminate a series so its last possible occurrence is on the local day before
   * `splitDate`. Removes any existing UNTIL or COUNT. Used by both event and task
   * services when splitting or truncating a series.
   */
  terminateSeriesAt(rrule: string, splitDate: Date, timezone: string | null = 'UTC'): string {
    const tz = timezone ?? 'UTC';
    return endRuleBefore(rrule, localDay(splitDate.getTime(), tz), tz);
  }

  /**
   * Split a recurrence rule at splitDate into the rule the ORIGINAL series
   * should keep and the rule the NEW tail series should carry.
   *
   * The tail keeps only the occurrences the original rule had left: a `COUNT=10`
   * series split at occurrence #6 is 5 in the head and `COUNT=5` in the tail.
   *
   * Returns `tail: null` when the split date lies at or after the series end —
   * there is nothing to hand to the new series.
   */
  splitSeriesAt(
    rrule: string,
    dtstart: Date,
    splitDate: Date,
    timezone: string | null = 'UTC',
  ): { head: string; tail: string | null } {
    const tz = timezone ?? 'UTC';
    const head = this.terminateSeriesAt(rrule, splitDate, tz);
    const rule = this.parse(rrule);
    if (rule.count === null) return { head, tail: rrule };

    let consumed = 0;
    const splitDay = localDay(splitDate.getTime(), tz);
    forEachOccurrenceDay(rule, dtstart, tz, -Infinity, splitDay - 1, () => {
      consumed++;
    });

    const remaining = rule.count - consumed;
    if (remaining <= 0) return { head, tail: null };

    const tailParts = parseRruleParts(rrule);
    tailParts.set('COUNT', String(remaining));
    return { head, tail: buildRruleString(tailParts) };
  }

  /**
   * Whether the series has an occurrence on the local day of `date`. Ignores
   * exDates: a deleted occurrence is still a position in the series.
   */
  hasOccurrenceOn(series: SeriesDefinition, date: Date): boolean {
    const tz = series.timezone ?? 'UTC';
    const day = localDay(date.getTime(), tz);
    let found = false;
    forEachOccurrenceDay(this.parse(series.rrule), series.start, tz, day, day, () => {
      found = true;
      return false;
    });
    return found;
  }

  /**
   * What precedes `date` in the series: `none` when it is the first occurrence,
   * `excluded` when every earlier one has been deleted, `some` otherwise.
   */
  occurrencesBefore(series: SeriesDefinition, date: Date): 'none' | 'excluded' | 'some' {
    const tz = series.timezone ?? 'UTC';
    const excluded = this.dayKeys(series.exDates ?? [], tz);
    const lastDay = localDay(date.getTime(), tz) - 1;
    let result: 'none' | 'excluded' | 'some' = 'none';
    forEachOccurrenceDay(this.parse(series.rrule), series.start, tz, -Infinity, lastDay, (day) => {
      result = excluded.has(day) ? 'excluded' : 'some';
      return result === 'excluded';
    });
    return result;
  }

  /**
   * The first occurrence that actually starts after `after`, honouring deleted
   * occurrences and ones that were individually moved, along with the override
   * that applies to it. Null when the series is over.
   */
  nextOccurrence(
    series: SeriesDefinition,
    exceptions: ExceptionOverride[],
    after: Date,
  ): { start: Date; override: ExceptionOverride | null } | null {
    const tz = series.timezone ?? 'UTC';
    const rule = this.parse(series.rrule);
    const excluded = this.dayKeys(series.exDates ?? [], tz);
    const afterMs = after.getTime();
    let nextMs = Infinity;
    let nextOverride: ExceptionOverride | null = null;

    const overridesByDay = new Map<number, ExceptionOverride>();
    for (const exception of exceptions) {
      const day = localDay(Date.parse(exception.originalDate), tz);
      overridesByDay.set(day, exception);
      const { startAt } = exception.overrides;
      if (typeof startAt !== 'string') continue;
      const startMs = Date.parse(startAt);
      if (startMs <= afterMs || startMs >= nextMs || excluded.has(day)) continue;
      if (this.hasOccurrenceOn(series, new Date(exception.originalDate))) {
        nextMs = startMs;
        nextOverride = exception;
      }
    }

    const fromDay = localDay(afterMs, tz);
    forEachOccurrenceDay(rule, series.start, tz, fromDay, fromDay + LOOKAHEAD_DAYS, (day) => {
      const override = overridesByDay.get(day) ?? null;
      if (excluded.has(day) || override?.overrides.startAt !== undefined) return true;
      const startMs = occurrenceStart(series.start, tz, day);
      if (startMs <= afterMs) return true;
      if (startMs < nextMs) {
        nextMs = startMs;
        nextOverride = override;
      }
      return false;
    });

    return nextMs === Infinity ? null : { start: new Date(nextMs), override: nextOverride };
  }

  /**
   * The occurrence of a recurring task a to-do list should show at `now`: the latest
   * one due by today if it is still open, otherwise the next one. Older missed ones
   * are not stacked up — a neglected daily task is one item, not hundreds. Null when
   * nothing is left to do.
   */
  currentOccurrence(series: SeriesDefinition, now: Date): Date | null {
    const tz = series.timezone ?? 'UTC';
    const rule = this.parse(series.rrule);
    const excluded = this.dayKeys(series.exDates ?? [], tz);
    const today = localDay(now.getTime(), tz);

    const lastIn = (from: number, to: number, accept: (day: number) => boolean) => {
      let last: number | null = null;
      forEachOccurrenceDay(rule, series.start, tz, from, to, (day) => {
        if (accept(day)) last = day;
      });
      return last as number | null;
    };

    // The past year almost always has the answer; only sparse rules need more.
    let day = lastIn(today - 366, today, () => true) ?? lastIn(-Infinity, today, () => true);
    if (day === null || excluded.has(day)) {
      day = null;
      forEachOccurrenceDay(rule, series.start, tz, today + 1, today + LOOKAHEAD_DAYS, (d) => {
        if (excluded.has(d)) return true;
        day = d;
        return false;
      });
      // Nothing ahead: fall back to whatever was missed before the series ended.
      day ??= lastIn(-Infinity, today, (d) => !excluded.has(d));
    }
    return day === null ? null : new Date(occurrenceStart(series.start, tz, day));
  }

  /**
   * One occurrence of a recurring event as the user sees it, with its own edits
   * applied. Null when `date` is not (or no longer) an occurrence of the series.
   */
  getInstance(
    parent: RecurrableEvent,
    exceptions: ExceptionOverride[],
    date: Date,
  ): ExpandedInstance | null {
    const tz = parent.timezone ?? 'UTC';
    const day = localDay(date.getTime(), tz);
    const override = exceptions.find((e) => localDay(Date.parse(e.originalDate), tz) === day);
    const startAt = override?.overrides.startAt;
    const at =
      typeof startAt === 'string'
        ? Date.parse(startAt)
        : occurrenceStart(new Date(parent.startAt), tz, day);

    const nearby = this.expandRecurringEvents(
      [parent],
      new Date(at - 1).toISOString(),
      new Date(at + 1).toISOString(),
      exceptions,
    );
    const match = nearby.find(
      (e): e is ExpandedInstance =>
        'instanceDate' in e && localDay(Date.parse(e.instanceDate), tz) === day,
    );
    return match ?? null;
  }

  /**
   * Work out how a series changes when the occurrence at `from` is moved to `to`
   * and the rest of the series is meant to follow.
   *
   * The move is applied as a change of local calendar day and time of day, so it
   * means the same on both sides of a DST change. `rrule` has its weekdays / month
   * days moved along; `dayDelta` is how far recorded exDates and overrides have to
   * move to keep pointing at the same occurrences (0 when the rule stays put).
   */
  moveSeries(
    series: SeriesDefinition,
    from: Date,
    to: Date,
  ): { start: Date; rrule: string; dayDelta: number } {
    const tz = series.timezone ?? 'UTC';
    const wallDelta = toWall(to.getTime(), tz) - toWall(from.getTime(), tz);
    const start = new Date(fromWall(toWall(series.start.getTime(), tz) + wallDelta, tz));
    const dayDelta = localDay(to.getTime(), tz) - localDay(from.getTime(), tz);

    this.parse(series.rrule);
    const rrule = shiftRuleDays(series.rrule, series.start, tz, dayDelta);
    return rrule === null
      ? { start, rrule: series.rrule, dayDelta: 0 }
      : { start, rrule, dayDelta };
  }

  /**
   * Expand recurring events into individual instances within a date range.
   *
   * Flow:
   * 1. Separate recurring parents from non-recurring events.
   * 2. For each parent, generate the occurrences overlapping [start, end) in the
   *    series' own timezone.
   * 3. Subtract exDates (excluded occurrences).
   * 4. Apply exception overrides (per-instance modifications), including those
   *    that move an occurrence into the window from outside it.
   * 5. Return combined list of non-recurring events + expanded instances.
   */
  expandRecurringEvents(
    events: RecurrableEvent[],
    start: string,
    end: string,
    exceptions: ExceptionOverride[] = [],
  ): (RecurrableEvent | ExpandedInstance)[] {
    const startDate = new Date(start);
    const endDate = new Date(end);
    const result: (RecurrableEvent | ExpandedInstance)[] = [];

    const exceptionsByParent = new Map<string, ExceptionOverride[]>();
    for (const exception of exceptions) {
      const list = exceptionsByParent.get(exception.recurringEventId);
      if (list) list.push(exception);
      else exceptionsByParent.set(exception.recurringEventId, [exception]);
    }

    // Global budget across every series in the response. Truncation is logged
    // loudly: it means the response is silently incomplete and the client
    // should narrow its window.
    let budgetRemaining = MAX_INSTANCES_PER_RESPONSE;
    const deadline = performance.now() + MAX_EXPANSION_MS;

    for (const event of events) {
      if (!event.rrule || event.recurringEventId !== null) {
        // Non-recurring event or exception record — include as-is
        result.push(event);
        continue;
      }

      if (budgetRemaining === 0) continue;
      if (performance.now() > deadline) {
        logger.warn({ userId: event.userId }, 'Event expansion ran out of time; listing truncated');
        budgetRemaining = 0;
        continue;
      }
      const instances = this.expandSingleSeries(
        event,
        startDate,
        endDate,
        exceptionsByParent.get(event.id) ?? [],
        Math.min(MAX_INSTANCES_PER_SERIES, budgetRemaining),
      );
      budgetRemaining -= instances.length;
      result.push(...instances);
    }

    return result;
  }

  /**
   * Expand recurring tasks into individual instances within a due-date range.
   *
   * Tasks differ from events in two ways that shape this method:
   *
   * 1. They are point events — an instance is relevant when its dueAt falls in
   *    [start, end), with no duration to consider.
   *
   * 2. Their per-instance exceptions are full rows in the tasks table
   *    (created by `updateTask` with scope 'instance'), and `updateTask` already
   *    adds the occurrence to the parent's exDates. So exceptions are NOT
   *    merged into instances here — the caller includes the exception rows as
   *    standalone tasks, and this expansion only has to avoid double-listing
   *    the excluded occurrences. The exDate set is the source of truth.
   *
   * Parents without a due date cannot anchor a rule; they are passed through untouched.
   */
  expandRecurringTasks(
    tasks: RecurrableTask[],
    start: string,
    end: string,
  ): (RecurrableTask | ExpandedTaskInstance)[] {
    const startDate = new Date(start);
    const endDate = new Date(end);
    const startMs = startDate.getTime();
    const endMs = endDate.getTime();
    const result: (RecurrableTask | ExpandedTaskInstance)[] = [];

    let budgetRemaining = MAX_INSTANCES_PER_RESPONSE;
    const deadline = performance.now() + MAX_EXPANSION_MS;

    for (const task of tasks) {
      // Exception rows and one-offs are included as-is by the caller.
      if (!task.rrule || task.recurringTaskId !== null) {
        result.push(task);
        continue;
      }

      if (!task.dueAt) {
        // A recurring task without a due date has no anchor to expand from.
        result.push(task);
        continue;
      }

      if (budgetRemaining === 0) continue;
      if (performance.now() > deadline) {
        logger.warn({ userId: task.userId }, 'Task expansion ran out of time; listing truncated');
        budgetRemaining = 0;
        continue;
      }

      const rule = this.parseStoredRule(task.rrule, { taskId: task.id });
      if (!rule) continue;

      const dueAt = new Date(task.dueAt);
      const tz = task.timezone ?? 'UTC';
      const excluded = this.dayKeys(task.exDates, tz);
      const limit = Math.min(MAX_INSTANCES_PER_SERIES, budgetRemaining);
      let expanded = 0;

      forEachOccurrenceDay(rule, dueAt, tz, localDay(startMs, tz), localDay(endMs, tz), (day) => {
        if (expanded >= limit) return false;
        const occurrenceMs = occurrenceStart(dueAt, tz, day);
        if (occurrenceMs < startMs || occurrenceMs >= endMs || excluded.has(day)) return true;
        const instanceDate = new Date(occurrenceMs).toISOString();
        result.push({
          ...task,
          dueAt: instanceDate,
          isRecurringInstance: true,
          instanceDate,
        });
        expanded++;
        return true;
      });

      budgetRemaining -= expanded;
    }

    return result;
  }

  /**
   * Validate an RRULE before it is stored. Pass the series start to also require
   * that the rule produces at least one occurrence.
   * Throws AppError(422, 'INVALID_RRULE') if the rule is not usable.
   */
  validateRrule(rrule: string, start?: Date, timezone: string | null = 'UTC'): void {
    const reject = (reason: string) =>
      new AppError(422, 'INVALID_RRULE', `Invalid recurrence rule: ${reason}`);
    const rule = this.parse(rrule);

    if (rule.interval > MAX_INTERVAL) throw reject(`INTERVAL must be at most ${MAX_INTERVAL}`);
    if (rule.count !== null && rule.count > MAX_COUNT) {
      throw reject(`COUNT must be at most ${MAX_COUNT}`);
    }
    if (rule.count !== null && rule.until !== null) {
      throw reject('COUNT and UNTIL cannot be combined');
    }

    if (!start) return;
    const tz = timezone ?? 'UTC';
    const startDay = localDay(start.getTime(), tz);
    let occurs = false;
    forEachOccurrenceDay(rule, start, tz, startDay, startDay + LOOKAHEAD_DAYS, () => {
      occurs = true;
      return false;
    });
    if (!occurs) throw reject('it never produces an occurrence');
  }

  // ─── Private Helpers ────────────────────────────────────────────────

  /**
   * Local calendar days covered by a list of recorded occurrence dates.
   *
   * Occurrences are identified by day, not by timestamp: a series has at most one
   * per day, and a recorded timestamp stops matching as soon as the series' time of
   * day changes — which used to bring deleted occurrences back and drop edits.
   */
  private dayKeys(dates: (string | Date)[], timezone: string): Set<number> {
    return new Set(dates.map((d) => localDay(new Date(d).getTime(), timezone)));
  }

  /** Parse a rule on behalf of a request that cannot proceed without it. */
  private parse(rrule: string): RecurrenceRule {
    try {
      return parseRecurrenceRule(rrule);
    } catch (err) {
      const reason = (err as Error).message;
      throw new AppError(422, 'INVALID_RRULE', `Invalid recurrence rule: ${reason}`);
    }
  }

  /** Parse a rule read from the database, where a bad one must not fail the listing. */
  private parseStoredRule(rrule: string, context: object): RecurrenceRule | null {
    try {
      return parseRecurrenceRule(rrule);
    } catch (err) {
      logger.warn({ ...context, rrule, error: err }, 'Unsupported RRULE, skipping expansion');
      return null;
    }
  }

  /**
   * Expand a single recurring event into instances overlapping [start, end).
   */
  private expandSingleSeries(
    parent: RecurrableEvent,
    start: Date,
    end: Date,
    exceptions: ExceptionOverride[],
    limit: number,
  ): ExpandedInstance[] {
    const tz = parent.timezone ?? 'UTC';
    const parentStart = new Date(parent.startAt);
    const parentEnd = new Date(parent.endAt);
    const rawDuration = parentEnd.getTime() - parentStart.getTime();

    if (rawDuration < 0) {
      logger.warn(
        { eventId: parent.id, startAt: parent.startAt, endAt: parent.endAt },
        'Recurring event has endAt before startAt, clamping duration to 0',
      );
    }
    const duration = Math.max(0, rawDuration);
    // An all-day event covers calendar days, which are 23 or 25 hours long around
    // DST changes; a timed one lasts a fixed amount of time.
    const wallDuration = Math.max(
      0,
      toWall(parentEnd.getTime(), tz) - toWall(parentStart.getTime(), tz),
    );
    const endOf = (startMs: number) =>
      parent.isAllDay ? fromWall(toWall(startMs, tz) + wallDuration, tz) : startMs + duration;

    const rule = this.parseStoredRule(parent.rrule!, { eventId: parent.id });
    if (!rule) return [];

    const startMs = start.getTime();
    const endMs = end.getTime();
    const overlaps = (from: number, to: number) => from < endMs && to > startMs;

    const excluded = this.dayKeys(parent.exDates, tz);
    const overridesByDay = new Map<number, ExceptionOverride>();
    for (const exception of exceptions) {
      overridesByDay.set(localDay(Date.parse(exception.originalDate), tz), exception);
    }

    const instances: ExpandedInstance[] = [];
    const addInstance = (day: number, override: ExceptionOverride | undefined) => {
      const occurrenceMs = occurrenceStart(parentStart, tz, day);
      const instanceDate = new Date(occurrenceMs).toISOString();
      const base: ExpandedInstance = {
        ...parent,
        startAt: instanceDate,
        endAt: new Date(endOf(occurrenceMs)).toISOString(),
        isRecurringInstance: true,
        instanceDate,
      };
      const instance = override ? this.applyOverrides(base, override, duration) : base;
      if (overlaps(Date.parse(instance.startAt), Date.parse(instance.endAt))) {
        instances.push(instance);
      }
    };

    // A day of slack on the left covers all-day events stretched by a DST change.
    const fromDay = localDay(startMs - duration, tz) - 1;
    const toDay = localDay(endMs, tz);

    forEachOccurrenceDay(rule, parentStart, tz, fromDay, toDay, (day) => {
      if (instances.length >= limit) {
        logger.warn(
          { eventId: parent.id },
          'Recurring event expansion capped at maximum instances',
        );
        return false;
      }
      if (!excluded.has(day)) addInstance(day, overridesByDay.get(day));
      return true;
    });

    // Occurrences whose own day is outside the window but which were moved into it.
    for (const [day, override] of overridesByDay) {
      if (instances.length >= limit) break;
      if ((day >= fromDay && day <= toDay) || excluded.has(day)) continue;
      const { startAt, endAt } = override.overrides;
      if (startAt === undefined && endAt === undefined) continue;

      const before = instances.length;
      addInstance(day, override);
      if (instances.length === before) continue;

      // Checked last because it is the expensive part and rarely reached: the
      // rule may have changed since the edit and no longer include this day.
      let occurs = false;
      forEachOccurrenceDay(rule, parentStart, tz, day, day, () => {
        occurs = true;
        return false;
      });
      if (!occurs) instances.pop();
    }

    return instances;
  }

  /**
   * Apply exception overrides to an expanded instance.
   *
   * When only startAt is overridden (no endAt), the original duration is
   * preserved by shifting endAt accordingly. After all overrides are applied,
   * endAt is validated to be >= startAt.
   */
  private applyOverrides(
    instance: ExpandedInstance,
    exception: ExceptionOverride,
    originalDuration: number,
  ): ExpandedInstance {
    const overrides = exception.overrides;
    const result = { ...instance };

    if (overrides.title !== undefined) result.title = overrides.title as string;
    if (overrides.description !== undefined)
      result.description = overrides.description as string | null;
    if (overrides.location !== undefined) result.location = overrides.location as string | null;
    if (overrides.categoryId !== undefined) result.categoryId = overrides.categoryId as string;
    if (overrides.color !== undefined) result.color = overrides.color as string | null;
    if (overrides.visibility !== undefined) result.visibility = overrides.visibility as string;
    if (overrides.isAllDay !== undefined) result.isAllDay = overrides.isAllDay as boolean;

    // Handle time overrides with duration preservation
    const hasStartOverride = overrides.startAt !== undefined;
    const hasEndOverride = overrides.endAt !== undefined;

    if (hasStartOverride) {
      result.startAt = overrides.startAt as string;
    }
    if (hasEndOverride) {
      result.endAt = overrides.endAt as string;
    }

    // When only startAt is overridden, preserve the original event duration
    if (hasStartOverride && !hasEndOverride) {
      const newStart = new Date(result.startAt).getTime();
      result.endAt = new Date(newStart + originalDuration).toISOString();
    }

    // Validate that endAt >= startAt after overrides
    const finalStart = new Date(result.startAt).getTime();
    const finalEnd = new Date(result.endAt).getTime();
    if (finalEnd < finalStart) {
      // Clamp endAt to startAt to prevent invalid state
      result.endAt = result.startAt;
    }

    return result;
  }
}

export const recurrenceService = new RecurrenceService();
