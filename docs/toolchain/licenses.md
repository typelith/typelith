# Licences

This document describes the licence of this repository and how `lith` lists the third-party code inside the programs it builds. It is for people who distribute a program and for people who add dependencies.

## The repository

Typelith and Lapis UI are under the [Mozilla Public License 2.0](../../LICENSE), with the exceptions listed in [LICENSING.md](../../LICENSING.md): project templates, generated bindings and `packages/bindgen-runtime` are MIT, the patch to tsrs is Apache-2.0, and third-party code keeps its own licence.

The MPL covers the files of this repository, not your program. A program compiled with Typelith may have any licence. It contains compiled parts of Typelith, so recipients must be told where their source is (MPL-2.0 §3.2(a)). The generated list does this.

## The list in a built program

`lith build` and the Vite plugin write the list of third-party components that the program **actually contains**: name, version, licence text and notices. Runtime parts that were not linked and packages that were not imported are absent.

| Product | Where the list is |
| --- | --- |
| Desktop, `lith build --release` | `<output>.licenses.txt` beside the program |
| Android APK | `assets/licenses.txt` inside the package |
| Web, `vite build` | `licenses.txt` at the site root |

A desktop build without `--release` writes no list unless the program reads it. When you distribute a desktop program, ship the file with it, or show its text in the program.

### Reading it from a program

```ts
import { licenses } from "@lapisui/app/licenses";

for (const { name, version, text } of await licenses()) show(name, version, text);
```

Only a program that imports this carries the list inside its executable. On the web it fetches `licenses.txt`; a development server has no such file and the call fails with `BUNDLE_REQUIRED`. Without Lapis UI, `thirdPartyNotices()` from `lith:process` returns the whole text. On Node it returns an empty string.

### Format

Each text is preceded by one line `==== <name> <version>` per component it covers. Components with identical text share one block. A line in a text that looks like such a header is prefixed with a space. The `LICENSES-*.txt` files written by build scripts use the same format.

## Where the entries come from

| Source | How |
| --- | --- |
| Rust runtime | When the toolchain is built, `tools/build/licenses.mjs` records which crates each object file in the runtime archives contains, and writes `licenses.json` into the prefix. A build looks up the members it linked |
| The compiler `lith` | `lith.licenses.txt` beside a release build. The TypeScript checker in it (tsrs, with the notices of TypeScript) is declared in `crates/lith-checker/Cargo.toml`, and `tools/build/checker-archive.mjs` compares our copies of its texts with upstream |
| Rust standard library | The notices in the Rust toolchain's `COPYRIGHT-library.html` |
| npm packages | `LICENSE*`, `NOTICE*`, `COPYING*` of a non-private package in `node_modules` whose module is in the program |
| Code built outside Cargo | A crate's build script writes `LICENSES-<name>.txt` in `OUT_DIR`; listed when the program links that crate |
| Android runtime | An archive without shards, with `liblith.symbols.bin` and `licenses.json` beside it (`tools/platform-env/android-prefix.sh`) |
| A native module of your own | The `LICENSES-*.txt` beside its archive, when the program links it. Without one the build warns |
| An archive with a runtime | With `licenses.json` and `liblith.symbols.bin` beside it, listed by link. Without them the whole runtime is listed, plus any `LICENSES-*.txt` beside the archive |
| Linux audio and video | `liblapis_av.so` is copied beside the program only when needed, with its notices. See [media](../platforms/media.md) |

The crate attribution errs on the side of listing more: it uses the symbols and source paths found in each object, and code that was fully inlined is charged to the crate that depends on it. Procedural macros, build dependencies and test dependencies are not listed.

`tools/platform-env/windows-build.ps1` writes no licence data for the Windows runtime, and a release build warns that the licences of the runtime are not known.

## When a text is missing

The build completes and prints a warning naming the component. That component is not in the list, so add it yourself.

Some crates are published without a licence file. Those available under Apache-2.0 get the standard text. For others, the upstream text is stored in `crates/lith-prebuild/licenses/` with its repository and commit in `sources.json`.

## Adding third-party material

### In this repository

- npm side: a `lith-licenses.json` at the package root. `uses` names modules, directories (ending in `/`), exports (`module#name`) or bundled files; the entry is listed only if the program uses one of them.
- Rust side: `[package.metadata.licenses]` in `Cargo.toml`, as `"name version" = "file"`.
- **Ported or rewritten code is listed the same way**, with "ported code" in the name. When you write code from someone else's, add the entry in the same change.

### In an application

If an application bundles fonts (`.ttf`, `.otf`, `.ttc`, `.otc`, `.woff`, `.woff2`, `.eot`) or models (`.onnx`, `.ort`, `.gguf`, `.tflite`, `.safetensors`, `.mlmodel`, `.traineddata`), declare them in `lith-licenses.json` beside its `package.json`:

```json
[{ "name": "Noto Sans SC", "version": "2.004", "file": "fonts/LICENSE", "uses": ["fonts/NotoSansSC-Regular.otf"] }]
```

An undeclared file gives a warning. Files from a public npm package use that package's licence. Declare your own fonts too, naming the owner.

## Not listed

- Compiler builtins (compiler-rt): the LLVM exception allows linking them without notices.
- Your application's own images, audio and other assets.
