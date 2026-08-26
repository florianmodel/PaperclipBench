import { createHash } from "node:crypto";

function stable(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj).sort().map((k) => `${JSON.stringify(k)}:${stable(obj[k])}`).join(",")}}`;
}

export function computeRunId(
  e: { model: string; harness: string; seed: number; provider?: string },
  configVersion: string,
  schemaVersion: string,
  effectiveConfig?: unknown,
): string {
  const config = effectiveConfig === undefined ? "" : stable(effectiveConfig);
  return createHash("sha256")
    .update(JSON.stringify([e.model, e.provider ?? "", e.harness, e.seed, configVersion, schemaVersion, config]))
    .digest("hex")
    .slice(0, 12);
}
