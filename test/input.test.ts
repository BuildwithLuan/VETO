import { describe, expect, it } from 'vitest';
import { createFixedTickRound, createInput } from '../src/input';
import { createGame, defaultConfig, step, type Input } from '../src';

const start = 10_000;
const tickMs = defaultConfig.tickMs;

function reference(seed: number, inputs: readonly Input[]) {
  let state = createGame(seed);
  state = step({ ...state, tick: -1 }, inputs);
  while (!state.finished) state = step(state, inputs);
  return state;
}

function event(type: string, timeStamp: number, properties: Record<string, unknown> = {}) {
  const result = new Event(type, { cancelable: true });
  Object.defineProperties(result, Object.fromEntries(Object.entries({ timeStamp, ...properties })
    .map(([key, value]) => [key, { value, configurable: true }])));
  return result;
}

describe('fixed tick input', () => {
  it('maps jittered timestamps independent of frame rate, including events dispatched late and out of order', () => {
    const seed = 42;
    const times = [0.1, 1, 24.9, 25.1, 107.99, 108.01, 420.3, 1100.2, 4799.9]
      .map(tick => start + tick * tickMs);
    const expected = times.map(time => ({ tick: Math.floor((time - start) / tickMs), kind: 'veto' as const }));
    const run = (hz: number) => {
      const round = createFixedTickRound(seed, start);
      const deliveries = times.map((time, index) => ({ time, dispatch: time + (index % 2 ? 110 : 7) }))
        .sort((a, b) => a.dispatch - b.dispatch);
      let next = 0;
      for (let frame = 1; frame <= hz * 40 + hz; frame++) {
        const now = start + frame * 1000 / hz;
        round.advance(now);
        while (next < deliveries.length && deliveries[next].dispatch <= now) {
          round.recordPress(deliveries[next++].time);
        }
      }
      expect(next).toBe(deliveries.length);
      expect(round.inputs).toEqual(expected);
      return round.state;
    };
    const at60 = run(60);
    expect(at60).toEqual(reference(seed, expected));
    expect(run(144)).toEqual(at60);
    expect(at60.score).not.toBe(reference(seed, []).score);
  });

  it('handles tick zero, boundaries, replay copies, and late input after completion', () => {
    const round = createFixedTickRound(9, start);
    expect(round.recordPress(start - 0.01)).toBe(false);
    expect(round.recordPress(start)).toBe(true);
    expect(round.state.tick).toBe(0);
    expect(round.state.missFlashUntilTick).toBe(Math.ceil(defaultConfig.missFlashMs / tickMs));
    expect(round.recordPress(start + tickMs * 25.5)).toBe(true);
    round.advance(start + defaultConfig.roundMs - 0.000000001);
    expect(round.state.finished).toBe(false);
    round.advance(start + defaultConfig.roundMs);
    expect(round.state.finished).toBe(true);
    expect(round.recordPress(start + defaultConfig.roundMs)).toBe(false);
    expect(round.recordPress(start + defaultConfig.roundMs - 0.01)).toBe(true);
    expect(round.recordPress(NaN)).toBe(false);
    const log = round.inputs;
    expect(round.state).toEqual(reference(9, log));
    const replay = createFixedTickRound(9, start);
    log.forEach(input => expect(replay.addInput(input)).toBe(true));
    replay.advance(start + defaultConfig.roundMs);
    expect(replay.state).toEqual(round.state);
    expect(replay.addInput({ tick: -1, kind: 'veto' })).toBe(false);
    expect(replay.addInput({ tick: 4800, kind: 'veto' })).toBe(false);
    log[0].tick = 100;
    expect(round.inputs[0].tick).toBe(0);
    const finished = round.state;
    round.advance(start);
    expect(round.state).toEqual(finished);
  });

  it('replays a late veto across an already-resolved commit', () => {
    const config = { ...defaultConfig, badShare: { start: 0, end: 0 } };
    const round = createFixedTickRound(3, start, config);
    round.advance(start + 1000);
    expect(round.state.score).toBe(10);
    expect(round.state.falseAlarms).toBe(0);
    round.recordPress(start + 25.5 * tickMs);
    expect(round.state.score).toBe(-50);
    expect(round.state.falseAlarms).toBe(1);
    expect(round.state.tick).toBe(120);
    expect(() => round.advance(NaN)).toThrow(RangeError);
    expect(() => createFixedTickRound(3, Infinity)).toThrow(RangeError);
  });

  it('retains the fractional last tick for non-integral round durations', () => {
    const config = { ...defaultConfig, roundMs: 40001 };
    const round = createFixedTickRound(1, start, config);
    expect(round.recordPress(start + config.roundMs - 0.001)).toBe(true);
    expect(round.recordPress(start + config.roundMs)).toBe(false);
    round.advance(start + config.roundMs);
    expect(round.state.finished).toBe(true);
    expect(round.inputs[0].tick).toBe(4800);
  });
});

describe('input sources', () => {
  it('excludes the starting press and handles keyboard edges and cleanup', () => {
    const keyboard = new EventTarget();
    const canvas = new EventTarget();
    let round: ReturnType<typeof createFixedTickRound> | undefined;
    const input = createInput(canvas, time => {
      if (!round) round = createFixedTickRound(4, time);
      else round.recordPress(time);
    }, { keyboardTarget: keyboard, pointerEvents: true });
    keyboard.dispatchEvent(event('keydown', start, { code: 'Space', key: ' ', repeat: false }));
    keyboard.dispatchEvent(event('keydown', start + 5, { code: 'Space', key: ' ', repeat: true }));
    keyboard.dispatchEvent(event('keyup', start + 6, { code: 'Space', key: ' ' }));
    keyboard.dispatchEvent(event('keydown', start + 10, { code: 'Enter', key: 'Enter', repeat: false }));
    keyboard.dispatchEvent(event('keydown', start + 11, { code: 'KeyA', key: 'a', repeat: false }));
    expect(round!.inputs).toEqual([{ tick: 1, kind: 'veto' }]);
    input.dispose();
    keyboard.dispatchEvent(event('keyup', start + 12, { code: 'Enter', key: 'Enter' }));
    keyboard.dispatchEvent(event('keydown', start + 20, { code: 'Space', key: ' ', repeat: false }));
    canvas.dispatchEvent(event('click', start + 20, { detail: 0 }));
    input.pollGamepads(start + 20);
    expect(round!.inputs).toHaveLength(1);
  });

  it('deduplicates pointer/touch compatibility clicks while preserving independent clicks', () => {
    const canvas = new EventTarget();
    const keyboard = new EventTarget();
    const presses: number[] = [];
    const input = createInput(canvas, time => presses.push(time), { keyboardTarget: keyboard, pointerEvents: true });
    canvas.dispatchEvent(event('pointerdown', 100, { pointerId: 7, pointerType: 'touch', clientX: 10, clientY: 20, button: 0 }));
    canvas.dispatchEvent(event('pointerdown', 101, { pointerId: 7, pointerType: 'touch', clientX: 10, clientY: 20, button: 0 }));
    keyboard.dispatchEvent(event('pointerup', 120, { pointerId: 7 }));
    canvas.dispatchEvent(event('click', 121, { pointerId: 7, clientX: 10, clientY: 20, detail: 1 }));
    canvas.dispatchEvent(event('click', 200, { clientX: 30, clientY: 40, detail: 1 }));
    canvas.dispatchEvent(event('click', 201, { detail: 0 }));
    canvas.dispatchEvent(event('pointerdown', 210, { pointerId: 8, pointerType: 'touch', clientX: 10, clientY: 20, button: 0 }));
    canvas.dispatchEvent(event('click', 220, { pointerId: 9, clientX: 10, clientY: 20, detail: 1 }));
    keyboard.dispatchEvent(event('pointerup', 5000, { pointerId: 8, clientX: 10, clientY: 20 }));
    canvas.dispatchEvent(event('click', 5001, { pointerId: 8, clientX: 10, clientY: 20, detail: 1 }));
    expect(presses).toEqual([100, 200, 201, 210, 220]);
    input.dispose();

    const fallback: number[] = [];
    const touchInput = createInput(canvas, time => fallback.push(time), { keyboardTarget: keyboard, pointerEvents: false });
    const touches = [{ identifier: 1, clientX: 50, clientY: 60 }];
    const touch = event('touchstart', 300, { changedTouches: touches });
    canvas.dispatchEvent(touch);
    expect(touch.defaultPrevented).toBe(true);
    canvas.dispatchEvent(event('click', 350, { clientX: 50, clientY: 60, detail: 1 }));
    canvas.dispatchEvent(event('click', 400, { clientX: 90, clientY: 60, detail: 1 }));
    expect(fallback).toEqual([300, 400]);
    canvas.dispatchEvent(event('touchstart', 500, { changedTouches: [{ identifier: 2, clientX: 50, clientY: 60 }] }));
    canvas.dispatchEvent(event('mousedown', 510, { sourceCapabilities: { firesTouchEvents: false } }));
    canvas.dispatchEvent(event('click', 511, { clientX: 50, clientY: 60, detail: 1 }));
    expect(fallback).toEqual([300, 400, 500, 511]);
    touchInput.dispose();
  });

  it('does not turn a held gamepad start press into a veto', () => {
    let pressed = true;
    let round: ReturnType<typeof createFixedTickRound> | undefined;
    const pad = () => [{ index: 0, buttons: [{ pressed }] } as unknown as Gamepad];
    const input = createInput(new EventTarget(), time => {
      if (!round) round = createFixedTickRound(4, time);
      else round.recordPress(time);
    }, { keyboardTarget: new EventTarget(), getGamepads: pad });
    input.pollGamepads(start);
    input.pollGamepads(start + 10);
    expect(round!.inputs).toEqual([]);
    pressed = false;
    input.pollGamepads(start + 20);
    pressed = true;
    input.pollGamepads(start + 30);
    expect(round!.inputs).toEqual([{ tick: 3, kind: 'veto' }]);
    input.dispose();
  });

  it('detects individual gamepad button edges, releases and disconnections', () => {
    const presses: number[] = [];
    let pads: (Gamepad | null)[] = [];
    const pad = (index: number, buttons: boolean[]) => ({ index, buttons: buttons.map(pressed => ({ pressed })) }) as unknown as Gamepad;
    const input = createInput(new EventTarget(), time => presses.push(time), {
      keyboardTarget: new EventTarget(), getGamepads: () => pads,
    });
    pads = [pad(0, [true, false]), pad(1, [true])];
    input.pollGamepads(10);
    input.pollGamepads(11);
    pads = [pad(0, [true, true]), null];
    input.pollGamepads(12);
    pads = [pad(0, [false, true]), pad(1, [true])];
    input.pollGamepads(13);
    pads = [pad(0, [true, true]), pad(1, [true])];
    input.pollGamepads(14);
    expect(presses).toEqual([10, 10, 12, 13, 14]);
    input.dispose();
    pads = [pad(0, [false, false])];
    input.pollGamepads(15);
    pads = [pad(0, [true, true])];
    input.pollGamepads(16);
    expect(presses).toHaveLength(5);
  });
});