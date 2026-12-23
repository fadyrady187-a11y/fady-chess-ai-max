let audioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (!audioCtx) {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return null;
    audioCtx = new Ctx();
  }
  if (audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

function playTone(freq: number, endFreq: number, durationMs: number, volume = 0.06, type: OscillatorType = 'triangle') {
  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(Math.max(40, endFreq), ctx.currentTime + durationMs / 1000);
    gain.gain.setValueAtTime(volume, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + durationMs / 1000);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + durationMs / 1000 + 0.02);
  } catch {
    // Ignore audio errors on locked autoplay policies
  }
}

export const chessAudio = {
  move(enabled: boolean) {
    if (!enabled) return;
    playTone(210, 110, 70, 0.07, 'triangle');
  },
  capture(enabled: boolean) {
    if (!enabled) return;
    playTone(170, 68, 95, 0.1, 'sawtooth');
  },
  castle(enabled: boolean) {
    if (!enabled) return;
    playTone(200, 120, 65, 0.06, 'triangle');
    setTimeout(() => playTone(240, 130, 75, 0.06, 'triangle'), 90);
  },
  check(enabled: boolean) {
    if (!enabled) return;
    playTone(480, 340, 120, 0.07, 'sine');
  },
  gameOver(enabled: boolean) {
    if (!enabled) return;
    playTone(330, 330, 140, 0.06, 'sine');
    setTimeout(() => playTone(440, 440, 160, 0.06, 'sine'), 130);
    setTimeout(() => playTone(554, 554, 240, 0.06, 'sine'), 260);
  },
  correct(enabled: boolean) {
    if (!enabled) return;
    playTone(523, 523, 90, 0.06, 'sine');
    setTimeout(() => playTone(659, 659, 140, 0.06, 'sine'), 85);
  },
  wrong(enabled: boolean) {
    if (!enabled) return;
    playTone(200, 140, 140, 0.07, 'sawtooth');
  },
};
