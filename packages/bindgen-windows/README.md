# @typelith/bindgen-windows

What modules for Windows need beside the functions that `lith bindgen winmd` writes for them: UTF-16 text, memory with an address that stays, fields of structs, GUIDs and the last error.

## Install

```sh
npm install @typelith/bindgen-windows@latest
```

`lith`, the Typelith toolchain, compiles it: [Getting started](https://github.com/typelith/typelith/blob/main/docs/getting-started.md#installation) says how to install it.

## Example

Write the functions that you call from the metadata of Microsoft, which is in the NuGet package Microsoft.Windows.SDK.Win32Metadata:

```sh
lith bindgen winmd Windows.Win32.winmd --roots SetEnvironmentVariableW -o .
```

```ts
import { lastError, wide } from "@typelith/bindgen-windows/win32";
import { SetEnvironmentVariableW } from "./src/gen/windows.gen.ts";

if (!SetEnvironmentVariableW(wide("GREETING"), wide("hello"))) throw new Error(`error ${lastError()}`);
```

The classes that the same command writes, and those that you declare yourself with `winrt` and `wincom` of `lith:ffi`, do not need this package.

## Platforms

Windows. The installation has no `lith` for Windows yet (not supported yet, planned). More: [FFI and bindgen](https://github.com/typelith/typelith/blob/main/docs/toolchain/ffi-and-bindgen.md#lith-bindgen).
