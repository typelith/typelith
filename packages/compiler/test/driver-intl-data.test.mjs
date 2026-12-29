// Data package of native Intl (driver/project/intl-data.ts, intlGroupsOf / intlDataDefs of emit/runtime/m5-native-app.ts, the `intl` of manifest lines read by prefix.ts):
// feature groups follow the grouped entries the program uses, languages the nearest package.json, the package is cached once per (generator, languages, groups) and the program root links it with .incbin.
// No toolchain: host and generator are fake; the real generator and programs are covered by the Intl programs of the corpus (own/intl-*, own/date-tz-*).

import { LAYOUT_HASH } from "../src/driver/toolchain/layout-hash.gen.ts";
import { checkoutAbi } from "./support/rt-table.mjs";
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { intlDataDefs, intlGroupsOf } from "../src/emit/runtime/m5-native-app.ts";
import { sym } from "../src/emit/ir/m5-mangle.ts";
import { intlDataFile, intlDataProvider, intlDataProviderFor, programLocales } from "../src/driver/project/intl-data.ts";
import { readLiblithManifest, resolveCodegen } from "../src/driver/project/prefix.ts";
import { createHash } from "node:crypto";
import { intlDataForGroups } from "../src/driver/pipeline.ts";
import { ar, elf, enc } from "./support/archive-builder.mjs";

/** A host with only a memory file system and a fake generator (run records the call and writes bytes to --out). */
function fakeHost(files, platform = "linux") {
  const fs = new Map(Object.entries(files).map(([k, v]) => [k, typeof v === "string" ? new TextEncoder().encode(v) : v]));
  const runs = [];
  return {
    platform, fs, runs, env: () => undefined,
    exists: (p) => fs.has(p),
    readFile: (p) => {
      const b = fs.get(p);
      if (b === undefined) throw new Error(`ENOENT ${p}`);
      return b;
    },
    readFileIfExists: (p) => fs.get(p),
    writeFileAtomic: (p, b) => { fs.set(p, b); },
    mkdirp: () => {},
    join: (...parts) => parts.join("/").replace(/\/+/g, "/"),
    run: (cmd, args) => {
      runs.push([cmd, ...args]);
      const out = args[args.indexOf("--out") + 1];
      fs.set(out, new Uint8Array([1, 2, 3, args[args.indexOf("--groups") + 1].length]));
      return { status: 0, stdout: "", stderr: "" };
    },
  };
}

const symbols = (over) => ({
  unit: "u", definedFunctions: [], referencedExternals: [], referencedNumberSymbols: [], dispatchTables: [], propTables: [],
  closureTypes: [], shapes: [], staticClosures: [], classValues: [], requiredRtEntries: [], ...over,
});

describe("Intl data package: feature groups, languages, cache and program root", () => {
  it("the manifest line's intl goes into NativeAppFn.intlGroup; entries without it are undefined", () => {
    const runtime = JSON.stringify({ k: "runtime", triple: "x86_64-unknown-linux-gnu", layout: { layoutHash: LAYOUT_HASH[64], layoutSymbol: "lith_layout_v" + LAYOUT_HASH[64] }, abi: checkoutAbi });
    const plural = '{"k":"fn","m":"lith:internal:system","rt":1,"abi":"status-out","sym":"lithapp_lith_intl_plural_select","name":"intlPluralSelect","params":[{"name":"pr","type":{"kind":"opaque"}},{"name":"x","type":{"kind":"number","repr":"f64"}}],"result":{"kind":"string"},"intl":"plural"}';
    const plain = '{"k":"fn","m":"lith:internal:system","rt":1,"abi":"status-out","sym":"lithapp_lith_process_pid","name":"processPid","params":[],"result":{"kind":"number","repr":"u32"}}';
    const m = readLiblithManifest(ar([{ name: "a.o", data: elf([{ name: ".lith_manifest", data: enc(`${runtime}\n${plural}\n${plain}\n`) }]) }]));
    assert.deepEqual(m.nativeFns.map((f) => [f.name, f.intlGroup]).sort(), [["intlPluralSelect", "plural"], ["processPid", undefined]]);
  });

  it("intlGroupsOf: entries with a group count when called or taken as a value, not their defining unit or unused ones; sorted by name", () => {
    const fn = (intlGroup) => ({ module: "lith:internal:system", symbol: "s", name: "n", paramKinds: [], className: undefined, isStatic: false, isCtor: false, intlGroup });
    const b = {
      classes: new Map(),
      entries: new Map([["m#plural", fn("plural")], ["m#number", fn("number")], ["m#list", fn("list")], ["m#pid", fn(undefined)], ["m#unused", fn("datetime")]]),
    };
    // an application module unit defines the direct entry (definedFunctions), not in referencedExternals
    const app = symbols({ definedFunctions: [sym.fn("m#plural"), sym.fn("m#unused")] });
    assert.deepEqual(intlGroupsOf(b, [app]), []);
    const user = symbols({ referencedExternals: [sym.fn("m#plural"), sym.fn("m#pid")], staticClosures: ["m#number"], closureTypes: [{ defKey: "m#list", captures: 0 }] });
    assert.deepEqual(intlGroupsOf(b, [app, user]), ["list", "number", "plural"]);
  });

  it("intlDataDefs: an empty package without data; with data, ELF / Mach-O each .incbin under their own section and symbol names, lengths as IR constants", () => {
    assert.deepEqual(intlDataDefs(undefined, undefined), ["@lith_intl_data = constant [1 x i8] zeroinitializer, align 8", "@lith_intl_data_len = constant i64 0, align 8"]);
    const linux = intlDataDefs({ path: "/c/intl-data/k.bin", size: 1234 }, "x86_64-unknown-linux-gnu").join("\n");
    assert.match(linux, /module asm "\.pushsection \.rodata\.lith_intl_data,\\22a\\22,@progbits"/);
    assert.match(linux, /module asm "\.globl lith_intl_data"/);
    assert.match(linux, /module asm "\.incbin \\22\/c\/intl-data\/k\.bin\\22"/);
    assert.match(linux, /@lith_intl_data_len = constant i64 1234, align 8/);
    assert.doesNotMatch(linux, /@lith_intl_data =/);
    const mac = intlDataDefs({ path: "/c/k.bin", size: 7 }, "aarch64-apple-darwin").join("\n");
    assert.match(mac, /module asm "\.pushsection __TEXT,__const"/);
    assert.match(mac, /module asm "_lith_intl_data:"/);
    assert.throws(() => intlDataDefs({ path: '/c/"x.bin', size: 1 }, "x86_64-unknown-linux-gnu"), /cannot be named in assembly/);
  });

  for (const [triple, section, name] of [
    ["x86_64-linux", ".rodata.lith_intl_data,\\22a\\22,@progbits", "lith_intl_data"],
    ["aarch64-linux", ".rodata.lith_intl_data,\\22a\\22,@progbits", "lith_intl_data"],
    ["thumbv8m.main-none-eabihf", ".rodata.lith_intl_data,\\22a\\22,%progbits", "lith_intl_data"],
    ["armv7-unknown-linux-gnueabihf", ".rodata.lith_intl_data,\\22a\\22,%progbits", "lith_intl_data"],
    ["x86_64-pc-windows-msvc", ".rdata,\\22dr\\22", "lith_intl_data"],
    ["aarch64-apple-darwin", "__TEXT,__const", "_lith_intl_data"],
  ]) {
    it(`intlDataDefs emits aligned read-only data for ${triple}`, () => {
      assert.deepEqual(intlDataDefs({ path: "/data.bin", size: 17 }, triple), [
        `module asm ".pushsection ${section}"`,
        `module asm ".globl ${name}"`,
        'module asm ".p2align 3"',
        `module asm "${name}:"`,
        'module asm ".incbin \\22/data.bin\\22"',
        'module asm ".byte 0"',
        'module asm ".popsection"',
        "@lith_intl_data_len = constant i64 17, align 8",
      ]);
    });
  }

  it("requires a known target for inline assembly", () => {
    const data = { path: "/data.bin", size: 17 };
    assert.throws(() => intlDataDefs(data, undefined), /target triple required/);
    assert.throws(() => intlDataDefs(data, "unknown"), /unsupported target/);
  });

  it("programLocales: the nearest package.json sets the languages; without lith.locales it is [\"en\"]; a mistake errors loudly", () => {
    const host = fakeHost({
      "/repo/package.json": JSON.stringify({ name: "r", lith: { locales: ["en", "zh-Hans", "en"] } }),
      "/repo/plain/package.json": JSON.stringify({ name: "p" }),
      "/repo/bad/package.json": JSON.stringify({ lith: { locales: ["en_US"] } }),
    });
    assert.deepEqual(programLocales(host, "/repo/tests/a.ts"), ["en", "zh-Hans"]);
    assert.deepEqual(programLocales(host, "/repo/plain/x/b.ts"), ["en"]);
    assert.deepEqual(programLocales(fakeHost({}), "/elsewhere/c.ts"), ["en"]);
    assert.throws(() => programLocales(host, "/repo/bad/c.ts"), /must be a non-empty list of BCP 47 language tags/);
  });

  it("intlDataFile: one generation per (generator, language, groups); the generator writes in the work directory, the result is cached; another generator changes the key", () => {
    const host = fakeHost({});
    const gen = { exe: "/bin/datagen", id: "gen-1" };
    const a = intlDataFile(host, gen, "/cache", ["en"], ["number", "plural"], "/work");
    assert.deepEqual(host.runs.length, 1);
    assert.deepEqual(host.runs[0].slice(0, 5), ["/bin/datagen", "--locales", "en", "--groups", "number,plural"]);
    assert.ok(host.runs[0][6].startsWith("/work/"), "the generator writes into the work directory first");
    assert.ok(a.path.startsWith("/work/") && a.path.endsWith(".bin"));
    assert.equal(a.size, 4);
    assert.match(intlDataDefs(a, "x86_64-linux")[0], /@progbits/);
    const again = intlDataFile(host, gen, "/cache", ["en"], ["plural", "number"], "/work2");
    assert.equal(host.runs.length, 1, "a cache hit does not call the generator again");
    assert.equal(again.path, a.path.replace("/work/", "/work2/"));
    assert.deepEqual(host.readFile(again.path), host.readFile(a.path));
    const other = intlDataFile(host, { exe: "/bin/datagen", id: "gen-2" }, "/cache", ["en"], ["number", "plural"], "/work");
    assert.notEqual(other.path, a.path);
    assert.equal(host.runs.length, 2);
    assert.equal([...host.fs.keys()].filter(path => path.startsWith("/cache/lith-tier0/v3/cur/intl/")).length, 2);
    host.env = key => key === "LITH_CACHE_VERIFY" ? "1" : undefined;
    intlDataFile(host, gen, "/cache", ["en"], ["plural", "number"], "/work3");
    assert.equal(host.runs.length, 3, "VERIFY regenerates even on a hit");
  });

  it("intlDataProvider: languages are taken once per entry; the same data selects the section by target across hosts", () => {
    const host = fakeHost({ "/p/package.json": JSON.stringify({ lith: { locales: ["de"] } }) }, "darwin");
    const provide = intlDataProvider(host, { exe: "/g", id: "i" }, "/cache", "/p/src/main.ts");
    const f = provide(["datetime"], "/w");
    assert.match(intlDataDefs(f, "aarch64-apple-darwin")[0], /__TEXT,__const/);
    assert.match(intlDataDefs(f, "thumbv8m.main-none-eabihf")[0], /%progbits/);
    assert.deepEqual(host.runs[0].slice(1, 5), ["--locales", "de", "--groups", "datetime"]);
  });

  it("missing data generator: a program using Intl errors at build time (what is missing, where it looked, how to fix), no empty package is linked", () => {
    const host = fakeHost({});
    const provide = intlDataProviderFor(host, { problem: "/cache/intl-datagen/abc/lith-intl-datagen has not been built" }, "/cache", "/p/src/main.ts");
    assert.throws(() => intlDataForGroups(["number", "plural"], { provider: provide, workDir: "/w" }),
      (e) => /uses Intl \(feature groups: number, plural\)/.test(e.message) && /\/cache\/intl-datagen\/abc\/lith-intl-datagen has not been built/.test(e.message) && /cargo build --release --locked -p lith-intl-datagen/.test(e.message) && /LITH_INTL_DATAGEN=/.test(e.message)
      && /node tools\/lith-native\.mjs prefix/.test(e.message));
    assert.throws(() => intlDataForGroups(["plural"], undefined), /refusing to link an empty data package/);
    assert.throws(() => intlDataForGroups(["plural"], { provider: undefined, workDir: "/w" }), /refusing to link an empty data package/);
    assert.equal(host.runs.length, 0);
  });

  it("no Intl use (empty feature groups, decided by reachability): no data package and no generator needed", () => {
    assert.equal(intlDataForGroups([], undefined), undefined);
    const provide = intlDataProviderFor(fakeHost({}), { problem: "x" }, "/cache", "/p/src/main.ts");
    assert.equal(intlDataForGroups([], { provider: provide, workDir: "/w" }), undefined);
  });

  it("with the generator present intlDataProviderFor behaves as intlDataProvider", () => {
    const host = fakeHost({});
    const f = intlDataProviderFor(host, { exe: "/g", id: "i" }, "/cache", "/p/src/main.ts")(["plural"], "/w");
    assert.match(intlDataDefs(f, "aarch64-linux")[0], /@progbits/);
    assert.equal(host.runs.length, 1);
  });
});

describe("the Intl generator in the toolchain", () => {
  it("the driver reads LITH_INTL_DATAGEN itself (the native lith has no Node host to read it)", () => {
    const bytes = enc("datagen binary");
    const host = (files) => ({
      platform: "linux", arch: "x64", join: (...p) => p.join("/"), env: (k) => (k === "LITH_INTL_DATAGEN" ? "/x/gen" : undefined),
      exists: (p) => files.includes(p), readFile: () => bytes,
    });
    const found = resolveCodegen(host(["/x/gen", "/l.a"]), "x86_64-unknown-linux-gnu", { liblith: "/l.a" });
    assert.deepEqual(found.intlDatagen, { exe: "/x/gen", id: createHash("sha256").update(bytes).digest("hex") }, "the same id as the Node host's");
    const missing = resolveCodegen(host(["/l.a"]), "x86_64-unknown-linux-gnu", { liblith: "/l.a" });
    assert.deepEqual(missing.intlDatagen, { problem: "LITH_INTL_DATAGEN=/x/gen does not exist" });
  });
});

it("a data file that the cache cannot keep is said", () => {
  const said = [];
  const host = fakeHost({});
  const write = host.writeFileAtomic;
  Object.assign(host, { cacheFs: {}, stderr: t => said.push(t),
    writeFileAtomic: (p, b) => { if (p.startsWith("/cache")) throw new Error("ENOSPC"); write(p, b); } });
  assert.equal(intlDataFile(host, { exe: "/bin/datagen", id: "g" }, "/cache", ["en"], ["number"], "/work").size, 4);
  assert.match(said.join(""), /cannot write the compile cache.*ENOSPC/s);
});

it("cacheDir undefined (--no-cache) bypasses Tier0 cache read and write completely", () => {
  const host = fakeHost({});
  const gen = { exe: "/bin/datagen", id: "gen-nocache" };
  // Populate Tier0 cache first to prove cacheDir=undefined does not read from it either
  intlDataFile(host, gen, "/cache", ["en"], ["number"], "/warm");
  assert.equal(host.runs.length, 1);
  const tier0EntriesBefore = [...host.fs.keys()].filter((p) => p.startsWith("/cache/"));
  assert.equal(tier0EntriesBefore.length, 1);

  const provide = intlDataProviderFor(host, gen, undefined, "/p/src/main.ts");
  const a = provide(["number"], "/work-nc-1");
  const b = provide(["number"], "/work-nc-2");
  assert.equal(host.runs.length, 3, "--no-cache runs datagen directly without reading Tier0 cache");
  assert.ok(a.path.startsWith("/work-nc-1/") && b.path.startsWith("/work-nc-2/"));
  const nonWorkCacheWrites = [...host.fs.keys()].filter((p) => p.includes("lith-tier0") && !p.startsWith("/cache/"));
  assert.deepEqual(nonWorkCacheWrites, [], "--no-cache must not create any Tier0 store in workDir");
});
