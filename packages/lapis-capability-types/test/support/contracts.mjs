// Shared contract-list helper for capability contract suites.
// Asynchronous, so `describe(..., { concurrency: 4 })` runs the 8 OS target checks concurrently.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { tsc } from "../../../../tools/lib/tsc.mjs";
import { withTargetConfig } from "./libraries.mjs";

export const CAP_TARGETS = ["ios", "macos", "darwin", "android", "windows", "linux", "web", "unsupported"];

export async function listResolvedFiles(cwd, target) {
  const { stdout, code = 0 } = await withTargetConfig(cwd, target, { extends: "../tsconfig.json" }, dir =>
    tsc(["--noEmit", "--listFiles", "-p", dir], { cwd }));
  assert.equal(code, 0, stdout);
  return stdout.replaceAll("\\", "/").split(/\r?\n/);
}

// Keep expected routing independent of package.json. Reject alternate branches in the same graph.
export function assertHost(files, pkg, expected, sub = "") {
  const dir = pkg + "/src/host/" + (sub ? sub + "/" : "");
  const matches = [...CAP_TARGETS, ...(expected === "unimplemented" || expected === null ? ["unimplemented"] : [])].filter(name =>
    files.some(file => file.endsWith("/packages/" + dir + name + ".ts")));
  if (expected === null) {
    assert.deepEqual(matches, [], dir);
    const entry = files.find(file => file.endsWith("/packages/" + pkg + "/src/" + (sub || "index") + ".ts"));
    assert.ok(entry, pkg + " entry is in the graph");
    // The graph alone is satisfied by any other package pulling capability-types in: the entry itself must import it.
    assert.match(readFileSync(entry, "utf8"), /from\s+"@lapisui\/capability-types"/, pkg + " imports @lapisui/capability-types directly");
    assert.ok(files.some(file => file.endsWith("/packages/lapis-capability-types/src/index.ts")), pkg + " -> @lapisui/capability-types");
    return "lapis-capability-types/src/index.ts";
  }
  // Where a platform has no own half, #host is the package's stub itself. A real half may import from it too.
  if (expected === "native") {
    assert.deepEqual(matches, [], dir);
    assert.ok(files.some(file => file.endsWith("/packages/" + dir + "native.ts")), dir);
    return dir + "native.ts";
  }
  // These implementations also import unsupported operations explicitly.
  const fallback = expected === "web"
    && ["app", "notifications"].includes(sub ? pkg + "/" + sub : pkg);
  // The macOS pasteboard is the Linux half's functions through the same Lapis host.
  const taken = expected === "macos" && pkg === "clipboard" ? ["linux"] : fallback ? ["unsupported"] : [];
  assert.deepEqual(matches, [expected, ...taken], dir);
  return dir + expected + ".ts";
}

/** Calls that an entry refuses where it has nothing behind it: of a function, or of each function of an object such as `permission`. A feed refuses at the first read. */
export function refusals(member) {
  return (typeof member === "function" ? [member] : Object.values(member)).map(fn => async () => {
    const answer = await fn();
    if (typeof answer?.[Symbol.asyncIterator] === "function") await answer[Symbol.asyncIterator]().next();
  });
}
