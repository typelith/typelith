// The producer cannot finish until the server consumes the first frame.
// A collect-before-send implementation deadlocks here.
import { serve } from "lith:http";

async function main(): Promise<void> {
  let release = (): void => {};
  const seen = new Promise<void>(resolve => { release = resolve; });
  const server = await serve({ port: 0, maxBody: 8388608 }, async req => {
    const reader = req.body!.getReader();
    const first = await reader.read();
    release();
    let count = first.value!.length;
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      count += next.value.length;
    }
    const h = new Headers();
    h.append("set-cookie", "a=1; Expires=Wed, 21 Oct 2037 07:28:00 GMT");
    h.append("set-cookie", "b=2");
    h.set("x-count", String(count));
    let remaining = 32;
    return new Response(new ReadableStream<Uint8Array>({
      pull(c): void {
        if (remaining === 0) c.close();
        else c.enqueue(new Uint8Array(65536).fill(remaining--));
      },
    }), { headers: h });
  });
  let pulls = 0;
  const body = new ReadableStream<Uint8Array>({
    async pull(c): Promise<void> {
      if (pulls === 1) await seen;
      if (pulls === 32) c.close();
      else { pulls++; c.enqueue(new Uint8Array(65536)); }
    },
  });
  const response = await fetch("http://127.0.0.1:" + server.port, { method: "POST", body, duplex: "half" });
  console.log(pulls, response.headers.get("X-Count"));
  console.log(response.headers.getSetCookie().join("|"));
  const copy = new Headers(response.headers);
  copy.append("x-count", "extra");
  console.log(copy.get("x-count"), response.headers.get("x-count"));
  try { response.headers.delete("x-count"); } catch (e) { console.log((e as Error).name); }
  let total = 0, sum = 0;
  for await (const part of response.body!) {
    for (let i = 0; i < part.length; i++) sum += part[i]!;
    total += part.length;
  }
  console.log(total, sum);
  await server.close();
}
main();
