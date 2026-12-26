import { randomUUID } from 'node:crypto';

import { logger } from '../lib/logger';
import { findLiveSessionIds } from '../lib/session-policy';

import type Redis from 'ioredis';

// ─── Types ──────────────────────────────────────────────────────────

/** SSE event types emitted by the server */
export type SSEEventType =
  | 'event:created'
  | 'event:updated'
  | 'event:deleted'
  | 'task:created'
  | 'task:updated'
  | 'task:deleted'
  | 'reminder:fired'
  | 'category:updated'
  | 'category:deleted'
  | 'server-shutdown';

interface SSEConnection {
  controller: ReadableStreamDefaultController;
  /** The login session the stream was opened with; the stream must not outlive it. */
  sessionId: string;
  createdAt: number;
}

/** Whether a connection's queue has grown past what a live reader would leave. */
function isBackedUp(conn: SSEConnection): boolean {
  const desiredSize = conn.controller.desiredSize;
  return desiredSize !== null && desiredSize <= 0;
}

/** Returns which of the given sessions may still be used. */
type LiveSessionLookup = (sessionIds: string[]) => Promise<Set<string>>;

// ─── Constants ──────────────────────────────────────────────────────

/** Redis channel that carries events between API instances. */
const FAN_OUT_CHANNEL = 'calley:sse';

const HEARTBEAT_INTERVAL_MS = 30_000;
const MAX_CONNECTIONS_PER_USER = 5;
const MAX_TOTAL_CONNECTIONS = 10_000;

/**
 * How many bytes a connection's queue may hold before it is dropped.
 *
 * `enqueue` never rejects on a slow consumer — it buffers, and the buffer is
 * only bounded by memory. A client that stops reading (a suspended laptop, a
 * proxy that stalls) would otherwise accumulate every event the account
 * generates for as long as the socket stays half-open.
 *
 * This is the stream's high-water mark, so `desiredSize` reports the headroom
 * left in bytes and reaching zero means the ceiling is hit. It only reads that
 * way because `createSseStream` pairs the stream with a
 * `ByteLengthQueuingStrategy` — under the default strategy `desiredSize` counts
 * *chunks* against a high-water mark of 1, and a byte-valued comparison against
 * it would never fire.
 */
export const MAX_QUEUE_BACKLOG_BYTES = 1024 * 1024;

// ─── Service ────────────────────────────────────────────────────────

export class SSEService {
  private shuttingDown = false;
  /** Map of userId → Set of SSE connections */
  private connections = new Map<string, Set<SSEConnection>>();

  /** Heartbeat timer */
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;

  /** Tells this instance's own messages apart from other instances' on the channel. */
  private readonly instanceId = randomUUID();
  private publisher: Redis | null = null;
  private subscriber: Redis | null = null;

  constructor(private readonly findLiveSessions?: LiveSessionLookup) {
    this.startHeartbeat();
  }

  /**
   * Exchange events with other API instances, so a change made through one reaches
   * tabs whose stream is held by another. Local delivery never depends on Redis.
   */
  async startFanOut(redis: Redis): Promise<void> {
    const subscriber = redis.duplicate();
    subscriber.on('error', (err) => logger.error({ err }, 'SSE fan-out connection error'));
    subscriber.on('message', (_channel, message) => {
      try {
        const { origin, userId, eventType, data } = JSON.parse(message);
        if (origin !== this.instanceId) this.deliver(userId, eventType, data);
      } catch (err) {
        logger.warn({ err }, 'Ignoring malformed SSE fan-out message');
      }
    });
    this.publisher = redis;
    this.subscriber = subscriber;
    await subscriber.subscribe(FAN_OUT_CHANNEL);
  }

  /**
   * Add a new SSE connection for a user.
   * Enforces max connections per user; closes oldest on overflow.
   */
  addConnection(
    userId: string,
    controller: ReadableStreamDefaultController,
    sessionId: string,
  ): SSEConnection | null {
    if (this.shuttingDown) return null;
    // Enforce global connection limit
    if (this.getConnectionCount() >= MAX_TOTAL_CONNECTIONS) {
      logger.warn({ userId, total: MAX_TOTAL_CONNECTIONS }, 'Global SSE connection limit reached');
      return null;
    }

    let userConnections = this.connections.get(userId);
    if (!userConnections) {
      userConnections = new Set();
      this.connections.set(userId, userConnections);
    }

    // Enforce max connections per user
    if (userConnections.size >= MAX_CONNECTIONS_PER_USER) {
      // Close the oldest connection
      let oldest: SSEConnection | null = null;
      for (const conn of userConnections) {
        if (!oldest || conn.createdAt < oldest.createdAt) {
          oldest = conn;
        }
      }
      if (oldest) {
        this.closeConnection(userId, oldest);
        logger.info({ userId }, 'Closed oldest SSE connection due to overflow');
      }
    }

    const connection: SSEConnection = {
      controller,
      sessionId,
      createdAt: Date.now(),
    };

    userConnections.add(connection);
    logger.debug({ userId, count: userConnections.size }, 'SSE connection added');

    return connection;
  }

  /**
   * Remove an SSE connection for a user.
   */
  removeConnection(userId: string, connection: SSEConnection): void {
    const userConnections = this.connections.get(userId);
    if (!userConnections) return;

    userConnections.delete(connection);

    if (userConnections.size === 0) {
      this.connections.delete(userId);
    }

    logger.debug({ userId, count: userConnections?.size ?? 0 }, 'SSE connection removed');
  }

  /**
   * Close a user's streams when the session behind them ends (logout, revocation,
   * password change). The browser's automatic reconnect is then rejected with a 401.
   */
  disconnect(
    userId: string,
    { sessionId, exceptSessionId }: { sessionId?: string; exceptSessionId?: string } = {},
  ): void {
    for (const conn of [...(this.connections.get(userId) ?? [])]) {
      if (sessionId !== undefined && conn.sessionId !== sessionId) continue;
      if (conn.sessionId === exceptSessionId) continue;
      this.closeConnection(userId, conn);
    }
  }

  /**
   * Emit an SSE event to all connections for a given user, on every instance.
   */
  emit(userId: string, eventType: SSEEventType, data: unknown): void {
    this.deliver(userId, eventType, data);

    // Skipped while Redis is down: queued events would arrive long after they matter.
    if (this.publisher?.status === 'ready') {
      this.publisher
        .publish(
          FAN_OUT_CHANNEL,
          JSON.stringify({ origin: this.instanceId, userId, eventType, data }),
        )
        .catch((err) => logger.warn({ err }, 'Failed to publish SSE event to other instances'));
    }
  }

  private deliver(userId: string, eventType: SSEEventType, data: unknown): void {
    const userConnections = this.connections.get(userId);
    if (!userConnections || userConnections.size === 0) return;

    const message = `event: ${eventType}\ndata: ${JSON.stringify(data)}\n\n`;
    const encoder = new TextEncoder();
    const encoded = encoder.encode(message);

    const dead: SSEConnection[] = [];

    for (const conn of userConnections) {
      if (isBackedUp(conn)) {
        logger.warn({ userId }, 'Dropping SSE connection that stopped draining');
        try {
          conn.controller.close();
        } catch {
          // Already closed.
        }
        dead.push(conn);
        continue;
      }

      try {
        conn.controller.enqueue(encoded);
      } catch {
        // Connection is dead — mark for removal
        dead.push(conn);
      }
    }

    // Clean up dead connections
    for (const conn of dead) {
      userConnections.delete(conn);
    }
    if (userConnections.size === 0) {
      this.connections.delete(userId);
    }
  }

  /**
   * Get the number of active connections (for monitoring).
   */
  getConnectionCount(): number {
    let total = 0;
    for (const conns of this.connections.values()) {
      total += conns.size;
    }
    return total;
  }

  /**
   * Close all SSE connections (called during graceful shutdown).
   */
  closeAll(): void {
    this.shuttingDown = true;
    const encoder = new TextEncoder();
    const shutdownMsg = encoder.encode('event: server-shutdown\ndata: {}\n\n');

    for (const [, conns] of this.connections) {
      for (const conn of conns) {
        try {
          conn.controller.enqueue(shutdownMsg);
          conn.controller.close();
        } catch {
          // Ignore errors during shutdown
        }
      }
      conns.clear();
    }
    this.connections.clear();

    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    this.subscriber?.disconnect();

    logger.info('All SSE connections closed');
  }

  // ─── Private ──────────────────────────────────────────────────────

  /**
   * Close a single connection and try to send a close event.
   */
  private closeConnection(userId: string, connection: SSEConnection): void {
    try {
      connection.controller.close();
    } catch {
      // Already closed
    }
    const userConnections = this.connections.get(userId);
    if (userConnections) {
      userConnections.delete(connection);
      if (userConnections.size === 0) {
        this.connections.delete(userId);
      }
    }
  }

  /**
   * Close streams whose session has ended without this instance hearing about it:
   * it expired, or was revoked through another instance.
   */
  private async closeEndedSessions(): Promise<void> {
    if (!this.findLiveSessions || this.connections.size === 0) return;
    const checked = [...this.connections].flatMap(([userId, conns]) =>
      [...conns].map((conn) => ({ userId, conn })),
    );
    try {
      const live = await this.findLiveSessions([...new Set(checked.map((c) => c.conn.sessionId))]);
      for (const { userId, conn } of checked) {
        if (!live.has(conn.sessionId)) this.closeConnection(userId, conn);
      }
    } catch (err) {
      logger.warn({ err }, 'Could not re-check the sessions behind open streams');
    }
  }

  /**
   * Send heartbeat comments to all connections every 30 seconds.
   * This keeps connections alive through proxies and load balancers.
   */
  private startHeartbeat(): void {
    this.heartbeatTimer = setInterval(() => {
      void this.closeEndedSessions();

      const encoder = new TextEncoder();
      const heartbeat = encoder.encode(':heartbeat\n\n');

      for (const [userId, conns] of this.connections) {
        const dead: SSEConnection[] = [];
        for (const conn of conns) {
          try {
            if (isBackedUp(conn)) {
              conn.controller.close();
              dead.push(conn);
              continue;
            }
            conn.controller.enqueue(heartbeat);
          } catch {
            dead.push(conn);
          }
        }
        for (const conn of dead) {
          conns.delete(conn);
        }
        if (conns.size === 0) {
          this.connections.delete(userId);
        }
      }
    }, HEARTBEAT_INTERVAL_MS);

    // A bare interval keeps the process alive on its own, so an API that has
    // finished shutting down (or a test run that imported this module) would
    // hang for up to the interval waiting on a timer nobody is watching.
    this.heartbeatTimer.unref?.();
  }
}

export const sseService = new SSEService(findLiveSessionIds);
