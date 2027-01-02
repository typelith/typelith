# @lapisui/camera

Take photos, show a live preview and scan barcodes in a Lapis UI program.

## Install

```sh
npm install @lapisui/camera@latest @lapisui/core@latest @lapisui/compiler@latest
```

Follow [Getting started](https://github.com/typelith/typelith/blob/main/docs/getting-started.md#installation) to install the Typelith toolchain, `lith`.

## Example

```tsx
// src/main.tsx
import { Text, Window } from "@lapisui/core";
import { getPermission } from "@lapisui/camera";

const permission = await getPermission();
const win = Window.open(() => <Text>Camera permission: {permission}</Text>, { width: 480, height: 320 });
await win.closed;
```

## Platforms

Capture, preview and scanning work on Android, macOS and the Web. Linux provides only `getPermission()`. Windows and iOS support is planned. The installed toolchain builds for Linux, macOS and the Web. Android needs a [toolchain built from source](https://github.com/typelith/typelith/blob/main/docs/getting-started.md#building-from-source), and there is none for Windows yet. See [Platforms](https://github.com/typelith/typelith/blob/main/docs/platforms/overview.md#capability-packages) for details.

| Entry | Platform | Missing |
| --- | --- | --- |
| camera | Linux | `open` cannot request permission or start a camera session |
| camera/preview | Linux | Live preview (`showPreview`) |
| camera/scanner | Linux | Barcode scanning (`scan`) |

[Media](https://github.com/typelith/typelith/blob/main/docs/platforms/media.md#camera) shows how to open the camera, show the preview and scan.

On macOS, include a nonempty `NSCameraUsageDescription` in the application bundle's `Info.plist` before calling `open()`. Close the session when you finish using the camera. The `/android-frames` entry is specific to Android.

Automated macOS tests use synthetic frames, and capture, preview and scanning with a real camera still need manual testing.
