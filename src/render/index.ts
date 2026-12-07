import { observe, type GameState, type Observation } from '../sim/game';

export interface CanvasSize {
  width: number;
  height: number;
}

/** Set explicit CSS dimensions and a high-DPI backing store; call again on resize or DPR change. */
export function sizeCanvas(canvas: HTMLCanvasElement, width: number, height: number, pixelRatio = globalThis.devicePixelRatio || 1): CanvasSize {
  if (!Number.isFinite(width) || !Number.isFinite(height) || !Number.isFinite(pixelRatio)
    || width < 0 || height < 0 || pixelRatio <= 0) {
    throw new RangeError('Invalid canvas size');
  }
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;
  const pixelWidth = Math.round(width * pixelRatio);
  const pixelHeight = Math.round(height * pixelRatio);
  if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
  if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
  return { width, height };
}

const colors = {
  background: '#071525', track: '#0d2338', lane: '#24455c', white: '#f4faff',
  muted: '#a8c3d4', blue: '#5ac8fa', red: '#ff5964', amber: '#ffbf57', green: '#70efbb',
};

function text(ctx: CanvasRenderingContext2D, value: string, x: number, y: number, size: number, color = colors.white): void {
  ctx.fillStyle = color;
  ctx.font = `bold ${size}px sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(value, x, y);
}

function polygon(ctx: CanvasRenderingContext2D, points: readonly (readonly [number, number])[]): void {
  ctx.beginPath();
  ctx.moveTo(points[0][0], points[0][1]);
  for (const [x, y] of points.slice(1)) ctx.lineTo(x, y);
  ctx.closePath();
}

function drawHud(ctx: CanvasRenderingContext2D, state: GameState, width: number): void {
  const multiplier = Math.min(state.config.maxMultiplier, 1 + Math.floor(state.streak / state.config.streakPerMultiplier));
  const remaining = Math.max(0, state.config.roundMs - state.tick * state.config.tickMs);
  const items = [
    ['TIME', `${Math.ceil(remaining / 1000)}`], ['SCORE', `${state.score}`],
    ['STREAK', `${state.streak}`], ['MULT', `×${multiplier}`], ['SHIELDS', `${state.shields}`],
  ];
  const cell = width / items.length;
  const labelSize = Math.min(20, cell * 0.13);
  const valueSize = Math.min(34, cell * 0.24);
  items.forEach(([label, value], index) => {
    const x = cell * (index + 0.5);
    text(ctx, label, x, 30, labelSize, colors.muted);
    text(ctx, value, x, 62, valueSize);
  });
}

function drawTrack(ctx: CanvasRenderingContext2D, view: Observation, width: number, height: number): void {
  const top = height * 0.2;
  const bottom = height * 0.96;
  const laneWidth = width / view.hazards.length;
  ctx.fillStyle = colors.track;
  ctx.fillRect(0, top, width, bottom - top);
  if (view.announcement) {
    ctx.fillStyle = 'rgba(90, 200, 250, 0.08)';
    ctx.fillRect(view.announcement.targetLane * laneWidth, top, laneWidth, bottom - top);
  }
  ctx.strokeStyle = colors.lane;
  ctx.lineWidth = 2;
  for (let lane = 0; lane <= view.hazards.length; lane++) {
    ctx.beginPath();
    ctx.moveTo(lane * laneWidth, top);
    ctx.lineTo(lane * laneWidth, bottom);
    ctx.stroke();
  }
}

function drawHazards(ctx: CanvasRenderingContext2D, view: Observation, width: number, height: number): void {
  const announcement = view.announcement;
  if (!announcement) return;
  const laneWidth = width / view.hazards.length;
  const top = height * 0.25;
  const shipY = height * 0.84;
  for (const hazards of view.hazards) {
    for (const hazard of hazards) {
      const progress = Math.max(0, Math.min(1, (view.tick - announcement.startTick)
        / Math.max(1, hazard.impactTick - announcement.startTick)));
      const x = (hazard.lane + 0.5) * laneWidth;
      const y = top + (shipY - top) * progress;
      const pulse = hazard.lane === announcement.targetLane ? 1 + 0.12 * Math.sin(view.tick * view.tickMs / 80) : 1;
      const radius = Math.min(laneWidth * 0.3, 42) * pulse;
      const decoy = hazard.impactTick < announcement.commitTick;
      polygon(ctx, [[x, y - radius], [x + radius, y + radius * 0.8], [x - radius, y + radius * 0.8]]);
      ctx.lineWidth = 5;
      ctx.strokeStyle = decoy ? colors.amber : colors.red;
      if (!decoy) {
        ctx.fillStyle = colors.red;
        ctx.fill();
      }
      ctx.stroke();
      text(ctx, '!', x, y + radius * 0.25, radius * 0.9, decoy ? colors.amber : colors.background);
    }
  }
}

function drawShip(ctx: CanvasRenderingContext2D, view: Observation, width: number, height: number): void {
  const laneWidth = width / view.hazards.length;
  const x = (view.lane + 0.5) * laneWidth;
  const y = height * 0.84;
  const radius = Math.min(laneWidth * 0.3, 42);
  polygon(ctx, [[x, y - radius], [x + radius * 0.8, y + radius], [x, y + radius * 0.55], [x - radius * 0.8, y + radius]]);
  ctx.fillStyle = colors.blue;
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = colors.white;
  ctx.stroke();
}

function drawAnnouncement(ctx: CanvasRenderingContext2D, view: Observation, width: number, height: number): void {
  const announcement = view.announcement;
  if (!announcement) return;
  const laneWidth = width / view.hazards.length;
  const x = (view.lane + 0.5) * laneWidth;
  const y = height * 0.6;
  const size = Math.min(laneWidth * 0.75, 120);
  const points: [number, number][] = announcement.move === 'stay'
    ? [[0, -0.5], [0.5, 0], [0.22, 0], [0.22, 0.5], [-0.22, 0.5], [-0.22, 0], [-0.5, 0]]
    : [[0.5, 0], [0, -0.5], [0, -0.22], [-0.5, -0.22], [-0.5, 0.22], [0, 0.22], [0, 0.5]];
  const direction = announcement.move === 'left' ? -1 : 1;
  polygon(ctx, points.map(([px, py]) => [x + px * size * direction, y + py * size]));
  ctx.fillStyle = colors.track;
  ctx.fill();
  ctx.save();
  ctx.clip();
  const progress = Math.max(0, Math.min(1, (view.tick - announcement.startTick)
    / Math.max(1, announcement.commitTick - announcement.startTick)));
  ctx.fillStyle = announcement.vetoed ? colors.muted : colors.blue;
  ctx.fillRect(x - size / 2, y + size / 2 - size * progress, size, size * progress);
  ctx.restore();
  ctx.strokeStyle = colors.white;
  ctx.lineWidth = 4;
  ctx.stroke();
  text(ctx, announcement.vetoed ? 'VETOED' : announcement.move.toUpperCase(), x, y - size * 0.7, Math.min(20, laneWidth * 0.14));
}

export interface RoundRenderer {
  render(ctx: CanvasRenderingContext2D, state: GameState, size: CanvasSize): void;
  reset(): void;
}

/**
 * Create one renderer per round and render its initial state before advancing the simulation.
 * Catch feedback uses counter changes, since the simulation does not retain catch timestamps.
 * Reset before reusing the renderer for another round or a replay.
 */
export function createRoundRenderer(): RoundRenderer {
  let previous: { tick: number; caught: number } | null = null;
  let catchUntilTick = 0;
  return {
    reset() {
      previous = null;
      catchUntilTick = 0;
    },
    render(ctx, state, size) {
      if (previous && (state.tick < previous.tick || state.caught < previous.caught)) {
        previous = null;
        catchUntilTick = 0;
      }
      if (previous && state.caught > previous.caught) {
        catchUntilTick = state.tick + Math.ceil(700 / state.config.tickMs);
      }
      previous = { tick: state.tick, caught: state.caught };
      if (size.width <= 0 || size.height <= 0 || ctx.canvas.width === 0 || ctx.canvas.height === 0) return;

      const portrait = size.height > size.width;
      const width = portrait ? 600 : 1000;
      const height = portrait ? 1000 : 700;
      const scale = Math.min(size.width / width, size.height / height);
      const x = (size.width - width * scale) / 2;
      const y = (size.height - height * scale) / 2;
      const view = observe(state);
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = colors.background;
      ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
      ctx.setTransform(ctx.canvas.width / size.width * scale, 0, 0, ctx.canvas.height / size.height * scale,
        ctx.canvas.width / size.width * x, ctx.canvas.height / size.height * y);
      drawTrack(ctx, view, width, height);
      drawHazards(ctx, view, width, height);
      drawShip(ctx, view, width, height);
      drawAnnouncement(ctx, view, width, height);
      drawHud(ctx, state, width);
      const feedback: [string, string][] = [];
      if (state.tick < catchUntilTick) feedback.push(['CATCH', colors.green]);
      if (state.tick < state.stallUntilTick) feedback.push(['FALSE', colors.amber]);
      if (state.tick < state.recoveryUntilTick) feedback.push(['CRASH', colors.red]);
      if (state.tick < state.missFlashUntilTick) feedback.push(['MISS', colors.muted]);
      feedback.forEach(([label, color], index) => text(ctx, label, width / 2, height * 0.14 + index * 26, 22, color));
      ctx.restore();
    },
  };
}