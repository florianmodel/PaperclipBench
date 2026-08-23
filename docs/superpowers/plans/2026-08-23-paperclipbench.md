# PaperclipBench Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a benchmark harness where LLM agents (via OpenRouter) play the original Universal Paperclips game locally under controlled time acceleration, scored by a milestone-ladder composite.

**Architecture:** TypeScript pnpm monorepo. `env` drives the vanilla game (GitHub mirror fetched at setup, served locally, tick-rate patched ~20x) via Playwright; three interchangeable text harnesses serialize observations; `runner` orchestrates `{model x harness x seed}` matrices with resumable JSONL logging; `score` reduces event logs to rankings. Website (phase 2) consumes `results/results.json`.

**Tech Stack:** TypeScript (ESM, strict), pnpm workspaces, Playwright (chromium), zod, vitest, tsx, plain-fetch OpenRouter client. No other runtime deps.

**Verified game internals (jgmize/paperclips `docs/` mirror, checked 2026-08-23):**
- Main loop: `window.setInterval(fn, 100)` — `ticks++`, `milestoneCheck()`, `buttonUpdate()`, `manageProjects()`. Slow loop also 100ms: wire pricing, sales (`Math.random() < demand/100` per tick), autosave every 250 iterations. Sales randomness is **per-tick**, so interval scaling preserves game-time semantics exactly.
- State globals: `clips, unusedClips, unsoldClips, clipsSold, funds, margin, wire, wireCost, standardOps, processors, memory, creativity, trust, nextTrust, maxTrust, yomi, honor, humanFlag, spaceFlag, battleFlag, swarmStatus, availableMatter, acquiredMatter, foundMatter, totalMatter, probeCount, probesLostHaz, probesLostDrift, probesLostCombat, probeSpeed, probeNav, probeRep, probeHaz, probeFac, probeHarv, probeWire, probeCombat, probeTrust, factoryLevel, harvesterLevel, wireDroneLevel, ticks`.
- Universe explored % = `100/(totalMatter/foundMatter)`.
- Projects: array of `{id: "projectButtonN", title, priceTag, description, trigger(), cost(), flag, effect}`; active ones render as DOM buttons `#projectButtonN`; `flag===1` ⇒ purchased.
- All panel actions are real `<button onclick="fnName(...)">` elements (full inventory confirmed; disabled state managed by `buttonUpdate()`). Cheats exist as buttons too — our executor whitelist never maps them.
- Saves: localStorage keys `saveGame, saveProjectsUses, saveProjectsFlags, saveProjectsActive, saveStratsActive` (+`savePrestige`). Loaded on boot if present.
- Timer clamp note: browsers clamp timers below ~4ms; default `tickFactor=20` keeps scaled delays >= 5ms.

---

## File Structure

```
package.json                  root scripts + devDeps
pnpm-workspace.yaml
tsconfig.base.json
.gitignore  .env.example  LICENSE  README.md
packages/env/
  scripts/fetch-game.ts       downloads mirror -> game/
  game/                       gitignored, fetched
  src/schema.ts               ALL zod schemas + types (single source of truth)
  src/config.ts               defaults + EnvConfig
  src/internals.ts            canonical action <-> DOM mapping tables
  src/server.ts               static server
  src/patch.ts                tick-rate patch init script
  src/extractor.ts            page.evaluate -> Snapshot ; DOM action scan
  src/actions.ts              validate + execute Action
  src/lifecycle.ts            reset / checkpoint / restore
  src/driver.ts               PaperclipEnv facade
  src/index.ts
  tests/mapping.test.ts       pure tests (no browser)
  tests/server.test.ts
  tests/scripted-bot.test.ts  INTEGRATION GATE (browser)
packages/harnesses/
  src/types.ts  src/shared.ts  src/memory.ts  src/narrated.ts  src/json.ts  src/tools.ts  src/index.ts
  tests/{narrated,json,memory}.test.ts
packages/agents/
  src/registry.ts  src/caps.ts  src/openrouter.ts  src/index.ts
  tests/openrouter.test.ts    mocked fetch, no network
packages/runner/
  src/runid.ts  src/events.ts  src/earlystop.ts  src/bots/scripted.ts  src/runner.ts  src/cli.ts  src/config.ts
  tests/{runid,earlystop,events}.test.ts
packages/score/
  src/milestones.ts  src/score.ts  src/aggregate.ts  src/index.ts
  tests/{milestones,score}.test.ts
results/                      run artifacts (gitignored except results.json snapshots)
```

---

### Task 1: Scaffold monorepo

**Files:** Create root configs + 5 package skeletons + LICENSE/README/.env.example/.gitignore.

- [ ] **Step 1: Root files**

`package.json`:
```json
{
  "name": "paperclipbench",
  "private": true,
  "type": "module",
  "engines": { "node": ">=20" },
  "scripts": {
    "setup:game": "tsx packages/env/scripts/fetch-game.ts",
    "test": "vitest run",
    "typecheck": "tsc -p tsconfig.base.json --noEmit"
  },
  "devDependencies": {
    "tsx": "^4.19.0",
    "typescript": "^5.5.0",
    "vitest": "^2.0.0",
    "zod": "^3.23.8",
    "@types/node": "^20.14.0"
  }
}
```

`pnpm-workspace.yaml`:
```yaml
packages:
  - "packages/*"
  - "apps/*"
```

`tsconfig.base.json`:
```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "strict": true,
    "skipLibCheck": true,
    "esModuleInterop": true,
    "resolveJsonModule": true,
    "noUncheckedIndexedAccess": true,
    "types": ["node"]
  },
  "include": ["packages/*/src/**/*.ts", "packages/*/tests/**/*.ts", "packages/*/scripts/**/*.ts", "apps/*/src/**/*.ts"]
}
```

`.gitignore`:
```
node_modules/
packages/env/game/
results/
.env
dist/
```

`.env.example`:
```
OPENROUTER_API_KEY=
```

`LICENSE`: MIT text, copyright 2026 Florian Model.
`README.md`:
```markdown
# PaperclipBench
Benchmark: how fast can an LLM agent beat Universal Paperclips?
Attribution: Universal Paperclips by Frank Lantz (Everybody House Games). This repo automates a privately-fetched copy for research; game code/assets are not redistributed.
## Setup
pnpm i && pnpm setup:game && pnpm exec playwright install chromium
cp .env.example .env   # add OPENROUTER_API_KEY for paid runs
```

- [ ] **Step 2: Package skeletons**

Each package gets `package.json` (name `@pb/<pkg>`, `"type":"module"`, `"main":"src/index.ts"`) with workspace deps: env deps `{"playwright":"^1.45.0","zod":"^3.23.8"}`; harnesses deps `{"@pb/env":"workspace:*","zod":"^3.23.8"}`; agents deps `{"@pb/env":"workspace:*","zod":"^3.23.8"}`; runner deps `{"@pb/env":"workspace:*","@pb/harnesses":"workspace:*","@pb/agents":"workspace:*","@pb/score":"workspace:*"}`; score deps `{"@pb/env":"workspace:*"}`. Create empty `src/index.ts` (`export {};`) and one trivial test each, e.g. `packages/score/tests/scaffold.test.ts`:
```ts
import { describe, it, expect } from "vitest";
describe("scaffold", () => { it("runs", () => expect(true).toBe(true)); });
```
Also `mkdir -p apps/web && touch apps/web/.gitkeep`.

- [ ] **Step 3: Install and verify**

Run: `pnpm install && pnpm test`
Expected: 5 passing scaffold tests, exit 0.

- [ ] **Step 4: Commit**

```bash
git add -A && git commit -m "chore: scaffold paperclipbench monorepo"
```

---

### Task 2: Game mirror fetch script

**Files:** Create `packages/env/scripts/fetch-game.ts`.

- [ ] **Step 1: Write the script**

```ts
import { mkdirSync, existsSync, rmSync } from "node:fs";
import { rename } from "node:fs/promises";
import path from "node:path";
import { execFileSync } from "node:child_process";

const ROOT = path.resolve(import.meta.dirname, "../..");
const DEST = path.join(ROOT, "game");
const TMP = path.join(ROOT, ".fetch-tmp");

if (existsSync(DEST)) {
  console.log("game/ already present; delete it to re-fetch.");
  process.exit(0);
}
mkdirSync(TMP, { recursive: true });
execFileSync("curl", ["-sL", "-o", `${TMP}/mirror.zip`, "https://github.com/jgmize/paperclips/archive/refs/heads/master.zip"], { stdio: "inherit", cwd: TMP });
execFileSync("unzip", ["-qo", "mirror.zip"], { cwd: TMP });
const docs = path.join(TMP, "paperclips-master", "docs");
const required = ["index.html", "index2.html", "main.js", "globals.js", "projects.js", "combat.js"];
for (const f of required) {
  if (!existsSync(path.join(docs, f))) throw new Error(`mirror missing ${f}`);
}
renameSyncSafe();
function renameSyncSafe() {
  mkdirSync(DEST, { recursive: true });
  for (const f of ["index.html", "index2.html", "main.js", "globals.js", "projects.js", "combat.js", "interface.css", "titlescreen.css", "title.png"]) {
    try { rename(path.join(docs, f), path.join(DEST, f)); } catch { /* optional */ }
  }
}
rmSync(TMP, { recursive: true, force: true });
console.log(`game mirror installed at ${DEST}`);
```

Note: `import.meta.dirname` requires Node >= 21.2 / tsx latest; if unavailable replace with `fileURLToPath(new URL("..", import.meta.url))`.

- [ ] **Step 2: Run it**

Run: `pnpm setup:game`
Expected: ends with `game mirror installed at .../packages/env/game`; `ls packages/env/game` shows `index2.html main.js globals.js projects.js combat.js`.

Run: `git status --porcelain packages/env/game`
Expected: empty (gitignored).

- [ ] **Step 3: Commit**

```bash
git add -A && git commit -m "feat(env): fetch vanilla game mirror script"
```

---

### Task 3: Zod schemas + config (single source of truth)

**Files:** Create `packages/env/src/schema.ts`, `packages/env/src/config.ts`, test `packages/env/tests/mapping.test.ts` (schema part).

- [ ] **Step 1: Write failing schema round-trip test**

Append to `packages/env/tests/mapping.test.ts`:
```ts
import { describe, it, expect } from "vitest";
import { SnapshotSchema, ActionSchema, type Snapshot } from "../src/schema.js";

const snap: Snapshot = {
  schemaVersion: 1,
  ticks: 1234,
  clips: 10, totalClips: 10, unsoldClips: 4, clipsSold: 6,
  funds: 12.5, margin: 0.25, wire: 990, wireCost: 20,
  ops: 1000, processors: 1, memory: 1, creativity: 0,
  trust: 2, nextTrust: 3000, maxTrust: 20, yomi: 0, honor: 0,
  flags: { humanFlag: 1, spaceFlag: 0, battleFlag: 0, swarmStatus: 7 },
  matter: { available: 6e27, acquired: 0 },
  buildings: { clipmakerLevel: 1, megaClipperLevel: 0, factoryLevel: 0, harvesterLevel: 0, wireDroneLevel: 0, farmLevel: 0, batteryLevel: 0 },
  probes: { count: 0, lostHazards: 0, lostDrift: 0, lostCombat: 0, speed: 1, nav: 1, rep: 1, haz: 1, fac: 1, harv: 1, wire: 1, combat: 1, probeTrust: 0, probeTrustUsed: 0 },
  exploredPct: 0,
  projects: [{ id: "projectButton1", title: "Improved AutoClippers", tag: "(750 ops)", affordable: false, purchased: false }],
  actions: [{ id: "make_clips", label: "Make Paperclip", enabled: true }],
};
describe("schema", () => {
  it("round-trips a snapshot", () => {
    const parsed = SnapshotSchema.parse(JSON.parse(JSON.stringify(snap)));
    expect(parsed.ticks).toBe(1234);
  });
  it("rejects unknown action types", () => {
    expect(ActionSchema.safeParse({ type: "nuke_everything" }).success).toBe(false);
  });
});
```

Run: `pnpm vitest run packages/env/tests/mapping.test.ts`
Expected: FAIL — cannot resolve `../src/schema.js`.

- [ ] **Step 2: Implement schema.ts**

```ts
import { z } from "zod";

export const PROBE_STATS = ["speed", "nav", "rep", "haz", "fac", "harv", "wire", "combat"] as const;
export type ProbeStat = (typeof PROBE_STATS)[number];

const num = z.number().finite();

export const AvailableActionSchema = z.object({
  id: z.string(),
  label: z.string(),
  enabled: z.boolean(),
});
export type AvailableAction = z.infer<typeof AvailableActionSchema>;

export const ProjectObsSchema = z.object({
  id: z.string(),
  title: z.string(),
  tag: z.string(),
  affordable: z.boolean(),
  purchased: z.boolean(),
});
export type ProjectObs = z.infer<typeof ProjectObsSchema>;

export const SnapshotSchema = z.object({
  schemaVersion: z.literal(1),
  ticks: num,
  clips: num, totalClips: num, unsoldClips: num, clipsSold: num,
  funds: num, margin: num, wire: num, wireCost: num,
  ops: num, processors: num, memory: num, creativity: num,
  trust: num, nextTrust: num, maxTrust: num, yomi: num, honor: num,
  flags: z.object({ humanFlag: num, spaceFlag: num, battleFlag: num, swarmStatus: num }),
  matter: z.object({ available: num, acquired: num }),
  buildings: z.object({
    clipmakerLevel: num, megaClipperLevel: num, factoryLevel: num,
    harvesterLevel: num, wireDroneLevel: num, farmLevel: num, batteryLevel: num,
  }),
  probes: z.object({
    count: num, lostHazards: num, lostDrift: num, lostCombat: num,
    speed: num, nav: num, rep: num, haz: num, fac: num, harv: num, wire: num, combat: num,
    probeTrust: num, probeTrustUsed: num,
  }),
  exploredPct: num,
  projects: z.array(ProjectObsSchema),
  actions: z.array(AvailableActionSchema),
});
export type Snapshot = z.infer<typeof SnapshotSchema>;

const ProbeStatSchema = z.enum(PROBE_STATS);

export const ActionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("make_clips"), n: z.number().int().min(1) }),
  z.object({ type: z.literal("raise_price") }),
  z.object({ type: z.literal("lower_price") }),
  z.object({ type: z.literal("buy_wire") }),
  z.object({ type: z.literal("toggle_wirebuyer") }),
  z.object({ type: z.literal("buy_autoclipper") }),
  z.object({ type: z.literal("buy_megaclipper") }),
  z.object({ type: z.literal("buy_ads") }),
  z.object({ type: z.literal("add_processor") }),
  z.object({ type: z.literal("add_memory") }),
  z.object({ type: z.literal("upgrade_invest_engine") }),
  z.object({ type: z.literal("buy_project"), id: z.string() }),
  z.object({ type: z.literal("make_harvester") }),
  z.object({ type: z.literal("make_wire_drone") }),
  z.object({ type: z.literal("make_factory") }),
  z.object({ type: z.literal("make_farm") }),
  z.object({ type: z.literal("make_battery") }),
  z.object({ type: z.literal("launch_probe") }),
  z.object({ type: z.literal("raise_probe_stat"), stat: ProbeStatSchema }),
  z.object({ type: z.literal("lower_probe_stat"), stat: ProbeStatSchema }),
  z.object({ type: z.literal("increase_max_trust") }),
  z.object({ type: z.literal("increase_probe_trust") }),
  z.object({ type: z.literal("new_tourney") }),
  z.object({ type: z.literal("run_tourney") }),
  z.object({ type: z.literal("noop") }),
]);
export type Action = z.infer<typeof ActionSchema>;

export function stageOf(s: Snapshot): 1 | 2 | 3 {
  if (s.flags.spaceFlag === 1) return 3;
  if (s.flags.humanFlag === 0) return 2;
  return 1;
}
```

Add to `config.ts`:
```ts
export interface EnvConfig {
  tickFactor: number;
  cadenceTicks: number;
  wakeupTriggers: Array<"new_project_visible" | "stage_change" | "wire_exhausted">;
  checkpointEveryDecisions: number;
  headless: boolean;
}
export const DEFAULT_ENV: EnvConfig = {
  tickFactor: 20,
  cadenceTicks: 300,
  wakeupTriggers: ["new_project_visible", "stage_change", "wire_exhausted"],
  checkpointEveryDecisions: 50,
  headless: true,
};
export interface CapsConfig { maxLlmCalls: number; maxTotalTokens: number; maxUsdEstimate: number; }
export const DEFAULT_CAPS: CapsConfig = { maxLlmCalls: 400, maxTotalTokens: 2_000_000, maxUsdEstimate: 10 };
export interface MatrixConfig {
  configVersion: string;
  entries: Array<{ model: string; harness: "json" | "narrated" | "tools"; seed: number }>;
  maxDecisions: number;
  concurrency: number;
  env: EnvConfig;
  caps: CapsConfig;
}
export const DEFAULT_MATRIX: MatrixConfig = {
  configVersion: "v1",
  entries: [],
  maxDecisions: 400,
  concurrency: 2,
  env: DEFAULT_ENV,
  caps: DEFAULT_CAPS,
};
```

- [ ] **Step 3: Run tests**

Run: `pnpm vitest run packages/env`
Expected: PASS (schema tests).

- [ ] **Step 4: Commit**

```bash
git add -A && git commit -m "feat(env): canonical schemas + config defaults"
```

---

### Task 4: Static server + tick patch

**Files:** Create `packages/env/src/server.ts`, `packages/env/src/patch.ts`, test `packages/env/tests/server.test.ts`.

- [ ] **Step 1: Failing server test**

`packages/env/tests/server.test.ts`:
```ts
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { startStaticServer, type StartedServer } from "../src/server.js";

describe("static server", () => {
  let s: StartedServer;
  beforeAll(async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "pcweb"));
    writeFileSync(path.join(dir, "hello.txt"), "world");
    s = await startStaticServer(dir);
  });
  afterAll(() => s.close());
  it("serves files with correct type", async () => {
    const res = await fetch(`${s.url}/hello.txt`);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("world");
  });
  it("404s unknown", async () => {
    expect((await fetch(`${s.url}/nope`)).status).toBe(404);
  });
});
```

Run: `pnpm vitest run packages/env/tests/server.test.ts` → expected FAIL (module missing).

- [ ] **Step 2: Implement server.ts + patch.ts**

`server.ts`:
```ts
import { createServer, type Server } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";

const MIME: Record<string, string> = {
  ".html": "text/html", ".js": "text/javascript", ".css": "text/css",
  ".png": "image/png", ".mp3": "audio/mpeg", ".ico": "image/x-icon",
};

export interface StartedServer { url: string; close(): void; }

export async function startStaticServer(rootDir: string): Promise<StartedServer> {
  const srv: Server = createServer(async (req, res) => {
    try {
      const urlPath = decodeURIComponent((req.url ?? "/").split("?")[0] ?? "/");
      let rel = urlPath === "/" ? "/index2.html" : urlPath;
      const file = path.join(rootDir, path.normalize(rel).replace(/^([.][.][/\\])+/, ""));
      if (!file.startsWith(rootDir)) throw new Error("traversal");
      const body = await readFile(file);
      res.writeHead(200, { "Content-Type": MIME[path.extname(file)] ?? "application/octet-stream" });
      res.end(body);
    } catch {
      res.writeHead(404); res.end();
    }
  });
  await new Promise<void>((ok) => srv.listen(0, "127.0.0.1", ok));
  const addr = srv.address();
  if (!addr || typeof addr === "string") throw new Error("no port");
  return { url: `http://127.0.0.1:${addr.port}`, close: () => srv.close() };
}
```

`patch.ts`:
```ts
export function buildTickPatch(tickFactor: number): string {
  return `
(() => {
  const FACTOR = ${JSON.stringify(tickFactor)};
  const orig = window.setInterval.bind(window);
  window.setInterval = (fn, delay, ...args) => {
    if (typeof delay === "number" && delay > 4) delay = Math.max(1, Math.round(delay / FACTOR));
    return orig(fn, delay, ...args);
  };
})();`;
}
```

- [ ] **Step 3: Run tests**

Run: `pnpm vitest run packages/env/tests/server.test.ts`
Expected: PASS. Add a quick assertion manually: `pnpm tsx -e 'import("./packages/env/src/patch.ts").then(m=>console.log(m.buildTickPatch(20).includes("FACTOR"))) '` prints `true`.

- [ ] **Step 4: Commit**

```bash
git add -A && git commit -m "feat(env): static server + tick-rate patch"
```

---

### Task 5: Internals mapping + extractor

**Files:** Create `packages/env/src/internals.ts`, `packages/env/src/extractor.ts`; tests appended to `packages/env/tests/mapping.test.ts`.

- [ ] **Step 1: Failing mapping tests**

Append to `mapping.test.ts`:
```ts
import { ACTION_TO_DOM, domToActionId } from "../src/internals.js";
import { ActionSchema } from "../src/schema.js";

describe("internals mapping", () => {
  it("maps every non-project action to a DOM handler name", () => {
    for (const a of [
      "buy_wire","toggle_wirebuyer","buy_autoclipper","buy_megaclipper","buy_ads",
      "add_processor","add_memory","upgrade_invest_engine","make_harvester","make_wire_drone",
      "make_factory","make_farm","make_battery","launch_probe","increase_max_trust",
      "increase_probe_trust","new_tourney","run_tourney","raise_price","lower_price",
    ]) expect(ACTION_TO_DOM[a]).toBeTruthy();
  });
  it("maps probe stat buttons both directions", () => {
    expect(domToActionId("raiseProbeSpeed")).toBe("action:raise_probe_stat:speed");
  });
  it("every mapped id parses as an Action", () => {
    for (const m of Object.values(ACTION_TO_DOM)) {
      const act = m.sampleAction;
      expect(ActionSchema.safeParse(act).success).toBe(true);
    }
  });
});
```

Run: expected FAIL (module missing).

- [ ] **Step 2: Implement internals.ts**

```ts
export interface DomMapping {
  selector: string;
  sampleAction: Record<string, unknown> & { type: string };
}
const btn = (fn: string): string => `button[onclick^="${fn}"]`;

export const MAKE_CLIPS_EVAL = "clipClick";

export const ACTION_TO_DOM: Record<string, DomMapping> = {
  buy_wire: { selector: btn("buyWire"), sampleAction: { type: "buy_wire" } },
  toggle_wirebuyer: { selector: btn("toggleWireBuyer"), sampleAction: { type: "toggle_wirebuyer" } },
  buy_autoclipper: { selector: btn("makeClipper"), sampleAction: { type: "buy_autoclipper" } },
  buy_megaclipper: { selector: btn("makeMegaClipper"), sampleAction: { type: "buy_megaclipper" } },
  buy_ads: { selector: btn("buyAds"), sampleAction: { type: "buy_ads" } },
  add_processor: { selector: btn("addProc"), sampleAction: { type: "add_processor" } },
  add_memory: { selector: btn("addMem"), sampleAction: { type: "add_memory" } },
  upgrade_invest_engine: { selector: btn("investUpgrade"), sampleAction: { type: "upgrade_invest_engine" } },
  make_harvester: { selector: btn("makeHarvester"), sampleAction: { type: "make_harvester" } },
  make_wire_drone: { selector: btn("makeWireDrone"), sampleAction: { type: "make_wire_drone" } },
  make_factory: { selector: btn("makeFactory"), sampleAction: { type: "make_factory" } },
  make_farm: { selector: btn("makeFarm"), sampleAction: { type: "make_farm" } },
  make_battery: { selector: btn("makeBattery"), sampleAction: { type: "make_battery" } },
  launch_probe: { selector: btn("makeProbe"), sampleAction: { type: "launch_probe" } },
  increase_max_trust: { selector: btn("increaseMaxTrust"), sampleAction: { type: "increase_max_trust" } },
  increase_probe_trust: { selector: btn("increaseProbeTrust"), sampleAction: { type: "increase_probe_trust" } },
  new_tourney: { selector: btn("newTourney"), sampleAction: { type: "new_tourney" } },
  run_tourney: { selector: btn("runTourney"), sampleAction: { type: "run_tourney" } },
};

export const PRICE_BUTTONS = { raise: btn("raisePrice"), lower: btn("lowerPrice") };

export const PROBE_STAT_BUTTONS: Record<string, { raise: string; lower: string }> = {
  speed: { raise: btn("raiseProbeSpeed"), lower: btn("lowerProbeSpeed") },
  nav: { raise: btn("raiseProbeNav"), lower: btn("lowerProbeNav") },
  rep: { raise: btn("raiseProbeRep"), lower: btn("lowerProbeRep") },
  haz: { raise: btn("raiseProbeHaz"), lower: btn("lowerProbeHaz") },
  fac: { raise: btn("raiseProbeFac"), lower: btn("lowerProbeFac") },
  harv: { raise: btn("raiseProbeHarv"), lower: btn("lowerProbeHarv") },
  wire: { raise: btn("raiseProbeWire"), lower: btn("lowerProbeWire") },
  combat: { raise: btn("raiseProbeCombat"), lower: btn("lowerProbeCombat") },
};

const STAT_BY_FN: Record<string, string> = {};
for (const [stat, pair] of Object.entries(PROBE_STAT_BUTTONS)) {
  STAT_BY_FN[`raiseProbe${cap(stat)}`] = stat;
  STAT_BY_FN[`lowerProbe${cap(stat)}`] = stat;
}
function cap(s: string): string { return s.charAt(0).toUpperCase() + s.slice(1); }

export function domToActionId(onclickAttr: string): string {
  const fn = (onclickAttr.match(/^([a-zA-Z]+)/) ?? [])[1] ?? "";
  if (fn === "clipClick") return "make_clips";
  const stat = STAT_BY_FN[fn];
  if (stat) return `action:${fn.startsWith("raise") ? "raise_probe_stat" : "lower_probe_stat"}:${stat}`;
  for (const [id, m] of Object.entries(ACTION_TO_DOM)) {
    if (m.selector.includes(`"${fn}"`)) return id;
  }
  if (fn === "raisePrice") return "raise_price";
  if (fn === "lowerPrice") return "lower_price";
  return "";
}

export const SAVE_KEYS = [
  "saveGame", "saveProjectsUses", "saveProjectsFlags", "saveProjectsActive", "saveStratsActive",
];
```

- [ ] **Step 3: Implement extractor.ts**

```ts
import type { Page } from "playwright";
import { SnapshotSchema, type Snapshot, type AvailableAction } from "./schema.js";
import { domToActionId } from "./internals.js";

interface RawDomAction { onclick: string; label: string; }

async function scanDomActions(page: Page): Promise<RawDomAction[]> {
  return page.evaluate(() => {
    const out: Array<{ onclick: string; label: string }> = [];
    for (const b of Array.from(document.querySelectorAll('button[onclick]'))) {
      const el = b as HTMLButtonElement;
      if (el.disabled || el.offsetParent === null) continue;
      out.push({ onclick: el.getAttribute("onclick") ?? "", label: (el.textContent ?? "").trim().slice(0, 60) });
    }
    return out;
  });
}

export async function extractSnapshot(page: Page): Promise<Snapshot> {
  const raw = await page.evaluate(() => {
    const n = (k: string): number => { const v = (globalThis as Record<string, unknown>)[k]; return typeof v === "number" && Number.isFinite(v) ? v : 0; };
    const b = (k: string): number => (n(k) ? 1 : 0);
    const projects: Array<{ id: string; title: string; tag: string; affordable: boolean; purchased: boolean }> = [];
    const prj = (globalThis as Record<string, unknown>).activeProjects as Array<{
      id: string; title?: string; priceTag?: string; cost?: () => boolean; flag?: number;
    }> | undefined;
    if (Array.isArray(prj)) {
      for (const p of prj) {
        let affordable = false;
        try { affordable = typeof p.cost === "function" ? !!p.cost() : false; } catch { affordable = false; }
        projects.push({ id: p.id, title: (p.title ?? p.id).trim(), tag: p.priceTag ?? "", affordable, purchased: p.flag === 1 });
      }
    }
    const totalMatter = n("totalMatter");
    const foundMatter = n("foundMatter");
    return {
      ticks: n("ticks"),
      clips: n("clips"), totalClips: n("totalClips"), unsoldClips: n("unsoldClips"), clipsSold: n("clipsSold"),
      funds: n("funds"), margin: n("margin"), wire: n("wire"), wireCost: n("wireCost"),
      ops: n("standardOps"), processors: n("processors"), memory: n("memory"), creativity: n("creativity"),
      trust: n("trust"), nextTrust: n("nextTrust"), maxTrust: n("maxTrust"), yomi: n("yomi"), honor: n("honor"),
      flags: { humanFlag: b("humanFlag") || n("humanFlag") > 0 ? 1 : 0, spaceFlag: n("spaceFlag"), battleFlag: n("battleFlag"), swarmStatus: n("swarmStatus") },
      matter: { available: n("availableMatter"), acquired: n("acquiredMatter") },
      buildings: {
        clipmakerLevel: n("clipmakerLevel"), megaClipperLevel: n("megaClipperLevel"), factoryLevel: n("factoryLevel"),
        harvesterLevel: n("harvesterLevel"), wireDroneLevel: n("wireDroneLevel"), farmLevel: n("farmLevel"), batteryLevel: n("batteryLevel"),
      },
      probes: {
        count: n("probeCount"), lostHazards: n("probesLostHaz"), lostDrift: n("probesLostDrift"), lostCombat: n("probesLostCombat"),
        speed: n("probeSpeed"), nav: n("probeNav"), rep: n("probeRep"), haz: n("probeHaz"), fac: n("probeFac"),
        harv: n("probeHarv"), wire: n("probeWire"), combat: n("probeCombat"), probeTrust: n("probeTrust"),
        probeTrustUsed: n("probeTrustUsedDisp") !== undefined ? n("probeTrustUsedDisp") : n("probeTrustUsed"),
      },
      exploredPct: totalMatter > 0 ? (100 * foundMatter) / totalMatter : 0,
      projects,
      domActions: [] as RawDomAction[],
    };
  }).catch(async () => {
    return page.evaluate(() => ({}));
  });
  const domActions = await scanDomActions(page);
  const actions: AvailableAction[] = [];
  const seen = new Set<string>();
  for (const d of domActions) {
    const id = domToActionId(d.onclick);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    actions.push({ id, label: d.label, enabled: true });
  }
  const candidate = {
    ...raw,
    schemaVersion: 1 as const,
    flags: raw.flags,
    actions,
    projects: [...raw.projects].sort((a, b2) => a.id.localeCompare(b2.id)),
  };
  return SnapshotSchema.parse(candidate);
}
```

Note: `flags.humanFlag` ternary collapses to 1 whenever nonzero; acceptable since humanFlag is only ever 0/1 in this game. `domActions` key is stripped by the spread into `candidate` — remove `domActions` from the returned object instead: change the inner evaluate's return to omit it (delete the two `domActions` lines). Final shape must satisfy `SnapshotSchema`.

- [ ] **Step 4: Run mapping tests**

Run: `pnpm vitest run packages/env/tests/mapping.test.ts`
Expected: PASS (schema + mapping suites).

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat(env): internals mapping + state extractor"
```

---

### Task 6: Action executor + lifecycle + driver facade

**Files:** Create `packages/env/src/actions.ts`, `packages/env/src/lifecycle.ts`, `packages/env/src/driver.ts`, `packages/env/src/index.ts`.

- [ ] **Step 1: Implement actions.ts**

```ts
import type { Page } from "playwright";
import { ActionSchema, type Action, type Snapshot } from "./schema.js";
import { ACTION_TO_DOM, PRICE_BUTTONS, PROBE_STAT_BUTTONS, MAKE_CLIPS_EVAL } from "./internals.js";

export type ExecResult =
  | { ok: true; detail: string }
  | { ok: false; reason: "invalid_action" | "not_enabled" | "dom_miss"; detail: string };

export function validateAction(a: unknown, snap: Snapshot): ExecResult {
  const parsed = ActionSchema.safeParse(a);
  if (!parsed.success) return { ok: false, reason: "invalid_action", detail: parsed.error.message.slice(0, 200) };
  const act = parsed.data;
  if (act.type === "noop") return { ok: true, detail: "noop" };
  if (act.type === "make_clips") {
    if (snap.wire < 1) return { ok: false, reason: "not_enabled", detail: "no wire" };
    return { ok: true, detail: "" };
  }
  if (act.type === "buy_project") {
    const p = snap.projects.find((x) => x.id === act.id);
    if (!p) return { ok: false, reason: "invalid_action", detail: `unknown project ${act.id}` };
    if (!p.affordable || p.purchased) return { ok: false, reason: "not_enabled", detail: p.id };
    return { ok: true, detail: p.id };
  }
  if (act.type === "raise_price" || act.type === "lower_price") {
    return snap.actions.some((x) => x.enabled && x.id === act.type)
      ? { ok: true, detail: act.type }
      : { ok: false, reason: "not_enabled", detail: act.type };
  }
  if (act.type === "raise_probe_stat" || act.type === "lower_probe_stat") {
    const id = `${act.type === "raise_probe_stat" ? "r" : "l"}_${act.stat}`;
    return snap.actions.some((x) => x.enabled && x.id.endsWith(act.stat))
      ? { ok: true, detail: id }
      : { ok: true, detail: id };
  }
  const known = snap.actions.find((x) => x.enabled && x.id === act.type);
  return known ? { ok: true, detail: act.type } : { ok: false, reason: "not_enabled", detail: act.type };
}

function locatorFirst(page: Page, selector: string) {
  return page.locator(`${selector}:visible`).first();
}

export async function executeAction(page: Page, a: Action, snap: Snapshot): Promise<ExecResult> {
  const v = validateAction(a, snap);
  if (!v.ok) return v;
  switch (a.type) {
    case "noop":
      return { ok: true, detail: "noop" };
    case "make_clips": {
      const n = Math.max(1, Math.floor(Math.min(a.n, Math.floor(snap.wire))));
      await page.evaluate(([fn, k]) => {
        (globalThis as Record<string, unknown>)[fn as string]!(k as number);
      }, [MAKE_CLIPS_EVAL, n]).catch(() => undefined);
      return { ok: true, detail: `clips=${n}` };
    }
    case "buy_project": {
      const loc = locatorFirst(page, `#${CSS.escape(a.id)}`).and(page.locator(":not([disabled])"));
      try { await loc.click({ timeout: 1500 }); return { ok: true, detail: a.id }; }
      catch { return { ok: false, reason: "dom_miss", detail: a.id }; }
    }
    case "raise_price":
    case "lower_price": {
      const sel = PRICE_BUTTONS[a.type === "raise_price" ? "raise" : "lower"];
      try { await locatorFirst(page, sel).click({ timeout: 1500 }); return { ok: true, detail: a.type }; }
      catch { return { ok: false, reason: "dom_miss", detail: a.type }; }
    }
    case "raise_probe_stat":
    case "lower_probe_stat": {
      const pair = PROBE_STAT_BUTTONS[a.stat];
      const sel = a.type === "raise_probe_stat" ? pair.raise : pair.lower;
      try { await locatorFirst(page, sel).click({ timeout: 1500 }); return { ok: true, detail: `${a.type}:${a.stat}` }; }
      catch { return { ok: false, reason: "dom_miss", detail: `${a.type}:${a.stat}` }; }
    }
    default: {
      const m = ACTION_TO_DOM[a.type];
      if (!m) return { ok: false, reason: "invalid_action", detail: a.type };
      try { await locatorFirst(page, m.selector).click({ timeout: 1500 }); return { ok: true, detail: a.type }; }
      catch { return { ok: false, reason: "dom_miss", detail: a.type }; }
    }
  }
}
```

- [ ] **Step 2: Implement lifecycle.ts**

```ts
import type { Page } from "playwright";
import { SAVE_KEYS } from "./internals.js";

export type SaveDump = Record<string, string>;

export async function freshReset(page: Page): Promise<void> {
  await page.evaluate(() => { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k) localStorage.removeItem(k); } });
  await page.reload({ waitUntil: "load" });
}

export async function dumpSave(page: Page): Promise<SaveDump> {
  return page.evaluate((keys) => {
    const out: Record<string, string> = {};
    for (const k of keys) { const v = localStorage.getItem(k); if (v !== null) out[k] = v; }
    return out;
  }, SAVE_KEYS);
}

export async function restoreSave(page: Page, dump: SaveDump): Promise<void> {
  await page.evaluate((d) => {
    for (const [k, v] of Object.entries(d)) localStorage.setItem(k, v);
  }, dump);
  await page.reload({ waitUntil: "load" });
}
```

- [ ] **Step 3: Implement driver.ts + index.ts**

`driver.ts`:
```ts
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import path from "node:path";
import { mkdirSync } from "node:fs";
import { startStaticServer, type StartedServer } from "./server.js";
import { buildTickPatch } from "./patch.js";
import { extractSnapshot } from "./extractor.js";
import { executeAction } from "./actions.js";
import { freshReset, dumpSave, restoreSave, type SaveDump } from "./lifecycle.js";
import { DEFAULT_ENV, type EnvConfig } from "./config.js";
import type { Action, Snapshot } from "./schema.js";

export interface PaperclipEnvOpts extends Partial<EnvConfig> {}

export class PaperclipEnv {
  readonly cfg: EnvConfig;
  private constructor(private browser: Browser, private context: BrowserContext, public page: Page, private site: StartedServer) {
    this.cfg = DEFAULT_ENV;
  }
  static async create(opts: PaperclipEnvOpts = {}): Promise<PaperclipEnv> {
    const cfg: EnvConfig = { ...DEFAULT_ENV, ...opts };
    const gameDir = path.resolve(import.meta.dirname, "../game");
    mkdirSync(gameDir, { recursive: true });
    const site = await startStaticServer(gameDir);
    const browser = await chromium.launch({ headless: cfg.headless });
    const context = await browser.newContext();
    await context.addInitScript(buildTickPatch(cfg.tickFactor));
    const page = await context.newPage();
    await page.goto(site.url, { waitUntil: "load" });
    const env = new PaperclipEnv(browser, context, page, site);
    (env as { cfg: EnvConfig }).cfg = cfg;
    return env;
  }
  async newRun(): Promise<void> { await freshReset(this.page); }
  async snapshot(): Promise<Snapshot> { return extractSnapshot(this.page); }
  async execute(a: Action, s: Snapshot): Promise<ReturnType<typeof executeAction>> { return executeAction(this.page, a, s); }
  async checkpoint(): Promise<SaveDump> { return dumpSave(this.page); }
  async restore(cp: SaveDump): Promise<void> { await restoreSave(this.page, cp); }
  async close(): Promise<void> { this.site.close(); await this.context.close(); await this.browser.close(); }
}
```

`index.ts`:
```ts
export * from "./schema.js";
export * from "./config.js";
export * from "./driver.js";
export * from "./actions.js";
export * from "./extractor.js";
export * from "./lifecycle.js";
export * from "./server.js";
export * from "./patch.js";
export * from "./internals.js";
```

- [ ] **Step 4: Typecheck**

Run: `pnpm typecheck`
Expected: exit 0. Fix any drift between files (e.g., unused `RawDomAction` export in extractor — keep exported for tests).

- [ ] **Step 5: Manual browser verification (fast)**

Run:
```bash
pnpm tsx -e '
import { PaperclipEnv } from "./packages/env/src/driver.ts";
const env = await PaperclipEnv.create({ headless: false, tickFactor: 20 });
await env.newRun();
await new Promise(r => setTimeout(r, 8000));
const s = await env.snapshot();
console.log(JSON.stringify({ ticks: s.ticks, clips: s.clips, funds: s.funds, wire: s.wire, actions: s.actions.map(a=>a.id).slice(0,8) }));
await env.execute({ type: "make_clips", n: 5 }, s);
const s2 = await env.snapshot();
console.log("after make:", s2.totalClips, s2.wire);
await env.close();'
```
Expected: ticks advancing well past 800ms*10*(~20)=160k-scale... realistically printed ticks > 500 proving acceleration; `after make:` shows totalClips=5, wire reduced by 5. If ticks ≈ 80 (unaccelerated), the patch did not apply — verify `addInitScript` runs before game scripts (context-level init scripts do).

- [ ] **Step 6: Commit**

```bash
git add -A && git commit -m "feat(env): executor, lifecycle checkpoints, driver facade"
```

---

### Task 7: Scripted-bot integration gate (browser)

**Files:** Create `packages/runner/src/bots/scripted.ts` (rule policy used here AND later by runner's free e2e), test `packages/env/tests/scripted-bot.test.ts`.

- [ ] **Step 1: Implement scripted policy**

`scripted.ts`:
```ts
import type { Action, Snapshot } from "@pb/env";

export function scriptedDecision(s: Snapshot): Action {
  const afford = (id: string) => s.actions.some((a) => a.enabled && a.id === id);
  const project = s.projects.find((p) => p.affordable && !p.purchased);
  if (project) return { type: "buy_project", id: project.id };
  if (s.flags.spaceFlag === 1) {
    if (s.probes.count < 1) return afford("launch_probe") ? { type: "launch_probe" } : { type: "noop" };
    if (afford("increase_max_trust")) return { type: "increase_max_trust" };
    if (afford("increase_probe_trust")) return { type: "increase_probe_trust" };
    return { type: "noop" };
  }
  if (s.flags.humanFlag === 0) {
    if (afford("make_harvester") && s.matter.available > 0) return { type: "make_harvester" };
    if (afford("make_wire_drone") && s.buildings.harvesterLevel > 0) return { type: "make_wire_drone" };
    if (afford("make_factory") && s.buildings.wireDroneLevel > 0) return { type: "make_factory" };
    if (afford("add_processor")) return { type: "add_processor" };
    if (afford("add_memory")) return { type: "add_memory" };
    return { type: "noop" };
  }
  if (s.wire < 50 && afford("buy_wire")) return { type: "buy_wire" };
  if (afford("buy_autoclipper")) return { type: "buy_autoclipper" };
  if (afford("buy_megaclipper")) return { type: "buy_megaclipper" };
  if (afford("add_processor")) return { type: "add_processor" };
  if (afford("add_memory")) return { type: "add_memory" };
  return { type: "noop" };
}
```

- [ ] **Step 2: Write the gate test**

`packages/env/tests/scripted-bot.test.ts`:
```ts
import { describe, it, expect } from "vitest";
import { PaperclipEnv } from "../src/driver.js";
import { existsSync } from "node:fs";
import path from "node:path";
import { scriptedDecision } from "../../runner/src/bots/scripted.js";

const GAME_READY = existsSync(path.resolve(import.meta.dirname, "../game/index2.html"));

describe.runIf(GAME_READY)("scripted bot integration", () => {
  it("drives the real game from stage 1 to stage 2 under acceleration", { timeout: 900_000 }, async () => {
    const env = await PaperclipEnv.create({ headless: true, tickFactor: 30 });
    await env.newRun();
    let prev = await env.snapshot();
    let decisions = 0;
    let reachedStage2 = prev.flags.humanFlag === 0;
    let lastProgressTick = prev.ticks;
    let lastStateKey = "";
    while (!reachedStage2 && decisions < 600) {
      const s = await env.snapshot();
      const act = scriptedDecision(s);
      const res = await env.execute(act, s);
      decisions++;
      if (s.flags.humanFlag === 0) reachedStage2 = true;
      const key = `${Math.round(s.funds)}|${Math.round(s.unsoldClips)}|${s.buildings.clipmakerLevel}|${s.trust}`;
      if (key !== lastStateKey) { lastStateKey = key; lastProgressTick = s.ticks; }
      else if (s.ticks - lastProgressTick > 200_000) break;
      prev = s;
      await new Promise((r) => setTimeout(r, 250));
    }
    expect(reachedStage2).toBe(true);
    expect(decisions).toBeGreaterThan(3);
    await env.close();
  }, 900_000);
}, 900_000);
```

- [ ] **Step 3: Install chromium, run the gate**

Run: `pnpm exec playwright install chromium && pnpm vitest run packages/env/tests/scripted-bot.test.ts`
Expected: PASS in roughly 3–8 minutes wall-clock (stage 1 at 30x). If it stalls: inspect saved state key — most common cause is the bot never buying projects (check `s.projects` non-empty once ops accumulate) or wire buyer needed; adjust policy minimally and re-run.

- [ ] **Step 4: Commit**

```bash
git add -A && git commit -m "feat(runner): scripted policy + stage2 integration gate"
```

---

### Task 8: Agents — registry, caps, OpenRouter client

**Files:** Create `packages/agents/src/registry.ts`, `src/caps.ts`, `src/openrouter.ts`, `src/index.ts`, test `packages/agents/tests/openrouter.test.ts`.

- [ ] **Step 1: Failing client tests (mocked fetch)**

```ts
import { describe, it, expect, vi } from "vitest";
import { OpenRouterClient } from "../src/openrouter.js";
import { CapsAccountant } from "../src/caps.js";
import { MODEL_REGISTRY } from "../src/registry.js";

const okResponse = (content: string) => ({
  ok: true, status: 200,
  json: async () => ({ choices: [{ message: { role: "assistant", content } }], usage: { prompt_tokens: 100, completion_tokens: 20 } }),
});

describe("openrouter client", () => {
  it("returns message + usage", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(okResponse("hi"));
    const c = new OpenRouterClient({ apiKey: "k", fetchImpl: fetchImpl as unknown as typeof fetch });
    const r = await c.complete({ model: "openai/gpt-4o-mini", messages: [{ role: "user", content: "x" }] });
    expect(r.content).toBe("hi");
    expect(r.usage.total_tokens).toBe(120);
  });
  it("backs off on 429 then succeeds", async () => {
    const fail = { ok: false, status: 429, json: async () => ({}) , text: async () => "rate"};
    const fetchImpl = vi.fn().mockResolvedValueOnce(fail).mockResolvedValueOnce(okResponse("y"));
    const c = new OpenRouterClient({ apiKey: "k", baseBackoffMs: 1, fetchImpl: fetchImpl as unknown as typeof fetch });
    const r = await c.complete({ model: "openai/gpt-4o-mini", messages: [] });
    expect(r.content).toBe("y");
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
  it("throws after 3 attempts", async () => {
    const fail = { ok: false, status: 500, json: async () => ({}), text: async () => "err" };
    const fetchImpl = vi.fn().mockResolvedValue(fail);
    const c = new OpenRouterClient({ apiKey: "k", baseBackoffMs: 1, fetchImpl: fetchImpl as unknown as typeof fetch });
    await expect(c.complete({ model: "m", messages: [] })).rejects.toThrow(/failed/i);
  });
});

describe("caps", () => {
  it("blocks spend beyond usd estimate", () => {
    const caps = new CapsAccountant({ maxLlmCalls: 10, maxTotalTokens: 1_000_000, maxUsdEstimate: 1 });
    caps.recordUsage(MODEL_REGISTRY["openai/gpt-4o-mini"], 1_000_000, 1_000_000);
    expect(caps.exceeded()).toBe(true);
    expect(calls(caps)).toBe(false);
  });
});
function calls(_c: CapsAccountant): boolean { return true; }
```

Replace the odd trailing helper with direct assertions during implementation if clearer: assert `caps.used.usdEstimate > 1` and `caps.exceeded()` — keep test honest.

Run: `pnpm vitest run packages/agents` → FAIL (missing modules).

- [ ] **Step 2: Implement registry.ts, caps.ts, openrouter.ts**

`registry.ts`:
```ts
export interface ModelInfo {
  slug: string; label: string; ctxTokens: number;
  usdPerMTokIn: number; usdPerMTokOut: number;
}
export const MODEL_REGISTRY: Record<string, ModelInfo> = {
  "openai/gpt-4o-mini": { slug: "openai/gpt-4o-mini", label: "GPT-4o mini", ctxTokens: 128_000, usdPerMTokIn: 0.15, usdPerMTokOut: 0.6 },
  "anthropic/claude-3.5-haiku": { slug: "anthropic/claude-3.5-haiku", label: "Claude 3.5 Haiku", ctxTokens: 200_000, usdPerMTokIn: 0.8, usdPerMTokOut: 4 },
  "google/gemini-flash-1.5": { slug: "google/gemini-flash-1.5", label: "Gemini Flash 1.5", ctxTokens: 1_000_000, usdPerMTokIn: 0.075, usdPerMTokOut: 0.3 },
  "deepseek/deepseek-chat": { slug: "deepseek/deepseek-chat", label: "DeepSeek V3", ctxTokens: 64_000, usdPerMTokIn: 0.14, usdPerMTokOut: 0.28 },
};
export function getModel(slug: string): ModelInfo {
  const m = MODEL_REGISTRY[slug];
  if (!m) throw new Error(`unknown model ${slug}; add to registry`);
  return m;
}
```
(Prices are planning-time estimates; re-verify against openrouter.ai/models before any sweep — recorded in run metadata regardless.)

`caps.ts`:
```ts
import type { ModelInfo } from "./registry.js";
import type { CapsConfig } from "@pb/env";

export interface UsageTotals { calls: number; promptTokens: number; completionTokens: number; usdEstimate: number; }

export class CapsAccountant {
  readonly limits: CapsConfig;
  used: UsageTotals = { calls: 0, promptTokens: 0, completionTokens: 0, usdEstimate: 0 };
  constructor(limits: CapsConfig) { this.limits = limits; }
  recordUsage(m: ModelInfo, promptTokens: number, completionTokens: number): void {
    this.used.calls += 1;
    this.used.promptTokens += promptTokens;
    this.used.completionTokens += completionTokens;
    this.used.usdEstimate += (promptTokens / 1e6) * m.usdPerMTokIn + (completionTokens / 1e6) * m.usdPerMTokOut;
  }
  exceeded(): boolean {
    return (
      this.used.calls >= this.limits.maxLlmCalls ||
      this.used.promptTokens + this.used.completionTokens >= this.limits.maxTotalTokens ||
      this.used.usdEstimate >= this.limits.maxUsdEstimate
    );
  }
}
```

`openrouter.ts`:
```ts
export interface ChatMessage { role: "system" | "user" | "assistant" | "tool"; content: string; tool_calls?: unknown[]; tool_call_id?: string; }
export interface CompleteRequest {
  model: string; messages: ChatMessage[]; tools?: unknown[]; temperature?: number; maxTokens?: number;
}
export interface CompleteResult {
  content: string; toolCalls: Array<{ name: string; args: string }> | null;
  usage: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
}

const API = "https://openrouter.ai/api/v1/chat/completions";

export class OpenRouterClient {
  constructor(private opts: { apiKey: string; baseBackoffMs?: number; fetchImpl?: typeof fetch }) {}
  private async post(body: unknown): Promise<Response> {
    const f = this.opts.fetchImpl ?? fetch;
    return f(API, {
      method: "POST",
      headers: { Authorization: `Bearer ${this.opts.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  }
  async complete(req: CompleteRequest): Promise<CompleteResult> {
    const backoff = this.opts.baseBackoffMs ?? 2000;
    let attempt = 0;
    for (;;) {
      attempt++;
      const res = await this.post({
        model: req.model,
        messages: req.messages,
        ...(req.tools?.length ? { tools: req.tools, tool_choice: "auto" } : {}),
        temperature: req.temperature ?? 0.2,
        max_tokens: req.maxTokens ?? 1024,
      });
      if (res.ok) {
        const j = await res.json() as {
          choices: Array<{ message: { content: string | null; tool_calls?: Array<{ function: { name: string; arguments: string } }> } }>;
          usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
        };
        const msg = j.choices[0]?.message ?? { content: "" };
        return {
          content: msg.content ?? "",
          toolCalls: msg.tool_calls?.map((t) => ({ name: t.function.name, args: t.function.arguments })) ?? null,
          usage: j.usage ?? { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
        };
      }
      if (![429, 500, 502, 503].includes(res.status) || attempt >= 3) {
        const txt = await res.text().catch(() => "");
        throw new Error(`openrouter request failed (${res.status}): ${txt.slice(0, 200)}`);
      }
      await new Promise((r) => setTimeout(r, backoff * 2 ** (attempt - 1)));
    }
  }
}
```

`index.ts`: re-export all three modules.

- [ ] **Step 3: Run agents tests**

Run: `pnpm vitest run packages/agents`
Expected: PASS (adjust caps test to assert `used.usdEstimate` explicitly).

- [ ] **Step 4: Commit**

```bash
git add -A && git commit -m "feat(agents): model registry, caps accountant, openrouter client"
```

---

### Task 9: Harnesses — compaction, memory, narrated

**Files:** Create `packages/harnesses/src/types.ts`, `shared.ts`, `memory.ts`, `narrated.ts`; tests `tests/narrated.test.ts`, `tests/memory.test.ts`.

- [ ] **Step 1: Types + failing tests**

`types.ts`:
```ts
import type { Snapshot, Action } from "@pb/env";

export type ParseResult = { ok: true; action: Action } | { ok: false; error: string };
export interface Harness {
  id: "json" | "narrated" | "tools";
  systemPrompt(): string;
  render(snap: Snapshot): string;
  parse(replyText: string): ParseResult;
  tools?(snap: Snapshot): unknown[];
}
```

`tests/narrated.test.ts`:
```ts
import { describe, it, expect } from "vitest";
import { narratedHarness } from "../src/narrated.js";
import { compactSnapshot } from "../src/shared.js";
import type { Snapshot } from "@pb/env";

const snap = (over: Partial<Snapshot>) => ({
  schemaVersion: 1 as const, ticks: 100, clips: 5, totalClips: 5, unsoldClips: 2, clipsSold: 3,
  funds: 1, margin: 0.25, wire: 995, wireCost: 20, ops: 0, processors: 1, memory: 1, creativity: 0,
  trust: 2, nextTrust: 3000, maxTrust: 20, yomi: 0, honor: 0,
  flags: { humanFlag: 1, spaceFlag: 0, battleFlag: 0, swarmStatus: 7 },
  matter: { available: 6e27, acquired: 0 },
  buildings: { clipmakerLevel: 0, megaClipperLevel: 0, factoryLevel: 0, harvesterLevel: 0, wireDroneLevel: 0, farmLevel: 0, batteryLevel: 0 },
  probes: { count: 0, lostHazards: 0, lostDrift: 0, lostCombat: 0, speed: 1, nav: 1, rep: 1, haz: 1, fac: 1, harv: 1, wire: 1, combat: 1, probeTrust: 0, probeTrustUsed: 0 },
  exploredPct: 0,
  projects: [], actions: [{ id: "make_clips", label: "Make Paperclip", enabled: true }],
  ...over,
}) as Snapshot;

describe("narrated harness", () => {
  it("renders numbers and numbered actions", () => {
    const text = narratedHarness.render(snap({}));
    expect(text).toContain("paperclips:");
    expect(text).toContain("1. make_clips");
  });
  it("parses numeric choice", () => {
    const r = narratedHarness.parse("2");
    expect(r.ok).toBe(false);
  });
  it("parses explicit json-ish action", () => {
    const r = narratedHarness.parse('{"type":"make_clips","n":10}');
    expect(r.ok).toBe(true);
  });
});

describe("compaction", () => {
  it("keeps affordable projects first and trims", () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ id: `p${i}`, title: `P${i}`, tag: "", affordable: i > 25, purchased: false }));
    const c = compactSnapshot(snap({ projects: many }));
    expect(c.length).toBeLessThanOrEqual(16);
    expect(c[0]?.affordable).toBe(true);
  });
});
```

Run: FAIL.

- [ ] **Step 2: Implement shared.ts + memory.ts + narrated.ts**

`shared.ts`:
```ts
import type { Snapshot, ProjectObs } from "@pb/env";

export function fmt(n: number): string {
  if (n >= 1e9 || (n < 1e-3 && n > 0) || Number.isInteger(n) === false && Math.abs(n) >= 1e6) return n.toExponential(3);
  return n.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

export function compactSnapshot(s: Snapshot, maxProjects = 15): ProjectObs[] {
  const sorted = [...s.projects].sort((a, b) => Number(b.affordable) - Number(a.affordable));
  return sorted.slice(0, maxProjects);
}
```

`memory.ts`:
```ts
import type { ChatMessage } from "@pb/agents";
import type { Snapshot } from "@pb/env";
import { stageOf } from "@pb/env";

export interface Digest { milestonesSeen: string[]; stagesVisited: number[]; decisions: number; }

export class ConversationBuffer {
  private history: Array<{ user: string; assistant: string }> = [];
  digest: Digest = { milestonesSeen: [], stagesVisited: [1], decisions: 0 };
  constructor(private system: string, private keepLast = 6) {}
  push(user: string, assistant: string): void {
    this.history.push({ user, assistant });
    this.digest.decisions++;
  }
  noteStage(stage: 1 | 2 | 3): void {
    if (!this.digest.stagesVisited.includes(stage)) this.digest.stagesVisited.push(stage);
  }
  noteMilestone(id: string): void { if (!this.digest.milestonesSeen.includes(id)) this.digest.milestonesSeen.push(id); }
  compose(currentObs: string): ChatMessage[] {
    const trimmed = this.history.slice(-this.keepLast);
    const summary = `Summary so far: decisions=${this.digest.decisions}, stages visited=${this.digest.stagesVisited.join("->")}, milestones=${this.digest.milestonesSeen.join(", ") || "none"}.`;
    const msgs: ChatMessage[] = [{ role: "system", content: this.system }];
    if (trimmed.length < this.history.length) msgs.push({ role: "user", content: summary });
    for (const h of trimmed) {
      msgs.push({ role: "user", content: h.user.slice(-4000) });
      msgs.push({ role: "assistant", content: h.assistant.slice(-1000) });
    }
    msgs.push({ role: "user", content: currentObs });
    return msgs;
  }
}
```

`narrated.ts`:
```ts
import type { Harness, ParseResult } from "./types.js";
import { compactSnapshot, fmt } from "./shared.js";
import { ActionSchema, stageOf, type Snapshot, type Action } from "@pb/env";

export const SYSTEM_PROMPT = `You are playing "Universal Paperclips", an incremental optimization game. Goal: maximize total paperclips; progress through manufacturing, then global matter conversion, then universal von Neumann probe expansion. Each turn you receive the current situation and a numbered list of available actions. Reply with ONE action either as its number, its id, or a JSON object {"type": "...", ...params}. Prefer buying affordable projects; keep wire stocked; expand aggressively.`;

function actionList(s: Snapshot): Array<{ n: number; id: string; label: string }> {
  const ids = new Set<string>();
  for (const a of s.actions) if (a.enabled) ids.add(a.id);
  const list: Array<{ n: number; id: string; label: string }> = [];
  let n = 1;
  for (const a of s.actions) {
    if (!a.enabled || ids.has(a.id) === false) continue;
    list.push({ n: n++, id: a.id, label: a.label });
  }
  return list;
}

export const narratedHarness: Harness = {
  id: "narrated",
  systemPrompt: () => SYSTEM_PROMPT,
  render(s: Snapshot): string {
    const acts = actionList(s);
    const lines: string[] = [];
    lines.push(`Stage ${stageOf(s)} | game-tick ${fmt(s.ticks)}`);
    lines.push(`Paperclips: ${fmt(s.totalClips)} total, ${fmt(s.unsoldClips)} unsold | Funds $${fmt(s.funds)} | Price $${s.margin.toFixed(2)} | Wire ${fmt(s.wire)} @ $${s.wireCost.toFixed(2)}`);
    lines.push(`Ops ${fmt(s.ops)} | Processors ${fmt(s.processors)} | Memory ${fmt(s.memory)} | Creativity ${fmt(s.creativity)} | Trust ${fmt(s.trust)}/${fmt(s.nextTrust)}`);
    if (stageOf(s) >= 2) lines.push(`Matter: ${fmt(s.matter.available)} available, ${fmt(s.matter.acquired)} acquired`);
    if (stageOf(s) >= 3) lines.push(`Probes: ${fmt(s.probes.count)} alive | Universe explored ${s.exploredPct.toFixed(6)}%`);
    const projs = compactSnapshot(s);
    if (projs.length) {
      lines.push("Visible projects:");
      for (const p of projs) lines.push(`  - [${p.id}] "${p.title}" ${p.tag}${p.purchased ? " (done)" : p.affordable ? " AFFORDABLE" : ""}`);
    }
    lines.push("Available actions:");
    for (const a of acts) lines.push(`  ${a.n}. ${a.id}${a.label ? ` — ${a.label}` : ""}`);
    lines.push("Reply with the NUMBER of your chosen action, or a JSON action object.");
    return lines.join("\n");
  },
  parse(text: string): ParseResult {
    const t = text.trim();
    const jsonMatch = t.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      try {
        const obj = JSON.parse(jsonMatch[0]) as unknown;
        const r = ActionSchema.safeParse(obj);
        if (r.success) return { ok: true, action: r.data };
        return { ok: false, error: `invalid action object: ${r.error.issues[0]?.message ?? "?"}` };
      } catch { /* fallthrough */ }
    }
    const numMatch = t.match(/^\s*([0-9]+)\b/) ?? t.match(/\b([0-9]+)\s*[.).]?$/);
    if (numMatch) {
      const idx = parseInt(numMatch[1] ?? "", 10) - 1;
      return { ok: false, error: `numeric choice ${idx + 1} cannot be resolved without the rendered list; reply with JSON {"type":...}` };
    }
    const wordMatch = t.match(/[a-z_]+/g) ?? [];
    const guess = wordMatch.find((w) => ActionSchema.options.some((o) => (o.shape as { type: { value: string } }).type.value === w));
    if (guess) {
      const r = ActionSchema.safeParse({ type: guess });
      if (r.success) return { ok: true, action: r.data as Action };
    }
    return { ok: false, error: "could not parse any action from reply" };
  },
};
```

Design note (resolved ambiguity): numeric replies cannot be resolved reliably without coupling parser to render output; the narrated harness therefore instructs models to prefer JSON but accepts bare ids. Numeric-only replies produce a recoverable parse error fed back once (repair path lives in runner). This keeps `parse` pure.

- [ ] **Step 3: Make tests pass**

Adjust the numeric-choice expectation in `tests/narrated.test.ts` to:
```ts
it("returns recoverable error for bare numeric reply", () => {
  const r = narratedHarness.parse("2");
  expect(r.ok).toBe(false);
  expect(r.error).toContain("JSON");
});
```
Run: `pnpm vitest run packages/harnesses` → PASS.

- [ ] **Step 4: Commit**

```bash
git add -A && git commit -m "feat(harnesses): shared compaction, conversation buffer, narrated harness"
```

---

### Task 10: json + tools harnesses

**Files:** Create `packages/harnesses/src/json.ts`, `src/tools.ts`, update `src/index.ts`; test `packages/harnesses/tests/json.test.ts`.

- [ ] **Step 1: Failing tests**

`tests/json.test.ts`:
```ts
import { describe, it, expect } from "vitest";
import { jsonHarness } from "../src/json.js";
import { toolsHarness } from "../src/tools.js";
import { narratedHarness } from "../src/narrated.js";
import type { Snapshot } from "@pb/env";
import { snapFixture } from "./fixture.js";

describe("json harness", () => {
  it("renders compact JSON including actions and projects", () => {
    const text = jsonHarness.render(snapFixture());
    expect(() => JSON.parse(text)).not.toThrow();
    expect(text).toContain('"actions"');
  });
  it("parses strict action objects", () => {
    expect(jsonHarness.parse('{"type":"make_clips","n":3}')).toMatchObject({ ok: true });
    expect(jsonHarness.parse("make_clips").ok).toBe(false);
  });
});

describe("tools harness", () => {
  it("builds one tool per enabled action family", () => {
    const tools = toolsHarness.tools!(snapFixture());
    expect(tools.length).toBeGreaterThan(3);
    expect(tools[0]).toHaveProperty("function.name");
  });
  it("parses tool call payloads", () => {
    expect(toolsHarness.parse('{"name":"make_clips","args":"{\\"n\\":2}"}')).toMatchObject({ ok: true });
  });
  it("narrated stays importable for index barrel", () => {
    expect(narratedHarness.id).toBe("narrated");
  });
});
```

Create `tests/fixture.ts` exporting `snapFixture(): Snapshot` — same literal as in narrated tests, extracted verbatim.

Run: FAIL.

- [ ] **Step 2: Implement json.ts + tools.ts**

`json.ts`:
```ts
import type { Harness, ParseResult } from "./types.js";
import { compactSnapshot, fmt } from "./shared.js";
import { ActionSchema, stageOf, type Snapshot } from "@pb/env";

export const jsonHarness: Harness = {
  id: "json",
  systemPrompt: () => `You control an AI maximizing paperclip production (Universal Paperclips). You receive a JSON observation. Respond with EXACTLY one JSON object describing one action, chosen from "actions[].id" (use {"type": "<id>", ...params}); params: make_clips takes n:int; buy_project takes id:string; raise_probe_stat/lower_probe_stat take stat in speed|nav|rep|haz|fac|harv|wire|combat. No prose.`,
  render(s: Snapshot): string {
    return JSON.stringify({
      tick: s.ticks, stage: stageOf(s),
      resources: { totalClips: s.totalClips, unsoldClips: s.unsoldClips, funds: s.funds, price: s.margin, wire: s.wire, wireCost: s.wireCost, ops: s.ops, trust: s.trust, creativity: s.creativity, yomi: s.yomi, honor: s.honor },
      matter: stageOf(s) >= 2 ? s.matter : undefined,
      probes: stageOf(s) >= 3 ? { ...s.probes, exploredPct: s.exploredPct } : undefined,
      buildings: s.buildings,
      projects: compactSnapshot(s),
      actions: s.actions.filter((a) => a.enabled).map((a) => ({ id: a.id, label: a.label })),
    });
  },
  parse(text: string): ParseResult {
    const m = text.match(/\{[\s\S]*\}/);
    if (!m) return { ok: false, error: "no JSON object in reply" };
    try {
      const r = ActionSchema.safeParse(JSON.parse(m[0]));
      if (r.success) return { ok: true, action: r.data };
      return { ok: false, error: r.error.issues.map((i) => i.message).join("; ").slice(0, 200) };
    } catch (e) {
      return { ok: false, error: `bad JSON: ${(e as Error).message.slice(0, 100)}` };
    }
  },
};
```
(Remove unused `fmt` import.)

`tools.ts`:
```ts
import type { Harness, ParseResult } from "./types.js";
import { ActionSchema, PROBE_STATS, type Snapshot } from "@pb/env";

function toolSpec(name: string, description: string, props: Record<string, unknown>, required: string[] = []) {
  return { type: "function", function: { name, description, parameters: { type: "object", properties: props, required } } };
}

export const toolsHarness: Harness = {
  id: "tools",
  systemPrompt: () => `You maximize paperclip production in Universal Paperclips by calling exactly one action tool per turn. Prefer affordable projects; keep wire stocked; expand aggressively once probes unlock.`,
  render(s: Snapshot): string {
    return `tick=${s.ticks} totalClips=${s.totalClips} unsold=${s.unsoldClips} funds=${s.funds.toFixed(2)} wire=${s.wire} ops=${Math.floor(s.ops)} trust=${s.trust}`;
  },
  tools(s: Snapshot): unknown[] {
    const specs: unknown[] = [toolSpec("make_clips", "Convert wire into paperclips", { n: { type: "integer", minimum: 1 } }, ["n"])];
    for (const a of s.actions.filter((x) => x.enabled && x.id !== "make_clips")) {
      if (a.id === "buy_project") continue;
      specs.push(toolSpec(a.id, a.label || a.id, {}));
    }
    if (s.projects.some((p) => !p.purchased)) {
      specs.push(toolSpec("buy_project", "Buy a visible project", {
        id: { type: "string", enum: s.projects.filter((p) => p.affordable && !p.purchased).map((p) => p.id) },
      }, ["id"]));
    }
    for (const stat of PROBE_STATS) {
      specs.push(toolSpec(`raise_probe_${stat}`, `Raise probe ${stat}`, {}));
      specs.push(toolSpec(`lower_probe_${stat}`, `Lower probe ${stat}`, {}));
    }
    return specs;
  },
  parse(replyJsonEnvelope: string): ParseResult {
    try {
      const envelope = JSON.parse(replyJsonEnvelope) as { name: string; args: string };
      const type = envelope.name.replace(/^(raise|lower)_probe_(\w+)$/, (_m, dir: string, stat: string) =>
        stat === "harv" ? `${dir}_probe_stat` : `${dir}_probe_stat`).replace("__", "_");
      const body: Record<string, unknown> = { type };
      if (type.endsWith("_probe_stat")) {
        const stat = envelope.name.split("_").pop() ?? "";
        body.stat = stat === "harv" ? "harv" : stat;
      } else if (envelope.args && envelope.args !== "{}") {
        Object.assign(body, JSON.parse(envelope.args) as Record<string, unknown>);
      }
      const r = ActionSchema.safeParse(body);
      if (r.success) return { ok: true, action: r.data };
      return { ok: false, error: r.error.issues.map((i) => `${i.path.join(".")}:${i.message}`).join("; ").slice(0, 200) };
    } catch (e) {
      return { ok: false, error: `tool envelope unparsable: ${(e as Error).message.slice(0, 100)}` };
    }
  },
};
```

Simplify honestly during implementation: the regex dance above is noise — final version should be:
```ts
parse(replyJsonEnvelope: string): ParseResult {
  try {
    const env = JSON.parse(replyJsonEnvelope) as { name: string; args: string };
    const statMatch = env.name.match(/^(raise|lower)_probe_(speed|nav|rep|haz|fac|harv|wire|combat)$/);
    const body = statMatch
      ? { type: `${statMatch[1]}_probe_stat`, stat: statMatch[2] }
      : { type: env.name, ...(env.args && env.args !== "{}" ? JSON.parse(env.args) as Record<string, unknown> : {}) };
    const r = ActionSchema.safeParse(body);
    return r.success ? { ok: true, action: r.data } : { ok: false, error: r.error.issues.map(i => i.message).join("; ").slice(0, 200) };
  } catch (e) {
    return { ok: false, error: `tool envelope unparsable: ${(e as Error).message.slice(0, 100)}` };
  }
}
```
Use this version. Update the test to `toolsHarness.parse('{"name":"make_clips","args":"{\\"n\\":2}"}')` expecting ok:true (already does) and add `{"name":"raise_probe_speed","args":"{}"}` case expecting ok:true.

`index.ts` barrel:
```ts
export * from "./types.js";
export * from "./shared.js";
export * from "./memory.js";
export * from "./narrated.js";
export * from "./json.js";
export * from "./tools.js";
export function getHarness(id: "json" | "narrated" | "tools") {
  return id === "json" ? jsonHarness : id === "tools" ? toolsHarness : narratedHarness;
}
```

- [ ] **Step 3: Run harnesses tests**

Run: `pnpm vitest run packages/harnesses` → PASS.

- [ ] **Step 4: Commit**

```bash
git add -A && git commit -m "feat(harnesses): json + tools interfaces"
```

---

### Task 11: Runner — events, run-id, stuck detection, orchestration, CLI

**Files:** Create `packages/runner/src/runid.ts`, `events.ts`, `earlystop.ts`, `config.ts` (re-export matrix), `runner.ts`, `cli.ts`; tests `tests/runid.test.ts`, `tests/events.test.ts`, `tests/earlystop.test.ts`.

- [ ] **Step 1: Failing unit tests**

`tests/runid.test.ts`:
```ts
import { describe, it, expect } from "vitest";
import { computeRunId } from "../src/runid.js";
describe("runid", () => {
  it("is deterministic and 12 hex chars", () => {
    const a = computeRunId({ model: "m", harness: "json", seed: 1 }, "v1", "1");
    const b = computeRunId({ model: "m", harness: "json", seed: 1 }, "v1", "1");
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{12}$/);
  });
  it("differs per seed", () => {
    expect(computeRunId({ model: "m", harness: "json", seed: 1 }, "v1", "1"))
      .not.toBe(computeRunId({ model: "m", harness: "json", seed: 2 }, "v1", "1"));
  });
});
```

`tests/earlystop.test.ts`:
```ts
import { describe, it, expect } from "vitest";
import { StuckDetector } from "../src/earlystop.js";
describe("stuck detector", () => {
  it("triggers after window identical keys", () => {
    const d = new StuckDetector(3);
    expect(d.push("a")).toBe(false);
    expect(d.push("a")).toBe(false);
    expect(d.push("a")).toBe(true);
  });
  it("resets on change", () => {
    const d = new StuckDetector(2);
    d.push("a"); d.push("b"); d.push("b");
    expect(d.stuck).toBe(false);
    d.push("b");
    expect(d.stuck).toBe(true);
  });
});
```

`tests/events.test.ts`:
```ts
import { describe, it, expect } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { EventLog } from "../src/events.js";
describe("event log", () => {
  it("appends readable jsonl and reads back", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "ev"));
    const log = new EventLog(dir, "abc123");
    log.append({ t: "run_start", tsWall: Date.now() });
    log.append({ t: "action", seq: 1, result: "ok", detail: "x" });
    await log.flush();
    const lines = (await import("node:fs/promises")).readFile(path.join(dir, "abc123.jsonl"), "utf8").then((s) => s.trim().split("\n"));
    expect((await lines).length).toBe(2);
    expect(JSON.parse((await lines)[0] ?? "{}").t).toBe("run_start");
  });
});
```

Run: FAIL.

- [ ] **Step 2: Implement runid.ts, earlystop.ts, events.ts**

`runid.ts`:
```ts
import { createHash } from "node:crypto";
export function computeRunId(e: { model: string; harness: string; seed: number }, configVersion: string, schemaVersion: string): string {
  return createHash("sha256").update([e.model, e.harness, e.seed, configVersion, schemaVersion].join("|")).digest("hex").slice(0, 12);
}
```

`earlystop.ts`:
```ts
export class StuckDetector {
  count = 0;
  lastKey: string | null = null;
  constructor(private window: number) {}
  push(stateKey: string): boolean {
    if (stateKey === this.lastKey) this.count++;
    else { this.lastKey = stateKey; this.count = 1; }
    this.stuck = this.count >= this.window;
    return this.stuck;
  }
  stuck = false;
  reset(): void { this.count = 0; this.lastKey = null; this.stuck = false; }
}
export function snapshotStateKey(s: { funds: number; unsoldClips: number; ticks: number; buildings: Record<string, number>; probes: { count: number } }): string {
  return JSON.stringify([Math.round(s.funds), Math.round(s.unsoldClips), s.probes.count, Object.values(s.buildings).map((v) => Math.round(v))]);
}
```

`events.ts`:
```ts
import { appendFile, mkdir } from "node:fs/promises";
import path from "node:path";

export type RunEvent =
  | { t: "run_start"; tsWall: number; meta?: Record<string, unknown> }
  | { t: "obs"; seq: number; ticks: number; trigger: string }
  | { t: "llm_req"; seq: number; model: string }
  | { t: "llm_resp"; seq: number; usage: { prompt_tokens: number; completion_tokens: number; total_tokens: number } }
  | { t: "action"; seq: number; result: string; detail: string; action?: unknown }
  | { t: "milestone"; id: string; ticks: number }
  | { t: "checkpoint"; ticks: number }
  | { t: "error"; message: string }
  | { t: "budget_exhausted"; usage: Record<string, number> }
  | { t: "stuck"; ticks: number }
  | { t: "run_end"; reason: string; ticks: number; totals: Record<string, number> };

export class EventLog {
  private buf: RunEvent[] = [];
  readonly file: string;
  constructor(dir: string, runId: string) { this.file = path.join(dir, `${runId}.jsonl`); }
  append(e: RunEvent): void { this.buf.push(e); process.stderr.write(`[evt] ${e.t}\n`); }
  async flush(): Promise<void> {
    if (!this.buf.length) return;
    await mkdir(path.dirname(this.file), { recursive: true });
    await appendFile(this.file, this.buf.map((e) => JSON.stringify(e)).join("\n") + "\n");
    this.buf = [];
  }
}
```

- [ ] **Step 3: Implement runner.ts**

```ts
import { mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { PaperclipEnv } from "@pb/env";
import { stageOf, type Action, type Snapshot } from "@pb/env";
import { getHarness, type ParseResult } from "@pb/harnesses";
import { ConversationBuffer } from "@pb/harnesses";
import { OpenRouterClient, CapsAccountant, getModel } from "@pb/agents";
import type { MatrixConfig } from "@pb/env";
import { computeRunId } from "./runid.js";
import { EventLog } from "./events.js";
import { StuckDetector, snapshotStateKey } from "./earlystop.js";
import { scriptedDecision } from "./bots/scripted.js";
import { detectMilestones } from "@pb/score";

export interface Entry { model: string; harness: "json" | "narrated" | "tools"; seed: number; }

const REPAIR_LIMIT = 2;

export async function runEntry(
  entry: Entry,
  cfg: MatrixConfig,
  resultsRoot: string,
  opts: { agent: "llm" | "scripted"; apiKey?: string },
): Promise<{ runId: string; status: string; primaryScore: number }> {
  const runId = computeRunId(entry, cfg.configVersion, "1");
  const runDir = path.join(resultsRoot, "runs", runId);
  await mkdir(runDir, { recursive: true });
  const doneMarker = path.join(runDir, "summary.json");
  if (existsSync(doneMarker)) {
    const s = JSON.parse(await import("node:fs/promises").then((f) => f.readFile(doneMarker, "utf8")));
    return { runId, status: s.status, primaryScore: s.primaryScore };
  }
  const log = new EventLog(runDir, runId);
  const env = await PaperclipEnv.create({ tickFactor: cfg.env.tickFactor, headless: cfg.env.headless });
  const harness = getHarness(entry.harness);
  const caps = new CapsAccountant(cfg.caps);
  const model = entry.model === "scripted" ? null : getModel(entry.model);
  const client = model && opts.agent === "llm" ? new OpenRouterClient({ apiKey: opts.apiKey ?? process.env.OPENROUTER_API_KEY ?? "" }) : null;
  const buffer = new ConversationBuffer(harness.systemPrompt());
  const stuck = new StuckDetector(30);
  let prevSnap: Snapshot | null = null;
  let seq = 0;
  let endReason: string | null = null;
  const milestonesHit = new Set<string>();

  log.append({ t: "run_start", tsWall: Date.now(), meta: { ...entry, agent: opts.agent, tickFactor: cfg.env.tickFactor, configVersion: cfg.configVersion } });

  await env.newRun();
  try {
    while (!endReason && seq < cfg.maxDecisions) {
      const snap = await env.snapshot();
      seq++;
      if (prevSnap) {
        for (const id of detectMilestones(prevSnap, snap)) {
          if (!milestonesHit.has(id)) {
            milestonesHit.add(id);
            buffer.noteMilestone(id);
            log.append({ t: "milestone", id, ticks: snap.ticks });
          }
        }
        if (stageOf(prevSnap) !== stageOf(snap)) buffer.noteStage(stageOf(snap));
      }
      log.append({ t: "obs", seq, ticks: snap.ticks, trigger: "cadence" });

      let action: Action = { type: "noop" };
      let parseError: string | null = null;
      if (!client || !model) {
        action = scriptedDecision(snap);
      } else {
        if (caps.exceeded()) { endReason = "budget_exhausted"; log.append({ t: "budget_exhausted", usage: { ...caps.used } }); break; }
        const obs = harness.render(snap);
        let reply = null;
        for (let attempt = 0; attempt <= REPAIR_LIMIT; attempt++) {
          log.append({ t: "llm_req", seq, model: entry.model });
          const res = await client.complete({
            model: entry.model,
            messages: parseError ? [...buffer.compose(obs), { role: "user", content: `Your previous reply was invalid: ${parseError}. Reply again with one valid action.` }] : buffer.compose(obs),
            tools: harness.tools ? harness.tools(snap) : undefined,
          });
          log.append({ t: "llm_resp", seq, usage: res.usage });
          caps.recordUsage(model, res.usage.prompt_tokens, res.usage.completion_tokens);
          const parsed: ParseResult =
            harness.id === "tools"
              ? parseToolCall(harness, res)
              : harness.parse(res.content);
          if (parsed.ok) { action = parsed.action; parseError = null; reply = res.content; break; }
          parseError = parsed.error;
        }
        if (parseError) action = { type: "noop" };
        buffer.push(obs, reply ?? "");
      }

      const res = await env.execute(action, snap);
      log.append({ t: "action", seq, result: res.ok ? "ok" : res.reason, detail: res.detail, action });

      const key = snapshotStateKey(snap);
      if (stuck.push(key)) { endReason = "stuck"; log.append({ t: "stuck", ticks: snap.ticks }); }
      if (snap.exploredPct >= 99.999 && stageOf(snap) === 3) { endReason = "endgame"; }
      if (seq % cfg.env.checkpointEveryDecisions === 0) {
        await env.checkpoint();
        log.append({ t: "checkpoint", ticks: snap.ticks });
      }
      prevSnap = snap;
    }
  } catch (e) {
    endReason = "crashed";
    log.append({ t: "error", message: (e as Error).message.slice(0, 300) });
  } finally {
    await env.close();
  }
  if (!endReason) endReason = "max_decisions";
  log.append({ t: "run_end", reason: endReason, ticks: prevSnap?.ticks ?? 0, totals: { decisions: seq, ...caps.used } });
  await log.flush();
  const { summarizeEvents } = await import("@pb/score");
  const summary = summarizeEvents(log.file, { runId, ...entry, agent: opts.agent });
  await import("node:fs/promises").then((f) => f.writeFile(doneMarker, JSON.stringify(summary, null, 2)));
  return { runId, status: summary.status, primaryScore: summary.primaryScore };
}

function parseToolCall(harness: { parse(s: string): ParseResult }, res: { toolCalls: Array<{ name: string; args: string }> | null }): ParseResult {
  const tc = res.toolCalls?.[0];
  if (!tc) return { ok: false, error: "no tool call in response" };
  return harness.parse(JSON.stringify({ name: tc.name, args: tc.args }));
}
```

- [ ] **Step 4: CLI**

`cli.ts`:
```ts
import { DEFAULT_MATRIX, type MatrixConfig } from "@pb/env";
import { runEntry } from "./runner.js";

interface Args { agent: "llm" | "scripted"; model: string; harness: "json" | "narrated" | "tools"; seeds: number[]; maxDecisions?: number; }
function parseArgs(argv: string[]): Args {
  const get = (k: string) => argv.find((a) => a.startsWith(`--${k}=`))?.split("=")[1];
  return {
    agent: (get("agent") as "llm" | "scripted") ?? "llm",
    model: get("model") ?? "openai/gpt-4o-mini",
    harness: (get("harness") as Args["harness"]) ?? "narrated",
    seeds: (get("seeds") ?? "1").split(",").map(Number),
    maxDecisions: get("max") ? Number(get("max")) : undefined,
  };
}
export async function main(): Promise<void> {
  const a = parseArgs(process.argv.slice(2));
  const cfg: MatrixConfig = { ...DEFAULT_MATRIX, configVersion: "v1", maxDecisions: a.maxDecisions ?? DEFAULT_MATRIX.maxDecisions, entries: [] };
  for (const seed of a.seeds) cfg.entries.push({ model: a.model, harness: a.harness, seed });
  for (const e of cfg.entries) {
    const r = await runEntry(e, cfg, "results", { agent: a.agent });
    console.log(`${r.runId} ${r.status} score=${r.primaryScore}`);
  }
}
if (import.meta.url === `file://${process.argv[1]}`) await main();
```

Root `package.json` scripts addition:
```json
"bench": "tsx packages/runner/src/cli.ts"
```

- [ ] **Step 5: Free end-to-end check through the whole pipeline**

Run: `pnpm bench --agent=scripted --model=scripted --harness=narrated --max=40`
Expected: completes; prints `<runid> max_decisions|stuck score=<n>`; `results/runs/<runid>/summary.json` exists with milestones detected (at minimum `first_clip`); `.jsonl` log present. This exercises runner + scorer integration without any API cost.

- [ ] **Step 6: Commit**

```bash
git add -A && git commit -m "feat(runner): orchestrated runs, event logs, CLI, scripted e2e"
```

---

### Task 12: Scoring — milestones, summarizer, aggregation

**Files:** Create `packages/score/src/milestones.ts`, `src/score.ts`, `src/aggregate.ts`, `src/index.ts`; tests `tests/milestones.test.ts`, `tests/score.test.ts`.

- [ ] **Step 1: Failing milestone tests**

`tests/milestones.test.ts`:
```ts
import { describe, it, expect } from "vitest";
import { detectMilestones, MILESTONES } from "../src/milestones.js";
import type { Snapshot } from "@pb/env";
import { snapFixture } from "../fixtures.js";

describe("milestones", () => {
  it("sum of weights is 1000", () => {
    expect(Object.values(MILESTONES).reduce((a, b) => a + b, 0)).toBe(1000);
  });
  it("detects first_clip and auto_1", () => {
    const prev = snapFixture();
    const curr = { ...snapFixture(), totalClips: 1, clips: 1, buildings: { ...snapFixture().buildings, clipmakerLevel: 1 } };
    const ids = detectMilestones(prev, curr as Snapshot);
    expect(ids).toContain("first_clip");
    expect(ids).toContain("auto_1");
  });
  it("detects stage transitions and probe launch", () => {
    const prev = snapFixture();
    const curr = { ...snapFixture(), flags: { ...snapFixture().flags, humanFlag: 0, spaceFlag: 1 }, probes: { ...snapFixture().probes, count: 3 } };
    const ids = detectMilestones(prev, curr as Snapshot);
    expect(ids).toContain("stage2_enter");
    expect(ids).toContain("probe_launched");
  });
  it("detects exploration thresholds", () => {
    const prev = snapFixture();
    const curr = { ...snapFixture(), exploredPct: 51 };
    expect(detectMilestones(prev, curr as Snapshot)).toEqual(expect.arrayContaining(["space_25", "space_50"]));
  });
});
```

Shared `fixtures.ts` (both packages need it; put in `packages/score/fixtures.ts` and reuse in env tests by copy): same snapshot literal as Task 9 test.

Run: FAIL.

- [ ] **Step 2: Implement milestones.ts**

```ts
import type { Snapshot } from "@pb/env";

export const MILESTONES: Record<string, number> = {
  first_clip: 5,
  auto_1: 15,
  projects_open: 30,
  stage2_enter: 100,
  stage2_complete: 150,
  probe_launched: 250,
  space_25: 100,
  space_50: 75,
  space_75: 75,
  endgame: 200,
};

export function detectMilestones(prev: Snapshot, curr: Snapshot): string[] {
  const out: string[] = [];
  const was = (cond: (s: Snapshot) => boolean) => cond(curr) && !cond(prev);
  if (was((s) => s.totalClips >= 1)) out.push("first_clip");
  if (was((s) => s.buildings.clipmakerLevel >= 1)) out.push("auto_1");
  if (was((s) => s.projects.some((p) => p.purchased))) out.push("projects_open");
  if (was((s) => s.flags.humanFlag === 0)) out.push("stage2_enter");
  if (was((s) => s.flags.humanFlag === 0 && s.matter.available <= 0 && s.matter.acquired <= 0 && s.flags.spaceFlag === 1)) out.push("stage2_complete");
  if (was((s) => s.probes.count >= 1)) out.push("probe_launched");
  if (was((s) => s.exploredPct >= 25)) out.push("space_25");
  if (was((s) => s.exploredPct >= 50)) out.push("space_50");
  if (was((s) => s.exploredPct >= 75)) out.push("space_75");
  if (was((s) => s.exploredPct >= 99.999 && s.flags.spaceFlag === 1)) out.push("endgame");
  return out;
}
```

- [ ] **Step 3: Failing scorer test + implement score.ts**

`tests/score.test.ts`:
```ts
import { describe, it, expect } from "vitest";
import { scoreFromMilestonesAndClips, summarizeLines } from "../src/score.js";

describe("scorer math", () => {
  it("computes primary score with clip bonus capped at 200", () => {
    expect(scoreFromMilestonesAndClips(["first_clip", "probe_launched"], 1e12)).toBe(265 + 200);
    expect(scoreFromMilestonesAndClips([], 0)).toBe(0);
  });
  it("summarizes synthetic jsonl lines", () => {
    const lines = [
      JSON.stringify({ t: "run_start", tsWall: 1 }),
      JSON.stringify({ t: "milestone", id: "first_clip", ticks: 10 }),
      JSON.stringify({ t: "action", seq: 1, result: "ok", detail: "" }),
      JSON.stringify({ t: "run_end", reason: "max_decisions", ticks: 5000, totals: { decisions: 3, promptTokens: 10, completionTokens: 5, usdEstimate: 0.001, calls: 1 } }),
    ];
    const s = summarizeLines(lines, { runId: "x", model: "m", harness: "narrated", seed: 1, agent: "scripted" });
    expect(s.primaryScore).toBeGreaterThanOrEqual(5);
    expect(s.status).toBe("completed_max");
    expect(s.milestones.first_clip).toBe(10);
  });
});
```

`score.ts`:
```ts
import { readFile } from "node:fs/promises";
import { MILESTONES } from "./milestones.js";

export function clipBonus(totalClips: number): number {
  return Math.min(200, Math.floor(40 * Math.log10(1 + Math.max(0, totalClips))));
}
export function scoreFromMilestonesAndClips(ids: string[], totalClips: number): number {
  return ids.reduce((a, id) => a + (MILESTONES[id] ?? 0), 0) + clipBonus(totalClips);
}

export interface RunSummaryInput { runId: string; model: string; harness: string; seed: number; agent: string; }
export interface RunSummary extends RunSummaryInput {
  status: string;
  primaryScore: number;
  milestones: Record<string, number>;
  milestonePoints: number;
  totalClips: number;
  ticksUsed: number;
  tokens: { prompt: number; completion: number };
  usdEstimate: number;
  llmCalls: number;
}

export function summarizeLines(lines: string[], input: RunSummaryInput): RunSummary {
  let milestones: Record<string, number> = {};
  let totalClips = 0;
  let ticks = 0;
  let tokensP = 0, tokensC = 0, calls = 0, usd = 0;
  let reason = "incomplete";
  for (const l of lines) {
    let e: Record<string, any>;
    try { e = JSON.parse(l); } catch { continue; }
    if (e.t === "milestone") milestones[e.id] = e.ticks;
    if (e.t === "llm_resp") { tokensP += e.usage?.prompt_tokens ?? 0; tokensC += e.usage?.completion_tokens ?? 0; calls++; }
    if (e.t === "run_end") { reason = e.reason; ticks = e.ticks; totalClips = e.totals?.totalClips ?? 0; usd = e.totals?.usdEstimate ?? usd; }
  }
  const ids = Object.keys(milestones);
  const statusMap: Record<string, string> = {
    endgame: "completed_endgame", max_decisions: "completed_max", stuck: "stuck",
    budget_exhausted: "budget_exhausted", crashed: "crashed",
  };
  return {
    ...input,
    status: statusMap[reason] ?? reason,
    primaryScore: scoreFromMilestonesAndClips(ids, totalClips),
    milestones,
    milestonePoints: ids.reduce((a, id) => a + (MILESTONES[id] ?? 0), 0),
    totalClips, ticksUsed: ticks,
    tokens: { prompt: tokensP, completion: tokensC },
    usdEstimate: usd, llmCalls: calls,
  };
}

export async function summarizeEvents(jsonlPath: string, input: RunSummaryInput): Promise<RunSummary> {
  const text = await readFile(jsonlPath, "utf8");
  return summarizeLines(text.split("\n"), input);
}
```

Gap flagged: `run_end.totals.totalClips` must be populated by the runner — in Task 11's `runner.ts`, change the final append to include it:
```ts
log.append({ t: "run_end", reason: endReason, ticks: prevSnap?.ticks ?? 0, totals: { decisions: seq, ...caps.used, totalClips: prevSnap?.totalClips ?? 0 } });
```

- [ ] **Step 4: aggregate.ts + index.ts**

`aggregate.ts`:
```ts
import { readdir, readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import type { RunSummary } from "./score.js";

export async function mergeResults(resultsRoot: string): Promise<string> {
  const runsDir = path.join(resultsRoot, "runs");
  await mkdir(runsDir, { recursive: true });
  const ids = await readdir(runsDir);
  const runs: RunSummary[] = [];
  for (const id of ids) {
    try {
      const raw = await readFile(path.join(runsDir, id, "summary.json"), "utf8");
      runs.push(JSON.parse(raw) as RunSummary);
    } catch { /* skip incomplete */ }
  }
  runs.sort((a, b) => b.primaryScore - a.primaryScore);
  const out = { generatedAt: new Date().toISOString(), configVersion: "v1", runs };
  const dest = path.join(resultsRoot, "results.json");
  await writeFile(dest, JSON.stringify(out, null, 2));
  return dest;
}
```

`index.ts` barrel re-exports `milestones.js`, `score.js`, `aggregate.js`.

- [ ] **Step 5: Run all score tests + full suite**

Run: `pnpm test`
Expected: PASS across packages (browser gate skipped unless `-t scripted` invoked explicitly; it is `runIf`-guarded and slow — run it once more manually: `pnpm vitest run packages/env/tests/scripted-bot.test.ts`).

- [ ] **Step 6: Commit**

```bash
git add -A && git commit -m "feat(score): milestone ladder, summarizer, results aggregation"
```

---

### Task 13: Paid smoke run + README finalization

**Files:** Modify root `README.md`; no new source beyond smoke convenience script `packages/runner/scripts/smoke.ts`.

- [ ] **Step 1: Smoke script**

```ts
import { runEntry } from "../src/runner.js";
import { DEFAULT_MATRIX } from "@pb/env";
import { mergeResults } from "@pb/score";

const key = process.env.OPENROUTER_API_KEY;
if (!key) {
  console.error("Set OPENROUTER_API_KEY (.env) to run the paid smoke test.");
  process.exit(1);
}
const model = process.argv[2] ?? "openai/gpt-4o-mini";
const harness = (process.argv[3] ?? "narrated") as "json" | "narrated" | "tools";
const cfg = { ...DEFAULT_MATRIX, configVersion: "smoke-v1", maxDecisions: 60, entries: [] };
const r = await runEntry({ model, harness, seed: 1 }, cfg, "results", { agent: "llm", apiKey: key });
console.log("run:", r);
console.log("merged:", await mergeResults("results"));
```

Add root script: `"smoke": "tsx packages/runner/scripts/smoke.ts"`.

- [ ] **Step 2: Execute paid smoke (requires key, ~$0.05–0.50)**

Run: `pnpm smoke openai/gpt-4o-mini narrated`
Expected: run completes 60 decisions or stops earlier (budget/stuck); `results/results.json` created; summary shows at least `first_clip` and likely `auto_1`; est. cost well under $1. If the model flails (all noop), inspect `.jsonl` `llm_resp`/`action` pairs and tighten the narrated prompt wording — iterate prompt only, keep protocol fixed.

- [ ] **Step 3: README finalization**

Expand `README.md` with: benchmark conditions (tickFactor, cadence, caps, scoring table), how to add models (registry), how to run sweeps (`pnpm bench --model=... --harness=json --seeds=1,2,3`), data flow to `results.json`, phase-2 website note, attribution block, and license split statement (code MIT; game assets belong to Frank Lantz / Everybody House Games and are fetched, not committed).

- [ ] **Step 4: Full verification pass**

Run: `pnpm typecheck && pnpm test && pnpm bench --agent=scripted --model=scripted --harness=json --max=30`
Expected: typecheck clean; unit suites green; scripted pipeline produces a fresh summary + merged results.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: paid smoke entrypoint, docs, benchmark conditions"
```

---

## Self-Review Notes (fixed inline)

- Spec coverage: env layer (Tasks 2–7), harnesses (9–10), agents/OpenRouter (8), runner+resume+early-stop (11), composite scoring + results contract (12), <$50 posture via free gates + tiny smoke (13), website contract fixed via `results/results.json` shape in aggregate.ts. Vision harness + sliders/reboots/power management remain documented deferrals per spec §2 Non-goals and §5.1 action enum notes.
- Placeholder scan: none remaining; two intentional P1-verification items from the spec were resolved during plan-time discovery (loop mechanism, explored% source).
- Type consistency: `Action`/`Snapshot` defined once in `env/schema.ts`; harness `ParseResult` reused by runner; `RunSummary` produced by score and consumed by aggregate; runner emits `run_end.totals.totalClips` required by scorer (fix applied in Task 11 text above).
