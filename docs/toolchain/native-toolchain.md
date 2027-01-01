# Native toolchain

This document describes the files `lith` needs to compile and link a program: the prefix, the runtime shards, their manifest and cross compilation. It is for people who install, package or change the toolchain.

## The prefix

`lith` reads everything it needs from one directory tree. It holds no path into a source checkout. A build uses the network for one thing: a runtime shard that it links and that is not installed yet ([installed toolchains](#installed-toolchains)).

```text
<prefix>/
  bin/lith                         compiler: type checker, front end, back end, driver, Intl data generator
  bin/clang, ld.lld | ld64.lld     compiler driver and linker
  lib/<libLLVM>                    LLVM shared library
  lib/lith/std/                    standard library sources and declarations
  lib/lith/tsconfig/               base tsconfig that generated projects extend
  lib/lith/compiler/               compiler sources used to build macro workers
  lib/lith/llvm/                   the toolchain's LLVM bindings
  lib/lith/cache/                  compile cache with the macro programs of the library, only read
  share/lith/release.json          version, the commit of its sources, and its layers
  share/lith/files/                hashes of the installed files
  lib/lith/<rust triple>/          runtime for one target
      manifest.json, abi-manifest.json
      shards/<key>.a, <key>.symbols.bin
      lithalloc.o
      licenses.json
```

The executable uses `LITH_HOME` if set, else the parent of the directory that holds its real path. The prefix must contain `lib/lith/std`. A copy that follows symbolic links (`cp -RL`) works anywhere. The files of a prefix are only read; `lith` writes to its cache and to the project's `.lith/`.

The [environment variables](environment.md#toolchain-and-cache) name another prefix, LLVM or cache.

Programs are linked and run out of `lith-tier0` in the root, so on Linux and macOS that directory, which `lith` makes, has to be the user's alone; the root itself is not changed. One that others could write is set aside and the cache starts empty; with one of another user, or one that cannot be closed, the build runs without a cache and says so. On Windows the directory's ACL decides.

The toolchain has a cache of its own in `lib/lith/cache`, with the layout of the user's. It is asked after the user's and never written, and holds the macro programs of the standard library, of Lapis UI and of `@typelith/i18n`, which would take seconds to compile at their first use. It hits only for the `lith`, runtime, library and packages it was made with; a package with another version but the same sources is the same. `--no-cache` does without it too, and `LITH_VERIFY=cache` compares with it. A checkout has none.

In a checkout, `node tools/lith-native.mjs prefix` assembles the prefix under `out/toolchain/<triple>/`; see [self-hosting](self-hosting.md).

## Runtime shards

By default `cargo build -p lith-prebuild` builds a command line runtime. The checkout and public releases enable `--features lapis` to include the whole UI and its debugger. Both builds support image resizing from the command line. The packer splits the result into archives.

| Shard | Linked |
| --- | --- |
| `runtime` | Always (includes core runtime, HTTP/1.1 + HTTP/2, TLS with `ring` and built-in trust roots, SQLite, Intl, image codecs and Node-API; unused objects are dropped by the linker) |
| `runtime-lapis` | For Lapis UI programs and Lapis media/camera/barcode modules |
| `runtime-quickjs` | When `lith:quickjs` is imported: the engine at the commit that `crates/lith-quickjs/UPSTREAM` names |

The driver picks slots from the modules the program imports, then adds whatever the symbols of its object files still need.

### What only a development program has

There is one runtime. It has the hot reload receiver and the debugger in it, and the generated `main` of a program decides whether they are linked: that of a development program names the receiver, that of a program built with `--inspect` also calls the entries that register the debugger. These entries are the rows `debugger` of the manifest, so a crate that has a part of the debugger brings its own.

In every other program nothing names them, and the linker leaves them out: it has no way to receive code or to be debugged, and no variable of the environment changes that. What remains are the places where a debugger would hang in, each a comparison with null. See [the development session](../getting-started.md#the-development-session).

## `manifest.json`

One per target directory, `schemaVersion` 1.

| Field | Meaning |
| --- | --- |
| `lithVersion` | Toolchain version |
| `target` | Rust target triple; must match the directory |
| `abiSummaryFile` | `abi-manifest.json` |
| `glibc` | For Linux GNU targets, the glibc of the sysroot the shards were built with |
| `shards` | Per slot: `path` (`shards/<key>.a`), `sha256`, `size`, `always`, `requires`, `provides`, `nativeLibs`, `symbols` and `symbolsSha256` |
| `single` | The slots that make up `liblith.a`, the runtime in one file |

`<key>.symbols.bin` is an index of each archive member's defined and referenced symbols. The driver computes the link closure from it without opening the archives.

The archives also carry rows in a manifest section of their objects: the runtime row (triple, CPU, features, layout hash, entry signatures), native modules, and system libraries and frameworks to link, and the entries of the debugger. The compiler reads them from the archive and has no special case for a library. A runtime whose layout hash differs from the compiler's is rejected; see [ABI](../architecture/runtime.md#abi).

## Using your own archive

`"lith": { "lib": … }`, or `--lib <path>` on the command line, which takes precedence, names archives that a program is linked with. The paths are relative to the `package.json` that declares them. What an archive is, its manifest says:

- **A native module** holds the crate `lith` without the runtime. It becomes one more shard, selected by the modules it declares; see [native modules](ffi-and-bindgen.md#in-your-own-project). Its `library` row has the target and the hash of the ABI it was built for, which have to be those of the toolchain. Only the entries named in its rows keep their symbols; the driver renames all others in the objects it links, so that no two archives can meet in one.
- **An archive with a runtime in it** has a `runtime` row, replaces the shards as a whole and allows no other archive beside it. The compiler itself is linked with one, and so are Android programs.

`lith dev --inspect` works with an archive that has a runtime as well. One without the hot reload receiver or without a debugger, such as one of an older version, is refused for it.

## Allocator and linking

The program is linked from its unit objects, `lithalloc.o`, the selected shards and the system libraries, with `clang` and `lld`. `lithalloc.o` is the program allocator, compiled from `crates/lith-runtime/allocator/system.c`.

On a Mac the allocator and every program are built for macOS 14.0 (`MACOS_MINIMUM` in `packages/compiler/src/util/target.ts`), whatever the machine has. A release is refused when Mach-O code in it needs a newer system.

In the ELF archives each exception table is linked to its function (`SHF_LINK_ORDER`), so that the linker drops both together. The packer sets this in the objects, because `rustc` does not. Whoever links the archives with GNU `ld` needs binutils 2.36 or later.

The archives have no debug information of the runtime: what Rust's standard library and its C code bring is taken out when they are packed, and the crates are built without it. The names of functions stay in the symbol tables, for debuggers, profilers and crash reports, and so do the tables for unwinding. The place in the message of a Rust panic is data of the program and stays too. A program has the line tables of its own TypeScript sources, which `error.stack` reads. To debug the runtime, build the archives with Cargo's setting for their profile; they then keep it, that of the standard library included:

```sh
CARGO_PROFILE_LITH_DEBUG=line-tables-only node tools/lith-native.mjs archive   # or `full`
```

A release build then warns that the runtime and the program have different versions of DWARF; that is harmless.

On Windows the archives keep it. A program does not get it there.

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
lith toolchain use <version>[@sha256:<digest>]       # install a version and make it the default
lith toolchain prepare [--target <triple>]           # install the version of this project, and the runtime of a target
lith toolchain pin [<version>]                       # record it in package.json as "lith": { "toolchain" }
lith toolchain import <bundle> [--llvm <directory>]  # install from an offline bundle
lith toolchain list
lith toolchain verify                                # compare the files with the hashes made at installation
```

Versions live under `~/.lith` (or `LITH_DATA_DIR`), in `toolchains/<version>`. `lith toolchain use` puts a link to the version's `lith` into `bin/` there (a copy where links cannot be made); put that directory on `PATH`.

A project that pins a version is built by it: `lith` starts `toolchains/<version>/bin/lith` with the same arguments when the pin is another version than its own, and says how to install one that is missing. `lith toolchain` then runs in the `lith` that was called, so that it can install it. `LITH_HOME` set by hand leaves the pin aside.

An installation has the runtime shards that every program links. A build fetches another one when it first links it. `prepare --all` and `use --all` get them all, for a machine that will have no network; an offline bundle brings them too. The files of LLVM are not in a bundle: download those that `release.json` names for the platform, and give their directory with `--llvm`. `--llvm-dev` adds the LLVM tools and headers that only a build of `lith` itself needs.

Downloads come from the registry in `LITH_REGISTRY`, else from the source in `~/.lith/config.json`, else from `ghcr.io/typelith/toolchain`.

A source is `"source": { "kind": "oci", "url": "https://<host>/v2/<name>" }`, or `kind` `https` for a static mirror. A registry that asks for a token gets an anonymous one for pulling that repository; it is sent to the registry's own host only. Redirects are followed over HTTPS. Plain HTTP is taken from this machine only. The index of a version is the one file read by name: `use <version>@sha256:<digest>` also checks its digest.

### Packages from npm

The packages `@lapisui/*` and `@typelith/*` are TypeScript, which the installed toolchain compiles together with the program. All of them are published as one set in one version, and they need each other in exactly that version.

`engines.lith` in their `package.json` names the oldest toolchain that can compile them. An older one refuses the project, with the name of the package and both versions. Either install a newer toolchain or an older version of the packages; `lith init` picks a version that fits. A newer toolchain is not refused, and may have changed an interface that an old package uses: that is a type error in the package, and a newer version of the package is the remedy.

### The form of a release

A version is a tag that names an OCI index with a manifest for each platform. Each layer is a tar with paths relative to the prefix, compressed with zstd. Only `lith` is gzip: `install.sh` in the root of the repository fetches that layer, which needs nothing but `curl` and `tar`, and lets the `lith` in it install the rest:

| Layer | Content |
| --- | --- |
| `lith` | `bin/lith`, the remote ORC library, the [compile cache](self-hosting.md#packing-a-release) for this `lith`, notices |
| `sdk` | Standard library, base tsconfig, compiler sources and LLVM bindings that macros are compiled with, Android sources. The same on every platform |
| `runtime` | Manifests, symbol indexes, allocator, licences and `shards/runtime.a` |
| `runtime-lapis` | `shards/runtime-lapis.a` for Lapis UI programs |

`release.json`, the config of a manifest, says what each layer is, with its digest, its size and the hash of its unpacked tar; the annotations of the layers are only for people. It also has the version, the source repository and commit, hashes of the sources of the runtime and of the compiler (`tools/build/component-inputs.mjs`), the generation that built it and the commit of the checker. The LLVM is in no layer: `release.json` names the files that its publisher serves, and an installer fetches them from there.

An installer checks the digest of a layer and the hash of its tar before it writes a file. It puts a toolchain together beside its place and then renames it. An offline bundle is the same layout as one tar.

## Project settings in `package.json`

The `"lith"` object. An unknown key in the project's own object is an error.

| Key | Meaning |
| --- | --- |
| `lib` | An archive or a list of them: native modules, or one with a runtime; `${triple}` is replaced by the target (see above) |
| `locales` | Languages of the `Intl` data, default `["en"]` |
| `editorTypes` | `true`: `lith` keeps `.lith/types.d.ts`, which leads the editor to the declarations of the library in the toolchain in use; `tsconfig.json` includes it |
| `toolchain` | The toolchain version the project is pinned to |
| `ffi` | `true` in a package that uses [`lith:ffi`](ffi-and-bindgen.md) |
| `macros` | Options for installed [macro](../language/macros.md) packages |
| `commands` | Subcommands this package adds to `lith` |
| `db` | Settings of `lith db gen`; see [databases](../standard-library/db.md) |
| `sourceLocale`, `i18n` | Settings of `@typelith/i18n` |
