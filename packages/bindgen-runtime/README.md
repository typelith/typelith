# @typelith/bindgen-runtime

`PlatformError`, and the types of what the capability packages hand out: `Lease`, `Feed`, `Source`. They depend on it, so an application installs it only to name these itself.

## Install

```sh
npm install @typelith/bindgen-runtime@latest
```

`lith`, the Typelith toolchain, compiles it: [Getting started](https://github.com/typelith/typelith/blob/main/docs/getting-started.md#installation) says how to install it.

## Example

```ts
import { PlatformError } from "@typelith/bindgen-runtime/error";

const refused = (error: unknown): boolean => error instanceof PlatformError && error.code === "PERMISSION_DENIED";

console.log(refused(new PlatformError("PERMISSION_DENIED")));
```

## Platforms

All, and browsers.
