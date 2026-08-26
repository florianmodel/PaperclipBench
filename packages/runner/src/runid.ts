import { createHash } from "node:crypto";

export function computeRunId(
  e: { model: string; harness: string; seed: number; provider?: string },
  configVersion: string,
  schemaVersion: string,
): string {
  return createHash("sha256")
    .update([e.model, e.provider ?? "", e.harness, e.seed, configVersion, schemaVersion].join("|"))
    .digest("hex")
    .slice(0, 12);
}
