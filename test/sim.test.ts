import { describe, expect, it } from 'vitest';
import { createGame, defaultConfig, observe, step, type GameConfig, type GameState } from '../src';

function config(bad: number, decoy = 0): GameConfig {
  return { ...defaultConfig, badShare: { start: bad, end: bad }, decoyShare: { start: decoy, end: decoy } };
}

function until(state: GameState, predicate: (state: GameState) => boolean, veto = false): GameState {
  while (!predicate(state) && !state.finished) {
    state = step(state, veto ? [{ tick: state.tick + 1, kind: 'veto' }] : []);
  }
  return state;
}

describe('simulation', () => {
  it('catches bad moves, increases the multiplier, and does not mutate prior states', () => {
    const initial = createGame(1, config(1));
    const snapshot = structuredClone(initial);
    const state = until(initial, current => current.caught === 3, true);
    expect(initial).toEqual(snapshot);
    expect(state.score).toBe(400);
    expect(state.bestStreak).toBe(3);
    expect(state.lane).toBe(initial.lane);
    expect(state.shields).toBe(3);
  });

  it('penalizes a false alarm once and skips the next announcement', () => {
    let state = until(createGame(2, config(0, 1)), current => current.falseAlarms === 1, true);
    expect(state.score).toBe(-50);
    expect(state.skipNext).toBe(true);
    const skippedBeat = state.beat;
    state = until(state, current => current.beat > skippedBeat);
    expect(state.announcement).toBeNull();
    expect(state.skipNext).toBe(false);
    expect(state.stallUntilTick).toBeGreaterThan(0);
  });

  it('crashes without ending the round and suppresses announcements during recovery', () => {
    let state = until(createGame(3, config(1)), current => current.badMoves === 1);
    expect(state.shields).toBe(2);
    expect(state.finished).toBe(false);
    const crashedBeat = state.beat;
    state = until(state, current => current.tick >= current.recoveryUntilTick);
    expect(state.beat).toBeGreaterThan(crashedBeat);
    expect(state.announcement).toBeNull();
  });

  it('exposes decoys until they clear, and finishes at the fixed round tick', () => {
    let state = until(createGame(4, config(0, 1)), current => current.announcement !== null);
    const announcement = state.announcement!;
    expect(observe(state).hazards[announcement.targetLane][0].beat).toBe(announcement.beat - 0.5);
    state = until(state, current => current.tick > announcement.hazards[0].impactTick);
    expect(observe(state).hazards[announcement.targetLane]).toEqual([]);
    state = until(state, current => current.finished);
    expect(state.tick).toBe(4800);
    expect(state.rank).toBe('Rookie');
    expect(step(state, [])).toBe(state);
  });

  it('ignores outside and repeated presses and lets a good move score', () => {
    let state = createGame(5, config(0));
    state = step(state, [{ tick: 1, kind: 'veto' }]);
    expect(state.score).toBe(0);
    expect(state.missFlashUntilTick).toBeGreaterThan(state.tick);
    state = until(state, current => current.announcement !== null);
    const view = observe(state);
    view.hazards[0].push({ lane: 0, beat: 1, impactTick: 1 });
    expect(state.announcement!.hazards).toEqual([]);
    state = until(state, current => current.beat === 2);
    expect(state.score).toBe(10);
    state = until(state, current => current.announcement !== null);
    state = step(state, [{ tick: state.tick + 1, kind: 'veto' }, { tick: state.tick + 1, kind: 'veto' }]);
    state = until(state, current => current.beat === 3, true);
    expect(state.falseAlarms).toBe(1);
    expect(state.score).toBe(-40);
  });
});