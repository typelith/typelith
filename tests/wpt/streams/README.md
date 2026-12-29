# WPT streams

Ports with types of `streams/` of web-platform-tests/wpt, commit `3d7a5a5ccb0373abe7072dab20be08072ac99753`, BSD-3-Clause ([licence](../LICENSE.md)). The first comment of each file names its source. Cases that depend on values of a wrong type, on prototypes or on realms are not ported.

The programs `tests/trace/own/wpt-streams*.ts` run them as part of the corpus. The expectation is the output of Node, except where Node departs from the standard; those programs are listed in [deviations](../../../docs/language/deviations.md).

```sh
node tools/corpus/reference.mjs --check --node --only own/wpt-streams
```
