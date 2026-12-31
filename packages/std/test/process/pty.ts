// Pseudo terminals of lith:process (pty.test.mjs runs it): a real shell, typed at and read as a terminal.
import { styleText } from "lith:cli";
import { argv, env, execPath, exit, identify, onSignal, openPty, readPassword, sleep, spawnSync } from "lith:process";
import { Worker } from "lith:worker";

function terminalMode(): string {
  const result = spawnSync("stty", ["-g"], { stdio: ["inherit", "pipe", "inherit"], encoding: "utf8" });
  if (result.status !== 0) throw new Error("cannot inspect terminal");
  return result.stdout;
}

if (argv[2] === "secret") {
  let interrupted = false;
  onSignal("SIGINT", () => { interrupted = true; });
  const mode = terminalMode();
  if (await readPassword("secret> ") !== "密😀") throw new Error("wrong line");
  if (terminalMode() !== mode) throw new Error("terminal changed after success");
  for (const prompt of ["invalid> ", "cancel> "]) {
    try {
      await readPassword(prompt);
      throw new Error("expected rejection");
    } catch (e) {
      if (!(e instanceof Error) || !e.message.includes("readPassword")) throw e;
    }
    if (terminalMode() !== mode) throw new Error("terminal changed after rejection");
  }
  for (let i = 0; i < 100 && !interrupted; i++) await sleep(10);
  if (!interrupted) throw new Error("lost SIGINT");
  console.log("cancelled");
  exit(0);
}

if (argv[2] === "worker") {
  const mode = terminalMode();
  const prompted = Promise.withResolvers<void>();
  onSignal("SIGUSR1", () => prompted.resolve());
  const worker = new Worker(new URL("./password-worker.ts", import.meta.url));
  await prompted.promise;
  if (terminalMode() === mode) throw new Error("worker did not hide input");
  await worker.terminate();
  for (let i = 0; i < 100 && terminalMode() !== mode; i++) await sleep(10);
  if (terminalMode() !== mode) throw new Error("worker left echo disabled");
  if (await readPassword("parent> ") !== "first") throw new Error("lost first line");
  exit(0);
}

if (argv[2] === "leave") {
  void readPassword("leave> ");
  await sleep(1000);
  exit(0);
}

if (argv[2] === "styled") {
  console.log(JSON.stringify(styleText("red", "x")));
  exit(0);
}

const decoder = new TextDecoder("utf-8", { fatal: true });
{
  await using terminal = openPty(execPath, ["worker"]);
  const writer = terminal.writable.getWriter();
  let text = "";
  for await (const chunk of terminal.readable) {
    text += decoder.decode(chunk);
    if (text.includes("worker> ")) {
      text = "";
      terminal.kill("SIGUSR1");
    } else if (text.includes("parent> ")) {
      text = "";
      await writer.write(new TextEncoder().encode("first\r"));
    }
  }
  if ((await terminal.exited).status !== 0) throw new Error("password worker failed " + text);
}
const shell = openPty("bash", ["--norc", "--noediting", "-i"], { columns: 100, rows: 30, env: { PATH: env.PATH ?? "", PS1: "$ ", LC_ALL: "C.UTF-8", HOME: "/" } });
const keyboard = shell.writable.getWriter();
const screen = shell.readable.getReader();
const type = (text: string): Promise<void> => keyboard.write(new TextEncoder().encode(text));
let seen = "";

/** Reads until the screen shows `what`; every chunk decodes on its own (fatal), so none ends inside a character. */
async function until(what: string): Promise<string> {
  // Whatever goes wrong in the shell shows on its screen, and nothing else would tell what this waits for
  const late = setTimeout(() => {
    console.error("no " + JSON.stringify(what) + " on the screen: " + JSON.stringify(seen));
    exit(1);
  }, 30_000);
  while (!seen.includes(what)) {
    const { done, value } = await screen.read();
    if (done) throw new Error("the terminal ended before " + JSON.stringify(what) + ": " + JSON.stringify(seen));
    seen += decoder.decode(value);
  }
  clearTimeout(late);
  const at = seen.indexOf(what);
  const before = seen.slice(0, at);
  seen = seen.slice(at + what.length);
  return before;
}

function message(f: () => void): string {
  try {
    f();
    return "no error";
  } catch (e) {
    return e instanceof Error ? e.name + " " + e.message : "?";
  }
}

await type("before=$(stty -g); '" + execPath + "' secret; test \"$before\" = \"$(stty -g)\" && echo restored$((1+1))\n");
await until("secret> ");
await type("密😀字\x7f\r");
const secret = await until("invalid> ");
await keyboard.write(new Uint8Array([255, 13]));
await until("cancel> ");
await type("hidden\x03");
const cancelled = await until("cancelled\r\n");
if (secret.includes("密") || cancelled.includes("hidden")) throw new Error("password echoed");
await until("restored2\r\n");
await type("'" + execPath + "' leave; test \"$before\" = \"$(stty -g)\" && echo restored$((1+2))\n");
await until("leave> ");
await until("restored3\r\n");
console.log("password");
await type("echo $TERM $(stty size) $((40+2))\n");
await until("xterm-256color 30 100 42\r\n");
console.log("terminal");
shell.resize(120, 40);
await type("echo size=$(stty size)\n");
await until("size=40 120\r\n");
console.log("resized");
await type("for i in 1 2 3 4 5 6 7 8 9; do printf '%*s' 1000 '' | sed 's/ /宽字符😀/g'; done; echo done=$((1+1))\n");
const wide = (await until("done=2\r\n")).split("宽字符😀").length;
console.log("wide " + String(wide > 9000));
console.log(message(() => shell.resize(0, 40)));
console.log(message(() => { openPty("/no/such/program"); }));
// The typed line is on the screen too. The space: bash 3 of macOS takes "!." for a command of its history
await type("sleep 60 & echo job$((1+1))=$! .\n");
await until("job2=");
const job = Number(await until("."));
console.log("job " + String(identify(job) !== null) + " shell " + String(shell.identity!.started === identify(shell.pid)?.started));
await shell[Symbol.asyncDispose]();
const status = await shell.exited;
for (let i = 0; i < 500 && identify(job) !== null; i++) await sleep(10);
console.log("closed " + String(status.status) + " " + String(status.signal) + " job gone " + String(identify(job) === null));
while (!(await screen.read()).done);
console.log("ended");

const quick = openPty("sh", ["-c", "printf bye; exit 3"]);
let text = "";
for await (const chunk of quick.readable) text += decoder.decode(chunk);
console.log(text + " " + String((await quick.exited).status));

// styleText looks at the standard output when it is given no stream
for (const env of [{ TERM: "xterm" }, { TERM: "dumb" }, { TERM: "xterm", NO_COLOR: "1" }]) {
  let styled = "";
  for await (const chunk of openPty(execPath, ["styled"], { env }).readable) styled += decoder.decode(chunk);
  console.log(styled.trim());
}
console.log(JSON.stringify(styleText("red", "x"))); // a pipe
