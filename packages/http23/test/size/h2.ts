import { connect, listenLocal, local, serve } from "@typelith/http23";
import * as process from "lith:process";
const server = serve(await listenLocal(process.argv[2]!), () => new Response("x"));
const c = await connect(local(process.argv[2]!));
console.log("hello " + (await c.fetch("/")).status + new URL("http://a/b").pathname + process.pid);
await c.close();
await server.close();
