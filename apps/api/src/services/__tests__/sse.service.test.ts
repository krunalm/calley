import { EventEmitter } from 'node:events';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/session-policy', () => ({ findLiveSessionIds: vi.fn() }));
vi.mock('../../lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { MAX_QUEUE_BACKLOG_BYTES, SSEService } from '../sse.service';

const USER = 'user-1';

/**
 * A stream built exactly as `stream.routes.ts` builds it: byte-counting
 * queuing strategy, so `desiredSize` reports remaining headroom in bytes.
 *
 * The strategy is not incidental. Under the default strategy `desiredSize`
 * counts *chunks* against a high-water mark of 1, so a byte-valued backlog
 * threshold could never be reached and the guard below would be dead code.
 */
function makeStream() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>(
    { start: (c) => void (controller = c) },
    new ByteLengthQueuingStrategy({ highWaterMark: MAX_QUEUE_BACKLOG_BYTES }),
  );
  return { stream, controller };
}

describe('SSEService', () => {
  let sseService: SSEService;
  beforeEach(() => {
    vi.useFakeTimers();
    sseService = new SSEService();
  });
  afterEach(() => {
    sseService.closeAll();
    vi.useRealTimers();
  });

  it('registers and releases a connection', () => {
    const { controller } = makeStream();

    const conn = sseService.addConnection(USER, controller, 'session-1');
    expect(conn).not.toBeNull();
    expect(sseService.getConnectionCount()).toBe(1);

    sseService.removeConnection(USER, conn!);
    expect(sseService.getConnectionCount()).toBe(0);
  });

  it('delivers an event to every connection the user holds', async () => {
    const first = makeStream();
    const second = makeStream();
    sseService.addConnection(USER, first.controller, 'session-1');
    sseService.addConnection(USER, second.controller, 'session-1');

    sseService.emit(USER, 'event:created', { id: 'evt_1' });

    for (const { stream } of [first, second]) {
      const { value } = await stream.getReader().read();
      const text = new TextDecoder().decode(value);
      expect(text).toContain('event: event:created');
      expect(text).toContain('"id":"evt_1"');
    }
  });

  it('does not deliver one user’s events to another', async () => {
    const mine = makeStream();
    const theirs = makeStream();
    sseService.addConnection(USER, mine.controller, 'session-1');
    sseService.addConnection('user-2', theirs.controller, 'session-1');

    sseService.emit(USER, 'event:created', { id: 'evt_1' });

    expect(theirs.controller.desiredSize).toBe(MAX_QUEUE_BACKLOG_BYTES);
  });

  it('closes the oldest connection when a user exceeds the per-user cap', () => {
    for (let i = 0; i < 6; i++) {
      sseService.addConnection(USER, makeStream().controller, 'session-1');
    }

    expect(sseService.getConnectionCount()).toBe(5);
  });

  /**
   * `enqueue` never rejects on a slow consumer — it buffers, bounded only by
   * memory. A client that stops reading would otherwise accumulate every event
   * its account generates for as long as the socket stays half-open.
   */
  it('drops a connection whose queue has stopped draining', () => {
    const { controller } = makeStream();
    sseService.addConnection(USER, controller, 'session-1');

    // Nothing reads this stream, so the queue only grows.
    const payload = { id: 'evt', filler: 'x'.repeat(64 * 1024) };
    for (let i = 0; i < 32; i++) {
      sseService.emit(USER, 'event:created', payload);
    }

    expect(sseService.getConnectionCount()).toBe(0);
  });

  it('keeps delivering to a connection that is being read', async () => {
    const { stream, controller } = makeStream();
    sseService.addConnection(USER, controller, 'session-1');
    const reader = stream.getReader();

    for (let i = 0; i < 32; i++) {
      sseService.emit(USER, 'event:created', { id: `evt_${i}` });
      await reader.read();
    }

    expect(sseService.getConnectionCount()).toBe(1);
  });

  it('drops stalled streams on heartbeat even without application events', () => {
    const { controller } = makeStream();
    sseService.addConnection(USER, controller, 'session-1');
    controller.enqueue(new Uint8Array(MAX_QUEUE_BACKLOG_BYTES));
    vi.advanceTimersByTime(30_000);
    expect(sseService.getConnectionCount()).toBe(0);
  });

  it('closes every connection on shutdown', () => {
    sseService.addConnection(USER, makeStream().controller, 'session-1');
    sseService.addConnection('user-2', makeStream().controller, 'session-1');

    sseService.closeAll();
    expect(sseService.addConnection(USER, makeStream().controller, 'session-1')).toBeNull();

    expect(sseService.getConnectionCount()).toBe(0);
  });

  // Regression: streams outlived the login session they were opened with, so a revoked
  // device kept receiving the account's data.
  it('closes only the streams of the session that ended', async () => {
    const revoked = makeStream();
    const kept = makeStream();
    sseService.addConnection(USER, revoked.controller, 'session-1');
    sseService.addConnection(USER, kept.controller, 'session-2');

    sseService.disconnect(USER, { sessionId: 'session-1' });

    await expect(revoked.stream.getReader().read()).resolves.toMatchObject({ done: true });
    expect(sseService.getConnectionCount()).toBe(1);

    sseService.disconnect(USER, { exceptSessionId: 'session-2' });
    expect(sseService.getConnectionCount()).toBe(1);
    sseService.disconnect(USER);
    expect(sseService.getConnectionCount()).toBe(0);
  });

  it('closes streams whose session ended elsewhere, but not when the check fails', async () => {
    const lookup = vi.fn().mockRejectedValueOnce(new Error('db down'));
    lookup.mockResolvedValue(new Set(['session-2']));
    const service = new SSEService(lookup);
    service.addConnection(USER, makeStream().controller, 'session-1');
    service.addConnection(USER, makeStream().controller, 'session-2');

    await vi.advanceTimersByTimeAsync(30_000);
    expect(service.getConnectionCount()).toBe(2);

    await vi.advanceTimersByTimeAsync(30_000);
    expect(service.getConnectionCount()).toBe(1);
    service.closeAll();
  });

  it('passes events on to other instances without echoing them back', async () => {
    const channel = new EventEmitter();
    const instance = () => ({
      status: 'ready',
      publish: vi.fn(async (_channel: string, message: string) => {
        channel.emit('message', 'calley:sse', message);
      }),
      duplicate: () =>
        Object.assign(Object.create(null), {
          on: (event: string, handler: (...args: unknown[]) => void) => channel.on(event, handler),
          subscribe: vi.fn(),
          disconnect: vi.fn(),
        }),
    });
    const other = new SSEService();
    await sseService.startFanOut(instance() as never);
    await other.startFanOut(instance() as never);
    const here = vi.fn();
    const there = vi.fn();
    sseService.addConnection(USER, { enqueue: here, desiredSize: 1 } as never, 'session-1');
    other.addConnection(USER, { enqueue: there, desiredSize: 1 } as never, 'session-1');

    sseService.emit(USER, 'event:created', { id: 'evt_1' });

    expect(here).toHaveBeenCalledTimes(1);
    expect(there).toHaveBeenCalledTimes(1);
    other.closeAll();
  });

  it('ignores an emit for a user with no connections', () => {
    expect(() => sseService.emit('nobody', 'event:created', { id: 'x' })).not.toThrow();
  });
});
