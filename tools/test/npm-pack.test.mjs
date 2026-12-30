// What is packed for npm, and how it is published: against a registry on this machine
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { chmodSync, existsSync, mkdtempDisposableSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, relative, resolve } from "node:path";
import { packAll, packageProblems, sameContent, tarball, unpack } from "../build/npm-pack.mjs";
import { npmSet } from "../build/npm-set.mjs";
import { licenseOf } from "../lib/licensing.mjs";

const root = resolve(import.meta.dirname, "../.."), set = npmSet(root), names = new Set(set.map(p => p.name));
const text = value => Buffer.from(typeof value === "string" ? value : JSON.stringify(value));

test("the set has what its packages need, each after what it needs", () => {
  const seen = new Set(), circle = new Set(["@lapisui/core", "@lapisui/compiler"]); // these two need each other
  for (const { name, manifest } of set) {
    for (const [needed, range] of Object.entries({ ...manifest.dependencies, ...manifest.peerDependencies })) if (range.startsWith("workspace:") && !(circle.has(name) && circle.has(needed))) assert.ok(seen.has(needed), `${name} before ${needed}`);
    seen.add(name);
  }
});

test("every package is fit to be published, and the same sources give the same bytes", () => {
  const options = { version: "0.1.0-main.7.g1234567", lith: "0.1.0-main.6.gabcdef0", contract: "c" }, first = packAll(root, options), second = packAll(root, options);
  assert.deepEqual(first.map(p => p.name), [...names]);
  for (const [i, { name, manifest, files }] of first.entries()) {
    assert.deepEqual(tarball(files), tarball(second[i].files), name);
    assert.deepEqual([...unpack(tarball(files)).keys()].sort(), [...files.keys()].sort());
    assert.equal(manifest.engines.lith, ">=0.1.0-main.6.gabcdef0");
    assert.equal(JSON.stringify(manifest).includes("workspace:"), false, name);
    const license = licenseOf(root, relative(root, set[i].dir).replaceAll("\\", "/"));
    assert.equal(manifest.license, license.id, name);
    assert.ok(files.get("LICENSE").equals(license.text), name + ": LICENSE is not the text of " + license.id);
    for (const field of ["private", "scripts", "devDependencies"]) assert.equal(manifest[field], undefined, `${name} ${field}`);
    for (const [needed, range] of Object.entries({ ...manifest.dependencies, ...manifest.peerDependencies })) if (names.has(needed)) assert.equal(range, options.version);
  }
});

test("a package with a test, a missing file or a name of this machine is refused", () => {
  const manifest = { name: "p", exports: { ".": "./src/index.ts" } }, good = { "package.json": manifest, "README.md": "r", LICENSE: "l", "src/index.ts": 'import "./a.js";', "src/a.ts": "export {};" };
  const problems = change => packageProblems(change["package.json"] ?? manifest, new Map(Object.entries({ ...good, ...change }).filter(([, v]) => v !== null).map(([k, v]) => [k, text(v)])));
  assert.deepEqual(problems({}), []);
  assert.deepEqual(problems({ "test/a.test.mjs": "", "tsconfig.json": "{}" }), ["test/a.test.mjs is not for users", "tsconfig.json is not for users"]);
  assert.deepEqual(problems({ LICENSE: null }), ["no LICENSE"]);
  assert.deepEqual(problems({ "src/a.ts": null }), ["src/index.ts imports ./a.js, which is not there"]);
  assert.deepEqual(problems({ "package.json": { ...manifest, imports: { "#host": { default: "./src/host.ts" } } } }), ["package.json names ./src/host.ts, which is not there"]);
  assert.deepEqual(problems({ "src/a.ts": 'import type { X } from "other/sub";' }), ["src/a.ts imports other, which package.json does not name"]);
  assert.deepEqual(problems({ "package.json": { ...manifest, exports: { ".": { types: "./src/index.ts", lith: "./src/index.ts" } } } }), [". of `exports` has `types` before `lith`"]);
  assert.match(problems({ "src/a.ts": `export const dir = "/home/somebody/work/lith";` })[0], /^src\/a\.ts names this machine/);
});

test("what is packed runs in Node as JavaScript and compiles in a project with any options", () => {
  const packed = new Map(packAll(root, { version: "1.0.0", lith: "1.0.0" }).map(p => [p.name, p])), read = (name, path) => packed.get(name).files.get(path).toString("utf8");
  for (const { name, files } of packed.values()) for (const [path, data] of files) if (/(?<!\.d)\.tsx?$/.test(path)) assert.doesNotMatch(data.toString("utf8"), /^(import|export) .* from ["']\.[^"']*(?<!\.d)\.tsx?["']/m, name + " " + path);
  assert.match(read("@typelith/i18n", "compiler/transform.mjs"), /from '\.\/edits\.js'/);
  assert.doesNotMatch(read("@typelith/i18n", "compiler/edits.js"), /\binterface\b/);
  assert.deepEqual(packed.get("@typelith/i18n").manifest.exports["./compiler/edits"], { lith: "./compiler/edits.ts", typelith: "./compiler/edits.ts", types: "./compiler/edits.ts", default: "./compiler/edits.js" });
  // sources that reach into the checkout stay at home
  assert.equal(packed.get("@lapisui/compiler").files.has("src/transform.ts"), false);
});

test("content is compared without versions and the toolchain", () => {
  const files = (manifest, extra = {}) => new Map(Object.entries({ "package.json": { name: "p", version: "1", engines: { lith: ">=1" }, lithInterface: "a", dependencies: { "@lapisui/core": "1", other: "1" }, ...manifest }, "a.ts": "a", ...extra }).map(([k, v]) => [k, text(v)]));
  assert.ok(sameContent(files({}), files({ version: "2", engines: { lith: ">=2" }, lithInterface: "b", dependencies: { "@lapisui/core": "2", other: "1" } }), names));
  assert.ok(!sameContent(files({}), files({ dependencies: { "@lapisui/core": "1", other: "2" } }), names));
  assert.ok(!sameContent(files({}), files({ engines: { lith: ">=1", node: ">=30" } }), names));
  assert.ok(!sameContent(files({}), files({}, { "a.ts": "b" }), names));
  assert.ok(!sameContent(files({}), files({}, { "b.ts": "" }), names));
});

/** npmjs.org and the registry of the toolchain in one, and an `npm` that publishes to it. */
async function world(t) {
  const dir = mkdtempDisposableSync(join(tmpdir(), "npm-publish-")), packages = new Map(), releases = new Map(), blobs = new Map();
  const sha = bytes => "sha256:" + createHash("sha256").update(bytes).digest("hex");
  const publish = bytes => {
    const manifest = JSON.parse(unpack(bytes).get("package.json")), entry = packages.get(manifest.name) ?? packages.set(manifest.name, { versions: {}, "dist-tags": {} }).get(manifest.name);
    entry.versions[manifest.version] = { ...manifest, dist: { tarball: `${url}/files/${sha(bytes)}`, integrity: "sha512-" + createHash("sha512").update(bytes).digest("base64") } };
    entry["dist-tags"].latest = manifest.version;
    blobs.set(sha(bytes), bytes);
  };
  const server = createServer(async (request, response) => {
    const path = decodeURIComponent(request.url), name = path.split("/").at(-1), body = Buffer.concat(await request.toArray());
    if (request.method === "PUT") { publish(body); return response.end(); }
    const found = path.startsWith("/v2/") ? (releases.get(name) ?? blobs.get(name)) : path.startsWith("/files/") ? blobs.get(name) : packages.has(path.slice(1)) ? text(packages.get(path.slice(1))) : undefined;
    response.writeHead(found ? 200 : 404).end(found);
  }).listen(0, "127.0.0.1");
  await new Promise(done => server.once("listening", done));
  t.after(() => { server.close(); dir[Symbol.dispose](); });
  const url = `http://127.0.0.1:${server.address().port}`;
  writeFileSync(join(dir.path, "npm"), `#!/usr/bin/env node
const args = process.argv.slice(2), fs = require("node:fs");
if (args.slice(2).join(" ") !== "--access public --tag latest --ignore-scripts") { console.error(args); process.exit(9); }
if (process.env.FAIL && args[1].includes(process.env.FAIL)) process.exit(1);
fetch(process.env.NPM_CONFIG_REGISTRY + "/put", { method: "PUT", body: fs.readFileSync(args[1]) }).then(r => process.exit(r.ok ? 0 : 1));
`);
  chmodSync(join(dir.path, "npm"), 0o755);
  const release = (version, used) => {
    const put = value => { const bytes = text(value); blobs.set(sha(bytes), bytes); releases.set(sha(bytes), bytes); return { digest: sha(bytes) }; };
    releases.set(version, text({ manifests: [{ platform: { os: "linux", architecture: "amd64" }, ...put({ config: put({ version, interface: used }) }) }] }));
  };
  const run = (args, env = {}) => new Promise(done => {
    const output = join(dir.path, "output");
    writeFileSync(output, "");
    const child = spawn(process.execPath, [join(root, "tools/ci/npm-publish.mjs"), ...args], { env: { ...process.env, PATH: dir.path + delimiter + process.env.PATH, NPM_CONFIG_REGISTRY: url,
      LITH_REGISTRY: url + "/v2/o/r", GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: "", ...env } });
    let out = "";
    child.stdout.on("data", data => { out += data; }); child.stderr.on("data", data => { out += data; });
    child.on("exit", code => done({ code, out, output: readFileSync(output, "utf8") }));
  });
  const names0 = () => { for (const { name } of set) publish(tarball(new Map([["package.json", text({ name, version: "0.0.0" })]]))); };
  return { dir: dir.path, packages, publish, release, run, names0 };
}

test("a set is published when something changed, in one version, and a stopped upload goes on", async t => {
  const { dir, packages, run, release, names0 } = await world(t), out = n => join(dir, "pack" + n), latest = name => packages.get(name).versions[packages.get(name)["dist-tags"].latest];
  release("0.1.0-main.5.gaaaaaaa", "one");
  const early = await run(["prepare", out(0), "0.1.0-main.5.gaaaaaaa", "0.1.0-main.5.gaaaaaaa"]);
  assert.equal(early.code, 1);
  assert.match(early.out, /npm does not know .*npm-names\.mjs/);
  names0();

  const first = await run(["prepare", out(1), "0.1.0-main.5.gaaaaaaa", "0.1.0-main.5.gaaaaaaa"]);
  assert.deepEqual([first.code, first.output], [0, "changed=true\n"], first.out);
  assert.equal(readdirSync(out(1)).length, set.length + 1);
  const stopped = await run(["upload", out(1)], { FAIL: "typelith-bindgen-dbus" });
  assert.equal(stopped.code, 1);
  assert.match(stopped.out, /are published; run this job again to go on/);
  const again = await run(["upload", out(1)]);
  assert.equal(again.code, 0, again.out);
  assert.match(again.out, /is already there/);
  for (const { name } of set) assert.deepEqual([latest(name).version, latest(name).engines.lith], ["0.1.0-main.5.gaaaaaaa", ">=0.1.0-main.5.gaaaaaaa"]);

  // only the toolchain is new: nothing to publish, whatever its interface
  release("0.1.0-main.6.gbbbbbbb", "two");
  const same = await run(["prepare", out(2), "0.1.0-main.6.gbbbbbbb", "0.1.0-main.6.gbbbbbbb"]);
  assert.deepEqual([same.code, same.output, existsSync(out(2))], [0, "changed=false\n", false], same.out);

  // content changed: the bound stays while the interface does, and rises with it
  const older = structuredClone(latest("@typelith/http"));
  packages.get("@typelith/http").versions[older.version].dist = packages.get("@typelith/db").versions[older.version].dist;
  release("0.1.0-main.7.gccccccc", "one");
  const kept = await run(["prepare", out(3), "0.1.0-main.7.gccccccc", "0.1.0-main.7.gccccccc"]);
  assert.match(kept.out, /for lith 0\.1\.0-main\.5\.gaaaaaaa or newer\. Changed: @typelith\/http\./);
  release("0.1.0-main.8.gddddddd", "two");
  const raised = await run(["prepare", out(4), "0.1.0-main.8.gddddddd", "0.1.0-main.8.gddddddd"]);
  assert.match(raised.out, /for lith 0\.1\.0-main\.8\.gddddddd or newer/);

  // an older run that is started again does not take `latest` back
  assert.equal((await run(["upload", out(4)])).code, 0);
  const late = await run(["upload", out(3)]);
  assert.equal(late.code, 1);
  assert.match(late.out, /which is newer than 0\.1\.0-main\.7\.gccccccc: run the newest run again/);
  assert.equal(latest("@typelith/http").version, "0.1.0-main.8.gddddddd");

  // a version that is there with another content is never replaced
  assert.equal((await run(["upload", out(4)])).code, 0);
  const other = structuredClone(latest("@typelith/db"));
  packages.get("@typelith/http").versions[other.version].dist = other.dist;
  const refused = await run(["upload", out(4)]);
  assert.equal(refused.code, 1);
  assert.match(refused.out, /@typelith\/http 0\.1\.0-main\.8\.gddddddd is at npm with another content/);
});
