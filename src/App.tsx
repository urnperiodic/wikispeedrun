import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  ChatMessage,
  PublicLobbySummary,
  RoomSettings,
  RoomState,
  SanitizedArticle,
} from './shared/types';
import { sanitizeRoomCode } from './shared/gameLogic';
import {
  disconnectSocket,
  getApiBaseUrl,
  getConfiguredServerUrl,
  getSocket,
  probeMultiplayerServer,
  saveConfiguredServerUrl,
} from './client/socket';
import { fetchBrowserWikipediaArticle } from './client/wikiBrowser';
import { P2PMultiplayerSession } from './client/p2pTransport';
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
  const [connectionMode, setConnectionMode] = useState<'checking' | 'socketio' | 'p2p'>(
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
  const p2pRef = useRef<P2PMultiplayerSession | null>(null);

  const getP2PSession = useCallback((): P2PMultiplayerSession => {
    if (!p2pRef.current) {
      p2pRef.current = new P2PMultiplayerSession({
        onRoomState: (nextRoom) => {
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
        },
        onChatMessage: (msg) => {
          setRoom((prev) => {
            if (!prev) return prev;
            if (prev.chat.some((c) => c.id === msg.id)) return prev;
            return { ...prev, chat: [...prev.chat, msg].slice(-60) };
          });
        },
        onKicked: (reason) => {
          setRoom(null);
          setPlayerId(null);
          setCurrentArticle(null);
          setError(reason);
        },
        onDisconnected: (reason) => {
          setRoom(null);
          setPlayerId(null);
          setCurrentArticle(null);
          setError(reason);
        },
      });
    }
    return p2pRef.current;
  }, []);

  useEffect(() => {
    return () => {
      p2pRef.current?.destroy();
      p2pRef.current = null;
    };
  }, []);

  // Probe whether a live Socket.IO server is reachable; otherwise activate PeerJS P2P mode
  useEffect(() => {
    let cancelled = false;
    setConnectionMode('checking');
    probeMultiplayerServer(serverUrl).then((healthy) => {
      if (cancelled) return;
      if (healthy) {
        setConnectionMode('socketio');
      } else {
        disconnectSocket();
        setConnectionMode('p2p');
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

  // Sync URL ?room=CODE across both Socket.IO and P2P modes while preserving GitHub Pages subpath
  useEffect(() => {
    const url = new URL(window.location.href);
    if (room?.code) {
      url.searchParams.set('room', room.code);
      url.searchParams.delete('autostart');
    } else if (!initialQuery.current.roomCode) {
      url.searchParams.delete('room');
    }
    window.history.replaceState({}, '', url.toString());
  }, [room?.code]);

  // Socket.IO lifecycle (only attaches when a Socket.IO server is available)
  useEffect(() => {
    if (connectionMode !== 'socketio') return;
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
      connectionMode === 'p2p'
        ? fetchBrowserWikipediaArticle(room.settings.startTitle)
        : fetch(
            `${getApiBaseUrl()}/api/wiki/article?title=${encodeURIComponent(
              room.settings.startTitle
            )}`
          ).then(async (res) => {
            if (!res.ok) throw new Error('Unable to load start article.');
            const data = (await res.json()) as { article: SanitizedArticle };
            return data.article;
          });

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
    p2pRef.current?.destroy();
    setServerUrl(saved);
    setConnectionMode('socketio');
  }, []);

  const handleCreateLobby = useCallback(
    async (playerName: string, isPublic: boolean) => {
      setBusy(true);
      setError(null);
      try {
        window.localStorage.setItem('wikisprint_name', playerName);
      } catch {
        // Ignore storage errors
      }

      if (connectionMode === 'p2p') {
        const res = await getP2PSession().createLobby(playerName);
        setBusy(false);
        if (res.ok) {
          setClockOffsetMs(0);
          setRoom(res.room);
          setPlayerId(res.playerId);
        } else {
          setError(res.error);
        }
        return;
      }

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
    [connectionMode, serverUrl, getP2PSession]
  );

  const handleJoinLobby = useCallback(
    async (code: string, playerName: string) => {
      setBusy(true);
      setError(null);
      try {
        window.localStorage.setItem('wikisprint_name', playerName);
      } catch {
        // Ignore storage errors
      }

      if (connectionMode === 'p2p') {
        const res = await getP2PSession().joinLobby(code, playerName);
        setBusy(false);
        if (res.ok) {
          setClockOffsetMs(res.room.serverNow - Date.now());
          setRoom(res.room);
          setPlayerId(res.playerId);
        } else {
          setError(res.error);
        }
        return;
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
    [connectionMode, serverUrl, getP2PSession]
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
    if (connectionMode === 'socketio') {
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
    if (connectionMode === 'p2p') {
      p2pRef.current?.leave();
    } else {
      getSocket(serverUrl).emit('room:leave');
    }
    initialQuery.current.roomCode = '';
    setRoom(null);
    setPlayerId(null);
    setCurrentArticle(null);
    setError(null);
    setNavError(null);
    loadedStartRoundRef.current = null;
  }, [connectionMode, serverUrl]);

  const handleToggleReady = useCallback(() => {
    if (connectionMode === 'p2p') {
      p2pRef.current?.toggleReady();
    } else {
      getSocket(serverUrl).emit('room:toggleReady');
    }
  }, [connectionMode, serverUrl]);

  const handleUpdateSettings = useCallback(
    (patch: Partial<RoomSettings>) => {
      setError(null);
      if (connectionMode === 'p2p') {
        const res = p2pRef.current?.updateSettings(patch);
        if (res && !res.ok) setError(res.error);
        return;
      }
      getSocket(serverUrl).emit('room:updateSettings', patch, (res) => {
        if (res && !res.ok) setError(res.error);
      });
    },
    [connectionMode, serverUrl]
  );

  const handleRandomizeRoute = useCallback(
    async (mode: 'curated' | 'random') => {
      setError(null);
      if (connectionMode === 'p2p') {
        await p2pRef.current?.randomizeRoute(mode);
        return;
      }
      getSocket(serverUrl).emit('room:randomizeRoute', mode, (res) => {
        if (res && !res.ok) setError(res.error);
      });
    },
    [connectionMode, serverUrl]
  );

  const handleKickPlayer = useCallback(
    (targetPlayerId: string) => {
      if (connectionMode === 'p2p') {
        p2pRef.current?.kickPlayer(targetPlayerId);
      } else {
        getSocket(serverUrl).emit('room:kick', targetPlayerId);
      }
    },
    [connectionMode, serverUrl]
  );

  const handleSendChat = useCallback(
    (text: string) => {
      if (connectionMode === 'p2p') {
        p2pRef.current?.sendChat(text);
      } else {
        getSocket(serverUrl).emit('room:chat', text);
      }
    },
    [connectionMode, serverUrl]
  );

  const handleStartRace = useCallback(async () => {
    setStartingRace(true);
    setError(null);

    if (connectionMode === 'p2p') {
      const res = await p2pRef.current?.startRace();
      if (res && res.ok && room) {
        loadedStartRoundRef.current = `${room.code}:${room.roundNumber}:${res.startArticle.title}`;
        setCurrentArticle(res.startArticle);
      } else if (res && !res.ok) {
        setStartingRace(false);
        setError(res.error);
      }
      return;
    }

    getSocket(serverUrl).emit('race:start', (res) => {
      if (res && !res.ok) {
        setStartingRace(false);
        setError(res.error);
      }
    });
  }, [connectionMode, serverUrl, room]);

  const handleNavigate = useCallback(
    async (title: string, isBack = false) => {
      setArticleLoading(true);
      setNavError(null);

      if (connectionMode === 'p2p') {
        const res = await p2pRef.current?.navigateLocal(title, isBack);
        setArticleLoading(false);
        if (res && res.ok) {
          setCurrentArticle(res.article);
          if (res.finished) playVictoryChime();
          else playHopSound();
        } else if (res && !res.ok) {
          setNavError(res.error);
        }
        return;
      }

      getSocket(serverUrl).emit('race:navigate', { title, isBack }, (res) => {
        setArticleLoading(false);
        if (res.ok) {
          setCurrentArticle(res.article);
          if (res.finished) playVictoryChime();
          else playHopSound();
        } else {
          setNavError(res.error);
        }
      });
    },
    [connectionMode, serverUrl]
  );

  const handleGiveUp = useCallback(() => {
    if (connectionMode === 'p2p') {
      p2pRef.current?.giveUp();
    } else {
      getSocket(serverUrl).emit('race:giveUp');
    }
  }, [connectionMode, serverUrl]);

  const handleEndRaceEarly = useCallback(() => {
    if (connectionMode === 'p2p') {
      p2pRef.current?.endRaceEarly();
    } else {
      getSocket(serverUrl).emit('race:endEarly');
    }
  }, [connectionMode, serverUrl]);

  const handleRematch = useCallback(
    async (randomize: boolean) => {
      setError(null);
      if (connectionMode === 'p2p') {
        await p2pRef.current?.rematch(randomize);
        return;
      }
      getSocket(serverUrl).emit('race:rematch', { randomize }, (res) => {
        if (res && !res.ok) setError(res.error);
      });
    },
    [connectionMode, serverUrl]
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
        standaloneMode={connectionMode === 'p2p'}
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
