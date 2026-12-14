import { randomUUID } from 'node:crypto';
import type {
  ChatMessage,
  PlayerState,
  PublicLobbySummary,
  RaceEventItem,
  RoomSettings,
  RoomState,
  SanitizedArticle,
} from '../shared/types';
import {
  canStartRace,
  computeNextDeadline,
  COUNTDOWN_DURATION_MS,
  createDefaultSettings,
  formatDurationMs,
  formatPlacement,
  generateRoomCode,
  normalizeWikiTitle,
  pickAvailableColor,
  pickRandomCuratedRoute,
  pickUniquePlayerName,
  sanitizePlayerName,
  sanitizeRoomCode,
  shouldEndRace,
  titlesMatch,
  validateSettingsPatch,
} from '../shared/gameLogic';
import {
  fetchArticleSummary,
  fetchRandomArticlePair,
  fetchWikipediaArticle,
} from './wikipedia';

interface InternalRoom {
  state: RoomState;
  socketToPlayer: Map<string, string>;
  playerToSocket: Map<string, string>;
  playerAllowedLinks: Map<string, Set<string>>;
  lastChatAt: Map<string, number>;
  countdownTimer: ReturnType<typeof setTimeout> | null;
  deadlineTimer: ReturnType<typeof setTimeout> | null;
  cleanupTimer: ReturnType<typeof setTimeout> | null;
}

export interface RoomManagerHooks {
  onRoomUpdated: (room: RoomState) => void;
  onChatMessage: (roomCode: string, message: ChatMessage) => void;
  onPlayerKicked: (socketId: string, reason: string) => void;
  onPublicLobbiesChanged: (lobbies: PublicLobbySummary[]) => void;
}

export class RoomManager {
  private rooms = new Map<string, InternalRoom>();
  private socketRoomMap = new Map<string, string>();
  private hooks: RoomManagerHooks;

  constructor(hooks: RoomManagerHooks) {
    this.hooks = hooks;
  }

  public getRoomCodeForSocket(socketId: string): string | undefined {
    return this.socketRoomMap.get(socketId);
  }

  public getRoomSnapshot(code: string): RoomState | null {
    const internal = this.rooms.get(sanitizeRoomCode(code));
    if (!internal) return null;
    return this.serializeRoom(internal);
  }

  public listPublicLobbies(): PublicLobbySummary[] {
    const summaries: PublicLobbySummary[] = [];
    for (const internal of this.rooms.values()) {
      const { state } = internal;
      const connectedPlayers = state.players.filter((p) => p.connected);
      if (!state.settings.isPublic || connectedPlayers.length === 0) continue;
      const host = connectedPlayers.find((p) => p.isHost) || connectedPlayers[0];
      summaries.push({
        code: state.code,
        hostName: host.name,
        playerCount: connectedPlayers.length,
        maxPlayers: state.settings.maxPlayers,
        phase: state.phase,
        startTitle: state.settings.startTitle,
        targetTitle: state.settings.targetTitle,
      });
    }
    return summaries.sort((a, b) => {
      if (a.phase === 'LOBBY' && b.phase !== 'LOBBY') return -1;
      if (a.phase !== 'LOBBY' && b.phase === 'LOBBY') return 1;
      return b.playerCount - a.playerCount;
    });
  }

  public createRoom(
    socketId: string,
    rawName: string,
    isPublic = true
  ): { ok: true; room: RoomState; playerId: string } | { ok: false; error: string } {
    const cleanName = sanitizePlayerName(rawName);
    if (!cleanName) {
      return { ok: false, error: 'Please enter a display name (1–22 characters).' };
    }

    // Leave any existing room first
    this.leaveRoom(socketId);

    const existingCodes = new Set(this.rooms.keys());
    const code = generateRoomCode(existingCodes);
    const settings = createDefaultSettings();
    settings.isPublic = Boolean(isPublic);

    const playerId = randomUUID();
    const hostPlayer: PlayerState = {
      id: playerId,
      name: cleanName,
      color: pickAvailableColor([]),
      isHost: true,
      isReady: true,
      connected: true,
      currentTitle: settings.startTitle,
      clicks: 0,
      path: [],
      finishedAtMs: null,
      placement: null,
      gaveUp: false,
    };

    const state: RoomState = {
      code,
      phase: 'LOBBY',
      settings,
      players: [hostPlayer],
      countdownEndsAt: null,
      raceStartedAt: null,
      raceEndsAt: null,
      graceStartedAt: null,
      firstFinisherName: null,
      targetSummary: '',
      startSummary: '',
      feed: [this.makeEvent('join', `${cleanName} created the lobby.`, cleanName, hostPlayer.color)],
      chat: [],
      roundNumber: 1,
      endReason: null,
      serverNow: Date.now(),
    };

    const internal: InternalRoom = {
      state,
      socketToPlayer: new Map([[socketId, playerId]]),
      playerToSocket: new Map([[playerId, socketId]]),
      playerAllowedLinks: new Map(),
      lastChatAt: new Map(),
      countdownTimer: null,
      deadlineTimer: null,
      cleanupTimer: null,
    };

    this.rooms.set(code, internal);
    this.socketRoomMap.set(socketId, code);

    this.refreshRouteSummaries(code);
    this.emitPublicLobbies();

    return { ok: true, room: this.serializeRoom(internal), playerId };
  }

  public joinRoom(
    socketId: string,
    rawCode: string,
    rawName: string
  ): { ok: true; room: RoomState; playerId: string } | { ok: false; error: string } {
    const cleanName = sanitizePlayerName(rawName);
    if (!cleanName) {
      return { ok: false, error: 'Please enter a display name (1–22 characters).' };
    }

    const code = sanitizeRoomCode(rawCode);
    if (code.length !== 6) {
      return { ok: false, error: 'Enter a valid 6-character room code.' };
    }

    const internal = this.rooms.get(code);
    if (!internal) {
      return { ok: false, error: `No active lobby found for code "${code}".` };
    }

    // If this socket is already in this room, return current snapshot idempotently
    const existingPlayerId = internal.socketToPlayer.get(socketId);
    if (existingPlayerId) {
      return { ok: true, room: this.serializeRoom(internal), playerId: existingPlayerId };
    }

    if (internal.state.phase !== 'LOBBY') {
      return {
        ok: false,
        error: 'This race is currently in progress. Wait for the round to finish or create a new lobby.',
      };
    }

    const connectedCount = internal.state.players.filter((p) => p.connected).length;
    if (connectedCount >= internal.state.settings.maxPlayers) {
      return {
        ok: false,
        error: `Lobby is full (${connectedCount}/${internal.state.settings.maxPlayers} players).`,
      };
    }

    // Leave any other room first
    this.leaveRoom(socketId);

    if (internal.cleanupTimer) {
      clearTimeout(internal.cleanupTimer);
      internal.cleanupTimer = null;
    }

    const uniqueName = pickUniquePlayerName(cleanName, internal.state.players);
    const color = pickAvailableColor(internal.state.players);
    const playerId = randomUUID();

    const newPlayer: PlayerState = {
      id: playerId,
      name: uniqueName,
      color,
      isHost: internal.state.players.filter((p) => p.connected).length === 0,
      isReady: false,
      connected: true,
      currentTitle: internal.state.settings.startTitle,
      clicks: 0,
      path: [],
      finishedAtMs: null,
      placement: null,
      gaveUp: false,
    };

    internal.state.players.push(newPlayer);
    internal.socketToPlayer.set(socketId, playerId);
    internal.playerToSocket.set(playerId, socketId);
    this.socketRoomMap.set(socketId, code);

    this.pushFeed(
      internal,
      this.makeEvent('join', `${uniqueName} joined the lobby.`, uniqueName, color)
    );

    const snapshot = this.serializeRoom(internal);
    this.hooks.onRoomUpdated(snapshot);
    this.emitPublicLobbies();

    return { ok: true, room: snapshot, playerId };
  }

  public leaveRoom(socketId: string): void {
    const code = this.socketRoomMap.get(socketId);
    if (!code) return;
    this.socketRoomMap.delete(socketId);

    const internal = this.rooms.get(code);
    if (!internal) return;

    const playerId = internal.socketToPlayer.get(socketId);
    internal.socketToPlayer.delete(socketId);
    if (!playerId) return;
    internal.playerToSocket.delete(playerId);

    const player = internal.state.players.find((p) => p.id === playerId);
    if (!player) return;

    const wasHost = player.isHost;

    if (internal.state.phase === 'LOBBY' || internal.state.phase === 'FINISHED') {
      internal.state.players = internal.state.players.filter((p) => p.id !== playerId);
      internal.playerAllowedLinks.delete(playerId);
    } else {
      player.connected = false;
      player.isHost = false;
    }

    this.pushFeed(
      internal,
      this.makeEvent('leave', `${player.name} left the lobby.`, player.name, player.color)
    );

    const remainingConnected = internal.state.players.filter((p) => p.connected);
    if (remainingConnected.length === 0) {
      this.clearTimers(internal);
      internal.cleanupTimer = setTimeout(() => {
        this.rooms.delete(code);
        this.emitPublicLobbies();
      }, 30_000);
      this.emitPublicLobbies();
      return;
    }

    if (wasHost) {
      remainingConnected[0].isHost = true;
      remainingConnected[0].isReady = true;
      this.pushFeed(
        internal,
        this.makeEvent(
          'system',
          `${remainingConnected[0].name} is now the lobby host.`,
          remainingConnected[0].name,
          remainingConnected[0].color
        )
      );
    }

    if (internal.state.phase === 'RACING' && shouldEndRace(internal.state.players)) {
      this.finishRace(internal, 'completed');
      return;
    }

    this.hooks.onRoomUpdated(this.serializeRoom(internal));
    this.emitPublicLobbies();
  }

  public toggleReady(socketId: string): void {
    const ctx = this.getSocketContext(socketId);
    if (!ctx || ctx.internal.state.phase !== 'LOBBY') return;
    ctx.player.isReady = !ctx.player.isReady;
    this.hooks.onRoomUpdated(this.serializeRoom(ctx.internal));
  }

  public updateSettings(
    socketId: string,
    patch: Partial<RoomSettings>
  ): { ok: true; room: RoomState } | { ok: false; error: string } {
    const ctx = this.getSocketContext(socketId);
    if (!ctx) return { ok: false, error: 'You are not in a lobby.' };
    if (!ctx.player.isHost) return { ok: false, error: 'Only the host can change lobby settings.' };
    if (ctx.internal.state.phase !== 'LOBBY') {
      return { ok: false, error: 'Settings can only be edited in the lobby.' };
    }

    const connectedCount = ctx.internal.state.players.filter((p) => p.connected).length;
    if (patch.maxPlayers !== undefined && patch.maxPlayers < connectedCount) {
      return {
        ok: false,
        error: `Cannot set max players below current player count (${connectedCount}).`,
      };
    }

    const validated = validateSettingsPatch(ctx.internal.state.settings, patch);
    if (!validated.ok) return validated;

    const routeChanged =
      validated.next.startTitle !== ctx.internal.state.settings.startTitle ||
      validated.next.targetTitle !== ctx.internal.state.settings.targetTitle;

    ctx.internal.state.settings = validated.next;
    for (const p of ctx.internal.state.players) {
      p.currentTitle = validated.next.startTitle;
    }

    const snapshot = this.serializeRoom(ctx.internal);
    this.hooks.onRoomUpdated(snapshot);
    this.emitPublicLobbies();

    if (routeChanged) {
      this.refreshRouteSummaries(ctx.internal.state.code);
    }

    return { ok: true, room: snapshot };
  }

  public async randomizeRoute(
    socketId: string,
    mode: 'curated' | 'random'
  ): Promise<{ ok: true; startTitle: string; targetTitle: string } | { ok: false; error: string }> {
    const ctx = this.getSocketContext(socketId);
    if (!ctx) return { ok: false, error: 'You are not in a lobby.' };
    if (!ctx.player.isHost) return { ok: false, error: 'Only the host can roll a new route.' };
    if (ctx.internal.state.phase !== 'LOBBY') {
      return { ok: false, error: 'Route can only be changed in the lobby.' };
    }

    let startTitle: string;
    let targetTitle: string;

    if (mode === 'random') {
      const pair = await fetchRandomArticlePair();
      startTitle = pair.startTitle;
      targetTitle = pair.targetTitle;
    } else {
      const curated = pickRandomCuratedRoute(ctx.internal.state.settings.startTitle);
      startTitle = curated.startTitle;
      targetTitle = curated.targetTitle;
    }

    ctx.internal.state.settings = {
      ...ctx.internal.state.settings,
      routeMode: mode,
      startTitle,
      targetTitle,
    };

    for (const p of ctx.internal.state.players) {
      p.currentTitle = startTitle;
    }

    this.hooks.onRoomUpdated(this.serializeRoom(ctx.internal));
    this.emitPublicLobbies();
    this.refreshRouteSummaries(ctx.internal.state.code);

    return { ok: true, startTitle, targetTitle };
  }

  public kickPlayer(socketId: string, targetPlayerId: string): void {
    const ctx = this.getSocketContext(socketId);
    if (!ctx || !ctx.player.isHost || ctx.internal.state.phase !== 'LOBBY') return;
    if (targetPlayerId === ctx.player.id) return;

    const targetSocket = ctx.internal.playerToSocket.get(targetPlayerId);
    const targetPlayer = ctx.internal.state.players.find((p) => p.id === targetPlayerId);
    if (!targetPlayer) return;

    ctx.internal.state.players = ctx.internal.state.players.filter((p) => p.id !== targetPlayerId);
    if (targetSocket) {
      ctx.internal.socketToPlayer.delete(targetSocket);
      this.socketRoomMap.delete(targetSocket);
      this.hooks.onPlayerKicked(targetSocket, 'You were removed from the lobby by the host.');
    }
    ctx.internal.playerToSocket.delete(targetPlayerId);

    this.pushFeed(
      ctx.internal,
      this.makeEvent('system', `${targetPlayer.name} was removed from the lobby.`)
    );
    this.hooks.onRoomUpdated(this.serializeRoom(ctx.internal));
    this.emitPublicLobbies();
  }

  public sendChat(socketId: string, rawText: string): void {
    const ctx = this.getSocketContext(socketId);
    if (!ctx) return;

    const text = typeof rawText === 'string' ? rawText.replace(/\s+/g, ' ').trim().slice(0, 240) : '';
    if (!text) return;

    const now = Date.now();
    const prev = ctx.internal.lastChatAt.get(ctx.player.id) || 0;
    if (now - prev < 350) return; // Simple anti-spam throttle
    ctx.internal.lastChatAt.set(ctx.player.id, now);

    const msg: ChatMessage = {
      id: randomUUID(),
      playerId: ctx.player.id,
      playerName: ctx.player.name,
      playerColor: ctx.player.color,
      text,
      timestamp: now,
    };

    ctx.internal.state.chat.push(msg);
    if (ctx.internal.state.chat.length > 60) {
      ctx.internal.state.chat = ctx.internal.state.chat.slice(-60);
    }

    this.hooks.onChatMessage(ctx.internal.state.code, msg);
  }

  public async startRace(
    socketId: string
  ): Promise<{ ok: true } | { ok: false; error: string }> {
    const ctx = this.getSocketContext(socketId);
    if (!ctx) return { ok: false, error: 'You are not in a lobby.' };
    if (!ctx.player.isHost) return { ok: false, error: 'Only the host can start the race.' };
    if (ctx.internal.state.phase !== 'LOBBY') {
      return { ok: false, error: 'Race has already started.' };
    }

    const readiness = canStartRace(ctx.internal.state);
    if (!readiness.ok) {
      return { ok: false, error: readiness.reason || 'Cannot start race.' };
    }

    // Resolve canonical start article & target summary before countdown begins
    let startArticle: SanitizedArticle;
    try {
      startArticle = await fetchWikipediaArticle(ctx.internal.state.settings.startTitle);
    } catch {
      return {
        ok: false,
        error: `Could not load start article "${ctx.internal.state.settings.startTitle}". Please pick another article.`,
      };
    }

    const targetInfo = await fetchArticleSummary(ctx.internal.state.settings.targetTitle);
    if (titlesMatch(startArticle.title, targetInfo.title)) {
      return {
        ok: false,
        error: 'Start and target resolve to the same Wikipedia article. Choose two distinct articles.',
      };
    }

    // Re-verify still in LOBBY after async prefetch
    if (ctx.internal.state.phase !== 'LOBBY') {
      return { ok: false, error: 'Race state changed while starting.' };
    }

    ctx.internal.state.settings.startTitle = startArticle.title;
    ctx.internal.state.settings.targetTitle = targetInfo.title;
    ctx.internal.state.startSummary = startArticle.summary;
    ctx.internal.state.targetSummary = targetInfo.summary;

    const initialLinkSet = new Set(startArticle.links.map((t) => normalizeWikiTitle(t)));

    for (const p of ctx.internal.state.players) {
      p.currentTitle = startArticle.title;
      p.clicks = 0;
      p.path = [{ title: startArticle.title, elapsedMs: 0 }];
      p.finishedAtMs = null;
      p.placement = null;
      p.gaveUp = false;
      ctx.internal.playerAllowedLinks.set(p.id, new Set(initialLinkSet));
    }

    const now = Date.now();
    ctx.internal.state.phase = 'COUNTDOWN';
    ctx.internal.state.countdownEndsAt = now + COUNTDOWN_DURATION_MS;
    ctx.internal.state.raceStartedAt = null;
    ctx.internal.state.raceEndsAt = null;
    ctx.internal.state.graceStartedAt = null;
    ctx.internal.state.firstFinisherName = null;
    ctx.internal.state.endReason = null;

    this.pushFeed(
      ctx.internal,
      this.makeEvent(
        'system',
        `Countdown started: ${startArticle.title} → ${targetInfo.title}`
      )
    );

    this.clearTimers(ctx.internal);
    ctx.internal.countdownTimer = setTimeout(() => {
      this.beginActiveRace(ctx.internal);
    }, COUNTDOWN_DURATION_MS);

    this.hooks.onRoomUpdated(this.serializeRoom(ctx.internal));
    this.emitPublicLobbies();

    return { ok: true };
  }

  public async navigatePlayer(
    socketId: string,
    rawTitle: string,
    isBack = false
  ): Promise<
    | { ok: true; article: SanitizedArticle; finished: boolean; placement: number | null }
    | { ok: false; error: string }
  > {
    const ctx = this.getSocketContext(socketId);
    if (!ctx) return { ok: false, error: 'Not connected to a room.' };
    const { internal, player } = ctx;

    if (internal.state.phase !== 'RACING' || !internal.state.raceStartedAt) {
      return { ok: false, error: 'Race is not currently active.' };
    }
    if (player.finishedAtMs !== null || player.gaveUp) {
      return { ok: false, error: 'Your run has already ended.' };
    }

    let destinationTitle = rawTitle;

    if (isBack) {
      if (!internal.state.settings.allowBack) {
        return { ok: false, error: 'Back button is disabled for this race.' };
      }
      if (player.path.length < 2) {
        return { ok: false, error: 'No previous article to return to.' };
      }
      destinationTitle = player.path[player.path.length - 2].title;
    } else {
      const allowed = internal.playerAllowedLinks.get(player.id);
      const normDest = normalizeWikiTitle(destinationTitle);
      if (allowed && allowed.size > 0 && !allowed.has(normDest)) {
        return { ok: false, error: 'That link is not available on your current article.' };
      }
    }

    let article: SanitizedArticle;
    try {
      article = await fetchWikipediaArticle(destinationTitle);
    } catch {
      return { ok: false, error: `Could not load "${destinationTitle}". Try another link.` };
    }

    // Re-check race status after async fetch
    if (internal.state.phase !== 'RACING' || !internal.state.raceStartedAt || player.finishedAtMs !== null) {
      return { ok: false, error: 'Race already ended.' };
    }

    const now = Date.now();
    const elapsedMs = Math.max(0, now - internal.state.raceStartedAt);

    player.currentTitle = article.title;
    player.clicks += 1;
    player.path.push({
      title: article.title,
      elapsedMs,
      isBack: isBack || undefined,
    });
    internal.playerAllowedLinks.set(
      player.id,
      new Set(article.links.map((t) => normalizeWikiTitle(t)))
    );

    const reachedTarget =
      titlesMatch(article.title, internal.state.settings.targetTitle) ||
      titlesMatch(destinationTitle, internal.state.settings.targetTitle);

    let finished = false;
    let placement: number | null = null;

    if (reachedTarget) {
      const alreadyFinishedCount = internal.state.players.filter((p) => p.finishedAtMs !== null).length;
      placement = alreadyFinishedCount + 1;
      player.finishedAtMs = elapsedMs;
      player.placement = placement;
      finished = true;

      this.pushFeed(
        internal,
        this.makeEvent(
          'finish',
          `${player.name} finished ${formatPlacement(placement)} in ${formatDurationMs(elapsedMs)} (${player.clicks} ${player.clicks === 1 ? 'click' : 'clicks'})!`,
          player.name,
          player.color
        )
      );

      // Start grace countdown when 1st place finishes and others are still racing
      if (placement === 1 && !shouldEndRace(internal.state.players)) {
        const nextDeadline = computeNextDeadline(
          now,
          internal.state.raceStartedAt,
          internal.state.settings.timeLimitSec,
          internal.state.settings.gracePeriodSec
        );
        internal.state.graceStartedAt = now;
        internal.state.firstFinisherName = player.name;
        internal.state.raceEndsAt = nextDeadline;
        this.scheduleDeadline(internal, nextDeadline);
      }

      if (shouldEndRace(internal.state.players)) {
        this.finishRace(internal, 'completed');
        return { ok: true, article, finished, placement };
      }
    } else {
      this.pushFeed(
        internal,
        this.makeEvent(
          'hop',
          `${player.name} ${isBack ? 'went back to' : 'hopped to'} ${article.title}`,
          player.name,
          player.color
        )
      );
    }

    this.hooks.onRoomUpdated(this.serializeRoom(internal));
    return { ok: true, article, finished, placement };
  }

  public giveUp(socketId: string): void {
    const ctx = this.getSocketContext(socketId);
    if (!ctx || ctx.internal.state.phase !== 'RACING') return;
    if (ctx.player.finishedAtMs !== null || ctx.player.gaveUp) return;

    ctx.player.gaveUp = true;
    this.pushFeed(
      ctx.internal,
      this.makeEvent('system', `${ctx.player.name} forfeited the run.`, ctx.player.name, ctx.player.color)
    );

    if (shouldEndRace(ctx.internal.state.players)) {
      this.finishRace(ctx.internal, 'completed');
      return;
    }

    this.hooks.onRoomUpdated(this.serializeRoom(ctx.internal));
  }

  public endRaceEarly(socketId: string): void {
    const ctx = this.getSocketContext(socketId);
    if (!ctx || !ctx.player.isHost) return;
    if (ctx.internal.state.phase !== 'RACING' && ctx.internal.state.phase !== 'COUNTDOWN') return;
    this.finishRace(ctx.internal, 'host_ended');
  }

  public async rematch(
    socketId: string,
    randomize = false
  ): Promise<{ ok: true } | { ok: false; error: string }> {
    const ctx = this.getSocketContext(socketId);
    if (!ctx) return { ok: false, error: 'You are not in a lobby.' };
    if (!ctx.player.isHost) return { ok: false, error: 'Only the host can start a rematch.' };

    const { internal } = ctx;
    this.clearTimers(internal);

    // Drop disconnected players before returning to lobby
    internal.state.players = internal.state.players.filter((p) => p.connected);
    if (internal.state.players.length > 0 && !internal.state.players.some((p) => p.isHost)) {
      internal.state.players[0].isHost = true;
    }

    if (randomize) {
      if (internal.state.settings.routeMode === 'random') {
        const pair = await fetchRandomArticlePair();
        internal.state.settings.startTitle = pair.startTitle;
        internal.state.settings.targetTitle = pair.targetTitle;
      } else {
        const curated = pickRandomCuratedRoute(internal.state.settings.startTitle);
        internal.state.settings.startTitle = curated.startTitle;
        internal.state.settings.targetTitle = curated.targetTitle;
      }
    }

    internal.state.phase = 'LOBBY';
    internal.state.countdownEndsAt = null;
    internal.state.raceStartedAt = null;
    internal.state.raceEndsAt = null;
    internal.state.graceStartedAt = null;
    internal.state.firstFinisherName = null;
    internal.state.endReason = null;
    internal.state.roundNumber += 1;

    for (const p of internal.state.players) {
      p.isReady = p.isHost;
      p.currentTitle = internal.state.settings.startTitle;
      p.clicks = 0;
      p.path = [];
      p.finishedAtMs = null;
      p.placement = null;
      p.gaveUp = false;
    }

    this.pushFeed(
      internal,
      this.makeEvent('system', `Returned to lobby for Round ${internal.state.roundNumber}.`)
    );

    this.hooks.onRoomUpdated(this.serializeRoom(internal));
    this.emitPublicLobbies();
    if (randomize) {
      this.refreshRouteSummaries(internal.state.code);
    }

    return { ok: true };
  }

  public dispose(): void {
    for (const internal of this.rooms.values()) {
      this.clearTimers(internal);
    }
    this.rooms.clear();
    this.socketRoomMap.clear();
  }

  private beginActiveRace(internal: InternalRoom): void {
    if (internal.state.phase !== 'COUNTDOWN') return;
    const now = Date.now();
    internal.state.phase = 'RACING';
    internal.state.countdownEndsAt = null;
    internal.state.raceStartedAt = now;

    if (internal.state.settings.timeLimitSec > 0) {
      const deadline = now + internal.state.settings.timeLimitSec * 1000;
      internal.state.raceEndsAt = deadline;
      this.scheduleDeadline(internal, deadline);
    } else {
      internal.state.raceEndsAt = null;
    }

    this.pushFeed(internal, this.makeEvent('system', 'Race is live! Click blue links to reach the target.'));
    this.hooks.onRoomUpdated(this.serializeRoom(internal));
    this.emitPublicLobbies();
  }

  private scheduleDeadline(internal: InternalRoom, deadlineEpochMs: number): void {
    if (internal.deadlineTimer) {
      clearTimeout(internal.deadlineTimer);
      internal.deadlineTimer = null;
    }
    const delay = Math.max(0, deadlineEpochMs - Date.now());
    internal.deadlineTimer = setTimeout(() => {
      this.finishRace(internal, 'timeout');
    }, delay);
  }

  private finishRace(internal: InternalRoom, reason: 'completed' | 'timeout' | 'host_ended'): void {
    if (internal.state.phase === 'FINISHED') return;
    this.clearTimers(internal);
    internal.state.phase = 'FINISHED';
    internal.state.endReason = reason;
    internal.state.countdownEndsAt = null;
    internal.state.raceEndsAt = null;
    this.pushFeed(internal, this.makeEvent('system', 'Race finished! Final standings locked.'));
    this.hooks.onRoomUpdated(this.serializeRoom(internal));
    this.emitPublicLobbies();
  }

  private clearTimers(internal: InternalRoom): void {
    if (internal.countdownTimer) {
      clearTimeout(internal.countdownTimer);
      internal.countdownTimer = null;
    }
    if (internal.deadlineTimer) {
      clearTimeout(internal.deadlineTimer);
      internal.deadlineTimer = null;
    }
    if (internal.cleanupTimer) {
      clearTimeout(internal.cleanupTimer);
      internal.cleanupTimer = null;
    }
  }

  private getSocketContext(socketId: string): { internal: InternalRoom; player: PlayerState } | null {
    const code = this.socketRoomMap.get(socketId);
    if (!code) return null;
    const internal = this.rooms.get(code);
    if (!internal) return null;
    const playerId = internal.socketToPlayer.get(socketId);
    if (!playerId) return null;
    const player = internal.state.players.find((p) => p.id === playerId);
    if (!player) return null;
    return { internal, player };
  }

  private pushFeed(internal: InternalRoom, event: RaceEventItem): void {
    internal.state.feed.push(event);
    if (internal.state.feed.length > 30) {
      internal.state.feed = internal.state.feed.slice(-30);
    }
  }

  private makeEvent(
    type: RaceEventItem['type'],
    message: string,
    playerName?: string,
    playerColor?: string
  ): RaceEventItem {
    return {
      id: randomUUID(),
      timestamp: Date.now(),
      type,
      playerName,
      playerColor,
      message,
    };
  }

  private serializeRoom(internal: InternalRoom): RoomState {
    return {
      ...internal.state,
      settings: { ...internal.state.settings },
      players: internal.state.players.map((p) => ({
        ...p,
        path: [...p.path],
      })),
      feed: [...internal.state.feed],
      chat: [...internal.state.chat],
      serverNow: Date.now(),
    };
  }

  private emitPublicLobbies(): void {
    this.hooks.onPublicLobbiesChanged(this.listPublicLobbies());
  }

  private refreshRouteSummaries(code: string): void {
    const internal = this.rooms.get(code);
    if (!internal) return;
    const { startTitle, targetTitle } = internal.state.settings;

    Promise.all([fetchArticleSummary(startTitle), fetchArticleSummary(targetTitle)])
      .then(([startInfo, targetInfo]) => {
        const current = this.rooms.get(code);
        if (!current) return;
        if (
          current.state.settings.startTitle !== startTitle ||
          current.state.settings.targetTitle !== targetTitle
        ) {
          return;
        }
        current.state.startSummary = startInfo.summary;
        current.state.targetSummary = targetInfo.summary;
        this.hooks.onRoomUpdated(this.serializeRoom(current));
      })
      .catch(() => {
        // Ignore background summary lookup errors
      });
  }
}
