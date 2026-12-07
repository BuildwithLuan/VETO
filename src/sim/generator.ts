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

export function createMoveBag(seed: number, config: GameConfig): { moves: MoveKind[]; bags: MoveKind[][]; seed: number } {
  // Quotas cover scheduled commits in four equal-time phases, including slots later skipped by the player.
  const phases: number[][] = Array.from({ length: 4 }, () => []);
  for (let ms = config.beatMs.start; Math.ceil(ms / config.tickMs) < Math.ceil(config.roundMs / config.tickMs);
    ms = nextCommitMs(ms, config)) {
    phases[Math.min(3, Math.floor(ms / config.roundMs * 4))].push(ms);
  }
  const moves: MoveKind[] = [];
  const bags: MoveKind[][] = [];
  for (const phase of phases) {
    if (phase.length === 0) { bags.push([]); continue; }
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
    bags.push(bag);
  }
  return { moves, bags, seed };
}

export function createField(seed: number, config: GameConfig): Hazard[][] {
  const commits = [0];
  let ms = config.beatMs.start;
  while (commits.length < 4 || commits[commits.length - 1] < Math.ceil(config.roundMs / config.tickMs)) {
    commits.push(Math.ceil(ms / config.tickMs));
    ms = nextCommitMs(ms, config);
  }
  for (let i = 0; i < 2; i++) {
    commits.push(Math.ceil(ms / config.tickMs));
    ms = nextCommitMs(ms, config);
  }
  const field: Hazard[][] = [];
  // A slowly changing hazard zone leaves safe routes without locking beats to a fixed pattern.
  let zone: number[] = [];
  for (const [beat, impactTick] of commits.entries()) {
    if (beat === 0 || config.lanes <= 2) { field.push([]); continue; }
    const forbidden = new Set(Array.from({ length: config.lanes }, (_, lane) => lane)
      .filter(lane => beat >= 4 && field.slice(beat - 3, beat).every(hazards => hazards.some(hazard => hazard.lane === lane))));
    let rng = (seed ^ Math.imul(beat, 0x9e3779b9) ^ 0x7f4a7c15) >>> 0;
    let draw: number;
    [draw, rng] = random(rng);
    if (beat === 1 || draw < 0.06) {
      zone = Array.from({ length: config.lanes }, (_, lane) => lane);
      while (zone.length > Math.max(2, config.lanes - 3)) {
        [draw, rng] = random(rng);
        zone.splice(Math.floor(draw * zone.length), 1);
      }
    }
    [draw, rng] = random(rng);
    const previous = field[beat - 1].map(hazard => hazard.lane);
    if (beat > 1 && draw < 0.05 && previous.every(lane => !forbidden.has(lane) && zone.includes(lane))
      && (beat < 3 || previous.join(',') !== field[beat - 2].map(hazard => hazard.lane).join(','))) {
      field.push(previous.map(lane => ({ lane, beat, impactTick })));
      continue;
    }
    [draw, rng] = random(rng);
    if (draw < 0.01) { field.push([]); continue; }
    const eligible = zone.filter(lane => !forbidden.has(lane));
    if (eligible.length === 0) { field.push([]); continue; }
    [draw, rng] = random(rng);
    const retained = previous.filter(lane => eligible.includes(lane));
    const first = retained.length > 0 && draw < 0.9
      ? retained[Math.floor(draw / 0.9 * retained.length)] : eligible[Math.floor((retained.length ? (draw - 0.9) / 0.1 : draw) * eligible.length)];
    const candidates = eligible.filter(lane => {
      if (lane === first) return false;
      return [first, lane].every(hazard => [hazard - 1, hazard + 1]
        .some(neighbour => neighbour >= 0 && neighbour < config.lanes && neighbour !== first && neighbour !== lane));
    });
    [draw, rng] = random(rng);
    const lanes = [first];
    if (draw < 0.95 && config.lanes > 3 && candidates.length > 0) {
      [draw, rng] = random(rng);
      const recent = candidates.filter(lane => field.slice(Math.max(1, beat - 3), beat)
        .some(hazards => hazards.some(hazard => hazard.lane === lane)));
      const pool = recent.length > 0 && draw < 0.98 ? recent : candidates;
      [draw, rng] = random(rng);
      lanes.push(pool[Math.floor(draw * pool.length)]);
    }
    lanes.sort((a, b) => a - b);
    [draw] = random(rng);
    if (draw < 0.15 && lanes.join(',') === previous.join(',')) {
      if (lanes.length === 2) lanes.splice(Math.floor(draw / 0.15 * 2), 1);
      else if (eligible.length > 1) lanes[0] = eligible.find(lane => lane !== lanes[0])!;
    }
    field.push(lanes.map(lane => ({ lane, beat, impactTick })));
  }
  return field;
}

export function generateAnnouncement(
  seed: number, config: GameConfig, lane: number, beat: number,
  startTick: number, commitTick: number, kind: MoveKind | undefined, field: Hazard[][],
): { announcement: Announcement; seed: number; consumed: boolean } {
  const hazards = field[beat] ?? [];
  const occupied = (target: number) => hazards.some(hazard => hazard.lane === target);
  const future = (target: number) => [beat + 1, beat + 2].some(b => field[b]?.some(hazard => hazard.lane === target));
  const candidates: Move[] = [];
  if (lane > 0) candidates.push('left');
  candidates.push('stay');
  if (lane < config.lanes - 1) candidates.push('right');
  const target = (move: Move) => lane + (move === 'left' ? -1 : move === 'right' ? 1 : 0);
  const escape = occupied(lane);
  const choices: Record<MoveKind, Move[]> = { bad: [], decoy: [], good: [] };
  for (const move of candidates) {
    const destination = target(move);
    if (occupied(destination)) choices.bad.push(move);
    else if (future(destination)) choices.decoy.push(move);
    else choices.good.push(move);
  }
  const selected: MoveKind = escape ? 'good' : kind && choices[kind].length > 0
    ? kind : (['bad', 'decoy', 'good'] as const).find(candidate => choices[candidate].length > 0)!;
  const escapeChoices = candidates.filter(move => !occupied(target(move)));
  const safeEscape = escapeChoices.filter(move => !future(target(move)));
  const available = escape ? (safeEscape.length ? safeEscape : escapeChoices) : choices[selected];
  const [draw, nextSeed] = random(seed);
  seed = nextSeed;
  const move = available[Math.floor(draw * available.length)];
  const targetLane = lane + (move === 'left' ? -1 : move === 'right' ? 1 : 0);
  return { announcement: { beat, move, targetLane, startTick, commitTick, hazards, vetoed: false }, seed,
    consumed: !escape && selected === kind };
}