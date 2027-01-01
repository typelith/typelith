import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const target = "thumbv8m.main-none-eabihf";
const which = name => spawnSync("sh", ["-c", "command -v " + name], { encoding: "utf8" }).stdout.trim();
const bash = which("bash");

test("embedded32 reports exactly the missing prerequisites before building offline", t => {
  const dir = mkdtempSync(join(tmpdir(), "embedded32-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // The script finds what `setup` staged in the cache next to its checkout, which no variable turns off. It runs from a
  // copy of its files in the shape of a checkout, so that cache is empty on every host.
  const repo = join(dir, "repo");
  for (const file of ["tests/embedded32/run.sh", "tools/embedded32/embedded32.mjs", "tools/embedded32/embedded32.json",
    "packages/host-node/src/cache-root.mjs", "packages/compiler/src/driver/project/host-support.ts", "packages/compiler/package.json"]) {
    cpSync(new URL("../../" + file, import.meta.url), join(repo, file));
  }
  mkdirSync(join(repo, ".git"));
  const lib = join(dir, "lib/rustlib", target, "lib");
  mkdirSync(lib, { recursive: true });
  symlinkSync(process.execPath, join(dir, "node"));
  symlinkSync(which("dirname"), join(dir, "dirname"));
  writeFileSync(join(dir, "rustc"), '#!/bin/sh\necho "$LITH_CACHE_DIR"\n', { mode: 0o755 });
  writeFileSync(join(dir, "mkdir"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  for (const cmd of ["python3", "curl"]) {
    writeFileSync(join(dir, cmd), '#!/bin/sh\necho "unexpected provisioning: $*" >&2\nexit 1\n', { mode: 0o755 });
  }
  function run() {
    return spawnSync(bash, ["tests/embedded32/run.sh"], {
      cwd: repo, encoding: "utf8",
      env: { PATH: dir, LITH_CACHE_DIR: dir },
    });
  }
  const setup = "run node tools/embedded32/embedded32.mjs setup";
  const llvm = "set LITH_LLVM to the bin of an LLVM (tools/build/llvm-release.mjs)";
  function check(missing, advice = setup) {
    const r = run();
    assert.equal(r.status, 2, r.stderr);
    assert.equal(r.stderr.trim(), `NOT-RUN embedded32: missing ${missing}; ${advice}`);
  }
  check(`rust-std (${target}), qemu-system-arm, clang, llvm-readelf, llvm-nm`, `${setup}; ${llvm}`);
  for (const tool of ["clang", "llvm-readelf", "llvm-nm"]) symlinkSync(process.execPath, join(dir, tool));
  check(`rust-std (${target}), qemu-system-arm`);
  symlinkSync(process.execPath, join(dir, "qemu-system-arm"));
  check(`rust-std (${target})`);
  rmSync(join(dir, "qemu-system-arm"));
  writeFileSync(join(lib, "libcore-test.rlib"), "");
  check("qemu-system-arm");

  symlinkSync(process.execPath, join(dir, "qemu-system-arm"));
  rmSync(join(dir, "llvm-nm"));
  check("llvm-nm", llvm);
  symlinkSync(process.execPath, join(dir, "llvm-nm"));
  // Status 2 is reserved for preflight, even if a compiler also exits 2.
  writeFileSync(join(dir, "rustc"), `#!/bin/sh
if [ "$*" = "--print sysroot" ]; then echo "$LITH_CACHE_DIR"; exit 0; fi
echo "error: probe compilation failed" >&2
exit 2
`);
  const r = run();
  assert.equal(r.status, 1, r.stderr);
  assert.equal(r.stderr.trim(), "error: probe compilation failed");
});
