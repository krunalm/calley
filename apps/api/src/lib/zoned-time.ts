/**
 * Conversions between UTC instants and wall-clock time in an IANA timezone.
 *
 * A "wall" value is a local date/time encoded as if it were UTC: 09:00 in New
 * York on March 10 is `Date.UTC(2026, 2, 10, 9)`. Calendar arithmetic (add a day,
 * find the weekday) is exact on wall values because they have no DST.
 *
 * Unlike date-fns-tz these helpers never consult the process timezone, so the
 * result does not depend on the machine the API runs on.
 */

export const DAY_MS = 24 * 60 * 60 * 1000;

const formatters = new Map<string, Intl.DateTimeFormat | null>();

/** Cached per zone: constructing a DateTimeFormat costs far more than using it. */
function getFormatter(timezone: string): Intl.DateTimeFormat | null {
  let formatter = formatters.get(timezone);
  if (formatter === undefined) {
    try {
      formatter = new Intl.DateTimeFormat('en-US', {
        timeZone: timezone,
        hourCycle: 'h23',
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        hour: 'numeric',
        minute: 'numeric',
        second: 'numeric',
      });
    } catch {
      // Unknown zone (tzdata changed under us): behave as UTC rather than fail.
      formatter = null;
    }
    formatters.set(timezone, formatter);
  }
  return formatter;
}

function isUtc(timezone: string): boolean {
  return timezone === 'UTC' || timezone === 'Etc/UTC';
}

/** Offset from UTC, in ms, in effect in `timezone` at the instant `ms`. */
export function offsetAt(ms: number, timezone: string): number {
  if (isUtc(timezone)) return 0;
  const formatter = getFormatter(timezone);
  if (!formatter) return 0;

  const field: Record<string, number> = {};
  for (const part of formatter.formatToParts(ms)) {
    if (part.type !== 'literal') field[part.type] = Number(part.value);
  }
  const wall = Date.UTC(
    field.year,
    field.month - 1,
    field.day,
    field.hour,
    field.minute,
    field.second,
  );
  return wall - Math.floor(ms / 1000) * 1000;
}

/** The wall-clock reading in `timezone` at the instant `ms`. */
export function toWall(ms: number, timezone: string): number {
  return ms + offsetAt(ms, timezone);
}

/**
 * The instant at which clocks in `timezone` read `wall`.
 *
 * Follows RFC 5545 §3.3.5 at DST changes: a repeated time means its first
 * occurrence, and a skipped time is read with the offset from before the gap
 * (02:30 on a spring-forward night becomes 03:30).
 */
export function fromWall(wall: number, timezone: string): number {
  if (isUtc(timezone)) return wall;

  // Offsets a day either side bracket any transition near this reading.
  const before = offsetAt(wall - DAY_MS, timezone);
  const after = offsetAt(wall + DAY_MS, timezone);
  if (before === after) return wall - before;

  if (offsetAt(wall - before, timezone) === before) return wall - before;
  if (offsetAt(wall - after, timezone) === after) return wall - after;
  return wall - before;
}

/** Days since the epoch of the calendar day a wall value falls on. */
export function wallDay(wall: number): number {
  return Math.floor(wall / DAY_MS);
}

/** Calendar day (days since the epoch) in `timezone` at the instant `ms`. */
export function localDay(ms: number, timezone: string): number {
  return wallDay(toWall(ms, timezone));
}

/** The instant at which the calendar day `day` begins in `timezone`. */
export function dayStart(day: number, timezone: string): number {
  return fromWall(day * DAY_MS, timezone);
}

/** Shift an instant by whole calendar days, keeping its local time of day. */
export function addLocalDays(ms: number, days: number, timezone: string): number {
  if (days === 0) return ms;
  return fromWall(toWall(ms, timezone) + days * DAY_MS, timezone);
}
