import { zodResolver } from '@hookform/resolvers/zod';
import { addHours, endOfDay, format, parseISO, startOfDay } from 'date-fns';
import { toZonedTime } from 'date-fns-tz';
import { useEffect, useMemo, useState } from 'react';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { toast } from 'sonner';
import { z } from 'zod';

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
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useCategories } from '@/hooks/use-categories';
import { useCreateEvent, useDeleteEvent, useUpdateEvent } from '@/hooks/use-event-mutations';
import { useEventToEdit, useLastOpened } from '@/hooks/use-item-form';
import { useReplaceReminder } from '@/hooks/use-reminders';
import { useUserTimezone } from '@/hooks/use-user-timezone';
import { toCalendarDate, toInstant } from '@/lib/calendar-dates';
import { descriptionToText, textToDescription } from '@/lib/description';
import { isSeries } from '@/lib/occurrence';
import { useReminderDefaults } from '@/stores/notification-preferences';
import { useUIStore } from '@/stores/ui-store';

import { RecurrenceScopeDialog } from './RecurrenceScopeDialog';

import type { EventDrawerState } from '@/stores/ui-store';
import type {
  CalendarCategory,
  EditScope,
  Event,
  Reminder,
  UpdateEventInput,
} from '@calley/shared';

// ─── Form Schema ────────────────────────────────────────────────────
// No transforms here — react-hook-form requires input === output types.

const eventFormBaseSchema = z.object({
  title: z
    .string()
    .trim()
    .min(1, 'Title is required')
    .max(200, 'Title must be at most 200 characters'),
  description: z.string().max(5000, 'Description must be at most 5000 characters'),
  location: z.string().max(500, 'Location must be at most 500 characters'),
  startDate: z.string().min(1, 'Start date is required'),
  startTime: z.string(),
  endDate: z.string().min(1, 'End date is required'),
  endTime: z.string(),
  isAllDay: z.boolean(),
  categoryId: z.string().min(1, 'Category is required'),
  color: z.string(),
  visibility: z.enum(['public', 'private']),
  rrule: z.string(),
  reminder: z.string(),
});

type EventFormValues = z.infer<typeof eventFormBaseSchema>;

const TIME_FIELDS = ['startDate', 'startTime', 'endDate', 'endTime', 'isAllDay'] as const;

/** The instants the form's dates and times stand for in the user's timezone. */
function toTimes(values: EventFormValues, timezone: string) {
  const start = values.isAllDay
    ? startOfDay(parseISO(values.startDate))
    : parseISO(`${values.startDate}T${values.startTime}`);
  // All-day events run to the last second of their last day
  const end = values.isAllDay
    ? endOfDay(parseISO(values.endDate))
    : parseISO(`${values.endDate}T${values.endTime}`);
  return {
    startAt: toInstant(start, timezone),
    endAt: toInstant(end, timezone),
    isAllDay: values.isAllDay,
  };
}

function createEventFormSchema(timezone: string) {
  return eventFormBaseSchema.superRefine((values, ctx) => {
    if (!values.startDate || !values.endDate) return;

    if (values.isAllDay) {
      if (values.endDate < values.startDate) {
        ctx.addIssue({
          code: 'custom',
          path: ['endDate'],
          message: 'End date must not be before start date',
        });
      }
      return;
    }

    if (!values.startTime) {
      ctx.addIssue({ code: 'custom', path: ['startTime'], message: 'Start time is required' });
    }
    if (!values.endTime) {
      ctx.addIssue({ code: 'custom', path: ['endTime'], message: 'End time is required' });
    }
    if (!values.startTime || !values.endTime) return;

    const { startAt, endAt } = toTimes(values, timezone);
    if (startAt >= endAt) {
      ctx.addIssue({
        code: 'custom',
        path: ['endTime'],
        message: 'End time must be after start time',
      });
    }
  });
}

// ─── Default Values ─────────────────────────────────────────────────

function dateValues(start: Date, end: Date) {
  return {
    startDate: format(start, 'yyyy-MM-dd'),
    startTime: format(start, 'HH:mm'),
    endDate: format(end, 'yyyy-MM-dd'),
    endTime: format(end, 'HH:mm'),
  };
}

function valuesOf(event: Event, reminder: Reminder | null, timezone: string): EventFormValues {
  return {
    title: event.title,
    description: descriptionToText(event.description),
    location: event.location ?? '',
    ...dateValues(toCalendarDate(event.startAt, timezone), toCalendarDate(event.endAt, timezone)),
    isAllDay: event.isAllDay,
    categoryId: event.categoryId,
    color: event.color ?? '',
    visibility: event.visibility,
    rrule: event.rrule ?? '',
    reminder: reminder ? String(reminder.minutesBefore) : NO_REMINDER,
  };
}

function valuesForNew(
  drawer: EventDrawerState,
  categories: CalendarCategory[],
  reminder: string,
  timezone: string,
): EventFormValues {
  const now = toZonedTime(new Date(), timezone);
  let start = drawer.defaultTime;
  if (!start) {
    // The day may have been picked without a time, so begin at the current hour
    start = startOfDay(drawer.defaultDate ?? now);
    start.setHours(now.getHours());
  }
  const isAllDay = drawer.defaultAllDay ?? false;
  const dates = dateValues(start, addHours(start, 1));
  const category = categories.find((c) => c.isDefault) ?? categories[0];

  return {
    title: drawer.defaultTitle ?? '',
    description: '',
    location: '',
    ...dates,
    // An hour from 11 PM ends tomorrow, which a whole day does not
    endDate: isAllDay ? dates.startDate : dates.endDate,
    isAllDay,
    categoryId: category?.id ?? '',
    color: '',
    visibility: 'private',
    rrule: '',
    reminder,
  };
}

/**
 * Only what was changed. Anything sent applies to every occurrence in scope and
 * overwrites edits made elsewhere since, so untouched fields have to stay out of it.
 */
function changedFields(
  values: EventFormValues,
  initial: EventFormValues,
  timezone: string,
): UpdateEventInput {
  const changed = (field: keyof EventFormValues) => values[field] !== initial[field];
  return {
    ...(changed('title') && { title: values.title }),
    ...(changed('description') && {
      description: textToDescription(values.description) || null,
    }),
    ...(changed('location') && { location: values.location || null }),
    ...(changed('categoryId') && { categoryId: values.categoryId }),
    ...(changed('color') && { color: values.color || null }),
    ...(changed('visibility') && { visibility: values.visibility }),
    ...(changed('rrule') && { rrule: values.rrule || null }),
    ...(TIME_FIELDS.some(changed) && toTimes(values, timezone)),
  };
}

// ─── Drawer ─────────────────────────────────────────────────────────

const COLOR_PRESETS = [
  '#EF4444',
  '#F97316',
  '#F59E0B',
  '#10B981',
  '#3B82F6',
  '#6366F1',
  '#8B5CF6',
  '#EC4899',
];

export function EventDrawer() {
  const eventDrawer = useUIStore((s) => s.eventDrawer);
  const closeEventDrawer = useUIStore((s) => s.closeEventDrawer);
  const drawer = useLastOpened(eventDrawer);
  const { eventId, instanceDate } = drawer;

  return (
    <ItemSheet
      open={eventDrawer.open}
      onClose={closeEventDrawer}
      title={eventId ? 'Edit Event' : 'New Event'}
      initialFocusId="event-title"
    >
      {eventId ? (
        <EditEvent
          key={`${eventId}:${instanceDate}`}
          eventId={eventId}
          instanceDate={instanceDate}
          onClose={closeEventDrawer}
        />
      ) : (
        <NewEvent drawer={drawer} onClose={closeEventDrawer} />
      )}
    </ItemSheet>
  );
}

function NewEvent({ drawer, onClose }: { drawer: EventDrawerState; onClose: () => void }) {
  const timezone = useUserTimezone();
  const reminder = useReminderDefaults();
  const { data: categories, error, refetch } = useCategories();

  if (!categories) return <ItemFormStatus error={error} onRetry={refetch} item="event" />;
  return (
    <EventForm
      defaultValues={valuesForNew(drawer, categories, reminder.minutes, timezone)}
      onClose={onClose}
    />
  );
}

interface EditEventProps {
  eventId: string;
  instanceDate?: string;
  onClose: () => void;
}

function EditEvent({ eventId, instanceDate, onClose }: EditEventProps) {
  const timezone = useUserTimezone();
  const { data, error, refetch } = useEventToEdit(eventId, instanceDate);

  if (!data) return <ItemFormStatus error={error} onRetry={refetch} item="event" />;
  return (
    <EventForm
      event={data.event}
      defaultValues={valuesOf(data.event, data.reminder, timezone)}
      onClose={onClose}
    />
  );
}

// ─── Form ───────────────────────────────────────────────────────────

interface EventFormProps {
  /** The event being edited; none when creating one. */
  event?: Event;
  /** Read once: later changes must not reset what the user is typing. */
  defaultValues: EventFormValues;
  onClose: () => void;
}

function EventForm({ event: loadedEvent, defaultValues, onClose }: EventFormProps) {
  const timezone = useUserTimezone();
  const { method: reminderMethod } = useReminderDefaults();
  const createEvent = useCreateEvent();
  const updateEvent = useUpdateEvent();
  const deleteEvent = useDeleteEvent();
  const replaceReminder = useReplaceReminder();

  const [event] = useState(loadedEvent);
  const [initial] = useState(defaultValues);
  const isRecurring = !!event && isSeries(event);
  const [scopeDialog, setScopeDialog] = useState<
    { action: 'edit'; values: EventFormValues } | { action: 'delete' } | null
  >(null);

  const schema = useMemo(() => createEventFormSchema(timezone), [timezone]);
  const {
    register,
    handleSubmit,
    control,
    setFocus,
    formState: { errors },
  } = useForm<EventFormValues>({ resolver: zodResolver(schema), defaultValues: initial });
  const isAllDay = useWatch({ control, name: 'isAllDay' });
  const startDate = useWatch({ control, name: 'startDate' });

  useEffect(() => setFocus('title'), [setFocus]);

  const isPending =
    createEvent.isPending ||
    updateEvent.isPending ||
    deleteEvent.isPending ||
    replaceReminder.isPending;

  // ─── Submit ─────────────────────────────────────────────────────

  const create = (values: EventFormValues) => {
    const minutesBefore = reminderMinutes(values.reminder);
    createEvent.mutate(
      {
        title: values.title,
        description: textToDescription(values.description) || null,
        location: values.location || null,
        ...toTimes(values, timezone),
        categoryId: values.categoryId,
        color: values.color || null,
        visibility: values.visibility,
        rrule: values.rrule || null,
        ...(minutesBefore !== null && { reminder: { minutesBefore, method: reminderMethod } }),
      },
      { onSuccess: onClose },
    );
  };

  /** A failed step has already said so in a toast. */
  const save = async (edited: Event, values: EventFormValues, scope?: EditScope) => {
    const data = changedFields(values, initial, timezone);
    const hasChanges = Object.keys(data).length > 0;

    let targetId = edited.id;
    if (hasChanges) {
      try {
        const saved = await updateEvent.mutateAsync({
          eventId: edited.id,
          data,
          ...(scope && { scope, instanceDate: edited.instanceDate ?? edited.startAt }),
        });
        // Reminders belong to a series rather than to one occurrence of it, and "this
        // and following" continues as a new series
        if (scope !== 'instance') targetId = saved.id;
      } catch {
        return;
      }
    }

    if (values.reminder !== initial.reminder) {
      const minutesBefore = reminderMinutes(values.reminder);
      try {
        await replaceReminder.mutateAsync({
          itemType: 'event',
          itemId: targetId,
          previousMinutes: reminderMinutes(initial.reminder),
          next: minutesBefore === null ? null : { minutesBefore, method: reminderMethod },
        });
        if (!hasChanges) toast.success('Reminder updated');
      } catch {
        if (!hasChanges) return;
      }
    }
    onClose();
  };

  const onSubmit = (values: EventFormValues) => {
    if (!event) {
      create(values);
      return;
    }
    const hasChanges = Object.keys(changedFields(values, initial, timezone)).length > 0;
    if (isRecurring && hasChanges) setScopeDialog({ action: 'edit', values });
    else void save(event, values);
  };

  const handleScopeConfirm = (scope: EditScope) => {
    if (!event || !scopeDialog) return;
    if (scopeDialog.action === 'edit') {
      void save(event, scopeDialog.values, scope);
      return;
    }
    deleteEvent.mutate(
      { eventId: event.id, scope, instanceDate: event.instanceDate ?? event.startAt },
      { onSuccess: onClose },
    );
  };

  const handleDelete = () => {
    if (!event) return;
    if (isRecurring) setScopeDialog({ action: 'delete' });
    else deleteEvent.mutate({ eventId: event.id }, { onSuccess: onClose });
  };

  // ─── Render ─────────────────────────────────────────────────────

  const dateInput = (
    name: 'startDate' | 'startTime' | 'endDate' | 'endTime',
    id: string,
    label: string,
    type: 'date' | 'time',
  ) => (
    <FormField id={id} label={label} error={errors[name]?.message}>
      <Input type={type} {...fieldProps(id, errors[name]?.message)} {...register(name)} />
    </FormField>
  );

  return (
    <>
      <form onSubmit={handleSubmit(onSubmit)} className="mt-6 space-y-5" noValidate>
        <FormField id="event-title" label="Title" error={errors.title?.message}>
          <Input
            placeholder="Event title"
            {...fieldProps('event-title', errors.title?.message)}
            {...register('title')}
          />
        </FormField>

        <div className="flex items-center gap-2">
          <Controller
            name="isAllDay"
            control={control}
            render={({ field }) => (
              <Checkbox
                id="event-all-day"
                checked={field.value}
                onCheckedChange={(checked) => field.onChange(checked === true)}
              />
            )}
          />
          <Label htmlFor="event-all-day" className="cursor-pointer">
            All-day event
          </Label>
        </div>

        <div className="grid grid-cols-2 gap-3">
          {dateInput('startDate', 'event-start-date', 'Start date', 'date')}
          {!isAllDay && dateInput('startTime', 'event-start-time', 'Start time', 'time')}
        </div>
        <div className="grid grid-cols-2 gap-3">
          {dateInput('endDate', 'event-end-date', 'End date', 'date')}
          {!isAllDay && dateInput('endTime', 'event-end-time', 'End time', 'time')}
        </div>

        <FormField id="event-description" label="Description" error={errors.description?.message}>
          <textarea
            className={textareaClass}
            placeholder="Add a description..."
            {...fieldProps('event-description', errors.description?.message)}
            {...register('description')}
          />
        </FormField>

        <FormField id="event-location" label="Location" error={errors.location?.message}>
          <Input
            placeholder="Add location"
            {...fieldProps('event-location', errors.location?.message)}
            {...register('location')}
          />
        </FormField>

        <Controller
          name="categoryId"
          control={control}
          render={({ field }) => (
            <CategoryField
              id="event-category"
              value={field.value}
              onValueChange={field.onChange}
              error={errors.categoryId?.message}
            />
          )}
        />

        <Controller
          name="color"
          control={control}
          render={({ field }) => <ColorField value={field.value} onChange={field.onChange} />}
        />

        <Controller
          name="visibility"
          control={control}
          render={({ field }) => (
            <SelectField
              id="event-visibility"
              label="Visibility"
              value={field.value}
              onValueChange={field.onChange}
              options={[
                { value: 'private', label: 'Private' },
                { value: 'public', label: 'Public' },
              ]}
            />
          )}
        />

        <Controller
          name="rrule"
          control={control}
          render={({ field }) => (
            <RecurrenceField
              id="event-repeat"
              value={field.value}
              onValueChange={field.onChange}
              startDate={startDate}
              item="event"
              disabled={!startDate}
            />
          )}
        />

        <Controller
          name="reminder"
          control={control}
          render={({ field }) => (
            <ReminderField
              id="event-reminder"
              value={field.value}
              onValueChange={field.onChange}
              atTimeLabel="At time of event"
              hint={isRecurring ? 'Applies to every occurrence of this event.' : undefined}
            />
          )}
        />

        <ItemFormFooter
          isEdit={!!event}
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
        // One occurrence cannot have a rule of its own
        allowInstance={scopeDialog?.action !== 'edit' || scopeDialog.values.rrule === initial.rrule}
      />
    </>
  );
}

function ColorField({ value, onChange }: { value: string; onChange: (color: string) => void }) {
  return (
    <div className="space-y-1.5" role="group" aria-labelledby="event-color-label">
      <Label id="event-color-label">Color override</Label>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className={`h-7 w-7 rounded-full border-2 ${
            value ? 'border-transparent' : 'border-[var(--primary)]'
          } bg-[var(--muted)] text-[10px] font-medium`}
          onClick={() => onChange('')}
          aria-label="No color override"
          aria-pressed={!value}
          title="Category default"
        >
          &mdash;
        </button>
        {COLOR_PRESETS.map((color) => (
          <button
            key={color}
            type="button"
            className={`h-7 w-7 rounded-full border-2 ${
              value === color ? 'border-[var(--foreground)]' : 'border-transparent'
            }`}
            style={{ backgroundColor: color }}
            onClick={() => onChange(color)}
            aria-label={`Color ${color}`}
            aria-pressed={value === color}
          />
        ))}
      </div>
    </div>
  );
}
