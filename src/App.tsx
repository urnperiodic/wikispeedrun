import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  ChatMessage,
  PublicLobbySummary,
  RoomSettings,
  RoomState,
  SanitizedArticle,
} from './shared/types';
import {
  COUNTDOWN_DURATION_MS,
  createDefaultSettings,
  pickAvailableColor,
  pickRandomCuratedRoute,
  sanitizePlayerName,
  sanitizeRoomCode,
  titlesMatch,
  validateSettingsPatch,
} from './shared/gameLogic';
import {
  disconnectSocket,
  getApiBaseUrl,
  getConfiguredServerUrl,
  getSocket,
  probeMultiplayerServer,
  saveConfiguredServerUrl,
} from './client/socket';
import {
  fetchBrowserArticleSummary,
  fetchBrowserRandomPair,
  fetchBrowserWikipediaArticle,
} from './client/wikiBrowser';
import { playHopSound, playVictoryChime } from './client/sound';
import { HomeView } from './components/HomeView';
import { LobbyView } from './components/LobbyView';
import { CountdownOverlay } from './components/CountdownOverlay';
import { RaceArenaView } from './components/RaceArenaView';
import { ResultsView } from './components/ResultsView';

function readInitialQueryParams() {
  if (typeof window === 'undefined') {
    return { roomCode: '', autostart: false };
  }
  const params = new URLSearchParams(window.location.search);
  return {
    roomCode: sanitizeRoomCode(params.get('room') || ''),
    autostart: params.get('autostart') === '1',
  };
}

function readStoredName(): string {
  try {
    return window.localStorage.getItem('wikisprint_name') || '';
  } catch {
    return '';
  }
}

export default function App() {
  const initialQuery = useRef(readInitialQueryParams());
  const [serverUrl, setServerUrl] = useState<string>(() => getConfiguredServerUrl());
  const [connectionMode, setConnectionMode] = useState<'checking' | 'multiplayer' | 'static'>(
    'checking'
  );

  const [room, setRoom] = useState<RoomState | null>(null);
  const [playerId, setPlayerId] = useState<string | null>(null);
  const [clockOffsetMs, setClockOffsetMs] = useState(0);
  const [publicLobbies, setPublicLobbies] = useState<PublicLobbySummary[]>([]);

  const [busy, setBusy] = useState(false);
  const [startingRace, setStartingRace] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [currentArticle, setCurrentArticle] = useState<SanitizedArticle | null>(null);
  const [articleLoading, setArticleLoading] = useState(false);
  const [navError, setNavError] = useState<string | null>(null);

  const loadedStartRoundRef = useRef<string | null>(null);
  const autostartTriggeredRef = useRef(false);
  const localTimersRef = useRef<{
    countdown: ReturnType<typeof setTimeout> | null;
    deadline: ReturnType<typeof setTimeout> | null;
  }>({ countdown: null, deadline: null });

  const clearLocalTimers = useCallback(() => {
    if (localTimersRef.current.countdown) {
      clearTimeout(localTimersRef.current.countdown);
      localTimersRef.current.countdown = null;
    }
    if (localTimersRef.current.deadline) {
      clearTimeout(localTimersRef.current.deadline);
      localTimersRef.current.deadline = null;
    }
  }, []);

  useEffect(() => clearLocalTimers, [clearLocalTimers]);

  // Probe whether a live Socket.IO server is reachable (same-origin or VITE_SERVER_URL)
  useEffect(() => {
    let cancelled = false;
    setConnectionMode('checking');
    probeMultiplayerServer(serverUrl).then((healthy) => {
      if (cancelled) return;
      if (healthy) {
        setConnectionMode('multiplayer');
      } else {
        disconnectSocket();
        setConnectionMode('static');
      }
    });
    return () => {
      cancelled = true;
    };
  }, [serverUrl]);

  // Sync body dataset state for accessibility & automated checks
  useEffect(() => {
    const state = !room
      ? 'title'
      : room.phase === 'LOBBY'
      ? 'lobby'
      : room.phase === 'COUNTDOWN'
      ? 'countdown'
      : room.phase === 'RACING'
      ? 'playing'
      : 'gameover';
    document.body.dataset.state = state;
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, [room?.phase]);

  // Sync URL ?room=CODE without dropping GitHub Pages repo subpath
  useEffect(() => {
    const url = new URL(window.location.href);
    if (room?.code && connectionMode === 'multiplayer') {
      url.searchParams.set('room', room.code);
      url.searchParams.delete('autostart');
    } else if (!initialQuery.current.roomCode) {
      url.searchParams.delete('room');
    }
    window.history.replaceState({}, '', url.toString());
  }, [room?.code, connectionMode]);

  // Core Socket.IO lifecycle (only attaches when a multiplayer server is available)
  useEffect(() => {
    if (connectionMode !== 'multiplayer') return;
    const socket = getSocket(serverUrl);

    const fetchLobbies = () => {
      socket.emit('lobbies:list', (list) => {
        setPublicLobbies(list);
      });
    };

    const handleRoomState = (nextRoom: RoomState) => {
      setClockOffsetMs(nextRoom.serverNow - Date.now());
      setRoom(nextRoom);
      if (nextRoom.phase !== 'LOBBY') {
        setStartingRace(false);
      }
      if (nextRoom.phase === 'LOBBY') {
        loadedStartRoundRef.current = null;
        setCurrentArticle(null);
        setNavError(null);
      }
    };

    const handleChatMessage = (msg: ChatMessage) => {
      setRoom((prev) => {
        if (!prev) return prev;
        if (prev.chat.some((c) => c.id === msg.id)) return prev;
        return { ...prev, chat: [...prev.chat, msg].slice(-60) };
      });
    };

    const handleKicked = (reason: string) => {
      setRoom(null);
      setPlayerId(null);
      setCurrentArticle(null);
      setError(reason);
    };

    const handleLobbiesUpdate = (list: PublicLobbySummary[]) => {
      setPublicLobbies(list);
    };

    socket.on('connect', fetchLobbies);
    socket.on('room:state', handleRoomState);
    socket.on('room:chat', handleChatMessage);
    socket.on('room:kicked', handleKicked);
    socket.on('lobbies:update', handleLobbiesUpdate);

    if (socket.connected) {
      fetchLobbies();
    }

    return () => {
      socket.off('connect', fetchLobbies);
      socket.off('room:state', handleRoomState);
      socket.off('room:chat', handleChatMessage);
      socket.off('room:kicked', handleKicked);
      socket.off('lobbies:update', handleLobbiesUpdate);
    };
  }, [connectionMode, serverUrl]);

  // Pre-fetch start Wikipedia article immediately on COUNTDOWN / RACING entry
  useEffect(() => {
    if (!room || (room.phase !== 'COUNTDOWN' && room.phase !== 'RACING')) return;
    const roundKey = `${room.code}:${room.roundNumber}:${room.settings.startTitle}`;
    if (loadedStartRoundRef.current === roundKey) return;
    loadedStartRoundRef.current = roundKey;

    let cancelled = false;
    setArticleLoading(true);
    setNavError(null);

    const loadStart =
      connectionMode === 'static'
        ? fetchBrowserWikipediaArticle(room.settings.startTitle)
        : fetch(`${getApiBaseUrl()}/api/wiki/article?title=${encodeURIComponent(room.settings.startTitle)}`).then(
            async (res) => {
              if (!res.ok) throw new Error('Unable to load start article.');
              const data = (await res.json()) as { article: SanitizedArticle };
              return data.article;
            }
          );

    loadStart
      .then((article) => {
        if (!cancelled) setCurrentArticle(article);
      })
      .catch((err) => {
        if (!cancelled) {
          setNavError(err instanceof Error ? err.message : 'Unable to load start article.');
        }
      })
      .finally(() => {
        if (!cancelled) setArticleLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [room?.code, room?.roundNumber, room?.phase, room?.settings.startTitle, connectionMode]);

  const refreshLocalSummaries = useCallback((startTitle: string, targetTitle: string) => {
    Promise.all([
      fetchBrowserArticleSummary(startTitle),
      fetchBrowserArticleSummary(targetTitle),
    ])
      .then(([s, t]) => {
        setRoom((prev) => {
          if (!prev) return prev;
          if (prev.settings.startTitle !== startTitle || prev.settings.targetTitle !== targetTitle) {
            return prev;
          }
          return { ...prev, startSummary: s.summary, targetSummary: t.summary };
        });
      })
      .catch(() => {});
  }, []);

  const handleConnectServer = useCallback(async (rawUrl: string) => {
    setError(null);
    const saved = saveConfiguredServerUrl(rawUrl);
    if (rawUrl.trim() && !saved) {
      setError('Enter a valid http:// or https:// server URL.');
      return;
    }
    setBusy(true);
    const ok = await probeMultiplayerServer(saved);
    setBusy(false);
    if (!ok) {
      setError(`Could not reach a WikiSprint server at ${saved || 'this host'}.`);
      return;
    }
    setServerUrl(saved);
    setConnectionMode('multiplayer');
  }, []);

  const handleCreateLobby = useCallback(
    (rawName: string, isPublic: boolean) => {
      const playerName = sanitizePlayerName(rawName);
      if (!playerName) {
        setError('Please enter a display name.');
        return;
      }
      setError(null);
      try {
        window.localStorage.setItem('wikisprint_name', playerName);
      } catch {
        // Ignore storage errors
      }

      if (connectionMode === 'static') {
        const settings = createDefaultSettings();
        settings.maxPlayers = 2;
        settings.isPublic = false;
        const localId = 'solo-local-player';
        const soloRoom: RoomState = {
          code: 'SOLO',
          phase: 'LOBBY',
          settings,
          players: [
            {
              id: localId,
              name: playerName,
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
            },
          ],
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
        setClockOffsetMs(0);
        setPlayerId(localId);
        setRoom(soloRoom);
        refreshLocalSummaries(settings.startTitle, settings.targetTitle);
        return;
      }

      setBusy(true);
      const socket = getSocket(serverUrl);
      socket.emit('room:create', { playerName, isPublic }, (res) => {
        setBusy(false);
        if (res.ok) {
          setClockOffsetMs(res.room.serverNow - Date.now());
          setRoom(res.room);
          setPlayerId(res.playerId);
        } else {
          setError(res.error);
        }
      });
    },
    [connectionMode, serverUrl, refreshLocalSummaries]
  );

  const handleJoinLobby = useCallback(
    (code: string, playerName: string) => {
      if (connectionMode === 'static') {
        setError('Connect a hosted multiplayer server below to join a shared room code.');
        return;
      }
      setBusy(true);
      setError(null);
      try {
        window.localStorage.setItem('wikisprint_name', playerName);
      } catch {
        // Ignore storage errors
      }

      const socket = getSocket(serverUrl);
      socket.emit('room:join', { code, playerName }, (res) => {
        setBusy(false);
        if (res.ok) {
          setClockOffsetMs(res.room.serverNow - Date.now());
          setRoom(res.room);
          setPlayerId(res.playerId);
        } else {
          setError(res.error);
        }
      });
    },
    [connectionMode, serverUrl]
  );

  // Optional ?autostart=1 support for quick entry / automated verification
  useEffect(() => {
    if (
      !initialQuery.current.autostart ||
      autostartTriggeredRef.current ||
      connectionMode === 'checking'
    ) {
      return;
    }
    autostartTriggeredRef.current = true;
    if (connectionMode === 'multiplayer') {
      const socket = getSocket(serverUrl);
      const run = () => {
        socket.emit('room:create', { playerName: 'Speedrunner', isPublic: false }, (res) => {
          if (res.ok) {
            setClockOffsetMs(res.room.serverNow - Date.now());
            setRoom(res.room);
            setPlayerId(res.playerId);
            socket.emit('race:start');
          }
        });
      };
      if (socket.connected) run();
      else socket.once('connect', run);
    } else {
      handleCreateLobby('Speedrunner', false);
    }
  }, [connectionMode, serverUrl, handleCreateLobby]);

  const handleLeaveLobby = useCallback(() => {
    clearLocalTimers();
    if (connectionMode === 'multiplayer') {
      getSocket(serverUrl).emit('room:leave');
    }
    initialQuery.current.roomCode = '';
    setRoom(null);
    setPlayerId(null);
    setCurrentArticle(null);
    setError(null);
    setNavError(null);
    loadedStartRoundRef.current = null;
  }, [clearLocalTimers, connectionMode, serverUrl]);

  const handleToggleReady = useCallback(() => {
    if (connectionMode === 'multiplayer') {
      getSocket(serverUrl).emit('room:toggleReady');
    }
  }, [connectionMode, serverUrl]);

  const handleUpdateSettings = useCallback(
    (patch: Partial<RoomSettings>) => {
      setError(null);
      if (connectionMode === 'static') {
        setRoom((prev) => {
          if (!prev) return prev;
          const validated = validateSettingsPatch(prev.settings, patch);
          if (!validated.ok) {
            setError(validated.error);
            return prev;
          }
          const routeChanged =
            validated.next.startTitle !== prev.settings.startTitle ||
            validated.next.targetTitle !== prev.settings.targetTitle;
          if (routeChanged) {
            refreshLocalSummaries(validated.next.startTitle, validated.next.targetTitle);
          }
          return {
            ...prev,
            settings: validated.next,
            players: prev.players.map((p) => ({ ...p, currentTitle: validated.next.startTitle })),
          };
        });
        return;
      }

      getSocket(serverUrl).emit('room:updateSettings', patch, (res) => {
        if (res && !res.ok) {
          setError(res.error);
        }
      });
    },
    [connectionMode, serverUrl, refreshLocalSummaries]
  );

  const handleRandomizeRoute = useCallback(
    async (mode: 'curated' | 'random') => {
      setError(null);
      if (connectionMode === 'static') {
        const pair =
          mode === 'random'
            ? await fetchBrowserRandomPair()
            : pickRandomCuratedRoute(room?.settings.startTitle);
        handleUpdateSettings({
          routeMode: mode,
          startTitle: pair.startTitle,
          targetTitle: pair.targetTitle,
        });
        return;
      }

      getSocket(serverUrl).emit('room:randomizeRoute', mode, (res) => {
        if (res && !res.ok) {
          setError(res.error);
        }
      });
    },
    [connectionMode, serverUrl, room?.settings.startTitle, handleUpdateSettings]
  );

  const handleKickPlayer = useCallback(
    (targetPlayerId: string) => {
      if (connectionMode === 'multiplayer') {
        getSocket(serverUrl).emit('room:kick', targetPlayerId);
      }
    },
    [connectionMode, serverUrl]
  );

  const handleSendChat = useCallback(
    (text: string) => {
      if (connectionMode === 'static') {
        const cleaned = text.trim().slice(0, 240);
        if (!cleaned || !room) return;
        const me = room.players[0];
        if (!me) return;
        const msg: ChatMessage = {
          id: `${Date.now()}-${Math.random()}`,
          playerId: me.id,
          playerName: me.name,
          playerColor: me.color,
          text: cleaned,
          timestamp: Date.now(),
        };
        setRoom((prev) => (prev ? { ...prev, chat: [...prev.chat, msg].slice(-60) } : prev));
        return;
      }
      getSocket(serverUrl).emit('room:chat', text);
    },
    [connectionMode, serverUrl, room]
  );

  const handleStartRace = useCallback(async () => {
    setStartingRace(true);
    setError(null);

    if (connectionMode === 'static') {
      if (!room) {
        setStartingRace(false);
        return;
      }
      try {
        const [startArticle, targetInfo] = await Promise.all([
          fetchBrowserWikipediaArticle(room.settings.startTitle),
          fetchBrowserArticleSummary(room.settings.targetTitle),
        ]);
        if (titlesMatch(startArticle.title, targetInfo.title)) {
          setError('Start and target resolve to the same article.');
          setStartingRace(false);
          return;
        }
        setCurrentArticle(startArticle);
        loadedStartRoundRef.current = `${room.code}:${room.roundNumber}:${startArticle.title}`;
        const now = Date.now();
        clearLocalTimers();
        setRoom((prev) =>
          prev
            ? {
                ...prev,
                phase: 'COUNTDOWN',
                countdownEndsAt: now + COUNTDOWN_DURATION_MS,
                raceStartedAt: null,
                raceEndsAt: null,
                endReason: null,
                startSummary: startArticle.summary,
                targetSummary: targetInfo.summary,
                settings: {
                  ...prev.settings,
                  startTitle: startArticle.title,
                  targetTitle: targetInfo.title,
                },
                players: prev.players.map((p) => ({
                  ...p,
                  currentTitle: startArticle.title,
                  clicks: 0,
                  path: [{ title: startArticle.title, elapsedMs: 0 }],
                  finishedAtMs: null,
                  placement: null,
                  gaveUp: false,
                })),
              }
            : prev
        );
        setStartingRace(false);

        localTimersRef.current.countdown = setTimeout(() => {
          const startedAt = Date.now();
          setRoom((prev) => {
            if (!prev || prev.phase !== 'COUNTDOWN') return prev;
            const deadline =
              prev.settings.timeLimitSec > 0
                ? startedAt + prev.settings.timeLimitSec * 1000
                : null;
            if (deadline) {
              localTimersRef.current.deadline = setTimeout(() => {
                setRoom((cur) =>
                  cur && cur.phase === 'RACING'
                    ? { ...cur, phase: 'FINISHED', endReason: 'timeout', raceEndsAt: null }
                    : cur
                );
              }, prev.settings.timeLimitSec * 1000);
            }
            return {
              ...prev,
              phase: 'RACING',
              countdownEndsAt: null,
              raceStartedAt: startedAt,
              raceEndsAt: deadline,
            };
          });
        }, COUNTDOWN_DURATION_MS);
      } catch (err) {
        setStartingRace(false);
        setError(err instanceof Error ? err.message : 'Unable to start race.');
      }
      return;
    }

    getSocket(serverUrl).emit('race:start', (res) => {
      if (res && !res.ok) {
        setStartingRace(false);
        setError(res.error);
      }
    });
  }, [connectionMode, serverUrl, room, clearLocalTimers]);

  const handleNavigate = useCallback(
    async (title: string, isBack = false) => {
      setArticleLoading(true);
      setNavError(null);

      if (connectionMode === 'static') {
        if (!room || !room.raceStartedAt) {
          setArticleLoading(false);
          return;
        }
        const me = room.players[0];
        if (!me) {
          setArticleLoading(false);
          return;
        }
        const dest = isBack ? me.path[me.path.length - 2]?.title : title;
        if (!dest) {
          setArticleLoading(false);
          return;
        }
        try {
          const article = await fetchBrowserWikipediaArticle(dest);
          const elapsedMs = Math.max(0, Date.now() - room.raceStartedAt);
          const won =
            titlesMatch(article.title, room.settings.targetTitle) ||
            titlesMatch(dest, room.settings.targetTitle);
          setCurrentArticle(article);
          if (won) {
            clearLocalTimers();
            playVictoryChime();
          } else {
            playHopSound();
          }
          setRoom((prev) => {
            if (!prev || prev.phase !== 'RACING') return prev;
            return {
              ...prev,
              phase: won ? 'FINISHED' : 'RACING',
              endReason: won ? 'completed' : null,
              raceEndsAt: won ? null : prev.raceEndsAt,
              players: prev.players.map((p) => ({
                ...p,
                currentTitle: article.title,
                clicks: p.clicks + 1,
                path: [...p.path, { title: article.title, elapsedMs, isBack: isBack || undefined }],
                finishedAtMs: won ? elapsedMs : null,
                placement: won ? 1 : null,
              })),
            };
          });
        } catch (err) {
          setNavError(err instanceof Error ? err.message : 'Could not load article.');
        } finally {
          setArticleLoading(false);
        }
        return;
      }

      getSocket(serverUrl).emit('race:navigate', { title, isBack }, (res) => {
        setArticleLoading(false);
        if (res.ok) {
          setCurrentArticle(res.article);
          if (res.finished) {
            playVictoryChime();
          } else {
            playHopSound();
          }
        } else {
          setNavError(res.error);
        }
      });
    },
    [connectionMode, serverUrl, room, clearLocalTimers]
  );

  const handleGiveUp = useCallback(() => {
    if (connectionMode === 'static') {
      clearLocalTimers();
      setRoom((prev) =>
        prev
          ? {
              ...prev,
              phase: 'FINISHED',
              endReason: 'completed',
              raceEndsAt: null,
              players: prev.players.map((p) => ({ ...p, gaveUp: true })),
            }
          : prev
      );
      return;
    }
    getSocket(serverUrl).emit('race:giveUp');
  }, [connectionMode, serverUrl, clearLocalTimers]);

  const handleEndRaceEarly = useCallback(() => {
    if (connectionMode === 'static') {
      clearLocalTimers();
      setRoom((prev) =>
        prev ? { ...prev, phase: 'FINISHED', endReason: 'host_ended', raceEndsAt: null } : prev
      );
      return;
    }
    getSocket(serverUrl).emit('race:endEarly');
  }, [connectionMode, serverUrl, clearLocalTimers]);

  const handleRematch = useCallback(
    async (randomize: boolean) => {
      setError(null);
      if (connectionMode === 'static') {
        clearLocalTimers();
        loadedStartRoundRef.current = null;
        setCurrentArticle(null);
        let nextStart = room?.settings.startTitle || 'Potato';
        let nextTarget = room?.settings.targetTitle || 'Quantum mechanics';
        if (randomize) {
          const pair =
            room?.settings.routeMode === 'random'
              ? await fetchBrowserRandomPair()
              : pickRandomCuratedRoute(room?.settings.startTitle);
          nextStart = pair.startTitle;
          nextTarget = pair.targetTitle;
        }
        setRoom((prev) =>
          prev
            ? {
                ...prev,
                phase: 'LOBBY',
                countdownEndsAt: null,
                raceStartedAt: null,
                raceEndsAt: null,
                endReason: null,
                roundNumber: prev.roundNumber + 1,
                settings: { ...prev.settings, startTitle: nextStart, targetTitle: nextTarget },
                players: prev.players.map((p) => ({
                  ...p,
                  currentTitle: nextStart,
                  clicks: 0,
                  path: [],
                  finishedAtMs: null,
                  placement: null,
                  gaveUp: false,
                })),
              }
            : prev
        );
        if (randomize) refreshLocalSummaries(nextStart, nextTarget);
        return;
      }

      getSocket(serverUrl).emit('race:rematch', { randomize }, (res) => {
        if (res && !res.ok) {
          setError(res.error);
        }
      });
    },
    [connectionMode, serverUrl, room, clearLocalTimers, refreshLocalSummaries]
  );

  if (!room || !playerId) {
    return (
      <HomeView
        initialRoomCode={initialQuery.current.roomCode}
        initialPlayerName={readStoredName()}
        publicLobbies={publicLobbies}
        connectionMode={connectionMode}
        serverUrl={serverUrl}
        busy={busy}
        error={error}
        onCreateLobby={handleCreateLobby}
        onJoinLobby={handleJoinLobby}
        onConnectServer={handleConnectServer}
        onClearError={() => setError(null)}
      />
    );
  }

  if (room.phase === 'LOBBY') {
    return (
      <LobbyView
        room={room}
        playerId={playerId}
        starting={startingRace}
        standaloneMode={connectionMode === 'static'}
        error={error}
        onLeave={handleLeaveLobby}
        onToggleReady={handleToggleReady}
        onUpdateSettings={handleUpdateSettings}
        onRandomizeRoute={handleRandomizeRoute}
        onKickPlayer={handleKickPlayer}
        onSendChat={handleSendChat}
        onStartRace={handleStartRace}
      />
    );
  }

  if (room.phase === 'FINISHED') {
    return (
      <ResultsView
        room={room}
        playerId={playerId}
        onRematch={handleRematch}
        onLeave={handleLeaveLobby}
        onSendChat={handleSendChat}
      />
    );
  }

  return (
    <>
      <RaceArenaView
        room={room}
        playerId={playerId}
        clockOffsetMs={clockOffsetMs}
        article={currentArticle}
        articleLoading={articleLoading}
        navError={navError}
        onNavigate={handleNavigate}
        onGiveUp={handleGiveUp}
        onEndRaceEarly={handleEndRaceEarly}
      />
      {room.phase === 'COUNTDOWN' && room.countdownEndsAt && (
        <CountdownOverlay
          countdownEndsAt={room.countdownEndsAt}
          clockOffsetMs={clockOffsetMs}
          startTitle={room.settings.startTitle}
          targetTitle={room.settings.targetTitle}
          targetSummary={room.targetSummary}
        />
      )}
    </>
  );
}
