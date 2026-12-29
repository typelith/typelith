import { spawn } from 'node:child_process';
import { constants } from 'node:os';
import { fromTerminal, OUTPUT_GRACE_MS } from '../../compiler/src/driver/watch/stop-program.ts';

export function startHotProgram(path, args, env = process.env, write) {
  const child = spawn(path, args, { env, stdio: write ? ["inherit", "pipe", "inherit"] : "inherit" });
  if (write) child.stdout.setEncoding("utf8").on("data", write);
  if (write) child.once("exit", () => {
    const timer = setTimeout(() => child.stdout.destroy(), OUTPUT_GRACE_MS);
    child.once("close", () => clearTimeout(timer));
  });
  const exited = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, sig) => resolve(code ?? 128 + (constants.signals[sig] ?? 0)));
  });
  return { exited, kill: (signal) => { if (!fromTerminal(signal, !!process.stderr.isTTY)) child.kill(signal); } };
}
