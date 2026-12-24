import type { Server as HttpServer } from 'http';
import { WebSocket, WebSocketServer } from 'ws';

export type RealtimeEventType =
  | 'connected'
  | 'tree:created'
  | 'tree:updated'
  | 'tree:deleted'
  | 'tree:verified'
  | 'survey:created'
  | 'survey:verified'
  | 'trees:imported'
  | 'catalog:updated'
  | 'geojson:updated';

export interface RealtimeEvent {
  type: RealtimeEventType;
  treeId?: number;
  treeCode?: string;
  status?: string;
  actorName?: string;
  summary?: string;
  timestamp: string;
}

let wss: WebSocketServer | null = null;

function isAllowedWsOrigin(origin: string | undefined): boolean {
  if (!origin) return true;
  const clean = origin.trim().replace(/\/+$/, '');
  const extra = String(process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  if (extra.includes(clean)) return true;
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

export function initRealtimeServer(server: HttpServer) {
  if (wss) return wss;
  wss = new WebSocketServer({
    server,
    path: '/ws',
    verifyClient: ({ origin }, cb) => {
      if (isAllowedWsOrigin(origin)) {
        cb(true);
      } else {
        cb(false, 403, 'Origin not allowed');
      }
    },
  });

  wss.on('connection', (ws) => {
    const aliveState = { isAlive: true };
    ws.on('pong', () => {
      aliveState.isAlive = true;
    });

    const hello: RealtimeEvent = {
      type: 'connected',
      timestamp: new Date().toISOString(),
    };
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(hello));
    }

    const heartbeat = setInterval(() => {
      if (!aliveState.isAlive) {
        clearInterval(heartbeat);
        ws.terminate();
        return;
      }
      aliveState.isAlive = false;
      if (ws.readyState === WebSocket.OPEN) {
        ws.ping();
      }
    }, 30000);

    ws.on('close', () => {
      clearInterval(heartbeat);
    });
    ws.on('error', () => {
      clearInterval(heartbeat);
    });
  });

  return wss;
}

export function broadcastEvent(event: Omit<RealtimeEvent, 'timestamp'>) {
  if (!wss) return;
  const payload = JSON.stringify({
    ...event,
    timestamp: new Date().toISOString(),
  });
  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(payload);
    }
  }
}
