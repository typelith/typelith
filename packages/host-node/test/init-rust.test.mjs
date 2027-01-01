// `lith init --rust` with a real Cargo, without the network: a registry in a directory has small crates under the names of the real ones, and the
// toolchain a small patch for that Tokio. The real patch, the real crates and a program that runs are in tools/ci/crates-try.mjs.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import "../src/ts-loader.mjs";
import { runCli } from "../../compiler/src/driver/cli.ts";
import { TOKIO_VERSION } from "../../compiler/src/driver/commands/rust.ts";
import { createNodeCliHost } from "../src/cli-host.mjs";

const PATCH = `A patch.
--- a/src/lib.rs
+++ b/src/lib.rs
@@ -1,1 +1,2 @@
 // stock
+pub mod hosted;
--- /dev/null
+++ b/src/hosted.rs
@@ -0,0 +1,1 @@
+// ours
`;
const BLOCK = `# Tokio on the threads of the program: third_party/tokio/typelith.json\n[patch.crates-io.tokio]\npath = "third_party/tokio"\n`;

function machine() {
  const temp = mkdtempDisposableSync(join(tmpdir(), "init-rust-")), root = realpathSync(temp.path);
  const put = (path, text) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); };
  const read = path => readFileSync(join(root, path), "utf8"), has = path => existsSync(join(root, path));
  const crate = (name, version, dependencies = "") => {
    const dir = `registry/${name}-${version}/`;
    put(dir + "Cargo.toml", `[package]\nname = "${name}"\nversion = "${version}"\nedition = "2021"\n[dependencies]\n${dependencies}`);
    put(dir + "src/lib.rs", "// stock\n");
    put(dir + "LICENSE", "MIT\n");
    put(dir + "CHANGELOG.md", "not for the project\n");
    put(dir + ".cargo-checksum.json", '{"files":{},"package":"' + "0".repeat(64) + '"}');
  };
  for (const version of ["1.54.0", TOKIO_VERSION, "1.99.0"]) crate("tokio", version);
  crate("typelith", "0.2.0", 'tokio = "1.54"\n');
  crate("typelith", "0.3.0", 'tokio = "1.54"\n');
  crate("extra", "1.0.0");
  crate("picky", "1.0.0", 'tokio = "=1.54.0"\n');
  put(".cargo/config.toml", '[source.crates-io]\nreplace-with = "here"\n[source.here]\ndirectory = "registry"\n');
  put("rust-toolchain.toml", readFileSync(new URL("../../../rust-toolchain.toml", import.meta.url), "utf8"));
  const release = version => put("toolchain/share/lith/release.json", JSON.stringify({ version }));
  release("0.2.0");
  put(`toolchain/share/lith/tokio-${TOKIO_VERSION}.patch`, PATCH);
  const cargo = (dir, ...args) => execFileSync("cargo", args, { cwd: join(root, dir), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const run = async (dir, status, ...args) => {
    const host = createNodeCliHost(), said = [];
    host.commands = { ...host.commands, prefix: join(root, "toolchain") };
    host.cwd = () => root;
    host.stdout = text => { said.push(text); };
    host.stderr = text => { said.push(text); };
    assert.equal(await runCli(host, ["init", dir, "--rust", ...args]), status, said.join(""));
    return said.join("");
  };
  /** Which Tokio Cargo builds the package in `dir` with. */
  const tokio = dir => JSON.parse(cargo(dir, "metadata", "--format-version", "1")).packages.filter(p => p.name === "tokio").map(p => p.source === null ? "ours " + p.version : p.version).join();
  // Cargo keeps what the file says; its own `update --precise` does nothing for a registry in a directory
  const lock = (dir, version) => { cargo(dir, "generate-lockfile"); put(dir + "/Cargo.lock", read(dir + "/Cargo.lock").replace(/(name = "tokio"\nversion = ")[^"]+/, "$1" + version)); };
  return { root, put, read, has, run, cargo, tokio, lock, release, [Symbol.dispose]: () => temp[Symbol.dispose]() };
}
const npm = JSON.stringify({ name: "app", lith: { editorTypes: true } }, null, 4) + "\n";
const crate = (name, more = "") => `[package]\nname = "${name}"\nversion = "0.1.0"\nedition = "2021"\n${more}`;

test("a new project, a second run, a new toolchain", async () => {
  using m = machine();
  assert.match(await m.run("app", 0, "--dry-run"), /cargo init --lib --name app\n[^]*Nothing was changed\n$/);
  assert.equal(m.has("app"), false);
  await m.run("app", 0);
  assert.match(m.read("app/src/lib.rs"), /^lith::native_module!\(name = "app", owner = "app"\);\n/);
  assert.equal(JSON.parse(m.read("app/package.json")).lith.lib, "target/release/libapp.a");
  assert.equal(m.read("app/.gitignore"), "/target/\n");
  assert.ok(m.has("app/src/main.ts"));
  assert.equal(m.tokio("app"), "ours " + TOKIO_VERSION);
  assert.equal(m.read("app/third_party/tokio/src/lib.rs"), "// stock\npub mod hosted;\n");
  assert.equal(m.read("app/third_party/tokio/src/hosted.rs"), "// ours\n");
  assert.equal(m.has("app/third_party/tokio/CHANGELOG.md"), false);
  assert.ok(m.read("app/Cargo.toml").endsWith("\n\n" + BLOCK));
  const files = ["Cargo.toml", "Cargo.lock", "package.json", ".gitignore", "third_party/tokio/typelith.json"].map(file => "app/" + file), before = files.map(m.read);
  assert.match(await m.run("app", 0), /^Nothing to do\n$/);
  assert.deepEqual(files.map(m.read), before);

  // Its own version and its own patch are what a second run renews
  m.release("0.3.0");
  m.put(`toolchain/share/lith/tokio-${TOKIO_VERSION}.patch`, PATCH.replace("+// ours", "+// ours, again"));
  assert.match(await m.run("app", 1), /cargo add typelith@0\.3\.0\n[^]*Nothing was changed\. [^]*Run the command again with --yes/);
  assert.deepEqual(files.map(m.read), before);
  await m.run("app", 0, "--yes");
  assert.match(m.read("app/Cargo.toml"), /typelith = "0\.3\.0"/);
  assert.equal(m.read("app/third_party/tokio/src/hosted.rs"), "// ours, again\n");
  assert.equal(m.read("app/Cargo.toml").split("[patch.crates-io.tokio]").length, 2);

  // Not what somebody changed, in other than the ends of its lines
  m.put(`toolchain/share/lith/tokio-${TOKIO_VERSION}.patch`, PATCH);
  m.put("app/third_party/tokio/src/lib.rs", m.read("app/third_party/tokio/src/lib.rs").replaceAll("\n", "\r\n"));
  await m.run("app", 0, "--yes");
  assert.equal(m.read("app/third_party/tokio/src/hosted.rs"), "// ours\n");
  m.put(`toolchain/share/lith/tokio-${TOKIO_VERSION}.patch`, PATCH.replace("+// ours", "+// third"));
  m.put("app/third_party/tokio/src/lib.rs", "// mine\n");
  assert.match(await m.run("app", 0, "--yes"), /Skipped: [^\n]*was changed since/);
  assert.equal(m.read("app/third_party/tokio/src/lib.rs"), "// mine\n");
});

test("an npm project keeps its files, and gets them changed only with --yes", async () => {
  using m = machine();
  m.put("app/package.json", npm);
  m.put("app/.gitignore", "node_modules");
  assert.match(await m.run("app", 1), /would be changed: [^\n]*package\.json, [^\n]*\.gitignore/);
  assert.equal(m.has("app/Cargo.toml"), false);
  await m.run("app", 0, "--yes");
  assert.equal(m.read("app/package.json"), JSON.stringify({ name: "app", lith: { editorTypes: true, lib: "target/release/libapp.a" } }, null, 4) + "\n");
  assert.equal(m.read("app/.gitignore"), "node_modules\n\n/target/\n");
  assert.equal(m.has("app/tsconfig.json"), false);
});

test("a member of a workspace: the patch is the business of the root", async () => {
  for (const [members, excluded] of [['["crates/*"]', false], ['["crates/*", "third_party/*"]', true]]) {
    using m = machine();
    m.put("Cargo.toml", `[workspace]\nmembers = ${members}\nresolver = "2"\n\n[patch.crates-io]\nextra = { path = "registry/extra-1.0.0" }\n`);
    m.put("crates/old/Cargo.toml", crate("old", '[dependencies]\ntypelith = "0.2.0"\nextra = "1"\n'));
    m.put("crates/old/src/lib.rs", "");
    if (excluded) { m.put("third_party/other/Cargo.toml", crate("other")); m.put("third_party/other/src/lib.rs", ""); }
    m.lock(".", "1.54.0");
    assert.equal(m.tokio("."), "1.54.0");
    m.put("crates/app/package.json", npm);
    await m.run("crates/app", 0, "--yes");
    assert.equal(m.tokio("crates/app"), "ours " + TOKIO_VERSION);
    assert.equal(JSON.parse(m.read("crates/app/package.json")).lith.lib, "../../target/release/libapp.a");
    assert.ok(m.read("Cargo.toml").endsWith(BLOCK));
    assert.equal(m.read("Cargo.toml").includes('exclude = ["third_party/tokio"]'), excluded);
    assert.equal(m.has("crates/app/third_party"), false);
    assert.match(await m.run(".", 1, "--yes"), /is a workspace and no package/);
  }
});

test("a workspace that excludes something already gets the advice, and keeps its files", async () => {
  using m = machine();
  const text = '[workspace]\nmembers = ["crates/*", "third_party/*"]\nexclude = ["third_party/skip"]\nresolver = "2"\n';
  m.put("Cargo.toml", text);
  for (const dir of ["crates/old", "third_party/other"]) {
    m.put(dir + "/Cargo.toml", crate(dir.split("/")[1], '[dependencies]\ntypelith = "0.2.0"\n'));
    m.put(dir + "/src/lib.rs", "");
  }
  m.lock(".", "1.54.0");
  m.put("crates/app/package.json", npm);
  const said = await m.run("crates/app", 0, "--yes"), lock = m.read("Cargo.lock");
  assert.match(said, /\nSkipped: Tokio stays as it is[^\n]*: a pattern in members of [^\n]* takes third_party\/tokio [^\n]*add exclude = \["third_party\/tokio"\] to \[workspace\]/);
  assert.equal(m.read("Cargo.toml"), text);
  assert.equal(m.has("third_party/tokio"), false);
  assert.equal(m.tokio("."), "1.54.0");
  assert.equal(m.read("Cargo.lock"), lock, "Cargo has nothing to add to what was put back");
  assert.equal(JSON.parse(m.read("crates/app/package.json")).lith.lib, "../../target/release/libapp.a");
});

test("a new member asks before the files of the workspace are changed, and leaves an edited Tokio alone", async () => {
  using m = machine();
  await m.run("app", 0);
  m.put("app/Cargo.toml", m.read("app/Cargo.toml") + "\n[workspace]\n");
  assert.match(await m.run("app/more", 1), /would be changed: [^\n]*app.Cargo\.toml/);
  assert.equal(m.has("app/more/Cargo.toml"), false);
  m.put(`toolchain/share/lith/tokio-${TOKIO_VERSION}.patch`, PATCH.replace("+// ours", "+// again"));
  m.put("app/third_party/tokio/src/lib.rs", "// mine\n");
  assert.match(await m.run("app/more", 0, "--yes"), /Skipped: [^\n]*was changed since/);
  assert.equal(m.read("app/third_party/tokio/src/lib.rs"), "// mine\n");
});

test("what else decides on Tokio wins, and the rest is done", async () => {
  const CASES = {
    "a newer one in Cargo.lock": { version: "1.99.0", says: /Cargo\.lock has Tokio 1\.99\.0, and the patch of this toolchain fits/ },
    "a pin": { dependencies: 'picky = "1"\n', version: "1.54.0", says: /picky/ },
    "a patch of the user": { more: '[patch.crates-io]\ntokio = { path = "../mine" }\n', says: /Cargo takes Tokio 1\.55\.9 from [^\n]*mine/ },
    "a folder of the user": { folder: true, version: TOKIO_VERSION, says: /third_party.tokio is there, and not from lith init/ },
  };
  for (const [name, { version, dependencies = "", more = "", folder, says }] of Object.entries(CASES)) {
    using m = machine();
    m.put("app/package.json", npm);
    m.put("mine/Cargo.toml", crate("tokio").replace("0.1.0", "1.55.9"));
    m.put("mine/src/lib.rs", "");
    m.put("app/Cargo.toml", crate("app", `[dependencies]\ntypelith = "0.2.0"\n${dependencies}${more}`));
    m.put("app/src/lib.rs", "// mine\n");
    if (folder) m.put("app/third_party/tokio/Cargo.toml", "");
    if (version !== undefined) m.lock("app", version);
    const used = m.tokio("app"), lock = m.read("app/Cargo.lock");
    const said = await m.run("app", 0, "--yes");
    assert.match(said.split("\n").slice(-6).join("\n"), says, name);
    assert.match(said, /\nSkipped: Tokio stays as it is/, name);
    assert.equal(m.tokio("app"), used, name);
    assert.equal(m.read("app/Cargo.lock"), lock, name);
    assert.equal(m.read("app/Cargo.toml"), crate("app", `[dependencies]\ntypelith = "0.2.0"\n${dependencies}${more}\n[lib]\ncrate-type = ["lib", "staticlib"]\n`), name);
    assert.equal(m.read("app/src/lib.rs"), "// mine\n");
    assert.equal(m.has("app/third_party/tokio/typelith.json"), false, name);
    assert.equal(JSON.parse(m.read("app/package.json")).lith.lib, "target/release/libapp.a");
  }
});

test("a crate of another kind is not changed", async () => {
  for (const [lib, says] of [['[lib]\ncrate-type = ["cdylib"]\n', /builds cdylib\. A native module needs "staticlib"/], ['[lib]\nname = "other"\n', /has a \[lib\] already: add crate-type/]]) {
    using m = machine();
    const text = crate("app", `[dependencies]\ntypelith = "0.2.0"\n${lib}`);
    m.put("app/package.json", npm);
    m.put("app/Cargo.toml", text);
    m.put("app/src/lib.rs", "");
    assert.match(await m.run("app", 1, "--yes"), says);
    assert.equal(m.read("app/Cargo.toml"), text);
    assert.equal(m.read("app/package.json"), npm);
  }
});
