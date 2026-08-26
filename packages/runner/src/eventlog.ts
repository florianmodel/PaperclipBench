import { appendFile, mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { RunEvent } from "@pb/score";

export class EventLog {
  private buf: RunEvent[] = [];
  readonly dir: string;
  readonly file: string;

  constructor(dir: string, runId: string) {
    this.dir = dir;
    this.file = path.join(dir, `${runId}.jsonl`);
  }

  append(e: RunEvent): void {
    this.buf.push(e);
  }

  async flush(): Promise<void> {
    if (!this.buf.length) return;
    await mkdir(this.dir, { recursive: true });
    await appendFile(this.file, this.buf.map((e) => JSON.stringify(e)).join("\n") + "\n");
    this.buf = [];
  }

  async readAll(): Promise<string[]> {
    try {
      return (await readFile(this.file, "utf8")).split("\n").filter(Boolean);
    } catch {
      return [];
    }
  }
}
