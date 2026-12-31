// LITH_BOOTSTRAP: what may be the previous generation, and the toolchain that stage 1 is built with.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { RELEASE_FILE } from "../../packages/compiler/src/host/commands/toolchain.ts";
import { rustTriple } from "../../packages/compiler/src/util/target.ts";
import { checkoutRelease, fetchPrevious, NoPrevious, previousGeneration, startsFromOlder } from "../build/previous.mjs";
import { bundleOf, EXE, smallRelease } from "../lib/small-release.mjs";

const triple = rustTriple(process.platform, process.arch);

function context(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "previous-"))), before = { LITH_BOOTSTRAP: process.env.LITH_BOOTSTRAP, LITH_LLVM: process.env.LITH_LLVM };
  process.env.LITH_LLVM = "/usr/bin"; // so that none is fetched
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
    for (const [name, value] of Object.entries(before)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  });
  const put = (path, text) => { mkdirSync(dirname(join(dir, path)), { recursive: true }); writeFileSync(join(dir, path), text); };
  const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd: join(dir, cwd), encoding: "utf8" }).trim();
  // A checkout whose runtime has changed since the commit of an older toolchain
  put("checkout/crates/lith/src/lib.rs", "old runtime");
  put("checkout/crates/lith-checker/src/lib.rs", "old checker");
  put("checkout/Cargo.toml", "old workspace");
  put("checkout/Cargo.lock", "");
  put("checkout/.gitignore", "out/\n");
  git("checkout", "init", "--quiet");
  git("checkout", "add", "-A");
  git("checkout", "commit", "--quiet", "-m", "old");
  const commit = git("checkout", "rev-parse", "HEAD"), source = { repo: join(dir, "checkout"), commit };
  put("checkout/crates/lith/src/lib.rs", "new runtime");
  const name = named => put("checkout/tools/build/bootstrap.json", JSON.stringify(named));
  name({ registry: "http://127.0.0.1:1/v2/typelith/toolchain", version: "1.2.3", digest: null });
  put("checkout/packages/llvm/index.ts", "new bindings");
  for (const name of ["bin/lith" + EXE, "bin/clang", "lib/libother.so", "lib/lith/std/a.ts"]) put("prefix/" + name, "new");
  for (const name of ["bin/lith" + EXE, "bin/clang", "bin/helper", "lib/lith/std/a.ts", "lib/lith/llvm/index.ts"]) put("old/" + name, "old");
  put("old/" + RELEASE_FILE, JSON.stringify({ version: "dev", source, components: [] }));
  const read = path => readFileSync(path, "utf8");
  return { dir, put, read, name, git, source, find: () => previousGeneration(join(dir, "checkout"), join(dir, "prefix")) };
}

function checkComposed(read, { exe, home, runtime }) {
  assert.equal(read(exe), "old");
  assert.equal(read(join(home, "bin/lith" + EXE)), "old");
  assert.equal(read(join(home, "lib/lith/std/a.ts")), "old");
  // What links on this machine, and what is part of the sources that are compiled
  assert.equal(read(join(home, "bin/clang")), "new");
  assert.equal(read(join(home, "lib/lith/llvm/index.ts")), "new bindings");
  // Of the commit, not of the working tree, and without the checker, which this checkout has
  assert.equal(read(join(runtime, "crates/lith/src/lib.rs")), "old runtime");
  assert.equal(existsSync(join(runtime, "crates/lith-checker")), false);
}

test("without a usable LITH_BOOTSTRAP the message says what is wrong", async t => {
  const { dir, put, source, find } = context(t);
  const fails = message => assert.rejects(find, error => error instanceof NoPrevious && message.test(error.message));
  delete process.env.LITH_BOOTSTRAP;
  await fails(/bootstrap\.json names no published toolchain.*self-hosting\.md/);
  process.env.LITH_BOOTSTRAP = join(dir, "nowhere");
  await fails(/nowhere does not exist/);
  process.env.LITH_BOOTSTRAP = join(dir, "prefix");
  await fails(/release\.json/);
  process.env.LITH_BOOTSTRAP = join(dir, "old");
  put("old/" + RELEASE_FILE, JSON.stringify({ version: "dev", source: { ...source, commit: null } }));
  await fails(/in no commit/);
  put("old/" + RELEASE_FILE, JSON.stringify({ version: "dev", source: { repo: join(dir, "nowhere"), commit: "f".repeat(40) } }));
  await fails(/cannot fetch the commit ffff/);
});

test("stage 1 gets the library and the runtime of the previous prefix, and the linker of this one", async t => {
  const { dir, read, find } = context(t);
  process.env.LITH_BOOTSTRAP = join(dir, "old");
  const first = await find();
  checkComposed(read, first);
  assert.match(first.builtBy, /not published/);
  checkComposed(read, await find());
  // A program that the previous compiler starts and this prefix does not have
  assert.equal(read(join(first.home, "bin/helper")), "old");
});

for (const format of ["sha1", "sha256"]) test("a commit that this clone does not have is fetched from a repository with " + format + " ids, and the clone stays as it is", async t => {
  const { dir, put, read, git, find } = context(t);
  put("public/crates/lith/src/lib.rs", "old runtime");
  put("public/Cargo.toml", "");
  put("public/Cargo.lock", "");
  git("public", "init", "--quiet", "--object-format=" + format);
  git("public", "config", "uploadpack.allowAnySHA1InWant", "true");
  git("public", "add", "-A");
  git("public", "commit", "--quiet", "-m", "elsewhere");
  put("old/" + RELEASE_FILE, JSON.stringify({ version: "1.0.0", source: { repo: "file://" + join(dir, "public"), commit: git("public", "rev-parse", "HEAD") } }));
  process.env.LITH_BOOTSTRAP = join(dir, "old");
  const made = await find();
  checkComposed(read, made);
  assert.deepEqual(made.builtBy, { version: "1.0.0" });
  assert.equal(git("checkout", "rev-parse", "--is-shallow-repository"), "false");
});

test("a build says when it starts from an older toolchain than the pinned one, and does not guess the age of a development build", () => {
  const commit = "a".repeat(64), pinned = "0.1.0-main.8.gc73c407", say = version => startsFromOlder({ version, commit }, pinned);
  assert.match(say("0.1.0-alpha.1"), /names 0\.1\.0-alpha\.1, which is older than 0\.1\.0-main\.8\.gc73c407/);
  assert.match(say("0.1.0-main.7.g964f9af"), /older/);
  assert.equal(say(pinned), undefined);
  assert.equal(say("0.1.0-main.10.g0000000"), undefined);
  assert.match(say("dev"), /a development build of the commit aaaaaaaaaaaa; .* pins 0\.1\.0-main\.8\.gc73c407/);
});

test("a prefix names its commit only while its runtime is that of the commit", t => {
  const { dir, git, source } = context(t), said = () => JSON.parse(checkoutRelease(join(dir, "checkout"))).source.commit;
  assert.equal(said(), null);
  git("checkout", "checkout", "--quiet", "--", "crates");
  assert.equal(said(), source.commit, "changes outside the runtime do not matter");
});

test("an offline bundle is a previous generation, and is unpacked once", async t => {
  const { dir, read, source, find } = context(t), bundle = join(dir, "bundle.tar");
  await smallRelease(dir, triple, { lith: "old", source });
  writeFileSync(bundle, bundleOf(join(dir, "oci")));
  process.env.LITH_BOOTSTRAP = bundle;
  const first = await find();
  checkComposed(read, first);
  const marker = join(dirname(first.exe), "marker");
  writeFileSync(marker, "");
  assert.deepEqual(await find(), first);
  assert.ok(statSync(marker));
  // Another bundle under the same name is read again
  utimesSync(bundle, 1, 1);
  assert.deepEqual(await find(), first);
});

test("without LITH_BOOTSTRAP the named version is fetched from a registry that asks for a token and sends elsewhere, once", async t => {
  const { dir, read, name, source, find } = context(t), digest = "sha256:" + await smallRelease(dir, triple, { lith: "old", source }), seen = [];
  delete process.env.LITH_BOOTSTRAP;
  const listen = handler => new Promise(done => {
    const server = createServer(handler).listen(0, "127.0.0.1", () => done("http://127.0.0.1:" + server.address().port));
    t.after(() => server.close());
  });
  const store = await listen((request, response) => {
    seen.push("store" + (request.headers.authorization ? " with the token" : ""));
    response.end(readFileSync(join(dir, "oci/blobs/sha256", request.url.slice(1))));
  });
  const registry = await listen((request, response) => {
    const { pathname, searchParams } = new URL(request.url, "http://registry"), leaf = pathname.split("/").pop();
    if (pathname === "/token") {
      seen.push("token");
      return response.end(JSON.stringify({ token: searchParams.get("scope") === "repository:typelith/toolchain:pull" ? "secret" : "none" }));
    }
    if (request.headers.authorization !== "Bearer secret") {
      return response.writeHead(401, { "www-authenticate": `Bearer realm="${registry}/token",service="registry"` }).end();
    }
    if (leaf === "1.2.3") return response.end(readFileSync(join(dir, "oci/index.json")));
    if (pathname.includes("/manifests/")) return response.end(readFileSync(join(dir, "oci/blobs/sha256", leaf.slice(7))));
    response.writeHead(307, { location: `${store}/${leaf.slice(7)}` }).end();
  });
  const named = { registry: registry + "/v2/typelith/toolchain", version: "1.2.3" };
  // The tag names something else than the checkout does
  name({ ...named, digest: "sha256:" + "0".repeat(64) });
  await assert.rejects(find, error => error instanceof NoPrevious && /cannot fetch lith 1\.2\.3.*is not sha256:0/.test(error.message));
  name({ ...named, digest });
  const first = await find();
  checkComposed(read, first);
  assert.ok(seen.includes("token") && seen.includes("store") && !seen.includes("store with the token"), seen.join());
  const requests = seen.length;
  assert.deepEqual(await find(), first);
  assert.equal(seen.length, requests);
  // The same as a toolchain of its own, whose shards a build fetches
  const to = join(dir, "mine");
  assert.equal(await fetchPrevious(join(dir, "checkout"), to), to);
  assert.equal(read(join(to, "bin/lith" + EXE)), "old");
  assert.equal(existsSync(join(to, "lib/lith", triple, "manifest.json")), true);
  assert.equal(existsSync(join(to, "lib/lith", triple, "shards/runtime-lapis.a")), false);
  if (process.platform !== "win32") assert.equal(statSync(join(to, "bin/lith")).mode & 0o111, 0o111);
});

test("a registry that cannot be reached is a missing previous generation", async t => {
  const { name, find } = context(t);
  delete process.env.LITH_BOOTSTRAP;
  name({ registry: "http://127.0.0.1:1/v2/typelith/toolchain", version: "1.2.3", digest: "sha256:" + "0".repeat(64) });
  await assert.rejects(find, error => error instanceof NoPrevious && /cannot fetch/.test(error.message));
});
