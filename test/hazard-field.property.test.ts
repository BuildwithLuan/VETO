import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createBot, createGame, defaultConfig, observe, step, type BotKind, type GameState, type Input, type Observation } from '../src';
import { nextCommitMs } from '../src/sim/generator';

function persistenceChecker(initial: GameState): (state: GameState, view: Observation) => void {
  const commits = [0];
  let ms = initial.config.beatMs.start;
  for (let beat = 1; beat < initial.field.length; beat++) {
    commits.push(Math.ceil(ms / initial.config.tickMs));
    ms = nextCommitMs(ms, initial.config);
  }
  const expected = initial.field.flatMap(hazards => hazards.map(hazard => ({
    ...hazard, spawnTick: commits[Math.max(0, hazard.beat - 3)],
  })));
  return (state, view) => {
    const active = expected.filter(hazard => hazard.spawnTick <= state.tick && state.tick <= hazard.impactTick);
    const actual = view.approachingHazards;
    if (actual.length !== active.length || actual.some((hazard, index) => {
      const field = active[index];
      return hazard.lane !== field.lane || hazard.beat !== field.beat
        || hazard.spawnTick !== field.spawnTick || hazard.impactTick !== field.impactTick;
    })) expect(actual).toEqual(active);
  };
}

function checkPersistence(viewOf: (state: GameState) => Observation): void {
  let state = createGame(3);
  const check = persistenceChecker(state);
  while (!state.finished) {
    check(state, viewOf(state));
    state = step(state, []);
  }
}

describe('hazard field', () => {
  it('detects a single-tick mid-flight disappearance', () => {
    expect(() => checkPersistence(state => {
      const view = observe(state);
      return state.tick === 100 ? { ...view, approachingHazards: [] } : view;
    })).toThrow();
  });
  it('is deterministic and always leaves a neighbouring escape from every hazard', () => {
    fc.assert(fc.property(fc.integer(), seed => {
      const state = createGame(seed);
      expect(state.field).toEqual(createGame(seed).field);
      for (const hazards of state.field) {
        expect(hazards.length).toBeLessThanOrEqual(state.config.lanes - 2);
        for (const hazard of hazards) {
          expect([hazard.lane - 1, hazard.lane + 1].some(lane => lane >= 0 && lane < state.config.lanes
            && !hazards.some(other => other.lane === lane))).toBe(true);
        }
      }
    }), { seed: 2026, numRuns: 100 });
  });

  it('keeps the same visible field for identical seeds with different inputs', () => {
    fc.assert(fc.property(fc.integer(), seed => {
      let quiet = createGame(seed);
      let active = createGame(seed);
      while (!quiet.finished) {
        expect(observe(active).approachingHazards).toEqual(observe(quiet).approachingHazards);
        quiet = step(quiet, []);
        active = step(active, [{ tick: active.tick + 1, kind: 'veto' }]);
      }
      expect(active.field).toEqual(quiet.field);
    }), { seed: 2028, numRuns: 20 });
  }, 30000);

  it('respects the minimum safe lanes in narrow tracks', () => {
    for (const lanes of [2, 3]) {
      for (let seed = 0; seed < 20; seed++) {
        const state = createGame(seed, { ...defaultConfig, lanes });
        expect(state.field.every(hazards => hazards.length <= lanes - 2)).toBe(true);
      }
    }
  });

  it('limits lane runs for arbitrary seeds and track widths', () => {
    fc.assert(fc.property(fc.integer(), fc.integer({ min: 2, max: 8 }), (seed, lanes) => {
      const state = createGame(seed, { ...defaultConfig, lanes });
      const runs = Array<number>(lanes).fill(0);
      for (const hazards of state.field) {
        expect(new Set(hazards.map(hazard => hazard.lane)).size).toBe(hazards.length);
        for (let lane = 0; lane < lanes; lane++) {
          runs[lane] = hazards.some(hazard => hazard.lane === lane) ? runs[lane] + 1 : 0;
          expect(runs[lane]).toBeLessThanOrEqual(3);
        }
      }
    }), { seed: 2029, numRuns: 200 });
  });

  it('matches the fixed field on every tick from spawn through impact', () => {
    for (const kind of ['never', 'masher', 'careful', 'jittery', 'random'] as const satisfies readonly (BotKind | 'random')[]) fc.assert(fc.property(
      fc.integer(),
      fc.array(fc.integer({ min: 1, max: 4800 }), { maxLength: 100 }),
      (seed, ticks) => {
        let state = createGame(seed);
        const bot = kind === 'random' ? null : createBot(kind, seed ^ 0x9e3779b9);
        const randomTicks = new Set(ticks);
        const check = persistenceChecker(state);
        while (!state.finished) {
          const view = observe(state);
          check(state, view);
          const inputs: Input[] = bot ? bot(view) : randomTicks.has(state.tick + 1)
            ? [{ tick: state.tick + 1, kind: 'veto' }] : [];
          state = step(state, inputs);
        }
      },
    ), { seed: 0x5645544f, numRuns: 20 });
  }, 30000);
});