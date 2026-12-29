# WPT encoding

Vectors of `encoding/` of web-platform-tests/wpt, commit `3d7a5a5ccb0373abe7072dab20be08072ac99753`, BSD-3-Clause ([licence](../LICENSE.md)). The first comment of each file names its source. Do not change an expected value to match lith.

`tests/trace/wpt-encoding` compares them with Node as part of the corpus. The vectors where the ICU of Node departs from the standard run with

```sh
node tools/gates.mjs --step node-tests --files packages/std/test/wpt-encoding.test.mjs
```
