import { existsSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { spawnSync } from "node:child_process";
import { runSuite } from "../../../compiler/src/host/commands/suite.ts";
export { benchStats } from "../../../compiler/src/host/commands/suite.ts";

export const suiteIO = {
  existsSync, writeFileSync, dirname, basename, join, relative, resolve, sep,
  isDirectory: path => statSync(path).isDirectory(),
  children: path => readdirSync(path, { withFileTypes: true }).filter(e => !e.isSymbolicLink()).map(e => e.name),
  runBench: (binary, cwd) => spawnSync(binary, [], { cwd, encoding: "utf8", maxBuffer: 16 << 20,
    env: { ...process.env, LITH_BENCH_METRICS: "1" } }),
};

export function suite(host, command, argv, compile) {
  return runSuite(suiteIO, host, command, argv, compile);
}
