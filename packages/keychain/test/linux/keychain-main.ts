// @lapisui/keychain on Linux, end to end (test/linux.test.mjs builds this with `lith build`, dev and release, and runs one step
// per invocation against the real gnome-keyring on a private session bus; the test checks the keyring with secret-tool).
import * as keychain from "@lapisui/keychain";
import { PlatformError } from "@lapisui/keychain";
import * as biometric from "@lapisui/keychain/biometric";
import * as process from "lith:process";
import { createSigningKey, sign } from "@lapisui/keychain/signing";
import { concurrent, remove, roundTrip } from "../signing.js";

const step = process.argv[2] ?? "";
const hex = (b: Uint8Array | null): string => b === null ? "null" : Array.from(b, x => x.toString(16).padStart(2, "0")).join("");

async function code(run: () => Promise<unknown>): Promise<string> {
  try { await run(); return "no error"; } catch (e) { return e instanceof PlatformError ? e.code : "other"; }
}

async function main(): Promise<void> {
  const opts = { service: "lapis-test" };
  switch (step) {
    case "keys":
      console.log(await concurrent("ssh"));
      for (const service of ["default", "keychain", "org.lapis.keychain.SigningKey"]) {
        if (await keychain.getBytes("ssh", { service }) !== null || await keychain.getPassword("ssh", { service }) !== null)
          throw new Error("private key exposed");
      }
      await keychain.setPassword("ssh", "independent");
      await keychain.deleteItem("ssh");
      break;
    case "sign":
      console.log(await roundTrip("ssh", false));
      break;
    case "remove-key":
      console.log(await remove("ssh"));
      break;
    case "sign-error":
      console.log(await code(() => createSigningKey("ssh")), await code(() => sign("ssh", Uint8Array.of(0))));
      break;
    case "set":
      await keychain.setPassword("alice", "hunter2", opts);
      await keychain.setPassword("alice", "hunter3", opts);          // replaces: one item, not two
      await keychain.setBytes("blob", Uint8Array.of(0, 1, 2, 255), opts);
      console.log("stored");
      break;
    case "get":
      console.log("password", await keychain.getPassword("alice", opts));
      console.log("blob", hex(await keychain.getBytes("blob", opts)));
      console.log("as text", await code(() => keychain.getPassword("blob", opts)));
      console.log("missing", await keychain.getPassword("nobody", opts));
      console.log("other service", await keychain.getPassword("alice", { service: "lapis-other" }));
      break;
    case "delete":
      await keychain.deleteItem("alice", opts);
      await keychain.deleteItem("alice", opts);                      // not there any more: still fine
      await keychain.deleteItem("blob", opts);
      console.log("password after delete", await keychain.getPassword("alice", opts));
      break;
    case "unsupported":
      console.log("biometric", await code(() => biometric.getPassword("alice", opts)), await code(() => biometric.setBytes("a", Uint8Array.of(1))));      break;
    case "absent":
      console.log("no service", await code(() => keychain.getPassword("alice", opts)));
      break;
    case "nodefault":
      console.log("no default keyring, read", await keychain.getPassword("a"), await code(() => keychain.deleteItem("a")));
      console.log("no default keyring, deny", await code(() => keychain.setPassword("a", "b", { interaction: "deny" })));
      console.log("no default keyring, allow", await code(() => keychain.setPassword("a", "b", { interaction: "allow" })));
      break;
  }
}

await main();
