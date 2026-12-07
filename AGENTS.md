# AGENTS.md — VETO

VETO is a 40-second one-button booth game for Cloud9 events: an autopilot announces moves, the player vetoes the bad ones. The full spec is `docs/SPEC.md`. Read it before any task.

## Stack

- Node 22, TypeScript (strict), npm.
- Vite (vanilla TS + Canvas 2D, no game engine, no UI framework), Vitest, fast-check, Playwright for end-to-end tests.
- No runtime network access, no analytics, no external fonts/CDNs/assets. Everything must work offline.

## Rules

- The simulation in `src/sim/` is pure and deterministic (no DOM, no `Math.random`, no `Date.now`). Rendering and input live elsewhere and never mutate simulation state directly.
- Every gameplay or tuning change must keep `test/balance.test.ts` green. Never weaken the balance assertions to make a change pass; fix the change instead.
- No GRID esports data, no Riot or third-party assets, no team logos.
- UI text is terse: one or two words per label, one short line on the attract screen.
- English for code, comments, UI and docs.
- `scripts/data-guard.mjs` runs as the pre-commit hook; do not bypass it (`--no-verify` is forbidden).
- Commit messages: imperative subject, body explains why, trailers `Agent: Junie` (or the agent that wrote the change) and `Verified-by: <test names or command>`.

## Commands

- `npm run check` — typecheck, lint, unit/property/balance tests (must pass before commit)
- `npm run e2e` — Playwright end-to-end tests (pass `--trace off`)
- `npm run dev` — development server
- `npm run build` and `npm run booth` — offline booth build and local server
