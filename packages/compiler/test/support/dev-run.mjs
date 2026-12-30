// Development helper (not a test): compiles, links and runs one source file and compares with Node.
// node --import ../host-node/src/ts-loader.mjs test/support/dev-run.mjs <file.ts> [--keep <dir>] (always with std)
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildDev } from "./build-dev.mjs";
import { readLiblithManifest, resolveToolchain, rustTriple } from "../../src/driver/project/prefix.ts";
import { createNodeDriverHost } from "../../../host-node/src/driver-host.mjs";
import { openLlvm } from "../../../host-node/src/libllvm.mjs";
import { compileSource } from "./front-end.mjs";
import { checkoutArchive } from "../../../host-node/src/checkout-archive.mjs";
import { compileAllocator } from "../../../host-node/src/allocator.mjs";

const LITH = resolve(new URL("../../../..", import.meta.url).pathname);
const file = process.argv[2];
const keep = process.argv.indexOf("--keep") > 0 ? process.argv[process.argv.indexOf("--keep") + 1] : undefined;
const dirs = [process.env.LITH_LLVM, "/opt/homebrew/opt/llvm@23/bin"].filter(Boolean);
const clang = join(dirs.find((d) => existsSync(join(d, "clang"))), "clang");
const liblith = process.env.LITH_LIBLITH_A ?? checkoutArchive(LITH, rustTriple(process.platform, process.arch));
const work = keep !== undefined ? (mkdirSync(keep, { recursive: true }), keep) : mkdtempSync(join(tmpdir(), "lith-devrun-"));
const llvm = openLlvm();
const manifest = readLiblithManifest(new Uint8Array(readFileSync(liblith)));
const allocator = join(work, "lithalloc.o");
compileAllocator(clang, join(LITH, "crates/lith-runtime/allocator/system.c"), allocator);
const out = await compileSource(readFileSync(file, "utf8"), ({ stdClosure: true }));
const host = createNodeDriverHost();
const toolchain = resolveToolchain(host, llvm.hostTriple(), { liblith, allocator, linker: clang });
const exe = join(work, "prog");
await buildDev({ frontend: out, host, llvm, toolchain, manifest, workDir: join(work, "units"), output: exe });
llvm.close();
const run = spawnSync(exe, [], { encoding: "utf8" });
const expected = spawnSync(process.execPath, ["--no-warnings", file], { encoding: "utf8" });
console.log(`exit ${run.status}${run.signal ? ` signal ${run.signal}` : ""}\n--- got\n${run.stdout}${run.stderr ? `--- stderr\n${run.stderr}` : ""}--- node\n${expected.stdout}`);
console.log(run.stdout === expected.stdout && run.status === 0 ? "MATCH" : "DIFF");
