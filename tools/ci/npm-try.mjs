// Installs the packed npm packages as a user gets them, and builds a program of each kind: `lith init`, `npm install`, `lith build`.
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
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAYAAAC56t6BAAAAE0lEQVR4nGP8z8Dwn4GBgYEJRAAADigCAXyDTmgAAAAASUVORK5CYII=";

const KIT = { "lith.theme.ts": 'export default { extends: ["@lapisui/kit/theme"] };\n' };
/** Each: the template of `lith init`, packages besides those of the template, files, and what the program prints; or a build with Vite. */
const programs = {
  cli: { template: "cli", prints: "Hello, Lith!\n" },
  lapis: { template: "lapis" },
  components: { template: "lapis", needs: ["@lapisui/kit", "@lapisui/primitives"], files: { ...KIT,
    "src/main.tsx": 'import { render } from "@lapisui/core";\nimport { Button } from "@lapisui/kit";\nconst app = render(() => <Button onClick={() => console.log("pressed")}>Hello</Button>, { width: 480, height: 320 });\nawait app.closed;\n' } },
  editor: { template: "lapis", needs: ["@lapisui/editor"], files: {
    "src/main.tsx": 'import { render, Text } from "@lapisui/core";\nimport { editor } from "@lapisui/editor";\nconsole.log(typeof editor);\nconst app = render(() => <Text>editor</Text>, { width: 480, height: 320 });\nawait app.closed;\n' } },
  capabilities: { template: "lapis", needs: ["@lapisui/clipboard", "@lapisui/biometrics"], files: {
    "src/main.tsx": 'import { render, Text } from "@lapisui/core";\nimport { writeText } from "@lapisui/clipboard";\nimport * as biometrics from "@lapisui/biometrics";\nconsole.log(typeof biometrics);\nconst app = render(() => <Text onClick={() => { void writeText("x"); }}>copy</Text>, { width: 480, height: 320 });\nawait app.closed;\n' } },
  http: { template: "cli", needs: ["@typelith/http"], files: {
    "src/main.ts": 'import { connect, listenLocal, local, serve } from "@typelith/http";\nconst server = serve(await listenLocal("./s"), () => new Response("over HTTP/2"));\nconst c = await connect(local("./s"));\nconsole.log(await (await c.fetch("/")).text());\nawait c.close();\nawait server.close();\n' },
    prints: "over HTTP/2\n" },
  // a package that this toolchain is too old for
  older: { template: "cli", needs: ["@typelith/http"], files: { "src/main.ts": 'import { serve } from "@typelith/http";\nconsole.log(typeof serve);\n' }, wants: "999.0.0" },
  db: { template: "cli", needs: ["@typelith/db"], files: {
    "src/main.ts": 'import { defineSchema, query } from "@typelith/db";\nimport { openSync } from "@typelith/db/sqlite";\nconst schema = defineSchema({ dialect: "sqlite", migrations: [{ version: 1, name: "init", sql: "create table notes (id integer primary key, body text not null);\\n" }] });\nconst db = openSync("./n.sqlite", { schema });\ndb.close();\nconsole.log("opened");\nvoid query;\n' },
    prints: "opened\n" },
  image: { template: "cli", needs: ["@typelith/image"], files: {
    "src/main.ts": `import { probeImage } from "@typelith/image";\nconst info = await probeImage(Uint8Array.fromBase64("${PNG}"));\nconsole.log(info.width, info.height);\n` }, prints: "2 3\n" },
  i18n: { template: "cli", needs: ["@typelith/i18n"], manifest: { lith: { locales: ["en", "de"], i18n: { catalogs: "locales/{locale}.po" } } }, files: {
    "locales/en.po": 'msgid ""\nmsgstr ""\n"Language: en\\n"\n', "locales/de.po": 'msgid ""\nmsgstr ""\n"Language: de\\n"\n\nmsgid "Hello {name}"\nmsgstr "Hallo {name}"\n',
    "src/main.ts": 'import { i18n } from "@typelith/i18n";\nimport { t } from "@typelith/i18n/macro";\nconst greet = (name: string): string => t`Hello ${name}`;\nconsole.log(greet("Ada"));\nawait i18n.setLocale("de");\nconsole.log(greet("Ada"));\n' }, prints: "Hello Ada\nHallo Ada\n" },
  loro: { template: "cli", needs: ["@typelith/loro"], files: {
    "src/main.ts": 'import { LoroDoc } from "@typelith/loro";\nconst doc = new LoroDoc();\ndoc.getText("t").insert(0, "native");\nconsole.log(doc.getText("t").toString());\n' }, prints: "native\n" },
  "web-http": { vite: ["@typelith/http"], files: { "index.html": '<script type="module" src="/src/main.ts"></script>\n', "src/main.ts": 'import { serve } from "@typelith/http";\nconsole.log(serve);\n' }, contains: "only in native programs" },
  // The Web: what a Vite project gets of the same packages
  "web-lapis": { vite: ["@lapisui/core", "@lapisui/compiler", "@lapisui/kit", "@lapisui/primitives", "@lapisui/editor", "@typelith/i18n", "@typelith/loro", "@typelith/image", "@lapisui/clipboard"], files: { ...KIT,
    "index.html": '<!doctype html><div id="root"></div><script type="module" src="/src/main.tsx"></script>\n',
    "vite.config.mjs": 'import i18n from "@typelith/i18n/vite";\nimport lapis from "@lapisui/compiler/vite";\nexport default { plugins: [i18n(), lapis({ include: ["src"] })] };\n',
    "locales/en.po": 'msgid ""\nmsgstr ""\n"Language: en\\n"\n', "locales/de.po": 'msgid ""\nmsgstr ""\n"Language: de\\n"\n\nmsgid "Hello {name}"\nmsgstr "Hallo {name}"\n',
    "src/main.tsx": 'import "virtual:lapisui/styles.css";\nimport "virtual:lapisui/styles";\nimport { render, Text, View } from "@lapisui/core";\nimport { Button } from "@lapisui/kit";\nimport { editor } from "@lapisui/editor";\nimport { t } from "@typelith/i18n/macro";\nimport { LoroDoc } from "@typelith/loro";\nimport { probeImage } from "@typelith/image";\nimport { writeText } from "@lapisui/clipboard";\nconst who = "Ada";\nconsole.log(typeof editor, new LoroDoc(), probeImage, writeText);\nrender(() => <View><Text>{t`Hello ${who}`}</Text><Button>ok</Button></View>);\n' },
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

const failed = [];
for (const name of only) if (!(name in programs)) throw Error("there is no program " + name);
for (const [name, { template, needs = [], files = {}, manifest = {}, prints, vite, contains, wants }] of Object.entries(programs)) {
  if (only.length && !only.includes(name)) continue;
  const dir = join(temp.path, name), start = Date.now(), read = () => JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  try {
    if (template) await run(temp.path, lith, "init", name, "--template", template);
    else { mkdirSync(dir); writeFileSync(join(dir, "package.json"), JSON.stringify({ name, private: true, type: "module" })); }
    for (const [path, text] of Object.entries(files)) { mkdirSync(dirname(join(dir, path)), { recursive: true }); writeFileSync(join(dir, path), text); }
    writeFileSync(join(dir, "package.json"), JSON.stringify({ ...read(), ...manifest, lith: { ...read().lith, ...manifest.lith } }, null, 2));
    await run(dir, "npm", "install", ...(vite ? [...vite, "vite@8.4.3"] : needs));
    if (vite) {
      await run(dir, "npx", "vite", "build");
      if (!existsSync(join(dir, "dist/index.html"))) throw Error("vite build wrote no page");
      if (contains && !readdirSync(join(dir, "dist/assets")).some(file => readFileSync(join(dir, "dist/assets", file), "utf8").includes(contains))) throw Error("the page does not say: " + contains);
    } else if (wants) {
      const file = join(dir, "node_modules", needs[0], "package.json"), version = JSON.parse(readFileSync(join(prefix, RELEASE_FILE), "utf8")).version;
      if (version === "dev") { console.log(`NOT RUN  ${name}: the lith of a checkout has no version`); continue; }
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
server.close();
// not exit(), which would leave the temporary directory
if (failed.length) process.exitCode = 1;
