import { argv, spawnPiped, spawnSync, stdout } from "lith:process";

const mode = argv[2];
if (mode === "log") {
  // Endless producers must end with their reader, whichever console path they use.
  for (;;) console.log("line");
} else if (mode === "error") {
  for (;;) console.error("line");
} else if (mode === "stream") {
  const writer = stdout().getWriter();
  const line = new TextEncoder().encode("line\n");
  for (;;) await writer.write(line);
} else {
  // A child that left without reading its input: the write fails, the program goes on.
  const child = spawnPiped("sh", ["-c", "exec 0<&-; echo closed; sleep 10"]);
  child.readSync();
  let code = "";
  try {
    child.writeSync("x".repeat(200000));
  } catch (e) {
    code = (e as Error).message;
  }
  child.kill();
  child.waitSync();
  console.log(code.includes("EPIPE") ? "write failed: EPIPE" : "write: " + code);
  // Children start with the default action, or every shell pipeline below us would print write errors.
  const piped = spawnSync("sh", ["-c", "yes | head -n 1"], { encoding: "utf8" });
  console.log(JSON.stringify([piped.stdout, piped.stderr]));
}
