import { resolveWaitTicks, type EnvConfig } from "@pb/env";
import { getHarness, type Harness } from "@pb/harnesses";
import { computeConditionId, summarizeLines, type RunCondition } from "@pb/score";
import type { OfficialConfig } from "./official.js";
import { isRecord, stable, type Ev } from "./util.js";

export function trackOf(agent: unknown): "model" | "agent" | undefined {
  return agent === "external" ? "agent" : agent === "llm" ? "model" : undefined;
}

/** Check 2: the run's condition, seed and config version are listed as official. */
export function checkOfficial(summary: Ev, official: OfficialConfig, track: "model" | "agent" | undefined): string[] {
  const errors: string[] = [];
  const cond = summary.condition as RunCondition | undefined;
  const id = cond ? computeConditionId(cond) : undefined;
  if (!id) return ["official: summary.condition is missing or malformed"];
  const entry = official.conditions[id];
  if (!entry) errors.push(`official: condition ${id.slice(0, 12)} is not listed in official.json`);
  else {
    if (track && entry.track !== track) errors.push(`official: condition is listed for track ${entry.track}, run is ${track}`);
    if (entry.harness && entry.harness !== cond!.harness) errors.push(`official: harness ${cond!.harness} != required ${entry.harness}`);
  }
  if (!official.seeds.includes(summary.seed)) errors.push(`official: seed ${String(summary.seed)} not in [${official.seeds.join(",")}]`);
  if (cond!.configVersion !== official.configVersion) errors.push(`official: configVersion ${cond!.configVersion} != ${official.configVersion}`);
  return errors;
}

/** Check 3 + 4: structural integrity of the event log and, on the model track, the parse check. */
export function checkIntegrity(events: Ev[], summary: Ev | undefined, track: "model" | "agent" | undefined): string[] {
  const errors: string[] = [];
  const start = events.filter((e) => e.t === "run_start");
  const ends = events.filter((e) => e.t === "run_end");
  if (start.length !== 1) errors.push(`log: expected exactly one run_start, found ${start.length}`);
  if (events[0]?.t !== "run_start") errors.push("log: first event is not run_start");
  const meta = start[0]?.meta;
  if (!isRecord(meta)) errors.push("log: run_start.meta missing");
  else {
    if (meta.eventSchema !== 2) errors.push(`log: run_start.meta.eventSchema is ${String(meta.eventSchema)}, expected 2`);
    const cpList = (summary?.condition ?? meta.condition)?.checkpoints;
    if (!Array.isArray(cpList) || !cpList.every((n: unknown) => Number.isInteger(n) && (n as number) > 0)) errors.push("log: condition.checkpoints missing or malformed");
    else if (!Number.isInteger(meta.target) || !cpList.includes(meta.target)) errors.push(`log: run_start.meta.target ${String(meta.target)} is not a checkpoint (${cpList.join(", ")})`);
    if (!Number.isInteger((summary?.condition ?? meta.condition)?.ticksPerDecision) || (summary?.condition ?? meta.condition).ticksPerDecision <= 0) errors.push("log: condition.ticksPerDecision missing or malformed");
    if (meta.caps !== undefined && !isRecord(meta.caps)) errors.push("log: run_start.meta.caps is not an object");
    if (summary) {
      for (const k of ["model", "harness", "seed", "agent"]) {
        if (meta[k] !== summary[k]) errors.push(`log: run_start.meta.${k} (${String(meta[k])}) != summary.${k} (${String(summary[k])})`);
      }
      const a = meta.condition ? computeConditionId(meta.condition as RunCondition) : undefined;
      const b = summary.condition ? computeConditionId(summary.condition as RunCondition) : undefined;
      if (!a || a !== b) errors.push("log: run_start.meta.condition does not match summary.condition");
    }
  }
  if (ends.length !== 1) errors.push(`log: expected exactly one run_end, found ${ends.length}`);
  const end = ends[0];
  if (end && events[events.length - 1] !== end) errors.push("log: run_end is not the last event");
  if (end && (typeof end.finalSnapHash !== "string" || !/^[0-9a-f]{64}$/.test(end.finalSnapHash))) errors.push("log: run_end.finalSnapHash missing or malformed");

  // one obs + one action per seq
  const obs = new Map<number, Ev>();
  const act = new Map<number, Ev>();
  for (const e of events) {
    if (e.t !== "obs" && e.t !== "action") continue;
    const m = e.t === "obs" ? obs : act;
    if (typeof e.seq !== "number") { errors.push(`log: ${e.t} without numeric seq`); continue; }
    if (m.has(e.seq)) errors.push(`log: duplicate ${e.t} for seq ${e.seq}`);
    m.set(e.seq, e);
  }
  for (const s of obs.keys()) if (!act.has(s)) errors.push(`log: seq ${s} has obs but no action`);
  for (const s of act.keys()) {
    const o = obs.get(s);
    const a = act.get(s)!;
    if (!o) { errors.push(`log: seq ${s} has action but no obs`); continue; }
    if (o.ticks !== a.ticks) errors.push(`log: seq ${s} obs.ticks ${o.ticks} != action.ticks ${a.ticks}`);
    if (o.clockMs !== a.clockMs) errors.push(`log: seq ${s} obs.clockMs ${o.clockMs} != action.clockMs ${a.clockMs}`);
    if (typeof o.snapHash !== "string") errors.push(`log: seq ${s} obs.snapHash missing`);
  }
  // order: obs before action of the same seq; seqs strictly increasing; clock monotonic
  let lastSeq = 0;
  let lastClock = 0;
  const seen = new Set<number>();
  for (const e of events) {
    if (e.t === "obs" || e.t === "action" || e.t === "run_end") {
      const c = e.clockMs;
      if (typeof c !== "number" || !Number.isInteger(c) || c % 10 !== 0 || c < 0) errors.push(`log: ${e.t}${e.seq !== undefined ? ` seq ${e.seq}` : ""} clockMs ${String(c)} is not a non-negative multiple of 10`);
      if (typeof c === "number") {
        if (c < lastClock) errors.push(`log: ${e.t}${e.seq !== undefined ? ` seq ${e.seq}` : ""} clockMs ${c} decreases (previous ${lastClock})`);
        lastClock = Math.max(lastClock, c);
      }
    }
    if (e.t === "obs" && typeof e.seq === "number") {
      if (e.seq <= lastSeq) errors.push(`log: obs seq ${e.seq} is not increasing`);
      lastSeq = e.seq;
      seen.add(e.seq);
    }
    if (e.t === "action" && typeof e.seq === "number" && !seen.has(e.seq)) errors.push(`log: action seq ${e.seq} precedes its obs`);
  }

  const cond = (summary?.condition ?? meta?.condition) as RunCondition | undefined;
  const sources = new Set(["llm", "scripted", "external", "fallback_noop"]);
  for (const a of act.values()) {
    if (!sources.has(a.source)) errors.push(`log: seq ${a.seq} has invalid source ${String(a.source)}`);
    else if (a.source === "scripted") errors.push(`log: seq ${a.seq} has source "scripted", which is never accepted`);
    else if (track === "agent" && a.source !== "external") errors.push(`log: seq ${a.seq} source ${a.source} not allowed on the agent track`);
    else if (track === "model" && a.source !== "llm" && a.source !== "fallback_noop") errors.push(`log: seq ${a.seq} source ${a.source} not allowed on the model track`);
    if (typeof a.result !== "string") errors.push(`log: seq ${a.seq} action.result missing`);
  }

  const target = isRecord(meta) && Number.isInteger(meta.target) ? (meta.target as number) : undefined;
  if (target !== undefined && act.size > target) errors.push(`log: ${act.size} decisions exceed the target ${target}`);
  errors.push(...checkWaits(events, act, cond, target));
  errors.push(...checkCheckpoints(events, act, cond, target));
  if (track === "model") errors.push(...checkModelTrack(events, act, cond, isRecord(meta) && isRecord(meta.caps) ? (meta.caps as Record<string, number>) : undefined));
  return errors;
}

/** Each action carries a waitTicks inside the condition's range; the clock never runs longer than that wait, and total time stays within the target's tick budget (target x ticksPerDecision). */
function checkWaits(events: Ev[], act: Map<number, Ev>, cond: RunCondition | undefined, target: number | undefined): string[] {
  const errors: string[] = [];
  const env = isRecord(cond?.env) ? (cond!.env as Partial<EnvConfig>) : undefined;
  const min = env?.minWaitTicks, max = env?.maxWaitTicks;
  if (typeof min !== "number" || typeof max !== "number") {
    return ["wait: condition.env lacks minWaitTicks or maxWaitTicks"];
  }
  const tpd = cond?.ticksPerDecision;
  const maxTicks = typeof tpd === "number" && target !== undefined ? target * tpd : undefined;
  for (const a of act.values()) {
    const w = a.waitTicks;
    if (typeof w !== "number" || !Number.isInteger(w) || w < min || w > max) errors.push(`wait: seq ${a.seq} waitTicks ${String(w)} is not an integer in [${min}, ${max}]`);
  }
  const seqs = [...act.keys()].sort((x, y) => x - y);
  const end = events.find((e) => e.t === "run_end");
  seqs.forEach((seq, i) => {
    const a = act.get(seq)!;
    const nextClock = i + 1 < seqs.length ? act.get(seqs[i + 1]!)!.clockMs : end?.clockMs;
    if (typeof a.waitTicks !== "number" || typeof a.clockMs !== "number" || typeof nextClock !== "number") return;
    // A wait may end early (wakeup trigger, run end) but never late.
    if ((nextClock - a.clockMs) / 10 > a.waitTicks) errors.push(`wait: seq ${seq} ran ${(nextClock - a.clockMs) / 10} ticks, longer than its waitTicks ${a.waitTicks}`);
  });
  if (maxTicks !== undefined && end && typeof end.clockMs === "number" && end.clockMs / 10 > maxTicks) errors.push(`wait: run used ${end.clockMs / 10} ticks, over maxTicks ${maxTicks}`);
  return errors;
}

/**
 * Budget checkpoint events: each N is a condition checkpoint within the target, logged once, in
 * order, at the first moment the run had used N decisions or N x ticksPerDecision ticks; and every
 * checkpoint the run reached has an event. (Replay checks their hashes and clips.)
 */
export function checkCheckpoints(events: Ev[], act: Map<number, Ev>, cond: RunCondition | undefined, target: number | undefined): string[] {
  const errors: string[] = [];
  const list = Array.isArray(cond?.checkpoints) ? cond!.checkpoints : undefined;
  const tpd = cond?.ticksPerDecision;
  if (!list || typeof tpd !== "number" || target === undefined) return errors; // reported where the condition/meta are checked
  const seqs = [...act.keys()].sort((x, y) => x - y);
  const end = events.find((e) => e.t === "run_end");
  const cps = events.filter((e) => e.t === "checkpoint" && e.n !== undefined);
  const seen = new Set<number>();
  let lastN = 0;
  for (const c of cps) {
    const where = `checkpoint ${String(c.n)}`;
    if (!list.includes(c.n) || c.n > target) { errors.push(`checkpoints: ${where} is not a checkpoint within the target ${target}`); continue; }
    if (seen.has(c.n)) errors.push(`checkpoints: duplicate ${where}`);
    seen.add(c.n);
    if (c.n < lastN) errors.push(`checkpoints: ${where} is out of order`);
    lastN = Math.max(lastN, c.n);
    if (typeof c.snapHash !== "string" || !/^[0-9a-f]{64}$/.test(c.snapHash)) errors.push(`checkpoints: ${where} snapHash missing or malformed`);
    if (typeof c.totalClips !== "number" || !Number.isFinite(c.totalClips)) errors.push(`checkpoints: ${where} totalClips missing`);
    if (!Number.isInteger(c.seq) || c.seq < 1 || c.seq > c.n || !act.has(c.seq)) { errors.push(`checkpoints: ${where} has invalid seq ${String(c.seq)}`); continue; }
    if (!Number.isInteger(c.clockMs) || c.clockMs % 10 !== 0) { errors.push(`checkpoints: ${where} has invalid clockMs ${String(c.clockMs)}`); continue; }
    const limitMs = c.n * tpd * 10;
    const startMs = act.get(c.seq)!.clockMs;
    const i = seqs.indexOf(c.seq);
    const waitEndMs = i + 1 < seqs.length ? act.get(seqs[i + 1]!)!.clockMs : end?.clockMs;
    if (c.clockMs < startMs || (typeof waitEndMs === "number" && c.clockMs > waitEndMs)) errors.push(`checkpoints: ${where} clockMs ${c.clockMs} is outside the wait of decision ${c.seq}`);
    // Either the tick budget was reached exactly (steps are cut to land on it), or the N-th decision's wait ended first.
    const byTicks = c.clockMs === limitMs;
    const byDecisions = c.seq === c.n && c.clockMs < limitMs && c.clockMs === waitEndMs;
    if (!byTicks && !byDecisions) errors.push(`checkpoints: ${where} (seq ${c.seq}, clockMs ${c.clockMs}) is neither at ${c.n * tpd} ticks nor at the end of decision ${c.n}'s wait`);
  }
  // Every checkpoint within the target that the run reached must be logged.
  const decisions = seqs.length;
  const endClock = typeof end?.clockMs === "number" ? end.clockMs : 0;
  const reason = end?.reason;
  for (const n of list) {
    if (n > target || seen.has(n)) continue;
    const reached = endClock >= n * tpd * 10 || decisions > n || (decisions === n && reason !== "endgame" && reason !== "stuck" && reason !== "crashed");
    if (reached) errors.push(`checkpoints: checkpoint ${n} was reached (${decisions} decisions, ${endClock / 10} ticks) but has no event`);
  }
  return errors;
}

function checkModelTrack(events: Ev[], act: Map<number, Ev>, cond: RunCondition | undefined, caps: Record<string, number> | undefined): string[] {
  const errors: string[] = [];
  const reqs = events.filter((e) => e.t === "llm_req");
  const resps = events.filter((e) => e.t === "llm_resp");
  const key = (e: Ev) => `${e.seq}:${e.attempt}`;
  const reqKeys = new Map<string, number>();
  const respKeys = new Map<string, Ev>();
  for (const r of reqs) reqKeys.set(key(r), (reqKeys.get(key(r)) ?? 0) + 1);
  for (const r of resps) {
    if (respKeys.has(key(r))) errors.push(`llm: duplicate llm_resp for seq ${r.seq} attempt ${r.attempt}`);
    respKeys.set(key(r), r);
  }
  const refused = new Set(events.filter((e) => e.t === "provider_refused").map(key));
  for (const k of reqKeys.keys()) if (!respKeys.has(k) && !refused.has(k)) errors.push(`llm: llm_req ${k} has no llm_resp`);
  for (const k of refused) if (!reqKeys.has(k) || respKeys.has(k)) errors.push(`llm: provider_refused ${k} must follow an unanswered llm_req`);
  for (const k of respKeys.keys()) if (!reqKeys.has(k)) errors.push(`llm: llm_resp ${k} has no llm_req`);
  for (const [k, n] of reqKeys) if (n > 1) errors.push(`llm: duplicate llm_req ${k}`);

  // `caps` are the run's own declared caps (run_start meta), not part of the condition: this only
  // checks that the runner kept to what it declared.
  let prompt = 0, completion = 0;
  let beforeLast = 0;
  for (const r of resps) {
    const u = isRecord(r.usage) ? r.usage : {};
    const p = Number(u.prompt_tokens) || 0, c = Number(u.completion_tokens) || 0;
    beforeLast = prompt + completion;
    prompt += p; completion += c;
  }
  if (caps) {
    if (typeof caps.maxLlmCalls === "number" && reqs.length > caps.maxLlmCalls) errors.push(`caps: ${reqs.length} LLM calls exceed maxLlmCalls ${caps.maxLlmCalls}`);
    // The runner asks "may I call?" before each request, so only the final call may overshoot.
    if (typeof caps.maxTotalTokens === "number" && beforeLast >= caps.maxTotalTokens) errors.push(`caps: ${beforeLast} tokens were spent before the last call, at or over maxTotalTokens ${caps.maxTotalTokens}`);
  }
  const repairLimit = typeof cond?.repairLimit === "number" ? cond.repairLimit : 2;

  const harnessId = cond?.harness;
  if (harnessId !== "json" && harnessId !== "narrated" && harnessId !== "tools") {
    errors.push(`parse: unknown harness ${String(harnessId)}`);
    return errors;
  }
  const harness = getHarness(harnessId);
  // attempts per seq
  const bySeq = new Map<number, Ev[]>();
  for (const r of resps) bySeq.set(r.seq, [...(bySeq.get(r.seq) ?? []), r]);
  for (const [seq, a] of act) {
    const attempts = (bySeq.get(seq) ?? []).sort((x, y) => x.attempt - y.attempt);
    if (attempts.length > repairLimit + 1) errors.push(`parse: seq ${seq} has ${attempts.length} attempts, limit is ${repairLimit + 1}`);
    if (a.source === "fallback_noop") {
      if (stable(a.action) !== stable({ type: "noop" })) errors.push(`parse: seq ${seq} fallback_noop action is not {type:"noop"}`);
      const fenv = isRecord(cond?.env) ? (cond!.env as EnvConfig) : undefined;
      if (fenv && a.waitTicks !== resolveWaitTicks(fenv)) errors.push(`parse: seq ${seq} fallback_noop waitTicks must be the default ${resolveWaitTicks(fenv)}`);
      if (a.fromAttempt != null) errors.push(`parse: seq ${seq} fallback_noop must have fromAttempt null`);
      attempts.forEach((r) => {
        const p = parseReply(harness, r);
        if (p.ok) errors.push(`parse: seq ${seq} fallback_noop but attempt ${r.attempt} parses to a valid action`);
      });
    } else if (a.source === "llm") {
      const r = attempts.find((x) => x.attempt === a.fromAttempt);
      if (!r) { errors.push(`parse: seq ${seq} references missing llm_resp attempt ${String(a.fromAttempt)}`); continue; }
      const p = parseReply(harness, r);
      if (!p.ok) errors.push(`parse: seq ${seq} llm_resp attempt ${r.attempt} does not parse (${p.error})`);
      else {
        if (stable(p.action) !== stable(a.action)) errors.push(`parse: seq ${seq} logged action ${stable(a.action)} != parsed ${stable(p.action)}`);
        const env = isRecord(cond?.env) ? (cond!.env as EnvConfig) : undefined;
        if (env && typeof env.cadenceTicks === "number" && typeof env.minWaitTicks === "number" && typeof env.maxWaitTicks === "number") {
          const expected = resolveWaitTicks(env, p.waitTicks);
          if (a.waitTicks !== expected) errors.push(`parse: seq ${seq} logged waitTicks ${String(a.waitTicks)} != parsed ${expected}`);
        }
      }
      for (const prev of attempts.filter((x) => x.attempt < r.attempt)) {
        if (parseReply(harness, prev).ok) errors.push(`parse: seq ${seq} attempt ${prev.attempt} was valid but a later attempt was used`);
      }
    }
  }
  return errors;
}

/** Mirrors packages/runner/src/runner.ts: the tools harness parses the first tool call as {name,args}. */
function parseReply(harness: Harness, resp: Ev): ReturnType<Harness["parse"]> {
  try {
    if (harness.id === "tools") {
      const tc = Array.isArray(resp.toolCalls) ? resp.toolCalls[0] : undefined;
      if (!tc) return { ok: false, error: "no tool call" };
      return harness.parse(JSON.stringify({ name: tc.name, args: tc.args }));
    }
    return harness.parse(typeof resp.content === "string" ? resp.content : "");
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

const close = (a: number, b: number) => a === b || Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));

/** Check 6: recompute the summary from the log and compare with summary.json. */
export function checkSummary(lines: string[], summary: Ev): { errors: string[]; recomputed?: Ev } {
  const errors: string[] = [];
  const re = summarizeLines(lines, {
    runId: summary.runId, model: summary.model, harness: summary.harness, seed: summary.seed, agent: summary.agent, condition: summary.condition,
  }) as unknown as Ev;
  const num = (k: string, a: unknown, b: unknown) => {
    if (typeof a !== "number" || typeof b !== "number" || !close(a, b)) errors.push(`summary: ${k} is ${String(a)} in summary.json but ${String(b)} in the log`);
  };
  num("primaryScore", summary.primaryScore, re.primaryScore);
  num("totalClips", summary.totalClips, re.totalClips);
  num("ticksUsed", summary.ticksUsed, re.ticksUsed);
  if (summary.decisions !== undefined) num("decisions", summary.decisions, re.decisions);
  if (summary.status !== re.status) errors.push(`summary: status is ${String(summary.status)} in summary.json but ${String(re.status)} in the log`);
  if (stable(summary.milestones) !== stable(re.milestones)) errors.push("summary: milestones differ from the log");
  if (!isRecord(summary.checkpoints) || !isRecord(summary.checkpoints["400"])) errors.push('summary: checkpoints must include "400"');
  const have = isRecord(summary.checkpoints) ? summary.checkpoints : {};
  const want = (re as unknown as { checkpoints: Record<string, Ev> }).checkpoints;
  for (const k of new Set([...Object.keys(have), ...Object.keys(want)])) {
    if (!have[k]) errors.push(`summary: checkpoints["${k}"] is missing from summary.json but present in the log`);
    else if (!want[k]) errors.push(`summary: checkpoints["${k}"] is in summary.json but the log does not support it`);
    else if (stable(have[k]) !== stable(want[k])) errors.push(`summary: checkpoints["${k}"] differs from the log (summary.json ${stable(have[k])}, log ${stable(want[k])})`);
  }
  num("tokens.prompt", summary.tokens?.prompt, re.tokens.prompt);
  num("tokens.completion", summary.tokens?.completion, re.tokens.completion);
  return { errors, recomputed: re };
}
