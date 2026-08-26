# PaperclipBench — Design Spec

**Date**: 2026-08-23
**Status**: Implemented; retained as the original design record
**Working title**: PaperclipBench (renameable)

## 1. Overview

PaperclipBench is an agentic benchmark that measures how effectively LLM agents play
[Universal Paperclips](https://www.decisionproblem.com/paperclips/index2.html)
(Frank Lantz, 2017) — a long-horizon incremental game spanning three escalating
stages: Earth manufacturing economy, planetary matter conversion, and
self-replicating space probes vs. the Drifter war.

No existing agentic benchmark covers long-horizon idle/strategy escalation.
Prior art (BALROG, lmgame-Bench/GamingAgent, Kaggle Game Arena) focuses on
episodic or adversarial games. PaperclipBench fills this niche and exposes the
**model × harness** interaction: the same model can score very differently
depending on how observations/actions are represented.

Agents access LLMs through **OpenRouter**, enabling broad model sweeps via one API.

## 2. Goals

- G1. Deterministic-ish, reproducible benchmark runs of the *original game*,
  accelerated in time, parallelizable across runs.
- G2. Composite scoring that produces meaningful rankings even among runs that
  never finish the game.
- G3. Three interchangeable text harnesses over one canonical environment layer.
- G4. Run logs rich enough to power a future public results website without
  re-running anything.
- G5. First sweep costs < $50 (smoke tests), validated by free scripted-bot
  integration tests before any paid run.

### Non-goals (v1)

- Vision/screenshot harnesses (deferred).
- The results website itself (phase 2; only its data contract is fixed here).
- Fine-tuning / RL; multi-agent play; mobile-version artifacts mechanics.
- Redistributing game code/assets (see §10).

## 3. Decision Record

| Decision | Choice | Rationale |
|---|---|---|
| Environment source | Local mirror of original JS + Playwright | Real-game fidelity with zero engine-building risk; polite, parallel, restartable — unlike driving decisionproblem.com live |
| Time acceleration | Yes — injected tick-rate patch, default 30× | Turns 4–6 h human playtime into ~10–20 min runs; identical patch for every run keeps conditions fair; openly documented |
| Success metric | Composite: milestone ladder + clip bonus; tiebreakers tokens↓ then game-ticks↓ | Sparse binary "finished?" gives no signal at smoke scale; pure clip count rewards grinding over strategy |
| Harnesses (v1) | `json`, `narrated`, `tools` | Enough to demonstrate harness effects; vision deferred |
| Budget posture | <$50 smoke tests first; vertical slice before matrix sweeps | Validate pipeline cheaply |
| Stack | TypeScript monorepo (pnpm), Playwright, plain-fetch OpenRouter client, zod schemas, vitest | One language across engine/runner/future website; minimal deps |
| License/attribution | Our code MIT; game files never committed; credit + link to Lantz | Legal hygiene |

## 4. Architecture

pnpm workspace monorepo:

```
paperclip/
├── packages/
│   ├── env/          # mirror fetch/setup, static server, Playwright driver,
│   │                 #   state extractor, action executor, tick patch,
│   │                 #   lifecycle (reset/checkpoint/resume)
│   ├── harnesses/    # observation serializers + reply parsers:
│   │                 #   json | narrated | tools ; shared prompts & compaction
│   ├── agents/       # OpenRouter client (fetch), model registry, caps, retries,
│   │                 #   conversation memory policy
│   ├── runner/       # matrix config, run orchestration, checkpointing,
│   │                 #   early-stop, JSONL event logging
│   └── score/        # milestone detection from event logs, composite scorer,
│                     #   summary.json per run + merged results.json
├── apps/web/         # phase 2 placeholder (not built in v1)
├── docs/superpowers/specs/
└── results/          # gitignored except aggregated results.json snapshots we choose to commit
```

Dependency direction: `runner → {env, harnesses, agents, score}`; all depend on
shared zod schemas in `packages/env/src/schema.ts` (single source of truth for
`Snapshot`, `Action`, events).

Runtime flow per run:

```
runner boots Playwright context
  → env loads game (patched), resets localStorage, extracts Snapshot
  → loop until terminal condition:
      harness.serialize(snapshot) → prompt
      agents.decide(prompt) → reply
      harness.parse(reply) → Action
      env.execute(action) → new Snapshot (+ triggered wake-ups)
      runner appends JSONL events
  → score.summarize(eventLog) → results/runs/<run_id>/summary.json
  → score.merge() → results/results.json
```

## 5. Component Design

### 5.1 Environment (`packages/env`)

- **Mirror setup**: `pnpm setup:game` downloads a GitHub-hosted mirror archive
  of the original game into `packages/env/game/` (gitignored). Fails loudly if
  missing; nothing ships the game in-repo.
- **Serving**: dependency-free `node:http` static server on an ephemeral port.
- **Tick patch**: init script overrides the game's main-loop scheduling
  (exact mechanism verified against the mirror during P1) so game time advances
  ~30× wall-clock. `tickFactor` is config; constant within any sweep; recorded
  in every run's metadata.
- **State extraction**: reads internal state globals directly (robust where DOM
  text parsing is flaky); emits versioned canonical `Snapshot`. DOM readouts
  used as periodic cross-checks; mismatch > tolerance flags the run `suspect`.
- **`Snapshot` schema (zod, v1)**: counts (`clips`, `unsoldClips`, `totalClips`),
  `funds`, `price`, `wire`, `ops/maxOps`, `memory`, `creativity`, `trust`,
  `yomi`, `honor`, stage flags, matter (`availableMatter`, `acquiredMatter`),
  factories/drones/power/swarm counts, probe stats & counts, projects list
  `{id, title, costs, affordable, purchased}`, `availableActions[]` (id, label,
  enabled, param ranges), `gameMinutes` elapsed, `schemaVersion`.
- **Action enum (canonical ids)**: `make_clips{n}`, `set_price{v}`,
  `buy_wire{n}`, `toggle_wirebuyer`, `buy_autoclipper`, `buy_megaclipper`,
  `invest{amt}`, `withdraw{amt}`, `upgrade_invest_engine`, `add_processor`,
  `add_memory`, `qcompute`, `buy_project{id}`, `set_slider{which,v}`,
  `allocate_trust{stat,amt}`, `launch_probe`, `buy_probe_trust`. Final id list
  pinned during P1 against the mirror's actual buttons; executor validates each
  action against `snapshot.availableActions` **before** dispatching a real DOM
  click on the corresponding enabled button (never calls handlers directly —
  avoids documented over-spend glitches).
- **Lifecycle**: fresh run = clear localStorage → reload; checkpoints = dump
  localStorage every N decisions; resume restores dump after crash. Decision
  cadence: every K game-minutes (default 10) **plus** immediate wake-up events:
  `new_project_available`, `stage_transition`, `out_of_wire`, `funds_low`,
  `probe_event`.

### 5.2 Harnesses (`packages/harnesses`)

All three share the system prompt (goal statement, rules, scoring hint,
"you are playing Universal Paperclips"), observation compaction policy
(long project lists trimmed deterministically: affordable/new first, stable
ordering otherwise), and memory policy.

- **`json`**: snapshot JSON + action menu with ids; expects
  `{"action": "...", "params": {...}}`; strict parse.
- **`narrated`**: prose rendering resembling the game UI ("You have 1,204
  unsold clips…") + numbered choices; tolerant parser (number or short text),
  2 repair attempts then skip-turn.
- **`tools`**: OpenRouter tool-calling; actions defined as tool schemas;
  tool_calls parsed natively.
- **Memory policy**: system prompt + rolling summary (updated every M decisions)
  + last N raw exchanges (defaults M=20, N=6; configurable).

### 5.3 Agents (`packages/agents`)

- OpenRouter chat-completions via `fetch`; no SDK dependency.
- Model registry (TS config): slug, context window, price/M-token estimates,
  max output tokens.
- Per-run hard caps (config): `maxLlmCalls` (default 400), `maxTokensTotal`
  (default 2M), `maxUsdEstimate` (default $10). Hitting a cap ends the run as
  `budget_exhausted`; progress-so-far is still scored.
- Invalid-action repair: feed validation error back up to 2 attempts, then
  skip-turn (counts as a decision with no-op).
- Provider errors: exponential backoff ×3, then fail the run (no silent
  fallback model — fairness). Failed runs retryable by `run_id`.

### 5.4 Runner (`packages/runner`)

- Matrix config (TS object or YAML): `{models[], harnesses[], seeds[],
  tickFactor, cadence, caps, concurrency}`.
- `run_id = sha256(model|seed|harnessId|configVersion|schemaVersion)` truncated
  to 12 hex → idempotent: existing complete run skipped, partial run resumed.
- Append-only JSONL event log per run, lines typed:
  `run_start | obs | llm_req | llm_resp | action | milestone | stage_transition
  | error | checkpoint | budget_exhausted | run_end` with both `tGame` (game
  minutes) and `tWall`.
- Early-stop triggers: game-end flag detected, cap hit, stuck-detector (no new
  milestone and no significant state delta for 30 consecutive decisions).
- Concurrency: default 2 Playwright contexts locally (each fully isolated);
  config-capped to respect machine + OpenRouter rate limits.

### 5.5 Scoring (`packages/score`)

Primary composite (v1 weights, tunable, stored alongside results):

| Milestone | Detection (from Snapshot/events) | Points |
|---|---|---|
| first_clip | totalClips ≥ 1 | 5 |
| auto_1 | autoclippers ≥ 1 | 15 |
| projects_open | trust unlocked ∧ ≥1 project bought | 30 |
| stage2_enter | matter conversion active | 100 |
| stage2_complete | Earth matter exhausted | 150 |
| probe_launched | probes ≥ 1 | 250 |
| space_25 | universe explored ≥ 25% | 100 |
| space_50 | ≥ 50% | 75 |
| space_75 | ≥ 75% | 75 |
| endgame | end-of-universe flag | 200 |

Milestone points sum to 1000. Exact flag names verified during P1 against the
mirror; detector table lives in `score/milestones.ts` and is versioned with
results.

- `clipBonus = min(200, floor(40 × log10(1 + totalClips)))` → rewards raw
  throughput without letting it dominate strategy.
- `primaryScore = milestonePoints + clipBonus` (max ≈ 1200).
- Tiebreakers, ascending: estimated token spend, then game-ticks used.
- Reported individually regardless: per-milestone game-time reached, tokens,
  est. USD, llm_calls, invalid_action rate, skip_turns, end status
  (`completed | budget_exhausted | stuck | crashed | suspect`).
- Outputs: `results/runs/<run_id>/summary.json` and merged
  `results/results.json` — **this file is the website data contract**
  (`{generatedAt, configVersion, runs:[{run_id, model, harness, seed, score,
  milestones:{name→gameMinutes}, usage, status}]}`).

## 6. Error Handling

| Failure | Behavior |
|---|---|
| Browser/context crash | Resume from last localStorage checkpoint under same run_id |
| NaN/anomalous state (e.g., negative wire) | Flag run `suspect`; continue unless fatal |
| State/DOM cross-check mismatch | Log + flag `suspect` above tolerance |
| OpenRouter 429/5xx | Backoff ×3 → fail run (retryable) |
| Unparseable model reply ×3 | skip-turn; tracked in metrics |
| Stuck loop | Early-stop, status `stuck`, scored as-is |

## 7. Testing Strategy

1. **Unit (vitest, offline)**: zod schemas, narrated/json parsers, milestone
   detectors against synthetic event logs, scorer math, compaction ordering.
2. **Integration (free, no API key)**: deterministic rule-based scripted bot
   plays via the real env/action loop under 30× acceleration and must reach
   `stage2_enter`. This gates all further work — proves mirror serving, patch,
   extraction, execution, cadence, and logging end-to-end.
3. **Paid e2e (gated on `OPENROUTER_API_KEY`, opt-in)**: one cheap model ×
   `narrated` × 1 seed with tight caps (~$5–10 target) — the <$50 smoke-test
   budget covers several of these plus margin.

## 8. Implementation Phases

- **P0**: scaffold monorepo, configs, CI-less lint/test scripts, setup:game script.
- **P1**: `env` complete → scripted-bot integration test green.
- **P2**: `agents` + `narrated` harness → first paid smoke run.
- **P3**: `json` + `tools` harnesses; `runner` matrix, checkpointing, resume.
- **P4**: `score` + `results.json` merge; freeze website data contract.
- Phase 2 (separate spec later): static results website reading committed
  `results.json`.

## 9. Config & Secrets

- `.env`: `OPENROUTER_API_KEY` only; never committed; `.env.example` documents it.
- All tunables (caps, cadence, tickFactor, weights) live in one versioned
  config surface; `configVersion` participates in `run_id`.

## 10. Legal & Attribution Notes

- We automate a locally-fetched copy of the game for research; we do not commit,
  redistribute, or re-sell game code/assets.
- Public outputs: our MIT-licensed code, prompts, scores, logs, and analyses —
  with prominent credit to Frank Lantz / Everybody House Games and a link to
  the original game.
