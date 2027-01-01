# @typelith/bindgen-darwin

This package performs the calls of modules that `lith bindgen swift` generates.

The `@typelith/bindgen-darwin/cf` helpers for CoreFoundation require `"lith.ffi"` in `compilerOptions.lib`.

## Install

```sh
npm install @typelith/bindgen-darwin@latest @typelith/bindgen-runtime@latest
```

`lith`, the Typelith toolchain, compiles it: [Getting started](https://github.com/typelith/typelith/blob/main/docs/getting-started.md#installation) says how to install it.

## Example

Generate modules from a Swift interface; they import this package:

```sh
lith bindgen swift <interface> --platform macos --roots <names> -o <directory>
```

`lith bindgen --help` lists the options.

## Platforms

macOS, and iOS apps, which are built on a Mac. More: [FFI and bindgen](https://github.com/typelith/typelith/blob/main/docs/toolchain/ffi-and-bindgen.md#lith-bindgen).
