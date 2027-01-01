// Unit tests of the tier0 cache: atomic writes / bad files / VERIFY comparison of the store, frontend entry codec, session option fingerprint, source grouping of the version entry.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { CacheVerifyError, HEADER, Tier0Store, openTier0 } from "../src/driver/cache/store.ts";
import { nativeReachability } from "../src/driver/pipeline.ts";
import { computeHirCacheKey } from "../src/fe/plan.ts";
import { cacheVersions, objKey } from "../src/driver/cache/keys.ts";
import {
  Tier0FrontendCacheStore, decodeFrontendEntry, encodeFrontendEntry, sessionOptionsFingerprint, withTier0Versions,
} from "../src/driver/cache/frontend-store.ts";
import { allocAligned8, viewUint8 } from "../src/hir/ids.ts";
import { createNodeDriverHost } from "../../host-node/src/driver-host.mjs";
import { DAMAGE } from "./support/cache-damage.mjs";
import { SOURCE_GROUPS, compilerSourceHashes, loadedSourceHashes, nodeCacheInputs, defaultCacheDir, fileSha256, treeHash } from "../../host-node/src/cache-inputs.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const PACKAGES = resolve(HERE, "../..");
const host = createNodeDriverHost({});
const bytes = (s) => new TextEncoder().encode(s);
const tmp = () => mkdtempSync(join(tmpdir(), "lith-tier0-"));
const KEY = "ab".repeat(32);

function seg(text) {
  const b = bytes(text);
  const out = allocAligned8(b.byteLength);
  viewUint8(out, 0, b.byteLength).set(b);
  return out;
}

describe("Tier0Store", () => {
  it("round-trips through an atomic file per key and counts hits", () => {
    const dir = tmp();
    try {
      const s = new Tier0Store(host, dir, false);
      assert.equal(s.get("obj", KEY), undefined);
      s.write("obj", KEY, bytes("object"));
      assert.deepEqual([...s.get("obj", KEY)], [...bytes("object")]);
      assert.deepEqual(s.stats.obj, { hits: 1, misses: 1, writes: 1, verified: 0, bytesRead: HEADER + 6, bytesWritten: HEADER + 6 });
      const shard = join(dir, "lith-tier0", "v3", "cur", "obj", "ab");
      assert.deepEqual(readdirSync(shard), [KEY], "no temp files left behind");
      // a second store (another worker) sees the entry
      assert.deepEqual([...new Tier0Store(host, dir, false).get("obj", KEY)], [...bytes("object")]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("treats a truncated header as a miss", () => {
    const dir = tmp();
    try {
      const s = new Tier0Store(host, dir, false);
      s.write("tir", KEY, bytes("payload"));
      const f = join(dir, "lith-tier0", "v3", "cur", "tir", "ab", KEY);
      writeFileSync(f, readFileSync(f).subarray(0, 14));
      assert.equal(s.get("tir", KEY), undefined);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("treats a 0-byte or truncated-JSON entry (crashed writer) as a miss and recomputes", () => {
    const dir = tmp();
    try {
      const s = new Tier0Store(host, dir, false);
      for (const [tier, garbage] of [["hir", new Uint8Array(0)], ["tir", bytes('{"declHash":"ab')], ["obj", new Uint8Array(0)]]) {
        const shard = join(dir, "lith-tier0", "v3", "cur", tier, "ab");
        mkdirSync(shard, { recursive: true });
        writeFileSync(join(shard, KEY), garbage);
        assert.equal(s.get(tier, KEY), undefined, `${tier}: unreadable entry is a miss`);
        let runs = 0;
        const out = s.through(tier, KEY, () => "k", () => (runs++, bytes("fresh")));
        assert.equal(runs, 1, `${tier}: recomputed`);
        assert.deepEqual([...out], [...bytes("fresh")]);
        assert.deepEqual([...s.get(tier, KEY)], [...bytes("fresh")], `${tier}: replaced by a whole entry`);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a frontend entry that passes the checksum but cannot be decoded is a miss, not a throw", async () => {
    const dir = tmp();
    try {
      const store = new Tier0Store(host, dir, false);
      store.write("tir", KEY, bytes("not a frontend entry"));
      store.write("hir", KEY, new Uint8Array(0));
      const fe = new Tier0FrontendCacheStore(store, "v");
      assert.equal(await fe.getTir(KEY), undefined);
      assert.equal(await fe.getHir(KEY), undefined);
      assert.deepEqual([store.stats.tir.hits, store.stats.tir.misses, store.stats.hir.hits, store.stats.hir.misses], [0, 1, 0, 1]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("writeFileAtomic never shows a partial file under the final name and leaves no temp behind", () => {
    const dir = tmp();
    try {
      const target = join(dir, "entry");
      host.writeFileAtomic(target, bytes("old"));
      // The rename fails (the final name is a non-empty directory): the error surfaces, the temp is removed.
      const blocked = join(dir, "blocked");
      mkdirSync(join(blocked, "child"), { recursive: true });
      assert.throws(() => host.writeFileAtomic(blocked, bytes("new")));
      assert.deepEqual(readdirSync(dir).sort(), ["blocked", "entry"]);
      host.writeFileAtomic(target, bytes("newer"));
      assert.equal(readFileSync(target, "utf8"), "newer");
      assert.deepEqual(readdirSync(dir).sort(), ["blocked", "entry"]);
      // A writer that died after creating its temp (before rename) leaves the final name absent, so readers miss.
      const s = new Tier0Store({ ...host, writeFileAtomic: (p) => { writeFileSync(`${p}.tmp-crash`, new Uint8Array(0)); throw new Error("crash"); } }, dir, false);
      s.write("obj", KEY, bytes("x")); // the entry is lost, the build goes on
      assert.equal(new Tier0Store(host, dir, false).get("obj", KEY), undefined);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("repairs the entry when the payload no longer matches its checksum (same length)", () => {
    const dir = tmp();
    try {
      const s = new Tier0Store(host, dir, false);
      s.write("obj", KEY, bytes("payload"));
      const f = join(dir, "lith-tier0", "v3", "cur", "obj", "ab", KEY);
      const raw = readFileSync(f);
      raw[raw.length - 1] ^= 1;
      writeFileSync(f, raw);
      assert.equal(s.get("obj", KEY), undefined);
      s.through("obj", KEY, () => "repair", () => bytes("payload"));
      assert.deepEqual(s.get("obj", KEY), bytes("payload"));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reads what came with the toolchain after its own entries, and never writes there", () => {
    const dir = tmp();
    try {
      const toolchainCache = join(dir, "toolchain"), own = join(dir, "own"), file = join(toolchainCache, "lith-tier0/v3/cur/obj/ab", KEY);
      const open = (verify = false) => new Tier0Store({ ...host, toolchainCache }, own, verify);
      assert.equal(open().get("obj", KEY), undefined, "a toolchain without a cache changes nothing");
      new Tier0Store(host, toolchainCache, false).write("obj", KEY, bytes("shipped"));
      const whole = readFileSync(file);
      const s = open();
      assert.deepEqual(s.get("obj", KEY), bytes("shipped"));
      assert.equal(s.stats.obj.hits, 1);
      assert.ok(!existsSync(own), "a hit copies nothing");
      open(true).check("obj", KEY, bytes("shipped"), () => "same");
      assert.throws(() => open(true).check("obj", KEY, bytes("shipPed"), () => "other"), CacheVerifyError);
      const formats = [whole.subarray(0, -1), Buffer.from(whole).fill(1, HEADER), Buffer.from(whole).fill(9, 4, 5), Buffer.from("a file of somebody else"), Buffer.alloc(0)];
      for (const bad of formats) {
        writeFileSync(file, bad);
        assert.equal(open().get("obj", KEY), undefined);
      }
      open().through("obj", KEY, () => "own", () => bytes("own"));
      writeFileSync(file, whole);
      assert.deepEqual(open().get("obj", KEY), bytes("own"), "its own entry comes first");
      const refuse = (refused) => (payload) => { const text = new TextDecoder().decode(payload); if (refused.includes(text)) throw new Error(text); return text; };
      assert.equal(open().getWith("obj", KEY, refuse([])), "own");
      assert.equal(open().getWith("obj", KEY, refuse(["own"])), "shipped", "unless it was made of other files");
      assert.equal(open().getWith("obj", KEY, refuse(["own", "shipped"])), undefined);
      assert.deepEqual(readFileSync(file), whole);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("through() skips the computation on a hit; VERIFY recomputes and compares", () => {
    const dir = tmp();
    try {
      const s = new Tier0Store(host, dir, false);
      let runs = 0;
      const compute = () => (runs++, bytes("o1"));
      s.through("obj", KEY, () => "inputs", compute);
      s.through("obj", KEY, () => "inputs", compute);
      assert.equal(runs, 1);
      const v = openTier0({ ...host, env: (n) => (n === "LITH_VERIFY" ? "cache" : undefined) }, dir);
      assert.equal(v.verify, true);
      v.through("obj", KEY, () => "inputs", compute);
      assert.equal(runs, 2, "VERIFY recomputes on a hit");
      assert.equal(v.stats.obj.verified, 1);
      assert.throws(() => v.through("obj", KEY, () => "unit u; key = H(…)", () => bytes("o2")), (e) => {
        assert.ok(e instanceof CacheVerifyError);
        assert.match(e.message, /obj .*unit u; key = H\(…\).*first difference at byte 1/);
        return true;
      });
      assert.equal(v.mismatches.length, 1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a writer that sees the quota passed after another one rotated keeps both generations", () => {
    const dir = tmp();
    const keyOf = (i) => i.toString(16).padStart(2, "0").repeat(32);
    const quotaGB = 4096 / 1024 ** 3;
    const payload = bytes("x".repeat(1000));
    try {
      const a = new Tier0Store(host, dir, false, quotaGB);
      for (let i = 0; i < 4; i++) a.write("obj", keyOf(i), payload); // 4080 of 4096 bytes
      // b counts itself past the quota; before it can move anything, a passes it too, rotates and starts the new generation
      let raced = false;
      const cacheFs = {
        ...host.cacheFs,
        rename(from, to) {
          if (!raced) {
            raced = true;
            a.write("obj", keyOf(5), payload);
            a.write("obj", keyOf(6), payload);
          }
          host.cacheFs.rename(from, to);
        },
      };
      new Tier0Store({ ...host, cacheFs }, dir, false, quotaGB).write("obj", keyOf(4), payload);
      assert.ok(raced, "b went on to rotate");
      const kept = [0, 1, 2, 3, 4, 5, 6].filter((i) => new Tier0Store(host, dir, false).read("obj", keyOf(i)) !== undefined);
      assert.deepEqual(kept, [0, 1, 2, 3, 4, 5, 6]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a rotation removes what a killed eviction left a day ago, not what another process is removing", () => {
    const dir = tmp();
    const keyOf = (i) => i.toString(16).padStart(2, "0").repeat(32);
    try {
      let age = 0;
      const removed = []; // the Node host removes behind the build
      const cacheFs = { ...host.cacheFs, remove: (path) => { removed.push(path); }, list: (path) => host.cacheFs.list(path).map((e) => ({ ...e, changed: e.changed - age })) };
      const s = new Tier0Store({ ...host, cacheFs }, dir, false, 1024 / 1024 ** 3);
      const left = join(s.root, "old.tmp-1-2");
      mkdirSync(join(left, "obj"), { recursive: true });
      const rotate = (i) => { s.write("obj", keyOf(i), bytes("x".repeat(2000))); };
      rotate(1);
      assert.ok(existsSync(join(s.root, "old")), "rotated");
      assert.ok(!removed.includes(left));
      age = 25 * 3600_000;
      rotate(2);
      assert.ok(removed.includes(left));
      assert.ok(s.read("obj", keyOf(2)) !== undefined);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("Tier0FrontendCacheStore", () => {
  it("encodes entries losslessly", () => {
    const e = decodeFrontendEntry(encodeFrontendEntry(["h", "std:a.ts", "用户:b.ts"], seg("LTRE…")));
    assert.deepEqual(e.strings, ["h", "std:a.ts", "用户:b.ts"]);
    assert.equal(new TextDecoder().decode(viewUint8(e.seg)), "LTRE…");
    assert.equal(decodeFrontendEntry(encodeFrontendEntry([], allocAligned8(0))).seg.byteLength, 0);
  });

  it("serves TIR / HIR entries; under VERIFY reports misses and compares on put", async () => {
    const dir = tmp();
    try {
      const fe = new Tier0FrontendCacheStore(new Tier0Store(host, dir, false), "v");
      fe.putTir(KEY, { declHash: KEY, externalDeps: ["m1", "m2"], ltre: seg("tir") });
      const macroInputs = [{ path: "@app/locales/zh.po", hash: KEY }, { path: "@app/lith.theme.ts", hash: "" }];
      const envelope = { stdDeps: [["std:src/numbers/math.ts", "a".repeat(64)]], libAliases: [["std:lib/lib.es5.d.ts#Error", "std:src/values/errors.ts#Error"]],
        workerEntries: [["app:w1.ts", 1], ["app:w2.ts", 2]] };
      fe.putHir(KEY, { warnings: [], ...envelope, macroDeps: ["m3"], macroInputs, ltre: seg("hir") });
      const t = await fe.getTir(KEY);
      assert.equal(t.declHash, KEY);
      assert.deepEqual(t.externalDeps, ["m1", "m2"]);
      assert.equal(new TextDecoder().decode(viewUint8(t.ltre)), "tir");
      const h = await fe.getHir(KEY);
      assert.deepEqual(h.macroDeps, ["m3"]);
      assert.deepEqual(h.macroInputs, macroInputs, "REV2-4: the entry carries its macro inputs (path + content hash)");
      assert.deepEqual([h.stdDeps, h.libAliases, h.workerEntries], [envelope.stdDeps, envelope.libAliases, envelope.workerEntries],
        "M04: the entry carries its envelope");
      assert.equal(new TextDecoder().decode(viewUint8(h.ltre)), "hir");
      fe.putHir(KEY, { warnings: [], stdDeps: [], libAliases: [], workerEntries: [], macroDeps: [], macroInputs: [], ltre: seg("hir") });
      assert.deepEqual(await fe.getHir(KEY).then((e) => [e.macroDeps, e.macroInputs]), [[], []]);

      const verifying = new Tier0FrontendCacheStore(new Tier0Store(host, dir, true), "v");
      assert.equal(await verifying.getTir(KEY), undefined);
      verifying.putTir(KEY, { declHash: KEY, externalDeps: ["m1", "m2"], ltre: seg("tir") });
      assert.throws(() => verifying.putHir(KEY, { warnings: [], stdDeps: [], libAliases: [], workerEntries: [], macroDeps: [], macroInputs: [], ltre: seg("hiR") }), /hir .*computeHirCacheKey/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reuses an unchanged native signature but misses Tier0 HIR for a SAB or width change", async t => {
    const dir = tmp();
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const cache = new Tier0FrontendCacheStore(new Tier0Store(host, dir, false), "native");
    function key(kind, width) {
      const binding = { module: "lith:native:demo", symbol: "consume", resultKind: "void", paramKinds: [kind], paramWidths: [width] };
      const options = sessionOptionsFingerprint({ nativeReachability: nativeReachability([binding]) }, "project");
      const versions = cacheVersions({ feSource: "f", llvmSource: "l", checker: "t", libllvm: "b", stdLibDts: "s", options });
      return computeHirCacheKey({ compilerHirVersion: versions.hir, tirContentHash: KEY, macroImplHash: KEY, depAndMacroDeclHashes: [] });
    }
    cache.putHir(key("view", 1), { warnings: [], stdDeps: [], libAliases: [], workerEntries: [], macroDeps: [], macroInputs: [], ltre: seg("old") });
    assert.ok(await cache.getHir(key("view", 1)));
    assert.equal(await cache.getHir(key("shared_bytes", 1)), undefined);
    assert.equal(await cache.getHir(key("view", 4)), undefined);
  });

  it("fingerprints session options and refuses ones it cannot hash", () => {
    const a = sessionOptionsFingerprint(({ stdClosure: true }), "p");
    assert.equal(a, sessionOptionsFingerprint({ ...({ stdClosure: true }), verifyFull: true }, "p"));
    assert.notEqual(a, sessionOptionsFingerprint({ stdClosure: true, maxMacroDepth: 7 }, "p"));
    assert.notEqual(a, sessionOptionsFingerprint(({ stdClosure: true }), "q"));
    const ffi = sessionOptionsFingerprint({ packageOptions: { llvmRoot: "/toolchain/llvm" } }, "p");
    assert.equal(ffi, sessionOptionsFingerprint({ packageOptions: { llvmRoot: "/other/llvm" } }, "p"));
    assert.notEqual(ffi, sessionOptionsFingerprint({}, "p"));
    assert.notEqual(ffi, sessionOptionsFingerprint({ packageOptions: { llvmRoot: undefined } }, "p"));
    assert.throws(() => sessionOptionsFingerprint({ platformConsts: new Map() }, "p"), /platformConsts/);
    const v = cacheVersions({ feSource: "f", llvmSource: "l", checker: "t", libllvm: "b", stdLibDts: "s", options: a });
    const o = withTier0Versions(({ stdClosure: true }), v);
    assert.equal(o.checkerVersion, v.tir);
    assert.equal(o.compilerHirVersion, v.hir);
  });
});

describe("tier0 keys", () => {
  it("version terms move only with their own inputs", () => {
    const base = { feSource: "f", llvmSource: "l", checker: "t", libllvm: "b", stdLibDts: "s", options: "o" };
    const v = cacheVersions(base);
    const w = cacheVersions({ ...base, llvmSource: "l2" });
    assert.equal(v.tir, w.tir);
    assert.equal(v.hir, w.hir);
    assert.notEqual(v.obj, w.obj);
    const x = cacheVersions({ ...base, checker: "t2" });
    assert.notEqual(v.tir, x.tir);
    assert.equal(v.hir, x.hir);
    const y = cacheVersions({ ...base, stdLibDts: "s2" });
    assert.notEqual(v.tir, y.tir);
    assert.equal(v.hir, y.hir);
  });

  it("std implementation edits leave the shared TIR version alone, declaration edits change it", t => {
    const dir = tmp();
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    writeFileSync(join(dir, "checker"), "tool");
    mkdirSync(join(dir, "src"));
    mkdirSync(join(dir, "lib"));
    const version = () => cacheVersions(nodeCacheInputs({ checker: join(dir, "checker"), stdRoot: dir, options: "project" })).tir;
    const impl = join(dir, "src/test.ts"), decl = join(dir, "lib/test.d.ts");
    writeFileSync(impl, "export const value = 1;");
    writeFileSync(decl, "declare const value: number;");
    const first = version();
    writeFileSync(impl, "export const value = 2;");
    assert.equal(version(), first);
    writeFileSync(decl, "declare const value: string;");
    assert.notEqual(version(), first);
  });

  it("the obj key covers target, pipeline and .ll text", () => {
    const k = { objVersion: "v", triple: "x86_64-unknown-linux-gnu", cpu: "x86-64-v3", features: "", pipeline: "default<O1>", codegenLevel: 1, llBytes: bytes("define void @f() { ret void }"), fastpath: "none" };
    const base = objKey(k).key;
    for (const [f, val] of [["triple", "aarch64-apple-darwin"], ["cpu", "apple-m1"], ["features", "+x"], ["pipeline", "default<O2>"], ["codegenLevel", 2], ["llBytes", bytes("x")], ["fastpath", "h"], ["objVersion", "w"]]) {
      assert.notEqual(objKey({ ...k, [f]: val }).key, base, f);
    }
  });

  it("source-tree hashes do not depend on where the checkout lives (D6)", () => {
    const a = tmp();
    const b = tmp();
    try {
      for (const d of [a, b]) cpSync(join(PACKAGES, "compiler/src/hir"), join(d, "compiler/src/hir"), { recursive: true });
      assert.equal(treeHash(a, [join(a, "compiler/src/hir")]), treeHash(b, [join(b, "compiler/src/hir")]));
      writeFileSync(join(b, "compiler/src/hir/extra.ts"), "");
      assert.notEqual(treeHash(a, [join(a, "compiler/src/hir")]), treeHash(b, [join(b, "compiler/src/hir")]));
    } finally {
      rmSync(a, { recursive: true, force: true });
      rmSync(b, { recursive: true, force: true });
    }
  });

  it("a source edited after the process started may not be what it runs: its hashes are shared with nobody", () => {
    const d = tmp();
    try {
      for (const dir of ["compiler/src/fe", "compiler/src/hir", "compiler/src/emit/ir", "compiler/src/driver/workers", "compiler/src/util", "compiler/src/driver/cache", "llvm/src", "host-node/src"]) mkdirSync(join(d, "packages", dir), { recursive: true });
      for (const file of ["compiler/src/fe/a.ts", ...SOURCE_GROUPS.fe.filter((p) => p.endsWith(".ts")), "llvm/src/a.ts", "host-node/src/a.mjs"]) writeFileSync(join(d, "packages", file), "");
      const now = Date.now();
      assert.deepEqual(loadedSourceHashes(d, now + 60_000), compilerSourceHashes(d));
      const own = loadedSourceHashes(d, now - 60_000);
      for (const group of ["feSource", "llvmSource"]) assert.notEqual(own[group], compilerSourceHashes(d)[group]);
      assert.deepEqual(loadedSourceHashes(d, now - 60_000), own);
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });

  it("inputs are hashed through symlinks by their target", () => {
    const d = tmp();
    try {
      const sha = (s) => createHash("sha256").update(s).digest("hex");
      writeFileSync(join(d, "a.bin"), "AAAA");
      writeFileSync(join(d, "b.bin"), "BBBB");
      // same size and mtime: memoizing only by (link path, size, mtime) would return the old target's hash
      utimesSync(join(d, "a.bin"), 1000, 1000);
      utimesSync(join(d, "b.bin"), 1000, 1000);
      symlinkSync(join(d, "a.bin"), join(d, "lib"));
      assert.equal(fileSha256(join(d, "lib")), sha("AAAA"));
      unlinkSync(join(d, "lib"));
      symlinkSync(join(d, "b.bin"), join(d, "lib"));
      assert.equal(fileSha256(join(d, "lib")), sha("BBBB"));
      // files linked into the source tree count in the tree hash
      const tree = join(d, "tree");
      cpSync(join(d, "b.bin"), join(tree, "x.ts"));
      const before = treeHash(d, [tree]);
      // a dangling link (Emacs locks a file it edits with one) is not a file, as in the native host
      symlinkSync(join(d, "gone"), join(tree, ".#x.ts"));
      assert.equal(treeHash(d, [tree]), before);
      symlinkSync(join(d, "a.bin"), join(tree, "linked.ts"));
      assert.notEqual(treeHash(d, [tree]), before);
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });

  it("rechecks equal-size edits after restoring mtime, including broken and restored links", t => {
    const d = tmp();
    t.after(() => rmSync(d, { recursive: true, force: true }));
    const file = join(d, "tool"), link = join(d, "link");
    symlinkSync(file, link);
    assert.throws(() => fileSha256(link), { code: "ENOENT" });
    for (const content of ["AAAA", "BBBB"]) {
      writeFileSync(file, content);
      utimesSync(file, 1000, 1000);
      assert.equal(fileSha256(link), createHash("sha256").update(content).digest("hex"));
    }
  });

  it("requires restart when a previously selected LLVM entity changes", t => {
    const d = tmp();
    t.after(() => rmSync(d, { recursive: true, force: true }));
    mkdirSync(join(d, "lib"));
    const file = join(d, "tool");
    writeFileSync(file, "LLVM");
    const inputs = () => nodeCacheInputs({ checker: file, stdRoot: d, libllvm: file, options: "" });
    assert.equal(inputs().libllvm, fileSha256(file));
    writeFileSync(file, "next-generation");
    assert.throws(inputs, /restart/);
  });

  it("includes host glue edits in both compiler stamp groups", t => {
    const d = tmp();
    t.after(() => rmSync(d, { recursive: true, force: true }));
    const packages = join(d, "packages");
    for (const dir of ["compiler/src/fe", "compiler/src/hir", "compiler/src/emit/ir", "compiler/src/driver/workers", "compiler/src/util",
      "compiler/src/driver/cache", "llvm/src", "host-node/src", "host-native/src"]) mkdirSync(join(packages, dir), { recursive: true });
    for (const path of SOURCE_GROUPS.fe.filter((p) => p.endsWith(".ts"))) writeFileSync(join(packages, path), "");
    let previous = compilerSourceHashes(d);
    for (const host of ["host-node", "host-native"]) {
      writeFileSync(join(packages, host, "src/glue.ts"), "changed");
      const next = compilerSourceHashes(d);
      for (const group of ["feSource", "llvmSource"]) assert.notEqual(previous[group], next[group]);
      previous = next;
    }
  });

  it("ignores a poisoned legacy file memo in a fresh process", () => {
    const d = tmp();
    const sha = (t) => createHash("sha256").update(t).digest("hex");
    try {
      const file = join(d, "big.bin"), memo = join(d, "memo");
      writeFileSync(file, "CCCC");
      const hash = fileSha256(file, memo);
      assert.equal(hash, sha("CCCC"));
      const st = statSync(file, { bigint: true });
      mkdirSync(memo, { recursive: true });
      const legacy = sha([realpathSync(file), st.size, st.mtimeNs].join("\0"));
      writeFileSync(join(memo, legacy), "f".repeat(64));
      const script = `import { fileSha256 } from ${JSON.stringify(new URL("../../host-node/src/file-hash.mjs", import.meta.url).href)}; console.log(fileSha256(${JSON.stringify(join(d, "big.bin"))}, ${JSON.stringify(memo)}));`;
      const r = spawnSync(process.execPath, ["--no-warnings", "--input-type=module", "-e", script], { encoding: "utf8" });
      assert.equal(r.stdout.trim(), hash, r.stderr);
      // a changed size misses the memo and hashes the real content
      writeFileSync(join(d, "big.bin"), "CCCCC");
      const r2 = spawnSync(process.execPath, ["--no-warnings", "--input-type=module", "-e", script], { encoding: "utf8" });
      assert.equal(r2.stdout.trim(), sha("CCCCC"));
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });

  it("the fe source group is closed under (non-type) imports", () => {
    const roots = SOURCE_GROUPS.fe.map((p) => join(PACKAGES, p));
    const inGroup = (f) => roots.some((r) => !relative(r, f).startsWith(".."));
    const files = [];
    const walk = (d) => {
      if (statSync(d).isFile()) { if (d.endsWith(".ts")) files.push(d); return; } // a group entry may be a single file
      for (const e of readdirSync(d, { withFileTypes: true })) {
        if (e.isDirectory()) walk(join(d, e.name));
        else if (e.name.endsWith(".ts")) files.push(join(d, e.name));
      }
    };
    roots.forEach(walk);
    const escapes = [];
    let seen = 0;
    for (const f of files) {
      const src = readFileSync(f, "utf8");
      for (const m of src.matchAll(/^(?:import|export)\s+(type\s+)?[^;]*?\sfrom\s+"(\.[^"]+)"/gms)) {
        seen++;
        if (m[1] !== undefined) continue; // import type: no run-time effect
        const target = resolve(dirname(f), m[2]);
        if (!inGroup(target)) escapes.push(`${relative(PACKAGES, f)} -> ${m[2]}`);
      }
    }
    assert.ok(seen > 200, `the import scan found only ${seen} imports`);
    assert.deepEqual(escapes, [], "the fe version entry (feSource) does not cover these imported sources: widen SOURCE_GROUPS.fe");
  });

  it("LITH_CACHE_DIR names the cache root", () => {
    assert.equal(defaultCacheDir({ LITH_CACHE_DIR: "/x/cache" }), "/x/cache");
    assert.match(defaultCacheDir({}), /lith-cache$/);
  });
});

import { computeTirValidityKey } from "../src/fe/plan.ts";
import { TIERS } from "../src/driver/cache/store.ts";

it("rejects an injected physical TIR path and accepts a virtual package path", () => {
  const params = { checkerVersion: "v", moduleKey: "pkg:a", sourceHash: KEY, role: "user", depDeclHashes: [] };
  assert.equal(computeTirValidityKey({ ...params, logicalPath: "@pkg/pkg@0123456789abcdef/a" }).length, 64);
  assert.throws(() => computeTirValidityKey({ ...params, logicalPath: "/private/worktree/a" }), /absolute path/);
});

it("promotes an old entry by link, recovers from corruption and verifies each bucket", t => {
  for (const tier of TIERS) {
    const dir = tmp();
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const s = openTier0({ ...host, env: name => name === "LITH_CACHE_MAX_GB" ? "1e-9" : undefined }, dir);
    s.write(tier, KEY, bytes("one"));
    const path = gen => join(s.root, gen, tier, "ab", KEY);
    const inode = statSync(path("old")).ino;
    assert.deepEqual(s.get(tier, KEY), bytes("one"));
    assert.equal(statSync(path("cur")).ino, inode);
    const bad = readFileSync(path("cur"));
    bad[HEADER] ^= 1;
    writeFileSync(path("cur"), bad);
    const normal = openTier0(host, dir);
    normal.through(tier, KEY, () => tier, () => bytes("one"));
    assert.deepEqual(normal.get(tier, KEY), bytes("one"));
    const verify = new Tier0Store(host, dir, true);
    assert.throws(() => verify.through(tier, KEY, () => tier, () => bytes("two")), CacheVerifyError);
  }
});

it("an entry damaged in any way is a miss in every bucket and both generations, and is written again whole", t => {
  const payload = Uint8Array.from({ length: 9000 }, (_, i) => (i * 31 + (i >> 8)) & 0xff), other = bytes("other");
  for (const tier of TIERS) for (const [kind, damage] of Object.entries(DAMAGE)) for (const gen of ["cur", "old"]) {
    const dir = tmp(), what = `${tier}, ${gen}, ${kind}`;
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const s = new Tier0Store(host, dir, false), file = join(s.root, gen, tier, "ab", KEY);
    s.write(tier, KEY, payload);
    const whole = new Uint8Array(readFileSync(join(s.root, "cur", tier, "ab", KEY))), bad = damage(whole);
    assert.notDeepEqual(bad, whole, what);
    if (gen === "old") renameSync(join(s.root, "cur"), join(s.root, "old"));
    writeFileSync(file, bad);
    assert.equal(s.peek(tier, KEY), undefined, what);
    assert.equal(s.getWith(tier, KEY, () => assert.fail(what + ": damaged bytes were decoded")), undefined, what);
    // VERIFY compares whole entries only: a damaged one is written again, not reported as another result
    new Tier0Store(host, dir, true).check(tier, KEY, payload, () => what);
    assert.deepEqual(new Uint8Array(s.get(tier, KEY)), payload, what);
    writeFileSync(join(s.root, "cur", tier, "ab", KEY), bad);
    let computed = 0;
    assert.deepEqual(new Uint8Array(s.through(tier, KEY, () => what, () => { computed++; return payload; })), payload, what);
    assert.equal(computed, 1, what);
    assert.deepEqual(new Uint8Array(readFileSync(join(s.root, "cur", tier, "ab", KEY))), whole, what);
    s.write(tier, KEY, other);
    assert.deepEqual(new Uint8Array(s.get(tier, KEY)), other, what);
  }
});

it("a native stamp without the host source fingerprint falls back to the executable", async () => {
  const { compilerSources } = await import("../../host-native/src/compiler-sources.ts");
  const digest = "c".repeat(64);
  const partial = ["version 2", "sha256 " + KEY, "feSource " + digest, "llvmSource " + digest].join("\n");
  assert.deepEqual(compilerSources(KEY, partial), { feSource: KEY, llvmSource: KEY });
});

it("an entry brought back from the old generation counts toward the quota of the current one", t => {
  const dir = tmp();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const s = new Tier0Store(host, dir, false, 1);
  s.write("obj", KEY, bytes("x".repeat(3000)));
  renameSync(join(s.root, "cur"), join(s.root, "old"));
  assert.ok(s.read("obj", KEY));
  const size = name => statSync(join(s.root, "cur", name), { throwIfNoEntry: false })?.size ?? 0;
  assert.equal(size(".blocks") * 1024 + size(".tail"), HEADER + 3000);
});
