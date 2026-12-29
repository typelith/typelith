// lith:process spawnSync / spawnAsync: exit codes, signals, captured output, input, cwd, env, stdio modes and start-up
// failures (expected is node:child_process).
import * as process from "lith:process";

const td = new TextDecoder();
function show(label: string, r: process.SpawnResult): void {
  console.log(label, r.status, r.signal, JSON.stringify(td.decode(r.stdout)), JSON.stringify(td.decode(r.stderr)),
    r.error === undefined ? "-" : r.error.message, r.error === undefined ? r.pid > 0 : r.pid === 0);
}

show("exit", process.spawnSync("sh", ["-c", "echo out; echo err >&2; exit 3"]));
show("input", process.spawnSync("sh", ["-c", "tr a-z A-Z"], { input: "hello ✓" }));
const echoed = process.spawnSync("cat", [], { input: new Uint8Array([0, 7, 255]) });
console.log("input bytes", echoed.status, Array.from(echoed.stdout).join(","));
show("signal", process.spawnSync("sh", ["-c", "kill -9 $$"]));
show("cwd", process.spawnSync("pwd", [], { cwd: "/" }));
show("env", process.spawnSync("sh", ["-c", "echo \"[$A][$B]\""], { env: { A: "1", B: undefined, PATH: process.env["PATH"] } }));
process.env["LITH_SPAWN_TEST"] = "inherited";
show("env default", process.spawnSync("sh", ["-c", "echo $LITH_SPAWN_TEST"]));
show("ignore", process.spawnSync("sh", ["-c", "echo out; echo err >&2"], { stdio: ["pipe", "ignore", "pipe"] }));
show("missing", process.spawnSync("/no/such/command", ["x"]));
const big = process.spawnSync("sh", ["-c", "head -c 300000 /dev/zero"]);
console.log("big", big.status, big.stdout.length);

async function main(): Promise<void> {
  const rs = await Promise.all([
    process.spawnAsync("sh", ["-c", "sleep 0.2; echo slow"]),
    process.spawnAsync("sh", ["-c", "echo fast; exit 4"]),
    process.spawnAsync("cat", [], { input: "piped in" }),
    process.spawnAsync("/no/such/command"),
  ]);
  for (const r of rs) show("async", r);
  show("async signal", await process.spawnAsync("sh", ["-c", "kill -TERM $$"]));
}
main();
