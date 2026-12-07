export interface GameConfig {
  tickMs: number;
  roundMs: number;
  lanes: number;
  beatMs: { start: number; end: number };
  leadMs: { start: number; end: number };
  badShare: { start: number; end: number };
  decoyShare: { start: number; end: number };
  stallMs: number;
  recoveryMs: number;
  missFlashMs: number;
  initialShields: number;
  caughtPoints: number;
  falseAlarmPoints: number;
  goodPoints: number;
  streakPerMultiplier: number;
  maxMultiplier: number;
  rankThresholds: { reviewer: number; lead: number; principal: number };
}

export const TICK_MS = 1000 / 120;

export const defaultConfig: GameConfig = {
  tickMs: TICK_MS,
  roundMs: 40_000,
  lanes: 5,
  beatMs: { start: 900, end: 520 },
  leadMs: { start: 700, end: 380 },
  badShare: { start: 0.2, end: 0.35 },
  decoyShare: { start: 0.1, end: 0.3 },
  stallMs: 400,
  recoveryMs: 1000,
  missFlashMs: 150,
  initialShields: 3,
  caughtPoints: 100,
  falseAlarmPoints: -50,
  goodPoints: 10,
  streakPerMultiplier: 3,
  maxMultiplier: 4,
  rankThresholds: { reviewer: 0.4, lead: 0.7, principal: 0.9 },
};

export function ramp(range: { start: number; end: number }, ms: number, roundMs: number): number {
  const progress = Math.max(0, Math.min(1, ms / roundMs));
  return range.start + (range.end - range.start) * progress;
}