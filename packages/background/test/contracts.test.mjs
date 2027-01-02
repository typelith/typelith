import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, test } from "node:test";
import { promisify } from "node:util";
import { listResolvedFiles } from "../../lapis-capability-types/test/support/contracts.mjs";

const cwd = import.meta.dirname;
const entries = {
  background: { ".": "schedule cancel", "./completion": "begin" },
  calendar: {
    ".": "addEvent",
    "./full": "permission list create update remove",
  },
  contacts: {
    ".": "pickContact pickPhone pickEmail",
    "./full": "permission list create update remove",
  },
  "media-library": {
    ".": "save",
    "./manage": "permission manageSelection list info open remove",
  },
  speech: {
    ".": "voices speak",
    "./recognize": "permission recognize",
  },
};

for (const [pkg, paths] of Object.entries(entries)) {
  test(pkg + " confines privileged operations to explicit subpaths", () => {
    const manifest = JSON.parse(readFileSync(resolve(cwd, "../../", pkg, "package.json")));
    const extra = pkg === "background" ? ["./entry"] : [];
    assert.deepEqual(Object.keys(manifest.exports), [...Object.keys(paths), ...extra]);
    if (pkg === "background") assert.deepEqual(manifest.exports["./entry"], { "lith-android": "./src/host/android.ts" });
    for (const path of Object.keys(paths)) {
      assert.equal(manifest.exports[path], "./src/" + (path === "." ? "index" : path.slice(2)) + ".ts");
    }
  });
}

// Per entry and target, the file #host resolves to where it is not unsupported.ts. "android" and "macos" are real halves.
const ni = (...targets) => Object.fromEntries(targets.map((t) => [t, "unimplemented"]));
const hosts = {
  "background/.": { ...ni("ios", "macos", "darwin", "windows", "linux", "browser"), android: "android" },
  "background/./completion": { ...ni("ios", "darwin", "android"), macos: "macos", linux: "linux", windows: "windows" },
  "calendar/.": { ...ni("ios", "macos", "darwin", "windows"), android: "android" },
  "calendar/./full": { ...ni("ios", "windows"), android: "android", macos: "macos" },
  "contacts/.": { ...ni("ios", "macos", "darwin", "windows", "browser"), android: "android" },
  "contacts/./full": { ...ni("ios", "windows"), android: "android", macos: "macos" },
  "media-library/.": { ...ni("ios", "macos", "darwin", "windows", "linux"), android: "android" },
  "media-library/./manage": { ...ni("ios", "macos", "darwin", "windows"), android: "android" },
  "speech/.": { ...ni("ios", "windows", "linux", "browser"), android: "android", macos: "macos" },
  "speech/./recognize": { ...ni("ios", "macos", "darwin", "windows", "browser"), android: "android" },
};

describe("#host resolution across targets", { concurrency: 4 }, () => {
  for (const target of ["ios", "macos", "darwin", "android", "windows", "linux", "browser", "default"]) {
    test("contract and public calls under " + target, async () => {
      const conditions = target === "default" ? [] : [target === "browser" ? target : "lith-" + target];
      if (target === "ios" || target === "macos") conditions.push("lith-darwin");
      const files = await listResolvedFiles(cwd, target);
      // The stubs to call, with the code each must reject with
      const stubs = {};
      for (const [pkg, paths] of Object.entries(entries)) {
        for (const [path, methods] of Object.entries(paths)) {
          const dir = path === "." ? "" : path.slice(2) + "/";
          const host = hosts[pkg + "/" + path][target] ?? "unsupported";
          const suffix = "/packages/" + pkg + "/src/host/" + dir + host + ".ts";
          assert.ok(files.some((file) => file.endsWith(suffix)), suffix);
          if (host === "android" || host === "macos" || host === "linux" || host === "windows") continue;
          (stubs[pkg] ??= {})[path] = { methods, code: host === "unimplemented" ? "NOT_IMPLEMENTED" : "UNSUPPORTED_OS" };
        }
      }
      if (target === "android") return;
      await promisify(execFile)(process.execPath, [
        "--import", resolve(cwd, "../../host-node/src/ts-loader.mjs"), ...conditions.map((c) => "--conditions=" + c), "calls.mjs",
        JSON.stringify(stubs),
      ], { cwd });
    });
  }
});
