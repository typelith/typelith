# Self-hosting

The compiler is written in the language it compiles, and each generation of it is built by the one before. This document describes how the native `lith` is built, how the build is checked, and how to change the compiler when its previous generation lacks something that the change needs. It is for people who change the compiler, the driver or the runtime.

## The stages

| Stage | Compiler that builds it | Runtime and standard library in it | Where |
| --- | --- | --- | --- |
| 1 | the previous generation | of the previous generation | `bin/lith` in the prefix |
| 2 | stage 1 | of this checkout | `stage2/lith` |
| 3 | stage 2 | of this checkout | `stage3/lith` |

Every stage is compiled from the compiler sources of the checkout and has its checker. Stage 2 and stage 3 have the same bytes. Stage 1 may differ from them, because another code generator wrote it.

Daily work uses stage 1. It is the compiler of the checkout: what it does and the programs it makes are those of the sources, and only its own machine code comes from the previous generation.

## Building

```sh
export LITH_BOOTSTRAP=/path/to/toolchain        # a prefix, or an offline bundle
node tools/lith-native.mjs build [--release]    # stage 1, into out/toolchain/<triple>/bin/lith
node tools/lith-native.mjs gate                 # stages 1 to 3 and the relocatable prefix, with a new cache
```

`LITH_BOOTSTRAP` names the previous generation: the directory of a toolchain, for example `~/.lith/toolchains/<version>`, or the bundle that `lith toolchain import` reads. A bundle is unpacked into `out/bootstrap/`. Without the variable `build` ends with exit code 2.

The prefix of a checkout serves too, once `build` has put a compiler into it. Take a copy, because the prefix links to the sources and the next build replaces the compiler:

```sh
cp -RL out/toolchain/<triple> /path/to/toolchain
```

| Command of `tools/lith-native.mjs` | What it does |
| --- | --- |
| `prefix` | Assembles `out/toolchain/<triple>/` without compiling the runtime |
| `archive [--target <triple>]` | Builds the runtime shards into the prefix |
| `build [--release] [--fresh]` | Stage 1. Keeps the executable while its stamp (sources, toolchain and binary) is current |
| `stage 2`, `stage 3` `[--release]` | One stage by the one before; `stage 3` compares the bytes |
| `relocatable` | A `cp -RL` copy of the prefix builds and runs programs outside the checkout |
| `gate` | All of these; the step `bootstrap` of the [gates](../architecture/testing.md#gates) |

Exit codes: 0 right, 1 wrong, 2 not run because something is missing. `build` makes the runtime shards first when they are missing or belong to other sources. A new compiler is installed only after it has checked two small modules. The layout of the prefix is in [native toolchain](native-toolchain.md).

## Why stage 1 has the previous runtime

Compiled code and runtime agree on the layout of values and on the entries of the runtime, and a compiler refuses a runtime with another layout hash ([ABI](../architecture/runtime.md#abi)). The previous generation writes code for its own runtime, so stage 1 is linked with that one and compiled against that standard library.

The checker is the exception. It is Rust and changes together with the TypeScript that calls it, so stage 1 needs the checker of the checkout, over the runtime of the previous generation. For this a prefix carries the crates of its runtime in `share/lith/runtime.tar`, which `build` writes. They are unpacked into `out/bootstrap/`, and `crates/lith-checker` of the checkout is compiled there. The first build with another previous generation takes as long as a runtime archive; after that Cargo compiles what changed.

So a change of a layout, of a runtime entry or of the standard library needs nothing special: it is in what stage 1 compiles, and stage 2 is the first compiler that runs on it.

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
