import test from 'node:test';
import assert from 'node:assert/strict';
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

test('P2P host supports up to 6 players and rejects 7th guest', () => {
  const { room: initial } = createP2PHostRoom('XK7Q2P', 'Maya');
  let room = initial;

  for (let i = 2; i <= 6; i++) {
    const res = addP2PGuest(room, `Racer ${i}`);
    assert.equal(res.ok, true);
    if (res.ok) room = res.room;
  }
  assert.equal(room.players.length, 6);

  const seventh = addP2PGuest(room, 'Racer 7');
  assert.equal(seventh.ok, false);
});

test('P2P host runs full multiplayer race lifecycle with grace timer, finish, and rematch', () => {
  const { room: init, hostId } = createP2PHostRoom('ABC234', 'Maya');
  const joined = addP2PGuest(init, 'Liam');
  assert.equal(joined.ok, true);
  if (!joined.ok) return;

  let room = toggleP2PPlayerReady(joined.room, joined.playerId);
  assert.equal(room.players[1].isReady, true);

  const updated = updateP2PRoomSettings(room, {
    startTitle: 'Potato',
    targetTitle: 'Americas',
    gracePeriodSec: 30,
  });
  assert.equal(updated.ok, true);
  if (!updated.ok) return;
  room = updated.room;

  const chatRes = appendP2PChat(room, joined.playerId, 'Good luck!');
  assert.ok(chatRes.message);
  room = chatRes.room;
  assert.equal(room.chat.length, 1);

  room = startP2PCountdown(room, 'Potato', 'Lead', 'Americas', 'Target', 1000);
  assert.equal(room.phase, 'COUNTDOWN');
  room = beginP2PRace(room, 4500);
  assert.equal(room.phase, 'RACING');

  // Host finishes 1st -> triggers grace deadline while Liam is still racing
  const hop1 = applyP2PPlayerHop(room, hostId, 'Americas', 'Americas', false, 6000);
  assert.equal(hop1.finished, true);
  assert.equal(hop1.placement, 1);
  assert.equal(hop1.shouldFinishRace, false);
  assert.equal(hop1.triggeredGraceDeadline, 36000);
  room = hop1.room;

  // Liam forfeits -> race ends immediately
  const gaveUp = applyP2PPlayerGiveUp(room, joined.playerId);
  assert.equal(gaveUp.shouldFinishRace, true);
  room = finishP2PRace(gaveUp.room, 'completed');
  assert.equal(room.phase, 'FINISHED');
  assert.equal(room.endReason, 'completed');

  // Rematch resets round cleanly
  room = resetP2PForRematch(room, 'Coffee', 'Moon');
  assert.equal(room.phase, 'LOBBY');
  assert.equal(room.roundNumber, 2);
  assert.equal(room.settings.startTitle, 'Coffee');

  // Guest leaves lobby
  const afterLeave = removeP2PPlayer(room, joined.playerId);
  assert.equal(afterLeave.room.players.length, 1);
});
