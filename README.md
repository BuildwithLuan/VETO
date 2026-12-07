# VETO

**A 40-second, one-button booth game: stop the autopilot's bad moves.**

An autopilot flies your ship down a five-lane sky track and announces every move a beat ahead. Hazards come down the lanes; some announced moves steer straight into one. You hold the only button: **VETO**. Catch the bad moves, let the good ones through. Some moves only *look* dangerous — the hazard in that lane is still too far away to arrive in time.

- One button: Space, Enter, any gamepad button, or tap/click.
- 40-second rounds, a result card with a one-word rank, and today's top 5 on the attract screen.
- Readable from across the booth: big announcements, hazards visible three beats ahead, an impact line at the ship row.
- Works offline (PWA) and survives a forced reload without losing completed rounds.

## Fair by construction

- **Hazards never lie.** The hazard field is a pure function of the round seed and the beat, independent of your inputs. Once a hazard is on screen it arrives exactly where and when it showed. (An earlier build generated hazards from the ship's lane; measured on 30 seeds, 812 of 1,077 hazards a careful player saw changed before impact. The fixed field: 0 of 3,160, for every bot.)
- **Mashing never wins.** Four bots see exactly what a player sees. Balance tests over 200 seeds require careful > jittery > never, careful > masher on every seed, and masher < 0.6 × careful.
- **Deterministic.** Fixed 120 Hz simulation ticks, seeded PRNG, inputs mapped to ticks from event timestamps; replays are identical and 60 Hz vs 144 Hz displays score the same.

## Run

Requires Node ≥ 22.

```bash
npm install
npm run dev      # play in the browser
npm run check    # typecheck, lint, unit, property and balance tests
npm run e2e      # Playwright: attract → round → result, offline reload, 20-round soak
npm run build && npm run booth   # serve the offline build for a kiosk
```

## How it was built

See [docs/METHODOLOGY.md](docs/METHODOLOGY.md). Junie (JetBrains) wrote the code from a written spec; Claude wrote the spec, measured the game and reviewed screenshots; Kiro wrote adversarial timing scenarios from the spec alone; Codex reviewed the simulation independently. Session logs are in [docs/ai-log/](docs/ai-log/).

## License

MIT
