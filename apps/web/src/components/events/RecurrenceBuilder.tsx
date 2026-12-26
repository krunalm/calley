import { format, getDate, parseISO } from 'date-fns';
import { useMemo, useState } from 'react';

import { SelectField } from '@/components/forms/SelectField';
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
import { useDisplayPreferences } from '@/hooks/use-display-preferences';
import { useUserTimezone } from '@/hooks/use-user-timezone';
import { buildRule, nthWeekdayOf, parseRule, previewRule } from '@/lib/recurrence-rule';

import type { EndType, Frequency, RuleDraft } from '@/lib/recurrence-rule';

interface RecurrenceBuilderModalProps {
  /** Called when it is done, saved or not. Mounted while it is open. */
  onClose: () => void;
  /** The rule to change; empty to start a new one */
  initialRrule: string;
  /** First day of the series, YYYY-MM-DD */
  startDate: string;
  item: 'event' | 'task';
  onSave: (rrule: string) => void;
}

const FREQUENCY_NOUNS: Record<Frequency, string> = {
  DAILY: 'day',
  WEEKLY: 'week',
  MONTHLY: 'month',
  YEARLY: 'year',
};

const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const ORDINALS: Record<number, string> = {
  1: 'first',
  2: 'second',
  3: 'third',
  4: 'fourth',
  5: 'fifth',
  [-1]: 'last',
};

const PREVIEW_COUNT = 5;
const MAX_INTERVAL = 99;
const MAX_COUNT = 999;

function validate(draft: RuleDraft, startDate: string): string | null {
  if (!Number.isInteger(draft.interval) || draft.interval < 1 || draft.interval > MAX_INTERVAL) {
    return `Interval must be between 1 and ${MAX_INTERVAL}`;
  }
  if (draft.frequency === 'WEEKLY' && draft.weekdays.length === 0) {
    return 'Select at least one day of the week';
  }
  if (draft.endType === 'count') {
    if (!Number.isInteger(draft.count) || draft.count < 1 || draft.count > MAX_COUNT) {
      return `Occurrences must be between 1 and ${MAX_COUNT}`;
    }
  }
  if (draft.endType === 'until') {
    if (!draft.until) return 'End date is required';
    if (draft.until < startDate) return 'End date must not be before the start date';
  }
  return null;
}

export function RecurrenceBuilderModal({
  onClose,
  initialRrule,
  startDate,
  item,
  onSave,
}: RecurrenceBuilderModalProps) {
  const timezone = useUserTimezone();
  const { weekStartsOn } = useDisplayPreferences();
  const [draft, setDraft] = useState(() => parseRule(initialRrule, startDate, timezone));
  const [showError, setShowError] = useState(false);

  const update = (changes: Partial<RuleDraft>) => setDraft((prev) => ({ ...prev, ...changes }));

  const error = validate(draft, startDate);
  const preview = useMemo(
    () => (validate(draft, startDate) ? [] : previewRule(draft, startDate, PREVIEW_COUNT)),
    [draft, startDate],
  );

  // rrule.js counts from Monday; list the days in the order the calendar shows them
  const weekdayOrder = weekStartsOn === 1 ? [0, 1, 2, 3, 4, 5, 6] : [6, 0, 1, 2, 3, 4, 5];
  const toggleWeekday = (day: number) =>
    update({
      weekdays: draft.weekdays.includes(day)
        ? draft.weekdays.filter((d) => d !== day)
        : [...draft.weekdays, day],
    });

  const nth = draft.nthWeekday ?? nthWeekdayOf(startDate);
  const monthDay = draft.monthDay ?? getDate(parseISO(startDate));

  const handleSave = () => {
    if (error) {
      setShowError(true);
      return;
    }
    onSave(buildRule(draft, timezone));
    onClose();
  };

  const endOption = (endType: EndType, label: string, children?: React.ReactNode) => (
    <div className="flex items-center gap-2">
      <label className="flex cursor-pointer items-center gap-2 text-sm">
        <input
          type="radio"
          name="recurrence-end"
          className="accent-[var(--primary)]"
          checked={draft.endType === endType}
          onChange={() => update({ endType })}
        />
        {label}
      </label>
      {children}
    </div>
  );

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Custom Recurrence</DialogTitle>
          <DialogDescription>Configure how often this {item} repeats.</DialogDescription>
        </DialogHeader>

        <div className="space-y-5 py-2">
          {/* Frequency + Interval */}
          <div className="grid grid-cols-[5rem_1fr] items-end gap-2">
            <div className="space-y-1.5">
              <Label htmlFor="recurrence-interval">Every</Label>
              <Input
                id="recurrence-interval"
                type="number"
                min={1}
                max={MAX_INTERVAL}
                value={draft.interval || ''}
                onChange={(e) => update({ interval: Number(e.target.value) })}
              />
            </div>
            <SelectField
              id="recurrence-frequency"
              label="Period"
              value={draft.frequency}
              onValueChange={(value) => update({ frequency: value as Frequency })}
              options={Object.entries(FREQUENCY_NOUNS).map(([value, noun]) => ({
                value,
                label: draft.interval > 1 ? `${noun}s` : noun,
              }))}
            />
          </div>

          {/* Weekly: days of the week */}
          {draft.frequency === 'WEEKLY' && (
            <fieldset className="space-y-1.5">
              <legend className="text-sm font-medium leading-none">Repeat on</legend>
              <div className="flex flex-wrap gap-1.5">
                {weekdayOrder.map((day) => (
                  <button
                    key={day}
                    type="button"
                    onClick={() => toggleWeekday(day)}
                    className={`flex h-9 w-11 items-center justify-center rounded-[var(--radius)] border text-xs font-medium transition-colors ${
                      draft.weekdays.includes(day)
                        ? 'border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]'
                        : 'border-[var(--input)] bg-[var(--background)] hover:bg-[var(--accent-ui)]'
                    }`}
                    aria-label={WEEKDAYS[day]}
                    aria-pressed={draft.weekdays.includes(day)}
                  >
                    {WEEKDAYS[day].slice(0, 3)}
                  </button>
                ))}
              </div>
            </fieldset>
          )}

          {/* Monthly: day of the month or nth weekday */}
          {draft.frequency === 'MONTHLY' && (
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium leading-none">Repeat on</legend>
              <label className="flex cursor-pointer items-center gap-2 text-sm">
                <input
                  type="radio"
                  name="recurrence-monthly"
                  className="accent-[var(--primary)]"
                  checked={!draft.nthWeekday}
                  onChange={() => update({ nthWeekday: null })}
                />
                Day {monthDay} of the month
              </label>
              <label className="flex cursor-pointer items-center gap-2 text-sm">
                <input
                  type="radio"
                  name="recurrence-monthly"
                  className="accent-[var(--primary)]"
                  checked={!!draft.nthWeekday}
                  onChange={() => update({ nthWeekday: nth })}
                />
                The {ORDINALS[nth.n] ?? `${nth.n}th`} {WEEKDAYS[nth.weekday]}
              </label>
            </fieldset>
          )}

          {/* End condition */}
          <fieldset className="space-y-2.5">
            <legend className="text-sm font-medium leading-none">Ends</legend>
            {endOption('never', 'Never')}
            {endOption(
              'count',
              'After',
              <>
                <Input
                  type="number"
                  min={1}
                  max={MAX_COUNT}
                  value={draft.endType === 'count' ? draft.count || '' : ''}
                  onChange={(e) => update({ count: Number(e.target.value) })}
                  className="w-20"
                  aria-label="Number of occurrences"
                  disabled={draft.endType !== 'count'}
                />
                <span className="text-sm">occurrences</span>
              </>,
            )}
            {endOption(
              'until',
              'On',
              <Input
                type="date"
                value={draft.endType === 'until' ? draft.until : ''}
                onChange={(e) => update({ until: e.target.value })}
                className="w-40"
                aria-label="Last day"
                disabled={draft.endType !== 'until'}
                min={startDate}
              />,
            )}
          </fieldset>

          {/* Preview */}
          {preview.length > 0 && (
            <div className="space-y-1.5 text-xs text-[var(--muted-foreground)]">
              <p className="text-sm font-medium leading-none">Next occurrences</p>
              <ul className="space-y-0.5" aria-label="Next occurrences">
                {preview.map((day) => (
                  <li key={day.getTime()} className="flex items-center gap-1.5">
                    <span className="inline-block h-1.5 w-1.5 rounded-full bg-[var(--primary)]" />
                    {format(day, 'EEE, MMM d, yyyy')}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {showError && error && (
            <p className="text-xs text-[var(--destructive)]" role="alert">
              {error}
            </p>
          )}
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="button" onClick={handleSave}>
            Done
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
