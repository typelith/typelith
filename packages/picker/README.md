# @lapisui/picker

Let the user choose files, folders and media or a destination for saving a file.

## Install

```sh
npm install @lapisui/picker@latest @lapisui/core@latest @lapisui/compiler@latest
```

Follow [Getting started](https://github.com/typelith/typelith/blob/main/docs/getting-started.md#installation) to install the Typelith toolchain, `lith`.

## Example

```tsx
// src/main.tsx
import { Text, Window } from "@lapisui/core";
import { openFiles } from "@lapisui/picker";

async function pick(): Promise<void> {
  const selection = await openFiles();
  if (selection === null) return;
  try {
    console.log("Files selected", selection.files.length);
  } finally {
    await selection.close();
  }
}
const win = Window.open(() => <Text onClick={() => { void pick(); }}>Choose files</Text>, { width: 480, height: 320 });
await win.closed;
```

## Platforms

Implemented for Android, Linux, macOS, Windows and the Web. iOS support is planned. The installed toolchain builds for Linux, macOS and the Web. Android needs a [toolchain built from source](https://github.com/typelith/typelith/blob/main/docs/getting-started.md#building-from-source), and there is none for Windows yet. See [Platforms](https://github.com/typelith/typelith/blob/main/docs/platforms/overview.md#capability-packages) for details.

Keep the selection open until you finish reading the files. On macOS the picker combines file types into one filter and uses a sheet when a document window is available.

Automated macOS tests cover cancelled requests and panel results, and selecting files in real panels and sheets still needs manual testing.
