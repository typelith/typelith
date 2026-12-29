# Temporal, file and fetch, Web Crypto, events and sockets

This runner compares the programs of `temporal`, `file-fetch`, `webcrypto` and `sse-ws` with Node 26.12.1.

```sh
node tests/wpt/temporal/run-corpus.mjs --check                  # Node only
node tests/wpt/temporal/run-corpus.mjs --mode dev,release
node tests/wpt/temporal/run-corpus.mjs --suite file-fetch       # or temporal, webcrypto, sse-ws, wycheproof
node tests/wpt/temporal/run-corpus.mjs --case sse-ws/loopback --mode dev
```

| Source | Commit | Licence |
|---|---|---|
| tc39/test262, `test/built-ins/Temporal`. Copyright (C) 2022, 2025 Igalia, S.L. All rights reserved. | `d53ebc8b1931d9f1541e43d59650776e4b766248` | [BSD](../../../tools/ext-select/LICENSE) |
| web-platform-tests/wpt: FileAPI, xhr, fetch, dom/abort, WebCryptoAPI, websockets, eventsource | `3d7a5a5ccb0373abe7072dab20be08072ac99753` | [BSD-3-Clause](../LICENSE.md) |
| C2SP/wycheproof, `testvectors_v1` | `c0cfeee0654850a5f407628a00381e6e685227cd` | [Apache-2.0](../webcrypto/LICENSE) |

`node tests/wpt/webcrypto/generate.mjs <directory with the _test.json files>` writes the Wycheproof programs. What `lith:crypto` cannot express is left out and counted in `tests/corpus-ext/expected-totals.json`.
