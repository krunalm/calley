import { SelectField } from './SelectField';

/** Form value standing for no reminder. */
export const NO_REMINDER = 'none';

const PRESETS = [
  { value: '5', label: '5 minutes before' },
  { value: '10', label: '10 minutes before' },
  { value: '15', label: '15 minutes before' },
  { value: '30', label: '30 minutes before' },
  { value: '60', label: '1 hour before' },
  { value: '1440', label: '1 day before' },
  { value: '10080', label: '1 week before' },
];

interface ReminderFieldProps {
  id: string;
  /** Minutes before, or `NO_REMINDER`. */
  value: string;
  onValueChange: (value: string) => void;
  /** Label for a reminder without lead time. */
  atTimeLabel: string;
  disabled?: boolean;
  hint?: string;
}

export function ReminderField({ value, atTimeLabel, ...props }: ReminderFieldProps) {
  const options = [
    { value: NO_REMINDER, label: 'No reminder' },
    { value: '0', label: atTimeLabel },
    ...PRESETS,
  ];
  // Reminders made elsewhere can have a lead time that is not among the presets
  if (!options.some((option) => option.value === value)) {
    options.push({ value, label: `${value} minutes before` });
  }

  return <SelectField {...props} label="Reminder" value={value} options={options} />;
}

/** The form value as minutes, or null for no reminder. */
export function reminderMinutes(value: string): number | null {
  return value === NO_REMINDER ? null : Number(value);
}
