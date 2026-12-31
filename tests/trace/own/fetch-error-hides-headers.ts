// What a failed request or a rejected header value is reported with does not show the headers of the request.
import { inspect } from "lith:cli";
const headers = { authorization: "secret-token" };
const failures: [string, () => Promise<unknown>][] = [
  ["no server", () => fetch("http://127.0.0.1:1/", { headers })], ["scheme", () => fetch("nope://a/", { headers })],
  ["aborted", () => fetch("http://127.0.0.1:1/", { headers, signal: AbortSignal.abort() })],
  ["used body", async () => { const r = new Request("http://127.0.0.1:1/", { headers, method: "POST", body: "b" }); await r.text(); return fetch(r); }],
];
for (const [name, run] of failures) {
  try { await run(); console.log(name, "no error"); }
  catch (e) { console.log(name, (e as Error).name, inspect(e, { depth: null }).includes("secret-token"), String((e as Error).stack).includes("secret-token")); }
}
