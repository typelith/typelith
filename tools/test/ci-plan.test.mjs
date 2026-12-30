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
import { leftOut, matrixOf } from "../ci/plan.mjs";
import { stale } from "../ci/prune.mjs";
import { differences, runWith } from "../ci/verdict.mjs";
import { suiteById } from "../gates/catalogue.mjs";

const step = (ids, run = true) => ({ ids, run });

test("a sharded suite has a job for each shard, the other steps of an area share one, and what cannot run is named", () => {
  const { jobs, notRun } = matrixOf([step(["check/tsc"]), step(["build/lith"]), step(["compiler/checker-module"]), step(["compiler/ir-spine"]), step(["compiler/u8-hot"]), step(["compiler/instructions"]),
    step(["compiler/e2e", "std/node", "packages/platform"]), step(["rust/rt"], false)]);
  const e2e = suiteById("compiler/e2e").shards;
  assert.deepEqual(jobs.map(job => job.name), ["compiler/checker-module", ...Array.from({ length: e2e }, (_, i) => `compiler/e2e ${i + 1}/${e2e}`), "std/node", "compiler"]);
  assert.equal(jobs.at(-1).ids, "compiler/ir-spine compiler/u8-hot");
  assert.deepEqual(notRun, ["compiler/instructions: no counters here", "packages/platform: in the daily run only"]);
  const daily = matrixOf([step(["packages/platform"])], { together: false });
  assert.deepEqual(daily.jobs.map(job => job.name), ["packages/platform 1/2", "packages/platform 2/2"]);
  assert.deepEqual(daily.notRun, []);
});

test("a suite that needs the toolchain waits for it, and the longest jobs come first", () => {
  const { jobs } = matrixOf([step(["lean/proofs", "lean/types"]), step(["rust/rt", "std/node", "compiler/fe", "tools/node"])], { times: { "std/node": 300, "compiler/fe": 100, rust: 500, lean: 50 } });
  assert.deepEqual(jobs.map(job => [job.name, job.built]), [["tools/node", true], ["lean built", true], ["rust", false], ["std/node", true], ["compiler/fe 1/2", true], ["compiler/fe 2/2", true], ["lean", false]]);
});

test("a platform with few machines splits less, and shares a job among what is not split", () => {
  const ids = ["rust/rt", "rust/loom", "compiler/e2e", "compiler/fe", "compiler/backend", "compiler/inspector", "compiler/ir-spine", "std/node", "tools/node"];
  const { jobs } = matrixOf([step(ids)], { together: false, few: true });
  assert.deepEqual(jobs.map(job => job.name), ["compiler/e2e 1/2", "compiler/e2e 2/2", "other", "compiler"]);
  assert.deepEqual(jobs.flatMap(job => job.shard ? [job.ids] : job.ids.split(" ")).toSorted(), [...ids, "compiler/e2e"].toSorted());
});

test("a shared job that is recorded to be long is two", () => {
  const ids = ["compiler/backend", "compiler/inspector", "compiler/ir-spine", "compiler/u8-hot"];
  const times = { "compiler/backend": 1000, "compiler/inspector": 1900, "compiler/ir-spine": 900 };
  const { jobs } = matrixOf([step(ids)], { together: false, few: true, times });
  assert.deepEqual(jobs.map(job => [job.name, job.ids]), [["compiler 1/2", "compiler/inspector compiler/u8-hot"], ["compiler 2/2", "compiler/backend compiler/ir-spine"]]);
});

test("only the jobs with a suite that needs Lean install it", () => {
  const { jobs } = matrixOf([step(["lean/proofs"]), step(["rust/rt"])]);
  assert.deepEqual(jobs.map(job => [job.name, job.lean]), [["lean", true], ["rust", false]]);
  const shared = matrixOf([step(["compiler/checker-module", "compiler/ir-spine", "compiler/inspector"])], { few: true }).jobs;
  assert.deepEqual(shared.map(job => job.needs), [["checker-cache", "inspect-runtime", "lith", "llvm", "runtime"]]);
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

  // main: other sources are published, the same are not
  const mine = `0.1.0-main.8.g${head.slice(0, 7)}`, plan = async () => { writeFileSync(outputs, ""); await node("tools/ci/plan.mjs", "--main", head, "8"); return readFileSync(outputs, "utf8"); };
  const warm = `warm=${JSON.stringify({ include: ["lapis/node", "compiler/corpus-dev"].flatMap(id => matrixOf([step([id])]).jobs) })}\n`;
  assert.equal(await plan(), `build=true\nprevious=0.1.0-main.7.gabcdef0\nversion=${mine}\nfits=${mine}\n${warm}`);
  assert.ok(warm.includes('"name":"compiler/corpus-dev 1/4"'));
  const same = put("application/json", { version: "0.1.0-main.7.gabcdef0", inputs: componentInputs(ROOT) }), blob = d => readFileSync(join(layout, "blobs/sha256", d.digest.slice(7)));
  const now = put("application/vnd.oci.image.manifest.v1+json", { schemaVersion: 2, config: same, layers: [] });
  server.blobs.set(same.digest, blob(same));
  server.manifests.set(now.digest, blob(now)).set("main-" + head, Buffer.from(JSON.stringify({ manifests: [{ ...now, platform: { os: "linux", architecture: "amd64" } }] })));
  assert.equal(await plan(), `build=false\nprevious=0.1.0-main.7.gabcdef0\nversion=${mine}\nfits=0.1.0-main.7.gabcdef0\n${warm}`);
  assert.match(readFileSync(summary, "utf8"), /No toolchain is published: 0\.1\.0-main\.7\.gabcdef0 was made of the same sources/);
});

test("a whole tier has a job for each suite, and leaves to other platforms what the catalogue does", () => {
  const steps = [step(["check/tsc"]), step(["build/lith"]), step(["compiler/checker-module", "compiler/ir-spine"]), step(["lean/proofs"]), step(["product/linux-real"])];
  const { jobs, notRun } = matrixOf(steps, { platform: "macos-arm64", together: false });
  assert.deepEqual(jobs.map(job => job.name), ["compiler/checker-module", "compiler/ir-spine", "check"]);
  assert.deepEqual(notRun, ["lean/proofs: not on macos-arm64", "product/linux-real: not on macos-arm64"]);
});

test("only old builds of main are deleted, and never the newest five", () => {
  const now = Date.parse("2027-03-01T00:00:00Z"), main = n => "main-" + String(n).repeat(40);
  const version = (id, days, ...tags) => ({ id, created_at: new Date(now - days * 86_400_000).toISOString(), metadata: { container: { tags } } });
  const builds = [1, 2, 3, 4, 5, 6, 7].map(n => version(n, n * 20, main(n)));
  const others = [version(8, 400, "0.1.0"), version(9, 400, main(9), "0.2.0"), version(10, 400)];
  // 1 to 5 are the newest five, whatever their age
  assert.deepEqual(stale([...others, ...builds], now).map(v => v.id), [6, 7]);
  assert.deepEqual(stale(builds.slice(0, 5), now), []);
});

test("a suite has as many jobs as its files in scope need", () => {
  const { jobs } = matrixOf([{ ids: ["compiler/e2e", "compiler/driver"], run: true, shards: { "compiler/e2e": 1, "compiler/driver": 2 } }]);
  assert.deepEqual(jobs.map(job => job.name), ["compiler/e2e", "compiler/driver 1/2", "compiler/driver 2/2"]);
});

test("the summary names what the verdict on the build leaves out", () => {
  const files = own => ({ ids: ["compiler/fe", "std/node"], run: true, files: { "compiler/fe": own, "std/node": [4, 4] } });
  assert.deepEqual(leftOut([files([9, 9]), step(["std/corpus"]), step(["rust/rt"], false)], [{ ...files([2, 9]), ids: ["compiler/fe"] }, step(["std/corpus"], false)]),
    ["compiler/fe: 7 of 9 files", "std/node: all 4 files", "std/corpus"]);
  assert.deepEqual(leftOut([files([9, 9])], [files([9, 9])]), []);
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

test("a suite that runs programs with lith waits for the build", () => {
  const { jobs } = matrixOf([step(["lean/proofs"]), step(["lean/types"]), step(["lean/admission"])]);
  assert.deepEqual(jobs.map(job => [job.name, job.ids, job.built]), [["lean", "lean/proofs", false], ["lean built", "lean/types lean/admission", true]]);
});
