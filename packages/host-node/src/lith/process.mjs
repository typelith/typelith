import { spawn as nodeSpawn, spawnSync as nodeSpawnSync } from 'node:child_process';
import { availableParallelism as cpus, constants } from 'node:os';
import { Worker } from 'node:worker_threads';

import { Readable, Writable } from 'node:stream';
import { setTimeout } from 'node:timers/promises';
import { unmapped } from './unmapped.mjs';

export const { argv, env, execPath, pid, platform, arch } = process;
export const cwd = () => process.cwd();
export const exit = (code) => process.exit(code ?? 0);
export const availableParallelism = () => cpus();

const EMPTY = new Uint8Array(0);
const bytes = (b) => (b == null ? EMPTY : new Uint8Array(b.buffer, b.byteOffset, b.byteLength));
const options = (o) => ({ cwd: o.cwd, env: o.env ?? process.env, stdio: o.stdio ?? 'pipe' });
const result = (r) => ({
  pid: r.pid ?? 0, status: r.status ?? null, signal: r.signal ?? null, stdout: bytes(r.stdout), stderr: bytes(r.stderr),
  error: r.error ? new Error(r.error.message) : undefined,
});

function runSync(command, args = [], o = {}) {
  return result(nodeSpawnSync(command, args, { ...options(o), input: o.input }));
}

function runAsync(command, args = [], o = {}) {
  return new Promise((resolve) => {
    const child = nodeSpawn(command, args, options(o));
    const out = [];
    const err = [];
    child.stdout?.on('data', (d) => out.push(d));
    child.stderr?.on('data', (d) => err.push(d));
    child.on('error', (e) => resolve(result({ pid: 0, error: e })));
    child.on('close', (status, signal) => resolve(result({
      pid: child.pid, status, signal, stdout: Buffer.concat(out), stderr: Buffer.concat(err),
    })));
    if (child.stdin) {
      child.stdin.on('error', () => {}); // EPIPE: the child did not read its input
      child.stdin.end(o.input ?? EMPTY);
    }
  });
}

// The worker: runs the child, answers one request at a time through `shared` (state word, length, data).
const WORKER = `
const { workerData, parentPort } = require('node:worker_threads');
const { spawn } = require('node:child_process');
const { command, args, cwd, env, stderr, shared } = workerData;
const state = new Int32Array(shared, 0, 2);
const data = new Uint8Array(shared, 8);
let child, buffered = [], ended = false, exited = null, waiting = null;
const reply = (code, payload) => {
  let n = 0;
  if (payload) { data.set(payload.subarray(0, data.length)); n = Math.min(payload.length, data.length); }
  state[1] = n;
  Atomics.store(state, 0, code);
  Atomics.notify(state, 0);
};
const text = (s) => new TextEncoder().encode(s);
const take = (max, exact) => {
  let have = buffered.reduce((n, b) => n + b.length, 0);
  if (exact ? have < max && !ended : have === 0 && !ended) return false;
  if (exact && have < max) { reply(3, text('EOF: the child\\'s stdout ended before ' + max + ' bytes')); return true; }
  const all = Buffer.concat(buffered);
  const n = Math.min(max, all.length, data.length);
  buffered = n < all.length ? [all.subarray(n)] : [];
  reply(1, all.subarray(0, n));
  return true;
};
const settle = () => {
  if (!waiting) return;
  if (waiting.op === 'read' || waiting.op === 'readExact') { if (take(waiting.n, waiting.op === 'readExact')) waiting = null; }
  else if (waiting.op === 'wait' && exited) { reply(1, text(exited)); waiting = null; }
};
try {
  child = spawn(command, args, { cwd, env, stdio: ['pipe', 'pipe', stderr] });
} catch (e) { reply(3, text(e.message)); process.exit(); }
child.on('error', (e) => { reply(3, text(e.message.replace(/^spawnSync /, 'spawn '))); });
child.on('spawn', () => reply(1, text(String(child.pid))));
child.stdin.on('error', () => {});
child.stdout.on('data', (d) => { buffered.push(d); settle(); });
child.stdout.on('end', () => { ended = true; settle(); });
child.on('close', (code, signal) => { ended = true; exited = signal ? 'signal:' + signal : 'exit:' + code; settle(); });
parentPort.on('message', (m) => {
  if (m.op === 'write') {
    if (child.stdin.writableEnded) return reply(3, text('EPIPE: the child\\'s stdin is closed'));
    child.stdin.write(m.data, (e) => reply(e ? 3 : 1, e ? text(e.message) : null));
  } else if (m.op === 'close') { child.stdin.end(); reply(1, null); }
  else if (m.op === 'kill') { child.kill('SIGKILL'); reply(1, null); }
  else { if (m.op === 'wait') child.stdin.end(); waiting = m; settle(); }
});
`;

class Piped {
  #worker;
  #state;
  #data;
  pid;

  constructor(command, args, o) {
    const stderr = o.stderr ?? 'inherit';
    if (stderr !== 'inherit' && stderr !== 'ignore') throw new TypeError(`spawnPiped: stderr must be "inherit" or "ignore", not "${stderr}"`);
    const shared = new SharedArrayBuffer(8 + (1 << 20));
    this.#state = new Int32Array(shared, 0, 2);
    this.#data = new Uint8Array(shared, 8);
    this.#worker = new Worker(WORKER, { eval: true, workerData: { command, args, cwd: o.cwd, env: o.env ?? process.env, stderr, shared } });
    this.#worker.unref();
    try { this.pid = Number(new TextDecoder().decode(this.#await())); }
    catch (e) { this.#worker.terminate(); throw e; }
  }

  #await() {
    Atomics.wait(this.#state, 0, 0);
    const code = Atomics.load(this.#state, 0);
    const out = this.#data.slice(0, this.#state[1]);
    Atomics.store(this.#state, 0, 0);
    if (code === 3) throw new Error(new TextDecoder().decode(out));
    return out;
  }

  #call(message) {
    this.#worker.postMessage(message);
    return this.#await();
  }

  writeSync(data) {
    this.#call({ op: 'write', data: typeof data === 'string' ? new TextEncoder().encode(data) : data });
  }
  readSync(maxBytes = 65536) { return this.#call({ op: 'read', n: Math.min(maxBytes, this.#data.length) }); }
  readExactSync(length) {
    // Answered once all of it is there; what does not fit in the shared buffer follows
    const first = this.#call({ op: 'readExact', n: length });
    if (first.length === length) return first;
    const out = new Uint8Array(length);
    out.set(first);
    for (let at = first.length; at < length;) {
      const part = this.readSync(length - at);
      out.set(part, at);
      at += part.length;
    }
    return out;
  }
  closeStdin() { this.#call({ op: 'close' }); }
  waitSync() {
    const text = new TextDecoder().decode(this.#call({ op: 'wait' }));
    this.#worker.terminate();
    return text.startsWith('signal:') ? { status: null, signal: text.slice(7) } : { status: Number(text.slice(5)), signal: null };
  }
  kill() { this.#call({ op: 'kill' }); }
}

export function spawnPiped(command, args = [], o = {}) {
  return new Piped(command, args, o);
}

export function alive(pid) {
  if (!(pid > 0) || !Number.isInteger(pid)) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code !== 'ESRCH';
  }
}

const sleeper = new Int32Array(new SharedArrayBuffer(4));
export const sleepSync = (ms) => void (ms > 0 && Atomics.wait(sleeper, 0, 0, ms));

export function onSignal(signal, handler) {
  if (!Object.hasOwn(constants.signals, signal) || !signal.startsWith('SIG')) throw new Error(`unknown signal ${JSON.stringify(signal)}`);
  try {
    process.on(signal, () => handler());
  } catch (e) {
    throw new Error(`cannot handle ${signal}: ${e.message}`);
  }
}

function terminal(stream, source) {
  stream.isTTY = source.isTTY === true;
  stream.columns = source.columns;
  stream.rows = source.rows;
}

export class StandardOutput extends WritableStream {
  constructor(fd) {
    const out = fd === 1 ? process.stdout : process.stderr;
    super({
      write(chunk) {
        if (!(chunk instanceof Uint8Array)) throw new TypeError('This stream accepts only Uint8Array chunks');
        return new Promise((resolve, reject) => out.write(chunk, (e) => (e ? reject(e) : resolve())));
      },
    });
    terminal(this, out);
  }
}

export class StandardInput extends ReadableStream {
  constructor() {
    const reader = Readable.toWeb(process.stdin).getReader();
    super({
      type: 'bytes',
      async pull(controller) {
        const { done, value } = await reader.read();
        if (done) {
          controller.close();
          controller.byobRequest?.respond(0);
        } else {
          // Enqueue transfers the buffer. Node may share a pool between chunks.
          controller.enqueue(Uint8Array.from(value));
        }
      },
      cancel: reason => reader.cancel(reason),
    });
    terminal(this, process.stdin);
  }
}

export const stdin = () => new StandardInput();
export const stdout = () => new StandardOutput(1);
export const stderr = () => new StandardOutput(2);
export { tmpdir } from 'node:os';
export const signalNumber = name => Object.hasOwn(constants.signals, name) ? constants.signals[name] : undefined;
export const { ppid, chdir, kill } = process;
export const hrtime = () => process.hrtime.bigint();
export async function readPassword(_prompt) {
  if (process.stdin.isTTY) unmapped('lith:process', 'readPassword', 'Node has no echo-only terminal mode');
  const parts = [];
  for await (const chunk of process.stdin.iterator({ destroyOnReturn: false })) {
    const end = chunk.indexOf(10);
    if (end < 0) {
      parts.push(chunk);
      continue;
    }
    if (end + 1 < chunk.length) process.stdin.unshift(chunk.subarray(end + 1));
    parts.push(chunk.subarray(0, end));
    return Buffer.concat(parts).toString('utf8').replace(/\r$/, '');
  }
  return Buffer.concat(parts).toString('utf8');
}
export const sleep = (ms, options) => setTimeout(ms, undefined, options);

function decoded(result, options) {
  if (!options?.encoding) return result;
  const text = bytes => Buffer.from(bytes).toString(options.encoding);
  return { ...result, stdout: text(result.stdout), stderr: text(result.stderr) };
}

export function spawnSync(command, args = [], options) {
  if (!Array.isArray(args)) return spawnSync(command, [], args);
  return decoded(runSync(command, args, options), options);
}

export async function spawnAsync(command, args = [], options) {
  if (!Array.isArray(args)) return spawnAsync(command, [], args);
  return decoded(await runAsync(command, args, options), options);
}

// The stdout/stderr sinks await Node's write callback and leave the
// descriptor open. Wait for close so inherited writes precede the next one.
export function spawn(command, args = [], options = {}) {
  if (options.killOnParentExit === true) {
    if (options.group !== true) throw new TypeError('spawn: `killOnParentExit` requires `group: true`');
    unmapped('lith:process', 'spawn { killOnParentExit: true }', 'Node cannot tie a group to the parent lifetime');
  }
  const { stdio = 'pipe', fds = [], ...rest } = options;
  const modes = Array.isArray(stdio) ? stdio : [stdio, stdio, stdio];
  const child = nodeSpawn(command, args, { ...rest, stdio: [...modes, ...fds] });
  if (child.pid === undefined) { // as the native host: a start that failed throws here
    child.once('error', () => {});
    throw Object.assign(new Error(`spawn ${command} ENOENT`), { code: 'ENOENT' });
  }
  const exited = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (status, signal) => resolve({ status, signal }));
  });
  return {
    pid: child.pid, exited,
    stdin: child.stdin && Writable.toWeb(child.stdin),
    stdout: child.stdout && Readable.toWeb(child.stdout),
    stderr: child.stderr && Readable.toWeb(child.stderr),
    kill: signal => child.kill(signal),
    unref: () => child.unref(),
    async [Symbol.asyncDispose]() { child.kill('SIGKILL'); await exited; },
  };
}

// No program was linked here
export const thirdPartyNotices = async () => '';

export const setUncaughtExceptionCaptureCallback = (fn) => process.setUncaughtExceptionCaptureCallback(fn);
export const hasUncaughtExceptionCaptureCallback = () => process.hasUncaughtExceptionCaptureCallback();
let fallback = null;
// Node gives an exception to these listeners only where no capture callback is set.
export const setUncaughtExceptionFallback = (fn) => {
  if (fallback) process.off('uncaughtException', fallback);
  fallback = fn && ((error) => fn(error));
  if (fallback) process.on('uncaughtException', fallback);
};
