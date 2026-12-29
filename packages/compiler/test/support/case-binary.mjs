// Many small programs in one executable. Each case is a module that exports `run()`; argv[2] names the case and every
// test runs it in a process of its own, so exit codes, signals, stdout and stderr stay per case.
//
// Programs whose subject is startup order, reachability, link size or a whole-program release fact do not belong here:
// the other cases are part of the same program.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after } from "node:test";
import { BuildTimeout, buildProgram, runProgram } from "./build-program.mjs";

const baseTsconfig = resolve(import.meta.dirname, "../../../tsconfig/tsconfig.json");

function mainOf(names) {
  return `import { argv } from "lith:process";\n${names.map((name, i) => `import { run as run${i} } from "./${name}/main.js";\n`).join("")}` +
    `switch (argv[2]) {\n${names.map((name, i) => `  case ${JSON.stringify(name)}: run${i}(); break;\n`).join("")}  case undefined: break;\n  default: throw new Error("unknown case " + argv[2]);\n}\n`;
}

/**
 * `cases`: name → source of its main.ts, or { file: source } with a main.ts. `args`: extra `lith build` arguments.
 * `packageJson`: package.json of the program; `lib`: its `lib` list in place of the default one. Returns { exe(name), run(name, options), node(name, options) }.
 *
 * A compile error or a crash while the modules initialize would turn every case red. When the shared program does not
 * build, or does not start, each case is built alone, so only the guilty one fails; if none does, the file still fails.
 */
export function caseBinary(cases, { args = [], packageJson, lib } = {}) {
  const root = mkdtempSync(join(tmpdir(), "lith-cases-"));
  const names = Object.keys(cases);
  const alone = new Map();
  let shared, sharedError;
  if (packageJson !== undefined) writeFileSync(join(root, "package.json"), JSON.stringify(packageJson));
  if (lib !== undefined) writeFileSync(join(root, "tsconfig.json"), JSON.stringify({ extends: baseTsconfig, compilerOptions: { lib } }));
  for (const [name, source] of Object.entries(cases)) {
    mkdirSync(join(root, name));
    for (const [file, text] of Object.entries(typeof source === "string" ? { "main.ts": source } : source)) writeFileSync(join(root, name, file), text);
    writeFileSync(join(root, name, "node.ts"), 'import { run } from "./main.ts";\nrun();\n');
  }
  // the shared program failed: every case still has to fail or pass alone, also one that no test asked for
  after(() => {
    try {
      // a case that failed alone is red already: nothing more to find out
      if (sharedError === undefined || [...alone.values()].some((built) => built.error)) return;
      for (const name of names) exe(name);
      throw sharedError;
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  function build(label, members) {
    const main = join(root, `${label}.ts`), exe = join(root, `${label}.out`);
    writeFileSync(main, mainOf(members));
    buildProgram([main, "-o", exe, ...args], { cwd: root });
    runProgram(exe, [], { stdio: "pipe" });
    return exe;
  }

  function exe(name) {
    if (!names.includes(name)) throw new Error(`no case ${name}`);
    if (shared === undefined && sharedError === undefined) {
      try { shared = build("all", names); } catch (error) { sharedError = error; }
    }
    if (shared !== undefined) return shared;
    if (sharedError instanceof BuildTimeout) throw sharedError; // each case alone would wait as long again
    if (!alone.has(name)) {
      try { alone.set(name, { exe: build(`only-${name}`, [name]) }); } catch (error) { alone.set(name, { error }); }
    }
    const built = alone.get(name);
    if (built.error) throw built.error;
    return built.exe;
  }

  return {
    exe,
    /** stdout; a non-zero exit or a signal throws with the case's stderr. */
    run: (name, options) => runProgram(exe(name), [name], options),
    /** { status, signal, stdout, stderr } */
    spawn: (name, options) => spawnSync(exe(name), [name], { encoding: "utf8", timeout: 60000, ...options }),
    /** The same case under Node: the oracle. */
    node: (name, options) => runProgram(process.execPath, ["--no-warnings", join(root, name, "node.ts")], options),
  };
}

/**
 * The same for programs whose subject is module-level code (globals, temporal dead zones, top-level functions): each case is a
 * module that runs as it is imported, one after the other, in one process. A line before each names it, and `output(name)` is
 * what the case printed. Asynchronous output belongs to the last case, so at most the last one may have any.
 *
 * When the shared program does not build, exits non-zero or stops early, each case is built and run alone.
 */
export function caseModules(cases, { args = [] } = {}) {
  const root = mkdtempSync(join(tmpdir(), "lith-modules-"));
  after(() => {
    try {
      // a case that failed alone is red already: nothing more to find out
      if (sharedError === undefined || [...alone.values()].some((built) => built.error)) return;
      for (const name of names) module.output(name);
      throw sharedError;
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  const names = Object.keys(cases);
  const alone = new Map();
  let shared, sharedError;
  names.forEach((name, i) => {
    mkdirSync(join(root, `case${i}`));
    writeFileSync(join(root, `case${i}`, "main.ts"), cases[name]);
    writeFileSync(join(root, `case${i}`, "name.ts"), `console.log(${JSON.stringify(`#### case ${i}`)});\n`);
  });

  function run(label, members) {
    const main = join(root, `${label}.ts`), exe = join(root, `${label}.out`);
    writeFileSync(main, members.map((i) => `import "./case${i}/name.js";\nimport "./case${i}/main.js";\n`).join(""));
    buildProgram([main, "-o", exe, ...args], { cwd: root });
    const text = runProgram(exe, [], { stdio: "pipe" });
    const parts = text.split(/^#### case (\d+)\n/m);
    const seen = parts.filter((_, i) => i % 2 === 1).map(Number);
    if (parts[0] !== "" || seen.join() !== members.join()) throw new Error(`cases ${members.join()} ran as ${seen.join()}:\n${text.slice(0, 2000)}`);
    return new Map(seen.map((i, at) => [i, parts[2 * at + 2]]));
  }

  const module = {
    output(name) {
      const i = names.indexOf(name);
      if (i < 0) throw new Error(`no case ${name}`);
      if (shared === undefined && sharedError === undefined) {
        try { shared = run("all", names.map((_, at) => at)); } catch (error) { sharedError = error; }
      }
      if (shared !== undefined) return shared.get(i);
      if (sharedError instanceof BuildTimeout) throw sharedError;
      if (!alone.has(i)) {
        try { alone.set(i, { text: run(`only${i}`, [i]).get(i) }); } catch (error) { alone.set(i, { error }); }
      }
      const result = alone.get(i);
      if (result.error) throw result.error;
      return result.text;
    },
  };
  return module;
}

/** A program that ends with `main();` as a case: `run()` calls main instead. Its first own argument follows the case name. */
export function mainAsCase(text) {
  const source = text.replace(/\nmain\(\);\s*$/, "\nexport function run() { main(); }\n").replaceAll("argv[2]", "argv[3]");
  if (!source.includes("export function run()")) throw new Error("the program does not end with main();");
  return source;
}

/** A program of imports and top-level statements as a case: the statements move into `run()`. */
export function bodyAsCase(text) {
  const lines = text.split("\n");
  const isImport = (line) => line.startsWith("import ");
  return `${lines.filter(isImport).join("\n")}\nexport async function run() {\n${lines.filter((line) => !isImport(line)).join("\n")}\n}\n`;
}
