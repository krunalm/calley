import { CloudOff, RefreshCw } from 'lucide-react';

import { Button } from '@/components/ui/button';

interface CalendarLoadErrorProps {
  onRetry: () => void;
  /** What failed to load */
  subject?: string;
}

/** Shown instead of an empty calendar, which would claim there is nothing planned. */
export function CalendarLoadError({ onRetry, subject = 'Your calendar' }: CalendarLoadErrorProps) {
  return (
    <div className="flex h-full min-h-[300px] items-center justify-center p-6" role="alert">
      <div className="flex max-w-md flex-col items-center text-center">
        <CloudOff className="mb-3 h-8 w-8 text-[var(--muted-foreground)]" aria-hidden="true" />
        <p className="mb-1 font-semibold">{subject} could not be loaded</p>
        <p className="mb-4 text-sm text-[var(--muted-foreground)]">
          Nothing is lost. Check your connection and try again.
        </p>
        <Button variant="outline" className="gap-2" onClick={onRetry}>
          <RefreshCw className="h-4 w-4" />
          Try again
        </Button>
      </div>
    </div>
  );
}
