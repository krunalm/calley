import { endOfDay, format, getDaysInMonth, parseISO } from 'date-fns';
import { RRule, Weekday } from 'rrule';

import { toCalendarDate, toInstant } from './calendar-dates';

export type Frequency = 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';
export type EndType = 'never' | 'count' | 'until';

/** A rule as the recurrence builder edits it. */
export interface RuleDraft {
  frequency: Frequency;
  interval: number;
  /** Weekly: the days, 0 = Monday … 6 = Sunday as in rrule.js */
  weekdays: number[];
  /** Monthly: a weekday such as "second Tuesday"; null for a day of the month. */
  nthWeekday: { n: number; weekday: number } | null;
  /** Monthly: the day of the month, when the rule names one rather than following the start. */
  monthDay: number | null;
  endType: EndType;
  count: number;
  /** Last day, YYYY-MM-DD */
  until: string;
}

const DAY_CODES = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];

const FREQUENCIES: Partial<Record<number, Frequency>> = {
  [RRule.DAILY]: 'DAILY',
  [RRule.WEEKLY]: 'WEEKLY',
  [RRule.MONTHLY]: 'MONTHLY',
  [RRule.YEARLY]: 'YEARLY',
};

/** Day of the week with 0 = Monday, as rrule.js counts. */
function weekdayOf(date: Date): number {
  return (date.getDay() + 6) % 7;
}

/**
 * Which weekday of its month a date is. The last one counts as "last" (-1) unless it is
 * also the first to third, so that a series on the 5th Friday has one every month.
 */
export function nthWeekdayOf(startDate: string): { n: number; weekday: number } {
  const date = parseISO(startDate);
  const n = Math.ceil(date.getDate() / 7);
  const isLast = date.getDate() + 7 > getDaysInMonth(date);
  return { n: isLast && n >= 4 ? -1 : n, weekday: weekdayOf(date) };
}

/** What the builder starts with when nothing repeats yet. */
function newDraft(startDate: string): RuleDraft {
  return {
    frequency: 'WEEKLY',
    interval: 1,
    weekdays: [weekdayOf(parseISO(startDate))],
    nthWeekday: null,
    monthDay: null,
    endType: 'never',
    count: 10,
    until: '',
  };
}

function untilDate(rrule: string, until: Date, timezone: string): string {
  // A bare date means that day everywhere; read as an instant, it would be the evening
  // before anywhere west of Greenwich
  const [, year, month, day, time] = /UNTIL=(\d{4})(\d{2})(\d{2})(T?)/i.exec(rrule) ?? [];
  if (year && !time) return `${year}-${month}-${day}`;
  return format(toCalendarDate(until.toISOString(), timezone), 'yyyy-MM-dd');
}

/** Read an existing rule into the builder, or start a new one. */
export function parseRule(rrule: string, startDate: string, timezone: string): RuleDraft {
  const draft = newDraft(startDate);
  if (!rrule) return draft;

  let options;
  try {
    options = RRule.parseString(rrule);
  } catch {
    return draft;
  }

  draft.frequency = FREQUENCIES[options.freq ?? RRule.WEEKLY] ?? 'WEEKLY';
  draft.interval = options.interval ?? 1;

  const weekdays = [options.byweekday ?? []]
    .flat()
    .filter((day): day is Weekday => day instanceof Weekday);
  const nth = weekdays.find((day) => day.n);
  if (draft.frequency === 'MONTHLY' && nth?.n) {
    draft.nthWeekday = { n: nth.n, weekday: nth.weekday };
  } else if (weekdays.length > 0) {
    draft.weekdays = weekdays.map((day) => day.weekday);
  }
  if (typeof options.bymonthday === 'number') draft.monthDay = options.bymonthday;

  if (options.count) {
    draft.endType = 'count';
    draft.count = options.count;
  } else if (options.until) {
    draft.endType = 'until';
    draft.until = untilDate(rrule, options.until, timezone);
  }
  return draft;
}

/** The RRULE for a draft. */
export function buildRule(draft: RuleDraft, timezone: string): string {
  const parts = [`FREQ=${draft.frequency}`];
  if (draft.interval > 1) parts.push(`INTERVAL=${draft.interval}`);

  if (draft.frequency === 'WEEKLY' && draft.weekdays.length > 0) {
    const days = [...draft.weekdays].sort((a, b) => a - b).map((day) => DAY_CODES[day]);
    parts.push(`BYDAY=${days.join(',')}`);
  }
  if (draft.frequency === 'MONTHLY') {
    const { nthWeekday, monthDay } = draft;
    if (nthWeekday) parts.push(`BYDAY=${nthWeekday.n}${DAY_CODES[nthWeekday.weekday]}`);
    else if (monthDay !== null) parts.push(`BYMONTHDAY=${monthDay}`);
  }

  if (draft.endType === 'count') {
    parts.push(`COUNT=${draft.count}`);
  } else if (draft.endType === 'until' && draft.until) {
    // The end of the last day for the user, given in UTC as the format requires
    const until = toInstant(endOfDay(parseISO(draft.until)), timezone);
    parts.push(`UNTIL=${until.slice(0, 19).replace(/[-:]/g, '')}Z`);
  }
  return parts.join(';');
}

/** The first days a series starting on `startDate` would take place. */
export function previewRule(draft: RuleDraft, startDate: string, limit: number): Date[] {
  // Days do not depend on a timezone, so count them in UTC and leave DST out of it
  const dayInUtc = (date: string) => new Date(`${date}T00:00:00Z`);
  const options = RRule.parseString(buildRule({ ...draft, until: '' }, 'UTC'));
  if (draft.endType === 'until') {
    if (!draft.until) return [];
    options.until = dayInUtc(draft.until);
  }
  return new RRule({ ...options, dtstart: dayInUtc(startDate) })
    .all((_, index) => index < limit)
    .map((day) => parseISO(day.toISOString().slice(0, 10)));
}
