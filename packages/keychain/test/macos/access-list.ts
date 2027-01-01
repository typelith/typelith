// Run by hand with a separate build of main.ts of the same executable name as the argument. Allow access when asked.
import { argv, spawnAsync } from "lith:process";
import { signing } from "../../src/host/signing/macos.js";
import { temporary } from "./temporary.js";

await temporary(async (ref, path) => {
  const creator = await spawnAsync(argv[2]!, ["create", path], { encoding: "utf8" });
  if (creator.status !== 0) throw new Error("key creation failed");
  const publicKey = await crypto.subtle.importKey("raw", Uint8Array.fromHex(creator.stdout.trim()),
    { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  const message = Uint8Array.of(1, 2, 3);
  const signature = await signing(ref).sign("key", message);
  if (!await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, publicKey, signature, message))
    throw new Error("signature did not match the creator's key");
});
