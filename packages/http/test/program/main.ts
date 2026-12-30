// The native test program: `main <case> [arguments]`. A case that fails exits with 1 and its reason.
import * as process from "lith:process";
import { bench } from "./bench.js";
import { local } from "./local.js";
import { udp } from "./quic.js";

const cases: Record<string, (args: string[]) => Promise<void>> = { ...local, ...udp, ...bench };

const [name = "", ...args] = process.argv.slice(2);
try {
  const run = cases[name];
  if (run === undefined) throw new Error("no case " + name);
  await run(args);
} catch (error) {
  console.error("FAILED " + name + ": " + (error instanceof Error ? error.message : String(error)));
  process.exit(1);
}
