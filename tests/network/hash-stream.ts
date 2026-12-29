import { createHash } from "lith:crypto";

// Reuse a nonzero-offset window. Mutating it after update must leave the prior digest input intact.
const bytes = new Uint8Array(65538);
bytes[0] = 7;
bytes[65537] = 9;
const chunk = bytes.subarray(1, 65537);
const state = createHash("sha256");
for (let i = 0; i < 4096; i++) {
  chunk[0] = i & 255;
  state.update(chunk);
}
console.log(state.digest("hex"));
try { state.update("late"); } catch { console.log("update rejected"); }
try { state.digest(); } catch { console.log("digest rejected"); }
