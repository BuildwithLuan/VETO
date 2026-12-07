import type { TodayBoard } from '../app/board';

interface Entry { id: string; score: number }
// Keep all candidates so a late amendment can restore scores displaced from the top five.
interface DayRecord { day: string; entries: Entry[] }
type Change = { kind: 'add'; entry: Entry } | { kind: 'replace'; id: string; previous: number; score: number };
interface Task { day: string; change?: Change }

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
  let database: Promise<IDBDatabase> | null = null;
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
  let recent: { id: string; day: string }[] = [];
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
        records.set(task.day, await transact(db, task));
        if (task.change) {
          const id = task.change.kind === 'add' ? task.change.entry.id : task.change.id;
          const score = task.change.kind === 'add' ? task.change.entry.score : task.change.score;
          if (latest?.id === id && latest.score === score) saved = true;
          try { channel?.postMessage(task.day); } catch { /* Storage still succeeded. */ }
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
  return {
    add(score) {
      refresh();
      if (!Number.isFinite(score)) throw new RangeError('Invalid score');
      const entry = { id: `${session}-${sequence++}`, score };
      latest = entry;
      recent = [...recent, { id: entry.id, day: currentDay }].slice(-2);
      saved = false;
      enqueue({ day: currentDay, change: { kind: 'add', entry } });
      notify();
      return entry.id;
    },
    replace(previous, score, id) {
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
      refresh();
      if (!cached) {
        const entries = records.get(currentDay) ?? [];
        cached = entries.map(entry => entry.score).sort((a, b) => b - a).slice(0, 5);
      }
      return [...cached];
    },
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    whenIdle() { return running ? new Promise(resolve => waiters.push(resolve)) : Promise.resolve(); },
    isSaved() { return saved; },
    dispose() { channel?.close(); channel = null; listeners.clear(); },
  };
}