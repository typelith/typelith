// Process trees of lith:process (process-tree.test.mjs runs it; the first argument picks the part).
import { alive, argv, execPath, exit, identify, kill, pid, readPassword, sleep, spawn, type ProcessIdentity, type ChildProcess } from "lith:process";

function start(script: string): ChildProcess {
  // Not this program's stderr: what a crash leaves behind would keep it open, and the test waits for its end.
  return spawn("bash", ["-c", script], { stdio: ["ignore", "pipe", "ignore"], group: true });
}

/** The first line of the child's output: the pid of its grandchild. */
async function firstPid(child: ChildProcess): Promise<number> {
  const reader = child.stdout!.getReader();
  let text = "";
  while (!text.includes("\n")) {
    const { done, value } = await reader.read();
    if (done) break;
    text += new TextDecoder().decode(value);
  }
  reader.releaseLock();
  return Number(text.trim());
}

async function gone(target: number): Promise<boolean> {
  for (let i = 0; i < 500 && identify(target) !== null; i++) await sleep(10);
  return identify(target) === null;
}

function message(f: () => void): string {
  try {
    f();
    return "no error";
  } catch (e) {
    return e instanceof Error ? e.name + " " + e.message : "?";
  }
}

const mode = argv[2] ?? "";
if (mode === "password") {
  console.log(JSON.stringify([await readPassword("first?"), await readPassword("second?")]));
} else if (mode === "sleeper") {
  await sleep(30000);
} else if (mode === "leader") {
  const sleeper = spawn(execPath, ["sleeper"], { stdio: "ignore" });
  console.log(sleeper.pid);
  await sleeper.exited;
} else if (mode === "guarded" || mode === "orphan" || mode === "normal") {
  const child = spawn(execPath, ["leader"], { stdio: ["ignore", "pipe", "ignore"], group: true, killOnParentExit: true });
  const grandchild = await firstPid(child);
  if (mode === "orphan") {
    child.kill("SIGKILL");
    await child.exited;
  }
  console.log(JSON.stringify([child.pid, grandchild, alive(grandchild)]));
  await sleep(50);
  if (mode === "normal") exit(0);
  kill(pid, "SIGKILL");
  await sleep(10000);
} else if (mode === "tree") {
  const child = start("sleep 60 & echo $!; wait");
  const grandchild = await firstPid(child);
  child.kill("SIGKILL");
  console.log("child " + String((await child.exited).signal) + ", grandchild alive " + String(alive(grandchild)));
  child.kill("SIGTERM", { tree: true });
  console.log("grandchild gone " + String(await gone(grandchild)));
  child.kill("SIGKILL", { tree: true });

  const plain = spawn("sleep", ["60"], { stdio: "ignore" });
  console.log(message(() => plain.kill("SIGKILL", { tree: true })));
  console.log(message(() => { spawn("true", [], { group: true, detached: true }); }));
  console.log(message(() => { spawn("true", [], { killOnParentExit: true }); }));
  const id = plain.identity!;
  console.log("identity " + String(id.pid === plain.pid && id.started === identify(plain.pid)?.started));
  console.log("reused " + String(kill({ pid: id.pid, started: id.started + "0" }, "SIGKILL", { tree: true })) + " alive " + String(alive(id.pid)));
  console.log("same " + String(kill(id, "SIGTERM")) + " " + String((await plain.exited).signal) + " again " + String(kill(id, "SIGTERM")));
  console.log("none " + String(identify(0)) + " " + String(identify(-1)) + " " + String(identify(1.5)));

  let last = 0;
  {
    await using scoped = start("sleep 60 & echo $!; wait");
    last = await firstPid(scoped);
  }
  console.log("disposed " + String(await gone(last)));
} else if (mode === "crash") {
  const child = start("sleep 60 & echo $!; wait");
  const grandchild = await firstPid(child);
  console.log(JSON.stringify({ child: child.identity, grandchild: identify(grandchild) }));
  await sleep(50);
  kill(pid, "SIGKILL");
  await sleep(10000);
} else {
  const left = JSON.parse(mode) as { child: ProcessIdentity; grandchild: ProcessIdentity };
  console.log("left " + String(identify(left.grandchild.pid)?.started === left.grandchild.started));
  console.log("ended " + String(kill(left.child, "SIGKILL", { tree: true })) + " " + String(await gone(left.grandchild.pid)));
  console.log("again " + String(kill(left.child, "SIGKILL", { tree: true })));
}
