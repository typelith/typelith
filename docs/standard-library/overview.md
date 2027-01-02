# Standard library

This document describes how the standard library is built, which modules and APIs exist, and their main limits. It is for people who write programs and for people who add to the library.

## Division of work

```text
program
  │  JavaScript built-ins, web APIs, lith:* modules
  ▼
packages/std            TypeScript: semantics, checks, conversions
  │  lith:internal:*     typed entry points
  ▼
crates/                  Rust: memory, I/O, system calls, codecs, cryptography
```

The behaviour that JavaScript and the web specify is written in TypeScript in `packages/std/src`. It is compiled together with the program, so the optimizer sees through it and a program links only what it reaches. Rust provides what TypeScript cannot: object storage, operating system access, and libraries such as TLS, ICU4X and `ring`.

| Where | Content |
| --- | --- |
| `packages/std/src/*.ts` | Built-ins and web APIs |
| `packages/std/src/lith/*.ts` | The `lith:*` modules |
| `packages/std/lib/*.d.ts` | Type declarations that programs check against |
| `crates/lith-runtime`, `crates/lith-core` | Object model, event loop, system interface |
| Capability crates | HTTP, filesystem, compression, cryptography, intl and similar; each linked only when used |

The `lith:internal:*` modules are for the standard library only. Importing one from a program is an error (`TSS1038`).

## Choosing the libraries

`compilerOptions.lib` in `tsconfig.json` selects what a program may use.

| `lib` entry | Gives |
| --- | --- |
| `esnext` | JavaScript built-ins |
| `lith.web` (or `web`) | Web APIs and `lith:http` |
| `lith` | The `lith:*` modules |
| `lith.ffi` | `lith:ffi` |

The default is `["esnext", "lith.web", "lith"]`. Naming a library that does not exist reports `TSS0002`. Using a module whose library is not enabled reports `TSS0005`.

## `lith:*` modules

| Module | Content |
| --- | --- |
| `lith:fs` | Files and directories, synchronous and `Promise` forms, file handles, streams, `glob`, `watch`, atomic `rename` and `exchange` |
| `lith:path` | POSIX and Windows paths, file URLs |
| `lith:process` | Arguments, environment, signals, child processes, pseudo terminals, third-party notices |
| `lith:os` | Host, memory and CPU information |
| `lith:sockets` | TCP, TLS (`starttls`), Unix domain sockets and Windows named pipes (`connect`, `listen`), UDP (`UDPSocket`). An Android app that reaches `connect` gets the `INTERNET` permission, also when it only names paths |
| `lith:dns` | DNS resolution (`resolve`) over OS lookup, UDP, TCP and DNS over TLS |
| `lith:http` | HTTP/1.1 and HTTP/2 client sessions (`createFetcher`) and server (`serve`), TLS, file responses with ranges, WebSocket upgrade |
| `lith:worker` | [Threads](#workers) |
| `lith:crypto` | Hashes, `SecretKey`, HMAC, KDFs, AEAD ciphers, signatures, key agreement, random values |
| `lith:compress` | gzip, deflate, Brotli, Zstandard, CRC-32 |
| `lith:archive` | tar and zip |
| `lith:encoding` | Charsets, hex and Base64 streams, line and server-sent event streams, domain names |
| `lith:serde` | Typed decoding and encoding of JSON, JSON5, CBOR, TOML, YAML and dotenv |
| `lith:cli` | `parseArgs`, `inspect`, `styleText`, string width |
| `lith:quickjs` | Running JavaScript in an engine of its own; see [JavaScript](quickjs.md) |
| `lith:storage` | Persisting `localStorage` to a file |
| `lith:test` | `test`, `describe`, hooks, mocks, assertions, `bench` |
| `lith:reflect` | Type reflection |
| `lith:scalar` | Fixed-width integer and single-precision operations, and the types `i64` and `u64`; part of `esnext` |
| `lith:ffi` | Calling C libraries, the services of a D-Bus, the classes of Java and Objective-C, and the objects of Windows; see [FFI and bindgen](../toolchain/ffi-and-bindgen.md) |

The declarations in `packages/std/src/lith/` are the reference for signatures.

`SecretKey` in `lith:crypto` keeps key bytes in locked native memory; see [key material](web-crypto.md#key-material). `SecretKey.from(bytes)` takes over `bytes`: it copies the content and zeroes the caller's `Uint8Array`. `close()` (or `using`) clears the key at once, and any later use throws a `TypeError`; `exportBytes()` is the only way out, and the caller clears the returned array.

`JSON.parse<T>` and the codecs of `lith:serde` are specialized at compile time: the compiler generates a reader or writer for the concrete type and options. There is no run-time reflection behind them.

The types of `lith:scalar` say how wide a number is on the wire: `i32`, `u32`, `f32`, and `i64` and `u64`, which are bigints. A codec checks that a value it reads is in range, and a format with fixed widths can use them. A plain `number` is a double, and a plain `bigint` has any size. In JSON a bigint is a string; a 64-bit field also accepts a number that is exact.

Values of type `unknown` go through the walk that `JSON.stringify` uses, so `toJSON`, absent members and cycles are treated alike in every format. A format of `lith:serde` writes a `bigint` and a `Uint8Array` too, and a value that contains itself is a `SerdeError`.

Databases are in a separate package; see [databases](db.md).

`fetch` and `lith:http` speak both HTTP/1.1 and HTTP/2, using `ring`-backed `rustls` and built-in WebPKI trust roots for TLS. The certificate store of the system is not read. A program also trusts the PEM certificates of the file that the environment variable `NODE_EXTRA_CA_CERTS` names, read once at the first TLS connection; a file that cannot be read is warned about and ignored.

## Node APIs

There are no `node:` built-in modules. A program uses the `lith:*` modules. Several of them use Node's names and meanings (`lith:worker`, `lith:cli`, `lith:path`, `lith:test`) but are subsets.

## Web APIs

Declared in `packages/std/lib/lith.web.d.ts`.

| Area | Names |
| --- | --- |
| Console and timers | `console`, `setTimeout`, `setInterval`, `queueMicrotask`, `performance` |
| Text and binary | `TextEncoder`, `TextDecoder` and their streams, `atob`, `btoa`, `Blob`, `File`, `structuredClone` |
| Streams | `ReadableStream` (including byte streams and BYOB readers), `WritableStream`, `TransformStream`, queuing strategies, `CompressionStream`, `DecompressionStream` |
| Events | `Event`, `EventTarget`, `CustomEvent`, `AbortController`, `AbortSignal`, `DOMException`, `MessageEvent` |
| Network | `fetch`, `Request`, `Response`, `Headers`, `FormData`, `URL`, `URLSearchParams`, `WebSocket`, `EventSource` |
| Crypto | `crypto.getRandomValues`, `crypto.randomUUID`, `crypto.subtle`; see [Web Crypto](web-crypto.md) |
| Storage | `localStorage`, `sessionStorage` |
| Async context | `AsyncContext`, `AsyncLocalStorage` |

### Limits

- `fetch` speaks HTTP/1.1 and HTTP/2 (negotiated via TLS ALPN). It follows at most 20 redirects and drops `Authorization`, `Cookie`, `Proxy-Authorization` and `Host` when a redirect changes origin.
- `formData()` accepts at most 128 MiB and 10,000 fields ([deviation #55](../language/deviations.md)).
- `localStorage` and `sessionStorage` hold at most 5 MiB of UTF-16 code units each and live in memory. `persistLocalStorage(path)` from `lith:storage` writes `localStorage` to a file. There are no `storage` events and no property-style access.
- `statusText` is not sent over the network ([deviation #40](../language/deviations.md)).

## JavaScript built-ins

The built-ins follow ECMAScript within the [language subset](../language/subset.md). Differences that affect library code are listed in [deviations](../language/deviations.md). The main ones:

| Area | Behaviour |
| --- | --- |
| `eval`, `new Function` | Not allowed (`TSS1008`). [`lith:quickjs`](quickjs.md) runs JavaScript apart from the program |
| `Proxy` | Does not exist; `Reflect` is partial ([deviation #28](../language/deviations.md)) |
| Arrays | Dense; no holes ([deviation #3](../language/deviations.md)) |
| `import()` | Resolved at compile time ([deviation #27](../language/deviations.md)) |
| Regular expressions | The `regress` engine; no `d` flag ([deviations #19, #60](../language/deviations.md)) |
| Transcendental functions | May differ from V8 in the last digit ([deviation #34](../language/deviations.md)) |
| `Intl` | ICU4X; only the configured locales exist ([deviations #24, #37 to #43](../language/deviations.md)) |
| `Temporal` | Implemented; time zones and non-ISO calendars come from native data |

## Adding to the library

- Put behaviour in TypeScript. Add a Rust entry only for what needs the system or a native library.
- Keep a rarely used feature in its own module so that programs that do not use it do not carry it.
- Declare the public type in `packages/std/lib` or in the module file.
- Third-party code or ported algorithms need an entry in `packages/std/lith-licenses.json`; see [licences](../toolchain/licenses.md).

## Workers

`lith:worker` is a subset of `node:worker_threads` with the same names: `Worker`, `MessagePort`, `parentPort`, `workerData`, `isMainThread` and `threadId`. Each worker has its own heap, globals and event loop. Only a `SharedArrayBuffer` is shared; a message is a structured clone, made by the rules of `structuredClone`: getters are read by the sender, and a value that cannot be cloned throws a `DataCloneError` there.

```ts
import { Worker } from "lith:worker";

const w = new Worker(new URL("./worker.ts", import.meta.url), { workerData: { n: 3 } });
w.on("message", (m: unknown) => console.log(m));
```

This form, with a literal `new URL(…, import.meta.url)`, is the only one: every worker entry is compiled into the executable. A module shared by two entries is initialized once in each worker.

As in Node, an instance of a class arrives as a plain object with its own data properties: without its methods, accessors and private fields, and `instanceof` is false. Send plain data and make the instance from it in the receiver, or put state that both sides change into a `SharedArrayBuffer`.

Differences from Node:

- The parent gets an uncaught exception of a worker as `error` with a structured clone of the thrown value, then `exit` with code 1. If nobody listens for `error`, it is an uncaught exception of the parent, as in Node. An error keeps its `name` and those of its own properties that hold primitives. A value that cannot be cloned is printed in the worker, and the parent gets an error with the message `Worker terminated by an uncaught exception`.
- `process.exit` in a worker ends only that worker.
- `terminate()` asks the worker to end and interrupts `Atomics.wait`, but does not preempt running code.
- The order of output of different threads is unspecified.

Not available: `MessageChannel`, transferring a `MessagePort`, `BroadcastChannel`, `receiveMessageOnPort`, `resourceLimits`, the `stdout` and `stderr` options, and a transfer list for `postMessage`.

A `SharedArrayBuffer` is never detached, transferred or grown, and is not assignable to `ArrayBuffer`. `Atomics` works on 8, 16 and 32-bit integer arrays and is sequentially consistent; `wait`, `waitAsync` and `notify` need an `Int32Array`; `BigInt64Array` is not supported. `Atomics.wait` is allowed on the main thread.
