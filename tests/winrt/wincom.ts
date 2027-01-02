// A tour of `wincom` of lith:ffi: a shortcut of the shell, which is made, saved and read, a stream in TypeScript, and a dialog that is not shown.
import { wincom } from "lith:ffi";
import { existsSync, mkdtempSync, rmSync } from "lith:fs";
import { tmpdir } from "lith:os";
import { join } from "lith:path";

function failure(action: () => unknown): string {
  try {
    return "nothing, but " + String(action());
  } catch (e) {
    // the message is in the language of the system
    return e instanceof wincom.WincomError ? `${e.name} 0x${e.hresult.toString(16)}, ${e.message === "" ? "without" : "with"} a message` : String(e);
  }
}

const IShellLinkW = wincom.find("000214F9-0000-0000-C000-000000000046", { name: "IShellLinkW" });
const getPath = IShellLinkW.method(3, { arguments: [{ out: "UInt16[]", size: 1 }, "Int32", "pointer", "UInt32"], return: "void" });
const getArguments = IShellLinkW.method(10, { arguments: [{ out: "UInt16[]", size: 1 }, "Int32"], return: "void" });
const setArguments = IShellLinkW.method(11, { arguments: ["PCWSTR"], return: "void" });
const getShow = IShellLinkW.method(14, { arguments: [], return: "Int32" }), setShow = IShellLinkW.method(15, { arguments: ["Int32"], return: "void" });
const setPath = IShellLinkW.method(20, { arguments: ["PCWSTR"], return: "void" });

const IPersist = wincom.find("0000010c-0000-0000-C000-000000000046", { name: "IPersist" });
const IPersistFile = wincom.find("0000010b-0000-0000-C000-000000000046", { name: "IPersistFile", extends: IPersist });
const getClass = IPersist.method(3, { arguments: [], return: "Guid" });
const load = IPersistFile.method(5, { arguments: ["PCWSTR", "UInt32"], return: "void" }), save = IPersistFile.method(6, { arguments: ["PCWSTR", "BOOL"], return: "void" });
const currentFile = IPersistFile.method(8, { arguments: [], return: "PWSTR" });
// it returns S_OK or S_FALSE, so the HRESULT itself is the answer
const isDirty = IPersistFile.method(4, { arguments: [], return: "HRESULT", hresult: false });

const PROPERTYKEY = { struct: "PROPERTYKEY", fields: { fmtid: "Guid", pid: "UInt32" } } as const;
const IPropertyStore = wincom.find("886d8eeb-8cf2-4446-8d02-cdba1dbdcf99", { name: "IPropertyStore" });
const getValue = IPropertyStore.method(5, { arguments: [{ in: PROPERTYKEY }], return: "PROPVARIANT" });
const setValue = IPropertyStore.method(6, { arguments: [{ in: PROPERTYKEY }, "REFPROPVARIANT"], return: "void" });
const commit = IPropertyStore.method(7, { arguments: [], return: "void" });
/** System.AppUserModel.ID, and a number beside it. */
const APP_ID = { fmtid: "9f4c2855-9f79-4b39-a8d0-e1d42de1d5f3", pid: 5 }, TILE = { fmtid: "9f4c2855-9f79-4b39-a8d0-e1d42de1d5f3", pid: 11 };

const ShellLink = "00021401-0000-0000-C000-000000000046";
const createLink = () => wincom.create(ShellLink, IShellLinkW, { context: "inproc" });
/** The characters before the zero. */
const text = (units: number[]): string => String.fromCharCode(...units.slice(0, units.indexOf(0)));
const room = (): number[] => Array.from({ length: 260 }, () => 0);
function target(link: wincom.WincomObject<typeof IShellLinkW.iid>): string {
  const path = room(), words = room();
  getPath(link, path, path.length, 0n, 0);
  getArguments(link, words, words.length);
  return `${text(path)} ${text(words)}`;
}

// ---- A shortcut

const directory = mkdtempSync(join(tmpdir(), "wincom-")), file = join(directory, "Notes.lnk");
try {
  {
    using link = createLink();
    setPath(link, "C:\\Windows\\notepad.exe");
    setArguments(link, "notes.txt");
    setShow(link, 3);
    using store = link.as(IPropertyStore);
    setValue(store, APP_ID, "Example.Notes");
    setValue(store, TILE, true);
    commit(store);
    using persist = link.as(IPersistFile);
    console.log("a class by its identifier, and another interface of the object:", getClass(persist), isDirty(persist));
    save(persist, file, true);
    console.log("a string that the callee makes:", currentFile(persist).endsWith("Notes.lnk"), existsSync(file));
  }
  using link = createLink();
  load(link.as(IPersistFile), file, 0);
  console.log("the shortcut, read again:", target(link), getShow(link));
  using store = link.as(IPropertyStore);
  console.log("its properties:", getValue(store, APP_ID), getValue(store, TILE), getValue(store, { ...APP_ID, pid: 2 }));
} finally {
  rmSync(directory, { recursive: true });
}

// ---- An interface in TypeScript: the shell writes a shortcut into it, and reads it again

const ISequentialStream = wincom.find("0c733a30-2a1c-11ce-ade5-00aa0044773d", { name: "ISequentialStream" });
const IStream = wincom.find("0000000c-0000-0000-C000-000000000046", { name: "IStream", extends: ISequentialStream });
const IPersistStream = wincom.find("00000109-0000-0000-C000-000000000046", { name: "IPersistStream", extends: IPersist });
const loadFrom = IPersistStream.method(5, { arguments: [IStream], return: "void", thread: "pool" });
const saveTo = IPersistStream.method(6, { arguments: [IStream, "BOOL"], return: "void" });
function memory() {
  let all = new Uint8Array(0), at = 0;
  const stream = IStream.implement({
    Read: {
      entry: 3, hresult: false, arguments: [{ out: "UInt8[]", size: 1 }, "UInt32", { out: "UInt32" }], return: "HRESULT",
      call(into, _size, count) {
        const part = all.subarray(at, at + into.length);
        into.set(part);
        at += part.length;
        count.value = part.length;
        return part.length < into.length ? 1 : 0;
      },
    },
    Write: {
      entry: 4, arguments: [{ in: "UInt8[]", size: 1 }, "UInt32", { out: "UInt32" }], return: "void",
      call(from, _size, count) {
        if (from === null) return;
        const next = new Uint8Array(Math.max(all.length, at + from.length));
        next.set(all);
        next.set(from, at);
        [all, at] = [next, at + from.length];
        count.value = from.length;
      },
    },
    Seek: {
      entry: 5, arguments: ["Int64", "UInt32", { out: "UInt64" }], return: "void",
      call(by, origin, now) {
        at = Number(by) + (origin === 0 ? 0 : origin === 1 ? at : all.length);
        now.value = BigInt(at);
      },
    },
  });
  return { stream, rewind() { at = 0; return all.length; } };
}
{
  const { stream: made, rewind } = memory();
  using stream = made;
  using link = createLink();
  setPath(link, "C:\\Windows\\regedit.exe");
  setArguments(link, "/m");
  saveTo(link.as(IPersistStream), stream, true);
  const size = rewind();
  using copy = createLink();
  // on another thread, which waits for the program each time
  await loadFrom(copy.as(IPersistStream), stream);
  console.log("through a stream in TypeScript:", size > 100, target(copy));
}

// ---- A dialog. Nobody sees it.

const IModalWindow = wincom.find("b4db1657-70d7-485e-8e3e-6fcb5a5c1802", { name: "IModalWindow" });
const IFileDialog = wincom.find("42f85136-db7e-439c-85f1-e4075d135fc8", { name: "IFileDialog", extends: IModalWindow });
const IFileOpenDialog = wincom.find("d57c7288-d4ad-4768-be02-9d969532d960", { name: "IFileOpenDialog", extends: IFileDialog });
const onMain = { thread: "main" } as const;
const getOptions = IFileDialog.method(10, { arguments: [], return: "UInt32", ...onMain }), setOptions = IFileDialog.method(9, { arguments: ["UInt32"], return: "void", ...onMain });
const setName = IFileDialog.method(15, { arguments: ["PCWSTR"], return: "void", ...onMain }), getName = IFileDialog.method(16, { arguments: [], return: "PWSTR", ...onMain });
const PICK_FOLDERS = 0x20, FILE_MUST_EXIST = 0x1000;
{
  using dialog = await wincom.create("DC1C5A9C-E88A-4dde-A5A1-60F82A20AEF7", IFileOpenDialog, onMain);
  const before = await getOptions(dialog);
  await setOptions(dialog, before | PICK_FOLDERS);
  await setName(dialog, "notes.txt");
  console.log("a dialog, on the thread with a message loop:", (before & FILE_MUST_EXIST) !== 0, (await getOptions(dialog) & PICK_FOLDERS) !== 0, await getName(dialog));
}

// ---- Errors

console.log("a class that is not there:", failure(() => wincom.create("00000000-1111-2222-3333-444444444444", IShellLinkW)));
{
  using link = createLink();
  console.log("an interface that it does not have:", failure(() => link.as(IFileDialog)));
  console.log("a failure:", failure(() => { load(link.as(IPersistFile), "C:\\no\\such\\file.lnk", 0); }));
}
