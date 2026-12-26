const DEFAULT_SECONDS = 30;

/**
 * Read `DB_QUERY_TIMEOUT` in seconds.
 *
 * The example env files used to say `30000`, i.e. milliseconds, which read as seconds
 * is an 8-hour timeout. Nobody means a timeout of 1000 s or more, so such values are
 * taken as milliseconds. `0` keeps its PostgreSQL meaning of "no limit".
 */
export function parseQueryTimeout(raw: string | undefined): number {
  const value = raw?.trim() ? Number(raw) : NaN;
  if (!Number.isFinite(value) || value < 0) return DEFAULT_SECONDS;
  return value >= 1000 ? Math.round(value / 1000) : value;
}
