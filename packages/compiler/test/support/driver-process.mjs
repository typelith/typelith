// The driver, from source, in a Node process of its own with the test host: for a test that counts what the driver does on its main
// thread. Whatever only needs a compiler starts the native one (tools/lib/native-lith.mjs).
import "../../../host-node/src/ts-loader.mjs";
const { runCli } = await import("../../src/driver/cli.ts");
const { createNodeCliHost } = await import("../../../host-node/src/cli-host.mjs");
process.exitCode = await runCli(createNodeCliHost(), process.argv.slice(2));
