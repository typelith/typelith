// Pushes an OCI layout (build/release-oci.mjs) to the registry under one tag or more, set in the order given. Blobs that the
// registry has are not sent again.
//
//   GITHUB_ACTOR=… GITHUB_TOKEN=… node tools/ci/push.mjs <layout> <tag>…
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_SOURCE } from "../../packages/compiler/src/host/commands/registry.ts";

const [layout, ...tags] = process.argv.slice(2);
const { GITHUB_ACTOR: actor, GITHUB_TOKEN: secret } = process.env;
if (!layout || !tags.length || !tags.every(tag => /^[\w][\w.-]{0,127}$/.test(tag)) || !actor || !secret) throw Error("usage: GITHUB_ACTOR=… GITHUB_TOKEN=… node tools/ci/push.mjs <layout> <tag>…");

const base = new URL(process.env.LITH_REGISTRY ?? DEFAULT_SOURCE.url), repository = base.pathname.slice("/v2/".length);
// the secret goes over https, or to this machine
if (base.protocol !== "https:" && !["127.0.0.1", "localhost"].includes(base.hostname)) throw Error("not over " + base.protocol + "//" + base.host);
const answer = await fetch(`${base.origin}/token?service=${base.host}&scope=repository:${repository}:pull,push`, {
  redirect: "error", headers: { authorization: "Basic " + Buffer.from(actor + ":" + secret).toString("base64") },
});
if (!answer.ok) throw Error("registry token HTTP " + answer.status);
const authorization = "Bearer " + (await answer.json()).token;

/** A request to the registry; the token goes to its origin only. */
async function ask(method, url, expected, { body, type, accept } = {}) {
  const target = new URL(url, base);
  if (target.origin !== base.origin) throw Error("the registry sends the upload to " + target.origin);
  const response = await fetch(target, { method, redirect: "error", body, headers: { authorization, ...(type ? { "content-type": type } : {}), ...(accept ? { accept } : {}) } });
  if (!expected.includes(response.status)) throw Error(`${method} ${target.pathname}: HTTP ${response.status} ${await response.text()}`);
  return response;
}

const blob = digest => readFileSync(join(layout, "blobs/sha256", digest.slice("sha256:".length)));

async function pushBlob(digest) {
  if ((await ask("HEAD", `${base.pathname}/blobs/${digest}`, [200, 404])).status === 200) return;
  const upload = await ask("POST", `${base.pathname}/blobs/uploads/`, [202]);
  const location = new URL(upload.headers.get("location"), base);
  location.searchParams.set("digest", digest);
  await ask("PUT", location, [201], { body: blob(digest), type: "application/octet-stream" });
  console.log("pushed", digest);
}

const index = readFileSync(join(layout, "index.json")), sha = bytes => "sha256:" + createHash("sha256").update(bytes).digest("hex");

// A tag is what others have installed and pinned: it is never moved
const missing = [];
for (const tag of tags) {
  const there = await ask("GET", `${base.pathname}/manifests/${tag}`, [200, 404], { accept: JSON.parse(index).mediaType }), name = `${base.host}/${repository}:${tag}`;
  if (there.status === 404) { missing.push(tag); continue; }
  const has = sha(Buffer.from(await there.arrayBuffer()));
  if (has !== sha(index)) throw Error(`${name} exists and is ${has}, not ${sha(index)}`);
  console.log(`${name} ${has} is already there`);
}
if (!missing.length) process.exit(0);

for (const entry of JSON.parse(index).manifests) {
  const bytes = blob(entry.digest), manifest = JSON.parse(bytes);
  for (const { digest } of [manifest.config, ...manifest.layers]) await pushBlob(digest);
  await ask("PUT", `${base.pathname}/manifests/${entry.digest}`, [201], { body: bytes, type: manifest.mediaType });
}
for (const tag of missing) {
  await ask("PUT", `${base.pathname}/manifests/${tag}`, [201], { body: index, type: JSON.parse(index).mediaType });
  console.log(`${base.host}/${repository}:${tag} ${sha(index)}`);
}
