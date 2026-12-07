import { describe, expect, it } from 'vitest';
import { defaultConfig } from '../src';
import { assertMasherBalance, mean, scores } from './balance-helpers';

describe('balance across 200 seeds', () => {
  it('rewards careful play above jittery, never, and mashing', () => {
    const carefulScores = scores('careful', defaultConfig);
    const masherScores = scores('masher', defaultConfig);
    const careful = mean(carefulScores);
    const jittery = mean(scores('jittery', defaultConfig));
    const never = mean(scores('never', defaultConfig));
    const masher = mean(masherScores);
    console.log({ careful, jittery, never, masher });
    expect(careful).toBeGreaterThan(jittery);
    expect(jittery).toBeGreaterThan(never);
    expect(careful).toBeGreaterThan(masher);
    expect(masher).toBeLessThan(0.6 * careful);
    assertMasherBalance(carefulScores, masherScores);
    carefulScores.forEach((score, seed) => expect(score, `seed ${seed}`).toBeGreaterThan(masherScores[seed]));
  }, 30000);
});