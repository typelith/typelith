// The sources of lith that belong to one command, and those that every build runs.
const SOURCES = "packages/compiler/src/", DRIVER = SOURCES + "driver/", COMMAND = SOURCES + "host/commands/";

/** One compilation of `lith build | run | check`, and what the workers of the compiler and the checker run. */
export const CORE = ["driver/build.ts", "driver/workers/worker-tasks.ts", "driver/workers/macro-worker-program.ts", "fe/checker/server.ts"].map(file => SOURCES + file);

/** `lith dev` and what looks into a program: they share the gateway of the inspector. */
const LIVE = ["watch/loop.ts", "watch/stop-program.ts", "watch/watch.ts", "watch/watch-queue.ts", "hot-reload/", "inspector/", "commands/inspect.ts", "commands/record-cli.ts", "commands/replay.ts"].map(path => DRIVER + path);
/**
 * The parts of lith that no ordinary build of a program goes through, by the command or the flag that does. The command line imports
 * them all, so no graph of imports from there can tell them apart. A script or test that starts such a command, or imports a source of
 * it, reads them. That the core imports none is a rule of boundaries.mjs, and driver-parts.test.mjs sees that it calls none.
 */
export const COMMANDS = {
  bindgen: [SOURCES + "bindgen/"],
  explain: [DRIVER + "commands/project.ts"],
  init: [DRIVER + "commands/project.ts", DRIVER + "commands/templates.json", COMMAND + "npm.ts"], // it asks npm for versions
  npm: [COMMAND + "npm.ts"],
  dev: LIVE, "--run": LIVE, "--watch": LIVE, "--inspect": LIVE, "--inspect-brk": LIVE, inspect: LIVE,
  "--apk": [DRIVER + "packaging/apk.ts"],
  test: [COMMAND + "suite.ts"], bench: [COMMAND + "suite.ts"],
  toolchain: [COMMAND + "toolchain.ts", COMMAND + "llvm.ts"], cache: [COMMAND + "cache.ts"],
};

/** What the core does not import: the parts, what passes a command on to them, and what watches. */
export const PARTS = [...new Set([DRIVER + "cli.ts", DRIVER + "commands/run.ts", DRIVER + "watch/", ...Object.values(COMMANDS).flat()])];
