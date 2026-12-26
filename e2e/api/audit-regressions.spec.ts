import { newApiSession, SESSION_COOKIE } from '../support/api';
import { expect, test } from '../support/fixtures';

import type { ApiEvent, ApiReminder, ApiSession, ApiTask } from '../support/api';

/**
 * Behaviour fixed in the 2026-12 audit (AUDIT-ROADMAP-2026-12-26.md). Every one of these
 * failed against a real database before the fix, while the mocked unit tests passed.
 */

const DAY_1 = '2031-06-01T10:00:00.000Z';
const june = (day: number, hour = 10) =>
  `2031-06-${String(day).padStart(2, '0')}T${hour}:00:00.000Z`;

async function series(
  api: ApiSession,
  categoryId: string,
  overrides: Record<string, unknown> = {},
): Promise<ApiEvent> {
  return api.createEvent({
    title: 'Series',
    startAt: DAY_1,
    endAt: june(1, 11),
    categoryId,
    rrule: 'FREQ=DAILY;COUNT=20',
    ...overrides,
  });
}

/** Start times of a series inside a window. */
async function starts(api: ApiSession, id: string, from: string, to: string): Promise<string[]> {
  return (await api.listEvents(from, to)).filter((e) => e.id === id).map((e) => e.startAt);
}

const edit = (api: ApiSession, id: string, scope: string, instanceDate: string, body: unknown) =>
  api.patch(
    `/events/${id}?scope=${scope}&instanceDate=${encodeURIComponent(instanceDate)}`,
    body as Record<string, unknown>,
  );

const remove = (api: ApiSession, id: string, scope: string, instanceDate: string) =>
  api.delete(`/events/${id}?scope=${scope}&instanceDate=${encodeURIComponent(instanceDate)}`);

test.describe('Recurrence follows the user’s timezone', () => {
  test.beforeEach(async ({ api }) => {
    await api.patch('/auth/me', { timezone: 'America/New_York' });
  });

  test('a 9 AM series stays at 9 AM across a DST change', async ({ api, category }) => {
    const event = await series(api, category.id, {
      startAt: '2031-10-27T13:00:00.000Z', // Monday 9 AM, EDT
      endAt: '2031-10-27T14:00:00.000Z',
      rrule: 'FREQ=WEEKLY;BYDAY=MO',
    });

    // DST ends on 2 November; 9 AM EST is 14:00 UTC.
    expect(await starts(api, event.id, '2031-11-02T00:00:00Z', '2031-11-09T00:00:00Z')).toEqual([
      '2031-11-03T14:00:00.000Z',
    ]);
  });

  test('BYDAY means the user’s Monday, not UTC’s', async ({ api, category }) => {
    const event = await series(api, category.id, {
      startAt: '2031-07-08T01:00:00.000Z', // Monday 9 PM in New York
      endAt: '2031-07-08T02:00:00.000Z',
      rrule: 'FREQ=WEEKLY;BYDAY=MO',
    });

    expect(await starts(api, event.id, '2031-07-06T00:00:00Z', '2031-07-20T00:00:00Z')).toEqual([
      '2031-07-08T01:00:00.000Z',
      '2031-07-15T01:00:00.000Z',
    ]);
  });
});

test.describe('Editing occurrences', () => {
  test('a second edit keeps the first', async ({ api, category }) => {
    const event = await series(api, category.id);
    await edit(api, event.id, 'instance', june(3), { title: 'Renamed' });
    await edit(api, event.id, 'instance', june(3), { location: 'Room 1' });

    const [occurrence] = await api.listEvents(june(3), june(3, 12));
    expect(occurrence).toMatchObject({ title: 'Renamed', location: 'Room 1' });
  });

  test('an occurrence moved to another month is listed there', async ({ api, category }) => {
    const event = await series(api, category.id);
    await edit(api, event.id, 'instance', june(5), {
      startAt: '2031-08-10T10:00:00.000Z',
      endAt: '2031-08-10T11:00:00.000Z',
    });

    expect(await starts(api, event.id, '2031-08-09T00:00:00Z', '2031-08-12T00:00:00Z')).toEqual([
      '2031-08-10T10:00:00.000Z',
    ]);
    expect(await starts(api, event.id, june(5, 10), june(5, 12))).toEqual([]);
  });

  test('moving the whole series from a later occurrence keeps the earlier ones, deletions and edits', async ({
    api,
    category,
  }) => {
    const event = await series(api, category.id);
    await remove(api, event.id, 'instance', june(7));
    await edit(api, event.id, 'instance', june(9), { title: 'Renamed' });

    // What dragging the 5 June occurrence two hours later sends for "all events".
    const res = await edit(api, event.id, 'all', june(5), {
      startAt: june(5, 12),
      endAt: june(5, 13),
    });
    expect(res.ok()).toBe(true);

    const days = await starts(api, event.id, '2031-06-01T00:00:00Z', '2031-07-01T00:00:00Z');
    expect(days).toHaveLength(19);
    expect(days[0]).toBe(june(1, 12));
    expect(days).not.toContain(june(7, 12));
    const [ninth] = await api.listEvents(june(9, 12), june(9, 13));
    expect(ninth.title).toBe('Renamed');
  });

  test('GET with instanceDate returns that occurrence, edits included', async ({
    api,
    category,
  }) => {
    const event = await series(api, category.id);
    await edit(api, event.id, 'instance', june(4), { title: 'Fourth' });

    const res = await api.get(`/events/${event.id}`, { instanceDate: june(4) });
    expect(await res.json()).toMatchObject({ title: 'Fourth', startAt: june(4) });
  });

  test('a date the series does not occur on is rejected', async ({ api, category }) => {
    const event = await series(api, category.id);
    const res = await edit(api, event.id, 'instance', '2031-12-25T10:00:00.000Z', { title: 'x' });
    expect(res.status()).toBe(422);
  });
});

test.describe('Deleting occurrences', () => {
  test('simultaneous deletions all persist', async ({ api, category }) => {
    const event = await series(api, category.id);
    const results = await Promise.all(
      [2, 3, 4, 5, 6, 7].map((day) => remove(api, event.id, 'instance', june(day))),
    );
    expect(results.every((res) => res.ok())).toBe(true);
    expect(
      await starts(api, event.id, '2031-06-01T00:00:00Z', '2031-07-01T00:00:00Z'),
    ).toHaveLength(14);
  });

  test('"this and following" from the first occurrence leaves nothing behind', async ({
    api,
    category,
  }) => {
    const event = await series(api, category.id, { title: 'Ghostly' });
    await remove(api, event.id, 'following', DAY_1);

    expect((await api.get(`/events/${event.id}`)).status()).toBe(404);
    const search = await (await api.get('/search', { q: 'ghostly' })).json();
    expect(search.events).toEqual([]);
  });
});

test.describe('Hostile recurrence rules', () => {
  for (const rrule of [
    'FREQ=DAILY;INTERVAL=-1',
    'FREQ=DAILY;INTERVAL=0',
    'FREQ=DAILY;COUNT=1\nRRULE:FREQ=DAILY',
    'FREQ=SECONDLY',
  ]) {
    test(`rejects ${JSON.stringify(rrule)}`, async ({ api, category }) => {
      const res = await api.post('/events', {
        title: 'x',
        startAt: DAY_1,
        endAt: june(1, 11),
        categoryId: category.id,
        rrule,
      });
      expect(res.status()).toBe(422);
    });
  }

  test('a rule that never matches does not stall a listing', async ({ api, category }) => {
    await api.post('/events', {
      title: 'x',
      startAt: DAY_1,
      endAt: june(1, 11),
      categoryId: category.id,
      rrule: 'FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30',
    });
    const started = Date.now();
    await api.listEvents('2031-06-01T00:00:00Z', '2031-07-01T00:00:00Z');
    expect(Date.now() - started).toBeLessThan(2_000);
  });
});

test.describe('Recurring tasks', () => {
  const createSeries = (api: ApiSession, categoryId: string): Promise<ApiTask> =>
    api.createTask({
      title: 'Water plants',
      dueAt: DAY_1,
      categoryId,
      priority: 'none',
      rrule: 'FREQ=DAILY;COUNT=5',
    });

  test('ticking one occurrence completes only that one', async ({ api, category }) => {
    const task = await createSeries(api, category.id);
    const res = await api.patch(
      `/tasks/${task.id}/toggle?instanceDate=${encodeURIComponent(june(2))}`,
    );
    expect(await res.json()).toMatchObject({ status: 'done', completedAt: expect.any(String) });

    const window = { dueStart: '2031-06-01T00:00:00Z', dueEnd: '2031-06-30T00:00:00Z' };
    const listed = await api.listTasks(window);
    expect(listed.filter((t) => t.status === 'done').map((t) => t.dueAt)).toEqual([june(2)]);
    expect(listed.filter((t) => t.status === 'todo')).toHaveLength(4);
  });

  test('the to-do list moves on to the next occurrence', async ({ api, category }) => {
    const task = await createSeries(api, category.id);
    const open = async () => (await api.listTasks({ status: 'todo' })).map((t) => t.dueAt);

    expect(await open()).toEqual([june(1)]);
    await api.patch(`/tasks/${task.id}/toggle`);
    expect(await open()).toEqual([june(2)]);
  });
});

test.describe('Reminders', () => {
  const listFor = async (api: ApiSession, itemId: string): Promise<ApiReminder[]> =>
    (await api.get('/reminders', { itemType: 'event', itemId })).json();

  test('splitting a series keeps its reminder on both halves', async ({ api, category }) => {
    const event = await series(api, category.id, {
      reminder: { minutesBefore: 10, method: 'push' },
    });
    const tail = (await (
      await edit(api, event.id, 'following', june(5), { title: 'Tail' })
    ).json()) as ApiEvent;

    const [reminder] = await listFor(api, tail.id);
    expect(reminder).toMatchObject({ minutesBefore: 10, triggerAt: '2031-06-05T09:50:00.000Z' });
    expect(await listFor(api, event.id)).toHaveLength(1);
  });

  test('deleting the first occurrence moves the reminder to the next', async ({
    api,
    category,
  }) => {
    const event = await series(api, category.id, {
      reminder: { minutesBefore: 10, method: 'push' },
    });
    await remove(api, event.id, 'instance', DAY_1);

    const [reminder] = await listFor(api, event.id);
    expect(reminder.triggerAt).toBe('2031-06-02T09:50:00.000Z');
  });
});

test.describe('ICS export', () => {
  test('carries the timezone, deletions and edited occurrences', async ({ api, category }) => {
    await api.patch('/auth/me', { timezone: 'Europe/Berlin' });
    const event = await series(api, category.id);
    await remove(api, event.id, 'instance', june(3));
    await edit(api, event.id, 'instance', june(4), { title: 'Fourth' });

    const ics = await (await api.get(`/events/${event.id}/ics`)).text();
    expect(ics).toContain('BEGIN:VTIMEZONE');
    expect(ics).toContain('DTSTART;TZID=Europe/Berlin:20310601T120000');
    expect(ics).toContain('EXDATE;TZID=Europe/Berlin:20310603T120000');
    expect(ics).toContain('RECURRENCE-ID;TZID=Europe/Berlin:20310604T120000');
    expect(ics).toContain('SUMMARY:Fourth');
  });
});

test.describe('Sessions and shared browsers', () => {
  test('a live-update stream ends with the session behind it', async ({ api, credentials }) => {
    const other = await newApiSession();
    await other.login(credentials);
    const controller = new AbortController();
    const stream = await fetch((process.env.E2E_API_URL ?? 'http://localhost:4000') + '/stream', {
      headers: { cookie: `${SESSION_COOKIE}=${await other.sessionCookie()}` },
      signal: controller.signal,
    });
    expect(stream.status).toBe(200);
    const reader = stream.body!.getReader();
    await reader.read(); // ":connected"

    await api.delete('/auth/sessions');

    // Ends, rather than staying open and delivering further events.
    const next = await reader.read();
    expect(next.done).toBe(true);
    controller.abort();
    await other.dispose();
  });

  test('a push endpoint belongs to the last account that registered it', async ({
    api,
    otherApi,
  }) => {
    const subscription = {
      endpoint: `https://fcm.googleapis.com/fcm/send/shared-${Date.now()}`,
      p256dh: 'key',
      auth: 'auth',
    };
    await api.post('/push-subscriptions', subscription);
    await otherApi.post('/push-subscriptions', subscription);

    expect(await (await api.get('/push-subscriptions')).json()).toEqual([]);
    expect(await (await otherApi.get('/push-subscriptions')).json()).toHaveLength(1);
  });

  test('a wrong password on account deletion is not reported as signed out', async ({ api }) => {
    const res = await api.delete('/auth/me', { password: 'not-the-password' });
    expect(res.status()).toBe(401);
    expect((await res.json()).error.code).toBe('INVALID_CREDENTIALS');
  });
});

test('search returns timestamps every browser can parse', async ({ api, category }) => {
  await api.createEvent({
    title: 'Zebra',
    startAt: DAY_1,
    endAt: june(1, 11),
    categoryId: category.id,
  });
  const { events } = await (await api.get('/search', { q: 'zebra' })).json();
  expect(events[0].startAt).toBe(DAY_1);
});
