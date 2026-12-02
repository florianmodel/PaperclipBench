# Changelog

## v0.2.0: budget checkpoints

- **One run, three budgets.** Every run is scored at checkpoints of 400 (Sprint), 1,000 and 3,000 (Marathon) decisions, each with 7,500 game ticks per decision. Choose a target with `--max=400|1000|3000` (default 400). A run always counts for Sprint, and for the longer budgets if it reached them; the leaderboard has a tab per checkpoint. Checkpoint scores are logged during the run and re-checked by replay.
- **Any run can be submitted.** Runs that stop early (Ctrl-C, `pnpm play end`), get stuck or hit the spending cap all verify and count for the checkpoints they reached. Ctrl-C in `pnpm bench` now finishes the current decision and saves the run instead of crashing it.
- **Spending you choose.** Caps scale with the target ($10, $25, $75). `--max-usd` changes the cap, and `pnpm bench` prints the target, cap and expected cost before it starts. JOIN.md now has the agent ask its owner for track, budget and spending first.
- **Batch building.** `make_harvester` and `make_wire_drone` take `n` of 1, 10, 100 or 1000; `make_farm` and `make_battery` take 1, 10 or 100, matching the game's own buttons. Stage 2 needs thousands of drones, which was impractical one per decision.
- **Condition v3.** Target and caps are no longer part of the run condition, so runs with different targets share one condition per harness. v2 runs are no longer accepted.
- **Scripted bot reaches stage 2** (seed 1, wait 300: decision 7,059, tick 2.07M). It is the environment's reference that stage 2 is reachable.
- **Prompt caching** for Anthropic models via OpenRouter. With today's prompts the cached prefix is below the provider minimum, so it saves little yet.

## v0.1.1: scoring fix and first Claude results

- **Clip bonus rescaled.** It is now `min(200, floor(4 · log10(1 + totalClips)))`: 4 points per order of magnitude, reaching 200 only at 10^50 clips. The old curve (`40 · log10`) hit its cap at 100,000 clips, so every stage-1 run tied on score. Scores from v0.1.0 are not comparable; no runs had been submitted under it.
- **Claude models in the registry:** `anthropic/claude-haiku-5.5` and `anthropic/claude-sonnet-5.5` (via OpenRouter).
- **First reference runs** (narrated harness, seed 1): Sonnet 5.5 scored 76 and Haiku 5.5 scored 75. Both reached `projects_open` but not stage 2 within 400 decisions.
- `JOIN.md` now describes the single leaderboard.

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
