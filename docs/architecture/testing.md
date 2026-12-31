# Testing

What is checked and how to run it.

## Gates

`tools/gates.mjs` is the single entry point. Run it before every commit.

```sh
node tools/gates.mjs                                  # light checks: seconds, nothing is compiled
node tools/gates.mjs --tier mr                        # what a change has to pass before merge
node tools/gates.mjs --tier mr --changed origin/main  # only the suites that read a changed file
node tools/gates.mjs --step <suite>                   # one suite; --list prints them
node tools/gates.mjs --files <file>…                  # single Node test files
node tools/gates.mjs --tier mr --explain              # what would run, and why
```

`--tier daily` adds the release corpus, the bootstrap, fuzzing and soak tests; `--tier release` adds more of the same. A suite whose prerequisite is missing is reported as not run, which is not a pass. Run single tests through the gate, not with `node --test`, which does not report skips or missing results. A `lith` that is not that of the checkout is built before the first test file, with all the cores of the suite.

## What a change runs

A suite is a row of `tools/gates/catalogue.mjs`: what it proves, how it starts, what it needs of a machine, and the lightest tier that has it. With `--changed` it runs when a changed file is in what it reads. That is computed (`tools/gates/inputs.mjs`), not listed by hand: a test reads what it imports, what programs it compiles import, the files its sources name, and, when it starts `lith`, the compiler and the runtime. Imports of types alone do not count, because the suites that run code never see them; the type check runs for every change. Each test file is chosen for itself. The `reads` of a row name what no source says.

Two rules keep this honest, both in the check `inputs`: every tracked file is read by a suite or stands in the short list of files that nobody reads, and a path of which only a wide start is known has to say what it means. The tests of the selection itself read the whole repository, so they run for every change. A change of how suites are started runs one suite of each kind. A change of what every import is resolved with, such as a setting of the lock file, runs everything, and the summary says so in its first line.

`--explain` with `--changed` also names, as `LATER`, the suites that read something changed but that only the daily run has. The summary of a pull request lists them too.

```sh
node tools/gates/scope.mjs --explain <path>   # the suites that read a file, and the way there
node tools/gates/trace.mjs [<suite>…]         # Linux: compares what the suites open with what the graph says
```

The trace has one limit: some tests hash all sources of the toolchain to see whether it is current, or list a whole directory such as `packages/`. What else such a test reads there cannot be told from that, and the trace names it as `NOT COVERED`.

The daily run leaves out nothing. Its report names the pull requests that left a red suite out.

The `job` of a row names the task of the continuous integration that runs the suite, so that its name is the same in every run. Jobs with little to do share a machine and are named together. Which are short is read from the seconds in `tools/gates/test-times.json`; `node tools/ci/times.mjs <run id>` writes that file again from a daily run. A summary names a job that has outgrown 20 minutes: move one of its suites. In the daily run it does so from two hours. A job is never cut into numbered parts. The Macs are few: `TOGETHER` in the catalogue says which tasks share one, and under which name.

`node tools/check-detour-diff.mjs <base> <head>` lists changes that a maintainer has to look at, such as a test removed from a pass list, a changed expected output or a change to the checks themselves.

## Corpus

`tests/trace` holds programs that are built with `lith build` and run. Their stdout and exit status must equal what Node does with the same source. Every case is in one of three lists: must pass (`tests/pass-dev.txt`), must be rejected with a given diagnostic (`tests/expect-reject.txt`), or known red with its cause (`tests/known-red.txt`).

To add a program:

1. Add `<name>.ts` (or a directory with `main.ts`) and `<name>.expected`, produced by the pinned Node, not by the compiled program.
2. Add its row to `tests/trace/expected.jsonl`.
3. Run `node tools/corpus/reference.mjs --check --node`.
4. Run `node tools/corpus-run.mjs --filter <name>`, then add it to a list with `--update`, or by hand to `expect-reject.txt`.

Comments at the head of a program direct the run:

| Directive | Effect |
| --- | --- |
| `// @tz: <zone>` | Time zone; default UTC |
| `// @isolate` | Do not share a process with other programs |
| `// @deviation: #N — <what differs>` | The output differs on purpose, as number N of the [deviations](../language/deviations.md) says. The row needs `"deviation": true` and the expectation is written by hand |

Never edit an existing expectation to make a run pass. A removal from the pass list needs `--remove <name> --reason "…"`.

`tests/ext` pins third-party suites that are run by hand. When one finds a defect, add a minimal program to `tests/trace`.

Performance is guarded by instruction counts (`node tools/gates.mjs --step compiler/instructions`); `node tools/bench.mjs` measures, and `tools/bench/operations/layouts.mjs` tells a slower runtime from one whose functions only lie elsewhere.

## Formal verification

Selected decision procedures are written once in Lean, in `formal/`. Theorems are checked about them, and the same source is printed as the TypeScript or Rust that the compiler and runtime run. The generated files are checked in, so building needs no Lean.

**Proven**, each under stated premises: a positive subtype answer that is replayed means inclusion of values; a successful type guard gives the physical evidence that code relies on; the local evidence checked by the MIR certificate; selected value optimization rules; the admission, dispatch and transaction decisions of hot reload; the transitions of cycle collection over an abstract graph; properties of the ABI layouts and value encoding.

**Not proven.** This is not a verified compiler. A negative subtype answer has no completeness theorem. The subtype theorems do not cover classes with methods. A structural guard does not check field contents, and a callable guard does not check signatures. Trusted are the specification itself, the printers, the functions supplied by the host, the construction of the certificate's input, the emitter, LLVM and the handwritten runtime, including the allocator and the loops of the collector.

To check, run `bash check.sh` in `formal/` in a separate checkout, because it deletes the Lean build directory. Never edit a generated file; change the Lean source and run `lake exe lith-formal-gen`.
