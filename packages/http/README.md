# @typelith/http

**For native programs compiled by `lith` only.** It needs their sockets and their QUIC. In a web page, or in Node, its functions throw an error that says so; use `fetch` there.

HTTP/2 over any byte stream and HTTP/3 over any datagram socket, client and server, with the `Request` and `Response` of `fetch`. The built-in `lith:http` is an HTTP/1.1 server, and the built-in `fetch` an HTTP/1.1 client.

```ts
import { connect, listenLocal, local, serve } from "@typelith/http";

const server = serve(await listenLocal("./s"), () => new Response("over HTTP/2"));
const connection = await connect(local("./s"));
console.log(await (await connection.fetch("/")).text());
await connection.close();
await server.close();
```
