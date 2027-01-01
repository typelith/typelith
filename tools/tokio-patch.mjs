#!/usr/bin/env node
// The patch of Tokio that `lith init --rust` applies: share/lith/tokio-<version>.patch.
//
//   node tools/tokio-patch.mjs unpack <new directory>   the crate of crates.io with the patch, tests included, to work on
//   node tools/tokio-patch.mjs save <directory>         writes the changes in it back into the patch
//   node tools/tokio-patch.mjs check                    whether the patch fits the crate and is what `save` writes
//
// For another version of Tokio: change TOKIO_VERSION in packages/compiler/src/driver/commands/rust.ts, rename the patch, and correct it until
// `unpack` takes it. The interface to the runtime is TokioHost in crates/lith-abi/src/types.rs, with a version that goes up when it changes.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import "../packages/host-node/src/ts-loader.mjs";

const { stockTokio, TOKIO_VERSION } = await import("../packages/compiler/src/driver/commands/rust.ts");
const { createNodeCliHost } = await import("../packages/host-node/src/cli-host.mjs");
const { applyDiff } = await import("../packages/compiler/src/util/unified-diff.ts");
const file = resolve(import.meta.dirname, `../share/lith/tokio-${TOKIO_VERSION}.patch`);

const stock = await stockTokio(createNodeCliHost(), process.cwd());

function unpack(where) {
  cpSync(stock, where, { recursive: true });
  for (const [path, text] of applyDiff(readFileSync(file, "utf8"), path => readFileSync(join(where, path), "utf8"))) {
    mkdirSync(dirname(join(where, path)), { recursive: true });
    writeFileSync(join(where, path), text);
  }
}

/** The patch that makes `where` of the crate, under the introduction of the present one. */
function diff(where) {
  using temp = mkdtempDisposableSync(join(tmpdir(), "tokio-patch-"));
  cpSync(stock, join(temp.path, "a"), { recursive: true });
  cpSync(where, join(temp.path, "b"), { recursive: true, filter: path => !["target", "Cargo.lock", ".git"].includes(path.slice(where.length).replace(/^[\\/]/, "")) });
  const { stdout, stderr, status } = spawnSync("git", ["diff", "--no-index", "--no-renames", "--no-color", "--no-ext-diff", "--unified=3", "a", "b"], { cwd: temp.path, encoding: "utf8", maxBuffer: 64 << 20 });
  if (status > 1) throw Error(stderr);
  const files = stdout.split(/^diff --git .*\n/m).slice(1).map(text => text.slice(text.indexOf("--- ")).replace(/^--- a\/a\//, "--- a/").replace(/^\+\+\+ b\/b\//m, "+++ b/"))
    .filter(text => !text.startsWith("--- a/Cargo.lock\n"));
  return readFileSync(file, "utf8").split("\n--- ")[0] + "\n" + files.join("");
}

const [command, where] = process.argv.slice(2);
if (command === "unpack" && where && !existsSync(where)) unpack(where);
else if (command === "save" && where && existsSync(where)) writeFileSync(file, diff(where));
else if (command === "check") {
  using temp = mkdtempDisposableSync(join(tmpdir(), "tokio-patch-"));
  const dir = join(temp.path, "tokio");
  unpack(dir);
  if (diff(dir) !== readFileSync(file, "utf8")) throw Error(file + " is not what `save` writes: unpack it and save it");
} else {
  console.error("node tools/tokio-patch.mjs unpack <new directory> | save <directory> | check");
  process.exit(2);
}
