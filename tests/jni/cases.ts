// What `jni` of lith:ffi does at the edges: every type in both directions, what is refused, callers on other threads, and what is released.
import { jni } from "lith:ffi";
import { argv, sleep } from "lith:process";

const Cases = jni.find("org.example.words.Cases"), Work = jni.find("org.example.words.Cases$Work");

/** What goes wrong in `action`. */
function failure(action: () => unknown): string {
  try {
    return "nothing, but " + String(action());
  } catch (e) {
    return e instanceof jni.JavaException ? `${e.name}: ${e.message}` : String(e);
  }
}
async function rejection(promise: Promise<unknown>): Promise<string> {
  try {
    return "nothing, but " + String(await promise);
  } catch (e) {
    return failure(() => { throw e; });
  }
}

function beforeStart(): void {
  console.log("no VM:", jni.running(), failure(() => jni.find("java.lang.Object").constructorMethod({ arguments: [] })()));
  console.log("no Java:", failure(() => jni.start({ home: "/no/java/here" })));
  jni.start({ classPath: [argv[2]!], options: ["-Dof.the.program=yes"] });
  console.log("twice:", jni.running(), failure(() => jni.start()));
  console.log("an option:", jni.find("java.lang.System").staticMethod("getProperty", { arguments: ["java.lang.String"], return: "java.lang.String" })("of.the.program"));
}

function types(): void {
  const all = Cases.staticMethod("all", { arguments: ["boolean", "byte", "char", "short", "int", "long", "float", "double", "java.lang.String?"], return: "java.lang.String" });
  console.log(all(true, 127, "é", -32768, 2147483647, 9007199254740993n, 0.1, -0, "\u{1F600}"));
  console.log(all(false, -128, "x", 0, -1, 5, NaN, Infinity, null));
  console.log("out of range:", failure(() => all(true, 128, "x", 0, 0, 0, 0, 0, null)), "|", failure(() => all(true, 0, "xy", 0, 0, 0, 0, 0, null)), "|",
    failure(() => all(true, 0, "x", 0, 1.5, 0, 0, 0, null)), "|", failure(() => all(true, 0, "x", 0, 0, 1n << 63n, 0, 0, null)));

  const o = Cases.constructorMethod({ arguments: [] })();
  const [z, b, c, s, i, j, f, d, text] = [Cases.field("z", "boolean"), Cases.field("b", "byte"), Cases.field("c", "char"), Cases.field("s", "short"), Cases.field("i", "int"),
    Cases.field("j", "long"), Cases.field("f", "float"), Cases.field("d", "double"), Cases.field("text", "java.lang.String?")] as const;
  console.log("fields:", z.get(o), b.get(o), c.get(o), s.get(o), i.get(o), j.get(o), f.get(o), Object.is(d.get(o), -0), text.get(o));
  z.set(o, false); b.set(o, 5); c.set(o, "z"); s.set(o, 6); i.set(o, 7); j.set(o, 8); f.set(o, 9.5); d.set(o, 1e-9); text.set(o, "set");
  console.log("fields:", z.get(o), b.get(o), c.get(o), s.get(o), i.get(o), j.get(o), f.get(o), d.get(o), text.get(o));

  const overload = (type: "int" | "long") => Cases.staticMethod("overload", { arguments: [type], return: "java.lang.String" })(1);
  const ofObject = Cases.staticMethod("overload", { arguments: ["java.lang.Object?"], return: "java.lang.String" });
  console.log("overloads:", overload("int"), overload("long"), ofObject("a"), ofObject(true), ofObject(1n), ofObject(null), ofObject(jni.box("java.lang.Short", 1)), ofObject(jni.box("int[]", new Int32Array(2))));
  // where the signature is no literal, the types say nothing and the checks at run time are all there is
  const loose = (type: string, value: unknown) => failure(() => Cases.staticMethod("overload", { arguments: [type], return: "java.lang.String" })(value));
  console.log("refused:", loose("java.lang.Object", 5), "|", loose("int", "5"), "|", loose("java.lang.Object", null), "|", loose("java.util.List", "text"), "|", loose("java.lang.Object", {}));

  const table = Cases.staticMethod("table", { arguments: ["int[][]"], return: "int[][]" });
  console.log("nested arrays:", table([new Int32Array([1, 2]), new Int32Array()]));
  const shared = jni.box("int[][]", [new Int32Array([5])]);
  Cases.staticMethod("table", { arguments: ["int[][]"], return: "int[][]" })(shared);
  console.log("an array that Java changes:", shared.as("int[][]"));
  for (const array of [jni.box("boolean[]", [true, false]).as("boolean[]"), jni.box("byte[]", new Uint8Array([255])).as("byte[]"), jni.box("char[]", "ab").as("char[]"),
    jni.box("short[]", new Int16Array([-1])).as("short[]"), jni.box("long[]", [-1n, 5]).as("long[]"), jni.box("float[]", new Float32Array([0.5])).as("float[]"),
    jni.box("double[]", new Float64Array([0.1])).as("double[]"), jni.box("java.lang.String?[]", ["a", null]).as("java.lang.String?[]"), jni.box("java.lang.Integer[]", [1, 2]).as("java.lang.Integer[]")]) console.log(array);

  console.log("null where it is not expected:", failure(() => jni.find("java.lang.System").staticMethod("getenv", { arguments: ["java.lang.String"], return: "java.lang.String" })("NO_SUCH_VARIABLE")));
  const surrogate = "a\uD800b\0";
  console.log("any string comes back:", jni.box("java.lang.String", surrogate).as("java.lang.String") === surrogate);
  console.log("an object of another class, against the types:", failure(() => Cases.field("i", "int").get(jni.box("java.lang.String", "no") as unknown as typeof o)));
  console.log("as another type:", failure(() => o.as("java.util.List")), "|", failure(() => o.as("int")), "|", o.as("java.lang.Object").isSame(o));
  console.log("the class itself:", Cases.toObject().toString());
  for (const name of ["java/lang/String", "int?", "", "void[]", "java.util.List<String>"] as readonly string[]) console.log(failure(() => jni.box(name, 1)));
  console.log("what is not there:", failure(() => jni.find("no.such.Class").toObject()), "|", failure(() => Cases.method("nope", { arguments: [], return: "void" })(o)));
}

async function functions(): Promise<void> {
  const through = Cases.staticMethod("through", { arguments: ["org.example.words.Cases$Everything"], return: "java.lang.String" });
  using everything = jni.find("org.example.words.Cases$Everything").implement({
    z: { arguments: ["boolean"], return: "boolean", call: v => !v },
    b: { arguments: ["byte"], return: "byte", call: v => v + 1 },
    c: { arguments: ["char"], return: "char", call: v => v },
    s: { arguments: ["short"], return: "short", call: v => v - 1 },
    i: { arguments: ["int"], return: "int", call: v => v + 1 },
    j: { arguments: ["long"], return: "long", call: v => v - 1n },
    f: { arguments: ["float"], return: "float", call: v => v * 2 },
    d: { arguments: ["double"], return: "double", call: v => v / 10 },
    text: { arguments: ["java.lang.String"], return: "java.lang.String?", call: () => null },
    array: { arguments: ["int[]"], return: "int[]", call: v => v.slice(1) },
    boxed: { arguments: ["java.lang.Integer?"], return: "java.lang.Integer?", call: v => v ?? 5 },
  });
  console.log("through functions:", through(everything));
  console.log("a default method:", jni.find("org.example.words.Words$Listener").method("name", { arguments: [], return: "java.lang.String" })(
    jni.find("org.example.words.Words$Listener").implement({ more: { arguments: ["java.lang.String", "long"], return: "boolean", call: () => true } })));
  const Base = jni.find("org.example.words.Cases$Base"), Derived = jni.find("org.example.words.Cases$Derived");
  using derived = Derived.implement({});
  const asBase = derived.as("org.example.words.Cases$Base");
  const greet = Base.method("greet", { arguments: ["java.lang.String", "int"], return: "java.lang.String" });
  Base.method("noop", { arguments: ["java.lang.Object?"], return: "void" })(asBase, null);
  console.log("inherited defaults:", greet(asBase, "hi", 2), greet(asBase, "ok", 3), failure(() => Derived.method("value", { arguments: [], return: "int" })(derived)));
  console.log("methods of Object:", everything.isSame(everything), everything.className.includes("Proxy"), everything.toString().includes("@"));
  using partial = jni.find("org.example.words.Cases$Everything").implement({ z: { arguments: ["boolean"], return: "boolean", call: v => v } });
  console.log("no function:", failure(() => through(partial)));
  using wrong = Work.implement({ run: { arguments: ["int"], return: "int", call: () => 1.5 } });
  const attempt = Cases.staticMethod("attempt", { arguments: ["org.example.words.Cases$Work"], return: "java.lang.String" });
  console.log("a wrong result:", attempt(wrong));
  console.log("no such method:", failure(() => Work.implement({ walk: { arguments: [], return: "void", call() {} } })));

  using throwing = Work.implement({ run: { arguments: ["int"], return: "int", call() { throw new jni.JavaException("java.io.IOException", "no disk"); } } });
  console.log("an exception of Java:", attempt(throwing));
  const closing = Work.implement({ run: { arguments: ["int"], return: "int", call: n => n } }), view = new jni.JavaObject(jni.box("java.lang.Object[]", [closing]).as("java.lang.Object[]")[0]!);
  console.log("before and after close:", attempt(view.as("org.example.words.Cases$Work")));
  closing.close();
  console.log("before and after close:", attempt(view.as("org.example.words.Cases$Work")));
  // where a late caller gets an answer, one that comes after the end does too
  const answered = Work.implement({ run: { arguments: ["int"], return: "int", otherwise: 7, call: n => n } }), held = new jni.JavaObject(jni.box("java.lang.Object[]", [answered]).as("java.lang.Object[]")[0]!);
  const Runnable = jni.find("java.lang.Runnable"), runnable = Runnable.implement({ run: { arguments: [], return: "void", call() {} } }), alsoHeld = new jni.JavaObject(jni.box("java.lang.Object[]", [runnable]).as("java.lang.Object[]")[0]!);
  answered.close();
  runnable.close();
  console.log("after close, with otherwise:", attempt(held.as("org.example.words.Cases$Work")));
  Runnable.method("run", { arguments: [], return: "void" })(alsoHeld.as("java.lang.Runnable"));
  console.log("after close, without a result: nothing");
  // a method without a function still tells that nobody listens any more: LapisOwner.java asks for this one
  console.log("after close, hashCode:", failure(() => jni.find("java.lang.Object").method("hashCode", { arguments: [], return: "int" })(alsoHeld)));
  const ended = jni.find("org.example.words.Cases$Derived").implement({}), base = ended.as("org.example.words.Cases$Base");
  ended.close();
  console.log("after close, a default method:", jni.find("org.example.words.Cases$Base").method("greet", { arguments: ["java.lang.String", "int"], return: "java.lang.String" })(base, "hi", 2));

  // an error of the program comes out of Java as it went in, and as the cause of an exception of Java
  const error = new SyntaxError("mine"), elsewhere = Cases.staticMethod("elsewhere", { arguments: ["org.example.words.Cases$Work", "int"], return: "int", thread: "pool" });
  using failing = Work.implement({ run: { arguments: ["int"], return: "int", call() { throw error; } } });
  const inside = Cases.staticMethod("attempt", { arguments: ["org.example.words.Cases$Work"], return: "java.lang.String" });
  using nested = Work.implement({ run: { arguments: ["int"], return: "int", call: n => n === 0 ? 0 : inside(failing).length } });
  console.log("calls inside calls:", attempt(nested));
  try {
    await elsewhere(failing, 1);
  } catch (e) {
    console.log("the same error:", e === error);
  }
  const io = new jni.JavaException("java.io.IOException", "no disk");
  using failingJava = Work.implement({ run: { arguments: ["int"], return: "int", call() { throw io; } } });
  let sameJava = false;
  try {
    await elsewhere(failingJava, 1);
  } catch (e) {
    sameJava = e === io;
  }
  let fromJava: unknown;
  try {
    jni.find("java.lang.Integer").staticMethod("parseInt", { arguments: ["java.lang.String"], return: "int" })("nope");
  } catch (e) {
    fromJava = e;
  }
  using rethrowingJava = Work.implement({ run: { arguments: ["int"], return: "int", call() { throw fromJava; } } });
  let sameRethrown = false;
  try {
    await elsewhere(rethrowingJava, 1);
  } catch (e) {
    sameRethrown = e === fromJava;
  }
  console.log("the same JavaException:", sameJava, sameRethrown);
}

function classes(): void {
  const Early = jni.find("org.example.words.Cases$Early"), first = Early.field("first", "java.lang.String?");
  using Mine = Early.extend({
    arguments: ["long", "double", "java.lang.String"],
    methods: {
      describe: { arguments: ["long", "double", "java.lang.String"], return: "java.lang.String", call: (self, a, b, c) => `${a} ${b} ${c} ${self.type}` },
      self: { arguments: [], return: "java.lang.Object", call: self => self },
      hashCode: { arguments: [], return: "int", call: () => 42 },
    },
  });
  using mine = Mine.create(1n << 40n, 0.5, "text");
  console.log("called by the constructor:", first.get(mine));
  console.log("its methods:", Early.method("self", { arguments: [], return: "java.lang.Object" })(mine).isSame(mine), jni.find("java.lang.Object").method("hashCode", { arguments: [], return: "int" })(mine));
  const describe = { arguments: ["long", "double", "java.lang.String"], return: "java.lang.String?" } as const;
  console.log("an abstract super:", failure(() => Early.superMethod("describe", describe)(mine, 1, 1, "")).split(":")[0]);
  console.log("not to be overridden:", failure(() => Early.extend({ arguments: ["long", "double", "java.lang.String"], methods: { fixed: { arguments: [], return: "java.lang.String", call: () => "" } } })));
  console.log("not to be overridden:", failure(() => Early.extend({ arguments: ["long", "double", "java.lang.String"], methods: { hidden: { arguments: [], return: "java.lang.String", call: () => "" } } })));
  // the same shape is the same class
  const again = () => jni.find("java.lang.Object").extend({ arguments: [], methods: { hashCode: { arguments: [], return: "int", call: () => 1 } } });
  using one = again();
  using two = again();
  console.log("one class for one shape:", one.create().className === two.create().className);
}

async function threads(): Promise<void> {
  const on = { arguments: ["org.example.words.Cases$Work", "int"], return: "int" } as const, elsewhere = Cases.staticMethod("elsewhere", on), onPool = Cases.staticMethod("elsewhere", { ...on, thread: "pool" });
  using slow = Work.implement({ run: { arguments: ["int"], return: "int", timeout: 150, otherwise: -1, call: n => n * 2 } });
  using impatient = Work.implement({ run: { arguments: ["int"], return: "int", timeout: 50, call: n => n * 2 } });
  // the thread of the program is inside the call that waits for the thread that waits for the program
  console.log("it would wait for itself:", elsewhere(slow, 21), failure(() => elsewhere(impatient, 21)));
  console.log("and from the pool:", await onPool(slow, 21));
  console.log("many at once:", (await Promise.all(Array.from({ length: 40 }, (_, i) => onPool(slow, i)))).reduce((a, b) => a + b, 0));

  using io = Work.implement({ run: { arguments: ["int"], return: "int", call() { throw new jni.JavaException("java.io.IOException", "no disk"); } } });
  console.log("an exception through a thread:", await rejection(onPool(io, 1)));

  const name = Cases.staticMethod("thread", { arguments: [], return: "java.lang.String", thread: "main" });
  console.log("the main thread of Android:", await name());
  const Runnable = jni.find("java.lang.Runnable"), run = Runnable.method("run", { arguments: [], return: "void", thread: "pool" });
  let ran = 0;
  using runnable = Runnable.implement({ run: { arguments: [], return: "void", timeout: 0, call() { ran++; } } });
  await run(runnable);
  await sleep(20);
  console.log("one that nobody waits for:", ran);
}

/** A program that is called after it has nothing else to do. */
function keepsRunning(): void {
  const later = Cases.staticMethod("later", { arguments: ["org.example.words.Cases$Work", "int", "int"], return: "void" });
  const quiet = Work.implement({ run: { arguments: ["int"], return: "int", call() { console.log("nobody waits for this"); return 0; } } });
  later(quiet, 1, 60_000);
  const last = Work.implement({ run: { arguments: ["int"], return: "int", call(n) { console.log("called at the end:", n); last.close(); return 0; } } }).ref();
  later(last, 7, 50);
}

/** Far more objects, functions and strings than the VM has references or memory for, unless they are released. */
async function released(): Promise<void> {
  const create = jni.find("java.lang.Object").constructorMethod({ arguments: [] }), big = jni.find("java.util.ArrayList").constructorMethod({ arguments: ["int"] });
  for (let i = 0; i < 300; i++) { using list = big(1 << 20); void list; }
  for (let i = 0; i < 50_000; i++) create();
  const attempt = Cases.staticMethod("attempt", { arguments: ["org.example.words.Cases$Work"], return: "java.lang.String" });
  let sum = 0;
  for (let i = 0; i < 2_000; i++) {
    using work = Work.implement({ run: { arguments: ["int"], return: "int", call: n => n + i } });
    sum += attempt(work).length;
  }
  // without close, Java says when it has collected one
  const gone = new WeakRef((() => {
    const held = { text: "x".repeat(1000) };
    Work.implement({ run: { arguments: ["int"], return: "int", call: () => held.text.length } });
    return held;
  })());
  const collect = jni.find("java.lang.System").staticMethod("gc", { arguments: [], return: "void", thread: "pool" });
  let collected = false;
  for (let i = 0; i < 100 && !collected; i++) {
    for (let k = 0; k < 20_000; k++) create();
    await collect();
    await sleep(20);
    collected = gone.deref() === undefined;
  }
  console.log("released:", sum > 0, collected);
}

/** Takes more of the stack than the VM itself would expect there to be. */
function deep(n: number, a: number, b: number, c: number): number { return n === 0 ? a : deep(n - 1, b + 1, c, a) + c; }
function stacks(): void {
  console.log("deep in TypeScript:", deep(50_000, 0, 0, 0));
  console.log("too deep in Java:", failure(() => Cases.staticMethod("deep", { arguments: ["int"], return: "int" })(100_000_000)).split(":")[0]);
  console.log("and still there:", Cases.staticMethod("deep", { arguments: ["int"], return: "int" })(100));
}

// an application for Android has its VM from the start
if (!jni.running()) beforeStart();
types();
await functions();
classes();
await threads();
await released();
stacks();
keepsRunning();
