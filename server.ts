import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { Server } from 'socket.io';
import type { ClientToServerEvents, ServerToClientEvents } from './src/shared/types';
import { RoomManager } from './src/server/roomManager';
import {
  fetchArticleSummary,
  fetchWikipediaArticle,
  searchWikipediaTitles,
  validateWikiTitleInput,
} from './src/server/wikipedia';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

function isOriginAllowed(origin: string | undefined): boolean {
  if (!origin) return true;
  const configured = (process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (configured.includes(origin)) return true;
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    if (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') return true;
    if (parsed.hostname.endsWith('.github.io')) return true;
    if (parsed.hostname.endsWith('.run.app')) return true;
    if (process.env.APP_URL && origin === new URL(process.env.APP_URL).origin) return true;
  } catch {
    return false;
  }
  return false;
}

async function bootstrap() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '64kb' }));

  app.use('/api', (req, res, next) => {
    const origin = req.headers.origin;
    if (origin && isOriginAllowed(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    }
    if (req.method === 'OPTIONS') {
      res.sendStatus(204);
      return;
    }
    next();
  });

  const httpServer = http.createServer(app);

  const io = new Server<ClientToServerEvents, ServerToClientEvents>(httpServer, {
    cors: {
      origin: (origin, callback) => {
        callback(null, isOriginAllowed(origin));
      },
      methods: ['GET', 'POST'],
    },
    pingInterval: 15000,
    pingTimeout: 20000,
  });

  const roomManager = new RoomManager({
    onRoomUpdated: (room) => {
      io.to(room.code).emit('room:state', room);
    },
    onChatMessage: (roomCode, msg) => {
      io.to(roomCode).emit('room:chat', msg);
    },
    onPlayerKicked: (socketId, reason) => {
      const sock = io.sockets.sockets.get(socketId);
      if (sock) {
        const code = roomManager.getRoomCodeForSocket(socketId);
        if (code) sock.leave(code);
        sock.emit('room:kicked', reason);
      }
    },
    onPublicLobbiesChanged: (lobbies) => {
      io.emit('lobbies:update', lobbies);
    },
  });

  // REST API: Safe Wikipedia proxy routes (no arbitrary URLs; title-only validation)
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, serverNow: Date.now() });
  });

  app.get('/api/wiki/search', async (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q : '';
    const valid = validateWikiTitleInput(q);
    if (!valid || valid.length < 2) {
      res.json({ suggestions: [] });
      return;
    }
    try {
      const suggestions = await searchWikipediaTitles(valid);
      res.json({ suggestions });
    } catch {
      res.status(502).json({ suggestions: [], error: 'Search temporarily unavailable.' });
    }
  });

  app.get('/api/wiki/article', async (req, res) => {
    const title = typeof req.query.title === 'string' ? req.query.title : '';
    const valid = validateWikiTitleInput(title);
    if (!valid) {
      res.status(400).json({ error: 'Valid article title is required.' });
      return;
    }
    try {
      const article = await fetchWikipediaArticle(valid);
      res.json({ article });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to fetch article.';
      res.status(404).json({ error: message });
    }
  });

  app.get('/api/wiki/summary', async (req, res) => {
    const title = typeof req.query.title === 'string' ? req.query.title : '';
    const valid = validateWikiTitleInput(title);
    if (!valid) {
      res.status(400).json({ error: 'Valid article title is required.' });
      return;
    }
    const info = await fetchArticleSummary(valid);
    res.json(info);
  });

  // Socket.IO Real-Time Multiplayer Handlers
  io.on('connection', (socket) => {
    socket.on('lobbies:list', (cb) => {
      if (typeof cb === 'function') {
        cb(roomManager.listPublicLobbies());
      }
    });

    socket.on('room:create', (payload, cb) => {
      const name = typeof payload?.playerName === 'string' ? payload.playerName : '';
      const isPublic = payload?.isPublic !== false;
      const result = roomManager.createRoom(socket.id, name, isPublic);
      if (result.ok) {
        socket.join(result.room.code);
      }
      if (typeof cb === 'function') cb(result);
    });

    socket.on('room:join', (payload, cb) => {
      const code = typeof payload?.code === 'string' ? payload.code : '';
      const name = typeof payload?.playerName === 'string' ? payload.playerName : '';
      const result = roomManager.joinRoom(socket.id, code, name);
      if (result.ok) {
        socket.join(result.room.code);
      }
      if (typeof cb === 'function') cb(result);
    });

    socket.on('room:leave', () => {
      const code = roomManager.getRoomCodeForSocket(socket.id);
      if (code) socket.leave(code);
      roomManager.leaveRoom(socket.id);
    });

    socket.on('room:toggleReady', () => {
      roomManager.toggleReady(socket.id);
    });

    socket.on('room:updateSettings', (patch, cb) => {
      const result = roomManager.updateSettings(socket.id, patch || {});
      if (typeof cb === 'function') cb(result);
    });

    socket.on('room:randomizeRoute', async (mode, cb) => {
      const safeMode = mode === 'random' ? 'random' : 'curated';
      const result = await roomManager.randomizeRoute(socket.id, safeMode);
      if (typeof cb === 'function') cb(result);
    });

    socket.on('room:kick', (targetPlayerId) => {
      if (typeof targetPlayerId === 'string') {
        roomManager.kickPlayer(socket.id, targetPlayerId);
      }
    });

    socket.on('room:chat', (text) => {
      if (typeof text === 'string') {
        roomManager.sendChat(socket.id, text);
      }
    });

    socket.on('race:start', async (cb) => {
      const result = await roomManager.startRace(socket.id);
      if (typeof cb === 'function') cb(result);
    });

    socket.on('race:navigate', async (payload, cb) => {
      const title = typeof payload?.title === 'string' ? payload.title : '';
      const isBack = Boolean(payload?.isBack);
      const result = await roomManager.navigatePlayer(socket.id, title, isBack);
      if (typeof cb === 'function') cb(result);
    });

    socket.on('race:giveUp', () => {
      roomManager.giveUp(socket.id);
    });

    socket.on('race:endEarly', () => {
      roomManager.endRaceEarly(socket.id);
    });

    socket.on('race:rematch', async (payload, cb) => {
      const result = await roomManager.rematch(socket.id, Boolean(payload?.randomize));
      if (typeof cb === 'function') cb(result);
    });

    socket.on('disconnect', () => {
      roomManager.leaveRoom(socket.id);
    });
  });

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR !== 'true',
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`WikiSprint server running on http://0.0.0.0:${PORT}`);
  });
}

bootstrap().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
