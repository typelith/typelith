// Fake worker for the tests of tools/corpus/pool.mjs: job.kind decides the behaviour. "ok" replies { value, pid } (optionally after delayMs), "crash" exits at once,
// "hang" never replies; "sigbus" kills itself with SIGBUS, "sigbus-once" does so the first time (marker file absent) and replies normally afterwards, "sigsegv" kills itself with SIGSEGV;
// with init.fail initialization fails.
import { existsSync, writeFileSync } from "node:fs";

let cfg;
process.on("message", (msg) => {
  if (msg.init) {
    cfg = msg.init;
    process.send(cfg.fail ? { initError: "fake init failure" } : { ready: true });
    return;
  }
  if (msg.job) {
    const { kind, value, delayMs = 0 } = msg.job;
    if (kind === "crash") process.exit(3);
    if (kind === "hang") return;
    if (kind === "sigbus" || kind === "sigsegv") process.kill(process.pid, kind === "sigbus" ? "SIGBUS" : "SIGSEGV");
    if (kind === "sigbus-once" && !existsSync(msg.job.marker)) {
      writeFileSync(msg.job.marker, "x");
      process.kill(process.pid, "SIGBUS");
    }
    if (kind === "sigbus" || kind === "sigsegv" || (kind === "sigbus-once" && !existsSync(msg.job.marker))) return;
    setTimeout(() => process.send({ id: msg.id, result: { value: `${cfg.tag}:${value}`, pid: process.pid } }), delayMs);
  }
  if (msg.exit) process.exit(0);
});
