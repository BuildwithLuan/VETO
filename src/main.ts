/// <reference types="vite/client" />
import './style.css';
import { createApp } from './app';
import { createAbout } from './app/about';
import { createAudio } from './audio';
import { createBot } from './bots';
import { createInput } from './input';
import { createRoundRenderer, sizeCanvas, type RenderOptions } from './render';
import { defaultConfig } from './sim/config';
import { createGame, observe, step } from './sim/game';
import { createStoredBoard } from './store';

const canvas = document.querySelector<HTMLCanvasElement>('#game')!;
const context = canvas.getContext('2d')!;
const attract = document.querySelector<HTMLElement>('#attract')!;
const result = document.querySelector<HTMLElement>('#result')!;
const resultRank = document.querySelector<HTMLElement>('#result-rank')!;
const resultStreak = document.querySelector<HTMLElement>('#result-streak')!;
const resultCaught = document.querySelector<HTMLElement>('#result-caught')!;
const resultFalse = document.querySelector<HTMLElement>('#result-false')!;
const resultScore = document.querySelector<HTMLElement>('#result-score')!;
const resultSaved = document.querySelector<HTMLElement>('#result-saved')!;
const replayLabel = document.querySelector<HTMLElement>('#replay-label')!;
const resultReplay = document.querySelector<HTMLElement>('#result-replay')!;
const replayCanvas = document.querySelector<HTMLCanvasElement>('#replay')!;
const replayContext = replayCanvas.getContext('2d')!;
const board = document.querySelector<HTMLElement>('#board')!;
const about = createAbout(window, document.querySelector<HTMLElement>('#about')!);
const audio = createAudio();
const storedBoard = createStoredBoard();
const app = createApp({ audio, board: storedBoard });
const roundRenderer = createRoundRenderer();
const replayRenderer = createRoundRenderer();
const demoRenderer = createRoundRenderer();
const demoSeed = 0x5645544f;
let demo = createGame(demoSeed);
let demoBot = createBot('careful', demoSeed);
let demoStart = 0;
let size = sizeCanvas(canvas, window.innerWidth, window.innerHeight);
let pixelRatio = window.devicePixelRatio || 1;
let phase = app.phase;
let roundId = app.roundId;
let replayStart = 0;
let replayLoop = -1;
let frame = 0;

function resetDemo(time: number): void {
  demo = createGame(demoSeed);
  demoBot = createBot('careful', demoSeed);
  demoStart = time;
  demoRenderer.reset();
}

function drawReplay(time: number, target: CanvasRenderingContext2D, targetSize: { width: number; height: number }, options?: RenderOptions): void {
  const replay = app.replay;
  if (!replay) return;
  const elapsed = Math.max(0, time - replayStart);
  const loop = Math.floor(elapsed / 3000);
  const index = Math.min(replay.frames.length - 1, Math.floor((elapsed % 3000) / 3000 * replay.frames.length));
  if (loop !== replayLoop) replayRenderer.reset();
  replayLoop = loop;
  replayRenderer.render(target, replay.frames[index], targetSize, options);
}

function render(time: number): void {
  if (roundId !== app.roundId) { roundId = app.roundId; roundRenderer.reset(); }
  if (phase !== app.phase) {
    phase = app.phase;
    if (phase !== 'round') {
      replayStart = time;
      replayLoop = -1;
      replayRenderer.reset();
      if (phase === 'attract') resetDemo(time);
    }
  }
  attract.hidden = phase !== 'attract';
  result.hidden = phase !== 'result';
  if (phase === 'result' && app.state) {
    const view = observe(app.state);
    resultRank.textContent = view.rank;
    resultCaught.textContent = `${view.caught}/${view.badMoves}`;
    resultFalse.textContent = String(view.falseAlarms);
    resultScore.textContent = String(view.score);
    resultStreak.textContent = `Best streak ${view.bestStreak}`;
    resultSaved.textContent = storedBoard.isSaved() ? 'Saved' : 'Saving';
  }
  if (phase === 'attract') {
    board.textContent = app.board.topFive().join('  ·  ') || 'No scores yet';
    replayLabel.hidden = !app.replay;
    const options = { hud: false, trackFraction: size.width > 700 ? 0.72 : 1 };
    if (app.replay) {
      drawReplay(time, context, size, options);
    } else {
      if (time - demoStart >= defaultConfig.roundMs || time < demoStart) resetDemo(time);
      const target = Math.floor((time - demoStart) / defaultConfig.tickMs);
      while (demo.tick < target) demo = step(demo, demoBot(observe(demo)));
      demoRenderer.render(context, demo, size, options);
    }
  } else if (app.state) {
    roundRenderer.render(context, app.state, size, { banners: phase !== 'result' });
    resultReplay.hidden = phase !== 'result' || !app.replay;
    if (phase === 'result' && app.replay) {
      const width = resultReplay.clientWidth;
      const replaySize = sizeCanvas(replayCanvas, width, width * 0.7, pixelRatio);
      drawReplay(time, replayContext, replaySize);
    }
  }
}

const input = createInput(canvas, time => {
  const before = app.roundId;
  app.press(time);
  if (before !== app.roundId) render(time);
});

function resize(): void {
  pixelRatio = window.devicePixelRatio || 1;
  size = sizeCanvas(canvas, window.innerWidth, window.innerHeight, pixelRatio);
}
window.addEventListener('resize', resize);

function loop(time: number): void {
  if ((window.devicePixelRatio || 1) !== pixelRatio) resize();
  input.pollGamepads(time);
  app.advance(time);
  render(time);
  frame = requestAnimationFrame(loop);
}
resetDemo(performance.now());
render(performance.now());
frame = requestAnimationFrame(loop);
function onPageHide(event: PageTransitionEvent): void {
  if (event.persisted) return;
  cancelAnimationFrame(frame);
  window.removeEventListener('resize', resize);
  window.removeEventListener('pagehide', onPageHide);
  input.dispose();
  audio.dispose();
  about.dispose();
  storedBoard.dispose();
}
window.addEventListener('pagehide', onPageHide);

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  void navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => {});
}