import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

// Legacy suites build one temporary project per TSX. Single-program examples
// carry their own macro package and tsconfig, including theme or DB resolution.
export function* traceSuites() {
  const examples = resolve(import.meta.dirname, "../../examples"), traces = resolve(import.meta.dirname, "../lapis/traces");
  for (const [name, dir] of [["lapis-trace", "core"], ["lapis-trace-theme", "theme"], ["lapis-trace-i18n", "i18n"]]) {
    const suite = join(traces, dir);
    for (const entry of readdirSync(suite).filter(file => file.endsWith(".tsx")).sort()) {
      yield { name, suite, entry };
    }
  }
  for (const name of ["lapis-motion", "db-lapis"]) {
    const suite = join(examples, name);
    const { cases } = JSON.parse(readFileSync(join(suite, "suite.json"), "utf8"));
    if (cases.length !== 1) throw new Error(`${name} requires a single entry`);
    yield { name, suite, entry: cases[0], project: join(suite, "tsconfig.json") };
  }
  // Probes of the host contract. They throw on a wrong answer; the transcript shows that they reached the end.
  const probes = import.meta.dirname;
  for (const [entry, project] of [["cancel.tsx", "cancel"], ["environment.tsx", "environment"], ["refresh-state.tsx", "refresh"], ["segments.ts", "segments"]]) {
    yield { name: "lapis-probe", suite: probes, entry, project: join(probes, `tsconfig.${project}.json`) };
  }
}
