# @typelith/bindgen-runtime

Install this only with modules that `lith bindgen` generates: it is the codec and the transport that they call.

## Install

```sh
npm install @typelith/bindgen-runtime@latest
```

`lith`, the Typelith toolchain, compiles it: [Getting started](https://github.com/typelith/typelith/blob/main/docs/getting-started.md#installation) says how to install it.

## Example

A generated module imports it. Platform packages (`@typelith/bindgen-darwin`, `@typelith/bindgen-android`, `@typelith/bindgen-windows`) provide the transport.

## Platforms

Those of the generated module that imports it. More: [FFI and bindgen](https://github.com/typelith/typelith/blob/main/docs/toolchain/ffi-and-bindgen.md#lith-bindgen).
