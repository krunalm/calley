import { createFileRoute, Outlet, redirect } from '@tanstack/react-router';
import { lazy, Suspense, useCallback, useState } from 'react';

import { ErrorBoundary } from '@/components/ErrorBoundary';
import { Sidebar } from '@/components/layout/Sidebar';
import { Topbar } from '@/components/layout/Topbar';
import { OfflineBanner } from '@/components/OfflineBanner';
import {
  useCategories,
  useCreateCategory,
  useDeleteCategory,
  useUpdateCategory,
} from '@/hooks/use-categories';
import { useKeyboardShortcuts } from '@/hooks/use-keyboard-shortcuts';
import { useSSE } from '@/hooks/use-sse';
import { useTimezoneChange } from '@/hooks/use-timezone-change';
import { queryKeys } from '@/lib/query-keys';
import { useCalendarStore } from '@/stores/calendar-store';
import { useUIStore } from '@/stores/ui-store';

import type { QueryClient } from '@tanstack/react-query';
import type { ReactNode } from 'react';

// Lazy load global overlays — they aren't needed until user interaction
const LazyEventDrawer = lazy(() =>
  import('@/components/calendar/EventDrawer').then((m) => ({ default: m.EventDrawer })),
);
const LazySearchModal = lazy(() =>
  import('@/components/search/SearchModal').then((m) => ({ default: m.SearchModal })),
);
const LazyKeyboardShortcutsHelp = lazy(() =>
  import('@/components/search/KeyboardShortcutsHelp').then((m) => ({
    default: m.KeyboardShortcutsHelp,
  })),
);
const LazyTaskPanel = lazy(() =>
  import('@/components/tasks/TaskPanel').then((m) => ({ default: m.TaskPanel })),
);
const LazyTaskDrawer = lazy(() =>
  import('@/components/tasks/TaskDrawer').then((m) => ({ default: m.TaskDrawer })),
);

// Keep each overlay mounted after first use so filters, exit animations and
// focus restoration survive closing it. Closed overlays cost no initial fetch.
function LoadOnFirstOpen({ open, children }: { open: boolean; children: ReactNode }) {
  const [opened, setOpened] = useState(open);
  if (open && !opened) setOpened(true);
  return open || opened ? <Suspense fallback={null}>{children}</Suspense> : null;
}

export const Route = createFileRoute('/_app')({
  beforeLoad: async ({ context }) => {
    const { queryClient } = context as { queryClient: QueryClient };
    try {
      await queryClient.ensureQueryData({
        queryKey: queryKeys.user.me,
        queryFn: () =>
          fetch(`${import.meta.env.VITE_API_URL || 'http://localhost:4000'}/auth/me`, {
            credentials: 'include',
          }).then(async (res) => {
            if (res.status === 401 || res.status === 403) {
              throw new Error('Not authenticated');
            }
            if (!res.ok) {
              const text = await res.text().catch(() => 'Unknown server error');
              throw new Error(`Server error (${res.status}): ${text}`);
            }
            return res.json();
          }),
        staleTime: 5 * 60 * 1000,
      });
    } catch {
      throw redirect({ to: '/login' });
    }
  },
  component: AppLayout,
});

export default function AppLayout() {
  const { data: categories = [] } = useCategories();
  const createCategory = useCreateCategory();
  const updateCategory = useUpdateCategory();
  const deleteCategory = useDeleteCategory();

  const panelOpen = useCalendarStore((s) => s.isTaskPanelOpen);
  const eventOpen = useUIStore((s) => s.eventDrawer.open);
  const taskOpen = useUIStore((s) => s.taskDrawer.open);
  const searchOpen = useUIStore((s) => s.searchOpen);
  const [shortcutsHelpOpen, setShortcutsHelpOpen] = useState(false);

  const handleToggleShortcutsHelp = useCallback(() => {
    setShortcutsHelpOpen((prev) => !prev);
  }, []);

  // Register global keyboard shortcuts
  useKeyboardShortcuts(handleToggleShortcutsHelp);

  // Detect timezone changes (travel, DST transitions) and refresh data
  useTimezoneChange();
  useSSE();

  const handleCreateCategory = useCallback(
    (data: { name: string; color: string }) => {
      createCategory.mutate(data);
    },
    [createCategory],
  );

  const handleUpdateCategory = useCallback(
    (categoryId: string, data: { name?: string; color?: string }) => {
      updateCategory.mutate({ categoryId, data });
    },
    [updateCategory],
  );

  const handleDeleteCategory = useCallback(
    (categoryId: string) => {
      deleteCategory.mutate(categoryId);
    },
    [deleteCategory],
  );

  return (
    <div className="flex h-screen flex-col">
      {/* Skip navigation link for accessibility */}
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:z-[var(--z-toast)] focus:rounded-[var(--radius)] focus:border focus:border-[var(--border-strong)] focus:bg-[var(--surface)] focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:shadow-[var(--shadow-md)]"
      >
        Skip to main content
      </a>

      {/* Offline banner — shown when browser loses connectivity */}
      <OfflineBanner />

      <Topbar />

      {/* relative: the mobile sidebar overlay is positioned against this row, so it
          always starts directly below the topbar, however tall the topbar wraps. */}
      <div className="relative flex flex-1 overflow-hidden">
        <Sidebar
          categories={categories}
          onCreateCategory={handleCreateCategory}
          onUpdateCategory={handleUpdateCategory}
          onDeleteCategory={handleDeleteCategory}
        />

        <main id="main-content" className="flex-1 overflow-auto">
          <ErrorBoundary>
            <Outlet />
          </ErrorBoundary>
        </main>

        {/* Task panel — renders next to main content */}
        <LoadOnFirstOpen open={panelOpen}>
          <LazyTaskPanel />
        </LoadOnFirstOpen>
      </div>

      {/* Global overlays — lazy loaded, rendered only when needed */}
      <LoadOnFirstOpen open={eventOpen}>
        <LazyEventDrawer />
      </LoadOnFirstOpen>
      <LoadOnFirstOpen open={taskOpen}>
        <LazyTaskDrawer />
      </LoadOnFirstOpen>
      <LoadOnFirstOpen open={searchOpen}>
        <LazySearchModal />
      </LoadOnFirstOpen>
      <LoadOnFirstOpen open={shortcutsHelpOpen}>
        <LazyKeyboardShortcutsHelp open={shortcutsHelpOpen} onOpenChange={setShortcutsHelpOpen} />
      </LoadOnFirstOpen>
    </div>
  );
}
