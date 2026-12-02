import path from "node:path";
import { CHECKPOINTS, DEFAULT_MATRIX } from "@pb/env";

export type PlayHarness = "json" | "narrated" | "tools";

export interface StartArgs {
  harness: PlayHarness;
  seed: number;
  label: string;
  /** Self-declared model behind the agent (free-form id). */
  model: string;
  /** Absolute results root. */
  results: string;
  /** The run's target: a checkpoint value (decisions). */
  max: number;
}

const KEYS = ["harness", "seed", "label", "model", "results", "max"];
export const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/+@-]{0,79}$/;

export function parseStartArgs(argv: string[], cwd: string = process.cwd()): StartArgs {
  const out: StartArgs = {
    harness: "narrated",
    seed: 1,
    label: "",
    model: "",
    results: path.resolve(cwd, "results"),
    max: DEFAULT_MATRIX.maxDecisions,
  };
  for (const raw of argv) {
    const m = raw.match(/^--([a-zA-Z]+)=(.*)$/);
    if (!m?.[1] || m[2] === undefined) throw new Error(`invalid argument '${raw}' (use --name=value)`);
    const [key, value] = [m[1], m[2]];
    if (!KEYS.includes(key)) throw new Error(`unknown argument '--${key}'`);
    if (value === "") throw new Error(`invalid value for '--${key}'`);
    if (key === "harness") {
      if (value !== "json" && value !== "narrated" && value !== "tools") throw new Error(`invalid harness '${value}' (json, narrated or tools)`);
      out.harness = value;
    } else if (key === "seed") {
      if (!/^\d+$/.test(value) || Number(value) < 1) throw new Error(`invalid seed '${value}' (positive integer)`);
      out.seed = Number(value);
    } else if (key === "max") {
      if (!/^\d+$/.test(value) || !CHECKPOINTS.includes(Number(value))) throw new Error(`invalid max '${value}' (a checkpoint: ${CHECKPOINTS.join(", ")})`);
      out.max = Number(value);
    } else if (key === "model") {
      if (!MODEL_RE.test(value.trim())) throw new Error(`invalid model '${value}' (1-80 characters: letters, digits and . _ : / + @ -, e.g. claude-opus-5-5)`);
      out.model = value.trim();
    } else if (key === "label") out.label = value.trim();
    else out.results = path.resolve(cwd, value);
  }
  if (out.label === "") throw new Error('missing --label="<your name and model>"');
  if (out.model === "") throw new Error('missing --model=<id of the model you are, e.g. claude-opus-5-5>');
  return out;
}
