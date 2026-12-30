# Lapis UI architecture

This document describes the parts of Lapis UI, the threads, the data that crosses between them and the rules that keep them consistent. It is for contributors to the UI library and its native engine. Application use is in [overview.md](overview.md).

## Layers

```
application (TSX)
  | @lapisui/compiler     compile time: element commands, component boundaries, classes
@lapisui/core / primitives / kit runtime in TypeScript: signals, control flow, host adapter
  | host adapter          DOM on the Web; lith:native:lapis natively
crates/lapis              node tree, styles, layout, scene producer, compositor, renderers
  | \
  |  crates/lapis-gpu     primitives, CPU reference, Metal, Vulkan, surface lifecycle
  crates/lapis-host       windows, input, IME, accessibility, clipboard, per platform
```

## Crates

| Crate | Contents | May use |
| --- | --- | --- |
| `crates/lapis` | Sessions, node tree, styles, layout (taffy), scene producer, compositor, `#[lith::export]` bindings | the four below |
| `crates/lapis-host` | The GUI boundary: AppKit, UIKit, Wayland, X11, Win32, Android | `lapis-edit` |
| `crates/lapis-gpu` | Scene primitives, Metal, Vulkan, CPU reference, swapchain lifecycle | `lapis-path` |
| `crates/lapis-edit` | Text editing core, pure Rust, `forbid(unsafe_code)` | `lapis-path` |
| `crates/lapis-path` | Path geometry, pure Rust, `forbid(unsafe_code)` | none |

`lapis-gpu` and `lapis-host` do not depend on each other, and nothing below `crates/lapis` depends on it. A gate check rejects a `lapis-host` dependency in `lapis-gpu`. `lapis-host` owns platform `unsafe`; `lapis-gpu` owns Metal and Vulkan `unsafe`.

Other crates of the family: `lapis-av` (Linux media playback), `lapis-camera` (Android camera) and `lapis-os-tester` (a test helper binary).

## TypeScript packages

| Package | May import |
| --- | --- |
| `@lapisui/core` | No package dependency. `@lapisui/compiler` is a peer. `#host` selects the Web or native host |
| `@lapisui/primitives` | `@lapisui/core`, including the internal `@lapisui/core/bridge` entry, and two pure libraries (input mask, carousel) |
| `@lapisui/kit` | `@lapisui/core`, `@lapisui/primitives` |
| `@lapisui/editor` | `@lapisui/core` |
| applications | Public entries only |

A gate check (`tools/gates/boundaries.mjs`) rejects, in example apps and in the sources of the primitives and the kit, imports of host internals such as `@lapisui/core/native`, `compositor` or relative paths into the core sources. Apps may not import `@lapisui/core/bridge`.

## Compile step

The compiler core knows nothing about Lapis UI. `@lapisui/compiler` does the lowering:

- An intrinsic element becomes `hostElement(KIND, (node) => …)` with commands for class, style, attributes, listeners and children. Only dynamic parts create effects.
- A component element becomes `component(id, () => Comp({ … }))` with only the written keys. Dynamic expressions are getters.
- Destructured component props stay lazy.
- Literal classes and style records are interned at build time.

`tools/lapis/lapis-ir-audit.mjs` checks the compiled output of the library against a baseline.

The same transform serves the native build (macro entry) and Vite (plugin). A project that only sets `jsxImportSource` gets no tracking.

## Threads

| Thread | Runs | Owns |
| --- | --- | --- |
| Platform main | The OS UI loop | Windows, menus, IME, accessibility adapter, surface lifecycle |
| UI worker (T1) | The program: signals, components, `tree::Ui`, `producer::Producer`, layout | Application state |
| Compositor (T0) | Animation, scrolling, momentum, drawing | A retained group tree |

On macOS and iOS the main thread belongs to the platform and the program runs on a second thread: the runtime does that on macOS (`crates/lith-core/main_thread.m`, which the UI host registers its AppKit loop with), `lith_darwin_main` on iOS. On Android the program runs on the `lith-ui` thread. On Linux and Windows the program runs on the process main thread, and each window runs on its own thread (`lith-wayland`, `lith-x11`, `lith-win32`).

Ownership rules:

- A session, its transport and the UI tree stay on the thread that created them. `Session` and `Transport` are neither `Send` nor `Sync`. A producer cannot move between isolates.
- No managed pointer or callback crosses to the compositor. Commands own their arrays, and uploads move into the transaction.
- The platform thread never calls TypeScript. It only queues input.
- Each node stores an event mask only. The TypeScript session owns handlers, element views and attributes in arrays indexed by the low 24 bits of the handle. Removing a node clears them.

## One frame

```
T1: update state -> layout -> Producer::prepare -> Session::commit
T0: apply queued commits -> input -> animations, momentum, exits -> draw -> present
T0 -> T1: presented state (seqlock) and events
```

1. The producer keeps baseline pages and copies only changed ones.
2. Commit order within a transaction: detach subtrees that move to another parent, remove dead nodes, create nodes, insert from back to front.
3. `Session::commit` reserves room in a bounded queue and then publishes one whole `FrameCommit`. On failure the caller still owns the transaction.
4. Only after success does `commit_baseline` consume dirty flags. A refused commit is prepared again.
5. The compositor applies commits atomically at the start of a frame and checks `base_seq` and `commit_seq` continuity.

The queue budget (`ring_bytes`, at most 256 frames) limits only queued data. With an empty queue one frame may exceed it, so that a large first frame can be sent. When the queue is full, `commit` returns -1 and asks for a frame; the host waits for the compositor before trying again, and builds no new scene meanwhile.

Input goes through a lock-free queue. Pointer moves can be coalesced and dropped beyond `input_capacity`; wheel, press and release are never dropped. Completion records of animations, removals and values are kept apart from frame snapshots, so backpressure cannot lose them.

### Shared regions

The UI thread and compositor talk through two 64 KiB buffers with a 64-byte control area (`uiCommitBuffer`, `eventBuffer`). The control word goes FREE, WRITING, READY, READING, FREE. A large batch is sent in chunks and applied only when complete.

Presented state is published under a sequence lock. A reader accepts a snapshot only when the lock is equal and even before and after. While the compositor writes, readers use the previous frame, which the compositor keeps. Pages hold 4096 slots; a node row has 12 words and a value row 8. Edit text offsets are UTF-16 code units and the string pool is WTF-8.

Handles have a 24-bit slot and a 29-bit generation. A lookup with the wrong generation returns nothing, so a reused slot cannot be confused with the old node.

## Compositor

- A removed node is unmapped at once, so its slot can be reused. A node with an exit animation stays in the tree until the animation ends.
- Allocation and iteration are deterministic, so event order is too.
- A node is at most 200 bytes. Moving channels live in pooled blocks. Each frame visits only busy nodes.
- At non-integer scales, box edges are rounded to device pixels, and a border thinner than one device pixel becomes one.

`LAPIS_MEM_STATS=1` prints memory statistics when the compositor stops.

## Sessions, windows and stepping

A session has one of three frame modes: `Step` (a frame runs only on request; no window; reproducible), `Vsync` (the display drives frames; opens a window) and `Free`. In `Vsync` mode the UI thread waits for a port notification; at most one wake is unacknowledged. `UiApp.frameAsync()` lets timers, IO and microtasks run first.

Each window root has its own session. If a window cannot be opened, the reason is printed and the session renders offscreen. On UIKit, `renderScenes` gives each scene its own root.

## Renderers

| Choice | Text and drawing |
| --- | --- |
| `platform` (default) on Apple | CoreText and Metal. Headless runs draw into an offscreen texture |
| `platform` elsewhere | HarfBuzz-compatible shaping in Rust (`text-harfrust`), Vulkan in a window, CPU raster when headless or without a GPU |
| `reference` | Built-in `lith-sans` font and CPU raster, scale 1 only. Bit-identical on all platforms; the basis of golden tests |

The reference renderer draws non-ASCII characters as fixed-width boxes. A headless Vulkan platform uses the GPU only when `LITH_UI_GPU=1`.

| Variable | Effect |
| --- | --- |
| `LITH_UI_RENDERER` | `platform` or `reference` |
| `LITH_UI_SCALE` | 1 to 4. Values other than 1 need the Apple platform renderer |
| `LITH_UI_WINDOW=0` | Render offscreen |
| `LITH_UI_GPU` | `0`: CPU raster. `1`: fail instead of falling back |
| `LITH_UI_TEXT` | Choose the text back end |
| `LITH_UI_A11Y=1`, `LITH_UI_A11Y_DUMP=<path>` | Force accessibility on; write snapshots |
| `LITH_UI_BACKEND_LOG`, `LITH_UI_PRESENT_DUMP` | Diagnostics |

An invalid value of `LITH_UI_RENDERER`, `LITH_UI_SCALE` or `LITH_UI_TEXT` is an error, not a silent default. The `0` / `1` switches compare one string: any other value counts as unset.

## Surface lifecycle

The on-screen surface has one atomic control word, `(epoch << 8) | phase`. The platform thread advances it (attach, active, resizing, inactive, occluded, backgrounded, invalidating). The compositor reads it at every GPU entry and skips the frame unless the phase admits drawing and the epoch matches its surface.

On shutdown the platform thread increments the epoch and wakes the compositor. It holds no lock and does not join. Platforms that must release synchronously (Android, before `surfaceDestroyed` returns) wait a bounded time for the drained state. See `crates/lapis-gpu/src/surface.rs`.

## Where to start reading

| Subject | Source |
| --- | --- |
| Frame commit and shared regions | `crates/lapis/src/transport/README.md` |
| Scene producer | `crates/lapis/src/ui/README.md` |
| Compositor | `crates/lapis/src/compositor/` |
| Host entry per platform | `crates/lapis-host/src/launcher.rs` and `native/` |
| TypeScript host | `packages/lapis/src/host/` |
| Compiler | `packages/lapis-compiler/src/` |

Text and editing are in [text-and-editing.md](text-and-editing.md). Apple specifics are in [platforms/apple.md](../platforms/apple.md).
