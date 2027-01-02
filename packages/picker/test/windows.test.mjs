// @lapisui/picker on Windows: real COM IFileOpenDialog + IFileSaveDialog automated in the interactive
// console session via UI Automation (sets the standard File Name edit box AutomationId "1148" / "1001" and invokes
// the Open/Save/Cancel button AutomationId "1" / "2"). Built and run in both dev and release modes.
import { importWithStubs } from "../../lapis-capability-types/test/support/stub-host.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { consoleSession } from "../../bindgen-windows/test-support/session.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const session = consoleSession();

const PS = String.raw`
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
Add-Type -Namespace LithPickerUia -Name Win32 -MemberDefinition @"
  [System.Runtime.InteropServices.DllImport("user32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode)]
  public static extern System.IntPtr FindWindowExW(System.IntPtr parent, System.IntPtr after, string cls, string title);
  [System.Runtime.InteropServices.DllImport("user32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode)]
  public static extern System.IntPtr SendMessageW(System.IntPtr hwnd, uint msg, System.IntPtr wParam, string lParam);
  [System.Runtime.InteropServices.DllImport("user32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode)]
  public static extern System.IntPtr SendMessageW(System.IntPtr hwnd, uint msg, System.IntPtr wParam, System.IntPtr lParam);
  [System.Runtime.InteropServices.DllImport("user32.dll")]
  public static extern bool PostMessageW(System.IntPtr hwnd, uint msg, System.IntPtr wParam, System.IntPtr lParam);
  [System.Runtime.InteropServices.DllImport("user32.dll")]
  public static extern System.IntPtr GetParent(System.IntPtr hwnd);
  [System.Runtime.InteropServices.DllImport("user32.dll")]
  public static extern int GetDlgCtrlID(System.IntPtr hwnd);
"@

$inFile = Join-Path $dir 'sample.txt'
[IO.File]::WriteAllText($inFile, 'hello-from-com-picker', [Text.Encoding]::UTF8)
$saveFile = Join-Path $dir 'saved-output.txt'
$subDir = Join-Path $dir 'picked-folder'
New-Item -ItemType Directory -Path $subDir -Force | Out-Null
[IO.File]::WriteAllText((Join-Path $subDir 'alpha.txt'), 'a', [Text.Encoding]::UTF8)
New-Item -ItemType Directory -Path (Join-Path $subDir 'nested') -Force | Out-Null

function Find-EditHwnd([IntPtr]$hwnd, [string]$cls) {
  if ($cls -eq 'Edit') { return $hwnd }
  if ($cls -eq 'ComboBoxEx32') {
    $cb = [LithPickerUia.Win32]::FindWindowExW($hwnd, [IntPtr]::Zero, 'ComboBox', $null)
    if ($cb -ne [IntPtr]::Zero) {
      $ed = [LithPickerUia.Win32]::FindWindowExW($cb, [IntPtr]::Zero, 'Edit', $null)
      if ($ed -ne [IntPtr]::Zero) { return $ed }
    }
  }
  $ed2 = [LithPickerUia.Win32]::FindWindowExW($hwnd, [IntPtr]::Zero, 'Edit', $null)
  if ($ed2 -ne [IntPtr]::Zero) { return $ed2 }
  return $hwnd
}

function Invoke-Control($el) {
  $inv = $null
  if ($el.TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern, [ref]$inv)) {
    $inv.Invoke()
    return
  }
  $h = [IntPtr]$el.Current.NativeWindowHandle
  if ($h -ne [IntPtr]::Zero) {
    # BM_CLICK (0x00F5) on the UIA-discovered native Button HWND
    [LithPickerUia.Win32]::PostMessageW($h, 0x00F5, [IntPtr]::Zero, [IntPtr]::Zero) | Out-Null
  }
}

function Drive-FileDialog([int]$pidTarget, [string]$filePath, [bool]$cancel) {
  $root = [Windows.Automation.AutomationElement]::RootElement
  $t0 = Get-Date
  while (((Get-Date) - $t0).TotalSeconds -lt 15) {
    $pidCond = New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::ProcessIdProperty, $pidTarget)
    $dlg = $root.FindFirst([Windows.Automation.TreeScope]::Children, $pidCond)
    if ($dlg -ne $null -and $dlg.Current.ClassName -eq '#32770') {
      if ($cancel) {
        $btn = $dlg.FindFirst([Windows.Automation.TreeScope]::Descendants, (New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::AutomationIdProperty, '2')))
        if ($btn -ne $null) {
          Invoke-Control $btn
          return $true
        }
      } else {
        # Common Item Dialog exposes the File Name box as:
        #   - Open: AutomationId "1148" (ComboBoxEx32 -> ComboBox -> Edit)
        #   - Save: AutomationId "1001" with ClassName "Edit" (distinct from the top ToolbarWindow32 which also has id "1001")
        #   - Folder picker: AutomationId "1152" with ClassName "Edit"
        $edit = $null
        foreach ($candId in @('1148', '1152', '1001')) {
          $cands = $dlg.FindAll([Windows.Automation.TreeScope]::Descendants, (New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::AutomationIdProperty, $candId)))
          foreach ($m in $cands) {
            if ($m.Current.ClassName -in @('Edit', 'ComboBoxEx32')) { $edit = $m; break }
          }
          if ($edit -ne $null) { break }
        }
        $btn = $dlg.FindFirst([Windows.Automation.TreeScope]::Descendants, (New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::AutomationIdProperty, '1')))
        if ($edit -ne $null -and $btn -ne $null) {
          # Wait briefly for Common Item Dialog to finish applying suggestedName / initial folder before overwriting
          Start-Sleep -Milliseconds 400
          $edHwnd = Find-EditHwnd ([IntPtr]$edit.Current.NativeWindowHandle) $edit.Current.ClassName
          [LithPickerUia.Win32]::SendMessageW($edHwnd, 0x000C, [IntPtr]::Zero, $filePath) | Out-Null # WM_SETTEXT
          $parentHwnd = [LithPickerUia.Win32]::GetParent($edHwnd)
          $ctrlId = [LithPickerUia.Win32]::GetDlgCtrlID($edHwnd)
          if ($parentHwnd -ne [IntPtr]::Zero) {
            # Notify DirectUI FloatNotifySink / ComboBox (EN_CHANGE = 0x0300) so IFileSaveDialog updates its file name
            [LithPickerUia.Win32]::SendMessageW($parentHwnd, 0x0111, [IntPtr]((0x0300 -shl 16) -bor ($ctrlId -band 0xFFFF)), $edHwnd) | Out-Null
          }
          Start-Sleep -Milliseconds 150
          Invoke-Control $btn
          return $true
        }
      }
    }
    Start-Sleep -Milliseconds 150
  }
  $all = $root.FindAll([Windows.Automation.TreeScope]::Children, (New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::ProcessIdProperty, $pidTarget)))
  "DEBUG-PID-$pidTarget count=" + $all.Count
  foreach ($w in $all) {
    "DEBUG-WIN name=$($w.Current.Name) cls=$($w.Current.ClassName) type=$($w.Current.ControlType.ProgrammaticName)"
    $desc = $w.FindAll([Windows.Automation.TreeScope]::Descendants, [Windows.Automation.Condition]::TrueCondition)
    foreach ($c in $desc) {
      if ($c.Current.AutomationId -in @('1','2','1001','1148')) {
        "  CTRL id=$($c.Current.AutomationId) cls=$($c.Current.ClassName) name=$($c.Current.Name) hwnd=$($c.Current.NativeWindowHandle)"
      }
    }
  }
  return $false
}

# 1. IFileOpenDialog: pick sample.txt
$o1 = Join-Path $dir 'open.out'
$e1 = Join-Path $dir 'open.err'
$p1 = Start-Process -FilePath $exe -ArgumentList 'open' -RedirectStandardOutput $o1 -RedirectStandardError $e1 -PassThru
"truth-open-driven " + (Drive-FileDialog $p1.Id $inFile $false)
$p1.WaitForExit(15000) | Out-Null
if (-not $p1.HasExited) { $p1.Kill() }
Get-Content $o1 -EA SilentlyContinue
$er1 = Get-Content $e1 -Raw -EA SilentlyContinue
if ($er1) { "ERR1: $er1" }
"truth-edited " + (Get-Content -Raw $inFile)

# 2. IFileOpenDialog: cancel
$o2 = Join-Path $dir 'cancel.out'
$e2 = Join-Path $dir 'cancel.err'
$p2 = Start-Process -FilePath $exe -ArgumentList 'open' -RedirectStandardOutput $o2 -RedirectStandardError $e2 -PassThru
"truth-cancel-driven " + (Drive-FileDialog $p2.Id '' $true)
$p2.WaitForExit(15000) | Out-Null
if (-not $p2.HasExited) { $p2.Kill() }
Get-Content $o2 -EA SilentlyContinue
$er2 = Get-Content $e2 -Raw -EA SilentlyContinue
if ($er2) { "ERR2: $er2" }

# 3. IFileSaveDialog: save saved-output.txt
$o3 = Join-Path $dir 'save.out'
$e3 = Join-Path $dir 'save.err'
$p3 = Start-Process -FilePath $exe -ArgumentList 'save', 'saved-output.txt' -RedirectStandardOutput $o3 -RedirectStandardError $e3 -PassThru
"truth-save-driven " + (Drive-FileDialog $p3.Id $saveFile $false)
$p3.WaitForExit(15000) | Out-Null
if (-not $p3.HasExited) { $p3.Kill() }
Get-Content $o3 -EA SilentlyContinue
$er3 = Get-Content $e3 -Raw -EA SilentlyContinue
if ($er3) { "ERR3: $er3" }
"truth-saved-content " + (Test-Path $saveFile) + " " + (Get-Content -Raw $saveFile -ErrorAction SilentlyContinue)

# 4. IFileOpenDialog (FOS_PICKFOLDERS): openDirectory
$o4 = Join-Path $dir 'dir.out'
$e4 = Join-Path $dir 'dir.err'
$p4 = Start-Process -FilePath $exe -ArgumentList 'dir' -RedirectStandardOutput $o4 -RedirectStandardError $e4 -PassThru
"truth-dir-driven " + (Drive-FileDialog $p4.Id $subDir $false)
$p4.WaitForExit(15000) | Out-Null
if (-not $p4.HasExited) { $p4.Kill() }
Get-Content $o4 -EA SilentlyContinue
$er4 = Get-Content $e4 -Raw -EA SilentlyContinue
if ($er4) { "ERR4: $er4" }
`;

for (const mode of ["dev", "release"]) {
  test(`@lapisui/picker drives real COM IFileOpenDialog and IFileSaveDialog via UI Automation (${mode})`, { skip: session.skip }, async (t) => {
    const { exe, skip } = await session.buildProgram(PKG, resolve(PKG, "test/windows/picker-main.ts"), "picker", mode);
    if (skip) return t.skip(skip);
    const r = session.run(`$exe = '${exe}'\n` + PS, 180);
    assert.equal(r.status, 0, r.stdout);
    const lines = r.stdout.trim().split("\n").map(l => l.trimEnd());
    assert.deepEqual(lines, [
      "truth-open-driven True",
      "count 1",
      "file sample.txt text/plain hello-from-com-picker",
      "range sample.txt com-picker",
      "edited 15 changed by lith",
      "truth-edited changed by lith",
      "truth-cancel-driven True",
      "cancelled",
      "truth-save-driven True",
      "saved saved-output.txt",
      "truth-saved-content True saved-by-lith-picker",
      "truth-dir-driven True",
      "dir directory:nested,file:alpha.txt",
    ]);
  });
}

// The host module on Node: the COM dialogs answer `picked` / `target`, `lith:fs` is node:fs on real files, and its rename
// can be replaced. This checks what the host does with the file system, not how Windows behaves.
const fake = globalThis.__pickerWindows = { picked: [], target: "", rename: undefined };
const js = (source) => "data:text/javascript," + encodeURIComponent(source);
const stubs = new Map([
  ["lith:fs", js(`
    import * as fs from "node:fs";
    import * as promises from "node:fs/promises";
    export { file, readStream } from "${new URL("../../host-node/src/lith/fs.mjs", import.meta.url).href}";
    export const { readdirSync, realpathSync, writeFileSync } = fs;
    export const statSync = path => fs.existsSync(path) ? fs.statSync(path) : { size: 0, isDirectory: () => false };
    export const { chmod, open, realpath, rm, writeFile } = promises;
    export const [lstat, stat] = [promises.lstat, promises.stat].map(info => (path, options) => info(path).catch(error => {
      if (options?.throwIfNoEntry === false && error.code === "ENOENT") return undefined;
      throw error;
    }));
    export const rename = (from, to) => (globalThis.__pickerWindows.rename ?? promises.rename)(from, to);
    // An abort ends when the file is closed, as that of lith:fs does. Writable.toWeb of Node ends it before, and Windows lists a removed file until then.
    export function writeStream(path, options) {
      let handle;
      const opened = async () => handle ??= await promises.open(path, options?.append ? "a" : "w");
      return new WritableStream({
        async write(chunk) { await (await opened()).write(chunk); },
        async close() { await (await opened()).close(); },
        async abort() { await handle?.close(); },
      });
    }
  `)],
  ["lith:ffi", js(`
    class WincomError extends Error { constructor(hresult, message = "") { super(message); this.hresult = hresult >>> 0; } }
    globalThis.__pickerWindows.WincomError = WincomError;
    export const wincom = { WincomError };
  `)],
  ["@lapisui/core/window-runtime", js("export const nativeWindow = () => 0n, windowClosing = () => undefined;")],
  ["../gen/win32/windows.gen.js", js("export const GetWindow = () => 0n, PostMessageW = () => 0;")],
  ["../gen/windows.gen.js", js(`
    const fake = globalThis.__pickerWindows;
    const disp = (extra = {}) => ({ ...extra, close() {}, [Symbol.dispose]() { this.close(); } });
    const item = path => disp({ async getDisplayName() { return path; } });
    const dialog = {
      async getOptions() { return 0; }, async setOptions() {}, async setFileName(name) { fake.suggested = name; },
      async setFileTypes(_count, types) { fake.types = types; },
      async show() { if (fake.cancel) throw new fake.WincomError(0x800704c7, "cancelled"); },
      close() {}, [Symbol.dispose]() { this.close(); },
    };
    export const FILEOPENDIALOGOPTIONS = { FOS_OVERWRITEPROMPT: 2, FOS_NOCHANGEDIR: 8, FOS_PICKFOLDERS: 32, FOS_FORCEFILESYSTEM: 64, FOS_ALLOWMULTISELECT: 512, FOS_PATHMUSTEXIST: 2048, FOS_FILEMUSTEXIST: 4096 };
    export const SIGDN = { SIGDN_FILESYSPATH: -2147123200 };
    export const FileOpenDialog = { async create() { return { ...dialog, async getResults() {
      return disp({ async getCount() { return fake.picked.length; }, async getItemAt(i) { return item(fake.picked[i]); } });
    } }; } };
    export const FileSaveDialog = { async create() { return { ...dialog, async getResult() { return item(fake.target); } }; } };
  `)],
]);

async function windowsHost() {
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL?.includes("/picker/src/host/")) {
        const target = stubs.get(specifier);
        if (target !== undefined) return { url: target, shortCircuit: true };
        if (/^\.\/.*\.js$/.test(specifier)) return next(specifier.slice(0, -3) + ".ts", context);
      }
      return next(specifier, context);
    },
  });
  try {
    return await import(new URL("../src/host/windows.ts?test=stubbed", import.meta.url).href);
  } finally {
    hook.deregister();
  }
}

test("Windows picker keeps old MIME table and dotfile rule", async () => {
  const mod = await windowsHost();
  fake.picked = ["C:\\dir\\.txt", "C:\\dir\\a.svg", "C:\\dir\\sample.txt"];
  const sel = await mod.openFiles();
  assert.deepEqual(
    sel.files.map(f => [f.name, f.mimeType]),
    [
      [".txt", "text/plain"],
      ["a.svg", "application/octet-stream"],
      ["sample.txt", "text/plain"],
    ],
  );
  await sel.close();
  const single = await mod.openFile();
  assert.equal(single.name, ".txt");
  await single.close();
  fake.picked = [];
  assert.equal(await mod.openFile(), null);
  assert.equal(await mod.openFiles(), null);
  assert.equal(await mod.pickMedia(), null);
  fake.cancel = true;
  try {
    assert.equal(await mod.openFile(), null);
    assert.equal(await mod.openFiles(), null);
    assert.equal(await mod.openDirectory(), null);
    assert.equal(await mod.saveFile(), null);
  } finally {
    fake.cancel = false;
  }
});

/** The save dialog answers a file the user already has. */
function oldFile(t) {
  const dir = mkdtempSync(join(tmpdir(), "picker-win-"));
  t.after(() => { fake.rename = undefined; rmSync(dir, { recursive: true, force: true }); });
  fake.target = join(dir, "report.txt");
  writeFileSync(fake.target, "the user's old file");
  /** The directory holds the target with `text`, and no temporary file. */
  return (text) => {
    assert.equal(readFileSync(fake.target, "utf8"), text);
    assert.deepEqual(readdirSync(dir), ["report.txt"]);
  };
}

test("WN-01 an export whose source fails midway keeps the old file", async (t) => {
  const { exportFile } = await windowsHost();
  const holds = oldFile(t);
  let pulls = 0;
  const openStream = async () => new ReadableStream({
    pull(controller) {
      if (pulls++ === 0) controller.enqueue(new TextEncoder().encode("half of the new"));
      else controller.error(new Error("source failed"));
    },
  });
  await assert.rejects(exportFile({ openStream }), /source failed/);
  assert.equal(pulls, 2);
  holds("the user's old file");
});

test("WN-01 a save closed before anything is written keeps the old file", async (t) => {
  const { saveFile } = await windowsHost();
  const holds = oldFile(t);
  await (await saveFile()).close();
  holds("the user's old file");
});

test("WN-01 a save closed with its writable still open keeps the old file", async (t) => {
  const { saveFile } = await windowsHost();
  const holds = oldFile(t);
  const saved = await saveFile();
  const writer = saved.writable.getWriter();
  await writer.write(new TextEncoder().encode("never committed"));
  writer.releaseLock();
  await saved.close();
  holds("the user's old file");
});

for (const [code, reported] of [["EBUSY", "INTERNAL"], ["EXDEV", "INTERNAL"], ["EPERM", "PERMISSION_DENIED"]]) {
  test(`WN-01 a replacement refused with ${code} is ${reported} and keeps the old file`, async (t) => {
    const { exportFile } = await windowsHost();
    const holds = oldFile(t);
    fake.rename = async () => { throw Object.assign(new Error(`${code}: rename refused`), { code }); };
    await assert.rejects(exportFile(new Blob(["new"])), error => error.code === reported && error.cause.code === code);
    holds("the user's old file");
  });
}

test("WN-01 a finished export replaces the old file, and creates a missing one", async (t) => {
  const { exportFile } = await windowsHost();
  const holds = oldFile(t);
  assert.equal(await exportFile(new Blob(["new contents"])), "written");
  holds("new contents");
  rmSync(fake.target);
  assert.equal(await exportFile(new Blob(["created"])), "written");
  holds("created");
});

test("an export suggests the name of its source unless the caller gives one (IP-21)", async (t) => {
  const { exportFile } = await windowsHost();
  oldFile(t);
  const suggested = async (source, opts) => { fake.suggested = undefined; await exportFile(source, opts); return fake.suggested; };
  const named = new File(["x"], "report.pdf");
  assert.deepEqual([await suggested(named), await suggested(named, { suggestedName: "mine.pdf" }), await suggested(new Blob(["x"]))], ["report.pdf", "mine.pdf", undefined]);
});

test("a picked file is saved back to where it came from, and a write-protected one is refused", async (t) => {
  const { openFiles } = await windowsHost();
  const holds = oldFile(t);
  fake.picked = [fake.target];
  const { files: [file] } = await openFiles();
  for (const text of ["first edit", "second"]) {
    await new Blob([text]).stream().pipeTo(await file.createWritable());
    holds(text);
    assert.equal(file.size, text.length);
  }
  const unfinished = (await file.createWritable()).getWriter();
  await unfinished.write(new Uint8Array(1));
  await file.close();
  await assert.rejects(unfinished.close(), { code: "INTERNAL" });
  await assert.rejects(file.createWritable(), { name: "AbortError" });
  holds("second");
  chmodSync(fake.target, 0o444);
  await assert.rejects((await openFiles()).files[0].createWritable(), { code: "PERMISSION_DENIED" });
  holds("second");
});

test("a Windows pick supports ranges and bounds reads even when it grows", async t => {
  const { openFiles } = await windowsHost();
  oldFile(t);
  fake.picked = [fake.target];
  const sel = await openFiles();
  const picked = sel.files[0];
  assert.equal(await (await picked.asFile()).slice(4, 8).text(), "user");
  writeFileSync(fake.target, Buffer.alloc(1 << 20));
  await assert.rejects(picked.readBytes(32), { code: "TOO_LARGE" });
  const reader = (await picked.openStream()).getReader();
  assert.equal((await reader.read()).value.length, 65536);
  await reader.cancel();
  await sel.close();
  await assert.rejects(picked.asFile());
});

test("on Windows the media arguments are checked, and a type given by MIME alone still filters", async () => {
  const { openFiles, pickMedia } = await windowsHost();
  fake.picked = [];
  for (const bad of [{ maxItems: 0 }, { mediaTypes: [] }]) await assert.rejects(pickMedia(bad), { code: "UNSUPPORTED_OPTION" });
  const filtered = async (...accepts) => { fake.types = undefined; await openFiles({ types: accepts.map(accept => ({ accept })) }); return fake.types?.map(spec => spec.pszSpec); };
  assert.deepEqual(await filtered({ "image/png": [] }, { "audio/*": [] }), ["*.png", "*.mp3;*.wav;*.flac;*.ogg;*.m4a"]);
  // one type that names no extension known here: any filter would hide its files
  assert.equal(await filtered({ "text/plain": [] }, { "application/x-none": [] }), undefined);
});

test("an export to a file whose name is near the longest there is", async (t) => {
  const { exportFile } = await windowsHost();
  const dir = mkdtempSync(join(tmpdir(), "picker-long-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  fake.target = join(dir, "a".repeat(250));
  assert.equal(await exportFile(new Blob(["x"])), "written");
  assert.deepEqual(readdirSync(dir), ["a".repeat(250)]);
});

test("on Windows too, what leads out of a chosen directory is not in it", async () => {
  // where each path really is; a junction is one that is elsewhere
  const state = { real: { "C:\\c": "C:\\c", "C:\\c\\a.txt": "C:\\c\\a.txt", "C:\\c\\in": "C:\\c\\a.txt", "C:\\c\\out": "C:\\secret", "C:\\c\\self": "C:\\c", "C:\\c\\beside": "C:\\cd" } };
  const { openDirectory } = await importWithStubs(new URL("../src/host/windows.ts", import.meta.url), {
    "lith:fs": `export const readdirSync = () => ["a.txt", "in", "out", "self", "beside"], statSync = () => ({ size: 1, isDirectory: () => false });
      export const realpathSync = path => state.real[path];`,
    "lith:ffi": `class WincomError extends Error { constructor(hresult, message = "") { super(message); this.hresult = hresult >>> 0; } } export const wincom = { WincomError };`,
    "@lapisui/core/window-runtime": `export const nativeWindow = () => 0n, windowClosing = () => undefined;`,
    "./desktop-file.js": `export const desktopFile = (path, name) => ({ path, name }), selection = () => {};`,
    "./saved-file.js": `export const exportTo = 0, savedFile = 0;`,
    "../gen/win32/windows.gen.js": `export const GetWindow = 0, PostMessageW = 0;`,
    "../gen/windows.gen.js": `
      export const FILEOPENDIALOGOPTIONS = { FOS_PICKFOLDERS: 32, FOS_FORCEFILESYSTEM: 64, FOS_PATHMUSTEXIST: 2048, FOS_NOCHANGEDIR: 8 };
      export const SIGDN = { SIGDN_FILESYSPATH: -2147123200 };
      export const FileSaveDialog = {};
      export const FileOpenDialog = { async create() { return { async getOptions() { return 0; }, async setOptions() {}, async show() {}, close() {}, [Symbol.dispose]() {},
        async getResult() { return { async getDisplayName() { return "C:\\\\c"; }, close() {}, [Symbol.dispose]() {} }; } }; } };`,
  }, state);
  const root = await openDirectory();
  const entries = await Array.fromAsync(root.entries());
  assert.deepEqual(entries.map(e => e.name), ["a.txt", "in"]);
  assert.deepEqual(await root.openFile(entries[1].id), { path: "C:\\c\\a.txt", name: "in" });
  state.real["C:\\c\\in"] = "C:\\secret";
  await assert.rejects(root.openFile(entries[1].id), { code: "UNSUPPORTED_OPTION" });
});
