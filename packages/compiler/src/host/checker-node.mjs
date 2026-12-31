// The front end in Node over the checker of a native `lith` (fe/checker/server.ts): a process that uses it has one server for each binary,
// which starts with the first client, answers all of them and ends with the process. The checker, and the writer of TIR with it, are
// those of the binary; everything after TIR is this source.
import { spawn } from "node:child_process";
import { WaveClient } from "../fe/checker/wave-client.ts";
import { encodeFrame, FrameReader, repliesOf, SERVE_CHECKER, wireProgram } from "../fe/checker/frames.ts";

class Server {
  #child; #reader = new FrameReader(); #waiting = new Map(); #ids = 0; #failure; #stderr = "";

  constructor(binary) {
    const child = this.#child = spawn(binary, [SERVE_CHECKER], { stdio: ["pipe", "pipe", "pipe"] });
    child.stderr.on("data", d => { this.#stderr = (this.#stderr + d).slice(-8192); });
    child.stdout.on("data", chunk => {
      try { this.#reader.push(chunk, (answer, bytes) => this.#take(answer, bytes)); } catch (e) { this.#fail(e); child.kill(); }
    });
    child.stdin.on("error", () => {}); // "exit" says why
    child.on("error", e => this.#fail(e));
    child.on("close", (code, signal) => this.#fail(new Error(`the checker of ${binary} ended (${signal ?? "exit " + code}): ${this.#stderr.trim()}`)));
    child.stderr.unref();
    this.#hold(false);
  }

  get failed() { return this.#failure !== undefined; }

  /** Only a request that waits keeps this process alive. */
  #hold(on) {
    for (const h of [this.#child, this.#child.stdout, this.#child.stdin]) on ? h.ref() : h.unref();
  }
  #fail(error) {
    this.#failure ??= error;
    for (const w of this.#waiting.values()) w.reject(this.#failure);
    this.#waiting.clear();
  }
  #take(answer, bytes) {
    const w = this.#waiting.get(answer.id);
    this.#waiting.delete(answer.id);
    if (this.#waiting.size === 0) this.#hold(false);
    if (answer.error !== undefined) w.reject(new Error(answer.error));
    else w.resolve(answer.replies === undefined ? answer.value : repliesOf(answer.replies, bytes));
  }
  /** One CheckerCall. */
  call(request) {
    if (this.#failure) return Promise.reject(this.#failure);
    const id = this.#ids++;
    this.#hold(true);
    return new Promise((resolve, reject) => {
      this.#waiting.set(id, { resolve, reject });
      this.#child.stdin.write(encodeFrame({ id, ...request }));
    });
  }
  kill() { this.#child.kill("SIGKILL"); }
}

const servers = new Map();
function serverOf(binary) {
  let s = servers.get(binary);
  if (s === undefined || s.failed) servers.set(binary, s = new Server(binary));
  return s;
}

/** `binary`: the path of `lith`. */
export class RemoteChecker extends WaveClient {
  #server; #session; #opened; #program;

  constructor(binary, cwd, opts) {
    super(opts);
    this.#server = serverOf(binary);
    this.#opened = this.#server.call({ op: "open", cwd, macroProgram: opts?.macroProgram === true }).then(session => { this.#session = session; });
    this.#opened.catch(() => {}); // the first request reports it
  }
  async request(method, params) {
    await this.#opened;
    return JSON.parse(await this.#server.call({ op: "request", session: this.#session, method, params: JSON.stringify(params) }));
  }
  sessionId() { return this.#session; }
  newProgramId() { return ""; } // the server names the tables for its threads
  async emitWave(tasks, costs) {
    if (tasks.length === 0) return [];
    const { program } = tasks[0];
    if (program !== this.#program) {
      await this.#server.call({ op: "program", session: this.#session, program: wireProgram(program) });
      this.#program = program;
    }
    return this.#server.call({ op: "emit", session: this.#session, tasks: tasks.map(({ of, module }) => ({ of, module })), costs });
  }
  async closeChecker() {
    await this.#opened;
    await this.#server.call({ op: "close", session: this.#session });
  }
  /** Ends the server, and with it every request of this process that waits. */
  kill() { this.#server.kill(); }
}
