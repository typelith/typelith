# test262

tc39/test262, commit `d53ebc8b1931d9f1541e43d59650776e4b766248`, BSD-3-Clause ([licence](../../../tools/ext-select/LICENSE)). The preparation selects the cases that fit the static subset and converts them; it writes the reason for each excluded path. Negative cases must be rejected by `lith check` for their syntax. It needs a built `lith` and LLVM.

```sh
node tools/ext-select/prepare.mjs
node tools/ext-select/run.mjs --suite test262 --mode dev,release
node tools/ext-select/run.mjs --suite test262 --case built-ins/Array/S15.4.1_A1.3_T1.js --keep
```

Do not run a suite twice at once in one working tree.
