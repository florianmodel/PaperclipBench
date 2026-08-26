import { runEntry } from "../src/runner.js";
import { loadEnvFile } from "../src/envfile.js";
import { DEFAULT_MATRIX } from "@pb/env";
import { mergeResults } from "@pb/score";

loadEnvFile();
const key = process.env.OPENROUTER_API_KEY;
if (!key) {
  console.error("Set OPENROUTER_API_KEY (cp .env.example .env) to run the paid smoke test.");
  process.exit(1);
}
const model = process.argv[2] ?? "openai/gpt-4o-mini";
const harness = (process.argv[3] ?? "narrated") as "json" | "narrated" | "tools";
const cfg = { ...DEFAULT_MATRIX, configVersion: "smoke-v1", maxDecisions: 60, entries: [] };
const r = await runEntry({ model, harness, seed: 1 }, cfg, "results", { agent: "llm", apiKey: key });
console.log("run:", JSON.stringify(r));
console.log("merged:", await mergeResults("results", "smoke-v1"));
