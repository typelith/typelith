# @lapisui/capability-types

The types and errors that the capability packages of Lapis UI share, such as `PlatformError`.

## Install

```sh
npm install @lapisui/capability-types@latest
```

A capability package brings it along; install it to name its types in your own code. `lith`, the Typelith toolchain, compiles it: [Getting started](https://github.com/typelith/typelith/blob/main/docs/getting-started.md#installation) says how to install it.

## Example

```ts
// src/main.ts
import { PlatformError } from "@lapisui/capability-types";

const error = new PlatformError("UNSUPPORTED_OS", "no fingerprint reader");
console.log(error.code);
```

It prints `UNSUPPORTED_OS`.

## Platforms

It is TypeScript without a platform part. A program with it is built and run from npm on Linux and macOS.
