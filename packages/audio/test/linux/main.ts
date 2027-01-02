import { argv } from "lith:process";
import { open, PlatformError } from "@lapisui/audio";
const request = (path: string) => ({ url: argv[2]! + path, headers: { "X-Test": "allowed" } });
const p = await open(request("/a"));
try {
  if (p.connection()?.encrypted !== false) throw new Error("connection");
  await p.setNowPlaying({ title: "Monitor test", artist: "Lapis" });
  await p.play();
  const slow = argv[3] === "slow";
  const ready = p.setNext(request(slow ? "/slow" : "/b"));
  await new Promise<void>(r => setTimeout(r, slow ? 1200 : 350));
  {
    await using st = p.status();
    if ((await st[Symbol.asyncIterator]().next()).value?.state !== "playing") throw new Error("ended before next was ready");
  }
  const a = await p.progress();
  console.log("position", a.track, a.position);
  await ready;
  for await (const s of p.status()) {
    if (s.state === "failed") throw new Error(s.message);
    if (s.state === "ended") break;
  }
  const end = await p.progress();
  console.log("end", end.track, end.position);
} finally { await p.close(); }

let refused = false;
try { await (await open(request("/unknown"))).close(); }
catch (e) { refused = e instanceof PlatformError && e.code === "UNSUPPORTED_OPTION" && e.message === "unknown media container"; }
if (!refused) throw new Error("unknown container");
