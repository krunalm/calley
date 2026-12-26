import { describe, expect, it } from 'vitest';

import {
  applyOptimisticEdit,
  isInScope,
  isOptimistic,
  isSeries,
  occurrenceKey,
  optimisticId,
} from '../occurrence';

const occurrence = (instanceDate: string) => ({
  id: 'series',
  title: 'Standup',
  startAt: instanceDate,
  rrule: 'FREQ=DAILY',
  isRecurringInstance: true,
  instanceDate,
});
const MON = occurrence('2026-03-16T09:00:00.000Z');
const TUE = occurrence('2026-03-17T09:00:00.000Z');
const WED = occurrence('2026-03-18T09:00:00.000Z');
const OTHER = { id: 'other', title: 'Lunch', startAt: '2026-03-17T12:00:00.000Z', rrule: null };
// The same instant as the API might spell it
const TUESDAY = '2026-03-17T09:00:00Z';

describe('isInScope', () => {
  const reached = (scope: 'instance' | 'following' | 'all') =>
    [MON, TUE, WED, OTHER].filter((item) =>
      isInScope(item, { id: 'series', scope, instanceDate: TUESDAY }),
    );

  it('reaches the occurrences the scope says', () => {
    expect(reached('instance')).toEqual([TUE]);
    expect(reached('following')).toEqual([TUE, WED]);
    expect(reached('all')).toEqual([MON, TUE, WED]);
  });
});

describe('applyOptimisticEdit', () => {
  it('changes the title throughout but moves only the edited occurrence', () => {
    const moved = '2026-03-17T10:00:00.000Z';
    const result = applyOptimisticEdit(
      [MON, TUE, WED, OTHER],
      { id: 'series', scope: 'all', instanceDate: TUESDAY },
      { title: 'Daily', startAt: moved },
      ['startAt'],
    );
    expect(result).toEqual([
      { ...MON, title: 'Daily' },
      { ...TUE, title: 'Daily', startAt: moved },
      { ...WED, title: 'Daily' },
      OTHER,
    ]);
  });
});

describe('identity', () => {
  it('tells the occurrences of a series apart', () => {
    expect(occurrenceKey(MON)).not.toBe(occurrenceKey(TUE));
    expect(occurrenceKey(OTHER)).toBe('other');
  });

  it('knows a series and a placeholder', () => {
    expect(isSeries(MON)).toBe(true);
    expect(isSeries(OTHER)).toBe(false);
    expect(isOptimistic({ id: optimisticId() })).toBe(true);
    expect(isOptimistic(OTHER)).toBe(false);
  });
});
