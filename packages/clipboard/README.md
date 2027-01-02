# @lapisui/clipboard

Text, HTML and images on the system clipboard, for Lapis UI programs.

## Install

```sh
npm install @lapisui/clipboard@latest @lapisui/core@latest @lapisui/compiler@latest
```

`lith`, the Typelith toolchain, compiles it: [Getting started](https://github.com/typelith/typelith/blob/main/docs/getting-started.md#installation) says how to install it.

## Example

```tsx
// src/main.tsx
import { Text, Window } from "@lapisui/core";
import { writeText } from "@lapisui/clipboard";

const win = Window.open(() => <Text onClick={() => { void writeText("Hello"); }}>Copy</Text>, { width: 480, height: 320 });
await win.closed;
```

## Platforms

Implemented for Android, Linux, macOS, Windows and the Web. iOS: not supported yet, planned. The installed toolchain builds for Linux, macOS and the Web. Android needs a [toolchain built from source](https://github.com/typelith/typelith/blob/main/docs/getting-started.md#building-from-source), and there is none for Windows yet. [Platforms](https://github.com/typelith/typelith/blob/main/docs/platforms/overview.md#capability-packages) has the details.
