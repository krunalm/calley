import { RefreshCw } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet';

interface ItemSheetProps {
  open: boolean;
  onClose: () => void;
  title: string;
  /** Id of the field to start in */
  initialFocusId: string;
  children: React.ReactNode;
}

/** The side sheet the event and task forms open in. */
export function ItemSheet({ open, onClose, title, initialFocusId, children }: ItemSheetProps) {
  return (
    <Sheet open={open} onOpenChange={(isOpen) => !isOpen && onClose()}>
      <SheetContent
        side="right"
        className="w-full overflow-y-auto sm:max-w-lg"
        aria-describedby={undefined}
        // Focus the title here rather than with `autoFocus`: autoFocus fires
        // during commit, before the dialog's focus scope takes over from the
        // still-closing "New" menu, which pulls focus back and leaves the
        // dialog to fall back to its close button. While the form is still
        // loading, focus waits on the sheet itself.
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          const field = document.getElementById(initialFocusId);
          (field ?? (e.currentTarget as HTMLElement | null))?.focus();
        }}
      >
        <SheetHeader>
          <SheetTitle>{title}</SheetTitle>
        </SheetHeader>
        {children}
      </SheetContent>
    </Sheet>
  );
}

interface ItemFormStatusProps {
  /** Set once loading has failed. */
  error: Error | null;
  onRetry: () => void;
  item: 'event' | 'task';
}

/** Shown in place of the form until what it edits has been loaded. */
export function ItemFormStatus({ error, onRetry, item }: ItemFormStatusProps) {
  if (!error) {
    return (
      <div className="mt-6 space-y-5" role="status" aria-label={`Loading ${item}`}>
        {Array.from({ length: 5 }, (_, i) => (
          <div key={i} className="space-y-1.5">
            <div className="h-3 w-20 animate-pulse rounded bg-[var(--muted)]" />
            <div className="h-10 w-full animate-pulse rounded bg-[var(--muted)]" />
          </div>
        ))}
      </div>
    );
  }
  return (
    <div className="mt-10 flex flex-col items-center gap-4 text-center" role="alert">
      <p className="text-sm text-[var(--muted-foreground)]">
        This {item} could not be loaded. It may have been deleted, or the connection failed.
      </p>
      <Button variant="outline" className="gap-2" onClick={onRetry}>
        <RefreshCw className="h-4 w-4" />
        Try again
      </Button>
    </div>
  );
}

interface ItemFormFooterProps {
  isEdit: boolean;
  isPending: boolean;
  onCancel: () => void;
  onDelete: () => void;
}

export function ItemFormFooter({ isEdit, isPending, onCancel, onDelete }: ItemFormFooterProps) {
  return (
    <SheetFooter className="flex-row gap-2 pt-4">
      {isEdit && (
        <Button type="button" variant="destructive" onClick={onDelete} disabled={isPending}>
          Delete
        </Button>
      )}
      <div className="flex-1" />
      <Button type="button" variant="outline" onClick={onCancel}>
        Cancel
      </Button>
      <Button type="submit" disabled={isPending}>
        {isEdit ? 'Save' : 'Create'}
      </Button>
    </SheetFooter>
  );
}

export const textareaClass =
  'flex min-h-[80px] w-full rounded-[var(--radius)] border border-[var(--input)] bg-[var(--background)] px-3 py-2 text-sm ring-offset-[var(--background)] placeholder:text-[var(--muted-foreground)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50';
