// Data package of native Intl (driver/project/intl-data.ts, intlGroupsOf / intlDataDefs of emit/runtime/m5-native-app.ts, the `intl` of manifest lines read by prefix.ts):
// feature groups follow the grouped entries the program uses, languages the nearest package.json, the package is cached once per (generator, languages, groups) and the program root links it with .incbin.
// Host and generator are fake except in the last test; programs are covered by the Intl programs of the corpus (own/intl-*, own/date-tz-*).

import { LAYOUT_HASH } from "../src/driver/toolchain/layout-hash.gen.ts";
import { checkoutAbi } from "./support/rt-table.mjs";
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { intlDataDefs, intlGroupsOf } from "../src/emit/runtime/m5-native-app.ts";
import { sym } from "../src/emit/ir/m5-mangle.ts";
import { intlDataFile, intlDataProvider, programLocales } from "../src/driver/project/intl-data.ts";
import { readLiblithManifest } from "../src/driver/project/prefix.ts";
import { createNodeDriverHost } from "../../host-node/src/driver-host.mjs";
import { intlDataForGroups } from "../src/driver/pipeline.ts";
import { ar, elf, enc } from "./support/archive-builder.mjs";

/** A host with only a memory file system and a fake generator, which records its calls; `generator` is its identity. */
function fakeHost(files, platform = "linux") {
  const fs = new Map(Object.entries(files).map(([k, v]) => [k, typeof v === "string" ? new TextEncoder().encode(v) : v]));
  const runs = [];
  const host = {
    platform, fs, runs, env: () => undefined, generator: "gen-1",
    intlData: {
      id: () => host.generator,
      generate(locales, groups) {
        runs.push([locales.join(","), groups.join(",")]);
        return new Uint8Array([1, 2, 3, groups.join(",").length]);
      },
    },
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
  };
  return host;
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

  it("intlDataFile: one generation per (generator, language, groups); the generator writes in the work directory, the result is cached; another generator changes the key and not the name of equal data", () => {
    const host = fakeHost({});
    const a = intlDataFile(host, "/cache", ["en"], ["number", "plural"], "/work");
    assert.deepEqual(host.runs, [["en", "number,plural"]]);
    assert.ok(a.path.startsWith("/work/") && a.path.endsWith(".bin"));
    assert.equal(a.size, 4);
    assert.match(intlDataDefs(a, "x86_64-linux")[0], /@progbits/);
    const again = intlDataFile(host, "/cache", ["en"], ["plural", "number"], "/work2");
    assert.equal(host.runs.length, 1, "a cache hit does not call the generator again");
    assert.equal(again.path, a.path.replace("/work/", "/work2/"));
    assert.deepEqual(host.readFile(again.path), host.readFile(a.path));
    host.generator = "gen-2";
    const other = intlDataFile(host, "/cache", ["en"], ["number", "plural"], "/work");
    assert.equal(other.path, a.path, "the name is that of the data, which is equal");
    assert.equal(host.runs.length, 2);
    assert.equal([...host.fs.keys()].filter(path => path.startsWith("/cache/lith-tier0/v3/cur/intl/")).length, 2);
    host.env = key => key === "LITH_CACHE_VERIFY" ? "1" : undefined;
    intlDataFile(host, "/cache", ["en"], ["plural", "number"], "/work3");
    assert.equal(host.runs.length, 3, "VERIFY regenerates even on a hit");
  });

  it("the data file is named by what it holds: other data, another name, whatever generated it", () => {
    const host = fakeHost({});
    const name = (generator, data) => {
      Object.assign(host, { generator, intlData: { id: () => generator, generate: () => new TextEncoder().encode(data) } });
      return intlDataFile(host, undefined, ["en"], ["number"], "/work").path;
    };
    assert.equal(name("gen-1", "a"), name("gen-2", "a"));
    assert.notEqual(name("gen-1", "a"), name("gen-1", "b"));
  });

  it("intlDataProvider: languages are taken once per entry; the same data selects the section by target across hosts", () => {
    const host = fakeHost({ "/p/package.json": JSON.stringify({ lith: { locales: ["de"] } }) }, "darwin");
    const provide = intlDataProvider(host, "/cache", "/p/src/main.ts");
    const f = provide(["datetime"], "/w");
    assert.match(intlDataDefs(f, "aarch64-apple-darwin")[0], /__TEXT,__const/);
    assert.match(intlDataDefs(f, "thumbv8m.main-none-eabihf")[0], /%progbits/);
    assert.deepEqual(host.runs, [["de", "datetime"]]);
  });

  it("a build with no provider refuses a program that uses Intl", () => {
    assert.throws(() => intlDataForGroups(["plural"], undefined), /refusing to link an empty data package/);
    assert.throws(() => intlDataForGroups(["plural"], { provider: undefined, workDir: "/w" }), /refusing to link an empty data package/);
  });

  it("no Intl use (empty feature groups, decided by reachability): no data package", () => {
    assert.equal(intlDataForGroups([], undefined), undefined);
    const host = fakeHost({});
    const provide = intlDataProvider(host, "/cache", "/p/src/main.ts");
    assert.equal(intlDataForGroups([], { provider: provide, workDir: "/w" }), undefined);
    assert.equal(host.runs.length, 0);
  });

});

describe("the Intl generator of the compiler", () => {
  it("answers a package with its header and the data of the groups asked for", () => {
    const { intlData } = createNodeDriverHost();
    const small = intlData.generate(["en"], ["plural"]), large = intlData.generate(["en", "de"], ["plural", "number"]);
    assert.equal(new TextDecoder().decode(small.subarray(0, 8)), "LITHINTL");
    assert.ok(large.length > small.length);
    assert.deepEqual(intlData.generate(["en"], ["plural"]), small);
    assert.throws(() => intlData.generate(["en"], ["no-such-group"]), /intl data: /);
  });
});

it("a data file that the cache cannot keep is said", () => {
  const said = [];
  const host = fakeHost({});
  const write = host.writeFileAtomic;
  Object.assign(host, { cacheFs: {}, stderr: t => said.push(t),
    writeFileAtomic: (p, b) => { if (p.startsWith("/cache")) throw new Error("ENOSPC"); write(p, b); } });
  assert.equal(intlDataFile(host, "/cache", ["en"], ["number"], "/work").size, 4);
  assert.match(said.join(""), /cannot write the compile cache.*ENOSPC/s);
});

it("cacheDir undefined (--no-cache) bypasses Tier0 cache read and write completely", () => {
  const host = fakeHost({});
  // Populate Tier0 cache first to prove cacheDir=undefined does not read from it either
  intlDataFile(host, "/cache", ["en"], ["number"], "/warm");
  assert.equal(host.runs.length, 1);
  const tier0EntriesBefore = [...host.fs.keys()].filter((p) => p.startsWith("/cache/"));
  assert.equal(tier0EntriesBefore.length, 1);

  const provide = intlDataProvider(host, undefined, "/p/src/main.ts");
  const a = provide(["number"], "/work-nc-1");
  const b = provide(["number"], "/work-nc-2");
  assert.equal(host.runs.length, 3, "--no-cache runs the generator without reading Tier0 cache");
  assert.ok(a.path.startsWith("/work-nc-1/") && b.path.startsWith("/work-nc-2/"));
  const nonWorkCacheWrites = [...host.fs.keys()].filter((p) => p.includes("lith-tier0") && !p.startsWith("/cache/"));
  assert.deepEqual(nonWorkCacheWrites, [], "--no-cache must not create any Tier0 store in workDir");
});
