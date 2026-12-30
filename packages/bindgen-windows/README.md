# @typelith/bindgen-windows

Install this only with modules that `lith bindgen winmd` generates: it performs their calls.

## Install

```sh
npm install @typelith/bindgen-windows@latest @typelith/bindgen-runtime@latest
```

`lith`, the Typelith toolchain, compiles it: [Getting started](https://github.com/typelith/typelith/blob/main/docs/getting-started.md#installation) says how to install it.

## Example

Generate modules from Windows metadata; they import this package:

```sh
lith bindgen winmd <file.winmd> --roots <names> -o <directory>
```

`lith bindgen --help` lists the options.

## Platforms

Windows. The installation has no `lith` for Windows yet (not supported yet, planned). More: [FFI and bindgen](https://github.com/typelith/typelith/blob/main/docs/toolchain/ffi-and-bindgen.md#lith-bindgen).
