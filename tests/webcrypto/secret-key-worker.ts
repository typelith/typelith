import { SecretKey } from "lith:crypto";
import { parentPort } from "lith:worker";

using key = SecretKey.generate(32);
let name = "none";
try {
  parentPort!.postMessage(key);
} catch (e) {
  name = e instanceof DOMException ? e.name : String(e);
}
parentPort!.postMessage(name);
