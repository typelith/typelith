import { test } from "node:test";
import assert from "node:assert/strict";
import { runBindgen } from "../src/bindgen/cli.ts";
import { join, resolve } from "node:path";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";

const source = `public func stage(_ callback: @escaping (Foundation.URL?, Swift.Error?) -> Swift.Void)
public func anchor(_ answer: @escaping () -> Swift.Int32)
`;
function generate(...policies) {
  const out = new Map();
  const host = { join, resolvePath: p => p, exists: p => p === "Probe.swiftinterface", mkdirp() {}, stdout() {},
    compilerSrc: resolve(import.meta.dirname, "../src"),
    readFile: p => p === "Probe.swiftinterface" ? new TextEncoder().encode(source) : readFileSync(p),
    writeFile: (p, data) => out.set(p, data) };
  runBindgen(host, ["swift", "Probe.swiftinterface", "--platform", "macos", "--module", "Probe",
    "--roots", "stage,anchor", ...policies.flatMap(p => ["--callback", p])]);
  return out;
}
const capture = "Probe.stage.callback=capture-before-return";
const sync = "Probe.anchor.answer=native-sync";
test("capture-before-return stages a URL and sends only the optional owned link", () => {
  const out = generate(capture, sync);
  assert.match(out.get("swift/Probe.gen.swift"), /Probe\.stage\(\{ x0, _ in a0\(link\(x0\)\) \}\)/);
  assert.match(out.get("src/gen/macos.gen.ts"), /block: \["NSString\?"\], return: "void", timeout: 0 \}/);
  assert.match(out.get("src/gen/macos.gen.ts"), /stage\(callback: \(stagedURL: string \| null\) => void\)/);
  assert.throws(() => generate("Probe.missing.cb=capture-before-return"), /unmatched/);
});
test("native-sync reads a typed answer at registration and returns it without a Port hop", () => {
  const out = generate(capture, sync);
  assert.match(out.get("swift/Probe.gen.swift"), /let answer0: Swift\.Int32 = a0\n *Probe\.anchor\(\{ answer0 \}\)/);
  assert.match(out.get("src/gen/macos.gen.ts"), /anchor\(answer: number\)/);
  assert.throws(() => generate("Probe.stage.callback=native-sync"), /needs a return/);
  if (process.env.LITH_SWIFT_PROBE_OUT) {
    for (const [path, data] of out) if (path.endsWith(".swift")) {
      mkdirSync(process.env.LITH_SWIFT_PROBE_OUT, { recursive: true });
      writeFileSync(join(process.env.LITH_SWIFT_PROBE_OUT, path.slice(6)), data);
    }
  }
});
