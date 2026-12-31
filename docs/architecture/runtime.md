# Runtime

The design of the runtime that compiled programs run on. It is written in Rust, in `crates/`: `lith-abi` declares the interface, `lith-runtime` implements the heap and the scheduler, `lith` is the safe interface for native code, and other crates add capabilities such as I/O, crypto and databases.

## Memory

Memory is managed by deferred reference counting with cycle collection. References stored in the heap and in globals are counted. References on the stack are not: the collector finds them by scanning the stack conservatively. Counting is therefore cheap in ordinary code, and the price is that the heap never moves an object, since a stack word may only look like a reference.

Cycles are collected by trial deletion over a frozen copy of the object graph. When in doubt the collector keeps an object: it errs toward leaking. No program code runs during a collection. Collections happen when allocation asks for one and when the event loop is idle.

In native code, a class of the `lith` crate has its direct fields traced. Containers nested inside a field and closure captures are not traced, so a cycle through them leaks. The rules are in `crates/lith-core/src/kernel/README.md`.

## Threads

One thread runs at most one isolate, with its own heap, globals, event loop and microtask queue. The only memory shared between isolates is a `SharedArrayBuffer` block. The runtime therefore needs no locks on the heap, and no collector looks at another isolate's heap. A message is cloned by the sender into pages that belong to no heap, and the receiver adopts them without copying again. The programming model is in the [standard library](../standard-library/overview.md#workers).

Native capabilities share one Tokio runtime with two threads (`lith-core`, `exec.rs`). A native module that somebody compiled apart has a Tokio of its own in its archive. With our patch (`share/lith/tokio-*.patch`) that Tokio is a `current_thread` runtime whose loop nobody runs: it hands woken tasks and blocking jobs to the shared runtime, and one task there watches its reactor and turns it. The two copies speak through the C table `TokioHost` of `lith-abi`, never through types of Tokio, so they may be of different versions. The host side is `crates/lith-core/src/tokio_host.rs`.

## ABI

The contract between compiled code and the runtime (value encoding, object layouts, entry points) is declared in one crate, `lith-abi`, which has no implementation. Layouts are generated from a Lean specification; do not edit `abi.gen.rs`. A dynamic value is one machine word.

A hash of the layouts is carried by both sides, so a program cannot be linked with a runtime that disagrees. After a change to `crates/lith-abi`, run `node tools/gen.mjs`, follow the message of `cargo test --locked -p lith-abi --test manifest` and rebuild the archives.

`crates/lith-abi/entries-escape.txt` lists pointer arguments that an entry does not keep. A wrong line there lets the optimizer free an object that the runtime still holds.

## Hot reload

Development builds call functions through slots, so replacing a slot updates existing closures. A patch is checked for whether it fits the running state, linked against the running program and applied when no program frame is on the stack. When it does not fit, for example because the layout of a class changed, the program restarts rather than run with mixed state. Debugging and reload code lives in separate variants of the runtime archives, so a release program contains none of it.

## The unsafe boundary

Code that touches raw object pointers or makes foreign calls is kept in few places, and everything above builds on safe interfaces. Foreign declarations are allowed only in `lith-core` and, for GUI platform APIs, in `lapis-host`, with a few narrow exceptions. Named modules must forbid `unsafe` code. `tools/gates/unsafe-boundary.mjs` checks this and keeps platform code out of the lower layers. A new system call goes into `lith-core` behind a safe function.

`lith:ffi` is outside these guarantees. The program promises that signatures match the C declarations, that pointers it passes or reads are valid, and that it does not use a view of foreign memory after that memory is freed. The runtime promises that buffers passed to a call stay alive and unmoved during it, and that functions of a closed library are not called.
