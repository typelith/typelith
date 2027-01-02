// A tour of `jni` of lith:ffi: classes of Java itself and of a small library (tests/jni/java/org/example/words/Words.java), called from
// TypeScript, and calling it.
import { jni } from "lith:ffi";
import { argv } from "lith:process";

// an application for Android has its VM from the start, and the library in itself
if (!jni.running()) jni.start({ classPath: [argv[2]!] });

/** What goes wrong in `action`. */
function failure(action: () => unknown): string {
  try {
    return "nothing, but " + String(action());
  } catch (e) {
    return e instanceof jni.JavaException ? `${e.name}: ${e.message}` : String(e);
  }
}

// ---- Calls

const max = jni.find("java.lang.Math").staticMethod("max", { arguments: ["int", "int"], return: "int" });
console.log("a static method:", max(3, 4));

const Builder = jni.find("java.lang.StringBuilder");
const create = Builder.constructorMethod({ arguments: ["java.lang.String"] });
const appendInt = Builder.method("append", { arguments: ["int"], return: "java.lang.StringBuilder" });
const appendText = Builder.method("append", { arguments: ["java.lang.String?"], return: "java.lang.StringBuilder" });
{
  using text = create("one ");
  appendText(appendInt(text, 2), null);
  console.log("an object and two overloads:", text.toString());
}

const getProperty = jni.find("java.lang.System").staticMethod("getProperty", { arguments: ["java.lang.String"], return: "java.lang.String?" });
console.log("a string, and null:", getProperty("file.separator"), getProperty("no.such.property"));

const split = jni.find("java.lang.String").method("split", { arguments: ["java.lang.String"], return: "java.lang.String[]" });
const text = jni.box("java.lang.String", "a,b,c");
console.log("an array of strings:", split(text, ","));
const getBytes = jni.find("java.lang.String").method("getBytes", { arguments: ["java.lang.String"], return: "byte[]" });
console.log("an array of bytes:", getBytes(jni.box("java.lang.String", "é"), "UTF-8"));

console.log("a long:", jni.find("java.lang.Long").staticField("MAX_VALUE", "long").get());

const ArrayList = jni.find("java.util.ArrayList"), newList = ArrayList.constructorMethod({ arguments: [] });
const add = ArrayList.method("add", { arguments: ["java.lang.Object"], return: "boolean" });
const get = ArrayList.method("get", { arguments: ["int"], return: "java.lang.Object" });
const list = newList();
add(list, "pear");
add(list, jni.box("java.lang.Integer", 7));
console.log("values as objects:", get(list, 0).as("java.lang.String"), get(list, 1).as("int"), get(list, 1).className);

// ---- Exceptions

const parse = jni.find("java.lang.Integer").staticMethod("parseInt", { arguments: ["java.lang.String"], return: "int" });
console.log("an exception:", failure(() => parse("seven")));
try {
  parse("seven");
} catch (e) {
  if (e instanceof jni.JavaException) console.log("where it was thrown:", e.javaStack.split("\n")[1]!.replace(/^.*[ \/]|\(.*/g, ""));
}
console.log("an object of another class:", failure(() => list.as("java.util.Set")));
const closed = create("gone");
closed.close();
console.log("a closed object:", failure(() => appendInt(closed, 1)));

// ---- Java calls back

const sort = jni.find("java.util.Collections").staticMethod("sort", { arguments: ["java.util.List", "java.util.Comparator"], return: "void" });
const words = newList();
for (const word of ["cherry", "fig", "banana"]) add(words, word);
{
  using byLength = jni.find("java.util.Comparator").implement({
    compare: {
      arguments: ["java.lang.Object", "java.lang.Object"], return: "int",
      call(a, b) { return a.as("java.lang.String").length - b.as("java.lang.String").length; },
    },
  });
  sort(words.as("java.util.List"), byLength);
  console.log("an interface with a result, on our own thread:", words.toString());

  using broken = jni.find("java.util.Comparator").implement({
    compare: { arguments: ["java.lang.Object", "java.lang.Object"], return: "int", call() { throw new RangeError("these cannot be compared"); } },
  });
  console.log("a function that throws:", failure(() => sort(words.as("java.util.List"), broken)));
}

const newPool = jni.find("java.util.concurrent.Executors").staticMethod("newFixedThreadPool", { arguments: ["int"], return: "java.util.concurrent.ExecutorService" });
const ExecutorService = jni.find("java.util.concurrent.ExecutorService");
const submit = ExecutorService.method("submit", { arguments: ["java.util.concurrent.Callable"], return: "java.util.concurrent.Future" });
const shutdown = ExecutorService.method("shutdown", { arguments: [], return: "void" });
const result = jni.find("java.util.concurrent.Future").method("get", { arguments: [], return: "java.lang.Object", thread: "pool" });
const pool = newPool(2);
{
  let calls = 0;
  using work = jni.find("java.util.concurrent.Callable").implement({
    call: { arguments: [], return: "java.lang.Object", call() { return `answer ${++calls}`; } },
  });
  const answers = await Promise.all([submit(pool, work), submit(pool, work)].map(async f => (await result(f)).as("java.lang.String")));
  console.log("the same from a thread pool of Java:", answers.sort().join(", "));
}
shutdown(pool);

// ---- A class of the library, and one that extends it

const Words = jni.find("org.example.words.Words");
const join = Words.method("join", { arguments: ["java.lang.String"], return: "java.lang.String" });
const found = Words.field("found", "int");
{
  using plain = Words.constructorMethod({ arguments: ["java.lang.String"] })(" ");
  console.log("a library:", join(plain, "see the sea"), "|", found.get(plain), "words,", Words.staticField("read", "int").get(), "text");
}

const superChange = Words.superMethod("change", { arguments: ["java.lang.String", "int"], return: "java.lang.String?" });
{
  using Shout = Words.extend({
    arguments: ["java.lang.String"],
    methods: {
      change: {
        arguments: ["java.lang.String", "int"], return: "java.lang.String?",
        call(self, word, index) { return word === "the" ? null : `${superChange(self, word, index)}!`; },
      },
    },
  });
  using shout = Shout.create(" ");
  console.log("a class that extends it:", join(shout, "see the sea"));
}

// ---- A call that blocks

const pause = jni.find("java.lang.Thread").staticMethod("sleep", { arguments: ["long"], return: "void", thread: "pool" });
let ticks = 0;
const ticking = setInterval(() => { ticks++; }, 5);
await pause(200);
clearInterval(ticking);
console.log("the program went on while Java slept:", ticks > 5);
