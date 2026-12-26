import { zodResolver } from '@hookform/resolvers/zod';
import { Link, useSearch } from '@tanstack/react-router';
import { parseISO } from 'date-fns';
import { formatInTimeZone } from 'date-fns-tz';
import { Link2, Link2Off, Loader2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';

import { changePasswordSchema, updateProfileSchema } from '@calley/shared';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Separator } from '@/components/ui/separator';
import { useCurrentUser } from '@/hooks/use-auth';
import {
  useChangePassword,
  useDeleteAccount,
  useOAuthAccounts,
  useUnlinkOAuthAccount,
  useUpdateProfile,
} from '@/hooks/use-settings';
import { isInvalidCredentials } from '@/lib/api-client';

import type { ChangePasswordInput, UpdateProfileInput } from '@calley/shared';

// ─── Timezone list ──────────────────────────────────────────────────

function getTimezoneList(): string[] {
  try {
    return (Intl as unknown as { supportedValuesOf: (key: string) => string[] }).supportedValuesOf(
      'timeZone',
    );
  } catch {
    // Fallback for older browsers
    return [
      'UTC',
      'America/New_York',
      'America/Chicago',
      'America/Denver',
      'America/Los_Angeles',
      'America/Anchorage',
      'Pacific/Honolulu',
      'Europe/London',
      'Europe/Paris',
      'Europe/Berlin',
      'Asia/Tokyo',
      'Asia/Shanghai',
      'Asia/Kolkata',
      'Australia/Sydney',
    ];
  }
}

// ─── Profile Form ───────────────────────────────────────────────────

function ProfileForm() {
  const { data: user } = useCurrentUser();
  const updateProfile = useUpdateProfile();

  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isDirty },
  } = useForm<UpdateProfileInput>({
    resolver: zodResolver(updateProfileSchema),
    defaultValues: user
      ? {
          name: user.name,
          timezone: user.timezone,
          weekStart: user.weekStart,
          timeFormat: user.timeFormat,
        }
      : undefined,
  });

  // Sync form defaults when user data updates (e.g. after timezone/weekStart/timeFormat
  // mutations) without overwriting dirty fields like an in-progress name edit.
  useEffect(() => {
    if (user) {
      reset(
        {
          name: user.name,
          timezone: user.timezone,
          weekStart: user.weekStart,
          timeFormat: user.timeFormat,
        },
        { keepDirtyValues: true },
      );
    }
  }, [user, reset]);

  // Browsers leave out UTC and the other names of a zone, one of which may be set
  const current = user?.timezone ?? 'UTC';
  const timezones = useMemo(
    () => [...new Set([...getTimezoneList(), 'UTC', current])].sort(),
    [current],
  );
  const [timezoneSearch, setTimezoneSearch] = useState('');
  const filteredTimezones = useMemo(() => {
    if (!timezoneSearch) return timezones;
    const lower = timezoneSearch.trim().toLowerCase().replace(/ /g, '_');
    return timezones.filter((tz) => tz.toLowerCase().includes(lower));
  }, [timezones, timezoneSearch]);

  // The selects save by themselves
  const onSubmit = ({ name }: UpdateProfileInput) => {
    updateProfile.mutate(
      { name },
      {
        onSuccess: ({ name, timezone, weekStart, timeFormat }) =>
          reset({ name, timezone, weekStart, timeFormat }),
      },
    );
  };

  if (!user) return null;

  // Gravatar fallback URL
  const avatarUrl = user.avatarUrl;

  const initials = user.name
    .split(' ')
    .map((n: string) => n[0])
    .join('')
    .toUpperCase()
    .slice(0, 2);

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-semibold">Profile</h2>
        <p className="text-sm text-[var(--muted-foreground)]">
          Your name and how Calley shows dates and times to you.
        </p>
      </div>

      {/* Avatar */}
      <div className="flex items-center gap-4">
        {avatarUrl ? (
          <img src={avatarUrl} alt="" className="h-16 w-16 rounded-full object-cover" />
        ) : (
          <span className="flex h-16 w-16 items-center justify-center rounded-full bg-[var(--primary)] text-lg font-medium text-[var(--primary-foreground)]">
            {initials}
          </span>
        )}
        <div>
          <p className="font-medium">{user.name}</p>
          <p className="text-sm text-[var(--muted-foreground)]">{user.email}</p>
        </div>
      </div>

      <Separator />

      <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
        {/* Name */}
        <div className="space-y-2">
          <Label htmlFor="name">Name</Label>
          <Input
            id="name"
            aria-invalid={errors.name ? true : undefined}
            aria-describedby={errors.name ? 'name-error' : undefined}
            {...register('name')}
            maxLength={100}
          />
          {errors.name && (
            <p id="name-error" className="field-error text-sm" role="alert">
              {errors.name.message}
            </p>
          )}
        </div>

        {/* Email (read-only) */}
        <div className="space-y-2">
          <Label htmlFor="email">Email</Label>
          <Input
            id="email"
            value={user.email}
            disabled
            aria-describedby="email-help"
            className="bg-[var(--muted)]"
          />
          <p id="email-help" className="text-xs text-[var(--muted-foreground)]">
            Your email is your sign-in identity and can’t be changed here.
          </p>
        </div>

        {/* Timezone */}
        <div className="space-y-2">
          <Label htmlFor="timezone">Timezone</Label>
          <Select
            value={user.timezone}
            onValueChange={(val) => {
              updateProfile.mutate({ timezone: val });
            }}
          >
            <SelectTrigger id="timezone">
              <SelectValue placeholder="Select timezone" />
            </SelectTrigger>
            <SelectContent className="max-h-60">
              <div className="px-2 pb-2">
                <Input
                  placeholder="Search timezones..."
                  aria-label="Search timezones"
                  // Otherwise the list takes each letter as a jump to an option
                  onKeyDown={(e) => {
                    if (e.key.length === 1) e.stopPropagation();
                  }}
                  value={timezoneSearch}
                  onChange={(e) => setTimezoneSearch(e.target.value)}
                  className="h-8"
                />
              </div>
              {filteredTimezones.map((tz) => (
                <SelectItem key={tz} value={tz}>
                  {tz.replace(/_/g, ' ')}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {/* Week Start */}
        <div className="space-y-2">
          <Label htmlFor="weekStart">Week starts on</Label>
          <Select
            value={String(user.weekStart)}
            onValueChange={(val) => {
              updateProfile.mutate({ weekStart: Number(val) as 0 | 1 });
            }}
          >
            <SelectTrigger id="weekStart">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="0">Sunday</SelectItem>
              <SelectItem value="1">Monday</SelectItem>
            </SelectContent>
          </Select>
        </div>

        {/* Time Format */}
        <div className="space-y-2">
          <Label htmlFor="timeFormat">Time format</Label>
          <Select
            value={user.timeFormat}
            onValueChange={(val) => {
              updateProfile.mutate({ timeFormat: val as '12h' | '24h' });
            }}
          >
            <SelectTrigger id="timeFormat">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="12h">12-hour (1:00 PM)</SelectItem>
              <SelectItem value="24h">24-hour (13:00)</SelectItem>
            </SelectContent>
          </Select>
        </div>

        {/* Save button for name changes */}
        {isDirty && (
          <Button type="submit" disabled={updateProfile.isPending}>
            {updateProfile.isPending ? 'Saving...' : 'Save changes'}
          </Button>
        )}
      </form>
    </div>
  );
}

// ─── Change Password Form ───────────────────────────────────────────

function ChangePasswordForm() {
  const { data: user } = useCurrentUser();
  const changePassword = useChangePassword();

  const {
    register,
    handleSubmit,
    reset,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<ChangePasswordInput>({
    resolver: zodResolver(changePasswordSchema),
  });

  const onSubmit = async (data: ChangePasswordInput) => {
    try {
      await changePassword.mutateAsync(data);
      reset();
    } catch (err) {
      if (isInvalidCredentials(err)) {
        setError('currentPassword', { message: 'Current password is incorrect' });
      }
    }
  };

  if (!user) return null;

  if (!user.hasPassword) {
    return (
      <div className="space-y-6">
        <Separator />
        <div>
          <h2 className="text-lg font-semibold">Password</h2>
          <p className="text-sm text-[var(--muted-foreground)]">
            You sign in with a connected account and have no password. To add one, sign out and use{' '}
            <Link to="/forgot-password" className="underline">
              Forgot password
            </Link>{' '}
            with {user.email}.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <Separator />
      <div>
        <h2 className="text-lg font-semibold">Change password</h2>
        <p className="text-sm text-[var(--muted-foreground)]">
          Signing out of other devices is handled separately, under Sessions.
        </p>
      </div>

      <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
        <div className="space-y-2">
          <Label htmlFor="currentPassword">Current password</Label>
          <Input
            id="currentPassword"
            type="password"
            autoComplete="current-password"
            aria-invalid={errors.currentPassword ? true : undefined}
            aria-describedby={errors.currentPassword ? 'currentPassword-error' : undefined}
            {...register('currentPassword')}
          />
          {errors.currentPassword && (
            <p id="currentPassword-error" className="field-error text-sm" role="alert">
              {errors.currentPassword.message}
            </p>
          )}
        </div>

        <div className="space-y-2">
          <Label htmlFor="newPassword">New password</Label>
          <Input
            id="newPassword"
            type="password"
            autoComplete="new-password"
            aria-invalid={errors.newPassword ? true : undefined}
            aria-describedby={errors.newPassword ? 'newPassword-error' : undefined}
            {...register('newPassword')}
          />
          {errors.newPassword && (
            <p id="newPassword-error" className="field-error text-sm" role="alert">
              {errors.newPassword.message}
            </p>
          )}
        </div>

        <Button type="submit" disabled={isSubmitting}>
          {isSubmitting ? 'Changing...' : 'Change password'}
        </Button>
      </form>
    </div>
  );
}

// ─── Connected Accounts ─────────────────────────────────────────────

/** Base URL for OAuth link flows — a full-page navigation, not an apiClient call. */
const OAUTH_API_URL = import.meta.env.VITE_API_URL || 'http://localhost:4000';

/** Result banners for the `?oauth=` parameter the link callbacks redirect with. */
const OAUTH_RESULT_MESSAGES: Record<string, { tone: 'success' | 'error'; text: string }> = {
  linked: {
    tone: 'success',
    text: 'Account connected.',
  },
  failed: {
    tone: 'error',
    text: 'Connecting the account failed. Please try again.',
  },
  link_failed: {
    tone: 'error',
    text: 'Connecting the account failed. Please try again.',
  },
  no_email: {
    tone: 'error',
    text: 'That account has no verified email address, so it cannot be linked.',
  },
};

function ConnectedAccounts() {
  const { data: user } = useCurrentUser();
  const { data: accounts } = useOAuthAccounts();
  const unlinkAccount = useUnlinkOAuthAccount();
  const timezone = user?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const search = useSearch({ strict: false }) as { oauth?: string };
  const oauthResult = search.oauth ? OAUTH_RESULT_MESSAGES[search.oauth] : undefined;

  // Not yet, or not able to say: offering to connect a connected account would mislead
  if (!accounts) return null;

  const providerIcon = (provider: string) => {
    switch (provider) {
      case 'google':
        return (
          <svg className="h-4 w-4" viewBox="0 0 24 24" aria-hidden="true">
            <path
              fill="currentColor"
              d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z"
            />
            <path
              fill="currentColor"
              d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
            />
            <path
              fill="currentColor"
              d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
            />
            <path
              fill="currentColor"
              d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
            />
          </svg>
        );
      case 'github':
        return (
          <svg className="h-4 w-4" viewBox="0 0 24 24" aria-hidden="true">
            <path
              fill="currentColor"
              d="M12 .5C5.37.5 0 5.87 0 12.5c0 5.3 3.44 9.8 8.21 11.39.6.11.82-.26.82-.58 0-.29-.01-1.04-.02-2.05-3.34.73-4.04-1.61-4.04-1.61-.55-1.39-1.34-1.76-1.34-1.76-1.09-.75.08-.73.08-.73 1.21.09 1.84 1.24 1.84 1.24 1.07 1.84 2.81 1.31 3.5 1 .11-.78.42-1.31.76-1.61-2.67-.3-5.47-1.33-5.47-5.93 0-1.31.47-2.38 1.24-3.22-.13-.3-.54-1.52.11-3.18 0 0 1.01-.32 3.3 1.23a11.5 11.5 0 0 1 6.01 0c2.29-1.55 3.3-1.23 3.3-1.23.65 1.66.24 2.88.12 3.18.77.84 1.23 1.91 1.23 3.22 0 4.61-2.8 5.63-5.48 5.92.43.37.81 1.1.81 2.22 0 1.6-.01 2.89-.01 3.29 0 .32.21.7.83.58A12.01 12.01 0 0 0 24 12.5C24 5.87 18.63.5 12 .5z"
            />
          </svg>
        );
      default:
        return null;
    }
  };

  const providerLabel = (provider: string) => {
    switch (provider) {
      case 'google':
        return 'Google';
      case 'github':
        return 'GitHub';
      default:
        return provider;
    }
  };

  const linkedProviders = new Set(accounts.map((a) => a.provider));
  const linkableProviders = [
    { provider: 'google', label: 'Google' },
    { provider: 'github', label: 'GitHub' },
  ].filter((p) => !linkedProviders.has(p.provider));

  return (
    <div className="space-y-6">
      <Separator />
      <div>
        <h2 className="text-lg font-semibold">Connected accounts</h2>
        <p className="text-sm text-[var(--muted-foreground)]">
          Sign-in providers linked to this account.
        </p>
      </div>

      {oauthResult && (
        <p
          role="status"
          className={
            oauthResult.tone === 'success'
              ? 'rounded-[var(--radius)] border border-[var(--border)] px-4 py-3 text-sm'
              : 'rounded-[var(--radius)] border border-[var(--destructive)]/40 px-4 py-3 text-sm text-[var(--destructive)]'
          }
        >
          {oauthResult.text}
        </p>
      )}

      {accounts.length === 0 && linkableProviders.length === 0 ? (
        <p className="text-sm text-[var(--muted-foreground)]">No connected accounts</p>
      ) : (
        <ul className="space-y-3">
          {accounts.map((account) => (
            <li
              key={account.id}
              className="flex items-center justify-between rounded-[var(--radius)] border border-[var(--border)] px-4 py-3"
            >
              <div className="flex items-center gap-3">
                {providerIcon(account.provider)}
                <div>
                  <p className="text-sm font-medium">{providerLabel(account.provider)}</p>
                  <p className="text-xs text-[var(--muted-foreground)]">
                    Connected {formatInTimeZone(parseISO(account.createdAt), timezone, 'PPP')}
                  </p>
                </div>
              </div>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => unlinkAccount.mutate(account.id)}
                disabled={unlinkAccount.isPending}
              >
                <Link2Off className="mr-1 h-3.5 w-3.5" />
                Unlink
              </Button>
            </li>
          ))}

          {/* Providers not yet linked can be attached here. The OAuth flow used
              to be login-only: a password-signup user could never add Google or
              GitHub, because the login callback refuses automatic email linking
              into an unverified account. */}
          {linkableProviders.map((p) => (
            <li
              key={p.provider}
              className="flex items-center justify-between rounded-[var(--radius)] border border-dashed border-[var(--border)] px-4 py-3"
            >
              <div className="flex items-center gap-3">
                {providerIcon(p.provider)}
                <div>
                  <p className="text-sm font-medium">{p.label}</p>
                  <p className="text-xs text-[var(--muted-foreground)]">Not connected</p>
                </div>
              </div>
              <Button variant="outline" size="sm" asChild>
                <a href={`${OAUTH_API_URL}/auth/oauth/${p.provider}/link`}>
                  <Link2 className="mr-1 h-3.5 w-3.5" />
                  Connect
                </a>
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ─── Delete Account ─────────────────────────────────────────────────

function DeleteAccountSection() {
  const [dialogOpen, setDialogOpen] = useState(false);
  const [confirmation, setConfirmation] = useState('');
  const { data: user } = useCurrentUser();
  const deleteAccount = useDeleteAccount();

  if (!user) return null;
  // Whoever signs in through a provider has no password to give
  const { hasPassword, email } = user;
  const isConfirmed = hasPassword
    ? confirmation !== ''
    : confirmation.trim().toLowerCase() === email.toLowerCase();

  const handleDelete = (e: React.FormEvent) => {
    e.preventDefault();
    if (!isConfirmed) return;
    deleteAccount.mutate(
      hasPassword ? { password: confirmation } : { confirmEmail: confirmation.trim() },
    );
  };

  const handleOpenChange = (open: boolean) => {
    setDialogOpen(open);
    setConfirmation('');
  };

  return (
    <div className="space-y-6">
      <Separator />
      <div>
        <h2 className="text-lg font-semibold text-[var(--color-danger)]">Delete account</h2>
        <p className="text-sm text-[var(--muted-foreground)]">
          Deleting your account removes every event, task, calendar and setting. This cannot be
          undone.
        </p>
      </div>

      <Button variant="destructive" onClick={() => setDialogOpen(true)}>
        Delete account
      </Button>

      <Dialog open={dialogOpen} onOpenChange={handleOpenChange}>
        <DialogContent className="sm:max-w-[400px]">
          <DialogHeader>
            <DialogTitle>Delete account</DialogTitle>
            <DialogDescription>
              This action is permanent and cannot be undone. Every event, task, calendar and setting
              will be deleted.
            </DialogDescription>
          </DialogHeader>
          <form id="delete-account" onSubmit={handleDelete} className="space-y-2 py-2">
            <Label htmlFor="delete-confirmation">
              {hasPassword ? 'Enter your password to confirm' : `Enter ${email} to confirm`}
            </Label>
            <Input
              id="delete-confirmation"
              type={hasPassword ? 'password' : 'email'}
              value={confirmation}
              onChange={(e) => setConfirmation(e.target.value)}
              autoComplete={hasPassword ? 'current-password' : 'off'}
            />
          </form>
          <DialogFooter>
            <Button variant="outline" onClick={() => handleOpenChange(false)}>
              Cancel
            </Button>
            <Button
              type="submit"
              form="delete-account"
              variant="destructive"
              disabled={!isConfirmed || deleteAccount.isPending}
            >
              {deleteAccount.isPending ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  Deleting...
                </>
              ) : (
                'Delete my account'
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ─── Main Component ─────────────────────────────────────────────────

export function ProfileSettings() {
  return (
    <div className="space-y-0">
      <ProfileForm />
      <ChangePasswordForm />
      <ConnectedAccounts />
      <DeleteAccountSection />
    </div>
  );
}
