// The oracle of the fuzzers as a process that stays: one Node realm per program without the start of Node each time.
import { createLane } from "../corpus/pool.mjs";

export function oracleLane() {
  const lane = createLane({
    worker: new URL("./oracle.mjs", import.meta.url), init: {}, execArgv: ["--no-warnings"],
    onExit: (stderr, signal) => ({ code: null, signal, stdout: "", stderr }),
    onTimeout: () => ({ code: null, signal: "SIGKILL", stdout: "", stderr: "timeout" }),
  });
  return { oracle: (source, file) => lane.run({ source, file }, 20000), close: () => lane.close() };
}
