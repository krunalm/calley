import { createFileRoute, Outlet, redirect } from '@tanstack/react-router';
import { lazy, Suspense, useCallback, useState } from 'react';
import { toast } from 'sonner';

import { DndCalendarProvider } from '@/components/calendar/DndCalendarProvider';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { Sidebar } from '@/components/layout/Sidebar';
import { Topbar } from '@/components/layout/Topbar';
import { OfflineBanner } from '@/components/OfflineBanner';
import { Button } from '@/components/ui/button';
import {
  useCategoryList,
  useCreateCategory,
  useDeleteCategory,
  useUpdateCategory,
} from '@/hooks/use-categories';
import { useKeyboardShortcuts } from '@/hooks/use-keyboard-shortcuts';
import { useSSE } from '@/hooks/use-sse';
import { useTimezoneChange } from '@/hooks/use-timezone-change';
import { loadSessionUser } from '@/lib/auth-guard';
import { claimDevice } from '@/lib/device-data';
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
// Each has a boundary of its own: one that fails to load, as happens after a new
// version is deployed, must not take the calendar down with it.
function LoadOnFirstOpen({ open, children }: { open: boolean; children: ReactNode }) {
  const [opened, setOpened] = useState(open);
  if (open && !opened) setOpened(true);
  if (!open && !opened) return null;
  return (
    <ErrorBoundary
      fallback={null}
      resetKey={open}
      onError={() => toast.error('That could not be opened. Reload the page and try again.')}
    >
      <Suspense fallback={null}>{children}</Suspense>
    </ErrorBoundary>
  );
}

export const Route = createFileRoute('/_app')({
  beforeLoad: async ({ context }) => {
    const { queryClient } = context as { queryClient: QueryClient };
    const user = await loadSessionUser(queryClient);
    if (!user) throw redirect({ to: '/login' });
    useCalendarStore.getState().setTimezone(user.timezone);
    if (claimDevice(user.id)) {
      // The stores were filled from the previous account's data when the page loaded
      window.location.reload();
    }
  },
  component: AppLayout,
  errorComponent: ServerUnavailable,
});

/** Shown when it could not be established who is signed in, instead of the login page. */
function ServerUnavailable() {
  return (
    <div className="flex h-screen flex-col items-center justify-center gap-4 p-6 text-center">
      <div>
        <h1 className="text-lg font-semibold">Calley cannot be reached</h1>
        <p className="mt-1 text-sm text-[var(--muted-foreground)]">
          You are still signed in. Check your connection and try again.
        </p>
      </div>
      <Button variant="outline" onClick={() => window.location.reload()}>
        Try again
      </Button>
    </div>
  );
}

function AppLayout() {
  const categories = useCategoryList();
  const { mutate: createCategory } = useCreateCategory();
  const { mutate: updateCategory } = useUpdateCategory();
  const { mutate: deleteCategory } = useDeleteCategory();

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

  const handleUpdateCategory = useCallback(
    (categoryId: string, data: { name?: string; color?: string }) =>
      updateCategory({ categoryId, data }),
    [updateCategory],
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
          onCreateCategory={createCategory}
          onUpdateCategory={handleUpdateCategory}
          onDeleteCategory={deleteCategory}
        />

        {/* Around both, so that tasks can be dragged from the panel onto the calendar */}
        <DndCalendarProvider>
          <main id="main-content" className="min-w-0 flex-1 overflow-auto" tabIndex={-1}>
            <ErrorBoundary>
              <Outlet />
            </ErrorBoundary>
          </main>

          {/* Task panel — renders next to main content */}
          <LoadOnFirstOpen open={panelOpen}>
            <LazyTaskPanel />
          </LoadOnFirstOpen>
        </DndCalendarProvider>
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
