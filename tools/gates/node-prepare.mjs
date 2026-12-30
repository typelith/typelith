// What the step node-tests makes before its first test file, and with which width. The step's lease gives each file one job;
// a build that the first test to need it would start runs under that limit while all other files wait for it.
import { SUITES } from "./catalogue.mjs";

/** Whether one of `files` is of a suite that needs the native lith. */
export const needsLith = files => SUITES.some(suite => suite.step === "node-tests" && suite.needs.includes("lith") && files.some(file => suite.files.test(file)));

/** The environment of a command that has all `width` cores of the lease to itself. */
export const widthEnv = width => Object.fromEntries([...(process.env.LITH_LEASE ? ["LITH_LEASE_SIZE"] : []),
  "LITH_MAX_JOBS", "CARGO_BUILD_JOBS", "GOMAXPROCS", "RUST_TEST_THREADS", "RAYON_NUM_THREADS"].map(name => [name, String(width)]));

/** `action`, which is synchronous, with the environment of `width` cores; the processes that it starts inherit it. */
export function atWidth(width, action) {
  const env = widthEnv(width), before = Object.keys(env).map(name => [name, process.env[name]]);
  Object.assign(process.env, env);
  try {
    return action();
  } finally {
    for (const [name, value] of before) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}
