// Installs the packed npm packages as a user gets them, and builds a program of each kind: `lith init`, `npm install`, `lith build`.
// The examples of the readmes are among these programs.
//
//   node tools/ci/npm-try.mjs [--packed <directory of npm-pack.mjs>] [--toolchain <prefix>] [name…]
//
// Without the options it packs this checkout, and takes the toolchain of it.
//
// The projects lie in a temporary directory, so nothing of this checkout is found. A registry on this machine has our packages and sends
// npm to npmjs.org for the others. Programs with a window are only built.
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempDisposableSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { RELEASE_FILE } from "../../packages/compiler/src/host/commands/toolchain.ts";
import { rustTriple } from "../../packages/compiler/src/util/target.ts";
import { npmInterface } from "../build/npm-interface.mjs";
import { unpack } from "../build/npm-pack.mjs";
import { nativeLith } from "../lib/native-lith.mjs";

const ROOT = resolve(import.meta.dirname, "../.."), { positionals: only, values } = parseArgs({ allowPositionals: true, options: { packed: { type: "string" }, toolchain: { type: "string" } } });
const target = rustTriple(process.platform, process.arch), prefix = values.toolchain === undefined ? resolve(nativeLith(), "../..") : resolve(values.toolchain);
const KIT = { "lith.theme.ts": 'export default { extends: ["@lapisui/kit/theme"] };\n' };
/** A readme is the source of the example of its package: in its section Example each block whose first line names a file is that file (`// src/main.ts`,
 * `# locales/de.po`, `<!-- peer.xml -->`), its `npm install` line says what is installed, and its `lith bindgen` lines are run. */
function example(readme) {
  const files = {}, section = /^## Example\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(readme)?.[1];
  if (section === undefined) throw Error("a readme without a section Example");
  for (const [, block, path] of section.matchAll(/^```\w+\n((?:\/\/|#|<!--) ([\w./-]+\.\w+)(?: -->)?\n[\s\S]*?)^```$/gm)) files[path] = block;
  const { "package.json": manifest, "tsconfig.json": config, ...rest } = files, json = text => text === undefined ? {} : JSON.parse(text.slice(text.indexOf("\n")));
  return { files: rest, manifest: json(manifest), config: json(config),
    needs: /^npm install (.+)$/m.exec(readme)?.[1].split(" ") ?? [], commands: [...section.matchAll(/^lith (bindgen [^<>\n]+)$/gm)].map(match => match[1].split(" ")) };
}

/** Each: the template of `lith init`, the package whose readme is the program, and what it prints; or packages and files of its own. */
const programs = {
  cli: { template: "cli", prints: "Hello, Lith!\n" },
  lapis: { template: "lapis" },
  core: { template: "lapis", readme: "@lapisui/core" },
  kit: { template: "lapis", readme: "@lapisui/kit" },
  primitives: { template: "lapis", readme: "@lapisui/primitives" },
  editor: { template: "lapis", readme: "@lapisui/editor" },
  app: { template: "lapis", readme: "@lapisui/app" },
  camera: { template: "lapis", readme: "@lapisui/camera" },
  device: { template: "lapis", readme: "@lapisui/device" },
  keychain: { template: "lapis", readme: "@lapisui/keychain" },
  notifications: { template: "lapis", readme: "@lapisui/notifications" },
  picker: { template: "lapis", readme: "@lapisui/picker" },
  window: { template: "lapis", readme: "@lapisui/window" },
  clipboard: { template: "lapis", readme: "@lapisui/clipboard" },
  biometrics: { template: "lapis", readme: "@lapisui/biometrics" },
  "capability-types": { template: "cli", readme: "@lapisui/capability-types", prints: "UNSUPPORTED_OS\n" },
  // a package that this toolchain is too old for
  older: { template: "cli", needs: ["@typelith/image"], files: { "src/main.ts": 'import { probeImage } from "@typelith/image";\nconsole.log(typeof probeImage);\n' }, wants: "999.0.0" },
  db: { template: "cli", readme: "@typelith/db", prints: "opened\n" },
  image: { template: "cli", readme: "@typelith/image", prints: "2 3\n" },
  i18n: { template: "cli", readme: "@typelith/i18n", prints: "Hello Ada\nHallo Ada\n" },
  // needs a session bus to run
  dbus: { template: "cli", readme: "@typelith/bindgen-dbus", on: "linux" },
  "web-compiler": { vite: [], readme: "@lapisui/compiler", files: { "index.html": '<!doctype html><div id="root"></div><script type="module" src="/src/main.tsx"></script>\n',
    "src/main.tsx": 'import "virtual:lapisui/styles";\nimport { render, Text } from "@lapisui/core";\nrender(() => <Text class="p-2">Hello</Text>);\n' } },
  // The Web: what a Vite project gets of the same packages
  "web-lapis": { vite: ["@lapisui/core", "@lapisui/compiler", "@lapisui/kit", "@lapisui/primitives", "@lapisui/editor", "@typelith/i18n", "@typelith/image",
    "@lapisui/app", "@lapisui/camera", "@lapisui/clipboard", "@lapisui/device", "@lapisui/keychain", "@lapisui/notifications", "@lapisui/picker", "@lapisui/window"], files: { ...KIT,
    "index.html": '<!doctype html><div id="root"></div><script type="module" src="/src/main.tsx"></script>\n',
    "vite.config.mjs": 'import i18n from "@typelith/i18n/vite";\nimport lapis from "@lapisui/compiler/vite";\nexport default { plugins: [i18n(), lapis({ include: ["src"] })] };\n',
    "locales/en.po": 'msgid ""\nmsgstr ""\n"Language: en\\n"\n', "locales/de.po": 'msgid ""\nmsgstr ""\n"Language: de\\n"\n\nmsgid "Hello {name}"\nmsgstr "Hallo {name}"\n',
    "src/main.tsx": 'import "virtual:lapisui/styles.css";\nimport "virtual:lapisui/styles";\nimport { render, Text, View } from "@lapisui/core";\nimport { Button } from "@lapisui/kit";\nimport { editor } from "@lapisui/editor";\nimport { t } from "@typelith/i18n/macro";\nimport { probeImage } from "@typelith/image";\n' +
      'import { info } from "@lapisui/app";\nimport { getPermission } from "@lapisui/camera";\nimport { writeText } from "@lapisui/clipboard";\nimport { powerStatus } from "@lapisui/device/power";\n' +
      'import { sign } from "@lapisui/keychain/signing";\nimport { show } from "@lapisui/notifications";\nimport { openFiles } from "@lapisui/picker";\nimport { currentWindow } from "@lapisui/window";\n' +
      'const who = "Ada";\nconsole.log(typeof editor, probeImage, info, getPermission, writeText, powerStatus, sign, show, openFiles, currentWindow);\nrender(() => <View><Text>{t`Hello ${who}`}</Text><Button>ok</Button></View>);\n' },
    manifest: { lith: { locales: ["en", "de"], i18n: { catalogs: "locales/{locale}.po" } } } },
};

using temp = mkdtempDisposableSync(join(tmpdir(), "npm-try-"));
const packed = values.packed ?? join(temp.path, "packed");
if (!values.packed) execFileSync(process.execPath, [join(ROOT, "tools/build/npm-pack.mjs"), packed, "--version", "0.0.0-try", "--lith", "0.0.0", "--interface", npmInterface(ROOT, prefix, target)], { stdio: "inherit" });
const set = JSON.parse(readFileSync(join(packed, "set.json"), "utf8")), ours = new Map();
const server = createServer((request, response) => {
  const path = decodeURIComponent(request.url.split("?")[0]).slice(1), found = ours.get(path);
  if (found) return response.end(found);
  if (/^@(lapisui|typelith)\//.test(path)) return response.writeHead(404).end("{}");
  response.writeHead(307, { location: "https://registry.npmjs.org" + request.url }).end();
}).listen(0, "127.0.0.1");
await new Promise(done => server.once("listening", done));
const url = `http://127.0.0.1:${server.address().port}`;
for (const { name, version, file } of set) {
  const bytes = readFileSync(join(packed, file)), manifest = JSON.parse(unpack(bytes).get("package.json").toString("utf8"));
  ours.set("files/" + file, bytes);
  ours.set(name, JSON.stringify({ name, "dist-tags": { latest: version }, versions: { [version]: { ...manifest, dist: { tarball: `${url}/files/${file}`, integrity: "sha512-" + createHash("sha512").update(bytes).digest("base64") } } } }));
}

const env = { ...process.env, LITH_HOME: prefix, LITH_CACHE_DIR: join(temp.path, "cache"), NPM_CONFIG_REGISTRY: url, NPM_CONFIG_CACHE: join(temp.path, "npm"), NPM_CONFIG_USERCONFIG: join(temp.path, "npmrc"),
  NPM_CONFIG_AUDIT: "false", NPM_CONFIG_FUND: "false", NPM_CONFIG_UPDATE_NOTIFIER: "false" };
delete env.NODE_PATH;
const lith = join(prefix, "bin/lith");
const run = (cwd, command, ...args) => new Promise((done, failed) => {
  const child = spawn(command, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"], timeout: 600_000 });
  let out = "", all = "";
  child.stdout.on("data", data => { out += data; all += data; });
  child.stderr.on("data", data => { all += data; });
  child.on("error", failed);
  child.on("close", code => code === 0 ? done(out) : failed(Error(`${command} ${args.join(" ")} ended with ${code}\n${all.slice(-3000)}`)));
});

/** Their examples need the SDK of another system, or the package is only what a generated module imports. */
const NO_PROGRAM = ["@typelith/bindgen-runtime", "@typelith/bindgen-android", "@typelith/bindgen-darwin", "@typelith/bindgen-windows"];
const failed = [], readmes = new Map(set.map(({ name, file }) => [name, unpack(readFileSync(join(packed, file))).get("README.md").toString("utf8")]));
for (const name of readmes.keys()) if (!NO_PROGRAM.includes(name) && !Object.values(programs).some(program => program.readme === name)) throw Error("no program is the example of " + name);
for (const name of only) if (!(name in programs)) throw Error("there is no program " + name);
/** The projects share the caches of npm and of the compiler. */
async function tryProgram([name, program]) {
  const { template, prints, vite, contains, wants, readme, on } = program, shown = readme === undefined ? {} : example(readmes.get(readme));
  if (on !== undefined && on !== process.platform) { console.log(`NOT RUN  ${name}: only on ${on}`); return; }
  const needs = [...new Set([...program.needs ?? [], ...(shown.needs ?? []).map(need => need.replace(/@latest$/, ""))])], files = { ...program.files, ...shown.files }, manifest = shown.manifest ?? program.manifest ?? {};
  const dir = join(temp.path, name), start = Date.now(), read = (file = "package.json") => JSON.parse(readFileSync(join(dir, file), "utf8"));
  try {
    if (template) await run(temp.path, lith, "init", name, "--template", template);
    else { mkdirSync(dir); writeFileSync(join(dir, "package.json"), JSON.stringify({ name, private: true, type: "module" })); }
    for (const [path, text] of Object.entries(files)) { mkdirSync(dirname(join(dir, path)), { recursive: true }); writeFileSync(join(dir, path), text); }
    writeFileSync(join(dir, "package.json"), JSON.stringify({ ...read(), ...manifest, lith: { ...read().lith, ...manifest.lith } }, null, 2));
    if (shown.config?.compilerOptions) {
      const config = read("tsconfig.json");
      writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({ ...config, compilerOptions: { ...config.compilerOptions, ...shown.config.compilerOptions } }, null, 2));
    }
    await run(dir, "npm", "install", ...(vite ? [...vite, ...needs, "vite@8.4.3"] : needs));
    for (const args of shown.commands ?? []) await run(dir, lith, ...args);
    if (vite) {
      await run(dir, "npx", "vite", "build");
      if (!existsSync(join(dir, "dist/index.html"))) throw Error("vite build wrote no page");
      if (contains && !readdirSync(join(dir, "dist/assets")).some(file => readFileSync(join(dir, "dist/assets", file), "utf8").includes(contains))) throw Error("the page does not say: " + contains);
    } else if (wants) {
      const file = join(dir, "node_modules", needs[0], "package.json"), version = JSON.parse(readFileSync(join(prefix, RELEASE_FILE), "utf8")).version;
      if (version === "dev") { console.log(`NOT RUN  ${name}: the lith of a checkout has no version`); return; }
      await run(dir, lith, "check");
      writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), engines: { lith: ">=" + wants } }));
      for (const command of ["check", "build"]) {
        const said = await run(dir, lith, command).then(() => "nothing", error => error.message);
        if (!said.includes(`needs lith ${wants} or newer, and this is ${version}`)) throw Error(`lith ${command} did not refuse a package that is too new. It said ${said}`);
      }
    } else {
      await run(dir, lith, "check");
      await run(dir, lith, "build", "--release", "-o", "program");
      if (prints !== undefined) { const out = await run(dir, join(dir, "program")); if (out !== prints) throw Error(`it printed ${JSON.stringify(out)} and not ${JSON.stringify(prints)}`); }
    }
    console.log(`PASS  ${name}  ${((Date.now() - start) / 1000).toFixed(0)} s${prints === undefined && !vite && !wants ? "  (built, not run)" : ""}`);
  } catch (error) {
    failed.push(name);
    console.log(`FAIL  ${name}\n${error.message}`);
  }
}
// two at a time: much of the build of one program runs on one core
const queue = Object.entries(programs).filter(([name]) => !only.length || only.includes(name));
await Promise.all(Array.from({ length: 2 }, async () => { while (queue.length) await tryProgram(queue.shift()); }));
server.close();
// not exit(), which would leave the temporary directory
if (failed.length) process.exitCode = 1;
