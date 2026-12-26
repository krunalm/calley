import type { EditScope } from '@calley/shared';

/** What events and tasks have in common as far as repetition is concerned. */
interface CalendarItem {
  id: string;
  rrule: string | null;
  isRecurringInstance?: boolean;
  instanceDate?: string;
}

/** Identifies which item — and which occurrence of it — a change is aimed at. */
export interface OccurrenceTarget {
  id: string;
  scope?: EditScope;
  instanceDate?: string;
}

const OPTIMISTIC_PREFIX = 'optimistic-';

/**
 * A key unique per rendered occurrence. All occurrences of a series share the
 * parent's id, so the id alone is not enough.
 */
export function occurrenceKey(item: Pick<CalendarItem, 'id' | 'instanceDate'>): string {
  return item.instanceDate ? `${item.id}:${item.instanceDate}` : item.id;
}

/**
 * Whether edits need a scope. Only the series itself does: an occurrence that was
 * edited on its own is stored without a rule and is changed directly.
 */
export function isSeries(item: Pick<CalendarItem, 'rrule' | 'isRecurringInstance'>): boolean {
  return !!item.rrule || !!item.isRecurringInstance;
}

export function optimisticId(): string {
  return `${OPTIMISTIC_PREFIX}${Date.now()}`;
}

/** An item shown before the server has confirmed it; it cannot be opened or edited yet. */
export function isOptimistic(item: Pick<CalendarItem, 'id'>): boolean {
  return item.id.startsWith(OPTIMISTIC_PREFIX);
}

function sameInstant(a: string | undefined, b: string | undefined): boolean {
  return !!a && !!b && Date.parse(a) === Date.parse(b);
}

/** Whether a cached item is the exact occurrence that was edited. */
export function isTargetOccurrence(item: CalendarItem, target: OccurrenceTarget): boolean {
  if (item.id !== target.id) return false;
  if (!isSeries(item) || !target.instanceDate) return true;
  return sameInstant(item.instanceDate, target.instanceDate);
}

/** Whether a change with the given scope reaches a cached item. */
export function isInScope(item: CalendarItem, target: OccurrenceTarget): boolean {
  if (item.id !== target.id) return false;
  if (!isSeries(item) || !target.scope || target.scope === 'all') return true;
  if (target.scope === 'instance') return isTargetOccurrence(item, target);
  if (!item.instanceDate || !target.instanceDate) return true;
  return Date.parse(item.instanceDate) >= Date.parse(target.instanceDate);
}

/**
 * Apply an edit to cached items ahead of the server's answer.
 *
 * Fields such as the title change on every occurrence in scope. The dates belong to
 * the edited occurrence alone — copying them onto the rest would stack the whole
 * series on one day — so the others keep theirs until the refetch.
 */
export function applyOptimisticEdit<T extends CalendarItem>(
  items: T[],
  target: OccurrenceTarget,
  data: Partial<T>,
  dateFields: readonly (keyof T)[],
): T[] {
  const shared = { ...data };
  for (const field of dateFields) delete shared[field];

  return items.map((item) => {
    if (isTargetOccurrence(item, target)) return { ...item, ...data };
    return isInScope(item, target) ? { ...item, ...shared } : item;
  });
}
