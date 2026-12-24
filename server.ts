import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import { closeMongoConnection, connectToMongoDB } from './server/mongodb.ts';
import { ensureMongoIndexes } from './server/mongoRepository.ts';
import { UPLOADS_DIR } from './server/paths.ts';
import { initRealtimeServer } from './server/realtime.ts';
import { createApiRouter } from './server/routes.ts';

const PORT = Number(process.env.PORT) || 3000;

const EXPLICIT_ALLOWED_ORIGINS = new Set<string>([
  'https://bmsit-greenwatch-20.vercel.app',
  'https://bmsit-greenwatch-2-0.onrender.com',
  ...String(process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean),
]);

function isAllowedOrigin(origin: string | undefined): boolean {
  if (!origin) return true;
  const clean = origin.trim().replace(/\/+$/, '');
  if (EXPLICIT_ALLOWED_ORIGINS.has(clean)) return true;
  try {
    const parsed = new URL(clean);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    const host = parsed.hostname.toLowerCase();
    return (
      host.endsWith('.vercel.app') ||
      host.endsWith('.onrender.com') ||
      host.endsWith('.run.app') ||
      host === 'localhost' ||
      host === '127.0.0.1'
    );
  } catch {
    return false;
  }
}

async function startServer() {
  await connectToMongoDB();
  await ensureMongoIndexes();
  console.log('[MongoDB] Application backend initialized using MongoDB Atlas as primary database.');

  const app = express();
  app.set('trust proxy', 1);

  // CORS for split Vercel frontend + Render backend + local dev
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin && isAllowedOrigin(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With');
      res.setHeader('Access-Control-Max-Age', '86400');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  app.use(express.json({ limit: '5mb' }));

  // Serve uploaded tree photos safely from UPLOADS_DIR
  app.use('/uploads', express.static(UPLOADS_DIR, { fallthrough: false }));

  // API routes
  app.use('/api', createApiRouter());

  // Error handler for multer / JSON / upload errors
  app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (err) {
      const status = err.status || (err.code === 'LIMIT_FILE_SIZE' ? 413 : 400);
      res.status(status).json({ error: err.message || 'Request failed' });
      return;
    }
  });

  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found');
      }
    });
  }

  const server = http.createServer(app);
  initRealtimeServer(server);

  const shutdown = async (signal: string) => {
    console.log(`Received ${signal}, shutting down gracefully...`);
    await closeMongoConnection();
    server.close(() => process.exit(0));
  };
  process.once('SIGINT', () => void shutdown('SIGINT'));
  process.once('SIGTERM', () => void shutdown('SIGTERM'));

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`BMSIT Tree Inventory server listening on port ${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
