# autobahn

crossbario/autobahn-testsuite, commit `9afe7cf`, Apache-2.0, against `upgradeWebSocket` of `lith:http` and the global `WebSocket`. Messages above 1 MiB and permessage-deflate are left out: neither is supported. The preparation is for Linux arm64.

```sh
bash tools/ext-source/autobahn-prepare.sh
node tools/ext-source/autobahn.mjs
```
