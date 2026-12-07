import type { TodayBoard } from '../app/board';

interface Entry { id: string; score: number; open?: true; owner?: string }
interface DayRecord { day: string; entries: Entry[] }
type Change = { kind: 'add'; entry: Entry } | { kind: 'replace'; id: string; previous: number; score: number };
interface RoundRef { id: string; day: string }
interface DayTask { day: string; change?: Change; close?: RoundRef[] }
type Task = DayTask | { sweep: true; after?: string };

export interface StoredBoard extends TodayBoard {
  subscribe(listener: () => void): () => void;
  whenIdle(): Promise<void>;
  isSaved(): boolean;
  dispose(): void;
}

export interface StoreOptions {
  indexedDB?: IDBFactory | null;
  now?: () => Date;
  databaseName?: string;
  createChannel?: (name: string) => BroadcastChannel | null;
}

function localDay(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function apply(entries: Entry[], change?: Change): Entry[] {
  if (!change) return entries;
  if (change.kind === 'add') return [...entries, change.entry];
  return entries.map(entry => entry.id === change.id && entry.score === change.previous
    ? { ...entry, score: change.score } : entry);
}

function compact(entries: Entry[], close: RoundRef[], abandoned: Set<string> = new Set()): Entry[] {
  const closedIds = new Set(close.map(round => round.id));
  const updated = entries.map(entry => {
    if (!entry.open || (!closedIds.has(entry.id) && !(entry.owner && abandoned.has(entry.owner)))) return entry;
    return { id: entry.id, score: entry.score };
  });
  const best = new Set(updated.filter(entry => !entry.open)
    .sort((a, b) => b.score - a.score).slice(0, 5).map(entry => entry.id));
  return updated.filter(entry => entry.open || best.has(entry.id));
}

function openDatabase(options: StoreOptions): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let settled = false;
    try {
      const factory = options.indexedDB === undefined ? globalThis.indexedDB : options.indexedDB;
      if (!factory) { reject(new Error('IndexedDB unavailable')); return; }
      const request = factory.open(options.databaseName ?? 'veto', 1);
      request.onupgradeneeded = () => { request.result.createObjectStore('days', { keyPath: 'day' }); };
      request.onerror = () => { settled = true; reject(request.error); };
      request.onblocked = () => { settled = true; reject(new Error('IndexedDB blocked')); };
      request.onsuccess = () => {
        const db = request.result;
        if (settled) { db.close(); return; }
        db.onversionchange = () => db.close();
        resolve(db);
      };
    } catch (error) { reject(error); }
  });
}

function transact(db: IDBDatabase, task: DayTask, abandoned: Set<string> = new Set()): Promise<Map<string, Entry[]>> {
  return new Promise((resolve, reject) => {
    const result = new Map<string, Entry[]>();
    try {
      const writing = !!task.change || !!task.close?.length || abandoned.size > 0;
      const tx = db.transaction('days', writing ? 'readwrite' : 'readonly');
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
      const store = tx.objectStore('days');
      const days = new Set([task.day, ...(task.close ?? []).map(round => round.day)]);
      for (const day of days) {
        const request = store.get(day);
        request.onsuccess = () => {
          try {
            const record = request.result as DayRecord | undefined;
            const entries = apply(record?.entries ?? [], day === task.day ? task.change : undefined);
            const changed = (day === task.day && !!task.change) || !!task.close?.some(round => round.day === day)
              || entries.some(entry => entry.open && entry.owner && abandoned.has(entry.owner));
            const updated = compact(entries, task.close?.filter(round => round.day === day) ?? [], abandoned);
            result.set(day, updated);
            if (changed) store.put({ day, entries: updated } satisfies DayRecord);
          } catch (error) {
            try { tx.abort(); } catch { /* Already inactive. */ }
            reject(error);
          }
        };
      }
    } catch (error) { reject(error); }
  });
}

function acquire(locks: LockManager, name: string): Promise<(() => void) | null> {
  return new Promise(resolve => {
    try {
      void locks.request(name, { ifAvailable: true }, lock => {
        if (!lock) { resolve(null); return; }
        return new Promise<void>(release => resolve(release));
      }).catch(() => resolve(null));
    } catch { resolve(null); }
  });
}

function nextDay(db: IDBDatabase, after?: string): Promise<string | undefined> {
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction('days');
      const request = tx.objectStore('days').openKeyCursor(after === undefined ? undefined : IDBKeyRange.lowerBound(after, true));
      let day: string | undefined;
      request.onsuccess = () => { if (request.result) day = String(request.result.key); };
      tx.oncomplete = () => resolve(day);
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    } catch (error) { reject(error); }
  });
}

async function recoverDay(db: IDBDatabase, day: string, locks: LockManager, prefix: string): Promise<boolean> {
  const snapshot = await transact(db, { day });
  const owners = new Set((snapshot.get(day) ?? []).filter(entry => entry.open && entry.owner).map(entry => entry.owner!));
  const abandoned = new Set<string>();
  const releases: (() => void)[] = [];
  try {
    // A session must hold its lock before writing its first owned entry and until its last write finishes.
    // Keep acquired locks through the transaction so a liveness check cannot race another recovery.
    for (const owner of owners) {
      const release = await acquire(locks, prefix + owner);
      if (release) { abandoned.add(owner); releases.push(release); }
    }
    if (abandoned.size) await transact(db, { day }, abandoned);
    return abandoned.size > 0;
  } finally { releases.forEach(release => release()); }
}

export function createStoredBoard(options: StoreOptions = {}): StoredBoard {
  const now = options.now ?? (() => new Date());
  let database: Promise<IDBDatabase> | null = null;
  let entries: Entry[] = [];
  const tasks: Task[] = [];
  const listeners = new Set<() => void>();
  const waiters: (() => void)[] = [];
  const session = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
  const lockPrefix = `${options.databaseName ?? 'veto'}-board-session-`;
  let locks: LockManager | undefined;
  try { locks = globalThis.navigator?.locks; } catch { /* Locks are optional. */ }
  const sessionLock = locks ? acquire(locks, lockPrefix + session) : Promise.resolve(null);
  let disposed = false;
  let channel: BroadcastChannel | null = null;
  try {
    const name = `${options.databaseName ?? 'veto'}-board`;
    channel = options.createChannel ? options.createChannel(name)
      : typeof window !== 'undefined' && typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(name) : null;
  } catch { /* Cross-tab notifications are optional. */ }
  let sequence = 0;
  let currentDay = '';
  let latest: { id: string; score: number } | null = null;
  let recent: RoundRef[] = [];
  let saved = false;
  let running = false;
  let cached: number[] | null = null;

  function notify(): void {
    cached = null;
    for (const listener of listeners) {
      try { listener(); } catch { /* A listener must not interrupt storage. */ }
    }
  }

  async function drain(): Promise<void> {
    let retryDelay = 100;
    while (tasks.length) {
      const task = tasks[0];
      try {
        const db = await (database ??= openDatabase(options));
        const release = await sessionLock;
        if ('sweep' in task) {
          const day = await nextDay(db, task.after);
          if (day === undefined) { tasks.shift(); continue; }
          if (locks && await recoverDay(db, day, locks, lockPrefix)) {
            if (day === currentDay) {
              const result = await transact(db, { day });
              if (day === currentDay) { entries = result.get(day)!; notify(); }
            }
            try { channel?.postMessage(day); } catch { /* Storage still succeeded. */ }
          }
          task.after = day;
          tasks.shift();
          tasks.push(task);
          continue;
        }
        const operation = task.change?.kind === 'add' && release
          ? { ...task, change: { ...task.change, entry: { ...task.change.entry, owner: session } } } as DayTask
          : task;
        const result = await transact(db, operation);
        if (result.has(currentDay)) entries = result.get(currentDay)!;
        if (task.change) {
          const id = task.change.kind === 'add' ? task.change.entry.id : task.change.id;
          const score = task.change.kind === 'add' ? task.change.entry.score : task.change.score;
          if (latest?.id === id && latest.score === score) saved = true;
        }
        if (task.change || task.close?.length) {
          for (const day of result.keys()) {
            try { channel?.postMessage(day); } catch { /* Storage still succeeded. */ }
          }
        }
        retryDelay = 100;
      } catch {
        void database?.then(db => db.close(), () => {});
        database = null;
        await new Promise(resolve => setTimeout(resolve, retryDelay));
        retryDelay = Math.min(retryDelay * 2, 5000);
        continue;
      }
      tasks.shift();
      notify();
    }
    running = false;
    for (const resolve of waiters.splice(0)) resolve();
  }

  function enqueue(task: Task): void {
    tasks.push(task);
    cached = null;
    if (!running) { running = true; void drain(); }
  }

  function refresh(): void {
    const day = localDay(now());
    if (day !== currentDay) {
      currentDay = day;
      entries = [];
      latest = null;
      saved = false;
      enqueue({ day });
      notify();
    }
  }

  if (channel) channel.onmessage = event => {
    if (event.data === currentDay) enqueue({ day: currentDay });
  };
  refresh();
  if (locks) enqueue({ sweep: true });
  return {
    add(score) {
      if (disposed) throw new Error('Board disposed');
      refresh();
      if (!Number.isFinite(score)) throw new RangeError('Invalid score');
      const entry = { id: `${session}-${sequence++}`, score, open: true as const };
      latest = entry;
      const close = recent.length === 2 ? [recent.shift()!] : [];
      recent.push({ id: entry.id, day: currentDay });
      saved = false;
      enqueue({ day: currentDay, change: { kind: 'add', entry }, close });
      notify();
      return entry.id;
    },
    replace(previous, score, id) {
      if (disposed) throw new Error('Board disposed');
      refresh();
      if (!Number.isFinite(score)) throw new RangeError('Invalid score');
      const target = id ?? latest?.id;
      if (!target || (target === latest?.id && latest.score !== previous)) return;
      const day = recent.find(entry => entry.id === target)?.day;
      if (!day) return;
      enqueue({ day, change: { kind: 'replace', id: target, previous, score } });
      if (target === latest?.id) { latest = { id: target, score }; saved = false; }
      notify();
    },
    topFive() {
      if (!disposed) refresh();
      if (!cached) {
        cached = entries.map(entry => entry.score).sort((a, b) => b - a).slice(0, 5);
      }
      return [...cached];
    },
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    whenIdle() { return running ? new Promise(resolve => waiters.push(resolve)) : Promise.resolve(); },
    isSaved() { return saved; },
    dispose() {
      if (disposed) return;
      disposed = true;
      if (recent.length) { enqueue({ day: currentDay, close: recent }); recent = []; }
      const idle = running ? new Promise<void>(resolve => waiters.push(resolve)) : Promise.resolve();
      void idle.then(async () => { (await sessionLock)?.(); });
      if (channel) {
        const closing = channel;
        closing.onmessage = null;
        void idle.then(() => { closing.close(); if (channel === closing) channel = null; });
      }
      listeners.clear();
    },
  };
}