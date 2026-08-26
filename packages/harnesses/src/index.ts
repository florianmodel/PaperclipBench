export * from "./types.js";
export * from "./shared.js";
export * from "./memory.js";
export * from "./narrated.js";
export * from "./json.js";
export * from "./tools.js";

import { JsonHarness } from "./json.js";
import { NarratedHarness } from "./narrated.js";
import { ToolsHarness } from "./tools.js";
import type { Harness } from "./types.js";

const singletons: Record<Harness["id"], () => Harness> = {
  json: () => new JsonHarness(),
  narrated: () => new NarratedHarness(),
  tools: () => new ToolsHarness(),
};

const cache = new Map<Harness["id"], Harness>();

export function getHarness(id: Harness["id"]): Harness {
  let h = cache.get(id);
  if (!h) {
    h = singletons[id]();
    cache.set(id, h);
  }
  return h;
}
