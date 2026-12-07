# VETO — Spec v1

## 1. Pitch

A 40-second, one-button booth game. An autopilot ship flies a lane track and announces each next move a beat ahead. Some moves are wrong (they steer into a hazard). Some look wrong but are safe. You hold the only button: **VETO**. Catch the bad moves, let the good ones through.

Design goals, in order:
1. A first-time player understands it within the first 10 seconds without instructions.
2. Spectators can read the telegraph too (big arrows, clear hazards) — the crowd can shout "veto!".
3. Mashing never wins: careful play must beat spamming the button.
4. A round is self-contained: attract screen → 40 s round → result card → back to attract. A new player starts by pressing the button.

## 2. Rules (all numbers live in `src/sim/config.ts`)

- Track: 5 lanes, the ship sits in one lane. Time advances in fixed ticks (`TICK_MS = 1000/120`).
- Beats: every `beatMs` (starts 900 ms, ramps linearly to 520 ms at 40 s) the autopilot **commits** a move: left, right or stay. The move is **announced** `leadMs` before commit (starts 700 ms, ramps to 380 ms).
- Hazards scroll toward the ship; each hazard occupies one lane at a given beat.
- A move is **bad** if the lane the ship would occupy after the commit has a hazard at that beat. Otherwise it is **good**.
- **Decoys**: good moves announced while a hazard is visible in the target lane but will have cleared it by commit time (or adjacent-lane hazards) — they look risky but are safe. Decoy share ramps from 10 % to 30 %.
- Bad-move share ramps from 20 % to 35 %. The generator never produces an unavoidable crash: if a bad move is vetoed the ship stays in a safe lane.
- Pressing VETO during an announcement window cancels that move (ship stays). One press per announcement; extra presses in the same window are ignored. Presses outside any window do nothing except a small "miss" flash (no score change).
- Scoring:
  - caught bad move: +100 × streak multiplier (multiplier = 1 + floor(streak/3), max 4)
  - vetoed good move (false alarm): −50, streak reset, ship stalls for `stallMs = 400` (next announcement is skipped)
  - missed bad move: crash — shield −1, streak reset, 1 s recovery (no game over; shields only affect the result card rank)
  - good move let through: +10
- Round ends at 40 s. Result card: `Caught a/b · False x · Score s`, a one-word rank (`Rookie`, `Reviewer`, `Lead`, `Principal`) from precision and recall, and the best streak.

## 3. Determinism

- Simulation (`src/sim/`) is pure TypeScript with no DOM: `createGame(seed, config)`, `step(state, input[]) → state`. All randomness from a seeded PRNG (mulberry32).
- Inputs are recorded as `{tick, kind:'veto'}`. Replaying the same seed and inputs yields an identical final state and score. Rendering never mutates simulation state.
- Frame rate independence: the renderer accumulates real time and calls `step` per fixed tick, so 60 Hz and 144 Hz displays produce the same result for the same input ticks.

## 4. Bots (`src/bots/`) and balance tests

Bots receive the same observation a human sees (announcement, visible hazards) and return presses:
- `masher`: presses in every announcement window.
- `never`: never presses.
- `careful`: presses only when the announced target lane contains a hazard that will still be there at commit (perfect reading), with human-like reaction delay sampled from 180–320 ms; misses a window if the delay exceeds it.
- `jittery`: careful, but also false-presses on 25 % of decoys.

Balance acceptance (`test/balance.test.ts`, 200 seeds each): mean score careful > jittery > never and careful > masher; masher < 0.6 × careful. These tests guard every tuning change.

## 5. Presentation

- Canvas 2D, no external assets. Palette: deep navy background, Cloud9-like sky blue for the ship, white UI, hazard red, decoy amber outline. No team logos, no third-party characters.
- Announcement: a large arrow above the ship that fills as the commit approaches; hazards in the target lane pulse.
- Sound: WebAudio synthesized beeps (announce tick, catch chime, false-alarm buzz, crash thud). Mute toggle `M`.
- Input: Space, Enter, any gamepad button, or touch/click anywhere on the canvas.
- Attract screen: title `VETO`, one line `Stop the bad moves.`, `Press to start`, and a looping replay of the most recent round's best catch.
- Result card shown 6 s, then back to attract. Pressing during the card starts a new round immediately.
- Local best board: top 5 scores of the day (no names), stored in IndexedDB with atomic writes; survives a forced reload.

## 6. Booth operation

- Works offline: production build is a static PWA with a service worker that precaches all assets. `npm run booth` serves `dist/` on localhost and prints the Chrome kiosk command.
- 20 consecutive rounds without reload must not leak memory or slow down (Playwright soak test).
- Forced reload during a round: the board keeps all completed rounds.

## 7. Non-goals

Online leaderboards, accounts, multiplayer, GRID data, AI in the product (the autopilot is a deterministic rule-based script and the UI says so in the about panel).

## 8. Acceptance

- `npm run check` green (typecheck, lint, unit, property and balance tests).
- Replay test: 50 random seeds × random inputs → identical state on replay.
- Fixed-tick test: same inputs delivered via 60 Hz vs 144 Hz frame sequences → same score.
- Playwright: attract → round → result → attract with keyboard only; offline reload works; 20-round soak.

## 9. Clarifications v1.1 (from independent spec review)

1. First commit happens at `beatMs(0)` after round start; the first announcement at `beatMs(0) − leadMs(0)`.
2. Announcement window is `[commit − lead, commit)` in ticks. A press on the commit tick belongs to the next window (if open) or is a miss. Commit is resolved before inputs of the same tick.
3. Times are computed in ms as floats from elapsed time, then quantized to ticks with `ceil`. `beatMs`/`leadMs` are sampled at commit time.
4. False alarm: the next announcement is skipped entirely (not executed, no score, presses in its would-be window only flash). `stallMs` is visual only. The generator must never make the move right after any announcement bad if that move could be skipped by a stall — i.e. skipped moves are simply not executed, so no unavoidable crash exists.
5. Crash recovery (1 s) is visual only; announcements and scoring continue.
6. Streak = consecutive correct decisions (caught bad or good let through). Reset by false alarm or crash. Multiplier uses the streak before the current catch and applies only to catches.
7. Round covers ticks `[0, 40 s)`. Pending moves at the end are discarded; presses at or after the end are ignored.
8. Precision = caught / (caught + false alarms), recall = caught / bad moves, each 0 when undefined. Rank thresholds live in `config.ts` and are unit-tested.
9. Real input events are mapped to ticks with `floor(eventTimeSinceRoundStart / TICK_MS)` (event timestamp, not frame time). Test this mapping with simulated 60 Hz and 144 Hz frame sequences and jittered event timestamps.
10. The press that starts a round is not part of the round's input log.
11. Bad and decoy shares are realized with exact per-phase quotas (shuffled bags), not independent coin flips. Decoy share is per good move.
12. Persistence: completed rounds survive a forced reload; at most the in-flight round may be lost.

## 10. Presentation v2 (design pass)

1. **Approaching hazards.** Hazards appear at the top of their lane and travel down, reaching the ship row exactly at their beat. Lookahead: 3 beats. A decoy is therefore readable: the hazard is in the target lane but visibly too far away to arrive at commit. Faint lane scroll lines move at track speed; lane lines pulse on each beat.
2. **Announcement.** The arrow sits above the ship, fills toward commit, and the target lane is tinted. The word (`LEFT`, `RIGHT`, `STAY`) is large enough to read from 3 m on a 1080p screen.
3. **Impact.** Catch: big `VETO` stamp over the lane, particle burst in sky blue, chime, multiplier pop. False alarm: amber `FALSE ALARM` text, ship wobble during stall. Crash: red flash, short screen shake (≤ 6 px, ≤ 250 ms), shield icon cracks. Good move let through: subtle ship trail. Respect `prefers-reduced-motion` (no shake, no particles).
4. **Sky theme.** Background is a deep-navy to sky-blue vertical gradient with two slow parallax layers of soft procedural cloud shapes (canvas-drawn, no assets). Ship: sky-blue arrowhead with a glow. No logos.
5. **Attract screen.** Full-screen: a dimmed live demo of the `careful` bot playing a fixed seed fills the background; centered large `VETO` title, `Stop the bad moves.`, pulsing `Press to start`; today's top 5 on the right; footer `M Mute · ? About`. When a replay of the latest best catch exists, show it instead of the demo, labelled `Last best catch`.
6. **Result card.** Centered: rank word, three big numbers (`Caught a/b`, `False x`, `Score s`) and `Best streak n`; a 3-second loop of the round's best catch beside it.
7. **Layout.** The track is centered with the HUD above it; everything scales with the viewport; tested at 1280×720 and 1920×1080.

## 11. Rules v2: a fixed hazard field (supersedes the hazard parts of sections 2, 9.4 and 9.11)

Measured on the phase 3 build (30 seeds): 29 % of the hazards shown to a `careful` player and 63 % for `masher` vanished or moved before impact, because hazards were generated at announcement time from the ship's current lane. A hazard that teleports is unfair to the player and unreadable for spectators. Rules v2 makes hazards world objects.

1. **Field.** The hazards of beat `b` are a pure function of `(seed, b)` (their own PRNG stream, independent of inputs and of the ship). Each beat has 0–2 hazards in distinct lanes. Constraint: every hazard lane has at least one hazard-free neighbouring lane at the same beat. A hazard is visible from 3 beats before its beat and reaches the ship row exactly at its beat's commit tick. **Once shown, a hazard never changes or disappears** (property-tested for random inputs, all bots).
2. **Autopilot.** At announcement time for beat `b` it knows the ship lane `L` and the field at `b`:
   - If `L` has a hazard at `b`, it announces an escape to a hazard-free neighbour (a good move). Vetoing it is a false alarm and the ship then crashes.
   - Otherwise it draws a kind from the shuffled per-phase bag: `bad` = move into an adjacent lane with a hazard at `b`; `decoy` = good move into a lane whose next hazard is at `b+1` or `b+2` (visible, but arrives later); `good` = any other safe move (stay or a safe neighbour). If the drawn kind is not feasible, use the first feasible of bad → decoy → good, and keep the unused kind at the front of the bag.
   - Field density is tuned so that realized bad and decoy shares over 200 seeds stay within ±5 percentage points of the configured ramps (report the realized shares in the balance test output).
3. **Skipped moves.** A false alarm skips the next announcement (section 9.4); if the ship's lane has a hazard at that skipped beat it crashes. That crash is a consequence of the player's false alarm and is allowed. Without a false alarm no crash is unavoidable: every bad move is avoidable by a veto.
4. **Tests that change.** Review tests about exact quotas (finding 6) and generator properties (finding 9) are rewritten for v2: exact bag order with the feasibility fallback; every bad move has a hazard-free current lane; field independence from inputs (same seed, different inputs → identical field). Replay determinism, fixed-tick, per-seed balance (careful > masher on every seed, careful > jittery > never, masher < 0.6 × careful) stay.
5. **Rendering.** All visible hazards come from the field; decoy-candidate hazards are not drawn differently (the player must read distance, not colour). Remove the amber decoy outline from section 5.
6. **Field variety** (orchestrator review of 1e6a939). The phase 4 field seeds its PRNG with `floor((beat − 1) / 3)`, so every three consecutive beats share the same lanes and the track shows fixed three-hazard walls. Not allowed: each beat draws its own lanes from `(seed, beat)`. Runs are allowed only as a tuned probability: a beat repeats the previous beat's lane set at most 35 % of the time over 200 seeds, and no lane holds a hazard on more than 3 consecutive beats. Tune density so the SPEC 11.2 share tolerance still holds; report the realized shares and repeat rate in the balance test output.
7. **Readability.** Draw a faint impact line across the track at the ship row so distance to impact can be judged. On the attract screen put a dark backdrop behind the title block so hazards never cross the text.
