import type { Input, Observation } from '../sim/game';
import { random } from '../sim/prng';

export type BotKind = 'masher' | 'never' | 'careful' | 'jittery';
export type Bot = (observation: Observation) => Input[];

export function createBot(kind: BotKind, seed: number): Bot {
  let rng = seed >>> 0;
  let beat: number | null = null;
  let pressTick: number | null = null;
  return observation => {
    const announcement = observation.announcement;
    if (!announcement || observation.finished) {
      beat = null;
      pressTick = null;
      return [];
    }
    if (beat !== announcement.beat) {
      beat = announcement.beat;
      pressTick = null;
      if (kind === 'masher') {
        pressTick = observation.tick + 1;
      } else if (kind !== 'never') {
        const hazards = observation.hazards[announcement.targetLane];
        const bad = hazards.some(hazard => hazard.beat === announcement.beat);
        const decoy = hazards.some(hazard => hazard.beat === announcement.beat + 1 || hazard.beat === announcement.beat + 2);
        let falsePress = false;
        if (kind === 'jittery' && decoy && !bad) {
          let draw: number;
          [draw, rng] = random(rng);
          falsePress = draw < 0.25;
        }
        if (bad || falsePress) {
          let draw: number;
          [draw, rng] = random(rng);
          const delay = 180 + draw * 140;
          pressTick = announcement.startTick + Math.ceil(delay / observation.tickMs);
        }
      }
    }
    if (pressTick !== null && pressTick <= observation.tick + 1 && observation.tick + 1 < announcement.commitTick && !announcement.vetoed) {
      pressTick = null;
      return [{ tick: observation.tick + 1, kind: 'veto' }];
    }
    return [];
  };
}