// Run this program by hand on a Mac with Touch ID. Cancel the first prompt and approve the next five.
import { PlatformError } from "@lapisui/keychain";
import { biometric } from "../../src/host/biometric/macos.js";
import { passwords } from "../../src/host/macos.js";
import { temporary } from "./temporary.js";

await temporary(async ref => {
  const bio = biometric(ref);
  let cancelled = false;
  try { await bio.getPassword("account"); }
  catch (error) {
    if (!(error instanceof PlatformError) || error.code !== "USER_CANCELLED") throw error;
    cancelled = true;
  }
  if (!cancelled) throw new Error("expected cancellation");
  await bio.setPassword("account", "test");
  if (await passwords(ref).getPassword("account", { interaction: "deny" }) !== null) throw new Error("shared namespace");
  if (await bio.getPassword("account") !== "test") throw new Error("password mismatch");
  await bio.setBytes("account", Uint8Array.of(1, 2));
  const bytes = await bio.getBytes("account");
  try {
    if (!bytes || bytes.length !== 2 || bytes[0] !== 1 || bytes[1] !== 2) throw new Error("bytes mismatch");
  } finally { bytes?.fill(0); }
  await bio.deleteItem("account");
});
