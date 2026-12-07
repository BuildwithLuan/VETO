import { describe, expect, it } from 'vitest';
import { createGame, defaultConfig, observe, step, type GameConfig, type GameState } from '../src';

const config: GameConfig = { ...defaultConfig, tickMs: 10, roundMs: 1000,
  beatMs: { start: 100, end: 100 }, leadMs: { start: 40, end: 40 },
  badShare: { start: 1, end: 1 }, decoyShare: { start: 0, end: 0 } };

function until(state: GameState, tick: number): GameState {
  while (state.tick < tick && !state.finished) state = step(state, []);
  return state;
}

describe('renderer observation', () => {
  it('projects three scheduled beats, with stable spawn and impact ticks', () => {
    let state = createGame(12, config);
    const snapshot = structuredClone(state);
    const first = observe(state);
    expect(first.approachingHazards.map(({ beat, spawnTick, impactTick }) => ({ beat, spawnTick, impactTick })))
      .toEqual([{ beat: 1, spawnTick: 0, impactTick: 10 },
        { beat: 2, spawnTick: 0, impactTick: 20 }, { beat: 3, spawnTick: 0, impactTick: 30 }]);
    expect(state).toEqual(snapshot);
    for (let tick = 0; tick <= 30; tick++) {
      state = until(state, tick);
      const observed = observe(state);
      for (const hazard of observed.approachingHazards) {
        const future = until(state, hazard.impactTick - 1);
        expect(future.announcement?.hazards).toContainEqual({ lane: hazard.lane, beat: hazard.beat, impactTick: hazard.impactTick });
        expect(hazard.spawnTick).toBeLessThanOrEqual(tick);
      }
    }
    const fourth = observe(until(createGame(12, config), 10)).approachingHazards.find(hazard => hazard.beat === 4);
    expect(fourth?.spawnTick).toBe(10);
    expect(fourth?.impactTick).toBe(40);
  });

  it('keeps current hazards exact after a veto, while future projections follow that veto', () => {
    let state = until(createGame(9, config), 6);
    const before = observe(state);
    state = step(state, [{ tick: 7, kind: 'veto' }]);
    const after = observe(state);
    expect(after.hazards).toEqual(before.hazards);
    expect(after.approachingHazards[0]).toEqual(before.approachingHazards[0]);
    for (const hazard of after.approachingHazards) {
      const future = until(state, hazard.impactTick - 1);
      expect(future.announcement?.hazards).toContainEqual({ lane: hazard.lane, beat: hazard.beat, impactTick: hazard.impactTick });
    }
  });

  it('projects decoy impact times and honors skips and the end of the round', () => {
    const settings = { ...config, roundMs: 250, badShare: { start: 0, end: 0 }, decoyShare: { start: 1, end: 1 } };
    let state = until(createGame(7, settings), 6);
    const liveHazard = state.announcement!.hazards[0];
    expect(observe(state).approachingHazards).toContainEqual({ ...liveHazard, spawnTick: 0 });
    state = step(state, [{ tick: 7, kind: 'veto' }]);
    state = until(state, 10);
    expect(state.skipNext).toBe(true);
    expect(observe(state).approachingHazards.every(hazard => hazard.beat !== 1.5)).toBe(true);
    expect(observe(until(state, 25)).approachingHazards).toEqual([]);
  });

  it('exposes HUD and result values and independent copies of nested data', () => {
    let state = until(createGame(1, config), 6);
    state = { ...state, score: 123, shields: 2, streak: 4, bestStreak: 8, caught: 2,
      badMoves: 3, falseAlarms: 1, stallUntilTick: 21, recoveryUntilTick: 22, missFlashUntilTick: 23 };
    const snapshot = structuredClone(state);
    const view = observe(state);
    expect(view).toMatchObject({ tick: 6, tickMs: 10, roundTicks: 100, beat: 1, lane: state.lane,
      nextCommitTick: 10, previousCommitTick: 0, score: 123, shields: 2, streak: 4, bestStreak: 8,
      caught: 2, badMoves: 3, falseAlarms: 1, stallUntilTick: 21, recoveryUntilTick: 22,
      missFlashUntilTick: 23, rank: null, multiplier: 2 });
    view.config.beatMs.start = 999;
    view.hazards[state.announcement!.targetLane][0].lane = 99;
    view.approachingHazards[0].lane = 99;
    view.announcement!.targetLane = 99;
    expect(state).toEqual(snapshot);
    expect(observe(until(state, 100)).rank).not.toBeNull();
  });
});