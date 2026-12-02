import { defaultStateDir } from "../src/play/state.js";
import { splitActArgs, cmdAct, cmdEnd, cmdObserve, cmdStart, cmdStatus } from "../src/play/client.js";

const USAGE = `usage:
  pnpm play start --model=<model id> --harness=narrated --seed=1 --label="<name and model>" [--results=results] [--max=400|1000|3000]
  pnpm play observe
  pnpm play act '<action JSON>' [--wait=<ticks>]
  pnpm play status
  pnpm play end`;

async function daemonMain(payload: string): Promise<void> {
  const { startDaemon } = await import("../src/play/daemon.js");
  const { args, stateDir } = JSON.parse(Buffer.from(payload, "base64").toString("utf8"));
  const d = await startDaemon(args, { stateDir, onExit: () => process.exit(0) });
  const stop = () => void d.close();
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}

async function main(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  if (cmd === "__daemon") {
    await daemonMain(rest[0] ?? "");
    return -1; // keep running
  }
  const dir = defaultStateDir();
  try {
    switch (cmd) {
      case "start": console.log(await cmdStart(dir, rest)); return 0;
      case "observe": console.log(await cmdObserve(dir)); return 0;
      case "act": { const a = splitActArgs(rest); console.log(await cmdAct(dir, a.input, a.wait)); return 0; }
      case "status": console.log(await cmdStatus(dir)); return 0;
      case "end": console.log(await cmdEnd(dir)); return 0;
      default: console.error(USAGE); return 2;
    }
  } catch (e) {
    console.error(`error: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

const code = await main(process.argv.slice(2));
if (code >= 0) process.exit(code);
