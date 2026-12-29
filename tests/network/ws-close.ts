import { argv } from "lith:process";

// Frames queued before the peer's Close still go out, and close() in
// CLOSING / CLOSED is a no-op. The test server checks the wire order.
async function probe(path: string): Promise<void> {
  const client = new WebSocket(argv[2]! + path);
  await new Promise<void>(resolve => {
    let late = 0, timer = path !== "/late";
    client.onopen = () => {
      console.log("open", client.readyState);
      if (path === "/drain") {
        client.send("m1");
        client.send(new Blob([new Uint8Array([1, 2, 3])]));
        client.send(new Uint8Array(70000));
        client.send("m4");
      } else if (path === "/late") {
        // The server's Close is already in flight and the server keeps the socket open for a
        // while: by now a conforming client is CLOSING (or already closed) and the send is
        // discarded, never transmitted behind the reply Close.
        setTimeout(() => {
          console.log("late closing", client.readyState >= 2);
          client.send("late");
          // WHATWG WebSockets send(): in CLOSING / CLOSED the byte length is added to bufferedAmount (and nothing is sent). Node 26.12.1
          // (undici) skips the addition and keeps 0: a declared deviation, the test pins Node's 0 and the spec's 4.
          console.log("late buffered", client.bufferedAmount);
          timer = true;
          if (report !== null) report();
        }, 40);
      } else client.send("go");
    };
    client.onerror = () => console.log("error", client.readyState);
    client.onmessage = event => {
      if (client.readyState !== 1) { late++; return; }
      console.log("message", event.data, client.readyState);
      client.close(1000, "done");
      client.close();
      client.close(3000, "again");
      try { client.close(1001); } catch (e) { console.log("invalid", (e as DOMException).name); }
      console.log("closing", client.readyState);
    };
    // The /late probe reports the close event only after its timer ran, so the output does not
    // depend on whether the connection ended before or after the timer.
    let report: (() => void) | null = null;
    client.onclose = event => {
      report = () => {
        console.log("close", event.code, event.reason, event.wasClean, client.readyState, late);
        client.close();
        client.close(1000, "after");
        console.log("closed", client.readyState);
        resolve();
      };
      if (timer) report();
    };
  });
}
async function main(): Promise<void> {
  await probe("/drain");
  await probe("/flood");
  await probe("/late");
}
main();
