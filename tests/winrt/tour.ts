// A tour of `winrt` of lith:ffi: classes of the Windows Runtime that need no window, no installed application and no permission.
import { winrt, wincom } from "lith:ffi";
import { mkdtempSync, rmSync, writeFileSync } from "lith:fs";
import { tmpdir } from "lith:os";
import { join } from "lith:path";

/** What goes wrong in `action`. */
function failure(action: () => unknown): string {
  try {
    return "nothing, but " + String(action());
  } catch (e) {
    // the message is in the language of the system
    return e instanceof winrt.WinrtError ? `${e.name} 0x${e.hresult.toString(16)}, ${e.message === "" ? "without" : "with"} a message` : String(e);
  }
}

// ---- Calls

const PowerManager = winrt.find("Windows.System.Power.PowerManager");
const percent = PowerManager.staticProperty("RemainingChargePercent", "Int32").get();
// how much it is depends on the computer
console.log("a static property:", percent >= 0 && percent <= 100);

const Uri = winrt.find("Windows.Foundation.Uri");
const createUri = Uri.constructorMethod({ arguments: ["String"] });
const host = Uri.property("Host", "String"), port = Uri.property("Port", "Int32");
const combine = Uri.method("CombineUri", { arguments: ["String"], return: "Windows.Foundation.Uri" });
{
  using base = createUri("https://example.org:8080/a/b");
  using other = combine(base, "../c?d=é");
  console.log("a constructor, properties and a method:", host.get(base), port.get(base), other.toString());
}

const DecimalFormatter = winrt.find("Windows.Globalization.NumberFormatting.DecimalFormatter");
const parseInteger = DecimalFormatter.method("ParseInt", { arguments: ["String"], return: "IReference<Int64>" });
{
  using formatter = DecimalFormatter.constructorMethod({ arguments: [] })();
  console.log("a number, and null:", parseInteger(formatter, "42"), parseInteger(formatter, "many"));
}

const fromArgb = winrt.find("Windows.UI.ColorHelper").staticMethod("FromArgb", {
  arguments: ["UInt8", "UInt8", "UInt8", "UInt8"], return: { struct: "Windows.UI.Color", fields: { A: "UInt8", R: "UInt8", G: "UInt8", B: "UInt8" } },
});
console.log("a struct:", fromArgb(255, 1, 2, 3));
console.log("and another one, in an object:", winrt.box("Rect", { X: 1, Y: 2, Width: 3.5, Height: 4 }).as("Rect"));

const Buffers = winrt.find("Windows.Security.Cryptography.CryptographicBuffer"), IBuffer = "Windows.Storage.Streams.IBuffer";
const fromBytes = Buffers.staticMethod("CreateFromByteArray", { arguments: ["UInt8[]"], return: IBuffer });
const toHex = Buffers.staticMethod("EncodeToHexString", { arguments: [IBuffer], return: "String" });
const copyBytes = Buffers.staticMethod("CopyToByteArray", { arguments: [IBuffer, { out: "UInt8[]" }], return: "void" });
const bytes = fromBytes(new Uint8Array([1, 2, 254])), copied: winrt.Cell<Uint8Array> = { value: undefined };
copyBytes(bytes, copied);
console.log("arrays:", toHex(bytes), copied.value);

const Calendar = winrt.find("Windows.Globalization.Calendar");
const addDays = Calendar.method("AddDays", { arguments: ["Int32"], return: "void" });
const setTime = Calendar.method("SetDateTime", { arguments: ["DateTime"], return: "void" }), getTime = Calendar.method("GetDateTime", { arguments: [], return: "DateTime" });
{
  using calendar = Calendar.constructorMethod({ arguments: ["IIterable<String>"] })(["en-US", "de-DE"]);
  setTime(calendar, new Date("2024-02-28T12:00:00.250Z"));
  addDays(calendar, 2);
  console.log("lists and dates:", Calendar.property("Languages", "IVectorView<String>").get(calendar), getTime(calendar).toISOString());
}

const PropertySet = winrt.find("Windows.Foundation.Collections.PropertySet");
const insert = PropertySet.method("Insert", { arguments: ["String", "Object?"], return: "Boolean" });
const lookUp = PropertySet.method("Lookup", { arguments: ["String"], return: "Object?" });
using settings = PropertySet.constructorMethod({ arguments: [] })();
insert(settings, "name", "Ada");
insert(settings, "age", winrt.box("Int32", 36));
insert(settings, "title", null);
console.log("a map that is an object:", lookUp(settings, "name")?.as("String"), lookUp(settings, "age")?.as("Int32"), lookUp(settings, "title"));
console.log("and its copy:", [...settings.as("IMapView<String, Object?>").keys()].sort());

const byteAccess = wincom.find("905a0fef-bc53-11df-8c49-001e4fc686da", { name: "IBufferByteAccess" });
console.log("an interface of COM, by its identifier:", byteAccess.method(3, { arguments: [], return: "pointer" })(bytes.as(byteAccess)) !== 0n);

// ---- Errors

const parse = winrt.find("Windows.Data.Json.JsonObject").staticMethod("Parse", { arguments: ["String"], return: "Windows.Data.Json.JsonObject" });
console.log("an error:", failure(() => parse("{ no")));
console.log("a wrong declaration:", failure(() => Uri.method("CombineUri", { arguments: ["Int32"], return: "String" })(createUri("https://a"), 1)));
const closed = createUri("https://example.org");
closed.close();
console.log("a closed object:", failure(() => host.get(closed)));
console.log("a cast:", parse('{"a":1}').as("Windows.Data.Json.IJsonValue").as("Windows.Foundation.IStringable").toString(), failure(() => settings.as("Windows.Foundation.Uri")));

// ---- Events

const onChange = PropertySet.event("MapChanged", "MapChangedEventHandler<String, Object>");
{
  const seen: string[] = [], key = winrt.find("IMapChangedEventArgs<String>").property("Key", "String");
  {
    using _changes = onChange(settings, (_sender, change) => { seen.push(key.get(change)); });
    insert(settings, "city", "London");
  }
  insert(settings, "country", "England");
  console.log("an event, until its subscription ends:", seen);
}
{
  using _never = PowerManager.staticEvent("RemainingChargePercentChanged", "EventHandler<Object?>")(() => { console.log("charged"); });
}

// ---- Operations, and functions that other threads call

const ThreadPool = winrt.find("Windows.System.Threading.ThreadPool");
const run = ThreadPool.staticMethod("RunAsync", { arguments: [{ delegate: "Windows.System.Threading.WorkItemHandler", arguments: ["IAsyncAction"] }], return: "IAsyncAction" });
const log: string[] = [];
await run(() => { log.push("called by a thread of the pool"); });
console.log("an operation, and a delegate:", log);
try {
  await run(() => { throw new RangeError("this work cannot be done"); });
} catch (e) {
  console.log("a function that throws:", String(e));
}
{
  const controller = new AbortController();
  try {
    await run(() => { controller.abort(new Error("no longer needed")); }, { signal: controller.signal });
  } catch (e) {
    console.log("an operation that is cancelled:", String(e));
  }
}

// the class wants the path with the separators of Windows
const directory = mkdtempSync(join(tmpdir(), "winrt-")), file = join(directory, "lines.txt").replaceAll("/", "\\");
const PathIO = winrt.find("Windows.Storage.PathIO");
const writeLines = PathIO.staticMethod("WriteLinesAsync", { arguments: ["String", "IIterable<String>"], return: "IAsyncAction" });
const readLines = PathIO.staticMethod("ReadLinesAsync", { arguments: ["String"], return: "IAsyncOperation<IVector<String>>" });
try {
  writeFileSync(file, "");
  // Windows asks this object for each line while it writes the file
  const lines = ["from", "TypeScript"];
  using source = winrt.find("IIterable<String>").implement({
    First: {
      arguments: [], return: "IIterator<String>",
      call() {
        let at = 0;
        return winrt.find("IIterator<String>").implement({
          get_Current: { arguments: [], return: "String", call() { return lines[at]!; } },
          get_HasCurrent: { arguments: [], return: "Boolean", call() { return at < lines.length; } },
          MoveNext: { arguments: [], return: "Boolean", call() { return ++at < lines.length; } },
        });
      },
    },
  });
  await writeLines(file, source);
  console.log("an interface in TypeScript:", (await readLines(file)).as("IVectorView<String>"));
} finally {
  rmSync(directory, { recursive: true });
}

// ---- Threads

const Derivation = winrt.find("Windows.Security.Cryptography.Core.KeyDerivationParameters");
const pbkdf2 = Derivation.staticMethod("BuildForPbkdf2", { arguments: [IBuffer, "UInt32"], return: "Windows.Security.Cryptography.Core.KeyDerivationParameters" });
const Provider = winrt.find("Windows.Security.Cryptography.Core.KeyDerivationAlgorithmProvider");
const openAlgorithm = Provider.staticMethod("OpenAlgorithm", { arguments: ["String"], return: "Windows.Security.Cryptography.Core.KeyDerivationAlgorithmProvider" });
const createKey = Provider.method("CreateKey", { arguments: [IBuffer], return: "Windows.Security.Cryptography.Core.CryptographicKey" });
const derive = winrt.find("Windows.Security.Cryptography.Core.CryptographicEngine").staticMethod("DeriveKeyMaterial", {
  arguments: ["Windows.Security.Cryptography.Core.CryptographicKey", "Windows.Security.Cryptography.Core.KeyDerivationParameters", "UInt32"], return: IBuffer, thread: "pool",
});
let ticks = 0;
const ticking = setInterval(() => { ticks++; }, 5);
const derived = await derive(createKey(openAlgorithm("PBKDF2_SHA256"), bytes), pbkdf2(bytes, 1_000_000), 8);
clearInterval(ticking);
// not one, if the call had held it up
console.log("the program went on while a call took long:", toHex(derived).length, ticks > 0);
