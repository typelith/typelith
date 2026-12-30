// crates.io for ../publish.mjs. It trusts the workflow: rust-lang/crates-io-auth-action gives a token that ends with the job, in CARGO_REGISTRY_TOKEN.
// No code of a dependency runs beside it: what is uploaded was compiled by `pack`.
import { execFileSync } from "node:child_process";
import { mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compareVersions } from "../../../packages/compiler/src/util/version.ts";
import { contents, CRATES, pack, stage } from "../../build/crates.mjs";
import { differences } from "../publish.mjs";
import { bytesOf, get } from "./get.mjs";

export function crates({ index = "https://index.crates.io", files = "https://static.crates.io/crates" } = {}) {
  return {
    title: "crates.io", names: CRATES, unknown: "a person has to publish a first version and set its trusted publisher",
    // The withdrawn ones too: none of them can be published again
    async versions(name) {
      const text = await (await get(`${index}/${name.slice(0, 2)}/${name.slice(2, 4)}/${name}`))?.text();
      const all = text?.trim().split("\n").map(line => JSON.parse(line).vers).sort(compareVersions);
      return all && { newest: all.at(-1), all };
    },
    async published(name, version) {
      const response = await get(`${files}/${name}/${name}-${version}.crate`);
      if (!response) throw Error(`crates.io names ${name} ${version} and does not have its file`);
      using dir = mkdtempDisposableSync(join(tmpdir(), "crate-"));
      writeFileSync(join(dir.path, "crate"), await bytesOf(response));
      return contents(join(dir.path, "crate"));
    },
    pack: (directory, version, { toolchain }) => pack(version, directory, toolchain !== undefined),
    read: contents,
    needs: () => [], // `cargo publish` ends when the index shows the crate
    /** Cargo takes no packed crate, only sources; so they are made again and have to give the crates that were tried. */
    uploader(directory, set) {
      const sources = mkdtempDisposableSync(join(tmpdir(), "crates-"));
      try {
        using again = mkdtempDisposableSync(join(tmpdir(), "crates-"));
        for (const { name, file } of pack(set[0].version, again.path, false)) {
          const other = differences(contents(join(again.path, file)), contents(join(directory, file)));
          if (other.length) throw Error(`${name} is not what was tried: ${other.join(", ")}`);
        }
        stage(sources.path, set[0].version);
      } catch (error) { sources[Symbol.dispose](); throw error; }
      return {
        publish: ({ name }) => execFileSync("cargo", ["publish", "--no-verify", "--allow-dirty", "--package", name], { cwd: sources.path, stdio: "inherit" }),
        [Symbol.dispose]: () => sources[Symbol.dispose](),
      };
    },
  };
}
