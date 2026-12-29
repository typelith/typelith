// Isolated process so the parent can serve the WebSocket peer while
// the corpus reference transpiles and executes a probe synchronously.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { discoverCases } from "../../../tools/corpus/cases.mjs";
import { nodeRun } from "../../../tools/corpus/reference.mjs";
import { withReferenceNodeOptions } from "../../../tools/corpus/ref-node-options.mjs";
import * as shims from "../../../tools/corpus/shims.mjs";

const dir = resolve(process.argv[2]);
const cases = discoverCases(dir);
if (cases.length !== 1) throw Error("expected one staged WPT probe");
const [c] = cases;
const r = withReferenceNodeOptions(() => nodeRun(c, shims, dir, dir));
if (r.skip || r.signal || r.code !== 0) throw Error(r.skip ?? String(r.signal ?? r.code));
if (!r.stdout.length || !r.stdout.equals(readFileSync(c.file.replace(/\.tsx?$/, ".expected")))) {
  throw Error("Node reference mismatch: " + r.stdout.toString("utf8").slice(0, 200));
}
