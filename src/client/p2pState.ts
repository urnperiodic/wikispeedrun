import type {
  ChatMessage,
  PlayerState,
  RaceEventItem,
  RoomSettings,
  RoomState,
} from '../shared/types';
import {
  computeNextDeadline,
  COUNTDOWN_DURATION_MS,
  createDefaultSettings,
  formatDurationMs,
  formatPlacement,
  pickAvailableColor,
  pickUniquePlayerName,
  sanitizePlayerName,
  shouldEndRace,
  titlesMatch,
  validateSettingsPatch,
} from '../shared/gameLogic';

function makeId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function makeEvent(
  type: RaceEventItem['type'],
  message: string,
  playerName?: string,
  playerColor?: string
): RaceEventItem {
  return {
    id: makeId(),
    timestamp: Date.now(),
    type,
    playerName,
    playerColor,
    message,
  };
}

function appendFeed(feed: RaceEventItem[], ev: RaceEventItem): RaceEventItem[] {
  const next = [...feed, ev];
  return next.length > 30 ? next.slice(-30) : next;
}

export function createP2PHostRoom(
  code: string,
  rawHostName: string
): { room: RoomState; hostId: string } {
  const hostName = sanitizePlayerName(rawHostName) || 'Host';
  const settings = createDefaultSettings();
  settings.isPublic = false;
  const hostId = makeId();
  const color = pickAvailableColor([]);

  const hostPlayer: PlayerState = {
    id: hostId,
    name: hostName,
    color,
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

  const room: RoomState = {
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
    feed: [makeEvent('join', `${hostName} created the P2P lobby.`, hostName, color)],
    chat: [],
    roundNumber: 1,
    endReason: null,
    serverNow: Date.now(),
  };

  return { room, hostId };
}

export function addP2PGuest(
  room: RoomState,
  rawName: string
): { ok: true; room: RoomState; playerId: string } | { ok: false; error: string } {
  const cleanName = sanitizePlayerName(rawName);
  if (!cleanName) {
    return { ok: false, error: 'Please enter a display name (1–22 characters).' };
  }
  if (room.phase !== 'LOBBY') {
    return {
      ok: false,
      error: 'This race is currently in progress. Wait for the round to finish.',
    };
  }
  const connectedCount = room.players.filter((p) => p.connected).length;
  if (connectedCount >= room.settings.maxPlayers) {
    return {
      ok: false,
      error: `Lobby is full (${connectedCount}/${room.settings.maxPlayers} players).`,
    };
  }

  const uniqueName = pickUniquePlayerName(cleanName, room.players);
  const color = pickAvailableColor(room.players);
  const playerId = makeId();

  const guest: PlayerState = {
    id: playerId,
    name: uniqueName,
    color,
    isHost: false,
    isReady: false,
    connected: true,
    currentTitle: room.settings.startTitle,
    clicks: 0,
    path: [],
    finishedAtMs: null,
    placement: null,
    gaveUp: false,
  };

  const nextRoom: RoomState = {
    ...room,
    players: [...room.players, guest],
    feed: appendFeed(
      room.feed,
      makeEvent('join', `${uniqueName} joined the lobby.`, uniqueName, color)
    ),
    serverNow: Date.now(),
  };

  return { ok: true, room: nextRoom, playerId };
}

export function removeP2PPlayer(
  room: RoomState,
  playerId: string,
  reasonLabel = 'left the lobby.'
): { room: RoomState; shouldFinish: boolean } {
  const target = room.players.find((p) => p.id === playerId);
  if (!target) return { room, shouldFinish: false };

  const players =
    room.phase === 'LOBBY' || room.phase === 'FINISHED'
      ? room.players.filter((p) => p.id !== playerId)
      : room.players.map((p) => (p.id === playerId ? { ...p, connected: false } : p));

  const nextRoom: RoomState = {
    ...room,
    players,
    feed: appendFeed(
      room.feed,
      makeEvent('leave', `${target.name} ${reasonLabel}`, target.name, target.color)
    ),
    serverNow: Date.now(),
  };

  const shouldFinish = room.phase === 'RACING' && shouldEndRace(players);
  return { room: nextRoom, shouldFinish };
}

export function toggleP2PPlayerReady(room: RoomState, playerId: string): RoomState {
  if (room.phase !== 'LOBBY') return room;
  return {
    ...room,
    players: room.players.map((p) =>
      p.id === playerId && !p.isHost ? { ...p, isReady: !p.isReady } : p
    ),
    serverNow: Date.now(),
  };
}

export function updateP2PRoomSettings(
  room: RoomState,
  patch: Partial<RoomSettings>
): { ok: true; room: RoomState; routeChanged: boolean } | { ok: false; error: string } {
  if (room.phase !== 'LOBBY') {
    return { ok: false, error: 'Settings can only be edited in the lobby.' };
  }
  const connectedCount = room.players.filter((p) => p.connected).length;
  if (patch.maxPlayers !== undefined && patch.maxPlayers < connectedCount) {
    return {
      ok: false,
      error: `Cannot set max players below current player count (${connectedCount}).`,
    };
  }
  const validated = validateSettingsPatch(room.settings, { ...patch, isPublic: false });
  if (!validated.ok) return validated;

  const routeChanged =
    validated.next.startTitle !== room.settings.startTitle ||
    validated.next.targetTitle !== room.settings.targetTitle;

  return {
    ok: true,
    routeChanged,
    room: {
      ...room,
      settings: validated.next,
      players: room.players.map((p) => ({ ...p, currentTitle: validated.next.startTitle })),
      serverNow: Date.now(),
    },
  };
}

export function appendP2PChat(
  room: RoomState,
  playerId: string,
  rawText: string
): { room: RoomState; message: ChatMessage | null } {
  const player = room.players.find((p) => p.id === playerId);
  const text = rawText.replace(/\s+/g, ' ').trim().slice(0, 240);
  if (!player || !text) return { room, message: null };

  const message: ChatMessage = {
    id: makeId(),
    playerId: player.id,
    playerName: player.name,
    playerColor: player.color,
    text,
    timestamp: Date.now(),
  };

  return {
    message,
    room: {
      ...room,
      chat: [...room.chat, message].slice(-60),
      serverNow: Date.now(),
    },
  };
}

export function startP2PCountdown(
  room: RoomState,
  canonicalStart: string,
  startSummary: string,
  canonicalTarget: string,
  targetSummary: string,
  now = Date.now()
): RoomState {
  return {
    ...room,
    phase: 'COUNTDOWN',
    countdownEndsAt: now + COUNTDOWN_DURATION_MS,
    raceStartedAt: null,
    raceEndsAt: null,
    graceStartedAt: null,
    firstFinisherName: null,
    endReason: null,
    startSummary,
    targetSummary,
    settings: {
      ...room.settings,
      startTitle: canonicalStart,
      targetTitle: canonicalTarget,
    },
    players: room.players.map((p) => ({
      ...p,
      currentTitle: canonicalStart,
      clicks: 0,
      path: [{ title: canonicalStart, elapsedMs: 0 }],
      finishedAtMs: null,
      placement: null,
      gaveUp: false,
    })),
    feed: appendFeed(
      room.feed,
      makeEvent('system', `Countdown started: ${canonicalStart} → ${canonicalTarget}`)
    ),
    serverNow: now,
  };
}

export function beginP2PRace(room: RoomState, now = Date.now()): RoomState {
  if (room.phase !== 'COUNTDOWN') return room;
  const deadline =
    room.settings.timeLimitSec > 0 ? now + room.settings.timeLimitSec * 1000 : null;
  return {
    ...room,
    phase: 'RACING',
    countdownEndsAt: null,
    raceStartedAt: now,
    raceEndsAt: deadline,
    feed: appendFeed(
      room.feed,
      makeEvent('system', 'Race is live! Click blue links to reach the target.')
    ),
    serverNow: now,
  };
}

export function applyP2PPlayerHop(
  room: RoomState,
  playerId: string,
  canonicalTitle: string,
  requestedTitle: string,
  isBack = false,
  now = Date.now()
): {
  room: RoomState;
  finished: boolean;
  placement: number | null;
  triggeredGraceDeadline: number | null;
  shouldFinishRace: boolean;
} {
  if (room.phase !== 'RACING' || !room.raceStartedAt) {
    return {
      room,
      finished: false,
      placement: null,
      triggeredGraceDeadline: null,
      shouldFinishRace: false,
    };
  }

  const player = room.players.find((p) => p.id === playerId);
  if (!player || player.finishedAtMs !== null || player.gaveUp) {
    return {
      room,
      finished: false,
      placement: null,
      triggeredGraceDeadline: null,
      shouldFinishRace: false,
    };
  }

  const elapsedMs = Math.max(0, now - room.raceStartedAt);
  const reachedTarget =
    titlesMatch(canonicalTitle, room.settings.targetTitle) ||
    titlesMatch(requestedTitle, room.settings.targetTitle);

  let placement: number | null = null;
  if (reachedTarget) {
    const alreadyFinished = room.players.filter((p) => p.finishedAtMs !== null).length;
    placement = alreadyFinished + 1;
  }

  const nextClicks = player.clicks + 1;
  const nextPlayers = room.players.map((p) =>
    p.id === playerId
      ? {
          ...p,
          currentTitle: canonicalTitle,
          clicks: nextClicks,
          path: [
            ...p.path,
            { title: canonicalTitle, elapsedMs, isBack: isBack || undefined },
          ],
          finishedAtMs: reachedTarget ? elapsedMs : null,
          placement: reachedTarget ? placement : null,
        }
      : p
  );

  const event = reachedTarget
    ? makeEvent(
        'finish',
        `${player.name} finished ${formatPlacement(placement)} in ${formatDurationMs(elapsedMs)} (${nextClicks} ${nextClicks === 1 ? 'click' : 'clicks'})!`,
        player.name,
        player.color
      )
    : makeEvent(
        'hop',
        `${player.name} ${isBack ? 'went back to' : 'hopped to'} ${canonicalTitle}`,
        player.name,
        player.color
      );

  const allDone = shouldEndRace(nextPlayers);
  let graceStartedAt = room.graceStartedAt;
  let firstFinisherName = room.firstFinisherName;
  let raceEndsAt = room.raceEndsAt;
  let triggeredGraceDeadline: number | null = null;

  if (reachedTarget && placement === 1 && !allDone) {
    const nextDeadline = computeNextDeadline(
      now,
      room.raceStartedAt,
      room.settings.timeLimitSec,
      room.settings.gracePeriodSec
    );
    graceStartedAt = now;
    firstFinisherName = player.name;
    raceEndsAt = nextDeadline;
    triggeredGraceDeadline = nextDeadline;
  }

  const nextRoom: RoomState = {
    ...room,
    players: nextPlayers,
    graceStartedAt,
    firstFinisherName,
    raceEndsAt,
    feed: appendFeed(room.feed, event),
    serverNow: now,
  };

  return {
    room: nextRoom,
    finished: reachedTarget,
    placement,
    triggeredGraceDeadline,
    shouldFinishRace: allDone,
  };
}

export function applyP2PPlayerGiveUp(
  room: RoomState,
  playerId: string
): { room: RoomState; shouldFinishRace: boolean } {
  if (room.phase !== 'RACING') return { room, shouldFinishRace: false };
  const player = room.players.find((p) => p.id === playerId);
  if (!player || player.finishedAtMs !== null || player.gaveUp) {
    return { room, shouldFinishRace: false };
  }

  const nextPlayers = room.players.map((p) =>
    p.id === playerId ? { ...p, gaveUp: true } : p
  );
  const nextRoom: RoomState = {
    ...room,
    players: nextPlayers,
    feed: appendFeed(
      room.feed,
      makeEvent('system', `${player.name} forfeited the run.`, player.name, player.color)
    ),
    serverNow: Date.now(),
  };

  return { room: nextRoom, shouldFinishRace: shouldEndRace(nextPlayers) };
}

export function finishP2PRace(
  room: RoomState,
  reason: 'completed' | 'timeout' | 'host_ended'
): RoomState {
  if (room.phase === 'FINISHED') return room;
  return {
    ...room,
    phase: 'FINISHED',
    endReason: reason,
    countdownEndsAt: null,
    raceEndsAt: null,
    feed: appendFeed(room.feed, makeEvent('system', 'Race finished! Final standings locked.')),
    serverNow: Date.now(),
  };
}

export function resetP2PForRematch(
  room: RoomState,
  nextStartTitle: string,
  nextTargetTitle: string
): RoomState {
  const connected = room.players.filter((p) => p.connected);
  return {
    ...room,
    phase: 'LOBBY',
    countdownEndsAt: null,
    raceStartedAt: null,
    raceEndsAt: null,
    graceStartedAt: null,
    firstFinisherName: null,
    endReason: null,
    roundNumber: room.roundNumber + 1,
    settings: {
      ...room.settings,
      startTitle: nextStartTitle,
      targetTitle: nextTargetTitle,
    },
    players: connected.map((p) => ({
      ...p,
      isReady: p.isHost,
      currentTitle: nextStartTitle,
      clicks: 0,
      path: [],
      finishedAtMs: null,
      placement: null,
      gaveUp: false,
    })),
    feed: appendFeed(
      room.feed,
      makeEvent('system', `Returned to lobby for Round ${room.roundNumber + 1}.`)
    ),
    serverNow: Date.now(),
  };
}
