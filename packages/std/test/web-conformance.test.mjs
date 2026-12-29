// The declared crypto.getRandomValues constraint (WebCrypto integer views only) and the symmetry of the Node host lith:cli
// with the AOT std module. The runtime behaviours live in tests/trace/own/{web-crypto-random-typemismatch,cli-exports}.
import { it } from "node:test";
import assert from "node:assert/strict";
import { buildProgram } from "../../compiler/test/support/build-program.mjs";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import * as ts from "../../../tools/lib/typescript.mjs";

function tryBuild(t, source) {
  const dir = mkdtempSync(join(tmpdir(), "web-w4c-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "main.ts");
  writeFileSync(file, source);
  buildProgram([file, "-o", join(dir, "main")]);
}

it("crypto.getRandomValues rejects Float32Array / Float64Array at compile time", (t) => {
  for (const view of ["Float32Array", "Float64Array"]) {
    assert.throws(() => tryBuild(t, `console.log(crypto.getRandomValues(new ${view}(2)).length);`), /error TS(S1024|2345)/, view);
  }
  tryBuild(t, "console.log(crypto.getRandomValues(new Uint16Array(2)).length);");
});

it("the Node host lith:cli has exactly the value exports of the AOT lith:cli", async () => {
  const source = readFileSync(new URL("../src/lith/cli.ts", import.meta.url), "utf8");
  const file = ts.parse("cli.ts", source);
  const aot = file.statements
    .filter(s => (ts.getCombinedModifierFlags(s) & ts.ModifierFlags.Export) !== 0 && (ts.isFunctionDeclaration(s) || ts.isVariableStatement(s) || ts.isClassDeclaration(s)))
    .map(s => ts.isVariableStatement(s) ? s.declarationList.declarations[0].name.text : s.name.text)
    .sort();
  const host = Object.keys(await import("../../host-node/src/lith/cli.mjs")).sort();
  assert.deepEqual(host, aot);
  assert.deepEqual(aot, ["inspect", "isDeepStrictEqual", "parseArgs", "stringWidth", "styleText"]);
});
