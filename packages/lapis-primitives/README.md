# @lapisui/primitives

Components of Lapis UI without a look of their own: buttons, dialogs, menus, fields and lists, with keyboard and screen reader support.

## Install

```sh
npm install @lapisui/primitives@latest @lapisui/core@latest @lapisui/compiler@latest
```

`lith`, the Typelith toolchain, compiles it: [Getting started](https://github.com/typelith/typelith/blob/main/docs/getting-started.md#installation) says how to install it.

## Example

```tsx
// src/main.tsx
import { Window } from "@lapisui/core";
import { Button } from "@lapisui/primitives";

const win = Window.open(() => <Button onClick={() => console.log("pressed")}>Press</Button>, { width: 480, height: 320 });
await win.closed;
```

The [reference of the components](https://github.com/typelith/typelith/blob/main/packages/lapis/README.md#components-lapisuiprimitives) is with that of `@lapisui/core`.

## Platforms

Built from npm on Linux and macOS, and for the Web with Vite. Android and iOS apps are not tested from npm. Windows: not supported yet, planned.
