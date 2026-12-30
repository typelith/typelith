# Apple platforms

This document covers how a Lapis UI program runs on macOS and iOS, how it is built and packaged, and how a host application embeds it. It is for people shipping to Apple platforms and for contributors to `lapis-host`.

## Requirements

Apple Silicon Mac, Xcode, LLVM 23 (with `llvm-ar` and `llvm-nm`), Node 26, a built `lith` (see [getting started](../getting-started.md)) and, for iOS, both iOS Rust targets. Deployment targets are macOS 14.0 and iOS 17.0.

## The surface kernel

The Apple host is a small kernel under `crates/lapis-host/native` in Objective-C (ARC), C and Rust. It does not use the Swift runtime. It contains:

- the canvas, display clock and lifecycle gate,
- window metrics, input, the text input protocol and accessibility,
- surface effects: menus, cursor, haptics, status bar,
- the host entry points.

It contains no symbols that reach protected resources (camera, location, contacts and so on). Those live in capability packages, so an application that does not use them does not declare them.

### Threads and launch

The process main thread belongs to the platform. A standalone program creates a second thread (8 MiB stack) for itself and runs a loop on the main thread. On macOS the runtime does this for every program (`lith_main_thread`, `crates/lith-core/main_thread.m`): it runs the run loop, which serves the main queue and the main actor, and a program with windows registers its AppKit loop with it (`lith_main_host`), so a program without windows links neither AppKit nor the UI archives. On iOS `lith_darwin_main` of the UI host does it and runs the UIKit loop. The isolate is created on the program thread and never migrates. Work for the main thread is queued, not called directly. The consumer detaches one request before running it, so AppKit may re-enter or run a nested loop.

On macOS, Quit is routed through the same session shutdown as the close button. If the program sets no menu bar, the host installs a default menu.

### Surface phases

The native presenter keeps the same control word as the GPU layer: `(epoch << 8) | phase`. Only the main thread writes it. A transition advances the epoch, so stale frames are dropped. On iOS, going to the background waits for submitted command buffers to be scheduled before returning.

Frames are paced by `CADisplayLink`. On macOS the link runs on its own `lith-vsync` thread, up to 120 frames per second; `LITH_UI_MAX_FPS` lowers the cap.

## Building

```sh
lith build --target aarch64-apple-ios-sim \
  --project examples/ios-todolist/tsconfig.json --release -o TodoList
```

Device and simulator are different Mach-O platforms and need separate builds. Cross compiling needs a prepared toolchain prefix (`LITH_HOME`). Apple builds link the SDK's SQLite, because the bundled build probes file system mount flags that privacy rules treat as a declared use.

## Packaging

`tools/darwin/package.mjs` builds the target, installs the archive shards and produces an application bundle.

```sh
node tools/darwin/package.mjs --target aarch64-apple-darwin \
  --project examples/ios-todolist/tsconfig.json \
  --info examples/ios-todolist/Info.plist \
  --output out/TodoList.app
```

| Flag | Meaning |
| --- | --- |
| `--target`, `--project`, `--info`, `--output` | Required. The output must not exist |
| `--mode` | `local` (default), `development`, `ad-hoc`, `distribution` |
| `--identity SHA1` | Signing certificate |
| `--profile file.mobileprovision` | Provisioning profile |
| `--entitlements file.plist` | Extra entitlements |
| `--reasons file.json` | Extra privacy reason declarations: owner, targets, category, reason, purpose |
| `--resources dir` | Additional resources, including SDK bundles and their privacy manifests |
| `--assets Assets.xcassets` | App icon and assets |

Rules:

- `Info.plist` needs `CFBundleExecutable`, `CFBundleIdentifier`, `CFBundlePackageType` (`APPL`), `CFBundleVersion` and `CFBundleShortVersionString`.
- Provisioning needs a device target, a real `--identity` and `--profile`. `local` mode cannot provision. A local signature works for the simulator and for build verification only.
- `distribution` needs `--assets` and an output ending in `.xcarchive`. Verify it with the distribution service; signing alone does not establish store acceptance.
- The packager audits undeclared imports (`llvm-nm -u`) and checks libraries and usage strings. The privacy reasons it knows are in `tools/darwin/privacy.mjs`.

`examples/ios-todolist/build-ios.sh [--sim|--device]` runs the packager for both or one iOS target. `LITH_IOS_OUT` sets the output directory.

```sh
xcrun simctl install booted out/ios-todolist/aarch64-apple-ios-sim/TodoList.app
xcrun simctl launch booted dev.typelith.examples.todolist
```

For a device, use `xcrun devicectl device install app` and `device process launch`.

### Archive shards

Cargo produces one static library per target from `lith-prebuild` with the `superset` feature. It is partitioned into shards by crate lineage. The driver selects the providers a program reaches from `manifest.json` and links them with the allocator object. A GUI program selects the Lapis core and the platform presentation shard.

Darwin archives keep Rust's embedded bitcode, so `#[inlinable]` bodies can be inlined across the boundary. Clang's bitcode is off for C and Objective-C members: `-fembed-bitcode=all` conflicts with `-ffunction-sections`, which some C dependencies need. The presentation shard is machine code only.

## Embedding in a host application

A host application can own `NSApplication` or `UIApplication` and run the program as a library.

```c
/* macOS, include/lith_lapis_macos.h */
int lith_darwin_register_main(void);        /* once, on the main thread, before the worker starts */
int lith_mac_mount(void *ns_view);          /* main thread; open requests consume views in order */
int lith_mac_unmount(void *ns_view);
```

```c
/* iOS, include/lith_lapis_ios.h */
UIView *lith_ios_surface_root(CGRect frame);
CAMetalLayer *lith_ios_surface_layer(UIView *root);
```

On iOS, install the surface root, register its canvas layer on the main thread and only then start `lith_ts_main` on a worker. The host keeps its own run loop, delegate and termination policy.

## Native views and external textures

| Function | Purpose |
| --- | --- |
| `lith_ios_platform_view(layer, node, view)` | Place a detached `UIView` at a node. `NULL` removes it |
| `lith_ios_external_texture(layer, node, slot)` | Bind a producer slot to a node. 0 unbinds |
| `lith_surface_create_external_texture`, `…_update_pixel_buffer`, `…_update_iosurface`, `…_release_external_texture` | Producer side (`include/external_texture.h`) |

Platform views must be opaque and axis aligned, with uniform corner radius and at most one rounded ancestor clip. Unsupported transforms and group opacity reject the placement. A view's subtree owns its gesture stream until UIKit ends or cancels it; disable interaction to cancel.

External textures are immutable until their leases drain, and revisions strictly increase. SDR BGRA, NV12 and P010 are supported. PQ and HLG are rejected.

## Text input

iOS uses a `UITextInput` host and macOS `NSTextInputClient`; see [text and editing](../lapis/text-and-editing.md). `tests/lapis-probe/darwin-text.sh` checks on a Mac that the CoreText path is linked and that iOS builds do not query font preferences.
