# @lapisui/notifications

Show local notifications, handle button presses and schedule alarms.

## Install

```sh
npm install @lapisui/notifications@latest @lapisui/core@latest @lapisui/compiler@latest
```

Use the same copy of `@lapisui/core` as your application so clicking a notice can raise its window. A program without a window needs only `@lapisui/notifications`. See [Getting started](https://github.com/typelith/typelith/blob/main/docs/getting-started.md#installation) to install the Typelith toolchain.

## Example

```tsx
// src/main.tsx
import { Text, Window } from "@lapisui/core";
import { requestPermission, show } from "@lapisui/notifications";

async function notify(): Promise<void> {
  if (await requestPermission() === "granted") {
    await show({ id: "export", title: "Export complete", body: "Your report is ready." });
  }
}
const win = Window.open(() => <Text onClick={() => { void notify(); }}>Notify me</Text>, { width: 480, height: 320 });
await win.closed;
```

Use the same id to replace the notice. To receive clicks, open `interactions()` before showing the notice, call `ack()` on each interaction you handle and close the feed when done.

## Platforms

Local notifications work on Android, Linux, macOS and Windows. On the Web a service worker handles clicks. iOS support is planned. The installed toolchain builds for Linux, macOS and the Web. Android needs a [toolchain built from source](https://github.com/typelith/typelith/blob/main/docs/getting-started.md#building-from-source), and there is none for Windows yet.

| Entry | Platform | Missing |
| --- | --- | --- |
| notifications/alarm | Linux | Scheduled alarms |
| notifications/push | Android, macOS | Push notifications are available only on the Web |

`@lapisui/notifications/alarm` schedules a notice on Android and macOS. Call `canScheduleExactAlarms()` before `scheduleExact(notice, epochMs)`. Use `cancelExact(notice.id)` to cancel it before delivery.

On macOS, [package the application](https://github.com/typelith/typelith/blob/main/docs/platforms/apple.md#packaging) and ask for notification permission. An alarm keeps its target instant across time zones. It does not wake a sleeping Mac. The notice arrives when the Mac wakes.

The `/foreground` entry is for Android services. The `/push` entry supports Web Push only. See [Platforms](https://github.com/typelith/typelith/blob/main/docs/platforms/overview.md#capability-packages) for details.

Automated macOS tests cover requests and refusals, and delivery of notices, alarms and button presses still needs manual testing.
