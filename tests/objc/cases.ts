// What `objc` of lith:ffi does at the edges: every type in both directions, what is refused, callers on other threads, and what is released.
import { dlopen, objc, toString } from "lith:ffi";
import { sleep } from "lith:process";

const NSObject = objc.find("NSObject"), NSArray = objc.find("NSArray"), NSMutableArray = objc.find("NSMutableArray");
const init = { arguments: [] } as const;

/** What goes wrong in `action`. */
function failure(action: () => unknown): string {
  try {
    return "nothing, but " + String(action());
  } catch (e) {
    return e instanceof objc.ObjcError ? `${e.domain} ${e.code}: ${e.message}` : String(e);
  }
}

const Time = { struct: { value: "int64", timescale: "int32", flags: "uint32", epoch: "int64" } } as const;
const Mixed = { struct: { a: "double", b: "int32" } } as const;
const Small = { struct: { a: "float", b: "float", c: "float" } } as const;

/** Calls that leave the program for Objective-C and come back to a function of it. */
function types(): void {
  // each method gives back what it got
  const all = { "a:": "bool", "b:": "int8", "c:": "uint8", "d:": "int16", "e:": "uint16", "f:": "int32", "g:": "uint32", "h:": "int64", "i:": "uint64", "j:": "float", "k:": "double", "l:": "SEL", "m:": "pointer" } as const;
  const same = (type: string) => ({ arguments: [type], return: type, call: (_self: unknown, v: unknown) => v });
  using Echo = NSObject.extend({ methods: Object.fromEntries(Object.keys(all).map(selector => [selector, same(all[selector as keyof typeof all])])) });
  using echo = Echo.constructorMethod("init", init)();
  const through = (selector: keyof typeof all, ...values: unknown[]) => {
    const f = Echo.method(selector, { arguments: [all[selector] as string], return: all[selector] as string }) as (object: unknown, value: unknown) => unknown;
    console.log(all[selector] + ":", ...values.map(v => f(echo, v)), "|", failure(() => f(echo, {})));
  };
  through("a:", true, false);
  through("b:", -128, 127);
  through("c:", 255);
  through("d:", -32768);
  through("e:", 65535);
  through("f:", -2147483648);
  through("g:", 4294967295);
  through("h:", -(1n << 63n), 5);
  through("i:", (1n << 64n) - 1n, 5);
  through("j:", 0.1, -0);
  through("k:", 0.1, NaN, -Infinity);
  through("l:", "a:b:");
  through("m:", 0xffff_ffff_ffff_ffffn);
  const int8 = Echo.method("b:", { arguments: ["int8"], return: "int8" }), uint64 = Echo.method("i:", { arguments: ["uint64"], return: "uint64" });
  console.log("out of range:", failure(() => int8(echo, 128)), "|", failure(() => int8(echo, 1.5)), "|", failure(() => int8(echo, -0)), "|", failure(() => uint64(echo, -1)));

  // structs in registers and in memory, and more arguments than there are registers
  const many = ["double", "double", "double", "double", "double", "double", "double", "double", "double", "uint8", "int16"] as const;
  using Shapes = NSObject.extend({
    methods: {
      "time:": { arguments: [Time], return: Time, call: (_self, t) => ({ ...t, epoch: t.epoch + 1n }) },
      "mixed:": { arguments: [Mixed], return: Mixed, call: (_self, m) => ({ a: m.b, b: m.a }) },
      "small:": { arguments: [Small], return: Small, call: (_self, s) => ({ a: s.c, b: s.b, c: s.a }) },
      "rect:and:": { arguments: ["CGRect", "NSRange"], return: "CGRect", call: (_self, r, n) => ({ origin: { x: Number(n.location), y: Number(n.length) }, size: r.size }) },
      "a:b:c:d:e:f:g:h:i:j:k:": { arguments: many, return: "NSString", call: (_self, ...rest) => rest.join(" ") },
    },
  });
  using shapes = Shapes.constructorMethod("init", init)();
  console.log("structs:", Shapes.method("time:", { arguments: [Time], return: Time })(shapes, { value: -1, timescale: 600, flags: 1, epoch: 2n }),
    Shapes.method("mixed:", { arguments: [Mixed], return: Mixed })(shapes, { a: 7, b: -3 }), Shapes.method("small:", { arguments: [Small], return: Small })(shapes, { a: 1, b: 2, c: 3 }));
  console.log(Shapes.method("rect:and:", { arguments: ["CGRect", "NSRange"], return: "CGRect" })(shapes, { origin: { x: 0, y: 0 }, size: { width: 3, height: 4 } }, { location: 1, length: 2n }));
  console.log("the stack:", Shapes.method("a:b:c:d:e:f:g:h:i:j:k:", { arguments: many, return: "NSString" })(shapes, 1, 2, 3, 4, 5, 6, 7, 8, 9.5, 200, -5));
}

function objects(): void {
  const list = NSMutableArray.constructorMethod("init", init)(), add = NSMutableArray.method("addObject:", { arguments: ["id"], return: "void" });
  for (const value of ["text", 1, 2.5, -0, true, 1n << 62n, (1n << 64n) - 1n, new Uint8Array([1, 2])]) add(list, value);
  const at = NSMutableArray.method("objectAtIndex:", { arguments: ["NSUInteger"], return: "id" });
  const number = (i: number) => at(list, i).as("NSNumber");
  console.log("values as objects:", [1, 2, 3, 4, 5, 6].map(number), Object.is(number(3), -0), failure(() => number(0)));
  const surrogate = "a\uD800b\0";
  console.log("any string comes back:", objc.box("NSString", surrogate).as("NSString") === surrogate);
  const nested = objc.box("NSDictionary<NSString, NSArray<NSSet<NSString>>>", new Map([["a", [new Set(["x"]), new Set<string>()]]]));
  console.log("nested:", nested.as("NSDictionary<NSString, NSArray<NSSet<NSString>>>"), failure(() => nested.as("NSDictionary<NSString, NSString>")));
  console.log("as another type:", failure(() => list.as("NSURL")), "|", list.as("NSMutableArray").isSame(list), "|", failure(() => list.as("NSArray<NSString>")), "|", failure(() => list.as("NoSuchClass")));
  console.log("a decimal:", failure(() => objc.find("NSDecimalNumber").staticMethod("decimalNumberWithString:", { arguments: ["NSString"], return: "NSNumber" })("0.1")));
  console.log("a class as an object:", NSArray.staticMethod("isSubclassOfClass:", { arguments: ["Class"], return: "bool" })(NSObject), NSArray.toObject().toString());
  console.log("what it has:", list.responds("addObject:"), list.responds("nope"), NSArray.exists, objc.find("NoSuchClass").exists, list.toString().length > 10);
  console.log("a hidden getter:", objc.find("NSOperation").property("finished", "bool").get(objc.find("NSOperation").constructorMethod("init", init)()));
  console.log("constants:", objc.constant("NSCocoaErrorDomain", "NSString"), objc.constant("NSFoundationVersionNumber", "double") > 1000, failure(() => objc.constant("NoSuchConstant", "NSString")).split(":")[1]);
  const text = objc.box("NSString", "C text");
  console.log("with C:", toString(objc.find("NSString").property("UTF8String", "pointer").get(text)), objc.fromPointer("NSString", text.pointer)?.isSame(text), objc.fromPointer("id", 0n));
  const { functions } = dlopen("/usr/lib/libSystem.B.dylib", { dispatch_queue_create: { arguments: ["string", "pointer"], return: "pointer" } });
  using queue = objc.fromPointer("id", functions.dispatch_queue_create("org.example.queue", 0n), { owned: true });
  console.log("an object that C made:", queue?.toString().includes("org.example.queue"));
  const buffer = new Uint8Array(4);
  objc.find("NSData").method("getBytes:length:", { arguments: ["pointer", "NSUInteger"], return: "void" })(objc.box("NSData", new Uint8Array([1, 2, 3])), buffer, 3);
  console.log("memory that is filled:", buffer);
}

function refused(): void {
  const length = (type: string) => failure(() => objc.find("NSString").method("length", { arguments: [], return: type })(objc.box("NSString", "abc")));
  console.log("results:", length("NSUInteger"), "|", length("NSInteger"), "|", length("double"), "|", length("NSString"));
  const wrong = (selector: string, types: readonly objc.AnyType[]) => failure(() => NSArray.staticMethod(selector, { arguments: types, return: "id" })(...types.map(() => 1)));
  console.log("arguments:", wrong("arrayWithObject:", ["NSInteger"]), "|", wrong("arrayWithObject:", []), "|", wrong("nope", []));
  console.log("constructors:", failure(() => NSObject.staticMethod("alloc", { arguments: [], return: "id" })()), "|", failure(() => NSObject.method("init", { arguments: [], return: "id" })(objc.box("NSString", "") as unknown as objc.ObjcObject<"NSObject">)), "|",
    failure(() => NSObject.constructorMethod("description", init)()), "|", failure(() => NSObject.method("release", { arguments: [], return: "void" })(objc.box("NSString", "") as unknown as objc.ObjcObject<"NSObject">)));
  console.log("an object of another class:", failure(() => objc.find("NSURL").method("path", { arguments: [], return: "NSString?" })(objc.box("NSString", "") as unknown as objc.ObjcObject<"NSURL">)));
  console.log("null:", failure(() => NSArray.property("firstObject", "id").get(objc.box("NSArray", []))), "|", failure(() => NSArray.staticMethod("arrayWithObject:", { arguments: ["NSString" as string], return: "id" })(null)));
  for (const type of ["", "NSArray<NSInteger>", "NSArray<NSString?>", "NSDictionary<NSString>", "BOOL?", "void", "NSString *", "NSCache<NSString, NSURL>"] as readonly string[]) console.log(failure(() => objc.constant("x", type)));
  console.log("a union or a vector:", failure(() => objc.constant("x", { struct: {} })));
  console.log("no framework:", failure(() => { objc.load("NoSuchFramework"); }).split(":").slice(0, 2).join(":"));
}

function functions(): void {
  // a pointer that the function writes, and a block that is called while the call runs
  const enumerate = NSArray.method("enumerateObjectsUsingBlock:", { arguments: [{ block: ["id", "NSUInteger", { out: "BOOL" }], return: "void" }], return: "void" });
  const letters = objc.box("NSArray<NSString>", ["a", "b", "c"]), seen: string[] = [];
  enumerate(letters, (object, i, stop) => { seen.push(object.as("NSString") + i); if (i === 1n) stop.value = true; });
  console.log("stopped:", seen);

  const Copying = objc.protocol("NSCopying", "NSCoding");
  console.log("what is missing:", failure(() => Copying.implement({})), "|", failure(() => objc.protocol("NSCopying").implement({ "nope:": { arguments: ["id"], return: "void", call() {} } })), "|",
    failure(() => objc.protocol("NoSuchProtocol").implement({})), "|", failure(() => objc.protocol("NSCopying").implement({ "copyWithZone:": { arguments: ["double"], return: "id", call: () => "" } })));
  using copying = objc.protocol("NSCopying").implement({ "copyWithZone:": { arguments: ["pointer"], return: "id", call: () => "a copy" } });
  console.log("a result that belongs to the caller:", NSObject.method("copy", { arguments: [], return: "id" })(copying as unknown as objc.ObjcObject<"NSObject">).as("NSString"), copying.responds("encodeWithCoder:"));

  // errors, as an NSError and without one
  const mine = new SyntaxError("mine");
  let error: unknown = mine;
  using Loader = NSObject.extend({
    methods: {
      "load:error:": { arguments: ["NSString", "NSError**"], return: "BOOL", call(_self, name) { if (name !== "") throw error; return true; } },
      "plain": { arguments: [], return: "NSInteger", otherwise: -1, call() { throw mine; } },
      "block:": { arguments: [{ block: ["NSInteger"], return: "NSString?" }], return: { block: ["NSInteger"], return: "NSString?" }, call: (_self, f) => { console.log("a block that came:", f(4), f(0)); return f; } },
    },
  });
  using loader = Loader.constructorMethod("init", init)();
  const load = Loader.method("load:error:", { arguments: ["NSString", "NSError**"], return: "BOOL" });
  const caught = (action: () => unknown): unknown => { try { return action(); } catch (e) { return e; } };
  console.log("the same error:", load(loader, ""), caught(() => load(loader, "x")) === mine, caught(() => Loader.method("plain", { arguments: [], return: "NSInteger" })(loader)) === mine);
  error = new objc.ObjcError("org.example", 7, "no disk");
  console.log("an error with a code:", failure(() => load(loader, "x")), caught(() => load(loader, "x")) === error);
  const block = Loader.method("block:", { arguments: [{ block: ["NSInteger"], return: "NSString?" }], return: { block: ["NSInteger"], return: "NSString?" } });
  const back = block(loader, n => n === 0n ? null : "x".repeat(Number(n)));
  console.log("and back:", back(2), failure(() => (back as (...args: unknown[]) => unknown)("2")), failure(() => (back as (...args: unknown[]) => unknown)()));
  console.log("a wrong block:", failure(() => Loader.method("block:", { arguments: [{ block: ["NSInteger"], return: "NSString?" }], return: { block: ["double"], return: "NSString?" } })(loader, () => "")(1)));
  console.log("a wrong result:", failure(() => enumerateWrong(loader)));
  console.log("not to be overridden:", failure(() => NSObject.extend({ methods: { dealloc: { arguments: [], return: "void", call() {} } } })), "|", failure(() => NSObject.extend({ methods: { init: { arguments: [], return: "id", call: self => self } } })), "|",
    failure(() => NSObject.extend({ methods: { hash: { arguments: [], return: "double", call: () => 1 } } })), "|", failure(() => NSObject.extend({ name: "NSArray", methods: {} })));
  using Named = NSObject.extend({ name: "ExampleDelegate", protocols: ["NSCopying"], methods: { "copyWithZone:": { arguments: ["pointer"], return: "id", call: self => self } } });
  using named = Named.constructorMethod("init", init)();
  console.log("a class with a name:", named.className, named.as("id<NSCopying>").isSame(named), objc.find("ExampleDelegate").exists);

  const gone = objc.protocol("NSCopying").implement({ "copyWithZone:": { arguments: ["pointer"], return: "id", call: () => "still here" } }), view = objc.fromPointer("NSObject", gone.pointer)!;
  const copy = NSObject.method("copy", { arguments: [], return: "id?" });
  console.log("before close:", copy(view)?.as("NSString"));
  gone.close();
  console.log("after close:", copy(view));
}
function enumerateWrong(loader: objc.ObjcObject): unknown {
  using Wrong = NSObject.extend({ methods: { "hash": { arguments: [], return: "NSUInteger", call: () => (loader as unknown as { none: number }).none } } });
  return Wrong.property("hash", "NSUInteger").get(Wrong.constructorMethod("init", init)());
}

async function threads(): Promise<void> {
  // the main thread calls the function while the thread of the program is inside the call that waits for the main thread
  const filter = { arguments: ["SEL", "id?", "bool"], return: "void" } as const, selector = "performSelectorOnMainThread:withObject:waitUntilDone:";
  const withBlock = objc.find("NSPredicate").staticMethod("predicateWithBlock:", { arguments: [{ block: ["id", "id?"], return: "bool", timeout: 150, otherwise: true }], return: "NSPredicate" });
  const impatient = objc.find("NSPredicate").staticMethod("predicateWithBlock:", { arguments: [{ block: ["id", "id?"], return: "bool", timeout: 50 }], return: "NSPredicate" });
  const make = () => NSMutableArray.staticMethod("arrayWithObject:", { arguments: ["id"], return: "NSMutableArray" })("x"), count = NSMutableArray.property("count", "NSUInteger");
  const waits = NSMutableArray.method(selector, filter), pool = NSMutableArray.method(selector, { ...filter, thread: "pool" });
  const [a, b, c] = [make(), make(), make()];
  waits(a, "filterUsingPredicate:", withBlock(() => false), true);
  waits(b, "filterUsingPredicate:", impatient(() => true), true);
  console.log("it would wait for itself:", count.get(a), count.get(b));
  await pool(c, "filterUsingPredicate:", withBlock(() => false), true);
  console.log("and from the pool:", count.get(c));

  const queue = objc.find("NSOperationQueue").constructorMethod("init", init)();
  const addBlock = objc.find("NSOperationQueue").method("addOperationWithBlock:", { arguments: [{ block: [], return: "void", timeout: 0 }], return: "void" });
  const waitForAll = objc.find("NSOperationQueue").method("waitUntilAllOperationsAreFinished", { arguments: [], return: "void" });
  let ran = 0;
  for (let i = 0; i < 40; i++) addBlock(queue, () => { ran++; });
  waitForAll(queue);
  const before = ran;
  await sleep(20);
  console.log("ones that nobody waits for:", before, ran);

  // a notification comes on the thread that posts it
  const center = objc.find("NSNotificationCenter").staticProperty("defaultCenter", "NSNotificationCenter").get(), heard: string[] = [];
  const observe = objc.find("NSNotificationCenter").method("addObserverForName:object:queue:usingBlock:", { arguments: ["NSString?", "id?", "NSOperationQueue?", { block: ["NSNotification"], return: "void" }], return: "id" });
  const post = { arguments: ["NSString", "id?"], return: "void" } as const, name = objc.find("NSNotification").property("name", "NSString");
  const token = observe(center, "org.example.news", null, null, note => { heard.push(name.get(note)); });
  objc.find("NSNotificationCenter").method("postNotificationName:object:", post)(center, "org.example.news", null);
  await objc.find("NSNotificationCenter").method("postNotificationName:object:", { ...post, thread: "main" })(center, "org.example.news", null);
  objc.find("NSNotificationCenter").method("removeObserver:", { arguments: ["id"], return: "void" })(center, token);
  objc.find("NSNotificationCenter").method("postNotificationName:object:", post)(center, "org.example.news", null);
  console.log("heard:", heard);
}

/** Far more than there is memory for, unless it is released. */
async function released(): Promise<void> {
  const { functions } = dlopen("/usr/lib/libSystem.B.dylib", { getrusage: { arguments: ["int32", "buffer"], return: "int32" } });
  /** The most memory that this process had so far, in MB. */
  const most = () => {
    const usage = new Uint8Array(144);
    functions.getrusage(0, usage);
    return Number(new DataView(usage.buffer).getBigInt64(32, true) >> 20n);
  };
  const create = NSObject.constructorMethod("init", init), block = new Uint8Array(4 << 20).fill(1), copyOf = objc.find("NSData").method("subdataWithRange:", { arguments: ["NSRange"], return: "NSData" });
  objc.box("NSData", block).close();
  const before = most();
  // 2.4 GB, in objects that are closed, arguments, and results
  for (let i = 0; i < 200; i++) { using data = objc.box("NSData", block); copyOf(data, { location: 1, length: (4 << 20) - 1 }); }
  const grown = most() - before;
  for (let i = 0; i < 50_000; i++) create();
  const copy = NSObject.method("copy", { arguments: [], return: "id" });
  let sum = 0;
  for (let i = 0; i < 2000; i++) {
    using o = objc.protocol("NSCopying").implement({ "copyWithZone:": { arguments: ["pointer"], return: "id", call: () => i } });
    sum += Number(copy(o as unknown as objc.ObjcObject<"NSObject">).as("NSNumber"));
  }
  // without close: the object goes when it is collected, and its functions with it
  const gone = new WeakRef((() => {
    const held = { text: "x".repeat(1000) };
    objc.protocol("NSCopying").implement({ "copyWithZone:": { arguments: ["pointer"], return: "id", call: () => held.text } });
    return held;
  })());
  let collected = false;
  for (let i = 0; i < 100 && !collected; i++) {
    for (let k = 0; k < 20_000; k++) create();
    await sleep(10);
    collected = gone.deref() === undefined;
  }
  // a cycle: the array has the block, and the function of the block has the array
  const list = NSMutableArray.constructorMethod("init", init)(), cycle = objc.block({ block: [], return: "void" }, () => { list.toString(); });
  NSMutableArray.method("addObject:", { arguments: ["id"], return: "void" })(list, cycle);
  cycle.close();
  console.log("released:", grown < 400 || grown, sum, collected);
}

/** A program that is called after it has nothing else to do. */
async function keepsRunning(): Promise<void> {
  const after = objc.find("NSTimer").staticMethod("scheduledTimerWithTimeInterval:repeats:block:", { arguments: ["NSTimeInterval", "bool", { block: ["NSTimer"], return: "void" }], return: "NSTimer", thread: "main" });
  const quiet = objc.block({ block: ["NSTimer"], return: "void" }, () => { console.log("nobody waits for this"); });
  await after(3600, false, quiet);
  await after(0.1, false, () => { console.log("called at the end"); });
}

types();
objects();
refused();
functions();
await threads();
await released();
await keepsRunning();
