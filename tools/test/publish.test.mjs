// tools/ci/publish.mjs: when something is published, and what an upload that stopped does the next time. Nothing here reaches a real registry
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { chmodSync, existsSync, mkdirSync, mkdtempDisposableSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { CRATES, pack } from "../build/crates.mjs";
import { packAll, tarball, unpack } from "../build/npm-pack.mjs";
import { npmSet } from "../build/npm-set.mjs";
import { prepare, upload } from "../ci/publish.mjs";
import { crates } from "../ci/registries/crates.mjs";
import { npm } from "../ci/registries/npm.mjs";

const text = value => Buffer.from(typeof value === "string" ? value : JSON.stringify(value));
const temporary = t => { const dir = mkdtempDisposableSync(join(tmpdir(), "publish-test-")); t.after(() => dir[Symbol.dispose]()); return n => join(dir.path, String(n)); };

/** A registry in memory. The content of a package is one text, `source` that of the checkout. It shows an upload when it was asked `late` times. */
function memory(source, published) {
  const files = (version, source) => new Map([["package", text({ version, source })]]), io = {
    title: "memory", names: ["m", "t"], unknown: "ask somebody", source, had: published, packs: [], fails: undefined, late: 0, slow: undefined, hidden: new Map(), log: [],
    async versions(name) {
      const waits = io.hidden.get(name);
      if (waits && waits.asks-- === 0) { io.hidden.delete(name); io.had[name][waits.version] = waits.source; io.log.push("shows " + name); }
      return io.had[name] && { newest: io.newest(name), all: Object.keys(io.had[name]) };
    },
    newest: name => Object.keys(io.had[name]).at(-1),
    published: async (name, version) => files(version, io.had[name][version]),
    async pack(directory, version, { toolchain }) {
      io.packs.push([version, toolchain]);
      mkdirSync(directory, { recursive: true });
      const set = io.names.map(name => { writeFileSync(join(directory, name), text({ version, source: io.source })); return { name, version, file: name }; });
      writeFileSync(join(directory, "set.json"), JSON.stringify(set));
      return set;
    },
    read: path => new Map([["package", readFileSync(path)]]),
    needs: path => path.endsWith("t") ? ["m"] : [],
    uploader: directory => ({ [Symbol.dispose]() {}, publish({ name, version, file }) {
      if (io.fails === name) throw Error("refused");
      if (io.hidden.has(name) || io.had[name][version] !== undefined) throw Object.assign(Error("version exists"), { taken: true });
      io.log.push("takes " + name);
      io.hidden.set(name, { version, asks: name === io.slow ? 5 : io.late, source: JSON.parse(readFileSync(join(directory, file))).source });
    } }),
  };
  return io;
}
const soon = { limit: 60_000, every: 0 };
const both = versions => ({ m: { ...versions }, t: { ...versions } });

test("nothing is published while the content is that of the newest version", async t => {
  const out = temporary(t), io = memory("two", both({ "0.0.0": "empty", "0.1.0-main.9.ga": "one", "0.1.0-main.10.gb": "two" }));
  assert.deepEqual(await prepare(io, out(1), "0.1.0-main.11.gc", "lith"), []);
  assert.deepEqual([io.packs, existsSync(out(1))], [[["0.1.0-main.10.gb", undefined]], false]);
  io.source = "three";
  assert.deepEqual(await prepare(io, out(2), "0.1.0-main.11.gc", "lith"), ["m/package", "t/package"]);
  assert.deepEqual([io.packs.at(-1), readdirSync(out(2))], [["0.1.0-main.11.gc", "lith"], ["m", "set.json", "t"]]);
  await assert.rejects(prepare(memory("one", { m: { "0.0.0": "empty" } }), out(3), "0.1.0-main.1.ga", "lith"), /memory does not know t: ask somebody/);
});

test("an upload that stopped goes on, and other content is never taken for the same", async t => {
  const out = temporary(t), io = memory("one", both({ "0.0.0": "empty" }));
  await prepare(io, out(5), "0.1.0-main.5.ga", "lith");
  io.fails = "t";
  await assert.rejects(upload(io, out(5)), error => /did not take t\. 1 of 2 were published now; run this job again/.test(error.message) && error.cause.message === "refused");
  assert.deepEqual([Object.keys(io.had.m).length, Object.keys(io.had.t).length], [2, 1]);
  // a later run sees two newest versions, whatever the content
  assert.deepEqual(await prepare(io, out(6), "0.1.0-main.6.gb", "lith"), ["their newest versions are 0.1.0-main.5.ga and 0.0.0"]);
  io.fails = undefined;
  assert.deepEqual(await upload(io, out(5)), ["t"]);
  assert.deepEqual(await upload(io, out(5)), []);
  assert.deepEqual(await prepare(io, out(7), "0.1.0-main.7.gc", "lith"), []);
  io.had.m["0.1.0-main.5.ga"] = "other";
  await assert.rejects(upload(io, out(5)), /m 0\.1\.0-main\.5\.ga is at memory with another content: package/);
});

test("an upload waits until the registry shows it, and what others need is there before them", async t => {
  const out = temporary(t), io = memory("one", both({ "0.0.0": "empty" }));
  await prepare(io, out(5), "0.1.0-main.5.ga", "lith");
  io.late = 3;
  assert.deepEqual(await upload(io, out(5), soon), ["m", "t"]);
  assert.deepEqual(io.log, ["takes m", "shows m", "takes t", "shows t"]);

  io.source = "two"; io.late = Infinity;
  await prepare(io, out(6), "0.1.0-main.6.gb", "lith");
  await assert.rejects(upload(io, out(6), { limit: 0, every: 0 }), /memory does not show m 0\.1\.0-main\.6\.gb after 0 minutes\. 1 of 2 were published now; run this job again to go on\. Can be installed: none\. Uploaded and not shown: m\. Not uploaded: t$/);
  // run again while it is still not shown: the registry has it, and it is not published by this run
  io.log = []; io.late = 0; io.hidden.get("m").asks = 3;
  assert.deepEqual(await upload(io, out(6), soon), ["t"]);
  assert.deepEqual(io.log, ["shows m", "takes t", "shows t"]);

  io.source = "three";
  await prepare(io, out(7), "0.1.0-main.7.gc", "lith");
  io.hidden.set("m", { version: "0.1.0-main.7.gc", asks: 3, source: "another" });
  await assert.rejects(upload(io, out(7), soon), /m 0\.1\.0-main\.7\.gc is at memory with another content: package/);
});

test("an upload holds up only what needs it, and a failure lets what is on its way arrive", async t => {
  const out = temporary(t), had = () => ({ ...both({ "0.0.0": "empty" }), i: { "0.0.0": "empty" }, j: { "0.0.0": "empty" } }), io = memory("one", had());
  io.names = ["m", "t", "i", "j"]; io.slow = "m";
  await prepare(io, out(5), "0.1.0-main.5.ga", "lith");
  assert.deepEqual(await upload(io, out(5), soon), ["m", "i", "j", "t"]);
  assert.deepEqual(io.log, ["takes m", "takes i", "shows i", "takes j", "shows j", "shows m", "takes t", "shows t"]);

  io.had = had(); io.log = []; io.fails = "i";
  await assert.rejects(upload(io, out(5), soon), error => error.cause.message === "refused" &&
    /memory did not take i\. 1 of 4 were published now; run this job again to go on\. Can be installed: m\. Uploaded and not shown: none\. Not uploaded: t, j, i$/.test(error.message));
  assert.deepEqual(io.log, ["takes m", "shows m"]);

  // a registry that does not answer once is asked again
  io.had = had(); io.fails = undefined;
  const { versions } = io;
  let asked = 0;
  io.versions = async name => { if (++asked === 6) throw Error("HTTP 503"); return versions(name); };
  assert.equal((await upload(io, out(5), soon)).length, 4);
});

test("an older run that is started again publishes nothing", async t => {
  const out = temporary(t), io = memory("one", both({ "0.0.0": "empty" }));
  await prepare(io, out(9), "0.1.0-main.9.ga", "lith");
  // by the number, not by the letters
  io.had = both({ "0.0.0": "empty", "0.1.0-main.10.gb": "two" });
  await assert.rejects(upload(io, out(9)), /has m 0\.1\.0-main\.10\.gb, which is newer than 0\.1\.0-main\.9\.ga: run the newest run again/);
  assert.equal(Object.keys(io.had.m).length, 2);
});

async function serve(t, answer) {
  const server = createServer(async (request, response) => {
    const found = answer(request.method, decodeURIComponent(request.url), Buffer.concat(await request.toArray()));
    response.writeHead(found ? 200 : 404).end(found);
  });
  // Packing holds this process, and with it the server, which would then close a connection that the next request already uses
  server.keepAliveTimeout = 0;
  server.listen(0, "127.0.0.1");
  await new Promise(done => server.once("listening", done));
  t.after(() => { server.close(); server.closeAllConnections(); });
  return `http://127.0.0.1:${server.address().port}`;
}

test("npm gets all packages in one version, and they ask for a newer toolchain only when they use it differently", async t => {
  const out = temporary(t), set = npmSet(resolve(import.meta.dirname, "../..")), packages = new Map(), releases = new Map(), blobs = new Map();
  const sha = bytes => "sha256:" + createHash("sha256").update(bytes).digest("hex");
  const publish = bytes => {
    const manifest = JSON.parse(unpack(bytes).get("package.json")), entry = packages.get(manifest.name) ?? packages.set(manifest.name, { versions: {}, "dist-tags": {} }).get(manifest.name);
    entry.versions[manifest.version] = { ...manifest, dist: { tarball: `${url}/files/${sha(bytes)}`, integrity: "sha512-" + createHash("sha512").update(bytes).digest("base64") } };
    entry["dist-tags"].latest = manifest.version;
    blobs.set(sha(bytes), bytes);
    return "ok";
  };
  const uploaded = () => { for (const path of readFileSync(out("uploads"), "utf8").split("\n").filter(Boolean)) publish(readFileSync(path)); writeFileSync(out("uploads"), ""); };
  const url = await serve(t, (method, path, body) => {
    const name = path.split("/").at(-1);
    if (method === "PUT") return publish(body);
    uploaded();
    return path.startsWith("/v2/") ? releases.get(name) ?? blobs.get(name) : path.startsWith("/files/") ? blobs.get(name) : packages.has(path.slice(1)) ? text(packages.get(path.slice(1))) : undefined;
  });
  mkdirSync(out("bin"));
  writeFileSync(out("uploads"), "");
  // spawnSync holds the server of this process, so it is a file that takes the upload
  writeFileSync(out("bin/npm"), `#!/usr/bin/env node
const args = process.argv.slice(2), fs = require("node:fs");
if (args[0] !== "publish" || args.slice(2).join(" ") !== "--access public --tag latest --ignore-scripts --json") { console.error(args); process.exit(9); }
if (process.env.REFUSED) { console.log(JSON.stringify({ error: { code: process.env.REFUSED } })); process.exit(1); }
fs.appendFileSync(${JSON.stringify(out("uploads"))}, args[1] + "\\n");
`);
  chmodSync(out("bin/npm"), 0o755);
  const { PATH, LITH_REGISTRY } = process.env;
  Object.assign(process.env, { PATH: out("bin") + delimiter + PATH, LITH_REGISTRY: url + "/v2/o/r" });
  t.after(() => { process.env.PATH = PATH; if (LITH_REGISTRY === undefined) delete process.env.LITH_REGISTRY; else process.env.LITH_REGISTRY = LITH_REGISTRY; });
  const release = (version, used) => {
    const put = value => { const bytes = text(value); blobs.set(sha(bytes), bytes); return { digest: sha(bytes) }; };
    releases.set(version, text({ manifests: [{ platform: { os: "linux", architecture: "amd64" }, ...put({ config: put({ version, interface: used }) }) }] }));
  };
  const registry = npm(url), latest = name => packages.get(name).versions[packages.get(name)["dist-tags"].latest];
  const send = n => upload(registry, out(n), soon);

  await assert.rejects(prepare(registry, out(4), "0.1.0-main.4.gaaaaaaa", "0.1.0-main.4.gaaaaaaa"), /npm does not know .*npm-names\.mjs/);
  for (const { name } of set) publish(tarball(new Map([["package.json", text({ name, version: "0.0.0" })]])));
  release("0.1.0-main.5.gaaaaaaa", "one");
  await prepare(registry, out(5), "0.1.0-main.5.gaaaaaaa", "0.1.0-main.5.gaaaaaaa");
  assert.equal(readdirSync(out(5)).length, set.length + 1);
  assert.deepEqual(await send(5), set.map(p => p.name));
  for (const { name } of set) assert.deepEqual([latest(name).version, latest(name).engines.lith], ["0.1.0-main.5.gaaaaaaa", ">=0.1.0-main.5.gaaaaaaa"]);
  assert.deepEqual(await send(5), []);
  const needs = registry.needs(join(out(5), JSON.parse(readFileSync(join(out(5), "set.json"))).find(p => p.name === "@lapisui/clipboard").file));
  assert.ok(needs.includes("@lapisui/capability-types") && needs.includes("@typelith/bindgen-runtime"), needs.join());
  t.after(() => { delete process.env.REFUSED; });
  for (const [code, taken] of [["E403", true], ["E409", true], ["E401", false], ["E422", false]]) {
    process.env.REFUSED = code;
    assert.throws(() => registry.uploader(out(5)).publish({ name: "x", version: "1.0.0", file: "x.tgz" }), error => error.taken === taken && error.message.includes(code));
  }
  delete process.env.REFUSED;

  // only the toolchain is new: nothing to publish, whatever its interface
  release("0.1.0-main.6.gbbbbbbb", "two");
  assert.deepEqual(await prepare(registry, out(6), "0.1.0-main.6.gbbbbbbb", "0.1.0-main.6.gbbbbbbb"), []);

  // content changed: the bound stays while the interface does, and rises with it
  latest("@typelith/image").dist = latest("@typelith/db").dist;
  const boundOf = n => JSON.parse(unpack(readFileSync(join(out(n), JSON.parse(readFileSync(join(out(n), "set.json")))[0].file))).get("package.json")).engines.lith;
  release("0.1.0-main.7.gccccccc", "one");
  const changed = await prepare(registry, out(7), "0.1.0-main.7.gccccccc", "0.1.0-main.7.gccccccc");
  assert.ok(changed.length && changed.every(path => path.startsWith("@typelith/image/")), changed.join());
  assert.equal(boundOf(7), ">=0.1.0-main.5.gaaaaaaa");
  release("0.1.0-main.8.gddddddd", "two");
  await prepare(registry, out(8), "0.1.0-main.8.gddddddd", "0.1.0-main.8.gddddddd");
  assert.equal(boundOf(8), ">=0.1.0-main.8.gddddddd");

  latest("@typelith/image").dist = { ...latest("@typelith/image").dist, integrity: "sha512-AAAA" };
  await assert.rejects(registry.published("@typelith/image", "0.1.0-main.5.gaaaaaaa"), /is not what npm says it is/);
});

test("crates.io is asked for its newest version by number, and only what was tried is uploaded", async t => {
  const out = temporary(t), had = new Map(), url = await serve(t, (_method, path) => {
    const name = path.split("/").at(-1);
    return path.startsWith("/files/") ? had.get(name) : CRATES.includes(name) ? text(["0.1.0-main.10.gb", "0.0.0", "0.1.0-main.9.ga"].map(vers => JSON.stringify({ name, vers })).join("\n") + "\n") : undefined;
  }), registry = crates({ index: url, files: url + "/files" });
  assert.deepEqual(await registry.versions("typelith"), { newest: "0.1.0-main.10.gb", all: ["0.0.0", "0.1.0-main.9.ga", "0.1.0-main.10.gb"] });
  assert.equal(await registry.versions("another"), undefined);
  const put = set => { for (const { name, version, file } of set) had.set(`${name}-${version}.crate`, readFileSync(join(out("theirs"), file))); };
  put(pack("0.1.0-main.10.gb", out("theirs"), false));
  assert.deepEqual(await prepare(registry, out(1), "0.1.0-main.11.gc", "lith"), []);
  // the crate of another version has other bytes
  had.set("typelith-0.1.0-main.10.gb.crate", had.get("typelith-macros-0.1.0-main.10.gb.crate"));
  assert.ok((await prepare({ ...registry, pack: (directory, version) => pack(version, directory, false) }, out(2), "0.1.0-main.11.gc", "lith")).every(path => path.startsWith("typelith/")));

  const set = JSON.parse(readFileSync(join(out(2), "set.json"), "utf8"));
  registry.uploader(out(2), set)[Symbol.dispose]();
  writeFileSync(join(out(2), set[1].file), readFileSync(join(out(2), set[0].file)));
  assert.throws(() => registry.uploader(out(2), set), /^Error: typelith is not what was tried: /);
});
