import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createGame, defaultConfig, observe, step } from '../src';
import { observedBad } from './generator-helpers';

describe('track generator', () => {
  it('only generates avoidable bad moves for arbitrary seeds', () => {
    fc.assert(fc.property(fc.integer(), seed => {
      let state = createGame(seed);
      let checkedBeat = 0;
      while (!state.finished) {
        const view = observe(state);
        const announcement = view.announcement;
        let veto = false;
        if (announcement && announcement.commitTick < Math.ceil(defaultConfig.roundMs / defaultConfig.tickMs)
          && announcement.beat !== checkedBeat) {
          checkedBeat = announcement.beat;
          const hazards = view.hazards.flat();
          const bad = observedBad(state, view);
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

});