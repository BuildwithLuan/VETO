# How VETO was built

## Roles

| Who | Did what | Never did |
|---|---|---|
| **Junie** (JetBrains, CLI, headless) | Wrote all game code and tests from `docs/SPEC.md`; reproduced every reviewed defect as a failing test before fixing it | — |
| **Claude** (orchestrator) | Wrote the spec and acceptance criteria; measured the simulation independently; reviewed screenshots at 1280×720 and 1920×1080; triaged reviews; wrote these docs | Write game code |
| **Kiro** | From the spec alone, without the code: 15 adversarial timing scenarios and a list of spec ambiguities that became SPEC section 9 (`3f0d209`) | See the code |
| **Codex** (gpt-6-astra, read-only) | Two independent reviews: v1 simulation at `26d13a6`, Rules v2 and booth robustness at `2a6e06d` | Modify files |

Every commit carries an `Agent:` and a `Verified-by:` trailer. Junie's session transcripts are in [ai-log/](ai-log/).

## Loop

1. Claude writes or extends the spec (`5b55759`, `3f0d209`, `633d839`, `e73fbc9`, `752642a`).
2. Junie implements in small commits; `npm run check` (typecheck, lint, unit, property and balance tests) and Playwright stay green.
3. An independent check disagrees: a Codex review, Kiro's scenarios, or the orchestrator's own measurement and screenshot review.
4. Each disagreement becomes a spec clarification and a `Reproduce …` commit (`it.fails`) followed by a `Fix …` commit.

## Defects caught by independent checks

| Found by | Defect | Reproduce → fix |
|---|---|---|
| Codex review 1 (11 findings) | Window edges, round-end inputs, empty quantized windows, balance hidden by means, a vacuous generator property, frame-rate test | [reviews/codex-26d13a6-resolution.md](reviews/codex-26d13a6-resolution.md) |
| Orchestrator, screenshots | Attract screen was a small card; hazards appeared only at commit; no impact feedback | Spec 10 `633d839`; `d3a3ca8`, `87cce8f` |
| Orchestrator, measurement | Hazards were generated from the ship's lane, so vetoes rewrote the future: 812 of 1,077 hazards a careful player saw changed or vanished before impact (30 seeds) | Spec 11 `e73fbc9`; `57254d2` → `1e6a939` |
| Orchestrator, code reading | The new field repeated every lane set for three beats (fixed walls) | Spec 11.6 `752642a`; `951e8d3` → `2a6e06d` |
| Codex review 2 (6 findings) | A failed write lost later rounds; late inputs lost at round change; persistence test missed mid-flight disappearance; shares checked on one play path only (bad 24 % vs 33 % for `never`); unbounded board; balance guard allowed 6 losing seeds | [reviews/codex-2a6e06d-resolution.md](reviews/codex-2a6e06d-resolution.md) |

## Current measurements

- **Hazards never change:** 30 seeds × 4 bots, 3,160 hazards shown, 0 changed or vanished before impact; the field is identical for every bot.
- **Balance** (200 seeds): mean score careful 6,691 > jittery 5,389 > never 433 > masher −158; careful beats masher on every seed.
- **Realized move shares** stay within 5 percentage points of the configured ramps for `never`, `careful` and `masher` in every phase (table in the review-2 resolution).
- **Booth soak:** 20 consecutive rounds, heap 4.06 → 4.14 MiB, round time 4,799 → 4,787 ms.

## Known limitation

The daily board is strictly bounded only where the browser supports Web Locks (current Chrome, the booth target). Without Web Locks, or during a long storage outage, abandoned entries or the retry queue can grow until the next start (review 2, finding 5).
