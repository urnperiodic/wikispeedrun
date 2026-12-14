import { useMemo, useState, type FormEvent } from 'react';
import { ArrowRight, LogOut, RotateCcw, Send, Shuffle, Trophy } from 'lucide-react';
import type { RoomState } from '../shared/types';
import {
  formatDurationMs,
  formatPlacement,
  sortStandings,
} from '../shared/gameLogic';

interface ResultsViewProps {
  room: RoomState;
  playerId: string;
  onRematch: (randomize: boolean) => void;
  onLeave: () => void;
  onSendChat: (text: string) => void;
}

export function ResultsView({
  room,
  playerId,
  onRematch,
  onLeave,
  onSendChat,
}: ResultsViewProps) {
  const [chatInput, setChatInput] = useState('');
  const standings = useMemo(() => sortStandings(room.players), [room.players]);
  const winner = standings.find((p) => p.finishedAtMs !== null) || null;
  const me = room.players.find((p) => p.id === playerId);
  const isHost = Boolean(me?.isHost);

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

          <div className="text-xs sm:text-sm text-[#57534E] whitespace-nowrap shrink-0">
            <span className="hidden sm:inline">Room </span>
            <span className="font-mono font-semibold text-[#18181B]">{room.code}</span> ·{' '}
            <span className="hidden sm:inline">Round {room.roundNumber} Complete</span>
            <span className="sm:hidden">R{room.roundNumber}</span>
          </div>

          <button
            type="button"
            onClick={onLeave}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium text-[#57534E] hover:text-[#18181B] border border-[#D6D0C4] rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <LogOut className="w-4 h-4" aria-hidden="true" />
            <span>Leave</span>
          </button>
        </div>
      </header>

      <main className="flex-1 max-w-6xl w-full mx-auto px-6 py-8 lg:py-10 space-y-8">
        {/* Editorial Victory Header */}
        <section className="bg-white border border-[#E5E0D5] rounded-xl p-6 sm:p-8 flex flex-col lg:flex-row lg:items-center justify-between gap-6">
          <div>
            <p className="text-xs font-semibold text-[#57534E] mb-2">
              Final Results · Round {room.roundNumber}
            </p>
            <h1 className="font-display text-3xl sm:text-4xl font-semibold text-[#18181B] leading-tight">
              {winner
                ? `${winner.name} wins the sprint`
                : room.endReason === 'host_ended'
                ? 'Race ended by host'
                : 'Time expired — no finishers'}
            </h1>
            <div className="mt-3 flex flex-wrap items-center gap-2 text-sm text-[#57534E]">
              <span className="font-medium text-[#18181B]">{room.settings.startTitle}</span>
              <ArrowRight className="w-4 h-4 text-[#78716C]" aria-hidden="true" />
              <span className="font-semibold text-[#1D4ED8]">{room.settings.targetTitle}</span>
              {winner && winner.finishedAtMs !== null && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums text-[#15803D] font-semibold">
                    {formatDurationMs(winner.finishedAtMs)} ({winner.clicks}{' '}
                    {winner.clicks === 1 ? 'click' : 'clicks'})
                  </span>
                </>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 shrink-0">
            {isHost ? (
              <>
                <button
                  type="button"
                  onClick={() => onRematch(false)}
                  className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-semibold text-[#18181B] bg-[#F3F0E8] hover:bg-[#E5E0D5] rounded-lg transition-colors whitespace-nowrap shrink-0"
                >
                  <RotateCcw className="w-4 h-4" aria-hidden="true" />
                  <span>Back to Lobby</span>
                </button>
                <button
                  type="button"
                  onClick={() => onRematch(true)}
                  data-start="true"
                  className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg transition-colors whitespace-nowrap shrink-0"
                >
                  <Shuffle className="w-4 h-4" aria-hidden="true" />
                  <span>Next Round (New Route)</span>
                </button>
              </>
            ) : (
              <p className="text-sm text-[#57534E]">
                Waiting for the host to start Round {room.roundNumber + 1}…
              </p>
            )}
          </div>
        </section>

        {/* Final Standings Table */}
        <section className="bg-white border border-[#E5E0D5] rounded-xl overflow-hidden">
          <div className="px-6 py-4 border-b border-[#EFECE4] flex items-center justify-between">
            <h2 className="font-display text-lg font-semibold text-[#18181B]">
              Official Standings
            </h2>
            <span className="text-xs font-mono tabular-nums text-[#78716C]">
              {standings.filter((p) => p.finishedAtMs !== null).length} of {standings.length}{' '}
              finished
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-[#EFECE4] bg-[#FAF8F4] text-xs text-[#57534E]">
                  <th className="py-3 px-4 sm:px-6 font-semibold whitespace-nowrap">Rank</th>
                  <th className="py-3 px-3 sm:px-4 font-semibold whitespace-nowrap">Racer</th>
                  <th className="py-3 px-3 sm:px-4 font-semibold whitespace-nowrap">Time</th>
                  <th className="py-3 px-3 sm:px-4 font-semibold whitespace-nowrap">Clicks</th>
                  <th className="hidden sm:table-cell py-3 px-4 font-semibold whitespace-nowrap">Pace</th>
                  <th className="hidden md:table-cell py-3 px-6 font-semibold whitespace-nowrap">Last Article</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EFECE4]">
                {standings.map((player, idx) => {
                  const finished = player.finishedAtMs !== null;
                  const paceSec =
                    finished && player.clicks > 0
                      ? `${(player.finishedAtMs! / 1000 / player.clicks).toFixed(1)}s / click`
                      : '—';

                  return (
                    <tr key={player.id} className={player.id === playerId ? 'bg-[#EFF6FF]/35' : ''}>
                      <td className="py-3.5 px-4 sm:px-6 font-mono tabular-nums font-semibold whitespace-nowrap">
                        {finished ? (
                          <span className="inline-flex items-center gap-1.5 text-[#18181B]">
                            {idx === 0 && (
                              <Trophy className="w-4 h-4 text-[#B45309]" aria-hidden="true" />
                            )}
                            {formatPlacement(player.placement ?? idx + 1)}
                          </span>
                        ) : (
                          <span className="text-[#78716C]">DNF</span>
                        )}
                      </td>
                      <td className="py-3.5 px-3 sm:px-4 whitespace-nowrap">
                        <div className="flex items-center gap-2">
                          <span
                            className="w-2.5 h-2.5 rounded-xs shrink-0"
                            style={{ backgroundColor: player.color }}
                            aria-hidden="true"
                          />
                          <span className="font-semibold text-[#18181B]">
                            {player.name}
                            {player.id === playerId && (
                              <span className="text-[#78716C] font-normal"> (You)</span>
                            )}
                          </span>
                        </div>
                      </td>
                      <td className="py-3.5 px-3 sm:px-4 font-mono tabular-nums font-semibold whitespace-nowrap">
                        {finished ? (
                          <span className="text-[#15803D]">
                            {formatDurationMs(player.finishedAtMs!)}
                          </span>
                        ) : (
                          <span className="text-[#78716C] font-normal">
                            {player.gaveUp
                              ? 'Forfeited'
                              : room.endReason === 'host_ended'
                              ? 'Ended'
                              : 'Time up'}
                          </span>
                        )}
                      </td>
                      <td className="py-3.5 px-3 sm:px-4 font-mono tabular-nums text-[#18181B] whitespace-nowrap">
                        {player.clicks}
                      </td>
                      <td className="hidden sm:table-cell py-3.5 px-4 font-mono tabular-nums text-[#57534E] whitespace-nowrap">
                        {paceSec}
                      </td>
                      <td className="hidden md:table-cell py-3.5 px-6 text-[#57534E] max-w-[240px] truncate">
                        {player.currentTitle}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>

        {/* Path Comparison & Post-Race Chat */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          <section className="lg:col-span-8 bg-white border border-[#E5E0D5] rounded-xl p-6">
            <h2 className="font-display text-lg font-semibold text-[#18181B] mb-4">
              Wikipedia Path Breakdown
            </h2>

            <div className="space-y-6 divide-y divide-[#EFECE4]">
              {standings.map((player) => (
                <div key={player.id} className="pt-5 first:pt-0">
                  <div className="flex items-center justify-between gap-2 mb-2.5">
                    <div className="flex items-center gap-2">
                      <span
                        className="w-2.5 h-2.5 rounded-xs shrink-0"
                        style={{ backgroundColor: player.color }}
                        aria-hidden="true"
                      />
                      <span className="text-sm font-semibold text-[#18181B]">{player.name}</span>
                    </div>
                    <span className="text-xs font-mono tabular-nums text-[#57534E]">
                      {player.finishedAtMs !== null
                        ? `${formatDurationMs(player.finishedAtMs)} · ${player.clicks} ${
                            player.clicks === 1 ? 'click' : 'clicks'
                          }`
                        : `${player.clicks} ${player.clicks === 1 ? 'click' : 'clicks'} · DNF`}
                    </span>
                  </div>

                  <ol className="flex flex-wrap items-center gap-y-2 gap-x-1.5 text-xs text-[#27272A]">
                    {player.path.map((step, i) => (
                      <li key={`${player.id}-${i}`} className="inline-flex items-center gap-1.5">
                        <span
                          className={
                            i === player.path.length - 1 && player.finishedAtMs !== null
                              ? 'font-semibold text-[#15803D]'
                              : step.isBack
                              ? 'text-[#78716C] italic'
                              : 'font-medium text-[#18181B]'
                          }
                        >
                          {step.title}
                        </span>
                        {i > 0 && (
                          <span className="font-mono tabular-nums text-[11px] text-[#78716C]">
                            ({formatDurationMs(step.elapsedMs, false)})
                          </span>
                        )}
                        {i < player.path.length - 1 && (
                          <ArrowRight className="w-3 h-3 text-[#A8A29E]" aria-hidden="true" />
                        )}
                      </li>
                    ))}
                  </ol>
                </div>
              ))}
            </div>
          </section>

          <aside className="lg:col-span-4 bg-white border border-[#E5E0D5] rounded-xl p-6">
            <h2 className="font-display text-lg font-semibold text-[#18181B] mb-3">
              Post-Race Chat
            </h2>

            <div className="h-52 overflow-y-auto space-y-2.5 pr-1 mb-3 text-sm">
              {room.chat.length === 0 ? (
                <p className="text-xs text-[#A8A29E]">
                  Compare shortcuts or call for a rematch!
                </p>
              ) : (
                room.chat.map((msg) => (
                  <div key={msg.id} className="leading-snug break-words">
                    <span className="font-semibold mr-1.5" style={{ color: msg.playerColor }}>
                      {msg.playerName}:
                    </span>
                    <span className="text-[#27272A]">{msg.text}</span>
                  </div>
                ))
              )}
            </div>

            <form onSubmit={handleChatSubmit} className="flex items-center gap-2">
              <label htmlFor="results-chat-input" className="sr-only">
                Send a post-race message
              </label>
              <input
                id="results-chat-input"
                type="text"
                maxLength={240}
                value={chatInput}
                onChange={(e) => setChatInput(e.target.value)}
                placeholder="React to the finish…"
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
          </aside>
        </div>
      </main>
    </div>
  );
}
