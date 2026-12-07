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

export type MoveKind = 'bad' | 'decoy' | 'good';

export function nextCommitMs(previous: number, config: GameConfig): number {
  const slope = (config.beatMs.end - config.beatMs.start) / config.roundMs;
  const candidate = (previous + config.beatMs.start) / (1 - slope);
  return candidate <= config.roundMs ? candidate : previous + config.beatMs.end;
}

export function createMoveBag(seed: number, config: GameConfig): { moves: MoveKind[]; seed: number } {
  // Quotas cover scheduled commits in four equal-time phases, including slots later skipped by the player.
  const phases: number[][] = Array.from({ length: 4 }, () => []);
  for (let ms = config.beatMs.start; Math.ceil(ms / config.tickMs) < Math.ceil(config.roundMs / config.tickMs);
    ms = nextCommitMs(ms, config)) {
    phases[Math.min(3, Math.floor(ms / config.roundMs * 4))].push(ms);
  }
  const moves: MoveKind[] = [];
  for (const phase of phases) {
    if (phase.length === 0) continue;
    const badCount = Math.round(phase.reduce((sum, ms) => sum + ramp(config.badShare, ms, config.roundMs), 0));
    const goodCount = phase.length - badCount;
    const decoyShare = phase.reduce((sum, ms) => sum + ramp(config.decoyShare, ms, config.roundMs), 0) / phase.length;
    const decoyCount = Math.round(goodCount * decoyShare);
    const bag: MoveKind[] = [
      ...Array<MoveKind>(badCount).fill('bad'),
      ...Array<MoveKind>(decoyCount).fill('decoy'),
      ...Array<MoveKind>(goodCount - decoyCount).fill('good'),
    ];
    for (let i = bag.length - 1; i > 0; i--) {
      let draw: number;
      [draw, seed] = random(seed);
      const j = Math.floor(draw * (i + 1));
      [bag[i], bag[j]] = [bag[j], bag[i]];
    }
    moves.push(...bag);
  }
  return { moves, seed };
}

export function generateAnnouncement(
  seed: number, config: GameConfig, lane: number, beat: number,
  startTick: number, commitTick: number, kind: MoveKind | undefined,
): { announcement: Announcement; seed: number } {
  let draw: number;
  if (kind === undefined) {
    [draw, seed] = random(seed);
    if (draw < config.badShare.end) kind = 'bad';
    else {
      [draw, seed] = random(seed);
      kind = draw < config.decoyShare.end ? 'decoy' : 'good';
    }
  }
  const bad = kind === 'bad';
  const decoy = kind === 'decoy';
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