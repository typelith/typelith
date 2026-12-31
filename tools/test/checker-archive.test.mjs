// tsrs/prepare.sh and tools/build/checker-archive.mjs: the native compiler is never linked with a checker of other sources.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import test from "node:test";
import { createHash } from "node:crypto";
import { hostTriple } from "../../packages/compiler/src/util/target.ts";
import { readLiblithManifest } from "../../packages/compiler/src/driver/project/prefix.ts";
import { ar, elf, enc, packageObjects } from "../../packages/compiler/test/support/archive-builder.mjs";
import { checkerDeclarations } from "../gen.mjs";
import { checkerArchive, checkerHash, declaringArchive, NAME } from "../build/checker-archive.mjs";

const LITH = resolve(import.meta.dirname, "../.."), triple = hostTriple(process.platform, process.arch);
const skip = process.platform === "win32" && "shell fixtures";
const writer = root => (file, text) => { mkdirSync(dirname(join(root, file)), { recursive: true }); writeFileSync(join(root, file), text); };

test("out/tsrs is the pinned commit with the patch, and its changes are never lost or built unsaved", { skip }, () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "tsrs-prepare-"));
  const root = join(dir.path, "checkout"), upstream = join(dir.path, "upstream"), put = writer(root), theirs = writer(upstream);
  const git = (...args) => execFileSync("git", ["-C", upstream, "-c", "user.name=t", "-c", "user.email=t@example.org", ...args], { encoding: "utf8" }).trim();
  mkdirSync(upstream);
  git("init", "-q");
  const commit = text => { theirs("a.rs", text); git("add", "-A"); git("commit", "-qm", "c"); return git("rev-parse", "HEAD"); };
  const script = readFileSync(join(LITH, "tsrs/prepare.sh"), "utf8");
  const pin = sha => put("tsrs/prepare.sh", script.replace(/^commit=[0-9a-f]{40}/m, "commit=" + sha));
  const prepare = (...args) => spawnSync("bash", ["tsrs/prepare.sh", ...args], { cwd: root, encoding: "utf8", env: { ...process.env, LITH_TSRS_REPO: upstream } });
  const ok = (...args) => { const r = prepare(...args); assert.equal(r.status, 0, r.stderr); };
  const source = () => readFileSync(join(root, "out/tsrs/a.rs"), "utf8");
  const text = (middle, first = "") => `${first}1\n2\n3\n4\n${middle}\n6\n7\n8\n9\n`;
  pin(commit(text("5")));
  put("tsrs/typelith.patch", "");
  assert.notEqual(prepare("--save").status, 0, "nothing to save");
  put("tsrs/typelith.patch", "--- a/a.rs\n+++ b/a.rs\n@@ -2,7 +2,7 @@\n 2\n 3\n 4\n-5\n+five\n 6\n 7\n 8\n");
  ok();
  assert.equal(source(), text("five"));
  ok();

  put("out/tsrs/a.rs", text("V"));
  put("out/tsrs/new.rs", "new\n");
  const refused = prepare();
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /changes that tsrs\/typelith\.patch does not have/);
  assert.equal(source(), text("V"));
  ok("--save");
  ok();
  rmSync(join(root, "out"), { recursive: true });
  ok();
  assert.equal(source(), text("V"));
  assert.equal(readFileSync(join(root, "out/tsrs/new.rs"), "utf8"), "new\n");

  pin(commit(text("5", "0\n")));
  ok();
  assert.equal(source(), text("V", "0\n"), "the patch on another commit");
  pin(commit("all\nother\n"));
  assert.match(prepare().stderr, /does not fit/);
  assert.notEqual(prepare().status, 0, "half a patch is not taken for prepared sources");
  assert.notEqual(prepare("--save").status, 0, "*.rej files are left");
  rmSync(join(root, "out/tsrs/a.rs.rej"));
  ok("--save");
  ok();
});

test("the checker archive is built again when anything it is made of differs", { skip }, () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "checker-archive-"));
  const root = dir.path, put = writer(root), calls = join(root, "calls"), out = join(root, "out/checker", triple);
  put("Cargo.toml", "[workspace]");
  put("crates/lith-abi/src/types.rs", "struct Value(u64);");
  put("crates/lith-checker/src/lib.rs", "fn check() {}");
  put("tsrs/prepare.sh", "exit 0\n");
  put("tsrs/typelith.patch", "p");
  for (const [ours, theirs] of [["tsrs-LICENSE.txt", "LICENSE"], ["tsrs-NOTICE.txt", "NOTICE"], ["Go-LICENSE.txt", "licenses/Go-LICENSE"]]) {
    put("crates/lith-checker/licenses/" + ours, theirs);
    put("out/tsrs/" + theirs, theirs);
  }
  packageObjects(root);
  execFileSync("llvm-ar", ["rcsD", join(root, "shim.a"), join(root, "shim.o")]);
  const metadata = { packages: [{ id: "c", name: "lith-checker", source: null, targets: [] }], resolve: { root: "c", nodes: [{ id: "c", deps: [] }] } };
  put("bin/cargo", `#!/bin/sh
case "$*" in
  metadata*) echo '${JSON.stringify(metadata)}' ;;
  *--message-format=json*) echo '{}' ;;
  *) echo build >> "${calls}"; mkdir -p "$CARGO_TARGET_DIR/${triple}/lith"; cp "${root}/shim.a" "$CARGO_TARGET_DIR/${triple}/lith/${NAME}"; [ ! -f "${root}/during" ] || . "${root}/during" ;;
esac
`);
  put("bin/rustc", '#!/bin/sh\nif [ "$1" = --version ]; then echo "rustc 1.0"; else pwd; fi\n');
  for (const tool of ["cargo", "rustc"]) chmodSync(join(root, "bin", tool), 0o755);
  const saved = { PATH: process.env.PATH, CARGO_TARGET_DIR: process.env.CARGO_TARGET_DIR }, cwd = process.cwd();
  const builds = () => existsSync(calls) ? readFileSync(calls, "utf8").split("\n").length - 1 : 0;
  const get = () => checkerArchive(join(root, "prefix"), root);
  try {
    process.env.PATH = join(root, "bin") + delimiter + saved.PATH;
    delete process.env.CARGO_TARGET_DIR;
    assert.equal(get(), join(out, NAME));
    get();
    assert.equal(builds(), 1, "the same sources");
    let expected = 1;
    for (const [what, change] of Object.entries({
      "the crate": () => put("crates/lith-checker/src/lib.rs", "fn check() { }"),
      "the patch": () => put("tsrs/typelith.patch", "q"),
      "the pinned commit": () => put("tsrs/prepare.sh", "exit 0 # other\n"),
      "the runtime": () => put("crates/lith-abi/src/types.rs", "struct Value(u32);"),
      "the archive itself": () => appendFileSync(join(out, NAME), "x"),
      "the licences beside it": () => rmSync(join(out, "licenses.json")),
      "no stamp": () => rmSync(join(out, "stamp.json")),
    })) {
      change();
      get();
      assert.equal(builds(), ++expected, what);
      get();
      assert.equal(builds(), expected, what + ", again");
    }
    put("tsrs/prepare.sh", "exit 1\n");
    assert.throws(get, "sources that no patch has");
    put("tsrs/prepare.sh", "exit 0\n");
    put("during", `echo "fn other() {}" > "${root}/crates/lith-checker/src/lib.rs"\n`);
    assert.throws(get, /changed during the build/);
    assert.equal(existsSync(join(out, "stamp.json")), false);
    rmSync(join(root, "during"));
    get();
    put("out/tsrs/NOTICE", "another");
    assert.throws(get, /tsrs-NOTICE\.txt is not out\/tsrs\/NOTICE/);
  } finally {
    process.chdir(cwd);
    for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
});

test("the declarations are read from the archive of stage 1 only while it has the checker of this checkout", () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "checker-declares-"));
  const root = dir.path, put = writer(root), kept = "out/checker/stage1/" + triple;
  put("crates/lith-checker/src/lib.rs", "fn check() {}");
  for (const file of ["tsrs/prepare.sh", "tsrs/typelith.patch"]) put(file, "p");
  assert.equal(declaringArchive(root), undefined, "none was built");
  put(kept + "/" + NAME, "archive");
  put(kept + "/stamp.json", JSON.stringify({ runtime: "previous", checker: checkerHash(root), files: { [NAME]: createHash("sha256").update("archive").digest("hex") } }));
  assert.equal(declaringArchive(root), join(root, kept, NAME));
  put("crates/lith-checker/src/lib.rs", "fn other() {}");
  assert.equal(declaringArchive(root), undefined, "other sources of the checker");
});

test("the declarations are read whatever the ABI of the runtime in the archive is, and no compiler takes such an archive", async () => {
  const names = ["lith:native:checker", "lith:native:compiler"], num = { kind: "number", repr: "u32" };
  // As the crate has them: under a name of its own, and a row that says which module that is
  const module = (m, name) => [{ k: "module", m, owner: "@typelith/x", source: "lith:native:x-" + name },
    { k: "fn", m: "lith:native:x-" + name, rt: 1, abi: "status-out", sym: "lithapp_" + name, name, params: [], result: num }];
  const archiveOf = (...rows) => ar(rows.map((row, i) => ({ name: i + ".o", data: elf([{ name: ".lith_manifest", data: enc(JSON.stringify(row) + "\n") }]) })));
  const runtime = { k: "runtime", triple, layout: { layoutHash: "0123456789abcdef", layoutSymbol: "lith_layout_v0123456789abcdef" }, abi: {} };
  const older = archiveOf(runtime, ...names.flatMap((m, i) => module(m, "f" + i)));
  assert.throws(() => readLiblithManifest(older, "older.a"), /ABI layout 0123456789abcdef, this compiler needs/);
  const files = [...await checkerDeclarations(older, "older.a")];
  assert.deepEqual(files.map(([path]) => existsSync(path)), [true, true]);
  names.forEach((m, i) => assert.match(files[i][1], new RegExp(`declare module "${m}" \\{\n  export function f${i}\\(\\): number;`)));
  await assert.rejects(checkerDeclarations(archiveOf(runtime, ...module(names[0], "f")), "half.a"), /half\.a has no module lith:native:compiler/);
});
