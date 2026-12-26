import { toast } from 'sonner';

export const API_URL: string = import.meta.env.VITE_API_URL || 'http://localhost:4000';

// Inject dns-prefetch for the API origin at runtime so it works in all environments
try {
  const apiOrigin = new URL(API_URL).origin;
  const link = document.createElement('link');
  link.rel = 'dns-prefetch';
  link.href = apiOrigin;
  document.head.appendChild(link);
} catch {
  // Ignore if URL is invalid
}

/**
 * Read the CSRF token from the `csrf_token` cookie.
 *
 * The cookie is set by the backend with `HttpOnly: false` so that frontend
 * JavaScript can read it. The value is sent as the `X-CSRF-Token` header
 * on all state-changing requests (POST, PATCH, DELETE) to implement
 * double-submit cookie CSRF protection (spec §4.7).
 */
function getCsrfTokenFromCookie(): string | null {
  const match = document.cookie.match(/(?:^|;\s*)csrf_token=([^;]*)/);
  return match ? decodeURIComponent(match[1]) : null;
}

/**
 * Structured API error from the backend.
 */
export class ApiError extends Error {
  constructor(
    public status: number,
    public error: { code: string; message: string; details?: unknown },
  ) {
    super(error.message);
    this.name = 'ApiError';
  }
}

/**
 * Endpoints reached without a session, where a 401 can only mean "those
 * credentials were wrong".
 *
 * The caller renders the error inline on its own form, so the global
 * session-expiry redirect must stay out of the way — otherwise a mistyped
 * password bounces the user to /login with a misleading message.
 */
const PRE_SESSION_PATHS = [
  '/auth/login',
  '/auth/signup',
  '/auth/forgot-password',
  '/auth/reset-password',
];

/**
 * Error code the backend uses when a 401 rejects a supplied credential rather
 * than reporting an expired session. Authenticated endpoints that verify a
 * password (change password) can return either, so the body decides.
 */
export const INVALID_CREDENTIALS = 'INVALID_CREDENTIALS';

/**
 * True when an error reports that a credential the user supplied was rejected,
 * rather than that their session has expired. Both arrive as a 401.
 */
export function isInvalidCredentials(err: unknown): boolean {
  return err instanceof ApiError && err.error?.code === INVALID_CREDENTIALS;
}

function isPreSessionPath(path: string): boolean {
  return PRE_SESSION_PATHS.includes(path.split('?')[0]);
}

/**
 * Whether a 401 rejects the credential the user just typed, as opposed to
 * reporting that their session has gone. Reads a clone so the caller can still
 * consume the original body.
 */
async function isCredentialRejection(res: Response, path: string): Promise<boolean> {
  if (isPreSessionPath(path)) return true;

  try {
    const body = (await res.clone().json()) as { error?: { code?: string } };
    return body?.error?.code === INVALID_CREDENTIALS;
  } catch {
    return false;
  }
}

let isSigningOut = false;

/**
 * Announce that the session is about to be ended on purpose. The server then turns away
 * whatever is still under way, which must not be reported as an expired session.
 */
export function setSigningOut(value: boolean): void {
  isSigningOut = value;
}

// The Back button can bring back a page as it was, with the data of whoever signed out
window.addEventListener('pageshow', (event) => {
  if (event.persisted && isSigningOut) window.location.reload();
});

/**
 * Send the user to the login page because their session is gone. The reason travels in
 * the URL, since a toast would vanish with this page.
 */
function handleExpiredSession(): void {
  if (isSigningOut) return;
  window.location.href = '/login?error=session_expired';
}

/**
 * Check quietly whether the session still exists, and leave if it does not. For
 * callers such as the event stream, which cannot see why the server refused them.
 */
export async function verifySession(): Promise<void> {
  try {
    const res = await fetch(`${API_URL}/auth/me`, { credentials: 'include' });
    if (res.status === 401) handleExpiredSession();
  } catch {
    // Offline or unreachable: says nothing about the session.
  }
}

/**
 * API client wrapping fetch with:
 * - Base URL from environment
 * - Credentials: include (for session cookies)
 * - Auto-attach CSRF token header on state-changing requests
 * - Auto-parse JSON responses
 * - Error handling (throw on non-2xx, extract error body)
 * - 401 handling → redirect to login, unless the 401 rejects a supplied credential
 * - 429 handling → show rate limit warning toast with Retry-After
 */
class ApiClient {
  private async request<T>(path: string, options?: RequestInit): Promise<T> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...((options?.headers as Record<string, string>) ?? {}),
    };

    // Attach CSRF token on state-changing requests
    const method = options?.method?.toUpperCase() ?? 'GET';
    if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
      const csrfToken = getCsrfTokenFromCookie();
      if (csrfToken) {
        headers['X-CSRF-Token'] = csrfToken;
      }
    }

    // Guard against offline requests — fail fast with a descriptive error
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      toast.error('You are offline. Please check your connection.');
      throw new ApiError(0, {
        code: 'NETWORK_OFFLINE',
        message: 'No internet connection',
      });
    }

    let res: Response;
    try {
      res = await fetch(`${API_URL}${path}`, {
        credentials: 'include',
        ...options,
        headers,
      });
    } catch (err) {
      // Network error (e.g. ERR_NETWORK, DNS failure, CORS preflight fail)
      toast.error('Network error. Please check your connection and try again.');
      throw new ApiError(0, {
        code: 'NETWORK_ERROR',
        message: err instanceof Error ? err.message : 'Network request failed',
      });
    }

    if (res.status === 401 && !(await isCredentialRejection(res, path))) {
      handleExpiredSession();
      throw new ApiError(401, { code: 'UNAUTHORIZED', message: 'Session expired' });
    }

    // Rate limit — show a warning toast with Retry-After info
    if (res.status === 429) {
      const retryAfter = res.headers.get('Retry-After');
      const seconds = retryAfter !== null ? parseInt(retryAfter, 10) : undefined;
      const hasSeconds = seconds !== undefined && !isNaN(seconds);
      const message = hasSeconds
        ? `Too many requests. Please try again in ${seconds} seconds.`
        : 'Too many requests. Please try again later.';
      toast.warning(message);
      const body = await res.json().catch(() => ({
        error: { code: 'RATE_LIMITED', message },
      }));
      throw new ApiError(429, body.error);
    }

    if (!res.ok) {
      const body = await res.json().catch(() => ({
        error: { code: 'UNKNOWN', message: 'An unexpected error occurred' },
      }));
      throw new ApiError(res.status, body.error);
    }

    if (res.status === 204) return undefined as T;
    return res.json();
  }

  get<T>(path: string): Promise<T> {
    return this.request<T>(path);
  }

  post<T>(path: string, body?: unknown): Promise<T> {
    return this.request<T>(path, {
      method: 'POST',
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  }

  patch<T>(path: string, body: unknown): Promise<T> {
    return this.request<T>(path, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  }

  delete<T>(path: string, body?: unknown): Promise<T> {
    return this.request<T>(path, {
      method: 'DELETE',
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  }
}

export const apiClient = new ApiClient();
