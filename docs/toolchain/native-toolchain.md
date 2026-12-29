# Native toolchain

This document describes the files `lith` needs to compile and link a program: the prefix, the runtime shards, their manifest and cross compilation. It is for people who install, package or change the toolchain.

## The prefix

`lith` reads everything it needs from one directory tree. It holds no path into a source checkout, and a build never uses the network: only `lith toolchain` downloads.

```text
<prefix>/
  bin/lith                         compiler: type checker, front end, back end, driver, Intl data generator
  bin/clang, ld.lld | ld64.lld     compiler driver and linker
  lib/<libLLVM>                    LLVM shared library
  lib/lith/std/                    standard library sources and declarations
  lib/lith/tsconfig/               base tsconfig that generated projects extend
  lib/lith/compiler/               compiler sources used to build macro workers
  lib/lith/llvm/                   the toolchain's LLVM bindings
  share/lith/runtime.tar           crates of the runtime, for building the next compiler (self-hosting.md)
  lib/lith/<rust triple>/          runtime for one target
      manifest.json, abi-manifest.json
      shards/<key>.a, <key>.symbols.bin
      lithalloc.o
      licenses.json
      inspect-std/                 standard library for inspector sessions
```

The executable uses `LITH_HOME` if set, else the parent of the directory that holds its real path. The prefix must contain `lib/lith/std`. A copy that follows symbolic links (`cp -RL`) works anywhere. The files of a prefix are only read; `lith` writes to its cache and to the project's `.lith/`.

| Variable | Effect |
| --- | --- |
| `LITH_HOME` | Prefix to use |
| `LITH_LIBLLVM` | Another LLVM library |
| `LITH_CACHE_DIR` | Cache root |

In a checkout, `node tools/lith-native.mjs prefix` assembles the prefix under `out/toolchain/<triple>/`; see [self-hosting](self-hosting.md).

## Runtime shards

The runtime is not one archive. It is built once as a superset and cut into archives, and a program links only the ones it needs.

| Shard | Linked |
| --- | --- |
| `vendor`, `core` | Always |
| `intl`, `http23-h3` | When a selected object needs one of their symbols |
| `sqlite`, `postgres`, `mysql` | When the matching `lith:native:db_*` module is imported |
| `lapis-core`, a platform shard, `lapis-text` | For Lapis UI programs |
| `av`, `barcode`, `camera`, `image`, `loro`, `http23` | When the matching native module is imported |

The driver picks slots from the modules the program imports, then adds whatever the symbols of its object files still need.

### Flavors

| Flavor | Used by | Content |
| --- | --- | --- |
| `plain` | every other build | The runtime with its hot reload receiver, which only a development program names |
| `inspect` | `lith dev --inspect` | Variants with debugging support |

A flavor replaces some slots with variants (`core` becomes `core-inspect`, and so on) and may add slots. A release program is linked without the hot reload receiver, because nothing in it names it: it has no way to receive code. See [the development session](../getting-started.md#the-development-session).

## `manifest.json`

One per target directory, `schemaVersion` 1.

| Field | Meaning |
| --- | --- |
| `lithVersion` | Toolchain version |
| `target` | Rust target triple; must match the directory |
| `abiSummaryFile` | `abi-manifest.json` |
| `glibc` | For Linux GNU targets, the glibc of the sysroot the shards were built with |
| `shards` | Per slot: `path` (`shards/<key>.a`), `sha256`, `size`, `always`, `requires`, `provides`, `nativeLibs`, `symbols` and `symbolsSha256` |
| `flavors` | For `plain` and `inspect`: `replace` and `add` |

`<key>.symbols.bin` is an index of each archive member's defined and referenced symbols. The driver computes the link closure from it without opening the archives.

The archives also carry rows in a manifest section of their objects: the runtime row (triple, CPU, features, layout hash, entry signatures), native modules, and system libraries and frameworks to link. The compiler reads them from the archive and has no special case for a library. A runtime whose layout hash differs from the compiler's is rejected; see [ABI](../architecture/runtime.md#abi).

## Using your own archive

```json
{ "lith": { "lib": "path/to/liblith.a" } }
```

or `--lib <path>` on the command line, which takes precedence. A custom archive replaces the shards as a whole; a project that uses several Rust packages builds one static library that re-exports them. It is how a project links its own Rust capabilities: build a static library with Cargo and pass it in. The path is relative to the `package.json` that declares it. An archive built against a different toolchain version is rejected.

`lith dev --inspect` needs the archive built with the inspector compiled in, saved beside it as `<name>.inspect.a`: the same Cargo build with `--config 'target.<triple>.rustflags=["--cfg", "lith_inspect"]'` added. The cfg is for the whole build; it is not a Cargo feature. An archive built without it is refused for inspection with `incompatible inspect archive`, and one built with it is refused by every other command.

## Allocator and linking

The program is linked from its unit objects, `lithalloc.o`, the selected shards and the system libraries, with `clang` and `lld`. `lithalloc.o` is the program allocator, compiled from `crates/lith-runtime/allocator/system.c`.

## CPU baseline

| Target | Baseline |
| --- | --- |
| x86-64 | `x86-64-v3` (Android: `x86-64-v2`) |
| macOS arm64 | `apple-m1` |
| Linux arm64 | Armv8.2-A |

An archive can record its own CPU and features, which then apply.

## Cross compilation

`--target` accepts these triples in `build` and `check`:

| Triple | Notes |
| --- | --- |
| `x86_64-unknown-linux-gnu`, `aarch64-unknown-linux-gnu` | From a Linux host |
| `aarch64-linux-android`, `x86_64-linux-android` | Needs the Android SDK and NDK; `--apk` packages the app |
| `aarch64-apple-darwin`, `aarch64-apple-ios`, `aarch64-apple-ios-sim` | Needs Apple SDKs |

Each target needs its runtime directory in the prefix. Missing files are reported as `LITH-TC-002` with the command that creates them. `lith check --all-targets` checks each native platform and the contract without platform conditions.

**Linux GNU** programs link against a sysroot with glibc 2.31 or older, so that they run on old distributions. `node tools/build/linux-sysroot.mjs <x86_64|aarch64> <directory>` downloads a pinned Debian 11 sysroot with checksums; `LITH_LINUX_SYSROOT_<ARCH>` points at another one. The runtime shards must be built against the same glibc:

```sh
node tools/lith-native.mjs archive --target x86_64-unknown-linux-gnu
```

See [platforms](../platforms/overview.md) for what each platform supports.

## Installed toolchains

```sh
lith toolchain prepare [--target <triple>] [--all]   # fetch the shards of a target
lith toolchain use <version>                         # make a version the default
lith toolchain pin [<version>]                       # record it in package.json as "lith": { "toolchain" }
lith toolchain import <bundle>                       # install from an offline bundle
lith toolchain list
lith toolchain verify                                # check sizes and hashes
```

Versions live under `~/.lith` (or `LITH_DATA_DIR`), in `toolchains/<version>`, with file contents stored once by hash in `cas/`. Downloads come from the source in `~/.lith/config.json` or `LITH_REGISTRY`, and every file is verified against the manifest before use. `lith toolchain use` puts a link to the version's `lith` into `bin/` there (a copy where links cannot be made); put that directory on `PATH`.

A project that pins a version is built by it: `lith` starts `toolchains/<version>/bin/lith` with the same arguments when the pin is another version than its own, and says how to install one that is missing. `lith toolchain` then runs in the `lith` that was called, so that it can install it. `--lib` leaves the pin aside, and so does `LITH_HOME` set by hand.

## Project settings in `package.json`

The `"lith"` object. An unknown key in the project's own object is an error.

| Key | Meaning |
| --- | --- |
| `lib` | A custom `liblith.a`; `${triple}` is replaced by the target (see above) |
| `locales` | Languages of the `Intl` data, default `["en"]` |
| `toolchain` | The toolchain version the project is pinned to |
| `ffi` | `true` in a package that uses [`lith:ffi`](ffi-and-bindgen.md) |
| `macro` | This package provides macros |
| `macros` | Options for installed [macro](../language/macros.md) packages |
| `commands` | Subcommands this package adds to `lith` |
| `db` | Settings of `lith db gen`; see [databases](../standard-library/db.md) |
| `sourceLocale`, `i18n` | Settings of `@typelith/i18n` |
