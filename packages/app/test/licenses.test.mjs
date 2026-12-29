import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { formatLicenses } from "../../compiler/src/util/licenses.ts";
import { notices } from "../src/host/licenses/web.ts";

const site = (body, status = 200) => { globalThis.fetch = async url => { assert.equal(url, "/licenses.txt"); return new Response(body, { status }); }; };

test("web: the plugin's file; a server without it is told apart from a site without third-party code", async () => {
  site("==== a 1\nx\n");
  assert.equal(await notices(), "==== a 1\nx\n");
  site("");
  assert.equal(await notices(), "");
  for (const [body, status] of [["<!doctype html>", 200], ["", 404]]) {
    site(body, status);
    await assert.rejects(notices(), { code: "BUNDLE_REQUIRED" });
  }
});

test("licenses() reads what the build writes", () => {
  const text = formatLicenses([{ name: "a b", version: "1", texts: ["shared"] }, { name: "c", version: "2", texts: ["shared"] }, { name: "d", version: "3", texts: ["one\n\n==== two\n\nthree", "shared"] }]);
  const run = spawnSync(process.execPath, ["--conditions=browser", "--input-type=module", "-e",
    `globalThis.fetch = async () => new Response(${JSON.stringify(text)}); const { licenses } = await import(${JSON.stringify(new URL("../src/licenses.ts", import.meta.url).href)}); console.log(JSON.stringify(await licenses()))`], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout), [
    { name: "a b", version: "1", text: "shared" }, { name: "c", version: "2", text: "shared" }, { name: "d", version: "3", text: "shared\n\none\n\n ==== two\n\nthree" }]);
});
