import { useEffect, useRef, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { playCountdownTick } from '../client/sound';

interface CountdownOverlayProps {
  countdownEndsAt: number;
  clockOffsetMs: number;
  startTitle: string;
  targetTitle: string;
  targetSummary: string;
}

export function CountdownOverlay({
  countdownEndsAt,
  clockOffsetMs,
  startTitle,
  targetTitle,
  targetSummary,
}: CountdownOverlayProps) {
  const [remainingMs, setRemainingMs] = useState(() =>
    Math.max(0, countdownEndsAt - (Date.now() + clockOffsetMs))
  );
  const lastSpokenStep = useRef<number | null>(null);

  useEffect(() => {
    let rafId = 0;
    const tick = () => {
      const serverNow = Date.now() + clockOffsetMs;
      const rem = Math.max(0, countdownEndsAt - serverNow);
      setRemainingMs(rem);

      const step = Math.ceil(rem / 1000);
      if (step !== lastSpokenStep.current) {
        lastSpokenStep.current = step;
        if (step >= 1 && step <= 3) {
          playCountdownTick(false);
        } else if (step === 0) {
          playCountdownTick(true);
        }
      }

      if (rem > 0) {
        rafId = requestAnimationFrame(tick);
      }
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [countdownEndsAt, clockOffsetMs]);

  const countDisplay = remainingMs <= 250 ? 'GO' : String(Math.min(3, Math.ceil(remainingMs / 1000)));

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Race starting countdown"
      className="fixed inset-0 z-50 bg-[#18181B]/88 flex items-center justify-center p-6"
    >
      <div className="w-full max-w-xl bg-[#F8F6F1] border border-[#DDD8CE] rounded-xl p-8 sm:p-10 text-center shadow-2xl">
        <p className="text-xs font-semibold tracking-wider text-[#57534E]">
          Synchronized Start
        </p>

        <div
          className="font-mono tabular-nums text-7xl sm:text-8xl font-bold tracking-tight my-6 transition-transform duration-150"
          style={{ color: countDisplay === 'GO' ? '#15803D' : '#1D4ED8' }}
        >
          {countDisplay}
        </div>

        <div className="flex flex-col sm:flex-row items-center justify-center gap-3 py-4 border-y border-[#E5E0D5]">
          <span className="font-display text-lg sm:text-xl font-semibold text-[#18181B]">
            {startTitle}
          </span>
          <ArrowRight className="w-5 h-5 text-[#78716C] shrink-0" aria-hidden="true" />
          <span className="font-display text-lg sm:text-xl font-semibold text-[#1D4ED8]">
            {targetTitle}
          </span>
        </div>

        {targetSummary && (
          <p className="text-sm text-[#57534E] leading-relaxed mt-5 text-left">
            <span className="font-semibold text-[#18181B]">Target clue: </span>
            {targetSummary}
          </p>
        )}
      </div>
    </div>
  );
}
