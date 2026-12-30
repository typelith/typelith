# @typelith/image

Reads the size of an image without decoding it, and shrinks images, without a user interface.

## Install

```sh
npm install @typelith/image@latest
```

`lith`, the Typelith toolchain, compiles it: [Getting started](https://github.com/typelith/typelith/blob/main/docs/getting-started.md#installation) says how to install it.

## Example

```ts
// src/main.ts
import { probeImage } from "@typelith/image";

const png = Uint8Array.fromBase64("iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAYAAAC56t6BAAAAE0lEQVR4nGP8z8Dwn4GBgYEJRAAADigCAXyDTmgAAAAASUVORK5CYII=");
const info = await probeImage(png);
console.log(info.width, info.height);
```

It prints `2 3`.

## Platforms

Native programs are built and run from npm on Linux and macOS, and a Vite build takes the package. Android, iOS and Windows are not tested from npm.
