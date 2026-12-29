# Third-party test material

Imported or ported third-party test programs.

## Licence rule

- Every imported suite is pinned to one upstream commit, recorded below.
- Read the LICENSE before importing. Only **MIT, Apache-2.0 or BSD** licensed material may be
  imported, and each import is registered in this file. A suite under any other licence is
  not imported.
- A change to an original is limited to what the subset requires (type annotations, `var` → `let`,
  output format) and is stated in the file header or here.

## are-we-fast-yet

- Source: https://github.com/smarr/are-we-fast-yet, `benchmarks/JavaScript/`
- Pinned commit: `74306fec151070fd07157cefeacf19e7e0bcdc89`
- Licence: the repository's `LICENSE.md` is a per-benchmark overview, so each source is imported
  under the licence recorded for it below, and its notice is reproduced at the top of the port.
  - **MIT** — the SOM-derived benchmarks and harness (`benchmark.js`, `som.js`, `sieve.js`,
    `towers.js`, `queens.js`, `permute.js`, `list.js`, `storage.js`, `bounce.js`, `json.js`),
    "Copyright (c) 2015-2016 Stefan Marr".
  - **BSD-3-Clause** — `mandelbrot.js` (Copyright 2004-2013 Brent Fulgham, Benchmarks Game
    licence in the file header); `nbody.js` (Computer Language Benchmarks Game; the file has only
    an attribution, its licence is the "Revised BSD license, Copyright 2008-2012 Isaac Gouy"
    section of `LICENSE.md`, which the port reproduces); `cd.js` (Copyright 2001-2010 Purdue
    University, Copyright 2015 Apple Inc.).
  - **Apache-2.0** — `havlak.js` (Copyright 2011 Google Inc.). The port's header states that the
    file was modified.
- Ported by hand to the TypeScript subset (`tests/trace/awfy/`):

  | Port | Original | Changes |
  |---|---|---|
  | `sieve.ts` | `sieve.js` + `benchmark.js` | types; `new Array(n).fill(x)` → loop; fixed-iteration harness |
  | `towers.ts` | `towers.js` + `benchmark.js` | types; piles initialised to `null` instead of holes; fixed-iteration harness |
  | `queens.ts` | `queens.js` + `benchmark.js` | types; `new Array(n).fill(x)` → loop; fixed-iteration harness |
  | `permute.ts` | `permute.js` + `benchmark.js` | types; `new Array(n).fill(x)` → loop; fixed-iteration harness |
  | `list.ts` | `list.js` + `benchmark.js` | types (non-null assertions on list links); fixed-iteration harness |
  | `storage.ts` | `storage.js` + `benchmark.js` + `Random` (`som.js`) | types (recursive array alias); `new Array(n)` → array of `null`s; fixed-iteration harness |
  | `bounce.ts` | `bounce.js` + `benchmark.js` + `Random` (`som.js`) | types; `new Array(n)` filled by index → `push`; fixed-iteration harness |
  | `mandelbrot.ts` | `mandelbrot.js` + `benchmark.js` | types; `process.stdout.write` → `console.log` + `String(...)`; fixed sizes 1 and 500 |
  | `nbody.ts` | `nbody.js` + `benchmark.js` | types; `process.stdout.write` → `console.log` + `String(...)`; fixed iteration counts 1 and 250000, plus printed energies |
  | `json.ts` | `json.js` + `benchmark.js` + `Vector` (`som.js`) | types; `new Array(32).fill(0)` → loop; `ParseException` extends `Error`; Vector holes → `null`s; fixed-iteration harness |
  | `cd.ts` | `cd.js` + `benchmark.js` + `Vector` (`som.js`) | types (generic `RedBlackTree<K extends Comparable<K>, V>`); `new Vector2D()` → `new Vector2D(0, 0)`; Vector holes → `null`s; `process.stdout.write` → `console.log`; 2, 10 and 100 aircraft |
  | `havlak.ts` | `havlak.js` + `benchmark.js` + `Vector`/`Set`/`IdentitySet`/`Dictionary`/`IdentityDictionary` (`som.js`) | types; constructor function `BasicBlockEdge` → class; lazily created fields declared and initialised in constructors; `new Array(n)` → filled arrays; `process.stdout.write` → `console.log`; 1 dummy loop |

  The benchmark algorithms are unchanged. The `Benchmark` base class is inlined into each file
  (as a generic abstract class, or as the original class with throwing default methods where a
  benchmark overrides `innerBenchmarkLoop`) because trace programs have no imports, and the
  harness is replaced by a fixed small iteration count that prints the verification result.
  The `som.js` helpers are likewise inlined, with only the methods each benchmark uses; their
  array "holes" become explicit `null`s and `storage.length = n` growth becomes pushing `null`s,
  because arrays are dense in the subset. Each port's header lists its changes.

## Microsoft MakeCode (pxt) runtime trace tests

- Source: https://github.com/microsoft/pxt, `tests/runtime-trace-tests/cases/`
- Pinned commit: `7a6ed7ae5b6132fa3af133686f65c7c096de26e1`
- Licence: **MIT**, "Copyright (c) Microsoft Corporation" (the repository's top-level `LICENSE`).
  The text is in `tests/trace/pxt/LICENSE`; every imported file's header points to it.
- Converted mechanically into
  `tests/trace/pxt/<case>.ts`: the code is unchanged apart from a header comment naming the
  source path and commit, and a trailing newline. The TypeScript cases are imported, including
  the upstream `TODO_*` ones (that prefix marks ts2py/py2ts translation gaps, not TypeScript
  problems), not the Static Python (`.py`) cases.

## Wasmnizer-ts compiler samples

- Source: https://github.com/web-devkits/Wasmnizer-ts, `tests/samples/*.ts`
- Pinned commit: `228cb803eb71bc7003b0e1d4faafecbc153e03fd`
- Licence: **Apache-2.0 WITH LLVM-exception** (the repository's `LICENSE`, Apache License 2.0 plus
  the LLVM exceptions, which only grant additional permissions). Each sample carries its own
  header, "Copyright (C) 2023 Intel Corporation" or "Copyright (C) 2023 Xiaomi Corporation" with
  `SPDX-License-Identifier: Apache-2.0 WITH LLVM-exception`, which is kept. Samples without it are skipped.
  The text is in `tests/trace/wasmnizer/LICENSE`.
  The repository has no `NOTICE` file.
- Converted mechanically:
  - `tests/trace/wasmnizer/<sample>.ts`: `export` modifiers and export lists removed; type-only
    `!` / `override` insertions where the subset's strict options require them; a harness that
    calls each exported function taking no required arguments and prints primitive results. Each
    file's header states that it was modified and how.
  - Samples that are multi-module, rely on host `declare`s, use APIs that the standard library does
    not have or Wasmnizer-only types (`i32` etc.), or do not type-check under the subset options are
    not imported.
