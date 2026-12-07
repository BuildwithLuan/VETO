import { describe, expect, it } from 'vitest';
import { createBot, createGame, observe, type Observation } from '../src';

function observation(impactTick: number | null, commitTick = 100): Observation {
  return {
    ...observe(createGame(1)),
    tick: 10, tickMs: 10, lane: 2, finished: false,
    announcement: { beat: 1, move: 'right', targetLane: 3, startTick: 10, commitTick, vetoed: false },
    hazards: [[], [], [], impactTick === null ? [] : [{ lane: 3, beat: impactTick === commitTick ? 1 : 2, impactTick }], []],
  };
}

function presses(kind: 'masher' | 'never' | 'careful' | 'jittery', seed: number, initial: Observation): number[] {
  const bot = createBot(kind, seed);
  const ticks: number[] = [];
  for (let tick = initial.tick; tick < initial.announcement!.commitTick; tick++) {
    ticks.push(...bot({ ...initial, tick }).map(input => input.tick));
  }
  return ticks;
}

describe('bots', () => {
  it('presses once for the masher and never for the never bot', () => {
    expect(presses('masher', 1, observation(null))).toEqual([11]);
    expect(presses('never', 1, observation(100))).toEqual([]);
  });

  it('reads commit hazards with a 180–320 ms reaction, not decoys', () => {
    const [tick] = presses('careful', 1, observation(100));
    expect(tick).toBeGreaterThanOrEqual(28);
    expect(tick).toBeLessThanOrEqual(42);
    expect(presses('careful', 1, observation(150))).toEqual([]);
    expect(presses('careful', 1, observation(20, 20))).toEqual([]);
  });

  it('false-presses on approximately one quarter of decoys deterministically', () => {
    const count = Array.from({ length: 1000 }, (_, seed) => presses('jittery', seed, observation(150)).length)
      .reduce((sum, value) => sum + value, 0);
    expect(count).toBeGreaterThan(200);
    expect(count).toBeLessThan(300);
    expect(presses('jittery', 12, observation(150))).toEqual(presses('jittery', 12, observation(150)));
  });

  it('ignores hazards beyond two beats and treats a current hazard as bad even with a future one', () => {
    const distant = observation(null);
    distant.hazards[3] = [{ lane: 3, beat: 4, impactTick: 400 }];
    expect(presses('jittery', 1, distant)).toEqual([]);
    distant.hazards[3].push({ lane: 3, beat: 1, impactTick: 100 }, { lane: 3, beat: 2, impactTick: 150 });
    expect(presses('jittery', 1, distant)).toEqual(presses('careful', 1, distant));
  });
});