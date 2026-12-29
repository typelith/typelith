// node test/size/run.mjs: what HTTP/2 and HTTP/3 add to a release program.
import { execFileSync } from "node:child_process";
import { statSync } from "node:fs";
import { join } from "node:path";
import { program } from "../build.mjs";

let base;
for (const name of ["none", "h2", "h3"]) {
  const { exe, dir, done } = program("release", `packages/http23/test/size/tsconfig.${name}.json`);
  try {
    const size = statSync(exe).size;
    base ??= size;
    console.log(`${name}: ${size} bytes, +${size - base}; ${execFileSync(exe, [join(dir, "s")], { encoding: "utf8" }).trim()}`);
  } finally { done(); }
}
