export interface TodayBoard {
  add(score: number): void;
  /** Amend the most recently added score, if it is still from today. */
  replace(previous: number, score: number): void;
  topFive(): readonly number[];
}

export function createMemoryBoard(now: () => Date = () => new Date()): TodayBoard {
  let day = '';
  let scores: number[] = [];
  let latest: number | null = null;
  function refresh(): void {
    const date = now();
    const current = `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
    if (day !== current) { day = current; scores = []; latest = null; }
  }
  return {
    add(score) {
      refresh();
      if (!Number.isFinite(score)) throw new RangeError('Invalid score');
      if (latest !== null) {
        scores.push(latest);
        scores.sort((a, b) => b - a);
        scores.length = Math.min(scores.length, 5);
      }
      latest = score;
    },
    replace(previous, score) {
      refresh();
      if (!Number.isFinite(score)) throw new RangeError('Invalid score');
      if (latest === previous) latest = score;
    },
    topFive() {
      refresh();
      return [...scores, ...(latest === null ? [] : [latest])].sort((a, b) => b - a).slice(0, 5);
    },
  };
}