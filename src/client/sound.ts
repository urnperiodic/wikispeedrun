let audioCtx: AudioContext | null = null;
let muted = false;

try {
  muted = window.localStorage.getItem('wikisprint_muted') === '1';
} catch {
  muted = false;
}

function getAudioContext(): AudioContext | null {
  if (muted || typeof window === 'undefined') return null;
  const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!audioCtx) {
    audioCtx = new Ctor();
  }
  if (audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

export function isSoundMuted(): boolean {
  return muted;
}

export function setSoundMuted(next: boolean): void {
  muted = next;
  try {
    window.localStorage.setItem('wikisprint_muted', next ? '1' : '0');
  } catch {
    // Ignore storage errors
  }
}

function playTone(freq: number, durationSec: number, type: OscillatorType = 'sine', gainPeak = 0.08, delaySec = 0) {
  const ctx = getAudioContext();
  if (!ctx) return;
  try {
    const start = ctx.currentTime + delaySec;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, start);
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(gainPeak, start + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + durationSec);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(start);
    osc.stop(start + durationSec + 0.02);
  } catch {
    // Ignore Web Audio errors in headless environments
  }
}

export function playCountdownTick(isGo = false): void {
  if (isGo) {
    playTone(880, 0.28, 'triangle', 0.11);
    playTone(1174.66, 0.34, 'sine', 0.08, 0.05);
  } else {
    playTone(523.25, 0.14, 'triangle', 0.08);
  }
}

export function playHopSound(): void {
  playTone(620, 0.06, 'sine', 0.05);
}

export function playVictoryChime(): void {
  playTone(523.25, 0.22, 'triangle', 0.1, 0);
  playTone(659.25, 0.22, 'triangle', 0.1, 0.1);
  playTone(783.99, 0.26, 'triangle', 0.1, 0.2);
  playTone(1046.5, 0.45, 'sine', 0.11, 0.3);
}
