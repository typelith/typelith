// @deviation: #61 — lith:http fileResponse has no Node shim. Check RFC 9110 ranges and validators on a disk-backed slice.
import { file, mkdirSync, rmSync, writeFileSync } from "lith:fs";
import { fileResponse, serve } from "lith:http";

async function main(): Promise<void> {
  const dir = "out/tmp/http-file-response/";
  mkdirSync(dir, { recursive: true });
  writeFileSync(dir + "data", "!0123456789?");
  const data = file(dir + "data").slice(1, -1, "text/plain");
  const server = await serve({ port: 0, maxBody: Number.MAX_SAFE_INTEGER }, req => {
    const blob = req.url.endsWith("/empty") ? data.slice(0, 0) : data;
    return fileResponse(req, blob, { ETag: req.url.endsWith("/weak") ? 'W/"v1"' : '"v1"' });
  });
  const base = "http://127.0.0.1:" + server.port;
  try {
    for (const [path, range, condition, none] of [
      ["/", "", "", ""],
      ["/", "bytes=2-5", "", ""],
      ["/", "bytes=7-", "", ""],
      ["/", "bytes=-3", "", ""],
      ["/", "bytes=8-99", "", ""],
      ["/", "bytes=-20", "", ""],
      ["/", "bytes=10-", "", ""],
      ["/", "bytes=5-2", "", ""],
      ["/", "bytes=-0", "", ""],
      ["/empty", "bytes=0-0", "", ""],
      ["/", "bytes=1-2,4-5", "", ""],
      ["/", "bytes=two-3", "", ""],
      ["/", "bytes=-", "", ""],
      ["/", "items=0-1", "", ""],
      ["/", "bytes=0-0", '"v1"', '"other"'],
      ["/", "bytes=0-0", '"v2"', ""],
      ["/", "bytes=0-0", 'W/"v1"', ""],
      ["/weak", "bytes=0-0", 'W/"v1"', ""],
      ["/", "bytes=10-", "", '"v1"'],
      ["/", "bytes=1-2", "", '"a,b", W/"v1"'],
      ["/", "", "", "*"],
    ] as [string, string, string, string][]) {
      const headers = new Headers();
      if (range !== "") headers.set("Range", range);
      if (condition !== "") headers.set("If-Range", condition);
      if (none !== "") headers.set("If-None-Match", none);
      const r = await fetch(base + path, { headers });
      console.log(r.status, r.headers.get("accept-ranges"), r.headers.get("content-range") ?? "-", r.headers.get("etag"), (await r.text()) || "-");
    }
  } finally {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
}
main();
