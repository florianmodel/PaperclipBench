import { readFile } from "node:fs/promises";
import path from "node:path";
import { runEntry } from "../src/runner.js";
import { loadEnvFile } from "../src/envfile.js";
import { DEFAULT_MATRIX, capsForDecisions } from "@pb/env";
import { conditionId, mergeResults, type RunSummary } from "@pb/score";

loadEnvFile();
const provider = (process.argv[4] ?? (process.argv[2]?.startsWith("opencode/") ? "opencode" : "openrouter")) as "openrouter" | "opencode";
const key = process.env[provider === "opencode" ? "OPENCODE_API_KEY" : "OPENROUTER_API_KEY"];
if (!key) {
  console.error(`Set ${provider === "opencode" ? "OPENCODE_API_KEY" : "OPENROUTER_API_KEY"} (cp .env.example .env) to run the paid smoke test.`);
  process.exit(1);
}
const model = process.argv[2] ?? "openai/gpt-4o-mini";
const harness = (process.argv[3] ?? "narrated") as "json" | "narrated" | "tools";
const cfg = { ...DEFAULT_MATRIX, configVersion: "smoke-v1", maxDecisions: 60, caps: capsForDecisions(60), entries: [] };
const r = await runEntry({ model, provider, harness, seed: 1 }, cfg, "results", { agent: "llm", apiKey: key });
console.log("run:", JSON.stringify(r));
if (r.status === "crashed") {
  process.exitCode = 1;
} else {
  const summary = JSON.parse(await readFile(path.join("results", "runs", r.runId, "summary.json"), "utf8")) as RunSummary;
  const selectedCondition = conditionId(summary);
  if (!selectedCondition) throw new Error("Smoke summary is missing valid condition provenance");
  console.log("merged:", await mergeResults("results", { conditionId: selectedCondition }));
}
