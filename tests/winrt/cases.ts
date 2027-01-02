// What `winrt` and `wincom` of lith:ffi do at the edges: every type in both directions, what is refused, callers on other threads, and what is
// released.
import { dlopen, winrt, wincom } from "lith:ffi";
import { sleep } from "lith:process";

function failure(action: () => unknown): string {
  try {
    return "nothing, but " + String(action());
  } catch (e) {
    // the message is in the language of the system
    return e instanceof winrt.WinrtError ? `${e.name} 0x${e.hresult.toString(16)}, ${e.message === "" ? "without" : "with"} a message` : String(e);
  }
}
async function failureOf(promise: Promise<unknown>): Promise<string> {
  try {
    return "nothing, but " + String(await promise);
  } catch (e) {
    return e instanceof winrt.WinrtError ? `${e.name} 0x${e.hresult.toString(16)}` : String(e);
  }
}

const PropertyValue = winrt.find("Windows.Foundation.PropertyValue"), IPropertyValue = winrt.find("Windows.Foundation.IPropertyValue");
const PropertySet = winrt.find("Windows.Foundation.Collections.PropertySet"), createSet = PropertySet.constructorMethod({ arguments: [] });
const insert = PropertySet.method("Insert", { arguments: ["String", "Object?"], return: "Boolean" });
const onChange = PropertySet.event("MapChanged", "MapChangedEventHandler<String, Object>");
const ThreadPool = winrt.find("Windows.System.Threading.ThreadPool");
const WorkItem = { delegate: "Windows.System.Threading.WorkItemHandler", arguments: ["IAsyncAction"] } as const;
const run = ThreadPool.staticMethod("RunAsync", { arguments: [WorkItem], return: "IAsyncAction" });

/** Every type goes to Windows, which keeps it in an object, and comes back. */
function types(): void {
  const through = (type: string, values: readonly unknown[], wrong: unknown): void => {
    const make = PropertyValue.staticMethod("Create" + (type === "Object" ? "Inspectable" : type), { arguments: [type], return: "Object" }) as (value: unknown) => winrt.WinrtObject;
    const get = IPropertyValue.method("Get" + type, { arguments: [], return: type }) as unknown as (object: unknown) => unknown;
    console.log(type + ":", ...values.map(v => get(make(v).as("Windows.Foundation.IPropertyValue"))).map(v => typeof v === "string" ? JSON.stringify(v) : v), "|", failure(() => make(wrong)));
  };
  through("Boolean", [true, false], 1);
  through("UInt8", [0, 255], 256);
  through("Int16", [-32768, 32767], 32768);
  through("UInt16", [65535], -1);
  through("Int32", [-2147483648, 2147483647], 1.5);
  through("UInt32", [4294967295], "1");
  through("Int64", [-9223372036854775808n, 5], 9223372036854775808n);
  through("UInt64", [18446744073709551615n], -1n);
  through("Single", [1.5, NaN], "1.5");
  through("Double", [-0, Infinity], null);
  through("Char16", ["é"], "ab");
  through("String", ["", "a\0b", "\ud83d\ude00"], null);
  through("Guid", ["00021401-0000-0000-c000-000000000046"], "00021401");
  through("TimeSpan", [1500, -0.5], "1");
  through("Point", [{ X: 1, Y: -2.5 }], { X: 1 });
  console.log("DateTime:", winrt.box("DateTime", new Date(-1)).as("DateTime").toISOString(), failure(() => winrt.box("DateTime", new Date(NaN))));
  console.log("arrays:", ...arrays(), "|", failure(() => winrt.box("Int32[]", [1, 2])));
  console.log("collections:", winrt.box("IVectorView<String>", ["a", "b"]).as("IIterable<String>"), winrt.box("IMapView<String, Int32>", new Map([["a", 1]])).as("IMapView<String, Int32>"));
  console.log("an interface with its own identifier:", failure(() => winrt.box("IVectorView<String>", ["a"]).as("IVectorView<Int32>")));
}

/** An array that Windows is given, and one that it makes. */
function arrays(): unknown[] {
  const through = (name: string, type: string, value: unknown): unknown => {
    const made = PropertyValue.staticMethod(`Create${name}Array`, { arguments: [type], return: "Object" }) as unknown as (value: unknown) => winrt.WinrtObject;
    const cell: winrt.Cell<unknown> = { value: undefined };
    (IPropertyValue.method(`Get${name}Array`, { arguments: [{ out: type }], return: "void" }) as unknown as (object: unknown, cell: unknown) => void)(made(value).as("Windows.Foundation.IPropertyValue"), cell);
    return cell.value;
  };
  return [through("Int32", "Int32[]", [1, 2]), through("String", "String[]", ["a", ""]), through("UInt8", "UInt8[]", new Uint8Array([7])), through("Double", "Double[]", [])];
}

function refused(): void {
  const wrong = (type: string): string => failure(() => (ThreadPool.staticMethod as (name: string, of: unknown) => () => unknown)("RunAsync", { arguments: [], return: type })());
  for (const type of ["int32", "Windows.Foundation.Collections.IVector<String>", "IVector<String", "Array<String>", "enum"]) console.log(JSON.stringify(type) + ":", wrong(type));
  const Uri = winrt.find("Windows.Foundation.Uri"), uri = Uri.constructorMethod({ arguments: ["String"] })("https://example.org");
  console.log(winrt.find("Windows.No.Such").exists, Uri.exists);
  console.log(failure(() => winrt.find("Windows.No.Such").constructorMethod({ arguments: [] })()));
  console.log(failure(() => Uri.method("CombineURI", { arguments: ["String"], return: "Windows.Foundation.Uri" })(uri, "a")));
  console.log(failure(() => Uri.constructorMethod({ arguments: [] })()));
  console.log(failure(() => Uri.property("Port", "Int32").set(uri, 1)));
  console.log(failure(() => Uri.property("Host", "Int32").get(uri)));
  console.log(failure(() => PowerStatus.get()));
  console.log(failure(() => winrt.find("Windows.UI.ColorHelper").staticMethod("ToDisplayName", { arguments: [{ struct: "Windows.UI.Color", fields: { R: "UInt8", A: "UInt8", G: "UInt8", B: "UInt8" } }], return: "String" })({ R: 0, A: 0, G: 0, B: 0 })));
  const onChanged = winrt.find("Windows.System.Power.PowerManager").staticEvent("PowerSupplyStatusChanged", "TypedEventHandler<Object, Object>");
  console.log(failure(() => onChanged(() => {})));
  const host = Uri.property("Host", "String") as unknown as { get(object: unknown): string };
  console.log(failure(() => host.get({})), "|", failure(() => host.get(createSet())));
  uri.close();
  uri.close();
  console.log(failure(() => uri.toString()), "|", failure(() => uri.pointer));
}
const PowerStatus = winrt.find("Windows.System.Power.PowerManager").staticProperty("BatteryStatus", "Windows.System.Power.BatteryStatus");

/** What a function throws comes back as it was, through the code of Windows. */
async function errors(): Promise<void> {
  const own = new RangeError("mine"), chosen = new winrt.WinrtError(0x80070005, "not you");
  for (const thrown of [own, chosen]) {
    using set = createSet();
    using _changes = onChange(set, () => { throw thrown; });
    try {
      insert(set, "a", "b");
      console.log("nothing was thrown");
    } catch (e) { console.log("out of an event:", e === thrown); }
    try {
      await run(() => { throw thrown; });
    } catch (e) { console.log("out of an operation:", e === thrown); }
  }
  let times = 0;
  const handler = winrt.delegate(WorkItem, () => { times++; });
  await run(handler);
  await run(handler);
  handler.close();
  console.log("a delegate that is an object:", times, await failureOf(run(handler)));
}

/** Windows calls on its own threads, while the program is free, inside a call, or gone. */
async function threads(): Promise<void> {
  const order: string[] = [];
  await Promise.all(["a", "b", "c"].map(async name => { await run(() => { order.push(name); }); }));
  console.log("three at once:", order.sort());

  const kernel = dlopen("kernel32.dll", { Sleep: { arguments: ["uint32"], return: "void" } });
  // the program is inside a call that does not end before the function would have had to answer
  const late = run(() => { order.push("late"); });
  kernel.functions.Sleep(20);
  await late;
  const slow = ThreadPool.staticMethod("RunAsync", { arguments: [{ ...WorkItem, timeout: 100 }], return: "IAsyncAction" })(() => { order.push("too late"); });
  kernel.functions.Sleep(600);
  console.log("nobody waits for ever:", await failureOf(slow), order.includes("late"));

  // a call that waits for the other thread, which waits for the program: it goes on the pool
  const controller = new AbortController();
  controller.abort(new Error("before it began"));
  console.log("aborted before:", await failureOf(run(() => {}, { signal: controller.signal })));
}

/** An interface of the program, which Windows holds after the program closed it. */
async function closing(): Promise<void> {
  const Comparable = winrt.find("Windows.Foundation.IStringable");
  const text = Comparable.method("ToString", { arguments: [], return: "String" });
  const named = Comparable.implement({ ToString: { arguments: [], return: "String", call() { return "from the program"; } } });
  using set = createSet();
  insert(set, "it", named);
  const held = PropertySet.method("Lookup", { arguments: ["String"], return: "Object?" })(set, "it")!.as("Windows.Foundation.IStringable");
  console.log("the same object:", held.isSame(named), text(held), held.toString());
  named.close();
  console.log("after close:", failure(() => text(held)), "|", failure(() => text(named)));
  console.log("no function for a method:", failure(() => winrt.find("Windows.Foundation.IClosable").method("Close", { arguments: [], return: "void" })(winrt.find("Windows.Foundation.IClosable").implement({}))));
  console.log("a wrong function:", failure(() => Comparable.implement({ ToString: { arguments: ["Int32"], return: "String", call() { return ""; } } })));
  console.log("no such method:", failure(() => Comparable.implement({ toString: { arguments: [], return: "String", call() { return ""; } } })));

  using quiet = createSet();
  const seen: string[] = [], subscription = onChange(quiet, () => { seen.push("change"); });
  insert(quiet, "a", null);
  subscription.close();
  subscription.close();
  insert(quiet, "b", null);
  console.log("events after the end:", seen.length);
}

/** The thread with a message loop, which has objects of its own. */
async function apartments(): Promise<void> {
  const IShellLinkW = wincom.find("000214F9-0000-0000-C000-000000000046", { name: "IShellLinkW" });
  const ShellLink = "00021401-0000-0000-C000-000000000046";
  const onMain = IShellLinkW.method(14, { arguments: [], return: "Int32", thread: "main" }), here = IShellLinkW.method(14, { arguments: [], return: "Int32" });
  const link = await wincom.create(ShellLink, IShellLinkW, { thread: "main" });
  console.log("an object of the main thread:", await onMain(link), "|", failure(() => here(link)));
  link.close();
  console.log("closed:", await failureOf(onMain(link)));
  // what is not closed is released when it is collected, on its own thread
  for (let i = 0; i < 2000; i++) onMakes(i);
  await sleep(20);
}
function onMakes(i: number): void { winrt.box("String", "x".repeat(i % 100)); }

/** Operations of the thread with the message loop: what is asked of them, and what comes of their errors. */
async function operations(): Promise<void> {
  const readText = winrt.find("Windows.Storage.PathIO").staticMethod("ReadTextAsync", { arguments: ["String"], return: "IAsyncOperation<String>", thread: "main" });
  console.log("an operation that fails:", await failureOf(readText("C:\\no such directory\\a.txt")));

  // one of the program itself
  const own = new RangeError("not now"), asked: string[] = [], kept: winrt.WinrtObject[] = [], controller = new AbortController();
  let refuse = "put_Completed";
  // it ends when nobody holds what it was given
  const answer = (name: string) => (...given: winrt.WinrtObject[]) => { asked.push(name); kept.push(...given); if (name === refuse) throw own; };
  using operation = winrt.find("IAsyncActionWithProgress<Int32>").implement({
    put_Progress: { arguments: ["Windows.Foundation.AsyncActionProgressHandler<Int32>"], return: "void", call: answer("put_Progress") },
    put_Completed: { arguments: ["Windows.Foundation.AsyncActionWithProgressCompletedHandler<Int32>"], return: "void", call: answer("put_Completed") },
    Cancel: { arguments: [], return: "void", call: answer("Cancel") },
  });
  const IStart = wincom.find("5d2d0c5e-5a3c-4b8e-9d1d-2f6a3f1a7c04", { name: "IStart" });
  using start = IStart.implement({ start: { entry: 3, arguments: [], return: "Object", call: () => operation } });
  const begin = IStart.method(3, { arguments: [], return: "IAsyncActionWithProgress<Int32>", thread: "main" });
  const outcome = async (options: winrt.AsyncOptions<number>): Promise<string> => {
    asked.length = 0;
    try {
      await begin(start, options);
      return "it ended";
    } catch (e) { return `${e === own ? "its own error" : String(e)} after ${asked.join(", ")}`; }
    finally { for (const k of kept.splice(0)) k.close(); }
  };
  console.log("one that cannot be waited for:", await outcome({}));
  console.log("one with progress:", await outcome({ progress() {} }));
  refuse = "put_Progress";
  console.log("one without:", await outcome({ progress() {} }));
  refuse = "Cancel";
  setTimeout(() => { controller.abort(new Error("enough")); }, 50);
  console.log("one that cannot be cancelled:", await outcome({ signal: controller.signal }));
}

/** An interface of COM from both sides, by the program alone. */
function com(): void {
  const IOwn = wincom.find("5d2d0c5e-5a3c-4b8e-9d1d-2f6a3f1a7c01", { name: "IOwn" });
  const Pair = { struct: "Pair", fields: { a: "Double", b: "Int32" } } as const, Mixed = { struct: "Mixed", fields: { id: "Guid", pair: Pair, flag: "BOOL" } } as const;
  const definitions = {
    add: { arguments: ["Int32", "Double"], return: "Double" },
    text: { arguments: ["PCWSTR", "BSTR?"], return: "PWSTR" },
    pair: { arguments: [Pair, { in: Mixed }], return: Mixed },
    fill: { arguments: [{ out: "Int32[]", size: 1 }, "UInt32", { out: "UInt32" }], return: "void" },
    plain: { arguments: ["UInt8", "Single", "Int16"], return: "ULONG", hresult: false },
    nothing: { arguments: [], return: "void", hresult: false },
    variants: { arguments: ["VARIANT", "REFPROPVARIANT"], return: "VARIANT" },
    self: { arguments: [IOwn], return: IOwn },
    many: { arguments: ["Int32", "Double", "Int32", "Double", "Int32", "Double", "Int32", "Double"], return: "Double" },
    fails: { arguments: [], return: "Int32" },
  } as const;
  const own = new RangeError("through a table");
  using object = IOwn.implement({
    add: { entry: 3, ...definitions.add, call: (a, b) => a + b },
    text: { entry: 4, ...definitions.text, call: (a, b) => `${a}-${b}` },
    pair: { entry: 5, ...definitions.pair, call: (pair, mixed) => ({ id: mixed!.id, pair: { a: pair.a + mixed!.pair.a, b: pair.b }, flag: !mixed!.flag }) },
    fill: { entry: 6, ...definitions.fill, call(into, size, count) { for (let i = 0; i < size; i++) into[i] = i * i; count.value = size; } },
    plain: { entry: 7, ...definitions.plain, call(a, b, c) { if (a === 0) throw own; return Math.ceil(a + b + c); } },
    nothing: { entry: 8, ...definitions.nothing, call() {} },
    variants: { entry: 9, ...definitions.variants, call: (a, b) => `${typeof a} ${String(a)}, ${typeof b} ${String(b)}` },
    self: { entry: 10, ...definitions.self, call: o => o },
    many: { entry: 11, ...definitions.many, call: (...all) => all.reduce((a, b) => a * 2 + b, 0) },
    fails: { entry: 12, ...definitions.fails, call() { throw own; } },
  });
  console.log("numbers:", IOwn.method(3, definitions.add)(object, 2, 0.5), IOwn.method(7, definitions.plain)(object, 200, 0.5, -1), IOwn.method(11, definitions.many)(object, 1, 2, 3, 4, 5, 6, 7, 8));
  console.log("strings:", IOwn.method(4, definitions.text)(object, "é", "b"), IOwn.method(4, definitions.text)(object, "", null));
  console.log("structs:", IOwn.method(5, definitions.pair)(object, { a: 1, b: 2 }, { id: IOwn.iid, pair: { a: 0.5, b: 0 }, flag: false }));
  const squares = [0, 0, 0, 0], count: wincom.Cell<number> = { value: undefined };
  IOwn.method(6, definitions.fill)(object, squares, squares.length, count);
  console.log("an array with its length:", squares, count.value, IOwn.method(8, definitions.nothing)(object));
  const variants = IOwn.method(9, definitions.variants);
  console.log("variants:", variants(object, null, "a"), "|", variants(object, wincom.variant("Int64", 5n), wincom.variant("Double", 0.5)), "|", variants(object, true, null));
  console.log("itself:", IOwn.method(10, definitions.self)(object, object).isSame(object));
  let same = false;
  try { IOwn.method(12, definitions.fails)(object); } catch (e) { same = e === own; }
  console.log("its error:", same);
  // no HRESULT could say so, and it comes out of the call as well
  same = false;
  try { IOwn.method(7, definitions.plain)(object, 0, 0, 0); } catch (e) { same = e === own; }
  console.log("that of a method without an HRESULT:", same);
  console.log("an entry without a function:", failure(() => IOwn.method(13, { arguments: [], return: "void" })(object)));
  const again = wincom.fromPointer(IOwn, object.as(IOwn).pointer)!;
  console.log("by its address:", again.isSame(object), wincom.fromPointer(IOwn, 0n), failure(() => wincom.fromPointer(wincom.find("5d2d0c5e-5a3c-4b8e-9d1d-2f6a3f1a7c02", { name: "IOther" }), again.pointer)));
  console.log("entries:", failure(() => IOwn.method(2, { arguments: [], return: "void" })(object)), "|", failure(() => wincom.find("no", { name: "IBad" })));
}

types();
refused();
await errors();
await threads();
await closing();
await apartments();
await operations();
com();
