// Rebuild a run that crashed because the provider refused the key (out of
// credit or over the key's limit) before v0.2.0 handled that as a clean stop.
//
// The run is played again through the current runner with no API calls: each
// model request is answered with the reply recorded in the crashed log, and
// the request that was refused is refused again. Every request must hash to
// the logged reqHash, so the rebuild stops if anything differs. The game is
// deterministic, so the new log is exactly what the fixed runner would have
// written for the same replies; it ends as budget_exhausted and verifies.
//
// Usage: pnpm tsx packages/runner/scripts/rebuild-refused.ts <crashedRunDir> --results=<newResultsRoot>
import { readFileSync } from "node:fs";
import path from "node:path";
import { ProviderRefusedError, type CompleteRequest, type CompleteResult } from "@pb/agents";
import { DEFAULT_MATRIX, capsForDecisions, type MatrixConfig } from "@pb/env";
import { runEntry } from "../src/runner.js";
import { sha256Hex } from "../src/session.js";

type Ev = Record<string, any>;
const dir = process.argv[2];
const results = process.argv.find((a) => a.startsWith("--results="))?.slice(10);
if (!dir || !results) {
  console.error("usage: rebuild-refused.ts <crashedRunDir> --results=<newResultsRoot>");
  process.exit(2);
}
const runId = path.basename(path.resolve(dir));
const events: Ev[] = readFileSync(path.join(dir, `${runId}.jsonl`), "utf8").trim().split("\n").map((l) => JSON.parse(l));
const start = events.find((e) => e.t === "run_start");
const end = events.find((e) => e.t === "run_end");
const error = events.filter((e) => e.t === "error").pop();
if (!start || end?.reason !== "crashed" || !error) throw new Error("not a crashed run with an error event");
const status = Number(/\((\d{3})\)/.exec(String(error.message))?.[1]);
if (![401, 402, 403].includes(status)) throw new Error(`the crash was not a provider refusal: ${error.message}`);

const reqs = events.filter((e) => e.t === "llm_req");
const resps = new Map(events.filter((e) => e.t === "llm_resp").map((e) => [`${e.seq}:${e.attempt}`, e]));
const refusedAt = reqs.findIndex((r) => !resps.has(`${r.seq}:${r.attempt}`));
if (refusedAt !== reqs.length - 1) throw new Error("expected exactly one unanswered request, at the end");

let call = 0;
const client = {
  async complete(req: CompleteRequest): Promise<CompleteResult> {
    const logged = reqs[call];
    if (!logged) throw new Error(`more requests than the original run made (${call + 1})`);
    const hash = sha256Hex(JSON.stringify(req.messages));
    if (hash !== logged.reqHash) throw new Error(`request ${call + 1} (seq ${logged.seq}) differs from the original run`);
    call++;
    if (call - 1 === refusedAt) throw new ProviderRefusedError(status, String(error.message));
    const r = resps.get(`${logged.seq}:${logged.attempt}`)!;
    return { content: r.content, toolCalls: r.toolCalls ?? null, usage: r.usage };
  },
};

const meta = start.meta;
const cfg: MatrixConfig = {
  ...DEFAULT_MATRIX,
  maxDecisions: meta.target,
  caps: meta.caps ?? capsForDecisions(meta.target, DEFAULT_MATRIX.caps),
  entries: [],
};
const entry = { model: meta.model, harness: meta.harness, seed: meta.seed };
const result = await runEntry(entry, cfg, results, { agent: "llm", client });
if (call !== reqs.length) throw new Error(`rebuild made ${call} requests, the original made ${reqs.length}`);
console.log(`${result.runId} ${result.status} score=${result.primaryScore} (rebuilt from ${runId}; ${call} requests matched)`);
