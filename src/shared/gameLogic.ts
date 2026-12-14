import type { PlayerState, RoomSettings, RoomState, RoutePair } from './types';

export const MAX_PLAYERS_LIMIT = 6;
export const MIN_PLAYERS_LIMIT = 2;
export const COUNTDOWN_DURATION_MS = 3500;
export const DEFAULT_GRACE_PERIOD_SEC = 45;

// Six distinct, WCAG-legible racer colors for 4-6 simultaneous players
export const RACER_COLORS = [
  '#1D4ED8', // Cobalt Blue
  '#B45309', // Warm Ochre
  '#0F766E', // Deep Teal
  '#BE123C', // Crimson
  '#6D28D9', // Royal Violet
  '#15803D', // Forest Green
] as const;

export const CURATED_ROUTES: RoutePair[] = [
  {
    id: 'potato-quantum',
    startTitle: 'Potato',
    targetTitle: 'Quantum mechanics',
    category: 'Food to Physics',
    difficulty: 'Standard',
  },
  {
    id: 'coffee-moon',
    startTitle: 'Coffee',
    targetTitle: 'Moon',
    category: 'Everyday to Space',
    difficulty: 'Standard',
  },
  {
    id: 'eiffel-dinosaur',
    startTitle: 'Eiffel Tower',
    targetTitle: 'Dinosaur',
    category: 'Landmarks to Prehistory',
    difficulty: 'Standard',
  },
  {
    id: 'chess-mars',
    startTitle: 'Chess',
    targetTitle: 'Mars',
    category: 'Games to Astronomy',
    difficulty: 'Standard',
  },
  {
    id: 'pizza-einstein',
    startTitle: 'Pizza',
    targetTitle: 'Albert Einstein',
    category: 'Cuisine to Science',
    difficulty: 'Standard',
  },
  {
    id: 'banana-internet',
    startTitle: 'Banana',
    targetTitle: 'Internet',
    category: 'Botany to Computing',
    difficulty: 'Standard',
  },
  {
    id: 'penguin-shakespeare',
    startTitle: 'Penguin',
    targetTitle: 'William Shakespeare',
    category: 'Wildlife to Literature',
    difficulty: 'Tricky',
  },
  {
    id: 'guitar-olympics',
    startTitle: 'Guitar',
    targetTitle: 'Olympic Games',
    category: 'Music to Sport',
    difficulty: 'Standard',
  },
  {
    id: 'origami-apollo11',
    startTitle: 'Origami',
    targetTitle: 'Apollo 11',
    category: 'Craft to Spaceflight',
    difficulty: 'Tricky',
  },
  {
    id: 'chocolate-ww2',
    startTitle: 'Chocolate',
    targetTitle: 'World War II',
    category: 'Food to History',
    difficulty: 'Standard',
  },
  {
    id: 'bicycle-dna',
    startTitle: 'Bicycle',
    targetTitle: 'DNA',
    category: 'Transport to Biology',
    difficulty: 'Tricky',
  },
  {
    id: 'sushi-roman-empire',
    startTitle: 'Sushi',
    targetTitle: 'Roman Empire',
    category: 'Cuisine to Antiquity',
    difficulty: 'Wild',
  },
  {
    id: 'cactus-jazz',
    startTitle: 'Cactus',
    targetTitle: 'Jazz',
    category: 'Botany to Music',
    difficulty: 'Wild',
  },
  {
    id: 'lighthouse-chess',
    startTitle: 'Lighthouse',
    targetTitle: 'Chess',
    category: 'Architecture to Games',
    difficulty: 'Tricky',
  },
  {
    id: 'violin-antarctica',
    startTitle: 'Violin',
    targetTitle: 'Antarctica',
    category: 'Music to Geography',
    difficulty: 'Wild',
  },
];

const ROOM_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

export function generateRoomCode(existingCodes: Set<string>): string {
  for (let attempt = 0; attempt < 50; attempt++) {
    let code = '';
    for (let i = 0; i < 6; i++) {
      const idx = Math.floor(Math.random() * ROOM_CODE_ALPHABET.length);
      code += ROOM_CODE_ALPHABET[idx];
    }
    if (!existingCodes.has(code)) {
      return code;
    }
  }
  return `WS${Date.now().toString(36).toUpperCase().slice(-4)}`;
}

export function sanitizePlayerName(raw: string): string {
  const cleaned = raw.replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';
  return cleaned.slice(0, 22);
}

export function sanitizeRoomCode(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
}

export function normalizeWikiTitle(title: string): string {
  return title
    .replace(/_/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export function titlesMatch(a: string, b: string): boolean {
  const normA = normalizeWikiTitle(a);
  const normB = normalizeWikiTitle(b);
  return normA.length > 0 && normA === normB;
}

export function pickUniquePlayerName(baseName: string, existingPlayers: PlayerState[]): string {
  const taken = new Set(existingPlayers.map((p) => p.name.toLowerCase()));
  if (!taken.has(baseName.toLowerCase())) {
    return baseName;
  }
  for (let n = 2; n <= 20; n++) {
    const candidate = `${baseName.slice(0, 19)} ${n}`;
    if (!taken.has(candidate.toLowerCase())) {
      return candidate;
    }
  }
  return `${baseName.slice(0, 16)} ${Math.floor(Math.random() * 90 + 10)}`;
}

export function pickAvailableColor(existingPlayers: PlayerState[]): string {
  const used = new Set(existingPlayers.map((p) => p.color));
  for (const color of RACER_COLORS) {
    if (!used.has(color)) return color;
  }
  return RACER_COLORS[existingPlayers.length % RACER_COLORS.length];
}

export function createDefaultSettings(): RoomSettings {
  const initialRoute = CURATED_ROUTES[0];
  return {
    maxPlayers: MAX_PLAYERS_LIMIT,
    timeLimitSec: 300,
    allowBack: true,
    gracePeriodSec: DEFAULT_GRACE_PERIOD_SEC,
    routeMode: 'curated',
    startTitle: initialRoute.startTitle,
    targetTitle: initialRoute.targetTitle,
    isPublic: true,
  };
}

export function pickRandomCuratedRoute(excludeStart?: string): RoutePair {
  const pool = CURATED_ROUTES.filter(
    (r) => !excludeStart || normalizeWikiTitle(r.startTitle) !== normalizeWikiTitle(excludeStart)
  );
  const list = pool.length > 0 ? pool : CURATED_ROUTES;
  return list[Math.floor(Math.random() * list.length)];
}

export function sortStandings(players: PlayerState[]): PlayerState[] {
  return [...players].sort((a, b) => {
    // 1. Finished players always rank ahead of unfinished players
    const aFinished = a.finishedAtMs !== null;
    const bFinished = b.finishedAtMs !== null;
    if (aFinished && !bFinished) return -1;
    if (!aFinished && bFinished) return 1;

    // 2. Among finished players, faster time wins; tie-break by fewer clicks
    if (aFinished && bFinished) {
      if (a.finishedAtMs! !== b.finishedAtMs!) {
        return a.finishedAtMs! - b.finishedAtMs!;
      }
      return a.clicks - b.clicks;
    }

    // 3. Among unfinished players, active racers rank ahead of gave-up / disconnected
    if (a.gaveUp !== b.gaveUp) return a.gaveUp ? 1 : -1;
    if (a.connected !== b.connected) return a.connected ? -1 : 1;

    // 4. More exploration clicks first among unfinished, then alphabetical
    if (a.clicks !== b.clicks) return b.clicks - a.clicks;
    return a.name.localeCompare(b.name);
  });
}

export function formatDurationMs(ms: number, includeTenths = true): string {
  const clamped = Math.max(0, Math.floor(ms));
  const totalSeconds = Math.floor(clamped / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  const tenths = Math.floor((clamped % 1000) / 100);
  const hundredths = Math.floor((clamped % 1000) / 10);

  const mm = String(minutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');
  if (!includeTenths) {
    return `${mm}:${ss}`;
  }
  const cc = String(hundredths).padStart(2, '0');
  return `${mm}:${ss}.${cc}`;
}

export function formatPlacement(placement: number | null): string {
  if (placement === null) return 'DNF';
  if (placement === 1) return '1st';
  if (placement === 2) return '2nd';
  if (placement === 3) return '3rd';
  return `${placement}th`;
}

export function computeNextDeadline(
  now: number,
  raceStartedAt: number,
  timeLimitSec: number,
  gracePeriodSec: number
): number {
  const graceDeadline = now + Math.max(10, gracePeriodSec) * 1000;
  if (timeLimitSec <= 0) {
    return graceDeadline;
  }
  const overallDeadline = raceStartedAt + timeLimitSec * 1000;
  return Math.min(overallDeadline, graceDeadline);
}

export function shouldEndRace(players: PlayerState[]): boolean {
  const activePlayers = players.filter((p) => p.connected);
  if (activePlayers.length === 0) return true;
  return activePlayers.every((p) => p.finishedAtMs !== null || p.gaveUp);
}

export function validateSettingsPatch(
  current: RoomSettings,
  patch: Partial<RoomSettings>
): { ok: true; next: RoomSettings } | { ok: false; error: string } {
  const next: RoomSettings = { ...current };

  if (patch.maxPlayers !== undefined) {
    const val = Number(patch.maxPlayers);
    if (!Number.isInteger(val) || val < MIN_PLAYERS_LIMIT || val > MAX_PLAYERS_LIMIT) {
      return { ok: false, error: `Max players must be between ${MIN_PLAYERS_LIMIT} and ${MAX_PLAYERS_LIMIT}.` };
    }
    next.maxPlayers = val;
  }

  if (patch.timeLimitSec !== undefined) {
    const val = Number(patch.timeLimitSec);
    if (!Number.isFinite(val) || val < 0 || val > 3600) {
      return { ok: false, error: 'Time limit must be between 0 (unlimited) and 60 minutes.' };
    }
    next.timeLimitSec = Math.round(val);
  }

  if (patch.gracePeriodSec !== undefined) {
    const val = Number(patch.gracePeriodSec);
    if (!Number.isFinite(val) || val < 10 || val > 300) {
      return { ok: false, error: 'Finish grace period must be between 10 and 300 seconds.' };
    }
    next.gracePeriodSec = Math.round(val);
  }

  if (patch.allowBack !== undefined) {
    next.allowBack = Boolean(patch.allowBack);
  }

  if (patch.isPublic !== undefined) {
    next.isPublic = Boolean(patch.isPublic);
  }

  if (patch.routeMode !== undefined) {
    if (patch.routeMode !== 'curated' && patch.routeMode !== 'random' && patch.routeMode !== 'custom') {
      return { ok: false, error: 'Invalid route mode.' };
    }
    next.routeMode = patch.routeMode;
  }

  if (patch.startTitle !== undefined) {
    const cleaned = patch.startTitle.trim().slice(0, 180);
    if (!cleaned) return { ok: false, error: 'Start article cannot be empty.' };
    next.startTitle = cleaned;
  }

  if (patch.targetTitle !== undefined) {
    const cleaned = patch.targetTitle.trim().slice(0, 180);
    if (!cleaned) return { ok: false, error: 'Target article cannot be empty.' };
    next.targetTitle = cleaned;
  }

  if (titlesMatch(next.startTitle, next.targetTitle)) {
    return { ok: false, error: 'Start and target articles must be different.' };
  }

  return { ok: true, next };
}

export function canStartRace(room: RoomState): { ok: boolean; reason?: string } {
  const connected = room.players.filter((p) => p.connected);
  if (connected.length < 1) {
    return { ok: false, reason: 'At least 1 player is required to start.' };
  }
  if (!room.settings.startTitle.trim() || !room.settings.targetTitle.trim()) {
    return { ok: false, reason: 'Please choose both a start and target Wikipedia article.' };
  }
  if (titlesMatch(room.settings.startTitle, room.settings.targetTitle)) {
    return { ok: false, reason: 'Start and target articles cannot be the same.' };
  }
  return { ok: true };
}
