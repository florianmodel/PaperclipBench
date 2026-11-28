export type Ev = Record<string, any>;

export function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${stable(o[k])}`).join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
}

export function isRecord(v: unknown): v is Ev {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function parseLines(text: string, errors: string[]): Ev[] {
  const out: Ev[] = [];
  text.split("\n").forEach((line, i) => {
    if (!line.trim()) return;
    try {
      const v = JSON.parse(line);
      if (isRecord(v)) out.push(v);
      else errors.push(`events line ${i + 1}: not an object`);
    } catch {
      errors.push(`events line ${i + 1}: invalid JSON`);
    }
  });
  return out;
}
