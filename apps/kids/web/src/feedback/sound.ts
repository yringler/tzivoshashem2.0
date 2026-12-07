/**
 * Short synthesised sounds (design §6.2): a pop on tap, a two-note chime on save, a rising phrase for "I'm done".
 * Web Audio only, no files; soft volume; plus a short haptic buzz. Silent when muted or during the Shabbos lock.
 */
type Kind = 'pop' | 'chime' | 'done' | 'bump';

let ctx: AudioContext | null = null;
let enabled = true;

export function setSoundEnabled(on: boolean): void {
  enabled = on;
}

function audio(): AudioContext | null {
  if (ctx) return ctx;
  const AC = (globalThis as { AudioContext?: typeof AudioContext }).AudioContext;
  if (!AC) return null;
  try {
    ctx = new AC();
  } catch {
    ctx = null;
  }
  return ctx;
}

function tone(c: AudioContext, freq: number, start: number, dur: number, vol: number, type: OscillatorType = 'sine'): void {
  const o = c.createOscillator();
  const g = c.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, start);
  g.gain.setValueAtTime(0.0001, start);
  g.gain.exponentialRampToValueAtTime(vol, start + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
  o.connect(g).connect(c.destination);
  o.start(start);
  o.stop(start + dur + 0.02);
}

const NOTES: Record<Kind, [number, number, number][]> = {
  // [frequency, offset s, duration s]
  pop: [[660, 0, 0.08]],
  bump: [[220, 0, 0.1]],
  chime: [
    [784, 0, 0.18],
    [1047, 0.1, 0.25],
  ],
  done: [
    [523, 0, 0.16],
    [659, 0.12, 0.16],
    [784, 0.24, 0.16],
    [1047, 0.36, 0.4],
  ],
};

const BUZZ: Record<Kind, number> = { pop: 12, bump: 20, chime: 0, done: 20 };

export function play(kind: Kind): void {
  if (!enabled) return;
  const ms = BUZZ[kind];
  if (ms) {
    try {
      navigator.vibrate?.(ms);
    } catch {
      /* ignore */
    }
  }
  const c = audio();
  if (!c) return;
  if (c.state === 'suspended') void c.resume().catch(() => undefined);
  const t = c.currentTime;
  for (const [f, off, d] of NOTES[kind]) tone(c, f, t + off, d, kind === 'bump' ? 0.05 : 0.08, kind === 'bump' ? 'triangle' : 'sine');
}
