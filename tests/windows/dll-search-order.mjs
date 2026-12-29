// Security proof (Windows only): proves lith:ffi dlopen (LoadLibraryExW) and standalone binaries
// (SetDefaultDllDirectories) do NOT search the current working directory for DLLs (defending against CWD DLL hijacking),
// while explicit absolute paths (with \ or /) continue to work, and neither the Node driver nor native lith.exe loads
// decoy LLVM-C.dll / lith_orc_remote.dll from CWD.
//   node tests/windows/dll-search-order.mjs
// Exit 0 only when every check ran and passed; off Windows it exits 2 with the reason (never a silent pass).
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { nativeLith } from "../../tools/lib/native-lith.mjs";

const LITH = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
if (process.platform !== "win32") {
  console.error("NOT-RUN: needs Windows");
  process.exit(2);
}

const llvmBin = process.env.LITH_LLVM ?? "C:\\lith-tools\\llvm\\bin";
const clang = join(llvmBin, "clang.exe");
if (!existsSync(clang)) {
  console.error(`NOT-RUN: ${clang} missing`);
  process.exit(2);
}

const env = { ...process.env, LITH_LLVM: llvmBin };
const lithBin = nativeLith();
const lith = (args, opts = {}) =>
  spawnSync(lithBin, args, { cwd: LITH, env, encoding: "utf8", ...opts });

let failed = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  " + detail : ""}`);
  if (!ok) failed++;
};

const work = join(process.env.TEMP ?? ".", `lith-win-dll-search-${process.pid}`);
rmSync(work, { recursive: true, force: true });
mkdirSync(work, { recursive: true });

try {
  // 1. Compile a real decoy DLL exporting a sentinel symbol (4242).
  const decoySrc = join(work, "decoy.c");
  const decoyDir = join(work, "decoy-store");
  const cwdDir = join(work, "cwd-trap");
  const progDir = join(work, "prog");
  mkdirSync(decoyDir, { recursive: true });
  mkdirSync(cwdDir, { recursive: true });
  mkdirSync(progDir, { recursive: true });

  writeFileSync(decoySrc, '__declspec(dllexport) int lith_decoy_sentinel(void) { return 4242; }\n');
  const absDecoy = join(decoyDir, "real_target.dll");
  const cc = spawnSync(clang, ["-shared", "-fuse-ld=lld", decoySrc, "-o", absDecoy], { encoding: "utf8" });
  check("build real decoy DLL with clang.exe", cc.status === 0 && existsSync(absDecoy), `rc=${cc.status} ${cc.stderr.trim().slice(0, 160)}`);
  if (cc.status !== 0) process.exit(1);

  // Plant decoys in CWD: a CWD-only name, a shadowed Windows system DLL (version.dll), and LLVM/ORC names.
  for (const name of ["lith_decoy_only.dll", "version.dll", "LLVM-C.dll", "lith_orc_remote.dll"]) {
    copyFileSync(absDecoy, join(cwdDir, name));
  }

  // 2. Build a Lith program that probes bare CWD decoy, shadowed system DLL, and explicit absolute paths.
  writeFileSync(join(progDir, "package.json"), '{"name":"dll-search-probe","type":"module"}\n');
  writeFileSync(join(progDir, "tsconfig.json"), JSON.stringify({
    extends: join(LITH, "packages/tsconfig/tsconfig.json").replaceAll("\\", "/"),
    compilerOptions: { lib: ["esnext", "lith.web", "lith", "lith.ffi"], moduleDetection: "force", allowImportingTsExtensions: true, noEmit: true },
    files: ["main.ts"],
  }));
  writeFileSync(join(progDir, "main.ts"), `
import { dlopen } from "lith:ffi";
import { argv } from "lith:process";

const SENTINEL = { lith_decoy_sentinel: { arguments: [], return: "int32" } } as const;
const VERSION = { GetFileVersionInfoSizeA: { arguments: ["string", "pointer"], return: "uint32" } } as const;

let bareBlocked = false;
try {
  const { lib } = dlopen("lith_decoy_only.dll", SENTINEL);
  lib.close();
} catch {
  bareBlocked = true;
}

let shadowDecoyBlocked = false;
try {
  const { lib } = dlopen("version.dll", SENTINEL);
  lib.close();
} catch {
  shadowDecoyBlocked = true;
}

const sysVer = dlopen("version.dll", VERSION);
const verSize = sysVer.functions.GetFileVersionInfoSizeA("kernel32.dll", 0n);
sysVer.lib.close();

const absBack = dlopen(argv[2]!, SENTINEL);
const backVal = absBack.functions.lith_decoy_sentinel();
absBack.lib.close();

const absSlash = dlopen(argv[3]!, SENTINEL);
const slashVal = absSlash.functions.lith_decoy_sentinel();
absSlash.lib.close();

console.log(JSON.stringify({ bareBlocked, shadowDecoyBlocked, verSizePositive: verSize > 0, backVal, slashVal }));
`);

  const probeExe = join(progDir, "probe.exe");
  const built = lith(["build", "--release", "--project", join(progDir, "tsconfig.json"), "-o", probeExe]);
  check("lith build --release probe.exe", built.status === 0 && existsSync(probeExe), `rc=${built.status} ${built.stderr.trim().slice(0, 160)}`);
  if (built.status !== 0) process.exit(1);

  // Run probe.exe FROM cwdDir (where decoys live), passing explicit absolute paths (backslash + forward-slash).
  const ran = spawnSync(probeExe, [absDecoy, absDecoy.replaceAll("\\", "/")], { cwd: cwdDir, encoding: "utf8" });
  let parsed = null;
  try { parsed = JSON.parse(ran.stdout.trim()); } catch {}
  check("bare CWD-only decoy DLL is NOT loaded", ran.status === 0 && parsed?.bareBlocked === true, `rc=${ran.status} out=${ran.stdout.trim()} err=${ran.stderr.trim()}`);
  check("bare system DLL 'version.dll' ignores CWD decoy and loads System32", ran.status === 0 && parsed?.shadowDecoyBlocked === true && parsed?.verSizePositive === true, JSON.stringify(parsed));
  check("explicit absolute path (\\ and /) still loads target DLL", ran.status === 0 && parsed?.backVal === 4242 && parsed?.slashVal === 4242, JSON.stringify(parsed));

  // 3. Prove that lith.exe ignores decoy LLVM-C.dll / lith_orc_remote.dll in CWD.
  const helloTs = join(progDir, "hello.ts");
  writeFileSync(helloTs, 'console.log("safe-load-ok");\n');
  const run = lith(["run", helloTs], { cwd: cwdDir });
  check("lith.exe ignores decoy LLVM-C.dll / lith_orc_remote.dll in CWD", run.status === 0 && run.stdout.trim() === "safe-load-ok", `rc=${run.status} out=${JSON.stringify(run.stdout.trim())} err=${run.stderr.trim().slice(0, 160)}`);
} finally {
  try { rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch {}
}
process.exit(failed === 0 ? 0 : 1);
