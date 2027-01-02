# Working on Typelith

Rules for everyone who changes this repository, people and coding agents. How to build and check is in [CONTRIBUTING.md](CONTRIBUTING.md), the documentation starts at [docs/README.md](docs/README.md).

## Where things are

| Path | What |
|---|---|
| `packages/compiler` | The compiler: `fe` (TypeScript to TIR to HIR), `mir` (lowering, analysis, optimization), `emit` (LLVM IR), `driver` (projects, cache, link, watch) |
| `tsrs`, `crates/lith-checker` | The TypeScript checker, a Rust port that is linked into `lith`: pinned upstream, patch, and the module `lith:native:checker` ([docs](docs/architecture/compiler.md#front-end)); `crates/lith-checker/host` is `lith:native:compiler`, the Rust beside the checker |
| `packages/std` | The standard library in TypeScript; its macros are in `packages/std/macros` |
| `packages/host-native` | Files, processes, threads and LLVM for the compiler, and the entry of `lith` |
| `packages/host-node` | What tests and tools need to run modules of the compiler and `lith:*` programs in Node |
| `packages/lapis*`, `crates/lapis*` | Lapis UI: components, JSX compiler, editor, renderer, windows |
| `crates/lith-core`, `lith-runtime`, `lith-io`, `lith-abi` | The runtime. `lith-abi` is the only source of layouts and `lithrt_*` signatures |
| `formal` | The Lean model of the ABI, the types and the certificates |
| `tests/trace` | The corpus: programs whose output is compared with Node |
| `tools/gates.mjs` | All checks |

## Red lines

- **No silent difference from JavaScript.** A program behaves as on V8, or it is refused at compile time, or it throws a `TypeError` that can be caught. A wanted difference is listed in [docs/language/deviations.md](docs/language/deviations.md) with a program that fixes it.
- **No false green.** Never skip a test, loosen an assertion or remove a case to make a check pass. What did not run is reported as not run.
- **No dialect.** The input is TypeScript. No directives such as `"use native"`, no decorators for the compiler's sake, no bridge to a JavaScript engine: the compiler never hands TypeScript to one. Only what a program gives to `lith:quickjs` runs there. Import attributes are standard syntax: `with { type: "macro" }` marks a [macro file](docs/language/macros.md).
- **No recognition by name.** Decide by structured data, never by a prefix or a pattern of a symbol or file name.
- **`unsafe` stays in its place.** Calls across a foreign boundary live in `lith-core`, those of windows and platforms in `lapis-host`, those of Metal in `lapis-gpu`. The modules named by the `unsafe-boundary` check keep `#![forbid(unsafe_code)]`. A new `unsafe` block says in a `// SAFETY:` comment why it is sound.
- `lith:ffi` is opened by a project with `"lith.ffi"` in `compilerOptions.lib`. The compiler and the standard library do not import it. `lith:internal:*` is for the toolchain only.

## Design

- **Fix a gap in the layer where it is.** A later layer does not rebuild, guess or patch what an earlier one lost. Extend the earlier layer, also when it lies outside the area you planned to touch. Where three special cases are needed, the representation below is wrong.
- **Lower in one direction.** A pass removes surface constructs and never makes up a node, primitive or closure for a later pass to take apart. An unknown IR form is an internal error, not a permissive default.
- **Never claim more than was proved.** A value gets no narrower type or representation than its proof. Where static proof ends, the run-time guard covers every branch of the type, including `{}`, `object`, intersections and nullable unions.
- **Hand structured data from layer to layer.** The compiler core does not pass data or build keys through JSON or by taking strings apart.
- **One encoding, one implementation.** The layout of type words, source maps and frames is defined in one module, and everyone calls it.
- **One place keeps an invariant**: its consumer or a verifier. Not every pass, and not a copy that is compared with the original.
- **Replace means delete.** The change that brings a new mechanism removes the old one: files, functions, flags, documents.
- **No production code for mocks.** Production code follows what the real type checker produces; test data takes the real form.
- Prefer a general rule to a special case, and less code to more. Look for an existing implementation with `git grep` before you write one.
- A source file has at most 2000 lines, because a module is the unit of compilation, of parallel work and of rebuilding. Plan modules by responsibility; this is a limit, not a goal.
- The compiler sources use only TypeScript syntax that can be erased (no parameter properties, `enum` or `namespace`): tests and tools import them in Node.
- `lith` is compiled by the previous generation of `lith`. The compiler sources use only what that generation supports ([self-hosting](docs/toolchain/self-hosting.md)).

### The standard library

- Rust gives narrow primitives through `lith:internal:system`: no overloads, no option objects, no unions; flat scalars and handles, and a structured `SysError` on failure.
- Everything a user sees is TypeScript in `packages/std`: overloads, defaults, argument checks, streams, `AbortSignal`, `Disposable`.
- An overload is addressed by the hash of its normalized signature, never by its position in the source.

### Larger changes

Describe a change in an issue before you write it if it adds a compiler pass, an IR node, a `lith:*` export or global mutable state, or cuts through more than three layers. Say where the needed fact first exists and what the change deletes.

## Checks

- `node tools/gates.mjs` takes seconds and compiles nothing. Run it before every commit; it contains the type check.
- `node tools/gates.mjs --tier mr` is what a change has to pass before it is merged. `--changed <base>` runs only the suites that read a changed file; `--explain` shows which and why. `--tier daily` and `--tier release` add the release corpus, the bootstrap, fuzzing and soak tests.
- Run single Node tests with `node tools/gates.mjs --files <file>…`, not with `node --test`. The gates limit the load of the machine, run time-dependent files alone and name the kind of each failure.
- What a suite reads follows from imports and from the paths in its sources ([how](docs/architecture/testing.md#what-a-change-runs)). Write a path of the repository so that it can be followed: from `import.meta.dirname`, in one piece. The check `inputs` fails for a file that no suite reads and for a path that only its start is known of.
- `node tools/check-detour-diff.mjs <base> <head>` finds changes that need a maintainer's eye: names removed from the lists of passing programs, changed expectations, changes of the checks themselves. A maintainer releases a path with `--approve <path>`; nothing in a commit can.
- The formal checks need Lean (see [formal/README.md](formal/README.md)). Without it they are reported as not run, and the tier does not pass.

## Generated files

Change the generator, never the output.

| Output | Source and command |
|---|---|
| `abi.gen.rs`, `m5-abi.gen.ts` | `formal/LithFormal/AbiSpec.lean`; `cd formal && lake exe lith-formal-gen` |
| Declarations of the runtime, the wire layouts of `tools/wire/sab-schemas.ts` | `node tools/gen.mjs` (`--only <part>`, `--check` to compare only) |
| `lith.h`, for native modules in C | `crates/lith-abi/src` and `crates/lith-abi/include/native-module.h`, by the build script of `lith-abi`; not in the repository |
| `jni-class.gen.ts`, what writes the Java classes of `jni` into an application for Android | `packages/std/src/lith/jni-class.ts`; `node tools/gen.mjs --only jni-class` |
| The interface of the checker | `crates/lith-checker/api.txt`; `node tools/gen.mjs --only checker`, then `--only checker-module` with the built archive |
| `out/tsrs` | `tsrs/typelith.patch`; edit `out/tsrs` and run `bash tsrs/prepare.sh --save` |
| Bindings (`*.gen.ts` of a package) | `lith bindgen`, with the inputs and options in the package's `bindgen` directory |

A change of `crates/lith-abi/src/types.rs` or `entries.rs` changes the hash of the ABI. Run `node tools/gen.mjs` and rebuild the archives.

## Text

- Comments, messages, documents and commit messages are in plain English. A comment gives the reason, the invariant or the trap, not the history and not what the code already says.
- A document covers one subject and describes what exists. [docs/README.md](docs/README.md) links to every document.
- When a rule changes, change it here.
