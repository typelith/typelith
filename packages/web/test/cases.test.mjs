import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hash } from "node:crypto";
import { buildProgram, runProgram } from "../../compiler/test/support/build-program.mjs";

const expected = String.raw`e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855
ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad
9f4390f8d30c2dd92ec9f095b65e2b9ae9b0a925a5258e241c9f1e910f734318
a5fc6e203a4c2b657d0d153885932414b2ffc6a93f0f8bf8b3183315e5a7212c
${hash("sha256", "a".repeat(63))}
52b6419d27bd7f547cee3b92f8c17a908b8a49601ecbec161e5030de1dfe9e0a
${hash("sha256", "a".repeat(65))}
f3c9dd4aef1f45b20f1fcf5d7e658390cf541652efb87962b34b00cd36bb8443
92312a1c578e0bd867f0fc21b9c85c7613a6e4eefeab2737496bae9bb7c23144
cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0
cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0
Digest already called
Digest already called
36 7 true true
65537 -4 0
true false
/files/a.tar.gz /files a.tar .gz /files/a.tar.gz
../a/ true b
C:\b.txt b.txt
"a"
"b"
""
"c\rd"
"last\r"
{"n":1}
false
7 add "x\ny" 25
0abcff
`;

test("browser modules in Node", () => {
  const output = execFileSync(process.execPath, ["--input-type=module", "-e", `
    import { registerHooks } from "node:module";
    import { pathToFileURL } from "node:url";
    import { readFileSync } from "node:fs";
    import { lith } from "@typelith/web/vite";
    const plugin = lith();
    plugin.transform(readFileSync("cases.ts", "utf8"), "cases.ts");
    plugin.closeBundle();
    registerHooks({
      resolve(id, context, next) {
        const file = plugin.resolveId(id);
        return file ? { shortCircuit: true, url: pathToFileURL(file).href } : next(id, context);
      }
    });
    await import("./cases.ts");
  `], { cwd: import.meta.dirname, encoding: "utf8", timeout: 30000 });
  assert.equal(output, expected);
});

test("native program matches the same transcript", t => {
  const dir = mkdtempSync(join(tmpdir(), "lith-web-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, "cases");
  buildProgram([join(import.meta.dirname, "cases.ts"), "--dev", "--jobs", "2", "-o", bin]);
  assert.equal(runProgram(bin), expected);
});
