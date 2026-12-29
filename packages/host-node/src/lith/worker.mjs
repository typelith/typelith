// Node implementation of `lith:worker`: a subset of node:worker_threads, so this only re-exports the same names.
export { MessagePort, Worker, isMainThread, parentPort, threadId, workerData } from 'node:worker_threads';
