# TypeScript conformance

`tsc/testdata/tests/cases/conformance` of microsoft/TypeScript v7.1.2, commit `715a8bf8d11b6ffac48be74167ea8caefa09e7a7`, Apache-2.0. The cases that pass the strict type check run and are compared with Node. The preparation fetches the commit; `LITH_TYPESCRIPT_REPO` names a Git repository to use instead.

```sh
node tools/ext-select/prepare.mjs
node tools/ext-select/run.mjs --suite ts-conformance --mode dev,release
```
