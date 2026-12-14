import Peer, { type DataConnection } from 'peerjs';
import type {
  ChatMessage,
  RoomSettings,
  RoomState,
  SanitizedArticle,
} from '../shared/types';
import {
  canStartRace,
  COUNTDOWN_DURATION_MS,
  generateRoomCode,
  pickRandomCuratedRoute,
  sanitizeRoomCode,
} from '../shared/gameLogic';
import {
  fetchBrowserArticleSummary,
  fetchBrowserRandomPair,
  fetchBrowserWikipediaArticle,
} from './wikiBrowser';
import {
  addP2PGuest,
  appendP2PChat,
  applyP2PPlayerGiveUp,
  applyP2PPlayerHop,
  beginP2PRace,
  createP2PHostRoom,
  finishP2PRace,
  removeP2PPlayer,
  resetP2PForRematch,
  startP2PCountdown,
  toggleP2PPlayerReady,
  updateP2PRoomSettings,
} from './p2pState';

const PEER_PREFIX = 'wikisprint-p2p-';
const PEER_OPTIONS = {
  debug: 0,
  config: {
    iceServers: [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
      { urls: 'stun:stun2.l.google.com:19302' },
      { urls: 'stun:global.stun.twilio.com:3478' },
    ],
  },
};

type P2PClientMsg =
  | { type: 'room:join'; playerName: string }
  | { type: 'room:toggleReady' }
  | { type: 'room:chat'; text: string }
  | { type: 'race:hop'; canonicalTitle: string; requestedTitle: string; isBack?: boolean }
  | { type: 'race:giveUp' }
  | { type: 'room:leave' };

type P2PHostMsg =
  | { type: 'room:joined'; room: RoomState; playerId: string }
  | { type: 'room:error'; error: string }
  | { type: 'room:state'; room: RoomState }
  | { type: 'room:chat'; msg: ChatMessage }
  | { type: 'room:kicked'; reason: string };

export interface P2PCallbacks {
  onRoomState: (room: RoomState) => void;
  onChatMessage: (msg: ChatMessage) => void;
  onKicked: (reason: string) => void;
  onDisconnected: (reason: string) => void;
}

export class P2PMultiplayerSession {
  private peer: Peer | null = null;
  private role: 'host' | 'guest' | null = null;
  private room: RoomState | null = null;
  private localPlayerId: string | null = null;

  // Host-only fields
  private guestConns = new Map<string, DataConnection>(); // playerId -> conn
  private connToPlayerId = new Map<DataConnection, string>();
  private countdownTimer: ReturnType<typeof setTimeout> | null = null;
  private deadlineTimer: ReturnType<typeof setTimeout> | null = null;

  // Guest-only fields
  private hostConn: DataConnection | null = null;

  private callbacks: P2PCallbacks;

  constructor(callbacks: P2PCallbacks) {
    this.callbacks = callbacks;
  }

  public isActive(): boolean {
    return this.role !== null;
  }

  public async createLobby(
    playerName: string
  ): Promise<{ ok: true; room: RoomState; playerId: string } | { ok: false; error: string }> {
    this.destroy();

    for (let attempt = 0; attempt < 3; attempt++) {
      const code = generateRoomCode(new Set());
      const peerId = `${PEER_PREFIX}${code}`;

      const opened = await this.openPeer(peerId);
      if (!opened.ok) {
        if (opened.errorType === 'unavailable-id' && attempt < 2) {
          continue;
        }
        return {
          ok: false,
          error: 'Could not reach the PeerJS signaling server. Check your internet connection or connect a custom server.',
        };
      }

      this.peer = opened.peer;
      this.role = 'host';
      const { room, hostId } = createP2PHostRoom(code, playerName);
      this.room = room;
      this.localPlayerId = hostId;

      this.peer.on('connection', (conn) => this.handleIncomingGuest(conn));

      this.refreshSummaries(room.settings.startTitle, room.settings.targetTitle);
      return { ok: true, room, playerId: hostId };
    }

    return { ok: false, error: 'Unable to allocate a P2P room code. Please try again.' };
  }

  public async joinLobby(
    rawCode: string,
    playerName: string
  ): Promise<{ ok: true; room: RoomState; playerId: string } | { ok: false; error: string }> {
    const code = sanitizeRoomCode(rawCode);
    if (code.length !== 6) {
      return { ok: false, error: 'Enter a valid 6-character room code.' };
    }

    this.destroy();

    const opened = await this.openPeer();
    if (!opened.ok) {
      return {
        ok: false,
        error: 'Could not reach the PeerJS signaling server. Please try again.',
      };
    }

    this.peer = opened.peer;
    this.role = 'guest';

    return new Promise((resolve) => {
      let settled = false;
      const finish = (
        result: { ok: true; room: RoomState; playerId: string } | { ok: false; error: string }
      ) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        if (!result.ok) this.destroy();
        resolve(result);
      };

      const timeout = setTimeout(() => {
        finish({
          ok: false,
          error: `Could not connect to P2P room "${code}". Make sure the host still has the lobby open.`,
        });
      }, 15_000);

      const peer = this.peer!;
      peer.on('error', (err) => {
        if (!settled) {
          const msg =
            err.type === 'peer-unavailable'
              ? `No active P2P lobby found for code "${code}".`
              : `Connection error (${err.type}). Try again.`;
          finish({ ok: false, error: msg });
        }
      });

      const conn = peer.connect(`${PEER_PREFIX}${code}`, {
        reliable: true,
        serialization: 'json',
      });
      this.hostConn = conn;

      conn.on('open', () => {
        conn.send({ type: 'room:join', playerName } satisfies P2PClientMsg);
      });

      conn.on('data', (raw) => {
        const msg = raw as P2PHostMsg;
        if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return;

        if (msg.type === 'room:joined') {
          this.room = msg.room;
          this.localPlayerId = msg.playerId;
          finish({ ok: true, room: msg.room, playerId: msg.playerId });
          return;
        }

        if (msg.type === 'room:error') {
          finish({ ok: false, error: msg.error });
          return;
        }

        if (msg.type === 'room:state') {
          this.room = msg.room;
          this.callbacks.onRoomState(msg.room);
          return;
        }

        if (msg.type === 'room:chat') {
          this.callbacks.onChatMessage(msg.msg);
          return;
        }

        if (msg.type === 'room:kicked') {
          const reason = msg.reason;
          this.destroy();
          this.callbacks.onKicked(reason);
        }
      });

      conn.on('close', () => {
        if (!settled) {
          finish({ ok: false, error: `Connection to room "${code}" closed.` });
        } else if (this.role === 'guest') {
          this.destroy();
          this.callbacks.onDisconnected('The lobby host disconnected.');
        }
      });

      conn.on('error', () => {
        if (!settled) {
          finish({ ok: false, error: `Unable to establish peer connection to "${code}".` });
        }
      });
    });
  }

  public toggleReady(): void {
    if (this.role === 'guest' && this.hostConn?.open) {
      this.hostConn.send({ type: 'room:toggleReady' } satisfies P2PClientMsg);
    }
  }

  public updateSettings(patch: Partial<RoomSettings>): { ok: true } | { ok: false; error: string } {
    if (this.role !== 'host' || !this.room) {
      return { ok: false, error: 'Only the host can change lobby settings.' };
    }
    const res = updateP2PRoomSettings(this.room, patch);
    if (!res.ok) return res;
    this.room = res.room;
    this.broadcastState();
    if (res.routeChanged) {
      this.refreshSummaries(res.room.settings.startTitle, res.room.settings.targetTitle);
    }
    return { ok: true };
  }

  public async randomizeRoute(mode: 'curated' | 'random'): Promise<void> {
    if (this.role !== 'host' || !this.room) return;
    const pair =
      mode === 'random'
        ? await fetchBrowserRandomPair()
        : pickRandomCuratedRoute(this.room.settings.startTitle);
    this.updateSettings({
      routeMode: mode,
      startTitle: pair.startTitle,
      targetTitle: pair.targetTitle,
    });
  }

  public kickPlayer(targetPlayerId: string): void {
    if (this.role !== 'host' || !this.room || targetPlayerId === this.localPlayerId) return;
    const conn = this.guestConns.get(targetPlayerId);
    if (conn) {
      try {
        conn.send({
          type: 'room:kicked',
          reason: 'You were removed from the lobby by the host.',
        } satisfies P2PHostMsg);
      } catch {
        // Ignore send errors on closing channel
      }
      this.guestConns.delete(targetPlayerId);
      this.connToPlayerId.delete(conn);
      setTimeout(() => conn.close(), 80);
    }
    const { room } = removeP2PPlayer(this.room, targetPlayerId, 'was removed from the lobby.');
    this.room = room;
    this.broadcastState();
  }

  public sendChat(text: string): void {
    if (this.role === 'host' && this.room && this.localPlayerId) {
      const { room, message } = appendP2PChat(this.room, this.localPlayerId, text);
      if (message) {
        this.room = room;
        this.broadcastChat(message);
      }
    } else if (this.role === 'guest' && this.hostConn?.open) {
      this.hostConn.send({ type: 'room:chat', text } satisfies P2PClientMsg);
    }
  }

  public async startRace(): Promise<{ ok: true; startArticle: SanitizedArticle } | { ok: false; error: string }> {
    if (this.role !== 'host' || !this.room) {
      return { ok: false, error: 'Only the host can start the race.' };
    }
    const check = canStartRace(this.room);
    if (!check.ok) {
      return { ok: false, error: check.reason || 'Cannot start race.' };
    }

    let startArticle: SanitizedArticle;
    try {
      startArticle = await fetchBrowserWikipediaArticle(this.room.settings.startTitle);
    } catch {
      return {
        ok: false,
        error: `Could not load start article "${this.room.settings.startTitle}".`,
      };
    }

    const targetInfo = await fetchBrowserArticleSummary(this.room.settings.targetTitle);
    if (startArticle.title.toLowerCase() === targetInfo.title.toLowerCase()) {
      return {
        ok: false,
        error: 'Start and target resolve to the same Wikipedia article.',
      };
    }

    if (!this.room || this.room.phase !== 'LOBBY') {
      return { ok: false, error: 'Race state changed.' };
    }

    this.clearTimers();
    this.room = startP2PCountdown(
      this.room,
      startArticle.title,
      startArticle.summary,
      targetInfo.title,
      targetInfo.summary
    );
    this.broadcastState();

    this.countdownTimer = setTimeout(() => {
      if (!this.room || this.room.phase !== 'COUNTDOWN') return;
      this.room = beginP2PRace(this.room);
      if (this.room.raceEndsAt) {
        this.scheduleDeadline(this.room.raceEndsAt);
      }
      this.broadcastState();
    }, COUNTDOWN_DURATION_MS);

    return { ok: true, startArticle };
  }

  public async navigateLocal(
    title: string,
    isBack = false
  ): Promise<
    | { ok: true; article: SanitizedArticle; finished: boolean }
    | { ok: false; error: string }
  > {
    if (!this.room || !this.localPlayerId || this.room.phase !== 'RACING') {
      return { ok: false, error: 'Race is not currently active.' };
    }
    const me = this.room.players.find((p) => p.id === this.localPlayerId);
    if (!me || me.finishedAtMs !== null || me.gaveUp) {
      return { ok: false, error: 'Your run has already ended.' };
    }

    let destination = title;
    if (isBack) {
      if (!this.room.settings.allowBack) {
        return { ok: false, error: 'Back button is disabled for this race.' };
      }
      if (me.path.length < 2) {
        return { ok: false, error: 'No previous article to return to.' };
      }
      destination = me.path[me.path.length - 2].title;
    }

    let article: SanitizedArticle;
    try {
      article = await fetchBrowserWikipediaArticle(destination);
    } catch {
      return { ok: false, error: `Could not load "${destination}". Try another link.` };
    }

    if (this.role === 'host') {
      if (!this.room || this.room.phase !== 'RACING') {
        return { ok: false, error: 'Race already ended.' };
      }
      const res = applyP2PPlayerHop(
        this.room,
        this.localPlayerId,
        article.title,
        destination,
        isBack
      );
      this.room = res.room;
      if (res.triggeredGraceDeadline) {
        this.scheduleDeadline(res.triggeredGraceDeadline);
      }
      if (res.shouldFinishRace) {
        this.clearTimers();
        this.room = finishP2PRace(this.room, 'completed');
      }
      this.broadcastState();
      return { ok: true, article, finished: res.finished };
    }

    // Guest: send lightweight hop event to host over WebRTC
    if (this.hostConn?.open) {
      this.hostConn.send({
        type: 'race:hop',
        canonicalTitle: article.title,
        requestedTitle: destination,
        isBack,
      } satisfies P2PClientMsg);
    }
    const won =
      article.title.toLowerCase() === this.room.settings.targetTitle.toLowerCase() ||
      destination.toLowerCase() === this.room.settings.targetTitle.toLowerCase();
    return { ok: true, article, finished: won };
  }

  public giveUp(): void {
    if (this.role === 'host' && this.room && this.localPlayerId) {
      const res = applyP2PPlayerGiveUp(this.room, this.localPlayerId);
      this.room = res.room;
      if (res.shouldFinishRace) {
        this.clearTimers();
        this.room = finishP2PRace(this.room, 'completed');
      }
      this.broadcastState();
    } else if (this.role === 'guest' && this.hostConn?.open) {
      this.hostConn.send({ type: 'race:giveUp' } satisfies P2PClientMsg);
    }
  }

  public endRaceEarly(): void {
    if (this.role !== 'host' || !this.room) return;
    this.clearTimers();
    this.room = finishP2PRace(this.room, 'host_ended');
    this.broadcastState();
  }

  public async rematch(randomize = false): Promise<void> {
    if (this.role !== 'host' || !this.room) return;
    this.clearTimers();

    let nextStart = this.room.settings.startTitle;
    let nextTarget = this.room.settings.targetTitle;
    if (randomize) {
      const pair =
        this.room.settings.routeMode === 'random'
          ? await fetchBrowserRandomPair()
          : pickRandomCuratedRoute(this.room.settings.startTitle);
      nextStart = pair.startTitle;
      nextTarget = pair.targetTitle;
    }

    this.room = resetP2PForRematch(this.room, nextStart, nextTarget);
    this.broadcastState();
    if (randomize) {
      this.refreshSummaries(nextStart, nextTarget);
    }
  }

  public leave(): void {
    if (this.role === 'guest' && this.hostConn?.open) {
      try {
        this.hostConn.send({ type: 'room:leave' } satisfies P2PClientMsg);
      } catch {
        // Ignore send errors
      }
    }
    this.destroy();
  }

  public destroy(): void {
    this.clearTimers();
    for (const conn of this.guestConns.values()) {
      try {
        conn.close();
      } catch {
        // Ignore
      }
    }
    this.guestConns.clear();
    this.connToPlayerId.clear();

    if (this.hostConn) {
      try {
        this.hostConn.close();
      } catch {
        // Ignore
      }
      this.hostConn = null;
    }

    if (this.peer) {
      try {
        this.peer.destroy();
      } catch {
        // Ignore
      }
      this.peer = null;
    }

    this.role = null;
    this.room = null;
    this.localPlayerId = null;
  }

  private openPeer(
    id?: string
  ): Promise<{ ok: true; peer: Peer } | { ok: false; errorType: string }> {
    return new Promise((resolve) => {
      let settled = false;
      const peer = id ? new Peer(id, PEER_OPTIONS) : new Peer(PEER_OPTIONS);
      const timeout = setTimeout(() => {
        if (settled) return;
        settled = true;
        peer.destroy();
        resolve({ ok: false, errorType: 'timeout' });
      }, 10_000);

      peer.on('open', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        resolve({ ok: true, peer });
      });

      peer.on('error', (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        peer.destroy();
        resolve({ ok: false, errorType: err.type || 'unknown' });
      });
    });
  }

  private handleIncomingGuest(conn: DataConnection): void {
    conn.on('data', (raw) => {
      if (this.role !== 'host' || !this.room) return;
      const msg = raw as P2PClientMsg;
      if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return;

      if (msg.type === 'room:join') {
        const existing = this.connToPlayerId.get(conn);
        if (existing) {
          this.safeSend(conn, {
            type: 'room:joined',
            room: { ...this.room, serverNow: Date.now() },
            playerId: existing,
          });
          return;
        }

        const added = addP2PGuest(this.room, msg.playerName);
        if (!added.ok) {
          this.safeSend(conn, { type: 'room:error', error: added.error });
          setTimeout(() => conn.close(), 120);
          return;
        }

        this.room = added.room;
        this.guestConns.set(added.playerId, conn);
        this.connToPlayerId.set(conn, added.playerId);

        this.safeSend(conn, {
          type: 'room:joined',
          room: this.room,
          playerId: added.playerId,
        });
        this.broadcastState();
        return;
      }

      const guestId = this.connToPlayerId.get(conn);
      if (!guestId) return;

      if (msg.type === 'room:toggleReady') {
        this.room = toggleP2PPlayerReady(this.room, guestId);
        this.broadcastState();
      } else if (msg.type === 'room:chat') {
        const { room, message } = appendP2PChat(this.room, guestId, msg.text);
        if (message) {
          this.room = room;
          this.broadcastChat(message);
        }
      } else if (msg.type === 'race:hop') {
        const res = applyP2PPlayerHop(
          this.room,
          guestId,
          msg.canonicalTitle,
          msg.requestedTitle,
          Boolean(msg.isBack)
        );
        this.room = res.room;
        if (res.triggeredGraceDeadline) {
          this.scheduleDeadline(res.triggeredGraceDeadline);
        }
        if (res.shouldFinishRace) {
          this.clearTimers();
          this.room = finishP2PRace(this.room, 'completed');
        }
        this.broadcastState();
      } else if (msg.type === 'race:giveUp') {
        const res = applyP2PPlayerGiveUp(this.room, guestId);
        this.room = res.room;
        if (res.shouldFinishRace) {
          this.clearTimers();
          this.room = finishP2PRace(this.room, 'completed');
        }
        this.broadcastState();
      } else if (msg.type === 'room:leave') {
        this.handleGuestDisconnect(conn);
      }
    });

    conn.on('close', () => this.handleGuestDisconnect(conn));
    conn.on('error', () => this.handleGuestDisconnect(conn));
  }

  private handleGuestDisconnect(conn: DataConnection): void {
    const guestId = this.connToPlayerId.get(conn);
    if (!guestId || !this.room) return;
    this.connToPlayerId.delete(conn);
    this.guestConns.delete(guestId);

    const { room, shouldFinish } = removeP2PPlayer(this.room, guestId);
    this.room = shouldFinish ? finishP2PRace(room, 'completed') : room;
    if (shouldFinish) this.clearTimers();
    this.broadcastState();
  }

  private safeSend(conn: DataConnection, payload: P2PHostMsg): void {
    const sendNow = () => {
      try {
        conn.send(payload);
      } catch {
        // Ignore broken pipe; close event cleans up
      }
    };
    if (conn.open) {
      sendNow();
    } else {
      conn.once('open', sendNow);
    }
  }

  private broadcastState(): void {
    if (!this.room) return;
    const snap: RoomState = { ...this.room, serverNow: Date.now() };
    this.room = snap;
    this.callbacks.onRoomState(snap);

    const payload: P2PHostMsg = { type: 'room:state', room: snap };
    for (const conn of this.guestConns.values()) {
      if (conn.open) {
        this.safeSend(conn, payload);
      }
    }
  }

  private broadcastChat(msg: ChatMessage): void {
    this.callbacks.onChatMessage(msg);
    const payload: P2PHostMsg = { type: 'room:chat', msg };
    for (const conn of this.guestConns.values()) {
      if (conn.open) {
        try {
          conn.send(payload);
        } catch {
          // Ignore
        }
      }
    }
  }

  private scheduleDeadline(deadlineEpochMs: number): void {
    if (this.deadlineTimer) {
      clearTimeout(this.deadlineTimer);
      this.deadlineTimer = null;
    }
    const delay = Math.max(0, deadlineEpochMs - Date.now());
    this.deadlineTimer = setTimeout(() => {
      if (!this.room || this.room.phase !== 'RACING') return;
      this.room = finishP2PRace(this.room, 'timeout');
      this.broadcastState();
    }, delay);
  }

  private clearTimers(): void {
    if (this.countdownTimer) {
      clearTimeout(this.countdownTimer);
      this.countdownTimer = null;
    }
    if (this.deadlineTimer) {
      clearTimeout(this.deadlineTimer);
      this.deadlineTimer = null;
    }
  }

  private refreshSummaries(startTitle: string, targetTitle: string): void {
    Promise.all([
      fetchBrowserArticleSummary(startTitle),
      fetchBrowserArticleSummary(targetTitle),
    ])
      .then(([s, t]) => {
        if (!this.room) return;
        if (
          this.room.settings.startTitle !== startTitle ||
          this.room.settings.targetTitle !== targetTitle
        ) {
          return;
        }
        this.room = { ...this.room, startSummary: s.summary, targetSummary: t.summary };
        this.broadcastState();
      })
      .catch(() => {});
  }
}
