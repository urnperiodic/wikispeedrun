import { useState, type FormEvent } from 'react';
import {
  ArrowRight,
  Check,
  Copy,
  LogOut,
  Play,
  Send,
  Shuffle,
  UserX,
} from 'lucide-react';
import type { RoomSettings, RoomState } from '../shared/types';
import { CURATED_ROUTES } from '../shared/gameLogic';
import { getConfiguredServerUrl } from '../client/socket';
import { WikiSearchInput } from './WikiSearchInput';

interface LobbyViewProps {
  room: RoomState;
  playerId: string;
  starting: boolean;
  standaloneMode?: boolean;
  error: string | null;
  onLeave: () => void;
  onToggleReady: () => void;
  onUpdateSettings: (patch: Partial<RoomSettings>) => void;
  onRandomizeRoute: (mode: 'curated' | 'random') => void;
  onKickPlayer: (targetPlayerId: string) => void;
  onSendChat: (text: string) => void;
  onStartRace: () => void;
}

export function LobbyView({
  room,
  playerId,
  starting,
  standaloneMode = false,
  error,
  onLeave,
  onToggleReady,
  onUpdateSettings,
  onRandomizeRoute,
  onKickPlayer,
  onSendChat,
  onStartRace,
}: LobbyViewProps) {
  const [copied, setCopied] = useState(false);
  const [chatInput, setChatInput] = useState('');
  const [rolling, setRolling] = useState(false);

  const me = room.players.find((p) => p.id === playerId);
  const isHost = Boolean(me?.isHost);
  const connectedPlayers = room.players.filter((p) => p.connected);
  const readyCount = connectedPlayers.filter((p) => p.isReady || p.isHost).length;
  const openSeats = Math.max(0, room.settings.maxPlayers - connectedPlayers.length);

  const handleCopyInvite = async () => {
    const base = `${window.location.origin}${window.location.pathname}`;
    const externalServer = getConfiguredServerUrl();
    const serverParam = externalServer ? `&server=${encodeURIComponent(externalServer)}` : '';
    const inviteUrl = `${base}?room=${room.code}${serverParam}`;
    try {
      await navigator.clipboard.writeText(inviteUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Fallback copy via temporary input
      const el = document.createElement('input');
      el.value = inviteUrl;
      document.body.appendChild(el);
      el.select();
      document.execCommand('copy');
      document.body.removeChild(el);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  const handleRoll = async (mode: 'curated' | 'random') => {
    setRolling(true);
    try {
      await Promise.resolve(onRandomizeRoute(mode));
    } finally {
      setTimeout(() => setRolling(false), 250);
    }
  };

  const handleChatSubmit = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = chatInput.trim();
    if (!trimmed) return;
    onSendChat(trimmed);
    setChatInput('');
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#F8F6F1] text-[#18181B]">
      {/* 3-Zone Top Bar */}
      <header className="border-b border-[#E5E0D5] bg-white">
        <div className="max-w-6xl mx-auto px-6 py-4 flex items-center justify-between gap-6">
          <span className="font-display text-xl font-bold tracking-tight text-[#18181B] whitespace-nowrap shrink-0">
            WikiSprint
          </span>

          <div className="flex items-center gap-3 min-w-0">
            <span className="text-xs text-[#57534E] hidden sm:inline whitespace-nowrap shrink-0">
              Room Code
            </span>
            <span
              data-testid="room-code"
              className="font-mono text-base font-bold tracking-[0.18em] text-[#18181B] whitespace-nowrap shrink-0"
            >
              {room.code}
            </span>
            <button
              type="button"
              onClick={handleCopyInvite}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-[#1D4ED8] bg-[#EFF6FF] hover:bg-[#DBEAFE] rounded-md transition-colors whitespace-nowrap shrink-0"
            >
              {copied ? (
                <>
                  <Check className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Copied Link</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Copy Invite</span>
                </>
              )}
            </button>
          </div>

          <button
            type="button"
            onClick={onLeave}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium text-[#57534E] hover:text-[#18181B] border border-[#D6D0C4] hover:border-[#A8A29E] rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <LogOut className="w-4 h-4" aria-hidden="true" />
            <span>Leave</span>
          </button>
        </div>
      </header>

      <main className="flex-1 max-w-6xl w-full mx-auto px-6 py-8 lg:py-10">
        {error && (
          <div
            role="alert"
            className="mb-6 text-sm text-[#B91C1C] bg-[#FEF2F2] border border-[#FECACA] rounded-lg px-4 py-3"
          >
            {error}
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          {/* Left 7 Columns: Route & Match Configuration */}
          <section className="lg:col-span-7 space-y-6">
            {/* Active Route Preview */}
            <div className="bg-white border border-[#E5E0D5] rounded-xl p-6 sm:p-7">
              <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
                <div>
                  <h1 className="font-display text-2xl font-semibold text-[#18181B]">
                    Round {room.roundNumber} Route
                  </h1>
                  <p className="text-xs text-[#57534E] mt-0.5">
                    {connectedPlayers.length}/{room.settings.maxPlayers} players ·{' '}
                    {room.settings.timeLimitSec > 0
                      ? `${Math.round(room.settings.timeLimitSec / 60)} min limit`
                      : 'No time limit'}{' '}
                    · {room.settings.allowBack ? 'Back allowed' : 'No back button'}
                  </p>
                </div>

                {isHost && (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={rolling}
                      onClick={() => handleRoll('curated')}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-[#18181B] bg-[#F3F0E8] hover:bg-[#E7E2D6] rounded-md transition-colors whitespace-nowrap shrink-0"
                    >
                      <Shuffle className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Roll Curated</span>
                    </button>
                    <button
                      type="button"
                      disabled={rolling}
                      onClick={() => handleRoll('random')}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-[#1D4ED8] bg-[#EFF6FF] hover:bg-[#DBEAFE] rounded-md transition-colors whitespace-nowrap shrink-0"
                    >
                      <Shuffle className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Random Wiki</span>
                    </button>
                  </div>
                )}
              </div>

              {/* Start -> Target Editorial Display */}
              <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto_1fr] gap-4 items-center py-5 border-y border-[#EFECE4]">
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-[#78716C] mb-1">Start Article</div>
                  <div className="font-display text-xl font-semibold text-[#18181B] break-words">
                    {room.settings.startTitle}
                  </div>
                  {room.startSummary && (
                    <p className="text-xs text-[#57534E] mt-1.5 line-clamp-2 leading-relaxed">
                      {room.startSummary}
                    </p>
                  )}
                </div>

                <div className="hidden sm:flex items-center justify-center w-9 h-9 rounded-full bg-[#F3F0E8] text-[#57534E]">
                  <ArrowRight className="w-4 h-4" aria-hidden="true" />
                </div>

                <div className="min-w-0">
                  <div className="text-xs font-semibold text-[#1D4ED8] mb-1">Target Article</div>
                  <div className="font-display text-xl font-semibold text-[#1D4ED8] break-words">
                    {room.settings.targetTitle}
                  </div>
                  {room.targetSummary && (
                    <p className="text-xs text-[#57534E] mt-1.5 line-clamp-2 leading-relaxed">
                      {room.targetSummary}
                    </p>
                  )}
                </div>
              </div>

              {/* Host Route Selection Controls */}
              {isHost && (
                <div className="mt-6 space-y-5">
                  <div
                    role="tablist"
                    aria-label="Route selection mode"
                    className="inline-flex items-center gap-1 p-1 bg-[#F3F0E8] rounded-lg"
                  >
                    {(['curated', 'custom', 'random'] as const).map((m) => (
                      <button
                        key={m}
                        type="button"
                        role="tab"
                        aria-selected={room.settings.routeMode === m}
                        onClick={() => onUpdateSettings({ routeMode: m })}
                        className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 ${
                          room.settings.routeMode === m
                            ? 'bg-white text-[#18181B] shadow-xs'
                            : 'text-[#57534E] hover:text-[#18181B]'
                        }`}
                      >
                        {m === 'curated'
                          ? 'Curated Pairs'
                          : m === 'custom'
                          ? 'Custom Search'
                          : 'Random Articles'}
                      </button>
                    ))}
                  </div>

                  {room.settings.routeMode === 'curated' && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 max-h-56 overflow-y-auto pr-1">
                      {CURATED_ROUTES.map((pair) => {
                        const selected =
                          pair.startTitle.toLowerCase() === room.settings.startTitle.toLowerCase() &&
                          pair.targetTitle.toLowerCase() === room.settings.targetTitle.toLowerCase();
                        return (
                          <button
                            key={pair.id}
                            type="button"
                            onClick={() =>
                              onUpdateSettings({
                                routeMode: 'curated',
                                startTitle: pair.startTitle,
                                targetTitle: pair.targetTitle,
                              })
                            }
                            className={`text-left px-3.5 py-2.5 rounded-lg border transition-colors ${
                              selected
                                ? 'border-[#1D4ED8] bg-[#EFF6FF]/60'
                                : 'border-[#E5E0D5] bg-[#FAF8F4] hover:border-[#BDB6A8]'
                            }`}
                          >
                            <div className="text-sm font-semibold text-[#18181B] truncate">
                              {pair.startTitle} → {pair.targetTitle}
                            </div>
                            <div className="text-xs text-[#78716C] mt-0.5">
                              {pair.category} · {pair.difficulty}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {room.settings.routeMode === 'custom' && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <WikiSearchInput
                        label="Start Wikipedia Article"
                        value={room.settings.startTitle}
                        standaloneMode={standaloneMode}
                        onSelect={(title) => onUpdateSettings({ routeMode: 'custom', startTitle: title })}
                      />
                      <WikiSearchInput
                        label="Target Wikipedia Article"
                        value={room.settings.targetTitle}
                        standaloneMode={standaloneMode}
                        onSelect={(title) => onUpdateSettings({ routeMode: 'custom', targetTitle: title })}
                      />
                    </div>
                  )}

                  {room.settings.routeMode === 'random' && (
                    <p className="text-sm text-[#57534E]">
                      Click <strong className="text-[#18181B]">Random Wiki</strong> above to fetch a
                      fresh pair of live English Wikipedia articles for everyone in the room.
                    </p>
                  )}
                </div>
              )}
            </div>

            {/* Match Rules Panel */}
            <div className="bg-white border border-[#E5E0D5] rounded-xl p-6 sm:p-7">
              <h2 className="font-display text-lg font-semibold text-[#18181B] mb-4">
                Match Settings
              </h2>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
                <div>
                  <label
                    htmlFor="setting-max-players"
                    className="block text-xs font-semibold text-[#57534E] mb-1.5"
                  >
                    Lobby Capacity
                  </label>
                  <select
                    id="setting-max-players"
                    disabled={!isHost}
                    value={room.settings.maxPlayers}
                    onChange={(e) => onUpdateSettings({ maxPlayers: Number(e.target.value) })}
                    className="w-full px-3 py-2 text-sm bg-white border border-[#D6D0C4] rounded-lg text-[#18181B] disabled:bg-[#F3F0E8] disabled:text-[#57534E]"
                  >
                    {[2, 3, 4, 5, 6].map((n) => (
                      <option key={n} value={n} disabled={n < connectedPlayers.length}>
                        Up to {n} players
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="setting-time-limit"
                    className="block text-xs font-semibold text-[#57534E] mb-1.5"
                  >
                    Race Time Limit
                  </label>
                  <select
                    id="setting-time-limit"
                    disabled={!isHost}
                    value={room.settings.timeLimitSec}
                    onChange={(e) => onUpdateSettings({ timeLimitSec: Number(e.target.value) })}
                    className="w-full px-3 py-2 text-sm bg-white border border-[#D6D0C4] rounded-lg text-[#18181B] disabled:bg-[#F3F0E8] disabled:text-[#57534E]"
                  >
                    <option value={180}>3 minutes (Blitz)</option>
                    <option value={300}>5 minutes (Standard)</option>
                    <option value={600}>10 minutes (Marathon)</option>
                    <option value={0}>Unlimited</option>
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="setting-grace"
                    className="block text-xs font-semibold text-[#57534E] mb-1.5"
                  >
                    Finish Grace Timer
                  </label>
                  <select
                    id="setting-grace"
                    disabled={!isHost}
                    value={room.settings.gracePeriodSec}
                    onChange={(e) => onUpdateSettings({ gracePeriodSec: Number(e.target.value) })}
                    className="w-full px-3 py-2 text-sm bg-white border border-[#D6D0C4] rounded-lg text-[#18181B] disabled:bg-[#F3F0E8] disabled:text-[#57534E]"
                  >
                    <option value={30}>30s after 1st place finishes</option>
                    <option value={45}>45s after 1st place finishes</option>
                    <option value={60}>60s after 1st place finishes</option>
                    <option value={90}>90s after 1st place finishes</option>
                  </select>
                </div>

                <div className="flex flex-col justify-between gap-2.5 pt-1">
                  <label className="flex items-center justify-between text-sm text-[#18181B] cursor-pointer">
                    <span>Allow Back Button</span>
                    <input
                      type="checkbox"
                      disabled={!isHost}
                      checked={room.settings.allowBack}
                      onChange={(e) => onUpdateSettings({ allowBack: e.target.checked })}
                      className="w-4 h-4 accent-[#1D4ED8] rounded"
                    />
                  </label>
                  {!standaloneMode && (
                    <label className="flex items-center justify-between text-sm text-[#18181B] cursor-pointer">
                      <span>Public Lobby Listing</span>
                      <input
                        type="checkbox"
                        disabled={!isHost}
                        checked={room.settings.isPublic}
                        onChange={(e) => onUpdateSettings({ isPublic: e.target.checked })}
                        className="w-4 h-4 accent-[#1D4ED8] rounded"
                      />
                    </label>
                  )}
                </div>
              </div>
            </div>
          </section>

          {/* Right 5 Columns: 6-Slot Player Roster + Ready/Start + Live Chat */}
          <aside className="lg:col-span-5 space-y-6">
            <div className="bg-white border border-[#E5E0D5] rounded-xl p-6">
              <div className="flex items-baseline justify-between mb-4">
                <h2 className="font-display text-lg font-semibold text-[#18181B]">
                  Racers
                </h2>
                <span
                  data-testid="player-count"
                  className="text-xs font-mono tabular-nums text-[#57534E]"
                >
                  {connectedPlayers.length}/{room.settings.maxPlayers} joined · {readyCount} ready
                </span>
              </div>

              <ul className="divide-y divide-[#EFECE4] border-y border-[#EFECE4]">
                {connectedPlayers.map((player) => {
                  const isMe = player.id === playerId;
                  return (
                    <li
                      key={player.id}
                      className="py-3 flex items-center justify-between gap-3"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <span
                          className="w-3 h-3 rounded-xs shrink-0"
                          style={{ backgroundColor: player.color }}
                          aria-hidden="true"
                        />
                        <div className="min-w-0">
                          <div className="text-sm font-semibold text-[#18181B] truncate">
                            {player.name}
                            {isMe && <span className="text-[#78716C] font-normal"> (You)</span>}
                          </div>
                          <div className="text-xs text-[#57534E]">
                            {player.isHost ? 'Host' : 'Racer'} ·{' '}
                            <span
                              className={
                                player.isHost || player.isReady
                                  ? 'text-[#15803D] font-medium'
                                  : 'text-[#78716C]'
                              }
                            >
                              {player.isHost || player.isReady ? 'Ready' : 'Waiting'}
                            </span>
                          </div>
                        </div>
                      </div>

                      {isHost && !player.isHost && (
                        <button
                          type="button"
                          onClick={() => onKickPlayer(player.id)}
                          aria-label={`Remove ${player.name} from lobby`}
                          className="p-1.5 text-[#78716C] hover:text-[#B91C1C] rounded transition-colors shrink-0"
                        >
                          <UserX className="w-4 h-4" aria-hidden="true" />
                        </button>
                      )}
                    </li>
                  );
                })}

                {Array.from({ length: openSeats }).map((_, idx) => (
                  <li
                    key={`seat-${idx}`}
                    className="py-3 flex items-center gap-3 text-xs text-[#A8A29E]"
                  >
                    <span
                      className="w-3 h-3 rounded-xs border border-dashed border-[#D6D0C4] shrink-0"
                      aria-hidden="true"
                    />
                    <span>Open seat {connectedPlayers.length + idx + 1} — invite with code {room.code}</span>
                  </li>
                ))}
              </ul>

              <div className="mt-5">
                {isHost ? (
                  <button
                    type="button"
                    disabled={starting}
                    onClick={onStartRace}
                    data-start="true"
                    className="w-full py-3 px-5 bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-60 text-white text-sm font-semibold rounded-lg transition-colors flex items-center justify-center gap-2 whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
                  >
                    <Play className="w-4 h-4 fill-current" aria-hidden="true" />
                    <span>{starting ? 'Preparing Start Article…' : 'Start Race'}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={onToggleReady}
                    className={`w-full py-3 px-5 text-sm font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 ${
                      me?.isReady
                        ? 'bg-[#EFECE4] text-[#18181B] hover:bg-[#E5E0D5]'
                        : 'bg-[#15803D] text-white hover:bg-[#166534]'
                    }`}
                  >
                    {me?.isReady ? 'Cancel Ready' : 'Mark Ready'}
                  </button>
                )}
              </div>
            </div>

            {/* Live Lobby Chat */}
            <div className="bg-white border border-[#E5E0D5] rounded-xl p-6 flex flex-col">
              <h2 className="font-display text-lg font-semibold text-[#18181B] mb-3">
                Lobby Chat
              </h2>

              <div
                aria-live="polite"
                className="h-44 overflow-y-auto space-y-2.5 pr-1 mb-3 text-sm"
              >
                {room.chat.length === 0 ? (
                  <p className="text-xs text-[#A8A29E] pt-2">
                    Say hello or suggest a route while everyone joins.
                  </p>
                ) : (
                  room.chat.map((msg) => (
                    <div key={msg.id} className="leading-snug break-words">
                      <span
                        className="font-semibold mr-1.5"
                        style={{ color: msg.playerColor }}
                      >
                        {msg.playerName}:
                      </span>
                      <span className="text-[#27272A]">{msg.text}</span>
                    </div>
                  ))
                )}
              </div>

              <form onSubmit={handleChatSubmit} className="flex items-center gap-2">
                <label htmlFor="lobby-chat-input" className="sr-only">
                  Send a lobby message
                </label>
                <input
                  id="lobby-chat-input"
                  type="text"
                  maxLength={240}
                  value={chatInput}
                  onChange={(e) => setChatInput(e.target.value)}
                  placeholder="Type a message…"
                  className="flex-1 min-w-0 px-3 py-2 text-sm bg-[#FAF8F4] border border-[#D6D0C4] rounded-lg text-[#18181B] placeholder:text-[#A8A29E] focus:outline-none focus:border-[#1D4ED8] focus:bg-white"
                />
                <button
                  type="submit"
                  aria-label="Send message"
                  className="p-2.5 bg-[#18181B] hover:bg-[#27272A] text-white rounded-lg transition-colors shrink-0"
                >
                  <Send className="w-4 h-4" aria-hidden="true" />
                </button>
              </form>
            </div>
          </aside>
        </div>
      </main>
    </div>
  );
}
