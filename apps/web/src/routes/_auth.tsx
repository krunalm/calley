import { createFileRoute, Outlet, redirect } from '@tanstack/react-router';

import { loadSessionUser } from '@/lib/auth-guard';

import type { QueryClient } from '@tanstack/react-query';

export const Route = createFileRoute('/_auth')({
  beforeLoad: async ({ context }) => {
    const { queryClient } = context as { queryClient: QueryClient };
    // Without an answer from the server, show the form: it reports the outage itself
    const user = await loadSessionUser(queryClient).catch(() => null);
    if (user) throw redirect({ to: '/calendar' });
  },
  component: AuthLayout,
});

function AuthLayout() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-[var(--background)] p-4">
      <div className="w-full max-w-md">
        <div className="mb-8 text-center">
          <h1 className="font-display text-2xl text-[var(--foreground)]">Calley</h1>
        </div>
        <div className="rounded-[var(--radius-lg)] border border-[var(--border)] bg-[var(--card)] p-6 shadow-[var(--shadow-sm)]">
          <Outlet />
        </div>
      </div>
    </div>
  );
}
