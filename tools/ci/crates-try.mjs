// Writes native modules as a user does, with the packed crates, and builds a program that uses them: `cargo build`, `lith build`.
//
//   node tools/ci/crates-try.mjs [--packed <directory of crates.mjs>] [--toolchain <prefix>] [--rust <toolchain of rustup>]
//
// Without the options it packs this checkout, and takes its toolchain and its Rust.
//
// The crates and the program lie in a temporary directory, so nothing of this checkout is found, except the package of the database.
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { CRATES, pack } from "../build/crates.mjs";
import { nativeLith } from "../lib/native-lith.mjs";
import { mainVersion } from "./version.mjs";

const ROOT = resolve(import.meta.dirname, "../..");
const { values } = parseArgs({ options: { packed: { type: "string" }, toolchain: { type: "string" }, rust: { type: "string" } } });
const prefix = values.toolchain === undefined ? resolve(nativeLith(), "../..") : resolve(values.toolchain);
const rust = values.rust ?? readFileSync(join(ROOT, "rust-toolchain.toml"), "utf8").match(/^channel = "(.+)"$/m)[1];

using temp = mkdtempDisposableSync(join(tmpdir(), "crates-try-"));
const put = (path, text) => { mkdirSync(dirname(join(temp.path, path)), { recursive: true }); writeFileSync(join(temp.path, path), text); };
const packed = resolve(values.packed ?? join(temp.path, "packed"));
if (values.packed === undefined) pack(mainVersion(ROOT, "1", "0".repeat(40)), packed);
const set = JSON.parse(readFileSync(join(packed, "set.json"), "utf8")), [{ version }] = set;
mkdirSync(join(temp.path, "crates"));
for (const { file } of set) execFileSync("tar", ["-xzf", join(packed, file), "-C", join(temp.path, "crates")]);

// The requirement that the README tells a user. It has to find what main publishes, which is a version before a release
const [, requirement] = readFileSync(join(temp.path, "crates", `typelith-${version}`, "README.md"), "utf8").match(/^typelith = "(.+)"$/m);
// What a user writes; only the place of the crates is another, since they are not published yet
const crate = (name, source, dependencies = "") => {
  put(name + "/Cargo.toml", `[package]
name = "${name}"
version = "0.1.0"
edition = "2021"

[lib]
crate-type = ["staticlib"]

[dependencies]
typelith = "${requirement}"
${dependencies}

[patch.crates-io]
${CRATES.map(crate => `${crate} = { path = "../crates/${crate}-${version}" }`).join("\n")}
`);
  put(name + "/src/lib.rs", source);
};
crate("greeter", `lith::native_module!(name = "greeter", owner = "my-app");

#[lith::export]
pub fn greet(name: String) -> lith::Result<String> {
    if name.is_empty() {
        return Err("nobody to greet".into());
    }
    Ok(format!("hello {name}"))
}

#[lith::export]
pub async fn double(n: f64) -> lith::Result<f64> {
    Ok(n * 2.0)
}

/// What a module does with a Tokio of its own: a timer, a socket and a task, whatever the program did with the network.
#[lith::export]
pub async fn dial() -> lith::Result<String> {
    async fn run() -> std::io::Result<String> {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let address = listener.local_addr()?;
        let server = tokio::spawn(async move { listener.accept().await?.0.write_all(b"dialled").await });
        let mut said = String::new();
        tokio::net::TcpStream::connect(address).await?.read_to_string(&mut said).await?;
        server.await??;
        Ok(said)
    }
    Ok(run().await.map_err(|e| e.to_string())?)
}

#[lith::export]
pub fn adder(scope: &mut lith::Scope<'_>, by: f64) -> lith::Result<lith::Pinned<lith::Function<f64, f64>>> {
    lith::Function::new(scope, move |n: f64| Ok(n + by))?.pin()
}

#[lith::class]
#[repr(C)]
pub struct Counter {
    n: f64,
}

#[lith::methods]
impl Counter {
    #[lith(constructor)]
    pub fn new(start: f64) -> Counter {
        Counter { n: start }
    }
    pub fn add(&mut self, by: f64) -> f64 {
        self.n += by;
        self.n
    }
}
`, 'tokio = { version = "1", features = ["io-util", "net", "rt", "time"] }\n');
// The same Rust, the same dependencies: every symbol of these is in the other archive too
crate("second", `lith::native_module!(name = "second", owner = "my-app");

#[lith::export]
pub fn greet(name: String) -> String {
    format!("bye {name}")
}

#[lith::export]
pub fn apply(scope: &mut lith::Scope<'_>, f: lith::Pinned<lith::Function<f64, f64>>, n: f64) -> lith::Result<f64> {
    f.get(scope)?.call(scope, n)
}

#[lith::export]
pub async fn half(n: f64) -> lith::Result<f64> {
    Ok(n / 2.0)
}
`);
const env = { ...process.env, RUSTUP_TOOLCHAIN: rust, CARGO_TARGET_DIR: join(temp.path, "target"), LITH_HOME: prefix, LITH_CACHE_DIR: join(temp.path, "cache") };
for (const name of ["CARGO_ENCODED_RUSTFLAGS", "RUSTFLAGS", "LITH_TOOLCHAIN"]) delete env[name];
const run = (dir, command, ...args) => execFileSync(command, args, { cwd: join(temp.path, dir), env, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], maxBuffer: 64 << 20 });
for (const name of ["greeter", "second"]) {
  run(name, "cargo", "build", "--release");
  // with a source it would be a published one, and the packed crates were not tried
  const lock = readFileSync(join(temp.path, name, "Cargo.lock"), "utf8");
  for (const crate of CRATES) if (!lock.includes(`name = "${crate}"\nversion = "${version}"\n`) || lock.includes(`name = "${crate}"\nversion = "${version}"\nsource`)) throw Error(`Cargo did not take the packed ${crate} ${version} for "${requirement}"`);
}

const lith = join(prefix, "bin/lith");
run(".", lith, "init", "my-app", "--template", "cli");
const manifest = JSON.parse(readFileSync(join(temp.path, "my-app/package.json"), "utf8"));
put("my-app/package.json", JSON.stringify({ ...manifest, lith: { ...manifest.lith, lib: ["greeter", "second", "carried"].map(name => `../target/release/lib${name}.a`) } }, null, 2));
cpSync(join(ROOT, "packages/db"), join(temp.path, "my-app/node_modules/@typelith/db"), { recursive: true, filter: path => !/[\\/](?:node_modules|test)$/.test(path) });
put("my-app/src/main.ts", `import { adder, Counter, dial, double, greet } from "lith:native:greeter";
import { apply, greet as leave, half } from "lith:native:second";
import { dial as carried, sum, threads } from "lith:native:carried";
import { defineSchema } from "@typelith/db";
import { openSync } from "@typelith/db/sqlite";
import { serve } from "lith:http";

console.log(greet("world"), leave("world"));
console.log(await double(21), await half(21));
const counter = new Counter(40);
counter.add(1);
console.log(counter.add(1), apply(adder(5), 1), apply(n => n * 3, 2));
try { greet(""); } catch (error) { console.log(error instanceof Error ? error.message : "no Error"); }
const schema = defineSchema({ dialect: "sqlite", migrations: [{ version: 1, name: "init", sql: "create table notes (id integer primary key);\\n" }] });
openSync("./notes.sqlite", { schema }).close();
console.log("a database beside them", new Intl.NumberFormat("en").format(1234.5));
console.log(await dial());
const server = await serve({ port: 0, fetch: () => new Response("fetched") });
console.log(await (await fetch("http://127.0.0.1:" + server.port + "/")).text());
console.log(await dial());
const before = threads();
console.log(await carried(), threads() <= before ? "without a new thread" : "with new threads", await sum());
await server.close();
`);
// The same again on one Tokio: `lith init --rust` on a crate that is there, with the patch of the toolchain and Tokio of crates.io
crate("carried", `lith::native_module!(name = "carried", owner = "my-app");

#[lith::export]
pub async fn dial() -> lith::Result<String> {
    async fn run() -> std::io::Result<String> {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let address = listener.local_addr()?;
        let server = tokio::spawn(async move { listener.accept().await?.0.write_all(b"carried").await });
        let mut said = String::new();
        tokio::net::TcpStream::connect(address).await?.read_to_string(&mut said).await?;
        server.await??;
        Ok(said)
    }
    Ok(run().await.map_err(|e| e.to_string())?)
}

#[lith::export]
pub async fn sum() -> lith::Result<f64> {
    Ok(tokio::task::spawn_blocking(|| (1..=8).sum::<i32>()).await.map_err(|e| e.to_string())?.into())
}

/// Of the program; 0 where Linux is not there to tell.
#[lith::export]
pub fn threads() -> f64 {
    std::fs::read_dir("/proc/self/task").map_or(0.0, |all| all.count() as f64)
}
`, 'tokio = { version = "1", features = ["io-util", "net", "rt", "time"] }\n');
run(".", process.execPath, join(ROOT, "tools/tokio-patch.mjs"), "check");
put("carried/package.json", '{ "name": "my-app" }\n');
run("carried", "cargo", "generate-lockfile");
run("carried", lith, "init", "--rust", "--yes");
run("carried", "cargo", "build", "--release");
const wanted = "hello world bye world\n42 10.5\n42 6 6\nnobody to greet\na database beside them 1,234.5\ndialled\nfetched\ndialled\ncarried without a new thread 36\n";
run("my-app", lith, "check");
for (const mode of ["--dev", "--release"]) {
  const { stderr } = spawnSync(lith, ["build", mode, "-o", "program"], { cwd: join(temp.path, "my-app"), env, encoding: "utf8", stdio: ["ignore", "ignore", "pipe"] });
  // Of the two modules with async functions and a Tokio of their own, and once for each
  const noted = stderr.split("\n").filter(line => line.startsWith("note: ")).map(line => ["greeter", "second", "carried"].find(name => line.includes(`lib${name}.a starts threads`)));
  if (noted.join() !== (mode === "--dev" ? "greeter,second" : "")) throw Error("the build says " + stderr);
  const printed = run("my-app", join(temp.path, "my-app/program"));
  if (printed !== wanted) throw Error(`the program built with ${mode} printed ${JSON.stringify(printed)}, not ${JSON.stringify(wanted)}`);
}
if (!existsSync(join(temp.path, "my-app/notes.sqlite"))) throw Error("the program made no database");
console.log(`PASS  typelith ${version} with Rust ${run("greeter", "rustc", "--version").split(" ")[1]}`);
