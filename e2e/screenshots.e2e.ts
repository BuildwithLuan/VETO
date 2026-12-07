import { expect, test, type Page } from '@playwright/test';
import { bestCatch } from '../src/app/replay';
import { defaultConfig } from '../src/sim/config';
import { createGame, observe, step, type GameState } from '../src/sim/game';

const seed = 0x5645544f;
const startTime = new Date('2026-12-08T12:00:00Z');

function badAnnouncement(): NonNullable<ReturnType<typeof observe>['announcement']> {
  let state = createGame(seed);
  while (!state.finished) {
    state = step(state, []);
    if (state.tick * state.config.tickMs < 15_000) continue;
    if (state.tick * state.config.tickMs >= 25_000) break;
    const view = observe(state);
    const announcement = view.announcement;
    if (announcement && view.hazards[announcement.targetLane]
      .some(hazard => hazard.impactTick === announcement.commitTick)) {
      let middle = state;
      const middleTick = Math.floor((announcement.startTick + announcement.commitTick) / 2);
      while (middle.tick < middleTick) middle = step(middle, []);
      if (observe(middle).approachingHazards.length >= 2) return announcement;
    }
  }
  throw new Error('No bad announcement found between 15 and 25 seconds');
}

function playRound(inputTick: number): GameState {
  let state = createGame(seed);
  while (!state.finished) {
    const tick = state.tick + 1;
    state = step(state, tick === inputTick ? [{ tick, kind: 'veto' }] : []);
  }
  return state;
}

interface CaptureLog {
  keys: number[];
  text: { canvas: string; text: string; time: number }[];
}

async function captureLog(page: Page): Promise<CaptureLog> {
  return page.evaluate(() => (window as unknown as { captureLog: CaptureLog }).captureLog);
}

async function clearText(page: Page): Promise<void> {
  await page.evaluate(() => { (window as unknown as { captureLog: CaptureLog }).captureLog.text = []; });
}

async function screenshot(page: Page, name: string, width: number, height: number): Promise<void> {
  const image = await page.screenshot({ path: `e2e/screenshots/${name}-${width}x${height}.png`, animations: 'disabled' });
  expect(image.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  expect(image.readUInt32BE(16)).toBe(width);
  expect(image.readUInt32BE(20)).toBe(height);
}

for (const { width, height } of [{ width: 1280, height: 720 }, { width: 1920, height: 1080 }]) {
  test.describe(`${width}x${height}`, () => {
    test.use({ viewport: { width, height }, deviceScaleFactor: 1 });

    test('capture attract, mid-round and result', async ({ page }) => {
      const announcement = badAnnouncement();
      await page.addInitScript(fixedSeed => {
        Math.random = () => fixedSeed / 0x100000000;
        const log: CaptureLog = { keys: [], text: [] };
        (window as unknown as { captureLog: CaptureLog }).captureLog = log;
        window.addEventListener('keydown', event => { if (event.code === 'Space') log.keys.push(event.timeStamp); });
        const fillText = CanvasRenderingContext2D.prototype.fillText;
        CanvasRenderingContext2D.prototype.fillText = function (text, x, y, maxWidth) {
          if (this.canvas.id) log.text.push({ canvas: this.canvas.id, text, time: performance.now() });
          if (maxWidth === undefined) fillText.call(this, text, x, y);
          else fillText.call(this, text, x, y, maxWidth);
        };
      }, seed);
      await page.clock.install({ time: startTime });
      await page.clock.pauseAt(new Date(startTime.getTime() + 1000));
      await page.goto('/');
      await expect(page.locator('#attract')).toBeVisible();
      await page.clock.runFor(1000);
      await expect(page.locator('#board')).toHaveText('No scores yet');
      const boardBox = await page.locator('.leaderboard').boundingBox();
      expect(boardBox!.x).toBeGreaterThanOrEqual(width * 0.648);
      const attractText = (await captureLog(page)).text.filter(entry => entry.canvas === 'game');
      for (const label of ['TIME', 'SCORE', 'STREAK', 'MULT', 'SHIELDS']) {
        expect(attractText.map(entry => entry.text)).not.toContain(label);
      }
      await screenshot(page, 'attract', width, height);

      // Align the round start to the virtual animation frame grid after navigation.
      const now = await page.evaluate(() => performance.now());
      await page.clock.runFor(16 - now % 16);
      await page.keyboard.press('Space');
      await expect(page.locator('#attract')).toBeHidden();
      const roundStart = (await captureLog(page)).keys[0];
      const middleTick = Math.floor((announcement.startTick + announcement.commitTick) / 2);
      const middleMs = Math.floor(middleTick * defaultConfig.tickMs);
      // Render the last second normally so skipped frames cannot invent impact feedback.
      await page.clock.fastForward(middleMs - 1000);
      await page.clock.runFor(968);
      await clearText(page);
      await page.clock.runFor(32);
      const drawn = (await captureLog(page)).text.filter(entry => entry.canvas === 'game');
      const frameTime = drawn.at(-1)!.time;
      const frameTick = Math.floor((frameTime - roundStart) / defaultConfig.tickMs + 1e-9);
      expect(frameTick).toBeGreaterThanOrEqual(announcement.startTick);
      expect(frameTick).toBeLessThan(announcement.commitTick);
      const frameText = drawn.filter(entry => entry.time === frameTime).map(entry => entry.text);
      expect(frameText).toContain(announcement.move.toUpperCase());
      expect(frameText.filter(text => text === '!').length).toBeGreaterThanOrEqual(2);
      await expect(page.locator('#result')).toBeHidden();
      await screenshot(page, 'round', width, height);

      await page.keyboard.press('Space');
      const keys = (await captureLog(page)).keys;
      expect(keys).toHaveLength(2);
      const inputTick = Math.floor((keys[1] - keys[0]) / defaultConfig.tickMs);
      expect(inputTick).toBeGreaterThanOrEqual(announcement.startTick);
      expect(inputTick).toBeLessThan(announcement.commitTick);
      const expected = playRound(inputTick);
      expect(expected.caught).toBe(1);
      expect(expected.falseAlarms).toBe(0);
      const replay = bestCatch(seed, [{ tick: inputTick, kind: 'veto' }]);
      expect(replay).not.toBeNull();
      expect(replay!.commitTick).toBe(announcement.commitTick);

      await page.clock.fastForward(defaultConfig.roundMs - middleMs - 1000);
      await page.clock.runFor(1016);
      await expect(page.locator('#result')).toBeVisible();
      await expect(page.locator('#result-caught')).toHaveText(`${expected.caught}/${expected.badMoves}`);
      await expect(page.locator('#result-false')).toHaveText(String(expected.falseAlarms));
      await expect(page.locator('#result-score')).toHaveText(String(expected.score));
      await expect(page.locator('#result-rank')).toHaveText(expected.rank!);
      await expect(page.locator('#result-replay')).toBeVisible();
      const cardBox = await page.locator('.result-card').boundingBox();
      const replayBox = await page.locator('#result-replay').boundingBox();
      expect(cardBox!.y).toBeGreaterThan(75 * height / 700);
      expect(replayBox!.y).toBeGreaterThan(75 * height / 700);
      expect(cardBox!.x + cardBox!.width).toBeLessThanOrEqual(replayBox!.x);
      expect(await page.locator('#result').evaluate(element => getComputedStyle(element).backgroundColor))
        .toBe('rgba(3, 14, 29, 0.72)');

      const catchFrame = replay!.commitTick - announcement.startTick + Math.ceil(120 / defaultConfig.tickMs);
      const replayMs = Math.ceil((catchFrame + 0.5) / replay!.frames.length * 3000);
      await clearText(page);
      await page.clock.runFor(replayMs);
      const replayText = (await captureLog(page)).text.filter(entry => entry.canvas === 'replay');
      const replayFrameTime = replayText.at(-1)!.time;
      expect(replayText.filter(entry => entry.time === replayFrameTime).map(entry => entry.text)).toContain('VETO');
      const gameText = (await captureLog(page)).text.filter(entry => entry.canvas === 'game');
      for (const label of ['CRASH', 'FALSE ALARM', 'MISS', 'VETO']) {
        expect(gameText.map(entry => entry.text)).not.toContain(label);
      }
      await screenshot(page, 'result', width, height);
    });
  });
}

for (const viewport of [{ width: 1280, height: 720 }, { width: 1920, height: 1080 }, { width: 390, height: 844 }]) {
  test(`protects attract text with an opaque backdrop at ${viewport.width}x${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto('/');
    const title = page.locator('.attract-title');
    await expect(title).toBeVisible();
    expect(await title.evaluate(element => getComputedStyle(element).backgroundColor)).toBe('rgb(7, 21, 37)');
    const box = (await title.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
    expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
    for (const child of await title.locator('h1, p').all()) {
      const text = (await child.boundingBox())!;
      expect(text.x).toBeGreaterThan(box.x);
      expect(text.y).toBeGreaterThan(box.y);
      expect(text.x + text.width).toBeLessThan(box.x + box.width);
      expect(text.y + text.height).toBeLessThan(box.y + box.height);
    }
  });
}

test('places the board below the title on narrow screens', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expect(page.locator('#board')).toHaveText('No scores yet');
  const title = await page.locator('.attract-title').boundingBox();
  const board = await page.locator('.leaderboard').boundingBox();
  expect(board!.y).toBeGreaterThanOrEqual(title!.y + title!.height);
  expect(board!.y + board!.height).toBeLessThan(844);
});