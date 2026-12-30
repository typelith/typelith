// A Worker whose top-level await is never settled exits with 13 too.
import { Worker } from "lith:worker";

const w = new Worker(new URL("./worker.ts", import.meta.url));
w.on("message", m => console.log("message", m));
w.on("exit", code => console.log("exit", code));
