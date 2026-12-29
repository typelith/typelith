import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { buildProgram, runProgram } from "../../compiler/test/support/build-program.mjs";
import { nativeLith } from "../../../tools/lib/native-lith.mjs";

for (const mode of ["--dev", "--release"]) {
  test(`static imports and asset fetch (${mode})`, t => {
    const dir = mkdtempSync(join(tmpdir(), "lith-asset-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const file = join(dir, "main.ts");
    const exe = join(dir, "app");
    writeFileSync(file, `
      import uri from "./a.png";
      import seed from "./seed.db";
      async function main(): Promise<void> {
        const response = await fetch(uri);
        console.log(typeof uri, uri.startsWith("asset://"), response.url === uri, response.status);
        const clone = response.clone();
        const bytes = await response.bytes();
        console.log(bytes[0], bytes.length, response.bodyUsed);
        bytes.fill(0);
        const blob = await clone.blob();
        console.log(blob.size, (await blob.slice(0, 2).bytes()).join(","), clone.bodyUsed);
        try { await clone.text(); } catch (e) { console.log(e instanceof TypeError); }
        const head = await fetch(new Request(uri, { method: "HEAD" }));
        console.log(head.body === null, head.headers.get("content-length"));
        console.log(await (await fetch(seed)).text());
        try { await fetch("asset://missing"); } catch (e) { console.log(e instanceof TypeError); }
        try { await fetch(uri, { method: "POST" }); } catch (e) { console.log(e instanceof TypeError); }
      }
      main();
    `);
    // Byte fetch is independent of image decoding. Use distinct sentinels so
    // each variant's exact file offset can be checked in the linked image.
    const files = new Map([
      ["a.png", Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 37, 41, 254, 94])],
      ["a@2x.png", Buffer.from("MP1-scales-two-times")],
      ["a@3x.png", Buffer.from("MP1-scales-three-times")],
      ["a.dark.png", Buffer.from("MP1-theme-dark")],
      ["seed.db", Buffer.from("MP1-release-seed")],
    ]);
    for (const [name, data] of files) writeFileSync(join(dir, name), data);
    buildProgram([mode, file, "--jobs", "2", "-o", exe], { cwd: dir });
    const image = readFileSync(exe);
    if (process.platform === "linux") {
      const sections = execFileSync("readelf", ["-SW", exe], { encoding: "utf8" });
      assert.match(sections, /\.rodata\.lith_assets\s+PROGBITS.*\sA\s+0\s+0\s+16\s*$/m);
    }
    const dev = mode === "--dev";
    for (const [name, data] of files) {
      if (dev) assert.equal(image.indexOf(data), -1, name);
      else {
        const position = image.indexOf(data);
        assert.ok(position >= 0, name);
        assert.equal(position % 16, 0, name);
        rmSync(join(dir, name));
      }
    }
    if (dev) {
      writeFileSync(join(dir, "a.png"), Buffer.from([254, 2, 3]));
      writeFileSync(join(dir, "seed.db"), "MP1-new-on-disk");
    }
    const result = runProgram(exe, [], { cwd: dir, timeout: 15000 });
    const data = dev ? "254 3 true\n3 254,2 true\ntrue\ntrue 3\nMP1-new-on-disk" :
      "137 13 true\n13 137,80 true\ntrue\ntrue 13\nMP1-release-seed";
    assert.equal(result, "string true true 200\n" + data + "\ntrue\ntrue\n");
  });
}

test("missing static import fails before linking", t => {
  const dir = mkdtempSync(join(tmpdir(), "lith-missing-asset-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const main = join(dir, "main.ts");
  writeFileSync(main, 'import uri from "./missing.png"; console.log(uri);');
  assert.throws(() => execFileSync(nativeLith(), ["check", main], { cwd: dir, stdio: "pipe" }),
    e => e.status === 1 && /Cannot read asset .*missing\.png/.test(e.stderr.toString()));
});
