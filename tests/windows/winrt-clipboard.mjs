// Windows only: classes written from the metadata of this Windows, in a program that puts text on the clipboard for PowerShell to read, and
// reads what PowerShell put there. The clipboard belongs to the session of the user at the console.
//   node tests/windows/winrt-clipboard.mjs
// Exit 0 only when every check ran and passed; off Windows and without a user at the console it exits 2 with the reason.
import { spawnSync } from "node:child_process";
import { mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { nativeLith } from "../../tools/lib/native-lith.mjs";
import { windowsConsole } from "../../tools/platform-env/windows-console.mjs";

const session = windowsConsole();
if (session.skip) {
  console.log(session.skip);
  process.exit(2);
}
let failed = 0;
const check = (name, ok, detail = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  " + detail : ""}`); if (!ok) failed++; };
const root = resolve(import.meta.dirname, "../.."), env = { ...process.env, LITH_LLVM: process.env.LITH_LLVM ?? "C:\\lith-tools\\llvm\\bin" };
using work = mkdtempDisposableSync(join(tmpdir(), "lith-winrt-clipboard-"));
const lith = (name, ...args) => {
  const r = spawnSync(nativeLith(), args, { env, encoding: "utf8" });
  check(name, r.status === 0, r.status === 0 ? "" : `rc=${r.status} ${r.stdout}${r.stderr}`);
};

const metadata = name => `C:\\Windows\\System32\\WinMetadata\\Windows.${name}.winmd`, exe = join(work.path, "clipboard.exe");
lith("lith bindgen winmd --ffi", "bindgen", "winmd", metadata("ApplicationModel"), metadata("Foundation"), metadata("Storage"), "--ffi",
  "--roots", "Clipboard,DataPackage,DataPackageView", "--members", "Clipboard=setContent,getContent,flush", "--members", "DataPackage=create,setText",
  "--members", "DataPackageView=contains,getTextAsync", "--main", "Clipboard", "--name", "clipboard.gen.ts", "-o", work.path);
writeFileSync(join(work.path, "main.ts"), readFileSync(join(import.meta.dirname, "winrt-clipboard.main.ts")));
writeFileSync(join(work.path, "tsconfig.json"), JSON.stringify({
  extends: join(root, "packages/tsconfig/tsconfig.json").replaceAll("\\", "/"),
  compilerOptions: { lib: ["esnext", "lith.web", "lith", "lith.ffi"], noEmit: true }, files: ["main.ts"],
}));
if (!failed) lith("lith build --release", "build", "--release", "--project", join(work.path, "tsconfig.json"), "-o", exe);
if (!failed) {
  const mark = Date.now(), text = `lith \u2713 \u526a\u8d34\u677f ${mark}`, other = `set by PowerShell ${mark}`;
  // PowerShell 5 reads the script as ASCII
  const said = session.run(`& '${exe}' set (-join (${[...text].map(c => c.charCodeAt(0)).join(", ")} | % { [char]$_ }))
"seen " + (Get-Clipboard -Raw)
Set-Clipboard -Value '${other}'
& '${exe}' get
`);
  const lines = said.stdout.split("\n").map(line => line.trimEnd());
  check("Get-Clipboard reads what the program set", lines[0] === "set" && lines[1] === "seen " + text, said.stdout);
  check("the program reads what Set-Clipboard set", lines[2] === "text " + other, said.stdout);
}
process.exitCode = failed ? 1 : 0;
