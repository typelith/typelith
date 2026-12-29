// lith:process facts about the running process (expected is node:process); the current directory is
// out/tmp/lith-process-basic's parent's parent.
import * as process from "lith:process";
import { existsSync, realpathSync } from "lith:fs";
import { resolve } from "lith:path";

console.log("argv", process.argv.length >= 2, process.argv[0] === process.execPath);
console.log("execPath", process.execPath.startsWith("/"), existsSync(process.execPath));
console.log("cwd", process.cwd() === realpathSync("."), existsSync(process.cwd() + "/out/tmp/lith-process-basic"));
console.log("path.resolve", resolve("out/tmp") === process.cwd() + "/out/tmp");
console.log("pid", process.pid > 0, Number.isInteger(process.pid));
console.log("platform", ["linux", "darwin"].includes(process.platform), ["x64", "arm64"].includes(process.arch));
console.log("cpus", process.availableParallelism() >= 1);
console.log("env", process.env["TZ"], process.env["LC_ALL"], process.env["LITH_NO_SUCH_VARIABLE"]);
console.log("env PATH", (process.env["PATH"] ?? "").length > 0);
let keys = 0;
for (const k of Object.keys(process.env)) if (k === "TZ" || k === "LC_ALL") keys++;
console.log("env keys", keys);
