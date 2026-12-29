// Windows only: Win32 static DLL exports in a lith-built program, on the real system DLLs.
// Generates the P/Invoke projection from the real Win32Metadata (C:\lith-tools\winmd\Windows.Win32.winmd, MIT, windows-setup.ps1),
// builds with `lith build --release` on Windows, then checks SHGetKnownFolderPath against .NET's GetFolderPath and a
// CredWriteW / CredReadW / CredDeleteW round trip against `cmdkey /list`.
//   node tests/windows/win32-export.mjs
// Exit 0 only when every check ran and passed; off Windows it exits 2 with the reason (never a silent pass).
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { nativeLith } from "../../tools/lib/native-lith.mjs";

const LITH = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
if (process.platform !== "win32") {
  console.error("NOT-RUN: needs Windows (the real system DLLs); from an SSH session use tools/platform-env/winvm-interactive.ps1");
  process.exit(2);
}
const WIN32_WINMD = process.env.LITH_WIN32_WINMD ?? "C:\\lith-tools\\winmd\\Windows.Win32.winmd";
if (!existsSync(WIN32_WINMD)) { console.error(`NOT-RUN: ${WIN32_WINMD} missing (tools/platform-env/windows-setup.ps1 installs Win32Metadata)`); process.exit(2); }
const env = { ...process.env, LITH_LLVM: process.env.LITH_LLVM ?? "C:\\lith-tools\\llvm\\bin" };
const lith = (args) => spawnSync(nativeLith(), args, { env, encoding: "utf8" });
const ps = (script) => execFileSync("powershell.exe", ["-NoProfile", "-Command", script], { encoding: "utf8" });
let failed = 0;
const check = (name, ok, detail = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  " + detail : ""}`); if (!ok) failed++; };

const work = join(process.env.TEMP ?? ".", "lith-win32-export");
rmSync(work, { recursive: true, force: true });
mkdirSync(work, { recursive: true });
const roots = "SHGetKnownFolderPath,CoTaskMemFree,CredWriteW,CredReadW,CredDeleteW,CredFree,CREDENTIALW,CRED_TYPE_GENERIC,CRED_PERSIST_LOCAL_MACHINE,FOLDERID_LocalAppData,GlobalAlloc,GlobalFree";
const gen = lith(["bindgen", "winmd", WIN32_WINMD, "--roots", roots, "--package", "-o", work]);
check("lith bindgen winmd over the real Windows.Win32.winmd", gen.status === 0 && existsSync(join(work, "src", "gen", "windows.gen.ts")), `rc=${gen.status} ${gen.stderr.slice(0, 200)}`);
writeFileSync(join(work, "main.ts"), readFileSync(join(LITH, "tests/windows/win32-export.main.ts"), "utf8"));
writeFileSync(join(work, "package.json"), '{"name":"win32-export","type":"module"}\n');
writeFileSync(join(work, "tsconfig.json"), JSON.stringify({
  extends: join(LITH, "packages/tsconfig/tsconfig.json").replaceAll("\\", "/"),
  compilerOptions: { lib: ["esnext", "lith.web", "lith", "lith.ffi"], moduleDetection: "force", allowImportingTsExtensions: true, noEmit: true },
  files: ["main.ts"],
}));
const exe = join(work, "win32.exe");
const build = lith(["build", "--release", "--project", join(work, "tsconfig.json"), "-o", exe]);
check("lith build --release on Windows", build.status === 0 && existsSync(exe), `rc=${build.status}`);
if (build.status !== 0) { console.log(build.stdout + build.stderr); process.exit(1); }
const run = (...args) => spawnSync(exe, args, { encoding: "utf8" });
const line = (r, key) => (r.stdout.split(/\r?\n/).find((l) => l.startsWith(key + "=")) ?? "").slice(key.length + 1);

const folder = run("folder");
const expected = ps("[Environment]::GetFolderPath('LocalApplicationData')").trim();
check("SHGetKnownFolderPath(FOLDERID_LocalAppData) = .NET GetFolderPath", folder.status === 0 && line(folder, "LOCALAPPDATA") === expected, `${line(folder, "LOCALAPPDATA")} vs ${expected} ${folder.stderr.trim()}`);

const target = `lith-infraw1-${Date.now()}`;
const secret = `s3cret-\u526a\u8d34-${Date.now()}`;
const written = run("cred", "write", target, secret);
check("CredWriteW stores a generic credential", written.status === 0 && written.stdout.includes("CRED_WRITTEN"), `${written.stdout.trim()} ${written.stderr.trim()}`);
const listed = execFileSync("cmdkey.exe", [`/list:${target}`], { encoding: "utf8" });
check("cmdkey /list sees the credential the program wrote", listed.includes(target), listed.replace(/\s+/g, " ").slice(0, 160));
const read = run("cred", "read", target);
check("CredReadW returns the secret that CredWriteW stored", line(read, "CRED_SECRET") === secret, JSON.stringify(line(read, "CRED_SECRET")));
const del = run("cred", "delete", target);
check("CredDeleteW removes it", del.stdout.includes("CRED_DELETED"), del.stdout.trim());
const after = spawnSync("cmdkey.exe", [`/list:${target}`], { encoding: "utf8" });
check("cmdkey /list no longer lists it", !after.stdout.includes(`target=${target}`) && !after.stdout.includes(`Target: ${target}`), after.stdout.replace(/\s+/g, " ").slice(0, 120));
process.exit(failed === 0 ? 0 : 1);
