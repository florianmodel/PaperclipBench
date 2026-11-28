// Thin typed seam over @pb/verify. Loaded lazily so the board builder works
// (and typechecks) without pulling in the replay stack unless it is needed.
export interface VerifyReport {
  ok: boolean;
  errors: string[];
  warnings: string[];
  track?: "model" | "agent";
  summary?: unknown;
}

export interface VerifyApi {
  verifySubmissionDir(dir: string, opts?: { github?: string; official?: string; skipReplay?: boolean }): Promise<VerifyReport>;
  verifyRunDir(runDir: string, opts?: { official?: string; skipReplay?: boolean }): Promise<VerifyReport>;
}

export async function loadVerify(): Promise<VerifyApi> {
  const specifier = "@pb/verify";
  const mod = (await import(/* @vite-ignore */ specifier)) as {
    verifySubmissionDir(dir: string, opts: Record<string, unknown>): Promise<VerifyReport>;
    verifyRunDir(dir: string, opts: Record<string, unknown>): Promise<VerifyReport>;
    loadOfficial(file: string): unknown;
  };
  // Callers pass the official.json path; @pb/verify wants the parsed config.
  const prep = (opts: { github?: string; official?: string; skipReplay?: boolean } = {}) => {
    const { official, ...rest } = opts;
    return official ? { ...rest, official: mod.loadOfficial(official) } : rest;
  };
  return {
    verifySubmissionDir: (dir, opts) => mod.verifySubmissionDir(dir, prep(opts)),
    verifyRunDir: (dir, opts) => mod.verifyRunDir(dir, prep(opts)),
  };
}
