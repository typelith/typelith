// The native lith's entry : the compiler's own command line (driver/cli.ts) on the native
// host. `node tools/lith-native.mjs build` compiles this file into <prefix>/bin/lith.
import { runCli } from "../../compiler/src/driver/cli.ts";
import { argv, exit, stdin, stdout } from "lith:process";
import { createNativeCliHost, stopLivePrograms } from "../src/cli-host.ts";
import { SERVE_CHECKER } from "../../compiler/src/fe/checker/frames.ts";
import { serveChecker } from "../../compiler/src/fe/checker/server.ts";
import { withCheckerThreads } from "../src/worker-pool.ts";

let code = 0;
try {
  if (argv[2] === SERVE_CHECKER) await withCheckerThreads(threads => serveChecker(threads, stdin(), stdout()));
  else {
    const host = createNativeCliHost();
    try {
      code = await runCli(host, argv.slice(2));
    } finally {
      await host.closeOutput();
    }
  }
} catch (e) {
  console.error(`lith: ${e instanceof Error ? e.message : String(e)}`);
  code = 1;
}
// The driver stops what it started on every normal path; this covers a throw past it (the Node host's exit hook)
stopLivePrograms();
exit(code);
