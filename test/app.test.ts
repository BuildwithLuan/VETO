import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import { createMemoryBoard } from '../src/app/board';
import { bestCatch } from '../src/app/replay';
import { createBot } from '../src/bots';
import { createFixedTickRound } from '../src/input';
import { defaultConfig } from '../src/sim/config';
import { observe } from '../src/sim/game';

const tickMs = defaultConfig.tickMs;
function audio() { return { unlock: vi.fn(), update: vi.fn() }; }

describe('app lifecycle', () => {
  it('excludes the start press, records vetoes, shows a result for six seconds, and restarts', () => {
    const sound = audio();
    const app = createApp({ audio: sound, seed: () => 1 });
    expect(app.phase).toBe('attract');
    app.press(1000);
    expect(app.phase).toBe('round');
    expect(app.inputs).toEqual([]);
    app.press(1000 + 25.5 * tickMs);
    expect(app.inputs).toEqual([{ tick: 25, kind: 'veto' }]);
    app.advance(41_000);
    expect(app.phase).toBe('result');
    expect(app.state?.finished).toBe(true);
    expect(app.board.topFive()).toEqual([app.state?.score]);
    const transitions = sound.update.mock.calls.filter(([a, b]) => b.tick > a.tick);
    expect(transitions).toHaveLength(4800);
    expect(transitions.every(([a, b]) => b.tick === a.tick + 1)).toBe(true);
    app.advance(46_999);
    expect(app.phase).toBe('result');
    app.press(46_999);
    expect(app.phase).toBe('round');
    expect(app.inputs).toEqual([]);
    app.advance(92_999);
    expect(app.phase).toBe('attract');
    expect(app.board.topFive()).toHaveLength(2);
    expect(sound.unlock).toHaveBeenCalledTimes(3);
  });

  it('uses event times for late presses and handles large monotonic clock values', () => {
    const start = 100_000_000;
    const app = createApp({ audio: audio(), seed: () => 3 });
    const reference = createFixedTickRound(3, start);
    app.press(start);
    app.advance(start + 1000);
    const press = start + 25.5 * tickMs;
    app.press(press);
    reference.recordPress(press);
    reference.advance(start + defaultConfig.roundMs);
    app.advance(start + defaultConfig.roundMs);
    expect(app.state).toEqual(reference.state);
  });

  it('does not finish early when the last tick is shorter than a full tick', () => {
    const config = { ...defaultConfig, roundMs: 40_000.0001 };
    const start = 100_000_000;
    const app = createApp({ audio: audio(), seed: () => 3, config });
    const reference = createFixedTickRound(3, start, config);
    app.press(start);
    const beforeEnd = start + config.roundMs - 0.00002;
    app.advance(beforeEnd);
    reference.advance(beforeEnd);
    expect(app.state).toEqual(reference.state);
    expect(app.phase).toBe('round');
    app.advance(start + config.roundMs);
    expect(app.phase).toBe('result');
  });

  it('applies a delayed last-round press after the result without starting another round', () => {
    const app = createApp({ audio: audio(), seed: () => 3 });
    const reference = createFixedTickRound(3, 0);
    const bot = createBot('careful', 88);
    let press = 0;
    for (let tick = 1; tick < 4800; tick++) {
      if (bot(observe(reference.state)).length) { press = (tick + 0.1) * tickMs; break; }
      reference.advance((tick + 0.2) * tickMs);
    }
    expect(press).toBeGreaterThan(0);
    app.press(0);
    app.advance(40_000);
    const originalScore = app.state!.score;
    app.press(press);
    reference.recordPress(press);
    reference.advance(40_000);
    expect(reference.state.score).not.toBe(originalScore);
    expect(app.phase).toBe('result');
    expect(app.roundId).toBe(1);
    expect(app.state).toEqual(reference.state);
    expect(app.board.topFive()).toEqual([reference.state.score]);
    app.press(40_000);
    expect(app.roundId).toBe(2);
    expect(app.inputs).toEqual([]);
  });

  it.fails('routes late previous-round inputs by timestamp after the next round starts', () => {
    function run(reverse: boolean) {
      const app = createApp({ audio: audio(), seed: () => 3 });
      app.press(0);
      app.advance(40_000);
      for (const time of reverse ? [40_001, 39_400] : [39_400, 40_001]) app.press(time);
      expect(app.roundId).toBe(2);
      app.advance(80_001);
      return app.board.topFive();
    }
    expect(run(true)).toEqual(run(false));
  });

  it('produces the same result at different frame rates with delayed inputs', () => {
    const times = [250, 950, 2100, 3150, 5700, 9300, 15000, 24000, 39000];
    function run(hz: number) {
      const app = createApp({ audio: { unlock() {}, update() {} }, seed: () => 55 });
      app.press(100);
      let next = 0;
      for (let frame = 1; frame <= hz * 40; frame++) {
        const now = 100 + frame * 1000 / hz;
        app.advance(now);
        while (next < times.length && now >= 100 + times[next] + 30) app.press(100 + times[next++]);
      }
      expect(next).toBe(times.length);
      return { state: app.state, inputs: app.inputs };
    }
    expect(run(60)).toEqual(run(144));
  });

  it('completes twenty consecutive rounds and saves each score only once', () => {
    const app = createApp({ audio: { unlock() {}, update() {} }, seed: () => 10 });
    for (let round = 0; round < 20; round++) {
      const start = round * 40_001;
      app.press(start);
      expect(app.inputs).toEqual([]);
      app.advance(start + 40_000);
      expect(app.phase).toBe('result');
      expect(app.state?.finished).toBe(true);
      app.advance(start + 40_000);
    }
    expect(app.roundId).toBe(20);
    expect(app.board.topFive()).toHaveLength(5);
    expect(new Set(app.board.topFive()).size).toBe(1);
  });

  it('selects the highest-scoring catch from a deterministic recording', () => {
    const seed = 42;
    const app = createApp({ audio: audio(), seed: () => seed });
    const bot = createBot('careful', 88);
    const states = [];
    const gains: { tick: number; points: number }[] = [];
    app.press(0);
    states.push(app.state!);
    for (let tick = 1; tick <= 4800; tick++) {
      const previous = app.state!;
      if (bot(observe(previous)).length) app.press((tick + 0.1) * tickMs);
      app.advance(tick === 4800 ? 40_000 : (tick + 0.2) * tickMs);
      const state = app.state!;
      states.push(state);
      if (state.caught > previous.caught) gains.push({ tick, points: state.score - previous.score });
    }
    expect(gains.length).toBeGreaterThan(1);
    const highest = Math.max(...gains.map(gain => gain.points));
    const best = gains.find(gain => gain.points === highest)!;
    expect(app.replay?.points).toBe(highest);
    expect(app.replay?.commitTick).toBe(best.tick);
    expect(app.replay?.frames[0].tick).toBe(states[best.tick - 1].announcement?.startTick);
    for (const state of app.replay!.frames) expect(state).toEqual(states[state.tick]);
    expect(bestCatch(seed, [], defaultConfig)).toBeNull();
    app.press(40_001);
    app.advance(80_001);
    expect(app.replay).toBeNull();
  });

  it('retains only the top five for the local day and isolates copies', () => {
    let date = new Date(2026, 11, 8, 23, 59);
    const board = createMemoryBoard(() => date);
    [5, -10, 8, 3, 5, 20, 1].forEach(score => board.add(score));
    expect(board.topFive()).toEqual([20, 8, 5, 5, 3]);
    (board.topFive() as number[]).push(999);
    expect(board.topFive()).toEqual([20, 8, 5, 5, 3]);
    board.replace(1, 25);
    expect(board.topFive()).toEqual([25, 20, 8, 5, 5]);
    board.replace(25, -5);
    expect(board.topFive()).toEqual([20, 8, 5, 5, 3]);
    date = new Date(2026, 11, 9);
    expect(board.topFive()).toEqual([]);
    expect(() => board.add(NaN)).toThrow(RangeError);
  });
});