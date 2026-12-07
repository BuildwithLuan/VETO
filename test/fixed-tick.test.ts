import { describe, expect, it } from 'vitest';
import { createGame, defaultConfig, step, type Input } from '../src';

function runWithFrames(seed: number, inputs: readonly Input[], frameMs: readonly number[]) {
  let state = createGame(seed);
  let accumulatedMs = 0;
  const epsilon = state.config.tickMs * 1e-9;

  for (const elapsedMs of frameMs) {
    accumulatedMs += elapsedMs;
    while (accumulatedMs + epsilon >= state.config.tickMs && !state.finished) {
      const tick = state.tick + 1;
      state = step(state, inputs.filter(input => input.tick === tick));
      accumulatedMs -= state.config.tickMs;
    }
  }
  return state;
}

function runWithTicks(seed: number, inputs: readonly Input[]) {
  let state = createGame(seed);
  const roundTicks = Math.ceil(state.config.roundMs / state.config.tickMs - 1e-9);
  while (!state.finished && state.tick < roundTicks) {
    const tick = state.tick + 1;
    state = step(state, inputs.filter(input => input.tick === tick));
  }
  return state;
}

describe('fixed ticks', () => {
  it('produces the same complete state at 60 Hz and 144 Hz as direct tick-by-tick execution', () => {
    const seed = 0x5645544f;
    const inputs: Input[] = [1, 24, 25, 26, 108, 109, 4800,
      ...Array.from({ length: 48 }, (_, index) => 25 + index * 97),
    ].map(tick => ({ tick, kind: 'veto' }));
    const frames60 = Array.from({ length: 60 * 40 }, () => 1000 / 60);
    const frames144 = Array.from({ length: 144 * 40 }, () => 1000 / 144);

    const at60 = runWithFrames(seed, inputs, frames60);
    const at144 = runWithFrames(seed, inputs, frames144);
    const reference = runWithTicks(seed, inputs);
    const withoutInputs = runWithTicks(seed, []);

    expect(at60.finished).toBe(true);
    expect(at60.tick).toBe(4800);
    expect(at60.caught + at60.falseAlarms).toBeGreaterThan(0);
    expect(at60.score).not.toBe(withoutInputs.score);
    expect(at60).toEqual(reference);
    expect(at144).toEqual(reference);
  });

  it('accumulates sub-tick frames and delivers inputs during multi-tick frames', () => {
    const seed = 123;
    const tickMs = defaultConfig.tickMs;
    const inputs: Input[] = [{ tick: 25, kind: 'veto' }];

    expect(runWithFrames(seed, inputs, [tickMs - 1e-5]).tick).toBe(0);
    expect(runWithFrames(seed, inputs, [tickMs - 1e-5, 1e-5]).tick).toBe(1);

    const state = runWithFrames(seed, inputs, [24 * tickMs, 2 * tickMs]);
    expect(state.tick).toBe(26);
    expect(state.announcement?.vetoed).toBe(true);
    expect(state).not.toEqual(runWithFrames(seed, [], [26 * tickMs]));
  });
});