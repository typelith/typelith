// What a newcomer does first with an installed toolchain: `lith init`, build, run. The prefix is a copy outside the checkout, packages are
// copies of what each one ships ("files"), and no variable points back here: whatever the toolchain or a macro looks up from its own
// place has to be found there.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { launch } from "../../../tools/inspector/inspect-harness.mjs";
import { openSocket } from "../../../tools/inspector/inspector-client.mjs";
import { nativeLith } from "../../../tools/lib/native-lith.mjs";
import { madeAnew } from "./support/hir-cache.mjs";

const packages = resolve(import.meta.dirname, "../..");

/** As a registry would put it there: package.json and what "files" names. */
function install(source, nodeModules) {
  const manifest = JSON.parse(readFileSync(join(source, "package.json"), "utf8"));
  const target = join(nodeModules, manifest.name);
  mkdirSync(target, { recursive: true });
  for (const entry of ["package.json", ...manifest.files]) {
    if (existsSync(join(source, entry))) cpSync(join(source, entry), join(target, entry), { recursive: true, dereference: true });
  }
  return target;
}

/** An installed toolchain and an empty directory `app`, both outside the checkout: { app, root, env, run, lith }. */
function installed(t) {
  const source = dirname(dirname(nativeLith()));
  const root = realpathSync(mkdtempSync(join(tmpdir(), "lith-installed-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const prefix = join(root, "prefix");
  cpSync(source, prefix, { recursive: true, dereference: true });
  const app = join(root, "app");
  mkdirSync(app);
  const env = { PATH: process.env.PATH, HOME: join(root, "home"), LITH_CACHE_DIR: join(root, "cache"),
    LITH_MAX_JOBS: process.env.LITH_MAX_JOBS ?? "4", LITH_TIMING: "1" };
  function run(command, args, extra = {}) {
    const result = spawnSync(command, args, { cwd: app, env: { ...env, ...extra }, encoding: "utf8", maxBuffer: 64 << 20 });
    assert.equal(result.status, 0, `${command} ${args.join(" ")}\n${result.error ?? ""}\n${result.stdout}\n${result.stderr}`);
    return result;
  }
  return { app, root, env, run, lith: join(prefix, "bin", process.platform === "win32" ? "lith.exe" : "lith") };
}

test("a new project of an installed toolchain runs without a package, and the editor knows the library", t => {
  const { app, run, lith } = installed(t);
  run(lith, ["init", "."]);
  assert.equal(run(lith, ["run"]).stdout, "Hello, Lith!\n");
  assert.match(run(lith, ["--version"]).stdout, /^lith \(checkout\) \S+\n$/);
  writeFileSync(join(app, "src/main.ts"), 'import { readFileSync } from "lith:fs";\nconsole.log(readFileSync("package.json").length > 0, new URL("http://a/b").pathname);\n');
  // A clone does not have the file for the editor
  rmSync(join(app, ".lith"), { recursive: true });
  assert.equal(run(lith, ["run"]).stdout, "true /b\n");
  const tsc = () => run(process.execPath, [join(packages, "../node_modules/typescript7/bin/tsc"), "-p", "."]);
  tsc();
  writeFileSync(join(app, "src/main.ts"), "document;\n");
  assert.throws(tsc, /Cannot find name 'document'/, "not the library of a browser");
});

test("a program of an installed toolchain stops at a breakpoint", { timeout: 300_000 }, async t => {
  const { app, env, lith } = installed(t);
  const main = join(app, "main.ts");
  writeFileSync(join(app, "package.json"), '{ "name": "app", "type": "module" }\n');
  writeFileSync(main, "function twice(n: number): number {\n  return n * 2;\n}\nconsole.log(twice(21));\n");
  const child = await launch(t, main, [lith], env), packets = [];
  const ws = await openSocket(child.url, t.signal, packet => packets.push(packet));
  t.after(() => ws.close());
  let id = 0;
  const call = async (method, params = {}) => {
    const asked = ++id;
    ws.send(JSON.stringify({ id: asked, method, params }));
    const reply = await child.until(() => packets.find(p => p.id === asked));
    assert.equal(reply.error, undefined, method);
    return reply.result;
  };
  await call("Runtime.enable");
  await call("Debugger.enable");
  await call("Debugger.setBreakpointByUrl", { url: pathToFileURL(main).href, lineNumber: 1 });
  await call("Runtime.runIfWaitingForDebugger");
  const { params } = await child.until(() => packets.find(p => p.method === "Debugger.paused"));
  const { callFrameId, functionName } = params.callFrames[0];
  assert.equal(functionName, "twice");
  assert.equal((await call("Debugger.evaluateOnCallFrame", { callFrameId, expression: "n + 1" })).result.value, 22);
  await call("Debugger.resume");
  assert.deepEqual([(await child.exit)[0], child.stdout()], [0, "42\n"]);
});

function lapisProject(t) {
  const project = installed(t);
  const { app, run, lith } = project;
  const nodeModules = join(app, "node_modules");
  for (const name of ["bindgen-runtime", "lapis", "lapis-kit", "lapis-primitives"]) install(join(packages, name), nodeModules);
  const compiler = install(join(packages, "lapis-compiler"), nodeModules);

  run(lith, ["init", ".", "--template", "lapis"]);
  return { ...project, compiler };
}

test("one Button adds less than 2 MiB to a Text program", t => {
  const { app, run, lith } = lapisProject(t);
  const size = (component, pkg) => {
    writeFileSync(join(app, "src/main.tsx"), `import { Window } from "@lapisui/core";
import { ${component} } from "@lapisui/${pkg}";
const win = Window.open(() => <${component}>Hello</${component}>, { width: 480, height: 320 });
await win.closed;\n`);
    const output = join(app, "program");
    run(lith, ["build", "src/main.tsx", "--release", "-o", output]);
    return statSync(output).size;
  };
  const text = size("Text", "core"), button = size("Button", "kit");
  assert.ok(button - text < 2 * 1024 * 1024, `Text ${text} bytes, Button ${button} bytes`);
});

test("an installed toolchain builds and runs the lapis template outside the checkout", t => {
  const { app, root, run, lith, compiler } = lapisProject(t);
  assert.doesNotMatch(run(lith, ["check"]).stderr, /: warning /, "nor a word about the packages it uses");

  // the template waits for the user to close the window: close it after the first frame instead
  const main = join(app, "src/main.tsx");
  const template = readFileSync(main, "utf8");
  assert.ok(template.includes("await win.closed;"), template);
  writeFileSync(main, template.replace("await win.closed;", 'await win.opened;\nwin.close();\nawait win.closed;\nconsole.log("ran", words(), typeof Mono);')
    + 'import { words } from "./words.js";\nimport { Mono } from "./mono.js";\n');
  writeFileSync(join(app, "src/words.ts"), 'export const words = (): string => "words";\n');
  writeFileSync(join(app, "src/mono.tsx"), 'import { Text } from "@lapisui/core";\nexport const Mono = () => <Text class="font-mono">mono</Text>;\n');

  const output = join(app, "program");
  for (const profile of ["--dev", "--release"]) {
    run(lith, ["build", "src/main.tsx", profile, "-o", output]);
    assert.equal(run(output, [], { LITH_UI_WINDOW: "0", LITH_UI_RENDERER: "reference" }).stdout, "ran words function\n", profile);
  }

  // A data file of a macro package is an input: once it changed, the program has the new content. The modules that use macros are made anew,
  // and those that use none are kept. The marks go into the font table: the macros write it into a program that
  // has mono text, without the comment lines.
  const data = join(compiler, "data/lith-mono.txt");
  const build = profile => madeAnew(join(root, "cache"), () => run(lith, ["build", "src/main.tsx", profile, "-o", output]));
  assert.deepEqual(build("--dev"), [], "an unchanged project reuses its modules");
  for (const profile of ["--dev", "--release"]) {
    const mark = `changedFor${profile.slice(2)}`;
    appendFileSync(data, mark + "\n");
    const made = build(profile);
    assert.ok(readFileSync(output).includes(mark), `${profile}: the program has the old data`);
    for (const key of ["app:src/main.tsx", "app:src/mono.tsx"]) assert.ok(made.includes(key), made.join(" "));
    assert.deepEqual(made.filter(key => key.startsWith("std:") || key === "app:src/words.ts"), [], "these use no macro");
  }
});
