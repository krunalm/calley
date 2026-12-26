import { lazy, Suspense, useState } from 'react';

import { SelectField } from './SelectField';

const LazyRecurrenceBuilderModal = lazy(() =>
  import('@/components/events/RecurrenceBuilder').then((m) => ({
    default: m.RecurrenceBuilderModal,
  })),
);

const NEVER = '_none';
/** Opens the builder for a new rule. */
const CUSTOM = '_custom';
/** Stands for the rule in place when it is not one of the presets. */
const CURRENT_CUSTOM = '_custom_set';

const PRESETS = [
  { value: NEVER, label: 'Does not repeat' },
  { value: 'FREQ=DAILY', label: 'Daily' },
  { value: 'FREQ=WEEKLY', label: 'Weekly' },
  { value: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', label: 'Weekdays' },
  { value: 'FREQ=MONTHLY', label: 'Monthly' },
  { value: 'FREQ=YEARLY', label: 'Yearly' },
];

interface RecurrenceFieldProps {
  id: string;
  /** The RRULE, or an empty string for something that does not repeat. */
  value: string;
  onValueChange: (value: string) => void;
  /** First day of the series (YYYY-MM-DD), which rules like "monthly" refer to. */
  startDate: string;
  /** What repeats, for the wording of the builder. */
  item: 'event' | 'task';
  disabled?: boolean;
  hint?: string;
}

/** How often something repeats: a preset, or a rule made in the builder. */
export function RecurrenceField({
  id,
  value,
  onValueChange,
  startDate,
  item,
  disabled,
  hint,
}: RecurrenceFieldProps) {
  const [builderOpen, setBuilderOpen] = useState(false);
  const isCustom = !!value && !PRESETS.some((preset) => preset.value === value);

  const handleChange = (next: string) => {
    if (next === CUSTOM) setBuilderOpen(true);
    else if (next !== CURRENT_CUSTOM) onValueChange(next === NEVER ? '' : next);
  };

  return (
    <>
      <SelectField
        id={id}
        label="Repeat"
        value={isCustom ? CURRENT_CUSTOM : value || NEVER}
        onValueChange={handleChange}
        options={[
          ...PRESETS,
          ...(isCustom ? [{ value: CURRENT_CUSTOM, label: 'Custom rule' }] : []),
          { value: CUSTOM, label: isCustom ? 'Change custom rule...' : 'Custom...' },
        ]}
        disabled={disabled}
        hint={hint}
      />
      {builderOpen && (
        <Suspense fallback={null}>
          <LazyRecurrenceBuilderModal
            onClose={() => setBuilderOpen(false)}
            initialRrule={value}
            startDate={startDate}
            item={item}
            onSave={onValueChange}
          />
        </Suspense>
      )}
    </>
  );
}
