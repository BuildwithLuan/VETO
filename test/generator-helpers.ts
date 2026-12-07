import { expect } from 'vitest';
import type { GameState, Observation } from '../src';

export function observedBad(state: GameState, view: Observation): boolean {
  const announcement = view.announcement;
  expect(announcement).not.toBeNull();
  expect(state.announcement).not.toBeNull();
  const actual = state.announcement!.hazards.filter(hazard => hazard.lane === state.announcement!.targetLane
    && hazard.beat === state.announcement!.beat);
  const observed = view.hazards[announcement!.targetLane].filter(hazard => hazard.beat === announcement!.beat);
  expect(observed).toEqual(actual);
  return actual.length > 0;
}