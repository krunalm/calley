import { generateCodeVerifier, generateState } from 'arctic';
import { Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';

import {
  changePasswordSchema,
  cuid2Schema,
  deleteAccountSchema,
  forgotPasswordSchema,
  loginSchema,
  resetPasswordSchema,
  signupSchema,
  timezoneSchema,
  updateProfileSchema,
} from '@calley/shared';

import { getClientIp } from '../lib/client-ip';
import { clearCsrfCookie, generateCsrfToken, setCsrfCookie } from '../lib/csrf';
import { AppError } from '../lib/errors';
import { logger } from '../lib/logger';
import { lucia } from '../lib/lucia';
import {
  githubOAuth,
  googleOAuth,
  isGithubOAuthConfigured,
  isGoogleOAuthConfigured,
} from '../lib/oauth';
import { authMiddleware, validateSessionWithIdlePolicy } from '../middleware/auth.middleware';
import { doubleSubmitCsrf } from '../middleware/csrf.middleware';
import { rateLimit } from '../middleware/rate-limit.middleware';
import { validate } from '../middleware/validate.middleware';
import { authService } from '../services/auth.service';

import type { AppVariables } from '../types/hono';
import type {
  ChangePasswordInput,
  DeleteAccountInput,
  ForgotPasswordInput,
  LoginInput,
  ResetPasswordInput,
  SignupInput,
  UpdateProfileInput,
} from '@calley/shared';
import type { Context } from 'hono';

const emptySchema = z.object({});
const oauthAccountIdParamSchema = z.object({ id: cuid2Schema });

const auth = new Hono<{ Variables: AppVariables }>();

// ─── Helpers ──────────────────────────────────────────────────────────

/**
 * Client IP recorded against sessions and audit entries.
 *
 * Delegates to the shared resolver so forwarded headers are only honoured
 * behind a configured proxy — otherwise any caller could stamp an arbitrary
 * address onto another user's audit trail.
 */
function getIpAddress(c: Context): string | null {
  return getClientIp(c);
}

// ─── Public Routes (no auth required) ──────────────────────────────────

auth.post(
  '/auth/signup',
  rateLimit({ limit: 3, windowSeconds: 3600, keyPrefix: 'auth:signup', failClosed: true }),
  doubleSubmitCsrf,
  validate('json', signupSchema),
  async (c) => {
    const data = c.get('validatedBody') as SignupInput;
    const userAgent = c.req.header('user-agent') ?? null;
    const ipAddress = getIpAddress(c);

    const { user, cookie } = await authService.signup(data, { userAgent, ipAddress });

    // Set session cookie
    c.header('Set-Cookie', cookie.serialize(), { append: true });

    // Set CSRF cookie for subsequent requests
    const csrfToken = generateCsrfToken();
    setCsrfCookie(c, csrfToken);

    return c.json(user, 201);
  },
);

auth.post(
  '/auth/login',
  rateLimit({ limit: 5, windowSeconds: 900, keyPrefix: 'auth:login', failClosed: true }),
  doubleSubmitCsrf,
  validate('json', loginSchema),
  async (c) => {
    const data = c.get('validatedBody') as LoginInput;
    const userAgent = c.req.header('user-agent') ?? null;
    const ipAddress = getIpAddress(c);

    const { user, cookie } = await authService.login(data, { userAgent, ipAddress });

    // Set session cookie
    c.header('Set-Cookie', cookie.serialize(), { append: true });

    // Set CSRF cookie for subsequent requests
    const csrfToken = generateCsrfToken();
    setCsrfCookie(c, csrfToken);

    return c.json(user);
  },
);

auth.post(
  '/auth/forgot-password',
  rateLimit({ limit: 3, windowSeconds: 3600, keyPrefix: 'auth:forgot-password', failClosed: true }),
  doubleSubmitCsrf,
  validate('json', forgotPasswordSchema),
  async (c) => {
    const data = c.get('validatedBody') as ForgotPasswordInput;
    await authService.forgotPassword(data);

    // Always return the same response to prevent email enumeration
    return c.json({ message: 'If that email is registered, we sent a password reset link.' });
  },
);

auth.post(
  '/auth/reset-password',
  rateLimit({ limit: 5, windowSeconds: 3600, keyPrefix: 'auth:reset-password', failClosed: true }),
  doubleSubmitCsrf,
  validate('json', resetPasswordSchema),
  async (c) => {
    const data = c.get('validatedBody') as ResetPasswordInput;
    await authService.resetPassword(data);
    return c.json({ message: 'Password has been reset. Please log in with your new password.' });
  },
);

// ─── Authenticated Routes ──────────────────────────────────────────────

auth.post(
  '/auth/logout',
  authMiddleware,
  doubleSubmitCsrf,
  validate('query', emptySchema),
  async (c) => {
    const session = c.get('session')!;
    const userId = c.get('userId')!;
    const userAgent = c.req.header('user-agent') ?? null;
    const ipAddress = getIpAddress(c);

    const { cookie } = await authService.logout(session.id, userId, { userAgent, ipAddress });

    c.header('Set-Cookie', cookie.serialize(), { append: true });

    // Clear the CSRF cookie on logout
    clearCsrfCookie(c);

    return c.body(null, 204);
  },
);

auth.get('/auth/me', authMiddleware, validate('query', emptySchema), async (c) => {
  const userId = c.get('userId')!;
  const user = await authService.getMe(userId);
  return c.json(user);
});

auth.patch(
  '/auth/me',
  authMiddleware,
  doubleSubmitCsrf,
  validate('json', updateProfileSchema),
  async (c) => {
    const userId = c.get('userId')!;
    const data = c.get('validatedBody') as UpdateProfileInput;
    const user = await authService.updateProfile(userId, data);
    return c.json(user);
  },
);

/**
 * These two check the password of a session that is already signed in, so a stolen
 * session could otherwise be used to guess it without the login limits applying.
 */
const passwordCheckLimit = (keyPrefix: string) =>
  rateLimit({
    limit: 5,
    windowSeconds: 900,
    keyPrefix,
    failClosed: true,
    keyFn: (c) => c.get('userId'),
  });

auth.patch(
  '/auth/me/password',
  authMiddleware,
  passwordCheckLimit('auth:change-password'),
  doubleSubmitCsrf,
  validate('json', changePasswordSchema),
  async (c) => {
    const userId = c.get('userId')!;
    const session = c.get('session')!;
    const data = c.get('validatedBody') as ChangePasswordInput;
    const userAgent = c.req.header('user-agent') ?? null;
    const ipAddress = getIpAddress(c);

    await authService.changePassword(userId, session.id, data, { userAgent, ipAddress });
    return c.json({ message: 'Password changed successfully' });
  },
);

auth.delete(
  '/auth/me',
  authMiddleware,
  passwordCheckLimit('auth:delete-account'),
  doubleSubmitCsrf,
  validate('json', deleteAccountSchema),
  async (c) => {
    const userId = c.get('userId')!;
    const data = c.get('validatedBody') as DeleteAccountInput;
    const userAgent = c.req.header('user-agent') ?? null;
    const ipAddress = getIpAddress(c);

    await authService.deleteAccount(userId, data, {
      userAgent,
      ipAddress,
      sessionCreatedAt: c.get('session')?.createdAt,
    });

    const blankCookie = lucia.createBlankSessionCookie();
    c.header('Set-Cookie', blankCookie.serialize(), { append: true });

    // Clear the CSRF cookie
    clearCsrfCookie(c);

    return c.body(null, 204);
  },
);

// ─── Session Management (§1.8) ──────────────────────────────────────

/**
 * GET /auth/sessions — List all active sessions for the current user.
 * Returns session info with a `isCurrent` flag for the active session.
 */
auth.get('/auth/sessions', authMiddleware, async (c) => {
  const userId = c.get('userId')!;
  const session = c.get('session')!;

  const sessions = await authService.listSessions(userId, session.id);
  return c.json(sessions);
});

/**
 * DELETE /auth/sessions/:id — Revoke a specific session.
 * Cannot revoke the current session (use logout instead).
 */
auth.delete('/auth/sessions/:id', authMiddleware, doubleSubmitCsrf, async (c) => {
  const userId = c.get('userId')!;
  const session = c.get('session')!;
  const targetSessionId = c.req.param('id');

  await authService.revokeSession(userId, session.id, targetSessionId);
  return c.body(null, 204);
});

/**
 * DELETE /auth/sessions — Revoke all sessions except the current one.
 */
auth.delete('/auth/sessions', authMiddleware, doubleSubmitCsrf, async (c) => {
  const userId = c.get('userId')!;
  const session = c.get('session')!;

  const result = await authService.revokeAllOtherSessions(userId, session.id);
  return c.json({
    message: `Revoked ${result.revokedCount} session(s)`,
    revokedCount: result.revokedCount,
  });
});

// ─── OAuth Account Management ─────────────────────────────────────────

/**
 * GET /auth/oauth/accounts — List linked OAuth accounts for the current user.
 */
auth.get(
  '/auth/oauth/accounts',
  rateLimit({ limit: 30, windowSeconds: 60, keyPrefix: 'auth:oauth:accounts' }),
  authMiddleware,
  async (c) => {
    const userId = c.get('userId')!;
    const accounts = await authService.listOAuthAccounts(userId);
    return c.json(accounts);
  },
);

/**
 * DELETE /auth/oauth/accounts/:id — Unlink an OAuth account.
 * User must have a password set to avoid being locked out.
 */
auth.delete(
  '/auth/oauth/accounts/:id',
  rateLimit({ limit: 10, windowSeconds: 60, keyPrefix: 'auth:oauth:accounts:unlink' }),
  authMiddleware,
  doubleSubmitCsrf,
  validate('param', oauthAccountIdParamSchema),
  async (c) => {
    const userId = c.get('userId')!;
    const { id } = c.get('validatedParam') as { id: string };
    await authService.unlinkOAuthAccount(userId, id);
    return c.body(null, 204);
  },
);

// ─── OAuth Constants & Schemas ────────────────────────────────────────

const OAUTH_STATE_COOKIE_MAX_AGE = 10 * 60; // 10 minutes
const FRONTEND_URL = process.env.CORS_ORIGIN || 'http://localhost:5173';

/**
 * Query parameters of an OAuth callback: `code` and `state` on success, `error` and
 * `state` when the user declines. The browser is navigating here, so anything unusable
 * has to end in a redirect rather than a JSON validation error.
 */
const oauthCallbackQuerySchema = z.object({
  code: z.string().max(2048).optional(),
  state: z.string().max(512).optional(),
  error: z.string().max(512).optional(),
});

const oauthStartQuerySchema = z.object({ timezone: timezoneSchema.optional().catch(undefined) });

/**
 * Path to scope the OAuth state and PKCE cookies to, derived from the request
 * that is setting them.
 *
 * The API answers on several base paths (`/api/v1`, `/v1`, and the root), and a
 * cookie only travels back to request paths at or below its own `Path` — so a
 * fixed `/auth/oauth` is never sent to `/api/v1/auth/oauth/<provider>/callback`.
 * The callback would then see no stored state, treat it as a mismatch, and
 * reject every sign-in. Since the documented redirect URIs use the `/api/v1`
 * prefix, that is the configuration it would break.
 *
 * Deriving the path keeps the cookies as narrowly scoped as they were while
 * following whichever base path the flow actually started on.
 */
function oauthCookiePath(c: Context): string {
  const marker = '/auth/oauth';
  const index = c.req.path.indexOf(marker);
  return index === -1 ? marker : c.req.path.slice(0, index + marker.length);
}

function setOAuthCookie(c: Context, name: string, value: string): void {
  setCookie(c, name, value, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'Lax',
    path: oauthCookiePath(c),
    maxAge: OAUTH_STATE_COOKIE_MAX_AGE,
  });
}

// ─── Provider profiles ────────────────────────────────────────────────

/** Normalized OAuth identity shared by the login and link flows. */
interface OAuthIdentity {
  providerAccountId: string;
  /** Only ever a provider-verified email; null when none is available. */
  email: string | null;
  name: string;
  avatarUrl: string | null;
}

/**
 * Fetch the Google profile for an access token.
 * Only a Google-verified email is used — an unverified one proves nothing about
 * address ownership and must never drive account linking.
 */
async function fetchGoogleProfile(accessToken: string): Promise<OAuthIdentity | null> {
  const response = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
    headers: { Authorization: `Bearer ${accessToken}` },
  });

  if (!response.ok) {
    logger.error({ status: response.status }, 'Google OAuth: failed to fetch user profile');
    return null;
  }

  const googleProfile = (await response.json()) as {
    sub: string;
    email?: string;
    email_verified?: boolean;
    name?: string;
    picture?: string;
  };

  const email = googleProfile.email_verified ? (googleProfile.email ?? null) : null;

  return {
    providerAccountId: googleProfile.sub,
    email,
    name: googleProfile.name || '',
    avatarUrl: googleProfile.picture || null,
  };
}

/**
 * Fetch the GitHub profile (user + verified emails) for an access token.
 * GitHub's `user:email` scope exposes the address list; only a verified email
 * is used, preferring the primary one.
 */
async function fetchGithubProfile(accessToken: string): Promise<OAuthIdentity | null> {
  const headers = {
    Authorization: `Bearer ${accessToken}`,
    Accept: 'application/vnd.github+json',
    'User-Agent': 'Calley-App',
  };

  const [userResponse, emailsResponse] = await Promise.all([
    fetch('https://api.github.com/user', { headers }),
    fetch('https://api.github.com/user/emails', { headers }),
  ]);

  if (!userResponse.ok) {
    logger.error({ status: userResponse.status }, 'GitHub OAuth: failed to fetch user profile');
    return null;
  }

  const githubUser = (await userResponse.json()) as {
    id: number;
    login: string;
    name: string | null;
    avatar_url: string;
  };

  let email: string | null = null;
  if (emailsResponse.ok) {
    const emails = (await emailsResponse.json()) as Array<{
      email: string;
      primary: boolean;
      verified: boolean;
    }>;

    const primaryEmail = emails.find((e) => e.primary && e.verified);
    const verifiedEmail = primaryEmail || emails.find((e) => e.verified);
    email = verifiedEmail?.email ?? null;
  }

  return {
    providerAccountId: String(githubUser.id),
    email,
    name: githubUser.name || githubUser.login,
    avatarUrl: githubUser.avatar_url || null,
  };
}

/**
 * Resolve the signed-in user for an OAuth *link* callback, or redirect to
 * the login page when there is no usable session. Linking is only ever
 * performed for a live session — the account being linked into must belong to
 * whoever is holding the browser.
 */
async function requireLinkSession(c: Context): Promise<{ userId: string } | null> {
  const sessionId = getCookie(c, lucia.sessionCookieName);
  if (!sessionId) return null;

  const validated = await validateSessionWithIdlePolicy(sessionId);
  if (!validated || validated.idleExpired) {
    const blankCookie = lucia.createBlankSessionCookie();
    c.header('Set-Cookie', blankCookie.serialize(), { append: true });
    return null;
  }

  if (validated.session.fresh) {
    const sessionCookie = lucia.createSessionCookie(validated.session.id);
    c.header('Set-Cookie', sessionCookie.serialize(), { append: true });
  }

  return { userId: validated.user.id };
}

// ─── OAuth flows ──────────────────────────────────────────────────────

type OAuthProvider = 'google' | 'github';
type OAuthFlow = 'login' | 'link';

interface ProviderConfig {
  label: string;
  isConfigured: boolean;
  /** Whether the provider's flow carries a PKCE code verifier. */
  usesPkce: boolean;
  authorizationUrl(state: string, codeVerifier: string): URL;
  fetchIdentity(code: string, codeVerifier: string): Promise<OAuthIdentity | null>;
}

const OAUTH_PROVIDERS: Record<OAuthProvider, ProviderConfig> = {
  google: {
    label: 'Google',
    isConfigured: isGoogleOAuthConfigured,
    usesPkce: true,
    authorizationUrl: (state, codeVerifier) =>
      googleOAuth.createAuthorizationURL(state, codeVerifier, ['openid', 'profile', 'email']),
    fetchIdentity: async (code, codeVerifier) => {
      const tokens = await googleOAuth.validateAuthorizationCode(code, codeVerifier);
      return fetchGoogleProfile(tokens.accessToken());
    },
  },
  github: {
    label: 'GitHub',
    isConfigured: isGithubOAuthConfigured,
    usesPkce: false,
    authorizationUrl: (state) => githubOAuth.createAuthorizationURL(state, ['user:email']),
    fetchIdentity: async (code) => {
      const tokens = await githubOAuth.validateAuthorizationCode(code);
      return fetchGithubProfile(tokens.accessToken());
    },
  },
};

/**
 * Login and linking share one callback, so deployments register a single redirect URI.
 * Each keeps its own cookies; the callback tells them apart by which stored state the
 * provider handed back.
 */
const stateCookie = (provider: OAuthProvider, flow: OAuthFlow) =>
  `${provider}_${flow === 'login' ? 'oauth' : 'link'}_state`;
const verifierCookie = (provider: OAuthProvider, flow: OAuthFlow) =>
  `${provider}_${flow === 'login' ? 'oauth' : 'link'}_code_verifier`;
const TIMEZONE_COOKIE = 'oauth_timezone';

function startOAuth(c: Context, provider: OAuthProvider, flow: OAuthFlow) {
  const config = OAUTH_PROVIDERS[provider];
  if (!config.isConfigured) {
    throw new AppError(503, 'INTERNAL_ERROR', `${config.label} login is not configured`);
  }

  const state = generateState();
  const codeVerifier = config.usesPkce ? generateCodeVerifier() : '';

  setOAuthCookie(c, stateCookie(provider, flow), state);
  if (config.usesPkce) setOAuthCookie(c, verifierCookie(provider, flow), codeVerifier);

  return c.redirect(config.authorizationUrl(state, codeVerifier).toString());
}

/** Settings page that link callbacks redirect back to. */
const PROFILE_SETTINGS_URL = `${FRONTEND_URL}/settings/profile`;

/** Where the login callbacks send the browser when a provider fails. */
function oauthLoginErrorRedirect(err: AppError): string {
  // A password-signup account with this email exists: tell the user instead of
  // silently linking into a possibly hijacked account.
  if (err.code === 'CONFLICT') return `${FRONTEND_URL}/login?error=oauth_email_exists`;
  if (err.code === 'VALIDATION_ERROR') return `${FRONTEND_URL}/login?error=oauth_no_email`;
  return `${FRONTEND_URL}/login?error=oauth_failed`;
}

/**
 * Handles the provider's redirect back, for login and for linking.
 *
 * CSRF: Standard double-submit CSRF is not used here because OAuth callbacks are
 * browser-initiated redirects from the provider (no custom headers possible).
 * Instead, CSRF is mitigated via the `state` parameter — a cryptographically random
 * value generated by `generateState()`, stored in an HttpOnly SameSite=Lax cookie,
 * and verified against the query parameter returned by the provider. This is the
 * OAuth 2.0-standard CSRF protection mechanism (RFC 6749 §10.12).
 */
async function finishOAuth(c: Context, provider: OAuthProvider) {
  const { label, usesPkce, fetchIdentity } = OAUTH_PROVIDERS[provider];
  const { code, state } = c.get('validatedQuery') as z.infer<typeof oauthCallbackQuerySchema>;
  const timezone = timezoneSchema.safeParse(getCookie(c, TIMEZONE_COOKIE)).data;

  const attempts = (['login', 'link'] as const).map((flow) => ({
    flow,
    state: getCookie(c, stateCookie(provider, flow)),
    codeVerifier: getCookie(c, verifierCookie(provider, flow)) ?? '',
  }));
  const attempt = attempts.find((a) => a.state !== undefined && a.state === state);

  // A state is good for one callback, whatever comes of it. Only this attempt's cookies
  // go: the other flow may still be open in another tab.
  if (attempt) {
    const path = oauthCookiePath(c);
    deleteCookie(c, stateCookie(provider, attempt.flow), { path });
    if (usesPkce) deleteCookie(c, verifierCookie(provider, attempt.flow), { path });
    deleteCookie(c, TIMEZONE_COOKIE, { path });
  }

  if (!attempt) {
    logger.warn({ provider }, 'OAuth: state mismatch');
    // With no login pending, this was a link attempt started from Settings.
    const wasLinking = !attempts[0].state && attempts[1].state;
    return c.redirect(
      wasLinking
        ? `${PROFILE_SETTINGS_URL}?oauth=failed`
        : `${FRONTEND_URL}/login?error=oauth_failed`,
    );
  }

  const failed =
    attempt.flow === 'link'
      ? `${PROFILE_SETTINGS_URL}?oauth=failed`
      : `${FRONTEND_URL}/login?error=oauth_failed`;

  // The user declined, or the provider reported an error.
  if (!code || (usesPkce && !attempt.codeVerifier)) return c.redirect(failed);

  // Linking attaches the identity to whoever is holding the browser, so it needs a
  // live session before the code is spent.
  const linkSession = attempt.flow === 'link' ? await requireLinkSession(c) : null;
  if (attempt.flow === 'link' && !linkSession) {
    return c.redirect(`${FRONTEND_URL}/login?error=oauth_link_failed`);
  }

  try {
    const identity = await fetchIdentity(code, attempt.codeVerifier);
    if (!identity) return c.redirect(failed);

    if (linkSession) {
      if (!identity.email) return c.redirect(`${PROFILE_SETTINGS_URL}?oauth=no_email`);
      await authService.linkOAuthAccount(linkSession.userId, provider, {
        ...identity,
        email: identity.email,
      });
      return c.redirect(`${PROFILE_SETTINGS_URL}?oauth=linked`);
    }

    const { cookie } = await authService.handleOAuthCallback(
      provider,
      identity,
      { userAgent: c.req.header('user-agent') ?? null, ipAddress: getIpAddress(c) },
      timezone,
    );

    c.header('Set-Cookie', cookie.serialize(), { append: true });
    setCsrfCookie(c, generateCsrfToken());
    return c.redirect(`${FRONTEND_URL}/calendar`);
  } catch (err) {
    if (err instanceof AppError) {
      logger.warn({ provider, code: err.code, message: err.message }, 'OAuth: handled error');
      return c.redirect(
        linkSession ? `${PROFILE_SETTINGS_URL}?oauth=link_failed` : oauthLoginErrorRedirect(err),
      );
    }
    logger.error({ err, provider }, `${label} OAuth: unexpected error during callback`);
    return c.redirect(failed);
  }
}

for (const provider of ['google', 'github'] as const) {
  const limit = (suffix: string) =>
    rateLimit({ limit: 10, windowSeconds: 900, keyPrefix: `auth:oauth:${provider}${suffix}` });

  /**
   * GET /auth/oauth/:provider — start signing in. `?timezone=` seeds the profile of an
   * account created by this sign-in.
   */
  auth.get(
    `/auth/oauth/${provider}`,
    limit(''),
    validate('query', oauthStartQuerySchema),
    async (c) => {
      const { timezone } = c.get('validatedQuery') as z.infer<typeof oauthStartQuerySchema>;
      if (timezone) setOAuthCookie(c, TIMEZONE_COOKIE, timezone);
      return startOAuth(c, provider, 'login');
    },
  );

  /**
   * GET /auth/oauth/:provider/link — attach the provider to the signed-in account
   * (Settings → Profile → Linked accounts). Never creates or merges accounts.
   */
  auth.get(`/auth/oauth/${provider}/link`, limit(':link'), authMiddleware, async (c) =>
    startOAuth(c, provider, 'link'),
  );

  auth.get(
    `/auth/oauth/${provider}/callback`,
    limit(':cb'),
    validate('query', oauthCallbackQuerySchema),
    async (c) => finishOAuth(c, provider),
  );
}

export default auth;
