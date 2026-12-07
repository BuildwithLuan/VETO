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
  let zonePhase = -1;
  for (const [beat, impactTick] of commits.entries()) {
    if (beat === 0 || config.lanes <= 2) { field.push([]); continue; }
    const forbidden = new Set(Array.from({ length: config.lanes }, (_, lane) => lane)
      .filter(lane => beat >= 4 && field.slice(beat - 3, beat).every(hazards => hazards.some(hazard => hazard.lane === lane))));
    let rng = (seed ^ Math.imul(beat, 0x9e3779b9) ^ 0x7f4a7c15) >>> 0;
    let draw: number;
    [draw, rng] = random(rng);
    const phase = Math.min(3, Math.floor(impactTick * config.tickMs / config.roundMs * 4));
    if (beat === 1 || phase !== zonePhase || draw < (phase === 1 ? 0.03 : 0.06)) {
      zonePhase = phase;
      [draw, rng] = random(rng);
      const [widthDraw] = random(rng);
      const width = Math.min(config.lanes - 1, Math.max(2, Math.floor(2 + widthDraw + config.lanes * ramp(config.badShare, impactTick * config.tickMs, config.roundMs) * 2.3)));
      zone = Array.from({ length: config.lanes }, (_, lane) => lane)
        .filter(lane => config.lanes !== 5 || width < 4 || lane !== 2 || (phase >= 2 && draw < 0.1));
      const size = config.lanes === 5 ? (phase === 1 ? 2 : width) : Math.max(2, config.lanes - 3);
      while (zone.length > size) {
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
    if (draw < 0.001) { field.push([]); continue; }
    const eligible = zone.filter(lane => !forbidden.has(lane));
    if (eligible.length === 0) { field.push([]); continue; }
    [draw, rng] = random(rng);
    const inner = eligible.filter(lane => lane === Math.floor(config.lanes / 2) - 1 || lane === Math.floor(config.lanes / 2) + 1);
    const primary = config.lanes === 5 && inner.length && draw < (phase === 1 ? 0.99 : phase === 2 ? 0.7 : phase === 3 ? 0.1 : 0) ? inner : eligible;
    [draw, rng] = random(rng);
    const retained = previous.filter(lane => primary.includes(lane));
    const retention = phase >= 2 ? 0.99 : 0.9;
    const first = retained.length > 0 && draw < retention
      ? retained[Math.floor(draw / retention * retained.length)] : primary[Math.floor((retained.length ? (draw - retention) / (1 - retention) : draw) * primary.length)];
    const candidates = eligible.filter(lane => {
      if (lane === first) return false;
      return [first, lane].every(hazard => [hazard - 1, hazard + 1]
        .some(neighbour => neighbour >= 0 && neighbour < config.lanes && neighbour !== first && neighbour !== lane));
    });
    [draw, rng] = random(rng);
    const lanes = [first];
    if (draw < (phase === 3 ? 0.9 : phase === 2 ? 0.99 : 0.95) && config.lanes > 3 && candidates.length > 0) {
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