import { createHash } from "node:crypto";

export function computeRunId(
  e: { model: string; harness: string; seed: number },
  configVersion: string,
  schemaVersion: string,
): string {
  return createHash("sha256")
    .update([e.model, e.harness, e.seed, configVersion, schemaVersion].join("|"))
    .digest("hex")
    .slice(0, 12);
}
