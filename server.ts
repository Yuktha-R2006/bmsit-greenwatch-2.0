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

async function startServer() {
  await connectToMongoDB();
  await ensureMongoIndexes();
  console.log('[MongoDB] Application backend initialized using MongoDB Atlas as primary database.');

  const app = express();
  app.set('trust proxy', 1);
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
