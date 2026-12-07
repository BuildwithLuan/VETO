import type { GameState } from '../sim/game';

export type SoundEffect = 'announce' | 'catch' | 'falseAlarm' | 'crash';

export interface AudioOptions {
  keyboardTarget?: EventTarget;
  createContext?: () => AudioContext | undefined;
}

export interface GameAudio {
  readonly muted: boolean;
  /** Call synchronously from every player input gesture, including gamepad presses. */
  unlock(): void;
  setMuted(muted: boolean): void;
  play(effect: SoundEffect): void;
  /** Compare consecutive simulation steps from the same round, once per transition. */
  update(previous: GameState, current: GameState): void;
  dispose(): void;
}

interface Note {
  type: OscillatorType;
  frequency: number;
  endFrequency: number;
  offset: number;
  duration: number;
  volume: number;
}

const sounds: Record<SoundEffect, readonly Note[]> = {
  announce: [{ type: 'sine', frequency: 880, endFrequency: 880, offset: 0, duration: 0.06, volume: 0.09 }],
  catch: [
    { type: 'sine', frequency: 660, endFrequency: 660, offset: 0, duration: 0.12, volume: 0.09 },
    { type: 'sine', frequency: 990, endFrequency: 990, offset: 0.08, duration: 0.18, volume: 0.08 },
  ],
  falseAlarm: [{ type: 'sawtooth', frequency: 180, endFrequency: 120, offset: 0, duration: 0.22, volume: 0.045 }],
  crash: [{ type: 'triangle', frequency: 140, endFrequency: 45, offset: 0, duration: 0.32, volume: 0.12 }],
};

function defaultContext(): AudioContext | undefined {
  const scope = globalThis as typeof globalThis & { webkitAudioContext?: typeof AudioContext };
  const Constructor = scope.AudioContext ?? scope.webkitAudioContext;
  return Constructor ? new Constructor() : undefined;
}

function quietly(action: () => void): void {
  try { action(); } catch { /* Audio must never interrupt the game. */ }
}

function closeContext(context: AudioContext): void {
  quietly(() => { void context.close().catch(() => {}); });
}

export function createAudio(options: AudioOptions = {}): GameAudio {
  const target = options.keyboardTarget ?? (typeof window === 'undefined' ? undefined : window);
  const createContext = options.createContext ?? defaultContext;
  let context: AudioContext | undefined;
  let master: GainNode | undefined;
  let muted = false;
  let disposed = false;
  const active = new Set<{ oscillator: OscillatorNode; gain: GainNode }>();

  function release(voice: { oscillator: OscillatorNode; gain: GainNode }): void {
    if (!active.delete(voice)) return;
    voice.oscillator.onended = null;
    quietly(() => voice.oscillator.disconnect());
    quietly(() => voice.gain.disconnect());
  }

  function unlock(): void {
    if (disposed) return;
    if (context?.state === 'closed') {
      for (const voice of active) release(voice);
      if (master) quietly(() => master?.disconnect());
      context = undefined;
      master = undefined;
    }
    if (!context) {
      let candidate: AudioContext | undefined;
      try {
        candidate = createContext();
        if (!candidate) return;
        const gain = candidate.createGain();
        gain.gain.value = muted ? 0 : 1;
        gain.connect(candidate.destination);
        context = candidate;
        master = gain;
      } catch {
        if (candidate) closeContext(candidate);
        return;
      }
    }
    if (context.state === 'suspended') quietly(() => { void context?.resume().catch(() => {}); });
  }

  function setMuted(value: boolean): void {
    if (disposed) return;
    muted = value;
    if (context && master) quietly(() => master?.gain.setValueAtTime(muted ? 0 : 1, context?.currentTime ?? 0));
  }

  function play(effect: SoundEffect): void {
    if (disposed || muted || !context || !master || context.state !== 'running') return;
    const audioContext = context;
    const output = master;
    for (const note of sounds[effect]) {
      let oscillator: OscillatorNode | undefined;
      let gain: GainNode | undefined;
      try {
        oscillator = audioContext.createOscillator();
        gain = audioContext.createGain();
        const voice = { oscillator, gain };
        active.add(voice);
        oscillator.onended = () => release(voice);
        const start = audioContext.currentTime + note.offset;
        const end = start + note.duration;
        oscillator.type = note.type;
        oscillator.frequency.setValueAtTime(note.frequency, start);
        oscillator.frequency.exponentialRampToValueAtTime(note.endFrequency, end);
        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.exponentialRampToValueAtTime(note.volume, start + 0.005);
        gain.gain.exponentialRampToValueAtTime(0.0001, end);
        oscillator.connect(gain);
        gain.connect(output);
        oscillator.start(start);
        oscillator.stop(end);
      } catch {
        const voice = [...active].find(item => item.oscillator === oscillator);
        if (voice) {
          quietly(() => voice.oscillator.stop());
          release(voice);
        } else {
          if (oscillator) quietly(() => oscillator?.disconnect());
          if (gain) quietly(() => gain?.disconnect());
        }
      }
    }
  }

  function onKeyDown(raw: Event): void {
    const event = raw as KeyboardEvent;
    if (event.key?.toLowerCase() !== 'm') return;
    event.preventDefault();
    if (event.repeat) return;
    unlock();
    setMuted(!muted);
  }
  target?.addEventListener('keydown', onKeyDown);

  return {
    get muted() { return muted; },
    unlock,
    setMuted,
    play,
    update(previous, current) {
      if (current.tick < previous.tick) return;
      if (current.announcement && current.announcement.beat !== previous.announcement?.beat) play('announce');
      const catches = Math.max(0, current.caught - previous.caught);
      const crashed = current.recoveryUntilTick > previous.recoveryUntilTick
        || current.badMoves - previous.badMoves > catches;
      if (catches) play('catch');
      if (current.falseAlarms > previous.falseAlarms) play('falseAlarm');
      if (crashed) play('crash');
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      target?.removeEventListener('keydown', onKeyDown);
      for (const voice of active) {
        quietly(() => voice.oscillator.stop());
        release(voice);
      }
      if (master) quietly(() => master?.disconnect());
      if (context && context.state !== 'closed') closeContext(context);
      master = undefined;
      context = undefined;
    },
  };
}