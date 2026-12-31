# Self-hosting

The compiler is written in the language it compiles, and each generation of it is built by the one before. This document describes how the native `lith` is built, how the build is checked, and how to change the compiler when its previous generation lacks something that the change needs. It is for people who change the compiler, the driver or the runtime.

## The stages

| Stage | Compiler that builds it | Runtime and standard library in it | Where |
| --- | --- | --- | --- |
| 1 | the previous generation | of the previous generation | `bin/lith` in the prefix |
| 2 | stage 1 | of this checkout | `stage2/lith` |
| 3 | stage 2 | of this checkout | `stage3/lith` |

Every stage is compiled from the compiler sources of the checkout and has its checker. Stage 2 and stage 3 have the same bytes. Stage 1 may differ from them, because another code generator wrote it.

Daily work uses `bin/lith`. It is the compiler of the checkout: what it does and the programs it makes are those of the sources. As stage 1, only its own machine code and its runtime come from the previous generation.

When the previous generation has another ABI than the checkout, `bin/lith` is already a stage 2 ([below](#why-stage-1-has-the-previous-runtime)): the previous generation builds stage 1, stage 1 builds the compiler again, and only this one is installed. `bin/lith.src-sha256` says as `stage` which one it is.

## Building

```sh
export LITH_BOOTSTRAP=/path/to/toolchain        # a prefix, or an offline bundle
node tools/lith-native.mjs build [--release]    # into out/toolchain/<triple>/bin/lith
node tools/lith-native.mjs gate                 # stages 1 to 3, the way over a new ABI and the relocatable prefix, with a new cache
```

`LITH_BOOTSTRAP` names the previous generation: the directory of a toolchain, for example `~/.lith/toolchains/<version>`, or the bundle that `lith toolchain import` reads. A bundle is unpacked into `out/bootstrap/`. When it is older than the version in `tools/build/bootstrap.json`, or a development build, whose age is not known, `build` says so in one line and goes on.

Without the variable `build` fetches the version that `tools/build/bootstrap.json` names: a registry, a version and the digest of its index. Every file is checked against the digests in it. It is downloaded once, into `out/bootstrap/`. When the file names no digest, or the registry cannot be reached, `build` ends with exit code 2.

`node tools/build/previous.mjs <new directory>` only fetches that version. The directory is then a complete toolchain, with the compiler in `bin/lith`; nothing is built, and only Node is needed. Its first builds fetch the runtime shards that they link.

`LITH_TSRS_REPO` names another repository from which `tsrs/prepare.sh` fetches the pinned type checker ([compiler](../architecture/compiler.md#front-end)).

The runtime contains QuickJS, whose sources `node tools/build/quickjs.mjs` fetches into `out/quickjs`; the builds of the toolchain and the gates run it. Before a first `cargo` command of your own on the workspace, run it by hand. `LITH_QUICKJS_REPO` names another repository for it.

The prefix of a checkout serves too, once `build` has put a compiler into it from a runtime (`crates/`) without uncommitted changes. Take a copy, because the prefix links to the sources and the next build replaces the compiler:

```sh
cp -RL out/toolchain/<triple> /path/to/toolchain
```

| Command of `tools/lith-native.mjs` | What it does |
| --- | --- |
| `prefix` | Assembles `out/toolchain/<triple>/` without compiling the runtime |
| `archive [--target <triple>]` | Builds the runtime shards into the prefix |
| `build [--release] [--fresh]` | Stage 1, or stage 2 after a change of the ABI. Keeps the executable while its stamp (sources, toolchain and binary) is current |
| `stage 2`, `stage 3` `[--release]` | One stage by the one before; `stage 3` compares the bytes |
| `next-abi` | Stage 3 as the previous generation of a checkout with another ABI: it builds a stage 1 with macros compiled in, and what that builds has the bytes of stage 3 |
| `relocatable` | A `cp -RL` copy of the prefix builds and runs programs outside the checkout |
| `gate` | All of these; the step `bootstrap` of the [gates](../architecture/testing.md#gates) |
| `release <directory> --version <v> --llvm <directory>` | Stages 1 to 3 as a release, then a toolchain to hand out |

Exit codes: 0 right, 1 wrong, 2 not run because something is missing. `build` makes the runtime shards first when they are missing or belong to other sources. A new compiler is installed only after it has checked two small modules. The layout of the prefix is in [native toolchain](native-toolchain.md).

## Packing a release

```sh
node tools/build/linux-sysroot.mjs aarch64 <sysroot>    # Linux: glibc 2.31
export LITH_LINUX_SYSROOT_AARCH64=<sysroot>             # or LITH_LINUX_SYSROOT_X86_64
node tools/build/llvm-release.mjs <llvm>                # LLVM from conda-forge, see llvm.json
node tools/lith-native.mjs release <directory> --version <v> --llvm <llvm>
```

`release` packs one target, that of the machine it is made on, from a commit without local changes. Nothing is uploaded. It writes the same content in two forms:

| Output | Use |
| --- | --- |
| `<directory>/` | OCI layout, for a registry |
| `<directory>.tar` | Offline bundle, for `lith toolchain import` and `LITH_BOOTSTRAP` |

The compile cache of the toolchain is made on the way (`tools/build/shipped-cache.mjs`). The `lith` of the release compiles a list of small programs with the files of the release, the npm packages of the checkout and an empty cache, and the macro programs that this leaves are packed. Then the same toolchain, at another place and for another user, has to compile the list again without compiling a macro. That check runs on the machine that packs. Whoever changes what the key of a macro program is made of also shows once that a second machine, with another processor and another version of the system, finds the programs.

`node tools/build/release-oci.mjs --join <version> <new directory> <directory>...` makes one layout of the releases of several targets, which is what a registry gets under the tag `<version>`. It prints the `tools/build/bootstrap.json` that names it. The layers are described in [native toolchain](native-toolchain.md#the-form-of-a-release).

The compiler in it is stage 2. On Linux everything is linked against glibc 2.31. `llvm-release.mjs` takes LLVM from the packages of conda-forge, with the libraries they load; a release holds no LLVM, its `release.json` names the packages of `tools/build/llvm.json`. The builds of llvm.org have no `libLLVM` on Linux.

Packing fails when a program needs a newer glibc or a library outside the system and the toolchain, when a file names a path, the user or the host name of the machine (`tools/build/portable.mjs`), when a file has no notice, and when a package has no licence text. The notices are `bin/lith.licenses.txt`, `share/lith/licenses/` and the `licenses.json` of the target.

## Publishing from `main`

Every push to `main` runs `.github/workflows/main.yml`. It publishes under the version `<base>-main.<run number>.g<commit>`, whose base stands in `tools/ci/version.mjs`, and only what has changed:

| What | When | How |
| --- | --- | --- |
| The toolchain, to ghcr.io | Its runtime, compiler or SDK was made of other sources than that of the nearest published ancestor (`tools/build/component-inputs.mjs`) | Built on the three platforms, pushed under its version and then as `main-<commit>` |
| The npm packages, as one set | The packed content of one of them is not what npm has, versions aside | `tools/ci/publish.mjs`, after `tools/ci/npm-try.mjs` has installed the tarballs in an empty project and built programs with them, on Linux and on macOS |
| The crates `typelith` and `typelith-macros`, together | Their packed content is not what crates.io has, versions aside | `tools/ci/publish.mjs`, after `tools/ci/crates-try.mjs` has built a native module with them and run a program that uses it, on Linux and on macOS |

npm and crates.io go by the same rules, which `tools/ci/publish.mjs` holds: one version for what belongs together, only what has changed, nothing that was not tried, and never two contents for one version. An older run that is started again publishes nothing after a newer one. What differs between them is in `tools/ci/registries/`. The toolchain is decided on before it is built, from its sources, because building it takes an hour.

The packages of the set are those without `"private": true`. `node tools/build/npm-pack.mjs` packs them. It refuses a package with a test, a missing file, an import that `package.json` does not name, or a name of the machine. A TypeScript module that a package's own JavaScript loads in Node is packed in JavaScript as well.

`engines.lith` of the set rises when what the packages use of a toolchain changes: the declarations of the library and of the native modules, the macro interface, and the numbers of the protocols (`tools/build/npm-interface.mjs`).

npm trusts the workflow and gets no token. That needs a package that exists, so a person runs `node tools/ci/npm-names.mjs` once for a new name. Until then the job `pack` is red and says so. A failure takes nothing back, and running the failed job again goes on where it stopped. The upload stops at the first package that npm refuses, and the first one needs none of the others. With the repository variable `NPM_WITHOUT_PROVENANCE` set to `true` the upload has no statement of provenance.

crates.io trusts the workflow as well, for crates that exist: a new one needs a first version from a person, who then names the workflow under *Settings, Trusted Publishing*. An upload that stopped goes on when the job is run again. It is done when the registry shows every package, which npm can take minutes for.

## Why stage 1 has the previous runtime

Compiled code and runtime agree on the layout of values and on the entries of the runtime, and a compiler refuses a runtime with another layout hash ([ABI](../architecture/runtime.md#abi)). The previous generation writes code for its own runtime, so stage 1 is linked with that one and compiled against that standard library.

The checker is the exception. It is Rust and changes together with the TypeScript that calls it, so stage 1 needs the checker of the checkout, over the runtime of the previous generation. `share/lith/release.json` of a prefix names the commit of its sources. `build` takes the crates of that commit from this clone, or fetches the commit from the repository that the file names, puts them into `out/bootstrap/`, and compiles `crates/lith-checker` of the checkout there. The first build with another previous generation takes as long as a runtime archive; after that Cargo compiles what changed.

So a change of a layout, of a runtime entry or of the standard library needs nothing special: it is in what stage 1 compiles, and stage 2 is the first compiler that runs on it.

Macros are the reason why stage 1 is not always enough. They are compiled for the runtime of the checkout, and `lith` runs them inside itself, on the runtime that it is linked with. The runtime refuses a program with another layout hash. After a change of a layout or of a runtime entry, stage 1 could therefore build no project with macros, so `build` compares the hashes of both runtimes (`crates/lith-abi/abi.gen.json`) and goes on to stage 2 when they differ. That takes a second build of the compiler, until the previous generation is one with the new ABI.

The compiler itself has calls that are macros: those of `lith:ffi` and the typed ones of `JSON`. A stage 1 that `build` only makes on the way to stage 2 has these macros compiled in (`packages/host-native/src/own-macros-stage1.ts`) and runs no others. A program sees only the types of a file that defines macros, so what they do is in modules beside it, `ffi/expand.ts` and `serde/calls.ts`. No other compiler has macros in it: `lith` compiles those of the standard library when a program first uses them, and keeps them in the cache.

## What has to wait for the next generation

The previous generation compiles these parts:

- the sources of the compiler: `packages/compiler`, `packages/host-native`, `packages/llvm`;
- `crates/lith-checker`, against the crates of the previous runtime.

They cannot use a language feature, a standard library function or a runtime crate function that the previous generation does not have. Such a change takes two generations:

1. Add the feature to the compiler, the library or the runtime, with its tests, and do not use it in the parts above. Build this generation and keep it.
2. Set `LITH_BOOTSTRAP` to that generation. Now the parts above may use the feature, and the workaround for its absence goes.

Something that only these parts use, such as a `lith:*` export, can be removed from the checkout in the same change in which they stop using it.

A wrong machine code of the previous generation can only reach stage 1. When stage 2 and stage 3 differ, the compiler depends on something that is not in its input, such as an address, a time or the order of a directory, or stage 1 was compiled wrongly.

## Working on the compiler

- Compiler source stays within the [language subset](../language/subset.md). Only a native build proves it.
- Macro packages run in isolates compiled from `lib/lith/compiler` in the prefix, so those sources ship with the toolchain.
- Platform access goes through a host interface: the compiler sources import no platform module, and `packages/host-native` provides files, processes and workers.

See [the compiler](../architecture/compiler.md#driver) and [macros](../language/macros.md).
