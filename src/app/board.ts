export interface TodayBoard {
  add(score: number): string;
  /** Amend a round by identity, or the latest score when no identity is supplied. */
  replace(previous: number, score: number, id?: string): void;
  topFive(): readonly number[];
}

export function createMemoryBoard(now: () => Date = () => new Date()): TodayBoard {
  let day = '';
  let scores: number[] = [];
  let open: { id: string; score: number }[] = [];
  let sequence = 0;
  function refresh(): void {
    const date = now();
    const current = `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
    if (day !== current) { day = current; scores = []; open = []; }
  }
  return {
    add(score) {
      refresh();
      if (!Number.isFinite(score)) throw new RangeError('Invalid score');
      if (open.length === 2) {
        scores.push(open.shift()!.score);
        scores.sort((a, b) => b - a);
        scores.length = Math.min(scores.length, 5);
      }
      const id = String(sequence++);
      open.push({ id, score });
      return id;
    },
    replace(previous, score, id) {
      refresh();
      if (!Number.isFinite(score)) throw new RangeError('Invalid score');
      const entry = id === undefined ? open[open.length - 1] : open.find(item => item.id === id);
      if (entry?.score === previous) entry.score = score;
    },
    topFive() {
      refresh();
      return [...scores, ...open.map(entry => entry.score)].sort((a, b) => b - a).slice(0, 5);
    },
  };
}