import fs from 'node:fs';
import path from 'node:path';
import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import { DB_PATH, HOST, PORT, WEB_DIST_DIR } from './config.js';
import { createDatabase } from './db/index.js';
import { CollectionScheduler } from './collectors/scheduler.js';
import { ProcessRunner } from './runner/index.js';
import { registerApiRoutes } from './api/routes.js';
import { registerLocalSecurity } from './security.js';
import { SseHub } from './sse.js';

export async function createServer(options?: {
  dbPath?: string;
  port?: number;
  startScheduler?: boolean;
  disableWatchers?: boolean;
}) {
  const port = options?.port ?? PORT;
  const db = createDatabase(options?.dbPath ?? DB_PATH);
  const sse = new SseHub();
  const runner = new ProcessRunner(sse);
  const scheduler = new CollectionScheduler(db, sse, {
    disableWatchers: options?.disableWatchers,
  });

  const app = Fastify({ logger: false });
  registerLocalSecurity(app, port);
  registerApiRoutes(app, db, scheduler, sse, runner);

  if (fs.existsSync(WEB_DIST_DIR)) {
    await app.register(fastifyStatic, {
      root: WEB_DIST_DIR,
      prefix: '/',
    });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/')) {
        return reply.code(404).send({ error: 'Not found' });
      }
      return reply.sendFile('index.html', WEB_DIST_DIR);
    });
  }

  sse.start();
  if (options?.startScheduler !== false) {
    scheduler.start();
  }

  app.addHook('onClose', async () => {
    await runner.stopAll();
    await scheduler.stop();
    sse.stop();
    db.close();
  });

  return { app, db, scheduler, sse, runner };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]).endsWith(path.join('server', 'index.ts')) ||
  (process.argv[1] && path.resolve(process.argv[1]).endsWith(path.join('server', 'index.js')));

if (isMain) {
  const { app, db, sse, scheduler, runner } = await createServer();
  await app.listen({ host: HOST, port: PORT });
  console.log(`[ai-dev-ledger] listening on http://${HOST}:${PORT} (sqlite: ${db.driver})`);

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) {
      process.exit(1);
    }
    shuttingDown = true;
    const forceExit = setTimeout(() => process.exit(0), 3000);
    forceExit.unref();
    try {
      // Close SSE & keep-alive sockets first so Fastify's app.close() doesn't wait forever
      // app.close() runs the onClose hook which stops runner, scheduler, sse, and db.
      sse.stop();
      app.server.closeAllConnections?.();
      await app.close();
    } finally {
      process.exit(0);
    }
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}
