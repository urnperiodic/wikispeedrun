import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Flag,
  Info,
  Loader2,
  Users,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type { RoomState, SanitizedArticle } from '../shared/types';
import {
  formatDurationMs,
  formatPlacement,
  sortStandings,
} from '../shared/gameLogic';
import { isSoundMuted, setSoundMuted } from '../client/sound';

interface RaceArenaViewProps {
  room: RoomState;
  playerId: string;
  clockOffsetMs: number;
  article: SanitizedArticle | null;
  articleLoading: boolean;
  navError: string | null;
  onNavigate: (title: string, isBack?: boolean) => void;
  onGiveUp: () => void;
  onEndRaceEarly: () => void;
}

const SAFE_CLIENT_TAGS = new Set([
  'P',
  'H2',
  'H3',
  'H4',
  'A',
  'UL',
  'OL',
  'LI',
  'B',
  'STRONG',
  'I',
  'EM',
  'BLOCKQUOTE',
  'TABLE',
  'THEAD',
  'TBODY',
  'TR',
  'TH',
  'TD',
  'FIGURE',
  'FIGCAPTION',
  'IMG',
  'SUP',
  'SUB',
  'SPAN',
  'DIV',
  'DL',
  'DT',
  'DD',
  'BR',
  'CAPTION',
  'SMALL',
]);

function renderSafeArticleIntoContainer(container: HTMLElement, sanitizedHtml: string): void {
  const parser = new DOMParser();
  const doc = parser.parseFromString(sanitizedHtml, 'text/html');

  const buildSafeNode = (node: Node): Node | null => {
    if (node.nodeType === Node.TEXT_NODE) {
      return document.createTextNode(node.textContent || '');
    }
    if (node.nodeType !== Node.ELEMENT_NODE) {
      return null;
    }

    const el = node as Element;
    const tag = el.tagName.toUpperCase();
    if (!SAFE_CLIENT_TAGS.has(tag)) {
      const frag = document.createDocumentFragment();
      el.childNodes.forEach((child) => {
        const safeChild = buildSafeNode(child);
        if (safeChild) frag.appendChild(safeChild);
      });
      return frag;
    }

    const cleanEl = document.createElement(tag.toLowerCase());

    if (tag === 'A') {
      const wikiTitle = el.getAttribute('data-wiki-title');
      if (wikiTitle) {
        cleanEl.setAttribute('href', '#wiki');
        cleanEl.setAttribute('data-wiki-title', wikiTitle);
      }
    } else if (tag === 'IMG') {
      const src = el.getAttribute('src') || '';
      if (!src.startsWith('https://upload.wikimedia.org/')) {
        return null;
      }
      cleanEl.setAttribute('src', src);
      cleanEl.setAttribute('alt', el.getAttribute('alt') || '');
      cleanEl.setAttribute('loading', 'lazy');
      cleanEl.setAttribute('referrerpolicy', 'no-referrer');
    } else if (tag === 'TD' || tag === 'TH') {
      const cs = el.getAttribute('colspan');
      const rs = el.getAttribute('rowspan');
      if (cs && /^\d+$/.test(cs)) cleanEl.setAttribute('colspan', cs);
      if (rs && /^\d+$/.test(rs)) cleanEl.setAttribute('rowspan', rs);
    }

    el.childNodes.forEach((child) => {
      const safeChild = buildSafeNode(child);
      if (safeChild) cleanEl.appendChild(safeChild);
    });

    return cleanEl;
  };

  container.replaceChildren();
  doc.body.childNodes.forEach((child) => {
    const safeChild = buildSafeNode(child);
    if (safeChild) container.appendChild(safeChild);
  });
}

export function RaceArenaView({
  room,
  playerId,
  clockOffsetMs,
  article,
  articleLoading,
  navError,
  onNavigate,
  onGiveUp,
  onEndRaceEarly,
}: RaceArenaViewProps) {
  const [muted, setMuted] = useState(isSoundMuted);
  const [showTargetModal, setShowTargetModal] = useState(false);
  const [mobileRailOpen, setMobileRailOpen] = useState(false);
  const [remainingBannerSec, setRemainingBannerSec] = useState<number | null>(null);

  const timerDisplayRef = useRef<HTMLSpanElement>(null);
  const articleBodyRef = useRef<HTMLDivElement>(null);
  const articleScrollRef = useRef<HTMLDivElement>(null);

  const me = room.players.find((p) => p.id === playerId);
  const isHost = Boolean(me?.isHost);
  const isFinished = me?.finishedAtMs !== null && me?.finishedAtMs !== undefined;
  const hasGaveUp = Boolean(me?.gaveUp);
  const canGoBack =
    room.settings.allowBack &&
    !isFinished &&
    !hasGaveUp &&
    (me?.path.length || 0) >= 2 &&
    !articleLoading;

  const standings = useMemo(() => sortStandings(room.players), [room.players]);

  // High-precision 60Hz DOM timer without triggering React re-renders
  useEffect(() => {
    if (!room.raceStartedAt) return;
    let rafId = 0;
    let lastWholeRemaining: number | null = null;

    const tick = () => {
      const serverNow = Date.now() + clockOffsetMs;
      const elapsed = isFinished && me?.finishedAtMs !== null
        ? me.finishedAtMs
        : Math.max(0, serverNow - room.raceStartedAt!);

      if (timerDisplayRef.current) {
        timerDisplayRef.current.textContent = formatDurationMs(elapsed);
      }

      if (room.raceEndsAt) {
        const remSec = Math.max(0, Math.ceil((room.raceEndsAt - serverNow) / 1000));
        if (remSec !== lastWholeRemaining) {
          lastWholeRemaining = remSec;
          setRemainingBannerSec(remSec);
        }
      } else if (lastWholeRemaining !== null) {
        lastWholeRemaining = null;
        setRemainingBannerSec(null);
      }

      if (room.phase === 'RACING') {
        rafId = requestAnimationFrame(tick);
      }
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [room.raceStartedAt, room.raceEndsAt, room.phase, clockOffsetMs, isFinished, me?.finishedAtMs]);

  // Safely render sanitized Wikipedia article DOM nodes and scroll to top on article change
  useEffect(() => {
    if (!articleBodyRef.current || !article) return;
    renderSafeArticleIntoContainer(articleBodyRef.current, article.html);
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, [article]);

  const handleArticleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const anchor = (e.target as HTMLElement).closest('a[data-wiki-title]');
    if (!anchor) return;
    e.preventDefault();
    if (isFinished || hasGaveUp || articleLoading) return;
    const title = anchor.getAttribute('data-wiki-title');
    if (title) {
      onNavigate(title, false);
    }
  };

  const toggleMute = () => {
    const next = !muted;
    setMuted(next);
    setSoundMuted(next);
  };

  const graceActive = Boolean(room.graceStartedAt && room.firstFinisherName);
  const urgentCountdown = remainingBannerSec !== null && remainingBannerSec <= 20;

  return (
    <div className="min-h-screen flex flex-col bg-[#F8F6F1] text-[#18181B]">
      {/* Compact Sticky Race Chronograph HUD */}
      <header className="sticky top-0 z-30 bg-white border-b border-[#DDD8CE]">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-3 sm:gap-6">
          {/* Left: Back & Target Button */}
          <div className="flex items-center gap-2 sm:gap-3 min-w-0">
            <button
              type="button"
              disabled={!canGoBack}
              onClick={() => onNavigate('', true)}
              title={
                room.settings.allowBack
                  ? 'Go back to previous article'
                  : 'Back button disabled by host'
              }
              aria-label="Previous article"
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold rounded-md border border-[#D6D0C4] text-[#18181B] hover:border-[#1D4ED8] hover:text-[#1D4ED8] disabled:opacity-35 transition-colors whitespace-nowrap shrink-0"
            >
              <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">Back</span>
            </button>

            <button
              type="button"
              onClick={() => setShowTargetModal(true)}
              className="flex items-center gap-2 min-w-0 text-left px-2.5 py-1.5 rounded-md hover:bg-[#F3F0E8] transition-colors"
            >
              <span className="text-xs text-[#78716C] hidden md:inline shrink-0">Target:</span>
              <span className="font-display text-sm sm:text-base font-semibold text-[#1D4ED8] truncate max-w-[140px] sm:max-w-[240px]">
                {room.settings.targetTitle}
              </span>
              <Info className="w-3.5 h-3.5 text-[#78716C] shrink-0" aria-hidden="true" />
            </button>
          </div>

          {/* Center: Precision Server-Synced Chronograph */}
          <div className="flex items-center gap-3 sm:gap-5 shrink-0">
            <div className="text-center">
              <span
                ref={timerDisplayRef}
                data-testid="race-timer"
                className={`font-mono tabular-nums text-xl sm:text-2xl font-bold tracking-tight block leading-none ${
                  isFinished
                    ? 'text-[#15803D]'
                    : urgentCountdown
                    ? 'text-[#DC2626]'
                    : 'text-[#18181B]'
                }`}
              >
                00:00.00
              </span>
              {remainingBannerSec !== null && (
                <span
                  className={`text-[11px] font-mono tabular-nums block mt-0.5 ${
                    urgentCountdown ? 'text-[#DC2626] font-semibold' : 'text-[#78716C]'
                  }`}
                >
                  {graceActive
                    ? `Grace ${remainingBannerSec}s`
                    : `${formatDurationMs(remainingBannerSec * 1000, false)} left`}
                </span>
              )}
            </div>

            <div className="hidden sm:block h-7 w-px bg-[#E5E0D5]" aria-hidden="true" />

            <div className="hidden sm:block text-left">
              <div
                data-testid="click-counter"
                className="font-mono tabular-nums text-base font-bold text-[#18181B] leading-none"
              >
                {me?.clicks ?? 0}
              </div>
              <div className="text-[11px] text-[#78716C] mt-0.5">
                {(me?.clicks ?? 0) === 1 ? 'click' : 'clicks'}
              </div>
            </div>
          </div>

          {/* Right: Mobile Standings Toggle, Mute, Forfeit/End */}
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setMobileRailOpen((v) => !v)}
              aria-label="Toggle live race standings"
              className="lg:hidden inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold border border-[#D6D0C4] rounded-md text-[#18181B] whitespace-nowrap shrink-0"
            >
              <Users className="w-3.5 h-3.5" aria-hidden="true" />
              <span className="font-mono tabular-nums">{room.players.length}</span>
            </button>

            <button
              type="button"
              onClick={toggleMute}
              aria-label={muted ? 'Unmute sound effects' : 'Mute sound effects'}
              className="p-2 text-[#57534E] hover:text-[#18181B] rounded-md hover:bg-[#F3F0E8] transition-colors shrink-0"
            >
              {muted ? (
                <VolumeX className="w-4 h-4" aria-hidden="true" />
              ) : (
                <Volume2 className="w-4 h-4" aria-hidden="true" />
              )}
            </button>

            {isHost ? (
              <button
                type="button"
                onClick={onEndRaceEarly}
                className="px-3 py-1.5 text-xs font-semibold text-[#B91C1C] border border-[#FECACA] bg-[#FEF2F2] hover:bg-[#FEE2E2] rounded-md transition-colors whitespace-nowrap shrink-0"
              >
                End Race
              </button>
            ) : (
              !isFinished &&
              !hasGaveUp && (
                <button
                  type="button"
                  onClick={onGiveUp}
                  className="px-3 py-1.5 text-xs font-semibold text-[#57534E] border border-[#D6D0C4] hover:border-[#B91C1C] hover:text-[#B91C1C] rounded-md transition-colors whitespace-nowrap shrink-0"
                >
                  Forfeit
                </button>
              )
            )}
          </div>
        </div>
      </header>

      {/* Grace Period Alert Strip */}
      {graceActive && (
        <div
          role="status"
          className="bg-[#FEF3C7] border-b border-[#FDE68A] px-4 py-2 text-center text-xs sm:text-sm font-medium text-[#92400E]"
        >
          {room.firstFinisherName} reached {room.settings.targetTitle} first! Remaining racers have{' '}
          <span className="font-mono tabular-nums font-bold">{remainingBannerSec ?? 0}s</span> to
          finish.
        </div>
      )}

      {/* Main Split Workspace: Article Reader + Live Standings Rail */}
      <div className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-6 grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Wikipedia Reading Column */}
        <main className="lg:col-span-8 xl:col-span-9 min-w-0">
          {isFinished && me && (
            <div
              role="status"
              className="mb-5 bg-[#F0FDF4] border border-[#BBF7D0] rounded-xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
            >
              <div>
                <div className="flex items-center gap-2 text-[#15803D] font-semibold text-base">
                  <Flag className="w-4 h-4" aria-hidden="true" />
                  <span>
                    Finished {formatPlacement(me.placement)} — Reached {room.settings.targetTitle}
                  </span>
                </div>
                <p className="text-xs text-[#166534] mt-1">
                  Final split: <span className="font-mono tabular-nums font-semibold">{formatDurationMs(me.finishedAtMs || 0)}</span> ·{' '}
                  <span className="font-mono tabular-nums font-semibold">{me.clicks}</span> clicks. Watching remaining racers finish…
                </p>
              </div>
            </div>
          )}

          {hasGaveUp && !isFinished && (
            <div
              role="status"
              className="mb-5 bg-[#FAF8F4] border border-[#D6D0C4] rounded-xl p-5 text-sm text-[#57534E]"
            >
              You forfeited this round. Waiting for the remaining racers to finish.
            </div>
          )}

          {navError && (
            <div
              role="alert"
              className="mb-4 text-sm text-[#B91C1C] bg-[#FEF2F2] border border-[#FECACA] rounded-lg px-4 py-2.5"
            >
              {navError}
            </div>
          )}

          {/* Path Breadcrumb Strip */}
          {me && me.path.length > 0 && (
            <nav
              aria-label="Your Wikipedia path"
              className="mb-4 text-xs text-[#57534E] flex items-center gap-1.5 overflow-x-auto pb-1 whitespace-nowrap"
            >
              <span className="font-semibold text-[#18181B] shrink-0">Path:</span>
              {me.path.slice(-6).map((step, idx, arr) => (
                <span key={`${step.title}-${idx}`} className="inline-flex items-center gap-1.5 shrink-0">
                  <span className={idx === arr.length - 1 ? 'font-semibold text-[#1D4ED8]' : ''}>
                    {step.title}
                  </span>
                  {idx < arr.length - 1 && (
                    <ArrowRight className="w-3 h-3 text-[#A8A29E]" aria-hidden="true" />
                  )}
                </span>
              ))}
            </nav>
          )}

          {/* Sanitized Wikipedia Article Surface */}
          <article
            ref={articleScrollRef}
            className="bg-white border border-[#E5E0D5] rounded-xl p-6 sm:p-9 shadow-xs relative min-h-[60vh]"
          >
            {articleLoading && (
              <div className="absolute inset-0 z-10 bg-white/75 rounded-xl flex items-start justify-center pt-20">
                <div className="inline-flex items-center gap-2.5 px-4 py-2 bg-[#18181B] text-white text-xs font-semibold rounded-lg shadow-md">
                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                  <span>Loading article…</span>
                </div>
              </div>
            )}

            {article ? (
              <>
                <div className="border-b border-[#E5E0D5] pb-4 mb-6 flex flex-wrap items-baseline justify-between gap-2">
                  <h1
                    data-testid="article-title"
                    className="font-display text-3xl sm:text-4xl font-semibold text-[#18181B] leading-tight"
                  >
                    {article.title}
                  </h1>
                  <span className="text-xs text-[#78716C] font-mono tabular-nums">
                    {article.links.length} clickable links
                  </span>
                </div>

                <div
                  ref={articleBodyRef}
                  onClick={handleArticleClick}
                  className="wiki-article-body max-w-3xl"
                />
              </>
            ) : (
              <div className="py-20 text-center text-sm text-[#78716C]">
                <Loader2 className="w-5 h-5 animate-spin mx-auto mb-3 text-[#1D4ED8]" aria-hidden="true" />
                Loading start article…
              </div>
            )}
          </article>
        </main>

        {/* Live 4-6 Player Race Standings & Hop Feed Rail */}
        <aside
          aria-label="Live race standings"
          className={`lg:col-span-4 xl:col-span-3 space-y-5 lg:sticky lg:top-20 ${
            mobileRailOpen ? 'block' : 'hidden lg:block'
          }`}
        >
          <div className="bg-white border border-[#E5E0D5] rounded-xl p-5">
            <div className="flex items-baseline justify-between mb-3">
              <h2 className="font-display text-base font-semibold text-[#18181B]">
                Live Standings
              </h2>
              <span className="text-xs font-mono tabular-nums text-[#78716C]">
                {room.players.filter((p) => p.finishedAtMs !== null).length}/{room.players.length}{' '}
                finished
              </span>
            </div>

            <ul className="divide-y divide-[#EFECE4]" data-testid="live-standings">
              {standings.map((player) => {
                const isMe = player.id === playerId;
                return (
                  <li key={player.id} className="py-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className="w-2.5 h-2.5 rounded-xs shrink-0"
                          style={{ backgroundColor: player.color }}
                          aria-hidden="true"
                        />
                        <span className="text-sm font-semibold text-[#18181B] truncate">
                          {player.name}
                          {isMe && <span className="text-[#78716C] font-normal"> (You)</span>}
                        </span>
                      </div>

                      <span className="text-xs font-mono tabular-nums text-[#57534E] shrink-0">
                        {player.clicks} {player.clicks === 1 ? 'click' : 'clicks'}
                      </span>
                    </div>

                    <div className="mt-1 pl-4.5 flex items-center justify-between gap-2 text-xs">
                      <span
                        title={player.currentTitle}
                        className="text-[#57534E] truncate"
                      >
                        {player.currentTitle}
                      </span>

                      {player.finishedAtMs !== null ? (
                        <span className="font-mono tabular-nums font-semibold text-[#15803D] shrink-0">
                          {formatPlacement(player.placement)} · {formatDurationMs(player.finishedAtMs)}
                        </span>
                      ) : player.gaveUp ? (
                        <span className="text-[#78716C] shrink-0">Forfeited</span>
                      ) : !player.connected ? (
                        <span className="text-[#78716C] shrink-0">Offline</span>
                      ) : (
                        <span className="text-[#1D4ED8] font-medium shrink-0">Racing</span>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>

          {/* Live Hop Feed */}
          <div className="bg-white border border-[#E5E0D5] rounded-xl p-5">
            <h2 className="font-display text-base font-semibold text-[#18181B] mb-3">
              Race Feed
            </h2>
            <ul className="space-y-2 max-h-56 overflow-y-auto pr-1 text-xs">
              {[...room.feed].reverse().slice(0, 14).map((ev) => (
                <li
                  key={ev.id}
                  className={`leading-relaxed ${
                    ev.type === 'finish'
                      ? 'font-semibold text-[#15803D]'
                      : 'text-[#57534E]'
                  }`}
                >
                  {ev.message}
                </li>
              ))}
            </ul>
          </div>
        </aside>
      </div>

      {/* Target Article Clue Modal */}
      {showTargetModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Target article clue"
          className="fixed inset-0 z-50 bg-[#18181B]/60 flex items-center justify-center p-4"
          onClick={() => setShowTargetModal(false)}
        >
          <div
            className="bg-white border border-[#E5E0D5] rounded-xl max-w-md w-full p-6 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="text-xs font-semibold text-[#1D4ED8]">Target Article</p>
                <h2 className="font-display text-2xl font-semibold text-[#18181B] mt-1">
                  {room.settings.targetTitle}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setShowTargetModal(false)}
                aria-label="Close target clue"
                className="p-1 text-[#78716C] hover:text-[#18181B] rounded"
              >
                <X className="w-5 h-5" aria-hidden="true" />
              </button>
            </div>

            <p className="text-sm text-[#57534E] leading-relaxed mt-4">
              {room.targetSummary ||
                `Navigate through blue Wikipedia links until you land on "${room.settings.targetTitle}".`}
            </p>

            <div className="mt-6 flex justify-end">
              <button
                type="button"
                onClick={() => setShowTargetModal(false)}
                className="px-4 py-2 text-sm font-semibold bg-[#18181B] text-white rounded-lg hover:bg-[#27272A]"
              >
                Back to Race
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
