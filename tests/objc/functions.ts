// C functions of frameworks with the types of `objc`: strings, structs, blocks that are called at once and from a queue, and results that the
// program owns. The updates of the network are those of the computer that this runs on; nothing is sent.
import { objc } from "lith:ffi";
import { argv } from "lith:process";

function failure(action: () => unknown): string {
  try {
    return "nothing, but " + String(action());
  } catch (e) {
    return String(e);
  }
}

// ---- Structs, values, errors

const fromRect = objc.function("NSStringFromRect", { arguments: ["CGRect"], return: "NSString" });
objc.load("CoreGraphics");
const union = objc.function("CGRectUnion", { arguments: ["CGRect", "CGRect"], return: "CGRect" });
console.log("structs by value:", fromRect(union({ origin: { x: 0, y: 1 }, size: { width: 2, height: 2 } }, { origin: { x: 5, y: 5 }, size: { width: 1, height: 1.5 } })));
console.log("on another thread:", await objc.function("NSStringFromSelector", { arguments: ["SEL"], return: "NSString", thread: "pool" })("a:b:"));
console.log("a missing name:", failure(() => objc.function("NoSuchFunction", { arguments: [], return: "void" })()));
console.log("a variable number:", failure(() => objc.function("NSLog", { arguments: ["NSString", "..."], return: "void" })));
console.log("nothing to own:", failure(() => objc.function("CGRectUnion", { arguments: ["CGRect", "CGRect"], return: "CGRect", owned: true })({ origin: { x: 0, y: 0 }, size: { width: 0, height: 0 } }, { origin: { x: 0, y: 0 }, size: { width: 0, height: 0 } })));
console.log("a wrong argument:", failure(() => objc.function("NSStringFromSelector", { arguments: ["SEL" as string], return: "NSString" })(5)));
const classNamed = objc.function("NSClassFromString", { arguments: ["NSString?"], return: "Class?" });
console.log("a class by its name, and null:", classNamed("NSURL")?.toString(), classNamed("NoSuchClass"));

// ---- A block that the function calls before it returns, on our own thread

const apply = objc.function("dispatch_apply", { arguments: ["NSUInteger", "id", { block: ["NSUInteger"], return: "void" }], return: "void", thread: "pool" });
const createQueue = objc.function("dispatch_queue_create", { arguments: ["pointer", "id?"], return: "id", owned: true });
const sync = objc.function("dispatch_sync", { arguments: ["id", { block: [], return: "void" }], return: "void" });
const queue = createQueue(new TextEncoder().encode("org.example.queue\0"), null);
const order: string[] = ["before"];
sync(queue, () => { order.push("inside"); });
order.push("after");
console.log("a block at once:", order.join(", "));
console.log("one that throws:", failure(() => sync(queue, () => { throw new RangeError("not today"); })));
let sum = 0n;
await apply(10, queue, i => { sum += i; });
console.log("ten of them from the pool:", sum);

// ---- Who releases a result

const retainCount = objc.function("CFGetRetainCount", { arguments: ["CFTypeRef"], return: "int64" });
const makeArray = { arguments: ["pointer", "int64", "pointer"], return: "CFTypeRef" } as const;
const ours = objc.function("CFArrayCreateMutable", { ...makeArray, owned: true })(0n, 0, 0n), notReleased = objc.function("CFArrayCreateMutable", makeArray)(0n, 0, 0n);
console.log("references, of one that is owned and of one that is not said to be:", retainCount(ours), retainCount(notReleased));
{
  // 2 GB, if they were not released
  const create = objc.function("CFDataCreate", { arguments: ["pointer", "pointer", "int64"], return: "CFTypeRef", owned: true }), usage = new Uint8Array(144), bytes = new Uint8Array(4 << 20).fill(1);
  const most = objc.function("getrusage", { arguments: ["int32", "pointer"], return: "int32" });
  /** The most memory that this process had so far, in MB. */
  const megabytes = (): number => { most(0, usage); return Number(new DataView(usage.buffer).getBigInt64(32, true) >> 20n); };
  create(0n, bytes, bytes.length).close();
  const before = megabytes();
  for (let i = 0; i < 500; i++) create(0n, bytes, bytes.length).close();
  const grown = megabytes() - before;
  console.log("released:", grown < 400 || grown);
}

// ---- The network: a monitor calls the program from a queue, and hands out its interfaces through a block that is called at once

objc.load("Network");
const monitorCreate = objc.function("nw_path_monitor_create", { arguments: [], return: "id", owned: true });
const setQueue = objc.function("nw_path_monitor_set_queue", { arguments: ["id", "id"], return: "void" });
const setHandler = objc.function("nw_path_monitor_set_update_handler", { arguments: ["id", { block: ["id"], return: "void" }], return: "void" });
const setCancelled = objc.function("nw_path_monitor_set_cancel_handler", { arguments: ["id", { block: [], return: "void" }], return: "void" });
const start = objc.function("nw_path_monitor_start", { arguments: ["id"], return: "void" }), cancel = objc.function("nw_path_monitor_cancel", { arguments: ["id"], return: "void" });
const status = objc.function("nw_path_get_status", { arguments: ["id"], return: "int32" });
const interfaces = objc.function("nw_path_enumerate_interfaces", { arguments: ["id", { block: ["id"], return: "bool" }], return: "void" });
const interfaceType = objc.function("nw_interface_get_type", { arguments: ["id"], return: "int32" });
{
  using monitor = monitorCreate();
  setQueue(monitor, queue);
  const update = Promise.withResolvers<objc.ObjcObject>(), cancelled = Promise.withResolvers<void>();
  setHandler(monitor, update.resolve);
  setCancelled(monitor, cancelled.resolve);
  start(monitor);
  const path = await update.promise, all: number[] = [], first: number[] = [];
  interfaces(path, i => { all.push(interfaceType(i)); return true; });
  // false ends it
  interfaces(path, i => { first.push(interfaceType(i)); return false; });
  cancel(monitor);
  await cancelled.promise;
  console.log("a status:", [0, 1, 2, 3].includes(status(path)), "| types of interfaces:", all.every(t => t >= 0 && t <= 4), "| stopped after one:", first.length === Math.min(1, all.length), "| cancelled");
  if (argv.includes("--show")) console.log(`status ${status(path)}, interfaces of the types ${all.join(", ") || "none"}`);
}
