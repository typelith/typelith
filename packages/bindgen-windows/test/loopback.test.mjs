// The golden `storage` (WinRT) and `shell` (Win32Metadata COM) modules of `lith bindgen winmd`
// run through
// WinRtTransport against lith-core's WinRT dispatcher on its fake combase / runtime (crates/lith-core/examples/
// winrt_loopback.rs, over two FIFOs). No Windows: the fake models the goldens' classes by their table slots and IIDs; what
// Windows adds (combase / ole32, the real Storage, Pickers and shell dialog classes, a message-pumping STA) is NOT RUN here.
// Needs cargo (builds the example) and mkfifo.
import "../../host-node/src/ts-loader.mjs";
import { registerHooks } from "node:module";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { WinRtTransport, tableText } from "../src/transport.ts";

const LITH = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
import { windowsProbe, windowsProbes, verify, asTs, writeRuntime } from "../../../tests/bindgen/probes.mjs";
import { Loopback, buildExample } from "../../../tests/bindgen/loopback.mjs";
import { after } from "node:test";

const output = mkdtempSync(join(tmpdir(), "bindgen-winmd-"));
after(() => rmSync(output, { recursive: true, force: true }));
async function reviewed(name) {
  const dir = join(output, name);
  mkdirSync(dir);
  const { ts, table } = windowsProbe(windowsProbes.find(p => p.module === name));
  for (const [file, text] of [["windows.gen.ts", ts], ["windows.winrt.gen.ts", table]]) {
    writeFileSync(join(dir, file), verify(`winmd/${name}/${file}`, text));
  }
  await checkTable(dir, name);
  return dir;
}
const GOLDEN = await reviewed("storage");
const SHELL = await reviewed("shell");

/** STA objects: an asynchronous call is waited for, and a release names the queue. */
class WinRtLoopback extends Loopback {
  later(send) { return super.later((t) => { send(t); this.request("wait " + t); }); }
  release(h, main) { this.request(`release ${h} ${main ? 1 : 0}`); }
}

test("lith-core's test copies of the storage and shell dispatch tables are the goldens' (crates/lith-core/tests/fixtures/winrt)", async () => {
  for (const [golden, name] of [[GOLDEN, "storage"], [SHELL, "shell"]]) {
    await checkTable(golden, name);
  }
});
async function checkTable(golden, name) {
    const table = await import(pathToFileURL(join(golden, "windows.winrt.gen.ts")).href);
    assert.equal(readFileSync(join(LITH, `crates/lith-core/tests/fixtures/winrt/${name}.winrt.json`), "utf8"), tableText(table) + "\n",
      `regenerate ${name}: JSON.stringify of { members, structs, enums } of the golden (see packages/bindgen-windows/src/transport.ts tableText)`);
}


async function winrtFixture() {
  const url = "data:text/javascript," + encodeURIComponent(`
    export const tables = [], sinks = [];
    export const WinRt = { load: t => tables.push(t) };
    export const WinRtListener = { open(f) { sinks.push(f); return { close() { sinks.pop(); } }; } };`);
  const hook = registerHooks({ resolve(s, c, next) {
    return s === "lith:native:winrt" ? { url, shortCircuit: true } : next(s, c);
  } });
  try {
    const { winrtTransport } = await import("../src/index.ts");
    const { tables, sinks } = await import(url);
    return { winrtTransport, tables, sinks };
  } finally { hook.deregister(); }
}

const { winrtTransport, tables, sinks } = await winrtFixture();
test("N-02 public factories share one sink and disjoint callbacks", () => {
  const seen = [];
  const ids = ["a", "b"].map(name => winrtTransport({ WINRT_MEMBERS: { [name]: {} }, WINRT_STRUCTS: {}, WINRT_ENUMS: {} })
    .callback("async", () => seen.push(name)));
  assert.deepEqual(tables.map(t => Object.keys(JSON.parse(t).members)), [["a"], ["b"]]);
  assert.equal(sinks.length, 1);
  assert.notEqual(ids[0], ids[1]);
  for (const id of ids.reverse()) {
    sinks[0]({ id: Number(id), args: [], dropped: false });
    sinks[0]({ id: Number(id), args: [], dropped: true });
  }
  assert.deepEqual(seen, ["b", "a"]);
  assert.equal(sinks.length, 0);
  // Native replacement retires the entire old sink (id zero is never a registration).
  const old = winrtTransport();
  assert.ok(old.callback("async", () => {}) > ids[0]);
  sinks[0]({ id: 0, args: [], dropped: true });
  assert.equal(old.liveCallbacks, 0);
  assert.equal(sinks.length, 0);
});

/** The golden module of `golden` imported from `dir` (node strips its types, so the runtime imports name the .ts files). */
async function goldenModule(golden, dir, name) {
  writeRuntime(dir); // creates dir as needed
  writeFileSync(join(dir, `${name}.gen.ts`), asTs(readFileSync(join(golden, "windows.gen.ts"), "utf8")));
  return import(pathToFileURL(join(dir, `${name}.gen.ts`)).href);
}

test("the golden storage module runs over WinRtTransport against the WinRT dispatcher (fake combase loopback)", { timeout: 600_000 }, async () => {
  const bin = buildExample("winrt_loopback", "winrt-fake");
  const dir = mkdtempSync(join(tmpdir(), "lith-windows-loopback-"));
  const lb = new WinRtLoopback("winrt_loopback", bin, dir);
  try {
    // the module as lith bindgen winmd writes it
    const m = await goldenModule(GOLDEN, dir, "storage");
    const table = await import(pathToFileURL(join(GOLDEN, "windows.winrt.gen.ts")).href);
    const transport = new WinRtTransport(lb.native(), [table]);
    m.installTransport(transport);

    // [Threading(STA)]: activation and every member run on the STA queue (the fake refuses any other thread)
    const picker = await m.FileOpenPicker.create();
    assert.deepEqual(await picker.getSuggestedStartLocation(), { kind: "unspecified" }, "ABI value 999 is the case unspecified");
    await picker.setSuggestedStartLocation({ kind: "downloads" });
    assert.deepEqual(await picker.getSuggestedStartLocation(), { kind: "downloads" });
    await picker.setViewMode({ kind: "thumbnail" });
    assert.deepEqual(await picker.getViewMode(), { kind: "thumbnail" });
    await picker.setCommitButtonText("Öffnen");
    assert.equal(await picker.getCommitButtonText(), "Öffnen");
    // the whole-collection setter (IVector.ReplaceAll) and the vector result (Size + GetMany)
    await picker.setFileTypeFilter([".md", ".png"]);
    assert.deepEqual(await picker.getFileTypeFilter(), [".md", ".png"]);

    // IAsyncOperation<StorageFile> and IAsyncOperation<IVectorView<StorageFile>> complete through the GenericWinRtDelegate
    const picked = await picker.pickSingleFileAsync();
    assert.equal(picked.getName(), "picked.txt");
    assert.equal(picked.getFileType(), ".txt");
    assert.equal(picked.getContentType(), "text/plain");
    const many = await picker.pickMultipleFilesAsync();
    assert.deepEqual(many.map((f) => f.getPath()), ["C:/a.md", "C:/b.png"]);
    await picker.setCommitButtonText("cancel");
    await assert.rejects(picker.pickSingleFileAsync(), (e) => e instanceof m.PlatformError && e.code === "USER_CANCELLED");

    // statics, a struct result, u32, an IAsyncAction, HRESULTs as PlatformErrors
    const file = await m.StorageFile.getFileFromPathAsync("C:/docs/notes.txt");
    assert.equal(file.getPath(), "C:/docs/notes.txt");
    assert.equal(file.getAttributes(), 32);
    assert.deepEqual(file.getDateCreated(), { universalTime: 132_000_000_000_000_000n });
    await file.deleteAsync();
    await assert.rejects(file.deleteAsync(), (e) => e instanceof m.PlatformError && e.code === "INTERNAL" && /0x80004005/.test(e.message));
    await assert.rejects(m.StorageFile.getFileFromPathAsync("C:/Windows/system.ini"),
      (e) => e instanceof m.PlatformError && e.code === "PERMISSION_DENIED" && /0x80070005/.test(e.message));

    // execBatch: one STA hop, results in order, a slot as a later handle argument
    const b = new m.StorageBatch();
    const p2 = b.FileOpenPicker_create();
    const mode = b.FileOpenPicker_getViewMode(p2);
    const filter = b.FileOpenPicker_getFileTypeFilter(p2);
    await b.run();
    assert.deepEqual(mode.get(), { kind: "list" });
    assert.deepEqual(filter.get(), []);

    // handles are COM references, released once (STA objects on the STA queue); no HSTRING is left
    for (const h of [picker, picked, ...many, file, p2.get()]) {
      await h.close();
      await h.close();
    }
    assert.deepEqual(lb.stats("handles", "views", "strings", "taskmem"), { handles: 0, views: 0, strings: 0, taskmem: 0 });
  } finally {
    lb.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the golden shell module (Win32 COM): an open-file dialog returns a path, and a cancel is USER_CANCELLED (fake ole32 loopback)", { timeout: 600_000 }, async () => {
  const bin = buildExample("winrt_loopback", "winrt-fake");
  const dir = mkdtempSync(join(tmpdir(), "lith-windows-com-loopback-"));
  const lb = new WinRtLoopback("winrt_loopback", bin, dir);
  try {
    const m = await goldenModule(SHELL, dir, "shell");
    const table = await import(pathToFileURL(join(SHELL, "windows.winrt.gen.ts")).href);
    m.installTransport(new WinRtTransport(lb.native(), [table]));

    // CoCreateInstance(CLSID_FileOpenDialog, IID_IFileOpenDialog) on the STA queue; every member runs there too
    const dialog = await m.FileOpenDialog.create();
    await dialog.setTitle("Open a note");
    await dialog.setFileTypes([{ pszName: "Notes", pszSpec: "*.md;*.txt" }, { pszName: "All files", pszSpec: "*.*" }]);
    await dialog.setFileName("todo");
    assert.equal(await dialog.getFileName(), "todo", "a PWSTR result, CoTaskMemFree'd");
    await dialog.setOptions(0x1000 | 0x800); // FOS_FILEMUSTEXIST | FOS_PATHMUSTEXIST
    assert.equal(await dialog.getOptions(), 0x1800);
    await dialog.show(0n);
    const item = await dialog.getResult();
    assert.equal(await item.getDisplayName({ kind: "SIGDN_FILESYSPATH" }), "C:\\Users\\me\\todo.md");
    assert.equal(await item.getDisplayName({ kind: "SIGDN_NORMALDISPLAY" }), "todo.md");

    // the user cancels the dialog: HRESULT_FROM_WIN32(ERROR_CANCELLED) is PlatformError USER_CANCELLED
    await dialog.setTitle("cancel");
    await assert.rejects(dialog.show(0n), (e) => e instanceof m.PlatformError && e.code === "USER_CANCELLED" && /0x800704c7/.test(e.message));

    // ITaskbarList3 through the CLSID's declared interface (TaskbarList=ITaskbarList3): BOOL and an [Optional] PCWSTR
    const taskbar = await m.TaskbarList.create();
    await taskbar.hrInit();
    await taskbar.markFullscreenWindow(7n, true);
    await taskbar.setThumbnailTooltip(7n, undefined);

    for (const h of [dialog, item, taskbar]) await h.close();
    assert.deepEqual(lb.stats("handles", "views", "strings", "taskmem"), { handles: 0, views: 0, strings: 0, taskmem: 0 });
  } finally {
    lb.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
