// @lapisui/notifications on Windows: builds test/windows/notifications-main.ts in both dev and release
// modes, runs in the interactive console session, verifies Start Menu Programs .lnk shortcut creation with the
// process AUMID (PKEY_AppUserModel_ID), WinRT ToastNotificationManager.show() + getSetting() match PowerShell
// ground truth, and typed errors on /push and /alarm.
import { test } from "node:test";
import assert from "node:assert/strict";
import { importWithStubs } from "../../lapis-capability-types/test/support/stub-host.mjs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { icon } from "./icon-source.ts";
import { consoleSession } from "../../bindgen-windows/test-support/session.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const session = consoleSession();

const PS = String.raw`
$name = [IO.Path]::GetFileNameWithoutExtension($exe)
$programs = [Environment]::GetFolderPath('Programs')
$lnk = Join-Path $programs ($name + '.lnk')
if (Test-Path $lnk) { Remove-Item -Force $lnk }
foreach ($i in 1..5) { & $exe threads }
"truth-lnk-alone " + (@(Get-ChildItem $programs -Filter ($name + '.lnk*')).Count -eq 1)
Remove-Item -Force $lnk
$title = 'LithToast-' + [guid]::NewGuid().ToString('N').Substring(0, 6)
& $exe $title 'Body from the test' '800'
"truth-lnk-exists " + (Test-Path $lnk)
if (Test-Path $lnk) {
  $wsh = New-Object -ComObject WScript.Shell
  $sc = $wsh.CreateShortcut($lnk)
  "truth-lnk-target " + ($sc.TargetPath -eq $exe)
  # Read System.AppUserModel.ID from the .lnk file via Shell32 PropertyStore
  Add-Type -Namespace LithNotifTruth -Name Native -MemberDefinition '
    [StructLayout(LayoutKind.Sequential, Pack=4)] public struct PROPERTYKEY { public Guid fmtid; public uint pid; }
    [StructLayout(LayoutKind.Sequential)] public struct PROPVARIANT { public ushort vt; public ushort r1; public ushort r2; public ushort r3; public IntPtr p1; public IntPtr p2; }
    [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IPropertyStore {
      int GetCount(out uint c);
      int GetAt(uint i, out PROPERTYKEY pk);
      int GetValue(ref PROPERTYKEY pk, out PROPVARIANT pv);
    }
    [DllImport("shell32.dll", CharSet=CharSet.Unicode)]
    public static extern int SHGetPropertyStoreFromParsingName(string path, IntPtr pbc, uint flags, [In] ref Guid riid, out IPropertyStore store);
    [DllImport("ole32.dll")] public static extern int PropVariantClear(ref PROPVARIANT pv);
    public static string ReadAumid(string path) {
      var iid = new Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99");
      IPropertyStore store;
      if (SHGetPropertyStoreFromParsingName(path, IntPtr.Zero, 0, ref iid, out store) != 0) return "";
      var pk = new PROPERTYKEY { fmtid = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"), pid = 5 };
      PROPVARIANT pv;
      if (store.GetValue(ref pk, out pv) != 0) return "";
      string val = pv.vt == 31 ? Marshal.PtrToStringUni(pv.p1) : "";
      PropVariantClear(ref pv);
      return val ?? "";
    }
  '
  $aumid = [LithNotifTruth.Native]::ReadAumid($lnk)
  "truth-lnk-aumid " + ($aumid -eq ('Typelith.' + $name))
  Remove-Item -Force $lnk
}
`;

for (const mode of ["dev", "release"]) {
  test(`@lapisui/notifications registers AUMID shortcut and delivers toast via WinRT ToastNotificationManager (${mode})`, { skip: session.skip }, async (t) => {
    const { exe, skip } = await session.buildProgram(PKG, resolve(PKG, "test/windows/notifications-main.ts"), "notifications", mode);
    if (skip) return t.skip(skip);
    const r = session.run(`$exe = '${exe}'\n` + PS, 120);
    assert.equal(r.status, 0, r.stdout);
    const lines = r.stdout.trim().split("\n").map(l => l.trimEnd());
    assert.deepEqual(lines.splice(0, 6), [...Array(5).fill("registered"), "truth-lnk-alone True"]);
    assert.match(lines[0] ?? "", /^permission (granted|denied) (granted|denied)$/, r.stdout);
    assert.ok(lines.includes("shown"), r.stdout);
    assert.ok(lines.includes("cancelled"), r.stdout);
    assert.ok(lines.includes("push NOT_IMPLEMENTED"), r.stdout);
    assert.ok(lines.includes("alarm NOT_IMPLEMENTED"), r.stdout);
    assert.ok(lines.includes("truth-lnk-exists True"), r.stdout);
    assert.ok(lines.includes("truth-lnk-target True"), r.stdout);
    assert.ok(lines.includes("truth-lnk-aumid True"), r.stdout);
  });
}

const WINRT_STUB = `
  class WinrtError extends Error { constructor(hresult, message = "") { super(message); this.hresult = hresult >>> 0; } }
  state.WinrtError = WinrtError;
  export const winrt = { WinrtError };`;

test("a toast activation reaches the feed with its action and the typed reply", async () => {
  const state = { toasts: [] };
  const { interactions, show } = await importWithStubs(new URL("../src/host/windows.ts", import.meta.url), {
    "lith:ffi": WINRT_STUB,
    "@typelith/bindgen-windows/errors": true,
    "./icon-file.js": "export const iconUrl = undefined;",
    "./windows-aumid.js": "export const ensureAumid = () => ({ packaged: true });",
    "../gen/windows-winrt.gen.js": `
      const disp = (extra = {}) => ({ ...extra, close() {}, [Symbol.dispose]() { this.close(); } });
      export const NotificationSetting = { Enabled: 0 };
      export const ToastDismissalReason = { UserCanceled: 0, ApplicationHidden: 1, TimedOut: 2 };
      export class ToastActivatedEventArgs {
        constructor(raw) { this.arguments_ = raw.arguments_; this.userInput = raw.userInput; }
        close() {} [Symbol.dispose]() {}
      }
      export const ToastDismissedEventArgs = { $of: x => x };
      export const ToastNotificationManager = { createToastNotifier: () => disp({ show(toast) { state.toasts.push(toast); } }) };
      export const XmlDocument = { create: () => disp({ loadXml(xml) { this.xml = xml; } }) };
      export const ToastNotification = { createToastNotification: () => disp({
        tag: "", group: "", suppressPopup: false,
        onActivated(handler) { this.activate = handler; return disp(); },
        onDismissed: () => disp(),
        onFailed: () => disp(),
      }) };`,
  }, state);
  const stop = new AbortController();
  const feed = interactions({ signal: stop.signal }), next = feed[Symbol.asyncIterator]();
  const activate = async (command, input) => {
    let closedInput = 0;
    const boxed = new Map(input.map(([k, v]) => [k, { as: () => v, close() {} }]));
    const valueSet = { as: () => boxed, close() { closedInput++; }, [Symbol.dispose]() { this.close(); } };
    await show({ id: "n1", title: "t", actions: [{ id: "answer", title: "Answer", replyPlaceholder: "say" }, { id: "mute", title: "Mute" }] });
    state.toasts.at(-1).activate(
      { close() {} },
      { as: () => ({ arguments_: command, userInput: valueSet }), close() {}, [Symbol.dispose]() {} },
    );
    if (command === "action:answer") assert.equal(closedInput, 1, "ValueSet handle closed in finally");
    const item = (await next.next()).value;
    await item.finish();
    return [item.notificationId, item.actionId, item.reply];
  };
  assert.deepEqual(await activate("action:answer", [["reply_answer", "hello"]]), ["n1", "answer", "hello"]);
  assert.deepEqual(await activate("action:mute", [["reply_answer", "ignored"]]), ["n1", "mute", null]);
  assert.deepEqual(await activate("notice:n1", []), ["n1", null, null], "a click on the body");
  stop.abort();
  assert.equal((await next.next()).done, true);
});

test("clicks while nobody subscribes to interactions() are not retained for later feeds", async () => {
  const state = { toasts: [], clicks: 0 };
  const { interactions, show } = await importWithStubs(new URL("../src/host/windows.ts", import.meta.url), {
    "lith:ffi": WINRT_STUB,
    "@typelith/bindgen-windows/errors": true,
    "./icon-file.js": "export const iconUrl = undefined;",
    "./windows-aumid.js": "export const ensureAumid = () => ({ packaged: true });",
    "./click.js": "export const clicked = () => { state.clicks++; }, hasWindow = () => true, manual = new Set(), watchWindow = () => {};",
    "../gen/windows-winrt.gen.js": `
      const disp = (extra = {}) => ({ ...extra, close() {}, [Symbol.dispose]() { this.close(); } });
      export const NotificationSetting = { Enabled: 0 };
      export const ToastDismissalReason = { UserCanceled: 0, ApplicationHidden: 1, TimedOut: 2 };
      export class ToastActivatedEventArgs {
        constructor(raw) { this.arguments_ = raw.arguments_; this.userInput = raw.userInput; }
        close() {} [Symbol.dispose]() {}
      }
      export const ToastDismissedEventArgs = { $of: x => x };
      export const ToastNotificationManager = { createToastNotifier: () => disp({ show(toast) { state.toasts.push(toast); } }) };
      export const XmlDocument = { create: () => disp({ loadXml(xml) { this.xml = xml; } }) };
      export const ToastNotification = { createToastNotification: () => disp({
        tag: "", group: "", suppressPopup: false,
        onActivated(handler) { this.activate = handler; return disp(); },
        onDismissed: () => disp(),
        onFailed: () => disp(),
      }) };`,
  }, state);
  const click = id => state.toasts.at(-1).activate(
    { close() {} },
    { as: () => ({ arguments_: "notice:" + id, userInput: null }), close() {}, [Symbol.dispose]() {} },
  );
  for (let i = 0; i < 5; i++) {
    await show({ id: "unsubscribed-" + i, title: "t" });
    click("unsubscribed-" + i);
  }
  assert.equal(state.clicks, 5);
  const feed = interactions();
  await show({ id: "live", title: "t" });
  click("live");
  const first = (await feed[Symbol.asyncIterator]().next()).value;
  assert.equal(first.notificationId, "live");
  await feed.close();
});

test("an id names one toast in every channel, cancel removes it, and the icon goes into the toast", async () => {
  const state = { calls: [], xml: [], packaged: false, missing: false };
  const { cancel, canRequireAuthentication, show } = await importWithStubs(new URL("../src/host/windows.ts", import.meta.url), {
    "lith:ffi": WINRT_STUB,
    "@typelith/bindgen-windows/errors": true,
    "./icon-file.js": `export const iconUrl = async icon => "file:///C:/a&b/" + icon.name;`,
    "./windows-aumid.js": "export const ensureAumid = () => ({ packaged: state.packaged, aumid: 'Typelith.app' });",
    "../gen/windows-winrt.gen.js": `
      const disp = (extra = {}) => Object.assign(extra, { close() {}, [Symbol.dispose]() { this.close(); } });
      const remove = (...args) => { state.calls.push(["remove", ...args]); if (state.missing) throw new state.WinrtError(0x80070490, "not found"); };
      export const NotificationSetting = { Enabled: 0 };
      export const ToastDismissalReason = { UserCanceled: 0, ApplicationHidden: 1, TimedOut: 2 };
      export class ToastActivatedEventArgs {}
      export const ToastDismissedEventArgs = { $of: x => x };
      export const ToastNotificationManager = {
        createToastNotifierWithId: () => disp({ show() {} }),
        get history() { return disp({ removeGroupedTag: remove, removeGroupedTagWithId: remove }); },
      };
      export const XmlDocument = { create: () => disp({ loadXml(xml) { state.xml.push(xml); } }) };
      export const ToastNotification = { createToastNotification: () => disp({
        set tag(tag) { state.calls.push(["tag", tag]); },
        set group(group) { state.calls.push(["group", group]); },
        set suppressPopup(quiet) { state.calls.push(["quiet", quiet]); },
      }) };`,
  }, state);
  await show({ id: "n1", title: "t", channelId: "news", icon });
  await show({ id: "n1", title: "t" });
  await cancel("n1");
  state.packaged = true;
  await cancel("n1");
  state.missing = true;
  await cancel("n1"); // not shown: no error
  assert.deepEqual(state.calls, [
    ["tag", "n1"], ["group", "lith"], ["tag", "n1"], ["group", "lith"],
    ["remove", "n1", "lith", "Typelith.app"], ["remove", "n1", "lith"], ["remove", "n1", "lith"],
  ]);
  assert.match(state.xml[0], /<image placement="appLogoOverride" src="file:\/\/\/C:\/a&amp;b\/dot.png"\/>/);
  assert.doesNotMatch(state.xml[1], /<image/);

  // Windows takes 64 characters for a tag and 64 for a group: ids that differ after the first 64 stay two toasts.
  state.calls.length = 0;
  state.packaged = state.missing = false;
  const long = "session/".repeat(8), [one, two] = [long + "one", long + "two"];
  await show({ id: one, title: "t" });
  await show({ id: two, title: "t" });
  await cancel(one);
  const [tag1, group1, tag2, group2, removed] = state.calls.map(c => c.slice(1));
  assert.notDeepEqual([tag1, group1], [tag2, group2]);
  assert.deepEqual(removed.slice(0, 2), [...tag1, ...group1]);
  for (const [text] of [tag1, group1]) assert.ok(text.length <= 64, text);
  await assert.rejects(show({ id: "x".repeat(125), title: "t" }), { code: "UNSUPPORTED_OPTION" });
  await cancel("x".repeat(125));

  state.calls.length = state.xml.length = 0;
  state.packaged = false;
  await show({ id: "job", title: "Copy", body: "3 < 12", progress: 0.25 });
  await show({ id: "job", title: "Copy", progress: "indeterminate" });
  await show({ id: "job", title: "Done" });
  assert.deepEqual(state.calls.filter(c => c[0] === "quiet"), [["quiet", true]], "only an update of the bar is silent");
  assert.deepEqual(state.xml.map(xml => /<progress [^>]*\/>/.exec(xml)?.[0]), ['<progress value="0.25" status="3 &lt; 12"/>', '<progress value="indeterminate" status=""/>', undefined]);
  assert.equal(await canRequireAuthentication(), false);
  state.xml.length = 0;
  await show({ id: "ask", title: "t", actions: [{ id: "allow", title: "Allow", authenticationRequired: true }, { id: "open", title: "Open" }] });
  assert.deepEqual(state.xml[0].match(/<action [^>]*\/>/g), ['<action content="Open" arguments="action:open" activationType="foreground"/>']);
  await assert.rejects(show({ id: "job", title: "t", progress: 2 }), { code: "UNSUPPORTED_OPTION" });
  await assert.rejects(show({ id: "job", title: "t", ongoing: true }), { code: "UNSUPPORTED_OPTION" });
});

test("a character XML cannot hold is left out, and a toast the user dismissed shows again", async () => {
  const state = { xml: [], quiet: [], toasts: [] };
  const { interactions, show } = await importWithStubs(new URL("../src/host/windows.ts", import.meta.url), {
    "lith:ffi": WINRT_STUB,
    "@typelith/bindgen-windows/errors": true,
    "./icon-file.js": "export const iconUrl = undefined;",
    "./windows-aumid.js": "export const ensureAumid = () => ({ packaged: true });",
    "../gen/windows-winrt.gen.js": `
      const disp = (extra = {}) => Object.assign(extra, { close() {}, [Symbol.dispose]() { this.close(); } });
      export const NotificationSetting = { Enabled: 0 };
      export const ToastDismissalReason = { UserCanceled: 0, ApplicationHidden: 1, TimedOut: 2 };
      export class ToastActivatedEventArgs {}
      export const ToastDismissedEventArgs = { $of: x => x };
      export const ToastNotificationManager = { createToastNotifier: () => disp({ show() {} }) };
      export const XmlDocument = { create: () => disp({ loadXml(xml) { state.xml.push(xml); } }) };
      export const ToastNotification = { createToastNotification: () => { const toast = disp({
        tag: "", group: "",
        set suppressPopup(_v) { state.quiet.push(state.toasts.length); },
        onActivated: () => disp(),
        onDismissed(handler) { this.dismiss = handler; return disp(); },
        onFailed: () => disp(),
      }); state.toasts.push(toast); return toast; } };`,
  }, state);
  const feed = interactions();
  const notice = { id: "p", title: "a\u0001b\ufffe\n\u{1F600}", progress: 0.5 };
  const dismiss = reason => state.toasts.at(-1).dismiss({ close() {} }, { reason, close() {}, [Symbol.dispose]() {} });
  await show(notice);
  assert.match(state.xml[0], /<text>ab\n\u{1F600}<\/text>/u);
  dismiss(2); // TimedOut: it went to the notification centre
  await show(notice);
  dismiss(0); // UserCanceled
  await show(notice);
  assert.deepEqual(state.quiet, [2], "only the update of a toast that is still there makes no sound");
  await feed.close();
});

test("a Start menu shortcut that is another program's is left as it is", async () => {
  for (const [target, saved] of [[null, "app"], ["C:\\bin\\app.exe", "app"], ["c:\\BIN\\app.exe", "app"], ["D:\\other\\app.exe", "app (Typelith.app)"]]) {
    const state = { target, saved: [] };
    const { ensureAumid } = await importWithStubs(new URL("../src/host/windows-aumid.ts", import.meta.url), {
      "lith:fs": "export const existsSync = () => state.target !== null;",
      "@typelith/bindgen-windows/errors": `export const windowsError = error => error;`,
      "@typelith/bindgen-windows/win32": `
        export const wide = text => text, executableName = () => "app", lastError = () => 0;
        export const readPointer = b => BigInt(b[0]), readWide = () => "C:\\\\Programs";
        export const fromWide = () => "C:\\\\bin\\\\app.exe";`,
      "../gen/windows.gen.js": `
        export const CoTaskMemFree = () => {}, FOLDERID_Programs = 0;
        export const GetCurrentPackageFamilyName = () => 15700, SHGetKnownFolderPath = () => 0, SetCurrentProcessExplicitAppUserModelID = () => 0;
        export const GetModuleFileNameW = () => 15;
        export const CreateMutexW = () => 3n, WaitForSingleObject = mutex => { state.held = mutex; return 0; };
        export const ReleaseMutex = mutex => { if (state.held === mutex) state.held = 0n; }, CloseHandle = () => {};`,
      "../gen/windows-com.gen.js": `
        const disp = (extra = {}) => ({ ...extra, close() {}, [Symbol.dispose]() {} });
        export const STGM = { STGM_READWRITE: 2 };
        export const ShellLink = { create: () => disp({
          getPath(buf) { for (let i = 0; i < state.target.length; i++) buf[i] = state.target.charCodeAt(i); buf[state.target.length] = 0; return 0; },
          setPath() {},
        }) };
        export const IPersistFile = { from: () => disp({ load() {}, save(path) { state.saved.push([path, state.held]); } }) };
        export const IPropertyStore = { from: () => disp({ setValue() {}, commit() {} }) };`,
    }, state);
    ensureAumid();
    assert.deepEqual(state.saved, [["C:\\Programs\\" + saved + ".lnk", 3n]], String(target));
    assert.equal(state.held, 0n);
  }
});
