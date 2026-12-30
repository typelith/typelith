// Run in a fresh process so package imports use the tested conditions.
import assert from "node:assert/strict";
import { PlatformError } from "@lapisui/capability-types";

const [, , entries] = process.argv;
for (const [pkg, paths] of Object.entries(JSON.parse(entries))) {
  for (const [path, { methods, code }] of Object.entries(paths)) {
    const file = path === "." ? "index" : path.slice(2);
    const api = await import("../../" + pkg + "/src/" + file + ".ts");
    assert.equal(api.PlatformError, PlatformError);
    assert.deepEqual(Object.keys(api).sort(), ["PlatformError", ...methods.split(" ")].sort());
    for (const name of methods.split(" ")) {
      await assert.rejects(api[name](), error => error instanceof PlatformError && error.code === code);
    }
  }
}
