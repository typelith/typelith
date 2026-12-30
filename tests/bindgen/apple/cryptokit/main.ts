import { swiftTransport } from "@typelith/bindgen-darwin";
import { installTransport, SHA256 } from "./src/gen/macos.gen.ts";

installTransport(swiftTransport("CryptoKit"));

const hash = SHA256.init();
hash.update(new Uint8Array([97]));
hash.update(new Uint8Array([98, 99]));
console.log("sha256", Array.from(hash.finalize(), (b) => b.toString(16).padStart(2, "0")).join(""));
await hash.close();
