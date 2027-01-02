// The reader of Windows metadata (winmd-read.ts: PE, the streams and tables of ECMA-335, signatures, attributes), and `lith bindgen winmd`.
// The metadata is written by tests/bindgen/winmd/winmd-writer.mjs from the descriptions in fixtures.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { fullName, methodSig, readWinmd, WinmdFormatError } from "../src/bindgen/windows/winmd-read.ts";
import { runLith } from "./support/lith.mjs";

const LITH = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const WINMD = join(LITH, "tests/bindgen/winmd");
const { writeWinmd } = await import(join(WINMD, "winmd-writer.mjs"));
const { NOTIFICATIONS, STORAGE, ODD, WIN32_SHELL } = await import(join(WINMD, "fixtures.mjs"));

test("the reader: PE image, streams, tables, signatures and attributes; narrow and wide heap indexes; errors", () => {
  for (const wide of [false, true]) {
    const md = readWinmd(writeWinmd({ ...STORAGE, wide }));
    assert.equal(md.module, "Windows.Storage.winmd");
    const picker = md.types.find((t) => t.name === "IFileOpenPicker");
    assert.equal(picker.namespace, "Windows.Storage.Pickers");
    assert.deepEqual(picker.methods.map((m) => m.name).slice(0, 3), ["get_ViewMode", "put_ViewMode", "get_SuggestedStartLocation"]);
    assert.deepEqual(picker.attrs, [{ type: "Windows.Foundation.Metadata.GuidAttribute", args: [0x2ca8278a, 0x12c5, 0x4c5f, 0x89, 0x77, 0x94, 0x54, 0x77, 0x93, 0xc2, 0x41], named: {} }]);
    const multi = picker.methods.find((m) => m.name === "PickMultipleFilesAsync").sig.ret;
    assert.equal(multi.k, "generic");
    assert.equal(fullName(md, multi.table, multi.row), "Windows.Foundation.IAsyncOperation`1");
    assert.equal(fullName(md, multi.args[0].table, multi.args[0].row), "Windows.Foundation.Collections.IVectorView`1");
    const cls = md.types.find((t) => t.name === "FileOpenPicker");
    assert.deepEqual(cls.attrs.map((a) => [a.type.split(".").pop(), a.args]), [["ActivatableAttribute", [1]], ["ThreadingAttribute", [1]]]);
    assert.deepEqual(cls.interfaces[0].attrs.map((a) => a.type), ["Windows.Foundation.Metadata.DefaultAttribute"]);
    const flags = md.types.find((t) => t.name === "FileAttributes");
    assert.deepEqual(flags.fields.map((f) => [f.name, f.constant]), [["value__", undefined], ["Normal", 0], ["ReadOnly", 1], ["Directory", 16], ["Archive", 32], ["Temporary", 256], ["LocallyIncomplete", 512]]);
    assert.deepEqual(md.types.find((t) => t.name === "IVector`1").generics, ["T"]);
  }
  // a MethodDef attribute constructor (the [Overload] type is defined in the file, as in the SDK's union metadata)
  const n = readWinmd(writeWinmd(NOTIFICATIONS));
  const statics = n.types.find((t) => t.name === "IToastNotificationManagerStatics");
  assert.deepEqual(statics.methods[1].attrs, [{ type: "Windows.Foundation.Metadata.OverloadAttribute", args: ["CreateToastNotifierWithId"], named: {} }]);
  const toast = n.types.find((t) => t.name === "ToastNotification");
  assert.deepEqual(toast.attrs[0], { type: "Windows.Foundation.Metadata.ActivatableAttribute", args: ["Windows.UI.Notifications.IToastNotificationFactory", 1], named: {} });
  // a TypeSpec interface (StringBag : IIterable<String>)
  const odd = readWinmd(writeWinmd(ODD));
  assert.equal(odd.types.find((t) => t.name === "StringBag").interfaces[1].type.k, "generic");
  assert.deepEqual(methodSig(Uint8Array.of(0x20, 2, 0x08, 0x0e, 0x1d, 0x09)).params, [{ k: "prim", e: 0x0e }, { k: "szarray", of: { k: "prim", e: 0x09 } }]);

  const good = writeWinmd(STORAGE);
  for (const [bytes, re] of [
    [Uint8Array.of(1, 2, 3), /out of bounds|MZ/],
    [(() => { const b = good.slice(); b[0] = 0; return b; })(), /no MZ header/],
    [(() => { const b = good.slice(); b[0x80] = 0; return b; })(), /no PE signature/],
    [(() => { const b = good.slice(); b.fill(0, 0x98 + 96 + 14 * 8, 0x98 + 96 + 14 * 8 + 8); return b; })(), /no CLI header/],
    [(() => { const b = good.slice(); b[0x200 + 72] = 0; return b; })(), /BSJB/],
    [good.slice(0, 0x300), /out of bounds/],
  ]) assert.throws(() => readWinmd(bytes), (e) => e instanceof WinmdFormatError && re.test(e.message), String(re));
});

test("the writer and the reader are deterministic", () => {
  for (const f of [NOTIFICATIONS, STORAGE, ODD, WIN32_SHELL]) assert.deepEqual(writeWinmd(f), writeWinmd(f));
});

// `lith` with a cache of its own; `messages` collects what it prints.
function host(root) {
  const env = { ...process.env, LITH_CACHE_DIR: join(root, "cache") };
  const messages = [];
  const lith = async (args) => {
    const { code, output } = await runLith(args, { env });
    messages.push(output);
    return code;
  };
  return { lith, messages };
}

test("winmd writes classes over winrt and wincom of lith:ffi", async () => {
  using tmp = mkdtempDisposableSync(join(LITH, "lith-bindgen-winmd-ffi-"));
  const root = tmp.path, { lith, messages } = host(root);
  const write = async (fixtures, ...options) => {
    const files = fixtures.map(f => join(root, f.module));
    fixtures.forEach((f, i) => writeFileSync(files[i], writeWinmd(f)));
    messages.length = 0;
    const code = await lith(["bindgen", "winmd", ...files, "-o", root, ...options]), said = messages.join("");
    assert.equal(code, 0, said);
    return { said, text: readFileSync(join(root, "windows.gen.ts"), "utf8") };
  };
  const has = (text, lines) => { for (const line of lines) assert.ok(text.includes(line), `${line}\nis not in\n${text}`); };

  const toast = await write([NOTIFICATIONS], "--roots", "ToastNotification,ToastNotificationManager", "--members", "ToastNotificationManager=createToastNotifierWithId,getTemplateContent");
  has(toast.text, [
    `import { winrt } from "lith:ffi";`,
    "export const ToastTemplateType = { ToastImageAndText01: 0,",
    `_ToastNotification.constructorMethod({ arguments: ["Windows.Data.Xml.Dom.XmlDocument?"] });`,
    `const _ToastNotification_onDismissed = _ToastNotification.event("Dismissed", "TypedEventHandler<Windows.UI.Notifications.ToastNotification?, Windows.UI.Notifications.ToastDismissedEventArgs?>");`,
    `_ToastNotificationManager.staticMethod("CreateToastNotifier", { arguments: ["String"], return: "Windows.UI.Notifications.ToastNotifier?" });`,
    "  get tag(): string { return _ToastNotification_tag.get(this); }",
    "  set tag(value: string) { _ToastNotification_tag.set(this, value); }",
  ]);
  assert.doesNotMatch(toast.text, /offDismissed|static createToastNotifier\(/);

  const picker = await write([STORAGE], "--roots", "FileOpenPicker,StorageFile", "--main", "FileOpenPicker");
  has(picker.text, [
    "  static async create(): Promise<FileOpenPicker> {",
    `_FileOpenPicker.property("ViewMode", "enum Windows.Storage.Pickers.PickerViewMode", { thread: "main" });`,
    "  setViewMode(value: number): Promise<void> {",
    "  async pickSingleFileAsync(options?: winrt.AsyncOptions): Promise<StorageFile | null> { return StorageFile.$of((await _FileOpenPicker_pickSingleFileAsync(this, options))); }",
  ]);

  const odd = await write([ODD], "--roots", "StringBag");
  has(odd.text, [
    `_StringBag.method("TryGet", { arguments: ["String", { out: "String" }], return: "Boolean" });`,
    `{ delegate: "Lith.Fixture.Answer", arguments: [`,
    `{ struct: "Lith.Fixture.Point", fields: { X: "Single", Y: "Single", Flag: "Boolean", Id: "Int64", Name: "String" } } as const;`,
    "  close_(): void {",
  ]);
  assert.match(odd.said, /not projected: Lith\.Fixture\.IOdd\.Elsewhere: Lith\.Elsewhere\.Thing is in metadata that was not given/);

  const shell = await write([WIN32_SHELL], "--roots", "TaskbarList=ITaskbarList3,FileOpenDialog,IShellItem", "--main", "IFileOpenDialog", "--implement", "IFileDialogEvents");
  has(shell.text, [
    `import { wincom } from "lith:ffi";`,
    // after the three of IUnknown, the one of IModalWindow and the 23 of IFileDialog
    `_IFileOpenDialog.method(27, { arguments: [], return: _IShellItemArray.orNull, thread: "main" });`,
    `wincom.create("56fdf344-fd6d-11d0-958a-006097c9a090", _ITaskbarList3, { context })`,
    `_IFileOpenDialog.method(4, { arguments: ["UInt32", { in: { array: _COMDLG_FILTERSPEC }, size: 0 }], return: "void", thread: "main" });`,
    "  async getFolder(): Promise<IShellItem | null> {",
    "  onFileOk(pfd: ",
    "    onFolderChanging: { entry: 4, ",
  ]);
  assert.match(shell.said, /not projected: /);

  messages.length = 0;
  assert.equal(await lith(["bindgen", "winmd", join(root, ODD.module), "--roots", "Nope", "-o", root]), 1);
  assert.match(messages.join(""), /no type or function Nope in the metadata that was given/);
  // The roots decide what is written. A struct without fields is a class of COM, and COMDLG_FILTERSPEC has some.
  for (const [code, said, ...options] of [
    [0, /src.gen.windows\.gen\.ts/, "COMDLG_FILTERSPEC"],
    [1, /no function of a DLL, struct or constant: IShellItem, FileOpenDialog \(give classes and interfaces in a call of their own/, "COMDLG_FILTERSPEC,IShellItem,FileOpenDialog"],
    [2, /--name, --members, --main and --implement are for classes and interfaces/, "COMDLG_FILTERSPEC", "--main", "IShellItem"],
    [2, /--kind and --module are for functions of DLLs, structs and constants/, "IShellItem", "--module", "shell"],
  ]) {
    messages.length = 0;
    assert.equal(await lith(["bindgen", "winmd", join(root, WIN32_SHELL.module), "-o", root, "--roots", ...options]), code, messages.join(""));
    assert.match(messages.join(""), said);
  }
  const windows = readFileSync(join(root, "src/gen/windows.gen.ts"), "utf8");
  assert.match(windows, /export const COMDLG_FILTERSPEC = \{ size: 16, /);
  assert.doesNotMatch(windows, /wincom/);
  writeFileSync(join(root, "bad.winmd"), "MZ not really");
  for (const [file, code, said] of [["bad.winmd", 1, /bad\.winmd: /], ["missing.winmd", 2, /does not exist/]]) {
    messages.length = 0;
    assert.equal(await lith(["bindgen", "winmd", join(root, file), "--roots", "X", "-o", root]), code);
    assert.match(messages.join(""), said);
  }
});
