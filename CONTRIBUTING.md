# Contributing

## Build and check

You need Node (version in `mise.toml`), the Rust nightly of `rust-toolchain.toml` and pnpm. LLVM 23 and the earlier `lith` that
compiles the compiler are fetched. [Getting started](docs/getting-started.md#building-from-source) has the
details.

```sh
pnpm install
node tools/build/llvm-release.mjs out/llvm   # LLVM 23, once
export LITH_LLVM=$PWD/out/llvm/bin
node tools/gates.mjs               # the light checks: seconds, nothing is compiled
node tools/lith-native.mjs build   # the compiler, into out/toolchain/<triple>/bin/lith
```

`node tools/gates.mjs --tier mr` runs what a change has to pass: Rust and Node tests, the corpus and the formal checks. A suite that
cannot run on your machine is reported as not run, never as passed. `--list` prints every suite with its id and what it needs
(tools/gates/catalogue.mjs); `--step <id>` runs one, and `--files <file>…` runs single test files.

On a pull request GitHub runs the light checks (`check`) and, on Linux x64, the suites that read a changed file (`ci`,
[pr.yml](.github/workflows/pr.yml)). The summary of a run says which job has which suites. For a change of a crate it compares the built runtime with that of the base and leaves
out the tests that no difference can reach (`tools/ci/verdict.mjs`); the summary of the run names them, and the daily run
leaves out nothing.

Only a pull request into `main` has a `ci`. A stacked one that is moved to `main` has none, and cannot be merged, until something
is pushed to it or it is reopened.

## Single packages

```sh
pnpm --dir packages/lapis build            # also: test, coverage
node --test packages/loro/test/*.test.mjs  # needs the Loro archive; with a mounted editor the Lapis archive too
```

For `@lapisui/kit` build `lapis-compiler`, `lapis` and `lapis-primitives` first. In `packages/lapis-kit`, `pnpm build` checks the
manifest and writes the precompiled Web recipes, and `node build.mjs --generate` refreshes `recipes.json` after an edit of the
JSON literals in `src/recipes.ts`. `pnpm test` runs the tests. `pnpm golden` compares pictures and accessibility trees of the
native gallery (it needs the Lapis archive and the toolchain); `pnpm golden:record Form States` records those samples again,
without names all of them. An app of the repository, without `node_modules`, names a package by its directory
(`"@lapisui/kit": "file:../../packages/lapis-kit"`).

The example in the readme of a package is what npm shows, and `node tools/ci/npm-try.mjs` builds it as a user would.

## Rules

[Testing](docs/architecture/testing.md) says how the gates and the corpus work.

[AGENTS.md](AGENTS.md) holds the engineering rules: the red lines, the design rules, the checks and the generators of
generated files. They apply to people too. A bug fix comes with a test that fails without it.
Whoever changes `crates/lith-checker/host/src` runs `node tools/build/checker-archive.mjs` and `node tools/gen.mjs --only checker-module`, and
commits what that writes: the checks without a build cannot see that it is missing.

The [code of conduct](CODE_OF_CONDUCT.md) applies everywhere in the project.

## License of contributions

Contributions are accepted under the license of the files they change: see [LICENSING.md](LICENSING.md). When you port code from
another project, add its license as [docs/toolchain/licenses.md](docs/toolchain/licenses.md) describes.
