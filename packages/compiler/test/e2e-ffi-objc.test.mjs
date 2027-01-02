// `objc` of lith:ffi on a Mac: the tour and the other programs of tests/objc print what their .expected files have, and the example of the
// documentation what its comments say. None of them asks a person for anything. On other systems these are reported as not run; the types of
// calls and that a program without `objc` has nothing of it, are checked everywhere, and that a call says there is no Objective-C, on Linux.
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempDisposableSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

// @requires-archives
import { buildProgram } from "./support/build-program.mjs";
import { runLith } from "./support/lith.mjs";

const LITH = resolve(import.meta.dirname, "../../..");
const OBJC = join(LITH, "tests/objc");
const skip = process.platform === "darwin" ? false : "requires macOS";
const expected = name => readFileSync(join(OBJC, name + ".expected"), "utf8");

describe("objc of lith:ffi", () => {
  let dir;
  before(() => {
    dir = mkdtempDisposableSync(join(LITH, "lith-e2e-objc-"));
    writeFileSync(join(dir.path, "package.json"), JSON.stringify({ name: "objc-test", type: "module" }));
    writeFileSync(join(dir.path, "tsconfig.json"), JSON.stringify({ extends: join(LITH, "packages/tsconfig/tsconfig.json"), compilerOptions: { lib: ["esnext", "lith.web", "lith", "lith.ffi"] } }));
    for (const file of ["tour.ts", "cases.ts", "generated.ts", "functions.ts", "xml.gen.ts"]) copyFileSync(join(OBJC, file), join(dir.path, file));
  });
  after(() => dir?.[Symbol.dispose]());

  const build = (name, ...options) => {
    const exe = join(dir.path, name + options.join(""));
    buildProgram([join(dir.path, name + ".ts"), "-o", exe, ...options], { cwd: dir.path });
    return exe;
  };
  /** What a program prints, and what it says on its error output. */
  const run = exe => {
    const r = spawnSync(exe, [], { encoding: "utf8", timeout: 120_000 });
    assert.equal(r.status, 0, `${r.error ?? ""} ${r.signal ?? ""}\n${r.stdout}\n${r.stderr}`);
    return r;
  };

  for (const mode of [[], ["--release"]]) it(["the tour", ...mode].join(" "), { skip }, () => {
    const r = run(build("tour", ...mode));
    assert.equal(r.stdout, expected("tour"));
    assert.equal(r.stderr, "");
  });

  it("every type, callers on other threads, and what is released", { skip }, () => {
    const r = run(build("cases"));
    assert.equal(r.stdout, expected("cases"));
    const busy = 'its thread is inside -[NSMutableArray performSelectorOnMainThread:withObject:waitUntilDone:], which should have thread: "pool" if it waits for this';
    assert.deepEqual(r.stderr.trim().split("\n"), [
      "lith: objc: -[NSCopying copyWithZone:] was called after the program closed it, and its caller gets zero",
      `lith: objc: the program did not answer a block within 150 ms; ${busy}. Now the caller gets the value of otherwise.`,
      `lith: objc: the program did not answer a block within 50 ms; ${busy}. Now the caller gets zero.`,
    ]);
  });

  it("C functions: structs, blocks, results that are owned, and a monitor of the network", { skip }, () => {
    const r = run(build("functions"));
    assert.equal(r.stdout, expected("functions"));
    assert.equal(r.stderr, "");
  });

  it("an error that nobody can hear of ends the program", { skip }, () => {
    writeFileSync(join(dir.path, "uncaught.ts"), `import { objc } from "lith:ffi";
const queue = objc.find("NSOperationQueue"), add = queue.method("addOperationWithBlock:", { arguments: [{ block: [], return: "void" }], return: "void" });
add(queue.constructorMethod("init", { arguments: [] })(), () => { throw new RangeError("on a queue"); });
`);
    const r = spawnSync(build("uncaught"), [], { encoding: "utf8", timeout: 60_000 });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /RangeError: on a queue/);
  });

  it("the classes that bindgen writes", { skip: skip || (spawnSync("xcrun", ["--show-sdk-path"]).status === 0 ? false : "requires the SDK of macOS") }, async () => {
    const members = "NSXMLParserDelegate=parserDidStartDocument,parserDidStartElementNamespaceURIQualifiedNameAttributes,parserFoundCharacters,parserParseErrorOccurred";
    const { code, output } = await runLith(["bindgen", "objc", "Foundation", "--roots", "NSXMLParser,NSXMLParserDelegate", "--members", members, "-o", dir.path, "--name", "again.gen.ts"]);
    assert.equal(code, 0, output);
    assert.equal(readFileSync(join(dir.path, "again.gen.ts"), "utf8"), readFileSync(join(OBJC, "xml.gen.ts"), "utf8"), "tests/objc/xml.gen.ts is not what the generator writes");
    assert.equal(run(build("generated")).stdout, expected("generated"));
  });

  it("bindgen reads structs, categories and the main thread", { skip: skip || (spawnSync("xcrun", ["--show-sdk-path"]).status === 0 ? false : "requires the SDK of macOS") }, async () => {
    writeFileSync(join(dir.path, "own.h"), `#import <Foundation/Foundation.h>
typedef struct { double width; unsigned char kind; } OwnSize;
typedef NS_OPTIONS(NSUInteger, OwnKinds) { OwnKindOne = 1 << 0, OwnKindTwo = 1 << 1 };
NS_ASSUME_NONNULL_BEGIN
@interface OwnBase : NSObject
- (BOOL)save:(NSError **)error;
@end
@interface OwnView : OwnBase
@property (nonatomic, getter=isHidden) BOOL hidden;
@property (readonly) NSInteger kind;
@property (class, readonly) NSInteger kind;
@property (copy, nullable) NSString *tag API_UNAVAILABLE(tvos);
@property (readonly) OwnSize size;
- (instancetype)initWithName:(NSString *)name NS_DESIGNATED_INITIALIZER;
- (instancetype)init NS_UNAVAILABLE;
- (nullable OwnView *)viewOf:(OwnKinds)kinds done:(void (^ _Nullable)(NSArray<OwnView *> *views, BOOL *stop))done;
- (void)print:(NSString *)format, ...;
@end
@interface OwnView (More)
- (nullable NSArray<OwnView *> *)all;
- (const char *)label API_AVAILABLE(macos(11.0));
@property (nullable) Class<NSCopying> maker;
+ (NSInteger)type;
- (NSInteger)type;
@end
NS_ASSUME_NONNULL_END
`);
    const { code, output } = await runLith(["bindgen", "objc", join(dir.path, "own.h"), "--roots", "OwnView", "--main", "OwnView", "-o", dir.path, "--name", "own.gen.ts"]);
    assert.equal(code, 0, output);
    assert.match(output, /not projected: -\[OwnView print:\]: any number of arguments/);
    const text = readFileSync(join(dir.path, "own.gen.ts"), "utf8");
    for (const line of [
      `const $OwnSize = { struct: { width: "double", kind: "uint8" } } as const;`,
      "export const OwnKindTwo = 2n;",
      `const $OwnView_hidden = $OwnView.property("hidden", "BOOL", { thread: "main" });`,
      `const $OwnView_kind = $OwnView.property("kind", "NSInteger", { thread: "main" });`,
      `const $OwnView_kind_ = $OwnView.staticProperty("kind", "NSInteger", { thread: "main" });`,
      `const $OwnView_tag = $OwnView.property("tag", "NSString?", { thread: "main" });`,
      `  getKind(): Promise<bigint> { return $OwnView_kind.get(this); }`,
      `  static getKind(): Promise<bigint> { return $OwnView_kind_.get(); }`,
      `const $OwnView_viewOfDone = $OwnView.method("viewOf:done:", { arguments: ["NSUInteger", { block: ["NSArray<OwnView>", { out: "BOOL" }], return: "void", nullable: true }], return: "OwnView?", thread: "main" });`,
      `  save(): Promise<boolean> { return $OwnView_save(this); }`,
      `  async viewOfDone(kinds: bigint | number, done: ((a1: objc.Instance<"OwnView">[], a2: objc.Cell<boolean>) => void) | null): Promise<OwnView | null> { return OwnView.$of((await $OwnView_viewOfDone(this, kinds, done))); }`,
      `  async all(): Promise<OwnView[] | null> { return (await $OwnView_all(this))?.map(v => new OwnView(v)) ?? null; }`,
      `  setMaker(value: objc.Input<"Class"> | null): Promise<void> { return $OwnView_maker.set(this, value); }`,
      `  static type(): Promise<bigint> { return $OwnView_type(); }`,
      `  type_(): Promise<bigint> { return $OwnView_type_(this); }`,
      `  label(): Promise<bigint> { return $OwnView_label(this); }`,
    ]) assert.ok(text.includes(line), `${line}\nis not in\n${text}`);
    assert.doesNotMatch(text, /objc\.load/);
    assert.doesNotMatch(text, /static init\(/);
    const checked = await runLith(["check", join(dir.path, "own.gen.ts")], { cwd: dir.path });
    assert.equal(checked.code, 0, checked.output);
  });

  it("bindgen writes C functions, and says who owns their results", { skip: skip || (spawnSync("xcrun", ["--show-sdk-path"]).status === 0 ? false : "requires the SDK of macOS") }, async () => {
    const generate = async (input, roots, name) => {
      const { code, output } = await runLith(["bindgen", "objc", input, "--roots", roots, "-o", dir.path, "--name", name]);
      return { code, output, text: code === 0 ? readFileSync(join(dir.path, name), "utf8") : "" };
    };
    const contains = ({ code, output, text }, lines) => {
      assert.equal(code, 0, output);
      for (const line of lines) assert.ok(text.includes(line + "\n"), `${line}\nis not in\n${text}`);
    };
    contains(await generate("Network", "nw_path_monitor_create,nw_path_enumerate_interfaces,nw_path_get_status", "network.gen.ts"), [
      `objc.load("Network");`,
      `export const nw_path_status_satisfied = 1;`,
      `const $nw_path_monitor_create = objc.function("nw_path_monitor_create", { arguments: [], return: "NSObject", owned: true });`,
      `const $nw_path_enumerate_interfaces = objc.function("nw_path_enumerate_interfaces", { arguments: ["NSObject", { block: ["NSObject"], return: "bool" }], return: "void" });`,
      `export function nw_path_enumerate_interfaces(path: objc.ObjcObject<"NSObject">, enumerate_block: (a1: objc.Instance<"NSObject">) => boolean): void { $nw_path_enumerate_interfaces(path, enumerate_block); }`,
    ]);
    contains(await generate("CoreGraphics", "CGRectUnion,CGColorCreateGenericRGB,CGColorGetColorSpace", "graphics.gen.ts"), [
      `const $CGRectUnion = objc.function("CGRectUnion", { arguments: [$CGRect, $CGRect], return: $CGRect });`,
      `const $CGColorCreateGenericRGB = objc.function("CGColorCreateGenericRGB", { arguments: ["CGFloat", "CGFloat", "CGFloat", "CGFloat"], return: "CFTypeRef", owned: true });`,
      `const $CGColorGetColorSpace = objc.function("CGColorGetColorSpace", { arguments: ["CFTypeRef?"], return: "CFTypeRef?" });`,
    ]);
    writeFileSync(join(dir.path, "functions.h"), `#import <Foundation/Foundation.h>
NSString *ownMake(NSError **error) NS_RETURNS_RETAINED;
NSString *ownLook(void);
CFTypeRef ownMarked(void) CF_RETURNS_RETAINED;
CFStringRef ownCreate(void);
void ownTake(NS_RELEASES_ARGUMENT id object);
void ownPrint(NSString *format, ...);
`);
    contains(await generate(join(dir.path, "functions.h"), "ownMake,ownLook,ownMarked", "own-functions.gen.ts"), [
      `const $ownMake = objc.function("ownMake", { arguments: ["NSError**"], return: "NSString", owned: true });`,
      `export function ownMake(): string { return $ownMake(); }`,
      `const $ownLook = objc.function("ownLook", { arguments: [], return: "NSString" });`,
      `const $ownMarked = objc.function("ownMarked", { arguments: [], return: "CFTypeRef", owned: true });`,
    ]);
    for (const [root, said] of [["ownCreate", /does not say who releases the result of ownCreate/], ["ownTake", /ownTake takes over a reference to an argument/], ["ownPrint", /ownPrint takes any number of arguments/], ["ownNone", /no function ownNone/]]) {
      const { code, output } = await generate(join(dir.path, "functions.h"), root, "refused.gen.ts");
      assert.notEqual(code, 0);
      assert.match(output, said);
    }
    for (const name of ["network", "graphics", "own-functions"]) {
      const { code, output } = await runLith(["check", join(dir.path, name + ".gen.ts")], { cwd: dir.path });
      assert.equal(code, 0, output);
    }
  });

  it("the example of the documentation", { skip }, () => {
    const document = readFileSync(join(LITH, "docs/toolchain/ffi-and-bindgen.md"), "utf8");
    const chapter = document.slice(document.indexOf("\n## `lith:ffi`: Objective-C\n") + 1).split("\n## ")[0];
    const example = [...chapter.matchAll(/^```ts\n([^]*?)^```$/gm)].map(m => m[1]).join("");
    writeFileSync(join(dir.path, "example.ts"), example);
    const said = [...example.matchAll(/console\.log\(.*\); \/\/ (.*)$/gm)].map(m => m[1] + "\n").join("");
    assert.equal(run(build("example")).stdout, said);
  });

  it("says where there is no Objective-C", { skip: process.platform === "linux" ? false : "requires Linux" }, () => {
    writeFileSync(join(dir.path, "none.ts"), `import { objc } from "lith:ffi";
const length = objc.find("NSString").method("length", { arguments: [], return: "NSUInteger" });
for (const action of [() => objc.box("NSString", "a"), () => objc.load("AVFoundation"), () => objc.function("f", { arguments: [], return: "void" })(), () => objc.find("NSObject").constructorMethod("init", { arguments: [] })()]) {
  try { action(); } catch (e) { console.log(String(e)); }
}
console.log(objc.find("NSObject").exists, typeof length);
`);
    assert.equal(run(build("none")).stdout, "Error: There is no Objective-C runtime on this system: objc works on macOS and iOS\n".repeat(4) + "false function\n");
  });

  it("the types follow from the signatures", async () => {
    // each marked line is an error, and no other is
    const source = `import { objc } from "lith:ffi";
export async function f(url: objc.ObjcObject<"NSURL">, any: objc.ObjcObject): Promise<void> {
  const C = objc.find("C");
  const n: number = C.staticMethod("m:n:", { arguments: ["int32", "NSInteger"], return: "double" })(1, 2);
  const big: bigint = C.staticProperty("count", "NSUInteger").get();
  const text: string | null = C.staticMethod("m:", { arguments: ["NSString?"], return: "NSString?" })(null);
  const list: string[] = C.staticMethod("m:e:", { arguments: ["NSArray<NSNumber>", "NSError**"], return: "NSArray<NSString>" })([1, true]);
  const map: Map<string, objc.ObjcObject[]> = C.staticMethod("m", { arguments: [], return: "NSDictionary<NSString, NSArray<id>>" })();
  const c = C.constructorMethod("init", { arguments: [] })();
  const maybe = C.constructorMethod("initWithURL:", { arguments: ["NSURL"], nullable: true })(url);
  const none: void = C.method("m", { arguments: [], return: "void" })(c);
  await C.method("m", { arguments: [], return: "int32", thread: "pool" })(c) satisfies number;
  await C.property("title", "NSString", { thread: "main" }).get(c) satisfies string;
  C.method("m:n:o:", { arguments: ["NSURL", "id", "id"], return: "void" })(c, url, c, "text");
  C.method("m:", { arguments: [{ struct: { at: "NSRange", size: "CGSize" } }], return: "void" })(c, { at: { location: 1, length: 2n }, size: { width: 1, height: 2 } });
  C.method("m:", { arguments: [{ block: ["NSData?", { out: "BOOL" }], return: "NSString" }], return: "void" })(c, (data, stop) => { stop.value = data === null; return "x"; });
  const cell: objc.Cell<bigint> = { value: undefined };
  C.method("m:", { arguments: [{ out: "NSInteger" }], return: "BOOL" })(c, cell) satisfies boolean;
  C.method("m", { arguments: [], return: { block: ["NSInteger"], return: "BOOL" } })(c)(1) satisfies boolean;
  c.as("NSCopying") satisfies objc.ObjcObject<"NSCopying">;
  objc.function("f", { arguments: ["CGRect", { block: ["id"], return: "BOOL" }, "NSError**"], return: "NSURL", owned: true })({ origin: { x: 1, y: 2 }, size: { width: 1, height: 2 } }, o => o.isSame(c)) satisfies objc.ObjcObject<"NSURL">;
  await objc.function("f", { arguments: [], return: "int32", thread: "pool" })() satisfies number;
  objc.function("f", { arguments: ["int32"], return: "void" })("1"); // error
  objc.function("f", { arguments: ["NSURL"], return: "void" })(c); // error
  C.method("m:", { arguments: ["NSURL"], return: "void" })(c, c); // error
  C.method("m", { arguments: [], return: "void" })(any); // error
  C.method("m", { arguments: [], return: "void" })(); // error
  C.staticMethod("m:", { arguments: ["int32"], return: "void" })("1"); // error
  C.staticMethod("m:", { arguments: ["NSString"], return: "void" })(null); // error
  C.staticMethod("m:e:", { arguments: ["int32", "NSError**"], return: "void" })(1, null); // error
  C.staticMethod("m:", { arguments: [{ struct: { a: "double" } }], return: "void" })({ b: 1 }); // error
  C.staticMethod("m:", { arguments: [{ block: ["id"], return: "BOOL" }], return: "void" })(o => o); // error
  C.staticMethod("m", { arguments: [], return: "int32", thread: "pool" })() satisfies number; // error
  C.staticMethod("m", { arguments: [], return: "NSString?" })().length; // error
  C.property("x", "int32").set(c, "1"); // error
  maybe.close(); // error
  objc.box("NSArray<NSString>", [1]); // error
  using both = objc.protocol("P", "Q").implement({
    "m:n:": { arguments: ["NSString", "C"], return: "BOOL", timeout: 10, otherwise: false, call(a, b) { return a.length > b.className.length; } },
    "done:": { arguments: ["NSInteger"], return: "void", call(a) { a satisfies bigint; } },
  });
  C.method("m:", { arguments: ["id<P>"], return: "void" })(c, both);
  C.method("m:", { arguments: ["id<R>"], return: "void" })(c, both); // error
  objc.protocol("P").implement({ "m:": { arguments: ["int32"], return: "NSString", call(a) { return a; } } }); // error
  objc.protocol("P").implement({ m: { arguments: [], return: "int32", otherwise: "1", call() { return 1; } } }); // error
  using D = C.extend({ protocols: ["P"], methods: { "m:": { arguments: ["SEL"], return: "int32", call(self, a) { self satisfies objc.ObjcObject<"C">; return a.length; } } } });
  const d = D.constructorMethod("init", { arguments: [] })();
  d satisfies objc.ObjcObject<"C">;
  d satisfies objc.ObjcObject<"id<P>">;
  d satisfies objc.ObjcObject<"id<Q>">; // error
  console.log(n, big, text, list, map, none);
}
`;
    writeFileSync(join(dir.path, "types.ts"), source);
    const { output } = await runLith(["check", join(dir.path, "types.ts")], { cwd: dir.path });
    const wanted = source.split("\n").flatMap((line, i) => line.endsWith("// error") ? [i + 1] : []);
    assert.deepEqual([...new Set([...output.matchAll(/types\.ts:(\d+):\d+: error/g)].map(m => Number(m[1])))], wanted, output);
    assert.doesNotMatch(output, /No overload|never'/, "an error names the call that was meant");
  });

  it("a program that only calls C functions has nothing of it", () => {
    // what the runtime part says, which differs: elsewhere than on macOS only that there is none
    const mark = process.platform === "darwin" ? "objc.load" : "There is no Objective-C runtime on this system";
    const sized = program => {
      writeFileSync(join(dir.path, "small.ts"), program);
      const exe = build("small", "--release");
      return { size: statSync(exe).size, has: readFileSync(exe, "latin1").includes(mark) };
    };
    const library = process.platform === "darwin" ? "/usr/lib/libSystem.B.dylib" : "libc.so.6";
    const c = `import { dlopen } from "lith:ffi";\nconsole.log(dlopen(${JSON.stringify(library)}, { getpid: { arguments: [], return: "int32" } }).functions.getpid());\n`;
    const without = sized(c), used = sized(c + `import { objc } from "lith:ffi";\nconsole.log(objc.find("NSObject").exists);\nobjc.find("A").toObject();\n`);
    console.log(`# dlopen only: ${without.size} bytes; with objc: ${used.size} bytes`);
    assert.equal(without.has, false);
    assert.equal(used.has, true);
  });

  it("bindgen objc rejects the removed --ffi option", async () => {
    const { code, output } = await runLith(["bindgen", "objc", "Foundation", "--ffi", "--roots", "NSObject", "-o", dir.path]);
    assert.equal(code, 2);
    assert.match(output, /unknown option --ffi/);
  });
});
