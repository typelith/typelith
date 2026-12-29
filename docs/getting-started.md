# Getting started

This document takes you from a source checkout to a first program and a first Lapis UI app. It is for new users of Typelith.

The packages are not on npm: you work from a checkout. No compiled `lith` can be downloaded, and the build needs one (see the requirements).

## Requirements

| Tool | Version |
| --- | --- |
| Node | 26.12.1 (`mise.toml`) |
| Rust | the nightly in `rust-toolchain.toml` |
| LLVM | 23, with clang, `libLLVM` and lld (`ld.lld` beside clang or on `PATH`) |
| pnpm | the version in `package.json` (`packageManager`) |
| C compiler | `cc` on `PATH`, for the build scripts of Rust crates |
| `lith` | an earlier generation, as a toolchain prefix or an offline bundle: it compiles the compiler |

Outside macOS Homebrew, tell the tools where LLVM is:

```sh
export LITH_LLVM=/path/to/llvm-23/bin
```

`LITH_LIBLLVM` can name the `libLLVM` library directly. Supported hosts and targets are listed in [platforms](platforms/overview.md).

## Build

From the root of the checkout:

```sh
pnpm install
export LITH_BOOTSTRAP=/path/to/earlier/toolchain  # a prefix, or a bundle
node tools/lith-native.mjs build --release        # the runtime, the type checker and the compiler
export PATH="$(node tools/lith-native.mjs prefix)/bin:$PATH"
```

The first build fetches the sources of the type checker from GitHub and compiles a large amount of Rust; later ones build only what changed. After `git pull`, run the `build` line again. Without `--release` the compiler is built faster and runs slower. [Self-hosting](toolchain/self-hosting.md) describes the steps.

## First program

```ts
// hello.ts
const names = ["Ada", "Grace"];
console.log(names.map((n) => `Hello, ${n}!`).join("\n"));
```

```sh
lith run hello.ts                 # build into a temporary directory and run
lith build hello.ts -o hello      # dev build
lith build hello.ts --release -o hello
lith check hello.ts               # types and subset rules only
```

Program arguments go after `--`. Typelith accepts a subset of TypeScript; what is refused, and where behavior differs from Node, is described in [the subset](language/subset.md) and [deviations](language/deviations.md).

## A project

```sh
lith init out/hello               # template cli; also: http, lib, lapis
cd out/hello
lith run
```

`lith init` writes `package.json`, `tsconfig.json`, the entry file, `.vscode/launch.json` and `LITH.md`, and refuses to overwrite existing files. In a directory that already has a `package.json`, and without `--template`, it adds only the debug configuration. Keep the project inside the checkout so that `@typelith/tsconfig` resolves.

Without an entry argument, commands use `bin` or `main` from `package.json`, then `src/main.tsx` or `src/main.ts`. Output goes to `dist/`. `tsconfig.json` extends `@typelith/tsconfig`, which sets the required strict options.

### Tests and benchmarks

```ts
// math.test.ts
import { test, strictEqual } from "lith:test";
test("adds", () => strictEqual(1 + 1, 2));
```

```sh
lith test                         # *.test.ts and *.test.tsx
lith test -f math --release       # only files whose path matches
lith bench                        # *.bench.ts
```

## First Lapis UI app

`lith init --template lapis` writes this entry:

```tsx
import { Text, render } from "lapisui";
const app = render(() => <Text>Hello, Lith!</Text>, { width: 480, height: 320 });
await app.closed;
```

The `lapisui` packages are not on npm, so a directory outside the checkout cannot resolve them. Make the app a directory of `examples`, for instance `examples/hello`, with the entry above as `main.tsx`, the `package.json` of `examples/lapis-motion` without its `theme` and `unknownClass` options, and this `tsconfig.json`:

```json
{ "extends": "../tsconfig.base.json", "files": ["main.tsx"] }
```

```sh
cd examples/hello
lith watch --run --project tsconfig.json -- --window
```

`watch --run` recompiles on save and patches the running program between frames. See [Lapis UI](lapis/overview.md) and [the development session](#the-development-session).

`examples/lapis-motion` is a larger program, on animations. It draws into the test renderer instead of a window and prints a line for each check:

```sh
cd examples/lapis-motion
lith build --release --project tsconfig.json -o motion
./motion
```

## The development session

`lith dev [entry] [--inspect[=port] | --inspect-brk[=port]]` builds in development mode, runs the program and patches it as you save; `lith watch --run <entry>` does the same without the inspector. `--inspect` serves the Chrome DevTools Protocol on the loopback interface, and `--inspect-brk` also holds the program before module initialization. `lith inspect <subcommand>` talks to the running session: `status`, `logs` and `reload`; `tree`, `shot`, `click` and `fill` for a UI; `break`, `stack`, `locals`, `eval` and `step` for debugging.

- A patch is applied when the program is idle. A program that never returns to its event loop is never patched.
- When a change cannot be applied to the running state, for example a different field layout or method set of a class, the program restarts and prints `[hot-restart] <reason>`. State is lost.
- The inspector needs the inspect archives (`node tools/lith-native.mjs inspect-archive` in a checkout). A release build has no inspector; use a native debugger, with `-g`.
- A program on another device connects to the driver with `LITH_DEV_ENDPOINT` and `LITH_DEV_KEY`. The connection is authenticated but not encrypted: use it only on a network you trust.

## Commands

| Command | Purpose |
| --- | --- |
| `lith build [entry] [-o file]` | Build an executable |
| `lith run [entry] [-- args]` | Build and run; returns the program's exit code |
| `lith check [entry] [--watch]` | Type check and subset rules only |
| `lith test`, `lith bench` | Run tests and benchmarks |
| `lith watch --run <entry>`, `lith dev [entry] [--inspect]` | Rebuild and hot swap |
| `lith inspect <subcommand>` | Talk to a running dev session |
| `lith init [dir] [--template name]` | Project skeleton |
| `lith explain <CODE>` | Explain a diagnostic. Only `TSS1064`, `LITH-FFI-001` and `LITH-TC-002` have text |
| `lith bindgen` | Generate bindings ([FFI and bindgen](toolchain/ffi-and-bindgen.md)) |
| `lith toolchain`, `lith cache`, `lith doctor` | Manage installed toolchains and the build cache |

`lith --help` prints the full usage. `lith doctor` checks an installed toolchain.

## Common options

| Option | Meaning |
| --- | --- |
| `--release`, `-r` | Optimized build (dev is the default) |
| `-g`, `--debug-info` | DWARF variable and type information |
| `--target <triple>` | Cross build or check |
| `--all-targets` | Check every native platform |
| `--project <tsconfig>` | Use an existing project; `build` then needs `-o` |
| `--lib <archive>` | Runtime archive to link |
| `--emit hir\|ll\|obj` | Stop after a stage |
| `--jobs <n>`, `--cache-dir <dir>`, `--no-cache` | Parallelism and cache |
| `--json` | Structured output |

`--lto` is not available. The [environment variables](toolchain/environment.md) are listed separately. Exit codes are 0 for success, 1 for a failed compilation and 2 for wrong usage or an unavailable feature; `run` returns the program's code.

To change the compiler, continue with [CONTRIBUTING.md](../CONTRIBUTING.md) and [testing](architecture/testing.md).
