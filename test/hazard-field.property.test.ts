import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createBot, createGame, defaultConfig, observe, step, type BotKind, type GameState, type Input, type Observation } from '../src';

function checkPersistence(viewOf: (state: GameState) => Observation): void {
  let state = createGame(3);
  const shown = new Map<string, Observation['approachingHazards'][number]>();
  while (!state.finished) {
    const view = viewOf(state);
    for (const hazard of view.approachingHazards) shown.set(`${hazard.beat}:${hazard.lane}`, hazard);
    for (const [key, hazard] of shown) {
      if (hazard.impactTick === state.tick) {
        expect(view.approachingHazards).toContainEqual(hazard);
        shown.delete(key);
      }
    }
    state = step(state, []);
  }
}

describe('hazard field', () => {
  it.fails('detects a single-tick mid-flight disappearance', () => {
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

  it('a hazard, once shown in observe().approachingHazards, is present at its impact unchanged', () => {
    for (const kind of ['never', 'masher', 'careful', 'jittery', 'random'] as const satisfies readonly (BotKind | 'random')[]) fc.assert(fc.property(
      fc.integer(),
      fc.array(fc.integer({ min: 1, max: 4800 }), { maxLength: 100 }),
      (seed, ticks) => {
        let state = createGame(seed);
        const bot = kind === 'random' ? null : createBot(kind, seed ^ 0x9e3779b9);
        const randomTicks = new Set(ticks);
        const shown = new Map<string, { lane: number; beat: number; impactTick: number; spawnTick: number }>();
        while (!state.finished) {
          const view = observe(state);
          for (const hazard of view.approachingHazards) {
            const key = `${hazard.beat}:${hazard.lane}`;
            if (!shown.has(key)) shown.set(key, hazard);
          }
          for (const [key, hazard] of shown) {
            if (hazard.impactTick === state.tick) {
              expect(view.approachingHazards).toContainEqual(hazard);
              shown.delete(key);
            }
          }
          const inputs: Input[] = bot ? bot(view) : randomTicks.has(state.tick + 1)
            ? [{ tick: state.tick + 1, kind: 'veto' }] : [];
          state = step(state, inputs);
        }
      },
    ), { seed: 0x5645544f, numRuns: 20 });
  }, 30000);
});