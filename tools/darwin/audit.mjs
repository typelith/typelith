import { audit } from "./shards.mjs";
import { coreReasons } from "./privacy.mjs";
import { darwinTarget } from "../../packages/compiler/src/driver/packaging/mobile.ts";

const [rust, ...files] = process.argv.slice(2);
const target = darwinTarget(rust);
if (!target || !files.length) throw Error("audit.mjs <Rust triple> <archive or executable> ...");
for (const file of files) audit(file, target, coreReasons);
