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

`node tools/gates.mjs --tier mr` runs what a change has to pass: Rust and Node tests, the corpus and the formal checks. A step that
cannot run on your machine is reported as not run, never as passed. `--list` prints every suite with its id and what it needs
(tools/gates/catalogue.mjs); `--step <name or id>` runs one, and `--step node-tests --files <file>…` runs single test files.

On a pull request GitHub runs the light checks (`check`) and, on Linux x64, the suites that the change concerns (`ci`,
[pr.yml](.github/workflows/pr.yml)). For a change of a crate it compares the built runtime with that of the base and leaves
out the tests that no difference can reach (`tools/ci/verdict.mjs`); the summary of the run names them, and the daily run
leaves out nothing. The shards that compile the most (`warm` in the catalogue) start from the compile
cache that `main` kept for the same compiler and standard library. The daily run compiles one of them again with
`LITH_CACHE_VERIFY=1`.

## Rules

[Testing](docs/architecture/testing.md) says how the gates and the corpus work.

[AGENTS.md](AGENTS.md) holds the engineering rules: the red lines, the design rules, the checks and the generators of
generated files. They apply to people too. A bug fix comes with a test that fails without it.

The [code of conduct](CODE_OF_CONDUCT.md) applies everywhere in the project.

## License of contributions

Contributions are accepted under the license of the files they change: see [LICENSING.md](LICENSING.md). When you port code from
another project, add its license as [docs/toolchain/licenses.md](docs/toolchain/licenses.md) describes.
