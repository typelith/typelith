import { readFileSync } from "node:fs";
import { loadAbiManifest } from "../../src/emit/runtime/rt-signature.ts";

export const checkoutAbi = JSON.parse(readFileSync(new URL("../../../../crates/lith-abi/abi.gen.json", import.meta.url), "utf8"));
export const checkoutRtBindings = () => loadAbiManifest(checkoutAbi);
