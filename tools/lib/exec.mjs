// Finite commands only. A deadline kills the child; wait for close to drain both pipes.
import { spawn } from "node:child_process";

export function exec(cmd, args, { cwd, env, timeoutMs = 600000 } = {}) {
  const deadline = AbortSignal.timeout(timeoutMs);
  const start = performance.now();
  return new Promise(resolve => {
    const child = spawn(cmd, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    const out = [], err = [];
    let error = null, timedOut = false;
    const expire = () => { timedOut = child.kill("SIGKILL"); };
    deadline.addEventListener("abort", expire, { once: true });
    child.stdout.on("data", data => out.push(data));
    child.stderr.on("data", data => err.push(data));
    child.on("error", e => { error = e; });
    child.once("exit", () => deadline.removeEventListener("abort", expire));
    child.once("close", (status, signal) => {
      deadline.removeEventListener("abort", expire);
      resolve({ status: error ? null : status, signal, error, timedOut, ms: performance.now() - start,
        stdout: Buffer.concat(out).toString(), stderr: Buffer.concat(err).toString() + (error ? String(error) : "") });
    });
  });
}
