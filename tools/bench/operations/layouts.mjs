// Is one runtime slower than another, or does the linker only put its functions elsewhere? Links a program with every named toolchain in
// several random orders of the functions, runs them in turns, and prints the median of each order and the median of those. Linux only.
//
//   LITH_LLVM=<bin of an LLVM> node tools/bench/operations/layouts.mjs <program.ts> <toolchain>... [--orders 8] [--runs 5] [--cpu <n>]
//
// Two toolchains differ when their orders do not overlap. How full the first pages of the heap are moves a program that mostly allocates
// by 2 to 3 percent as well, and no order of functions shows that: let the program keep some objects alive, and vary their number.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { admit } from "../../lib/joblock.mjs";
import { median } from "../../lib/stats.mjs";

const { positionals: [program, ...toolchains], values } = parseArgs({ allowPositionals: true,
  options: { orders: { type: "string", default: "8" }, runs: { type: "string", default: "5" }, cpu: { type: "string" } } });
const llvm = process.env.LITH_LLVM, orders = Number(values.orders), runs = Number(values.runs);
if (process.platform !== "linux" || !llvm || !toolchains.length || !(orders > 0) || !(runs > 0)) throw Error("see the head of this file for what it needs");
admit({ workers: 1, threads: 4 });
const dir = mkdtempSync(join(tmpdir(), "layouts-")), bin = join(dir, "bin");
const run = (command, args, env) => {
  const r = spawnSync(command, args, { encoding: "utf8", env: { ...process.env, ...env } });
  if (r.status !== 0) throw Error(`${command} ${args.join(" ")}: ${r.error ?? r.stderr}`);
};
try {
  mkdirSync(bin);
  for (const tool of readdirSync(llvm)) if (tool !== "clang") symlinkSync(join(resolve(llvm), tool), join(bin, tool));
  writeFileSync(join(bin, "clang"), `#!/bin/sh\nexec '${join(resolve(llvm), "clang")}' "$@" "-Wl,--shuffle-sections=.text*=$LAYOUT"\n`);
  chmodSync(join(bin, "clang"), 0o755);
  const programs = toolchains.map((home, t) => Array.from({ length: orders }, (_, o) => {
    const exe = join(dir, `${t}-${o}`);
    run(join(resolve(home), "bin/lith"), ["build", "--release", program, "-o", exe], { LITH_HOME: resolve(home), LITH_LLVM: bin, LAYOUT: String(o + 1), LITH_CACHE_DIR: join(dir, "cache") });
    return { exe, times: [] };
  }));
  for (const list of programs) {
    if (new Set(list.map(p => createHash("sha256").update(readFileSync(p.exe)).digest("hex"))).size !== orders) throw Error("two orders gave the same program");
  }
  for (let r = 0; r < runs; r++) for (let o = 0; o < orders; o++) for (const list of programs) {
    const start = performance.now();
    if (values.cpu) run("taskset", ["-c", values.cpu, list[o].exe]); else run(list[o].exe, []);
    list[o].times.push(performance.now() - start);
  }
  programs.forEach((list, t) => {
    const medians = list.map(p => median(p.times)).sort((a, b) => a - b);
    console.log(`${median(medians).toFixed(1)} ms  ${toolchains[t]}  (${medians.map(m => m.toFixed(0)).join(" ")})`);
  });
} finally {
  rmSync(dir, { recursive: true, force: true });
}
