import { vi } from 'vitest';

import type { db } from '../../db';

/**
 * Make `db.transaction` run its callback against the mocked `db` itself, so a test
 * that stubs `db.update`/`db.insert`/`db.query` sees the calls whether or not the
 * service wraps them in a transaction.
 *
 * `lockedRow` stands in for `SELECT … FOR UPDATE`, which the services use to re-read
 * the row they are about to modify.
 */
export function mockTransactions(mockDb: typeof db, lockedRow: () => Promise<unknown>): void {
  const tx = {
    query: mockDb.query,
    insert: (table: never) => mockDb.insert(table),
    update: (table: never) => mockDb.update(table),
    delete: (table: never) => mockDb.delete(table),
    $count: vi.fn().mockResolvedValue(0),
    select: vi.fn(() => ({
      from: () => ({
        where: () => ({
          for: async () => {
            const row = await lockedRow();
            return row ? [row] : [];
          },
        }),
      }),
    })),
  };
  vi.mocked(mockDb.transaction).mockImplementation((async (fn: (t: unknown) => unknown) =>
    fn(tx)) as never);
}
