# @lapisui/window

Set the title, request focus and handle close requests for the window of a Lapis UI program.

## Install

```sh
npm install @lapisui/window@latest @lapisui/core@latest @lapisui/compiler@latest
```

Follow [Getting started](https://github.com/typelith/typelith/blob/main/docs/getting-started.md#installation) to install the Typelith toolchain, `lith`.

## Example

```tsx
// src/main.tsx
import { render, Text } from "@lapisui/core";
import { currentWindow } from "@lapisui/window";

const app = render(() => <Text>Draft</Text>, { width: 480, height: 320 });
await currentWindow().setTitle("Notes");
await app.closed;
```

## Platforms

Window controls vary across Android, Linux, macOS, Windows and the Web. iOS support is planned. The installed toolchain builds for Linux, macOS and the Web. Android needs a [toolchain built from source](https://github.com/typelith/typelith/blob/main/docs/getting-started.md#building-from-source), and there is none for Windows yet. See [Platforms](https://github.com/typelith/typelith/blob/main/docs/platforms/overview.md#capability-packages) for details.

| Entry | Platform | Missing |
| --- | --- | --- |
| window | Linux, macOS | `setTitle` needs a live native window. It rejects with `NOT_IMPLEMENTED` on an offscreen surface. |

Call `currentWindow()` after `render()`. On macOS a surface embedded in another application's window cannot change its title. On Android only the user can bring an app forward, so `activate()` rejects with `UNSUPPORTED_OS`. Custom title bars require Wayland. The `/web` entry opens browser popups.

Automated macOS tests use an offscreen window, and focus changes and requests for attention in the Dock still need manual testing.
