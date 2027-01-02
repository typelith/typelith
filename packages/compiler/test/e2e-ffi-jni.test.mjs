// `jni` of lith:ffi on a real Java VM: the tour and the other programs of tests/jni print what their .expected files have, and the example of the
// documentation what its comments say. Without a JDK (JAVA_HOME, or javac on the PATH) these are reported as not run. The types of calls, and
// that a program without `jni` has nothing of it, are checked everywhere.
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempDisposableSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

// @requires-archives
import { buildProgram } from "./support/build-program.mjs";
import { runLith } from "./support/lith.mjs";
import { callbackClass, extensionClass } from "../../std/src/lith/jni-class.ts";
import { parseClass } from "../src/bindgen/jvm/jvm-class.ts";

const LITH = resolve(import.meta.dirname, "../../..");
const JNI = join(LITH, "tests/jni");
const tool = name => process.env.JAVA_HOME ? join(process.env.JAVA_HOME, "bin", name) : name;
const properties = spawnSync(tool("java"), ["-XshowSettings:properties", "-version"], { encoding: "utf8" });
const skip = spawnSync(tool("javac"), ["-version"]).status === 0 && properties.status === 0 ? false : "requires a JDK (JAVA_HOME, or javac on the PATH)";
const expected = name => readFileSync(join(JNI, name + ".expected"), "utf8");

describe("jni of lith:ffi", () => {
  let dir, jar, home;
  before(() => {
    dir = mkdtempDisposableSync(join(LITH, "lith-e2e-jni-"));
    writeFileSync(join(dir.path, "package.json"), JSON.stringify({ name: "jni-test", type: "module" }));
    writeFileSync(join(dir.path, "tsconfig.json"), JSON.stringify({ extends: join(LITH, "packages/tsconfig/tsconfig.json"), compilerOptions: { lib: ["esnext", "lith.web", "lith", "lith.ffi"] } }));
    for (const file of ["tour.ts", "cases.ts", "generated.ts", "java.gen.ts", "words.gen.ts"]) copyFileSync(join(JNI, file), join(dir.path, file));
    if (skip) return;
    home = /java\.home = (.*)/.exec(properties.stderr)[1].trim();
    const classes = join(dir.path, "classes");
    const sources = readdirSync(join(JNI, "java"), { recursive: true }).filter(f => f.endsWith(".java")).map(f => join(JNI, "java", f));
    mkdirSync(classes);
    execFileSync(tool("javac"), ["--release", "8", "-parameters", "-Xlint:-options", "-d", classes, ...sources]);
    jar = join(dir.path, "words.jar");
    execFileSync(tool("jar"), ["cf", jar, "-C", classes, "."]);
  });
  after(() => dir?.[Symbol.dispose]());

  const build = (name, ...options) => {
    const exe = join(dir.path, name + options.join(""));
    buildProgram([join(dir.path, name + ".ts"), "-o", exe, ...options], { cwd: dir.path });
    return exe;
  };
  /** What a program prints, and what it says on its error output. */
  const run = (exe, args = [], environment = { JAVA_HOME: home }) => {
    const r = spawnSync(exe, args, { encoding: "utf8", timeout: 120_000, env: { ...process.env, ...environment } });
    assert.equal(r.status, 0, `${r.error ?? ""} ${r.signal ?? ""}\n${r.stdout}\n${r.stderr}`);
    return r;
  };

  for (const mode of [[], ["--release"]]) it(["the tour", ...mode].join(" "), { skip }, () => {
    const r = run(build("tour", ...mode), [jar]);
    assert.equal(r.stdout, expected("tour"));
    assert.equal(r.stderr, "");
  });

  it("every type, callers on other threads, and what is released", { skip }, () => {
    const r = run(build("cases"), [jar]);
    assert.equal(r.stdout, expected("cases"));
    const work = "lith: jni: the program did not answer org.example.words.Cases$Work.run within", busy = 'its thread is inside org.example.words.Cases.elsewhere, which should have thread: "pool" if it waits for this';
    assert.deepEqual(r.stderr.trim().split("\n"), [
      `${work} 150 ms; ${busy}. Now the caller gets the value of otherwise.`,
      `${work} 50 ms; ${busy}. Now the caller gets an exception.`,
    ]);
  });

  it("the classes that bindgen writes", { skip }, async () => {
    const jdk = join(dir.path, "jdk"), names = ["java/lang/StringBuilder", "java/lang/CharSequence", "java/util/Comparator", "java/util/ArrayList", "java/util/AbstractList", "java/util/AbstractCollection", "java/util/List", "java/util/Collection"];
    execFileSync(tool("jimage"), ["extract", "--dir", jdk, "--include", names.map(n => `/java.base/${n}.class`).join(","), join(home, "lib/modules")]);
    const classes = join(dir.path, "java.jar");
    execFileSync(tool("jar"), ["cf", classes, "-C", join(jdk, "java.base"), "."]);
    const members = ["StringBuilder=<init>,append,length,charAt", "ArrayList=<init>,add,get,size,sort", "AbstractList=-", "AbstractCollection=-", "List=-", "Collection=-", "CharSequence=-", "Comparator=compare,reversed"];
    for (const [file, input, roots, ...options] of [["java", classes, "StringBuilder,ArrayList,Comparator", ...members.flatMap(m => ["--members", m])], ["words", jar, "Words,Words$Listener"]]) {
      const { code, output } = await runLith(["bindgen", "android", input, "--ffi", "--roots", roots, ...options, "-o", dir.path, "--name", file + ".again.gen.ts"]);
      assert.equal(code, 0, output);
      const now = readFileSync(join(dir.path, file + ".again.gen.ts"), "utf8");
      // the JDK has other methods and interfaces from version to version, and java.gen.ts is of 21
      if (file === "java" && !/java\.specification\.version = 21$/m.test(properties.stderr)) writeFileSync(join(dir.path, "java.gen.ts"), now);
      else assert.equal(now, readFileSync(join(JNI, file + ".gen.ts"), "utf8"), `tests/jni/${file}.gen.ts is not what the generator writes`);
    }
    assert.equal(run(build("generated"), [jar]).stdout, expected("generated"));
  });

  it("the example of the documentation", { skip }, () => {
    const document = readFileSync(join(LITH, "docs/toolchain/ffi-and-bindgen.md"), "utf8");
    const chapter = document.slice(document.indexOf("\n## `lith:ffi`: Java\n") + 1).split(/\n## |\n### On Android/)[0];
    const example = [...chapter.matchAll(/^```ts\n([^]*?)^```$/gm)].map(m => m[1]).join("");
    writeFileSync(join(dir.path, "example.ts"), example);
    const said = [...example.matchAll(/console\.log\(.*\); \/\/ (.*)$/gm)].map(m => m[1] + "\n").join("");
    assert.equal(run(build("example")).stdout, said);
  });

  it("finds Java by the PATH, and says when there is none", { skip }, () => {
    writeFileSync(join(dir.path, "start.ts"), `import { jni } from "lith:ffi";\ntry { jni.start(); console.log(jni.running()); } catch (e) { console.log(String(e)); }\n`);
    const exe = build("start");
    assert.equal(run(exe, [], { JAVA_HOME: "", PATH: join(home, "bin") }).stdout, "true\n");
    if (process.platform !== "darwin") assert.match(run(exe, [], { JAVA_HOME: "", PATH: "/nowhere" }).stdout, /^Error: Java was not found: install a JDK or a Java runtime, and set JAVA_HOME/);
    assert.match(run(exe, [], { JAVA_HOME: "/nowhere" }).stdout, /^Error: JAVA_HOME is \/nowhere, which has no Java VM/);
  });

  it("leaves no local references behind, which the thread of the program would keep for ever", { skip }, () => {
    writeFileSync(join(dir.path, "locals.ts"), `import { jni } from "lith:ffi";
import { argv } from "lith:process";
// Without the second option the VM also looks at the signal handlers, now and then. In any program that ends with exit() it can do so after it has
// cleared its own list of them, and then says that they were changed.
jni.start({ options: ["-Xcheck:jni", "-XX:+AllowUserSignalHandlers"] });
const list = jni.find("java.util.ArrayList").constructorMethod({ arguments: [] })();
let refused = 0;

// A class is unloaded with its loader when nothing has it any more, and the class of an object that was asked for its name is one that could stay.
const Loader = jni.find("java.net.URLClassLoader"), Weak = jni.find("java.lang.ref.WeakReference");
function unloadable(): jni.JavaObject<"java.lang.ref.WeakReference"> {
  using file = jni.find("java.io.File").constructorMethod({ arguments: ["java.lang.String"] })(argv[2]!);
  using uri = jni.find("java.io.File").method("toURI", { arguments: [], return: "java.net.URI" })(file);
  using url = jni.find("java.net.URI").method("toURL", { arguments: [], return: "java.net.URL" })(uri);
  using loader = Loader.constructorMethod({ arguments: ["java.net.URL[]", "java.lang.ClassLoader?"] })([url], null);
  using words = Loader.method("loadClass", { arguments: ["java.lang.String"], return: "java.lang.Class" })(loader, "org.example.words.Cases");
  using object = jni.find("java.lang.Class").method("newInstance", { arguments: [], return: "java.lang.Object" })(words);
  console.log(object.className);
  return Weak.constructorMethod({ arguments: ["java.lang.Object"] })(loader);
}
const loader = unloadable(), gc = jni.find("java.lang.System").staticMethod("gc", { arguments: [], return: "void" });
const get = Weak.method("get", { arguments: [], return: "java.lang.Object?" });
let left = true;
for (let i = 0; i < 20 && left; i++) {
  gc();
  using still = get(loader);
  left = still !== null;
}
console.log("unloaded:", !left);
for (let i = 0; i < 200; i++) {
  for (const wrong of [() => list.as("java.util.Set"), () => jni.find("java.lang.Math").staticMethod("none", { arguments: [], return: "int" })(), () => jni.find("no.such.Class").toObject()]) {
    try { wrong(); } catch { refused++; }
  }
}
console.log(refused);
`);
    // the VM itself prints a warning for each reference above those that a thread may have
    assert.equal(run(build("locals"), [jar]).stdout, "org.example.words.Cases\nunloaded: true\n600\n");
  });

  it("the class files are well formed", () => {
    const callback = parseClass(callbackClass());
    assert.deepEqual([callback.name, callback.interfaces, callback.methods.map(m => m.name)], ["lith/ffi/Callback", ["java/lang/reflect/InvocationHandler", "java/lang/Runnable"],
      ["<init>", "invoke", "call", "run", "finalize", "call", "collected"]]);
    const e = { parent: "a.Ä$B", create: "(JD[I)V", methods: [{ name: "m", descriptor: "(JLa/C;[[Z)D" }, { name: "n", descriptor: "()V" }] };
    const extension = parseClass(extensionClass(e));
    assert.match(extension.name, /^lith\/ffi\/Ä\$B_[0-9a-f]{16}$/);
    assert.equal(extension.superName, "a/Ä$B");
    assert.deepEqual(extension.methods.map(m => m.name + m.desc), ["<init>(Llith/ffi/Callback;JD[I)V", "m(JLa/C;[[Z)D", "n()V"]);
  });

  it("the types follow from the signatures", async () => {
    // each marked line is an error, and no other is
    const source = `import { jni } from "lith:ffi";
export async function f(list: jni.JavaObject<"java.util.List">, any: jni.JavaObject): Promise<void> {
  const C = jni.find("a.C");
  const n: number = C.staticMethod("m", { arguments: ["int", "long"], return: "int" })(1, 2);
  const big: bigint = C.staticField("N", "long").get();
  const text: string | null = C.staticMethod("m", { arguments: ["java.lang.String?"], return: "java.lang.String?" })(null);
  const deep: (string | null)[][] = C.staticMethod("m", { arguments: ["byte[]", "int[][]"], return: "java.lang.String?[][]" })(new Uint8Array(1), [new Int32Array(1)]);
  const c = C.constructorMethod({ arguments: [] })();
  const none: void = C.method("m", { arguments: [], return: "void" })(c);
  await C.method("m", { arguments: [], return: "int", thread: "pool" })(c) satisfies number;
  C.method("m", { arguments: ["java.util.List", "java.lang.Object", "java.lang.Object"], return: "void" })(c, list, c, "text");
  c satisfies jni.JavaObject;
  c.as("java.util.List") satisfies jni.JavaObject<"java.util.List">;
  C.method("m", { arguments: ["java.util.List"], return: "void" })(c, c); // error
  C.method("m", { arguments: [], return: "void" })(any); // error
  C.method("m", { arguments: [], return: "void" })(); // error
  C.staticMethod("m", { arguments: ["int"], return: "int" })("1"); // error
  C.staticMethod("m", { arguments: ["java.lang.String"], return: "int" })(null); // error
  C.staticMethod("m", { arguments: ["java.lang.Object"], return: "int" })(1); // error
  C.staticMethod("m", { arguments: [], return: "int", thread: "pool" })() satisfies number; // error
  C.staticMethod("m", { arguments: [], return: "java.lang.String?" })().length; // error
  C.field("x", "int").set(c, "1"); // error
  jni.box("int", true); // error
  using both = jni.find("a.I").implement({
    more: { arguments: ["java.lang.String", "a.C"], return: "boolean", timeout: 10, otherwise: false, call(a, b) { return a.length > b.className.length; } },
    done: { arguments: ["long"], return: "void", call(a) { a satisfies bigint; } },
  });
  C.method("m", { arguments: ["a.I"], return: "void" })(c, both);
  C.method("m", { arguments: ["a.J"], return: "void" })(c, both); // error
  jni.find("a.I").implement({ m: { arguments: ["int"], return: "java.lang.String", call(a) { return a; } } }); // error
  jni.find("a.I").implement({ m: { arguments: [], return: "int", otherwise: "1", call() { return 1; } } }); // error
  using D = C.extend({ arguments: ["int"], methods: { m: { arguments: ["char"], return: "int", call(self, a) { self satisfies jni.JavaObject<"a.C">; return a.length; } } } });
  D.create(1) satisfies jni.Instance<"a.C">;
  D.create("1"); // error
  console.log(n, big, text, deep, none);
}
`;
    writeFileSync(join(dir.path, "types.ts"), source);
    const { output } = await runLith(["check", join(dir.path, "types.ts")], { cwd: dir.path });
    const wanted = source.split("\n").flatMap((line, i) => line.endsWith("// error") ? [i + 1] : []);
    assert.deepEqual([...new Set([...output.matchAll(/types\.ts:(\d+):\d+: error/g)].map(m => Number(m[1])))], wanted, output);
    assert.doesNotMatch(output, /No overload|never'/, "an error names the call that was meant");
  });

  it("a program that only calls C functions has nothing of it", () => {
    const sized = program => {
      writeFileSync(join(dir.path, "small.ts"), program);
      const exe = build("small", "--release");
      return { size: statSync(exe).size, has: readFileSync(exe, "latin1").includes("jni.start()") };
    };
    const c = `import { dlopen } from "lith:ffi";\nconsole.log(dlopen("libc.so.6", { getpid: { arguments: [], return: "int32" } }).functions.getpid());\n`;
    const without = sized(c), used = sized(c + `import { jni } from "lith:ffi";\nconsole.log(jni.running());\njni.find("a.B").toObject();\n`);
    console.log(`# dlopen only: ${without.size} bytes; with jni: ${used.size} bytes`);
    assert.equal(without.has, false);
    assert.equal(used.has, true);
  });
});
