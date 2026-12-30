// The plan of the continuous integration: which jobs a pull request gets, and what decides that a component is built again.
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { componentInputs } from "../build/component-inputs.mjs";
import { GENERATED } from "../build/native-stamp.mjs";
import { pack, secondsOf } from "../ci/pack.mjs";
import { checkPin, jobsOf, leftOut, needsBuild } from "../ci/plan.mjs";
import { differences, runWith } from "../ci/verdict.mjs";
import { suiteById, SUITES } from "../gates/catalogue.mjs";

const step = (id, more = {}) => ({ id, run: true, ...more });
const work = (id, job, seconds, splits = false, needs = []) => ({ id, job, seconds, splits, needs });
const shape = jobs => jobs.map(job => [job.name, job.minutes, job.runs.map(({ id, shard }) => id + (shard && " " + shard))]);

test("a job is what the rows name, whole, and short ones join in the order of the catalogue", () => {
  const long = [work("a/a", "one", 1000), work("b/b", "two", 700), work("a/c", "one", 100, true), work("c/c", "three", 600)];
  assert.deepEqual(shape(pack(long, { fill: 900 })), [["one", 18, ["a/a", "a/c"]], ["two", 12, ["b/b"]], ["three", 10, ["c/c"]]]);
  const short = [work("a/a", "one", 300), work("b/b", "two", 800), work("c/c", "three", 600)];
  assert.deepEqual(shape(pack(short, { fill: 900 })), [["one, three", 15, ["a/a", "c/c"]], ["two", 13, ["b/b"]]]);
  assert.equal(pack([work("a/a", "one", 10), work("b/b", "two"), work("c/c", "three", 10)], { fill: 900 }).map(({ name }) => name).join("; "), "one, three; two");
  assert.equal(pack([work("b/b", "two")], { fill: 900 })[0].minutes, undefined);
  assert.deepEqual(pack([work("a/a", "one", 10, false, ["lith"]), work("b/b", "two", 10, false, ["browser", "lith"])], { fill: 900 })[0].needs, ["browser", "lith"]);
});

test("only a job over the limit is cut, and only then it has a number", () => {
  const items = [work("a/a", "one", 600), work("a/b", "one", 1200, true)];
  assert.deepEqual(shape(pack(items, { fill: 900, limit: 1800 })), [["one", 30, ["a/a", "a/b"]]]);
  assert.deepEqual(shape(pack(items, { fill: 900, limit: 1000 })), [["one 1/2", 20, ["a/a", "a/b 1/2"]], ["one 2/2", 10, ["a/b 2/2"]]]);
  assert.deepEqual(shape(pack([work("a/a", "one", 600)], { fill: 900, limit: 100 })), [["one", 10, ["a/a"]]]);
});

test("no job loses a run, gets one twice, or a machine without what its suites need", () => {
  // check.yml runs the job `checks`
  const all = SUITES.filter(({ id, job }) => job !== "checks" && !id.startsWith("build/")).map(({ id }) => step(id));
  for (const [platform, limit] of [["linux-x64", undefined], ["linux-arm64", 600], ["macos-arm64", 7200]]) {
    const { jobs, notRun } = jobsOf(all, { platform, limit }), parts = new Map();
    for (const { runs, needs } of jobs) for (const { id, shard } of runs) {
      parts.set(id, [...parts.get(id) ?? [], shard]);
      for (const need of suiteById(id).needs) assert.ok(needs.includes(need), `${id} needs ${need}`);
    }
    for (const [id, shards] of parts) {
      const count = Number(shards[0].split("/")[1] ?? 1);
      if (limit === undefined) assert.equal(count, 1, id);
      assert.deepEqual(shards.sort((a, b) => Number(a.split("/")[0]) - Number(b.split("/")[0])), count === 1 ? [""] : Array.from({ length: count }, (_, i) => `${i + 1}/${count}`), id);
    }
    // what a platform cannot run is named, not forgotten
    assert.deepEqual([...parts.keys(), ...notRun.map(line => line.split(":")[0])].sort(), all.map(({ id }) => id).sort(), platform);
    assert.equal(new Set(jobs.map(({ name }) => name)).size, jobs.length);
  }
  assert.ok(jobsOf([step("compiler/instructions")]).notRun[0].startsWith("compiler/instructions: no "));
});

test("the suites of a job all wait for the build of the toolchain, or none does", () => {
  for (const [job, suites] of Map.groupBy(SUITES.filter(({ when, job }) => when === "mr" && job !== "build"), ({ job }) => job)) assert.equal(new Set(suites.map(needsBuild)).size, 1, job);
});

test("a job that starts beside the build has no suite that needs what it makes", () => {
  assert.deepEqual(["lean/proofs", "lean/types", "rust/default", "std/node", "compiler/inspector"].map(id => needsBuild(suiteById(id))), [false, true, false, true, true]);
  const { jobs } = jobsOf([step("build/lith"), step("check/tsc"), step("lean/proofs"), step("compiler/e2e", { run: false })]);
  assert.deepEqual(jobs.map(({ runs }) => runs.map(({ id }) => id)), [["lean/proofs"]]);
  assert.deepEqual(jobsOf([step("check/tsc")], { checks: true }).jobs.map(({ runs }) => runs[0].id), ["check/tsc"]);
});

test("a suite is as long as recorded, one with fewer files shorter", () => {
  const times = { "a/a": 100, "x.test.mjs": 80, "y.test.mjs": 20 }, all = ["x.test.mjs", "y.test.mjs"];
  assert.equal(secondsOf({ id: "a/a" }, times), 100);
  assert.equal(secondsOf({ id: "new/one", files: all, all }, times), undefined);
  assert.equal(secondsOf({ id: "a/a", files: all, all }, times), 100);
  assert.ok(secondsOf({ id: "a/a", files: ["y.test.mjs"], all }, times) < 60);
});

test("the components have a hash each, and they differ", () => {
  const inputs = componentInputs(new URL("../..", import.meta.url).pathname);
  assert.match(inputs.runtime, /^[0-9a-f]{64}$/);
  assert.match(inputs.lith, /^[0-9a-f]{64}$/);
  assert.match(inputs.sdk, /^[0-9a-f]{64}$/);
  assert.equal(new Set(Object.values(inputs)).size, 3);
  // every file that is hashed for the sdk is there in a fresh checkout too
  const ignored = execFileSync("git", ["ls-files", "--others", "--ignored", "--exclude-standard", "packages/std", "packages/llvm", "packages/compiler/src", "crates/lapis-host/android"], { cwd: ROOT, encoding: "utf8" })
    .split("\n").filter(file => file && !/\/(node_modules|test|dist)\//.test(file));
  assert.deepEqual(ignored.filter(file => !GENERATED.includes(file)), []);
});

const ROOT = resolve(import.meta.dirname, "../..");

/** A registry that keeps what is pushed. It gives a token for any password. */
async function registry(t) {
  const blobs = new Map(), manifests = new Map(), digest = bytes => "sha256:" + createHash("sha256").update(bytes).digest("hex");
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, "http://registry"), body = Buffer.concat(await request.toArray()), name = url.pathname.split("/").at(-1);
    const answer = (status, content, headers = {}) => response.writeHead(status, headers).end(content);
    if (url.pathname === "/token") return answer(200, JSON.stringify({ token: "t" }));
    if (url.pathname.endsWith("/tags/list")) { // in pages, as a registry with many tags sends them
      const tags = [...manifests.keys()].filter(tag => !tag.startsWith("sha256:")).sort(), after = url.searchParams.get("last") ?? "";
      return answer(200, JSON.stringify({ name: "o/r", tags: tags.filter(tag => tag > after).slice(0, 2) }));
    }
    if (url.pathname.endsWith("/blobs/uploads/")) return answer(202, "", { location: "/v2/o/r/blobs/uploads/1" });
    if (request.method === "PUT" && url.searchParams.has("digest")) {
      if (digest(body) !== url.searchParams.get("digest")) return answer(400);
      blobs.set(url.searchParams.get("digest"), body);
      return answer(201);
    }
    if (request.method === "PUT") {
      manifests.set(name, body).set(digest(body), body);
      return answer(201);
    }
    const found = (url.pathname.includes("/manifests/") ? manifests : blobs).get(name);
    return found ? answer(200, request.method === "HEAD" ? "" : found) : answer(404);
  });
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  t.after(() => server.close());
  return { url: `http://127.0.0.1:${server.address().port}/v2/o/r`, blobs, manifests };
}

test("a release that is pushed is what a plan starts from, and equal inputs are not built again", async t => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "ci-plan-"));
  const layout = join(temp.path, "layout"), head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, encoding: "utf8" }).trim();
  mkdirSync(join(layout, "blobs/sha256"), { recursive: true });
  const put = (mediaType, value) => {
    const bytes = Buffer.from(JSON.stringify(value)), sha = createHash("sha256").update(bytes).digest("hex");
    writeFileSync(join(layout, "blobs/sha256", sha), bytes);
    return { mediaType, digest: "sha256:" + sha, size: bytes.length };
  };
  const config = put("application/json", { version: "0.1.0-main.7.gabcdef0", inputs: { ...componentInputs(ROOT), lith: "other" } });
  const manifest = put("application/vnd.oci.image.manifest.v1+json", { schemaVersion: 2, mediaType: "application/vnd.oci.image.manifest.v1+json", config, layers: [] });
  writeFileSync(join(layout, "index.json"), JSON.stringify({ schemaVersion: 2, mediaType: "application/vnd.oci.image.index.v1+json",
    manifests: [{ ...manifest, platform: { os: "linux", architecture: "amd64" } }] }));

  const server = await registry(t), outputs = join(temp.path, "outputs"), summary = join(temp.path, "summary");
  const env = { ...process.env, LITH_REGISTRY: server.url, GITHUB_ACTOR: "a", GITHUB_TOKEN: "s", GITHUB_OUTPUT: outputs, GITHUB_STEP_SUMMARY: summary };
  const node = (script, ...args) => promisify(execFile)(process.execPath, [join(ROOT, script), ...args], { cwd: ROOT, env });
  await node("tools/ci/push.mjs", layout, "0.1.0-main.7.gabcdef0"); // a run that ended between its two tags
  await node("tools/ci/push.mjs", layout, "0.1.0-main.7.gabcdef0", "main-" + head);
  await node("tools/ci/push.mjs", layout, "0.0.1", "0.0.2", "0.0.3");
  assert.equal(server.blobs.size, 1);
  assert.match((await node("tools/ci/push.mjs", layout, "main-" + head)).stdout, /is already there/);
  const moved = join(temp.path, "moved");
  mkdirSync(moved);
  writeFileSync(join(moved, "index.json"), JSON.stringify({ ...JSON.parse(readFileSync(join(layout, "index.json"), "utf8")), annotations: { other: "index" } }));
  await assert.rejects(node("tools/ci/push.mjs", moved, "main-" + head), /exists and is sha256:/);
  await node("tools/ci/plan.mjs", head);
  const said = readFileSync(outputs, "utf8");
  assert.match(said, /^previous=0\.1\.0-main\.7\.gabcdef0\nruntime=false\nlith=true\n/);
  assert.match(readFileSync(summary, "utf8"), /builds: lith\./);

  // the release that a changed bootstrap.json names
  const version = "0.1.0-main.7.gabcdef0", pin = { registry: server.url, version, digest: "sha256:" + createHash("sha256").update(server.manifests.get(version)).digest("hex") };
  await checkPin(pin);
  await assert.rejects(checkPin({ ...pin, version: "0.1.0-main.9.gabcdef0" }), /bootstrap\.json names 0\.1\.0-main\.9\.gabcdef0, which cannot be fetched/);
  await assert.rejects(checkPin({ ...pin, digest: config.digest }), /with the digest sha256:.*, but .* has it with sha256:/);
  await assert.rejects(checkPin({ ...pin, version: "0.0.1" }), /what .* has under this name is 0\.1\.0-main\.7\.gabcdef0/);

  // main: other sources are published, the same are not
  const mine = `0.1.0-main.8.g${head.slice(0, 7)}`, plan = async () => { writeFileSync(outputs, ""); await node("tools/ci/plan.mjs", "--main", head, "8"); return readFileSync(outputs, "utf8"); };
  assert.equal(await plan(), `build=true\nprevious=0.1.0-main.7.gabcdef0\nversion=${mine}\nfits=${mine}\n`);
  const same = put("application/json", { version: "0.1.0-main.7.gabcdef0", inputs: componentInputs(ROOT) }), blob = d => readFileSync(join(layout, "blobs/sha256", d.digest.slice(7)));
  const now = put("application/vnd.oci.image.manifest.v1+json", { schemaVersion: 2, config: same, layers: [] });
  server.blobs.set(same.digest, blob(same));
  server.manifests.set(now.digest, blob(now)).set("main-" + head, Buffer.from(JSON.stringify({ manifests: [{ ...now, platform: { os: "linux", architecture: "amd64" } }] })));
  assert.equal(await plan(), `build=false\nprevious=0.1.0-main.7.gabcdef0\nversion=${mine}\nfits=0.1.0-main.7.gabcdef0\n`);
  assert.match(readFileSync(summary, "utf8"), /No toolchain is published: 0\.1\.0-main\.7\.gabcdef0 was made of the same sources/);
});

test("the summary names what the verdict on the build leaves out", () => {
  const files = (id, ...names) => step(id, { files: names });
  assert.deepEqual(leftOut([files("compiler/fe", "a", "b", "c"), files("std/node", "d", "e"), step("std/corpus"), step("rust/rt", { run: false })], [files("compiler/fe", "a"), step("std/corpus", { run: false })]),
    ["compiler/fe: 2 of 3 files", "std/node: all 2 files", "std/corpus"]);
  assert.deepEqual(leftOut([files("compiler/fe", "a")], [files("compiler/fe", "a")]), []);
});

test("the list of a base is taken from a push run of main alone", () => {
  const own = { id: 1, head_branch: "main", repository_id: 7, head_repository_id: 7 }, main = { event: "push", head_branch: "main", path: ".github/workflows/main.yml" };
  const find = (artifact, run = {}) => runWith("built-x", path => path.startsWith("actions/artifacts?name=built-x&") ? { artifacts: artifact ? [{ expired: false, ...artifact }] : [] } : { ...main, ...run });
  assert.equal(find({ workflow_run: own }), 1);
  assert.equal(find(), undefined);
  assert.equal(find({ workflow_run: own, expired: true }), undefined);
  assert.equal(find({ workflow_run: { ...own, head_branch: "topic" } }), undefined);
  assert.equal(find({ workflow_run: { ...own, head_repository_id: 8 } }), undefined); // the main of a fork
  assert.equal(find({ workflow_run: own }, { event: "pull_request" }), undefined);
  assert.equal(find({ workflow_run: own }, { path: ".github/workflows/pr.yml" }), undefined);
});

test("two lists of the same runtime are compared in all their parts", () => {
  const list = { inputs: "i", files: { a: "1", b: "2" }, licenses: { s: "l" }, manifest: { shards: {} }, abi: [] };
  assert.deepEqual(differences(list, structuredClone(list)), []);
  assert.deepEqual(differences(list, { ...list, files: { a: "1", b: "3", c: "4" }, licenses: { s: "m" } }), ["b", "c", "licenses"]);
});

test("on a Mac the job with the release corpus is asked for last", () => {
  const steps = ["compiler/corpus-release", "compiler/e2e", "compiler/fuzz-mir"].map(id => ({ id, run: true }));
  const times = { "compiler/corpus-release": 9000, "compiler/e2e": 9000, "compiler/fuzz-mir": 9000 };
  const order = platform => jobsOf(steps, { platform, times }).jobs.map(({ runs }) => runs[0].id);
  assert.equal(order("macos-arm64").at(-1), "compiler/corpus-release");
  assert.notEqual(order("linux-x64").at(-1), "compiler/corpus-release");
});
