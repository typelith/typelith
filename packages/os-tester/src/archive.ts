import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createRequire } from "node:module";

function publishIfNewer(source: string, file: string) {
  if (existsSync(file)) {
    const a = statSync(source), b = statSync(file);
    if (a.size === b.size && a.mtimeMs <= b.mtimeMs) return;
  }
  const tmp = file + "." + process.pid;
  mkdirSync(dirname(file), { recursive: true });
  copyFileSync(source, tmp);
  renameSync(tmp, file);
}

function places(lithRoot: string) {
  const cwd = resolve(lithRoot);
  const triple = execFileSync("rustc", ["-vV"], { cwd, encoding: "utf8" }).match(/^host: (\S+)$/m)?.[1];
  if (!triple) throw Error("rustc did not identify the host");
  const skipBuild = process.env.LITH_OS_TESTER_SKIP_BUILD === "1";
  return { cwd, triple, skipBuild, root: join(cwd, "out/os-tester", triple), target: join(cwd, "target/os-tester") };
}

/** The process that asks for access and posts the events. */
export function ensureOsTesterHelper(lithRoot: string) {
  const { cwd, triple, skipBuild, root, target } = places(lithRoot);
  const helper = join(root, "bin/lapis-os-tester");
  if (!skipBuild || !existsSync(helper)) {
    execFileSync("cargo", ["build", "--locked", "-p", "lapis-os-tester", "--release", "--target", triple],
      { cwd, stdio: "inherit", env: { ...process.env, CARGO_TARGET_DIR: target } });
    publishIfNewer(join(target, triple, "release/lapis-os-tester"), helper);
  }
  return helper;
}

export function ensureOsTesterArtifacts({ lithRoot }: { lithRoot: string }) {
  const { cwd, triple, skipBuild, root, target } = places(lithRoot);
  const archive = join(root, "archive/liblith-os-tester.a");
  mkdirSync(dirname(archive), { recursive: true });
  if (readdirSync(dirname(archive)).some(name => name.endsWith(".a") && name !== "liblith-os-tester.a"))
    throw Error("Unexpected sibling archive in " + dirname(archive));
  if (!skipBuild || !existsSync(archive)) {
    execFileSync(process.execPath, ["tools/lapis/gen-style-fields.mjs"], { cwd, stdio: "inherit" });
    execFileSync(process.execPath, ["tools/build/quickjs.mjs"], { cwd, stdio: "inherit" });
    const { archiveBuild } = createRequire(import.meta.url)(join(cwd, "tools/build/liblith-cas.mjs"));
    const { args, env } = archiveBuild(triple);
    execFileSync("cargo", ["build", ...args, "-p", "lith-prebuild", "--lib", "--features", "os-tester"],
      { cwd, env: { ...env, CARGO_TARGET_DIR: target }, stdio: "inherit" });
    publishIfNewer(join(target, triple, "lith/liblith_prebuild.a"), archive);
  }
  return { archive, helper: ensureOsTesterHelper(lithRoot) };
}
