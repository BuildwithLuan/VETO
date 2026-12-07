import { describe, expect, it } from 'vitest';
import { createBot, createGame, defaultConfig, observe, step, type GameConfig, type GameState } from '../src';

function config(bad: number, decoy = 0): GameConfig {
  return { ...defaultConfig, badShare: { start: bad, end: bad }, decoyShare: { start: decoy, end: decoy } };
}

function advance(state: GameState, tick: number): GameState {
  while (state.tick < tick && !state.finished) state = step(state, []);
  return state;
}

describe('independent review regressions', () => {
  it('review-1: accepts only presses in the announcement window', () => {
    for (const [pressTick, caught] of [[23, 0], [24, 1], [107, 1], [108, 0]]) {
      let state = advance(createGame(1, config(1)), pressTick - 1);
      state = step(state, [{ tick: pressTick, kind: 'veto' }]);
      state = advance(state, 108);
      expect(state.caught, `press at tick ${pressTick}`).toBe(caught);
      expect(state.shields).toBe(caught ? 3 : 2);
    }
  });

  it('review-1: bots never issue a press on the commit tick', () => {
    const state = advance(createGame(1, config(1)), 107);
    expect(observe(state).announcement?.commitTick).toBe(108);
    expect(createBot('masher', 1)(observe(state))).toEqual([]);
  });
});