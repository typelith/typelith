import { argv } from "lith:process";

async function probe(path: string): Promise<void> {
  const client = new WebSocket(argv[2]! + path, ["chat", "other"]);
  await new Promise<void>(resolve => {
    client.onopen = () => {
      console.log("open", client.protocol, client.binaryType);
      if (path === "/pressure") {
        client.send(new Uint8Array(1048577));
        console.log("accepted");
        client.send("ready");
      }
    };
    client.onerror = () => console.log("error");
    client.onmessage = event => {
      if (path === "/pressure") console.log("blob", event.data instanceof Blob, (event.data as Blob).size, client.bufferedAmount);
      else console.log("message", event.data);
      client.close(1000, "done");
    };
    client.onclose = event => {
      console.log("close", event.code, event.reason, event.wasClean);
      resolve();
    };
  });
}
async function main(): Promise<void> {
  await probe("/full");
  await probe("/half");
  await probe("/pressure");
  await probe("/redirect");
  await probe("/invalid");
}
main();
