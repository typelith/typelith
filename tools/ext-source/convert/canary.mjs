// Programs whose result is known, to see that run.mjs reports each kind of failure. The id starts with the category it must get.
//   node tools/ext-source/run.mjs canary                every line of the report has to say what its id says
//   node tools/ext-source/run.mjs canary --sabotage     the same, after the "/" where an id has one
const main = text => ({ "main.ts": text });
const a = 'console.log("a");\n', end = 'console.log("checks 1");\n';
const read = 'import { readFileSync } from "lith:fs";\nimport { env } from "lith:process";\nconsole.log(readFileSync(env["LITH_EXT_INPUT"] ?? "", "utf8"));\n' + end;
const spin = "let n = 0;\nwhile (n >= 0) n = (n + 1) % 1000;\nconsole.log(n);\n";
const programs = [
  { id: "pass/red-other-value", files: main(a + end), broken: main('console.log("b");\n' + end) },
  { id: "pass/green-value-not-printed", files: main('const x = 1;\nconsole.log(typeof x);\n' + end), broken: main('const x = 2;\nconsole.log(typeof x);\n' + end) },
  { id: "pass/crash-instead-of-a-value", files: main('console.log("z");\n' + end), broken: main('throw new Error("x");\n') },
  { id: "mismatch-wrong-vector", files: main(a + end), expected: "b\nchecks 1\n" },
  { id: "mismatch-lost-line", files: main(a + end), expected: "a\nb\nchecks 1\n" },
  { id: "unchecked-fewer-than-the-source", files: main(a + end), checks: 2 },
  { id: "unchecked-no-count", files: main(a) },
  { id: "rejected-any", files: main("const x: any = 1;\nconsole.log(x);\n" + end) },
  { id: "reference-throws", files: main('throw new Error("x");\n') },
  { id: "crash-throws", files: main(a + end + 'throw new Error("x");\n'), expected: "a\nchecks 1\n" },
  { id: "timeout-loop", files: main(spin + end), expected: "0\nchecks 1\n" },
  { id: "inputs", files: main(read), inputs: [{ id: "pass/red", text: "x", checks: 1 }, { id: "mismatch", text: "x", expected: "y\nchecks 1\n", checks: 1 }] },
].map(c => ({ checks: 1, ...c }));
export const convert = () => programs;
export const accounting = () => ({ source: programs.length, converted: programs.length, skipped: {} });
export const sabotage = c => c.inputs ? { text: "broken" } : { files: c.broken ?? c.files };
export function selfTest() {}
