import { IDBDatabase, IDBFactory, IDBObjectStore } from 'fake-indexeddb';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import { createBot } from '../src/bots';
import { createFixedTickRound } from '../src/input';
import { defaultConfig } from '../src/sim/config';
import { observe } from '../src/sim/game';
import { createStoredBoard } from '../src/store';

const day = () => new Date(2026, 11, 8, 12);

describe('persistent today board', () => {
  it.fails('bounds stored candidates and write sizes after a long run', async () => {
    const indexedDB = new IDBFactory();
    const board = createStoredBoard({ indexedDB, now: day });
    const put = IDBObjectStore.prototype.put;
    let largestWrite = 0;
    const spy = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, ...args) {
      const record = args[0] as { entries: unknown[] };
      largestWrite = Math.max(largestWrite, record.entries.length);
      return put.apply(this, args);
    });
    try {
      for (let score = 0; score < 1000; score++) board.add(score);
      await board.whenIdle();
      expect(board.topFive()).toEqual([999, 998, 997, 996, 995]);
      expect(largestWrite).toBeLessThanOrEqual(7);
    } finally { spy.mockRestore(); board.dispose(); }
  });

  it.fails('releases previous days from memory and rehydrates on return', async () => {
    const indexedDB = new IDBFactory();
    let date = day();
    const board = createStoredBoard({ indexedDB, now: () => date });
    board.add(10);
    await board.whenIdle();
    date = new Date(2026, 11, 9, 12);
    board.add(20);
    await board.whenIdle();
    date = day();
    expect(board.topFive()).toEqual([]);
    await board.whenIdle();
    expect(board.topFive()).toEqual([10]);
    board.dispose();
  });
  it('amends the previous round by identity after an equal-score later round finishes', async () => {
    const indexedDB = new IDBFactory();
    const board = createStoredBoard({ indexedDB, now: day });
    const app = createApp({ audio: { unlock() {}, update() {} }, board, seed: () => 3 });
    app.press(0);
    app.advance(40_000);
    const original = app.state!.score;
    app.press(40_001);
    app.advance(80_001);
    expect(app.state!.score).toBe(original);
    app.press(39_400);
    await board.whenIdle();
    const reference = createFixedTickRound(3, 0);
    reference.recordPress(39_400);
    reference.advance(40_000);
    const reload = createStoredBoard({ indexedDB, now: day });
    await reload.whenIdle();
    expect(reload.topFive()).toEqual([original, reference.state.score].sort((a, b) => b - a));
    expect(reference.state.score).not.toBe(original);
  });
  it('shows only confirmed scores while a write is pending', async () => {
    const indexedDB = new IDBFactory();
    const board = createStoredBoard({ indexedDB, now: day });
    await board.whenIdle();
    board.add(420);
    expect(board.topFive()).toEqual([]);
    expect(board.isSaved()).toBe(false);
    await board.whenIdle();
    expect(board.topFive()).toEqual([420]);
    expect(board.isSaved()).toBe(true);
  });

  it('retries an aborted transaction and persists later completed rounds', async () => {
    const indexedDB = new IDBFactory();
    const board = createStoredBoard({ indexedDB, now: day });
    board.add(100);
    await board.whenIdle();
    const transaction = IDBDatabase.prototype.transaction;
    let abort = true;
    const spy = vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(function (this: IDBDatabase, ...args) {
      const tx = transaction.apply(this, args);
      if (args[1] === 'readwrite' && abort) { abort = false; tx.abort(); }
      return tx;
    });
    try {
      board.add(420);
      board.add(420);
      await board.whenIdle();
      const reload = createStoredBoard({ indexedDB, now: day });
      await reload.whenIdle();
      expect(reload.topFive()).toEqual([420, 420, 100]);
    } finally { spy.mockRestore(); }
  });

  it('hydrates after reload and reports confirmed updates', async () => {
    const indexedDB = new IDBFactory();
    const first = createStoredBoard({ indexedDB, now: day });
    [5, 10, 3].forEach(score => first.add(score));
    expect(first.topFive()).toEqual([]);
    await first.whenIdle();

    const reloaded = createStoredBoard({ indexedDB, now: day });
    const update = vi.fn();
    reloaded.subscribe(update);
    reloaded.add(7);
    expect(reloaded.topFive()).toEqual([]);
    await reloaded.whenIdle();
    expect(reloaded.topFive()).toEqual([10, 7, 5, 3]);
    expect(update).toHaveBeenCalled();
    const again = createStoredBoard({ indexedDB, now: day });
    await again.whenIdle();
    expect(again.topFive()).toEqual([10, 7, 5, 3]);
  });

  it('notifies subscribers when hydration alone finishes and supports unsubscribe', async () => {
    const indexedDB = new IDBFactory();
    const first = createStoredBoard({ indexedDB, now: day });
    first.add(42);
    await first.whenIdle();
    const second = createStoredBoard({ indexedDB, now: day });
    const seen: number[][] = [];
    const unsubscribe = second.subscribe(() => seen.push([...second.topFive()]));
    await second.whenIdle();
    expect(seen).toContainEqual([42]);
    unsubscribe();
    second.add(99);
    await second.whenIdle();
    expect(seen).not.toContainEqual([99, 42]);
  });

  it('serializes concurrent cross-tab writes and amends only the originating round', async () => {
    const indexedDB = new IDBFactory();
    const a = createStoredBoard({ indexedDB, now: day });
    const b = createStoredBoard({ indexedDB, now: day });
    [100, 90, 80, 70, 60].forEach(score => a.add(score));
    b.add(10);
    b.replace(10, 110);
    a.add(110);
    a.replace(110, 50);
    await Promise.all([a.whenIdle(), b.whenIdle()]);
    const reloaded = createStoredBoard({ indexedDB, now: day });
    await reloaded.whenIdle();
    expect(reloaded.topFive()).toEqual([110, 100, 90, 80, 70]);
  });

  it('refreshes other open tabs after a committed write', async () => {
    const indexedDB = new IDBFactory();
    const databaseName = `veto-${crypto.randomUUID()}`;
    const options = { indexedDB, now: day, databaseName, createChannel: (name: string) => new BroadcastChannel(name) };
    const a = createStoredBoard(options);
    const b = createStoredBoard(options);
    try {
      await Promise.all([a.whenIdle(), b.whenIdle()]);
      const update = vi.fn();
      b.subscribe(update);
      a.add(101);
      await a.whenIdle();
      await vi.waitFor(() => expect(b.topFive()).toEqual([101]));
      expect(update).toHaveBeenCalled();
      b.add(102);
      await b.whenIdle();
      await vi.waitFor(() => expect(a.topFive()).toEqual([102, 101]));
    } finally { a.dispose(); b.dispose(); }
  });

  it('does not lose simultaneous writes from multiple board instances', async () => {
    const indexedDB = new IDBFactory();
    const boards = Array.from({ length: 5 }, () => createStoredBoard({ indexedDB, now: day }));
    for (let score = 0; score < 100; score++) boards[score % boards.length].add(score);
    await Promise.all(boards.map(board => board.whenIdle()));
    const reload = createStoredBoard({ indexedDB, now: day });
    await reload.whenIdle();
    expect(reload.topFive()).toEqual([99, 98, 97, 96, 95]);
    const request = indexedDB.open('veto', 1);
    const record = await new Promise<{ entries: { id: string; score: number }[] }>((resolve, reject) => {
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const get = request.result.transaction('days').objectStore('days').get('2026-12-08');
        get.onsuccess = () => { request.result.close(); resolve(get.result); };
        get.onerror = () => reject(get.error);
      };
    });
    expect(record.entries).toHaveLength(100);
    expect(new Set(record.entries.map(entry => entry.score)).size).toBe(100);
    expect(record.entries.every(entry => Object.keys(entry).sort().join(',') === 'id,score')).toBe(true);
  });

  it('distinguishes tied latest rounds across tabs when both are amended', async () => {
    const indexedDB = new IDBFactory();
    const a = createStoredBoard({ indexedDB, now: day });
    const b = createStoredBoard({ indexedDB, now: day });
    [50, 40, 30, 20, 10, 5].forEach(score => a.add(score));
    b.add(5);
    await Promise.all([a.whenIdle(), b.whenIdle()]);
    b.replace(5, 60);
    a.replace(5, 0);
    await Promise.all([a.whenIdle(), b.whenIdle()]);
    const reload = createStoredBoard({ indexedDB, now: day });
    await reload.whenIdle();
    expect(reload.topFive()).toEqual([60, 50, 40, 30, 20]);
  });

  it('restores displaced candidates, preserves ties, and checks the previous score', async () => {
    const indexedDB = new IDBFactory();
    const board = createStoredBoard({ indexedDB, now: day });
    [100, 90, 80, 70, 60, 60].forEach(score => board.add(score));
    board.replace(60, 120);
    board.replace(60, 500);
    await board.whenIdle();
    expect(board.topFive()).toEqual([120, 100, 90, 80, 70]);
    board.replace(120, 0);
    await board.whenIdle();
    expect(board.topFive()).toEqual([100, 90, 80, 70, 60]);
    const reload = createStoredBoard({ indexedDB, now: day });
    await reload.whenIdle();
    expect(reload.topFive()).toEqual([100, 90, 80, 70, 60]);
  });

  it('uses the local calendar day, hydrates on rollover, and never amends yesterday', async () => {
    const indexedDB = new IDBFactory();
    let date = new Date(2026, 11, 8, 23, 59);
    const board = createStoredBoard({ indexedDB, now: () => date });
    board.add(10);
    await board.whenIdle();
    date = new Date(2026, 11, 9, 0, 1);
    board.replace(10, 100);
    expect(board.topFive()).toEqual([]);
    board.add(20);
    await board.whenIdle();
    date = new Date(2026, 11, 8, 23, 0);
    expect(board.topFive()).toEqual([10]);
    await board.whenIdle();
    expect(board.topFive()).toEqual([10]);
    date = new Date(2026, 11, 9, 12);
    const reload = createStoredBoard({ indexedDB, now: () => date });
    await reload.whenIdle();
    expect(reload.topFive()).toEqual([20]);
  });

  it('hydrates a previously populated new day while earlier writes are still queued', async () => {
    const indexedDB = new IDBFactory();
    const tomorrow = () => new Date(2026, 11, 9, 0, 1);
    const other = createStoredBoard({ indexedDB, now: tomorrow });
    other.add(50);
    await other.whenIdle();
    let date = new Date(2026, 11, 8, 23, 59);
    const board = createStoredBoard({ indexedDB, now: () => date });
    board.add(10);
    date = tomorrow();
    expect(board.topFive()).toEqual([]);
    board.add(20);
    await board.whenIdle();
    expect(board.topFive()).toEqual([50, 20]);
    date = new Date(2026, 11, 8, 23, 59);
    expect(board.topFive()).toEqual([10]);
    await board.whenIdle();
    expect(board.topFive()).toEqual([10]);
  });

  it('retries when opening IndexedDB throws, retaining queued operations', async () => {
    const indexedDB = new IDBFactory();
    const spy = vi.spyOn(indexedDB, 'open').mockImplementation(() => { throw new Error('denied'); });
    const board = createStoredBoard({ indexedDB, now: day });
    [5, 4, 3, 2, 1, 0].forEach(score => board.add(score));
    board.replace(0, 6);
    expect(board.isSaved()).toBe(false);
    expect(board.topFive()).toEqual([]);
    spy.mockRestore();
    await board.whenIdle();
    expect(board.topFive()).toEqual([6, 5, 4, 3, 2]);
    expect(() => board.add(NaN)).toThrow(RangeError);
    expect(() => board.replace(6, Infinity)).toThrow(RangeError);
  });

  it('retries after an asynchronous open error without losing queued writes', async () => {
    const indexedDB = new IDBFactory();
    const request = indexedDB.open('veto', 2);
    request.onupgradeneeded = () => { request.result.createObjectStore('days', { keyPath: 'day' }); };
    await new Promise<void>((resolve, reject) => {
      request.onsuccess = () => { request.result.close(); resolve(); };
      request.onerror = () => reject(request.error);
    });
    const open = indexedDB.open.bind(indexedDB);
    let first = true;
    vi.spyOn(indexedDB, 'open').mockImplementation((name, version) => {
      if (first) { first = false; return open(name, 1); }
      return open(name, version === 1 ? 2 : version);
    });
    const board = createStoredBoard({ indexedDB, now: day });
    board.add(4);
    board.add(3);
    board.replace(3, 8);
    await board.whenIdle();
    expect(board.topFive()).toEqual([8, 4]);
  });

  it('retries transaction aborts with hydrated and queued scores intact', async () => {
    const indexedDB = new IDBFactory();
    const board = createStoredBoard({ indexedDB, now: day });
    board.add(10);
    await board.whenIdle();
    const transaction = IDBDatabase.prototype.transaction;
    const spy = vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(function (this: IDBDatabase, ...args) {
      const tx = transaction.apply(this, args);
      if (args[1] === 'readwrite') tx.abort();
      return tx;
    });
    try {
      board.add(2);
      board.replace(2, 20);
      board.add(5);
      expect(board.topFive()).toEqual([10]);
      expect(board.isSaved()).toBe(false);
    } finally { spy.mockRestore(); }
    await board.whenIdle();
    expect(board.topFive()).toEqual([20, 10, 5]);
  });

  it('retains queued operations when a write aborts after reading and putting', async () => {
    const indexedDB = new IDBFactory();
    const board = createStoredBoard({ indexedDB, now: day });
    board.add(10);
    await board.whenIdle();
    const put = IDBObjectStore.prototype.put;
    const spy = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, ...args) {
      const request = put.apply(this, args);
      this.transaction.abort();
      return request;
    });
    try {
      board.add(4);
      board.replace(4, 20);
      board.add(7);
      expect(board.topFive()).toEqual([10]);
    } finally { spy.mockRestore(); }
    await board.whenIdle();
    expect(board.topFive()).toEqual([20, 10, 7]);
    const reload = createStoredBoard({ indexedDB, now: day });
    await reload.whenIdle();
    expect(reload.topFive()).toEqual([20, 10, 7]);
  });

  it('persists and replaces an actual completed round after a late input', async () => {
    const indexedDB = new IDBFactory();
    const board = createStoredBoard({ indexedDB, now: day });
    const app = createApp({ audio: { unlock() {}, update() {} }, board, seed: () => 3 });
    const reference = createFixedTickRound(3, 0);
    const bot = createBot('careful', 88);
    let press = 0;
    for (let tick = 1; tick < 4800; tick++) {
      if (bot(observe(reference.state)).length) { press = (tick + 0.1) * defaultConfig.tickMs; break; }
      reference.advance((tick + 0.2) * defaultConfig.tickMs);
    }
    app.press(0);
    app.advance(40_000);
    const original = app.state!.score;
    app.press(press);
    expect(app.state!.score).not.toBe(original);
    await board.whenIdle();
    const reload = createStoredBoard({ indexedDB, now: day });
    await reload.whenIdle();
    expect(reload.topFive()).toEqual([app.state!.score]);
  });
});