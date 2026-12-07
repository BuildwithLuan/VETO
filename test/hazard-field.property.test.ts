import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createBot, createGame, observe, step, type BotKind, type Input } from '../src';

describe('hazard field', () => {
  it.fails('a hazard, once shown in observe().approachingHazards, is present at its impact unchanged', () => {
    fc.assert(fc.property(
      fc.integer(),
      fc.array(fc.integer({ min: 1, max: 4800 }), { maxLength: 100 }),
      fc.constantFrom<BotKind | 'random'>('never', 'masher', 'careful', 'jittery', 'random'),
      (seed, ticks, kind) => {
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