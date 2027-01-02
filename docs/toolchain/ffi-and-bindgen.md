# FFI and bindgen

This document describes the ways a program reaches native code: `lith:ffi` for C libraries, Node-API addons, D-Bus, Java, Objective-C, the Windows Runtime and COM, and native modules in Rust with `lith bindgen` for platform APIs. It is for people who bind native code.

| Way | Use for | Checked at compile time |
| --- | --- | --- |
| `lith:ffi` with a definitions table | An existing C library | Signature shape only |
| `dbus` of `lith:ffi` | A service on a D-Bus | The types of each signature |
| `jni` of `lith:ffi` | Classes of Java or Android, and a jar | The types of each signature |
| `objc` of `lith:ffi` | Frameworks of macOS and iOS | The types of each signature |
| `winrt` of `lith:ffi` | The Windows Runtime | The types of each signature |
| `wincom` of `lith:ffi` | COM, as in the Windows shell | The types of each signature |
| `lith:ffi` with a Node-API addon | An existing `.node` file | The export types you write |
| Native module (Rust) | New capabilities with safe code | Declarations generated from Rust |
| `lith bindgen` | Platform SDKs (Swift, Android, WinRT, D-Bus, C headers) | Generated from the SDK's metadata |

`lith:ffi` needs the `lith.ffi` library: add it to `compilerOptions.lib`. A dependency package can instead declare `"lith": { "ffi": true }` in its `package.json`, and its users need no setting. The project's own files always need the `lib` entry.

## `lith:ffi`: C functions

The API follows `node:ffi`.

```ts
import { dlopen, toString } from "lith:ffi";

const { lib, functions } = dlopen("libc.so.6", { strdup: { arguments: ["string"], return: "pointer" } });
const copy = functions.strdup("hello");
```

**The definitions table must be a compile-time constant** (an object literal or an `as const` table). The compiler turns each function into a direct C call with that exact prototype. There is no libffi, no run-time signature interpretation and no executable memory. A table known only at run time is `LITH-FFI-001`.

| Type | JavaScript value |
| --- | --- |
| `int8` to `uint32`, `bool`, `char`, `float`, `double` | `number` |
| `int64`, `uint64` | `bigint`; arguments also take safe integers |
| `pointer`, `buffer`, `arraybuffer`, `string` as argument | `bigint` address, typed array, `DataView`, `ArrayBuffer`, or a string (NUL-terminated UTF-8 for the call) |
| pointer-class result | `bigint` address; `0n` is null |
| `{ struct: [...] }` | tuple of the fields, by value |
| `{ vector: [...] }` | short vector inside a struct |
| `{ callback: ... }` | an `FfiCallback` or an address |

A buffer passed to a call is kept alive and cannot be detached or moved until the call returns. Wrong argument values throw the same `TypeError`s as `node:ffi`.

Beyond `node:ffi`:

- `fixedArgs` marks a variadic C function such as `printf`.
- `fromPointer(pointer, definition)` calls a C function pointer, such as a vtable slot.
- `dlopen(path, definitions, { global: true })` loads with `RTLD_GLOBAL`.
- `new FfiCallback(definition, fn)` creates a C function pointer for a TypeScript function.

Rules for callbacks:

- Each callback signature has 16 slots per process. A closed slot is not reused.
- An exception thrown by a callback is rethrown after the C function returns. It does not unwind through C frames.
- A callback belongs to the thread that created it. Calling a closed one, or one of another thread, outside a `lith:ffi` call aborts the process.
- Closing a library during one of its own calls unloads it after the outermost call returns.

`toString(pointer)` reads a NUL-terminated string. `toBuffer(pointer, length)` copies; `toBuffer(pointer, length, false)` is a live view of foreign memory.

The compiler cannot check that a signature matches the library. See [unsafe boundary](../architecture/runtime.md#the-unsafe-boundary) for what the program guarantees.

## `lith:ffi`: D-Bus

`dbus` talks to the services of a D-Bus, and makes services of one's own.

```ts
import { dbus } from "lith:ffi";

using bus = await dbus.session(); // also dbus.system() and dbus.connect("unix:path=…")
const daemon = bus.object("org.freedesktop.DBus", "/org/freedesktop/DBus").interface("org.freedesktop.DBus");

const hasOwner = daemon.method("NameHasOwner", { arguments: ["s"], return: "b" });
const features = await daemon.get("Features", "as"); // string[]
console.log(await hasOwner("org.freedesktop.DBus"), Array.isArray(features)); // true true

using calculator = bus.export("/org/example/Calculator", "org.example.Calculator", {
  methods: { Add: { arguments: ["i", "i"], return: "i", call(a, b) { return a + b; } } },
  signals: { Used: "s" },
});
const remote = bus.object(bus.uniqueName, "/org/example/Calculator").interface("org.example.Calculator");
using used = remote.signal("Used", "s");
console.log(await remote.method("Add", { arguments: ["i", "i"], return: "i" })(2, 3)); // 5
calculator.emit("Used", "once");
for await (const [how] of used) {
  console.log(how); // once
  break;
}
```

Signatures are those of D-Bus, as string literals. The types of arguments and results follow from them:

| D-Bus | TypeScript |
| --- | --- |
| `y`, `n`, `q`, `i`, `u`, `d` | `number` |
| `x`, `t` | `bigint`; arguments also take safe integers |
| `b` | `boolean` |
| `s`, `o`, `g` | `string` |
| `ay` | `Uint8Array` |
| `a…`, `a{…}`, `(…)` | array, `Map`, tuple |
| `v` | `dbus.Variant`: `signature` and `value`; `get("u")` is the value as a `number`, or throws. `dbus.variant("u", 5)` makes one |
| `h` | `dbus.FileDescriptor` |

`return` is `""` for a method without a result, and the result is a tuple when there are several types.

- **Checks.** A value that does not fit its signature is a `TypeError` before anything is sent. So is an answer with another signature than the one asked for.
- **Results with tuples in them.** An exported method that returns a list of tuples needs its type: `call(): [number, string][] { … }`. TypeScript infers arrays there.
- **Errors.** An error of the other side is a `dbus.DBusError`. Its `name` is the name on the bus, such as `org.freedesktop.DBus.Error.ServiceUnknown`. An exported method answers with the `DBusError` it throws, and with `org.freedesktop.DBus.Error.Failed` for any other exception. Without a bus, connecting fails with `org.freedesktop.DBus.Error.NoServer`. That is also what happens on systems that have none, where the types are the same.
- **Order.** Calls are sent in the order in which they are made and do not wait for each other. Nothing that a call causes is missed by a `signal` that was asked for before it on the same connection.
- **Signals** of a service are heard only from the program that has its name at that time. Those that nobody has taken are kept. The loop ends with `break`, when an `AbortSignal` in `{ signal }` is aborted, or when the bus is closed. It throws when the bus ends the connection.
- **Waiting.** A call waits as long as the service takes, because that may be for a person. `dbus.session({ timeout: 5000 })` sets a limit for the calls of a connection; `timeout` in a `method(name, definition)` overrides it for that method alone. A call to a service that goes away fails at once.
- **Files.** A descriptor that is sent stays open here; one that came belongs to the program. `FileDescriptor.duplicate(handle.fd)` makes one from a file of `lith:fs`, and `FileDescriptor.pipe()` makes two.
- **Release.** Everything is released with `using`, and when it is collected. An exported object is the exception: it stays, and keeps the program running, until it is disposed of or the connection ends.

`lith bindgen dbus <xml> --roots <names>` writes a class for each interface, over the same functions. A program that does not use `dbus` contains none of it. `tests/dbus/tour.ts` is a longer example.

## `lith:ffi`: Java

`jni` calls the classes of a Java VM, and makes objects that Java calls.

```ts
import { jni } from "lith:ffi";

jni.start(); // on a desktop: { classPath: ["lib/barcodes.jar"] } adds jars

const max = jni.find("java.lang.Math").staticMethod("max", { arguments: ["int", "int"], return: "int" });
console.log(max(3, 4)); // 4

const ArrayList = jni.find("java.util.ArrayList");
const create = ArrayList.constructorMethod({ arguments: [] });
const add = ArrayList.method("add", { arguments: ["java.lang.Object"], return: "boolean" });
const sort = ArrayList.method("sort", { arguments: ["java.util.Comparator?"], return: "void" });

using fruit = create();
for (const name of ["cherry", "fig"]) add(fruit, name);
using byLength = jni.find("java.util.Comparator").implement({
  compare: {
    arguments: ["java.lang.Object", "java.lang.Object"], return: "int",
    call(a, b) { return a.as("java.lang.String").length - b.as("java.lang.String").length; },
  },
});
sort(fruit, byLength);
console.log(fruit.toString()); // [fig, cherry]

const parse = jni.find("java.lang.Integer").staticMethod("parseInt", { arguments: ["java.lang.String"], return: "int" });
try {
  parse("seven");
} catch (e) {
  if (e instanceof jni.JavaException) console.log(e.name); // java.lang.NumberFormatException
}
```

`jni.start()` loads the VM of `JAVA_HOME`, else of the `java` on the `PATH`, and a process can do that once. An application for Android has a VM and does not call it. `jni.running()` says whether there is one. Without one every call is an error that says what to do. `find`, `method` and `field` look nothing up before the first use, so they can stand at the top of a file.

Types are written as in Java, as string literals, with the binary name of a class: `java.util.Map$Entry`. The types of arguments and results follow from them:

| Java | TypeScript |
| --- | --- |
| `boolean`, and `byte`, `short`, `int`, `float`, `double` | `boolean`, `number` |
| `long` | `bigint`; arguments also take safe integers |
| `char`, `java.lang.String` | `string` |
| `java.lang.Integer` and the other classes for primitives | as the primitive |
| `byte[]`, `short[]`, `int[]`, `float[]`, `double[]` | `Uint8Array`, `Int16Array`, `Int32Array`, `Float32Array`, `Float64Array` |
| `char[]`; `boolean[]`, `long[]`, `T[]` | `string`; array |
| any other class | `jni.JavaObject`, with the names of its classes as the type argument |
| a type with `?`, such as `java.lang.String?` | the same, or `null` |

- **Null.** A value is null only where the type says so with `?`. Null that comes for another type is a `TypeError`.
- **Objects.** An object has the class that it was declared with, and `java.lang.Object`. `as("java.util.List")` gives it another class that it has, and `as("java.lang.String")` or `as("int")` the value that it stands for. An object of a wrong class is a `TypeError`, also when the types were evaded. A string, a boolean and a bigint can be given for a `java.lang.Object`; a number needs its class: `jni.box("java.lang.Integer", 5)`.
- **Arrays** are copied. For an array that Java fills, make one with `jni.box("byte[]", new Uint8Array(1024))`, pass that, and read it with `as("byte[]")`.
- **Members.** `constructorMethod`, `method` and `staticMethod` give functions; that of a method takes the object first. `field` and `staticField` give `get` and `set`.
- **Exceptions.** An exception of Java is a `jni.JavaException`: `name` is its class, `message` its message, `javaStack` what `printStackTrace` prints, and `cause` its cause. An error that a function of the program throws to Java comes out of the outer call as the same object.
- **Threads.** A call runs on the thread of the program, which waits for it. With `thread: "pool"` it runs on another thread and returns a promise: use that for everything that can block. With `thread: "main"` it runs on the main thread of Android, which windows and views need.
- **Release.** Objects are released with `using`, with `close`, and when they are collected.

### Java calls the program

`implement` makes an object with functions for the methods of an interface. A method without a function does what the interface itself does. `extend` makes a class that extends another one; `create` makes its objects, and each function gets the object first. `superMethod` calls a method as the parent has it:

```ts
const superAdd = ArrayList.superMethod("add", { arguments: ["java.lang.Object"], return: "boolean" });
using Loud = ArrayList.extend({
  arguments: [], // of the constructor
  methods: {
    add: { arguments: ["java.lang.Object"], return: "boolean", call(self, item) { return superAdd(self, item.toString() + "!"); } },
  },
});
using words = Loud.create();
add(words, "hello");
console.log(words.toString()); // [hello!]
```

- **On which thread.** A function always runs on the thread of the program. When Java calls it there, inside a call of the program, it runs at once. Any other thread waits for the program to get to it.
- **How long.** Such a thread waits 5 seconds, or as long as `timeout` beside `call` says. Then it gets the value of `otherwise`, else a `java.lang.IllegalStateException`, and a warning is printed. This is also what ends the wait when the program is itself inside a call that waits for that thread; give that call `thread: "pool"`. A `void` method with `timeout: 0` does not hold up its caller at all.
- **Exceptions.** A `jni.JavaException` that a function throws is an exception of that class for Java: `throw new jni.JavaException("java.io.IOException", "no disk")`. Any other error is a `java.lang.RuntimeException`.
- **Two methods of one name** have different keys, and `name` has the name of the method.
- **Release.** The functions live until `close` or `using`, or until neither the program nor Java uses the object. After `close`, Java gets a `java.lang.IllegalStateException`. They do not keep the program running; `ref()` does, until `unref()` or `close`.
- **Android.** `implement` works as on a desktop. The classes of `extend` are made when the application is built, because Android takes no new ones at run time. The build reads each definition at its call, so the name for `find`, the types and the names of the methods have to be literals there; anything else is the error `TSS1099` in a build for Android.

### On Android

An application for Android says in the `android` part of its `lapis.app.json` what it has besides its code. Paths are relative to that file.

```json
{
  "id": "org.example.clock", "name": "Clock",
  "android": {
    "jars": ["libs/barcodes.jar"],
    "resources": "res",
    "receivers": [{
      "entry": "clock",
      "actions": ["android.appwidget.action.APPWIDGET_UPDATE"],
      "metadata": { "android.appwidget.provider": "@xml/clock" }
    }]
  }
}
```

- **`jars`** are Java libraries, which `jni.find` finds like the classes of Android.
- **`resources`** is a directory as Android has it (`layout/`, `xml/`, `drawable/`). `getIdentifier` of `android.content.res.Resources` gives the number of a resource by its name.
- **`receivers`** are classes that Android starts by their name when a broadcast comes, whether the application runs or not. `entry` names a module, given to the build with `--entry clock=clock.ts`. Its default export gets the `android.content.Context` and the `android.content.Intent` of each broadcast, and may return a promise. It has no window.

```ts
import { jni } from "lith:ffi";

export default function draw(context: jni.JavaObject<"android.content.Context">, intent: jni.JavaObject<"android.content.Intent">): void {
  // make a RemoteViews, and give it to android.appwidget.AppWidgetManager
}
```

The class is `lith.receivers.<entry>`, in a process of its own that later broadcasts use again while Android keeps it. Android ends a receiver that takes longer than 10 seconds. Only the system can send to one, unless it has `"exported": true`, with `"permission"` for what a sender needs. A receiver for the time that the program runs needs none of this: `extend` `android.content.BroadcastReceiver` and call `registerReceiver`. `tests/jni/widget` is a widget for the home screen.

### Classes for a jar

`lith bindgen android <jar> --ffi --roots <names>` writes a class for each Java class, over the same functions, for a jar of any kind. It does not read Kotlin metadata. A program that does not use `jni` contains none of it. `tests/jni/tour.ts` is a longer example.

## `lith:ffi`: Objective-C

`objc` calls the classes of Objective-C, which are the system APIs of macOS and iOS, and makes objects, blocks and classes that they call.

```ts
import { objc } from "lith:ffi";

const NSArray = objc.find("NSArray");
const sorted = NSArray.method("sortedArrayUsingSelector:", { arguments: ["SEL"], return: "NSArray<NSString>" });
using fruit = objc.box("NSArray<NSString>", ["pear", "fig"]);
console.log(sorted(fruit, "compare:").join(" ")); // fig pear

const NSURL = objc.find("NSURL");
const createUrl = NSURL.constructorMethod("initWithString:", { arguments: ["NSString"] });
const host = NSURL.property("host", "NSString?");
using url = createUrl("https://example.org/a");
console.log(host.get(url)); // example.org

const compare = { block: ["id", "id"], return: "NSInteger" } as const;
const sortedWith = NSArray.method("sortedArrayUsingComparator:", { arguments: [compare], return: "NSArray<NSString>" });
console.log(sortedWith(fruit, (a, b) => a.as("NSString").length - b.as("NSString").length).join(" ")); // fig pear

const read = objc.find("NSString").staticMethod("stringWithContentsOfFile:encoding:error:", {
  arguments: ["NSString", "NSUInteger", "NSError**"], return: "NSString",
});
try {
  read("/no/such/file", 4);
} catch (e) {
  if (e instanceof objc.ObjcError) console.log(e.domain, e.code); // NSCocoaErrorDomain 260
}

objc.load("AVFoundation");
const status = objc.find("AVCaptureDevice").staticMethod("authorizationStatusForMediaType:", { arguments: ["NSString"], return: "NSInteger" });
console.log(typeof status(objc.constant("AVMediaTypeVideo", "NSString"))); // bigint
```

`objc.load` loads a framework by its name, or any library by its path; Foundation is always there. `find`, `method` and `property` look nothing up before the first use, so they can stand at the top of a file. `exists` of a class says whether this version of the system has it. On other systems the types are the same, and every call is an error that says there is no Objective-C runtime.

A method has the name of its selector, with every colon. Types are those of Apple's documentation, without `*`, as string literals. The types of arguments and results follow from them:

| Objective-C | TypeScript |
| --- | --- |
| `BOOL`, `bool` | `boolean` |
| `int8` to `uint32`, `float`, `double`, `CGFloat`, `NSTimeInterval` | `number` |
| `NSInteger`, `NSUInteger`, `int64`, `uint64` | `bigint`; arguments also take safe integers |
| `NSString`, `SEL` | `string` |
| `NSData` | `Uint8Array`, a copy |
| `NSNumber` | `boolean`, `number`, or `bigint` for an integer that is not a safe one |
| `NSArray<T>`, `NSSet<T>`, `NSDictionary<K, V>` | array, `Set`, `Map`, copied; without `<…>` of any objects |
| `NSError` | `objc.ObjcError` |
| `CGPoint`, `CGSize`, `CGRect`, `NSRange` | object with the fields |
| `{ struct: { value: "int64", timescale: "int32" } }` | any other struct by value, with its fields in their order |
| `{ block: ["NSData?", "NSError?"], return: "void" }` | function; with `nullable: true` also `null` |
| `NSError**` | no argument: the error is thrown |
| `{ out: "BOOL" }`, a pointer to one value | `objc.Cell`, an object with `value`, which is written |
| `pointer`, every other pointer | `bigint` address, as in the rest of `lith:ffi`; arguments also take a `Uint8Array`, which the call can fill |
| `NSURL`, `id<NSCopying>`, `id`, `Class`, `CFTypeRef` | `objc.ObjcObject`, with the names of its classes as the type argument |
| a type with `?`, such as `NSString?` | the same, or `null` |

- **Checks.** Before a method of a class is called for the first time, the declaration is compared with the signature that the runtime has for it. A wrong one is a `TypeError`, and nothing is called. The runtime knows numbers, structs, pointers and that something is an object; it does not know which class. A block is compared when it was compiled with its signature, as nearly all are. Nothing is known of the type of an `objc.constant`: a wrong one reads wrong memory.
- **Objects.** An object has the class that it was declared with, and `id`. `as("NSHTTPURLResponse")` gives it another class that it has, and `as("NSString")` the value that it stands for. A result of another class than the declared one is a `TypeError`. For a method that wants an `id`, a string, number, boolean or `Uint8Array` is made into an object; `objc.box("NSArray<NSString>", […])` makes one where the object itself is needed.
- **Inheritance.** Call an inherited method through the class of the object: `objc.find("NSMutableArray").method("count", …)`.
- **Constructors.** `constructorMethod("initWithFrame:", …)` gives a function that allocates and initializes. `nullable: true` is for one that can give `nil`. `alloc`, `retain`, `release` and the like are refused.
- **Properties.** `property` and `staticProperty` give `get` and `set`. A getter of another name, such as `isEnabled` for `enabled`, is found.
- **Errors.** A method with an `NSError**` that fails throws an `objc.ObjcError` with `domain`, `code`, `message` and `cause`. An `NSException` is an `objc.ObjcException` with its `name`. Cocoa throws one for a mistake of the program, and does not promise to work well after it.
- **Threads.** A call runs on the thread of the program, which waits for it. With `thread: "pool"` it runs on another thread and returns a promise: use that for everything that can block. With `thread: "main"` it runs on the main thread, which AppKit and UIKit need. What needs a run loop, such as a timer, belongs there too, because the thread of the program has none.
- **Release.** Objects are released with `using`, with `close`, and when they are collected. Ownership follows the names of methods, as in ARC. What came on the main thread is released there.
- **C functions of a framework** take the same types, and are written as a method without a selector; see [below](#c-functions-of-a-framework).
- **With C.** `object.pointer` is the address for a function of `dlopen`. `objc.fromPointer("id", address)` is the object at one; `{ owned: true }` is for a function with Create or Copy in its name.

### C functions of a framework

`objc.function` calls a C function with the types above: objects, blocks, structs and `NSError**` work as for a method, and so does `thread`.

```ts
const rectText = objc.function("NSStringFromRect", { arguments: ["CGRect"], return: "NSString" });
console.log(rectText({ origin: { x: 1, y: 2 }, size: { width: 3, height: 4 } })); // {{1, 2}, {3, 4}}

objc.load("Network");
const createMonitor = objc.function("nw_path_monitor_create", { arguments: [], return: "id", owned: true });
using monitor = createMonitor(); // released at the end
```

- **Nothing checks the signature.** The runtime knows nothing of C functions, so a wrong declaration breaks the program, as with `dlopen`.
- **The name** is looked up in everything that is loaded, when the function is called first. A name that is not there is an error.
- **Who releases the result.** `owned: true` says that the caller gets a reference, which is released with the object. That is so for functions of Core Foundation with Create or Copy in their name, and for those that the header marks with `RETURNS_RETAINED`. Without it such a result is never freed; with it on any other function an object is released too early, and the program crashes. The name of the function decides nothing here.
- **What cannot be called:** functions with a variable number of arguments, such as `NSLog`, and functions that take over a reference to an argument (`CF_CONSUMED`, `NS_CONSUMED`), because it would be released twice.
- **`CFErrorRef *`** is no `NSError**`: that error belongs to the caller. Give a `pointer` to eight bytes, and read them with `objc.fromPointer(…, { owned: true })`.

### Objective-C calls the program

A function can be given for every block. `objc.protocol(…).implement` makes an object with functions for the methods of a protocol, such as a delegate. `extend` makes a class that extends another one; each function gets the object first. `superMethod` calls a method as the parent has it:

```ts
const NSNumberFormatter = objc.find("NSNumberFormatter");
const format = { arguments: ["NSNumber"], return: "NSString?" } as const;
const superFormat = NSNumberFormatter.superMethod("stringFromNumber:", format);
using Loud = NSNumberFormatter.extend({
  methods: { "stringFromNumber:": { ...format, call(self, n) { return `${superFormat(self, n)}!`; } } },
});
using loud = Loud.constructorMethod("init", { arguments: [] })();
console.log(NSNumberFormatter.method("stringFromNumber:", format)(loud, 42)); // 42!

using delegate = objc.protocol("NSXMLParserDelegate").implement({
  "parser:foundCharacters:": {
    arguments: ["NSXMLParser", "NSString"], return: "void",
    call(_parser, text) {
      console.log(text); // hello
    },
  },
});
const NSXMLParser = objc.find("NSXMLParser");
using parser = NSXMLParser.constructorMethod("initWithData:", { arguments: ["NSData"] })(new TextEncoder().encode("<a>hello</a>"));
NSXMLParser.property("delegate", "id<NSXMLParserDelegate>?").set(parser, delegate);
NSXMLParser.method("parse", { arguments: [], return: "BOOL" })(parser);
```

- **On which thread.** A function always runs on the thread of the program. When it is called there, inside a call of the program, it runs at once. Any other thread, such as one of a dispatch queue, waits for the program to get to it.
- **How long.** Such a thread waits 5 seconds, or as long as `timeout` beside `call` or in the type of the block says. Then it gets the value of `otherwise`, else zero, which is `false` or `nil`, and a warning is printed. This is also what ends the wait when the program is itself inside a call that waits for that thread; give that call `thread: "pool"`. A `void` function with `timeout: 0` does not hold up its caller at all.
- **Errors.** No exception passes through the frames of the system. An error that a function throws comes out of the call that the program is inside of, as the same object, and Objective-C goes on with `otherwise`, else with zero. On another thread there is no such call, and the error is an uncaught one. A function for a method with an `NSError**` gives the error to its caller instead: throw `new objc.ObjcError("org.example", 1, "no disk")`.
- **Checks.** The functions are compared with the protocol or the class as methods are. `implement` refuses a method that the protocol does not have, and an object without one that is required. It needs a protocol that a loaded library uses. For one that is not known, extend `NSObject` with functions for the methods: new methods of a class are not compared with anything.
- **How long they live.** Most delegates are not held by what calls them: keep the object as long as it is needed. Its functions live until `close` or `using`, or until nobody uses the object any more. They do not keep the program running; `ref()` does, until `unref()` or `close`. A function that is given for a block lives as long as somebody holds the block, and the program runs until then, as it does for a timer. `objc.block(type, call)` makes a block without that, and its `close` ends a cycle between a block and what holds it.
- **After `close`** a caller gets zero, and a warning is printed.
- **A class stays** until the program ends, so make it once and not for each object. `name` in `extend` gives it a name by which the system can find it, and `protocols` what it conforms to.

`lith bindgen objc <framework> --ffi --roots <names>` writes a class for each class, functions for each protocol, and a function for each C function that is named, over the same functions; it needs the SDK. A program that does not use `objc` contains none of it. `tests/objc/tour.ts` is a longer example. For Swift APIs that are not visible to Objective-C there is [`lith bindgen swift`](#swift-interfaces). What cannot be called are methods with vectors, unions or a variable number of arguments.

## `lith:ffi`: Windows Runtime

`winrt` calls the classes of the Windows Runtime, which are the newer system APIs of Windows, and makes delegates and objects that they call. The older ones have [COM](#lithffi-com).

```ts
import { winrt } from "lith:ffi";

const Uri = winrt.find("Windows.Foundation.Uri");
const createUri = Uri.constructorMethod({ arguments: ["String"] });
const host = Uri.property("Host", "String");
const combine = Uri.method("CombineUri", { arguments: ["String"], return: "Windows.Foundation.Uri" });
using base = createUri("https://example.org/a/b");
console.log(host.get(base), combine(base, "../c").toString()); // example.org https://example.org/c

const parse = winrt.find("Windows.Data.Json.JsonArray").staticMethod("Parse", { arguments: ["String"], return: "Windows.Data.Json.JsonArray" });
console.log(parse("[1, 2]").as("IIterable<Windows.Data.Json.IJsonValue>").length); // 2
try {
  parse("[1,");
} catch (e) {
  if (e instanceof winrt.WinrtError) console.log(e.hresult.toString(16)); // 83750007
}

const PropertySet = winrt.find("Windows.Foundation.Collections.PropertySet");
const insert = PropertySet.method("Insert", { arguments: ["String", "Object?"], return: "Boolean" });
const onChange = PropertySet.event("MapChanged", "MapChangedEventHandler<String, Object>");
const changedKey = winrt.find("IMapChangedEventArgs<String>").property("Key", "String");
using settings = PropertySet.constructorMethod({ arguments: [] })();
{
  using _subscription = onChange(settings, (_sender, change) => {
    console.log(changedKey.get(change)); // city
  });
  insert(settings, "city", "London");
}

const ThreadPool = winrt.find("Windows.System.Threading.ThreadPool");
const WorkItem = { delegate: "Windows.System.Threading.WorkItemHandler", arguments: ["IAsyncAction"] } as const;
const run = ThreadPool.staticMethod("RunAsync", { arguments: [WorkItem], return: "IAsyncAction" });
await run(() => {
  console.log("called by another thread"); // called by another thread
}, { signal: AbortSignal.timeout(10_000) });
```

`find`, `method`, `property` and `event` look nothing up before the first use, so they can stand at the top of a file. `exists` of a class says whether this version of Windows has it. On other systems the types are the same, and every call is an error that says there is no Windows Runtime.

Types have the names of Microsoft's documentation, as string literals. Those of an application are written in full; what every API uses has its short name, such as `IVectorView<String>` and `TypedEventHandler<…>`. The types of arguments and results follow from them:

| Windows Runtime | TypeScript |
| --- | --- |
| `Boolean` | `boolean` |
| `Int8` to `UInt32`, `Single`, `Double` | `number` |
| `Int64`, `UInt64` | `bigint`; arguments also take safe integers |
| `String`, `Char16`, `Guid` | `string` |
| `"enum Windows.System.Power.BatteryStatus"` | `number` |
| `DateTime`, `TimeSpan` | `Date`, and a number of milliseconds |
| `Point`, `Size`, `Rect` | object with the fields |
| `{ struct: "Windows.UI.Color", fields: { A: "UInt8", … } }` | any other struct, with its fields in their order |
| `IReference<Int32>` | `number \| null` |
| `UInt8[]`, `String[]` | `Uint8Array`, array |
| `IVectorView<T>`, `IIterable<T>`, `IMapView<K, V>` | array, array, `Map`, copied |
| `IVector<T>`, `IMap<K, V>` | as arguments also array and `Map`; a result is the object, and `as("IVectorView<T>")` copies it |
| `IAsyncAction`, `IAsyncOperation<T>`, and both with progress | as a result a promise |
| `{ delegate: "Full.Name", arguments: […], return: … }`, `TypedEventHandler<…>`, `EventHandler<…>` | function; with `nullable: true` also `null` |
| `{ out: "Int32" }` | `winrt.Cell`, an object with `value`, which is written |
| a class or an interface, `Object` | `winrt.WinrtObject`, with its name as the type argument |
| a type with `?`, such as `Object?` | the same, or `null` |

- **Checks.** Windows describes its types in files that come with it. Before a method is called for the first time, the declaration is compared with them, and so are structs, delegates and the functions of `implement`. A wrong one is a `TypeError`, and nothing is called. The comparison also finds the interface of a method, its entry and the identifiers of generic interfaces, so none of them is written down. Classes of other libraries than Windows itself are not found.
- **Null.** The metadata does not say what can be null. A null where the type has no `?` is a `TypeError`.
- **Objects.** An object has the class that it was declared with. `as("Windows.Foundation.IClosable")` gives it another class or interface that it has, or a `TypeError`. `as("Int32")` gives the value of an object that stands for one, and `winrt.box("Int32", 5)` makes such an object. For an `Object`, a string or boolean is boxed.
- **Operations.** The function takes `{ signal, progress }` as one more argument. When the signal is aborted, the operation is cancelled and the promise rejects with the reason.
- **Events.** `event` and `staticEvent` give a function that adds a handler and returns a subscription, which ends with `using` or `close`. The program keeps running while it has one, unless its `unref()` is called.
- **Errors.** A failed call throws a `winrt.WinrtError` with `hresult` and the message that Windows has for it.
- **Threads.** A call runs on the thread of the program, which is in the multithreaded apartment, and waits. With `thread: "pool"` it runs on another thread and returns a promise: use that for everything that can block. With `thread: "main"` it runs on a thread with a message loop, in a single-threaded apartment, which pickers and other parts of the user interface need. An object that belongs to one apartment is refused in the other, and `object.as(type, { thread: "main" })` asks it there; most belong to none.
- **Release.** Objects are released with `using`, with `close`, and when they are collected, each in its apartment. `close` does not call the `Close` of `IClosable`. A closed object is a `TypeError`.

### Windows calls the program

A function can be given for every delegate. `winrt.find("IIterable<String>").implement({ … })` makes an object with functions for the methods of an interface, by their names in the metadata: a property is `get_Current` and `put_Current`. A method without a function answers that it is not implemented. `winrt.delegate(type, call)` makes a delegate that can be closed.

- **On which thread.** A function always runs on the thread of the program. When it is called there, inside a call of the program, it runs at once. Any other thread waits for the program to get to it.
- **How long.** Such a thread waits 5 seconds, or as long as `timeout` beside `arguments` says. Then it gets the value of `otherwise`, else the error `RPC_E_TIMEOUT`, and a warning is printed. This also ends the wait when the program is itself inside a call that waits for that thread; give that call `thread: "pool"`. A `void` function with `timeout: 0` does not hold up its caller at all.
- **Errors.** What a function throws goes to its caller as an HRESULT. When the call of the program, or the operation that it waits for, fails with that, the error is the same object that was thrown; throw a `winrt.WinrtError` to choose the HRESULT. Windows drops what the handler of an event returns, so an error there comes out of the call that the program is inside of, or is an uncaught one. The same goes for a method of COM that returns no HRESULT.
- **How long they live.** A function that is given for a delegate lives as long as Windows holds it, and the program runs until then. The functions of `implement` live until `close` or `using`, or until nobody uses the object any more. They do not keep the program running; `ref()` does, until `unref()` or `close`.
- **After `close`** a caller that Windows still has gets the error `RPC_E_DISCONNECTED`.

`lith bindgen winmd <files> --ffi --roots <names>` writes a class for each class, over the same functions; `--main <name>` is for one that belongs to the thread with a message loop. The metadata of Windows is in `System32\WinMetadata`. `tests/winrt/tour.ts` is a longer example. A program that does not use `winrt` or `wincom` contains none of it. Not possible are classes that extend one of Windows, as XAML needs, and methods with more than eight words of arguments on the stack.

## `lith:ffi`: COM

`wincom` calls the older system APIs of Windows, which have no description that a program could ask. An interface is its identifier, and a method is its number in the table of the interface. Objects, threads, functions for Windows and their lives are as for `winrt`.

```ts
import { wincom } from "lith:ffi";

const IPersist = wincom.find("0000010c-0000-0000-c000-000000000046", { name: "IPersist" });
const IPersistFile = wincom.find("0000010b-0000-0000-c000-000000000046", { name: "IPersistFile", extends: IPersist });
const IShellLink = wincom.find("000214f9-0000-0000-c000-000000000046", { name: "IShellLinkW" });
const getClassId = IPersist.method(3, { arguments: [], return: "Guid" });
const load = IPersistFile.method(5, { arguments: ["PCWSTR", "DWORD"], return: "void" });
const getHotkey = IShellLink.method(12, { arguments: [], return: "WORD" });
const setHotkey = IShellLink.method(13, { arguments: ["WORD"], return: "void" });

using link = wincom.create("00021401-0000-0000-c000-000000000046", IShellLink, { context: "inproc" });
setHotkey(link, 0x0641);
console.log(getHotkey(link)); // 1601
using file = link.as(IPersistFile);
console.log(getClassId(file)); // 00021401-0000-0000-c000-000000000046
try {
  load(file, "C:\\no\\such\\file.lnk", 0);
} catch (e) {
  if (e instanceof wincom.WincomError) console.log(e.hresult.toString(16)); // 80070003
}
```

**Nothing here can be checked.** The numbers and types are yours: a wrong entry calls another method, and a wrong type reads or writes memory that is not meant, which can end the program or corrupt it. Take them from the headers of the SDK, where the order of the methods counts and not that of the documentation, or better, let `lith bindgen winmd Windows.Win32.winmd --ffi` write them from Microsoft's metadata.

- **Entries** count from `IUnknown`, which has 0 to 2, through every interface that is extended. So the first method of `IPersistFile` is 4, after the one of `IPersist`. `extends` lets a method of `IPersist` take an `IPersistFile`.
- **Results.** Nearly every method returns an `HRESULT`. A failure is thrown, and `return` is the value that the last argument of C, an `[out, retval]` pointer, leads to, or `"void"`. With `hresult: false` the method itself returns `return`, such as `"ULONG"`, `"BOOL"` or `"void"`, or an `"HRESULT"` whose different successes matter.
- **Types.** Besides those of `winrt` there are `BYTE`, `WORD`, `DWORD`, `UINT`, `ULONG`, `INT`, `LONG`, `LONGLONG`, `ULONGLONG`, `BOOL`, `HRESULT`, `HWND` and `pointer` (a `bigint`; arguments also take a `Uint8Array`), `REFIID`, `REFCLSID`, `REFGUID`, `IUnknown`, and an interface that `find` gave, which as `.orNull` can be null. A struct is `{ struct: "NAME", fields: { … } }`, and `{ in: type }` and `{ out: type }` are pointers to one value.
- **Strings.** `PCWSTR` and `BSTR` are strings. A `PWSTR` or `BSTR` that the method gives is copied and freed. Where the caller gives the room, use `{ out: "UInt16[]", size: 1 }`: `size` is the index of the argument that has the length. `{ in: "UInt8[]", size: 1 }` is an array with its length beside it.
- **Variants.** `VARIANT`, `PROPVARIANT` and `REFPROPVARIANT` take and give `null`, booleans, numbers, strings and objects. `wincom.variant("UInt32", 5)` says which number is meant. Arrays in them are not supported, and neither are calls by name through `IDispatch`.
- **Classes.** `context` says where the object may live. With `thread: "main"` it is made on the thread with a message loop, and so must its methods be called; dialogs need this.
- **For Windows.** `implement` takes the entry of each function beside its types, and an entry without one answers `E_NOTIMPL`. The object answers for its interface, for those that it extends and for `IUnknown`, and is free of apartments.
- **With C.** `object.pointer` is the address for a function of `dlopen`, and `object.as(IStream).pointer` that of one interface. `wincom.fromPointer(IStream, address, { owned: true })` is the object that such a function gave.

`lith bindgen winmd Windows.Win32.winmd --ffi` takes interfaces, and classes as `--roots ShellLink=IShellLinkW`. `--implement IStream` writes a function that makes an object with an interface. The file is in the NuGet package Microsoft.Windows.SDK.Win32Metadata.

`tests/winrt/wincom.ts` makes and reads a shortcut, gives the shell a stream in TypeScript and sets up a dialog.

## `lith:ffi`: Node-API addons

```ts
import { dlopen } from "lith:ffi";

interface Addon { xxh32(input: string | Uint8Array, seed?: number): number }
const addon = dlopen<Addon>("./node_modules/@node-rs/xxhash-linux-x64-gnu/xxhash.linux-x64-gnu.node");
console.log(addon.xxh32("hello"));
```

`dlopen<T>(path)` needs a concrete type argument; otherwise the compiler reports `LITH-FFI-002`. The program writes the addon's export interface. Only programs that do this carry the Node-API layer.

- Node-API versions 1 to 10 load.
- Only the native `.node` file is used. An npm package's JavaScript wrapper cannot be imported, because Typelith compiles TypeScript only (`TSS1089`). Write the parts you need of the wrapper in TypeScript.
- The path is resolved against the working directory at run time. A dependency cannot locate a `.node` file relative to itself.
- Supported in types: scalars, unions such as `string | null`, arrays, objects, functions, construct signatures, `Promise`, `Uint8Array` (also for `Buffer`) and `Error`. `unknown`, `{}`, index signatures and other classes are rejected.
- Arrays are copied across the boundary. An addon that appends to an array you passed does not change yours.
- There are no symbols and `napi_create_typedarray` creates `Uint8Array` only, so some addons do not load or work.

## Native modules in Rust

### In your own project

A project can build the runtime of its programs itself, with its own Rust code and crates in it. It is an ordinary Cargo project with one dependency, [`typelith`](https://crates.io/crates/typelith), which is the whole runtime; its library is called `lith`. Nothing of this repository is needed. Most projects have no use for it; `lith init --rust` sets it up for those that do:

```sh
lith init my-app --rust    # a new project, or the project in that directory
cd my-app
cargo build --release      # repeat after every change to the Rust code
```

The first build compiles the runtime, which takes minutes; after a change of your own code it takes seconds. You run `cargo build` yourself. To set the project up by hand, follow the same steps.

- Run `cargo init --lib` if there is no `Cargo.toml`. Include `"staticlib"` in the `crate-type` list under `[lib]` and use `cargo add` to add the version of `typelith` that matches your toolchain.
- Set `lith.lib` in `package.json` to the path of the archive and add `/target/` to `.gitignore`.
- Copy `liblith.toml` of the crate `typelith` to `.cargo/config.toml`, and its `rust-toolchain.toml` beside `Cargo.toml`. They hold the processors that programs are built for and the version of Rust that the runtime needs.

Use `--dry-run` to preview the changes. To apply changes to existing files, pass `--yes`. Without it, `lith init --rust` lists those files and exits with code 1. After a toolchain update, run the command again to update the dependency on `typelith`.

Until 0.1.0 is released the versions of `typelith` are those of `main`, which Cargo takes only when the requirement names one, as here.

```toml
[package]
name = "greeter"
version = "0.1.0"
edition = "2021"

[lib]
crate-type = ["staticlib"]

[dependencies]
typelith = "0.1.0-main"                                     # a runtime for command line programs
# typelith = { version = "0.1.0-main", features = ["lapis"] }  # with Lapis UI
```

```rust
lith::native_module!(name = "greeter", owner = "my-app");

#[lith::export]
pub fn greet(name: String) -> String {
    format!("hello {name}")
}

#[lith::export]
pub async fn double(n: f64) -> lith::Result<f64> {
    Ok(n * 2.0)
}

#[lith::class]
#[repr(C)]
pub struct Counter {
    n: f64,
}

#[lith::methods]
impl Counter {
    #[lith(constructor)]
    pub fn new(start: f64) -> Counter {
        Counter { n: start }
    }
    pub fn add(&mut self, by: f64) -> f64 {
        self.n += by;
        self.n
    }
}
```

`cargo build --release` writes `target/release/libgreeter.a`, which takes the place of the runtime of the toolchain. The project named by `owner` imports the module; the compiler writes the declarations:

```json
{ "name": "my-app", "type": "module", "lith": { "lib": "../greeter/target/release/libgreeter.a" } }
```

```ts
import { Counter, double, greet } from "lith:native:greeter";

console.log(greet("world"), await double(21), new Counter(40).add(2));
```

- `--lib <archive>` on the command line takes the place of `lib`. `${triple}` in a path is the Rust target.
- Add crates with `cargo add`. Further modules are crates of their own that depend on `typelith` too: depend on them and name each with `pub use`. Cargo compiles all of it together, so there is one Rust standard library, one Tokio and one copy of each crate.
- A program contains only what it uses of the archive.
- The archive has to have the ABI of the toolchain. Another one is refused with both versions named: build it again with the version of `typelith` that belongs to the toolchain.
- A system library is named with `lith::manifest!(r#"{"k":"link","os":"linux","lib":"asound"}"#)`; `lith` does not see what a build script passes to Cargo.
- An archive says nothing of the licences in it. Put them beside it as `LICENSES-<name>.txt`, in the [format](licenses.md#format) of the list; a release build warns when there is no such file.
- `lith dev` reads the archive when it starts, and says when it has changed: start it again then.

#### Tokio

The code runs in the Tokio of the runtime. Use `tokio::spawn`, timers and sockets in an `async` export; `cargo add tokio` with the features you call.

If an earlier `lith init --rust` created `third_party/tokio`, remove the `[patch.crates-io.tokio]` table and its comment from the workspace's `Cargo.toml`, along with any `"third_party/tokio"` entry in `workspace.exclude`. Delete the folder and run `cargo build --release` in the module.

### In this repository

A capability crate declares a module and exports safe Rust in the same way:

```rust
lith::native_module!(name = "db_sqlite", owner = "@typelith/db");

#[lith::class]
pub struct Database { /* ... */ }

#[lith::export]
pub fn sqlite_detail(/* ... */) -> lith::Result<Detail> { /* ... */ }

lith::manifest!(r#"{"k":"link","os":"macos","lib":"sqlite3"}"#);
```

- The macros write rows into a manifest section of the compiled archive: entries, classes, records and link requirements.
- The compiler reads these rows and generates the TypeScript declarations of `lith:native:<name>`. There is no hand-written binding file.
- Only the `owner` package may import the module (`TSS1038` otherwise).
- A module that is imported selects the runtime shard that holds it. See [native toolchain](native-toolchain.md).
- A capability crate uses the `lith` crate and can forbid `unsafe` code; see [unsafe boundary](../architecture/runtime.md#the-unsafe-boundary).
- The collector traces the direct fields of a `#[lith::class]`, not containers nested in a field or closure captures: a cycle through those leaks.

### In C

A module around a C library can have its entries in C, without a layer of Rust between the two. `crates/lith-quickjs` is the example. The C file includes `lith.h` and declares each entry where it defines it:

```c
#define LITH_MODULE lithapp_quickjs_
#include "lith.h"

LITH_FAST(number, depth, (number, engine)) { return engines[(int)engine].depth; }
LITH_EXPORT(string, name, (number, engine)) { return make_string(isolate, engines[(int)engine].name); }
```

- A `LITH_FAST` entry must not allocate managed memory, throw, or call TypeScript. It costs what a C call costs. A `LITH_EXPORT` entry may do all of it and has `isolate`.
- `lith.h` is written by `crates/lith-abi/build.rs` from the layouts and the signatures in `lith-abi`, so it cannot differ from what Rust sees. A crate that depends on `lith-abi` finds it in the directory `DEP_LITH_ABI_INCLUDE`.
- The build script compiles the file once more with `LITH_MANIFEST` defined. The preprocessor then writes the rows of the manifest instead of the functions, and `crates/lith-abi/native_rows.rs` reads them. So the C text is the only place where an entry is declared; the TypeScript declarations are generated from the manifest, as for a module in Rust.


## `lith bindgen`

`lith bindgen` projects native declarations into typed TypeScript and the native glue that goes with it.

| Source | Command |
| --- | --- |
| C headers (through Clang's JSON AST) | `lith bindgen c <header> --library <lib> --platform <os>` |
| Swift interfaces | `lith bindgen swift <interface> --platform ios\|macos` (Swift with classes of Objective-C, and classes over `objc`; see [below](#swift-interfaces)) |
| Objective-C headers of a framework | `lith bindgen objc <framework\|header> --ffi` |
| D-Bus introspection XML | `lith bindgen dbus <xml>` (classes over `dbus` of `lith:ffi`) |
| JVM class files, with Kotlin metadata | `lith bindgen android <jar\|aar\|class>`; with `--ffi` for any jar, over `jni` |
| Windows metadata | `lith bindgen winmd <winmd> --ffi` for classes and interfaces, over `winrt` and `wincom`; without `--ffi` for functions of DLLs and structs |
| A prepared declaration IR | `lith bindgen ir <json>` |

All take `--roots <names>`: only the closure reachable from the roots is generated. Declarations that cannot be projected are listed one by one. `lith bindgen --help` documents every option, including `--members` to narrow large classes, `--weave` for abstract Android classes, `--listener` for a pair of Android methods where one takes back the callback object the other was given, and `--package` for a package layout.

The generated binding uses a typed constant for facts from the declarations, such as JVM classes and frameworks, and the compiler reads library names from calls to `new DynamicLibrary(...)`. Put Android permissions, components and queries in `package.json` under `lith.android` for each entry of `exports` that needs them (use `.` for the program entry of an application without `exports`). The text Apple shows when asking for a permission belongs in the application’s own `lapis.app.json`, under `permissions`.

```json
{
  "lith": {
    "android": {
      ".": { "permissions": ["android.permission.POST_NOTIFICATIONS"] },
      "./alarm": { "permissions": ["android.permission.POST_NOTIFICATIONS", "android.permission.SCHEDULE_EXACT_ALARM"] }
    }
  }
}
```

`lith build --requirements <file>` combines the needs of the modules the program reaches, including the entries selected for the target. The constant is for generated code only and does not appear in the program. Use `--kind foreground`, `--kind ui` or `--kind gpu` to keep a background task from calling the binding. Use `--jvm-class` for a class the Java implementation needs outside its projected API.

For a package with several Swift modules, `--package --name power.gen.ts` writes `src/gen/power.gen.ts`. Give each module its own file name. Paths to the generated glue and any `--swift-source` files in a binding are relative to that TypeScript file.

Output:

```text
<out>/<platform>.gen.ts      typed API and build requirements
<out>/runtime/               codec and transport, when not using @typelith/bindgen-runtime
<native dir>/                Swift classes, JNI tables or WinRT tables, as the source needs
```

- The output is for checking in. Regenerate it when the SDK or the roots change.
- What is written for Android without `--ffi`, for WinRT and from IR encodes calls with a little-endian binary codec, and they go through a `Transport`. Large bytes travel beside the message without copying.
- Generated code and the runtime files are MIT licensed. See [licences](licenses.md).
- An output directory uses `@typelith/bindgen-runtime` when its package depends on it, else it gets its own copy; `--shared-runtime` and `--vendor-runtime` force either.

`packages/bindgen-runtime` holds the codec and transport. `crates/lith-bindgen-conformance` checks that both sides agree.

### Swift interfaces

Some frameworks have an interface for Swift alone: StoreKit 2, CryptoKit, TipKit. Objective-C cannot call them, so `lith bindgen swift` writes two files: `<Module>.gen.swift` with classes of Objective-C over the Swift types, and a `.gen.ts` that calls those through [`objc`](#lithffi-objective-c). `lith build` compiles the Swift file with the `swiftc` of the machine and links it. There is no runtime, and a program that does not import the module has nothing of it.

| Swift | TypeScript |
| --- | --- |
| A class, an actor, a struct with methods | A class; `close()` or `using` releases it |
| A struct of values | A plain object |
| `enum` | `{ kind: "success", … }`, with what the case carries as `_0`, `_1` or by its label. Its members are functions: `Result_isFinal(value)` |
| `Optional` | `null` |
| `Date`, `Decimal`, `URL`, `UUID` | Seconds since 1970, and text for the others |
| `async`, and what belongs to the main actor | A promise. The main queue has to run, as it does in every `lith` program |
| `AsyncSequence`, `AsyncStream` | An async iterable. `close()` ends it, and a `next()` that waits fails with code 3072 of `NSCocoaErrorDomain` |
| A closure | A function, which is called on the thread of the program. Swift does not wait for it, unless the closure does not escape |
| `throws` | An `objc.ObjcError` with the domain and the code that Swift gives the error. `cause` is an error inside it. For a type of errors among the roots, `<Type>_from(error)` gives its value |

- A property or a method with a name that every object has, such as `type` or `close`, ends in `_`.
- A call that is newer than the oldest macOS or iOS a program runs on checks the system first, and throws an error that says what it needs.
- The names of the classes have a hash of the Swift file, so several packages can each have a part of one module.
- The interface of a framework is in the SDK: `<Framework>.framework/Modules/<Framework>.swiftmodule/*.swiftinterface`. For Swift of your own, add `--swift-source <file>`.

Platform differences and what each generator covers are in [platforms](../platforms/overview.md) and [Apple platforms](../platforms/apple.md).
