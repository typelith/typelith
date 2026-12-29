// Built for Windows by ../windows.test.mjs and run in the VM's console session: an auth session over the loopback
// redirect (the PowerShell side plays the provider: it reads the redirect URI this prints and requests it), then the
// typed refusals.
import { openAuthSession, openInApp, PlatformError } from "@lapisui/browser";
import { argv } from "lith:process";
import { writeFileSync } from "lith:fs";

const [step, file] = argv.slice(2);
try {
  if (step === "auth") {
    const result = await openAuthSession({
      state: "s-42",
      redirect: { kind: "loopback", path: "/callback" },
      authorizationUrl: (redirectUri) => {
        writeFileSync(file!, redirectUri);
        const url = new URL("https://127.0.0.1:9/authorize");
        url.searchParams.set("redirect_uri", redirectUri);
        url.searchParams.set("state", "s-42");
        return url;
      },
    });
    console.log("auth " + JSON.stringify(result).replace(/127\.0\.0\.1:\d+/, "127.0.0.1:PORT"));
  } else if (step === "cancel") {
    const controller = new AbortController();
    const done = openAuthSession({
      state: "s", redirect: { kind: "loopback", path: "/cb" }, signal: controller.signal,
      authorizationUrl: (redirectUri) => "https://127.0.0.1:9/authorize?r=" + redirectUri.length,
    });
    setTimeout(() => controller.abort(), 500);
    console.log("cancel " + JSON.stringify(await done));
  } else if (step === "refusals") {
    for (const run of [
      () => openInApp("https://example.com/"),
      () => openAuthSession({ state: "s", redirect: { kind: "fixed", uri: "app://cb" }, authorizationUrl: () => "https://x/" }),
      () => openAuthSession({ state: "s", ephemeral: "require", redirect: { kind: "loopback", path: "/cb" }, authorizationUrl: () => "https://x/" }),
      () => openAuthSession({ state: "s", redirect: { kind: "loopback", path: "/cb" }, authorizationUrl: () => "http://x/" }),
    ]) {
      try { await run(); console.log("refusal none"); } catch (e) { console.log("refusal " + (e instanceof PlatformError ? e.code : String(e))); }
    }
  }
} catch (e) {
  console.log("error " + (e instanceof PlatformError ? e.code : String(e)));
}
