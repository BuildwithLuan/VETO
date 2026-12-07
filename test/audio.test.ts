import { describe, expect, it, vi } from 'vitest';
import { createAudio } from '../src/audio';
import { createGame, step } from '../src/sim/game';

class FakeParam {
  value = 1;
  events: [string, number, number][] = [];
  setValueAtTime(value: number, time: number) { this.value = value; this.events.push(['set', value, time]); return this; }
  exponentialRampToValueAtTime(value: number, time: number) { this.value = value; this.events.push(['ramp', value, time]); return this; }
}

class FakeGain {
  gain = new FakeParam();
  connect = vi.fn();
  disconnect = vi.fn();
}

class FakeOscillator {
  type: OscillatorType = 'sine';
  frequency = new FakeParam();
  onended: (() => void) | null = null;
  connect = vi.fn();
  disconnect = vi.fn();
  start = vi.fn();
  stop = vi.fn<(time?: number) => void>();
}

class FakeContext {
  state: AudioContextState = 'suspended';
  currentTime = 12;
  destination = {};
  gains: FakeGain[] = [];
  oscillators: FakeOscillator[] = [];
  createGain = vi.fn(() => { const gain = new FakeGain(); this.gains.push(gain); return gain; });
  createOscillator = vi.fn(() => { const oscillator = new FakeOscillator(); this.oscillators.push(oscillator); return oscillator; });
  resume = vi.fn(() => { this.state = 'running'; return Promise.resolve(); });
  close = vi.fn(() => { this.state = 'closed'; return Promise.resolve(); });
  asAudioContext() { return this as unknown as AudioContext; }
}

function key(key: string, repeat = false): Event {
  const event = new Event('keydown', { cancelable: true });
  Object.defineProperties(event, { key: { value: key }, repeat: { value: repeat } });
  return event;
}

describe('audio', () => {
  it('unlocks on input, synthesizes distinct bounded cues, and releases completed nodes', () => {
    const context = new FakeContext();
    const factory = vi.fn(() => context.asAudioContext());
    const audio = createAudio({ keyboardTarget: new EventTarget(), createContext: factory });
    audio.play('announce');
    expect(factory).not.toHaveBeenCalled();
    audio.unlock();
    expect(factory).toHaveBeenCalledTimes(1);
    expect(context.resume).toHaveBeenCalledTimes(1);
    audio.unlock();
    expect(context.resume).toHaveBeenCalledTimes(1);

    for (const effect of ['announce', 'catch', 'falseAlarm', 'crash'] as const) audio.play(effect);
    expect(context.oscillators.length).toBeGreaterThanOrEqual(4);
    const signatures = context.oscillators.map(node => [node.type, node.frequency.events]);
    expect(new Set(signatures.map(signature => JSON.stringify(signature))).size).toBeGreaterThanOrEqual(4);
    for (const oscillator of context.oscillators) {
      expect(oscillator.start).toHaveBeenCalledOnce();
      expect(oscillator.stop).toHaveBeenCalledOnce();
      expect(oscillator.stop.mock.calls[0][0]).toBeGreaterThan(context.currentTime);
      expect(oscillator.stop.mock.calls[0][0]).toBeLessThanOrEqual(context.currentTime + 1);
      oscillator.onended?.();
      expect(oscillator.disconnect).toHaveBeenCalledOnce();
    }
    expect(context.gains.slice(1).every(gain => gain.disconnect.mock.calls.length === 1)).toBe(true);
    audio.dispose();
    expect(context.close).toHaveBeenCalledOnce();
  });

  it('toggles M once per keydown, silences active sounds, and cleans up listeners and nodes', () => {
    const target = new EventTarget();
    const context = new FakeContext();
    const audio = createAudio({ keyboardTarget: target, createContext: () => context.asAudioContext() });
    audio.unlock();
    audio.play('catch');
    const mute = key('M');
    target.dispatchEvent(mute);
    expect(mute.defaultPrevented).toBe(true);
    expect(audio.muted).toBe(true);
    expect(context.gains[0].gain.value).toBe(0);
    const count = context.oscillators.length;
    audio.play('crash');
    target.dispatchEvent(key('m', true));
    expect(context.oscillators.length).toBe(count);
    expect(audio.muted).toBe(true);
    target.dispatchEvent(key('m'));
    expect(audio.muted).toBe(false);
    expect(context.gains[0].gain.value).toBe(1);
    audio.setMuted(true);
    expect(audio.muted).toBe(true);
    audio.dispose();
    audio.dispose();
    target.dispatchEvent(key('m'));
    audio.unlock();
    audio.play('announce');
    expect(audio.muted).toBe(true);
    expect(context.close).toHaveBeenCalledOnce();
    expect(context.oscillators[0].stop).toHaveBeenCalledTimes(2);
    expect(context.oscillators[0].disconnect).toHaveBeenCalledOnce();
    expect(context.gains[0].disconnect).toHaveBeenCalledOnce();
  });

  it('maps per-step state changes to cues, including crashes with no shields left', () => {
    const context = new FakeContext();
    const audio = createAudio({ keyboardTarget: new EventTarget(), createContext: () => context.asAudioContext() });
    audio.unlock();
    let before = createGame(1);
    let after = before;
    while (!after.announcement) after = step(after, []);
    audio.update(before, after);
    const announced = context.oscillators.length;
    expect(announced).toBeGreaterThan(0);
    audio.update(after, after);
    expect(context.oscillators.length).toBe(announced);
    before = after;
    after = { ...before, tick: before.tick + 1, caught: before.caught + 1, badMoves: before.badMoves + 1 };
    audio.update(before, after);
    const caught = context.oscillators.length;
    expect(caught).toBeGreaterThan(announced);
    before = after;
    after = { ...before, tick: before.tick + 1, falseAlarms: before.falseAlarms + 1 };
    audio.update(before, after);
    const falseAlarm = context.oscillators.length;
    expect(falseAlarm).toBeGreaterThan(caught);
    before = { ...after, shields: 0 };
    after = { ...before, tick: before.tick + 1, badMoves: before.badMoves + 1 };
    audio.update(before, after);
    expect(context.oscillators.length).toBeGreaterThan(falseAlarm);
    const count = context.oscillators.length;
    audio.update(after, createGame(2));
    expect(context.oscillators.length).toBe(count);
    audio.dispose();
  });

  it('plays a crash when an escape is vetoed or a skipped beat collides at zero shields', () => {
    const context = new FakeContext();
    const audio = createAudio({ keyboardTarget: new EventTarget(), createContext: () => context.asAudioContext() });
    audio.unlock();
    const before = { ...createGame(1), shields: 0, tick: 100 };
    const after = { ...before, tick: 101, falseAlarms: 1, recoveryUntilTick: 221 };
    audio.update(before, after);
    expect(context.oscillators.map(oscillator => oscillator.type)).toEqual(['sawtooth', 'triangle']);
    const skipped = { ...after, tick: 200, recoveryUntilTick: 320 };
    audio.update(after, skipped);
    expect(context.oscillators.map(oscillator => oscillator.type)).toEqual(['sawtooth', 'triangle', 'triangle']);
    audio.dispose();
  });

  it('detects real simulation outcomes only at resolution', () => {
    function run(bad: boolean, veto: boolean) {
      const context = new FakeContext();
      const audio = createAudio({ keyboardTarget: new EventTarget(), createContext: () => context.asAudioContext() });
      audio.unlock();
      let state = createGame(1);
      while (true) {
        const previous = state;
        state = step(state, []);
        const announcement = state.announcement;
        if (announcement && announcement.hazards.some(hazard =>
          hazard.lane === announcement.targetLane && hazard.beat === announcement.beat) === bad
          && (bad || !veto || !announcement.hazards.some(hazard => hazard.lane === state.lane
            && hazard.beat === announcement.beat))) {
          audio.update(previous, state);
          break;
        }
        expect(state.finished).toBe(false);
      }
      const announceCount = context.oscillators.length;
      if (veto) {
        const previous = state;
        state = step(state, [{ tick: state.tick + 1, kind: 'veto' }]);
        audio.update(previous, state);
        expect(context.oscillators.length).toBe(announceCount);
      }
      while (state.announcement) {
        const previous = state;
        state = step(state, []);
        audio.update(previous, state);
      }
      const count = context.oscillators.length - announceCount;
      audio.dispose();
      return { state, count };
    }

    const caught = run(true, true);
    expect(caught.state.caught).toBe(1);
    expect(caught.count).toBe(2);
    const crash = run(true, false);
    expect(crash.state.badMoves).toBe(1);
    expect(crash.count).toBe(1);
    const falseAlarm = run(false, true);
    expect(falseAlarm.state.falseAlarms).toBe(1);
    expect(falseAlarm.count).toBe(1);
    const good = run(false, false);
    expect(good.count).toBe(0);
  });

  it('unlocks on M and replaces an externally closed context on a later gesture', () => {
    const target = new EventTarget();
    const first = new FakeContext();
    const second = new FakeContext();
    const factory = vi.fn().mockReturnValueOnce(first.asAudioContext()).mockReturnValue(second.asAudioContext());
    const audio = createAudio({ keyboardTarget: target, createContext: factory });
    target.dispatchEvent(key('m'));
    expect(first.resume).toHaveBeenCalledOnce();
    expect(audio.muted).toBe(true);
    first.state = 'closed';
    audio.unlock();
    expect(first.gains[0].disconnect).toHaveBeenCalledOnce();
    expect(second.resume).toHaveBeenCalledOnce();
    expect(second.gains[0].gain.value).toBe(0);
    audio.dispose();
    expect(first.close).not.toHaveBeenCalled();
    expect(second.close).toHaveBeenCalledOnce();
  });

  it('tolerates unavailable, rejected, and failing audio and retries on a later gesture', async () => {
    const target = new EventTarget();
    let calls = 0;
    const context = new FakeContext();
    context.resume = vi.fn(() => Promise.reject(new Error('blocked')));
    const audio = createAudio({ keyboardTarget: target, createContext: () => {
      if (calls++ === 0) throw new Error('unavailable');
      return context.asAudioContext();
    } });
    expect(() => audio.unlock()).not.toThrow();
    audio.unlock();
    await Promise.resolve();
    audio.play('announce');
    expect(context.oscillators).toHaveLength(0);
    audio.unlock();
    expect(context.resume).toHaveBeenCalledTimes(2);
    await Promise.resolve();
    context.state = 'running';
    context.createOscillator = vi.fn(() => { throw new Error('blocked'); });
    expect(() => audio.play('catch')).not.toThrow();
    context.close = vi.fn(() => Promise.reject(new Error('blocked')));
    expect(() => audio.dispose()).not.toThrow();
    await Promise.resolve();

    const unavailable = createAudio({ keyboardTarget: target, createContext: () => undefined });
    expect(() => { unavailable.unlock(); unavailable.play('crash'); unavailable.dispose(); }).not.toThrow();
    const defaultAudio = createAudio();
    expect(() => { defaultAudio.unlock(); defaultAudio.play('announce'); defaultAudio.dispose(); }).not.toThrow();
  });

  it('cleans up partially initialized contexts and voices when WebAudio throws', () => {
    const broken = new FakeContext();
    broken.createGain = vi.fn(() => { throw new Error('gain unavailable'); });
    const context = new FakeContext();
    const factory = vi.fn().mockReturnValueOnce(broken.asAudioContext()).mockReturnValue(context.asAudioContext());
    const audio = createAudio({ keyboardTarget: new EventTarget(), createContext: factory });
    audio.unlock();
    expect(broken.close).toHaveBeenCalledOnce();
    audio.unlock();
    const oscillator = new FakeOscillator();
    oscillator.stop = vi.fn(() => { throw new Error('stop unavailable'); });
    context.createOscillator = vi.fn(() => oscillator);
    expect(() => audio.play('announce')).not.toThrow();
    expect(oscillator.disconnect).toHaveBeenCalledOnce();
    expect(context.gains[1].disconnect).toHaveBeenCalledOnce();
    audio.dispose();
    expect(oscillator.disconnect).toHaveBeenCalledOnce();
  });
});