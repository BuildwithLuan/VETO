import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createGame, defaultConfig, observe, ramp, step } from '../src';

describe('track generator', () => {
  it('only generates avoidable bad moves for arbitrary seeds', () => {
    fc.assert(fc.property(fc.integer(), seed => {
      let state = createGame(seed);
      let checkedBeat = 0;
      while (!state.finished) {
        const view = observe(state);
        const announcement = view.announcement;
        let veto = false;
        if (announcement && announcement.beat !== checkedBeat) {
          checkedBeat = announcement.beat;
          const hazards = view.hazards.flat();
          const bad = hazards.some(hazard => hazard.lane === announcement.targetLane && hazard.beat === announcement.beat);
          if (bad) {
            expect(hazards.some(hazard => hazard.lane === state.lane && hazard.beat === announcement.beat)).toBe(false);
            const lane = state.lane;
            const caught = state.caught;
            state = step(state, [{ tick: state.tick + 1, kind: 'veto' }]);
            while (state.announcement && !state.finished) state = step(state, []);
            expect(state.lane).toBe(lane);
            expect(state.caught).toBe(caught + Number(announcement.commitTick < Math.ceil(state.config.roundMs / state.config.tickMs)));
            veto = true;
          }
        }
        if (!veto) state = step(state, []);
      }
    }), { seed: 2026, numRuns: 100 });
  }, 30000);

  it('tracks the configured bad and decoy ramps within five percentage points', () => {
    const bands = Array.from({ length: 4 }, () => ({ count: 0, bad: 0, decoy: 0, expectedBad: 0, expectedDecoy: 0 }));
    const seeds = fc.sample(fc.integer(), { seed: 2027, numRuns: 200 });
    for (const seed of seeds) {
      let state = createGame(seed);
      let checkedBeat = 0;
      while (!state.finished) {
        const view = observe(state);
        const announcement = view.announcement;
        let inputs: { tick: number; kind: 'veto' }[] = [];
        if (announcement && announcement.beat !== checkedBeat) {
          checkedBeat = announcement.beat;
          const hazards = view.hazards[announcement.targetLane];
          const bad = hazards.some(hazard => hazard.beat === announcement.beat);
          const decoy = hazards.some(hazard => hazard.beat < announcement.beat);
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
    for (const band of bands) {
      expect(band.count).toBeGreaterThan(1000);
      expect(Math.abs(band.bad / band.count - band.expectedBad / band.count)).toBeLessThanOrEqual(0.05);
      expect(Math.abs(band.decoy / (band.count - band.bad) - band.expectedDecoy / (band.count - band.bad))).toBeLessThanOrEqual(0.05);
    }
  }, 30000);
});