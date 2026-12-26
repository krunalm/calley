import { zodResolver } from '@hookform/resolvers/zod';
import { format, parseISO } from 'date-fns';
import { useEffect, useState } from 'react';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { toast } from 'sonner';
import { z } from 'zod';

import { RecurrenceScopeDialog } from '@/components/calendar/RecurrenceScopeDialog';
import { CategoryField } from '@/components/forms/CategoryField';
import { fieldProps, FormField } from '@/components/forms/FormField';
import {
  ItemFormFooter,
  ItemFormStatus,
  ItemSheet,
  textareaClass,
} from '@/components/forms/ItemSheet';
import { RecurrenceField } from '@/components/forms/RecurrenceField';
import { NO_REMINDER, ReminderField, reminderMinutes } from '@/components/forms/ReminderField';
import { SelectField } from '@/components/forms/SelectField';
import { Input } from '@/components/ui/input';
import { useCategories } from '@/hooks/use-categories';
import { useLastOpened, useTaskToEdit } from '@/hooks/use-item-form';
import { useReplaceReminder } from '@/hooks/use-reminders';
import { useCreateTask, useDeleteTask, useUpdateTask } from '@/hooks/use-task-mutations';
import { useUserTimezone } from '@/hooks/use-user-timezone';
import { toCalendarDate, toInstant } from '@/lib/calendar-dates';
import { descriptionToText, textToDescription } from '@/lib/description';
import { isSeries } from '@/lib/occurrence';
import { useReminderDefaults } from '@/stores/notification-preferences';
import { useUIStore } from '@/stores/ui-store';

import type { TaskDrawerState } from '@/stores/ui-store';
import type { CalendarCategory, EditScope, Reminder, Task, UpdateTaskInput } from '@calley/shared';

// ─── Form Schema ────────────────────────────────────────────────────

const taskFormSchema = z.object({
  title: z
    .string()
    .trim()
    .min(1, 'Title is required')
    .max(200, 'Title must be at most 200 characters'),
  description: z.string().max(5000, 'Description must be at most 5000 characters'),
  dueDate: z.string(),
  dueTime: z.string(),
  priority: z.enum(['none', 'low', 'medium', 'high']),
  status: z.enum(['todo', 'in_progress', 'done']),
  categoryId: z.string().min(1, 'Category is required'),
  rrule: z.string(),
  reminder: z.string(),
});

type TaskFormValues = z.infer<typeof taskFormSchema>;

const PRIORITY_OPTIONS = [
  { value: 'none', label: 'None' },
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
];

const STATUS_OPTIONS = [
  { value: 'todo', label: 'To do' },
  { value: 'in_progress', label: 'In Progress' },
  { value: 'done', label: 'Done' },
];

/** Due time of a task given only a date. */
const END_OF_DAY = '23:59';

// ─── Form Values ────────────────────────────────────────────────────

/** A task being edited, together with the due date of the occurrence that was opened. */
interface TaskOccurrence {
  task: Task;
  dueAt: string | null;
}

function valuesOf(
  { task, dueAt }: TaskOccurrence,
  reminder: Reminder | null,
  timezone: string,
): TaskFormValues {
  const due = dueAt ? toCalendarDate(dueAt, timezone) : null;
  return {
    title: task.title,
    description: descriptionToText(task.description),
    dueDate: due ? format(due, 'yyyy-MM-dd') : '',
    dueTime: due ? format(due, 'HH:mm') : '',
    priority: task.priority,
    status: task.status,
    categoryId: task.categoryId,
    rrule: task.rrule ?? '',
    reminder: reminder ? String(reminder.minutesBefore) : NO_REMINDER,
  };
}

function valuesForNew(
  drawer: TaskDrawerState,
  categories: CalendarCategory[],
  reminder: string,
): TaskFormValues {
  const { defaultDate, defaultTime } = drawer;
  const category = categories.find((c) => c.isDefault) ?? categories[0];
  return {
    title: drawer.defaultTitle ?? '',
    description: '',
    dueDate: defaultDate ? format(defaultDate, 'yyyy-MM-dd') : '',
    dueTime: defaultTime ? format(defaultTime, 'HH:mm') : '',
    priority: 'none',
    status: 'todo',
    categoryId: category?.id ?? '',
    rrule: '',
    reminder,
  };
}

function toDueAt(values: TaskFormValues, timezone: string): string | null {
  if (!values.dueDate) return null;
  return toInstant(parseISO(`${values.dueDate}T${values.dueTime || END_OF_DAY}`), timezone);
}

/** Repeating and reminding both count from the due date, so they need one. */
function withoutOrphans(values: TaskFormValues): TaskFormValues {
  return values.dueDate ? values : { ...values, dueTime: '', rrule: '', reminder: NO_REMINDER };
}

/**
 * Only what was changed. Anything sent applies to every occurrence in scope and
 * overwrites edits made elsewhere since, so untouched fields have to stay out of it.
 */
function changedFields(
  values: TaskFormValues,
  initial: TaskFormValues,
  timezone: string,
): UpdateTaskInput {
  const changed = (field: keyof TaskFormValues) => values[field] !== initial[field];
  return {
    ...(changed('title') && { title: values.title }),
    ...(changed('description') && {
      description: textToDescription(values.description) || null,
    }),
    ...((changed('dueDate') || changed('dueTime')) && { dueAt: toDueAt(values, timezone) }),
    ...(changed('priority') && { priority: values.priority }),
    ...(changed('status') && { status: values.status }),
    ...(changed('categoryId') && { categoryId: values.categoryId }),
    ...(changed('rrule') && { rrule: values.rrule || null }),
  };
}

// ─── Drawer ─────────────────────────────────────────────────────────

export function TaskDrawer() {
  const taskDrawer = useUIStore((s) => s.taskDrawer);
  const closeTaskDrawer = useUIStore((s) => s.closeTaskDrawer);
  const drawer = useLastOpened(taskDrawer);
  const { taskId, instanceDate } = drawer;

  return (
    <ItemSheet
      open={taskDrawer.open}
      onClose={closeTaskDrawer}
      title={taskId ? 'Edit Task' : 'New Task'}
      initialFocusId="task-title"
    >
      {taskId ? (
        <EditTask
          key={`${taskId}:${instanceDate}`}
          taskId={taskId}
          instanceDate={instanceDate}
          onClose={closeTaskDrawer}
        />
      ) : (
        <NewTask drawer={drawer} onClose={closeTaskDrawer} />
      )}
    </ItemSheet>
  );
}

function NewTask({ drawer, onClose }: { drawer: TaskDrawerState; onClose: () => void }) {
  const reminder = useReminderDefaults();
  const { data: categories, error, refetch } = useCategories();

  if (!categories) return <ItemFormStatus error={error} onRetry={refetch} item="task" />;
  return (
    <TaskForm
      defaultValues={valuesForNew(drawer, categories, reminder.minutes)}
      onClose={onClose}
    />
  );
}

interface EditTaskProps {
  taskId: string;
  instanceDate?: string;
  onClose: () => void;
}

function EditTask({ taskId, instanceDate, onClose }: EditTaskProps) {
  const timezone = useUserTimezone();
  const { data, error, refetch } = useTaskToEdit(taskId);

  if (!data) return <ItemFormStatus error={error} onRetry={refetch} item="task" />;
  const { task, reminder } = data;
  // A series is stored once, with the due date of its first occurrence
  const occurrence = { task, dueAt: (isSeries(task) && instanceDate) || task.dueAt };
  return (
    <TaskForm
      occurrence={occurrence}
      defaultValues={valuesOf(occurrence, reminder, timezone)}
      onClose={onClose}
    />
  );
}

// ─── Form ───────────────────────────────────────────────────────────

interface TaskFormProps {
  /** What is being edited; nothing when creating a task. */
  occurrence?: TaskOccurrence;
  /** Read once: later changes must not reset what the user is typing. */
  defaultValues: TaskFormValues;
  onClose: () => void;
}

function TaskForm({ occurrence: loaded, defaultValues, onClose }: TaskFormProps) {
  const timezone = useUserTimezone();
  const { method: reminderMethod } = useReminderDefaults();
  const createTask = useCreateTask();
  const updateTask = useUpdateTask();
  const deleteTask = useDeleteTask();
  const replaceReminder = useReplaceReminder();

  const [occurrence] = useState(loaded);
  const [initial] = useState(defaultValues);
  const isRecurring = !!occurrence && isSeries(occurrence.task);
  const [scopeDialog, setScopeDialog] = useState<
    { action: 'edit'; values: TaskFormValues } | { action: 'delete' } | null
  >(null);

  const {
    register,
    handleSubmit,
    control,
    setFocus,
    formState: { errors },
  } = useForm<TaskFormValues>({ resolver: zodResolver(taskFormSchema), defaultValues: initial });
  const dueDate = useWatch({ control, name: 'dueDate' });

  useEffect(() => setFocus('title'), [setFocus]);

  const isPending =
    createTask.isPending ||
    updateTask.isPending ||
    deleteTask.isPending ||
    replaceReminder.isPending;

  // ─── Submit ─────────────────────────────────────────────────────

  const create = (values: TaskFormValues) => {
    const minutesBefore = reminderMinutes(values.reminder);
    createTask.mutate(
      {
        title: values.title,
        description: textToDescription(values.description) || null,
        dueAt: toDueAt(values, timezone),
        priority: values.priority,
        categoryId: values.categoryId,
        rrule: values.rrule || null,
        ...(minutesBefore !== null && { reminder: { minutesBefore, method: reminderMethod } }),
      },
      { onSuccess: onClose },
    );
  };

  /** A failed step has already said so in a toast. */
  const save = async (values: TaskFormValues, scope?: EditScope) => {
    if (!occurrence) return;
    const { task, dueAt } = occurrence;
    const data = changedFields(values, initial, timezone);
    const changesReminder = values.reminder !== initial.reminder;
    const hasChanges = Object.keys(data).length > 0;

    let targetId = task.id;
    // Changing one occurrence, even only its reminder, first makes it a task of its own
    if (hasChanges || (changesReminder && scope === 'instance')) {
      try {
        const saved = await updateTask.mutateAsync({
          taskId: task.id,
          data: hasChanges ? data : { title: values.title },
          ...(scope && { scope, instanceDate: dueAt ?? undefined }),
        });
        targetId = saved.id;
      } catch {
        return;
      }
    }

    // Without a due date there is nothing left to remind of
    if (changesReminder && values.dueDate) {
      const minutesBefore = reminderMinutes(values.reminder);
      try {
        await replaceReminder.mutateAsync({
          itemType: 'task',
          itemId: targetId,
          previousMinutes: reminderMinutes(initial.reminder),
          next: minutesBefore === null ? null : { minutesBefore, method: reminderMethod },
        });
        if (!hasChanges && scope !== 'instance') toast.success('Reminder updated');
      } catch {
        if (!hasChanges) return;
      }
    }
    onClose();
  };

  const onSubmit = (submitted: TaskFormValues) => {
    const values = withoutOrphans(submitted);
    if (!occurrence) {
      create(values);
      return;
    }
    const hasChanges =
      values.reminder !== initial.reminder ||
      Object.keys(changedFields(values, initial, timezone)).length > 0;
    if (isRecurring && hasChanges) setScopeDialog({ action: 'edit', values });
    else void save(values);
  };

  const handleScopeConfirm = (scope: EditScope) => {
    if (!occurrence || !scopeDialog) return;
    if (scopeDialog.action === 'edit') {
      void save(scopeDialog.values, scope);
      return;
    }
    deleteTask.mutate(
      { taskId: occurrence.task.id, scope, instanceDate: occurrence.dueAt ?? undefined },
      { onSuccess: onClose },
    );
  };

  const handleDelete = () => {
    if (!occurrence) return;
    if (isRecurring) setScopeDialog({ action: 'delete' });
    else deleteTask.mutate({ taskId: occurrence.task.id }, { onSuccess: onClose });
  };

  // ─── Render ─────────────────────────────────────────────────────

  const needsDueDate = dueDate ? undefined : 'Set a due date first.';

  return (
    <>
      <form onSubmit={handleSubmit(onSubmit)} className="mt-6 space-y-5" noValidate>
        <FormField id="task-title" label="Title" error={errors.title?.message}>
          <Input
            placeholder="Task title"
            {...fieldProps('task-title', errors.title?.message)}
            {...register('title')}
          />
        </FormField>

        <div className="grid grid-cols-2 gap-3">
          <FormField id="task-due-date" label="Due date">
            <Input id="task-due-date" type="date" {...register('dueDate')} />
          </FormField>
          {dueDate && (
            <FormField id="task-due-time" label="Due time">
              <Input id="task-due-time" type="time" {...register('dueTime')} />
            </FormField>
          )}
        </div>

        <FormField id="task-description" label="Description" error={errors.description?.message}>
          <textarea
            className={textareaClass}
            placeholder="Add a description..."
            {...fieldProps('task-description', errors.description?.message)}
            {...register('description')}
          />
        </FormField>

        <Controller
          name="priority"
          control={control}
          render={({ field }) => (
            <SelectField
              id="task-priority"
              label="Priority"
              value={field.value}
              onValueChange={field.onChange}
              options={PRIORITY_OPTIONS}
            />
          )}
        />

        {occurrence && (
          <Controller
            name="status"
            control={control}
            render={({ field }) => (
              <SelectField
                id="task-status"
                label="Status"
                value={field.value}
                onValueChange={field.onChange}
                options={STATUS_OPTIONS}
              />
            )}
          />
        )}

        <Controller
          name="categoryId"
          control={control}
          render={({ field }) => (
            <CategoryField
              id="task-category"
              value={field.value}
              onValueChange={field.onChange}
              error={errors.categoryId?.message}
            />
          )}
        />

        <Controller
          name="rrule"
          control={control}
          render={({ field }) => (
            <RecurrenceField
              id="task-repeat"
              value={dueDate ? field.value : ''}
              onValueChange={field.onChange}
              startDate={dueDate}
              item="task"
              disabled={!dueDate}
              hint={needsDueDate}
            />
          )}
        />

        <Controller
          name="reminder"
          control={control}
          render={({ field }) => (
            <ReminderField
              id="task-reminder"
              value={dueDate ? field.value : NO_REMINDER}
              onValueChange={field.onChange}
              atTimeLabel="At due time"
              disabled={!dueDate}
              hint={needsDueDate}
            />
          )}
        />

        <ItemFormFooter
          isEdit={!!occurrence}
          isPending={isPending}
          onCancel={onClose}
          onDelete={handleDelete}
        />
      </form>

      <RecurrenceScopeDialog
        open={!!scopeDialog}
        onClose={() => setScopeDialog(null)}
        onConfirm={handleScopeConfirm}
        action={scopeDialog?.action ?? 'edit'}
        item="task"
        // One occurrence cannot have a rule of its own
        allowInstance={scopeDialog?.action !== 'edit' || scopeDialog.values.rrule === initial.rrule}
      />
    </>
  );
}
