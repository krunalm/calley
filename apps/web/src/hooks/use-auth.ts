import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import { apiClient, ApiError, setSigningOut, verifySession } from '@/lib/api-client';
import { clearDeviceData, unsubscribeDevicePush } from '@/lib/device-data';
import { queryKeys } from '@/lib/query-keys';

import type { User } from '@calley/shared';
import type {
  ForgotPasswordInput,
  LoginInput,
  ResetPasswordInput,
  SignupInput,
} from '@calley/shared';

/** The API client has already shown a message for rate limits and connection failures. */
function toastAuthError(err: unknown, message: string) {
  if (err instanceof ApiError && (err.status === 429 || err.status === 0)) return;
  toast.error(message);
}

export function useCurrentUser() {
  return useQuery({
    queryKey: queryKeys.user.me,
    queryFn: () => apiClient.get<User>('/auth/me'),
    retry: false,
    staleTime: 5 * 60 * 1000,
  });
}

export function useLogin() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: LoginInput) => apiClient.post<User>('/auth/login', data),
    onMutate: async () => {
      await queryClient.cancelQueries({ queryKey: queryKeys.user.me });
      const previous = queryClient.getQueryData<User>(queryKeys.user.me);
      return { previous };
    },
    onSuccess: (user) => {
      queryClient.setQueryData(queryKeys.user.me, user);
    },
    onError: (err, _vars, context) => {
      if (context?.previous) {
        queryClient.setQueryData(queryKeys.user.me, context.previous);
      }
      toastAuthError(
        err,
        err instanceof ApiError && err.status === 401
          ? 'Invalid email or password'
          : err instanceof ApiError && err.status === 423
            ? 'Account is temporarily locked. Please try again later.'
            : 'Could not sign you in. Please try again.',
      );
    },
  });
}

export function useSignup() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: SignupInput) => apiClient.post<User>('/auth/signup', data),
    onMutate: async () => {
      await queryClient.cancelQueries({ queryKey: queryKeys.user.me });
      const previous = queryClient.getQueryData<User>(queryKeys.user.me);
      return { previous };
    },
    onSuccess: (user) => {
      queryClient.setQueryData(queryKeys.user.me, user);
    },
    onError: (err, _vars, context) => {
      if (context?.previous) {
        queryClient.setQueryData(queryKeys.user.me, context.previous);
      }
      toastAuthError(
        err,
        err instanceof ApiError && err.error.code === 'CONFLICT'
          ? 'An account with this email already exists'
          : 'Failed to create account',
      );
    },
  });
}

export function useLogout() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      setSigningOut(true);
      // While the session can still authorise it.
      await unsubscribeDevicePush();
      await apiClient.post('/auth/logout');
    },
    onSuccess: () => {
      clearDeviceData();
      queryClient.clear();
      window.location.href = '/login';
    },
    onError: (err) => {
      setSigningOut(false);
      // Signed out already: go to the login page after all
      if (err instanceof ApiError && err.status === 401) void verifySession();
      else toastAuthError(err, 'Failed to log out');
    },
  });
}

export function useForgotPassword() {
  return useMutation({
    mutationFn: (data: ForgotPasswordInput) => apiClient.post('/auth/forgot-password', data),
    onSuccess: () => {
      toast.success('If that email exists, we sent a reset link');
    },
    onError: (err) => toastAuthError(err, 'Failed to send reset email. Please try again.'),
  });
}

export function useResetPassword() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: ResetPasswordInput) => apiClient.post('/auth/reset-password', data),
    onSuccess: () => {
      // Resetting ends every session, including this browser's if it had one.
      queryClient.removeQueries({ queryKey: queryKeys.user.me });
      toast.success('Password reset successfully. Please log in.');
    },
    onError: (err) => {
      toastAuthError(
        err,
        err instanceof ApiError && err.status < 500
          ? err.error.message
          : 'Failed to reset password. Please try again.',
      );
    },
  });
}
