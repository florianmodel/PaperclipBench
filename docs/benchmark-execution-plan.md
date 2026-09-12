# Benchmark execution plan

This is an operator handoff for running PaperclipBench with a less capable agent. It is an instruction-only plan: run each command only after the preceding gate passes. Do not start background jobs, delegate subagents, or launch an unsupervised model sweep.

The operator must have an approved model/provider/harness/seed matrix and an external spending allowance before making any paid provider call. Provider prices are estimates, and gateways that report zero cost can still consume credits. If the allowance, API key, model, provider, or harness is unclear, stop and obtain approval.

## 1. Prepare a clean checkout

Run from the repository root. Set concrete values before using commands containing variables; never paste angle-bracket placeholders into a shell.

```bash
export RUN_STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
export BENCH_ROOT="$PWD/results/operator-$RUN_STAMP"
test ! -e "$BENCH_ROOT"
: "${MODEL_SLUG:?Set MODEL_SLUG to the approved model slug before continuing}"
: "${PROVIDER:?Set PROVIDER to openrouter or opencode before continuing}"
: "${HARNESS:?Set HARNESS to narrated, json, or tools before continuing}"
: "${SEED:?Set SEED to an approved positive integer before continuing}"
: "${MAX_DECISIONS:?Set MAX_DECISIONS to the approved decision limit before continuing}"
mkdir -p "$BENCH_ROOT"
git status --short
git rev-parse HEAD
node --version
pnpm --version
python3 --version
pnpm install --frozen-lockfile
```

Record the commit, approved local diff if any, Node/pnpm/Python versions, model matrix, spending allowance, and wall-time limits in run notes. Use Node >=22 and the package.json-pinned pnpm version. Success requires the expected checkout and a successful frozen-lockfile install. Stop if the worktree contains unexplained changes, the lockfile is modified, or installation fails.

Preserve the existing `.env`. Do not overwrite it or print its contents. If it is absent, copy `.env.example` to `.env` and add the approved provider key without committing it:

```bash
test -f .env || cp .env.example .env
```

## 2. Install and verify the game mirror

Fetch the game once, then install the required browser:

```bash
pnpm setup:game
pnpm -C packages/env exec playwright install chromium
test -s packages/env/game/REVISION
cat packages/env/game/REVISION
```

Record the displayed revision in the run notes and compare it with `GAME_REVISION` in `packages/env/src/internals.ts` (currently `d1e9177d02f7460363ebc7d28fe133228db18ed5`). Stop if fetching fails, the revision is empty or unexpected, or browser installation fails. Never substitute a different game build.

## 3. Run repository checks

Run the static and unit checks before any model call:

```bash
pnpm typecheck
pnpm test
python3 packages/runner/tests/test_timeout.py
```

All three commands must pass. The normal test command intentionally excludes the integration test. This fix verification has not executed benchmark, smoke, or end-to-end runs.

## 4. Prove the environment separately

Use a fresh result root for the scripted pipeline so it cannot contaminate model results:

```bash
export SCRIPTED_ROOT="$PWD/results/operator-$RUN_STAMP-scripted"
mkdir -p "$SCRIPTED_ROOT"
pnpm bench --agent=scripted --model=scripted --harness=narrated --max=150 --results="$SCRIPTED_ROOT"
```

The command must exit successfully and produce the expected scripted summary. Inspect the run directory and condition provenance. Stop if it crashes, produces no summary, or records incomplete/invalid provenance.

Then run the explicit stage-2 integration gate:

```bash
pnpm exec vitest run packages/runner/tests/scripted-bot.test.ts
```

This gate currently proves stage-2 entry; it is not full-game validation. A failure stops all paid runs.

## 5. Run one paid canary

Before this step, verify that the provider and harness values are approved. The runner loads the preserved `.env` without printing secrets; a missing key must stop before any paid call:

```bash
test "$PROVIDER" = openrouter -o "$PROVIDER" = opencode
test "$HARNESS" = narrated -o "$HARNESS" = json -o "$HARNESS" = tools
```

Use a new canary root. Keep the canary deliberately small and use the exact harness, provider, and timing settings approved for the matrix:

```bash
export CANARY_ROOT="$PWD/results/operator-$RUN_STAMP-canary"
mkdir -p "$CANARY_ROOT"
python3 packages/runner/scripts/with-timeout.py 900 pnpm bench --model="$MODEL_SLUG" --provider="$PROVIDER" --harness="$HARNESS" --seeds=1 --max=40 --results="$CANARY_ROOT"
```

The canary must exit successfully, contain exactly one completed or explicitly classified terminal run, and include a valid condition with the expected game revision, caps, effective environment, agent/harness, and frozen timing policy. Stop on provider errors, retries that exceed the allowance, missing provenance, duplicate run IDs, or a nonzero exit.

Aggregate only the canary cohort:

```bash
pnpm --filter @pb/score aggregate --results="$CANARY_ROOT" --configVersion="v1"
```

Inspect `"$CANARY_ROOT/results.json"`. It must contain exactly one run, a single `conditionId`, and zero `excluded.invalid`, `excluded.legacy`, and `excluded.mismatched` counts. If the project configuration uses another config version, pass that exact value.

## 6. Run the approved matrix sequentially

Run each approved `{model, provider, harness, seed}` entry sequentially with the same `max`, caps, game revision, and timing policy. Give every matrix or condition cohort a fresh result root. Do not mix smoke, scripted, canary, or different harness/configuration outputs in one root.

For each concrete entry, use a bounded command such as:

```bash
python3 packages/runner/scripts/with-timeout.py 1800 pnpm bench --model="$MODEL_SLUG" --provider="$PROVIDER" --harness="$HARNESS" --seeds="$SEED" --max="$MAX_DECISIONS" --results="$BENCH_ROOT"
```

After each entry, check the exit status and inspect `runs/*/summary.json`. Stop immediately on a crash, timeout, budget anomaly, missing or malformed summary, duplicate run ID, unexpected condition fields, or a provider charge outside the approved allowance. Do not silently retry a failed paid run; record the failure and obtain direction. The runner refuses automatic resume of interrupted, crashed, or invalid run directories. Keep the original artifacts: any approved retry must use a new results root and include previous spending in the allowance. A cached completed run is not a new replicate.

## 7. Aggregate and validate the final artifact

Use an explicit config selector, and use `--conditionId` when the root contains more than one compatible-looking cohort:

```bash
pnpm --filter @pb/score aggregate --results="$BENCH_ROOT" --configVersion="v1"
```

If aggregation refuses mixed condition cohorts, stop and select the intended SHA-256 condition ID explicitly after inspecting summaries. Never delete or relabel runs to make aggregation pass. Legacy or malformed summaries must remain excluded and reported in `results.json`.

The final artifact is acceptable only when the number of runs equals the approved matrix count, every run ID is unique, every included summary has the same selected condition identity, every requested seed/model/harness is present exactly once, and the excluded counts are understood. Preserve the JSONL logs and summaries beside `results.json` for review.

Do not publish, upload, or share results until the operator has reviewed the artifact and received approval for that external action.
