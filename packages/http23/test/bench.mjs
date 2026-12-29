// node test/bench.mjs [maxStreams]: latency, throughput and memory between two release-built processes on this machine.
import { readFileSync } from "node:fs";
import { loadavg, cpus } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { program, run, serve } from "./build.mjs";

const { exe, dir, done } = program("release");
const load = () => console.log(`load ${loadavg().map(l => l.toFixed(0)).join(" ")} on ${cpus().length} cores`);
const memory = pid => Number(/VmRSS:\s+(\d+) kB/.exec(readFileSync(`/proc/${pid}/status`, "utf8"))[1]) / 1000;
try {
  load();
  const path = join(dir, "bench.sock"), server = await serve(exe, ["bench-server", path, process.argv[2] ?? "128"]);
  const port = /ready (\d+)/.exec(server.out())[1];
  process.stdout.write((await run(exe, ["bench-client", path, port])).out);
  process.stdout.write((await run(exe, ["bench-stdio"])).out);
  load();
  await server.stop();
  for (const carrier of ["unix", "quic"]) for (const kind of ["idle", "unread"]) {
    const server = await serve(exe, ["bench-server", join(dir, "streams.sock"), "1000"]);
    const to = carrier === "quic" ? /ready (\d+)/.exec(server.out())[1] : join(dir, "streams.sock");
    const client = await serve(exe, ["bench-streams", carrier, to, kind, "1000"]);
    const before = [memory(server.pid), memory(client.pid)];
    while (!client.out().includes("open")) if (await Promise.race([sleep(50, false), client.closed.then(() => true)])) throw new Error("the client ended early");
    const after = [memory(server.pid), memory(client.pid)];
    console.log(`1000 ${kind} streams, ${carrier}: server ${before[0].toFixed(0)} -> ${after[0].toFixed(0)} MB, client ${before[1].toFixed(0)} -> ${after[1].toFixed(0)} MB`);
    await client.closed;
    console.log(`  ${/\d+ heads arrived/.exec(client.out())[0]}`);
    await server.stop();
  }
} finally { done(); }
