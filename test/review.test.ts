import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createBot, createGame, defaultConfig, observe, step, type GameConfig, type GameState } from '../src';
import { createApp } from '../src/app';
import { createFixedTickRound } from '../src/input';
import { assertMasherBalance, mean, scores } from './balance-helpers';
import { observedBad } from './generator-helpers';
import { fixtureGame } from './sim-fixtures';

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
  it.fails('review2-6: rejects a single masher win hidden by favorable means', () => {
    const careful = Array<number>(200).fill(100);
    const masher = careful.map((_, seed) => seed === 199 ? 110 : 10);
    expect(() => assertMasherBalance(careful, masher)).toThrow();
  });

  it.fails('review2-6: rejects a single tied seed hidden by favorable means', () => {
    const careful = Array<number>(200).fill(100);
    const masher = careful.map((_, seed) => seed === 0 ? 100 : 10);
    expect(() => assertMasherBalance(careful, masher)).toThrow();
  });
  it('review-1: accepts only presses in the announcement window', () => {
    for (const [pressTick, caught] of [[23, 0], [24, 1], [107, 1], [108, 0]]) {
      let state = advance(fixtureGame(1, config(1)), pressTick - 1);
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
    let bad = fixtureGame(1, config(1));
    for (let i = 0; i < 3; i++) bad = playMove(bad, true);
    expect([bad.score, bad.streak, bad.bestStreak]).toEqual([300, 3, 3]);
    bad = playMove(bad, true);
    expect([bad.score, bad.streak]).toEqual([500, 4]);

    let good = fixtureGame(1, config(0));
    for (let i = 0; i < 3; i++) good = playMove(good, false);
    expect([good.score, good.streak, good.bestStreak]).toEqual([30, 3, 3]);

    let mixed = fixtureGame(1, config(0), [[], [1, 3], [1], [1, 3], [1], [1, 3], [1]]);
    mixed = { ...mixed, moveBags: [['good', 'bad', 'good', 'bad', 'good', 'bad'], ...mixed.moveBags.slice(1)] };
    for (const veto of [false, true, false, true]) mixed = playMove(mixed, veto);
    expect([mixed.score, mixed.streak, mixed.bestStreak]).toEqual([320, 4, 4]);
    mixed = playMove(mixed, true);
    expect([mixed.falseAlarms, mixed.streak, mixed.bestStreak]).toEqual([1, 0, 4]);
    let crashed = fixtureGame(1, config(0), [[], [1, 3], [1]]);
    crashed = { ...crashed, moveBags: [['good', 'bad'], ...crashed.moveBags.slice(1)] };
    crashed = playMove(playMove(crashed, false), false);
    expect([crashed.badMoves, crashed.streak, crashed.bestStreak]).toEqual([1, 0, 1]);
  });

  it('review-3: recovery continues play and a long stall skips exactly one move', () => {
    let crashed = playMove(fixtureGame(3, config(1)), false);
    expect(crashed.tick).toBe(108);
    while (!crashed.announcement) crashed = step(crashed, []);
    expect(crashed.announcement?.beat).toBe(2);
    expect(crashed.tick).toBeLessThan(crashed.recoveryUntilTick);
    crashed = playMove(crashed, false);
    expect(crashed.lane).not.toBe(1);

    let stalled = playMove(fixtureGame(1, { ...config(0), stallMs: 3000 }), true);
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
    const state = advance(fixtureGame(1, { ...config(1), beatMs: { start: 900, end: 900 }, leadMs: { start: 20, end: 20 } }), 106);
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
    let state = advance(fixtureGame(1, settings), 108);
    expect(state.announcement?.commitTick).toBe(109);
    expect(state.badMoves).toBe(0);
    state = step(state, []);
    expect(state.badMoves).toBe(1);
  });

  it('review-8: rejects per-seed losses hidden by means and checks the reported tuning', () => {
    const settings = { ...defaultConfig, maxMultiplier: 1, goodPoints: 0, falseAlarmPoints: -50,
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

  it('review-8: rejects a nearby real tuning that still passes the mean checks', () => {
    const settings = { ...defaultConfig, maxMultiplier: 1, goodPoints: 0, falseAlarmPoints: -2,
      badShare: { start: 0, end: 0.3 }, leadMs: { start: 300, end: 300 } };
    const careful = scores('careful', settings);
    const jittery = scores('jittery', settings);
    const never = scores('never', settings);
    const masher = scores('masher', settings);
    expect(mean(careful)).toBeGreaterThan(mean(jittery));
    expect(mean(jittery)).toBeGreaterThan(mean(never));
    expect(mean(careful)).toBeGreaterThan(mean(masher));
    expect(mean(masher)).toBeLessThan(0.6 * mean(careful));
    expect(careful.filter((score, seed) => score <= masher[seed])).toHaveLength(16);
    expect(() => assertMasherBalance(careful, masher)).toThrow();
  }, 30000);

  it('review-9: every generated bad move can be avoided by a veto', () => {
    let badMovesChecked = 0;
    fc.assert(fc.property(fc.integer(), seed => {
      let state = createGame(seed);
      let checked = 0;
      while (!state.finished) {
        const announcement = state.announcement;
        if (announcement && announcement.beat !== checked && announcement.commitTick < Math.ceil(state.config.roundMs / state.config.tickMs)) {
          checked = announcement.beat;
          if (announcement.hazards.some(hazard => hazard.lane === announcement.targetLane && hazard.beat === announcement.beat)) {
            badMovesChecked++;
            const actual = announcement.hazards.find(hazard => hazard.lane === announcement.targetLane && hazard.beat === announcement.beat);
            expect(actual).toBeDefined();
            expect(observe(state).hazards[announcement.targetLane]).toContainEqual(actual);
            expect(announcement.targetLane).not.toBe(state.lane);
            expect(announcement.hazards.some(hazard => hazard.lane === state.lane && hazard.beat === announcement.beat)).toBe(false);
            const lane = state.lane;
            const caught = state.caught;
            state = playMove(state, true);
            expect(state.lane).toBe(lane);
            expect(state.caught).toBe(caught + 1);
            continue;
          }
        }
        state = step(state, []);
      }
    }), { seed: 2026, numRuns: 100 });
    expect(badMovesChecked).toBeGreaterThan(100);
  }, 30000);

  it('review-9: the generator property detects a bad hazard hidden from observations', () => {
    const state = advance(fixtureGame(1, config(1)), 24);
    const view = observe(state);
    expect(observedBad(state, view)).toBe(true);
    const corrupted = { ...view, hazards: view.hazards.map(lane => lane.filter(hazard => hazard.beat !== view.announcement?.beat)) };
    expect(() => observedBad(state, corrupted)).toThrow();
  });

  it('review-10: production frame runner matches direct ticks at 60 and 144 Hz', () => {
    const seed = 0x5645544f;
    const start = 100;
    const ticks = [24, 25, 26, 108, 109, ...Array.from({ length: 48 }, (_, index) => 25 + index * 97)];
    const times = [start + 25 * defaultConfig.tickMs - 0.1,
      ...ticks.slice(1).map(tick => start + (tick + 0.25) * defaultConfig.tickMs)].sort((a, b) => a - b);
    const reference = createFixedTickRound(seed, start);
    for (const tick of ticks) reference.addInput({ tick, kind: 'veto' });
    reference.advance(start + defaultConfig.roundMs);
    const without = createFixedTickRound(seed, start);
    without.advance(start + defaultConfig.roundMs);
    expect(reference.state.score).not.toBe(without.state.score);

    function run(hz: number) {
      const app = createApp({ seed: () => seed, audio: { unlock() {}, update() {} } });
      app.press(start);
      let next = 0;
      for (let frame = 1; frame <= hz * 40; frame++) {
        const now = start + frame * 1000 / hz;
        app.advance(now);
        while (next < times.length && now >= times[next] + 30) app.press(times[next++]);
      }
      expect(next).toBe(times.length);
      expect(app.phase).toBe('result');
      expect(app.inputs).toEqual(reference.inputs);
      return app.state;
    }
    expect(run(60)).toEqual(reference.state);
    expect(run(144)).toEqual(reference.state);
  }, 30000);

  it('review-11: applies configurable rank thresholds inclusively to precision and recall', () => {
    const settings = { ...defaultConfig, roundMs: defaultConfig.tickMs,
      rankThresholds: { reviewer: 0.3, lead: 0.6, principal: 0.8 } };
    const base = createGame(1, settings);
    const result = (caught: number, falseAlarms: number, badMoves: number) =>
      step({ ...base, caught, falseAlarms, badMoves }, []).rank;
    expect(result(0, 0, 0)).toBe('Rookie');
    expect(result(8, 0, 0)).toBe('Rookie');
    for (const [threshold, below, at] of [[30, 'Rookie', 'Reviewer'], [60, 'Reviewer', 'Lead'], [80, 'Lead', 'Principal']] as const) {
      for (const value of [threshold - 1, threshold, threshold + 1]) {
        const expected = value < threshold ? below : at;
        expect(result(value, 0, 100)).toBe(expected);
        expect(result(value, 100 - value, value)).toBe(expected);
      }
    }
  });
});