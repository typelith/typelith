# @lapisui/app

Read application information, handle links and files at launch, and manage login items and single instances.

## Install

```sh
npm install @lapisui/app@latest @lapisui/core@latest @lapisui/compiler@latest
```

Follow [Getting started](https://github.com/typelith/typelith/blob/main/docs/getting-started.md#installation) to install the Typelith toolchain, `lith`.

## Example

```tsx
// src/main.tsx
import { Text, Window } from "@lapisui/core";
import { info } from "@lapisui/app";

const application = await info();
const win = Window.open(() => <Text>{application.packaging}</Text>, { width: 480, height: 320 });
await win.closed;
```

## Platforms

Features vary across Android, Linux, macOS, Windows and the Web. iOS support is planned. The installed toolchain builds for Linux, macOS and the Web. Android needs a [toolchain built from source](https://github.com/typelith/typelith/blob/main/docs/getting-started.md#building-from-source), and there is none for Windows yet. See [Platforms](https://github.com/typelith/typelith/blob/main/docs/platforms/overview.md#capability-packages) for details.

| Entry | Platform | Missing |
| --- | --- | --- |
| app | Linux | Launcher badges (`setBadge`) |
| app/review | Android | In-app review (`requestReview`) |

On macOS, login items need an application bundle and reject `args`. Review requests also need an App Store receipt. On Windows, badges and reviews are still planned, and `launches()` covers command-line and single-instance launches.

On macOS, tests run automatically without a desktop session, and the Dock, login items, dialogs and review prompts still need manual testing.
