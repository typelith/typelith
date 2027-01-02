# @typelith/bindgen-android

Shared Android JNI helpers over `jni` of `lith:ffi` (`context`, `document`, `errors`, `resources`).

## Install

```sh
npm install @typelith/bindgen-android@latest @typelith/bindgen-runtime@latest
```

`lith`, the Typelith toolchain, compiles it: [Getting started](https://github.com/typelith/typelith/blob/main/docs/getting-started.md#installation) says how to install it.

## Example

Generate typed Java classes over `jni` of `lith:ffi` from a jar, aar or class file:

```sh
lith bindgen android <library.jar> --roots <names> -o <directory>
```

`lith bindgen --help` lists the options.

## Platforms

Android, in apps built with the NDK. More: [FFI and bindgen](https://github.com/typelith/typelith/blob/main/docs/toolchain/ffi-and-bindgen.md#lith-bindgen).
