# FFI and bindgen

This document describes the three ways a program reaches native code: `lith:ffi` for C libraries, Node-API addons, and native modules in Rust with `lith bindgen` for platform APIs. It is for people who bind native code.

| Way | Use for | Checked at compile time |
| --- | --- | --- |
| `lith:ffi` with a definitions table | An existing C library | Signature shape only |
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

A native module is a crate that depends on [`typelith`](https://crates.io/crates/typelith), whose library is called `lith`. Nothing of this repository is needed. Most projects have no use for one; `lith init --rust` adds one to those that do:

```sh
lith init my-app --rust    # a new project with a module, or the module for the project in that directory
cargo build --release      # in it, and after every change of the Rust code
```

It works once, and leaves Cargo to you. `lith` never runs `cargo build` and never changes `Cargo.toml` afterwards. What it does is this, and by hand it is the same:

- `cargo init --lib` when there is no `Cargo.toml`, `crate-type = ["staticlib"]`, and `cargo add` with the version of `typelith` that belongs to the toolchain,
- the path of the archive in `"lith": { "lib" }` of `package.json`, and `/target/` in `.gitignore`,
- a [Tokio that uses the threads of the program](#tokio), if nothing else in the project decides on Tokio.

`--dry-run` only says what it would do. Files that are there already are changed only with `--yes`, and only by added lines; without it the command names them and ends with exit code 1. Run it again after an update of the toolchain: it renews the version of `typelith` and its own copy of Tokio.

Until 0.1.0 is released the versions of `typelith` are those of `main`, which Cargo takes only when the requirement names one, as here.

```toml
[package]
name = "greeter"
version = "0.1.0"
edition = "2021"

[lib]
crate-type = ["staticlib"]

[dependencies]
typelith = "0.1.0-main"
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

`cargo build --release` writes `target/release/libgreeter.a`. The project named by `owner` links it and imports the module; the compiler writes the declarations:

```json
{ "name": "my-app", "type": "module", "lith": { "lib": "../greeter/target/release/libgreeter.a" } }
```

```ts
import { Counter, double, greet } from "lith:native:greeter";

console.log(greet("world"), await double(21), new Counter(40).add(2));
```

- `lib` takes a path or a list, for several modules. `--lib <archive>` on the command line, which may repeat, takes its place. `${triple}` in a path is the Rust target.
- The module is linked beside the runtime of the toolchain, so Lapis UI, databases and everything else work with it. A program that does not import it does not contain it.
- An archive has its own copy of everything it depends on, the Rust standard library included. Its symbols are private, so two modules may contain different versions of the same crate or C library. Rust 1.88 or newer builds it.
- For the same reason modules share no Rust statics. Strings, bytes, plain objects and functions pass from one module to another; a `#[lith::class]` is known to its own module only.
- The archive has to have the ABI of the toolchain. Another one is refused with both versions named: build it again with the version of `typelith` that belongs to the toolchain.
- A system library is named with `lith::manifest!(r#"{"k":"link","os":"linux","lib":"asound"}"#)`; `lith` does not see what a build script passes to Cargo.
- An archive says nothing of the licences in it. Put them beside it as `LICENSES-<name>.txt`, in the [format](licenses.md#format) of the list; a release build warns when there is no such file.
- `lith dev` reads the archive when it starts. After `cargo build`, start it again.
- An Android program has its runtime in one archive, beside which no module can be linked.

#### Tokio

A module has a Tokio of its own, because it is compiled apart from the runtime. The one of crates.io works: when the first `async` function is called it starts two threads and its own reactor beside those of the program, and `lith build` says so once for each new archive.

With a small patch that Tokio starts none. Its tasks, timers, sockets and blocking jobs run on the threads of the one runtime in the program, for every module and every crate in it (`tokio::spawn`, `spawn_blocking`, `block_in_place`, hyper, quinn and so on need no change). `lith init --rust` takes the crate as Cargo has it from crates.io, applies `share/lith/tokio-<version>.patch` of the toolchain, and writes the result to `third_party/tokio` in the root of the Cargo workspace, with this in its `Cargo.toml`:

```toml
[patch.crates-io.tokio]
path = "third_party/tokio"
```

- Commit the folder. A clone and a build server then need neither `lith init` nor the network for it. `typelith.json` in it says what it is made of; a copy that you changed is not written over.
- The patch fits one version of Tokio. If `Cargo.lock` had a newer one, if a dependency pins another (`tokio = "=1.50"`), or if the project patches Tokio itself, that stays, the command ends with `Skipped` and the reason, and the module uses its own threads.
- To go back, delete the folder and the entry.
- Without the patch nothing else is different. A task that is woken from another task costs about 2 µs more with it, since it passes through the queue of the program.
- `Builder::new_multi_thread` makes a runtime without threads only after the first `async` function of the module was called, or `lith::spawn`. `new_current_thread` is never changed. Settings of threads (`worker_threads`, `on_thread_start`, `thread_name`) have no effect on a runtime that has none.
- On Windows a module has one thread for its reactor even so. That part is type checked for Windows and has not run there yet.
- A QUIC endpoint with several paths, such as that of iroh 1.7, may need up to three seconds for `close()` when one of the paths is dead: it waits for an answer that does not come. Under load we have seen this only with the patch. Do not wait for it where a user does.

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

A package can list per-module requirements in `lith-native.json` (version 1): `platform`, `kind` and `requires`, such as Android permissions, frameworks, import libraries or Swift sources. Requirements of the reached modules are written by `lith build --requirements <file>`.

## `lith bindgen`

`lith bindgen` projects native declarations into typed TypeScript and the native glue that goes with it.

| Source | Command |
| --- | --- |
| C headers (through Clang's JSON AST) | `lith bindgen c <header> --library <lib> --platform <os>` |
| Swift interfaces | `lith bindgen swift <interface> --platform ios\|macos` |
| D-Bus introspection XML | `lith bindgen dbus <xml>` |
| JVM class files, with Kotlin metadata | `lith bindgen android <jar\|aar\|class>` |
| Windows metadata | `lith bindgen winmd <winmd>` |
| A prepared declaration IR | `lith bindgen ir <json>` |

All take `--roots <names>`: only the closure reachable from the roots is generated. Declarations that cannot be projected are listed one by one. `lith bindgen --help` documents every option, including `--members` to narrow large classes, `--implement` for delegates, `--weave` for abstract Android classes, `--listener` for a pair of Android methods where one takes back the callback object the other was given, and `--package` for a package layout.

For a package with several Swift modules, `--package --name power.gen.ts` writes `src/gen/power.gen.ts` and records that path in `lith-native.json`. Give each module its own file name.

Use `--import UniformTypeIdentifiers=types.swiftinterface` to read types from another framework and link it. Use `--reexport _LocationEssentials=types.swiftinterface` when the main module re-exports those types under its own name. Both options can be repeated. The interfaces must have distinct top-level type names.

Output:

```text
<out>/<platform>.gen.ts      typed API
<out>/lith-native.json       native requirements by module
<out>/runtime/               codec and transport, when not using @typelith/bindgen-runtime
<native dir>/                Swift entries, JNI tables, D-Bus or WinRT tables, as the source needs
```

- The output is for checking in. Regenerate it when the SDK or the roots change.
- Calls are encoded with a little-endian binary codec and go through a `Transport`. Large bytes travel beside the message without copying.
- Generated code and the runtime files are MIT licensed. See [licences](licenses.md).
- An output directory uses `@typelith/bindgen-runtime` when its package depends on it, else it gets its own copy; `--shared-runtime` and `--vendor-runtime` force either.

`packages/bindgen-runtime` holds the codec and transport. `crates/lith-bindgen-conformance` checks that both sides agree.

Platform differences and what each generator covers are in [platforms](../platforms/overview.md) and [Apple platforms](../platforms/apple.md).
