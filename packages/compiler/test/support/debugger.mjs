import { execFileSync } from "node:child_process";
import { join } from "node:path";

/** @param {"lldb" | "gdb"} name */
export function findDebugger(name) {
  const bin = process.env.LITH_LLVM;
  for (const candidate of [bin && join(bin, name), name]) {
    if (!candidate) continue;
    try {
      execFileSync(candidate, ["--version"]);
      return candidate;
    } catch (error) {
      // An installed but broken debugger must fail the test.
      if (error.code !== "ENOENT") throw error;
    }
  }
}
