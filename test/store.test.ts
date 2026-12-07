import { IDBDatabase, IDBFactory, IDBKeyRange, IDBObjectStore } from 'fake-indexeddb';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import { createBot } from '../src/bots';
import { createFixedTickRound } from '../src/input';
import { defaultConfig } from '../src/sim/config';
import { observe } from '../src/sim/game';
import { createStoredBoard } from '../src/store';

const day = () => new Date(2026, 11, 8, 12);
type Entry = { id: string; score: number; open?: true };

function testLocks() {
  const held = new Map<string, symbol>();
  return {
    held,
    request(name: string, options: { ifAvailable?: boolean }, callback: (lock: object | null) => Promise<unknown>) {
      if (held.has(name) && options.ifAvailable) return Promise.resolve(callback(null));
      if (held.has(name)) throw new Error('Unexpected lock contention');
      const token = Symbol();
      held.set(name, token);
      return Promise.resolve(callback({ name })).finally(() => {
        if (held.get(name) === token) held.delete(name);
      });
    },
  };
}

async function readEntries(indexedDB: IDBFactory, dayKey = '2026-12-08'): Promise<Entry[]> {
  const request = indexedDB.open('veto', 1);
  return new Promise((resolve, reject) => {
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const get = request.result.transaction('days').objectStore('days').get(dayKey);
      get.onsuccess = () => { request.result.close(); resolve(get.result?.entries ?? []); };
      get.onerror = () => reject(get.error);
    };
  });
}

describe('persistent today board', () => {
  it('reclaims abruptly abandoned sessions across days but preserves live owners', async () => {
    const indexedDB = new IDBFactory();
    const locks = testLocks();
    vi.stubGlobal('navigator', { locks });
    vi.stubGlobal('IDBKeyRange', IDBKeyRange);
    try {
      let date = day();
      const live = createStoredBoard({ indexedDB, now: () => date });
      const low = live.add(1);
      await live.whenIdle();
      for (let i = 0; i < 10; i++) {
        const abandoned = createStoredBoard({ indexedDB, now: () => date });
        abandoned.add(10 + i);
        await abandoned.whenIdle();
        const id = (await readEntries(indexedDB)).find(entry => entry.score === 10 + i)!.id;
        const lock = [...locks.held.keys()].find(name => id.startsWith(name.split('-session-')[1]))!;
        expect(lock).toBeTruthy();
        locks.held.delete(lock);
      }
      date = new Date(2026, 11, 9, 12);
      const cleaner = createStoredBoard({ indexedDB, now: () => date });
      await cleaner.whenIdle();
      const yesterday = await readEntries(indexedDB);
      expect(yesterday.filter(entry => entry.open).map(entry => entry.id)).toEqual([low]);
      expect(yesterday.filter(entry => !entry.open).map(entry => entry.score).sort((a, b) => b - a)).toEqual([19, 18, 17, 16, 15]);
      live.replace(1, 100, low);
      await live.whenIdle();
      expect((await readEntries(indexedDB)).find(entry => entry.id === low)?.score).toBe(100);
      live.dispose(); cleaner.dispose();
      await Promise.all([live.whenIdle(), cleaner.whenIdle()]);
    } finally { vi.unstubAllGlobals(); }
  });

  it('holds a dead owner’s lock throughout cleanup and retries an aborted cleanup', async () => {
    const indexedDB = new IDBFactory();
    const locks = testLocks();
    vi.stubGlobal('navigator', { locks });
    vi.stubGlobal('IDBKeyRange', IDBKeyRange);
    try {
      const abandoned = createStoredBoard({ indexedDB, now: day });
      const id = abandoned.add(10);
      await abandoned.whenIdle();
      const name = [...locks.held.keys()].find(key => id.startsWith(key.split('-session-')[1]))!;
      locks.held.delete(name);
      const put = IDBObjectStore.prototype.put;
      let abort = true;
      let checked = 0;
      const spy = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, ...args) {
        const record = args[0] as { entries: Entry[] };
        if (record.entries.some(entry => entry.id === id && !entry.open)) {
          expect(locks.held.has(name)).toBe(true);
          checked++;
          const result = put.apply(this, args);
          if (abort) { abort = false; this.transaction.abort(); }
          return result;
        }
        return put.apply(this, args);
      });
      try {
        const cleaner = createStoredBoard({ indexedDB, now: day });
        await cleaner.whenIdle();
        expect(checked).toBe(2);
        expect(await readEntries(indexedDB)).toEqual([{ id, score: 10 }]);
        cleaner.dispose();
        await cleaner.whenIdle();
      } finally { spy.mockRestore(); }
    } finally { vi.unstubAllGlobals(); }
  });

  it('retains the session lock until a failed disposal write is retried', async () => {
    const indexedDB = new IDBFactory();
    const locks = testLocks();
    vi.stubGlobal('navigator', { locks });
    vi.stubGlobal('IDBKeyRange', IDBKeyRange);
    try {
      const board = createStoredBoard({ indexedDB, now: day });
      const id = board.add(10);
      await board.whenIdle();
      const name = [...locks.held.keys()].find(key => id.startsWith(key.split('-session-')[1]))!;
      const transaction = IDBDatabase.prototype.transaction;
      let aborted = false;
      const spy = vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(function (this: IDBDatabase, ...args) {
        const tx = transaction.apply(this, args);
        if (args[1] === 'readwrite' && !aborted) { aborted = true; tx.abort(); }
        return tx;
      });
      try {
        board.dispose();
        await vi.waitFor(() => expect(aborted).toBe(true));
        expect(locks.held.has(name)).toBe(true);
        expect((await readEntries(indexedDB)).find(entry => entry.id === id)?.open).toBe(true);
      } finally { spy.mockRestore(); }
      await board.whenIdle();
      expect(await readEntries(indexedDB)).toEqual([{ id, score: 10 }]);
      await vi.waitFor(() => expect(locks.held.has(name)).toBe(false));
    } finally { vi.unstubAllGlobals(); }
  });

  it('preserves unowned legacy rounds and falls back safely when locks are unavailable', async () => {
    const indexedDB = new IDBFactory();
    vi.stubGlobal('navigator', {});
    const legacy = createStoredBoard({ indexedDB, now: day });
    const old = legacy.add(1);
    await legacy.whenIdle();
    const locks = testLocks();
    vi.stubGlobal('navigator', { locks });
    vi.stubGlobal('IDBKeyRange', IDBKeyRange);
    try {
      const owned = createStoredBoard({ indexedDB, now: day });
      const id = owned.add(2);
      await owned.whenIdle();
      const saved = await readEntries(indexedDB);
      expect(saved.find(entry => entry.id === old)).toEqual({ id: old, score: 1, open: true });
      expect(saved.find(entry => entry.id === id)).toMatchObject({ id, score: 2, open: true, owner: expect.any(String) });
      locks.held.clear();
      vi.stubGlobal('navigator', {});
      const fallback = createStoredBoard({ indexedDB, now: day });
      fallback.add(3);
      await fallback.whenIdle();
      expect((await readEntries(indexedDB)).filter(entry => entry.open)).toHaveLength(3);
      fallback.dispose();
      await fallback.whenIdle();
      vi.stubGlobal('navigator', { locks: { request: () => Promise.reject(new Error('Locks denied')) } });
      const denied = createStoredBoard({ indexedDB, now: day });
      const deniedId = denied.add(4);
      await denied.whenIdle();
      expect((await readEntries(indexedDB)).find(entry => entry.id === deniedId))
        .toEqual({ id: deniedId, score: 4, open: true });
      vi.stubGlobal('navigator', { locks });
      const cleaner = createStoredBoard({ indexedDB, now: day });
      await cleaner.whenIdle();
      const recovered = await readEntries(indexedDB);
      expect(recovered.find(entry => entry.id === id)).toEqual({ id, score: 2 });
      expect(recovered.find(entry => entry.id === old)).toEqual({ id: old, score: 1, open: true });
      expect(recovered.find(entry => entry.id === deniedId)?.open).toBe(true);
      legacy.dispose(); denied.dispose(); cleaner.dispose();
      await Promise.all([legacy.whenIdle(), denied.whenIdle(), cleaner.whenIdle()]);
    } finally { vi.unstubAllGlobals(); }
  });
  it('bounds stored candidates and write sizes after a long run', async () => {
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

  it('releases previous days from memory and rehydrates on return', async () => {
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

  it('reads legacy records and compacts them on the next write', async () => {
    const indexedDB = new IDBFactory();
    const request = indexedDB.open('veto', 1);
    request.onupgradeneeded = () => { request.result.createObjectStore('days', { keyPath: 'day' }); };
    await new Promise<void>((resolve, reject) => {
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        const tx = db.transaction('days', 'readwrite');
        tx.objectStore('days').put({ day: '2026-12-08', entries: [1, 5, 3, 7, 2, 6, 4].map(score => ({ id: `old-${score}`, score })) });
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onabort = () => reject(tx.error);
      };
    });
    const board = createStoredBoard({ indexedDB, now: day });
    await board.whenIdle();
    expect(board.topFive()).toEqual([7, 6, 5, 4, 3]);
    board.add(0);
    await board.whenIdle();
    expect((await readEntries(indexedDB)).map(entry => entry.score).sort((a, b) => b - a)).toEqual([7, 6, 5, 4, 3, 0]);
    board.replace(0, 10);
    await board.whenIdle();
    expect(board.topFive()).toEqual([10, 7, 6, 5, 4]);
    board.dispose();
    await board.whenIdle();
    expect(await readEntries(indexedDB)).toHaveLength(5);
  });

  it('keeps low open candidates from other tabs while closing and amending rounds', async () => {
    const indexedDB = new IDBFactory();
    const a = createStoredBoard({ indexedDB, now: day });
    const b = createStoredBoard({ indexedDB, now: day });
    [100, 90, 80, 70, 60, 1, 2, 3].forEach(score => a.add(score));
    const low = b.add(4);
    b.add(5);
    await Promise.all([a.whenIdle(), b.whenIdle()]);
    let entries = await readEntries(indexedDB);
    expect(entries.filter(entry => !entry.open).map(entry => entry.score).sort((x, y) => y - x)).toEqual([100, 90, 80, 70, 60]);
    expect(entries.filter(entry => entry.open).map(entry => entry.score).sort((x, y) => x - y)).toEqual([2, 3, 4, 5]);
    b.replace(4, 110, low);
    a.replace(3, 120);
    await Promise.all([a.whenIdle(), b.whenIdle()]);
    expect((await readEntries(indexedDB)).map(entry => entry.score).sort((x, y) => y - x).slice(0, 5)).toEqual([120, 110, 100, 90, 80]);
    b.replace(110, 0, low);
    a.replace(120, -1);
    await Promise.all([a.whenIdle(), b.whenIdle()]);
    const reload = createStoredBoard({ indexedDB, now: day });
    await reload.whenIdle();
    expect(reload.topFive()).toEqual([100, 90, 80, 70, 60]);
    b.dispose();
    await b.whenIdle();
    entries = await readEntries(indexedDB);
    expect(entries.filter(entry => entry.open).map(entry => entry.score).sort((x, y) => x - y)).toEqual([-1, 2]);
    a.dispose(); reload.dispose();
    await a.whenIdle();
    expect(await readEntries(indexedDB)).toHaveLength(5);
  });

  it('atomically retries rollover closure and preserves yesterday’s other amendable round', async () => {
    const indexedDB = new IDBFactory();
    let date = day();
    const board = createStoredBoard({ indexedDB, now: () => date });
    [100, 90, 80, 70, 60].forEach(score => board.add(score));
    const first = board.add(1);
    const second = board.add(2);
    await board.whenIdle();
    date = new Date(2026, 11, 9, 12);
    const put = IDBObjectStore.prototype.put;
    let aborted = false;
    const spy = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, ...args) {
      const request = put.apply(this, args);
      if (!aborted) { aborted = true; this.transaction.abort(); }
      return request;
    });
    try {
      board.add(3);
      await vi.waitFor(() => expect(aborted).toBe(true));
      expect((await readEntries(indexedDB)).find(entry => entry.id === first)?.open).toBe(true);
      expect(await readEntries(indexedDB, '2026-12-09')).toEqual([]);
    } finally { spy.mockRestore(); }
    board.replace(2, 110, second);
    board.replace(1, 200, first);
    await board.whenIdle();
    expect((await readEntries(indexedDB)).some(entry => entry.id === first)).toBe(false);
    expect((await readEntries(indexedDB)).find(entry => entry.id === second)).toEqual({ id: second, score: 110, open: true });
    date = day();
    expect(board.topFive()).toEqual([]);
    await board.whenIdle();
    expect(board.topFive()).toEqual([110, 100, 90, 80, 70]);
    board.dispose();
    await board.whenIdle();
  });

  it('does not close another tab’s yesterday round when its own rounds roll over', async () => {
    const indexedDB = new IDBFactory();
    let aDate = day();
    const a = createStoredBoard({ indexedDB, now: () => aDate });
    const b = createStoredBoard({ indexedDB, now: day });
    [100, 90, 80, 70, 60, 1, 2].forEach(score => a.add(score));
    const other = b.add(3);
    await Promise.all([a.whenIdle(), b.whenIdle()]);
    aDate = new Date(2026, 11, 9, 12);
    a.add(4);
    a.add(5);
    b.replace(3, 110, other);
    await Promise.all([a.whenIdle(), b.whenIdle()]);
    const yesterday = await readEntries(indexedDB);
    expect(yesterday.filter(entry => entry.open)).toEqual([{ id: other, score: 110, open: true }]);
    expect(yesterday.filter(entry => !entry.open).map(entry => entry.score).sort((x, y) => y - x)).toEqual([100, 90, 80, 70, 60]);
    expect((await readEntries(indexedDB, '2026-12-09')).filter(entry => entry.open)).toHaveLength(2);
    const reload = createStoredBoard({ indexedDB, now: day });
    await reload.whenIdle();
    expect(reload.topFive()).toEqual([110, 100, 90, 80, 70]);
    a.dispose(); b.dispose(); reload.dispose();
    await Promise.all([a.whenIdle(), b.whenIdle()]);
  });

  it('preserves abandoned open records because another tab may still be suspended', async () => {
    const indexedDB = new IDBFactory();
    const abandoned = Array.from({ length: 4 }, () => createStoredBoard({ indexedDB, now: day }));
    abandoned.forEach((board, index) => { board.add(index); });
    await Promise.all(abandoned.map(board => board.whenIdle()));
    const active = createStoredBoard({ indexedDB, now: day });
    [100, 90, 80, 70, 60, 50, 40].forEach(score => active.add(score));
    await active.whenIdle();
    const entries = await readEntries(indexedDB);
    expect(entries.filter(entry => entry.open).map(entry => entry.score).sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 40, 50]);
    expect(entries.filter(entry => !entry.open)).toHaveLength(5);
    abandoned.forEach(board => { board.dispose(); });
    active.dispose();
    await Promise.all([...abandoned, active].map(board => board.whenIdle()));
    expect(await readEntries(indexedDB)).toHaveLength(5);
  });

  it('retries disposal closure after a failed transaction', async () => {
    const indexedDB = new IDBFactory();
    const board = createStoredBoard({ indexedDB, now: day });
    [100, 90, 80, 70, 60, 1, 2].forEach(score => board.add(score));
    await board.whenIdle();
    const transaction = IDBDatabase.prototype.transaction;
    let aborted = false;
    const spy = vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(function (this: IDBDatabase, ...args) {
      const tx = transaction.apply(this, args);
      if (args[1] === 'readwrite' && !aborted) { aborted = true; tx.abort(); }
      return tx;
    });
    try {
      board.dispose();
      await vi.waitFor(() => expect(aborted).toBe(true));
      expect((await readEntries(indexedDB)).filter(entry => entry.open)).toHaveLength(2);
    } finally { spy.mockRestore(); }
    await board.whenIdle();
    expect((await readEntries(indexedDB)).map(entry => entry.score).sort((a, b) => b - a)).toEqual([100, 90, 80, 70, 60]);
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
    const entries = await readEntries(indexedDB);
    expect(entries.filter(entry => !entry.open).map(entry => entry.score).sort((a, b) => b - a)).toEqual([89, 88, 87, 86, 85]);
    expect(entries.filter(entry => entry.open).map(entry => entry.score).sort((a, b) => b - a)).toEqual([99, 98, 97, 96, 95, 94, 93, 92, 91, 90]);
    expect(new Set(entries.map(entry => entry.id)).size).toBe(15);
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
    expect(board.topFive()).toEqual([]);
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
    expect(board.topFive()).toEqual([]);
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