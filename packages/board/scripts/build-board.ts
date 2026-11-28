import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { buildBoard } from "../src/board.js";
import { loadVerify } from "../src/verifier.js";

const args = new Map<string, string>();
for (const a of process.argv.slice(2)) {
  const m = /^--([^=]+)(?:=(.*))?$/.exec(a);
  if (m) args.set(m[1]!, m[2] ?? "true");
}
const root = path.resolve(import.meta.dirname, "../../..");
const submissionsDir = path.resolve(args.get("submissions") ?? path.join(root, "submissions"));
const out = path.resolve(args.get("out") ?? path.join(root, "apps/web/board.json"));

const verify = args.has("verify") ? (await loadVerify()).verifySubmissionDir : undefined;
const board = await buildBoard({
  submissionsDir,
  warn: (m) => console.warn(`warning: ${m}`),
  ...(verify
    ? { verify: (dir: string, github: string) => verify(dir, { github, skipReplay: true, official: path.join(submissionsDir, "official.json") }) }
    : {}),
});
await mkdir(path.dirname(out), { recursive: true });
await writeFile(out, JSON.stringify(board, null, 2) + "\n");
console.log(`board: ${board.tracks.model.length} model rows, ${board.tracks.agent.length} agent rows -> ${out}`);
