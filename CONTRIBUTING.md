# Contributing

## Build and check

You need Node (version in `mise.toml`), the Rust nightly of `rust-toolchain.toml`, LLVM 23, pnpm and an earlier `lith`,
which `LITH_BOOTSTRAP` names. [Getting started](docs/getting-started.md) has the details.

```sh
pnpm install
node tools/gates.mjs               # the light checks: seconds, nothing is compiled
node tools/lith-native.mjs build   # the compiler, into out/toolchain/<triple>/bin/lith
```

`node tools/gates.mjs --tier mr` runs what a change has to pass: Rust and Node tests, the corpus and the formal checks. A step that
cannot run on your machine is reported as not run, never as passed. `--step <name>` runs one step, and
`--step node-tests --files <file>…` runs single test files.

## Rules

[Testing](docs/architecture/testing.md) says how the gates and the corpus work.

[AGENTS.md](AGENTS.md) holds the engineering rules: the red lines, the design rules, the checks and the generators of
generated files. They apply to people too. A bug fix comes with a test that fails without it.

The [code of conduct](CODE_OF_CONDUCT.md) applies everywhere in the project.

## License of contributions

Contributions are accepted under the license of the files they change: see [LICENSING.md](LICENSING.md). When you port code from
another project, add its license as [docs/toolchain/licenses.md](docs/toolchain/licenses.md) describes.
