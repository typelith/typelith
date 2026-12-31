# Licensing

Typelith and Lapis are licensed under the [Mozilla Public License 2.0](LICENSE), with the exceptions below.

| Files | License |
| --- | --- |
| Everything not named here | [MPL-2.0](LICENSE) |
| Project templates of `lith init` (`packages/compiler/src/driver/commands/templates.json`) | [MIT](LICENSES/MIT.txt) |
| Output of `lith bindgen`, the runtime files it copies beside that output (`transport.ts`, `bincode-le.ts`, `binding.ts`), and `LithBindgen.swift`, which is compiled into a program with it | [MIT](LICENSES/MIT.txt) |
| `packages/bindgen-runtime` | [MIT](LICENSES/MIT.txt) |
| `liblith_orc_remote` of a toolchain has code from the headers of LLVM | [Apache-2.0 with LLVM exceptions](LICENSES/LLVM.txt), as upstream |
| `tsrs/typelith.patch`, changes of Typelith to files of oxc-project/tsrs and one new file | [Apache-2.0](LICENSES/Apache-2.0.txt), as upstream |
| `packages/std/lib/*.d.ts` adapted from TypeScript's library declarations, as their first line says | [Apache-2.0](packages/std/licenses/typescript.txt), as upstream; changed by Typelith |
| `tests/webcrypto/wyche-*`, `tests/wpt/webcrypto`: vectors of C2SP/wycheproof | [Apache-2.0](LICENSES/Apache-2.0.txt), as upstream |
| `tests/**/wpt-*`, `tests/wpt`: ported from web-platform-tests | [BSD-3-Clause](tests/wpt/LICENSE.md) |
| Third-party code and test suites | The license beside them: `licenses/`, `lith-licenses.json`, `[package.metadata.licenses]` in a `Cargo.toml`, or a `LICENSE` file in their directory |

## What this means for a program you build

The MPL covers the files of this repository, not your program. A program compiled with Typelith can have any license, and
its own source stays yours.

- A binary contains compiled parts of Typelith. MPL-2.0 §3.2(a) asks you to tell recipients where that source is.
  `lith build --release` writes it into `<output>.licenses.txt`; pass that file on, or show the same text in the program
  with `licenses()` of the app package. See [docs/toolchain/licenses.md](docs/toolchain/licenses.md).
- If you change a file of this repository and distribute the result, publish the changed file under the MPL.
- Templates and generated bindings are MIT, so you can commit and edit them in a private repository.
