import { defaultConfig, type GameConfig, ramp } from './config';
import { createMoveBag, generateAnnouncement, nextCommitMs, type Announcement, type Hazard, type Move, type MoveKind } from './generator';

export interface Input {
  tick: number;
  kind: 'veto';
}

export type Rank = 'Rookie' | 'Reviewer' | 'Lead' | 'Principal';

export interface GameState {
  config: GameConfig;
  tick: number;
  seed: number;
  lane: number;
  beat: number;
  nextCommitMs: number;
  moves: MoveKind[];
  announcement: Announcement | null;
  skipNext: boolean;
  stallUntilTick: number;
  recoveryUntilTick: number;
  missFlashUntilTick: number;
  score: number;
  shields: number;
  streak: number;
  bestStreak: number;
  caught: number;
  badMoves: number;
  falseAlarms: number;
  finished: boolean;
  rank: Rank | null;
}

export interface Observation {
  tick: number;
  tickMs: number;
  config: GameConfig;
  roundTicks: number;
  lane: number;
  beat: number;
  previousCommitTick: number;
  nextCommitTick: number;
  announcement: { beat: number; move: Move; targetLane: number; startTick: number; commitTick: number; vetoed: boolean } | null;
  hazards: Hazard[][];
  approachingHazards: (Hazard & { spawnTick: number })[];
  score: number;
  shields: number;
  streak: number;
  bestStreak: number;
  multiplier: number;
  caught: number;
  badMoves: number;
  falseAlarms: number;
  stallUntilTick: number;
  recoveryUntilTick: number;
  missFlashUntilTick: number;
  finished: boolean;
  rank: Rank | null;
}

function toTick(ms: number, tickMs: number): number {
  return Math.ceil(ms / tickMs);
}

export function createGame(seed: number, config: GameConfig = defaultConfig): GameState {
  const numbers = [config.tickMs, config.roundMs, config.lanes, config.beatMs.start, config.beatMs.end,
    config.leadMs.start, config.leadMs.end, config.badShare.start, config.badShare.end,
    config.decoyShare.start, config.decoyShare.end, config.stallMs, config.recoveryMs, config.missFlashMs,
    config.initialShields, config.caughtPoints, config.falseAlarmPoints, config.goodPoints,
    config.streakPerMultiplier, config.maxMultiplier, config.rankThresholds.reviewer,
    config.rankThresholds.lead, config.rankThresholds.principal];
  if (!numbers.every(Number.isFinite)
    || config.lanes < 2 || !Number.isInteger(config.lanes) || config.tickMs <= 0 || config.roundMs <= 0
    || config.beatMs.start <= 0 || config.beatMs.end <= 0
    || config.leadMs.start <= 0 || config.leadMs.end <= 0
    || config.leadMs.start >= config.beatMs.start || config.leadMs.end >= config.beatMs.end
    || config.beatMs.end - config.beatMs.start >= config.roundMs
    || config.badShare.start < 0 || config.badShare.end < 0 || config.badShare.start > 1 || config.badShare.end > 1
    || config.decoyShare.start < 0 || config.decoyShare.end < 0 || config.decoyShare.start > 1 || config.decoyShare.end > 1) {
    throw new RangeError('Invalid game configuration');
  }
  let previousCommitTick = 0;
  for (let ms = config.beatMs.start, beat = 1; toTick(ms, config.tickMs) < toTick(config.roundMs, config.tickMs);
    ms = nextCommitMs(ms, config), beat++) {
    const commitTick = toTick(ms, config.tickMs);
    const lead = beat === 1 ? config.leadMs.start : ramp(config.leadMs, ms, config.roundMs);
    const startTick = Math.max(1, previousCommitTick, toTick(ms - lead, config.tickMs));
    if (startTick + 1 >= commitTick) throw new RangeError('Announcement window is too short');
    previousCommitTick = commitTick;
  }
  const copy = { ...config, beatMs: { ...config.beatMs }, leadMs: { ...config.leadMs },
    badShare: { ...config.badShare }, decoyShare: { ...config.decoyShare }, rankThresholds: { ...config.rankThresholds } };
  const bag = createMoveBag(seed >>> 0, copy);
  return {
    config: copy, tick: 0, seed: bag.seed, lane: Math.floor(config.lanes / 2), beat: 1,
    nextCommitMs: config.beatMs.start, moves: bag.moves, announcement: null, skipNext: false,
    stallUntilTick: 0, recoveryUntilTick: 0, missFlashUntilTick: 0,
    score: 0, shields: config.initialShields, streak: 0, bestStreak: 0,
    caught: 0, badMoves: 0, falseAlarms: 0, finished: false, rank: null,
  };
}

function advanceBeat(state: GameState): GameState {
  return { ...state, beat: state.beat + 1,
    nextCommitMs: nextCommitMs(state.nextCommitMs, state.config) };
}

function rank(state: GameState): Rank {
  const precision = state.caught + state.falseAlarms === 0 ? 0 : state.caught / (state.caught + state.falseAlarms);
  const recall = state.badMoves === 0 ? 0 : state.caught / state.badMoves;
  const quality = Math.min(precision, recall);
  if (quality >= state.config.rankThresholds.principal) return 'Principal';
  if (quality >= state.config.rankThresholds.lead) return 'Lead';
  if (quality >= state.config.rankThresholds.reviewer) return 'Reviewer';
  return 'Rookie';
}

function resolve(state: GameState, announcement: Announcement): GameState {
  const { config, tick } = state;
  const bad = announcement.hazards.some(hazard => hazard.lane === announcement.targetLane && hazard.beat === announcement.beat);
  if (bad) state = { ...state, badMoves: state.badMoves + 1 };
  if (announcement.vetoed && bad) {
    const streak = state.streak + 1;
    const multiplier = Math.min(config.maxMultiplier, 1 + Math.floor(state.streak / config.streakPerMultiplier));
    state = { ...state, caught: state.caught + 1, streak, bestStreak: Math.max(state.bestStreak, streak),
      score: state.score + config.caughtPoints * multiplier };
  } else if (announcement.vetoed) {
    state = { ...state, falseAlarms: state.falseAlarms + 1, streak: 0, score: state.score + config.falseAlarmPoints,
      skipNext: true, stallUntilTick: tick + toTick(config.stallMs, config.tickMs) };
  } else if (bad) {
    state = { ...state, lane: announcement.targetLane, shields: Math.max(0, state.shields - 1), streak: 0,
      recoveryUntilTick: tick + toTick(config.recoveryMs, config.tickMs) };
  } else {
    const streak = state.streak + 1;
    state = { ...state, lane: announcement.targetLane, score: state.score + config.goodPoints,
      streak, bestStreak: Math.max(state.bestStreak, streak) };
  }
  return advanceBeat({ ...state, announcement: null });
}

export function step(previous: GameState, inputs: readonly Input[]): GameState {
  if (previous.finished) return previous;
  let state: GameState = { ...previous, tick: previous.tick + 1 };
  const { config, tick } = state;
  if (tick >= toTick(config.roundMs, config.tickMs)) {
    return { ...state, announcement: null, finished: true, rank: rank(state) };
  }
  while (true) {
    if (state.announcement) {
      if (tick < state.announcement.commitTick) break;
      state = resolve(state, state.announcement);
      continue;
    }
    const commitTick = toTick(state.nextCommitMs, config.tickMs);
    const leadMs = state.beat === 1 ? config.leadMs.start : ramp(config.leadMs, state.nextCommitMs, config.roundMs);
    const announceTick = toTick(state.nextCommitMs - leadMs, config.tickMs);
    if (tick < announceTick) break;
    if (state.skipNext) {
      state = advanceBeat({ ...state, skipNext: false });
    } else {
      const generated = generateAnnouncement(state.seed, config, state.lane, state.beat, announceTick, commitTick, state.moves[state.beat - 1]);
      state = { ...state, seed: generated.seed, announcement: generated.announcement };
    }
  }
  if (inputs.some(input => input.tick === tick && input.kind === 'veto')) {
    if (state.announcement && !state.announcement.vetoed) {
      state = { ...state, announcement: { ...state.announcement, vetoed: true } };
    } else if (!state.announcement) {
      state = { ...state, missFlashUntilTick: tick + toTick(config.missFlashMs, config.tickMs) };
    }
  }
  return state;
}

const schedules = new WeakMap<GameConfig, { timing: number[]; commits: number[]; lastMs: number }>();

function scheduledTick(config: GameConfig, beat: number): number {
  if (beat <= 0) return 0;
  const timing = [config.tickMs, config.roundMs, config.beatMs.start, config.beatMs.end];
  let schedule = schedules.get(config);
  if (!schedule || timing.some((value, index) => value !== schedule!.timing[index])) {
    schedule = { timing, commits: [0], lastMs: config.beatMs.start };
    schedules.set(config, schedule);
  }
  while (schedule.commits.length <= beat) {
    schedule.commits.push(toTick(schedule.lastMs, config.tickMs));
    schedule.lastMs = nextCommitMs(schedule.lastMs, config);
  }
  return schedule.commits[beat];
}

/**
 * Future announcements are projected with no additional inputs, using the current
 * veto and skip state. A later input can change their lanes or remove them; the
 * already-open announcement is authoritative. Each hazard enters three scheduled
 * beats before its announcement's commit (or at tick 0 for the first three).
 * Decoys retain their earlier impact tick, so their travel time is shorter.
 */
function approachingHazards(state: GameState): (Hazard & { spawnTick: number })[] {
  const hazards: (Hazard & { spawnTick: number })[] = [];
  const lastBeat = state.beat + 2;
  let projected = state;
  while (!projected.finished && projected.beat <= lastBeat) {
    const announcement = projected.announcement;
    if (announcement) {
      const spawnTick = scheduledTick(state.config, announcement.beat - 3);
      for (const hazard of announcement.hazards) {
        if (spawnTick <= state.tick && hazard.impactTick >= state.tick) hazards.push({ ...hazard, spawnTick });
      }
    }
    const lead = projected.beat === 1 ? projected.config.leadMs.start
      : ramp(projected.config.leadMs, projected.nextCommitMs, projected.config.roundMs);
    const eventTick = announcement ? announcement.commitTick : toTick(projected.nextCommitMs - lead, projected.config.tickMs);
    const tick = Math.max(projected.tick + 1, eventTick);
    projected = step({ ...projected, tick: tick - 1 }, []);
  }
  return hazards;
}

export function observe(state: GameState): Observation {
  const announcement = state.announcement;
  const config = state.config;
  return {
    tick: state.tick, tickMs: config.tickMs, roundTicks: toTick(config.roundMs, config.tickMs),
    config: { ...config, beatMs: { ...config.beatMs }, leadMs: { ...config.leadMs },
      badShare: { ...config.badShare }, decoyShare: { ...config.decoyShare }, rankThresholds: { ...config.rankThresholds } },
    lane: state.lane, beat: state.beat, previousCommitTick: scheduledTick(config, state.beat - 1),
    nextCommitTick: toTick(state.nextCommitMs, config.tickMs), finished: state.finished, rank: state.rank,
    score: state.score, shields: state.shields, streak: state.streak, bestStreak: state.bestStreak,
    multiplier: Math.min(config.maxMultiplier, 1 + Math.floor(state.streak / config.streakPerMultiplier)),
    caught: state.caught, badMoves: state.badMoves, falseAlarms: state.falseAlarms,
    stallUntilTick: state.stallUntilTick, recoveryUntilTick: state.recoveryUntilTick, missFlashUntilTick: state.missFlashUntilTick,
    announcement: announcement && { beat: announcement.beat, move: announcement.move, targetLane: announcement.targetLane,
      startTick: announcement.startTick, commitTick: announcement.commitTick, vetoed: announcement.vetoed },
    hazards: Array.from({ length: config.lanes }, (_, lane) =>
      (announcement?.hazards ?? []).filter(hazard => hazard.lane === lane && hazard.impactTick >= state.tick).map(hazard => ({ ...hazard }))),
    approachingHazards: approachingHazards(state),
  };
}