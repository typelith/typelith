// Static-subset probes: `lith check` of the native compiler, with HIR verification. Crashes never count as rejection.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { locateLith, lithCheck } from "../corpus/lith.mjs";
import { pooled } from "../corpus/program.mjs";
import { root, out } from "./sources.mjs";

export async function subset(filter) {
  const probes = JSON.parse(readFileSync(join(root, "tests/ext/test262/subset.json")));
  const cases = Object.entries(probes).map(([name, body]) => ["subset/" + name, body]).filter(filter);
  if (!cases.length) return [];
  const lith = locateLith();
  if (lith.problem !== undefined) throw Error(lith.problem);
  const dir = mkdtempSync(join(out, "subset-"));
  try {
    writeFileSync(join(dir, "package.json"), '{"name":"probe"}\n');
    const files = cases.map(([, body], i) => {
      const file = join(dir, i + ".ts");
      writeFileSync(file, body);
      return file;
    });
    const results = await pooled(files, 1, file => lithCheck(lith, file));
    return results.map((r, i) => {
      const rejected = r.outcome === "rejected" && r.diags.some(d => /^TSS?\d+$/.test(d.code));
      return { id: cases[i][0], category: rejected ? "pass" :
        r.outcome === "ok" ? "missing-subset-rejection" : "frontend-error", code: JSON.stringify(r) };
    });
  } finally { rmSync(dir, { recursive: true }); }
}
