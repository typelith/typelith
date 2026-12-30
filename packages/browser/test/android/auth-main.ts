// E2E program for @lapisui/browser openAuthSession (fixed custom-scheme redirect, loopback redirect, cancel & ephemeral refusal).
import { openAuthSession } from "@lapisui/browser";
import { logLine } from "../../../bindgen-android/test-support/log.js";

async function code(f: () => Promise<unknown>): Promise<unknown> {
  try { await f(); return "ok"; } catch (e) { return (e as { code?: string }).code ?? String(e); }
}

async function main(): Promise<void> {
  const mkAuthUrl = (u: string, st?: string): string => {
    const q = new URLSearchParams({ redirect_uri: u });
    if (st !== undefined) q.set("state", st);
    return `https://example.com/oauth/authorize?${q.toString()}`;
  };
  const eph = await code(() => openAuthSession({
    state: "s0",
    redirect: { kind: "fixed", uri: "lithauth://cb" },
    authorizationUrl: u => mkAuthUrl(u),
    ephemeral: "require",
  }));
  logLine("ephemeral " + JSON.stringify(eph));

  // 1. Fixed custom-scheme redirect via LapisIntents onNewIntent
  const fixedPromise = openAuthSession({
    state: "st-fixed-1",
    redirect: { kind: "fixed", uri: "lithauth://callback" },
    authorizationUrl: u => mkAuthUrl(u, "st-fixed-1"),
  });
  logLine("ready_fixed");
  const fixedRes = await fixedPromise;
  logLine("fixed " + JSON.stringify(fixedRes));

  // 2. Loopback 127.0.0.1:0 redirect via lith:http
  let loopbackUri = "";
  const loopbackPromise = openAuthSession({
    state: "st-loop-2",
    redirect: { kind: "loopback", path: "/oauth/cb" },
    authorizationUrl: u => {
      loopbackUri = u;
      logLine("loopback_uri " + u);
      return `${u}?code=lb-ok&state=st-loop-2`;
    },
  });
  const loopbackRes = await loopbackPromise;
  logLine("loopback " + JSON.stringify({ uri: loopbackUri, result: loopbackRes }));

  // 3. Cancellation via AbortSignal
  const ac = new AbortController();
  ac.abort();
  const cancelled = await openAuthSession({
    state: "st-cancel",
    redirect: { kind: "fixed", uri: "lithauth://callback" },
    authorizationUrl: u => mkAuthUrl(u),
    signal: ac.signal,
  });
  logLine("cancelled " + JSON.stringify(cancelled));
  logLine("done");
}

main().catch((e: unknown) => { logLine("error " + String(e)); });
