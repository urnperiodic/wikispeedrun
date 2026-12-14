import { io, type Socket } from 'socket.io-client';
import type { ClientToServerEvents, ServerToClientEvents } from '../shared/types';

export type WikiSprintSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

const STORAGE_KEY = 'wikisprint_server_url';

export function sanitizeServerUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return '';
    }
    return parsed.origin;
  } catch {
    return '';
  }
}

export function getConfiguredServerUrl(): string {
  if (typeof window !== 'undefined') {
    const params = new URLSearchParams(window.location.search);
    const fromQuery = sanitizeServerUrl(params.get('server') || '');
    if (fromQuery) return fromQuery;

    try {
      const fromStorage = sanitizeServerUrl(window.localStorage.getItem(STORAGE_KEY) || '');
      if (fromStorage) return fromStorage;
    } catch {
      // Ignore storage access issues
    }
  }
  const fromEnv = sanitizeServerUrl(import.meta.env.VITE_SERVER_URL || '');
  return fromEnv;
}

export function saveConfiguredServerUrl(rawUrl: string): string {
  const clean = sanitizeServerUrl(rawUrl);
  try {
    if (clean) {
      window.localStorage.setItem(STORAGE_KEY, clean);
    } else {
      window.localStorage.removeItem(STORAGE_KEY);
    }
  } catch {
    // Ignore storage access issues
  }
  return clean;
}

export function getApiBaseUrl(): string {
  return getConfiguredServerUrl();
}

export async function probeMultiplayerServer(serverOrigin: string): Promise<boolean> {
  const healthUrl = serverOrigin ? `${serverOrigin}/api/health` : '/api/health';
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 3500);
  try {
    const res = await fetch(healthUrl, { signal: controller.signal });
    if (!res.ok) return false;
    const data = (await res.json()) as { ok?: boolean };
    return data.ok === true;
  } catch {
    return false;
  } finally {
    clearTimeout(timeout);
  }
}

let socketInstance: WikiSprintSocket | null = null;
let socketOrigin: string | null = null;

export function getSocket(serverOrigin = getConfiguredServerUrl()): WikiSprintSocket {
  if (socketInstance && socketOrigin === serverOrigin) {
    return socketInstance;
  }
  if (socketInstance) {
    socketInstance.disconnect();
    socketInstance = null;
  }
  socketOrigin = serverOrigin;
  socketInstance = io(serverOrigin || undefined, {
    transports: ['websocket', 'polling'],
    autoConnect: true,
    reconnection: true,
    reconnectionAttempts: 8,
    reconnectionDelay: 900,
  });
  return socketInstance;
}

export function disconnectSocket(): void {
  if (socketInstance) {
    socketInstance.disconnect();
    socketInstance = null;
    socketOrigin = null;
  }
}
