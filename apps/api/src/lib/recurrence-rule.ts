import { DAY_MS, dayStart, fromWall, toWall, wallDay } from './zoned-time';

/**
 * Parsing and expansion of the RFC 5545 recurrence rules Calley supports.
 *
 * Expansion is done here rather than with rrule.js because rrule.js cannot be
 * bounded from the outside: a rule that stops matching (or never matches, like
 * "every February 30th") makes it walk day by day to the year 9999 regardless of
 * `until`, and `INTERVAL=-1` never terminates at all. On a single-threaded server
 * that is one user stopping everybody. The generator below does a bounded amount
 * of work for any input, and works on wall-clock values so occurrences keep their
 * local time and weekday across DST. Its output is checked against rrule.js in
 * `__tests__/recurrence-rule.test.ts`.
 */

export type Frequency = 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';

interface ByDay {
  /** 0 = Monday … 6 = Sunday. */
  weekday: number;
  /** Ordinal within the month/year (`2TU`, `-1FR`), or 0 for every such day. */
  nth: number;
}

export interface RecurrenceRule {
  freq: Frequency;
  interval: number;
  count: number | null;
  until: Until | null;
  byDay: ByDay[];
  byMonthDay: number[];
  byMonth: number[];
  bySetPos: number[];
  /** 0 = Monday … 6 = Sunday. */
  wkst: number;
}

interface Until {
  wall: number;
  /** `…Z` values are instants; the others are already local wall-clock time. */
  isUtc: boolean;
}

export const WEEKDAYS = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'] as const;

const FREQUENCIES: readonly string[] = ['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'];

const KNOWN_PARTS = new Set([
  'FREQ',
  'INTERVAL',
  'COUNT',
  'UNTIL',
  'BYDAY',
  'BYMONTHDAY',
  'BYMONTH',
  'BYSETPOS',
  'WKST',
]);

/** Upper bounds accepted when a rule is written. */
export const MAX_INTERVAL = 999;
export const MAX_COUNT = 1000;

/**
 * Most periods (days/weeks/months/years) one expansion may step through. Enough
 * for 270 years of a daily rule; it only exists so that a pathological rule has a
 * hard ceiling on the CPU it can take.
 */
const MAX_PERIODS = 100_000;

// ─── String form ────────────────────────────────────────────────────

/** Split a rule into its parts, tolerating an `RRULE:` prefix and empty segments. */
export function parseRruleParts(rrule: string): Map<string, string> {
  const parts = new Map<string, string>();
  for (const chunk of rrule
    .trim()
    .replace(/^RRULE:/i, '')
    .split(';')) {
    const trimmed = chunk.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf('=');
    const key = (eq === -1 ? trimmed : trimmed.slice(0, eq)).trim().toUpperCase();
    if (parts.has(key)) throw new Error(`${key} is given more than once`);
    parts.set(key, eq === -1 ? '' : trimmed.slice(eq + 1).trim());
  }
  return parts;
}

export function buildRruleString(parts: Map<string, string>): string {
  return [...parts.entries()].map(([key, value]) => `${key}=${value}`).join(';');
}

// ─── Parsing ────────────────────────────────────────────────────────

function parseInteger(name: string, value: string): number {
  if (!/^[+-]?\d{1,9}$/.test(value)) throw new Error(`${name} must be a whole number`);
  return Number(value);
}

function parseSignedList(name: string, value: string | undefined, max: number): number[] {
  if (value === undefined) return [];
  return value.split(',').map((item) => {
    const n = parseInteger(name, item);
    if (n === 0 || Math.abs(n) > max) throw new Error(`${name} value ${n} is out of range`);
    return n;
  });
}

function parseByDay(value: string | undefined, freq: Frequency): ByDay[] {
  if (value === undefined) return [];
  return value.split(',').map((item) => {
    const match = /^([+-]?\d{1,2})?(MO|TU|WE|TH|FR|SA|SU)$/.exec(item.toUpperCase());
    if (!match) throw new Error('BYDAY has an invalid weekday');
    const nth = match[1] === undefined ? 0 : Number(match[1]);
    if (match[1] !== undefined) {
      if (freq !== 'MONTHLY' && freq !== 'YEARLY') {
        throw new Error('BYDAY positions only apply to monthly and yearly rules');
      }
      if (nth === 0 || Math.abs(nth) > (freq === 'MONTHLY' ? 5 : 53)) {
        throw new Error('BYDAY position is out of range');
      }
    }
    return { weekday: WEEKDAYS.indexOf(match[2] as (typeof WEEKDAYS)[number]), nth };
  });
}

function parseUntil(value: string | undefined): Until | null {
  if (value === undefined) return null;
  const match = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/.exec(value);
  if (!match) throw new Error('UNTIL is not a valid date');
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const midnight = Date.UTC(year, month - 1, day);
  if (new Date(midnight).getUTCDate() !== day || new Date(midnight).getUTCMonth() !== month - 1) {
    throw new Error('UNTIL is not a valid date');
  }
  // A bare date includes that whole day (RFC 5545 §3.3.10).
  if (match[4] === undefined) return { wall: midnight + DAY_MS - 1, isUtc: false };

  const [hour, minute, second] = [Number(match[4]), Number(match[5]), Number(match[6])];
  if (hour > 23 || minute > 59 || second > 60) throw new Error('UNTIL is not a valid date');
  return {
    wall: midnight + ((hour * 60 + minute) * 60 + second) * 1000,
    isUtc: match[7] === 'Z',
  };
}

/** Parse a rule, throwing an Error with a user-presentable reason if unsupported. */
export function parseRecurrenceRule(rrule: string): RecurrenceRule {
  // eslint-disable-next-line no-control-regex -- control characters are what is being rejected
  if (/[\u0000-\u001f\u007f]/.test(rrule)) throw new Error('it must be a single line');

  const parts = parseRruleParts(rrule);
  for (const key of parts.keys()) {
    if (!KNOWN_PARTS.has(key)) throw new Error(`${key.slice(0, 20)} is not supported`);
  }

  const freqValue = parts.get('FREQ')?.toUpperCase();
  if (!freqValue) throw new Error('missing FREQ');
  if (!FREQUENCIES.includes(freqValue)) throw new Error('invalid FREQ value');
  const freq = freqValue as Frequency;

  const interval = parts.has('INTERVAL') ? parseInteger('INTERVAL', parts.get('INTERVAL')!) : 1;
  if (interval < 1) throw new Error('INTERVAL must be at least 1');

  const count = parts.has('COUNT') ? parseInteger('COUNT', parts.get('COUNT')!) : null;
  if (count !== null && count < 1) throw new Error('COUNT must be at least 1');

  const byMonth = parseSignedList('BYMONTH', parts.get('BYMONTH'), 12);
  if (byMonth.some((m) => m < 0)) throw new Error('BYMONTH value is out of range');

  const wkstValue = parts.get('WKST')?.toUpperCase() ?? 'MO';
  const wkst = WEEKDAYS.indexOf(wkstValue as (typeof WEEKDAYS)[number]);
  if (wkst === -1) throw new Error('WKST is not a weekday');

  return {
    freq,
    interval,
    count,
    until: parseUntil(parts.get('UNTIL')),
    byDay: parseByDay(parts.get('BYDAY'), freq),
    byMonthDay: parseSignedList('BYMONTHDAY', parts.get('BYMONTHDAY'), 31),
    byMonth,
    bySetPos: parseSignedList('BYSETPOS', parts.get('BYSETPOS'), 366),
    wkst,
  };
}

// ─── Calendar arithmetic (days since the epoch) ─────────────────────

const dayOf = (year: number, month: number, day: number) => Date.UTC(year, month, day) / DAY_MS;

/** 0 = Monday … 6 = Sunday. Day 0 (1970-01-01) was a Thursday. */
export const weekdayOf = (day: number) => (((day + 3) % 7) + 7) % 7;

const partsOf = (day: number) => {
  const date = new Date(day * DAY_MS);
  return { year: date.getUTCFullYear(), month: date.getUTCMonth(), date: date.getUTCDate() };
};

/** Days in [first, last] matching BYDAY, where ordinals count within that span. */
function matchWeekdays(byDay: ByDay[], first: number, last: number): Set<number> {
  const days = new Set<number>();
  for (const { weekday, nth } of byDay) {
    const firstMatch = first + ((weekday - weekdayOf(first) + 7) % 7);
    if (nth === 0) {
      for (let day = firstMatch; day <= last; day += 7) days.add(day);
    } else if (nth > 0) {
      const day = firstMatch + (nth - 1) * 7;
      if (day <= last) days.add(day);
    } else {
      const lastMatch = last - ((weekdayOf(last) - weekday + 7) % 7);
      const day = lastMatch + (nth + 1) * 7;
      if (day >= first) days.add(day);
    }
  }
  return days;
}

/** The days of one month selected by BYMONTHDAY (negative counts from the end). */
function matchMonthDays(byMonthDay: number[], first: number, last: number): Set<number> {
  const days = new Set<number>();
  for (const n of byMonthDay) {
    const day = n > 0 ? first + n - 1 : last + n + 1;
    if (day >= first && day <= last) days.add(day);
  }
  return days;
}

const ascending = (days: Iterable<number>) => [...days].sort((a, b) => a - b);

/** Candidate days of the month `index` (years * 12 + month) for a MONTHLY/YEARLY rule. */
function daysInMonth(rule: RecurrenceRule, index: number, anchorDate: number): number[] {
  const year = Math.floor(index / 12);
  const month = index - year * 12;
  const first = dayOf(year, month, 1);
  const last = dayOf(year, month + 1, 1) - 1;

  if (rule.byDay.length === 0 && rule.byMonthDay.length === 0) {
    const day = first + anchorDate - 1;
    return day <= last ? [day] : [];
  }
  if (rule.byDay.length === 0) return ascending(matchMonthDays(rule.byMonthDay, first, last));

  const weekdays = matchWeekdays(rule.byDay, first, last);
  if (rule.byMonthDay.length === 0) return ascending(weekdays);
  const monthDays = matchMonthDays(rule.byMonthDay, first, last);
  return ascending([...weekdays].filter((day) => monthDays.has(day)));
}

function daysInYear(rule: RecurrenceRule, year: number, anchor: ReturnType<typeof partsOf>) {
  // Without BYMONTH, BYDAY positions count within the whole year.
  if (rule.byDay.length > 0 && rule.byMonth.length === 0) {
    const days = matchWeekdays(rule.byDay, dayOf(year, 0, 1), dayOf(year + 1, 0, 1) - 1);
    if (rule.byMonthDay.length === 0) return ascending(days);
    return ascending([...days].filter((day) => isMonthDay(rule.byMonthDay, day)));
  }

  let months = rule.byMonth.map((m) => m - 1);
  if (months.length === 0) {
    months = rule.byMonthDay.length > 0 ? Array.from({ length: 12 }, (_, m) => m) : [anchor.month];
  }
  return ascending(
    new Set(months.flatMap((month) => daysInMonth(rule, year * 12 + month, anchor.date))),
  );
}

function isMonthDay(byMonthDay: number[], day: number): boolean {
  const { year, month, date } = partsOf(day);
  const length = dayOf(year, month + 1, 1) - dayOf(year, month, 1);
  return byMonthDay.includes(date) || byMonthDay.includes(date - length - 1);
}

/** BYxxx filters that narrow a daily or weekly rule. */
function passesFilters(rule: RecurrenceRule, day: number): boolean {
  if (rule.byMonth.length > 0 && !rule.byMonth.includes(partsOf(day).month + 1)) return false;
  return rule.byMonthDay.length === 0 || isMonthDay(rule.byMonthDay, day);
}

function applySetPos(days: number[], bySetPos: number[]): number[] {
  if (bySetPos.length === 0) return days;
  const picked = new Set<number>();
  for (const pos of bySetPos) {
    const day = days[pos > 0 ? pos - 1 : days.length + pos];
    if (day !== undefined) picked.add(day);
  }
  return ascending(picked);
}

// ─── Expansion ──────────────────────────────────────────────────────

/** How each frequency divides the calendar into periods. */
function periodsFor(rule: RecurrenceRule, startDay: number) {
  const anchor = partsOf(startDay);
  const { interval } = rule;

  switch (rule.freq) {
    case 'DAILY': {
      const weekdays = new Set(rule.byDay.map((d) => d.weekday));
      return {
        indexOf: (day: number) => Math.floor((day - startDay) / interval),
        firstDay: (k: number) => startDay + k * interval,
        days: (k: number) => {
          const day = startDay + k * interval;
          if (weekdays.size > 0 && !weekdays.has(weekdayOf(day))) return [];
          return passesFilters(rule, day) ? [day] : [];
        },
      };
    }
    case 'WEEKLY': {
      const weekStart = startDay - ((weekdayOf(startDay) - rule.wkst + 7) % 7);
      const weekdays =
        rule.byDay.length > 0 ? rule.byDay.map((d) => d.weekday) : [weekdayOf(startDay)];
      const offsets = ascending(new Set(weekdays.map((w) => (w - rule.wkst + 7) % 7)));
      return {
        indexOf: (day: number) => Math.floor((day - weekStart) / (7 * interval)),
        firstDay: (k: number) => weekStart + k * 7 * interval,
        days: (k: number) =>
          offsets
            .map((offset) => weekStart + k * 7 * interval + offset)
            .filter((day) => passesFilters(rule, day)),
      };
    }
    case 'MONTHLY': {
      const base = anchor.year * 12 + anchor.month;
      return {
        indexOf: (day: number) => {
          const { year, month } = partsOf(day);
          return Math.floor((year * 12 + month - base) / interval);
        },
        firstDay: (k: number) => dayOf(anchor.year, anchor.month + k * interval, 1),
        days: (k: number) => {
          const index = base + k * interval;
          if (rule.byMonth.length > 0 && !rule.byMonth.includes((index % 12) + 1)) return [];
          return daysInMonth(rule, index, anchor.date);
        },
      };
    }
    case 'YEARLY':
      return {
        indexOf: (day: number) => Math.floor((partsOf(day).year - anchor.year) / interval),
        firstDay: (k: number) => dayOf(anchor.year + k * interval, 0, 1),
        days: (k: number) => daysInYear(rule, anchor.year + k * interval, anchor),
      };
  }
}

/**
 * Visit, in order, each calendar day in [fromDay, toDay] the rule falls on.
 *
 * A series has at most one occurrence per day, so the day identifies it; the time
 * of day always comes from the series start. Return `false` from `visit` to stop.
 */
export function forEachOccurrenceDay(
  rule: RecurrenceRule,
  start: Date,
  timezone: string,
  fromDay: number,
  toDay: number,
  visit: (day: number) => boolean | void,
): void {
  const startWall = toWall(start.getTime(), timezone);
  const startDay = wallDay(startWall);
  const timeOfDay = startWall - startDay * DAY_MS;

  let lastDay = toDay;
  if (rule.until) {
    const untilWall = rule.until.isUtc ? toWall(rule.until.wall, timezone) : rule.until.wall;
    const untilDay = wallDay(untilWall);
    // The final day only counts if the occurrence starts by UNTIL. Sub-second
    // precision is ignored: UNTIL cannot express it.
    const startsInTime = Math.floor(timeOfDay / 1000) * 1000 <= untilWall - untilDay * DAY_MS;
    lastDay = Math.min(lastDay, startsInTime ? untilDay : untilDay - 1);
  }
  if (lastDay < Math.max(fromDay, startDay)) return;

  const periods = periodsFor(rule, startDay);
  // COUNT has to be counted from the beginning; anything else can skip ahead.
  const canSkip = rule.count === null && fromDay > startDay;
  const firstPeriod = canSkip ? periods.indexOf(fromDay) : 0;
  let remaining = rule.count ?? Infinity;

  for (let step = 0; step < MAX_PERIODS; step++) {
    const k = firstPeriod + step;
    if (periods.firstDay(k) > lastDay) return;
    for (const day of applySetPos(periods.days(k), rule.bySetPos)) {
      if (day < startDay) continue;
      if (day > lastDay) return;
      if (day >= fromDay && visit(day) === false) return;
      if (--remaining === 0) return;
    }
  }
}

/** The instant at which the occurrence on `day` starts. */
export function occurrenceStart(start: Date, timezone: string, day: number): number {
  const startWall = toWall(start.getTime(), timezone);
  const timeOfDay = startWall - wallDay(startWall) * DAY_MS;
  // Whole seconds: occurrence dates are exchanged with clients and matched back.
  return fromWall(day * DAY_MS + Math.floor(timeOfDay / 1000) * 1000, timezone);
}

// ─── Rewriting ──────────────────────────────────────────────────────

/** `20260320T035959Z` */
export function formatUntil(ms: number): string {
  return new Date(ms)
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '');
}

/**
 * Move a rule by whole days to follow a series whose start moved by `dayDelta`.
 *
 * Returns null when the rule pins days in a way that has no single shifted
 * equivalent (several month days, say); the series then keeps its days.
 */
export function shiftRuleDays(
  rrule: string,
  start: Date,
  timezone: string,
  dayDelta: number,
): string | null {
  if (dayDelta === 0) return rrule;

  const rule = parseRecurrenceRule(rrule);
  const parts = parseRruleParts(rrule);
  const oldDay = wallDay(toWall(start.getTime(), timezone));
  const newDay = oldDay + dayDelta;

  if (rule.bySetPos.length > 0) return null;

  if (rule.freq === 'WEEKLY' && rule.byDay.length > 0) {
    const shift = ((dayDelta % 7) + 7) % 7;
    const weekdays = ascending(rule.byDay.map((d) => (d.weekday + shift) % 7));
    parts.set('BYDAY', weekdays.map((w) => WEEKDAYS[w]).join(','));
  } else if (rule.freq === 'MONTHLY' || rule.freq === 'YEARLY') {
    if (rule.byDay.length + rule.byMonthDay.length + rule.byMonth.length > 0) {
      const { year, month, date } = partsOf(newDay);
      const monthLength = dayOf(year, month + 1, 1) - dayOf(year, month, 1);

      if (rule.byDay.length === 1 && rule.byDay[0].nth !== 0 && rule.byMonthDay.length === 0) {
        if (rule.freq === 'YEARLY' && rule.byMonth.length === 0) return null;
        const nth = Math.ceil(date / 7);
        // "Last Friday" stays "last" when the new day is one too; there is no
        // reliable fifth weekday, so that also becomes "last".
        const isLast = date + 7 > monthLength;
        const useLast = isLast && (rule.byDay[0].nth < 0 || nth === 5);
        parts.set('BYDAY', `${useLast ? -1 : nth}${WEEKDAYS[weekdayOf(newDay)]}`);
      } else if (rule.byMonthDay.length === 1 && rule.byDay.length === 0) {
        parts.set('BYMONTHDAY', String(date));
      } else if (rule.byDay.length > 0 || rule.byMonthDay.length > 0) {
        return null;
      }

      if (rule.byMonth.length === 1 && rule.freq === 'YEARLY') {
        parts.set('BYMONTH', String(month + 1));
      } else if (rule.byMonth.length > 0 && partsOf(oldDay).month !== month) {
        return null;
      }
    }
  } else if (rule.freq === 'DAILY' && (rule.byDay.length > 0 || rule.byMonthDay.length > 0)) {
    return null;
  }

  if (rule.until) {
    // Keep the last occurrence: the end moves with the series.
    const untilWall = rule.until.isUtc ? toWall(rule.until.wall, timezone) : rule.until.wall;
    const shifted = fromWall(untilWall + dayDelta * DAY_MS, timezone);
    parts.set('UNTIL', formatUntil(shifted));
  }
  return buildRruleString(parts);
}

/** The rule cut off so that its last possible occurrence is before local day `day`. */
export function endRuleBefore(rrule: string, day: number, timezone: string): string {
  const parts = parseRruleParts(rrule);
  parts.delete('COUNT');
  parts.delete('UNTIL');
  // The end of the previous local day, not the second before the occurrence: a
  // later change to the series' time of day must not let the cut-off day back in.
  parts.set('UNTIL', formatUntil(dayStart(day, timezone) - 1000));
  return buildRruleString(parts);
}
