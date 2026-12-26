import { QueryClient } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { loadSessionUser } from '../auth-guard';

const respond = (status: number, body: unknown = {}) =>
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify(body), { status })),
  );

describe('loadSessionUser', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('returns the signed-in user', async () => {
    respond(200, { id: 'ada' });
    await expect(loadSessionUser(new QueryClient())).resolves.toEqual({ id: 'ada' });
  });

  it('returns null when nobody is signed in', async () => {
    respond(401);
    await expect(loadSessionUser(new QueryClient())).resolves.toBeNull();
  });

  it('does not mistake an outage for being signed out', async () => {
    respond(503);
    await expect(loadSessionUser(new QueryClient())).rejects.toMatchObject({ status: 503 });
  });
});
