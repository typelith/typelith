import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
export const TEST262_COMMIT = 'd53ebc8b1931d9f1541e43d59650776e4b766248';

export const root = resolve(import.meta.dirname, "../..");
export const out = join(root, "out/ext-select");
// microsoft/TypeScript, the source of the conformance cases.
export const commit = "715a8bf8d11b6ffac48be74167ea8caefa09e7a7";
const sha = "6db8566044d1a3f5a68aac87806e09b2fe5d21f5869f3a74cfd8b7236ebaf5c8";
export function sources() {
  mkdirSync(out, { recursive: true });
  const archive = process.env.TEST262_ARCHIVE || join(out, "test262.tar.gz");
  const repo = process.env.LITH_TYPESCRIPT_REPO || join(process.env.HOME, ".cache/lith/typescript-repo");
  if (!existsSync(repo)) execFileSync("git", ["init", "-q", "--bare", repo]);
  try {
    execFileSync("git", ["-C", repo, "cat-file", "-e", commit + "^{commit}"], { stdio: "ignore" });
  } catch {
    execFileSync("git", ["-C", repo, "fetch", "-q", "--depth", "1", "https://github.com/microsoft/TypeScript", commit], { stdio: "inherit" });
  }
  if (!existsSync(archive)) {
    const tmp = archive + "." + process.pid;
    execFileSync("curl", ["-fsSL", "--retry", "3", "-o", tmp,
      "https://codeload.github.com/tc39/test262/tar.gz/" + TEST262_COMMIT]);
    renameSync(tmp, archive);
  }
  if (createHash("sha256").update(readFileSync(archive)).digest("hex") !== sha)
    throw Error("test262 archive SHA-256 mismatch");
  const dir = mkdtempSync(join(out, "upstream-"));
  try {
    execFileSync("tar", ["-xzf", archive, "-C", dir]);
    const cases = "tsc/testdata/tests/cases/conformance";
    const tar = execFileSync("git", ["-C", repo, "archive", commit, cases, "LICENSE.txt"], { maxBuffer: 100 << 20 });
    execFileSync("tar", ["-xf", "-", "-C", dir], { input: tar });
    return { tests: join(dir, "test262-" + TEST262_COMMIT, "test"), cases: join(dir, cases),
      close: () => rmSync(dir, { recursive: true }) };
  } catch (e) {
    rmSync(dir, { recursive: true });
    throw e;
  }
}
