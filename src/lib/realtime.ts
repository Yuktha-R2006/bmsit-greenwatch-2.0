import { useEffect, useRef, useState } from 'react';

export interface RealtimeEvent {
  type:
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
  treeId?: number;
  treeCode?: string;
  status?: string;
  actorName?: string;
  summary?: string;
  timestamp: string;
}

export function useRealtime(onEvent: (ev: RealtimeEvent) => void) {
  const [wsConnected, setWsConnected] = useState(false);
  const onEventRef = useRef(onEvent);
  onEventRef.current = onEvent;

  useEffect(() => {
    let ws: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let attempt = 0;
    let disposed = false;

    const connect = () => {
      if (disposed) return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const url = `${proto}//${window.location.host}/ws`;

      try {
        ws = new WebSocket(url);
      } catch {
        scheduleReconnect();
        return;
      }

      ws.onopen = () => {
        attempt = 0;
        setWsConnected(true);
      };

      ws.onmessage = (msg) => {
        try {
          const parsed = JSON.parse(String(msg.data)) as RealtimeEvent;
          if (parsed && parsed.type && parsed.type !== 'connected') {
            onEventRef.current(parsed);
          }
        } catch {
          // ignore malformed messages
        }
      };

      ws.onclose = () => {
        setWsConnected(false);
        scheduleReconnect();
      };

      ws.onerror = () => {
        ws?.close();
      };
    };

    const scheduleReconnect = () => {
      if (disposed || reconnectTimer) return;
      const delay = Math.min(10000, 1000 * Math.pow(2, attempt));
      attempt += 1;
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        connect();
      }, delay);
    };

    const handleOnline = () => {
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        attempt = 0;
        connect();
      }
    };

    window.addEventListener('online', handleOnline);
    connect();

    return () => {
      disposed = true;
      window.removeEventListener('online', handleOnline);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      ws?.close();
    };
  }, []);

  return { wsConnected };
}
