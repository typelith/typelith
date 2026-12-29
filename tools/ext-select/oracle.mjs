import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { materialize } from "./modules.mjs";
export const execute = promisify(execFile);
export const env = { ...process.env, TZ: "UTC", LC_ALL: "C.UTF-8" };

export async function oracle(dir, cases) {
  const result = new Map();
  writeFileSync(join(dir, "package.json"), '{"type":"module"}');
  for (const [i, [, c]] of cases.entries()) {
    const file = resolve(dir, i + ".js");
    let imports;
    try {
      imports = materialize(dir, i, c, true);
      writeFileSync(file, imports);
    } catch (e) {
      result.set(i, { error: "adapter: " + e });
      continue;
    }
    try {
      const { stdout } = await execute(process.execPath,
        ["--unhandled-rejections=strict", join(import.meta.dirname, "node-check.mjs"), file],
        { cwd: dir, env, timeout: 10000 });
      const error = c.harness && stdout !== "PASS\n" ? "assertion output " + JSON.stringify(stdout) : "";
      result.set(i, { imports, stdout, error });
    } catch (e) {
      if (!e.signal && typeof e.code !== "number") throw e;
      result.set(i, { error: "Node interrupted: " + (e.signal ?? e.code) + "\n" + e.stderr });
    }
  }
  return result;
}
