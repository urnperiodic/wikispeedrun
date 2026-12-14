import { useEffect, useState, type FormEvent } from 'react';
import { ArrowRight, Users } from 'lucide-react';
import type { PublicLobbySummary } from '../shared/types';
import { sanitizeRoomCode } from '../shared/gameLogic';

interface HomeViewProps {
  initialRoomCode: string;
  initialPlayerName: string;
  publicLobbies: PublicLobbySummary[];
  connectionMode: 'checking' | 'socketio' | 'p2p';
  serverUrl: string;
  busy: boolean;
  error: string | null;
  onCreateLobby: (playerName: string, isPublic: boolean) => void;
  onJoinLobby: (code: string, playerName: string) => void;
  onConnectServer: (url: string) => void;
  onClearError: () => void;
}

export function HomeView({
  initialRoomCode,
  initialPlayerName,
  publicLobbies,
  connectionMode,
  serverUrl,
  busy,
  error,
  onCreateLobby,
  onJoinLobby,
  onConnectServer,
  onClearError,
}: HomeViewProps) {
  const [mode, setMode] = useState<'create' | 'join'>(initialRoomCode ? 'join' : 'create');
  const [playerName, setPlayerName] = useState(initialPlayerName);
  const [roomCode, setRoomCode] = useState(initialRoomCode);
  const [isPublic, setIsPublic] = useState(true);
  const [localError, setLocalError] = useState<string | null>(null);
  const [serverPanelOpen, setServerPanelOpen] = useState(false);
  const [serverInput, setServerInput] = useState(serverUrl);

  useEffect(() => {
    if (initialRoomCode) {
      setMode('join');
      setRoomCode(sanitizeRoomCode(initialRoomCode));
    }
  }, [initialRoomCode]);

  const activeError = localError || error;

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    onClearError();

    const trimmedName = playerName.trim();
    if (!trimmedName) {
      setLocalError('Enter your display name before entering a lobby.');
      return;
    }

    if (mode === 'join') {
      const cleanedCode = sanitizeRoomCode(roomCode);
      if (cleanedCode.length !== 6) {
        setLocalError('Enter a valid 6-character room code to join.');
        return;
      }
      onJoinLobby(cleanedCode, trimmedName);
    } else {
      onCreateLobby(trimmedName, isPublic);
    }
  };

  const handleQuickJoin = (code: string) => {
    setLocalError(null);
    onClearError();
    const trimmedName = playerName.trim();
    if (!trimmedName) {
      setMode('join');
      setRoomCode(code);
      setLocalError('Enter your display name above, then click Join Lobby.');
      document.getElementById('player-name-input')?.focus();
      return;
    }
    onJoinLobby(code, trimmedName);
  };

  const openLobbies = publicLobbies.filter((l) => l.phase === 'LOBBY');

  return (
    <div className="min-h-screen flex flex-col bg-[#F8F6F1] text-[#18181B]">
      {/* 3-Zone Top Bar Contract */}
      <header className="border-b border-[#E5E0D5] bg-[#F8F6F1]">
        <div className="max-w-6xl mx-auto px-6 py-4 flex items-center justify-between gap-8">
          <a
            href="./"
            className="font-display text-xl font-bold tracking-tight text-[#18181B] whitespace-nowrap shrink-0"
          >
            WikiSprint
          </a>

          <nav
            aria-label="Primary navigation"
            className="hidden md:flex items-center gap-7 text-sm font-medium text-[#57534E]"
          >
            <a href="#lobbies" className="hover:text-[#18181B] transition-colors whitespace-nowrap shrink-0">
              Live Lobbies
            </a>
            <a href="#how-it-works" className="hover:text-[#18181B] transition-colors whitespace-nowrap shrink-0">
              How It Works
            </a>
            <a href="#rules" className="hover:text-[#18181B] transition-colors whitespace-nowrap shrink-0">
              Speedrun Rules
            </a>
          </nav>

          <button
            type="button"
            onClick={() => {
              setMode('create');
              document.getElementById('player-name-input')?.focus();
            }}
            className="px-4 py-2 text-sm font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
          >
            Create Lobby
          </button>
        </div>
      </header>

      <main className="flex-1">
        {/* Hero Split */}
        <section className="max-w-6xl mx-auto px-6 pt-12 pb-16 lg:pt-20 lg:pb-20">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-12 lg:gap-14 items-start">
            {/* Editorial Copy */}
            <div className="lg:col-span-7 pt-2">
              <p className="text-sm font-medium text-[#57534E] mb-4">
                Real-Time Multiplayer · 4–6 Racers · Synchronized Stopwatch
              </p>

              <h1 className="font-display text-4xl sm:text-5xl lg:text-[3.5rem] font-semibold leading-[1.08] tracking-tight text-[#18181B] [text-wrap:balance]">
                Race across Wikipedia, one hyperlink at a time.
              </h1>

              <p className="mt-6 text-base sm:text-lg text-[#57534E] leading-relaxed max-w-xl">
                Gather four to six players in a live lobby. Everyone starts on the exact same
                article when the synchronized clock hits zero—navigate purely through blue
                Wikipedia links to reach the target article first.
              </p>

              <div className="mt-10 pt-8 border-t border-[#E5E0D5] grid grid-cols-3 gap-6 max-w-lg">
                <div>
                  <div className="font-mono tabular-nums text-2xl font-semibold text-[#18181B]">4–6</div>
                  <div className="text-xs text-[#57534E] mt-1">Simultaneous racers per lobby</div>
                </div>
                <div>
                  <div className="font-mono tabular-nums text-2xl font-semibold text-[#18181B]">0.01s</div>
                  <div className="text-xs text-[#57534E] mt-1">Server-synced split timing</div>
                </div>
                <div>
                  <div className="font-mono tabular-nums text-2xl font-semibold text-[#18181B]">Live</div>
                  <div className="text-xs text-[#57534E] mt-1">Article feed & path replay</div>
                </div>
              </div>
            </div>

            {/* Enter Arena Form Card */}
            <div className="lg:col-span-5">
              <div className="bg-white border border-[#E5E0D5] rounded-xl p-6 sm:p-8 shadow-sm">
                <div
                  role="tablist"
                  aria-label="Lobby action"
                  className="grid grid-cols-2 gap-1 p-1 bg-[#F3F0E8] rounded-lg mb-6"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={mode === 'create'}
                    onClick={() => {
                      setMode('create');
                      setLocalError(null);
                      onClearError();
                    }}
                    className={`py-2 px-3 text-sm font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 ${
                      mode === 'create'
                        ? 'bg-white text-[#18181B] shadow-xs'
                        : 'text-[#57534E] hover:text-[#18181B]'
                    }`}
                  >
                    Create Lobby
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={mode === 'join'}
                    onClick={() => {
                      setMode('join');
                      setLocalError(null);
                      onClearError();
                    }}
                    className={`py-2 px-3 text-sm font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 ${
                      mode === 'join'
                        ? 'bg-white text-[#18181B] shadow-xs'
                        : 'text-[#57534E] hover:text-[#18181B]'
                    }`}
                  >
                    Join with Code
                  </button>
                </div>

                <form onSubmit={handleSubmit} className="space-y-5" noValidate>
                  <div>
                    <label
                      htmlFor="player-name-input"
                      className="block text-xs font-semibold text-[#57534E] mb-1.5"
                    >
                      Display Name
                    </label>
                    <input
                      id="player-name-input"
                      type="text"
                      maxLength={22}
                      value={playerName}
                      onChange={(e) => {
                        setPlayerName(e.target.value);
                        if (localError) setLocalError(null);
                      }}
                      placeholder="e.g. Maya, Alex, Jordan"
                      className="w-full px-3.5 py-2.5 text-sm bg-white border border-[#D6D0C4] rounded-lg text-[#18181B] placeholder:text-[#A8A29E] focus:outline-none focus:border-[#1D4ED8] focus:ring-2 focus:ring-[#1D4ED8]/15 transition-colors"
                    />
                  </div>

                  {mode === 'join' ? (
                    <div>
                      <label
                        htmlFor="room-code-input"
                        className="block text-xs font-semibold text-[#57534E] mb-1.5"
                      >
                        6-Character Room Code
                      </label>
                      <input
                        id="room-code-input"
                        type="text"
                        maxLength={6}
                        value={roomCode}
                        onChange={(e) => {
                          setRoomCode(sanitizeRoomCode(e.target.value));
                          if (localError) setLocalError(null);
                        }}
                        placeholder="XK7Q2P"
                        className="w-full px-3.5 py-2.5 text-base font-mono uppercase tracking-[0.2em] bg-white border border-[#D6D0C4] rounded-lg text-[#18181B] placeholder:text-[#A8A29E] focus:outline-none focus:border-[#1D4ED8] focus:ring-2 focus:ring-[#1D4ED8]/15 transition-colors"
                      />
                    </div>
                  ) : connectionMode === 'socketio' ? (
                    <div className="flex items-center justify-between py-2 border-y border-[#EFECE4]">
                      <div>
                        <label htmlFor="public-lobby-toggle" className="text-sm font-medium text-[#18181B]">
                          List in Public Lobbies
                        </label>
                        <p className="text-xs text-[#78716C]">
                          Allow others on this page to join before the race starts
                        </p>
                      </div>
                      <input
                        id="public-lobby-toggle"
                        type="checkbox"
                        checked={isPublic}
                        onChange={(e) => setIsPublic(e.target.checked)}
                        className="w-4 h-4 accent-[#1D4ED8] rounded cursor-pointer"
                      />
                    </div>
                  ) : null}

                  {activeError && (
                    <p
                      role="alert"
                      className="text-sm text-[#B91C1C] bg-[#FEF2F2] border border-[#FECACA] rounded-lg px-3.5 py-2.5"
                    >
                      {activeError}
                    </p>
                  )}

                  <button
                    type="submit"
                    disabled={busy || connectionMode === 'checking'}
                    data-start="true"
                    className="w-full py-3 px-5 bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-60 text-white text-sm font-semibold rounded-lg transition-colors flex items-center justify-center gap-2 whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
                  >
                    <span>
                      {busy
                        ? 'Connecting…'
                        : mode === 'join'
                        ? 'Join Lobby'
                        : 'Create Multiplayer Lobby'}
                    </span>
                    <ArrowRight className="w-4 h-4" aria-hidden="true" />
                  </button>
                </form>

                {connectionMode === 'p2p' && (
                  <div className="mt-5 pt-4 border-t border-[#EFECE4] text-xs text-[#57534E]">
                    <div className="flex items-center justify-between gap-2">
                      <span>Direct peer-to-peer mode active — share your 6-character code for 4–6 players.</span>
                      <button
                        type="button"
                        onClick={() => setServerPanelOpen((v) => !v)}
                        className="font-semibold text-[#1D4ED8] hover:underline whitespace-nowrap shrink-0"
                      >
                        {serverPanelOpen ? 'Hide Server' : 'Custom Server'}
                      </button>
                    </div>

                    {serverPanelOpen && (
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          onConnectServer(serverInput);
                        }}
                        className="mt-3 space-y-2"
                      >
                        <label htmlFor="server-url-input" className="block font-semibold text-[#18181B]">
                          Optional Socket.IO Server URL
                        </label>
                        <div className="flex items-center gap-2">
                          <input
                            id="server-url-input"
                            type="url"
                            value={serverInput}
                            onChange={(e) => setServerInput(e.target.value)}
                            placeholder="https://your-wikisprint-server.onrender.com"
                            className="flex-1 min-w-0 px-3 py-1.5 text-xs bg-[#FAF8F4] border border-[#D6D0C4] rounded-md text-[#18181B] focus:outline-none focus:border-[#1D4ED8] focus:bg-white"
                          />
                          <button
                            type="submit"
                            className="px-3 py-1.5 text-xs font-semibold bg-[#18181B] text-white rounded-md hover:bg-[#27272A] whitespace-nowrap shrink-0"
                          >
                            Connect
                          </button>
                        </div>
                      </form>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
        </section>

        {/* Live Public Lobbies Section */}
        <section id="lobbies" className="border-t border-[#E5E0D5] bg-white">
          <div className="max-w-6xl mx-auto px-6 py-14">
            <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 mb-8">
              <div>
                <h2 className="font-display text-2xl sm:text-3xl font-semibold text-[#18181B]">
                  Live Public Lobbies
                </h2>
                <p className="text-sm text-[#57534E] mt-1">
                  Updated in real time. Jump into an open room or share your code with friends.
                </p>
              </div>
              <div className="text-sm font-mono tabular-nums text-[#57534E]">
                {openLobbies.length} open {openLobbies.length === 1 ? 'lobby' : 'lobbies'}
              </div>
            </div>

            {connectionMode === 'p2p' ? (
              <div className="border border-dashed border-[#D6D0C4] rounded-xl p-10 text-center bg-[#FAF8F4]">
                <Users className="w-6 h-6 text-[#78716C] mx-auto mb-3" aria-hidden="true" />
                <p className="text-base font-medium text-[#18181B]">
                  Peer-to-Peer Lobbies Connect by Room Code
                </p>
                <p className="text-sm text-[#57534E] mt-1 max-w-lg mx-auto">
                  Create a lobby above to generate a 6-character code and direct invite link. Up to
                  six players connect browser-to-browser with no backend server required.
                </p>
              </div>
            ) : publicLobbies.length === 0 ? (
              <div className="border border-dashed border-[#D6D0C4] rounded-xl p-10 text-center bg-[#FAF8F4]">
                <Users className="w-6 h-6 text-[#78716C] mx-auto mb-3" aria-hidden="true" />
                <p className="text-base font-medium text-[#18181B]">No public lobbies open right now</p>
                <p className="text-sm text-[#57534E] mt-1">
                  Create a lobby above to get a 6-character invite link for your group.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-[#EFECE4] border-y border-[#E5E0D5]">
                {publicLobbies.map((lobby) => {
                  const joinable = lobby.phase === 'LOBBY' && lobby.playerCount < lobby.maxPlayers;
                  return (
                    <div
                      key={lobby.code}
                      className="py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-3 text-base font-semibold text-[#18181B]">
                          <span className="truncate">{lobby.startTitle}</span>
                          <ArrowRight className="w-4 h-4 text-[#78716C] shrink-0" aria-hidden="true" />
                          <span className="text-[#1D4ED8] truncate">{lobby.targetTitle}</span>
                        </div>
                        <div className="text-xs text-[#57534E] mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
                          <span className="font-mono font-semibold text-[#18181B]">{lobby.code}</span>
                          <span aria-hidden="true">·</span>
                          <span>Host: {lobby.hostName}</span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums">
                            {lobby.playerCount}/{lobby.maxPlayers} players
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>
                            {lobby.phase === 'LOBBY'
                              ? 'Waiting in lobby'
                              : lobby.phase === 'RACING'
                              ? 'Race in progress'
                              : lobby.phase === 'COUNTDOWN'
                              ? 'Starting now'
                              : 'Viewing results'}
                          </span>
                        </div>
                      </div>

                      <button
                        type="button"
                        disabled={!joinable || busy}
                        onClick={() => handleQuickJoin(lobby.code)}
                        className="px-4 py-2 text-sm font-semibold rounded-lg border border-[#D6D0C4] text-[#18181B] hover:border-[#1D4ED8] hover:text-[#1D4ED8] disabled:opacity-45 disabled:hover:border-[#D6D0C4] disabled:hover:text-[#18181B] transition-colors whitespace-nowrap shrink-0 self-start sm:self-center"
                      >
                        {joinable ? 'Join Room' : lobby.phase === 'LOBBY' ? 'Full' : 'In Progress'}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>

        {/* How It Works & Rules */}
        <section id="how-it-works" className="border-t border-[#E5E0D5] bg-[#F8F6F1]">
          <div className="max-w-6xl mx-auto px-6 py-16">
            <h2 className="font-display text-2xl sm:text-3xl font-semibold text-[#18181B] mb-10">
              How a WikiSprint Works
            </h2>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-10">
              <div>
                <h3 className="text-base font-semibold text-[#18181B]">01. Gather Your Lobby</h3>
                <p className="text-sm text-[#57534E] leading-relaxed mt-2">
                  Create a room for up to six players and share the 6-character code or direct
                  invite link. Pick a curated route, roll random Wikipedia articles, or search any
                  custom pair.
                </p>
              </div>
              <div>
                <h3 className="text-base font-semibold text-[#18181B]">02. Sprint on Zero</h3>
                <p className="text-sm text-[#57534E] leading-relaxed mt-2">
                  When the host starts, a server-synchronized 3-2-1 countdown launches every player
                  onto the start article at the same instant. Click internal blue links only—every
                  hop updates the live leaderboard.
                </p>
              </div>
              <div id="rules">
                <h3 className="text-base font-semibold text-[#18181B]">03. Compare Exact Paths</h3>
                <p className="text-sm text-[#57534E] leading-relaxed mt-2">
                  The first racer to reach the target starts a grace countdown for everyone else.
                  At the finish, inspect every player’s exact time, click count, and hop-by-hop
                  Wikipedia trail.
                </p>
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-[#E5E0D5] bg-[#F8F6F1] py-6">
        <div className="max-w-6xl mx-auto px-6 flex flex-col sm:flex-row items-center justify-between gap-2 text-xs text-[#78716C]">
          <span>WikiSprint · Live Multiplayer Wikipedia Speedruns</span>
          <span>Articles sourced from English Wikipedia (CC BY-SA 4.0)</span>
        </div>
      </footer>
    </div>
  );
}
