# Platforms

This document lists what works on each platform, and how capability packages choose an implementation. It is for application writers deciding what they can ship and for contributors adding a platform.

## Compile targets

| Target | Host that builds | Runs | Cross build |
| --- | --- | --- | --- |
| Linux x86-64, AArch64 | the same | yes | `--target` for build and check only |
| macOS AArch64 (14.0 or later) | macOS AArch64 | yes | |
| iOS 17.0 or later, device and simulator | macOS with Xcode | packaged app | yes |
| Android (API 29 or later), AArch64 and x86-64 | Linux or macOS with the NDK | packaged app (APK) | yes |
| Windows x86-64 MSVC | Windows, with a toolchain built there | not supported yet, planned | checking only from other hosts |
| Cortex-M33 (`thumbv8m.main-none-eabihf`) | | simulator only | [embedded32.md](embedded32.md) |

The published toolchain includes the Android host sources but does not yet include the Android runtime needed to build an APK.

No toolchain for Windows is published. Macros have not run there, and typed calls of `JSON`, `lith:serde` and `lith:ffi` are macros.

The web is not a compile target. A web build is ordinary JavaScript in a browser; the same application sources use the `browser` package condition.

## The UI engine

| | Linux | macOS | Windows | iOS | Android |
| --- | --- | --- | --- | --- | --- |
| Windows | Wayland, X11 fallback | AppKit | Win32 | UIKit | Activity |
| Drawing | Vulkan, CPU fallback | Metal | Vulkan, CPU fallback | Metal | Vulkan, CPU fallback |
| Text | Rust shaping, fontconfig | CoreText | Rust shaping | CoreText | Rust shaping |
| Input method | text-input-v3, XIM | NSTextInputClient | TSF, IMM32 | UITextInput | InputConnection |
| Screen reader | AT-SPI | VoiceOver (AccessKit) | UI Automation | UIKit | Android accessibility |
| External textures | copied through the CPU | zero copy | copied through the CPU | zero copy | copied through the CPU |

## Platform conditions

Capability packages map `#host` in `package.json` to one file per platform. Conditions, most specific first:

```
lith-ios, lith-macos, lith-darwin, lith-android, lith-windows, lith-linux, browser, default
```

The compiler adds `lith` and the target's `lith-<os>` condition. These names are reserved; a project's own custom conditions cannot take them over.

A platform without an implementation throws `PlatformError`: `unimplemented.ts` with `NOT_IMPLEMENTED` (the platform has the facility, the package does not use it), `unsupported.ts` with `UNSUPPORTED_OS` (the platform has no such facility). A stub is not a silent no-op, and every call site can catch it.

## Capability packages

Names are `@lapisui/<name>`; a path after the name is a separate entry of the package.

| Mark | Meaning |
| --- | --- |
| yes | Every function of the entry has an implementation. |
| partial | Some functions, or a main use of one, reject. The notes say which. |
| planned | iOS and Windows: not supported yet, planned. Every function rejects with `NOT_IMPLEMENTED`. |
| no | The platform has such a facility, but the package does not use it yet: every function rejects with `NOT_IMPLEMENTED`. |
| none | The platform has no such facility: every function rejects with `UNSUPPORTED_OS`. |

Single functions follow the same rule, `NOT_IMPLEMENTED` or `UNSUPPORTED_OS`. An implementation can still refuse at run time: without a permission, a device, a system service or a browser API (`UNSUPPORTED_OS` when this machine lacks the service or API), or for an option that the platform cannot honour (`UNSUPPORTED_OPTION`). Three answers are values instead of errors: `canShare()` is `false` where sharing is not implemented, `autostartStatus()` is `"unsupported"` on Android, the Web and macOS outside a bundle, and on Linux `isPasskeySupported()` is `false`.

| Package | Android | Linux | Windows | macOS | iOS | Web |
| --- | --- | --- | --- | --- | --- | --- |
| app | partial | partial | partial | partial | planned | partial |
| app/licenses | yes | yes | yes | yes | yes | yes |
| audio | yes | yes | planned | no | planned | yes |
| audio/record | partial | no | planned | no | planned | partial |
| background | yes | no | planned | no | planned | no |
| biometrics | yes | yes | yes | yes | planned | none |
| bluetooth | yes | yes | planned | yes | planned | yes |
| browser | yes | partial | partial | no | planned | partial |
| calendar | yes | none | planned | no | planned | none |
| calendar/full | yes | none | planned | yes | planned | none |
| camera | yes | partial | planned | yes | planned | yes |
| camera/preview | yes | no | planned | yes | planned | yes |
| camera/scanner | yes | no | planned | yes | planned | yes |
| clipboard | yes | yes | yes | yes | planned | yes |
| contacts | yes | none | planned | no | planned | no |
| contacts/full | yes | none | planned | yes | planned | none |
| device/power | yes | yes | yes | yes | planned | yes |
| device/network | yes | yes | yes | yes | planned | yes |
| keychain | yes | yes | yes | yes | planned | none |
| keychain/signing | yes | yes | yes | yes | planned | yes |
| keychain/biometric | yes | none | yes | yes | planned | none |
| location | yes | yes | planned | yes | planned | yes |
| location/background | partial | none | planned | no | planned | none |
| media-library | yes | no | planned | no | planned | none |
| media-library/manage | yes | none | planned | no | planned | none |
| nfc | yes | no | planned | none | planned | yes |
| notifications | yes | yes | yes | yes | planned | partial |
| notifications/alarm | yes | no | planned | yes | planned | none |
| notifications/foreground | yes | none | none | none | none | none |
| notifications/push | no | none | planned | no | planned | yes |
| passkeys | yes | none | yes | no | planned | yes |
| picker | yes | yes | yes | yes | planned | yes |
| play-billing | no | none | none | none | none | none |
| sensors | yes | partial | planned | no | planned | partial |
| share | yes | partial | partial | no | planned | yes |
| shortcut | yes | yes | yes | partial | partial | yes |
| speech | yes | no | planned | yes | planned | no |
| speech/recognize | yes | none | planned | no | planned | no |
| storekit | none | none | none | partial | planned | none |
| tray | none | yes | yes | no | none | none |
| video | partial | partial | planned | no | planned | yes |
| video/preview | yes | yes | planned | no | planned | yes |
| webview | no | no | planned | no | planned | yes |
| window | partial | partial | partial | partial | partial | yes |
| window/web | none | none | none | none | none | yes |

### What may be published

A capability package may go to npm with missing features. For Linux, macOS and Android, a package without `"private": true` must list every entry that rejects with `NOT_IMPLEMENTED`, even for just one function or option. A facility the platform lacks (`UNSUPPORTED_OS`) does not count.

Use a Markdown table in the package's README with the columns `Entry | Platform | Missing`. Copy entry names from the table above, separate platforms with a comma and a space, and say what is missing. Omit the table when there are no gaps.

The `capability-platforms` check compares the platform maps and hosts with the table above and the notes below. It also checks that each published package's README lists all the gaps it finds and no others. A limitation visible only to a person may also appear in the README if the table says "partial" and the notes explain it.

### What "partial" leaves out

| Entry | Platform | Rejects |
| --- | --- | --- |
| app | Android | `NOT_IMPLEMENTED`: review, completion. `UNSUPPORTED_OS`: badge, reveal |
| app | Linux | `NOT_IMPLEMENTED`: badge. `UNSUPPORTED_OS`: open settings, review, alert, confirm |
| app | Windows | `NOT_IMPLEMENTED`: badge, review, deep links, open items. `UNSUPPORTED_OS`: open settings |
| app | macOS | `openSettings` rejects with `UNSUPPORTED_OS` because macOS has no settings page for a single app. `requestReview` requires a bundle with an App Store receipt or rejects with `UNSUPPORTED_OS`. Login items require a bundle and reject `args` with `UNSUPPORTED_OPTION`. |
| app | Web | `UNSUPPORTED_OS`: open settings, reveal, deep links, open items, single instance, review, completion |
| audio/record | Android, Web | `NOT_IMPLEMENTED`: `openPcmStream` |
| browser | Linux, Windows | There is no in-app browser: `openInApp` opens the system browser only with `fallback: "external"`; sign-in uses a loopback redirect |
| browser | Web | `openInApp` needs `fallback: "external"`; sign-in takes a same-origin fixed redirect |
| camera | Linux | `NOT_IMPLEMENTED`: `open`. `getPermission` answers but nothing can ask for the permission |
| location/background | Android | `NOT_IMPLEMENTED`: `watchBackground` |
| notifications | Web | `UNSUPPORTED_OS`: channels, interactions (a service worker handles clicks itself) |
| sensors | Linux | `NOT_IMPLEMENTED`: raw motion samples and steps; only orientations work |
| sensors | Web | `UNSUPPORTED_OS`: steps |
| share | Linux | There is no share sheet: only a mail draft, with `fallback: "email"` |
| share | Windows | `NOT_IMPLEMENTED`: files |
| shortcut | macOS | `NOT_IMPLEMENTED`: global scope |
| shortcut | iOS | No global scope. In the app scope only a few special keys reach the handler |
| storekit | macOS | `NOT_IMPLEMENTED`: refund requests, `confirmIn`, promotional offers |
| video | Android | `NOT_IMPLEMENTED`: picture in picture |
| video | Linux | `UNSUPPORTED_OS`: picture in picture |
| window | Android | `UNSUPPORTED_OS` for `activate` |
| window | Linux, Windows, macOS | `setTitleBar`, `beginMove`, `minimize`, `toggleMaximize` and `showMenu` require Wayland. Other desktops reject with `UNSUPPORTED_OS` |
| window | iOS | `NOT_IMPLEMENTED` for `setTitle` and `activate` |

Import `currentWindow` from `@lapisui/window`. On macOS, `setTitle` updates the title bar and the Window menu. A surface mounted in another application's window cannot rename it (`NOT_IMPLEMENTED`) or activate it (`UNSUPPORTED_OS`). Pass the event's `userAction` to `activate` to restore the window and request focus. Without an action, or if macOS declines activation, the app asks for attention in the Dock. Capture protection returns `"unsupported"` on macOS.

Only `@lapisui/window/web` exports `openWindow`. It opens a browser popup with an optional same-origin HTTP(S) route. Outside the browser it rejects with `UNSUPPORTED_OS`.

On macOS, `sensors` is marked "no" for its orientations only: motion samples and steps are `UNSUPPORTED_OS` there.

On macOS, `keychain` stores generic passwords in the default file-based keychain. On macOS and Linux, `keychain/signing` uses Web Crypto with a PKCS#8 key in the unlocked keychain or keyring. Both report `keychain` protection.

On macOS, Linux and Windows, `keychain` accepts both `afterFirstUnlock` options. Both `whenUnlocked` options reject with `UNSUPPORTED_OPTION` because a screen lock can leave the store open. Android uses a key that requires an unlocked device for those items.

### Launching a macOS app

In the application bundle’s `Info.plist`, list custom schemes in `CFBundleURLTypes`. Each dictionary needs a `CFBundleURLName` and a `CFBundleURLSchemes` array of scheme names without the colon. For documents, add dictionaries to `CFBundleDocumentTypes` with a `CFBundleTypeName`, a `CFBundleTypeRole` such as `Viewer` and an `LSItemContentTypes` array of type identifiers such as `public.plain-text`.

The standalone Lapis window host installs the application delegate when the first window opens. It queues links and document groups even before the first reader. Acknowledgement is per consumer and lasts for the process. The feeds also take command-line URLs and files, including arguments forwarded by a second instance with the same scope. Treat all of them as untrusted.

A login item awaiting approval reports `"disabled"`. Only the user can approve it. A review request asks StoreKit to decide whether to show a prompt.

### Calls that succeed but do less than asked

| Platform | Behaviour |
| --- | --- |
| iOS | A build accepts `backgroundTasks` in `lapis.app.json` and declares them, but nothing runs them; `schedule` rejects |
| Android | Android 15 and later put several notices of an application into one group. A click on the group opens the application and gives no `interactions()` event |
| Windows | `notifications.createChannel` does nothing and `channelId` is ignored |
| Windows | `biometrics` with `biometric-only`, the default, also accepts the Hello PIN |
| macOS, Windows | `keychain/biometric` asks for Touch ID or Hello before each operation. The item has ordinary access controls. Other clients with access can read it without this prompt |
| Windows | Passkey option `residentKey: "preferred"` has no effect |
| Linux | `notifications.cancel`, and replacing by id, miss notices of an earlier run |
| Linux | On GNOME a click on a notification raises the window only of an installed program: one with a `.desktop` file that has the name of the program's file, or that name as its `StartupWMClass`. Another window only asks for attention |
| Linux | Indeterminate progress draws no bar; a reply button is a plain button |
| Linux | `biometrics` shows no prompt: `reason` is not displayed |
| macOS | `interactions({ activateWindow: false })` has no effect |
| Linux, Web | `setNowPlaying` resolves without effect where there is no session bus or `mediaSession` |
| Web | A Bluetooth `scan` without `services` can connect, but the browser refuses every read and write |

Also:

- Linux audio and video playback use `liblapis_av.so`, built by `node crates/lapis-av/native/build.mjs`, and PulseAudio.
- Linux implementations reach system services over D-Bus (portals, BlueZ, Secret Service and others), so they need a desktop session that provides them.
- GeoClue needs an agent in the session that may allow programs (GNOME has one; elsewhere `geoclue-demo-agent`). Without one, `location` says `denied` after five seconds.
- The clipboard on Wayland needs a compositor with data-control (Sway, KDE Plasma) or Xwayland (GNOME).
- Passkeys on Android need Android 14 (API 34) and a credential provider.
- On macOS, `picker` shows a sheet on the main or key window, falling back to another visible document window or a standalone panel. The panel combines file types into one filter. An unknown MIME type without extensions leaves the panel unfiltered. On Linux, macOS and Android, `pickMedia` rejects a selection over `maxItems` with `UNSUPPORTED_OPTION`.
- On macOS, `camera.open` requires a nonempty `NSCameraUsageDescription` in Info.plist. Scanning supports the barcode formats offered by the camera. An interruption or disconnect ends the session with `HARDWARE_UNAVAILABLE`.
- macOS `storekit`, `notifications` and the full calendar and contacts permissions need an application bundle and fail with `BUNDLE_REQUIRED` otherwise.
- On macOS, `device/power` reports the internal battery as a fraction. External power counts as charging even at full charge. Both battery fields are `null` without an internal battery. `watchPower` follows Foundation thermal and power state notifications and IOKit power source notifications. If the latter cannot be registered it checks every 30 seconds until closed. `keepAwake` prevents idle display sleep.
- On macOS, `device/network` reports a satisfied path as `unknown` because the system gives no internet validation result. An expensive or constrained path is metered. `watchDefaultNetwork` compares the first interface and the gateways without asking for location access. Two Wi-Fi networks with the same interface and gateways can look alike.
- macOS `storekit`, `notifications`, `notifications/alarm` and the full calendar and contacts permissions need an application bundle and fail with `BUNDLE_REQUIRED` otherwise.
- On macOS, `scheduleExact` needs notification permission. It uses the seconds remaining until the requested instant, so changing the time zone does not move the alarm. An alarm does not wake a sleeping Mac. The notice arrives when the Mac wakes.
- Immediate and scheduled notices on macOS share identifiers. A new request replaces a pending request with the same id. `cancelExact` removes only a pending request. `cancel` also removes a delivered notice.
- On macOS, a custom icon, inline reply, ongoing notice or progress bar gives `UNSUPPORTED_OPTION`. A low importance channel is silent.

## Platform toolkits

| Package | Purpose |
| --- | --- |
| `@typelith/bindgen-android` | JNI transport for Android bindings |
| `@typelith/bindgen-darwin` | Swift transport and CoreFoundation helpers for Apple bindings |
| `@typelith/bindgen-windows` | WinRT and Win32 transport |
| `@typelith/bindgen-dbus` | Shared D-Bus connections, signal loops, error mapping and XDG portal helpers over `dbus` of `lith:ffi` |

How bindings are generated is in [FFI and bindgen](../toolchain/ffi-and-bindgen.md).

## Adding a platform implementation

1. Write the contract first (`contract.d.ts`); every host file satisfies it.
2. Add a host file and its condition in the package's `imports`.
3. Until it works, keep a file that rejects with a typed `PlatformError`. Never return a default or fake success.
4. Put platform `unsafe` in `lapis-host`, `lapis-gpu` or `lith-core`, never in the capability package.
5. Keep facilities that need a permission out of `lapis-host`. They belong in a package, so that a program that does not import it links none of their symbols and declares no permission.

Apple-specific packaging is in [apple.md](apple.md).
