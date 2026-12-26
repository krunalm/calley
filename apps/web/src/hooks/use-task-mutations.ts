import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import { apiClient } from '@/lib/api-client';
import { toastMutationError } from '@/lib/mutation-error';
import { applyOptimisticEdit, isInScope, isTargetOccurrence, optimisticId } from '@/lib/occurrence';
import { queryKeys } from '@/lib/query-keys';

import type { CreateTaskInput, EditScope, Task, UpdateTaskInput } from '@calley/shared';
import type { QueryClient } from '@tanstack/react-query';

type TasksCache = [readonly unknown[], Task[]][];

/** Fields that belong to one occurrence of a repeating task rather than to all of them. */
const OCCURRENCE_FIELDS = ['dueAt', 'rrule', 'status', 'completedAt'] as const;

/** The server accepts this many ids per bulk request. */
const BULK_LIMIT = 100;

/** Snapshot task list caches (excludes detail caches) for rollback. */
function snapshotTaskCaches(queryClient: QueryClient): TasksCache {
  return queryClient
    .getQueriesData<Task[]>({ queryKey: queryKeys.tasks.all })
    .filter((entry): entry is [readonly unknown[], Task[]] => Array.isArray(entry[1]));
}

/** Rewrite every cached task list, returning what they held before. */
async function updateTaskCaches(queryClient: QueryClient, update: (tasks: Task[]) => Task[]) {
  await queryClient.cancelQueries({ queryKey: queryKeys.tasks.all });
  const snapshot = snapshotTaskCaches(queryClient);
  for (const [key, tasks] of snapshot) queryClient.setQueryData(key, update(tasks));
  return { snapshot };
}

function restoreTaskCaches(queryClient: QueryClient, snapshot: TasksCache | undefined) {
  for (const [key, tasks] of snapshot ?? []) queryClient.setQueryData(key, tasks);
}

function withStatus(task: Task, done: boolean): Task {
  return {
    ...task,
    status: done ? 'done' : 'todo',
    completedAt: done ? new Date().toISOString() : null,
  };
}

function scopeQuery(scope?: EditScope, instanceDate?: string): string {
  const params = new URLSearchParams();
  if (scope) params.set('scope', scope);
  if (instanceDate) params.set('instanceDate', instanceDate);
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

export function useCreateTask() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: CreateTaskInput) => apiClient.post<Task>('/tasks', data),
    onMutate: async (data) => {
      const now = new Date().toISOString();
      const placeholder: Task = {
        id: optimisticId(),
        userId: '',
        categoryId: data.categoryId,
        title: data.title,
        description: data.description ?? null,
        dueAt: data.dueAt ?? null,
        priority: data.priority ?? 'none',
        status: 'todo',
        completedAt: null,
        rrule: data.rrule ?? null,
        timezone: null,
        exDates: [],
        recurringTaskId: null,
        originalDate: null,
        sortOrder: 0,
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
      };
      return updateTaskCaches(queryClient, (tasks) => [...tasks, placeholder]);
    },
    onSuccess: () => {
      toast.success('Task created');
    },
    onError: (err, _vars, context) => {
      restoreTaskCaches(queryClient, context?.snapshot);
      toastMutationError(err, 'Failed to create task');
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.tasks.all });
    },
  });
}

interface TaskTargetVars {
  taskId: string;
  scope?: EditScope;
  /** The occurrence of a repeating task that was edited; a due date sent with it is its own. */
  instanceDate?: string;
}

export function useUpdateTask() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      taskId,
      data,
      scope,
      instanceDate,
    }: TaskTargetVars & { data: UpdateTaskInput }) =>
      apiClient.patch<Task>(`/tasks/${taskId}${scopeQuery(scope, instanceDate)}`, data),
    onMutate: ({ taskId, data, scope, instanceDate }) =>
      updateTaskCaches(queryClient, (tasks) =>
        applyOptimisticEdit(tasks, { id: taskId, scope, instanceDate }, data, OCCURRENCE_FIELDS),
      ),
    onSuccess: () => {
      toast.success('Task updated');
    },
    onError: (err, _vars, context) => {
      restoreTaskCaches(queryClient, context?.snapshot);
      toastMutationError(err, 'Failed to update task');
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.tasks.all });
    },
  });
}

export function useDeleteTask() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ taskId, scope, instanceDate }: TaskTargetVars) =>
      apiClient.delete(`/tasks/${taskId}${scopeQuery(scope, instanceDate)}`),
    onMutate: ({ taskId, scope, instanceDate }) =>
      updateTaskCaches(queryClient, (tasks) =>
        tasks.filter((task) => !isInScope(task, { id: taskId, scope, instanceDate })),
      ),
    onSuccess: () => {
      toast.success('Task deleted');
    },
    onError: (err, _vars, context) => {
      restoreTaskCaches(queryClient, context?.snapshot);
      toastMutationError(err, 'Failed to delete task');
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.tasks.all });
    },
  });
}

/** Completes or reopens a task. For a repeating one, only the given occurrence. */
export function useToggleTask() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ taskId, instanceDate }: Omit<TaskTargetVars, 'scope'>) =>
      apiClient.patch<Task>(`/tasks/${taskId}/toggle${scopeQuery(undefined, instanceDate)}`, {}),
    onMutate: ({ taskId, instanceDate }) =>
      updateTaskCaches(queryClient, (tasks) =>
        tasks.map((task) =>
          isTargetOccurrence(task, { id: taskId, instanceDate })
            ? withStatus(task, task.status !== 'done')
            : task,
        ),
      ),
    onError: (err, _vars, context) => {
      restoreTaskCaches(queryClient, context?.snapshot);
      toastMutationError(err, 'Failed to update task');
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.tasks.all });
    },
  });
}

export function useReorderTasks() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (ids: string[]) => apiClient.patch('/tasks/reorder', { ids }),
    onMutate: (ids) => {
      const order = new Map(ids.map((id, i) => [id, i]));
      return updateTaskCaches(queryClient, (tasks) =>
        [...tasks].sort((a, b) => {
          const ai = order.get(a.id);
          const bi = order.get(b.id);
          if (ai !== undefined && bi !== undefined) return ai - bi;
          if (ai !== undefined) return -1;
          if (bi !== undefined) return 1;
          return 0;
        }),
      );
    },
    onError: (err, _vars, context) => {
      restoreTaskCaches(queryClient, context?.snapshot);
      toastMutationError(err, 'Failed to reorder tasks');
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.tasks.all });
    },
  });
}

/** Run a bulk request in batches the server accepts, one after the other. */
async function inBatches(ids: string[], send: (batch: string[]) => Promise<{ count: number }>) {
  let count = 0;
  for (let i = 0; i < ids.length; i += BULK_LIMIT) {
    count += (await send(ids.slice(i, i + BULK_LIMIT))).count;
  }
  return { count };
}

export function useBulkCompleteTasks() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (ids: string[]) =>
      inBatches(ids, (batch) => apiClient.patch('/tasks/bulk-complete', { ids: batch })),
    onMutate: (ids) => {
      const selected = new Set(ids);
      return updateTaskCaches(queryClient, (tasks) =>
        tasks.map((task) =>
          selected.has(task.id) && task.status !== 'done' ? withStatus(task, true) : task,
        ),
      );
    },
    onSuccess: ({ count }) => {
      toast.success(`${count} task${count === 1 ? '' : 's'} completed`);
    },
    onError: (err, _vars, context) => {
      restoreTaskCaches(queryClient, context?.snapshot);
      toastMutationError(err, 'Failed to complete tasks');
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.tasks.all });
    },
  });
}

export function useBulkDeleteTasks() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (ids: string[]) =>
      inBatches(ids, (batch) => apiClient.post('/tasks/bulk-delete', { ids: batch })),
    onMutate: (ids) => {
      const selected = new Set(ids);
      return updateTaskCaches(queryClient, (tasks) =>
        tasks.filter((task) => !selected.has(task.id)),
      );
    },
    onSuccess: ({ count }) => {
      toast.success(`${count} task${count === 1 ? '' : 's'} deleted`);
    },
    onError: (err, _vars, context) => {
      restoreTaskCaches(queryClient, context?.snapshot);
      toastMutationError(err, 'Failed to delete tasks');
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.tasks.all });
    },
  });
}
