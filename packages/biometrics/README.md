# @lapisui/biometrics

Asks the user for a fingerprint, a face or the like, in Lapis UI programs.

## Install

```sh
npm install @lapisui/biometrics@latest @lapisui/core@latest @lapisui/compiler@latest
```

`lith`, the Typelith toolchain, compiles it: [Getting started](https://github.com/typelith/typelith/blob/main/docs/getting-started.md#installation) says how to install it.

## Example

```tsx
// src/main.tsx
import { Text, Window } from "@lapisui/core";
import { authenticate } from "@lapisui/biometrics";

const unlock = async (): Promise<void> => {
  if (await authenticate({ reason: "Unlock the notes" })) console.log("unlocked");
};
const win = Window.open(() => <Text onClick={() => { void unlock(); }}>Unlock</Text>, { width: 480, height: 320 });
await win.closed;
```

## Platforms

Implemented for Android, Linux, macOS and Windows; the Web has no such facility. iOS: not supported yet, planned. The installed toolchain builds for Linux, macOS and the Web. Android needs a [toolchain built from source](https://github.com/typelith/typelith/blob/main/docs/getting-started.md#building-from-source), and there is none for Windows yet. [Platforms](https://github.com/typelith/typelith/blob/main/docs/platforms/overview.md#capability-packages) has the details.
