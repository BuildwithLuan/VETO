import { describe, expect, it, vi } from 'vitest';
import { createRoundRenderer, sizeCanvas } from '../src/render';
import { createGame, defaultConfig, step, type GameState } from '../src';

function context(width = 1000, height = 700) {
  const canvas = {
    get width() { return width; }, set width(value: number) { width = value; },
    get height() { return height; }, set height(value: number) { height = value; },
    style: { width: '', height: '' },
  } as HTMLCanvasElement;
  const ctx = {
    canvas, fillStyle: '', strokeStyle: '', lineWidth: 0, font: '', textAlign: '', textBaseline: '',
    save: vi.fn(), restore: vi.fn(), setTransform: vi.fn(), fillRect: vi.fn(),
    beginPath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), closePath: vi.fn(),
    fill: vi.fn(), stroke: vi.fn(), clip: vi.fn(), fillText: vi.fn(),
  };
  return { canvas, ctx, drawing: ctx as unknown as CanvasRenderingContext2D };
}

function until(state: GameState, predicate: (state: GameState) => boolean): GameState {
  while (!predicate(state) && !state.finished) state = step(state, []);
  return state;
}

function game(bad: number, decoy = 0): GameState {
  return createGame(1, { ...defaultConfig, badShare: { start: bad, end: bad }, decoyShare: { start: decoy, end: decoy } });
}

describe('canvas rendering', () => {
  it('sizes CSS and high-DPI backing pixels without resetting an unchanged canvas', () => {
    const { canvas } = context();
    const width = vi.spyOn(canvas, 'width', 'set');
    const height = vi.spyOn(canvas, 'height', 'set');
    expect(sizeCanvas(canvas, 320.5, 200, 1.5)).toEqual({ width: 320.5, height: 200 });
    expect(canvas.style.width).toBe('320.5px');
    expect(canvas.style.height).toBe('200px');
    expect(canvas.width).toBe(481);
    expect(canvas.height).toBe(300);
    sizeCanvas(canvas, 320.5, 200, 1.5);
    expect(width).toHaveBeenCalledTimes(1);
    expect(height).toHaveBeenCalledTimes(1);
    expect(() => sizeCanvas(canvas, -1, 200)).toThrow(RangeError);
    expect(() => sizeCanvas(canvas, 1, 2, Infinity)).toThrow(RangeError);
  });

  it('fits landscape and portrait views to the backing store and draws the HUD and five lanes', () => {
    const { ctx, drawing, canvas } = context();
    const render = createRoundRenderer();
    const state = { ...game(0), score: 230, streak: 10, shields: 0, tick: 120 };
    const snapshot = structuredClone(state);
    const size = sizeCanvas(canvas, 1000, 700, 2);
    render.render(drawing, state, size);
    expect(ctx.setTransform).toHaveBeenLastCalledWith(2, 0, 0, 2, 0, 0);
    expect(ctx.moveTo).toHaveBeenCalledTimes(7); // six lane boundaries and the ship
    expect(ctx.fillText.mock.calls.map(call => call[0])).toEqual(expect.arrayContaining([
      'TIME', '39', 'SCORE', '230', 'STREAK', '10', 'MULT', '×4', 'SHIELDS', '0',
    ]));
    expect(ctx.save).toHaveBeenCalledTimes(ctx.restore.mock.calls.length);
    expect(state).toEqual(snapshot);

    sizeCanvas(canvas, 600, 1000, 1.5);
    render.render(drawing, state, { width: 600, height: 1000 });
    expect(ctx.setTransform).toHaveBeenLastCalledWith(1.5, 0, 0, 1.5, 0, 0);
    sizeCanvas(canvas, 1200, 400, 1);
    render.render(drawing, state, { width: 1200, height: 400 });
    const transform = ctx.setTransform.mock.lastCall!;
    expect(transform[0]).toBeCloseTo(400 / 700);
    expect(transform[4]).toBeCloseTo((1200 - 1000 * 400 / 700) / 2);
  });

  it('fills and points the announcement arrow as commit approaches and shows vetoes', () => {
    const { ctx, drawing } = context();
    const renderer = createRoundRenderer();
    const state = until(game(1), current => current.announcement !== null);
    const announcement = state.announcement!;
    const size = { width: 1000, height: 700 };
    for (const move of ['left', 'right', 'stay'] as const) {
      ctx.moveTo.mockClear();
      renderer.render(drawing, { ...state, announcement: { ...announcement, move } }, size);
      const arrowStart = ctx.moveTo.mock.lastCall!;
      const center = (state.lane + 0.5) * 200;
      if (move === 'stay') expect(arrowStart).toEqual([center, 360]);
      else expect(arrowStart).toEqual([center + (move === 'left' ? -60 : 60), 420]);
      expect(ctx.fillRect.mock.lastCall![3]).toBe(0);
      expect(ctx.clip).toHaveBeenCalled();
    }
    const halfway = { ...state, tick: (announcement.startTick + announcement.commitTick) / 2,
      announcement: { ...announcement, vetoed: true } };
    renderer.render(drawing, halfway, size);
    expect(ctx.fillRect.mock.lastCall![3]).toBe(60);
    expect(ctx.fillText).toHaveBeenCalledWith('VETOED', expect.any(Number), expect.any(Number));
  });

  it('draws only observed hazards, with amber outlines for cleared-before-commit decoys', () => {
    const { ctx, drawing } = context();
    const renderer = createRoundRenderer();
    const decoy = until(game(0, 1), current => current.announcement !== null);
    const size = { width: 1000, height: 700 };
    const strokes: string[] = [];
    const fills: string[] = [];
    ctx.stroke.mockImplementation(() => { strokes.push(ctx.strokeStyle); });
    ctx.fill.mockImplementation(() => { fills.push(ctx.fillStyle); });
    renderer.render(drawing, decoy, size);
    expect(strokes).toContain('#ffbf57');
    expect(fills).not.toContain('#ffbf57');
    const firstHazardY = ctx.moveTo.mock.calls[6][1];
    ctx.moveTo.mockClear();
    const later = { ...decoy, tick: decoy.tick + 5 };
    renderer.render(drawing, later, size);
    expect(ctx.moveTo.mock.calls[6][1]).toBeGreaterThan(firstHazardY);
    strokes.length = 0;
    renderer.render(drawing, { ...decoy, tick: decoy.announcement!.hazards[0].impactTick + 1 }, size);
    expect(strokes).not.toContain('#ffbf57');
    strokes.length = 0;
    fills.length = 0;
    renderer.render(drawing, until(game(1), current => current.announcement !== null), size);
    expect(strokes).toContain('#ff5964');
    expect(fills).toContain('#ff5964');
  });

  it('shows catch, false, crash and miss feedback for their durations, including a crash at zero shields', () => {
    const { ctx, drawing } = context();
    const renderer = createRoundRenderer();
    const size = { width: 1000, height: 700 };
    let state = until(game(1), current => current.announcement !== null);
    renderer.render(drawing, state, size);
    state = step(state, [{ tick: state.tick + 1, kind: 'veto' }]);
    state = until(state, current => current.caught === 1);
    renderer.render(drawing, state, size);
    expect(ctx.fillText).toHaveBeenCalledWith('CATCH', expect.any(Number), expect.any(Number));
    ctx.fillText.mockClear();
    renderer.render(drawing, { ...state, tick: state.tick + Math.ceil(700 / state.config.tickMs) }, size);
    expect(ctx.fillText).not.toHaveBeenCalledWith('CATCH', expect.any(Number), expect.any(Number));

    renderer.reset();
    state = until(game(0), current => current.announcement !== null);
    state = step(state, [{ tick: state.tick + 1, kind: 'veto' }]);
    state = until(state, current => current.falseAlarms === 1);
    ctx.fillText.mockClear();
    renderer.render(drawing, state, size);
    expect(ctx.fillText).toHaveBeenCalledWith('FALSE', expect.any(Number), expect.any(Number));
    state = until({ ...game(1), shields: 0 }, current => current.badMoves === 1);
    ctx.fillText.mockClear();
    renderer.render(drawing, state, size);
    expect(ctx.fillText).toHaveBeenCalledWith('CRASH', expect.any(Number), expect.any(Number));
    state = step(game(0), [{ tick: 1, kind: 'veto' }]);
    ctx.fillText.mockClear();
    renderer.render(drawing, state, size);
    expect(ctx.fillText).toHaveBeenCalledWith('MISS', expect.any(Number), expect.any(Number));
    ctx.fillText.mockClear();
    renderer.render(drawing, { ...state, tick: state.missFlashUntilTick }, size);
    expect(ctx.fillText).not.toHaveBeenCalledWith('MISS', expect.any(Number), expect.any(Number));
  });
});