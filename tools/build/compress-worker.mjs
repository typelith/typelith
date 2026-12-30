// Compresses one layer of a release on a thread of its own, for release-oci.mjs. These are the synchronous functions on
// purpose: the asynchronous ones of zlib end a zstd stream with an empty block of its own, so their bytes differ.
import { parentPort, workerData } from "node:worker_threads";
import { constants, gzipSync, zstdCompressSync } from "node:zlib";

const { bytes, gzip } = workerData;
parentPort.postMessage(gzip ? gzipSync(bytes, { level: 9 }) : zstdCompressSync(bytes, { params: { [constants.ZSTD_c_compressionLevel]: 19 } }));
