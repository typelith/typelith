# @lapisui/device

Read battery, thermal and network status, watch for changes and keep the display awake.

## Install

```sh
npm install @lapisui/device@latest @lapisui/core@latest @lapisui/compiler@latest
```

Follow [Getting started](https://github.com/typelith/typelith/blob/main/docs/getting-started.md#installation) to install the Typelith toolchain, `lith`.

## Example

```tsx
// src/main.tsx
import { render, Text } from "@lapisui/core";
import { powerStatus } from "@lapisui/device/power";

const power = await powerStatus();
const label = power.batteryLevel === null ? "Battery level unavailable" : Math.round(power.batteryLevel * 100) + "%";
const app = render(() => <Text>{label}</Text>, { width: 480, height: 320 });
await app.closed;
```

## Platforms

The `/power` and `/network` entries work on Android, Linux, macOS, Windows and the Web. iOS support is planned. The installed toolchain builds for Linux, macOS and the Web. Android needs a [toolchain built from source](https://github.com/typelith/typelith/blob/main/docs/getting-started.md#building-from-source), and there is none for Windows yet. See [Platforms](https://github.com/typelith/typelith/blob/main/docs/platforms/overview.md#capability-packages) for details.

On macOS, battery level and charging status are `null` without an internal battery. A working network path reports `internet: "unknown"` because the system does not verify internet access.

Automated macOS tests cover snapshots and feeds, and changes in Wi-Fi and power supply still need manual testing.
