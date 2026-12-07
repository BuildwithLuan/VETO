import { defaultConfig, type GameConfig, ramp } from './config';
import { generateAnnouncement, type Announcement, type Hazard, type Move } from './generator';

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
  lane: number;
  announcement: { beat: number; move: Move; targetLane: number; startTick: number; commitTick: number; vetoed: boolean } | null;
  hazards: Hazard[][];
  finished: boolean;
}

function toTick(ms: number, tickMs: number): number {
  return Math.ceil(ms / tickMs - 1e-9);
}

export function createGame(seed: number, config: GameConfig = defaultConfig): GameState {
  if (config.lanes < 2 || !Number.isInteger(config.lanes) || config.tickMs <= 0 || config.roundMs <= 0
    || config.beatMs.start <= 0 || config.beatMs.end <= 0
    || config.leadMs.start <= 0 || config.leadMs.end <= 0
    || config.leadMs.start >= config.beatMs.start || config.leadMs.end >= config.beatMs.end
    || config.badShare.start < 0 || config.badShare.end < 0
    || config.decoyShare.start < 0 || config.decoyShare.end < 0
    || config.badShare.start + config.decoyShare.start > 1 || config.badShare.end + config.decoyShare.end > 1) {
    throw new RangeError('Invalid game configuration');
  }
  const copy = { ...config, beatMs: { ...config.beatMs }, leadMs: { ...config.leadMs },
    badShare: { ...config.badShare }, decoyShare: { ...config.decoyShare } };
  return {
    config: copy, tick: 0, seed: seed >>> 0, lane: Math.floor(config.lanes / 2), beat: 1,
    nextCommitMs: config.beatMs.start, announcement: null, skipNext: false,
    stallUntilTick: 0, recoveryUntilTick: 0, missFlashUntilTick: 0,
    score: 0, shields: config.initialShields, streak: 0, bestStreak: 0,
    caught: 0, badMoves: 0, falseAlarms: 0, finished: false, rank: null,
  };
}

function advanceBeat(state: GameState): GameState {
  return { ...state, beat: state.beat + 1,
    nextCommitMs: state.nextCommitMs + ramp(state.config.beatMs, state.nextCommitMs, state.config.roundMs) };
}

// The spec leaves rank thresholds open; both precision and recall must meet each threshold.
function rank(state: GameState): Rank {
  const precision = state.caught + state.falseAlarms === 0 ? 0 : state.caught / (state.caught + state.falseAlarms);
  const recall = state.badMoves === 0 ? 0 : state.caught / state.badMoves;
  const quality = Math.min(precision, recall);
  if (quality >= 0.9 && state.shields > 0) return 'Principal';
  if (quality >= 0.7) return 'Lead';
  if (quality >= 0.4) return 'Reviewer';
  return 'Rookie';
}

export function step(previous: GameState, inputs: readonly Input[]): GameState {
  if (previous.finished) return previous;
  let state: GameState = { ...previous, tick: previous.tick + 1 };
  const { config, tick } = state;
  const commitTick = toTick(state.nextCommitMs, config.tickMs);
  const announceTick = toTick(state.nextCommitMs - ramp(config.leadMs, state.nextCommitMs, config.roundMs), config.tickMs);
  if (!state.announcement && commitTick <= toTick(config.roundMs, config.tickMs) && tick >= announceTick) {
    if (state.skipNext || tick < state.recoveryUntilTick || tick < state.stallUntilTick) {
      state = advanceBeat({ ...state, skipNext: false });
    } else {
      const generated = generateAnnouncement(state.seed, config, state.lane, state.beat, tick, commitTick, state.nextCommitMs);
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
  const announcement = state.announcement;
  if (announcement && tick >= announcement.commitTick) {
    const bad = announcement.hazards.some(hazard => hazard.lane === announcement.targetLane && hazard.beat === announcement.beat);
    if (bad) state = { ...state, badMoves: state.badMoves + 1 };
    if (announcement.vetoed && bad) {
      const streak = state.streak + 1;
      const multiplier = Math.min(config.maxMultiplier, 1 + Math.floor(streak / config.streakPerMultiplier));
      state = { ...state, caught: state.caught + 1, streak, bestStreak: Math.max(state.bestStreak, streak),
        score: state.score + config.caughtPoints * multiplier };
    } else if (announcement.vetoed) {
      state = { ...state, falseAlarms: state.falseAlarms + 1, streak: 0, score: state.score + config.falseAlarmPoints,
        skipNext: true, stallUntilTick: tick + toTick(config.stallMs, config.tickMs) };
    } else if (bad) {
      state = { ...state, lane: announcement.targetLane, shields: Math.max(0, state.shields - 1), streak: 0,
        recoveryUntilTick: tick + toTick(config.recoveryMs, config.tickMs) };
    } else {
      state = { ...state, lane: announcement.targetLane, score: state.score + config.goodPoints };
    }
    state = advanceBeat({ ...state, announcement: null });
  }
  if (tick >= toTick(config.roundMs, config.tickMs)) {
    state = { ...state, announcement: null, finished: true, rank: rank(state) };
  }
  return state;
}

export function observe(state: GameState): Observation {
  const announcement = state.announcement;
  return {
    tick: state.tick, tickMs: state.config.tickMs, lane: state.lane, finished: state.finished,
    announcement: announcement && { beat: announcement.beat, move: announcement.move, targetLane: announcement.targetLane,
      startTick: announcement.startTick, commitTick: announcement.commitTick, vetoed: announcement.vetoed },
    hazards: Array.from({ length: state.config.lanes }, (_, lane) =>
      (announcement?.hazards ?? []).filter(hazard => hazard.lane === lane && hazard.impactTick >= state.tick).map(hazard => ({ ...hazard }))),
  };
}