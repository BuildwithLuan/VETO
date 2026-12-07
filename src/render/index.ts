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

const clamp = (value: number): number => Math.max(0, Math.min(1, value));

function track(width: number, height: number, lanes: number) {
  const left = width * 0.1;
  const trackWidth = width * 0.8;
  return { left, width: trackWidth, laneWidth: trackWidth / lanes, top: height * 0.2,
    bottom: height * 0.96, shipY: height * 0.84 };
}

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

function skyGradient(ctx: CanvasRenderingContext2D, height: number): CanvasGradient {
  const gradient = ctx.createLinearGradient(0, 0, 0, height);
  gradient.addColorStop(0, colors.background);
  gradient.addColorStop(1, '#246187');
  return gradient;
}

function drawSky(ctx: CanvasRenderingContext2D, width: number, height: number,
  offsets: readonly number[], gradient: CanvasGradient): void {
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, width, height);
  for (let layer = 0; layer < 2; layer++) {
    ctx.fillStyle = layer ? 'rgba(207, 238, 255, 0.10)' : 'rgba(159, 213, 244, 0.07)';
    for (let i = 0; i < Math.ceil((width + 300) / 223); i++) {
      const x = ((i * 223 + layer * 97 + offsets[layer]) % (width + 300)) - 150;
      const y = height * (0.18 + ((i * 37 + layer * 19) % 70) / 100);
      ctx.beginPath();
      ctx.ellipse(x, y, 100 + layer * 20, 25 + layer * 10, 0, 0, Math.PI * 2);
      ctx.ellipse(x + 55, y - 10, 65, 26, 0, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

function createSkyPainter() {
  let canvas: HTMLCanvasElement | null = null;
  let cachedContext: CanvasRenderingContext2D | null = null;
  let gradient: CanvasGradient | null = null;
  let width = 0;
  let height = 0;
  let pixelWidth = 0;
  let pixelHeight = 0;
  let slow = -1;
  let fast = -1;
  let unavailable = false;
  return (ctx: CanvasRenderingContext2D, view: Observation, size: CanvasSize, reduced: boolean): void => {
    const time = reduced ? 0 : view.tick * view.tickMs / 1000;
    const nextSlow = Math.floor(time * 3);
    const nextFast = Math.floor(time * 8);
    if (!canvas && !unavailable) {
      canvas = ctx.canvas.ownerDocument?.createElement('canvas') ?? null;
      cachedContext = canvas?.getContext('2d', { alpha: false }) ?? null;
      if (!cachedContext) { canvas = null; unavailable = true; }
    }
    if (!canvas || !cachedContext) {
      drawSky(ctx, size.width, size.height, [nextSlow, nextFast], skyGradient(ctx, size.height));
      return;
    }
    if (width !== size.width || height !== size.height
      || pixelWidth !== ctx.canvas.width || pixelHeight !== ctx.canvas.height) {
      width = size.width;
      height = size.height;
      pixelWidth = ctx.canvas.width;
      pixelHeight = ctx.canvas.height;
      const scale = Math.min(pixelWidth / width, pixelHeight / height, 1280 / width, 720 / height);
      canvas.width = Math.max(1, Math.min(1280, Math.ceil(width * scale)));
      canvas.height = Math.max(1, Math.min(720, Math.ceil(height * scale)));
      cachedContext.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0);
      gradient = skyGradient(cachedContext, height);
      slow = fast = -1;
    }
    if (slow !== nextSlow || fast !== nextFast) {
      drawSky(cachedContext, width, height, [nextSlow, nextFast], gradient!);
      slow = nextSlow;
      fast = nextFast;
    }
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(canvas, 0, 0, width, height);
  };
}

function drawHud(ctx: CanvasRenderingContext2D, view: Observation, width: number, crashed: boolean): void {
  const remaining = Math.max(0, view.config.roundMs - view.tick * view.tickMs);
  const items = [
    ['TIME', `${Math.ceil(remaining / 1000)}`], ['SCORE', `${view.score}`],
    ['STREAK', `${view.streak}`], ['MULT', `×${view.multiplier}`], ['SHIELDS', `${view.shields}`],
  ];
  const cell = width / items.length;
  const labelSize = Math.min(20, cell * 0.13);
  const valueSize = Math.min(34, cell * 0.24);
  items.forEach(([label, value], index) => {
    const x = cell * (index + 0.5);
    text(ctx, label, x, 30, labelSize, colors.muted);
    text(ctx, value, x, 62, valueSize);
  });
  const x = cell * 4.5 + Math.min(42, cell * 0.3);
  polygon(ctx, [[x, 47], [x + 10, 51], [x + 8, 63], [x, 70], [x - 8, 63], [x - 10, 51]]);
  ctx.strokeStyle = crashed ? colors.red : colors.blue;
  ctx.lineWidth = 2;
  ctx.stroke();
  if (crashed) {
    ctx.beginPath();
    ctx.moveTo(x + 2, 48); ctx.lineTo(x - 2, 56); ctx.lineTo(x + 3, 59); ctx.lineTo(x - 2, 68);
    ctx.stroke();
  }
}

function drawTrack(ctx: CanvasRenderingContext2D, view: Observation, width: number, height: number, pulse: number, reduced: boolean): void {
  const { left, width: trackWidth, laneWidth, top, bottom, shipY } = track(width, height, view.hazards.length);
  ctx.fillStyle = 'rgba(7, 21, 37, 0.78)';
  ctx.fillRect(left, top, trackWidth, bottom - top);
  if (view.announcement) {
    ctx.fillStyle = 'rgba(90, 200, 250, 0.16)';
    ctx.fillRect(left + view.announcement.targetLane * laneWidth, top, laneWidth, bottom - top);
  }
  const travel = (view.tick - view.previousCommitTick) / Math.max(1, view.nextCommitTick - view.previousCommitTick) * 3;
  const offset = reduced ? 0 : ((travel % 1) + 1) % 1;
  ctx.fillStyle = 'rgba(180, 226, 250, 0.13)';
  for (let lane = 0; lane < view.hazards.length; lane++) {
    for (let i = 0; i < 9; i++) {
      const y = top + (bottom - top) * ((i + offset) / 9);
      ctx.fillRect(left + (lane + 0.5) * laneWidth - 1, y, 2, 16);
    }
  }
  ctx.strokeStyle = pulse > 0 ? `rgba(130, 219, 255, ${0.35 + pulse * 0.5})` : colors.lane;
  ctx.lineWidth = 2 + pulse * 2;
  for (let lane = 0; lane <= view.hazards.length; lane++) {
    ctx.beginPath();
    ctx.moveTo(left + lane * laneWidth, top);
    ctx.lineTo(left + lane * laneWidth, bottom);
    ctx.stroke();
  }
  ctx.strokeStyle = 'rgba(180, 226, 250, 0.28)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(left, shipY);
  ctx.lineTo(left + trackWidth, shipY);
  ctx.stroke();
}

function drawHazards(ctx: CanvasRenderingContext2D, view: Observation, width: number, height: number, reduced: boolean): void {
  const announcement = view.announcement;
  const { left, laneWidth, top, shipY } = track(width, height, view.hazards.length);
  for (const hazard of view.approachingHazards) {
      if (view.tick < hazard.spawnTick || view.tick > hazard.impactTick) continue;
      const progress = clamp((view.tick - hazard.spawnTick) / Math.max(1, hazard.impactTick - hazard.spawnTick));
      const x = left + (hazard.lane + 0.5) * laneWidth;
      const y = top + (shipY - top) * progress;
      const pulse = !reduced && hazard.lane === announcement?.targetLane ? 1 + 0.12 * Math.sin(view.tick * view.tickMs / 80) : 1;
      const radius = Math.min(laneWidth * 0.3, 42) * pulse;
      polygon(ctx, [[x, y - radius], [x + radius, y + radius * 0.8], [x - radius, y + radius * 0.8]]);
      ctx.lineWidth = 5;
      ctx.strokeStyle = colors.red;
      ctx.fillStyle = colors.red;
      ctx.fill();
      ctx.stroke();
      text(ctx, '!', x, y + radius * 0.25, radius * 0.9, colors.background);
  }
}

function drawShip(ctx: CanvasRenderingContext2D, view: Observation, width: number, height: number, wobble: number, trail: number): void {
  const { left, laneWidth, shipY: y } = track(width, height, view.hazards.length);
  const x = left + (view.lane + 0.5) * laneWidth + wobble;
  const radius = Math.min(laneWidth * 0.3, 42);
  if (trail > 0) {
    ctx.fillStyle = `rgba(90, 200, 250, ${trail * 0.4})`;
    polygon(ctx, [[x - radius * 0.35, y + radius], [x, y + radius * 2.2], [x + radius * 0.35, y + radius]]);
    ctx.fill();
  }
  polygon(ctx, [[x, y - radius], [x + radius * 0.8, y + radius], [x, y + radius * 0.55], [x - radius * 0.8, y + radius]]);
  ctx.lineWidth = 20;
  ctx.strokeStyle = 'rgba(90, 200, 250, 0.08)';
  ctx.stroke();
  ctx.lineWidth = 10;
  ctx.strokeStyle = 'rgba(90, 200, 250, 0.16)';
  ctx.stroke();
  ctx.fillStyle = colors.blue;
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = colors.white;
  ctx.stroke();
}

function drawAnnouncement(ctx: CanvasRenderingContext2D, view: Observation, width: number, height: number): void {
  const announcement = view.announcement;
  if (!announcement) return;
  const { left, laneWidth } = track(width, height, view.hazards.length);
  const x = left + (view.lane + 0.5) * laneWidth;
  const y = height * 0.6;
  const size = Math.min(laneWidth * 0.9, 135);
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
  text(ctx, announcement.vetoed ? 'VETOED' : announcement.move.toUpperCase(), x, y - size * 0.78, Math.min(42, laneWidth * 0.26));
}

export interface RenderOptions {
  hud?: boolean;
  banners?: boolean;
  trackFraction?: number;
}

export interface RoundRenderer {
  render(ctx: CanvasRenderingContext2D, state: GameState, size: CanvasSize, options?: RenderOptions): void;
  reset(): void;
}

/**
 * Create one renderer per round and render its initial state before advancing the simulation.
 * Catch feedback uses counter changes, since the simulation does not retain catch timestamps.
 * Reset before reusing the renderer for another round or a replay.
 */
export function createRoundRenderer(): RoundRenderer {
  const paintSky = createSkyPainter();
  let previous: Observation | null = null;
  let catchTick = -Infinity;
  let catchLane = 0;
  let catchMultiplier = 1;
  let crashTick = -Infinity;
  let trailTick = -Infinity;
  let beatTick = -Infinity;
  return {
    reset() {
      previous = null;
      catchTick = crashTick = trailTick = beatTick = -Infinity;
    },
    render(ctx, state, size, options = {}) {
      const view = observe(state);
      if (previous && (view.tick < previous.tick || view.caught < previous.caught)) {
        this.reset();
      }
      if (view.beat > 1 && view.previousCommitTick <= view.tick && view.previousCommitTick > beatTick) {
        beatTick = view.previousCommitTick;
      }
      if (previous) {
        const commit = previous.announcement?.commitTick;
        const eventTick = commit !== undefined && commit > previous.tick && commit <= view.tick ? commit : view.tick;
        if (view.caught > previous.caught) {
          catchTick = eventTick;
          catchLane = previous.announcement?.targetLane ?? view.lane;
          catchMultiplier = Math.min(view.config.maxMultiplier,
            1 + Math.floor(Math.max(0, view.streak - 1) / view.config.streakPerMultiplier));
        } else if (view.streak > previous.streak) {
          trailTick = eventTick;
        }
        if (view.recoveryUntilTick > previous.recoveryUntilTick) crashTick = eventTick;
      } else if (view.recoveryUntilTick > view.tick) {
        crashTick = view.tick;
      }
      previous = view;
      if (size.width <= 0 || size.height <= 0 || ctx.canvas.width === 0 || ctx.canvas.height === 0) return;

      const portrait = size.height > size.width;
      const height = portrait ? 1000 : 700;
      const width = portrait ? 600 : size.width * height / size.height;
      const trackWidth = width * (options.trackFraction ?? 1);
      const scale = Math.min(size.width / width, size.height / height);
      const x = (size.width - width * scale) / 2;
      const y = (size.height - height * scale) / 2;
      const reduced = typeof globalThis.matchMedia === 'function' && globalThis.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const catchAge = (view.tick - catchTick) * view.tickMs;
      const crashAge = (view.tick - crashTick) * view.tickMs;
      const trailAge = (view.tick - trailTick) * view.tickMs;
      const pulse = 1 - clamp((view.tick - beatTick) * view.tickMs / 180);
      const crash = crashAge >= 0 && crashAge < 250;
      ctx.save();
      ctx.setTransform(ctx.canvas.width / size.width, 0, 0, ctx.canvas.height / size.height, 0, 0);
      paintSky(ctx, view, size, reduced);
      ctx.setTransform(ctx.canvas.width / size.width * scale, 0, 0, ctx.canvas.height / size.height * scale,
        ctx.canvas.width / size.width * x, ctx.canvas.height / size.height * y);
      ctx.save();
      if (crash && !reduced) {
        const shake = 6 / scale * (1 - crashAge / 250);
        ctx.translate(Math.sin(crashAge * 0.11) * shake, Math.cos(crashAge * 0.13) * shake);
      }
      drawTrack(ctx, view, trackWidth, height, pulse, reduced);
      drawHazards(ctx, view, trackWidth, height, reduced);
      const wobble = !reduced && view.tick < view.stallUntilTick ? Math.sin(view.tick * view.tickMs / 45) * 7 : 0;
      drawShip(ctx, view, trackWidth, height, wobble, reduced ? 0 : 1 - clamp(trailAge / 300));
      drawAnnouncement(ctx, view, trackWidth, height);
      ctx.restore();
      if (crash) {
        ctx.fillStyle = `rgba(255, 40, 55, ${0.22 * (1 - crashAge / 250)})`;
        ctx.fillRect(0, 0, width, height);
      }
      if (options.hud !== false) drawHud(ctx, view, width, view.tick < view.recoveryUntilTick);
      if (options.banners !== false && catchAge >= 0 && catchAge < 700) {
        const { left, laneWidth, shipY } = track(trackWidth, height, view.hazards.length);
        const cx = left + (catchLane + 0.5) * laneWidth;
        text(ctx, 'VETO', cx, shipY - 50, Math.min(56, laneWidth * 0.38), colors.blue);
        text(ctx, `×${catchMultiplier}`, cx, shipY - 92, 28, colors.white);
        if (!reduced) {
          ctx.fillStyle = colors.blue;
          for (let i = 0; i < 12; i++) {
            const angle = i * Math.PI * 2 / 12;
            const distance = 25 + catchAge * 0.14;
            ctx.beginPath();
            ctx.arc(cx + Math.cos(angle) * distance, shipY + Math.sin(angle) * distance, 3 * (1 - catchAge / 700), 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }
      if (options.banners !== false) {
        if (view.tick < view.stallUntilTick) text(ctx, 'FALSE ALARM', width / 2, height * 0.14, 30, colors.amber);
        if (view.tick < view.recoveryUntilTick) text(ctx, 'CRASH', width / 2, height * 0.18, 24, colors.red);
        if (view.tick < view.missFlashUntilTick) text(ctx, 'MISS', width / 2, height * 0.14, 22, colors.muted);
      }
      ctx.restore();
    },
  };
}