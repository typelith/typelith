// The native lith's entry : the compiler's own command line (driver/cli.ts) on the native
// host. `node tools/lith-native.mjs build` compiles this file into <prefix>/bin/lith.
import { runCli } from "../../compiler/src/driver/cli.ts";
import { argv, exit, stdin, stdout } from "lith:process";
import { writeFileSync } from "lith:fs";
import { intlData, runInstead } from "lith:native:compiler";
import { createNativeCliHost, stopLivePrograms } from "../src/cli-host.ts";
import { SERVE_CHECKER } from "../../compiler/src/fe/checker/frames.ts";
import { serveChecker } from "../../compiler/src/fe/checker/server.ts";
import { withCheckerThreads } from "../src/worker-pool.ts";
import { chooseToolchain } from "../src/dispatch.ts";
import { dispatchHost } from "../src/dispatch-host.ts";
import { INTL_DATA } from "../../compiler/src/driver/project/intl-data.ts";

async function run(args: string[]): Promise<number> {
  // What the compiler starts itself for runs in this binary, whatever is pinned
  if (args[0] === SERVE_CHECKER) {
    await withCheckerThreads(threads => serveChecker(threads, stdin(), stdout()));
    return 0;
  }
  if (args[0] === INTL_DATA) {
    const [, locales, groups, out] = args as [string, string, string, string];
    writeFileSync(out, intlData(locales.split(","), groups.split(",")));
    return 0;
  }
  const other = chooseToolchain(dispatchHost(), args);
  if (other) return runInstead(other.exe, args, other.home, other.version);
  const host = createNativeCliHost();
  try {
    return await runCli(host, args);
  } finally {
    await host.closeOutput();
  }
}

let code = 0;
try {
  code = await run(argv.slice(2));
} catch (e) {
  console.error(`lith: ${e instanceof Error ? e.message : String(e)}`);
  code = 1;
}
// The driver stops what it started on every normal path; this covers a throw past it (the Node host's exit hook)
stopLivePrograms();
exit(code);
