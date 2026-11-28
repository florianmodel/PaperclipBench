import { readFileSync } from "node:fs";

export interface OfficialConfig {
  configVersion: string;
  conditions: Record<string, { track: "model" | "agent"; harness?: string; note?: string }>;
  seeds: number[];
}

export function loadOfficial(path: string): OfficialConfig {
  const raw = JSON.parse(readFileSync(path, "utf8")) as Partial<OfficialConfig>;
  if (typeof raw.configVersion !== "string") throw new Error("official.json: configVersion missing");
  if (!raw.conditions || typeof raw.conditions !== "object") throw new Error("official.json: conditions missing");
  if (!Array.isArray(raw.seeds) || !raw.seeds.every((s) => typeof s === "number")) throw new Error("official.json: seeds must be numbers");
  for (const [id, c] of Object.entries(raw.conditions)) {
    if (c?.track !== "model" && c?.track !== "agent") throw new Error(`official.json: condition ${id} has invalid track`);
  }
  return raw as OfficialConfig;
}
