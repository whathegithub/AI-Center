import type { FastifyReply } from 'fastify';

interface SseClient {
  id: number;
  reply: FastifyReply;
}

export class SseHub {
  private clients = new Map<number, SseClient>();
  private nextId = 1;
  private heartbeatTimer: NodeJS.Timeout | null = null;

  start(): void {
    if (this.heartbeatTimer) return;
    this.heartbeatTimer = setInterval(() => {
      for (const client of this.clients.values()) {
        try {
          client.reply.raw.write(': ping\n\n');
        } catch {
          this.clients.delete(client.id);
        }
      }
    }, 25000);
    this.heartbeatTimer.unref();
  }

  stop(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    for (const client of this.clients.values()) {
      try {
        client.reply.raw.end();
      } catch {
        // ignore
      }
    }
    this.clients.clear();
  }

  addClient(reply: FastifyReply): void {
    const id = this.nextId++;
    reply.hijack();
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    reply.raw.write(`event: connected\ndata: ${JSON.stringify({ ts: Date.now() })}\n\n`);

    this.clients.set(id, { id, reply });
    reply.raw.on('close', () => {
      this.clients.delete(id);
    });
  }

  broadcast(event: string, data: unknown): void {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const client of this.clients.values()) {
      try {
        client.reply.raw.write(payload);
      } catch {
        this.clients.delete(client.id);
      }
    }
  }

  get clientCount(): number {
    return this.clients.size;
  }
}
