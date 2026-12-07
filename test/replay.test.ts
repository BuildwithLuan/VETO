import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createGame, defaultConfig, step, type Input } from '../src';

const roundTicks = Math.ceil(defaultConfig.roundMs / defaultConfig.tickMs - 1e-9);

function replay(seed: number, inputs: readonly Input[]) {
  const inputsByTick = new Map<number, Input[]>();
  for (const input of inputs) {
    const atTick = inputsByTick.get(input.tick) ?? [];
    atTick.push(input);
    inputsByTick.set(input.tick, atTick);
  }

  let state = createGame(seed);
  while (!state.finished && state.tick < roundTicks) {
    state = step(state, inputsByTick.get(state.tick + 1) ?? []);
  }
  return state;
}

describe('replay', () => {
  it('reproduces complete final states for 50 generated seeds and input recordings', () => {
    const [cases] = fc.sample(
      fc.uniqueArray(
        fc.tuple(
          fc.integer({ min: 0, max: 0xffffffff }),
          fc.array(fc.integer({ min: 1, max: roundTicks }), { minLength: 20, maxLength: 200 }),
        ),
        { minLength: 50, maxLength: 50, selector: ([seed]) => seed },
      ),
      { seed: 0x5645544f, numRuns: 1 },
    );

    let recordingsAffectingScore = 0;
    for (const [seed, ticks] of cases) {
      const inputs: Input[] = ticks.map(tick => ({ tick, kind: 'veto' }));
      const original = replay(seed, inputs);
      const repeated = replay(seed, inputs.map(input => ({ ...input })));
      const withoutInputs = replay(seed, []);

      expect(original.finished).toBe(true);
      expect(original.tick).toBe(roundTicks);
      expect(original.rank).not.toBeNull();
      expect(repeated).toEqual(original);
      if (original.score !== withoutInputs.score) recordingsAffectingScore++;
    }
    expect(cases).toHaveLength(50);
    expect(new Set(cases.map(([seed]) => seed)).size).toBe(50);
    expect(recordingsAffectingScore).toBeGreaterThan(0);
  });
});