import { useNavigate } from '@tanstack/react-router';
import { format } from 'date-fns';
import { Calendar, CheckSquare, Clock, Search } from 'lucide-react';
import { useState } from 'react';

import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from '@/components/ui/command';
import { Skeleton } from '@/components/ui/Skeleton';
import { useTaskActions } from '@/hooks/use-calendar-tasks';
import { useDisplayPreferences } from '@/hooks/use-display-preferences';
import { getRecentSearches, saveRecentSearch, useSearch } from '@/hooks/use-search';
import { useUserTimezone } from '@/hooks/use-user-timezone';
import { timePattern, toCalendarDate } from '@/lib/calendar-dates';
import { useCalendarStore } from '@/stores/calendar-store';
import { useUIStore } from '@/stores/ui-store';

import type { TimeFormat } from '@/lib/calendar-dates';
import type { Event, Task } from '@calley/shared';

function formatEventDate(event: Event, timezone: string, timeFormat: TimeFormat): string {
  const pattern = event.isAllDay ? 'MMM d, yyyy' : `MMM d, yyyy ${timePattern(timeFormat)}`;
  return format(toCalendarDate(event.startAt, timezone), pattern);
}

function formatTaskDate(task: Task, timezone: string): string {
  if (!task.dueAt) return 'No due date';
  return format(toCalendarDate(task.dueAt, timezone), 'MMM d, yyyy');
}

export function SearchModal() {
  const searchOpen = useUIStore((s) => s.searchOpen);
  const toggleSearch = useUIStore((s) => s.toggleSearch);
  const setDate = useCalendarStore((s) => s.setDate);
  const setView = useCalendarStore((s) => s.setView);
  const navigate = useNavigate();
  const { openTask } = useTaskActions();
  const timezone = useUserTimezone();
  const { timeFormat } = useDisplayPreferences();
  const [query, setQuery] = useState('');
  const { data, isLoading, isFetching, isError } = useSearch(query);

  // Start afresh each time it opens. Adjusting state during render keeps the component
  // pure — see https://react.dev/reference/react/useState#storing-information-from-previous-renders
  const [wasOpen, setWasOpen] = useState(false);
  const [recentSearches, setRecentSearches] = useState<string[]>([]);
  if (searchOpen !== wasOpen) {
    setWasOpen(searchOpen);
    if (searchOpen) {
      setQuery('');
      setRecentSearches(getRecentSearches());
    }
  }

  const finish = () => {
    saveRecentSearch(query.trim());
    toggleSearch();
  };

  /** Show the day in the user's timezone, also when searching from another page. */
  const showDay = (iso: string) => {
    setDate(toCalendarDate(iso, timezone));
    setView('day');
    void navigate({ to: '/calendar' });
  };

  const handleSelectEvent = (event: Event) => {
    finish();
    showDay(event.startAt);
  };

  const handleSelectTask = (task: Task) => {
    finish();
    // There is no day to show for a task without a due date
    if (task.dueAt) showDay(task.dueAt);
    else openTask(task);
  };

  const hasQuery = query.trim().length >= 2;
  const hasResults = data && (data.events.length > 0 || data.tasks.length > 0);
  const showLoading = hasQuery && (isLoading || isFetching) && !data;
  const showEmpty = hasQuery && !isLoading && !isFetching && data && !hasResults;
  const showRecent = !hasQuery && recentSearches.length > 0;

  return (
    <CommandDialog
      open={searchOpen}
      onOpenChange={toggleSearch}
      title="Search"
      description="Search your events and tasks"
      // The server has done the matching, in descriptions and locations too
      shouldFilter={false}
    >
      <CommandInput
        placeholder="Search events and tasks..."
        value={query}
        onValueChange={setQuery}
      />
      <CommandList>
        {/* Default empty state */}
        {!hasQuery && !showRecent && (
          <div className="py-14 text-center text-sm text-[var(--muted-foreground)]">
            <Search className="mx-auto mb-3 h-8 w-8 opacity-40" />
            <p>Type to search events and tasks</p>
          </div>
        )}

        {/* Recent searches */}
        {showRecent && (
          <CommandGroup heading="Recent Searches">
            {recentSearches.map((search) => (
              <CommandItem
                key={search}
                value={`recent:${search}`}
                onSelect={() => setQuery(search)}
              >
                <Clock className="mr-2 h-4 w-4 text-[var(--muted-foreground)]" />
                <span>{search}</span>
              </CommandItem>
            ))}
          </CommandGroup>
        )}

        {/* Loading skeletons */}
        {showLoading && (
          <div className="space-y-2 p-4">
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-8 w-3/4" />
            <Skeleton className="h-8 w-1/2" />
          </div>
        )}

        {hasQuery && isError && !data && (
          <p className="py-6 text-center text-sm text-[var(--muted-foreground)]" role="alert">
            Search is not available right now. Please try again.
          </p>
        )}

        {/* No results */}
        {showEmpty && (
          <CommandEmpty>No results found for &ldquo;{query.trim()}&rdquo;</CommandEmpty>
        )}

        {/* Event results */}
        {hasResults && data.events.length > 0 && (
          <CommandGroup heading="Events">
            {data.events.map((event) => (
              <CommandItem
                key={event.id}
                value={`event:${event.id}:${event.title}`}
                onSelect={() => handleSelectEvent(event)}
              >
                <Calendar className="mr-2 h-4 w-4 text-[var(--muted-foreground)]" />
                <div className="flex flex-1 items-center gap-2 overflow-hidden">
                  {event.color && (
                    <span
                      className="h-2.5 w-2.5 shrink-0 rounded-full"
                      style={{ backgroundColor: event.color }}
                    />
                  )}
                  <span className="truncate">{event.title}</span>
                  <span className="ml-auto shrink-0 text-xs text-[var(--muted-foreground)]">
                    {formatEventDate(event, timezone, timeFormat)}
                  </span>
                </div>
              </CommandItem>
            ))}
          </CommandGroup>
        )}

        {/* Separator between events and tasks */}
        {hasResults && data.events.length > 0 && data.tasks.length > 0 && <CommandSeparator />}

        {/* Task results */}
        {hasResults && data.tasks.length > 0 && (
          <CommandGroup heading="Tasks">
            {data.tasks.map((task) => (
              <CommandItem
                key={task.id}
                value={`task:${task.id}:${task.title}`}
                onSelect={() => handleSelectTask(task)}
              >
                <CheckSquare className="mr-2 h-4 w-4 text-[var(--muted-foreground)]" />
                <div className="flex flex-1 items-center gap-2 overflow-hidden">
                  <span className="truncate">{task.title}</span>
                  <span className="ml-auto shrink-0 text-xs text-[var(--muted-foreground)]">
                    {formatTaskDate(task, timezone)}
                  </span>
                </div>
              </CommandItem>
            ))}
          </CommandGroup>
        )}
      </CommandList>
    </CommandDialog>
  );
}
