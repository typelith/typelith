import { file, writeFileSync } from "lith:fs";
import { fileResponse, serve } from "lith:http";
import { argv } from "lith:process";

async function main(): Promise<void> {
  const data = file("data");
  if (argv[2] === "tags") {
    writeFileSync("data", "0123456789");
    for (const method of ["GET", "HEAD", "POST", "PUT"]) {
      const status = (tag: string): number => {
        const request = new Request("http://localhost/", { method, headers: { "if-none-match": tag } });
        return fileResponse(request, data, { etag: '"v1"' }).status;
      };
      console.log(method, status("*"), status('"v1"'));
    }
    return;
  }
  const server = await serve({ port: 0 }, request => {
    const grow = request.url.endsWith("/grow");
    writeFileSync("data", grow ? "!0123456789" : "0123456789");
    const response = fileResponse(request, grow ? data.slice(-10) : data);
    if (grow && response.body === null) throw new Error("Missing range body");
    writeFileSync("data", grow ? "!0123456789++" : "0123");
    return response;
  });
  try {
    for (const path of ["/shrink", "/grow"]) {
      const response = await fetch("http://127.0.0.1:" + server.port + path, { headers: { range: "bytes=2-7" } });
      console.log(response.status, response.headers.get("content-range") ?? "-", await response.text());
    }
  } finally {
    await server.close();
  }
}
main();
