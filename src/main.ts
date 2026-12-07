/// <reference types="vite/client" />
import './style.css';
import { createApp } from './app';
import { createAbout } from './app/about';
import { createAudio } from './audio';
import { createInput } from './input';
import { createRoundRenderer, sizeCanvas } from './render';
import { createStoredBoard } from './store';

const canvas = document.querySelector<HTMLCanvasElement>('#game')!;
const context = canvas.getContext('2d')!;
const attract = document.querySelector<HTMLElement>('#attract')!;
const result = document.querySelector<HTMLElement>('#result')!;
const resultDetails = document.querySelector<HTMLElement>('#result-details')!;
const resultRank = document.querySelector<HTMLElement>('#result-rank')!;
const resultStreak = document.querySelector<HTMLElement>('#result-streak')!;
const board = document.querySelector<HTMLElement>('#board')!;
const about = createAbout(window, document.querySelector<HTMLElement>('#about')!);
const audio = createAudio();
const storedBoard = createStoredBoard();
const app = createApp({ audio, board: storedBoard });
const roundRenderer = createRoundRenderer();
const replayRenderer = createRoundRenderer();
let size = sizeCanvas(canvas, window.innerWidth, window.innerHeight);
let pixelRatio = window.devicePixelRatio || 1;
let phase = app.phase;
let roundId = app.roundId;
let replayStart = 0;
let replayLoop = -1;
let frame = 0;

function render(time: number): void {
  if (roundId !== app.roundId) { roundId = app.roundId; roundRenderer.reset(); }
  if (phase !== app.phase) {
    phase = app.phase;
    if (phase === 'attract') { replayStart = time; replayLoop = -1; replayRenderer.reset(); }
  }
  attract.hidden = phase !== 'attract';
  result.hidden = phase !== 'result';
  if (phase === 'result' && app.state) {
    resultRank.textContent = app.state.rank;
    resultDetails.textContent = `Caught ${app.state.caught}/${app.state.badMoves} · False ${app.state.falseAlarms} · Score ${app.state.score}`;
    resultStreak.textContent = `Best streak ${app.state.bestStreak}`;
  }
  if (phase === 'attract') {
    board.textContent = app.board.topFive().join('  ·  ') || '—';
    const replay = app.replay;
    if (replay) {
      const elapsedTicks = Math.floor(Math.max(0, time - replayStart) / replay.frames[0].config.tickMs);
      const loop = Math.floor(elapsedTicks / replay.frames.length);
      const index = elapsedTicks % replay.frames.length;
      if (loop !== replayLoop) replayRenderer.reset();
      replayLoop = loop;
      replayRenderer.render(context, replay.frames[index], size);
    } else {
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.fillStyle = '#071525';
      context.fillRect(0, 0, canvas.width, canvas.height);
    }
  } else if (app.state) {
    roundRenderer.render(context, app.state, size);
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