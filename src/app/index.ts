import { createFixedTickRound, type FixedTickRound } from '../input';
import { defaultConfig, type GameConfig } from '../sim/config';
import type { GameState, Input } from '../sim/game';
import type { GameAudio } from '../audio';
import { createMemoryBoard, type TodayBoard } from './board';
import { bestCatch, type CatchReplay } from './replay';

export type AppPhase = 'attract' | 'round' | 'result';
export interface AppOptions {
  audio: Pick<GameAudio, 'unlock' | 'update'>;
  board?: TodayBoard;
  seed?: () => number;
  config?: GameConfig;
}

export interface App {
  readonly phase: AppPhase;
  readonly roundId: number;
  readonly state: GameState | null;
  readonly inputs: readonly Input[];
  readonly replay: CatchReplay | null;
  readonly board: TodayBoard;
  press(time: number): void;
  advance(time: number): void;
}

export function createApp(options: AppOptions): App {
  const config = options.config ?? defaultConfig;
  const board = options.board ?? createMemoryBoard();
  const seed = options.seed ?? (() => Math.floor(Math.random() * 0x100000000));
  let phase: AppPhase = 'attract';
  let round: FixedTickRound | null = null;
  let previousRound: { round: FixedTickRound; start: number; seed: number; scoreId: string } | null = null;
  let scoreId: string | null = null;
  let roundSeed = 0;
  let start = 0;
  let roundId = 0;
  let replay: CatchReplay | null = null;

  function advance(time: number): void {
    if (!Number.isFinite(time)) throw new RangeError('Invalid time');
    if (phase === 'round' && round) {
      const endTick = Math.ceil(config.roundMs / config.tickMs);
      const target = time >= start + config.roundMs ? endTick
        : Math.min(endTick - 1, Math.max(0, Math.floor((time - start) / config.tickMs + 1e-9)));
      while (round.state.tick < target) {
        const previous = round.state;
        const nextTick = previous.tick + 1;
        const tickStart = start + nextTick * config.tickMs;
        const nextBoundary = Math.min(start + config.roundMs, tickStart + config.tickMs);
        const current = round.advance(nextTick === endTick ? start + config.roundMs
          : tickStart + (nextBoundary - tickStart) / 2);
        options.audio.update(previous, current);
      }
      if (round.state.finished) {
        replay = bestCatch(roundSeed, round.inputs, config);
        scoreId = board.add(round.state.score);
        phase = 'result';
      }
    }
    if (phase === 'result' && time >= start + config.roundMs + 6000) phase = 'attract';
  }

  return {
    get phase() { return phase; },
    get roundId() { return roundId; },
    get state() { return round?.state ?? null; },
    get inputs() { return round?.inputs ?? []; },
    get replay() { return replay; },
    board,
    advance,
    press(time) {
      options.audio.unlock();
      if (!Number.isFinite(time)) throw new RangeError('Invalid time');
      if (round && time < start) {
        if (previousRound && time >= previousRound.start && time < previousRound.start + config.roundMs) {
          const score = previousRound.round.state.score;
          if (previousRound.round.recordPress(time)) {
            board.replace(score, previousRound.round.state.score, previousRound.scoreId);
            if (phase === 'round') replay = bestCatch(previousRound.seed, previousRound.round.inputs, config);
          }
        }
        return;
      }
      if (round?.state.finished && time < start + config.roundMs) {
        const score = round.state.score;
        if (round.recordPress(time)) {
          board.replace(score, round.state.score, scoreId ?? undefined);
          replay = bestCatch(roundSeed, round.inputs, config);
        }
        return;
      }
      advance(time);
      if (phase === 'round' && round) {
        const previous = round.state;
        if (round.recordPress(time)) options.audio.update(previous, round.state);
      } else {
        previousRound = round && scoreId ? { round, start, seed: roundSeed, scoreId } : null;
        start = time;
        roundSeed = seed();
        round = createFixedTickRound(roundSeed, start, config);
        scoreId = null;
        roundId++;
        phase = 'round';
      }
    },
  };
}