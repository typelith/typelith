// (Windows only, interactive desktop): the real-WinRT proof. Generates the Clipboard projection from the system's
// real metadata, builds a program with `lith build --release` on Windows, then sets the clipboard from it and reads it
// back with PowerShell `Get-Clipboard`, and the other way round with `Set-Clipboard`.
//   node tests/windows/winrt-clipboard.mjs            (run it inside the console session: tools/platform-env/winvm-interactive.ps1)
// Environment: LITH_LLVM (LLVM 23 bin).
// Exit 0 only when every check ran and passed; off Windows it exits 2 with the reason (never a silent pass).
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { nativeLith } from "../../tools/lib/native-lith.mjs";

const LITH = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
if (process.platform !== "win32") {
  console.error("NOT-RUN: needs Windows (real combase); from an SSH session use tools/platform-env/winvm-interactive.ps1");
  process.exit(2);
}
const env = { ...process.env, LITH_LLVM: process.env.LITH_LLVM ?? "C:\\lith-tools\\llvm\\bin" };
const lith = (args) => spawnSync(nativeLith(), args, { env, encoding: "utf8" });
const ps = (script) => execFileSync("powershell.exe", ["-NoProfile", "-Command", script], { encoding: "utf8" });
let failed = 0;
const check = (name, ok, detail = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  " + detail : ""}`); if (!ok) failed++; };

const work = join(process.env.TEMP ?? ".", "lith-winrt-clipboard");
rmSync(work, { recursive: true, force: true });
mkdirSync(join(work, "gen"), { recursive: true });

// 1. the projection from the real system metadata
const meta = "C:\\Windows\\System32\\WinMetadata";
const gen = lith(["bindgen", "winmd", ...["ApplicationModel", "Foundation", "Storage"].map((n) => join(meta, `Windows.${n}.winmd`)),
  "--roots", "Clipboard,DataPackage,DataPackageView", "--module", "clipboard", "--name", "clipboard.gen.ts", "-o", join(work, "gen")]);
check("lith bindgen winmd over the real Windows.*.winmd", gen.status === 0 && existsSync(join(work, "gen", "clipboard.winrt.gen.ts")), `rc=${gen.status}`);

// 2. the program (imports the @typelith/bindgen-windows transport by relative path)
const windowsPkg = relative(work, join(LITH, "packages/bindgen-windows/src/index.ts")).replaceAll("\\", "/");
writeFileSync(join(work, "main.ts"), readFileSync(join(LITH, "tests/windows/winrt-clipboard.main.ts"), "utf8").replace("@WINDOWS_PACKAGE@", windowsPkg));
writeFileSync(join(work, "package.json"), '{"name":"winrt-clipboard","type":"module"}\n');
writeFileSync(join(work, "tsconfig.json"), JSON.stringify({
  extends: join(LITH, "packages/tsconfig/tsconfig.json").replaceAll("\\", "/"),
  compilerOptions: { lib: ["esnext", "lith.web", "lith", "lith.ffi"], moduleDetection: "force", allowImportingTsExtensions: true, noEmit: true },
  files: ["main.ts"],
}));
const exe = join(work, "clip.exe");
const build = lith(["build", "--release", "--project", join(work, "tsconfig.json"), "-o", exe]);
check("lith build --release on Windows", build.status === 0 && existsSync(exe), `rc=${build.status}`);
if (build.status !== 0) { console.log(build.stdout + build.stderr); process.exit(1); }
const run = (...args) => spawnSync(exe, args, { encoding: "utf8" });

// 3. program sets, PowerShell reads
const text = "lith WinRT \u2713 \u526a\u8d34\u677f " + Date.now();
const set = run("set", text);
check("program: Clipboard.SetContent(DataPackage.SetText) + Flush", set.status === 0, `rc=${set.status} ${set.stdout.trim()} ${set.stderr.trim()}`);
const seen = ps("[Console]::OutputEncoding = [Text.Encoding]::UTF8; Get-Clipboard -Raw").replace(/\r?\n$/, "");
check("PowerShell Get-Clipboard sees what the program set", seen === text, JSON.stringify(seen));

// 4. PowerShell sets, program reads
const other = "set by PowerShell " + Date.now();
ps(`Set-Clipboard -Value '${other}'`);
const got = run("get");
check("program reads (DataPackageView.GetTextAsync) what PowerShell set", got.status === 0 && got.stdout.replace(/\r?\n$/, "") === other, JSON.stringify(got.stdout) + got.stderr.trim());
process.exit(failed === 0 ? 0 : 1);
