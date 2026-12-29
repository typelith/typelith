// Built by ../linux.test.mjs with `lith build` and run against the real system bus: fprintd's status and authenticate.
import { PlatformError, authenticate, status } from "@lapisui/biometrics";

async function main(): Promise<void> {
  console.log("status", await status());
  try {
    console.log("authenticate", await authenticate({ reason: "test" }));
  } catch (e) {
    console.log("authenticate", e instanceof PlatformError ? e.code : String(e));
  }
}

await main();
