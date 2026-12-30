import type * as Contract from "../contract.d.ts";
import { PlatformError, unsupported } from "@lapisui/capability-types";

function popup(url: URL): Window {
  if (!globalThis.window?.open) unsupported();
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new PlatformError("UNSUPPORTED_OPTION");
  const child = window.open("about:blank", "_blank");
  if (!child) throw new PlatformError("PERMISSION_DENIED");
  child.opener = null;
  child.location.replace(url.href);
  return child;
}

export async function openInApp(url: string, opts?: Contract.BrowserOptions): Promise<"external"> {
  if (opts?.fallback !== "external") unsupported();
  if (!URL.canParse(url)) throw new PlatformError("UNSUPPORTED_OPTION");
  popup(new URL(url));
  return "external";
}

export async function openAuthSession(opts: Contract.AuthSessionOptions): Promise<Contract.AuthSessionResult> {
  if (opts.signal?.aborted) return { status: "cancelled" };
  if (!globalThis.window?.open) unsupported();
  if (opts.ephemeral === "require" || opts.redirect.kind !== "fixed" || !opts.state) {
    throw new PlatformError("UNSUPPORTED_OPTION");
  }
  const redirect = new URL(opts.redirect.uri);
  if (redirect.origin !== window.location.origin || redirect.hash || redirect.search) {
    throw new PlatformError("UNSUPPORTED_OPTION");
  }
  const url = new URL(opts.authorizationUrl(redirect.href));
  if (url.protocol !== "https:") throw new PlatformError("UNSUPPORTED_OPTION");
  const child = popup(url);
  // Read only the original popup after it returns to this origin.
  return new Promise((resolve, reject) => {
    function finish(result?: Contract.AuthSessionResult) {
      clearInterval(timer);
      opts.signal?.removeEventListener("abort", cancel);
      child.close();
      if (result) resolve(result);
      else reject(new PlatformError("SYSTEM_POLICY"));
    }
    function cancel() { finish({ status: "cancelled" }); }
    const timer = setInterval(() => {
      if (child.closed) return cancel();
      let href: string;
      try { href = child.location.href; }
      catch { return; } // Cross-origin provider page.
      const callback = new URL(href);
      if (callback.origin !== redirect.origin || callback.pathname !== redirect.pathname) return;
      const states = callback.searchParams.getAll("state");
      if (states.length !== 1 || states[0] !== opts.state) return finish();
      finish({ status: "success", url: href });
    }, 200);
    opts.signal?.addEventListener("abort", cancel, { once: true });
    if (opts.signal?.aborted) cancel();
  });
}

openInApp satisfies typeof Contract.openInApp;
openAuthSession satisfies typeof Contract.openAuthSession;
