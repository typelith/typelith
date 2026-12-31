# Typelith and Lapis UI

Typelith compiles a strict subset of TypeScript ahead of time to native code. There is no JavaScript engine in the result: a program becomes an executable, a library or an Android package, built through LLVM. One that wants to run plug-ins can [bring an engine](docs/standard-library/quickjs.md). Lapis UI is its reactive UI library; the same components run in a native window and in the browser.

> Every change of `main` is published, the toolchain and the npm packages, under a version such as `0.1.0-main.<run>.g<commit>`. Interfaces are not stable. [Platforms](docs/platforms/overview.md) says what works where.

```ts
// hello.ts
const names = ["Ada", "Grace"];
console.log(names.map((n) => `Hello, ${n}!`).join("\n"));
```

```sh
lith run hello.ts
lith build hello.ts --release -o hello
```

```tsx
import { Text, render } from "@lapisui/core";

const app = render(() => <Text>Hello</Text>, { width: 480, height: 320 });
await app.closed;
```

## What it is

- **TypeScript, checked by TypeScript.** The type checker is TypeScript 7 in its Rust port tsrs, [linked into the compiler](docs/architecture/compiler.md#front-end). It reads the `tsconfig.json` that your editor reads.
- **Same behavior, or no program.** A program behaves as in JavaScript, or the compiler refuses it, or it throws a `TypeError`. The known exceptions are [listed](docs/language/deviations.md), and a corpus compared with Node checks the rest.
- **Types are checked where they can lie.** Where TypeScript's type system is unsound, the compiled code [checks at run time](docs/language/soundness.md).
- **A standard library.** ECMAScript, the common web APIs (`fetch`, streams, Web Crypto, `Temporal`, `Intl`) and `lith:*` modules for files, processes, sockets and HTTP. See the [overview](docs/standard-library/overview.md).
- **Native code.** Rust modules, C libraries, and bindings generated for Android, Swift, Windows and D-Bus. See [foreign functions and bindgen](docs/toolchain/ffi-and-bindgen.md).
- **It compiles itself.** `lith` is a Typelith program, [built by an earlier `lith`](docs/toolchain/self-hosting.md).
- **Fast feedback.** `lith watch --run` recompiles on save and patches the running program.
- **Formal model.** The certificate checker of the middle end, the subtype checker and the core of the cycle collector are generated from Lean. [Formal verification](docs/architecture/testing.md#formal-verification) says what is proved and what is not.

It is not a drop-in replacement for Node: [the subset](docs/language/subset.md) leaves out what cannot be compiled soundly, such as `any`-typed code and most npm packages that rely on it.

## Getting started

```sh
curl -fsSL https://raw.githubusercontent.com/typelith/typelith/main/install.sh | sh
```

This installs `lith` for your user, on Linux and on macOS with Apple silicon. [Getting started](docs/getting-started.md) goes from there to a first program and a first window, and says how to build from source.

## Repository

| Path | Contents |
| --- | --- |
| `packages/compiler`, `packages/host-native`, `packages/llvm` | The compiler, its access to the system, and the LLVM binding |
| `tsrs`, `crates/lith-checker` | The TypeScript checker: the pinned upstream with its patch, and its interface for the compiler |
| `packages/std` | The standard library, in TypeScript |
| other `crates/lith*` | The runtime and native capabilities, in Rust |
| `packages/lapis*`, `crates/lapis*` | Lapis UI: signals, elements, components, the editor, and the rendering engine |
| `packages/*` | Capability packages: databases, HTTP/3, camera, notifications, … |
| `examples` | Example programs |
| `formal` | The Lean model and the generators |
| `tests`, `tools` | Test programs; build scripts and checks |

The npm packages are `@typelith/*`, `@lapisui/core` and `@lapisui/*`. The command, the crates and the built-in modules are called `lith`.

## Documentation

The [documentation index](docs/README.md) lists everything. Good places to start are the [architecture overview](docs/architecture/overview.md), [the language subset](docs/language/subset.md) and [Lapis UI](docs/lapis/overview.md).

## Contributing and security

See [CONTRIBUTING.md](CONTRIBUTING.md). Report vulnerabilities as [SECURITY.md](SECURITY.md) describes.

## License

[Mozilla Public License 2.0](LICENSE), with templates and generated bindings under MIT. Programs you build can have any license. [LICENSING.md](LICENSING.md) explains the details.
