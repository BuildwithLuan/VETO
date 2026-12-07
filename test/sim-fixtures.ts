import { createGame, defaultConfig, type GameConfig, type GameState } from '../src';
import { nextCommitMs } from '../src/sim/generator';

export function fixtureGame(seed: number, config: GameConfig = defaultConfig, lanes?: number[][]): GameState {
  const state = createGame(seed, config);
  let ms = config.beatMs.start;
  const field = state.field.map((_, beat) => {
    if (beat === 0) return [];
    const impactTick = Math.ceil(ms / config.tickMs);
    ms = nextCommitMs(ms, config);
    const occupied = lanes?.[beat] ?? (config.badShare.start === 1 ? [1] : []);
    return occupied.map(lane => ({ lane, beat, impactTick }));
  });
  return { ...state, field };
}