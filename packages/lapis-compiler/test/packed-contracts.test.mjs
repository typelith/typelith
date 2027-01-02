// Exercise the published files with pnpm's isolated linker and no workspace paths.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import test from "node:test";
import { buildProgram } from "../../compiler/test/support/build-program.mjs";
import { nativeLith } from "../../../tools/lib/native-lith.mjs";

const root = resolve(import.meta.dirname, "../../..");
const loader = join(root, "packages/host-node/src/ts-loader.mjs");
const options = { encoding: "utf8", maxBuffer: 32 << 20 };

function consumer(t, names) {
  const cwd = mkdtempSync(join(tmpdir(), "lith-packed-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const projects = JSON.parse(execFileSync("pnpm", ["-r", "list", "--depth", "-1", "--json"], { ...options, cwd: root }));
  const workspace = new Map(projects.map(({ name, path }) => [name, path]));
  const dependencies = {};
  const pending = new Set(names);
  // Follow the published runtime graph, including required peers. Set iteration visits
  // newly added packages once, even for the lapis ↔ @lapisui/compiler peer cycle.
  for (const name of pending) {
    const pkg = workspace.get(name);
    assert.ok(pkg, `missing workspace package ${name}`);
    const manifest = JSON.parse(readFileSync(join(pkg, "package.json"), "utf8"));
    const peers = Object.keys(manifest.peerDependencies ?? {}).filter(peer => !manifest.peerDependenciesMeta?.[peer]?.optional);
    for (const dep of [...Object.keys(manifest.dependencies ?? {}), ...Object.keys(manifest.optionalDependencies ?? {}), ...peers]) {
      if (workspace.has(dep)) pending.add(dep);
    }
    const dir = basename(pkg);
    const dest = join(cwd, dir);
    mkdirSync(dest);
    execFileSync("pnpm", ["pack", "--out", join(dest, "package.tgz")], { ...options, cwd: pkg });
    dependencies[name] = "file:./" + dir + "/package.tgz";
  }
  writeFileSync(join(cwd, "package.json"), JSON.stringify({ name: "probe", type: "module", dependencies }));
  writeFileSync(join(cwd, "pnpm-workspace.yaml"), "autoInstallPeers: false\nstrictPeerDependencies: true\noverrides:\n" +
    Object.entries(dependencies).map(([name, file]) => "  '" + name + "': " + file).join("\n") + "\n");
  execFileSync("pnpm", ["install", "--prefer-offline"], { ...options, cwd });
  return cwd;
}

function project(cwd, entry) {
  writeFileSync(join(cwd, "tsconfig.json"), JSON.stringify({
    compilerOptions: { strict: true, exactOptionalPropertyTypes: true, noUncheckedIndexedAccess: true, noImplicitReturns: true, noImplicitOverride: true,
      useDefineForClassFields: true, isolatedModules: true, verbatimModuleSyntax: true, module: "NodeNext",
      moduleDetection: "force", customConditions: ["typelith", "lith"], jsx: "react-jsx", jsxImportSource: "@lapisui/core" },
    files: [entry],
  }));
}

function probe(cwd, code, typescript = false) {
  execFileSync(process.execPath, [...(typescript ? ["--import", loader] : []), "--input-type=module", "-e", code], { ...options, cwd });
}

test("a packed i18n installation needs no UI peer", t => {
  const cwd = consumer(t, ["@typelith/i18n"]);
  probe(cwd, `
    import assert from "node:assert/strict";
    import { i18n } from "@typelith/i18n";
    import "@typelith/i18n/compiler";
    assert.ok(i18n);
    assert.throws(() => import.meta.resolve("@lapisui/core"), { code: "ERR_MODULE_NOT_FOUND" });
  `, true);
  project(cwd, "main.ts");
  writeFileSync(join(cwd, "main.ts"), `
    import { i18n } from "@typelith/i18n";
    import { t as translate } from "@typelith/i18n/macro";
    function greet(name: string): string { return translate\`Hello \${name}\`; }
    console.log(greet("world"));
  `);
  const exe = join(cwd, "hello");
  buildProgram(["--dev", "--project", join(cwd, "tsconfig.json"), "--jobs", "2", "-o", exe], { cwd });
  assert.equal(execFileSync(exe, [], { ...options, cwd }).trim(), "Hello world");
});

test("packed aliases catch the same platform errors", t => {
  const cwd = consumer(t, ["@lapisui/capability-types", "@lapisui/app", "@lapisui/clipboard", "@lapisui/core", "@lapisui/compiler"]);
  probe(cwd, `
    import assert from "node:assert/strict";
    import { PlatformError } from "@lapisui/capability-types";
    import { PlatformError as App } from "@lapisui/app";
    import { PlatformError as Clipboard } from "@lapisui/clipboard";
    import { PlatformError as Core, Window } from "@lapisui/core";
    assert.equal(App, PlatformError);
    assert.equal(Clipboard, PlatformError);
    assert.equal(Core, PlatformError);
    assert.ok(new App("UNSUPPORTED_OS") instanceof Clipboard);
    assert.ok(new Clipboard("USER_CANCELLED") instanceof App);
    assert.ok(new Core("SYSTEM_POLICY") instanceof PlatformError);
    await assert.rejects(Window.open(() => null).opened, e => e instanceof PlatformError && e.code === "UNSUPPORTED_OS");
  `, true);
  project(cwd, "window-error.tsx");
  writeFileSync(join(cwd, "window-error.tsx"), `
    import { View, Window } from "@lapisui/core";
    import { PlatformError } from "@lapisui/capability-types";
    const win = Window.open(() => <View />);
    await win.opened;
    const codes: string[] = [];
    try {
      await Window.open().opened;
    } catch (e) {
      if (e instanceof PlatformError) codes.push(e.code);
    }
    win.close();
    await win.closed;
    try {
      win.title = "after-close";
    } catch (e) {
      if (e instanceof PlatformError) codes.push(e.code);
    }
    console.log(codes.join(" "));
  `);
  const exe = join(cwd, "window-error");
  buildProgram(["--dev", "--project", join(cwd, "tsconfig.json"), "--jobs", "2", "-o", exe], { cwd });
  assert.equal(
    execFileSync(exe, [], { ...options, cwd, env: { ...process.env, LITH_UI_WINDOW: "0", LITH_UI_RENDERER: "reference" } }).trim(),
    "NOT_IMPLEMENTED SYSTEM_POLICY",
  );
});

test("packed motion alias and variants expand through the installed compiler", t => {
  const cwd = consumer(t, ["@lapisui/core", "@lapisui/compiler"]);
  probe(cwd, `
    import assert from "node:assert/strict";
    import { transform } from "@lapisui/compiler";
    import "@lapisui/compiler/vite";
    import "@lapisui/compiler/theme";
    import { tracked } from "@lapisui/core/signals";
    import { tracked as alias } from "@lapisui/core/signals";
    import { derive } from "@lapisui/core/motion";
    assert.equal(tracked, alias);
    assert.equal(typeof derive, "function");
    assert.match(transform({file:"a.ts",text:'import { variants } from "@lapisui/core"; const x = variants({base:"flex"});'}).code, /recipeFromJSON/);
  `);
  project(cwd, "main.tsx");
  const file = join(cwd, "main.tsx");
  // The module of the keyframes has no other import: what their macro calls must come with `@lapisui/core/motion`.
  writeFileSync(join(cwd, "fade.ts"), `
    import { keyframes as frames } from "@lapisui/core/motion";
    export const fade = frames({from:{opacity:0},to:{opacity:1}});
  `);
  writeFileSync(file, `
    import { fade } from "./fade.js";
    import { variants, View } from "@lapisui/core";
    import { renderNativeTest } from "@lapisui/core/testing";
    const recipe = variants({base:"flex"});
    const app = renderNativeTest(() => <View class={recipe()} style={{animationName:fade,animationDuration:200}}/>);
    app.frame();
    console.log(fade >= 16);
    app.dispose();
  `);
  const exe = join(cwd, "app");
  for (const mode of ["--dev", "--release"]) {
    buildProgram([mode, "--project", join(cwd, "tsconfig.json"), "--jobs", "4", "-o", exe], { cwd });
    assert.equal(execFileSync(exe, [], { ...options, cwd, env: { ...process.env, LITH_UI_WINDOW: "0", LITH_UI_RENDERER: "reference" } }).trim(), "true");
  }
  writeFileSync(file, 'import { keyframes as frames } from "@lapisui/core/motion"; const value = {from:{opacity:0}}; console.log(frames(value));');
  const rejected = spawnSync(nativeLith(), ["check", "--project", join(cwd, "tsconfig.json")], { ...options, cwd });
  assert.equal(rejected.status, 1);
  assert.match(rejected.stdout + rejected.stderr, /keyframes takes one object literal/);
});
