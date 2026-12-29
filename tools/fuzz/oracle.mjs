// Generated snippets use console.log and promise jobs only. Drain that realm's
// microtasks before replying. Worker imports stay in the standalone Node path.
import { stripTypeScriptTypes } from "node:module";
import { runInNewContext } from "node:vm";
import { format } from "node:util";

process.on("message", ({ init, exit, id, job }) => {
  if (exit) process.exit(0);
  if (init) return process.send({ ready: true });
  let stdout = "";
  try {
    const console = { log(...args) { stdout += format(...args) + "\n"; } };
    runInNewContext('"use strict";\n' + stripTypeScriptTypes(job.source), { console },
      { microtaskMode: "afterEvaluate", filename: job.file });
    // Match the UTF-8 stdout pipe before IPC can preserve lone surrogates.
    stdout = stdout.toWellFormed();
    // Node raises unhandled rejections before the next event loop turn.
    setImmediate(() => process.send({ id, result: { code: 0, stdout, stderr: "" } }));
  } catch (e) {
    process.send({ id, result: { code: 1, stdout, stderr: String(e) } });
  }
});
