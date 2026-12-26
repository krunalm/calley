import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

import { fieldProps, FormField } from './FormField';

export interface SelectOption {
  value: string;
  label: React.ReactNode;
}

interface SelectFieldProps {
  id: string;
  label: string;
  value: string;
  onValueChange: (value: string) => void;
  options: readonly SelectOption[];
  placeholder?: string;
  disabled?: boolean;
  error?: string;
  hint?: string;
}

/** A labelled select. */
export function SelectField({
  id,
  label,
  value,
  onValueChange,
  options,
  placeholder,
  disabled,
  error,
  hint,
}: SelectFieldProps) {
  return (
    <FormField id={id} label={label} error={error} hint={hint}>
      <Select value={value} onValueChange={onValueChange} disabled={disabled}>
        <SelectTrigger {...fieldProps(id, error, hint)}>
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
        <SelectContent>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </FormField>
  );
}
