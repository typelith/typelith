// The CLI only exposes --emit hir|ll|obj. Preserve the actual front-end TIR
// wire segments and unoptimized MIR1 for a reduced replay, without another link.
import "../../packages/host-node/src/ts-loader.mjs";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { locateTools } from "./toolchain.mjs";
import { compileProgram } from "./frontend.mjs";
import { InMemoryFrontendCacheStore } from "../../packages/compiler/src/fe/index.ts";
import { nativeReachability } from "../../packages/compiler/src/driver/pipeline.ts";
import { readLiblithManifest } from "../../packages/compiler/src/driver/project/prefix.ts";
import { encodeTreeSeg } from "../../packages/compiler/src/hir/wire/wire.ts";
import { programViewOf } from "../../packages/compiler/src/mir/ir/program-view.ts";
import { lowerModuleMir1 } from "../../packages/compiler/src/mir/pipeline/dev-pipeline.ts";
import { printModule } from "../../packages/compiler/src/mir/ir/print.ts";

export async function saveIR(root, file, dir) {
  mkdirSync(dir);
  const { liblith } = locateTools(root);
  const manifest = readLiblithManifest(new Uint8Array(readFileSync(liblith)));
  const { out, crash, rejected } = await compileProgram({
    file, dir, stdRoot: join(root, "packages/std"),
    cache: new InMemoryFrontendCacheStore(),
    options: { stdClosure: true, nativeReachability: nativeReachability(manifest.nativeFns) },
  });
  if (!out) throw crash ?? Error(JSON.stringify(rejected));
  const index = out.std?.index;
  const view = programViewOf(out.program, index?.lang, out.hirModules, index?.lib, index?.methodValueLang);
  const keys = [];
  for (const [key, seg] of out.hirModules) {
    if (key.startsWith("std:")) continue;
    const path = join(dir, String(keys.length));
    keys.push(key);
    const b = encodeTreeSeg(out.tirModules.get(key));
    writeFileSync(path + ".tsir", new Uint8Array(b.buffer, b.byteOffset, b.byteLength));
    writeFileSync(path + ".mir", printModule(lowerModuleMir1(seg, view)));
  }
  writeFileSync(join(dir, "modules.json"), JSON.stringify(keys));
}
