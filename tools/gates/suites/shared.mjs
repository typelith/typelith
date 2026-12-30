// What the bodies of the suites share: how a program is started.
import { spawnSync } from "node:child_process";
import { extname, join, resolve } from "node:path";
import { hostTriple as tripleOf } from "../../../packages/compiler/src/util/target.ts";

export const root = resolve(import.meta.dirname, "../../..");
export const hostTriple = tripleOf(process.platform, process.arch);

/** Runs a program at the root of the repository. */
export function run(command, args, env = {}) {
  const r = spawnSync(command, args, { cwd: root, stdio: "inherit", env: { ...process.env, ...env } });
  return r.error ? { ok: false, why: `cannot run ${command}: ${r.error.message}` } : { ok: r.status === 0, status: r.status, why: `exit code ${r.status}` };
}

/** Exit code 2: it could not run here, which is no pass. */
export const orNotRun = result => result.status === 2 ? { ...result, ok: false, notRun: true, why: "NOT RUN, see the output above" } : result;

/** Runs a script of the repository. */
export function script(file, args = [], env = {}) {
  if (extname(file) === ".sh") return orNotRun(run("bash", [file, ...args], env));
  return orNotRun(run(process.execPath, ["--no-warnings", "--import", "./packages/host-node/src/ts-loader.mjs", join(root, file), ...args], env));
}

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
