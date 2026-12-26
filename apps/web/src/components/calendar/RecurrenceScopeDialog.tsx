import { useState } from 'react';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

import type { EditScope } from '@calley/shared';

interface RecurrenceScopeDialogProps {
  open: boolean;
  onClose: () => void;
  onConfirm: (scope: EditScope) => void;
  action: 'edit' | 'delete';
  /** What is being changed; tasks and events share this dialog. */
  item?: 'event' | 'task';
  /** False for a change that has no meaning for a single occurrence, like the rule itself. */
  allowInstance?: boolean;
}

const SCOPE_OPTIONS: { value: EditScope; label: (item: string) => string; description: string }[] =
  [
    {
      value: 'instance',
      label: (item) => `This ${item}`,
      description: 'Only this occurrence will be affected',
    },
    {
      value: 'following',
      label: (item) => `This and following ${item}s`,
      description: 'This and all future occurrences will be affected',
    },
    {
      value: 'all',
      label: (item) => `All ${item}s`,
      description: 'Every occurrence in the series will be affected',
    },
  ];

/**
 * Inner content that mounts fresh each time the dialog opens,
 * ensuring selected scope always resets to the narrowest one.
 */
function ScopeDialogBody({
  onClose,
  onConfirm,
  action,
  item = 'event',
  allowInstance = true,
}: Omit<RecurrenceScopeDialogProps, 'open'>) {
  const options = allowInstance
    ? SCOPE_OPTIONS
    : SCOPE_OPTIONS.filter((option) => option.value !== 'instance');
  const [selected, setSelected] = useState<EditScope>(options[0].value);

  const handleConfirm = () => {
    onConfirm(selected);
    onClose();
  };

  return (
    <DialogContent className="sm:max-w-md">
      <DialogHeader>
        <DialogTitle>
          {action === 'edit' ? 'Edit' : 'Delete'} recurring {item}
        </DialogTitle>
        <DialogDescription>
          This is a recurring {item}. Which {item}s do you want to {action}?
        </DialogDescription>
      </DialogHeader>

      <div className="space-y-2 py-2">
        {options.map((option) => (
          <label
            key={option.value}
            className="flex cursor-pointer items-start gap-3 rounded-[var(--radius)] border border-[var(--border)] p-3 transition-colors hover:bg-[var(--accent-ui)] has-[:checked]:border-[var(--primary)] has-[:checked]:bg-[color-mix(in_srgb,var(--primary)_5%,transparent)]"
          >
            <input
              type="radio"
              name="recurrence-scope"
              value={option.value}
              checked={selected === option.value}
              onChange={() => setSelected(option.value)}
              className="mt-0.5 accent-[var(--primary)]"
            />
            <div>
              <div className="text-sm font-medium">{option.label(item)}</div>
              <div className="text-xs text-[var(--muted-foreground)]">{option.description}</div>
            </div>
          </label>
        ))}
      </div>

      <DialogFooter>
        <Button variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button variant={action === 'delete' ? 'destructive' : 'default'} onClick={handleConfirm}>
          {action === 'edit' ? 'Save' : 'Delete'}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}

export function RecurrenceScopeDialog({ open, onClose, ...body }: RecurrenceScopeDialogProps) {
  return (
    <Dialog open={open} onOpenChange={(isOpen) => !isOpen && onClose()}>
      {open && <ScopeDialogBody onClose={onClose} {...body} />}
    </Dialog>
  );
}
