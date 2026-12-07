import type { TodayBoard } from '../app/board';

interface Entry { id: string; score: number }
// Keep all candidates so a late amendment can restore scores displaced from the top five.
interface DayRecord { day: string; entries: Entry[] }
type Change = { kind: 'add'; entry: Entry } | { kind: 'replace'; id: string; previous: number; score: number };
interface Task { day: string; change?: Change }

export interface StoredBoard extends TodayBoard {
  subscribe(listener: () => void): () => void;
  whenIdle(): Promise<void>;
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

function transact(db: IDBDatabase, task: Task): Promise<Entry[]> {
  return new Promise((resolve, reject) => {
    let result: Entry[] = [];
    try {
      const tx = db.transaction('days', task.change ? 'readwrite' : 'readonly');
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
      const store = tx.objectStore('days');
      const request = store.get(task.day);
      request.onsuccess = () => {
        try {
          const record = request.result as DayRecord | undefined;
          result = apply(record?.entries ?? [], task.change);
          if (task.change) store.put({ day: task.day, entries: result } satisfies DayRecord);
        } catch (error) {
          try { tx.abort(); } catch { /* Already inactive. */ }
          reject(error);
        }
      };
    } catch (error) { reject(error); }
  });
}

export function createStoredBoard(options: StoreOptions = {}): StoredBoard {
  const now = options.now ?? (() => new Date());
  const database = openDatabase(options);
  const records = new Map<string, Entry[]>();
  const tasks: Task[] = [];
  const listeners = new Set<() => void>();
  const waiters: (() => void)[] = [];
  const session = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
  let channel: BroadcastChannel | null = null;
  try {
    const name = `${options.databaseName ?? 'veto'}-board`;
    channel = options.createChannel ? options.createChannel(name)
      : typeof window !== 'undefined' && typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(name) : null;
  } catch { /* Cross-tab notifications are optional. */ }
  let sequence = 0;
  let currentDay = '';
  let latest: { id: string; score: number } | null = null;
  let running = false;
  let fallback = false;
  let cached: number[] | null = null;

  function notify(): void {
    cached = null;
    for (const listener of listeners) {
      try { listener(); } catch { /* A listener must not interrupt storage. */ }
    }
  }

  async function drain(): Promise<void> {
    while (tasks.length) {
      const task = tasks[0];
      if (!fallback) {
        try {
          const db = await database;
          records.set(task.day, await transact(db, task));
          if (task.change) {
            try { channel?.postMessage(task.day); } catch { /* Storage still succeeded. */ }
          }
        } catch {
          fallback = true;
          void database.then(db => db.close(), () => {});
        }
      }
      if (fallback) records.set(task.day, apply(records.get(task.day) ?? [], task.change));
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
      latest = null;
      enqueue({ day });
      notify();
    }
  }

  if (channel) channel.onmessage = event => {
    if (!fallback && event.data === currentDay) enqueue({ day: currentDay });
  };
  refresh();
  return {
    add(score) {
      refresh();
      if (!Number.isFinite(score)) throw new RangeError('Invalid score');
      const entry = { id: `${session}-${sequence++}`, score };
      latest = entry;
      enqueue({ day: currentDay, change: { kind: 'add', entry } });
      notify();
    },
    replace(previous, score) {
      refresh();
      if (!Number.isFinite(score)) throw new RangeError('Invalid score');
      if (latest?.score !== previous) return;
      enqueue({ day: currentDay, change: { kind: 'replace', id: latest.id, previous, score } });
      latest = { id: latest.id, score };
      notify();
    },
    topFive() {
      refresh();
      if (!cached) {
        let entries = records.get(currentDay) ?? [];
        for (const task of tasks) if (task.day === currentDay) entries = apply(entries, task.change);
        cached = entries.map(entry => entry.score).sort((a, b) => b - a).slice(0, 5);
      }
      return [...cached];
    },
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    whenIdle() { return running ? new Promise(resolve => waiters.push(resolve)) : Promise.resolve(); },
    dispose() { channel?.close(); channel = null; listeners.clear(); },
  };
}