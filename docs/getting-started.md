# Getting started

This document installs `lith` and goes to a first program and a first Lapis UI app. It is for new users of Typelith. [Building from source](#building-from-source) is for those who change it.

## Installation

```sh
curl -fsSL https://raw.githubusercontent.com/typelith/typelith/main/install.sh | sh
```

`install.sh` needs `curl`, `tar` and `sha256sum` or `shasum`, and no root. It puts the toolchain into `~/.lith/toolchains/<version>` and a link into `~/.lith/bin`, and prints the line that puts this directory on your `PATH`. `sh install.sh <version>` takes another version than the current one. It runs on Linux with glibc 2.31 or newer, on x86-64 and arm64, and on macOS on arm64. The clang, lld and `libLLVM` of the toolchain come from [conda-forge](https://conda-forge.org).

On Linux a program is linked with the development files of the C library. `lith build` needs them on every machine it runs on, and `lith doctor` says when they are missing. No C compiler is needed for this.

| Distribution | Packages |
| --- | --- |
| Debian, Ubuntu | `libc6-dev`, `libgcc-<version>-dev` |
| Fedora | `glibc-devel`, `gcc` |

A program needs at least the glibc version whose functions it was linked with, so one that is built on a new distribution may not start on an older one. [Cross compilation](toolchain/native-toolchain.md#cross-compilation) describes how to link for glibc 2.31. Supported hosts and targets are listed in [platforms](platforms/overview.md), and [native toolchain](toolchain/native-toolchain.md#installed-toolchains) describes versions, pins and machines without a network.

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
lith init hello                   # template cli; also: http, lib, lapis
cd hello
lith run
```

`lith init` writes `package.json`, `tsconfig.json`, the entry file, `.vscode/launch.json` and `LITH.md`, and refuses to overwrite existing files. In a directory that already has a `package.json`, and without `--template`, it adds only the debug configuration.

`tsconfig.json` has the strict options that [the subset](language/subset.md) requires. An editor finds the library, `lith:*` included, through `.lith/types.d.ts`: every `lith` command that compiles the project keeps this file on the toolchain it runs in, and git ignores it.

Without an entry argument, commands use `bin` or `main` from `package.json`, then `src/main.tsx` or `src/main.ts`. Output goes to `dist/`.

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

```sh
lith init hello --template lapis
cd hello
npm install
lith watch --run -- --window
```

This is the entry that it writes:

```tsx
import { Text, View, Window } from "@lapisui/core";
import { signal } from "@lapisui/core/signals";
import { Button, Card, Field } from "@lapisui/kit";

function App() {
  const name = signal("");
  const count = signal(0);
  return (
    <View class="w-full h-full flex items-center justify-center bg-bg p-inset-lg">
      <Card class="w-full max-w-dialog">
        <Text role="heading" class="text-heading-3 font-semibold">Hello, {name.value || "Lapis"}!</Text>
        <Field>
          <Field.Label>Your name</Field.Label>
          <Field.Input value={name.value} onInput={e => { name.value = e.currentTarget.value; }} />
        </Field>
        <Button onClick={() => count.value++}>Clicks: {count.value}</Button>
      </Card>
    </View>
  );
}

const win = Window.open(() => <App />, { width: 480, height: 320 });
await win.closed;
```

`@lapisui/kit` has the [styled components](lapis/styling.md#lapisuikit). The colors and sizes that classes such as `bg-bg` and `p-inset-lg` name are tokens of its theme; `lith.theme.ts` extends that theme, and changes one color as an example. Light and dark follow the system. For an interface of your own, without the kit, delete `lith.theme.ts` and the dependency.

`lith init` writes the newest versions of the packages that the installed toolchain can compile into `package.json`. [Packages and toolchains](toolchain/native-toolchain.md#packages-from-npm) says how the two fit together. In a [checkout of the repository](#building-from-source) the packages of the checkout are taken.

`watch --run` recompiles on save and patches the running program between frames. See [Lapis UI](lapis/overview.md) and [the development session](#the-development-session).

`examples/lapis-motion` is a larger program, on animations. It draws into the test renderer instead of a window and prints a line for each check:

```sh
cd examples/lapis-motion
lith build --release --project tsconfig.json -o motion
./motion
```

## The development session

`lith dev [entry] [--inspect[=port] | --inspect-brk[=port]]` builds in development mode, runs the program and patches it as you save; `lith watch --run <entry>` does the same without the inspector. `--inspect` serves the Chrome DevTools Protocol on the loopback interface, and `--inspect-brk` also holds the program before module initialization. `lith inspect <subcommand>` talks to the running session: `status`, `logs` and `reload`; `tree`, `shot`, `click` and `fill` for a UI; `break`, `stack`, `locals`, `eval` and `step` for debugging.

- With `lith dev --inspect` a client can connect at any time, leave and come back; the program runs on.
- `lith inspect break` in a session of `lith watch` builds the program again for inspection and restarts it. Its state is lost.
- A patch is applied when the program is idle. A program that never returns to its event loop is never patched.
- When a change cannot be applied to the running state, for example a different field layout or method set of a class, the program restarts and prints `[hot-restart] <reason>`. State is lost.
- A release build has no inspector; use a native debugger, with `-g`.
- A program on another device connects to the driver with `LITH_DEV_ENDPOINT` and `LITH_DEV_KEY`. The connection is authenticated but not encrypted: use it only on a network you trust.
- The program never waits for a client that reads slowly: [what it keeps, and for how long](toolchain/inspector.md).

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
| `lith init [dir] --rust` | [Rust code of your own](toolchain/ffi-and-bindgen.md#native-modules-in-rust) for the project |
| `lith explain <CODE>` | Explain a diagnostic. Only `TSS1064`, `LITH-FFI-001` and `LITH-TC-002` have text |
| `lith bindgen` | Generate bindings ([FFI and bindgen](toolchain/ffi-and-bindgen.md)) |
| `lith toolchain`, `lith cache`, `lith doctor` | Manage installed toolchains and the build cache |
| `lith --version` (or `lith version`) | Print `lith <version> <target>`, of the version that builds the project |

`lith --help` prints the full usage. `lith doctor` checks an installed toolchain.

## Common options

| Option | Meaning |
| --- | --- |
| `--release`, `-r` | Optimized build (dev is the default) |
| `-g`, `--debug-info` | DWARF variable and type information |
| `--target <triple>` | Cross build or check |
| `--all-targets` | Check every native platform |
| `--project <tsconfig>` | Use an existing project; `build` then needs `-o` |
| `--lib <archive>` | [Your own runtime](toolchain/ffi-and-bindgen.md#native-modules-in-rust), with your Rust code, in the place of the toolchain's |
| `--emit hir\|ll\|obj` | Stop after a stage |
| `--jobs <n>`, `--cache-dir <dir>`, `--no-cache` | Parallelism and cache |
| `--json` | Structured output |

`--lto` is not available. The [environment variables](toolchain/environment.md) are listed separately. Exit codes are 0 for success, 1 for a failed compilation and 2 for wrong usage or an unavailable feature; `run` returns the program's code.

To change the compiler, continue with [CONTRIBUTING.md](../CONTRIBUTING.md) and [testing](architecture/testing.md).

## Building from source

| Tool | Version |
| --- | --- |
| Node | 26.12.1 (`mise.toml`) |
| Rust | the nightly in `rust-toolchain.toml` |
| LLVM | 23, with clang, `libLLVM` and lld; a script fetches it |
| pnpm | the version in `package.json` (`packageManager`) |
| C compiler | `cc` on `PATH`, for the build scripts of Rust crates |

From the root of the checkout:

```sh
pnpm install
node tools/build/llvm-release.mjs out/llvm        # LLVM, once
export LITH_LLVM=$PWD/out/llvm/bin
node tools/lith-native.mjs build --release        # the runtime, the type checker and the compiler
export PATH="$(node tools/lith-native.mjs prefix)/bin:$PATH"
```

The first build fetches the sources of the type checker from GitHub and compiles a large amount of Rust; later ones build only what changed. After `git pull`, run the `build` line again. Without `--release` the compiler is built faster and runs slower.

An earlier `lith` compiles the compiler. `build` fetches the version that `tools/build/bootstrap.json` names, or takes the toolchain in `LITH_BOOTSTRAP`: a prefix such as `~/.lith/toolchains/<version>`, or an offline bundle. [Self-hosting](toolchain/self-hosting.md) describes the steps.

`llvm-release.mjs` takes LLVM from [conda-forge](https://conda-forge.org): pinned files, checked by their SHA-256, for Linux on x86-64 and arm64 and for macOS on arm64. It needs `tar`; conda and python are not used. These programs name the usual loader of Linux, `/lib64/ld-linux-x86-64.so.2` or `/lib/ld-linux-aarch64.so.1`, and clang++ uses the C++ headers of the system (`libstdc++-<version>-dev`) to build the helper of `lith dev`.

Any other LLVM 23 serves too. `LITH_LLVM` names its `bin` directory, and wins over Homebrew's on macOS.
