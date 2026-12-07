import { performance } from 'node:perf_hooks';
import { log } from 'node:console';
import { test as base, expect, type Page } from '@playwright/test';

const startTime = new Date('2026-12-08T12:00:00Z');
const day = '2026-12-08';

async function openGame(page: Page): Promise<void> {
  await page.clock.install({ time: startTime });
  await page.clock.pauseAt(new Date(startTime.getTime() + 1000));
  await page.goto('/');
  await expect(page.locator('#attract')).toBeVisible();
}

async function startRound(page: Page, key = 'Space'): Promise<void> {
  await page.keyboard.press(key);
  await expect(page.locator('#attract')).toBeHidden();
  await expect(page.locator('#result')).toBeHidden();
}

async function advanceRound(page: Page, renderEveryFrame = false): Promise<number> {
  for (let second = 0; second < 40; second++) {
    if (renderEveryFrame) {
      await page.clock.runFor(1000);
      if (second % 2 === 1 && second < 39) await page.keyboard.press('Space');
    } else await page.clock.fastForward(1000);
  }
  if (renderEveryFrame) await page.clock.runFor(32);
  await expect(page.locator('#result')).toBeVisible();
  const details = await page.locator('#result-details').innerText();
  const match = /^Caught \d+\/\d+ · False \d+ · Score (-?\d+)$/.exec(details);
  expect(match, details).not.toBeNull();
  return Number(match![1]);
}

async function entries(page: Page): Promise<{ id: string; score: number; open?: true; owner?: string }[]> {
  return page.evaluate(dayKey => new Promise((resolve, reject) => {
    const request = indexedDB.open('veto', 1);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const get = db.transaction('days').objectStore('days').get(dayKey);
      get.onerror = () => { db.close(); reject(get.error); };
      get.onsuccess = () => { db.close(); resolve(get.result?.entries ?? []); };
    };
  }), day);
}

async function expectStoredScores(page: Page, scores: number[]): Promise<void> {
  const closed = scores.slice(0, -2).map((score, index) => ({ score, index }))
    .sort((a, b) => b.score - a.score).slice(0, 5);
  const retained = new Set(closed.map(entry => entry.index));
  const expected = scores.filter((_, index) => index >= scores.length - 2 || retained.has(index));
  await expect.poll(async () => (await entries(page)).map(entry => entry.score)).toEqual(expected);
}

const test = base.extend<{ browserErrors: void }>({
  browserErrors: [async ({ page }, use) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(`pageerror: ${error.message}`));
    page.on('console', message => {
      // Chrome independently probes /favicon.ico, which the app does not provide or use.
      const faviconProbe = message.location().url === 'http://127.0.0.1:4174/favicon.ico'
        && message.text().startsWith('Failed to load resource:');
      if (message.type() === 'error' && !faviconProbe) errors.push(`console: ${message.text()} ${JSON.stringify(message.location())}`);
    });
    page.on('request', request => {
      if (!request.url().startsWith('http://127.0.0.1:4174/')) errors.push(`external request: ${request.url()}`);
    });
    page.on('requestfailed', request => errors.push(`request failed: ${request.url()} ${request.failure()?.errorText}`));
    page.on('response', response => {
      if (response.status() >= 400) errors.push(`HTTP ${response.status()}: ${response.url()}`);
    });
    await use();
    expect(errors, errors.join('\n')).toEqual([]);
  }, { auto: true }],
});

test('keyboard attract → round → result → attract', async ({ page }) => {
  await openGame(page);
  await expect(page.getByRole('heading', { name: 'VETO' })).toBeVisible();
  await startRound(page);
  await page.clock.fastForward(1000);
  await page.keyboard.press('Enter');
  const score = await advanceRound(page);
  await expect(page.locator('#result-rank')).toHaveText(/^(Rookie|Reviewer|Lead|Principal)$/);
  await expect(page.locator('#result-streak')).toHaveText(/^Best streak \d+$/);
  await expectStoredScores(page, [score]);
  await page.clock.fastForward(6000);
  await expect(page.locator('#attract')).toBeVisible();
  await expect(page.locator('#result')).toBeHidden();
  await expect(page.locator('#board')).toHaveText(String(score));
});

test('production PWA reloads offline and remains playable', async ({ page, context }) => {
  await openGame(page);
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
  const cached = await page.evaluate(async () => {
    const keys = await caches.keys();
    const cache = await caches.open(keys.find(key => key.startsWith('veto-'))!);
    return (await cache.keys()).map(request => new URL(request.url).pathname);
  });
  expect(cached).toContain('/index.html');
  expect(cached).toContain('/manifest.webmanifest');
  expect(cached).toContain('/icon.svg');
  expect(cached.some(path => path.endsWith('.js') && path !== '/sw.js')).toBe(true);
  expect(cached.some(path => path.endsWith('.css'))).toBe(true);
  await context.setOffline(true);
  await page.reload();
  await expect(page.locator('#attract')).toBeVisible();
  expect(await page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
  await startRound(page, 'Enter');
  const score = await advanceRound(page);
  await expectStoredScores(page, [score]);
});

test('forced reload mid-round preserves all completed scores', async ({ page }) => {
  await openGame(page);
  const scores: number[] = [];
  for (let round = 0; round < 3; round++) {
    await startRound(page);
    scores.push(await advanceRound(page, round === 1));
    await expectStoredScores(page, scores);
  }
  expect(new Set(scores).size).toBeGreaterThan(1);
  const completed = await entries(page);
  expect(new Set(completed.map(entry => entry.id)).size).toBe(3);
  await startRound(page);
  await page.clock.fastForward(15_000);
  await expect(page.locator('#result')).toBeHidden();
  await page.reload();
  await expect(page.locator('#attract')).toBeVisible();
  await expect.poll(async () => (await entries(page)).map(({ id, score }) => ({ id, score })))
    .toEqual(completed.map(({ id, score }) => ({ id, score })));
  const board = [...scores].sort((a, b) => b - a).slice(0, 5).join('  ·  ');
  await expect.poll(async () => {
    await page.clock.fastForward(100);
    return page.locator('#board').textContent();
  }).toBe(board);
});

test('native locks preserve a live tab and recover abruptly abandoned sessions', async ({ page, context }) => {
  await openGame(page);
  await startRound(page);
  const liveScore = await advanceRound(page);
  await expectStoredScores(page, [liveScore]);
  const live = (await entries(page))[0];
  expect(live.open).toBe(true);
  expect(live.owner).toBeTruthy();
  const cdp = await context.newCDPSession(page);
  const cleaner = await context.newPage();
  await cleaner.goto('/');
  await cdp.send('Page.setWebLifecycleState', { state: 'frozen' });
  expect(await cleaner.evaluate(async owner => (await navigator.locks.query()).held
    ?.some(lock => lock.name === `veto-board-session-${owner}`), live.owner)).toBe(true);

  for (let i = 0; i < 8; i++) {
    const owner = await context.newPage();
    await owner.goto('/');
    await owner.evaluate(async ({ index, dayKey }) => {
      const session = `abrupt-${index}`;
      await new Promise<void>((resolve, reject) => {
        void navigator.locks.request(`veto-board-session-${session}`, async () => {
          resolve();
          await new Promise<void>(() => {});
        }).catch(reject);
      });
      await new Promise<void>((resolve, reject) => {
        const request = indexedDB.open('veto', 1);
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const tx = db.transaction('days', 'readwrite');
          const store = tx.objectStore('days');
          const get = store.get(dayKey);
          get.onsuccess = () => {
            const record = get.result ?? { day: dayKey, entries: [] };
            record.entries.push({ id: `${session}-0`, score: 1000 + index, open: true, owner: session });
            store.put(record);
          };
          tx.oncomplete = () => { db.close(); resolve(); };
          tx.onabort = () => { db.close(); reject(tx.error); };
        };
      });
    }, { index: i, dayKey: day });
    await owner.close();
  }
  await cleaner.reload();
  await expect.poll(async () => {
    const saved = await entries(cleaner);
    return saved.filter(entry => entry.id.startsWith('abrupt-') && entry.open).length;
  }).toBe(0);
  const saved = await entries(cleaner);
  expect(saved.find(entry => entry.id === live.id)).toMatchObject({ score: liveScore, open: true });
  expect(saved.filter(entry => !entry.open).map(entry => entry.score).sort((a, b) => b - a))
    .toEqual([1007, 1006, 1005, 1004, 1003]);
  await cdp.send('Page.setWebLifecycleState', { state: 'active' });
  await cleaner.close();
});

test('a pending failed write is not reported as saved before reload or later rounds', async ({ page }) => {
  await openGame(page);
  await startRound(page);
  const first = await advanceRound(page);
  await expectStoredScores(page, [first]);
  await page.clock.fastForward(32);
  await expect(page.locator('#result-saved')).toHaveText('Saved');
  await page.evaluate(() => {
    const transaction = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (...args) {
      const tx = transaction.apply(this, args);
      if (args[1] === 'readwrite') tx.abort();
      return tx;
    };
  });
  await startRound(page);
  await advanceRound(page);
  await expect(page.locator('#result-saved')).toHaveText('Saving');
  await page.reload();
  await expect(page.locator('#attract')).toBeVisible();
  await expectStoredScores(page, [first]);
  await startRound(page);
  const later = await advanceRound(page);
  await expectStoredScores(page, [first, later]);
  await page.clock.fastForward(32);
  await expect(page.locator('#result-saved')).toHaveText('Saved');
});

test('20 consecutive rounds stay bounded in heap and execution time', async ({ page, context }, testInfo) => {
  test.setTimeout(240_000);
  const navigationRequests: string[] = [];
  page.on('request', request => { if (request.isNavigationRequest()) navigationRequests.push(request.url()); });
  await openGame(page);
  const cdp = await context.newCDPSession(page);
  const samples: { round: number; elapsedMs: number; heapBytes: number; score: number; caught: number; falseAlarms: number }[] = [];
  const scores: number[] = [];
  for (let round = 1; round <= 20; round++) {
    const before = performance.now();
    await startRound(page, round % 2 ? 'Space' : 'Enter');
    const score = await advanceRound(page, true);
    const elapsedMs = performance.now() - before;
    const details = await page.locator('#result-details').innerText();
    const counts = /^Caught (\d+)\/\d+ · False (\d+)/.exec(details)!;
    scores.push(score);
    await expectStoredScores(page, scores);
    await cdp.send('HeapProfiler.collectGarbage');
    const heap = await cdp.send('Runtime.getHeapUsage');
    samples.push({ round, elapsedMs, heapBytes: heap.usedSize, score, caught: Number(counts[1]), falseAlarms: Number(counts[2]) });
    await page.clock.runFor(6000);
    await expect(page.locator('#attract')).toBeVisible();
  }
  await testInfo.attach('soak-samples.json', { body: JSON.stringify(samples, null, 2), contentType: 'application/json' });
  const average = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
  const earlyHeap = average(samples.slice(5, 10).map(sample => sample.heapBytes));
  const lateHeap = average(samples.slice(15).map(sample => sample.heapBytes));
  const earlyTime = average(samples.slice(0, 5).map(sample => sample.elapsedMs));
  const lateTime = average(samples.slice(15).map(sample => sample.elapsedMs));
  log(`Soak: heap early/late ${(earlyHeap / 1048576).toFixed(2)}/${(lateHeap / 1048576).toFixed(2)} MiB, `
    + `round time early/late ${earlyTime.toFixed(0)}/${lateTime.toFixed(0)} ms; 20 samples attached`);
  expect(navigationRequests).toHaveLength(1);
  const stored = await entries(page);
  expect(new Set(stored.map(entry => entry.id)).size).toBe(7);
  expect(stored.filter(entry => entry.open)).toHaveLength(2);
  expect(stored.filter(entry => !entry.open).map(entry => entry.score).sort((a, b) => b - a))
    .toEqual(scores.slice(0, -2).sort((a, b) => b - a).slice(0, 5));
  expect(samples.reduce((sum, sample) => sum + sample.caught, 0)).toBeGreaterThan(0);
  expect(samples.reduce((sum, sample) => sum + sample.falseAlarms, 0)).toBeGreaterThan(0);
  expect(Math.max(...samples.map(sample => sample.heapBytes))).toBeLessThan(32 * 1024 * 1024);
  expect(lateHeap - earlyHeap).toBeLessThan(4 * 1024 * 1024);
  expect(lateTime).toBeLessThan(earlyTime * 3 + 500);
  expect(Math.max(...samples.map(sample => sample.elapsedMs))).toBeLessThan(10_000);
});