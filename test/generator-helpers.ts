import type { GameState, Observation } from '../src';

export function observedBad(_state: GameState, view: Observation): boolean {
  const announcement = view.announcement;
  return !!announcement && view.hazards[announcement.targetLane].some(hazard => hazard.beat === announcement.beat);
}