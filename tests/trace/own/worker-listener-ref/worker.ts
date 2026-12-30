import { parentPort, workerData } from "lith:worker";

const port = parentPort!;
const mode = workerData as string;
const echo = (m: unknown): void => port.postMessage("echo " + String(m));
const ignore = (_m: unknown): void => {};

if (mode === "on") port.on("message", echo);
if (mode === "unref on") {
  port.unref();
  port.on("message", echo);
}
if (mode === "on unref") {
  port.on("message", ignore);
  port.unref();
}
if (mode === "on unref on") {
  port.on("message", ignore);
  port.unref();
  port.on("message", ignore); // not the first listener
}
if (mode === "on off") {
  port.on("message", echo);
  port.off("message", echo);
}
if (mode === "error only") port.on("messageerror", ignore);
if (mode === "ref") port.ref();
if (mode === "once") port.once("message", echo);
if (mode === "once unref") {
  port.once("message", ignore);
  port.unref();
}
if (mode === "closed") {
  port.on("message", echo);
  port.close();
  port.ref();
  port.on("message", echo);
  try {
    port.postMessage(ignore);
  } catch (e) {
    console.log("closed port:", (e as Error).name);
  }
  port.postMessage("lost");
}
if (mode === "burst") {
  for (let i = 0; i < 4; i++) port.postMessage(i);
  setTimeout(() => port.postMessage("end"), 700);
}
if (mode === "late") setTimeout(() => port.postMessage(1), 200);
