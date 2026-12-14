import test from 'node:test';
import assert from 'node:assert/strict';
import { RoomManager } from './roomManager';
import type { ChatMessage, PublicLobbySummary, RoomState } from '../shared/types';

function createTestManager() {
  const updates: RoomState[] = [];
  const chats: ChatMessage[] = [];
  const kicked: Array<{ socketId: string; reason: string }> = [];
  let latestLobbies: PublicLobbySummary[] = [];

  const manager = new RoomManager({
    onRoomUpdated: (room) => updates.push(room),
    onChatMessage: (_code, msg) => chats.push(msg),
    onPlayerKicked: (socketId, reason) => kicked.push({ socketId, reason }),
    onPublicLobbiesChanged: (lobbies) => {
      latestLobbies = lobbies;
    },
  });

  return { manager, updates, chats, kicked, getLobbies: () => latestLobbies };
}

test('RoomManager supports up to 6 players, blocks 7th player, and transfers host on leave', () => {
  const { manager, getLobbies } = createTestManager();
  try {
    const created = manager.createRoom('s1', 'Maya', true);
    assert.equal(created.ok, true);
    if (!created.ok) return;

    const code = created.room.code;
    assert.equal(getLobbies().length, 1);

    // Join 5 more players (total 6)
    for (let i = 2; i <= 6; i++) {
      const joined = manager.joinRoom(`s${i}`, code, `Player ${i}`);
      assert.equal(joined.ok, true);
    }

    // 7th player must be rejected
    const seventh = manager.joinRoom('s7', code, 'Player 7');
    assert.equal(seventh.ok, false);
    if (!seventh.ok) {
      assert.match(seventh.error, /full/i);
    }

    // Host leaves -> Player 2 becomes host
    manager.leaveRoom('s1');
    const snap = manager.getRoomSnapshot(code);
    assert.ok(snap);
    assert.equal(snap.players.length, 5);
    assert.equal(snap.players[0].name, 'Player 2');
    assert.equal(snap.players[0].isHost, true);
  } finally {
    manager.dispose();
  }
});

test('RoomManager enforces host-only settings updates and chat delivery', () => {
  const { manager, chats } = createTestManager();
  try {
    const created = manager.createRoom('host', 'Liam', true);
    assert.equal(created.ok, true);
    if (!created.ok) return;

    const code = created.room.code;
    manager.joinRoom('guest', code, 'Nora');

    // Guest cannot change settings
    const guestAttempt = manager.updateSettings('guest', { allowBack: false });
    assert.equal(guestAttempt.ok, false);

    // Host can change settings
    const hostAttempt = manager.updateSettings('host', {
      allowBack: false,
      timeLimitSec: 180,
      maxPlayers: 4,
    });
    assert.equal(hostAttempt.ok, true);
    if (hostAttempt.ok) {
      assert.equal(hostAttempt.room.settings.allowBack, false);
      assert.equal(hostAttempt.room.settings.timeLimitSec, 180);
      assert.equal(hostAttempt.room.settings.maxPlayers, 4);
    }

    // Chat broadcasts cleanly
    manager.sendChat('guest', '  Ready to race!  ');
    assert.equal(chats.length, 1);
    assert.equal(chats[0].text, 'Ready to race!');
    assert.equal(chats[0].playerName, 'Nora');
  } finally {
    manager.dispose();
  }
});
