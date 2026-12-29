// What a newcomer does first with an installed toolchain: `lith init`, build, run. The prefix is a copy outside the checkout, packages are
// copies of what each one ships ("files"), and no variable points back here: whatever the toolchain or a macro looks up from its own
// place has to be found there.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { nativeLith } from "../../../tools/lib/native-lith.mjs";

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

/** An installed toolchain and an empty directory `app`, both outside the checkout: { app, root, run, lith }. */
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
  return { app, root, run, lith: join(prefix, "bin", process.platform === "win32" ? "lith.exe" : "lith") };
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

test("an installed toolchain builds and runs the lapis template outside the checkout", t => {
  const { app, run, lith } = installed(t);
  const nodeModules = join(app, "node_modules");
  install(join(packages, "lapis"), nodeModules);
  const compiler = install(join(packages, "lapis-compiler"), nodeModules);

  run(lith, ["init", ".", "--template", "lapis"]);

  // the template waits for the user to close the window: close it after the first frame instead
  const main = join(app, "src/main.tsx");
  const template = readFileSync(main, "utf8");
  assert.ok(template.includes("await app.closed;"), template);
  writeFileSync(main, template.replace("await app.closed;", 'await app.nextFrame();\napp.close();\nawait app.closed;\nconsole.log("ran");'));

  const output = join(app, "program");
  for (const profile of ["--dev", "--release"]) {
    run(lith, ["build", "src/main.tsx", profile, "-o", output]);
    assert.equal(run(output, [], { LITH_UI_WINDOW: "0", LITH_UI_RENDERER: "reference" }).stdout, "ran\n", profile);
  }

  // a data file of a macro package is an input: once it changed, no module's cached expansion is used
  // the project's front end is the last to report: a build that compiles the macro program reports that one first
  const cached = () => Number([...run(lith, ["build", "src/main.tsx", "-o", output]).stderr.matchAll(/frontend cache: .*?hir (\d+)\//g)].at(-1)?.[1]);
  assert.ok(cached() > 0, "an unchanged project reuses its modules");
  appendFileSync(join(compiler, "data/lith-mono.txt"), "# changed\n");
  assert.equal(cached(), 0);
});
