import { connect, generateIdentity, listenQuic, quic, serve } from "@typelith/http23";
import * as process from "lith:process";
const identity = generateIdentity();
const listener = await listenQuic({ identity, clients: "any" });
const server = serve(listener, () => new Response("x"));
const c = await connect(quic({ host: "127.0.0.1", port: listener.port, fingerprint: identity.fingerprint }));
console.log("hello " + (await c.fetch("/")).status + new URL("http://a/b").pathname + process.pid);
await c.close();
await server.close();
