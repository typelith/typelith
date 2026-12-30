// console prints the frames of an error below its header, as Node does with its `stack`. The corpus compares with Node, whose
// paths differ, so the text is checked here.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { nativeLith } from "../../../tools/lib/native-lith.mjs";

const SOURCE = `function deep(n: number): number {
  if (n > 0) return deep(n - 1) + 1;
  throw new RangeError("bad");
}
class Mine extends Error {}
class Holder {
  run(): void { deep(1); }
}
try { new Holder().run(); } catch (e) {
  console.log(e);
  console.log("caught", { inner: e });
}
try { throw new Mine("two\\nlines"); } catch (e) { console.log(e); }
console.log(new Error("never thrown"), [new Error("nested")]);
const own = new Error("own");
(own as { stack?: string }).stack = "a text of its own";
try { throw own; } catch (e) { console.log(e); }
`;

function output(...flags) {
  using dir = mkdtempDisposableSync(join(tmpdir(), "error-frames-"));
  const main = join(dir.path, "main.ts"), program = join(dir.path, "main");
  // The files are named from the package, which would otherwise be one that lies above the temporary directory.
  writeFileSync(join(dir.path, "package.json"), '{"name":"error-frames","type":"module"}');
  writeFileSync(main, SOURCE);
  execFileSync(nativeLith(), ["build", ...flags, main, "-o", program], { stdio: ["ignore", "ignore", "inherit"] });
  return execFileSync(program, { encoding: "utf8" });
}

test("a caught error is printed with the frames of its throw", () => {
  assert.equal(output(), `RangeError: bad
    at deep (main.ts:3:9)
    at deep (main.ts:2:21)
    at Holder.run (main.ts:7:17)
    at <init> (main.ts:9:7)
caught {
  inner: RangeError: bad
      at deep (main.ts:3:9)
      at deep (main.ts:2:21)
      at Holder.run (main.ts:7:17)
      at <init> (main.ts:9:7)
}
Mine [Error]: two
lines
    at <init> (main.ts:13:13)
Error: never thrown [ [Error: nested] ]
a text of its own
`);
});

test("without line tables only the header is printed", () => {
  assert.equal(output("--no-line-tables").split("\n")[0], "RangeError: bad");
  assert.doesNotMatch(output("--no-line-tables"), / at /);
});
