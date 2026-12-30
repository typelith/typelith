// Test files of which a merge runs a part and the daily run all, or one case under conditions of its own.
import { join } from "node:path";
import { nodeFiles } from "./node.mjs";
import { hostTriple, root } from "./shared.mjs";

// The limit of a file only stops a hang: a whole matrix is one file and takes far longer than a file of a merge (fe-differential:
// 22 minutes on a loaded machine)
const WHOLE = 3 * 60 * 60_000;

export const suites = {
  "lapis/editor-random": ({ tier }) => nodeFiles(["packages/lapis-editor/test/engine.test.mjs"], 1,
    { env: { LAPIS_EDITOR_SEED: String(1 + Date.now() % 2147483646), LAPIS_EDITOR_ROUNDS: tier === "release" ? "2000" : "400" }, pattern: "edited at random" }),
  "runtime/warm-check": () => nodeFiles(["tools/test/inspector-session.test.mjs"], 1,
    { env: { LITH_HOME: join(root, "out/toolchain", hostTriple), LITH_INSPECT_E2E: "1", LITH_WARM_CHECK_CLOCK: "1" }, pattern: "warm check" }),
  // every value, container and way to use it after an alias has replaced it
  "compiler/aliased-values": () => nodeFiles(["packages/compiler/test/e2e-aliased-value.test.mjs"], 1, { env: { ALIASED_FULL: "1" }, limitMs: WHOLE }),
  // every form of every feature alone, in new orders each day; the log prints the seed that replays one
  "compiler/fe-differential": () => nodeFiles(["packages/compiler/test/fe-incremental-differential.test.mjs"], 1,
    { env: { LITH_DIFF_ORDERS: "8", LITH_DIFF_SEED: new Date().toISOString().slice(0, 10).replaceAll("-", "") }, limitMs: WHOLE }),
};
