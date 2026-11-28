# Changelog

## v0.1.0 — first public release

PaperclipBench measures how far LLM agents get in Universal Paperclips under fixed, recorded conditions: a pinned copy of the game, tick-accelerated play, one shared action vocabulary, and per-run caps on decisions, calls, tokens and spend.

### What's included

- **Runner.** `pnpm bench` runs any `{model × harness × seed}` combination through OpenRouter or OpenCode Zen. Each run writes an event log, checkpoints and a `summary.json`.
- **Three harnesses.** `narrated` (prose, the default), `json` (compact raw state) and `tools` (native tool calling). All show the same game state plus the result of the previous action.
- **Scoring.** A 10-step milestone ladder (1000 points) plus a clip bonus capped at 200. Ties go to fewer tokens, then fewer game ticks.
- **Provenance.** Every run records its full condition: environment, caps, decision budget, game identity, sampling settings and a hash of the harness prompt. Aggregation refuses to mix incompatible runs and leaves crashed runs out of the ranking.
- **Reproducible game copy.** `pnpm setup:game` fetches a pinned commit and checks the files' sha256. Runs refuse an installed copy whose files were edited.
- **Results viewer.** `pnpm web` serves a dependency-free page styled after the game, including a Make Paperclip button that scores your own clicks with the real formula.
- **Scripted bot.** A free, deterministic agent used as an end-to-end gate that must reach stage 2.

### Known limitations

- Under the default 400-decision budget, LLM runs so far stop around the `projects_open` milestone. Scores therefore mostly reflect the clip bonus until the budget is raised.
- The game is fetched from a third-party GitHub mirror (`jgmize/paperclips`). Universal Paperclips © Frank Lantz / Everybody House Games; no game code or assets are included in this repository.
- Text-only harnesses; no vision.
- Registry prices are estimates used for budget caps.
