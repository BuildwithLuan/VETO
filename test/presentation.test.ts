import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRoundRenderer } from '../src/render';
import * as simulation from '../src/sim/game';
import type { GameState, Observation } from '../src/sim/game';
import { defaultConfig } from '../src/sim/config';

function context() {
  const gradient = { addColorStop: vi.fn() };
  const sky = {
    createLinearGradient: vi.fn(() => gradient), setTransform: vi.fn(), fillStyle: '',
    fillRect: vi.fn(), beginPath: vi.fn(), ellipse: vi.fn(), fill: vi.fn(),
  };
  const skyCanvas = { width: 0, height: 0, getContext: vi.fn(() => sky) };
  const ctx = {
    canvas: { width: 1000, height: 700, ownerDocument: { createElement: vi.fn(() => skyCanvas) } },
    fillStyle: '', strokeStyle: '', lineWidth: 0,
    font: '', textAlign: '', textBaseline: '', globalAlpha: 1, shadowBlur: 0, shadowColor: '',
    createLinearGradient: vi.fn(() => gradient), save: vi.fn(), restore: vi.fn(), setTransform: vi.fn(),
    translate: vi.fn(), fillRect: vi.fn(), beginPath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(),
    closePath: vi.fn(), fill: vi.fn(), stroke: vi.fn(), clip: vi.fn(), fillText: vi.fn(),
    ellipse: vi.fn(), arc: vi.fn(), drawImage: vi.fn(),
  };
  return { ctx, sky, skyCanvas, drawing: ctx as unknown as CanvasRenderingContext2D };
}

const initialView = simulation.observe(simulation.createGame(1, { ...defaultConfig, tickMs: 10 }));

function view(overrides: Partial<Observation> = {}): Observation {
  return {
    ...initialView,
    tick: 50, tickMs: 10, lane: 2, finished: false,
    announcement: null, hazards: [[], [], [], [], []], approachingHazards: [],
    score: 230, shields: 2, streak: 6, multiplier: 3,
    ...overrides,
  };
}

const inaccessibleState = new Proxy({} as GameState, {
  get() { throw new Error('renderer accessed GameState'); },
});
const size = { width: 1000, height: 700 };

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('presentation v2', () => {
  it('uses only observations, paints a gradient and parallax clouds, and draws the observed HUD', () => {
    vi.spyOn(simulation, 'observe').mockReturnValue(view());
    const { ctx, sky, drawing } = context();
    createRoundRenderer().render(drawing, inaccessibleState, size);
    expect(sky.createLinearGradient).toHaveBeenCalled();
    expect(sky.ellipse.mock.calls.length).toBeGreaterThan(2);
    expect(ctx.drawImage).toHaveBeenCalled();
    expect(ctx.fillText.mock.calls.map(call => call[0])).toEqual(expect.arrayContaining(['230', '2', '6', '×3']));
  });

  it('uses observed round configuration and multiplier for the HUD', () => {
    vi.spyOn(simulation, 'observe').mockReturnValue(view({
      tick: 500, multiplier: 7, config: { ...initialView.config, roundMs: 12_000, maxMultiplier: 8, streakPerMultiplier: 1 },
    }));
    const { ctx, drawing } = context();
    createRoundRenderer().render(drawing, inaccessibleState, size);
    expect(ctx.fillText.mock.calls.map(call => call[0])).toEqual(expect.arrayContaining(['7', '×7']));
  });

  it('fills letterboxed viewports with the gradient and clouds', () => {
    vi.spyOn(simulation, 'observe').mockReturnValue(view());
    const { ctx, sky, drawing } = context();
    ctx.canvas.width = 1920;
    ctx.canvas.height = 400;
    createRoundRenderer().render(drawing, inaccessibleState, { width: 1920, height: 400 });
    expect(sky.createLinearGradient).toHaveBeenCalledWith(0, 0, 0, 400);
    expect(sky.fillRect).toHaveBeenCalledWith(0, 0, 1920, 400);
    expect(ctx.drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 1920, 400);
    expect(ctx.setTransform.mock.calls[0]).toEqual([1, 0, 0, 1, 0, 0]);
    expect(sky.ellipse.mock.calls.some(call => call[0] > 1700)).toBe(true);
  });

  it('animates both cloud layers and freezes them for reduced motion', () => {
    const spy = vi.spyOn(simulation, 'observe');
    const { sky, drawing } = context();
    const renderer = createRoundRenderer();
    function clouds(tick: number) {
      sky.ellipse.mockClear();
      spy.mockReturnValue(view({ tick }));
      renderer.render(drawing, inaccessibleState, size);
      return sky.ellipse.mock.calls.map(call => call[0]);
    }
    const start = clouds(50);
    const later = clouds(150);
    expect(later[0]).toBeGreaterThan(start[0]);
    expect(later[12] - start[12]).toBeGreaterThan(later[0] - start[0]);
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true })));
    const frozen = clouds(150);
    expect(frozen.length).toBeGreaterThan(2);
    expect(clouds(250)).toEqual([]);
    expect(clouds(0)).toEqual([]);
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false })));
    clouds(150);
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true })));
    expect(clouds(250)).toEqual(frozen);
  });

  it('reuses the bounded sky cache until cloud movement or viewport size changes', () => {
    const spy = vi.spyOn(simulation, 'observe');
    const { ctx, sky, skyCanvas, drawing } = context();
    const renderer = createRoundRenderer();
    spy.mockReturnValue(view({ tick: 50 }));
    renderer.render(drawing, inaccessibleState, size);
    expect(skyCanvas.width).toBeLessThanOrEqual(1280);
    expect(skyCanvas.height).toBeLessThanOrEqual(720);
    expect(sky.createLinearGradient).toHaveBeenCalledTimes(1);
    const ellipses = sky.ellipse.mock.calls.length;
    spy.mockReturnValue(view({ tick: 51 }));
    renderer.render(drawing, inaccessibleState, size);
    expect(sky.ellipse).toHaveBeenCalledTimes(ellipses);
    expect(ctx.drawImage).toHaveBeenCalledTimes(2);
    spy.mockReturnValue(view({ tick: 75 }));
    renderer.render(drawing, inaccessibleState, size);
    expect(sky.ellipse.mock.calls.length).toBeGreaterThan(ellipses);
    expect(sky.createLinearGradient).toHaveBeenCalledTimes(1);
    renderer.render(drawing, inaccessibleState, { width: 1920, height: 1080 });
    expect(sky.createLinearGradient).toHaveBeenCalledTimes(2);
    expect(skyCanvas.width).toBeLessThanOrEqual(1280);
    expect(skyCanvas.height).toBeLessThanOrEqual(720);
    expect(ctx.canvas.ownerDocument.createElement).toHaveBeenCalledTimes(1);
    ctx.canvas.width = 2000;
    ctx.canvas.height = 1400;
    renderer.render(drawing, inaccessibleState, size);
    expect(sky.createLinearGradient).toHaveBeenCalledTimes(3);
    expect(skyCanvas.width).toBe(1029);
    expect(skyCanvas.height).toBe(720);
    ctx.canvas.width = 1000;
    ctx.canvas.height = 700;
    renderer.render(drawing, inaccessibleState, size);
    expect(sky.createLinearGradient).toHaveBeenCalledTimes(4);
    expect(skyCanvas.width).toBe(1000);
    expect(skyCanvas.height).toBe(700);
    renderer.reset();
    renderer.render(drawing, inaccessibleState, size);
    expect(sky.createLinearGradient).toHaveBeenCalledTimes(4);
    expect(ctx.canvas.ownerDocument.createElement).toHaveBeenCalledTimes(1);
  });

  it('draws the ship glow in translucent outlines without a blur filter', () => {
    vi.spyOn(simulation, 'observe').mockReturnValue(view());
    const { ctx, drawing } = context();
    const strokes: [string, number][] = [];
    ctx.stroke.mockImplementation(() => { strokes.push([ctx.strokeStyle, ctx.lineWidth]); });
    createRoundRenderer().render(drawing, inaccessibleState, size);
    expect(strokes).toEqual(expect.arrayContaining([
      ['rgba(90, 200, 250, 0.08)', 20], ['rgba(90, 200, 250, 0.16)', 10], ['#f4faff', 3],
    ]));
    expect(ctx.fillStyle).not.toBe('');
    expect(ctx.shadowBlur).toBe(0);
  });

  it('draws directly if an offscreen canvas is unavailable', () => {
    vi.spyOn(simulation, 'observe').mockReturnValue(view());
    const { ctx, drawing } = context();
    ctx.canvas.ownerDocument.createElement.mockReturnValueOnce({ width: 0, height: 0, getContext: vi.fn(() => null) } as never);
    createRoundRenderer().render(drawing, inaccessibleState, size);
    expect(ctx.createLinearGradient).toHaveBeenCalled();
    expect(ctx.ellipse.mock.calls.length).toBeGreaterThan(2);
    expect(ctx.drawImage).not.toHaveBeenCalled();
  });

  it('scrolls by scheduled beat timing independently of hazards', () => {
    const spy = vi.spyOn(simulation, 'observe');
    const { ctx, drawing } = context();
    const renderer = createRoundRenderer();
    function lineY(observation: Observation) {
      ctx.fillRect.mockClear();
      spy.mockReturnValue(observation);
      renderer.render(drawing, inaccessibleState, size);
      return ctx.fillRect.mock.calls.find(call => call[2] === 2 && call[3] === 16)![1];
    }
    const base = view({ tick: 110, beat: 2, previousCommitTick: 100, nextCommitTick: 200 });
    const y = lineY(base);
    expect(lineY({ ...base, approachingHazards: [{ lane: 1, beat: 4, spawnTick: 40, impactTick: 300 }] })).toBe(y);
    expect(lineY({ ...base, tick: 120 })).toBeGreaterThan(y);
    expect(lineY({ ...base, nextCommitTick: 300 })).not.toBe(y);
  });

  it('pulses on scheduled commits, including skipped beats without an announcement', () => {
    const spy = vi.spyOn(simulation, 'observe');
    const { ctx, drawing } = context();
    const renderer = createRoundRenderer();
    const widths: number[] = [];
    ctx.stroke.mockImplementation(() => { widths.push(ctx.lineWidth); });
    const skipped = view({ tick: 99, beat: 2, previousCommitTick: 100, nextCommitTick: 200 });
    spy.mockReturnValue(skipped);
    renderer.render(drawing, inaccessibleState, size);
    expect(widths).not.toContain(4);
    widths.length = 0;
    spy.mockReturnValue({ ...skipped, tick: 100 });
    renderer.render(drawing, inaccessibleState, size);
    expect(widths).toContain(4);
    widths.length = 0;
    spy.mockReturnValue({ ...skipped, tick: 118 });
    renderer.render(drawing, inaccessibleState, size);
    expect(widths).not.toContain(4);
  });

  it('uses the pre-catch multiplier from the observed configuration for the catch pop', () => {
    const spy = vi.spyOn(simulation, 'observe');
    const { ctx, drawing } = context();
    const renderer = createRoundRenderer();
    const config = { ...initialView.config, streakPerMultiplier: 2, maxMultiplier: 8 };
    spy.mockReturnValue(view({ config, streak: 1, multiplier: 1 }));
    renderer.render(drawing, inaccessibleState, size);
    ctx.fillText.mockClear();
    spy.mockReturnValue(view({ tick: 51, config, caught: 1, streak: 2, multiplier: 2 }));
    renderer.render(drawing, inaccessibleState, size);
    expect(ctx.fillText.mock.calls.map(call => call[0])).toEqual(expect.arrayContaining(['VETO', '×1', '×2']));
  });

  it('moves observed hazards from spawn to the ship row and draws hazards without an announcement', () => {
    const spy = vi.spyOn(simulation, 'observe');
    const hazard = { lane: 1, beat: 4, spawnTick: 10, impactTick: 110 };
    const { ctx, drawing } = context();
    let hazardY = 0;
    ctx.fill.mockImplementation(() => {
      if (ctx.fillStyle === '#ff5964') hazardY = ctx.moveTo.mock.lastCall![1];
    });
    const renderer = createRoundRenderer();
    spy.mockReturnValue(view({ tick: 10, approachingHazards: [hazard] }));
    renderer.render(drawing, inaccessibleState, size);
    const start = hazardY;
    spy.mockReturnValue(view({ tick: 60, approachingHazards: [hazard] }));
    renderer.render(drawing, inaccessibleState, size);
    const middle = hazardY;
    spy.mockReturnValue(view({ tick: 110, approachingHazards: [hazard] }));
    renderer.render(drawing, inaccessibleState, size);
    expect(middle).toBeGreaterThan(start);
    expect(hazardY).toBeGreaterThan(middle);
    expect(middle).toBeCloseTo((start + hazardY) / 2);
    hazardY = 0;
    spy.mockReturnValue(view({ tick: 111, approachingHazards: [hazard] }));
    renderer.render(drawing, inaccessibleState, size);
    expect(hazardY).toBe(0);
  });

  it('draws a faint impact line across the track at the ship and hazard impact row', () => {
    const spy = vi.spyOn(simulation, 'observe');
    const hazard = { lane: 1, beat: 4, spawnTick: 10, impactTick: 110 };
    spy.mockReturnValue(view({ tick: 110, approachingHazards: [hazard] }));
    for (const { viewport, logicalWidth, logicalHeight, fraction } of [
      { viewport: size, logicalWidth: 1000, logicalHeight: 700, fraction: 1 },
      { viewport: size, logicalWidth: 1000, logicalHeight: 700, fraction: 0.72 },
      { viewport: { width: 1920, height: 1080 }, logicalWidth: 1920 * 700 / 1080, logicalHeight: 700, fraction: 1 },
      { viewport: { width: 390, height: 844 }, logicalWidth: 600, logicalHeight: 1000, fraction: 1 },
    ]) {
      const { ctx, drawing } = context();
      const strokes: { from: number[]; to: number[]; style: string; width: number }[] = [];
      const centers: number[] = [];
      ctx.stroke.mockImplementation(() => {
        strokes.push({ from: ctx.moveTo.mock.lastCall!, to: ctx.lineTo.mock.lastCall!, style: ctx.strokeStyle, width: ctx.lineWidth });
      });
      const laneWidth = logicalWidth * fraction * 0.8 / 5;
      const radius = Math.min(laneWidth * 0.3, 42);
      ctx.fill.mockImplementation(() => {
        if (ctx.fillStyle === '#ff5964' || ctx.fillStyle === '#5ac8fa') {
          centers.push(ctx.moveTo.mock.lastCall![1] + radius);
        }
      });
      createRoundRenderer().render(drawing, inaccessibleState, viewport, { trackFraction: fraction });
      const row = logicalHeight * 0.84;
      const line = strokes.find(stroke => stroke.from[0] === logicalWidth * fraction * 0.1
        && stroke.to[0] === logicalWidth * fraction * 0.1 + logicalWidth * fraction * 0.8
        && stroke.from[1] === row && stroke.to[1] === row);
      expect(line).toBeDefined();
      expect(line!.style).toMatch(/^rgba\(\d+,\s*\d+,\s*\d+,\s*0\.\d+\)$/);
      const opacity = Number(line!.style.match(/0\.\d+/)![0]);
      expect(opacity).toBeGreaterThan(0);
      expect(opacity).toBeLessThanOrEqual(0.35);
      expect(line!.width).toBeLessThanOrEqual(2);
      expect(centers).toEqual([row, row]);
    }
  });

  it('draws non-colliding target-lane hazards exactly like impact hazards', () => {
    const spy = vi.spyOn(simulation, 'observe');
    const announcement: NonNullable<Observation['announcement']> = {
      beat: 3, move: 'left', targetLane: 1, startTick: 20, commitTick: 100, vetoed: false,
    };
    const { ctx, drawing } = context();
    const styles: string[] = [];
    const fills: string[] = [];
    ctx.stroke.mockImplementation(() => { styles.push(ctx.strokeStyle); });
    ctx.fill.mockImplementation(() => { fills.push(ctx.fillStyle); });
    const renderer = createRoundRenderer();
    for (const impactTick of [80, 100, 120]) {
      styles.length = 0;
      fills.length = 0;
      spy.mockReturnValue(view({ announcement, approachingHazards: [{ lane: 1, beat: 2, spawnTick: 0, impactTick }] }));
      renderer.render(drawing, inaccessibleState, size);
      expect(styles).toContain('#ff5964');
      expect(fills).toContain('#ff5964');
      expect(styles).not.toContain('#ffbf57');
    }
  });

  it('can hide the HUD and stale banners without hiding the track', () => {
    vi.spyOn(simulation, 'observe').mockReturnValue(view({ stallUntilTick: 100, recoveryUntilTick: 100, missFlashUntilTick: 100 }));
    const { ctx, drawing } = context();
    createRoundRenderer().render(drawing, inaccessibleState, size, { hud: false, banners: false, trackFraction: 0.72 });
    const labels = ctx.fillText.mock.calls.map(call => call[0]);
    for (const label of ['TIME', 'SCORE', 'STREAK', 'MULT', 'SHIELDS', 'CRASH', 'FALSE ALARM', 'MISS']) {
      expect(labels).not.toContain(label);
    }
    expect(ctx.moveTo.mock.calls[0][0]).toBe(72);
    expect(ctx.moveTo.mock.calls[5][0]).toBe(648);
  });

  it('shows catch, false alarm and crash effects and disables particles and shake for reduced motion', () => {
    const spy = vi.spyOn(simulation, 'observe');
    const { ctx, drawing } = context();
    const renderer = createRoundRenderer();
    spy.mockReturnValue(view());
    renderer.render(drawing, inaccessibleState, size);
    spy.mockReturnValue(view({ tick: 51, caught: 1, streak: 7, stallUntilTick: 90, recoveryUntilTick: 150 }));
    renderer.render(drawing, inaccessibleState, size);
    const labels = ctx.fillText.mock.calls.map(call => call[0]);
    expect(labels).toEqual(expect.arrayContaining(['VETO', 'FALSE ALARM']));
    expect(ctx.arc).toHaveBeenCalled();
    expect(ctx.translate).toHaveBeenCalled();

    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true })));
    ctx.arc.mockClear();
    ctx.translate.mockClear();
    renderer.render(drawing, inaccessibleState, size);
    expect(ctx.arc).not.toHaveBeenCalled();
    expect(ctx.translate).not.toHaveBeenCalled();
    expect(ctx.fillText.mock.calls.map(call => call[0])).toContain('VETO');
  });
});