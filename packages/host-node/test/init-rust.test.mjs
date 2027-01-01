// `lith init --rust` with a real Cargo, without the network: a registry in a directory has a small crate under the name of the real one. The real
// crates and a program that runs are in tools/ci/crates-try.mjs.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import "../src/ts-loader.mjs";
import { runCli } from "../../compiler/src/driver/cli.ts";
import { createNodeCliHost } from "../src/cli-host.mjs";

function machine() {
  const temp = mkdtempDisposableSync(join(tmpdir(), "init-rust-")), root = realpathSync(temp.path);
  const put = (path, text) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); };
  const read = path => readFileSync(join(root, path), "utf8"), has = path => existsSync(join(root, path));
  for (const version of ["0.2.0", "0.3.0"]) {
    const dir = `registry/typelith-${version}/`;
    put(dir + "Cargo.toml", crate("typelith", "", version));
    put(dir + "src/lib.rs", "");
    put(dir + "liblith.toml", "# flags of " + version + "\n");
    put(dir + "rust-toolchain.toml", "# Rust of " + version + "\n" + readFileSync(new URL("../../../rust-toolchain.toml", import.meta.url), "utf8"));
    put(dir + ".cargo-checksum.json", '{"files":{},"package":"' + "0".repeat(64) + '"}');
  }
  put(".cargo/config.toml", '[source.crates-io]\nreplace-with = "here"\n[source.here]\ndirectory = "registry"\n');
  put("rust-toolchain.toml", readFileSync(new URL("../../../rust-toolchain.toml", import.meta.url), "utf8"));
  const release = version => put("toolchain/share/lith/release.json", JSON.stringify({ version }));
  release("0.2.0");
  const run = async (dir, status, ...args) => {
    const host = createNodeCliHost(), said = [];
    host.commands = { ...host.commands, prefix: join(root, "toolchain") };
    host.cwd = () => root;
    host.stdout = text => { said.push(text); };
    host.stderr = text => { said.push(text); };
    assert.equal(await runCli(host, ["init", dir, "--rust", ...args]), status, said.join(""));
    return said.join("");
  };
  /** Which crates Cargo builds the package in `dir` with. */
  const built = dir => JSON.parse(execFileSync("cargo", ["metadata", "--format-version", "1"], { cwd: join(root, dir), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }))
    .packages.map(p => p.name + " " + p.version).sort().join();
  return { put, read, has, run, built, release, [Symbol.dispose]: () => temp[Symbol.dispose]() };
}
const npm = JSON.stringify({ name: "app", lith: { editorTypes: true } }, null, 4) + "\n";
const crate = (name, more = "", version = "0.1.0") => `[package]\nname = "${name}"\nversion = "${version}"\nedition = "2021"\n${more}`;

test("a new project, a second run, a new toolchain", async () => {
  using m = machine();
  assert.match(await m.run("app", 0, "--dry-run"), /cargo init --lib --name app\n[^]*Nothing was changed\n$/);
  assert.equal(m.has("app"), false);
  await m.run("app", 0);
  assert.match(m.read("app/src/lib.rs"), /^lith::native_module!\(name = "app", owner = "app"\);\n/);
  assert.equal(JSON.parse(m.read("app/package.json")).lith.lib, "target/release/libapp.a");
  assert.equal(m.read("app/.gitignore"), "/target/\n");
  assert.ok(m.has("app/src/main.ts"));
  assert.equal(m.read("app/.cargo/config.toml"), "# flags of 0.2.0\n");
  assert.match(m.read("app/rust-toolchain.toml"), /^# Rust of 0\.2\.0\n/);
  assert.match(m.read("app/Cargo.toml"), /\[dependencies\]\ntypelith = "0\.2\.0"\n\n\[lib\]\ncrate-type = \["staticlib"\]\n$/);
  assert.equal(m.built("app"), "app 0.1.0,typelith 0.2.0");
  const files = ["Cargo.toml", "Cargo.lock", "package.json", ".gitignore"].map(file => "app/" + file), before = files.map(m.read);
  assert.match(await m.run("app", 0), /^Nothing to do\n$/);
  assert.deepEqual(files.map(m.read), before);

  m.release("0.3.0");
  assert.match(await m.run("app", 1), /cargo add typelith@0\.3\.0\n[^]*Nothing was changed\. [^]*Run the command again with --yes/);
  assert.deepEqual(files.map(m.read), before);
  await m.run("app", 0, "--yes");
  assert.match(m.read("app/Cargo.toml"), /typelith = "0\.3\.0"/);
  assert.equal(m.built("app"), "app 0.1.0,typelith 0.3.0");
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

test("a member of a workspace", async () => {
  using m = machine();
  const text = '[workspace]\nmembers = ["crates/*"]\nresolver = "2"\n';
  m.put("Cargo.toml", text);
  m.put("crates/old/Cargo.toml", crate("old", '[dependencies]\ntypelith = "0.2.0"\n'));
  m.put("crates/old/src/lib.rs", "");
  m.put("crates/app/package.json", npm);
  await m.run("crates/app", 0, "--yes");
  assert.equal(m.built("crates/app"), "app 0.1.0,old 0.1.0,typelith 0.2.0");
  assert.equal(JSON.parse(m.read("crates/app/package.json")).lith.lib, "../../target/release/libapp.a");
  assert.equal(m.read("Cargo.toml"), text);
  assert.equal(m.read(".gitignore"), "/target/\n");
  assert.match(await m.run(".", 1, "--yes"), /is a workspace and no package/);
});

test("a new member asks before the files of the workspace are changed", async () => {
  using m = machine();
  await m.run("app", 0);
  m.put("app/Cargo.toml", m.read("app/Cargo.toml") + "\n[workspace]\n");
  assert.match(await m.run("app/more", 1), /would be changed: [^\n]*app.Cargo\.toml/);
  assert.equal(m.has("app/more/Cargo.toml"), false);
  await m.run("app/more", 0, "--yes");
  assert.equal(m.built("app/more"), "app 0.1.0,more 0.1.0,typelith 0.2.0");
});

test("a crate that is there keeps what it says", async () => {
  using m = machine();
  const text = crate("app", '[dependencies]\ntypelith = "0.2.0"\n\n[profile.release]\ndebug = true\n');
  m.put("app/package.json", npm);
  m.put("app/Cargo.toml", text);
  m.put("app/src/lib.rs", "// mine\n");
  await m.run("app", 0, "--dry-run");
  assert.equal(m.has("app/Cargo.lock"), false);
  await m.run("app", 0, "--yes");
  assert.equal(m.built("app"), "app 0.1.0,typelith 0.2.0");
  assert.equal(m.read("app/Cargo.toml"), text + '\n[lib]\ncrate-type = ["lib", "staticlib"]\n');
  assert.equal(m.read("app/src/lib.rs"), "// mine\n");
  assert.equal(JSON.parse(m.read("app/package.json")).lith.lib, "target/release/libapp.a");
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
