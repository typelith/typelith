import { resolve } from "lith:dns";
import { connect, listen, UDPSocket } from "lith:sockets";
import { unlinkSync } from "lith:fs";
import { pid } from "lith:process";

async function readSingleByte(reader: ReadableStreamBYOBReader): Promise<{ n: number; value: number }> {
  const item = await reader.read(new Uint8Array(1));
  if (item.done) return { n: 0, value: 0 };
  return { n: item.value.byteLength, value: item.value[0]! };
}

async function main(): Promise<void> {
  const host = "127.0.0.1";
  const resolvedIp = (await resolve(host))[0]!;
  console.log(resolvedIp.indexOf(":") < 0 ? 4 : 6, (await resolve("localhost", { type: "A" })).includes(host));

  const listener = listen({ hostname: host, port: 0 });
  const client = connect({ hostname: host, port: listener.port });
  const peer = await listener.accept();
  const bytes = new Uint8Array([0, 65, 66, 0]).subarray(1, 3);
  const clientWriter = client.writable.getWriter();
  await clientWriter.write(bytes);
  const peerReader = peer.readable.getReader({ mode: "byob" });
  const first = await readSingleByte(peerReader);
  console.log(first.n, first.value);
  const second = await readSingleByte(peerReader);
  console.log(second.n, second.value);
  peerReader.releaseLock();
  clientWriter.releaseLock();
  await client.close();
  await peer.close();
  await listener.close();

  const udp = new UDPSocket({ localAddress: host, localPort: 0 });
  const udpInfo = await udp.opened;
  const udpWriter = udpInfo.writable.getWriter();
  await udpWriter.write({ data: bytes, remoteAddress: host, remotePort: udpInfo.localPort! });
  const udpReader = udpInfo.readable.getReader();
  const packet = (await udpReader.read()).value!;
  console.log(packet.remotePort === udpInfo.localPort, packet.data.length, packet.data[1]);
  udpReader.releaseLock();
  udpWriter.releaseLock();
  await udp.close();

  const path = "out/socket-" + pid;
  const server = listen({ path });
  try {
    const local = connect({ path });
    const other = await server.accept();
    const localWriter = local.writable.getWriter();
    await localWriter.write(bytes);
    const otherReader = other.readable.getReader({ mode: "byob" });
    const got = await readSingleByte(otherReader);
    console.log(got.n, got.value);
    otherReader.releaseLock();
    localWriter.releaseLock();
    await other.close();
    await local.close();
  } finally {
    await server.close();
    unlinkSync(path);
  }
}
main();
