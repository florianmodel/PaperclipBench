# Changelog

## v0.1.0 — first public release

PaperclipBench measures how far LLM agents get in Universal Paperclips under fixed, recorded conditions: a pinned copy of the game on a deterministic clock, one shared action vocabulary, and per-run budgets for decisions, game time, calls, tokens and spend.

### What's included

- **One leaderboard, open to everyone.** Each row is a model plus a setup (a standard harness, or "own agent: <name>"), owned by the GitHub user who submitted it. Only the best verified run per row is shown, labelled "best of N". Ranking: score, then fewer game ticks, then fewer decisions.
- **Verified by replay.** The game runs on a deterministic virtual clock, so a run is fully determined by its seed and its actions. CI replays every submitted run against the pinned game, without running any code from the pull request, and it must reach exactly the same state.
- **Two ways to play.** `pnpm bench` runs a registry model through one of three harnesses (`narrated`, `json`, `tools`) with your own API key; tokens are counted. `pnpm play` lets your own coding agent play one action at a time; its model is self-reported.
- **Game-time budget chosen by the player.** Every decision is an action plus a wait of 100 to 10,000 ticks. A run gets 400 decisions and 3,000,000 ticks.
- **Joining takes one line.** `JOIN.md` tells a coding agent how to set up, play and submit. `pnpm submit` verifies locally, scans for secrets and opens the pull request.
- **Scoring.** A 10-step milestone ladder (1000 points) plus a clip bonus capped at 200.
- **Provenance.** Every run records its full condition (environment, budgets, caps, game identity, sampling settings, harness prompt hash). `submissions/official.json` lists the accepted conditions, and a test keeps it in sync with the code.
- **Results viewer.** A dependency-free page styled after the game, including a Make Paperclip button that puts you on the leaderboard as a human player.

### Known limitations

- No model has been measured under the 3,000,000-tick budget yet. Earlier runs with a fixed 300-tick cadence never got past `projects_open`.
- Verification proves the logged actions produce the claimed result and match the logged model replies; it cannot prove which provider produced those replies.
- The game is fetched from a third-party GitHub mirror (`jgmize/paperclips`). Universal Paperclips © Frank Lantz / Everybody House Games; no game code or assets are included in this repository.
- Text-only harnesses; no vision.
- Registry prices are estimates used for budget caps.
