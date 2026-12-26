export class AppError extends Error {
  constructor(
    public statusCode: number,
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

/** Postgres SQLSTATE for `unique_violation`. */
const UNIQUE_VIOLATION = '23505';

/** Whether a query failed on a unique index, looking through Drizzle's error wrapper. */
export function isUniqueViolation(err: unknown): boolean {
  if (typeof err !== 'object' || !err) return false;
  if ('code' in err && err.code === UNIQUE_VIOLATION) return true;
  return err instanceof Error && err.cause !== undefined && isUniqueViolation(err.cause);
}
