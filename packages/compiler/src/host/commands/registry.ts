// The HTTP side of a toolchain source, for `lith toolchain` and the build scripts: token, redirects, retries.
import { decodePacket } from "../cdp.ts";

/** A layer of hundreds of MB takes as long as it takes: what ends an attempt is this long without a byte. */
const STALLED_MS = 60_000, ATTEMPTS = 3, MAX_REDIRECTS = 5;
const ACCEPT = "application/vnd.oci.image.index.v1+json, application/vnd.oci.image.manifest.v1+json, application/octet-stream";

/** The source broke a rule of this client; asking again would not change that. */
class Refused extends Error {}

class HttpStatus extends Error {
  readonly status: number;
  constructor(status: number) {
    super("Toolchain HTTP " + status);
    this.status = status;
  }
}

/** HTTPS, or plain HTTP to this machine itself. */
function secure(url: URL): boolean {
  return url.protocol === "https:" || (url.protocol === "http:" && ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname));
}

interface Challenge { readonly realm: URL; readonly service: string | undefined }

/** `Bearer realm="…",service="…"`. The scope a registry proposes is not read: only a pull of the requested repository is asked for. */
function bearer(header: string | null): Challenge | undefined {
  if (header === null || !/^bearer /i.test(header)) return undefined;
  const params = new Map([...header.matchAll(/([a-z_]+)="([^"]*)"/gi)].map(m => [m[1]!.toLowerCase(), m[2]!]));
  const realm = params.get("realm");
  return realm === undefined ? undefined : { realm: new URL(realm), service: params.get("service") };
}

/**
 * Reads from one source. An OCI registry that asks for a token (ghcr.io does for public packages too) gets an anonymous one, which
 * is sent to the registry's own origin and nowhere else: its blobs are redirected to another host. Nothing read here is trusted; the
 * caller checks digest and size.
 */
export function client(): { download(url: string, accept?: string): Promise<Uint8Array> } {
  // one token per repository of a registry
  const tokens = new Map<string, { readonly challenge: Challenge; readonly token: string }>();

  async function anonymous(challenge: Challenge, repository: string, signal: AbortSignal): Promise<string> {
    const url = new URL(challenge.realm.href);
    if (!secure(url)) throw new Refused("Toolchain registry asks for a token over " + url.protocol);
    if (challenge.service !== undefined) url.searchParams.set("service", challenge.service);
    url.searchParams.set("scope", "repository:" + repository + ":pull");
    const response = await fetch(url.href, { redirect: "error", signal });
    if (!response.ok) throw Error("Toolchain token HTTP " + response.status);
    const answer = decodePacket(await response.text()) as { token?: string; access_token?: string };
    const token = answer.token ?? answer.access_token;
    if (typeof token !== "string" || !/^[\w.+/=~-]+$/.test(token)) throw new Refused("Toolchain registry sent no token");
    return token;
  }

  async function attempt(start: URL, accept: string, signal: AbortSignal, waiting: () => void): Promise<Response> {
    const repository = /^\/v2\/(.+)\/(?:manifests|blobs|tags)\/[^/]+$/.exec(start.pathname)?.[1];
    const key = start.origin + " " + repository;
    let url = start, redirects = 0, renewed = false;
    for (;;) {
      waiting();
      const held = url.origin === start.origin ? tokens.get(key) : undefined;
      const headers: Record<string, string> = { accept };
      if (held) headers["authorization"] = "Bearer " + held.token;
      const response = await fetch(url.href, { redirect: "manual", signal, headers });
      const status = response.status;
      if (response.ok) return response;
      await response.body?.cancel();
      const location = response.headers.get("location");
      if ([301, 302, 303, 307, 308].includes(status) && location !== null) {
        const next = new URL(location, url);
        if (++redirects > MAX_REDIRECTS) throw new Refused("Too many redirects from the toolchain source");
        if (!secure(next) || (url.protocol === "https:" && next.protocol !== "https:"))
          throw new Refused("Toolchain source redirects to " + next.protocol + "//" + next.host);
        url = next;
        continue;
      }
      // 401 asks for a token; ghcr.io answers a token it no longer takes with 403
      if (!renewed && repository !== undefined && url.origin === start.origin && (status === 401 || (status === 403 && held))) {
        const challenge = bearer(response.headers.get("www-authenticate")) ?? held?.challenge;
        if (challenge) {
          renewed = true;
          waiting();
          tokens.set(key, { challenge, token: await anonymous(challenge, repository, signal) });
          continue;
        }
      }
      throw new HttpStatus(status);
    }
  }

  return {
    async download(address: string, accept: string = ACCEPT): Promise<Uint8Array> {
      const start = new URL(address);
      if (!secure(start)) throw new Refused("Expected HTTPS toolchain source");
      for (let count = 1; ; count++) {
        const stop = new AbortController();
        let timer: ReturnType<typeof setTimeout> | undefined;
        const waiting = (): void => {
          clearTimeout(timer);
          timer = setTimeout(() => stop.abort(new Error("Toolchain source sent nothing for 60 s")), STALLED_MS);
        };
        try {
          const response = await attempt(start, accept, stop.signal, waiting);
          const parts: Uint8Array[] = [];
          let size = 0;
          for (const reader = response.body!.getReader(); ;) {
            const part = await reader.read();
            if (part.done) break;
            waiting();
            parts.push(part.value);
            size += part.value.length;
          }
          const all = new Uint8Array(size);
          let at = 0;
          for (const part of parts) { all.set(part, at); at += part.length; }
          return all;
        } catch (e) {
          // What the server says it does not have, it will not have the next time either
          if (count === ATTEMPTS || e instanceof Refused || (e instanceof HttpStatus && e.status < 500)) throw e;
        } finally {
          clearTimeout(timer);
        }
      }
    },
  };
}

/** One URL, with the token and redirect rules of `client`. */
export function download(url: string, accept?: string): Promise<Uint8Array> {
  return client().download(url, accept);
}

/** Where releases are published; `LITH_REGISTRY` and the source in config.json come first. */
export const DEFAULT_SOURCE = { kind: "oci", url: "https://ghcr.io/v2/typelith/toolchain" } as const;
