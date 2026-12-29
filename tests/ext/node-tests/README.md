# node-tests

File system programs of our own on the topics of `test/parallel/test-fs-*` of nodejs/node, commit `57c7794`; no text is copied. The expectation is the output of Node. The permission cases need an ordinary user, so the network namespace is switched off.

```sh
LITH_EXT_ISOLATED=1 LITH_EXT_COMMIT=$(git rev-parse HEAD) TZ=UTC LC_ALL=C.UTF-8 node tools/ext-source/run.mjs node-tests
```
