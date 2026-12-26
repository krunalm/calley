import {
  buildRruleString,
  formatUntil,
  parseRecurrenceRule,
  parseRruleParts,
} from './recurrence-rule';
import { DAY_MS, offsetAt, toWall, wallDay } from './zoned-time';

/** One VEVENT: a standalone event, a series, or a single edited occurrence. */
export interface IcsEvent {
  uid: string;
  title: string;
  description: string | null;
  location: string | null;
  start: Date;
  end: Date;
  isAllDay: boolean;
  createdAt: Date;
  updatedAt: Date;
  rrule?: string | null;
  /** Start times of deleted occurrences. */
  exDates?: Date[];
  /** Set on an edited occurrence: the start it had in the series. */
  recurrenceId?: Date;
}

/** Years of DST rules to include for a series with no end. */
const TIMEZONE_HORIZON_YEARS = 10;

// ─── Text encoding ──────────────────────────────────────────────────

/**
 * Escape a text value for inclusion in an ICS file.
 * Per RFC 5545: backslash, semicolons, commas, and newlines must be escaped.
 *
 * A bare carriage return counts as a line break to every ICS parser, so it has
 * to be folded into the escape too — otherwise a title containing one splits
 * the SUMMARY property and everything after it is read as new iCalendar
 * content, letting a crafted title inject arbitrary properties into the
 * exported file.
 */
function escapeIcsText(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n');
}

/** Plain text of a stored description, which is sanitised HTML. */
function htmlToText(html: string): string {
  return html
    .replace(/<br\s*\/?>|<\/(p|li)>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .trim();
}

/**
 * Fold long lines for ICS output (max 75 octets per line, per RFC 5545 §3.1).
 *
 * The limit is octets, not characters, and a fold may not fall inside a
 * multi-octet character. Slicing by UTF-16 code unit satisfies neither: a title
 * of accented text or emoji produces lines well over 75 octets, and a fold
 * landing between the halves of a surrogate pair emits two lone surrogates,
 * which is not valid UTF-8 at all. Folding is therefore driven by the encoded
 * length of each code point.
 */
function foldIcsLine(line: string): string {
  const maxOctets = 75;
  const encoder = new TextEncoder();

  if (encoder.encode(line).length <= maxOctets) return line;

  const parts: string[] = [];
  let current = '';
  let currentOctets = 0;
  // Continuation lines are prefixed with a space, which itself costs an octet.
  let budget = maxOctets;

  for (const codePoint of line) {
    const size = encoder.encode(codePoint).length;

    if (currentOctets + size > budget) {
      parts.push(current);
      current = '';
      currentOctets = 0;
      budget = maxOctets - 1;
    }

    current += codePoint;
    currentOctets += size;
  }

  if (current) parts.push(current);

  const [first, ...continuations] = parts;
  return [first, ...continuations.map((part) => ' ' + part)].join('\r\n');
}

// ─── Dates ──────────────────────────────────────────────────────────

/** `20260320T140000Z` */
const utcStamp = (date: Date) => formatUntil(date.getTime());

/** `20260320T100000`, as clocks in `timezone` read. */
const localStamp = (date: Date, timezone: string) =>
  formatUntil(toWall(date.getTime(), timezone)).slice(0, -1);

const dateStamp = (day: number) => formatUntil(day * DAY_MS).slice(0, 8);

const localDate = (date: Date, timezone: string) =>
  dateStamp(wallDay(toWall(date.getTime(), timezone)));

/**
 * Exclusive end date of an all-day event (RFC 5545 §3.6.1).
 *
 * Two storage shapes are in use: a midnight end is already exclusive, while an
 * end-of-last-day (23:59:59) end needs the following date. Either way the event
 * covers at least the day it starts on.
 */
function exclusiveEndDate(event: IcsEvent, timezone: string): string {
  const firstDay = wallDay(toWall(event.start.getTime(), timezone));
  const endWall = toWall(event.end.getTime(), timezone);
  return dateStamp(Math.max(firstDay + 1, Math.ceil(endWall / DAY_MS)));
}

/** `+0530` */
function formatOffset(ms: number): string {
  const minutes = Math.round(Math.abs(ms) / 60_000);
  const hh = String(Math.floor(minutes / 60)).padStart(2, '0');
  const mm = String(minutes % 60).padStart(2, '0');
  return `${ms < 0 ? '-' : '+'}${hh}${mm}`;
}

/**
 * VTIMEZONE for the span a series covers. RFC 5545 requires one for every TZID
 * used, and Outlook rejects files without it. Each offset change is written out
 * explicitly rather than as a yearly rule, which stays correct where changes do
 * not follow one.
 */
function timezoneLines(timezone: string, from: number, to: number): string[] {
  const lines = ['BEGIN:VTIMEZONE', `TZID:${timezone}`];
  const observance = (at: number, before: number, after: number) => {
    const kind = after > before ? 'DAYLIGHT' : 'STANDARD';
    lines.push(
      `BEGIN:${kind}`,
      // The wall-clock time at which the change happens, on the old offset.
      `DTSTART:${formatUntil(at + before).slice(0, -1)}`,
      `TZOFFSETFROM:${formatOffset(before)}`,
      `TZOFFSETTO:${formatOffset(after)}`,
      `END:${kind}`,
    );
  };

  let offset = offsetAt(from, timezone);
  observance(from, offset, offset);

  for (let day = from; day < to; day += DAY_MS) {
    if (offsetAt(day + DAY_MS, timezone) === offset) continue;
    let [low, high] = [day, day + DAY_MS];
    while (high - low > 1000) {
      const middle = Math.floor((low + high) / 2000) * 1000;
      if (offsetAt(middle, timezone) === offset) low = middle;
      else high = middle;
    }
    const next = offsetAt(high, timezone);
    observance(high, offset, next);
    offset = next;
  }

  lines.push('END:VTIMEZONE');
  return lines;
}

// ─── Calendar ───────────────────────────────────────────────────────

function rruleLines(rrule: string, isAllDay: boolean, timezone: string): string[] {
  let until;
  try {
    // Throws on anything but a single, well-formed rule, so nothing a client once
    // stored can add lines of its own to the file.
    until = parseRecurrenceRule(rrule).until;
  } catch {
    return [];
  }
  const parts = parseRruleParts(rrule);
  if (isAllDay && until) {
    // UNTIL has to be the same value type as DTSTART.
    const wall = until.isUtc ? toWall(until.wall, timezone) : until.wall;
    parts.set('UNTIL', dateStamp(wallDay(wall)));
  }
  return [`RRULE:${buildRruleString(parts)}`];
}

function eventLines(event: IcsEvent, timezone: string, inZone: boolean): string[] {
  /** `NAME` + value in the form this event's dates take. */
  const property = (name: string, dates: Date[]) => {
    if (event.isAllDay) {
      return `${name};VALUE=DATE:${dates.map((d) => localDate(d, timezone)).join(',')}`;
    }
    // A recurring event has to name its zone or importers repeat it in UTC and it
    // drifts by an hour when the clocks change.
    if (inZone) {
      return `${name};TZID=${timezone}:${dates.map((d) => localStamp(d, timezone)).join(',')}`;
    }
    return `${name}:${dates.map(utcStamp).join(',')}`;
  };

  const lines = ['BEGIN:VEVENT', `UID:${event.uid}`, property('DTSTART', [event.start])];
  if (event.isAllDay) lines.push(`DTEND;VALUE=DATE:${exclusiveEndDate(event, timezone)}`);
  else lines.push(property('DTEND', [event.end]));

  lines.push(
    `DTSTAMP:${utcStamp(event.updatedAt)}`,
    `CREATED:${utcStamp(event.createdAt)}`,
    `LAST-MODIFIED:${utcStamp(event.updatedAt)}`,
    `SUMMARY:${escapeIcsText(event.title)}`,
  );
  if (event.description) {
    lines.push(`DESCRIPTION:${escapeIcsText(htmlToText(event.description))}`);
  }
  if (event.location) lines.push(`LOCATION:${escapeIcsText(event.location)}`);

  if (event.recurrenceId) lines.push(property('RECURRENCE-ID', [event.recurrenceId]));
  if (event.rrule) lines.push(...rruleLines(event.rrule, event.isAllDay, timezone));
  if (event.exDates?.length) lines.push(property('EXDATE', event.exDates));

  lines.push('STATUS:CONFIRMED', 'END:VEVENT');
  return lines;
}

/**
 * Build an iCalendar (RFC 5545) file. `events[0]` is the event being exported; for a
 * series the rest are its individually edited occurrences.
 */
export function buildIcs(events: IcsEvent[], timezone: string): string {
  const [main] = events;
  const inZone = !main.isAllDay && !!main.rrule && timezone !== 'UTC';

  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Calley//Calley Calendar//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
  ];
  if (inZone) {
    const from = main.start.getTime() - DAY_MS;
    lines.push(...timezoneLines(timezone, from, from + TIMEZONE_HORIZON_YEARS * 366 * DAY_MS));
  }
  for (const event of events) lines.push(...eventLines(event, timezone, inZone));
  lines.push('END:VCALENDAR');

  // Fold long lines and join with CRLF per RFC 5545
  return lines.map(foldIcsLine).join('\r\n') + '\r\n';
}
