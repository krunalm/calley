import { ANCHOR, isoPlusHours, utcAt } from '../support/dates';
import { adoptApiSession, expect, test } from '../support/fixtures';

import type { ApiReminder, ApiSession } from '../support/api';
import type { Locator, Page } from '@playwright/test';

/**
 * Behaviour fixed in the 2026-12 audit (AUDIT-ROADMAP-2026-12-26.md) that only shows in a
 * browser. The rules underneath are covered in api/audit-regressions.spec.ts.
 */

// Monday 10 to Friday 14 March 2031
const MONDAY = utcAt(2031, 3, 10, 9);
const WEDNESDAY = utcAt(2031, 3, 12, 9);
const THURSDAY = utcAt(2031, 3, 13, 9);

const range = { from: utcAt(2031, 3, 9, 0), to: utcAt(2031, 3, 16, 0) };

async function starts(api: ApiSession) {
  const events = await api.listEvents(range.from, range.to);
  return events.map((e) => `${e.title} ${e.startAt.slice(8, 16)}`).sort();
}

/** Open the calendar on a day of the anchor month, the way reminder links do. */
async function openDay(page: Page, date: string, view = 'day') {
  await page.goto(`/calendar?date=${date}&view=${view}`);
  await expect(page.locator(`[aria-label="Calendar ${view} view"]`)).toBeVisible();
}

async function openForEdit(page: Page, title: string) {
  await page.locator('[data-event-id]', { hasText: title }).first().click();
  await page.getByRole('button', { name: 'Edit event' }).click();
  await expect(page.getByLabel(/^title$/i)).toHaveValue(title);
}

async function saveWithScope(page: Page, scope: string) {
  await page.getByRole('button', { name: 'Save' }).click();
  const dialog = page.getByRole('dialog', { name: 'Edit recurring event' });
  await dialog.getByText(scope, { exact: true }).click();
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
}

/** Drag with the mouse in steps, as the sensors need to see it travel. */
async function drag(page: Page, from: Locator, to: Locator) {
  const [a, b] = [await from.boundingBox(), await to.boundingBox()];
  if (!a || !b) throw new Error('Nothing to drag');
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(a.x + a.width / 2 + 12, a.y + a.height / 2 + 12, { steps: 4 });
  await page.mouse.move(b.x + b.width / 2, b.y + b.height - 12, { steps: 10 });
  await page.mouse.up();
}

const monthCell = (page: Page, day: RegExp) =>
  page.locator('[aria-label="Calendar month view"]').getByRole('gridcell', { name: day });

test.describe('Editing an occurrence', () => {
  test.beforeEach(async ({ api, category }) => {
    await api.createEvent({
      title: 'Standup',
      startAt: MONDAY,
      endAt: isoPlusHours(MONDAY, 1),
      categoryId: category.id,
      rrule: 'FREQ=DAILY;COUNT=5',
    });
  });

  test('shows and changes that occurrence, not the first', async ({ authedPage: page, api }) => {
    await openDay(page, '2031-03-12');
    await openForEdit(page, 'Standup');
    await expect(page.getByLabel(/start date/i)).toHaveValue('2031-03-12');

    await page.getByLabel(/start time/i).fill('11:00');
    await page.getByLabel(/end time/i).fill('12:00');
    await saveWithScope(page, 'This event');

    await expect
      .poll(() => starts(api))
      .toEqual([
        'Standup 10T09:00',
        'Standup 11T09:00',
        'Standup 12T11:00',
        'Standup 13T09:00',
        'Standup 14T09:00',
      ]);
  });

  test('renaming the whole series from a later occurrence moves nothing', async ({
    authedPage: page,
    api,
  }) => {
    await openDay(page, '2031-03-12');
    await openForEdit(page, 'Standup');
    await page.getByLabel(/^title$/i).fill('Daily');
    await saveWithScope(page, 'All events');

    await expect
      .poll(() => starts(api))
      .toEqual([
        'Daily 10T09:00',
        'Daily 11T09:00',
        'Daily 12T09:00',
        'Daily 13T09:00',
        'Daily 14T09:00',
      ]);
  });

  test('a custom rule can be opened and saved unchanged', async ({ authedPage: page }) => {
    await openDay(page, '2031-03-12');
    await openForEdit(page, 'Standup');
    await page.getByRole('combobox', { name: 'Repeat' }).click();
    await page.getByRole('option', { name: 'Change custom rule...' }).click();

    const builder = page.getByRole('dialog', { name: 'Custom Recurrence' });
    await expect(builder.getByLabel('Number of occurrences')).toHaveValue('5');
    await builder.getByRole('button', { name: 'Done' }).click();
    // Nothing changed, so there is nothing to ask
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  test('Escape closes the rule builder and leaves the form open', async ({ authedPage: page }) => {
    await openDay(page, '2031-03-12');
    await openForEdit(page, 'Standup');
    await page.getByRole('combobox', { name: 'Repeat' }).click();
    await page.getByRole('option', { name: 'Change custom rule...' }).click();
    const builder = page.getByRole('dialog', { name: 'Custom Recurrence' });
    await expect(builder).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(builder).toBeHidden();
    await expect(page.getByLabel(/^title$/i)).toHaveValue('Standup');
  });
});

test('editing an event shows its reminder and can change it', async ({
  authedPage: page,
  api,
  category,
}) => {
  const event = await api.createEvent({
    title: 'Dentist',
    startAt: WEDNESDAY,
    endAt: isoPlusHours(WEDNESDAY, 1),
    categoryId: category.id,
    reminder: { minutesBefore: 60, method: 'email' },
  });
  await openDay(page, '2031-03-12');
  await openForEdit(page, 'Dentist');
  const reminder = page.getByRole('combobox', { name: /reminder/i });
  await expect(reminder).toContainText('1 hour before');
  await reminder.click();
  await page.getByRole('option', { name: '1 day before' }).click();
  await page.getByRole('button', { name: 'Save' }).click();

  await expect
    .poll(async () => {
      const res = await api.get('/reminders', { itemType: 'event', itemId: event.id });
      return ((await res.json()) as ApiReminder[]).map((r) => r.minutesBefore);
    })
    .toEqual([1440]);
});

test('text that looks like markup survives being edited', async ({
  authedPage: page,
  api,
  category,
}) => {
  const text = 'Q&A if a < b';
  await openDay(page, '2031-03-12');
  await page.keyboard.press('c');
  await page.getByLabel(/^title$/i).fill('Review');
  await page.getByLabel(/^description$/i).fill(text);
  await page.getByRole('button', { name: 'Create' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect.poll(() => api.listEvents(range.from, range.to)).toHaveLength(1);
  expect(category.id).toBeTruthy();

  await page.reload();
  await openDay(page, '2031-03-12');
  await openForEdit(page, 'Review');
  await expect(page.getByLabel(/^description$/i)).toHaveValue(text);
});

test.describe('Dragging', () => {
  test('an event past midnight keeps its length', async ({ authedPage: page, api, category }) => {
    const startAt = utcAt(2031, 3, 11, 22);
    await api.createEvent({
      title: 'Night train',
      startAt,
      endAt: isoPlusHours(startAt, 8),
      categoryId: category.id,
    });
    await openDay(page, '2031-03-12', 'month');
    // Grab it on its second day: it moves by the distance dragged, not to start there
    await drag(
      page,
      monthCell(page, /March 12/).locator('[data-event-id]'),
      monthCell(page, /March 20/),
    );

    await expect
      .poll(async () =>
        (await api.listEvents(utcAt(2031, 3, 1), utcAt(2031, 3, 31))).map((e) => [
          e.startAt,
          e.endAt,
        ]),
      )
      .toEqual([[utcAt(2031, 3, 19, 22), utcAt(2031, 3, 20, 6)]]);
  });

  test('a task from the panel lands on the day it is dropped on', async ({
    authedPage: page,
    api,
    category,
  }) => {
    await api.createTask({ title: 'Book flights', categoryId: category.id });
    await openDay(page, '2031-03-12', 'month');
    await page.getByRole('button', { name: 'Toggle task panel' }).click();
    const task = page.getByRole('listitem').filter({ hasText: 'Book flights' });
    await expect(task).toBeVisible();
    await drag(page, task.getByText('Book flights'), monthCell(page, /March 18/));

    await expect
      .poll(async () => (await api.listTasks()).map((t) => t.dueAt?.slice(0, 10)))
      .toEqual(['2031-03-18']);
  });
});

test('tasks can be reordered with the keyboard', async ({ authedPage: page, api, category }) => {
  for (const title of ['First', 'Second', 'Third']) {
    await api.createTask({ title, categoryId: category.id });
  }
  await page.reload();
  await page.getByRole('button', { name: 'Toggle task panel' }).click();
  const items = page.getByRole('complementary', { name: 'Task panel' }).getByRole('listitem');
  await expect(items).toHaveCount(3);
  const order = async () => (await items.allInnerTexts()).map((text) => text.trim());
  const [first, second, third] = await order();

  await page.getByRole('button', { name: `Reorder ${first}` }).focus();
  await page.keyboard.press('ArrowDown');
  await expect.poll(order).toEqual([second, first, third]);
  // The handle keeps the focus, so the same task can be moved on
  await page.keyboard.press('ArrowDown');
  await expect.poll(order).toEqual([second, third, first]);
  await page.waitForLoadState('networkidle');
  await page.reload();
  await page.getByRole('button', { name: 'Toggle task panel' }).click();
  await expect.poll(order).toEqual([second, third, first]);
});

test('search finds words of the description and opens the day', async ({
  authedPage: page,
  api,
  category,
}) => {
  await api.createEvent({
    title: 'Offsite',
    description: 'Bring the projector',
    startAt: THURSDAY,
    endAt: isoPlusHours(THURSDAY, 1),
    categoryId: category.id,
  });
  await page.goto('/settings/sessions');
  await expect(page.getByRole('heading', { name: 'Sessions' })).toBeVisible();
  await page.keyboard.press('Control+k');
  await page.getByPlaceholder(/search events/i).fill('projector');
  await page.getByRole('option', { name: /Offsite/ }).click();
  await expect(page.locator('[aria-label="Calendar day view"]')).toBeVisible();
  await expect(page.locator('h2').first()).toHaveText('Thursday, March 13, 2031');
});

test('works in the profile timezone when the browser is in another', async ({
  page,
  api,
  category,
}) => {
  await api.patch('/auth/me', { timezone: 'Asia/Tokyo' });
  await adoptApiSession(page, api);
  await openDay(page, '2031-03-12');
  await page.keyboard.press('c');
  await page.getByLabel(/^title$/i).fill('Breakfast');
  await expect(page.getByLabel(/start date/i)).toHaveValue('2031-03-12');
  await page.getByLabel(/start time/i).fill('08:00');
  await page.getByLabel(/end date/i).fill('2031-03-12');
  await page.getByLabel(/end time/i).fill('09:00');
  await page.getByRole('button', { name: 'Create' }).click();
  await expect(page.locator('[data-event-id]')).toContainText('Breakfast');
  expect(category.id).toBeTruthy();
  // 8 AM in Tokyo is 11 PM the day before in UTC
  await expect.poll(() => starts(api)).toEqual(['Breakfast 11T23:00']);
});

test('signing out is not reported as an expired session', async ({ authedPage: page }) => {
  await page.getByRole('button', { name: /user menu/i }).click();
  await page.getByRole('menuitem', { name: /log out|sign out/i }).click();
  await expect(page.getByLabel(/email/i)).toBeVisible();
  await page.waitForLoadState('networkidle');
  expect(new URL(page.url()).search).toBe('');
});

test('an outage is not mistaken for being signed out', async ({ page, api }) => {
  await adoptApiSession(page, api);
  await page.route('**/auth/me', (route) => route.fulfill({ status: 503, body: '{}' }));
  await page.goto('/calendar');
  await expect(page.getByText('Calley cannot be reached')).toBeVisible();
  await page.unroute('**/auth/me');
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.locator('[aria-label="Calendar month view"]')).toBeVisible();
});

test('shortcuts stay out of the way of an open dialog', async ({ authedPage: page }) => {
  await openDay(page, ANCHOR.slice(0, 10));
  await page.getByRole('button', { name: 'Add calendar' }).click();
  const dialog = page.getByRole('dialog', { name: 'New Calendar' });
  await dialog.getByRole('button', { name: 'Cancel' }).focus();
  await page.keyboard.press('m');
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('[aria-label="Calendar day view"]')).toBeVisible();
});
