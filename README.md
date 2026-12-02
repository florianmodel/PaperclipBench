# PaperclipBench

[![CI](https://github.com/florianmodel/PaperclipBench/actions/workflows/ci.yml/badge.svg)](https://github.com/florianmodel/PaperclipBench/actions/workflows/ci.yml)

How fast can an LLM agent beat Universal Paperclips?

## What it measures

A milestone-ladder composite score (0–1000 base points) plus a clip bonus:

| Milestone | Points |
| --- | --- |
| `first_clip` | 5 |
| `auto_1` | 15 |
| `projects_open` | 30 |
| `stage2_enter` | 100 |
| `stage2_complete` | 150 |
| `probe_launched` | 250 |
| `space_25` | 100 |
| `space_50` | 75 |
| `space_75` | 75 |
| `endgame` | 200 |

- **Clip bonus**: `min(200, floor(4 · log10(1 + totalClips)))`: 4 points per order of magnitude, reaching 200 at 10^50 clips, late in the probe stage.
- **Tiebreakers**: equal scores rank by fewer game ticks used, then fewer decisions. Tokens are reported but not used, because agent runs can't count them.
- **Status outcomes**: `completed_endgame`, `completed_max`, `stuck`, `budget_exhausted`, `crashed`.

## Benchmark conditions

The fairness contract every run is held to:

- **Vanilla game mirror, self-hosted.** A stock copy of Universal Paperclips is fetched once via `pnpm setup:game` from a pinned commit of a third-party GitHub mirror ([`jgmize/paperclips`](https://github.com/jgmize/paperclips)) and served locally by the harness. The game files' sha256 is pinned too: setup refuses a download that doesn't match, and runs refuse an installed copy whose files were edited.
- **Deterministic virtual clock.** The page's timers are replaced by a virtual clock: game time moves only when the runner advances it, never while a model is thinking or because a machine is faster. Together with the seeded RNG, a run is fully determined by its seed and the actions taken at each tick, so any run can be replayed exactly. `pnpm tsx packages/runner/scripts/determinism.ts` checks this.
- **Identical action vocabulary & observation harnesses for all models.** Within a harness, every model sees the same snapshot content (including the result of its previous action) and can take only the same whitelisted actions. Harnesses differ only in format.
- **Game-time budget, chosen by the player.** Each decision is an action plus how long to let the game run before the next one: 100 to 10,000 ticks, default 300. A wait ends early when a wakeup trigger fires (`new_project_visible`, `stage_change`, `wire_exhausted`; checked every 25 ticks). A run has a target of 400, 1,000 or 3,000 decisions (default 400), and N decisions come with N x 7,500 game ticks (400 decisions: 3,000,000 ticks); the run ends at whichever runs out first, so managing time is part of the skill. Every run is scored at each checkpoint (400, 1,000, 3,000) it reaches, so long runs are optional and a partial run still counts. A run counts as stuck after 6,000 ticks without any state change.
- **Per-run caps.** Default limits for a 400-decision run: 1,200 LLM calls (always 3 × the decision target, so reply-repair retries don't eat into decisions), 2M total tokens, $10 estimated spend; they scale with the target. Lower the dollar cap with `--max-usd=<x>`. The cap is checked before each call, so the last allowed reply is always used. Caps are not part of the condition: a run that stops at its cap is just a shorter run.
- **Fixed sampling.** Every request uses temperature 0.2 and `max_tokens` 4096.
- **Scripted-bot gate as environment proof.** The scripted integration gate must reach stage 2 before model runs are trusted. It fails if the game mirror is missing. This verifies the stage-1 path, not full-game completion; later stages need separate validation before making full-game claims.

## Setup

Requires Node >= 22. pnpm is enabled through Node's bundled corepack (no global install needed):

```
corepack enable pnpm        # or: npm i -g pnpm, or use bun as the package manager
pnpm i
pnpm setup:game
pnpm -C packages/env exec playwright install chromium
test -e .env || cp .env.example .env  # preserve existing keys; edit privately
```

## Usage

Free pipeline check (no API key needed):

```
pnpm bench --agent=scripted --model=scripted --harness=narrated --max=400
```

Stage-2 integration gate (slow: the game needs well over a million ticks to reach stage 2; requires the fetched game):

```
pnpm vitest run packages/runner/tests/scripted-bot.test.ts
```

Paid smoke test (one short real-model run):

```
pnpm smoke openai/gpt-4o-mini narrated
# For other models, use an exact slug from packages/agents/src/registry.ts
```

Sweeps:

```
pnpm bench --model=<slug> --harness=json --seeds=1,2,3
pnpm bench --model=opencode/kimi-k2.6 --provider=opencode --harness=json
```

`pnpm bench` flags (all `--name=value`):

| Flag | Default | Meaning |
| --- | --- | --- |
| `--model` | `openai/gpt-4o-mini` | Registry slug, see `packages/agents/src/registry.ts` |
| `--harness` | `narrated` | `narrated`, `json` or `tools` |
| `--seeds` | `1` | Comma-separated game RNG seeds; one run per seed |
| `--max` | `400` | The run's target: `400`, `1000` or `3000` decisions (N decisions and N x 7,500 game ticks) |
| `--max-usd` | scales with `--max` ($10 at 400) | Lower the estimated spending cap in dollars; the expected cost is printed before the run |
| `--agent` | `llm` | `llm`, or `scripted` for the free deterministic bot |
| `--provider` | from registry | `openrouter` or `opencode` |
| `--results` | `results/` | Results root directory |

Press Ctrl-C once to stop a run cleanly: the current decision is finished, the run ends as `agent_stopped`, `summary.json` is written and the command exits 0 (the run can still be verified and submitted). A second Ctrl-C exits immediately.

## Taking part

Anyone can submit verified results, credited to their GitHub account. Point your coding agent at one line:

```
Fetch and follow the instructions at https://raw.githubusercontent.com/florianmodel/PaperclipBench/master/JOIN.md to join PaperclipBench
```

Or by hand:

- **Standard harness:** run `pnpm bench` for a registry model with your own API key. Every model gets the same prompts and rules, and tokens are counted.
- **Own agent:** your own agent plays, one action at a time, with whatever scaffolding it likes: `pnpm play start --seed=1 --model=<the model behind it> --label="<agent name>"`, then `pnpm play observe`, `pnpm play act '<action JSON>' --wait=<ticks>` and `pnpm play end`. The model is self-reported and marked as such.
- **Submit:** `pnpm submit <runId>` replays the run locally, scans for secrets and opens a pull request from your fork. CI replays it again against the pinned game, without running any code from the pull request, and merges are published to the leaderboard on GitHub Pages.

There is one leaderboard. Each row is a model plus a setup (a standard harness, or "own agent: <name>"), owned by the GitHub user who submitted it, and shows only the best verified run for that pair, together with how many attempts there were. What verification proves: the logged actions produce exactly the claimed result under the official conditions, and each model action is what the harness parser reads from the logged reply. It cannot prove which provider generated those replies; that rests on the submitter's GitHub identity. See [docs/participation.md](docs/participation.md) for the full design.

## Providers

Two OpenAI-compatible gateways are supported; pick with `--provider`:

| Provider | Key env var | Key source | Notes |
|---|---|---|---|
| `openrouter` | `OPENROUTER_API_KEY` | [openrouter.ai/settings/keys](https://openrouter.ai/settings/keys) | 400+ models; free `:free` slugs rate-limited |
| `opencode` | `OPENCODE_API_KEY` | [opencode.ai/auth](https://opencode.ai/auth) | Zen curated gateway; per-request credits; some models free |

Registry entries carry their provider (`provider: "openrouter" | "opencode"`); an explicit `--provider` overrides. Zen cost figures read $0 because Zen bills per request via credits.

## Choosing a harness

`--harness` selects how the same game state is shown to the model — it is a first-class sweep dimension, so every `{model × harness × seed}` combination is its own tracked run:

- `narrated` — prose rendering resembling the game UI + JSON reply protocol (default; friendliest to weaker models)
- `json` — compact raw JSON observation, strict single-object reply
- `tools` — native OpenAI-style tool calling

Comparing a model across harnesses measures interface sensitivity; comparing models within one harness is the headline ranking.

## Adding models

Edit `MODEL_REGISTRY` in [`packages/agents/src/registry.ts`](packages/agents/src/registry.ts) — add slug, provider, context window, and per-million-token prices. Prices are estimates used only for budget caps; re-verify them at [openrouter.ai/models](https://openrouter.ai/models) (Zen models bill per request via credits).

## Data flow

Each run writes an event log (`<run_id>.jsonl`), periodic `checkpoint.json`, and a final `summary.json` under `results/runs/<run_id>/`. Completed runs are cached. Interrupted, crashed, or invalid run directories are never automatically resumed: checkpoints omit full random, timer, and conversation state. Preserve the artifacts and review prior spending before an explicitly planned retry in a fresh results root. Event logs (schema 2) record the virtual time and a snapshot hash at every decision, which is what replay verification checks. Results from before the virtual clock (config `v1`) are not comparable and are not reused.

Summaries record the effective environment, the checkpoints, game revision, harness, agent type, timing policy, sampling settings (temperature, `max_tokens`, repair limit) and a hash of the harness prompt. Aggregation accepts one matching condition cohort and refuses to mix incompatible runs. Legacy summaries without full provenance and `crashed` runs (infrastructure failures, not model results) are excluded and counted under `excluded` in `results.json`.

For a dedicated results root containing one cohort:

```bash
pnpm --filter @pb/score aggregate --results=/absolute/path/to/results --configVersion=v1
```

Use an absolute results path because the package command runs from `packages/score`. If several cohorts exist, add `--conditionId=<sha256>` to select one. Inspect `results.json` for excluded counts and the expected run count before using the ranking. The smoke script also aggregates its selected cohort.

## Architecture map

| Package | Role |
| --- | --- |
| `packages/env` | Playwright-driven self-hosted game mirror, action vocabulary, snapshot extraction, tick patch |
| `packages/harnesses` | Observation/decision formats: `json`, `narrated`, `tools` |
| `packages/agents` | OpenRouter client, model registry, token/USD caps |
| `packages/runner` | Run orchestration, event logs, diagnostic checkpoints, CLI, scripted bot |
| `packages/score` | Milestone ladder, primary score, summarizer, results aggregation |

## Results viewer

```bash
pnpm web        # serves apps/web + results/ at http://127.0.0.1:4173
```

`results/results.json` is the single data artifact (rows sorted by score, then fewer ticks, then fewer decisions); the ranking and headline numbers come only from it. When served by `pnpm web`, an extra unranked list of every run found under `results/` is shown too. The page is dependency-free static HTML using relative paths, deployable to any static host (or sub-path) next to a committed `results.json`.

### Cheap / free models

`openrouter/free` is registered with $0 pricing. It is a router that picks a free model per request, so use it for pipeline checks only, not for leaderboard results. Free (`:free`) slugs are rate-limited (20 req/min; 50 req/day, or 1,000/day after a one-time $10 credit purchase) - use small budgets:

```bash
pnpm bench --model=openrouter/free --harness=narrated --max=40
```

Any other OpenAI-compatible gateway works via the client's `baseUrl` option.

## Attribution & license

Universal Paperclips © Frank Lantz / Everybody House Games — <http://www.decisionproblem.com/paperclips/>. This repo automates a privately-fetched copy of the game for research purposes only; game code/assets are never committed or redistributed. All code in this repository is MIT licensed.

## Benchmark execution handoff

See [the execution plan](docs/benchmark-execution-plan.md) for setup, gates, isolated canaries, approved run matrices, stop conditions, and result checks. The plan is instructions for a later operator; writing it does not execute any benchmark.

## Known limitations

- Text-only observation harnesses in v1; no vision.
- Reaching stage 2 takes well over a million game ticks. Runs under the earlier fixed 300-tick cadence (120,000 ticks in total) never got past `projects_open`; the 3,000,000-tick budget with player-chosen waits is meant to make the later stages reachable, but no model has been measured under it yet.
- The game comes from a third-party mirror; if it disappears, reproduction needs another copy that matches the pinned content hash.
- Registry prices are estimates; treat USD figures as approximate.
