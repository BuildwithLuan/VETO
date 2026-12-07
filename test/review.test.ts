import { describe, expect, it } from 'vitest';
import { createBot, createGame, defaultConfig, observe, step, type GameConfig, type GameState } from '../src';
import { assertMasherBalance, mean, scores } from './balance-helpers';

function config(bad: number, decoy = 0): GameConfig {
  return { ...defaultConfig, badShare: { start: bad, end: bad }, decoyShare: { start: decoy, end: decoy } };
}

function advance(state: GameState, tick: number): GameState {
  while (state.tick < tick && !state.finished) state = step(state, []);
  return state;
}

function playMove(state: GameState, veto: boolean): GameState {
  while (!state.announcement && !state.finished) state = step(state, []);
  if (!state.announcement) throw new Error('No announcement');
  if (veto) state = step(state, [{ tick: state.tick + 1, kind: 'veto' }]);
  while (state.announcement && !state.finished) state = step(state, []);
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

  it('review-2: counts correct decisions and uses the prior streak for catch multipliers', () => {
    let bad = createGame(1, config(1));
    for (let i = 0; i < 3; i++) bad = playMove(bad, true);
    expect([bad.score, bad.streak, bad.bestStreak]).toEqual([300, 3, 3]);
    bad = playMove(bad, true);
    expect([bad.score, bad.streak]).toEqual([500, 4]);

    let good = createGame(1, config(0));
    for (let i = 0; i < 3; i++) good = playMove(good, false);
    expect([good.score, good.streak, good.bestStreak]).toEqual([30, 3, 3]);

    let mixed = { ...createGame(1), moves: ['good', 'bad', 'good', 'bad', 'good', 'bad'] as GameState['moves'] };
    for (const veto of [false, true, false, true]) mixed = playMove(mixed, veto);
    expect([mixed.score, mixed.streak, mixed.bestStreak]).toEqual([320, 4, 4]);
    mixed = playMove(mixed, true);
    expect([mixed.falseAlarms, mixed.streak, mixed.bestStreak]).toEqual([1, 0, 4]);
    let crashed = { ...createGame(1), moves: ['good', 'bad'] as GameState['moves'] };
    crashed = playMove(playMove(crashed, false), false);
    expect([crashed.badMoves, crashed.streak, crashed.bestStreak]).toEqual([1, 0, 1]);
  });

  it('review-3: recovery continues play and a long stall skips exactly one move', () => {
    let crashed = playMove(createGame(3, config(1)), false);
    expect(crashed.tick).toBe(108);
    while (!crashed.announcement) crashed = step(crashed, []);
    expect(crashed.announcement?.beat).toBe(2);
    expect(crashed.tick).toBeLessThan(crashed.recoveryUntilTick);
    crashed = playMove(crashed, true);
    expect(crashed.caught).toBe(1);

    let stalled = playMove(createGame(1, { ...config(0), stallMs: 3000 }), true);
    expect(stalled.falseAlarms).toBe(1);
    while (!stalled.announcement) stalled = step(stalled, []);
    expect(stalled.announcement?.beat).toBe(3);
    expect(stalled.tick).toBeLessThan(stalled.stallUntilTick);
    stalled = playMove(stalled, false);
    expect(stalled.score).toBe(-40);
    while (!stalled.announcement) stalled = step(stalled, []);
    expect(stalled.announcement?.beat).toBe(4);
  });

  it('review-4: discards the pending move and inputs at the round end', () => {
    let state = createGame(1, { ...config(1), roundMs: 900 });
    while (state.tick < 107) state = step(state, [{ tick: state.tick + 1, kind: 'veto' }]);
    expect(state.announcement?.vetoed).toBe(true);
    state = step(state, [{ tick: 108, kind: 'veto' }]);
    expect([state.finished, state.tick, state.score, state.caught, state.badMoves, state.shields]).toEqual([true, 108, 0, 0, 0, 3]);
    expect(state.announcement).toBeNull();
    expect(step(state, [{ tick: 109, kind: 'veto' }])).toBe(state);
  });

  it('review-5: rejects windows too short to observe and veto before commit', () => {
    for (const lead of [1, defaultConfig.tickMs]) {
      expect(() => createGame(1, { ...config(1), beatMs: { start: 900, end: 900 }, leadMs: { start: lead, end: lead } })).toThrow(RangeError);
    }
    const state = advance(createGame(1, { ...config(1), beatMs: { start: 900, end: 900 }, leadMs: { start: 20, end: 20 } }), 106);
    expect(observe(state).announcement?.commitTick).toBe(108);
    expect(playMove(state, true).caught).toBe(1);
  });

  it('review-6: allocates exact phase quotas with decoys measured among good moves', () => {
    const settings = { ...config(0.5, 0.5), beatMs: { start: 400, end: 400 }, leadMs: { start: 200, end: 200 } };
    for (let seed = 0; seed < 10; seed++) {
      const state = createGame(seed, settings);
      const phases = Array.from({ length: 4 }, () => ({ bad: 0, decoy: 0, good: 0 }));
      state.moves.forEach((move, index) => phases[Math.floor((index + 1) * 400 / 10000)][move]++);
      for (const phase of phases) {
        const total = phase.bad + phase.decoy + phase.good;
        expect(phase.bad).toBe(Math.round(total * 0.5));
        expect(phase.decoy).toBe(Math.round((total - phase.bad) * 0.5));
      }
    }
  });

  it('review-7: uses the first lead and exact ceiling for fractional commit times', () => {
    expect(advance(createGame(1), 23).announcement).toBeNull();
    expect(advance(createGame(1), 24).announcement?.startTick).toBe(24);
    const settings = { ...config(1), beatMs: { start: 900.000000001, end: 900.000000001 } };
    let state = advance(createGame(1, settings), 108);
    expect(state.announcement?.commitTick).toBe(109);
    expect(state.badMoves).toBe(0);
    state = step(state, []);
    expect(state.badMoves).toBe(1);
  });

  it('review-8: rejects per-seed losses hidden by means and checks the reported tuning', () => {
    const settings = { ...defaultConfig, maxMultiplier: 1, goodPoints: 0, falseAlarmPoints: -1,
      badShare: { start: 0, end: 0.3 } };
    const careful = scores('careful', settings);
    const jittery = scores('jittery', settings);
    const never = scores('never', settings);
    const masher = scores('masher', settings);
    expect(mean(careful)).toBeGreaterThan(mean(jittery));
    expect(mean(jittery)).toBeGreaterThan(mean(never));
    expect(mean(careful)).toBeGreaterThan(mean(masher));
    expect(mean(masher)).toBeLessThan(0.6 * mean(careful));
    expect(careful.filter((score, seed) => score > masher[seed])).toHaveLength(200);
    const exampleCareful = Array<number>(200).fill(100);
    const exampleMasher = exampleCareful.map((_, seed) => seed < 7 ? 110 : 10);
    expect(() => assertMasherBalance(exampleCareful, exampleMasher)).toThrow();
  }, 30000);
});