import { type GameConfig, ramp } from './config';
import { random } from './prng';

export type Move = 'left' | 'right' | 'stay';

export interface Hazard {
  lane: number;
  beat: number;
  impactTick: number;
}

export interface Announcement {
  beat: number;
  move: Move;
  targetLane: number;
  startTick: number;
  commitTick: number;
  hazards: Hazard[];
  vetoed: boolean;
}

export function generateAnnouncement(
  seed: number, config: GameConfig, lane: number, beat: number,
  startTick: number, commitTick: number, commitMs: number,
): { announcement: Announcement; seed: number } {
  let draw: number;
  [draw, seed] = random(seed);
  const bad = draw < ramp(config.badShare, commitMs, config.roundMs);
  const decoy = !bad && draw < ramp(config.badShare, commitMs, config.roundMs)
    + ramp(config.decoyShare, commitMs, config.roundMs);
  const choices: Move[] = [];
  if (lane > 0) choices.push('left');
  if (!bad) choices.push('stay');
  if (lane < config.lanes - 1) choices.push('right');
  [draw, seed] = random(seed);
  const move = choices[Math.floor(draw * choices.length)];
  const targetLane = lane + (move === 'left' ? -1 : move === 'right' ? 1 : 0);
  const hazards: Hazard[] = bad
    ? [{ lane: targetLane, beat, impactTick: commitTick }]
    : decoy
      ? [{ lane: targetLane, beat: beat - 0.5, impactTick: Math.floor((startTick + commitTick) / 2) }]
      : [];
  return { announcement: { beat, move, targetLane, startTick, commitTick, hazards, vetoed: false }, seed };
}