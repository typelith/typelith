import { serve, upgradeWebSocket } from "lith:http";

async function drain(force: boolean): Promise<void> {
  let entered = (): void => {};
  const started = new Promise<void>(resolve => { entered = resolve; });
  let resume = (): void => {};
  const release = new Promise<void>(resolve => { resume = resolve; });
  const server = await serve({ port: 0 }, async request => {
    entered();
    await release;
    return new Response("complete");
  });
  const response = fetch("http://127.0.0.1:" + server.port + "/").then(r => r.text()).catch(() => "aborted");
  await started;
  let closed = false;
  const closing = (force ? server.close({ force: true }) : server.close()).then(() => { closed = true; });
  await Promise.resolve();
  if (!force && closed) throw new Error("early close");
  if (force) await closing;
  resume();
  console.log(force, await response);
  await closing;
}

async function echo(): Promise<void> {
  const server = await serve({ port: 0 }, req => {
    const upgraded = upgradeWebSocket(req);
    upgraded.socket.onmessage = event => upgraded.socket.send(event.data);
    return upgraded.response;
  });
  const client = new WebSocket("ws://127.0.0.1:" + server.port + "/echo");
  await new Promise<void>((resolve, reject) => {
    client.onopen = () => client.send("hello");
    client.onmessage = event => {
      console.log("echo", event.data);
      client.close(1000, "done");
    };
    client.onclose = event => { console.log("close", event.code); resolve(); };
    client.onerror = () => reject(new Error("WebSocket failed"));
  });
  await server.close();
}

async function main(): Promise<void> {
  await drain(false);
  await drain(true);
  await echo();
}
main();
