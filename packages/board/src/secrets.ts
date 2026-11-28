import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";

export interface SecretFinding {
  file: string;
  line: number;
  rule: string;
}

const RULES: Array<[string, RegExp]> = [
  ["openrouter-key", /sk-or-[A-Za-z0-9_-]{12,}/],
  ["sk-key", /\bsk-[A-Za-z0-9_-]{20,}/],
  ["github-token", /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}/],
  ["bearer-token", /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/i],
  ["env-api-key", /\b(?:OPENROUTER|OPENCODE|OPENAI|ANTHROPIC|GEMINI)_API_KEY\s*[=:]\s*["']?[^\s"',}]{6,}/],
  ["key-like-blob", /\b(?:api[_-]?key|access[_-]?token|auth[_-]?token|secret|password)\b["']?\s*[:=]\s*["']?[A-Za-z0-9+/_=-]{24,}/i],
  ["private-key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
];

/** Scan text; never returns the matched secret itself, only where and why. */
export function scanText(text: string, file: string): SecretFinding[] {
  const out: SecretFinding[] = [];
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    for (const [rule, re] of RULES) {
      if (re.test(line)) out.push({ file, line: i + 1, rule });
    }
  }
  return out;
}

/** Scan every file under dir (recursively). */
export async function scanDirForSecrets(dir: string): Promise<SecretFinding[]> {
  const findings: SecretFinding[] = [];
  async function walk(d: string): Promise<void> {
    for (const entry of await readdir(d, { withFileTypes: true })) {
      const full = path.join(d, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile()) {
        const info = await stat(full);
        if (info.size > 200 * 1024 * 1024) continue;
        findings.push(...scanText(await readFile(full, "utf8"), path.relative(dir, full)));
      }
    }
  }
  await walk(dir);
  return findings;
}
