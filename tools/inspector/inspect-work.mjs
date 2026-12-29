// Counts what this process does on its main thread: each file system query with its path, each write to the checker, each process
// started. A count is the same on a loaded machine, a time is not. As a preload (`--import`) of a `lith dev` that has an IPC
// channel to the test, it answers every message with the work since the one before.
import fs from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { isMainThread } from "node:worker_threads";
import { SERVE_CHECKER } from "../../packages/compiler/src/fe/checker/frames.ts";

let done = [];
export function work() {
  const last = done;
  done = [];
  return last;
}

for (const name of ["readFileSync", "openSync", "statSync", "lstatSync", "existsSync", "realpathSync", "readdirSync"]) {
  const real = fs[name];
  fs[name] = Object.assign(function (path, ...rest) {
    done.push(name + " " + path);
    return real.call(this, path, ...rest);
  }, real);
}
// Taken from the module object: an imported `spawn` would be the function below after syncBuiltinESMExports().
const processes = createRequire(import.meta.url)("node:child_process");
const { spawn } = processes;
processes.spawn = (file, ...rest) => {
  const child = spawn(file, ...rest);
  done.push("spawn " + file);
  if (rest[0]?.[0] === SERVE_CHECKER) {
    const { write } = child.stdin;
    child.stdin.write = function (...data) {
      done.push("checker");
      return write.apply(this, data);
    };
  }
  return child;
};
syncBuiltinESMExports();

if (process.env.LITH_REPORT_WORK === "1" && process.send && isMainThread) {
  process.on("message", () => process.send(work()));
  process.channel.unref();
}
