import { readFileSync } from "node:fs";
import { compareRun } from "./compare.mjs";
import { deviationFindings } from "./reference.mjs";

export function compareOutputs(c, stdout, node) {
  const check = compareRun(c, readFileSync(c.expectedFile), { code: 0, stdout, stderr: "" });
  if (!check.pass) return check;
  // Only external probes with two exact transcripts can differ from live Node.
  let expectedNode = stdout;
  if (c.external && c.row?.deviation === true && c.expectedFile.endsWith(".dev.expected")) {
    const problems = deviationFindings(c);
    if (problems.length) return { pass: false, detail: problems.join("\n") };
    expectedNode = readFileSync(c.file.replace(/\.tsx?$/, ".expected"));
  }
  return node.equals(expectedNode) ? check : { pass: false, detail: "Node reference mismatch" };
}
