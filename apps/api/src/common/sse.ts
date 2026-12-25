import type { ServerResponse } from 'node:http';
import type { DbService, NotifySignal } from './db.js';

/**
 * Streams durable events from `event_logs` over SSE using the single shared
 * PostgreSQL LISTEN connection (NEVER holds a PG connection per SSE client!).
 */
export async function streamSseChannel(
  db: DbService,
  channel: string,
  lastSeqStart: number,
  res: ServerResponse,
  authorize: () => Promise<boolean>,
): Promise<void> {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  let cursor = lastSeqStart;
  let closed = false;

  const sendEvents = async () => {
    if (closed) return;
    if (!(await authorize())) {
      res.write(`event: revoked\ndata: ${JSON.stringify({ code: 'FORBIDDEN' })}\n\n`);
      cleanup();
      res.end();
      return;
    }
    const events = await db.fetchEventsSince(channel, cursor);
    for (const ev of events) {
      cursor = Math.max(cursor, ev.seq);
      res.write(
        `id: ${ev.seq}\nevent: ${ev.eventType}\ndata: ${JSON.stringify({ seq: ev.seq, ...ev.payload, createdAt: ev.createdAt })}\n\n`,
      );
    }
  };

  const onSignal = (sig: NotifySignal) => {
    if (sig.channel === channel && sig.seq > cursor) {
      void sendEvents();
    }
  };
  const onReconnect = () => {
    void sendEvents();
  };
  const heartbeat = setInterval(() => {
    if (!closed) res.write(': ping\n\n');
  }, 15_000);

  const cleanup = () => {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    db.emitter.off('signal', onSignal);
    db.emitter.off('reconnected', onReconnect);
  };

  db.emitter.on('signal', onSignal);
  db.emitter.on('reconnected', onReconnect);
  res.on('close', cleanup);

  await sendEvents();
}
