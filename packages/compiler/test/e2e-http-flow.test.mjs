import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { buildProgram, runProgram } from "./support/build-program.mjs";

const run = promisify(execFile);
const cwd = fileURLToPath(new URL("../../../", import.meta.url));

async function probe(file, args) {
  const started = Promise.withResolvers();
  let paused;
  const server = createServer(async (req, res) => {
    switch (req.url) {
      case "/upload": {
        let size = 0;
        req.on("data", chunk => { size += chunk.length; });
        req.once("data", () => {
          req.pause();
          paused = req;
          started.resolve();
        });
        req.on("end", () => res.end(String(size)));
        return;
      }
      case "/blocked":
        await started.promise;
        res.end("paused");
        return;
      case "/resume":
        paused.resume();
        res.end("ok");
        return;
      case "/small":
        // Write the exact octets. ServerResponse may UTF-8 encode a string
        // header when serializing it together with the first body chunk.
        res.socket.end(Buffer.from("HTTP/1.1 200 OK\r\nConnection: close\r\nX-Raw: \x80\xff\r\nContent-Length: 3\r\n\r\nabc", "latin1"));
        return;
      case "/cut":
        res.socket.end("HTTP/1.1 200 OK\r\nContent-Length: 32\r\n\r\nshort");
        return;
      case "/redirect":
        req.resume();
        await once(req, "end");
        res.writeHead(307, { location: "/small" }).end();
        return;
      default: res.writeHead(404).end();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const { stdout } = await run(file, [...args, "http://127.0.0.1:" + server.address().port], { cwd, timeout: 30000 });
    return stdout.trimEnd().split("\n");
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

test("HTTP upload backpressure, raw headers, BYOB, half-close and one-shot redirect match Node", async () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-flow-"));
  const dir = tmp.path;
  const source = "tests/network/http-flow.ts";
  const reference = join(dir, "node.mts");
  writeFileSync(reference, readFileSync(join(cwd, source), "utf8").replace('"lith:process"', '"node:process"'));
  const expected = await probe(process.execPath, [reference]);
  assert.deepEqual(expected, ["bounded true", "upload 33554432 512", "bytes 128 255", "byob 3 97", "end true", "half-close TypeError", "replay TypeError"]);
  const bin = join(dir, "flow");
  buildProgram([source, "--jobs", "4", "--release", "-o", bin], { cwd });
  assert.deepEqual(await probe(bin, []), expected);
});

test("HTTP abort synchronously cancels the locked upload once and releases it", async () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-cancel-"));
  const dir = tmp.path;
  const bin = join(dir, "cancel");
  buildProgram(["tests/network/http-cancel.ts", "--jobs", "4", "-o", bin], { cwd });
  const stdout = runProgram(bin, [], { cwd, timeout: 15000 });
  assert.deepEqual(stdout.trimEnd().split("\n"), ["cancel 1", "reason stop", "done 1 false"]);
});

test("fileResponse", async t => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-ranges-"));
  const dir = tmp.path;
  const bin = join(dir, "server");
  buildProgram(["tests/network/http-file-response.ts", "--jobs", "4", "-o", bin], { cwd });
  const probe = name => runProgram(bin, [name], { cwd: dir, timeout: 15000 }).trimEnd().split("\n");
  await t.test("a selected file interval survives growth and fails before its head on truncation", () => {
    assert.deepEqual(probe("ranges"), ["500 - Internal Server Error", "206 bytes 2-7/10 234567"]);
  });
  await t.test("matching If-None-Match uses the request method for both wildcard and explicit tags", () => {
    assert.deepEqual(probe("tags"), ["GET 304 304", "HEAD 304 304", "POST 412 412", "PUT 412 412"]);
  });
});
