import type { TaskFilter } from '@/types/filters';

export const queryKeys = {
  events: {
    all: ['events'] as const,
    range: (start: string, end: string) => ['events', 'range', start, end] as const,
    /** `instanceDate` selects one occurrence of a series. */
    detail: (id: string, instanceDate?: string) =>
      instanceDate
        ? (['events', 'detail', id, instanceDate] as const)
        : (['events', 'detail', id] as const),
  },
  tasks: {
    all: ['tasks'] as const,
    list: (filters: TaskFilter) => ['tasks', 'list', filters] as const,
    detail: (id: string) => ['tasks', 'detail', id] as const,
  },
  categories: {
    all: ['categories'] as const,
  },
  search: {
    results: (query: string) => ['search', query] as const,
  },
  user: {
    me: ['user', 'me'] as const,
    sessions: ['user', 'sessions'] as const,
  },
} as const;
