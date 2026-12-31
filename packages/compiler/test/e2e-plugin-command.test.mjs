// DRV-CMD-1: a dependency's `"lith": { "commands" }` command, run by `lith` in a process of its own. Discovery: driver/project/lith-config.ts
// findPluginCommand; the program: driver/project/plugin-command.ts.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempDisposableSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { nativeLith } from "../../../tools/lib/native-lith.mjs";
import { dispatchPluginCommand } from "../src/driver/project/plugin-command.ts";
import { createNodeCliHost } from "../../host-node/src/cli-host.mjs";
import { runCli } from "../src/driver/cli.ts";
import { findPluginCommand } from "../src/driver/project/lith-config.ts";
import { createNodeReadonlyFs } from "../../host-node/src/frontend-host.mjs";

const COMMAND = `import { readFileSync } from "lith:fs";

interface Context {
  readonly root: string;
  readonly cwd: string;
  readonly packageJson: string;
  readonly log: { warn(message: string): void };
}

export function run(args: string[], ctx: Context): number {
  console.log("args=" + args.join("|"));
  console.log("root=" + ctx.root.slice(ctx.root.lastIndexOf("/") + 1));
  console.log("cwd=" + (ctx.cwd === ctx.root ? "root" : ctx.cwd.slice(ctx.root.length)));
  console.log("package.json has greet-plugin: " + readFileSync(ctx.packageJson, "utf8").includes("greet-plugin"));
  ctx.log.warn("careful");
  return args[0] === "fail" ? 3 : 0;
}
`;

function project(dir) {
  mkdirSync(join(dir, "app", "sub"), { recursive: true });
  mkdirSync(join(dir, "greet-plugin"), { recursive: true });
  writeFileSync(join(dir, "greet-plugin", "package.json"), JSON.stringify({ name: "greet-plugin", type: "module", lith: { commands: { greet: "./cmd.ts" } } }));
  writeFileSync(join(dir, "greet-plugin", "cmd.ts"), COMMAND);
  writeFileSync(join(dir, "app", "package.json"), JSON.stringify({ name: "greet-app", type: "module", dependencies: { "greet-plugin": "file:../greet-plugin" } }));
  return join(dir, "app");
}

test("findPluginCommand: the project's dependency provides the command; others and builtin names are not", () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-plugin-find-"));
  const dir = realpathSync(tmp.path);
  const app = project(dir);
  const fs = createNodeReadonlyFs();
  const find = (cwd, name) => findPluginCommand(fs, cwd, name, "aarch64-apple-darwin");
  const found = find(join(app, "sub"), "greet");
  assert.equal(found?.packageName, "greet-plugin");
  assert.equal(found?.module, join(dir, "greet-plugin", "cmd.ts"));
  assert.equal(found?.root, app);
  assert.equal(find(app, "missing"), undefined);
  assert.deepEqual(found?.libs, []);
  // one installed package, listed twice (a library: development and peer) and once more by another name; another package is a conflict
  const depend = deps => writeFileSync(join(app, "package.json"), JSON.stringify({ name: "greet-app", type: "module", ...deps }));
  const greet = { "greet-plugin": "file:../greet-plugin" };
  symlinkSync(join(dir, "greet-plugin"), join(dir, "alias"));
  depend({ devDependencies: greet, peerDependencies: { ...greet, alias: "file:../alias" } });
  assert.equal(find(app, "greet")?.packageDir, join(dir, "greet-plugin"));
  cpSync(join(dir, "greet-plugin"), join(dir, "other"), { recursive: true });
  depend({ devDependencies: greet, peerDependencies: { other: "file:../other" } });
  assert.throws(() => find(app, "greet"), /provided by more than one dependency/);
  depend({ dependencies: greet });
  // the command program links the providing package's "lith": { "lib" }
  writeFileSync(join(dir, "greet-plugin", "liblith.a"), "");
  writeFileSync(join(dir, "greet-plugin", "package.json"), JSON.stringify({ name: "greet-plugin", lith: { lib: "./liblith.a", commands: { greet: "./cmd.ts" } } }));
  assert.deepEqual(find(app, "greet")?.libs, [join(dir, "greet-plugin", "liblith.a")]);
  writeFileSync(join(dir, "greet-plugin", "aarch64-apple-darwin.a"), "");
  writeFileSync(join(dir, "greet-plugin", "package.json"), JSON.stringify({ name: "greet-plugin", lith: { lib: "./${triple}.a", commands: { greet: "./cmd.ts" } } }));
  assert.deepEqual(find(app, "greet")?.libs, [join(dir, "greet-plugin", "aarch64-apple-darwin.a")]);
  writeFileSync(join(dir, "greet-plugin", "package.json"), JSON.stringify({ name: "greet-plugin", lith: { lib: "./nope.a", commands: { greet: "./cmd.ts" } } }));
  assert.throws(() => find(app, "greet"), /"lith\.lib" \.\/nope\.a resolved to .*, which does not exist/);
  writeFileSync(join(dir, "greet-plugin", "package.json"), JSON.stringify({ name: "greet-plugin", lith: { commands: { greet: "../app/package.json" } } }));
  assert.throws(() => find(app, "greet"), /is outside the package/);
});

test("a plugin command gives its output and its exit code", () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-plugin-e2e-"));
  const dir = realpathSync(tmp.path);
  const app = project(dir);
  const run = (cwd, args) => spawnSync(nativeLith(), args, { cwd, encoding: "utf8" });
  for (const [cwd, args, status] of [
    [app, ["greet", "a", "--help", "-x"], 0],
    [join(app, "sub"), ["greet", "fail"], 3],
  ]) {
    const r = run(cwd, args);
    assert.equal(r.status, status, r.stderr);
    assert.match(r.stdout, /^args=/);
    assert.match(r.stdout, cwd === app ? /^cwd=root$/m : /^cwd=\/sub$/m);
    assert.match(r.stdout, /package.json has greet-plugin: true/);
    assert.equal(r.stderr, "lith: warning: careful\n");
  }
  const module = join(dir, "greet-plugin", "cmd.ts");
  for (const [type, status] of [["string", 0], ["number", 1]]) {
    writeFileSync(module, `export function run(args: string[], ctx: { root: ${type} }): number { return 0; }`);
    const r = run(app, ["greet"]);
    assert.equal(r.status, status, r.stderr);
    if (status === 1) {
      assert.match(r.stderr, /TS2345/);
      assert.ok(r.stderr.includes(module), r.stderr);
      assert.match(r.stderr, /run\(args: string\[\], ctx:/);
    }
  }
  // an unknown command is still a usage error
  assert.equal(run(app, ["nothing-here"]).status, 2);
});

test("warm cmd from another cwd skips project creation and the entire build", async t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "lith-plugin-cache-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const app = project(dir);
  const cli = createNodeCliHost();
  const host = { ...cli, cwd: () => app, defaultCacheDir: () => join(dir, "cache") };
  const args = ["greet", "argument"];
  let builds = 0;
  const build = async argv => {
    builds++;
    writeFileSync(argv[argv.indexOf("-o") + 1], "command bytes");
    return 0;
  };
  const execute = async (h, exe, argv) => {
    assert.equal(new TextDecoder().decode(h.readFile(exe)), "command bytes");
    assert.deepEqual(argv, [app, join(app, "package.json"), "argument"]);
    return 0;
  };
  assert.equal(await dispatchPluginCommand(host, args, build, execute), 0);
  const warm = {
    ...host, cwd: () => join(app, "sub"),
    openLlvm: () => assert.fail("warm LLVM"),
    makeTempDir: () => assert.fail("warm cmd project"),
    writeFileAtomic: () => assert.fail("warm executable copy"),
    run: () => assert.fail("warm chmod"),
  };
  const paths = [];
  for (let i = 0; i < 2; i++) {
    assert.equal(await dispatchPluginCommand(warm, args, () => assert.fail("warm checker/lld"), async (h, exe, argv) => {
      paths.push(exe);
      return execute(h, exe, argv);
    }), 0);
  }
  assert.equal(paths[0], paths[1]);
  assert.ok(existsSync(paths[0]));
  assert.equal(builds, 1);
  writeFileSync(paths[0], "damaged");
  assert.equal(await dispatchPluginCommand(host, args, build, execute), 0);
  assert.equal(builds, 2);
  writeFileSync(join(dir, "greet-plugin/cmd.ts"), COMMAND + "// changed");
  assert.equal(await dispatchPluginCommand(host, args, build, execute), 0);
  assert.equal(builds, 3);
});

test("a command runs a cached program only from a directory of its own, closed to others", async t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "lith-plugin-private-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const app = project(dir);
  const host = { ...createNodeCliHost(), cwd: () => app, defaultCacheDir: () => join(dir, "cache") };
  let builds = 0, program;
  const run = async h => {
    let ran;
    assert.equal(await dispatchPluginCommand(h, ["greet"], async argv => {
      writeFileSync(argv[argv.indexOf("-o") + 1], `build ${++builds}`);
      return 0;
    }, async (_, exe) => { ran = exe; program = readFileSync(exe, "utf8"); return 0; }), 0);
    return ran;
  };
  const root = join(dir, "cache"), cached = join(root, "lith-tier0/v3/cur/cmd");
  await run(host);
  const exe = await run(host);
  assert.equal(dirname(exe), cached);
  if (process.platform !== "win32") {
    assert.equal(statSync(exe).mode & 0o777, 0o700);
    // the root is the user's: only what lith makes in it is closed
    const held = join(root, "lith-tier0");
    assert.equal(statSync(held).mode & 0o777, 0o700);
    chmodSync(root, 0o775);
    writeFileSync(join(root, "theirs"), "");
    // a program that somebody put there while it was open is not run
    chmodSync(held, 0o777);
    writeFileSync(exe, "planted");
    const said = [];
    await run({ ...host, stderr: text => said.push(text) });
    assert.equal(program, "build 2");
    assert.match(said.join(""), /other users could write .*lith-tier0: it is set aside as /);
    assert.equal(statSync(held).mode & 0o777, 0o700);
    assert.equal(statSync(root).mode & 0o777, 0o775);
    assert.ok(existsSync(join(root, "theirs")));
  }
  // another user's cache: nothing in it is run, and nothing is written into it
  const before = builds, said = [];
  const foreign = await run({ ...host, keepPrivate: () => "refused", stderr: text => said.push(text) });
  assert.notEqual(dirname(foreign), cached);
  assert.equal(builds, before + 1);
  assert.deepEqual(said, [`lith: ${join(root, "lith-tier0")} belongs to another user or cannot be closed to others: building without the cache\n`]);
});

test("a command keeps one copy of its program, counted by the quota, through rotations", async t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "lith-plugin-rotate-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const app = project(dir);
  const cache = join(dir, "cache/lith-tier0/v3");
  const cli = createNodeCliHost();
  const program = "x".repeat(4000);
  const host = { ...cli, cwd: () => app, defaultCacheDir: () => join(dir, "cache") };
  let builds = 0;
  const run = () => dispatchPluginCommand(host, ["greet"], async argv => {
    builds++;
    writeFileSync(argv[argv.indexOf("-o") + 1], program);
    return 0;
  }, async (h, exe) => {
    assert.equal(new TextDecoder().decode(h.readFile(exe)), program);
    return 0;
  });
  assert.equal(await run(), 0);
  const files = readdirSync(join(cache, "cur"), { recursive: true, withFileTypes: true }).filter(e => e.isFile() && !e.name.startsWith("."));
  const sizes = files.map(e => statSync(join(e.parentPath, e.name)).size);
  assert.equal(sizes.filter(n => n >= 4000).length, 1, String(sizes));
  assert.ok(statSync(join(cache, "cur/.blocks")).size * 1024 + statSync(join(cache, "cur/.tail")).size >= sizes.reduce((a, b) => a + b));
  for (let i = 0; i < 2; i++) {
    rmSync(join(cache, "old"), { recursive: true, force: true });
    renameSync(join(cache, "cur"), join(cache, "old"));
    assert.equal(await run(), 0);
  }
  assert.equal(builds, 1);
});

test("a command is linked again after a tool that goes into it changed", async t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "lith-plugin-link-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const app = project(dir);
  const tool = (name, text = name) => { writeFileSync(join(dir, name), text); return join(dir, name); };
  const overrides = { liblith: tool("liblith.a"), allocator: tool("lithalloc.o"), linker: tool("clang-1") };
  const host = {
    ...createNodeCliHost(), cwd: () => app, defaultCacheDir: () => join(dir, "cache"), toolchainOverrides: () => overrides,
    cacheInputs: () => ({ checker: "t", libllvm: "l", stdLibDts: "s", feSource: "f", llvmSource: "v", options: "o" }),
  };
  let builds = 0;
  const run = () => dispatchPluginCommand(host, ["greet"], async argv => {
    writeFileSync(argv[argv.indexOf("-o") + 1], `build ${++builds}`);
    return 0;
  }, async () => 0);
  const rebuilt = async () => { const before = builds; assert.equal(await run(), 0); return builds > before; };
  assert.equal(await rebuilt(), true);
  assert.equal(await rebuilt(), false);
  tool("lithalloc.o", "another allocator");
  assert.equal(await rebuilt(), true, "allocator");
  overrides.linker = tool("clang-2");
  assert.equal(await rebuilt(), true, "linker");
  tool("clang-2", "installed over the old one");
  assert.equal(await rebuilt(), true, "another linker in its place");
  assert.equal(await rebuilt(), false);
});

// One cache for the real builds below, so that std is compiled once. Every test gives its helper texts of its own: neither
// a module nor a command of another test can stand in for the one it expects.
const sharedCache = realpathSync(mkdtempSync(join(tmpdir(), "lith-cmd-cache-")));
after(() => rmSync(sharedCache, { recursive: true, force: true }));

// Real builds by the driver from source. `greet` prints what the helper outside its package returns.
function helperCommand(t, prefix) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const app = project(dir);
  mkdirSync(join(dir, "helper"));
  writeFileSync(join(dir, "helper/package.json"), JSON.stringify({ name: "helper", type: "module" }));
  writeFileSync(join(dir, "greet-plugin/cmd.ts"), `
    import { value } from "../helper/value.js";
    export function run(args: string[], _ctx: unknown): number { console.log(value()); return 0; }
  `);
  const env = { ...process.env, LITH_CACHE_DIR: sharedCache };
  const cli = createNodeCliHost(env);
  const state = { builds: 0, afterRead: undefined, afterBuild: undefined };
  const host = { ...cli, cwd: () => app, frontendFs: { ...cli.frontendFs, readFileUtf8: path => {
    const text = cli.frontendFs.readFileUtf8(path);
    state.afterRead?.(path);
    return text;
  } } };
  const run = async () => {
    let output;
    assert.equal(await dispatchPluginCommand(host, ["greet"], async (args, sources, command) => {
      state.builds++;
      const status = await runCli(host, args, command, sources);
      state.afterBuild?.();
      return status;
    }, async (_h, exe, args) => {
      const r = spawnSync(exe, args, { encoding: "utf8" });
      output = r.stdout;
      return r.status;
    }), 0);
    return output;
  };
  return { dir, env, helper: join(dir, "helper/value.ts"), state, run };
}

// Whatever the front end does about an edit it notices (it may compile either text, or leave the result uncached), a text
// never gets the program of another one. How often it reads a source is its own business.
for (const when of ["after its first read", "after the last one"]) for (const then of ["new", "old"]) {
  test(`a source edited during the build, ${when}: the ${then} text gets its own program`, async t => {
    const { helper, state, run } = helperCommand(t, "lith-cmd-race-");
    const [first, second] = ["first", "second"].map(v => `${v} text, ${when}, ${then}`);
    const [one, two] = [first, second].map(v => `export function value(): string { return "${v}"; }`);
    writeFileSync(helper, one);
    let edited = false;
    const edit = () => {
      if (edited) return;
      edited = true;
      writeFileSync(helper, two);
    };
    if (when === "after its first read") state.afterRead = path => { if (path === helper) edit(); };
    else state.afterBuild = edit;
    const output = await run();
    assert.ok(edited);
    if (when === "after the last one") assert.equal(output, first + "\n");
    else assert.ok(output === first + "\n" || output === second + "\n", output);
    if (then === "old") writeFileSync(helper, one);
    assert.equal(await run(), (then === "old" ? first : second) + "\n");
    const { builds } = state;
    if (when === "after the last one") assert.equal(builds, then === "old" ? 1 : 2, "the entry belongs to the text it was compiled from");
    assert.equal(await run(), (then === "old" ? first : second) + "\n");
    assert.equal(state.builds, builds, "unchanged sources hit the cache");
  });
}

function shadowedCommand(t, note = "") {
  const { dir, helper, state, run } = helperCommand(t, "lith-cmd-shadow-");
  const install = (at, value) => {
    mkdirSync(join(at, "node_modules/dep"), { recursive: true });
    writeFileSync(join(at, "node_modules/dep/package.json"), JSON.stringify({ name: "dep", type: "module", exports: "./index.ts" }));
    writeFileSync(join(at, "node_modules/dep/index.ts"), `export const dep: string = "${value}";`);
  };
  install(dir, "outer");
  writeFileSync(helper, `import { dep } from "dep";\nexport function value(): string { return dep; }${note}`);
  return { state, run, installNearer: () => install(join(dir, "helper"), "nearer") };
}

test("a package installed nearer to a command's source rebuilds it", async t => {
  const { state, run, installNearer } = shadowedCommand(t);
  assert.equal(await run(), "outer\n");
  assert.equal(await run(), "outer\n");
  assert.equal(state.builds, 1);
  installNearer();
  assert.equal(await run(), "nearer\n");
  assert.equal(await run(), "nearer\n");
  assert.equal(state.builds, 2);
});

test("a nearer package installed before cache publication cannot inherit the outer command", async t => {
  // A text of its own: the cache is shared, and the test above leaves an entry for the same sources
  const { state, run, installNearer } = shadowedCommand(t, "\n// before publication");
  state.afterBuild = () => {
    state.afterBuild = undefined;
    installNearer();
  };
  assert.equal(await run(), "outer\n");
  assert.equal(await run(), "nearer\n");
  assert.equal(await run(), "nearer\n");
  assert.equal(state.builds, 2);
});

test("LITH_CACHE_VERIFY=1 compares a command with the entry of its own sources, not of edited ones", async t => {
  const { env, helper, run } = helperCommand(t, "lith-cmd-verify-");
  const write = v => writeFileSync(helper, `export function value(): string { return "verified ${v}"; }`);
  write("one");
  assert.equal(await run(), "verified one\n");
  env.LITH_CACHE_VERIFY = "1";
  assert.equal(await run(), "verified one\n");
  write("two");
  assert.equal(await run(), "verified two\n");
  assert.equal(await run(), "verified two\n");
});

test("a link that names another package or file rebuilds the command", async t => {
  const { dir, helper, state, run } = helperCommand(t, "lith-cmd-relink-");
  const link = (at, target) => { rmSync(at, { force: true }); symlinkSync(target, at); };
  for (const v of ["one", "two"]) {
    mkdirSync(join(dir, v));
    writeFileSync(join(dir, v, "package.json"), JSON.stringify({ name: "dep", type: "module", exports: "./index.ts" }));
    writeFileSync(join(dir, v, "index.ts"), `export const dep: string = "relinked ${v}";`);
    writeFileSync(join(dir, `part-${v}.ts`), `export const part: string = "part ${v}";`);
  }
  mkdirSync(join(dir, "helper/node_modules"));
  const [dep, part] = [join(dir, "helper/node_modules/dep"), join(dir, "helper/part.ts")];
  link(dep, join(dir, "one"));
  link(part, join(dir, "part-one.ts"));
  writeFileSync(helper, 'import { dep } from "dep";\nimport { part } from "./part.js";\nexport function value(): string { return dep + ", " + part; }');
  const twice = async expected => {
    assert.equal(await run(), expected + "\n");
    const { builds } = state;
    assert.equal(await run(), expected + "\n");
    assert.equal(state.builds, builds, "unchanged links hit the cache");
  };
  await twice("relinked one, part one");
  link(dep, join(dir, "two"));
  await twice("relinked two, part one");
  link(part, join(dir, "part-two.ts"));
  await twice("relinked two, part two");
  link(dep, join(dir, "one"));
  await twice("relinked one, part two");
});

test("a package and its @types package are two imports: a link in place of either rebuilds the command", async t => {
  const { dir, helper, state, run } = helperCommand(t, "lith-cmd-types-");
  const modules = join(dir, "helper/node_modules");
  for (const v of ["one", "two"]) {
    mkdirSync(join(dir, v, "node_modules/@types/foo"), { recursive: true });
    writeFileSync(join(dir, v, "node_modules/@types/foo/package.json"), JSON.stringify({ name: "@types/foo", types: "./index.d.ts" }));
    writeFileSync(join(dir, v, "node_modules/@types/foo/index.d.ts"), `export type Text = string; // ${v}\n`);
  }
  mkdirSync(join(modules, "foo"), { recursive: true });
  mkdirSync(join(modules, "@types"));
  writeFileSync(join(modules, "foo/package.json"), JSON.stringify({ name: "foo", type: "module" }));
  writeFileSync(join(modules, "foo/x.ts"), 'export const x: string = "typed";');
  const link = v => { rmSync(join(modules, "@types/foo"), { force: true }); symlinkSync(join(dir, v, "node_modules/@types/foo"), join(modules, "@types/foo")); };
  link("one");
  writeFileSync(helper, 'import { x } from "foo/x";\nimport type { Text } from "foo";\nexport function value(): Text { return x; }');
  assert.equal(await run(), "typed\n");
  assert.equal(await run(), "typed\n");
  assert.equal(state.builds, 1);
  link("two");
  assert.equal(await run(), "typed\n");
  assert.equal(state.builds, 2);
});

test("a command with a source that starts with a byte order mark, or is not UTF-8, is cached", async t => {
  const { helper, state, run } = helperCommand(t, "lith-cmd-bytes-");
  const text = v => Buffer.from(`export function value(): string { return "${v}"; } // `);
  for (const [i, bytes] of [Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), text("marked")]), Buffer.concat([text("latin"), Buffer.from([0xe9, 0x0a])])].entries()) {
    writeFileSync(helper, bytes);
    const output = await run();
    assert.equal(state.builds, i + 1);
    assert.equal(await run(), output);
    assert.equal(state.builds, i + 1, "unchanged sources hit the cache");
  }
  // Another byte is another file: the cache of programs goes by the bytes, though both decode to the same text
  writeFileSync(helper, Buffer.concat([text("latin"), Buffer.from([0xe8, 0x0a])]));
  await run();
  assert.equal(state.builds, 3);
});

test("a link that names another package re-expands the macro that imports it", t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "lith-macro-relink-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const write = (file, text) => { mkdirSync(join(dir, file, ".."), { recursive: true }); writeFileSync(join(dir, file), text); };
  for (const v of ["one", "two"]) {
    write(`${v}/package.json`, JSON.stringify({ name: "dep", type: "module", exports: "./index.ts" }));
    write(`${v}/index.ts`, `export function dep(): string { return "${v}"; }`);
  }
  write("tag-macro/package.json", JSON.stringify({ name: "tag-macro", type: "module", exports: { "./api": "./api.ts" },
    lith: { macro: { entry: "./macro.ts", triggers: ["tag-macro:api.ts#tag"] } } }));
  write("tag-macro/api.ts", 'export function tag(): string { return ""; }');
  write("tag-macro/macro.ts", `import { dep } from "dep";
    interface Ctx { editor: { litStr(ty: number, value: string): number; replaceSiteWith(node: number): void }; typeTable: { internString(): number } }
    export function macro(ctx: Ctx): void { ctx.editor.replaceSiteWith(ctx.editor.litStr(ctx.typeTable.internString(), dep())); }`);
  write("app/package.json", JSON.stringify({ name: "tag-app", type: "module", dependencies: { "tag-macro": "file:../tag-macro" } }));
  write("app/main.ts", 'import { tag } from "tag-macro/api";\nconsole.log(tag());');
  mkdirSync(join(dir, "app/node_modules"));
  symlinkSync(join(dir, "tag-macro"), join(dir, "app/node_modules/tag-macro"));
  mkdirSync(join(dir, "tag-macro/node_modules"));
  const link = join(dir, "tag-macro/node_modules/dep");
  for (const v of ["one", "two", "one"]) {
    rmSync(link, { force: true });
    symlinkSync(join(dir, v), link);
    const r = spawnSync(nativeLith(), ["run", "main.ts", "--jobs", "2"], { cwd: join(dir, "app"), encoding: "utf8",
      env: { ...process.env, LITH_CACHE_DIR: join(dir, "cache") } });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, v + "\n");
  }
});

test("a build that has a source without a digest leaves no cached command", async t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "lith-cmd-digest-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const app = project(dir);
  const host = { ...createNodeCliHost(), cwd: () => app, defaultCacheDir: () => join(dir, "cache") };
  let builds = 0;
  for (let i = 0; i < 2; i++) {
    assert.equal(await dispatchPluginCommand(host, ["greet"], async (argv, sources) => {
      builds++;
      writeFileSync(argv[argv.indexOf("-o") + 1], "command bytes");
      sources.files.set(join(dir, "greet-plugin/cmd.ts"), undefined);
      return 0;
    }, async () => 0), 0);
  }
  assert.equal(builds, 2);
});

test("command rechecks sibling sources and retries a denied cache spawn once", t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "lith-cmd-graph-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const app = project(dir);
  mkdirSync(join(dir, "helper"));
  writeFileSync(join(dir, "helper/package.json"), JSON.stringify({ name: "helper", type: "module" }));
  const helper = join(dir, "helper/value.ts");
  writeFileSync(join(dir, "greet-plugin/cmd.ts"), `
    import { value } from "../helper/value.js";
    export function run(args: string[], _ctx: unknown): number { console.log(value(), args[0]); return 127; }
  `);
  // Remove the execute bit only under the cache. The kernel returns EACCES on the first spawn.
  writeFileSync(join(dir, "chmod"), `#!/bin/sh
export PATH="$ORIGINAL_PATH"
echo "$2" >> "$TRACE"
case "$2" in "$LITH_CACHE_DIR"/*) exec chmod 600 "$2";; esac
exec chmod "$@"
`, { mode: 0o755 });
  const cache = sharedCache;
  const trace = join(dir, "trace");
  const env = { ...process.env, LITH_CACHE_DIR: cache, TRACE: trace, ORIGINAL_PATH: process.env.PATH, PATH: dir + ":" + process.env.PATH };
  const run = text => {
    const r = spawnSync(nativeLith(), ["greet", "arg"], { cwd: app, env, encoding: "utf8" });
    assert.equal(r.status, 127, r.stderr);
    assert.equal(r.stdout, text + " arg\n");
    assert.equal(r.stderr, "");
  };
  writeFileSync(helper, `export function value(): string { return "one"; }`);
  run("one");
  const published = readFileSync(trace, "utf8").trim().split("\n");
  assert.equal(published.length, 1);
  assert.ok(published[0].startsWith(cache + "/"));
  assert.equal(existsSync(published[0]), false);
  run("one");
  const paths = readFileSync(trace, "utf8").trim().split("\n");
  assert.equal(paths.length, 2);
  assert.equal(paths[0], published[0]);
  assert.ok(paths[0].startsWith(cache + "/"));
  assert.ok(!paths[1].startsWith(cache + "/"));
  for (const path of paths) assert.equal(existsSync(path), false);
  writeFileSync(helper, `export function value(): string { return "two"; }`);
  run("two");
});
