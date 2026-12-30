# @typelith/http

HTTP/2 over any byte stream and HTTP/3 over any datagram socket, client and server, with the `Request` and `Response` of `fetch`.

## Install

```sh
npm install @typelith/http@latest
```

`lith`, the Typelith toolchain, compiles it: [Getting started](https://github.com/typelith/typelith/blob/main/docs/getting-started.md#installation) says how to install it.

## Example

```ts
// src/main.ts
import { connect, listenLocal, local, serve } from "@typelith/http";

const server = serve(await listenLocal("./s"), () => new Response("over HTTP/2"));
const connection = await connect(local("./s"));
console.log(await (await connection.fetch("/")).text());
await connection.close();
await server.close();
```

It prints `over HTTP/2`.

## Platforms

Native programs only, built and run from npm on Linux and macOS. In a web page or in Node its functions throw an error that says so; use `fetch` there. Android, iOS and Windows are not tested from npm.

The built-in `lith:http` is an HTTP/1.1 server, and the built-in `fetch` an HTTP/1.1 client.
