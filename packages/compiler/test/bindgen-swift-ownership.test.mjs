// BE-7.4 (B80.5, B80.6): who owns the handles a generated Swift entry makes. Compiles `lith bindgen swift` output for a small
// module with swiftc and runs tests/bindgen/apple/ownership/main.swift against its C entries; needs a Mac.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runBindgen } from "../src/bindgen/cli.ts";

const PROBE = resolve(import.meta.dirname, "../../../tests/bindgen/apple/ownership");
const mac = process.platform === "darwin";

test("a request owns the handles it makes until its reply is delivered; objects leave the table unlocked",
  { skip: mac ? false : "NOT-RUN: needs swiftc and Foundation (a Mac)" }, () => {
    using tmp = mkdtempDisposableSync(join(tmpdir(), "bindgen-swift-ownership-"));
    const dir = tmp.path;
    runBindgen({ join, resolvePath: (p) => resolve(p), exists: (p) => p === join(PROBE, "Probe.swiftinterface"), stdout() {},
      mkdirp: (p) => mkdirSync(p, { recursive: true }), readFile: (p) => readFileSync(p), writeFile: (p, d) => writeFileSync(p, d),
      compilerSrc: resolve(import.meta.dirname, "../src") },
    ["swift", join(PROBE, "Probe.swiftinterface"), "--platform", "macos", "--module", "Probe", "--roots", "Thing,pair,sum,refuse,later", "-o", dir]);
    const run = (cmd, ...args) => {
      const r = spawnSync(cmd, args, { cwd: dir, encoding: "utf8", timeout: 300_000 });
      assert.equal(r.status, 0, `${cmd} ${args.join(" ")}\n${r.stdout}${r.stderr}${r.error ?? ""}`);
    };
    run("swiftc", "-emit-library", "-static", "-emit-module", "-parse-as-library", "-module-name", "Probe", join(PROBE, "Probe.swift"), "-o", "libProbe.a");
    run("swiftc", "-O", "-module-name", "ownership", "-I", ".", "-L", ".", "-lProbe", "swift/Probe.gen.swift", resolve(import.meta.dirname, "../src/bindgen/LithBindgen.swift"), join(PROBE, "main.swift"), "-o", "ownership");
    run(join(dir, "ownership"));
  });
