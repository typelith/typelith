import { listenTcp, connectTcp, bindUdp, lookup, resolveDns, listenUnix, connectUnix } from "lith:net";
import { unlinkSync } from "lith:fs";
import { pid } from "lith:process";

async function main(): Promise<void> {
  const host = "127.0.0.1";
  console.log((await lookup(host)).family, (await resolveDns("localhost", "A")).includes(host));
  const listener = await listenTcp({ host, port: 0 });
  const client = await connectTcp({ host, port: listener.port });
  const peer = await listener.accept();
  const bytes = new Uint8Array([0, 65, 66, 0]).subarray(1, 3);
  await client.write(bytes);
  const buf = new Uint8Array(1);
  console.log(await peer.read(buf), buf[0]);
  console.log(await peer.read(buf), buf[0]);
  await client.close();
  await peer.close();
  listener.close();
  const udp = await bindUdp({ host, port: 0 });
  await udp.send(bytes, { host, port: udp.port });
  const packet = await udp.receive();
  console.log(packet.port === udp.port, packet.data.length, packet.data[1]);
  udp.close();
  const path = "out/socket-" + pid;
  const server = await listenUnix(path);
  try {
    const local = await connectUnix(path);
    const other = await server.accept();
    await local.write(bytes);
    console.log(await other.read(buf), buf[0]);
    await other.close();
    await local.close();
  } finally {
    server.close();
    unlinkSync(path);
  }
}
main();
