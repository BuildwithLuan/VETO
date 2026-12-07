import { describe, expect, it } from 'vitest';
import { createGame, defaultConfig, step, type GameConfig, type GameState } from '../src';

function config(bad: number, decoy = 0): GameConfig {
  return { ...defaultConfig, tickMs: 10, roundMs: 4000,
    beatMs: { start: 100, end: 100 }, leadMs: { start: 40, end: 40 },
    badShare: { start: bad, end: bad }, decoyShare: { start: decoy, end: decoy } };
}

function until(state: GameState, predicate: (state: GameState) => boolean): GameState {
  while (!predicate(state) && !state.finished) state = step(state, []);
  return state;
}

describe('spec clarifications', () => {
  it('starts the first window at beat(0) minus lead(0)', () => {
    const state = until(createGame(1), current => current.announcement !== null);
    expect(state.tick).toBe(24);
    expect(state.announcement?.commitTick).toBe(108);
  });

  it('samples later beat and lead lengths at the unquantized commit time', () => {
    const settings = { ...config(0), tickMs: 7, roundMs: 1000,
      beatMs: { start: 100, end: 50 }, leadMs: { start: 40, end: 20 } };
    const state = until(createGame(1, settings), current => current.beat === 2);
    const secondCommitMs = (100 + 100) / 1.05;
    expect(state.nextCommitMs).toBeCloseTo(secondCommitMs, 10);
    const next = until(state, current => current.announcement !== null);
    const lead = 40 - 20 * secondCommitMs / 1000;
    expect(next.announcement?.startTick).toBe(Math.ceil((secondCommitMs - lead) / 7));
    expect(next.announcement?.commitTick).toBe(Math.ceil(secondCommitMs / 7));
  });

  it('resolves a commit before a press on that tick', () => {
    let state = until(createGame(1, config(1)), current => current.tick === 9);
    state = step(state, [{ tick: 10, kind: 'veto' }]);
    expect(state.caught).toBe(0);
    expect(state.badMoves).toBe(1);
    expect(state.shields).toBe(2);
    expect(state.missFlashUntilTick).toBeGreaterThan(10);
  });

  it('routes a commit-tick press to the next window when quantization makes it open', () => {
    const settings = { ...config(1), beatMs: { start: 105, end: 105 }, leadMs: { start: 104, end: 104 } };
    let state = until(createGame(1, settings), current => current.tick === 10);
    state = step(state, [{ tick: 11, kind: 'veto' }]);
    expect(state.badMoves).toBe(1);
    expect(state.caught).toBe(0);
    expect(state.announcement?.beat).toBe(2);
    expect(state.announcement?.vetoed).toBe(true);
  });

  it('executes a move with an empty quantized window without accepting a veto', () => {
    const settings = { ...config(1), leadMs: { start: 1, end: 1 } };
    const initial = createGame(1, config(1));
    let state = until({ ...initial, config: settings }, current => current.tick === 9);
    state = step(state, [{ tick: 10, kind: 'veto' }]);
    expect(state.badMoves).toBe(1);
    expect(state.caught).toBe(0);
    expect(state.missFlashUntilTick).toBeGreaterThan(10);
  });

  it('continues announcing during visual recovery and after a visual stall', () => {
    let state = until(createGame(1, config(1)), current => current.badMoves === 1);
    state = until(state, current => current.announcement !== null);
    expect(state.announcement?.beat).toBe(2);
    expect(state.tick).toBeLessThan(state.recoveryUntilTick);

    state = until(createGame(1, { ...config(0), stallMs: 3000 }), current => current.announcement !== null);
    state = step(state, [{ tick: state.tick + 1, kind: 'veto' }]);
    state = until(state, current => current.falseAlarms === 1);
    state = until(state, current => current.announcement !== null);
    expect(state.announcement?.beat).toBe(3);
    expect(state.tick).toBeLessThan(state.stallUntilTick);
  });

  it('only flashes for presses in a skipped window and never executes the skipped move', () => {
    let state = until(createGame(1, config(0)), current => current.announcement !== null);
    state = step(state, [{ tick: state.tick + 1, kind: 'veto' }]);
    state = until(state, current => current.falseAlarms === 1);
    state = until(state, current => current.tick === 15);
    state = step(state, [{ tick: 16, kind: 'veto' }]);
    expect(state.announcement).toBeNull();
    expect(state.missFlashUntilTick).toBeGreaterThan(16);
    state = until(state, current => current.tick === 20);
    expect(state.score).toBe(-50);
    expect(state.falseAlarms).toBe(1);
    expect(state.badMoves).toBe(0);
  });

  it('counts good decisions in the streak and uses the prior streak for catch multipliers', () => {
    let state = until(createGame(1, config(0)), current => current.beat === 4);
    expect(state.streak).toBe(3);
    expect(state.bestStreak).toBe(3);
    state = { ...state, moves: state.moves.map((kind, index) => index === 3 ? 'bad' : kind) };
    state = until(state, current => current.announcement !== null);
    state = step(state, [{ tick: state.tick + 1, kind: 'veto' }]);
    state = until(state, current => current.caught === 1);
    expect(state.score).toBe(230);

    state = until(createGame(2, config(1)), current => current.announcement !== null);
    for (let caught = 1; caught <= 3; caught++) {
      state = step(state, [{ tick: state.tick + 1, kind: 'veto' }]);
      state = until(state, current => current.caught === caught);
      if (caught < 3) state = until(state, current => current.announcement !== null);
    }
    expect(state.score).toBe(300);
  });

  it('discards a commit and input on the end tick', () => {
    let state = until(createGame(1, { ...config(1), roundMs: 100 }), current => current.tick === 9);
    state = step(state, [{ tick: 10, kind: 'veto' }]);
    expect(state.finished).toBe(true);
    expect(state.announcement).toBeNull();
    expect(state.badMoves).toBe(0);
    expect(state.caught).toBe(0);
    expect(state.missFlashUntilTick).toBe(0);
  });

  it('allows a pending announcement before the end but discards it at the boundary', () => {
    const settings = { ...config(1), roundMs: 250, leadMs: { start: 80, end: 80 } };
    let state = until(createGame(1, settings), current => current.tick === 23);
    expect(state.announcement?.beat).toBe(3);
    state = step(state, [{ tick: 24, kind: 'veto' }]);
    expect(state.announcement?.vetoed).toBe(true);
    const score = state.score;
    const badMoves = state.badMoves;
    state = step(state, [{ tick: 25, kind: 'veto' }]);
    expect(state.finished).toBe(true);
    expect(state.announcement).toBeNull();
    expect(state.score).toBe(score);
    expect(state.badMoves).toBe(badMoves);
  });

  it('ranks precision and recall at configurable boundaries, including undefined ratios', () => {
    const settings = { ...config(0), roundMs: 10,
      rankThresholds: { reviewer: 0.3, lead: 0.6, principal: 0.8 } };
    const base = createGame(1, settings);
    const result = (caught: number, falseAlarms: number, badMoves: number) => step({
      ...base, caught, falseAlarms, badMoves, shields: 0,
    }, []).rank;
    expect(result(0, 0, 0)).toBe('Rookie');
    expect(result(3, 0, 10)).toBe('Reviewer');
    expect(result(6, 4, 10)).toBe('Lead');
    expect(result(8, 2, 10)).toBe('Principal');
    expect(result(8, 12, 10)).toBe('Reviewer');
    expect(result(8, 0, 0)).toBe('Rookie');
  });

  it('uses the default rank thresholds inclusively', () => {
    const base = createGame(1, { ...config(0), roundMs: 10 });
    const result = (caught: number, badMoves: number) => step({ ...base, caught, badMoves }, []).rank;
    expect(result(39, 100)).toBe('Rookie');
    expect(result(40, 100)).toBe('Reviewer');
    expect(result(70, 100)).toBe('Lead');
    expect(result(90, 100)).toBe('Principal');
  });

  it('rejects non-finite timing and share values', () => {
    expect(() => createGame(1, { ...config(0), beatMs: { start: NaN, end: 100 } })).toThrow(RangeError);
    expect(() => createGame(1, { ...config(0), roundMs: Infinity })).toThrow(RangeError);
    expect(() => createGame(1, { ...config(0), badShare: { start: NaN, end: 0 } })).toThrow(RangeError);
    expect(() => createGame(1, config(0.8, 0.8))).not.toThrow();
  });

  it('uses exact shuffled bad and per-good decoy quotas in each time phase', () => {
    for (let seed = 0; seed < 10; seed++) {
      const phases = Array.from({ length: 4 }, () => ({ count: 0, bad: 0, decoy: 0 }));
      let state = createGame(seed, config(0.25, 0.5));
      let lastBeat = 0;
      while (!state.finished) {
        const announcement = state.announcement;
        if (announcement && announcement.commitTick < Math.ceil(state.config.roundMs / state.config.tickMs)
          && announcement.beat !== lastBeat) {
          lastBeat = announcement.beat;
          const phase = phases[Math.floor(state.nextCommitMs / 1000)];
          phase.count++;
          phase.bad += Number(announcement.hazards.some(hazard => hazard.beat === announcement.beat));
          phase.decoy += Number(announcement.hazards.some(hazard => hazard.beat < announcement.beat));
        }
        state = step(state, []);
      }
      for (const phase of phases) {
        expect(phase.bad).toBe(Math.round(phase.count * 0.25));
        expect(phase.decoy).toBe(Math.round((phase.count - phase.bad) * 0.5));
      }
    }
  });
});