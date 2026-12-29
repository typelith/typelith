// A TIR cache entry must hold the TIR of exactly the source its validity key hashes. The session hashes the file it read;
// the checker parses the file from disk on its own, later. If the file is rewritten in between (a watch round racing the next
// save), the emitted TIR belongs to other bytes, and caching it under this key poisons every later build that reads the
// keyed content from the shared cache (a racing save rendered the next edit's label or produced `no_patch`).
// The race is made deterministic here: the session's first read of main.ts in round 2 returns the content it is about to
// get, while the disk (which the checker reads) already holds the following edit. A second session sharing the cache then builds
// the keyed content and must see it.
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

import { dumpTreeSeg } from "../src/hir/index.ts";
import { decodeTreeSeg } from "../src/hir/wire/wire.ts";
import { InMemoryFrontendCacheStore, InlineSerialWorkerPool, NoopMacroRunner, createFrontendSession } from "../src/fe/index.ts";
import { LITH_TSCONFIG } from "./support/front-end.mjs";
import { openChecker } from "../../../tools/lib/checker.mjs";
import { createNodeReadonlyFs } from "../../host-node/src/frontend-host.mjs";

const STD_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../std");
const source = (label) => `export const label = ${JSON.stringify(label)};\nconsole.log(label);\n`;

function session(dir, fs, cache, wrap = (checker) => checker) {
  const checker = wrap(openChecker(dir));
  return createFrontendSession(
    { tsconfigPath: join(dir, "tsconfig.json"), stdRoot: STD_ROOT },
    { fs, checker, cache, workers: new InlineSerialWorkerPool(), macros: new NoopMacroRunner() },
  );
}

/** A store that keeps only the TIR of the modules whose LTRE names `suffix`. */
function createSeed(cache, suffix) {
  return {
    getTir: async () => undefined,
    getHir: async () => undefined,
    putHir() {},
    putTir(key, entry) { if (decodeTreeSeg(entry.ltre).moduleKey.endsWith(suffix)) cache.putTir(key, entry); },
  };
}

function tirOf(out) {
  assert.equal(out.ok, true, JSON.stringify(out.diagnostics));
  const seg = [...out.tirModules].find(([mod]) => mod.endsWith(":main.ts"))?.[1];
  assert.ok(seg, [...out.tirModules.keys()].join(", "));
  return dumpTreeSeg(seg);
}

describe("TIR cache entries match the source their key hashes", () => {
  it("a file rewritten between the session's read and the emit of the checker is not cached under the read content", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "lith-tir-race-")));
    const main = join(dir, "main.ts");
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "demo", type: "module" }));
    writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({
      extends: LITH_TSCONFIG, compilerOptions: { moduleDetection: "force", lib: ["esnext", "lith.web"] }, files: ["main.ts"],
    }));
    writeFileSync(main, source("first"));
    const cache = new InMemoryFrontendCacheStore();
    const disk = createNodeReadonlyFs();
    let stale; // one read of main.ts that still sees the content saved just before the race
    const racing = { ...disk, readFileUtf8: (p) => {
      if (p === main && stale !== undefined) { const text = stale; stale = undefined; return text; }
      return disk.readFileUtf8(p);
    } };
    const first = session(dir, racing, cache);
    try {
      assert.match(tirOf(await first.compile()), /"first"/);
      writeFileSync(main, source("third"));
      stale = source("second");
      await first.compile({ changes: [{ path: main, kind: "update" }] });
    } finally {
      await first.dispose();
    }
    // A later build of the keyed content, against the same cache.
    writeFileSync(main, source("second"));
    const second = session(dir, disk, cache);
    try {
      const tir = tirOf(await second.compile());
      assert.match(tir, /"second"/);
      assert.doesNotMatch(tir, /"third"/);
    } finally {
      await second.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // A -> B -> A: only the checker sees B, so no look at the disk before or after can tell. `lib.ts` is itself a cache hit in the
  // round, so its own emit cannot tell either: the checker's program must say which text it holds of every file.
  for (const file of ["main.ts", "lib.ts"]) it(`${file} that only the checker reads differently is compiled again; one that never settles fails and caches nothing`, async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "lith-tir-aba-")));
    const path = join(dir, file);
    const disk = createNodeReadonlyFs();
    const texts = {
      "main.ts": ['import { value } from "./lib.js";\nconst got = value;\nconsole.log(got);\n', 'const got = "b";\nconsole.log(got);\n'],
      "lib.ts": ["export const value = 1 as number;\n", 'export const value = "b" as string;\n'],
    };
    const [a, b] = texts[file];
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "demo", type: "module" }));
    writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({
      extends: LITH_TSCONFIG, compilerOptions: { moduleDetection: "force", lib: ["esnext", "lith.web"] }, files: ["main.ts"],
    }));
    for (const [name, [text]] of Object.entries(texts)) writeFileSync(join(dir, name), text);
    let races = 0;
    const racing = (checker) => {
      const { request } = checker;
      checker.request = async (method, params) => {
        if (races === 0 || (method !== "createSnapshot" && method !== "updateSnapshot")) return request.call(checker, method, params);
        races--;
        writeFileSync(path, b);
        try { return await request.call(checker, method, params); } finally { writeFileSync(path, a); }
      };
      return checker;
    };
    const cold = session(dir, disk, new InMemoryFrontendCacheStore());
    let expected;
    try { expected = tirOf(await cold.compile()); } finally { await cold.dispose(); }
    // `lib.ts` alone is in the cache, as another program would have left it
    const cache = new InMemoryFrontendCacheStore();
    const seeded = createSeed(cache, ":lib.ts");
    const seed = session(dir, disk, seeded);
    try { await seed.compile(); } finally { await seed.dispose(); }
    try {
      races = 1;
      const once = session(dir, disk, cache, racing);
      try { assert.equal(tirOf(await once.compile()), expected); } finally { await once.dispose(); }

      races = Infinity;
      const empty = new InMemoryFrontendCacheStore();
      const never = session(dir, disk, empty, racing);
      try {
        const out = await never.compile();
        assert.equal(out.ok, false);
        assert.deepEqual(out.diagnostics.map((d) => [d.code, d.file]), [["TSS0001", path]]);
        races = 0;
        assert.equal(tirOf(await never.compile({ changes: [] })), expected, "the same session recovers");
      } finally { await never.dispose(); }
      const after = session(dir, disk, empty);
      try { assert.equal(tirOf(await after.compile()), expected); } finally { await after.dispose(); }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a byte order mark, UTF-16 or a byte that is no UTF-8 is not a changed file, and positions are those of the text", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "lith-tir-bom-")));
    const main = join(dir, "main.ts");
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "demo", type: "module" }));
    writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({
      extends: LITH_TSCONFIG, compilerOptions: { moduleDetection: "force", lib: ["esnext", "lith.web"] }, files: ["main.ts"],
    }));
    const good = source("é");
    const bad = 'export const n: number = "x";\n';
    try {
      for (const [encode, col] of [
        [(t) => Buffer.from("\ufeff" + t, "utf8"), 14],
        [(t) => Buffer.from("\ufeff" + t, "utf16le"), 14],
        [(t) => Buffer.from("\ufeff" + t, "utf16le").swap16(), 14],
        // What is no UTF-8 is U+FFFD, as in Node: one for the first byte, one for the two that begin a character
        [(t) => Buffer.concat([Buffer.from("/*"), Buffer.from([0xe9, 0xe4, 0xb8]), Buffer.from("*/" + t)]), 20],
      ]) {
        const s = session(dir, createNodeReadonlyFs(), new InMemoryFrontendCacheStore());
        try {
          writeFileSync(main, encode(good));
          assert.match(tirOf(await s.compile()), /é/);
          writeFileSync(main, encode(bad));
          const out = await s.compile({ changes: [{ path: main, kind: "update" }] });
          assert.deepEqual(out.diagnostics.map((d) => [d.code, d.line, d.col]), [["TS2322", 1, col]]);
        } finally { await s.dispose(); }
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
