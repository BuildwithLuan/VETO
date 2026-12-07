import { createGame, step, type GameState, type Input } from '../sim/game';
import type { GameConfig } from '../sim/config';

export interface CatchReplay {
  readonly frames: readonly GameState[];
  readonly points: number;
  readonly commitTick: number;
}

/** Re-simulate the log; ties go to the earliest catch. */
export function bestCatch(seed: number, inputs: readonly Input[], config?: GameConfig): CatchReplay | null {
  const byTick = new Map<number, Input[]>();
  for (const input of inputs) {
    const entries = byTick.get(input.tick) ?? [];
    entries.push(input);
    byTick.set(input.tick, entries);
  }
  const initial = createGame(seed, config);
  let state = step({ ...initial, tick: -1 }, byTick.get(0) ?? []);
  const frames = [state];
  let best: { start: number; commit: number; points: number } | null = null;
  while (!state.finished) {
    const previous = state;
    state = step(previous, byTick.get(previous.tick + 1) ?? []);
    frames.push(state);
    if (state.caught > previous.caught && previous.announcement) {
      const points = state.score - previous.score;
      if (!best || points > best.points) best = { start: previous.announcement.startTick, commit: state.tick, points };
    }
  }
  if (!best) return null;
  const end = Math.min(frames.length - 1, best.commit + Math.ceil(700 / initial.config.tickMs));
  return { frames: frames.slice(best.start, end + 1), points: best.points, commitTick: best.commit };
}