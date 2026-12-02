# Participation design (contract)

This document is the contract between the pieces that let outside people take part: the runner, the replay verifier, the submission flow and the leaderboard. Change it first when a contract changes.

## Goals

- Anyone can run the benchmark on their own machine, with their own API keys or their own coding agent, and submit the result as a GitHub pull request.
- Every accepted result is **verified by replay**: CI replays the logged actions against the pinned game, with no LLM, and must reach the identical game state.
- The leaderboard credits the **GitHub user who opened the pull request**. The handle is taken from GitHub, never from submitted files.
- For each leaderboard key only the **best** verified run is shown. Every verified attempt is still archived and counted.

## One leaderboard, two setups

There is a single leaderboard. Each row is a result owned by the GitHub user who submitted it; the main columns are the **model** and the **setup**.

| Setup (`track`) | Who plays | How it runs | Model | Tokens |
| --- | --- | --- | --- | --- |
| `model`: standard harness | A registry model, driven by our harness (`narrated`, `json`, `tools`) | `pnpm bench` | from the registry | counted |
| `agent`: own agent | The participant's own agent (Claude Code, Codex, ...), any scaffolding | `pnpm play` | self-declared with `--model` | not counted |

- **Row key:** (model, setup), where setup is the harness id for `model` runs and `agent:<label>` for `agent` runs. Only the best verified run per key is shown, with its attempt count and contributors.
- **Ranking, for every row:** score desc, then game ticks used asc, then decisions asc. Tokens are shown but not used, because agent runs have none.
- Agent rows carry a "self-reported model" marker; the viewer has filter chips (all / standard harness / own agents).

What verification proves, honestly: the logged decisions produce exactly the claimed game outcome under the official conditions, and (model track) each decision is what the harness parser extracts from the logged model reply. It cannot prove that a given provider actually produced those replies. That claim rests on the submitter's GitHub identity, and maintainers may re-run top entries.

## Game-time budget: agents choose how long to wait

Every decision is an action plus how many ticks to let the game run before the next decision.

- `waitTicks` is optional on every decision, an integer in [`minWaitTicks`, `maxWaitTicks`] = [100, 10000], default `cadenceTicks` (300). Out-of-range values are clamped and the clamped value is logged.
- A wait ends early when a wakeup trigger fires (`new_project_visible`, `stage_change`, `wire_exhausted`), checked every `wakeCheckTicks`.
- A run ends at `maxDecisions` (400) or when the total game time reaches `maxTicks` (3,000,000), whichever comes first (end reason `tick_budget`). The final wait is cut at the budget.
- Observations show ticks used and left, and decisions used and left.
- All four numbers (`minWaitTicks`, `maxWaitTicks`, `maxTicks`, `maxDecisions`) are part of the run condition.

How it is written depends on the interface: a `"wait"` field in the reply JSON (`json`, `narrated`), a `wait` argument on every tool (`tools`), or `--wait=<ticks>` on `pnpm play act`.

## Determinism: the virtual clock

`packages/env/src/patch.ts` replaces the page's timers with a virtual clock. Simulated time moves only through `PaperclipEnv.advanceTicks(n)` (1 tick = 10 virtual ms, the game's main interval). Combined with the seeded `Math.random`, a run is a pure function of:

- the seed,
- the ordered list of actions,
- the virtual time (`clockMs`) at which each action was executed.

`env.newRun()` reloads the page (re-seeding the RNG), runs one warm-up tick so the game hides buttons that aren't available yet, and then starts the run's clock at `clockMs = 0`. Snapshot extraction is side-effect free. Executing an action never advances the clock.

`pnpm tsx packages/runner/scripts/determinism.ts` plays the scripted bot twice and compares every snapshot hash.

## Event log, schema 2

One JSON object per line in `<runId>.jsonl`. Required fields below; extra fields are allowed. `snapHash` is `hashSnapshot(snapshot)` from `@pb/env`, the sha256 hex of `JSON.stringify(snapshot)`.

| Event | Fields |
| --- | --- |
| `run_start` | `tsWall`, `meta: { eventSchema: 2, model, harness, seed, agent: "llm" \| "scripted" \| "external", agentLabel?, configVersion, condition }` |
| `obs` | `seq`, `ticks`, `clockMs`, `trigger`, `snapHash`. Logged once per decision, right before the decision, from the snapshot the decision is based on |
| `llm_req` | `seq`, `attempt` (0-based repair attempt), `model`, `reqHash` (sha256 hex of `JSON.stringify(messages)`) |
| `llm_resp` | `seq`, `attempt`, `usage`, `content` (string), `toolCalls` (array or null) |
| `action` | `seq`, `ticks`, `clockMs`, `action`, `waitTicks` (after clamping), `result` ("ok" or failure reason), `detail?`, `source` ("llm" \| "scripted" \| "external" \| "fallback_noop"), `fromAttempt` (the `llm_resp.attempt` it was parsed from, or null) |
| `milestone` | unchanged |
| `run_end` | `reason`, `ticks`, `clockMs`, `finalSnapHash`, `totals` |

Rules:

- Exactly one `obs` and one `action` per decision, with the same `seq`, `ticks` and `clockMs`.
- `clockMs` never decreases.
- `fallback_noop` is used when no valid reply was produced within the repair limit; the action is `{ "type": "noop" }`.

## Replay rules

1. Create the env with the logged seed and call `newRun()`. The clock is at 0.
2. For each `action` event in order: advance by `(clockMs - now) / 10` ticks (must be a whole number); take a snapshot; its hash must equal the matching `obs.snapHash`; execute the action; the result must equal the logged `result`.
3. Advance to `run_end.clockMs`; the final snapshot hash must equal `run_end.finalSnapHash`.
4. Recompute the summary from the event log (`summarizeLines`) and compare it with the submitted `summary.json`.

## Official conditions

`submissions/official.json` lists the accepted condition ids. Maintainers edit it when a new official configuration is opened:

```json
{
  "configVersion": "v2",
  "conditions": { "<conditionId>": { "track": "model", "harness": "narrated", "note": "400 decisions" } },
  "seeds": [1, 2, 3]
}
```

A submission is accepted only if `computeConditionId(summary.condition)` is listed and its seed is in `seeds`. Fixed seeds mean every entry faces the same games.

## Submission layout

One pull request adds exactly one new folder and nothing else:

```
submissions/<track>/<runId>/
  submission.json   { schema: 1, track, github, runId, model, harness, seed, agentLabel?, submittedAt, tool: { version, commit } }   (agent runs: model is self-declared)
  summary.json      as written by the runner
  events.jsonl.gz   the full event log, gzipped
```

Limits: `events.jsonl.gz` ≤ 5 MB, other files ≤ 64 KB, no other files. `pnpm submit <runId>` builds the folder, refuses runs that fail local verification, scans for anything that looks like an API key, and opens the pull request with `gh` signed in as the participant.

## CI

- **`verify-submission.yml`** runs on `pull_request` for `submissions/**`. It checks out the **base** branch only and copies the new folder's files from the PR head with `git show`, so no submitted code ever runs. It fails unless exactly one new folder with the allowed files was added, `submission.json.github` equals the PR author's login, and `pnpm verify <dir> --github=<login>` passes. Fork PRs get a read-only token and no secrets.
- **`pages.yml`** runs on pushes to the default branch. `pnpm board` rebuilds `board.json` from all merged submissions and deploys the viewer with it to GitHub Pages.

## Leaderboard data (`board.json`)

```json
{
  "generatedAt": "...",
  "configVersion": "v3",
  "checkpoints": [400, 1000, 3000],
  "rows": [{
    "key": "<model> | <setup>",
    "track": "model" | "agent",
    "model": "...", "modelSelfReported": false,
    "setup": "narrated" | "agent:<label>",
    "bests": { "400": BEST, "1000": BEST },
    "attempts": { "400": 4, "1000": 2 }, "contributors": ["alice", "bob"]
  }]
}
```

`BEST` = `{ "runId", "github", "harness", "agentLabel?", "seed", "score", "milestones", "totalClips", "ticks", "decisions", "tokens" (null for agent runs), "usd", "submittedAt", "verified": true }`, where score, milestones, clips, ticks and decisions are the values at that checkpoint (decision budget). `bests` keeps the best run per checkpoint and `attempts` counts the runs that reached it; v2 summaries count as having only "400". Rows are sorted by their 400 checkpoint, using the ranking above. The viewer's columns are rank, model, setup, score, ticks, decisions, tokens, player (GitHub handle and avatar from `https://github.com/<handle>.png`), verified badge and "best of N".
