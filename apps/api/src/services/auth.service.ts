import { createHash, randomBytes } from 'node:crypto';

import argon2 from 'argon2';
import { and, asc, eq, gte, isNull, ne, sql } from 'drizzle-orm';

import { DEFAULT_CATEGORY_COLOR } from '@calley/shared';

import { db } from '../db';
import {
  calendarCategories,
  oauthAccounts,
  passwordResetTokens,
  sessions,
  users,
} from '../db/schema';
import { accountLockoutEmail } from '../emails/account-lockout';
import { passwordResetEmail } from '../emails/password-reset';
import { sendEmail } from '../lib/email';
import { AppError, isUniqueViolation } from '../lib/errors';
import { logger } from '../lib/logger';
import { lucia } from '../lib/lucia';
import { auditService } from './audit.service';
import { sseService } from './sse.service';

import type {
  ChangePasswordInput,
  DeleteAccountInput,
  ForgotPasswordInput,
  LoginInput,
  ResetPasswordInput,
  SignupInput,
  UpdateProfileInput,
} from '@calley/shared';
import type { Cookie } from 'lucia';

// ─── Constants ─────────────────────────────────────────────────────────

const LOCKOUT_THRESHOLD = 5;
const LOCKOUT_DURATION_MS = 30 * 60 * 1000; // 30 minutes
const LOCKOUT_DURATION_MINUTES = 30;
const MAX_SESSIONS_PER_USER = 10;
const PASSWORD_RESET_TOKEN_EXPIRY_MS = 60 * 60 * 1000; // 1 hour
const PASSWORD_RESET_TOKEN_EXPIRY_MINUTES = 60;

/** How recently an account without a password must have signed in to be deleted. */
const RECENT_LOGIN_MS = 15 * 60 * 1000;

/** Argon2id parameters per spec §4.1 */
const ARGON2_OPTIONS: argon2.HashOptions & { raw?: false } = {
  type: argon2.argon2id,
  memoryCost: 65536, // 64 MB in KiB
  timeCost: 3,
  parallelism: 4,
};

// ─── Types ─────────────────────────────────────────────────────────────

interface RequestMeta {
  userAgent: string | null;
  ipAddress: string | null;
}

interface SessionInfo {
  id: string;
  userAgent: string | null;
  ipAddress: string | null;
  lastActiveAt: Date;
  createdAt: Date;
  isCurrent: boolean;
}

// ─── Helpers ───────────────────────────────────────────────────────────

function hashIpAddress(ip: string): string {
  return createHash('sha256').update(ip).digest('hex').slice(0, 16);
}

/**
 * Argon2 hash of a value no one can log in with, verified against whenever a
 * login cannot reach a real password check.
 *
 * Without it, `login` returns in microseconds for an unknown address and in
 * ~100ms for a known one, and that gap alone enumerates registered emails —
 * the generic error message does not hide it. Computed once and reused; a
 * verify against it costs the same as a verify against a real user's hash.
 */
let decoyHashPromise: Promise<string> | null = null;

function getDecoyHash(): Promise<string> {
  decoyHashPromise ??= argon2.hash(randomBytes(32).toString('hex'), ARGON2_OPTIONS);
  return decoyHashPromise;
}

/**
 * Burn the same work a real password verification would, so failing early
 * (unknown email, OAuth-only account, locked account) is indistinguishable
 * from a wrong password by response time.
 */
async function equalizeVerifyTiming(password: string): Promise<void> {
  try {
    await argon2.verify(await getDecoyHash(), password);
  } catch {
    // A decoy verification can only ever fail; nothing to report.
  }
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** Base URL for links in emails. */
function frontendUrl(): string {
  return process.env.FRONTEND_URL || process.env.CORS_ORIGIN || 'http://localhost:5173';
}

function stripSensitiveFields(user: typeof users.$inferSelect) {
  const { passwordHash, failedLogins: _, lockedUntil: __, ...safeUser } = user;
  return { ...safeUser, hasPassword: passwordHash !== null };
}

async function enforceMaxSessions(userId: string): Promise<void> {
  const userSessions = await db.query.sessions.findMany({
    where: eq(sessions.userId, userId),
    orderBy: (s, { asc }) => [asc(s.createdAt)],
  });

  if (userSessions.length >= MAX_SESSIONS_PER_USER) {
    // Delete oldest sessions in parallel to make room for one new session
    const excessCount = userSessions.length - MAX_SESSIONS_PER_USER + 1;
    const sessionsToDelete = userSessions.slice(0, excessCount);
    await endSessions(userId, sessionsToDelete);
  }
}

/** Invalidate sessions and close the live-update streams opened with them. */
async function endSessions(userId: string, ended: { id: string }[]): Promise<void> {
  await Promise.all(
    ended.map(async ({ id }) => {
      await lucia.invalidateSession(id);
      sseService.disconnect(userId, { sessionId: id });
    }),
  );
}

// ─── Service ───────────────────────────────────────────────────────────

export class AuthService {
  /**
   * Create a new account with email and password.
   * Creates user, default category, and session.
   */
  async signup(
    data: SignupInput,
    meta: RequestMeta,
  ): Promise<{ user: ReturnType<typeof stripSensitiveFields>; cookie: Cookie }> {
    // Check email uniqueness
    const existing = await db.query.users.findFirst({
      where: eq(users.email, data.email),
    });

    if (existing) {
      throw new AppError(409, 'CONFLICT', 'An account with this email already exists');
    }

    // Hash password with Argon2id
    const passwordHash = await argon2.hash(data.password, ARGON2_OPTIONS);

    const user = await db
      .transaction(async (tx) => {
        const [created] = await tx
          .insert(users)
          .values({
            email: data.email,
            passwordHash,
            name: data.name,
            timezone: data.timezone ?? 'UTC',
            weekStart: 0,
            timeFormat: '12h',
          })
          .returning();

        await tx.insert(calendarCategories).values({
          userId: created.id,
          name: 'Personal',
          color: DEFAULT_CATEGORY_COLOR,
          isDefault: true,
          sortOrder: 0,
        });

        return created;
      })
      .catch((err) => {
        // A simultaneous signup with the same address got there first.
        if (isUniqueViolation(err)) {
          throw new AppError(409, 'CONFLICT', 'An account with this email already exists');
        }
        throw err;
      });

    // Create session
    await enforceMaxSessions(user.id);
    const session = await lucia.createSession(user.id, {
      userAgent: meta.userAgent,
      ipAddress: meta.ipAddress ? hashIpAddress(meta.ipAddress) : null,
      lastActiveAt: new Date(),
    });

    const cookie = lucia.createSessionCookie(session.id);

    logger.info({ userId: user.id }, 'User signed up');

    // Audit log
    auditService.log({
      action: 'user.signup',
      userId: user.id,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });

    return { user: stripSensitiveFields(user), cookie };
  }

  /**
   * Authenticate with email and password.
   * Handles lockout, failed attempts, and session rotation.
   */
  async login(
    data: LoginInput,
    meta: RequestMeta,
  ): Promise<{ user: ReturnType<typeof stripSensitiveFields>; cookie: Cookie }> {
    // Lookup user by email — generic error prevents enumeration
    const user = await db.query.users.findFirst({
      where: eq(users.email, data.email),
    });

    if (!user) {
      await equalizeVerifyTiming(data.password);
      // Audit failed login for non-existent account
      auditService.log({
        action: 'user.login.failed',
        metadata: { reason: 'unknown_email' },
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      });
      throw new AppError(401, 'UNAUTHORIZED', 'Invalid email or password');
    }

    // Check account lockout — return generic error to prevent account state enumeration
    if (user.lockedUntil && user.lockedUntil > new Date()) {
      await equalizeVerifyTiming(data.password);
      auditService.log({
        action: 'user.login.failed',
        userId: user.id,
        metadata: { reason: 'account_locked' },
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      });
      throw new AppError(401, 'UNAUTHORIZED', 'Invalid email or password');
    }

    // A lockout that has run its course must also clear the counter it was
    // raised from. Leaving `failedLogins` at the threshold means the next
    // mistyped password re-locks the account instantly, so a user who forgets
    // their password once effectively never gets their five attempts back.
    const lockoutExpired = user.lockedUntil !== null && user.lockedUntil <= new Date();
    const failedLoginsBaseline = lockoutExpired ? 0 : user.failedLogins;
    if (lockoutExpired) {
      await db
        .update(users)
        .set({ failedLogins: 0, lockedUntil: null })
        .where(eq(users.id, user.id));
    }

    // OAuth-only users cannot login with password
    if (!user.passwordHash) {
      await equalizeVerifyTiming(data.password);
      auditService.log({
        action: 'user.login.failed',
        userId: user.id,
        metadata: { reason: 'oauth_only_account' },
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      });
      throw new AppError(401, 'UNAUTHORIZED', 'Invalid email or password');
    }

    // Verify password
    const validPassword = await argon2.verify(user.passwordHash, data.password);

    if (!validPassword) {
      // Increment atomically. Reading the counter, hashing for ~100ms, then
      // writing the stale value back let parallel guesses overwrite each
      // other's increments — five simultaneous attempts could each record "1"
      // and the threshold would never be reached. The database owns the
      // counter; the returned row is the post-increment truth (the fallback to
      // the value we read only applies on drivers that return nothing).
      const [incremented] = await db
        .update(users)
        .set({ failedLogins: sql`${users.failedLogins} + 1` })
        .where(eq(users.id, user.id))
        .returning({ failedLogins: users.failedLogins });

      const newFailedLogins = incremented?.failedLogins ?? failedLoginsBaseline + 1;

      if (newFailedLogins >= LOCKOUT_THRESHOLD) {
        // Lock the account. Only `lockedUntil` is written here — the increment
        // above already persisted the count.
        await db
          .update(users)
          .set({ lockedUntil: new Date(Date.now() + LOCKOUT_DURATION_MS) })
          .where(eq(users.id, user.id));

        logger.warn({ userId: user.id }, 'Account locked after failed login attempts');

        // Audit lockout
        auditService.log({
          action: 'user.lockout',
          userId: user.id,
          metadata: { failedAttempts: newFailedLogins },
          ipAddress: meta.ipAddress,
          userAgent: meta.userAgent,
        });

        // Only the attempt that crossed the threshold sends the email; others that were
        // already being verified at that moment would repeat it.
        if (newFailedLogins === LOCKOUT_THRESHOLD) this.sendLockoutEmail(user);

        throw new AppError(401, 'UNAUTHORIZED', 'Invalid email or password');
      }

      // No separate counter write here — the atomic increment above already
      // persisted it.

      // Audit failed login
      auditService.log({
        action: 'user.login.failed',
        userId: user.id,
        metadata: { reason: 'invalid_password', failedAttempts: newFailedLogins },
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      });

      throw new AppError(401, 'UNAUTHORIZED', 'Invalid email or password');
    }
    // Successful login — reset failed logins and clear lockout
    await db.update(users).set({ failedLogins: 0, lockedUntil: null }).where(eq(users.id, user.id));

    // Create new session (session rotation)
    await enforceMaxSessions(user.id);
    const session = await lucia.createSession(user.id, {
      userAgent: meta.userAgent,
      ipAddress: meta.ipAddress ? hashIpAddress(meta.ipAddress) : null,
      lastActiveAt: new Date(),
    });

    const cookie = lucia.createSessionCookie(session.id);

    logger.info({ userId: user.id }, 'User logged in');

    // Audit log
    auditService.log({
      action: 'user.login',
      userId: user.id,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });

    return { user: stripSensitiveFields(user), cookie };
  }

  /**
   * Request a password reset email.
   * Always returns the same response regardless of whether the email exists
   * to prevent user enumeration.
   */
  async forgotPassword(data: ForgotPasswordInput): Promise<void> {
    const user = await db.query.users.findFirst({
      where: eq(users.email, data.email),
    });

    // OAuth-only accounts are included: the link proves control of the address, and it is
    // the only way for them to set a password.
    if (!user) {
      logger.info('Password reset requested for an unknown address');
      return;
    }

    // Not awaited: only registered addresses get this far, so waiting for the token and
    // the email provider would reveal through response time which ones are.
    this.sendPasswordReset(user).catch((err) => {
      logger.error({ err, userId: user.id }, 'Failed to send password reset email');
    });
  }

  private async sendPasswordReset(user: typeof users.$inferSelect): Promise<void> {
    // Generate a cryptographically random token (256-bit)
    const rawToken = randomBytes(32).toString('hex');

    // Atomically invalidate existing tokens and insert the new one
    await db.transaction(async (tx) => {
      await tx
        .update(passwordResetTokens)
        .set({ usedAt: new Date() })
        .where(and(eq(passwordResetTokens.userId, user.id), isNull(passwordResetTokens.usedAt)));

      await tx.insert(passwordResetTokens).values({
        userId: user.id,
        tokenHash: hashToken(rawToken),
        expiresAt: new Date(Date.now() + PASSWORD_RESET_TOKEN_EXPIRY_MS),
      });
    });

    const { html, text } = passwordResetEmail({
      resetUrl: `${frontendUrl()}/reset-password?token=${rawToken}`,
      expiresInMinutes: PASSWORD_RESET_TOKEN_EXPIRY_MINUTES,
    });

    await sendEmail({ to: user.email, subject: 'Reset Your Password — Calley', html, text });
    logger.info({ userId: user.id }, 'Password reset email sent');
  }

  /** Fire-and-forget: a slow email provider must not delay the login response. */
  private sendLockoutEmail(user: typeof users.$inferSelect): void {
    const { html, text } = accountLockoutEmail({
      lockoutDurationMinutes: LOCKOUT_DURATION_MINUTES,
      resetPasswordUrl: `${frontendUrl()}/forgot-password`,
    });
    sendEmail({
      to: user.email,
      subject: 'Security Alert: Account Temporarily Locked — Calley',
      html,
      text,
    }).catch((err) => {
      logger.error({ err, userId: user.id }, 'Failed to send account lockout email');
    });
  }

  /**
   * Reset password using a valid token.
   * Verifies the hashed token, checks expiry, updates the password,
   * marks the token as used, and invalidates all sessions.
   */
  async resetPassword(data: ResetPasswordInput): Promise<void> {
    const tokenHash = hashToken(data.token);

    // Hash the new password before entering the transaction
    const newPasswordHash = await argon2.hash(data.password, ARGON2_OPTIONS);

    const userId = await db.transaction(async (tx) => {
      // Atomically consume the token: update usedAt only if it's still unused and not expired
      const [consumed] = await tx
        .update(passwordResetTokens)
        .set({ usedAt: new Date() })
        .where(
          and(
            eq(passwordResetTokens.tokenHash, tokenHash),
            isNull(passwordResetTokens.usedAt),
            gte(passwordResetTokens.expiresAt, sql`now()`),
          ),
        )
        .returning({ userId: passwordResetTokens.userId });

      if (!consumed) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid or expired reset token');
      }

      // Update the user's password and clear any lockout state
      await tx
        .update(users)
        .set({
          passwordHash: newPasswordHash,
          failedLogins: 0,
          lockedUntil: null,
        })
        .where(eq(users.id, consumed.userId));

      return consumed.userId;
    });

    // Invalidate all sessions for the user (force re-login) — outside transaction
    // since Lucia manages sessions independently
    await lucia.invalidateUserSessions(userId);
    sseService.disconnect(userId);

    logger.info({ userId }, 'Password reset completed');

    // Audit log
    auditService.log({
      action: 'user.password.reset',
      userId,
    });
  }

  /**
   * Invalidate the current session and return a blank cookie.
   */
  async logout(sessionId: string, userId: string, meta?: RequestMeta): Promise<{ cookie: Cookie }> {
    await endSessions(userId, [{ id: sessionId }]);
    const cookie = lucia.createBlankSessionCookie();

    // Audit log
    auditService.log({
      action: 'user.logout',
      userId,
      ipAddress: meta?.ipAddress,
      userAgent: meta?.userAgent,
    });

    return { cookie };
  }

  /**
   * Get the current user's profile (no sensitive fields).
   */
  async getMe(userId: string): Promise<ReturnType<typeof stripSensitiveFields>> {
    const user = await db.query.users.findFirst({
      where: eq(users.id, userId),
    });

    if (!user) {
      throw new AppError(404, 'NOT_FOUND', 'User not found');
    }

    return stripSensitiveFields(user);
  }

  /**
   * Update the current user's profile (name, timezone, weekStart, timeFormat).
   */
  async updateProfile(
    userId: string,
    data: UpdateProfileInput,
  ): Promise<ReturnType<typeof stripSensitiveFields>> {
    // Every field on the patch schema is optional, so `{}` is a valid request.
    // Handing Drizzle an empty `set` produces malformed SQL and a 500, so treat
    // a no-op patch as a read.
    if (Object.keys(data).length === 0) {
      return this.getMe(userId);
    }

    const [updated] = await db
      .update(users)
      .set({ ...data, updatedAt: new Date() })
      .where(eq(users.id, userId))
      .returning();

    if (!updated) {
      throw new AppError(404, 'NOT_FOUND', 'User not found');
    }

    return stripSensitiveFields(updated);
  }

  /**
   * Change the current user's password.
   * Verifies current password, hashes new one, invalidates all other sessions.
   */
  async changePassword(
    userId: string,
    currentSessionId: string,
    data: ChangePasswordInput,
    meta?: RequestMeta,
  ): Promise<void> {
    const user = await db.query.users.findFirst({
      where: eq(users.id, userId),
    });

    if (!user || !user.passwordHash) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Cannot change password for this account');
    }

    const validPassword = await argon2.verify(user.passwordHash, data.currentPassword);
    if (!validPassword) {
      // Distinct from UNAUTHORIZED (an expired/invalid session) so the client
      // can tell "wrong password" apart from "you are signed out" — both would
      // otherwise be a bare 401 on this endpoint.
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Current password is incorrect');
    }

    const newPasswordHash = await argon2.hash(data.newPassword, ARGON2_OPTIONS);

    await db.transaction(async (tx) => {
      await tx.update(users).set({ passwordHash: newPasswordHash }).where(eq(users.id, userId));

      // Whoever holds an unused reset link could otherwise undo this change.
      await tx
        .update(passwordResetTokens)
        .set({ usedAt: new Date() })
        .where(and(eq(passwordResetTokens.userId, userId), isNull(passwordResetTokens.usedAt)));
    });

    // Invalidate all sessions except the current one
    const allSessions = await db.query.sessions.findMany({
      where: and(eq(sessions.userId, userId), ne(sessions.id, currentSessionId)),
    });

    await endSessions(userId, allSessions);

    logger.info({ userId }, 'Password changed');

    // Audit log
    auditService.log({
      action: 'user.password.changed',
      userId,
      ipAddress: meta?.ipAddress,
      userAgent: meta?.userAgent,
    });
  }

  /**
   * Delete the current user's account after confirming it is them: with their password,
   * or, for accounts that have none, with their email and a recent sign-in.
   * Database cascades handle related data cleanup.
   */
  async deleteAccount(
    userId: string,
    data: DeleteAccountInput,
    meta?: RequestMeta & { sessionCreatedAt?: Date },
  ): Promise<void> {
    const user = await db.query.users.findFirst({
      where: eq(users.id, userId),
    });

    if (!user) {
      throw new AppError(404, 'NOT_FOUND', 'User not found');
    }

    if (user.passwordHash) {
      const validPassword =
        !!data.password && (await argon2.verify(user.passwordHash, data.password));
      if (!validPassword) {
        // Not UNAUTHORIZED, which tells the client its session is over.
        throw new AppError(401, 'INVALID_CREDENTIALS', 'Password is incorrect');
      }
    } else {
      if (data.confirmEmail !== user.email.toLowerCase()) {
        throw new AppError(422, 'VALIDATION_ERROR', 'Type your email address to confirm');
      }
      const signedInAt = meta?.sessionCreatedAt?.getTime() ?? 0;
      if (Date.now() - signedInAt > RECENT_LOGIN_MS) {
        throw new AppError(
          403,
          'FORBIDDEN',
          'For your security, sign out and back in, then delete your account',
        );
      }
    }

    // Awaited: the entry references the user, so it has to be written before the delete
    // (which then clears the reference).
    await auditService.log({
      action: 'account.delete',
      userId,
      ipAddress: meta?.ipAddress,
      userAgent: meta?.userAgent,
    });

    // Invalidate all sessions first
    await lucia.invalidateUserSessions(userId);
    sseService.disconnect(userId);

    // Delete user — FK cascades handle all related data
    await db.delete(users).where(eq(users.id, userId));

    logger.info({ userId }, 'Account deleted');
  }

  /**
   * Handle OAuth callback for both Google and GitHub.
   *
   * Implements the account lookup/linking/creation logic from spec §13.3:
   * 1. If an OAuthAccount exists for this provider + providerAccountId → load that user.
   * 2. Else if the OAuth email matches an existing user → link the OAuth account to them.
   * 3. Else → create a new user + OAuthAccount + default category.
   *
   * Edge case: if the OAuth provider doesn't return an email, we return an error
   * since we need email for account management.
   */
  async handleOAuthCallback(
    provider: 'google' | 'github',
    profile: {
      providerAccountId: string;
      email: string | null;
      name: string;
      avatarUrl: string | null;
    },
    meta: RequestMeta,
    timezone = 'UTC',
  ): Promise<{ cookie: Cookie }> {
    // Edge case: OAuth provider doesn't return email
    if (!profile.email) {
      throw new AppError(
        422,
        'VALIDATION_ERROR',
        'Your OAuth account does not have a public email address. Please set a public email on your account and try again.',
      );
    }

    const email = profile.email.toLowerCase();

    // All user/oauthAccount/category writes are wrapped in a single transaction
    // to ensure atomicity. The unique index on (provider, providerAccountId) and
    // the unique index on users.email guard against races where two concurrent
    // OAuth callbacks attempt to create the same account.
    const { userId, action } = await db.transaction(async (tx) => {
      // Step 1: Check if this OAuth account is already linked
      const existingOAuth = await tx.query.oauthAccounts.findFirst({
        where: and(
          eq(oauthAccounts.provider, provider),
          eq(oauthAccounts.providerAccountId, profile.providerAccountId),
        ),
      });

      if (existingOAuth) {
        // OAuth account already linked — just update avatar and return
        if (profile.avatarUrl) {
          await tx
            .update(users)
            .set({ avatarUrl: profile.avatarUrl })
            .where(eq(users.id, existingOAuth.userId));
        }

        logger.info({ userId: existingOAuth.userId, provider }, 'OAuth login — existing account');
        return { userId: existingOAuth.userId, action: 'login' as const };
      }

      // Step 2: Check if email matches an existing user
      const existingUser = await tx.query.users.findFirst({
        where: eq(users.email, email),
      });

      if (existingUser) {
        // Automatic email-based linking is only safe when the existing account
        // has already proven ownership of that address through a provider we
        // trust to verify emails. Password signup accepts any address without
        // verification, so linking into a password-only account would let an
        // attacker pre-register a victim's email by password and then inherit
        // the victim's OAuth sign-in — the classic account pre-hijacking flow.
        // The victim must instead sign in with their password and link the
        // provider from Settings (authenticated linking, see
        // `linkOAuthAccount`).
        const existingLinks = await tx.query.oauthAccounts.findMany({
          where: eq(oauthAccounts.userId, existingUser.id),
          columns: { id: true },
        });

        if (existingLinks.length === 0) {
          throw new AppError(
            409,
            'CONFLICT',
            'An account with this email already exists. Sign in with your password, then link this provider from Settings.',
          );
        }

        // Link OAuth account to the existing user
        await tx.insert(oauthAccounts).values({
          userId: existingUser.id,
          provider,
          providerAccountId: profile.providerAccountId,
        });

        // Update avatar if user doesn't have one yet
        if (!existingUser.avatarUrl && profile.avatarUrl) {
          await tx
            .update(users)
            .set({ avatarUrl: profile.avatarUrl })
            .where(eq(users.id, existingUser.id));
        }

        logger.info(
          { userId: existingUser.id, provider },
          'OAuth login — linked to existing email account',
        );
        return { userId: existingUser.id, action: 'link' as const };
      }

      // Step 3: Create a brand new user + OAuth account + default category.
      // The unique index on users.email will cause this insert to fail if a
      // concurrent request already created a user with the same email — the
      // entire transaction rolls back, surfacing as an error to the caller.
      const [newUser] = await tx
        .insert(users)
        .values({
          email,
          passwordHash: null, // OAuth-only user, no password
          name: profile.name || email.split('@')[0],
          avatarUrl: profile.avatarUrl,
          timezone,
          weekStart: 0,
          timeFormat: '12h',
        })
        .returning();

      await tx.insert(oauthAccounts).values({
        userId: newUser.id,
        provider,
        providerAccountId: profile.providerAccountId,
      });

      // Create default "Personal" category
      await tx.insert(calendarCategories).values({
        userId: newUser.id,
        name: 'Personal',
        color: DEFAULT_CATEGORY_COLOR,
        isDefault: true,
        sortOrder: 0,
      });

      logger.info({ userId: newUser.id, provider }, 'OAuth signup — new account created');
      return { userId: newUser.id, action: 'signup' as const };
    });

    // Session creation happens after a successful transaction commit so no
    // partial state remains if the DB writes fail. Lucia manages sessions in
    // its own table operations which are independent of the user-creation tx.
    await enforceMaxSessions(userId);
    const session = await lucia.createSession(userId, {
      userAgent: meta.userAgent,
      ipAddress: meta.ipAddress ? hashIpAddress(meta.ipAddress) : null,
      lastActiveAt: new Date(),
    });

    const cookie = lucia.createSessionCookie(session.id);

    // Audit log based on action
    if (action === 'signup') {
      auditService.log({
        action: 'user.signup',
        userId,
        metadata: { provider },
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      });
    } else if (action === 'link') {
      auditService.log({
        action: 'oauth.link',
        userId,
        metadata: { provider },
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      });
    } else {
      auditService.log({
        action: 'user.login',
        userId,
        metadata: { provider },
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      });
    }

    return { cookie };
  }

  // ─── OAuth Account Management ────────────────────────────────────────

  /**
   * List all OAuth accounts linked to a user.
   */
  async listOAuthAccounts(
    userId: string,
  ): Promise<Array<{ id: string; provider: string; createdAt: Date }>> {
    const accounts = await db.query.oauthAccounts.findMany({
      where: eq(oauthAccounts.userId, userId),
    });

    return accounts.map((a) => ({
      id: a.id,
      provider: a.provider,
      createdAt: a.createdAt,
    }));
  }

  /**
   * Link an OAuth provider to the *currently signed-in* user's account.
   *
   * This is the safe counterpart to the automatic email linking in
   * `handleOAuthCallback`: the caller holds a valid session for the account
   * being linked, and the provider email must match that account's email, so
   * nothing is linked into an account the user has not proven control of.
   *
   * Idempotent: linking a provider account that is already linked to this
   * user succeeds silently.
   */
  async linkOAuthAccount(
    userId: string,
    provider: 'google' | 'github',
    profile: {
      providerAccountId: string;
      email: string;
      name: string;
      avatarUrl: string | null;
    },
  ): Promise<void> {
    const user = await db.query.users.findFirst({
      where: eq(users.id, userId),
    });

    if (!user) {
      throw new AppError(404, 'NOT_FOUND', 'User not found');
    }

    const email = profile.email.toLowerCase();
    if (email !== user.email.toLowerCase()) {
      throw new AppError(
        422,
        'VALIDATION_ERROR',
        'This provider account has a different email address than your Calley account.',
      );
    }

    // The unique index on (provider, providerAccountId) makes the insert race
    // safe, but a pre-check yields a friendly error instead of a 500 when the
    // provider identity is already taken by another user.
    const existingOAuth = await db.query.oauthAccounts.findFirst({
      where: and(
        eq(oauthAccounts.provider, provider),
        eq(oauthAccounts.providerAccountId, profile.providerAccountId),
      ),
    });

    if (existingOAuth) {
      if (existingOAuth.userId === userId) return; // already linked — idempotent
      throw new AppError(
        409,
        'CONFLICT',
        'This provider account is already linked to a different Calley account.',
      );
    }

    await db.insert(oauthAccounts).values({
      userId,
      provider,
      providerAccountId: profile.providerAccountId,
    });

    // Update avatar if the user doesn't have one yet
    if (!user.avatarUrl && profile.avatarUrl) {
      await db.update(users).set({ avatarUrl: profile.avatarUrl }).where(eq(users.id, userId));
    }

    logger.info({ userId, provider }, 'OAuth account linked from settings');

    auditService.log({
      action: 'oauth.link',
      userId,
      metadata: { provider },
    });
  }

  /**
   * Unlink an OAuth account from a user.
   * The user must have a password set (to avoid locking themselves out).
   */
  async unlinkOAuthAccount(userId: string, accountId: string): Promise<void> {
    const user = await db.query.users.findFirst({
      where: eq(users.id, userId),
    });

    if (!user) {
      throw new AppError(404, 'NOT_FOUND', 'User not found');
    }

    // Must have a password to unlink OAuth (otherwise they'd be locked out)
    if (!user.passwordHash) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'You must set a password before unlinking your OAuth account',
      );
    }

    // Verify the OAuth account belongs to this user
    const account = await db.query.oauthAccounts.findFirst({
      where: and(eq(oauthAccounts.id, accountId), eq(oauthAccounts.userId, userId)),
    });

    if (!account) {
      throw new AppError(404, 'NOT_FOUND', 'OAuth account not found');
    }

    await db.delete(oauthAccounts).where(eq(oauthAccounts.id, accountId));

    logger.info({ userId, provider: account.provider }, 'OAuth account unlinked');

    auditService.log({
      action: 'oauth.unlink',
      userId,
      metadata: { provider: account.provider },
    });
  }

  // ─── Session Management (§1.8) ──────────────────────────────────────

  /**
   * List all active sessions for a user with a current session indicator.
   */
  async listSessions(userId: string, currentSessionId: string): Promise<SessionInfo[]> {
    const userSessions = await db.query.sessions.findMany({
      where: eq(sessions.userId, userId),
      orderBy: [asc(sessions.createdAt)],
    });

    return userSessions.map((s) => ({
      id: hashToken(s.id),
      userAgent: s.userAgent,
      ipAddress: s.ipAddress, // Already hashed when stored
      lastActiveAt: s.lastActiveAt,
      createdAt: s.createdAt,
      isCurrent: s.id === currentSessionId,
    }));
  }

  /**
   * Revoke a specific session. Cannot revoke the current session.
   */
  async revokeSession(
    userId: string,
    currentSessionId: string,
    targetSessionId: string,
  ): Promise<void> {
    if (targetSessionId === hashToken(currentSessionId)) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Cannot revoke your current session. Use logout instead.',
      );
    }

    // Session IDs are high-entropy bearer secrets. Expose only their digest.
    const candidates = await db.query.sessions.findMany({
      columns: { id: true },
      where: eq(sessions.userId, userId),
    });
    const target = candidates.find((s) => hashToken(s.id) === targetSessionId);
    if (!target) {
      throw new AppError(404, 'NOT_FOUND', 'Session not found');
    }

    await endSessions(userId, [target]);
    logger.info({ userId }, 'Session revoked');
  }

  /**
   * Revoke all sessions except the current one.
   */
  async revokeAllOtherSessions(
    userId: string,
    currentSessionId: string,
  ): Promise<{ revokedCount: number }> {
    const otherSessions = await db.query.sessions.findMany({
      where: and(eq(sessions.userId, userId), ne(sessions.id, currentSessionId)),
    });

    await endSessions(userId, otherSessions);

    logger.info({ userId, revokedCount: otherSessions.length }, 'All other sessions revoked');

    return { revokedCount: otherSessions.length };
  }
}

export const authService = new AuthService();
