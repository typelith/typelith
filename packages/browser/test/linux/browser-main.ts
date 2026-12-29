// Built by ../linux.test.mjs with `lith build` and run in a private desktop session (xdg-desktop-portal + gtk backend, the
// http / https handler logging what it is launched with): openInApp through OpenURI, and the loopback openAuthSession
// (the test plays the identity provider: it reads the authorization URL the handler received and calls the redirect).
import { PlatformError, openAuthSession, openInApp } from "@lapisui/browser";

async function code(work: () => Promise<unknown>): Promise<string> {
  try {
    return String(await work());
  } catch (e) {
    return e instanceof PlatformError ? e.code : String(e);
  }
}

const auth = (state: string, signal?: AbortSignal) => openAuthSession({
  state, redirect: { kind: "loopback", path: "/cb" }, ephemeral: "prefer",
  authorizationUrl: (redirect) => {
    const url = new URL("https://idp.example/authorize");
    url.searchParams.set("client_id", "lith");
    url.searchParams.set("redirect_uri", redirect);
    url.searchParams.set("state", state);
    return url;
  },
  ...(signal === undefined ? {} : { signal }),
});

async function main(): Promise<void> {
  console.log("external", await code(() => openInApp("https://example.org/a?x=1&y=2", { fallback: "external" })));
  console.log("no fallback", await code(() => openInApp("https://example.org/")));
  console.log("file url", await code(() => openInApp("file:///etc/passwd", { fallback: "external" })));
  console.log("fixed redirect", await code(() => openAuthSession({ state: "s", redirect: { kind: "fixed", uri: "app://cb" }, authorizationUrl: (r) => r })));
  const good = await auth("S-good");
  console.log("auth good", good.status, good.status === "success" ? new URL(good.url).search : "");
  console.log("auth bad state", await code(() => auth("S-bad")));
  const ctl = new AbortController();
  setTimeout(() => ctl.abort(), 1500);
  console.log("auth cancelled", (await auth("S-cancel", ctl.signal)).status);
}

await main();
