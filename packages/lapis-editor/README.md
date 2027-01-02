# @lapisui/editor

A rich text editor for Lapis UI, on the Web and in native programs.

## Install

```sh
npm install @lapisui/editor@latest @lapisui/core@latest @lapisui/compiler@latest
```

`lith`, the Typelith toolchain, compiles it: [Getting started](https://github.com/typelith/typelith/blob/main/docs/getting-started.md#installation) says how to install it.

## Example

```tsx
// src/main.tsx
import { Window } from "@lapisui/core";
import { editor } from "@lapisui/editor";

const schema = editor.schema({
  nodes: [{ name: "doc", content: "block+" }, { name: "paragraph", group: "block", content: "inline*" }],
  marks: [],
});
const doc = schema.doc([schema.node("paragraph", {}, [schema.text("Type here.")])]);
const win = Window.open(() => editor.Editor({ schema, doc, now: () => Date.now() }, () => {}), { width: 480, height: 320 });
await win.closed;
```

[Text and editing](https://github.com/typelith/typelith/blob/main/docs/lapis/text-and-editing.md) describes the editor.

## Platforms

Built from npm on Linux and macOS, and for the Web with Vite. Android and iOS apps are not tested from npm. Windows: not supported yet, planned.
