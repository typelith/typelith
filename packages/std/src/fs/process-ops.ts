// The runtime's process entries for lith:process (packages/std/src/lith/process.ts): wraps hostArgc, hostArgv and hostExit.
import { hostArgc, hostArgv, hostExit } from "lith:internal:runtime";

/** The OS argv (argv[0] is the program as invoked). */
export function __processArgs(): string[] {
  const args: string[] = [];
  const n = hostArgc();
  for (let i = 0; i < n; i++) args.push(hostArgv(i));
  return args;
}

/** End the process with `code` (the runtime flushes its output first). */
export function __processExit(code: number): void {
  hostExit(code);
}
