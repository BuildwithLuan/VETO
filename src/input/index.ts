import { defaultConfig, type GameConfig } from '../sim/config';
import { createGame, step, type GameState, type Input } from '../sim/game';

export interface FixedTickRound {
  /** Treat the returned simulation state as immutable. Late inputs may replace it, even after it finishes. */
  readonly state: GameState;
  /** A defensive copy of the complete log, sorted by tick. */
  readonly inputs: Input[];
  recordPress(timeStamp: number): boolean;
  addInput(input: Input): boolean;
  advance(timeStamp: number): GameState;
}

/** Times use the same monotonic time origin as DOM event.timeStamp and requestAnimationFrame. */
export function createFixedTickRound(seed: number, startTime: number, config: GameConfig = defaultConfig): FixedTickRound {
  if (!Number.isFinite(startTime)) throw new RangeError('Invalid round start time');
  const initial = createGame(seed, config);
  const { tickMs, roundMs } = initial.config;
  const endTick = Math.ceil(roundMs / tickMs);
  const byTick = new Map<number, Input[]>();
  const snapshots: GameState[] = [step({ ...initial, tick: -1 }, [])];

  function replayFrom(tick: number): void {
    const target = snapshots.length - 1;
    if (tick === 0) snapshots[0] = step({ ...initial, tick: -1 }, byTick.get(0) ?? []);
    for (let next = Math.max(1, tick); next <= target; next++) {
      snapshots[next] = step(snapshots[next - 1], byTick.get(next) ?? []);
    }
  }

  function addInput(input: Input): boolean {
    if (input.kind !== 'veto' || !Number.isInteger(input.tick) || input.tick < 0 || input.tick >= endTick) return false;
    const entries = byTick.get(input.tick) ?? [];
    entries.push({ tick: input.tick, kind: 'veto' });
    byTick.set(input.tick, entries);
    if (input.tick < snapshots.length) replayFrom(input.tick);
    return true;
  }

  return {
    get state() { return snapshots[snapshots.length - 1]; },
    get inputs() {
      return [...byTick.entries()].sort(([a], [b]) => a - b)
        .flatMap(([, entries]) => entries.map(input => ({ ...input })));
    },
    addInput,
    recordPress(timeStamp) {
      const elapsed = timeStamp - startTime;
      if (!Number.isFinite(elapsed) || elapsed < 0 || elapsed >= roundMs) return false;
      return addInput({ tick: Math.floor(elapsed / tickMs), kind: 'veto' });
    },
    advance(timeStamp) {
      if (!Number.isFinite(timeStamp)) throw new RangeError('Invalid frame time');
      const elapsed = Math.max(0, timeStamp - startTime);
      const target = elapsed >= roundMs ? endTick : Math.min(endTick - 1, Math.floor(elapsed / tickMs + 1e-9));
      while (snapshots.length - 1 < target) {
        const tick = snapshots.length;
        snapshots.push(step(snapshots[tick - 1], byTick.get(tick) ?? []));
      }
      return snapshots[snapshots.length - 1];
    },
  };
}

export interface InputOptions {
  keyboardTarget?: EventTarget;
  pointerEvents?: boolean;
  getGamepads?: () => readonly (Gamepad | null)[];
}

export interface InputSource {
  pollGamepads(timeStamp: number): void;
  dispose(): void;
}

interface PendingClick {
  id: number;
  x: number;
  y: number;
  time: number;
}

/**
 * Call onPress to start a round OR record a veto, not both. Keep this source across rounds
 * so a held start button cannot become a veto. Poll gamepads once per frame using that
 * frame's monotonic timestamp; gamepads do not supply individual button event times.
 */
export function createInput(canvas: EventTarget, onPress: (timeStamp: number) => void, options: InputOptions = {}): InputSource {
  const target = options.keyboardTarget ?? window;
  const pointerEvents = options.pointerEvents ?? ('PointerEvent' in globalThis);
  const getGamepads = options.getGamepads ?? (() => globalThis.navigator?.getGamepads?.() ?? []);
  const keys = new Set<string>();
  const active = new Set<number>();
  let pending: PendingClick[] = [];
  let buttons = new Map<number, boolean[]>();
  let disposed = false;
  const listeners: [EventTarget, string, EventListener, AddEventListenerOptions | undefined][] = [];

  function listen(element: EventTarget, type: string, handler: EventListener, listenerOptions?: AddEventListenerOptions): void {
    element.addEventListener(type, handler, listenerOptions);
    listeners.push([element, type, handler, listenerOptions]);
  }

  function keyId(event: KeyboardEvent): string | null {
    if (event.code === 'Space' || event.key === ' ') return 'Space';
    if (event.code === 'Enter' || event.code === 'NumpadEnter' || event.key === 'Enter') return event.code || 'Enter';
    return null;
  }

  listen(target, 'keydown', raw => {
    const event = raw as KeyboardEvent;
    const key = keyId(event);
    if (!key) return;
    event.preventDefault();
    if (!event.repeat && !keys.has(key)) {
      keys.add(key);
      onPress(event.timeStamp);
    }
  });
  listen(target, 'keyup', raw => {
    const key = keyId(raw as KeyboardEvent);
    if (key) keys.delete(key);
  });
  listen(target, 'blur', () => { keys.clear(); active.clear(); });

  function down(id: number, x: number, y: number, time: number): void {
    if (disposed || active.has(id)) return;
    active.add(id);
    pending = pending.filter(click => click.id !== id && time - click.time <= 3000);
    pending.push({ id, x, y, time });
    onPress(time);
  }

  function up(id: number, x: number, y: number, time: number): void {
    active.delete(id);
    const click = pending.find(item => item.id === id);
    if (click) Object.assign(click, { x, y, time });
  }

  if (pointerEvents) {
    listen(canvas, 'pointerdown', raw => {
      const event = raw as PointerEvent;
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      event.preventDefault();
      down(event.pointerId, event.clientX, event.clientY, event.timeStamp);
    });
    listen(target, 'pointerup', raw => {
      const event = raw as PointerEvent;
      up(event.pointerId, event.clientX, event.clientY, event.timeStamp);
    });
    listen(target, 'pointercancel', raw => {
      const event = raw as PointerEvent;
      active.delete(event.pointerId);
      pending = pending.filter(click => click.id !== event.pointerId);
    });
  } else {
    listen(canvas, 'mousedown', raw => {
      const event = raw as MouseEvent & { sourceCapabilities?: { firesTouchEvents: boolean } };
      if (!event.sourceCapabilities?.firesTouchEvents) pending = [];
    });
    listen(canvas, 'touchstart', raw => {
      const event = raw as TouchEvent;
      event.preventDefault();
      for (const touch of Array.from(event.changedTouches)) down(touch.identifier, touch.clientX, touch.clientY, event.timeStamp);
    }, { passive: false });
    listen(target, 'touchend', raw => {
      const event = raw as TouchEvent;
      for (const touch of Array.from(event.changedTouches)) up(touch.identifier, touch.clientX, touch.clientY, event.timeStamp);
    });
    listen(target, 'touchcancel', raw => {
      for (const touch of Array.from((raw as TouchEvent).changedTouches)) {
        active.delete(touch.identifier);
        pending = pending.filter(click => click.id !== touch.identifier);
      }
    });
  }
  listen(canvas, 'click', raw => {
    const event = raw as PointerEvent;
    pending = pending.filter(click => event.timeStamp - click.time <= 3000);
    const hasPointerId = typeof event.pointerId === 'number' && event.pointerId >= 0;
    const index = event.detail === 0 ? -1 : pending.findIndex(click => hasPointerId ? click.id === event.pointerId
      : Math.abs(click.x - event.clientX) <= 25 && Math.abs(click.y - event.clientY) <= 25);
    if (index >= 0) pending.splice(index, 1);
    else onPress(event.timeStamp);
  });

  return {
    pollGamepads(timeStamp) {
      if (disposed) return;
      const next = new Map<number, boolean[]>();
      let presses = 0;
      for (const pad of getGamepads()) {
        if (!pad) continue;
        const previous = buttons.get(pad.index) ?? [];
        const current = pad.buttons.map(button => button.pressed);
        next.set(pad.index, current);
        current.forEach((pressed, index) => {
          if (pressed && !previous[index]) presses++;
        });
      }
      buttons = next;
      while (presses-- > 0 && !disposed) onPress(timeStamp);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const [element, type, handler, listenerOptions] of listeners) element.removeEventListener(type, handler, listenerOptions);
      keys.clear();
      active.clear();
      pending = [];
      buttons.clear();
    },
  };
}