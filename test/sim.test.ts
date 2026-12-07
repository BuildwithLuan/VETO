import { describe, expect, it } from 'vitest';
import { defaultConfig, observe, step, type GameConfig, type GameState } from '../src';
import { fixtureGame as createGame } from './sim-fixtures';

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
  it('forces a safe escape, retains the requested kind, and crashes if escape is vetoed', () => {
    const initial = createGame(1, config(1), [[], [2], [2], [2]]);
    let state = until(initial, current => current.announcement !== null);
    expect(state.announcement!.targetLane).not.toBe(2);
    expect(state.moveBags[0]).toEqual(initial.moveBags[0]);
    state = step(state, [{ tick: state.tick + 1, kind: 'veto' }]);
    state = until(state, current => current.beat === 2);
    expect([state.lane, state.shields, state.falseAlarms, state.score, state.streak]).toEqual([2, 2, 1, -50, 0]);
    expect(state.recoveryUntilTick).toBeGreaterThan(state.tick);
    expect(state.skipNext).toBe(true);
  });

  it('collides on a skipped beat without scoring or drawing from the bag', () => {
    const base = createGame(1, config(0), [[], [1, 3], [2], [], []]);
    const initial: GameState = { ...base, moveBags: [['decoy', ...base.moveBags[0]], ...base.moveBags.slice(1)] };
    let state = until(initial, current => current.announcement !== null);
    state = step(state, [{ tick: state.tick + 1, kind: 'veto' }]);
    state = until(state, current => current.beat === 2);
    const bag = state.moveBags[0];
    state = until(state, current => current.beat === 3);
    expect([state.lane, state.shields, state.falseAlarms, state.score]).toEqual([2, 2, 1, -50]);
    expect(state.moveBags[0]).toEqual(bag);
    expect(state.recoveryUntilTick).toBeGreaterThan(state.tick);
  });

  it('falls back in bad, decoy, good order without consuming an infeasible request', () => {
    const initial = createGame(1, config(0), [[], [1], [3], []]);
    let state: GameState = { ...initial, moveBags: [['decoy', ...initial.moveBags[0]], ...initial.moveBags.slice(1)] };
    state = until(state, current => current.announcement !== null);
    expect(state.announcement?.targetLane).toBe(3);
    expect(state.moveBags[0][0]).not.toBe('decoy');

    state = { ...initial, field: initial.field.map((hazards, beat) => beat === 2 ? [] : hazards),
      moveBags: [['decoy', ...initial.moveBags[0]], ...initial.moveBags.slice(1)] };
    state = until(state, current => current.announcement !== null);
    expect(state.announcement?.targetLane).toBe(1);
    expect(state.moveBags[0][0]).toBe('decoy');
  });

  it('retries the same requested kind on a later feasible beat', () => {
    const base = createGame(1, config(0), [[], [1], [], [], [3]]);
    let state: GameState = { ...base, moveBags: [['decoy', 'good'], ...base.moveBags.slice(1)] };
    state = until(state, current => current.announcement !== null);
    expect(state.announcement?.targetLane).toBe(1);
    expect(state.moveBags[0]).toEqual(['decoy', 'good']);
    state = step(state, [{ tick: state.tick + 1, kind: 'veto' }]);
    state = until(state, current => current.beat === 2);
    state = until(state, current => current.announcement !== null);
    expect(state.announcement?.targetLane).toBe(3);
    expect(state.moveBags[0]).toEqual(['good']);
  });
  it('catches bad moves, increases the multiplier, and does not mutate prior states', () => {
    const initial = createGame(1, config(1));
    const snapshot = structuredClone(initial);
    const state = until(initial, current => current.caught === 3, true);
    expect(initial).toEqual(snapshot);
    expect(state.score).toBe(300);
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

  it('crashes without ending the round and continues during recovery', () => {
    let state = until(createGame(3, config(1)), current => current.badMoves === 1);
    expect(state.shields).toBe(2);
    expect(state.finished).toBe(false);
    state = until(state, current => current.announcement !== null);
    expect(state.announcement?.beat).toBe(2);
    expect(state.tick).toBeLessThan(state.recoveryUntilTick);
  });

  it('exposes future decoys and finishes at the fixed round tick', () => {
    let state = until(createGame(4, config(0, 1), [[], [], [1], [1]]), current => current.announcement !== null);
    const announcement = state.announcement!;
    expect(observe(state).hazards[announcement.targetLane][0].beat).toBe(announcement.beat + 1);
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