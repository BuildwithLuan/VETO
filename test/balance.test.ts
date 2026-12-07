import { describe, expect, it } from 'vitest';
import { createBot, createGame, observe, step, type BotKind } from '../src';

function meanScore(kind: BotKind): number {
  let total = 0;
  for (let seed = 0; seed < 200; seed++) {
    let state = createGame(seed);
    const bot = createBot(kind, seed ^ 0x9e3779b9);
    while (!state.finished) state = step(state, bot(observe(state)));
    total += state.score;
  }
  return total / 200;
}

describe('balance across 200 seeds', () => {
  it('rewards careful play above jittery, never, and mashing', () => {
    const careful = meanScore('careful');
    const jittery = meanScore('jittery');
    const never = meanScore('never');
    const masher = meanScore('masher');
    console.log({ careful, jittery, never, masher });
    expect(careful).toBeGreaterThan(jittery);
    expect(jittery).toBeGreaterThan(never);
    expect(careful).toBeGreaterThan(masher);
    expect(masher).toBeLessThan(0.6 * careful);
  }, 30000);
});