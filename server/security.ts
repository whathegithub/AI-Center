import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

export function registerLocalSecurity(app: FastifyInstance, port: number): void {
  const allowedHosts = new Set([
    `127.0.0.1:${port}`,
    `localhost:${port}`,
    '127.0.0.1',
    'localhost',
  ]);
  const allowedOrigins = new Set([
    `http://127.0.0.1:${port}`,
    `http://localhost:${port}`,
    'http://127.0.0.1:5173',
    'http://localhost:5173',
  ]);

  app.addHook('onRequest', async (req: FastifyRequest, reply: FastifyReply) => {
    const host = req.headers.host?.toLowerCase();
    if (!host || !allowedHosts.has(host)) {
      reply.code(403).send({ error: 'Forbidden host' });
      return;
    }

    const url = req.url;
    const isApi = url.startsWith('/api/');
    if (!isApi) return;

    const isWrite = req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS';
    const isSensitiveRead =
      url.startsWith('/api/fs/') ||
      url.startsWith('/api/discovery/') ||
      url.startsWith('/api/settings');

    if (isWrite || isSensitiveRead) {
      const origin = req.headers.origin?.toLowerCase();
      if (origin && !allowedOrigins.has(origin)) {
        reply.code(403).send({ error: 'Cross-origin request blocked' });
        return;
      }
      const fetchSite = req.headers['sec-fetch-site'];
      if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') {
        reply.code(403).send({ error: 'Cross-site request blocked' });
        return;
      }
    }
  });
}
