import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canStartRace,
  computeNextDeadline,
  createDefaultSettings,
  formatDurationMs,
  formatPlacement,
  generateRoomCode,
  normalizeWikiTitle,
  pickAvailableColor,
  pickUniquePlayerName,
  RACER_COLORS,
  sanitizePlayerName,
  sanitizeRoomCode,
  shouldEndRace,
  sortStandings,
  titlesMatch,
  validateSettingsPatch,
} from './gameLogic';
import type { PlayerState, RoomState } from './types';

function makePlayer(overrides: Partial<PlayerState> = {}): PlayerState {
  return {
    id: 'p1',
    name: 'Alice',
    color: RACER_COLORS[0],
    isHost: false,
    isReady: true,
    connected: true,
    currentTitle: 'Potato',
    clicks: 0,
    path: [],
    finishedAtMs: null,
    placement: null,
    gaveUp: false,
    ...overrides,
  };
}

test('generateRoomCode produces unique 6-character uppercase codes without ambiguous chars', () => {
  const existing = new Set<string>();
  for (let i = 0; i < 30; i++) {
    const code = generateRoomCode(existing);
    assert.equal(code.length, 6);
    assert.equal(existing.has(code), false);
    assert.match(code, /^[A-Z2-9]{6}$/);
    existing.add(code);
  }
});

test('title normalization and matching handles case, underscores, and extra whitespace', () => {
  assert.equal(normalizeWikiTitle('  Quantum_mechanics  '), 'quantum mechanics');
  assert.equal(titlesMatch('Albert_Einstein', 'albert einstein'), true);
  assert.equal(titlesMatch('Potato', 'Tomato'), false);
  assert.equal(titlesMatch('', ''), false);
});

test('sanitizePlayerName and sanitizeRoomCode clean inputs safely', () => {
  assert.equal(sanitizePlayerName('   Maya   Lin  '), 'Maya Lin');
  assert.equal(sanitizePlayerName('   '), '');
  assert.equal(sanitizePlayerName('A'.repeat(40)).length, 22);
  assert.equal(sanitizeRoomCode('ab-c 123!!'), 'ABC123');
});

test('pickUniquePlayerName appends numeric suffix on collision and pickAvailableColor stays distinct for 6 players', () => {
  const players: PlayerState[] = [];
  for (let i = 0; i < 6; i++) {
    const name = pickUniquePlayerName('Alex', players);
    const color = pickAvailableColor(players);
    players.push(makePlayer({ id: `p${i}`, name, color }));
  }
  assert.deepEqual(
    players.map((p) => p.name),
    ['Alex', 'Alex 2', 'Alex 3', 'Alex 4', 'Alex 5', 'Alex 6']
  );
  const uniqueColors = new Set(players.map((p) => p.color));
  assert.equal(uniqueColors.size, 6);
});

test('sortStandings orders finished racers by time then clicks, ahead of active and gaveUp racers', () => {
  const p1 = makePlayer({ id: '1', name: 'SlowFinish', finishedAtMs: 52000, clicks: 4 });
  const p2 = makePlayer({ id: '2', name: 'FastFinish', finishedAtMs: 31500, clicks: 6 });
  const p3 = makePlayer({ id: '3', name: 'TieFewerClicks', finishedAtMs: 31500, clicks: 3 });
  const p4 = makePlayer({ id: '4', name: 'StillRacing', finishedAtMs: null, clicks: 7 });
  const p5 = makePlayer({ id: '5', name: 'GaveUp', finishedAtMs: null, clicks: 12, gaveUp: true });

  const sorted = sortStandings([p1, p2, p3, p4, p5]);
  assert.deepEqual(
    sorted.map((p) => p.name),
    ['TieFewerClicks', 'FastFinish', 'SlowFinish', 'StillRacing', 'GaveUp']
  );
});

test('computeNextDeadline respects overall time limit cap when grace timer triggers', () => {
  const start = 100_000;
  // 5 min limit => overall deadline at 400_000. First finish at 390_000 with 45s grace => capped to 400_000
  assert.equal(computeNextDeadline(390_000, start, 300, 45), 400_000);
  // First finish at 150_000 with 45s grace => 195_000
  assert.equal(computeNextDeadline(150_000, start, 300, 45), 195_000);
  // Unlimited time (0) => always now + grace
  assert.equal(computeNextDeadline(150_000, start, 0, 45), 195_000);
});

test('shouldEndRace returns true only when all connected players have finished or given up', () => {
  const a = makePlayer({ id: 'a', finishedAtMs: 12000 });
  const b = makePlayer({ id: 'b', finishedAtMs: null });
  const c = makePlayer({ id: 'c', gaveUp: true });
  const disconnected = makePlayer({ id: 'd', connected: false, finishedAtMs: null });

  assert.equal(shouldEndRace([a, b]), false);
  assert.equal(shouldEndRace([a, c, disconnected]), true);
});

test('validateSettingsPatch rejects invalid player limits and identical start/target titles', () => {
  const defaults = createDefaultSettings();
  const badMax = validateSettingsPatch(defaults, { maxPlayers: 9 });
  assert.equal(badMax.ok, false);

  const sameRoute = validateSettingsPatch(defaults, {
    startTitle: 'Potato',
    targetTitle: 'potato',
  });
  assert.equal(sameRoute.ok, false);

  const valid = validateSettingsPatch(defaults, {
    maxPlayers: 5,
    timeLimitSec: 180,
    allowBack: false,
    startTitle: 'Coffee',
    targetTitle: 'Mars',
  });
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.equal(valid.next.maxPlayers, 5);
    assert.equal(valid.next.allowBack, false);
    assert.equal(valid.next.timeLimitSec, 180);
  }
});

test('formatDurationMs and formatPlacement render tabular clock and ordinal suffixes', () => {
  assert.equal(formatDurationMs(0), '00:00.00');
  assert.equal(formatDurationMs(65430), '01:05.43');
  assert.equal(formatDurationMs(65430, false), '01:05');
  assert.equal(formatPlacement(1), '1st');
  assert.equal(formatPlacement(2), '2nd');
  assert.equal(formatPlacement(3), '3rd');
  assert.equal(formatPlacement(4), '4th');
  assert.equal(formatPlacement(null), 'DNF');
});

test('canStartRace validates room readiness', () => {
  const room: RoomState = {
    code: 'ABC123',
    phase: 'LOBBY',
    settings: createDefaultSettings(),
    players: [makePlayer({ isHost: true })],
    countdownEndsAt: null,
    raceStartedAt: null,
    raceEndsAt: null,
    graceStartedAt: null,
    firstFinisherName: null,
    targetSummary: '',
    startSummary: '',
    feed: [],
    chat: [],
    roundNumber: 1,
    endReason: null,
    serverNow: Date.now(),
  };
  assert.equal(canStartRace(room).ok, true);
  room.settings.targetTitle = room.settings.startTitle;
  assert.equal(canStartRace(room).ok, false);
});
