// The classes that `lith bindgen winmd --ffi` wrote (devices.gen.ts from the metadata of Windows, shell.gen.ts from Win32Metadata), as a
// program uses them. No dialog is shown.
import { dlopen, wincom } from "lith:ffi";
import { DeviceInformation, DeviceWatcherStatus, FileOpenPicker, PickerViewMode } from "./devices.gen.js";
import { FileOpenDialog, IInitializeWithWindow, IPersistStream, ShellLink, implementIStream } from "./shell.gen.js";

// ---- Events

using watcher = DeviceInformation.createWatcher()!;
const end = Promise.withResolvers<string>();
let found = 0;
{
  using _added = watcher.onAdded((_sender, device) => { if (device !== null) found++; });
  using _completed = watcher.onEnumerationCompleted(sender => { end.resolve(sender?.as("Windows.Devices.Enumeration.DeviceWatcher") === undefined ? "nobody" : "the watcher"); });
  watcher.start();
  console.log("enumerated by", await end.promise, found > 0, watcher.status === DeviceWatcherStatus.EnumerationCompleted);
}
watcher.stop();

// ---- A picker, which needs a window and the thread with a message loop

const { functions: { GetDesktopWindow } } = dlopen("user32.dll", { GetDesktopWindow: { arguments: [], return: "pointer" } });
using picker = await FileOpenPicker.create();
await picker.setViewMode(PickerViewMode.Thumbnail);
console.log("a picker:", await picker.getViewMode() === PickerViewMode.Thumbnail, typeof picker.pickSingleFileAsync);
await (await IInitializeWithWindow.from(picker)).initialize(GetDesktopWindow());

// ---- COM

using link = ShellLink.create({ context: "inproc" });
link.setPath("C:\\Windows\\notepad.exe");
link.setDescription("An editor");
const room = Array.from({ length: 64 }, () => 0);
link.getDescription(room, room.length);
console.log("a shortcut:", String.fromCharCode(...room.slice(0, room.indexOf(0))), link.getShowCmd());

let written = 0;
{
  using stream = implementIStream({
    write(bytes, _size, count) {
      written += bytes?.length ?? 0;
      if (count !== null) count.value = bytes?.length ?? 0;
      return 0;
    },
    seek() { throw new wincom.WincomError(0x80004001, "this stream only takes what is written"); },
  });
  IPersistStream.from(link).save(stream, true);
}
console.log("written to a stream of the program:", written > 76);

using dialog = await FileOpenDialog.create();
await dialog.setTitle("Never shown");
console.log("a dialog:", (await dialog.getOptions() & 0x1000) !== 0, dialog instanceof wincom.WincomObject);
