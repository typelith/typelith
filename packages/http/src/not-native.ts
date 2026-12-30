// What a bundler for the Web, or Node, gets instead of this package, which needs the native sockets and the native QUIC of a compiled
// program. It has the same names, so an import works and the first use says why it cannot.

function connect(): never {
  throw new Error("@typelith/http works only in native programs compiled by lith. A web page has fetch");
}

const all = {
  byteCarrier: connect, byteListener: connect, connect, generateIdentity: connect, listenLocal: connect, listenQuic: connect, local: connect, quic: connect, serve: connect, stdio: connect, streams: connect,
} satisfies Record<keyof typeof import("./index.js"), () => never>;

export const { byteCarrier, byteListener, generateIdentity, listenLocal, listenQuic, local, quic, serve, stdio, streams } = all;
export { connect };
