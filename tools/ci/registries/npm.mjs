// npm for ../publish.mjs. The job that uploads gets no token: it has the permission `id-token: write`, and npm trusts the workflow (../npm-names.mjs).
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { client, DEFAULT_SOURCE } from "../../../packages/compiler/src/host/commands/registry.ts";
import { neededToolchain } from "../../../packages/compiler/src/util/version.ts";
import { packInto, unpack } from "../../build/npm-pack.mjs";
import { npmSet } from "../../build/npm-set.mjs";
import { bytesOf, get } from "./get.mjs";

const ROOT = resolve(import.meta.dirname, "../../..");

/** One hash of what the packages use of a toolchain release, over its platforms. */
async function interfaceOf(version) {
  const source = process.env.LITH_REGISTRY ?? DEFAULT_SOURCE.url, registry = client(), json = async path => JSON.parse(Buffer.from(await registry.download(`${source}/${path}`)).toString("utf8"));
  const platforms = [];
  for (const { digest, platform } of (await json(`manifests/${version}`)).manifests) {
    const { interface: used } = await json("blobs/" + (await json(`manifests/${digest}`)).config.digest);
    if (!used) return undefined; // a release from before there was one
    platforms.push(`${platform.os} ${platform.architecture} ${used}`);
  }
  return createHash("sha256").update(platforms.sort().join("\n")).digest("hex").slice(0, 16);
}

export function npm(url = process.env.NPM_CONFIG_REGISTRY ?? "https://registry.npmjs.org") {
  const packument = async name => (await get(`${url.replace(/\/$/, "")}/${name.replace("/", "%2f")}`))?.json();
  return {
    title: "npm", names: npmSet(ROOT).map(p => p.name), unknown: "a person has to run tools/ci/npm-names.mjs first",
    async versions(name) {
      const known = await packument(name);
      return known && { newest: known["dist-tags"].latest, all: Object.keys(known.versions) };
    },
    async published(name, version) {
      const { tarball, integrity } = (await packument(name)).versions[version].dist, bytes = await bytesOf(await get(tarball)), [algorithm, wanted] = integrity.split(/-(.*)/s);
      if (createHash(algorithm).update(bytes).digest("base64") !== wanted) throw Error(`${tarball} is not what npm says it is`);
      return unpack(bytes);
    },
    /** The toolchain that the packages ask for stays that of the last ones while what they use of it is the same. */
    async pack(directory, version, { last, toolchain }) {
      const { engines, lithInterface } = JSON.parse(last.get("package.json").toString("utf8")), bound = neededToolchain(engines);
      if (toolchain === undefined) return packInto(ROOT, directory, { version, lith: bound ?? "0.0.0", contract: lithInterface });
      const contract = await interfaceOf(toolchain);
      return packInto(ROOT, directory, { version, lith: contract && contract === lithInterface && bound ? bound : toolchain, contract });
    },
    read: path => unpack(readFileSync(path)),
    needs(path) {
      const { dependencies, peerDependencies, optionalDependencies } = JSON.parse(unpack(readFileSync(path)).get("package.json").toString("utf8"));
      return Object.keys({ ...dependencies, ...peerDependencies, ...optionalDependencies });
    },
    uploader: directory => ({
      publish({ name, version, file }) {
        // Without a release there is no better version than the newest of main, and npm wants a tag said for such a version
        const { status, stdout } = spawnSync("npm", ["publish", join(directory, file), "--access", "public", "--tag", "latest", "--ignore-scripts", "--json"], { stdio: ["inherit", "pipe", "inherit"], encoding: "utf8" });
        if (status === 0) return console.log(`+ ${name}@${version}`);
        let code;
        try { ({ code } = JSON.parse(stdout).error); } catch { /* npm ended before it could say one */ }
        // For a version that is there npm has no code when the registry shows it, and otherwise passes on what the registry answers
        throw Object.assign(Error(`npm publish ended with ${status} (${code ?? "no code"})`), { taken: ["E403", "E409"].includes(code) });
      },
      [Symbol.dispose]() {},
    }),
  };
}
