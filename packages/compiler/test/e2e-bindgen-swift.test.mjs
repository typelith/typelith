// End to end on a Mac: `lith bindgen swift`, `lith build` (swiftc), and the program. A Swift module of a package has one of each shape that
// crosses; CryptoKit is an Apple framework, from the interface that the SDK synthesizes.
// @requires-archives
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { nativeLith } from "../../../tools/lib/native-lith.mjs";

const LITH = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const APPLE = join(LITH, "tests/bindgen/apple");
const options = { skip: process.platform === "darwin" ? false : "requires macOS", timeout: 900_000 };
const lith = (cwd, ...args) => spawnSync(nativeLith(), args,
  { cwd, encoding: "utf8", timeout: 600_000 });

/** A program in a temporary directory: `files` of tests/bindgen/apple, bindings by `bindgen`, built and run. */
function run(files, bindgen) {
  const dir = mkdtempSync(join(tmpdir(), "lith-swift-"));
  try {
    for (const f of files) copyFileSync(join(APPLE, f), join(dir, f.slice(f.indexOf("/") + 1)));
    writeFileSync(join(dir, "package.json"), '{"name":"swift-roundtrip","type":"module"}\n');
    writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({
      extends: join(LITH, "packages/tsconfig/tsconfig.json"),
      compilerOptions: { lib: ["esnext", "lith.web", "lith", "lith.ffi"], customConditions: ["lith"], module: "nodenext", allowImportingTsExtensions: true, noEmit: true },
      include: ["main.ts", "src/gen/**/*.ts"],
    }));
    const gen = lith(dir, "bindgen", "swift", ...bindgen(dir), "--platform", "macos", "--package", "-o", ".");
    assert.equal(gen.status, 0, gen.stdout + gen.stderr);
    const build = lith(dir, "build", "--release", "--project", "tsconfig.json", "-o", join(dir, "probe"));
    assert.equal(build.status, 0, build.stdout + build.stderr);
    const out = spawnSync(join(dir, "probe"), { encoding: "utf8", timeout: 60_000 });
    assert.equal(out.status, 0, out.stdout + out.stderr);
    return out.stdout.trimEnd().split("\n");
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test("a Swift module is called from TypeScript", options, () => {
  const lines = run(["roundtrip/Probe.swift", "roundtrip/Probe.swiftinterface", "roundtrip/main.ts"],
    () => ["Probe.swiftinterface", "--swift-source", "Probe.swift", "--roots", "Thing,live,twice,refuse,later,each,reverse,onMain,slow,startsWith,matches,ticks,words,next,area,unit,tighten,half,table,sizes,lateRefusal,overload,onlyLater,Trouble"]);
  assert.deepEqual(lines, [
    "sync 20 40 1", "async 21 2", "throws Probe.Refused 1 refused by Probe", "callback 0,1,2", "data 3,2,1",
    "main 1", "closed after the call 500", "predicate true false",
    "tick 1", "twice lith.bindgen 1 next was called before the last one answered", "cancelled NSCocoaErrorDomain 3072 cancelled", "left closed", "sequence 0,1,2",
    "enum middle low", 'values r2.0 b2 x@high - {"kind":"box","_0":{"least":0,"most":1}} null', "struct 9007199254740993n",
    "missing 2 null null", "map a=1.5+1.5 b=null", "list true,false,true",
    'error Probe.Trouble 2 lost | no cause | {"kind":"lost"}',
    'error Probe.Trouble 0 broken(Probe.Level.high, why: "rust") | no cause | {"kind":"broken","_0":{"kind":"high"},"why":"rust"}',
    'error Probe.Trouble 1 below(Foundation.URLError(_nsError: Error Domain=NSURLErrorDomain Code=-1001 "(null)")) | NSURLErrorDomain -1001 The operation couldn’t be completed. (NSURLErrorDomain error -1001.) | ' +
      '{"kind":"below","_0":"NSURLErrorDomain -1001 The operation couldn’t be completed. (NSURLErrorDomain error -1001.)"}',
    "another error null null", "argument lith.bindgen 1 not a URL: ", "later lith.bindgen 2 Probe.onlyLater needs macOS 99.0",
    "released 0", "closed true",
  ]);
});

test("CryptoKit: SHA-256 from the SDK's own interface", options, () => {
  const lines = run(["cryptokit/main.ts"], (dir) => {
    const sdk = execFileSync("xcrun", ["--show-sdk-path"], { encoding: "utf8" }).trim();
    execFileSync("xcrun", ["swift-synthesize-interface", "-include-submodules", "-print-fully-qualified-types", "-module-name", "CryptoKit",
      "-target", "arm64-apple-macosx14.0", "-sdk", sdk, "-o", join(dir, "CryptoKit.swiftinterface")]);
    return ["CryptoKit.swiftinterface", "--module", "CryptoKit", "--roots", "SHA256"];
  });
  assert.deepEqual(lines, ["sha256 ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"]);
});
