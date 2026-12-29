# ecosystem

TypeScript libraries without run-time dependencies, and the math and core parts of three.js r186 (MIT, port and licence in [ecosystem-threejs](../ecosystem-threejs)). `sources.json` has the version, licence, URL and SHA-256 of each library. The expectation is the output of Node.

```sh
node tools/corpus/corpus-fetch.mjs
node tests/ext/ecosystem/reference.mjs      # Node only
node tools/corpus/corpus-ext.mjs --case ecosystem/threejs/math/Vector3 --mode dev,release
```
