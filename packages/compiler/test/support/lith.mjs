// `lith` as a user starts it: the native compiler of this checkout, in a process of its own. A program that only has to be built is
// easier with buildProgram (build-program.mjs). A test that replaces a part of the host (a file system that fails, a connection that
// goes away) runs the driver in this process instead, with createNodeCliHost.
import { spawn } from "node:child_process";
import { nativeLith } from "../../../../tools/lib/native-lith.mjs";

/** { code, stdout, stderr, output }: `output` has both, in the order in which they came. */
export function runLith(args, { cwd, env = process.env, input } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(nativeLith(), args, { cwd, env, stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"] });
    const texts = { stdout: "", stderr: "", output: "" };
    for (const name of ["stdout", "stderr"]) child[name].setEncoding("utf8").on("data", text => { texts[name] += text; texts.output += text; });
    child.stdin?.end(input);
    child.on("error", reject);
    child.on("close", (code, signal) => resolve({ code: code ?? signal, ...texts }));
  });
}
