// Re-export the overload set and the key separately through 1–5 barrels.
import { launch, options } from "../dfz/launch.mjs";

export function graph(seed) {
  const depth = 1 + seed % 5;
  const guard = ["isLeft(x)", "!(!isLeft(x))", 'typeof x === "string" && isLeft(x)', 'x === "a" || isLeft(x)'][seed % 4];
  const files = { "leaf.ts": `export class Pair {
  static kind = "pair";
  left = ${seed};
  right = ${seed + 1};
}
export const key = "${seed % 2 ? "left" : "right"}";
function isLeft(x: string): x is "a" { return x === "a"; }
export function pick(x: "a"): number;
export function pick(x: "b"): string;
export function pick(x: string): string | number {
  if (${guard}) return new Pair()[key];
  switch (x) { case "b": return Pair.kind; default: throw new Error(x); }
}
console.log("leaf");` };
  let prev = "leaf";
  for (let i = 0; i < depth; i++) {
    files[`b${i}.ts`] = `export * from "./${prev}.js";
export { pick as select${i} } from "./${prev}.js";
console.log("barrel", ${i});`;
    prev = "b" + i;
  }
  files["main.ts"] = `import { Pair, key, select${depth - 1} as choose } from "./${prev}.js";
console.log(choose("a") + 2, choose("b").length);
console.log(new Pair()[key], Pair.kind);`;
  return { sequence: [files], modes: ["dev", "release", "release-cold"],
    node: src => Object.fromEntries(Object.entries(src).map(([name, s]) => [name, s.replaceAll('.js"', '.ts"')])) };
}

if (import.meta.main) await launch(options(), graph);
