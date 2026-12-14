export type RoomPhase = 'LOBBY' | 'COUNTDOWN' | 'RACING' | 'FINISHED';

export type RouteMode = 'curated' | 'random' | 'custom';

export interface RoutePair {
  id: string;
  startTitle: string;
  targetTitle: string;
  category: string;
  difficulty: 'Standard' | 'Tricky' | 'Wild';
}

export interface RoomSettings {
  maxPlayers: number; // 2..6 (default 6)
  timeLimitSec: number; // 0 = unlimited, or 180 / 300 / 600
  allowBack: boolean;
  gracePeriodSec: number; // Seconds remaining players get after 1st place finishes (default 45)
  routeMode: RouteMode;
  startTitle: string;
  targetTitle: string;
  isPublic: boolean;
}

export interface PathStep {
  title: string;
  elapsedMs: number;
  isBack?: boolean;
}

export interface PlayerState {
  id: string;
  name: string;
  color: string;
  isHost: boolean;
  isReady: boolean;
  connected: boolean;
  currentTitle: string;
  clicks: number;
  path: PathStep[];
  finishedAtMs: number | null; // Elapsed ms since raceStartedAt
  placement: number | null; // 1, 2, 3...
  gaveUp: boolean;
}

export interface RaceEventItem {
  id: string;
  timestamp: number;
  type: 'hop' | 'finish' | 'system' | 'join' | 'leave';
  playerName?: string;
  playerColor?: string;
  message: string;
}

export interface ChatMessage {
  id: string;
  playerId: string;
  playerName: string;
  playerColor: string;
  text: string;
  timestamp: number;
}

export interface RoomState {
  code: string;
  phase: RoomPhase;
  settings: RoomSettings;
  players: PlayerState[];
  countdownEndsAt: number | null;
  raceStartedAt: number | null;
  raceEndsAt: number | null; // Overall or grace-adjusted deadline epoch ms
  graceStartedAt: number | null;
  firstFinisherName: string | null;
  targetSummary: string;
  startSummary: string;
  feed: RaceEventItem[];
  chat: ChatMessage[];
  roundNumber: number;
  endReason: 'completed' | 'timeout' | 'host_ended' | null;
  serverNow: number; // For client clock offset synchronization
}

export interface PublicLobbySummary {
  code: string;
  hostName: string;
  playerCount: number;
  maxPlayers: number;
  phase: RoomPhase;
  startTitle: string;
  targetTitle: string;
}

export interface SanitizedArticle {
  title: string;
  requestedTitle: string;
  summary: string;
  html: string;
  links: string[];
  source: 'wikipedia' | 'fallback';
}

export interface SearchSuggestion {
  title: string;
  description: string;
}

export interface ClientToServerEvents {
  'room:create': (
    payload: { playerName: string; isPublic?: boolean },
    cb: (res: { ok: true; room: RoomState; playerId: string } | { ok: false; error: string }) => void
  ) => void;
  'room:join': (
    payload: { code: string; playerName: string },
    cb: (res: { ok: true; room: RoomState; playerId: string } | { ok: false; error: string }) => void
  ) => void;
  'room:leave': () => void;
  'room:toggleReady': () => void;
  'room:updateSettings': (
    patch: Partial<RoomSettings>,
    cb?: (res: { ok: true; room: RoomState } | { ok: false; error: string }) => void
  ) => void;
  'room:randomizeRoute': (
    mode: 'curated' | 'random',
    cb?: (res: { ok: true; startTitle: string; targetTitle: string } | { ok: false; error: string }) => void
  ) => void;
  'room:kick': (targetPlayerId: string) => void;
  'room:chat': (text: string) => void;
  'race:start': (
    cb?: (res: { ok: true } | { ok: false; error: string }) => void
  ) => void;
  'race:navigate': (
    payload: { title: string; isBack?: boolean },
    cb: (
      res:
        | { ok: true; article: SanitizedArticle; finished: boolean; placement: number | null }
        | { ok: false; error: string }
    ) => void
  ) => void;
  'race:giveUp': () => void;
  'race:endEarly': () => void;
  'race:rematch': (
    payload?: { randomize?: boolean },
    cb?: (res: { ok: true } | { ok: false; error: string }) => void
  ) => void;
  'lobbies:list': (cb: (lobbies: PublicLobbySummary[]) => void) => void;
}

export interface ServerToClientEvents {
  'room:state': (room: RoomState) => void;
  'room:chat': (msg: ChatMessage) => void;
  'room:kicked': (reason: string) => void;
  'lobbies:update': (lobbies: PublicLobbySummary[]) => void;
}
