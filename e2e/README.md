# Playwright acceptance tests

Run `npx playwright install chromium` once, then `npm run e2e -- --trace off`.
To use an existing Chrome or Chromium instead, set `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`
to its executable path before running the command. The suite builds the production
PWA and serves it on `127.0.0.1:4174`; that port must be available.

The clock is fixed to a UTC day. The soak runs all 20 full 40-second rounds with
virtual animation frames, periodic keyboard vetoes, and result-to-attract replay.
It verifies every completed score in IndexedDB without navigation and records
per-round wall time and post-GC Chromium JS heap in the
Playwright attachment `soak-samples.json` under `e2e/test-results/`. It bounds
absolute heap, later heap growth, absolute round time and later slowdown. These
are regression indicators under accelerated virtual time, not a real-time FPS or
whole-process memory benchmark. The tests fail on browser errors, failed requests,
HTTP errors and external requests; Chrome's automatic, unused `/favicon.ico` probe
is the sole console-error exception because the application does not provide it.

## Screenshots

Run `npm run e2e -- e2e/screenshots.e2e.ts --trace off` (set
`PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` as above if needed). The test saves PNGs
to the gitignored `e2e/screenshots/`: `attract-`, `round-`, and `result-` for
both `1280x720` and `1920x1080`. Existing files with those names are overwritten.

The test fixes the UTC clock and round seed, finds a bad mid-round announcement
with at least two visible hazards using no-input simulation, and vetoes it with
the keyboard. It checks the announcement, hazard count, layout, result counters
and score against the simulation, a visible best catch replay with catch feedback,
and PNG dimensions. Each resolution uses a fresh browser context with an empty board.