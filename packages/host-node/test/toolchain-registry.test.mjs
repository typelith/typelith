// The toolchain client against a registry that behaves as ghcr.io does: a 401 that says where to get a token, an anonymous token,
// blobs redirected to another host, and 403 for a token it no longer takes.
import "../src/ts-loader.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempDisposableSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { gunzipSync, zstdDecompressSync } from "node:zlib";
import { download } from "../../compiler/src/host/commands/registry.ts";
import { open } from "../../compiler/src/host/commands/source.ts";
import { rustTriple } from "../../compiler/src/util/target.ts";
import { nativeLith } from "../../../tools/lib/native-lith.mjs";
import { EXE, smallRelease } from "../../../tools/lib/small-release.mjs";

const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const io = { platform: "linux", arch: "x64", digest: sha, decompress: zstdDecompressSync, gunzip: gunzipSync, read: () => assert.fail("no bundle") };

async function listen(t, handler) {
  const server = createServer(handler);
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return "http://127.0.0.1:" + server.address().port;
}

/** A registry with one release, and the host its blobs are served from. */
async function ghcr(t, target = "aarch64-unknown-linux-gnu", lith = undefined) {
  const dir = mkdtempSync(join(tmpdir(), "lith-registry-release-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  await smallRelease(dir, target, { version: "1.0.0", lith });
  const index = readFileSync(join(dir, "oci/index.json")), store = join(dir, "oci/blobs/sha256");
  const blobs = new Map(readdirSync(store).map(name => ["sha256:" + name, readFileSync(join(store, name))]));
  const layer = JSON.parse(blobs.get(JSON.parse(index).manifests[0].digest)).layers[0];
  const state = { index, layer, blobs, valid: 1, refusal: 403, requests: [], elsewhere: [], redirect: undefined };
  state.store = await listen(t, (req, res) => {
    state.elsewhere.push(req.headers.authorization);
    res.end(blobs.get(req.url.split("?")[0].slice(1)));
  });
  state.registry = await listen(t, (req, res) => {
    const url = new URL(req.url, "http://registry");
    state.requests.push({ path: url.pathname, query: url.search, authorization: req.headers.authorization });
    if (url.pathname === "/token") return void res.end(JSON.stringify({ token: "t" + state.valid }));
    if (req.headers.authorization !== "Bearer t" + state.valid) {
      if (req.headers.authorization) return void res.writeHead(state.refusal).end("invalid token");
      return void res.writeHead(401, { "www-authenticate":
        `Bearer realm="${state.registry}/token",service="registry",scope="repository:lith/toolchain:pull,push"` }).end();
    }
    const [, kind, name] = /^\/v2\/lith\/toolchain\/(manifests|blobs)\/(.+)$/.exec(url.pathname) ?? [];
    if (kind === "blobs" && blobs.has(name)) {
      return void res.writeHead(307, { location: state.redirect ?? `${state.store}/${name}?signature=s` }).end();
    }
    const bytes = name === "1.0.0" ? state.index : blobs.get(name);
    if (kind === "manifests" && bytes) return void res.end(bytes);
    res.writeHead(404).end();
  });
  state.config = { kind: "oci", url: state.registry + "/v2/lith/toolchain" };
  return state;
}

test("an anonymous token for a pull, sent to the registry alone, and blobs followed to another host", async t => {
  const r = await ghcr(t);
  const from = open(io, r.config), { release } = await from.release("1.0.0", "aarch64-unknown-linux-gnu");
  assert.ok((await from.layer(release.components[0])).size > 0);
  const tokens = r.requests.filter(q => q.path === "/token");
  assert.deepEqual(tokens, [{ path: "/token", query: "?service=registry&scope=repository%3Alith%2Ftoolchain%3Apull", authorization: undefined }]);
  assert.deepEqual(r.elsewhere, [undefined, undefined], "release.json and the layer, both without the token");
});

test("a token that is no longer taken is asked for again", async t => {
  for (const refusal of [403, 401]) {
    const r = await ghcr(t);
    r.refusal = refusal;
    const from = open(io, r.config), { release } = await from.release("1.0.0", "aarch64-unknown-linux-gnu");
    r.valid = 2;
    await from.layer(release.components[0]);
    assert.equal(r.requests.filter(q => q.path === "/token").length, 2, String(refusal));
  }
});

test("what a source may not do", async t => {
  const r = await ghcr(t);
  const read = async () => { const from = open(io, r.config); return await from.layer((await from.release("1.0.0", "aarch64-unknown-linux-gnu")).release.components[0]); };
  // plain HTTP to another machine, as a redirect, as the source and as the token realm
  r.redirect = "http://example.invalid/blob";
  await assert.rejects(read, /redirects to http:\/\/example\.invalid/);
  await assert.rejects(download("http://example.invalid/v2/a/manifests/1"), /Expected HTTPS/);
  // a redirect that goes round
  r.redirect = `${r.registry}/v2/lith/toolchain/blobs/${r.layer.digest}`;
  await assert.rejects(read, /Too many redirects/);
  r.redirect = undefined;
  // other bytes than the manifest names
  const good = r.blobs.get(r.layer.digest);
  r.blobs.set(r.layer.digest, Buffer.concat([good, Buffer.of(0)]));
  await assert.rejects(read, /digest or length mismatch/);
  r.blobs.set(r.layer.digest, good);
  // what is not there is asked for once
  const before = r.requests.length;
  await assert.rejects(download(r.config.url + "/manifests/2.0.0"), /Toolchain HTTP 404/);
  assert.equal(r.requests.slice(before).filter(q => q.path.endsWith("/2.0.0") && q.authorization).length, 1);
});

test("HTTPS is never left for HTTP", async t => {
  const asked = [];
  t.mock.method(globalThis, "fetch", async url => {
    asked.push(url);
    return new Response(null, { status: 307, headers: { location: "http://127.0.0.1:1/blob" } });
  });
  await assert.rejects(download("https://registry.invalid/v2/a/blobs/x"), /redirects to http:\/\/127\.0\.0\.1:1/);
  assert.deepEqual(asked, ["https://registry.invalid/v2/a/blobs/x"]);
});

test("a version pinned by digest names that index", async t => {
  const r = await ghcr(t);
  const at = pin => open(io, r.config).release("1.0.0", "aarch64-unknown-linux-gnu", pin);
  assert.equal((await at("sha256:" + sha(r.index))).release.version, "1.0.0");
  await assert.rejects(at("sha256:" + "0".repeat(64)), /The index of 1\.0\.0 is not sha256:0000/);
});

// The compiler's own fetch: the same registry, through the command
test("the native toolchain command takes a token, follows the redirect and installs", async t => {
  const triple = rustTriple(process.platform, process.arch), r = await ghcr(t, triple);
  using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-registry-"));
  const child = spawn(nativeLith(), ["toolchain", "use", "1.0.0"], { cwd: tmp.path,
    env: { ...process.env, LITH_DATA_DIR: join(tmp.path, "data"), LITH_REGISTRY: r.config.url, LITH_LLVM: "/usr/bin" }, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", chunk => { output += chunk; });
  assert.equal(await new Promise(done => child.on("close", done)), 0, output);
  assert.equal(readFileSync(join(tmp.path, "data/toolchains/1.0.0/bin/lith" + EXE), "utf8"), "example host");
  assert.ok(r.elsewhere.length > 0 && r.elsewhere.every(token => token === undefined));
});

test("install.sh fetches the compiler, checks it and lets it install the toolchain", { skip: process.platform === "win32" && "a POSIX shell script" }, async t => {
  const triple = rustTriple(process.platform, process.arch);
  // It stands for the compiler: it says how it was started
  const r = await ghcr(t, triple, "#!/bin/sh\nprintf '%s\\n' \"$*\" \"$LITH_DATA_DIR\" > \"$LITH_DATA_DIR/started\"\n[ \"$LITH_HOME/bin/lith\" = \"$0\" ]\n");
  using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-install-"));
  const data = join(tmp.path, "a home/.lith");
  const install = async (...args) => {
    const child = spawn("sh", [join(import.meta.dirname, "../../../install.sh"), ...args], { cwd: tmp.path,
      env: { PATH: process.env.PATH, HOME: join(tmp.path, "a home"), LITH_REGISTRY: r.config.url }, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", chunk => { output += chunk; });
    return { code: await new Promise(done => child.on("close", done)), output };
  };
  const pinned = "1.0.0@sha256:" + sha(r.index);
  for (const version of ["1.0.0", pinned]) {
    const { code, output } = await install(version);
    assert.equal(code, 0, output);
    assert.ok(output.includes(`export PATH="${data}/bin:$PATH"`), output);
    assert.equal(readFileSync(join(data, "started"), "utf8"), `toolchain use ${version}\n${data}\n`);
    assert.deepEqual(readdirSync(data), ["started"], "nothing is left of the download");
  }
  assert.ok(r.elsewhere.length > 0 && r.elsewhere.every(token => token === undefined));

  const refused = async (version, message) => {
    rmSync(join(data, "started"), { force: true });
    const { code, output } = await install(version);
    assert.equal(code, 1, output);
    assert.match(output, message);
    assert.deepEqual(readdirSync(data), []);
  };
  await refused("2.0.0", /cannot fetch .*manifests\/2\.0\.0/);
  await refused("1.0.0@sha256:" + "0".repeat(64), /is not sha256:0000/);
  const good = r.blobs.get(r.layer.digest);
  r.blobs.set(r.layer.digest, Buffer.concat([good, Buffer.of(0)]));
  await refused("1.0.0", /is not sha256:/);
  r.blobs.set(r.layer.digest, good);
  r.index = Buffer.from(r.index.toString().replace(/"os":"\w+"/, '"os":"plan9"'));
  await refused("1.0.0", /lith 1\.0\.0 is not made for/);
});
