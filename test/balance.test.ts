import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createGame, defaultConfig, observe, ramp, step } from '../src';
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

  it('tracks realized bad and decoy shares within five percentage points', () => {
    const bands = Array.from({ length: 4 }, () => ({ count: 0, bad: 0, decoy: 0, expectedBad: 0, expectedDecoy: 0 }));
    const seeds = fc.sample(fc.integer(), { seed: 2027, numRuns: 200 });
    for (const seed of seeds) {
      let state = createGame(seed);
      let checkedBeat = 0;
      while (!state.finished) {
        const view = observe(state);
        const announcement = view.announcement;
        let inputs: { tick: number; kind: 'veto' }[] = [];
        if (announcement && announcement.commitTick < Math.ceil(defaultConfig.roundMs / defaultConfig.tickMs)
          && announcement.beat !== checkedBeat) {
          checkedBeat = announcement.beat;
          const hazards = view.hazards[announcement.targetLane];
          const bad = hazards.some(hazard => hazard.beat === announcement.beat);
          const decoy = !bad && hazards.some(hazard => hazard.beat === announcement.beat + 1 || hazard.beat === announcement.beat + 2);
          const commitMs = state.nextCommitMs;
          const band = bands[Math.min(3, Math.floor(commitMs / defaultConfig.roundMs * 4))];
          band.count++;
          band.bad += Number(bad);
          band.decoy += Number(decoy);
          band.expectedBad += ramp(defaultConfig.badShare, commitMs, defaultConfig.roundMs);
          if (!bad) band.expectedDecoy += ramp(defaultConfig.decoyShare, commitMs, defaultConfig.roundMs);
          if (bad) inputs = [{ tick: state.tick + 1, kind: 'veto' }];
        }
        state = step(state, inputs);
      }
    }
    for (const [phase, band] of bands.entries()) {
      console.log({ phase: phase + 1, bad: band.bad / band.count, expectedBad: band.expectedBad / band.count,
        decoy: band.decoy / (band.count - band.bad), expectedDecoy: band.expectedDecoy / (band.count - band.bad) });
      expect(band.count).toBeGreaterThan(1000);
      expect(Math.abs(band.bad / band.count - band.expectedBad / band.count)).toBeLessThanOrEqual(0.05);
      expect(Math.abs(band.decoy / (band.count - band.bad) - band.expectedDecoy / (band.count - band.bad))).toBeLessThanOrEqual(0.05);
    }
  }, 30000);
});