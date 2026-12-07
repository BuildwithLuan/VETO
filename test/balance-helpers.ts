import { expect } from 'vitest';
import { createBot, createGame, observe, step, type BotKind, type GameConfig } from '../src';

export function scores(kind: BotKind, config: GameConfig): number[] {
  return Array.from({ length: 200 }, (_, seed) => {
    let state = createGame(seed, config);
    const bot = createBot(kind, seed ^ 0x9e3779b9);
    while (!state.finished) state = step(state, bot(observe(state)));
    return state.score;
  });
}

export function mean(values: number[]): number {
  return values.reduce((total, value) => total + value, 0) / values.length;
}

export function assertMasherBalance(careful: number[], masher: number[]): void {
  expect(careful.length).toBeGreaterThan(0);
  expect(masher).toHaveLength(careful.length);
  expect(mean(careful)).toBeGreaterThan(mean(masher));
  expect(mean(masher)).toBeLessThan(0.6 * mean(careful));
  expect(careful.filter((score, seed) => score > masher[seed]).length / careful.length).toBeGreaterThanOrEqual(0.97);
}