import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { resolve, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { buildLinuxProgram, until } from "../../../tests/linux-env/harness.mjs";
import { avSkip, media } from "../../../tests/linux-env/av.mjs";

// Two one-second, constant-level PCM calibration blocks. A missing sample is visible even at the join.
function block(level) {
  const b = Buffer.alloc(44 + 48000 * 4);
  b.write("RIFF"); b.writeUInt32LE(b.length - 8, 4); b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(2, 22);
  b.writeUInt32LE(48000, 24); b.writeUInt32LE(192000, 28);
  b.writeUInt16LE(4, 32); b.writeUInt16LE(16, 34);
  b.write("data", 36); b.writeUInt32LE(b.length - 44, 40);
  for (let i = 44; i < b.length; i += 2) b.writeInt16LE(level, i);
  return b;
}
test("Pulse monitor has no gap on automatic advance and reports device position", {
  skip: avSkip("pulseaudio", "parec", "pactl"),
}, async t => {
  const built = await buildLinuxProgram({ pkg: resolve(import.meta.dirname, ".."), main: "test/linux/main.ts", mode: "dev" });
  t.after(built.cleanup);
  assert.equal(built.status, 0, built.messages.join(""));
  const blocks = { "/unknown": Buffer.from("unknown"), "/a": block(8192), "/b": block(-8192) };
  const delays = new Map([["/b", 500], ["/slow", 1700]]);
  const m = await media(t, built.exe, (req, res) => {
    if (req.headers["x-test"] !== "allowed") return res.writeHead(403).end();
    const b = blocks[req.url === "/slow" ? "/b" : req.url], range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? "");
    if (!b || !range) return res.writeHead(400).end();
    const start = Number(range[1]), end = Math.min(Number(range[2] || b.length - 1), b.length - 1);
    if (start > end) return res.writeHead(416).end();
    res.writeHead(206, { "Content-Type": "audio/wav", "Content-Length": end - start + 1,
      "Content-Range": `bytes ${start}-${end}/${b.length}` });
    const send = () => res.end(b.subarray(start, end + 1));
    const delay = delays.get(req.url);
    if (delays.delete(req.url)) setTimeout(send, delay);
    else send();
  });
  if (!m) return;
  const s = m.session;
  const socket = join(s.env.XDG_RUNTIME_DIR, "native");
  // A sink that rewinds when a stream starts has by then given its monitor what it will render again: a recorder with a short
  // latency lost the first 20 ms, of paplay as of a player of ours.
  const pulse = s.start("pulseaudio", ["-n", "--daemonize=no", "--exit-idle-time=-1", "--use-pid-file=no",
    "-L", "module-native-protocol-unix socket=" + socket, "-L", "module-null-sink sink_name=test rate=48000 channels=2 norewinds=1"]);
  s.env.PULSE_SERVER = "unix:" + socket;
  try {
    await until("private PulseAudio", () => pulse.exitCode !== null || s.run("pactl", ["info"]).status === 0, 6000);
  } catch { return t.skip("NOT RUN: private PulseAudio server did not start"); }
  if (pulse.exitCode !== null) return t.skip("NOT RUN: private PulseAudio server exited during startup");
  assert.match(s.run("pactl", ["list", "short", "sources"]).stdout, /test\.monitor/);
  const monitor = spawn("parec", ["-d", "test.monitor", "--raw", "--channels=2", "--rate=48000",
    "--format=float32le", "--latency-msec=20"], { env: s.env, stdio: ["ignore", "pipe", "inherit"] });
  s.children.push(monitor);
  const chunks = [];
  monitor.stdout.on("data", b => chunks.push(b));
  await until("monitor data", () => chunks.length > 0);
  const out = await m.run();
  const position = Number(/position 0 ([0-9.]+)/.exec(out)?.[1]);
  assert.ok(position > 0.08 && position < .8, out);
  assert.match(out, /end 1 1\b/);
  await sleep(250);
  const bytes = Buffer.concat(chunks), levels = [];
  for (let i = 0; i + 7 < bytes.length; i += 8) levels.push(bytes.readFloatLE(i));
  const first = levels.findIndex(v => v > .2), second = levels.findIndex(v => v < -.2);
  assert.ok(first >= 0 && Math.abs(second - first - 48000) <= 2, JSON.stringify({ first, second }));
  assert.ok(second > first);
  assert.ok(levels.length >= second + 47990);
  for (let i = first; i < second + 47990; i++)
    assert.ok(Math.abs(levels[i] - (i < second ? .25 : -.25)) < .01, "missing or changed sample " + i);

  // A second run crosses EOF while setNext is still reading. Move the stream explicitly
  // on this private server, after finishing the sample-exact check on the first sink.
  assert.equal(s.run("pactl", ["load-module", "module-null-sink", "sink_name=other", "rate=48000"]).status, 0);
  assert.equal(s.run("pactl", ["set-default-sink", "test"]).status, 0);
  // An idle null sink renders 2 s ahead, and what is moved there is heard only after that. A silent stream of short latency
  // holds the sink where a device would be.
  s.children.push(spawn("pacat", ["-d", "other", "--latency-msec=20", "/dev/zero"], { env: s.env, stdio: "ignore" }));
  const inputs = () => s.run("pactl", ["list", "short", "sink-inputs"]).stdout.split("\n").filter(Boolean).map(line => line.split(/\s+/)[0]);
  const [silent] = await until("the silent stream", () => inputs().length && inputs());
  await until("the sink to take the latency", () => Number(/Name: other\n[\s\S]*?Latency: (\d+) usec/.exec(s.run("pactl", ["list", "sinks"]).stdout)?.[1]) < 100_000);
  const slow = m.run("slow");
  const input = await until("active playback stream", () => inputs().find(id => id !== silent));
  const move = s.run("pactl", ["move-sink-input", input, "other"]);
  const result = await slow;
  assert.equal(move.status, 0, move.stderr);
  assert.match(result, /position 0 (?:1(?:\.0+)?|0\.9\d*)\b/);
  assert.match(result, /end 1 1\b/);
});
