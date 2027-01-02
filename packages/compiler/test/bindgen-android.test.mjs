// The Android front of `lith bindgen` — the class file / zip readers (jvm-class.ts; DEFLATE through #compress),
// JVM descriptors and signatures (jvm-signature.ts), and `lith bindgen android` (jvm-emit.ts: classes over `jni`
// of lith:ffi). Fixtures: tests/bindgen/android/ (javac-built sdk.jar / sensors.aar with their sources;
// build-fixtures.mjs rebuilds them, a JDK needed only there).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { emitJavaClasses } from "../src/bindgen/jvm/jvm-emit.ts";
import { ACC, parseClass, readClasses, readZip } from "../src/bindgen/jvm/jvm-class.ts";
import { JvmFormatError, parseFieldType, parseMethodType } from "../src/util/jvm-signature.ts";
import { runLith } from "./support/lith.mjs";

const LITH = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const ANDROID = join(LITH, "tests/bindgen/android");

const bytes = (f) => new Uint8Array(readFileSync(join(ANDROID, f)));
const classes = (f) => readClasses(bytes(f), f);
const cls = (f, name) => classes(f).find((c) => c.name === name);

test("the class reader: constant pool, flags, descriptors, signatures, annotations, MethodParameters, InnerClasses", () => {
  const sdk = classes("sdk.jar");
  assert.deepEqual(sdk.map((c) => c.name), ["android/os/VibrationEffect", "android/os/Vibrator", "android/os/VibratorManager",
    "androidx/annotation/MainThread", "androidx/annotation/NonNull", "androidx/annotation/Nullable", "androidx/annotation/UiThread"],
    "sdk.jar is stale: node tests/bindgen/android/build-fixtures.mjs");
  const vib = sdk[1];
  assert.equal(vib.major, 52, "javac --release 8");
  assert.ok((vib.access & ACC.ABSTRACT) !== 0 && (vib.access & ACC.PUBLIC) !== 0);
  const vibe = vib.methods.find((m) => m.desc === "(Landroid/os/VibrationEffect;)V");
  assert.deepEqual(vibe.paramAnnotations, [[{ type: "Landroidx/annotation/NonNull;", elements: new Map(), visible: false }]], "CLASS retention: invisible");
  assert.equal(vibe.paramNames, undefined, "no -parameters: no names");
  assert.ok(vib.methods.find((m) => m.name === "vibrate" && m.desc === "(J)V").annotations.some((a) => a.type === "Ljava/lang/Deprecated;" && a.visible));
  assert.equal(sdk[0].fields.find((f) => f.name === "DEFAULT_AMPLITUDE").constant, -1);
  assert.ok((vib.methods.find((m) => m.name === "areEffectsSupported").access & ACC.VARARGS) !== 0);
  const sensors = cls("sensors.aar", "com/example/sensors/Sensors");
  assert.deepEqual(sensors.methods.find((m) => m.name === "calibrate").paramNames, ["offsets", "labels"]);
  assert.equal(sensors.methods.find((m) => m.name === "units").signature, "()Ljava/util/List<Ljava/lang/String;>;");
  assert.deepEqual(sensors.inner.find((i) => i.name === "com/example/sensors/Sensors$Listener"),
    { name: "com/example/sensors/Sensors$Listener", outer: "com/example/sensors/Sensors", simple: "Listener", access: ACC.PUBLIC | ACC.STATIC | ACC.INTERFACE | ACC.ABSTRACT });
  // signatures
  assert.deepEqual(parseMethodType("<T:Ljava/lang/Object;U::Ljava/lang/Comparable<TU;>;>(TT;[I)Ljava/util/Map<TT;+Ljava/util/List<*>;>;^Ljava/io/IOException;"), {
    typeParams: ["T", "U"],
    params: [{ k: "tvar", name: "T" }, { k: "array", of: { k: "prim", d: "I" } }],
    returns: { k: "class", name: "java/util/Map", args: [{ k: "exact", type: { k: "tvar", name: "T" } },
      { k: "extends", type: { k: "class", name: "java/util/List", args: [{ k: "any" }] } }] },
  });
  assert.deepEqual(parseFieldType("Lp/Outer<Ljava/lang/String;>.Inner<TT;>;"), { k: "class", name: "p/Outer$Inner", args: [{ k: "exact", type: { k: "tvar", name: "T" } }] });
  assert.throws(() => parseFieldType("Ljava/lang/String"), JvmFormatError);
  assert.throws(() => parseClass(new Uint8Array([0xca, 0xfe, 0xba, 0xbe, 0, 0])), (e) => e instanceof JvmFormatError && /truncated/.test(e.message));
  assert.throws(() => parseClass(new Uint8Array(8)), /bad magic/);
});

test("zip and inflate: deflate / stored entries, an .aar's nested classes.jar, corrupt input", () => {
  const aar = readZip(bytes("sensors.aar"), "sensors.aar");
  assert.deepEqual(aar.map((e) => e.name), ["AndroidManifest.xml", "classes.jar"]);
  const inner = readZip(aar[1].data, "classes.jar");
  assert.ok(inner.length >= 5 && inner.every((e) => e.name.startsWith("com/example/sensors/")));
  assert.deepEqual(classes("sensors.aar").map((c) => c.name), inner.map((e) => e.name.replace(/\.class$/, "")).sort());
  // a corrupt deflate entry (the host inflates it, #compress) is a format error naming the entry, never a crash
  const corrupt = aar[1].data.slice();
  const view = new DataView(corrupt.buffer);
  let cd = view.getUint32(corrupt.length - 22 + 16, true); // no archive comment
  while (view.getUint16(cd + 10, true) !== 8) cd += 46 + view.getUint16(cd + 28, true) + view.getUint16(cd + 30, true) + view.getUint16(cd + 32, true);
  const name = new TextDecoder().decode(corrupt.subarray(cd + 46, cd + 46 + view.getUint16(cd + 28, true)));
  const at = view.getUint32(cd + 42, true);
  const start = at + 30 + view.getUint16(at + 26, true) + view.getUint16(at + 28, true);
  for (let i = 0; i < 8; i++) corrupt[start + i] ^= 0xa5;
  assert.throws(() => readZip(corrupt, "classes.jar"), (e) => e instanceof JvmFormatError && e.message.startsWith(`classes.jar: ${name}: `) && /inflate|CRC/.test(e.message));
  assert.throws(() => readClasses(new TextEncoder().encode("not a zip"), "x.jar"), (e) => e instanceof JvmFormatError && /not a zip/.test(e.message));
});

// `lith` with a cache of its own; `messages` collects what it prints.
function host(root) {
  const env = { ...process.env, LITH_CACHE_DIR: join(root, "cache") };
  const messages = [];
  const lith = async (args) => {
    const { code, output } = await runLith(args, { env });
    messages.push(output);
    return code;
  };
  return { lith, messages };
}

/** A hand-built public class file. */
const member = (access, name, desc) => ({ access, name, desc, signature: undefined, annotations: [], paramAnnotations: [], constant: undefined, exceptions: [], paramNames: undefined });
const klass = (name, access, superName, methods, interfaces = []) => ({ major: 52, access, name, superName, interfaces, signature: undefined, fields: [], methods, annotations: [], inner: [] });

test("lith bindgen android writes classes over `jni` of lith:ffi", async () => {
  using tmp = mkdtempDisposableSync(join(LITH, "lith-bindgen-android-"));
  const root = tmp.path, { lith, messages } = host(root);
  const args = ["bindgen", "android", join(ANDROID, "sensors.aar"), "--roots", "Sensors,Sensors$Listener,Sensors$Accuracy", "-o", root];
  assert.equal(await lith(args), 0, messages.join(""));
  const code = readFileSync(join(root, "android.gen.ts"), "utf8");
  for (const line of [
    // a constant, fields, and what @NonNull says
    "  static readonly MAX_LISTENERS: number = 3;",
    "  static set tag(value: string | null) { $Sensors_$s_tag.set(value); }",
    "  get createdAt(): bigint { return $Sensors_createdAt.get(this); }",
    "  static create(name: string): Sensors { return new Sensors($Sensors_$s_create(name)); }",
    "  static createStringInt(name: string, rate: number): Sensors { return new Sensors($Sensors_$s_createStringInt(name, rate)); }",
    "  static lastUnit(): string | null { return $Sensors_$s_lastUnit(); }",
    "  counts(): jni.Instance<\"java.util.Map\"> | null { return $Sensors_counts(this); }",
    "  static pick(a: jni.Input<\"java.lang.Object\"> | null): jni.Instance<\"java.lang.Object\"> | null { return $Sensors_$s_pick(a); }",
    "  snapshot(): Uint8Array { return $Sensors_snapshot(this); }",
    // the thread of @UiThread, a class among the roots, and a name that every object has
    'const $Sensors_$s_showPanel = $Sensors.staticMethod("showPanel", { arguments: ["java.lang.String"], return: "void", thread: "main" });',
    "  static showPanel(title: string): Promise<void> { return $Sensors_$s_showPanel(title); }",
    "  accuracy(): Sensors_Accuracy { return new Sensors_Accuracy($Sensors_accuracy(this)); }",
    "  static get HIGH(): Sensors_Accuracy { return new Sensors_Accuracy($Sensors_Accuracy_$s_HIGH.get()); }",
    "  static values(): (Sensors_Accuracy | null)[] | null { return $Sensors_Accuracy_$s_values()?.map(v => Sensors_Accuracy.$of(v)) ?? null; }",
    "  close_(): void { $Sensors_close_(this); }",
    // a listener
    "    onReading(value: number, unit: string, accuracy: Sensors_Accuracy): void;",
    "        call(value, unit, accuracy) { methods.onReading(value, unit, new Sensors_Accuracy(accuracy)); } },",
  ]) assert.ok(code.includes(line + "\n"), line);
  // --members narrows a class by simple, dotted, internal or descriptor name
  assert.equal(await lith([...args, "--members", "Sensors=units"]), 0, messages.join(""));
  assert.doesNotMatch(readFileSync(join(root, "android.gen.ts"), "utf8"), /snapshot|threshold/);
  // --pool and --main (whole class and per-member), and boxed Java arrays for array inputs
  assert.equal(await lith([...args, "--pool", "Sensors=snapshot,accuracy", "--main", "Sensors=close"]), 0, messages.join(""));
  const threaded = readFileSync(join(root, "android.gen.ts"), "utf8");
  for (const line of [
    'const $Sensors_snapshot = $Sensors.method("snapshot", { arguments: [], return: "byte[]", thread: "pool" });',
    "  snapshot(): Promise<Uint8Array> { return $Sensors_snapshot(this); }",
    'const $Sensors_accuracy = $Sensors.method("accuracy", { arguments: [], return: "com.example.sensors.Sensors$Accuracy", thread: "pool" });',
    "  async accuracy(): Promise<Sensors_Accuracy> { return new Sensors_Accuracy(await $Sensors_accuracy(this)); }",
    'const $Sensors_close_ = $Sensors.method("close", { arguments: [], return: "void", thread: "main" });',
    "  close_(): Promise<void> { return $Sensors_close_(this); }",
  ]) assert.ok(threaded.includes(line + "\n"), line);
  assert.equal(await lith(["bindgen", "android", join(ANDROID, "sdk.jar"), "--roots", "Vibrator", "--members", "Vibrator=areEffectsSupported", "--pool", "Vibrator", "-o", root]), 0, messages.join(""));
  const vib = readFileSync(join(root, "android.gen.ts"), "utf8");
  assert.ok(vib.includes('areEffectsSupported(p0: Int32Array | jni.JavaObject<"int[]">): Promise<Int32Array | null>'), vib);
  assert.equal(await lith(["bindgen", "android", join(ANDROID, "sdk.jar"), "--roots", "Vibrator", "--members", "android.os.Vibrator=vibrate(J)V", "-o", root, "--name", "os.gen.ts"]), 0, messages.join(""));
  const one = readFileSync(join(root, "os.gen.ts"), "utf8");
  assert.ok(one.includes('vibrate(p0: bigint | number): void') && !one.includes("VibrationEffect"), one);
  assert.equal(await lith(["bindgen", "android", join(ANDROID, "sdk.jar"), "--roots", "Vibrator", "--members", "android/os/Vibrator=hasVibrator", "-o", root]), 0, messages.join(""));
  for (const [more, said] of [
    [["--members", "Sensors=typo"], /no member typo/],
    [["--members", "Sensrs=units"], /the input has no such class/],
    [["--members", "Sensors"], /needs <class>=<member/],
    [["--members", "Sensors=units", "--members", "Sensors=snapshot"], /once per class/],
    [["--pool", "Sensors=typo"], /no method typo/],
    [["--pool", "Sensors=snapshot", "--main", "Sensors=snapshot"], /conflicts with another thread/],
    [["--ffi"], /unknown option --ffi/],
    [["--weave", "Sensors"], /unknown option --weave/],
    [["--jni-out", root], /unknown option --jni-out/],
    [["--listener", "Sensors.register=register"], /unknown option --listener/],
    [["--jvm-class", "extra/Listener"], /unknown option --jvm-class/],
    [["--cast", "Sensors.raw=Sensors"], /unknown option --cast/],
    [["--module", "os"], /unknown option --module/],
    [["--kind", "ui"], /--kind is not supported/],
  ]) {
    messages.length = 0;
    assert.equal(await lith([...args, ...more]), 2, more.join(" "));
    assert.match(messages.join(""), said);
  }
  assert.equal(await lith(["bindgen", "android", join(ANDROID, "sdk.jar"), "--roots", "Nope", "-o", root]), 2, "unknown root");
  const bad = join(root, "bad.jar");
  writeFileSync(bad, "PK\u0003\u0004 truncated");
  messages.length = 0;
  assert.equal(await lith(["bindgen", "android", bad, "--roots", "X", "-o", root]), 1);
  assert.match(messages.join(""), /bad\.jar: not a zip archive/);
  assert.equal(existsSync(join(root, "runtime")), false);
});

test("escapes JS keyword method and field names with a trailing underscore", () => {
  const c = {
    ...klass("p/Store", ACC.PUBLIC, "java/lang/Object", [member(ACC.PUBLIC, "delete", "(I)I")]),
    fields: [member(ACC.PUBLIC | ACC.STATIC | ACC.FINAL, "default", "I")],
  };
  const out = emitJavaClasses([c], [c]);
  assert.deepEqual(out.skipped, []);
  assert.match(out.code, /const \$Store_delete_ = \$Store\.method\("delete"/);
  assert.match(out.code, /delete_\(p0: number\): number/);
  assert.match(out.code, /const \$Store_\$s_default_ = \$Store\.staticField\("default"/);
  assert.match(out.code, /static get default_\(\): number/);
});

test("reads an array of objects that comes later", () => {
  const item = klass("p/Item", ACC.PUBLIC, "java/lang/Object", []);
  const file = klass("java/io/File", ACC.PUBLIC, "java/lang/Object", [
    member(ACC.PUBLIC, "list", "()[Lp/Item;"),
  ]);
  const threads = { classes: new Map(), members: new Map([["java/io/File.list", "pool"]]) };
  const out = emitJavaClasses([file, item], [file, item], threads);
  assert.deepEqual(out.skipped, []);
  assert.ok(out.code.includes("  async list(): Promise<(Item | null)[] | null> { return (await $File_list(this))?.map(v => Item.$of(v)) ?? null; }"), out.code);
});

test("--ffi keeps static/constructor constants and overloads apart from instance members", () => {
  const S = "Ljava/lang/String;";
  const c = {
    ...klass("p/Clash", ACC.PUBLIC, "java/lang/Object", [
      member(ACC.PUBLIC, "<init>", "()V"),
      member(ACC.PUBLIC, "create", "()V"),
      member(ACC.PUBLIC | ACC.STATIC, "of", "(I)V"),
      member(ACC.PUBLIC, "of", `(${S})V`),
      member(ACC.PUBLIC | ACC.STATIC, "make", "()V"),
      member(ACC.PUBLIC | ACC.STATIC, "make", "(I)V"),
      member(ACC.PUBLIC, "make", `(${S})V`),
    ]),
    fields: [
      member(ACC.PUBLIC | ACC.STATIC, "count", "I"),
      member(ACC.PUBLIC, "count", "I"),
    ],
  };
  const out = emitJavaClasses([c], [c]);
  assert.deepEqual(out.skipped, []);
  const constNames = [...out.code.matchAll(/^const (\$[\w$]+) =/gm)].map(m => m[1]);
  assert.equal(constNames.length, new Set(constNames).size, `duplicate top-level consts:\n${out.code}`);
  for (const snippet of [
    'const $Clash_$s_count = $Clash.staticField("count", "int");',
    'const $Clash_count = $Clash.field("count", "int");',
    'const $Clash_$s_create = $Clash.constructorMethod({ arguments: [] });',
    'const $Clash_create = $Clash.method("create", { arguments: [], return: "void" });',
    'const $Clash_$s_of = $Clash.staticMethod("of", { arguments: ["int"], return: "void" });',
    'const $Clash_of = $Clash.method("of", { arguments: ["java.lang.String?"], return: "void" });',
    'const $Clash_$s_make = $Clash.staticMethod("make", { arguments: [], return: "void" });',
    'const $Clash_$s_makeInt = $Clash.staticMethod("make", { arguments: ["int"], return: "void" });',
    'const $Clash_make = $Clash.method("make", { arguments: ["java.lang.String?"], return: "void" });',
    "  static create(): Clash { return new Clash($Clash_$s_create()); }",
    "  create(): void { $Clash_create(this); }",
    "  static of(p0: number): void { $Clash_$s_of(p0); }",
    "  of(p0: string | null): void { $Clash_of(this, p0); }",
    "  static make(): void { $Clash_$s_make(); }",
    "  static makeInt(p0: number): void { $Clash_$s_makeInt(p0); }",
    "  make(p0: string | null): void { $Clash_make(this, p0); }",
  ]) assert.ok(out.code.includes(snippet + "\n"), `${snippet}\n---\n${out.code}`);
});
