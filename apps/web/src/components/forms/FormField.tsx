import { Label } from '@/components/ui/label';

interface FormFieldProps {
  /** The id of the input inside; the message ids are derived from it. */
  id: string;
  label: string;
  error?: string;
  hint?: string;
  children: React.ReactNode;
}

/** A labelled input with its hint and validation message. */
export function FormField({ id, label, error, hint, children }: FormFieldProps) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {hint && (
        <p id={`${id}-hint`} className="text-xs text-[var(--muted-foreground)]">
          {hint}
        </p>
      )}
      {error && (
        <p id={`${id}-error`} className="text-xs text-[var(--destructive)]" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/** Attributes tying an input to the messages `FormField` renders for it. */
export function fieldProps(id: string, error?: string, hint?: string) {
  const describedBy = [error && `${id}-error`, hint && `${id}-hint`].filter(Boolean).join(' ');
  return {
    id,
    'aria-invalid': !!error,
    'aria-describedby': describedBy || undefined,
  };
}
