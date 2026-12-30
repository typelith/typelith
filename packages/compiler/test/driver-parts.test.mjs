// An ordinary command calls nothing of the parts that tools/gates/parts.mjs lists, and which a change runs only some tests for. boundaries.mjs
// follows the imports of the core; this sees what comes in by another way, through the host or something that was handed in.
import assert from "node:assert/strict";
import { mkdtempDisposableSync, writeFileSync } from "node:fs";
import { Session } from "node:inspector/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { PARTS } from "../../../tools/gates/parts.mjs";
import { createNodeCliHost } from "../../host-node/src/cli-host.mjs";
import { runCli } from "../src/driver/cli.ts";

const root = resolve(import.meta.dirname, "../../..");
/** These pass the command on, and the watched paths belong to `check --watch` and `test` as well. */
const PASSING = new Set(["driver/cli.ts", "driver/commands/run.ts"].map(path => "packages/compiler/src/" + path));

test("check, build and run call no function of a part", async t => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "lith-parts-"));
  const main = join(dir.path, "main.ts"), session = new Session();
  writeFileSync(join(dir.path, "package.json"), '{"name":"parts","type":"module"}');
  writeFileSync(main, 'import { readFileSync } from "lith:fs";\nclass A { constructor(readonly n: number) {} }\nconst xs = [1, 2].map(n => new A(n));\nif (xs.length > 5) readFileSync("x");\n');
  session.connect();
  t.after(() => session.disconnect());
  await session.post("Profiler.enable");
  await session.post("Profiler.startPreciseCoverage", { callCount: true });
  /** The functions of the parts that `args` calls. What a module does while it is loaded was before. */
  const called = async (...args) => {
    await session.post("Profiler.takePreciseCoverage");
    const host = createNodeCliHost({ ...process.env, LITH_CACHE_DIR: join(dir.path, "cache") });
    // No workers: this session sees one thread
    const status = await runCli({ ...host, stdout() {}, cwd: () => dir.path }, args);
    const { result } = await session.post("Profiler.takePreciseCoverage");
    assert.equal(status, 0, args.join(" "));
    return result.filter(({ url }) => url.startsWith("file:")).flatMap(({ url, functions }) => {
      const file = relative(root, fileURLToPath(url.replace(/\?.*/, ""))).replaceAll("\\", "/");
      if (PASSING.has(file) || !PARTS.some(part => part.endsWith("/") ? file.startsWith(part) : file === part)) return [];
      return functions.filter(({ ranges, functionName }) => functionName && ranges[0].count > 0).map(({ functionName }) => `${file}: ${functionName}`);
    });
  };
  assert.ok((await called("explain", "TSS1064")).some(name => name.includes("commands/project.ts: explain")), "the coverage sees a part that is called");
  for (const args of [["check", main], ["build", main, "-o", join(dir.path, "dev")], ["build", "--release", main, "-o", join(dir.path, "release")], ["run", main]])
    assert.deepEqual(await called(...args, "--jobs", "1"), [], args[0] + " " + args[1]);
});
