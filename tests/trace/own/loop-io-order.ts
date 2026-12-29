import { writeFile } from "lith:fs";

writeFile("out/tmp/loop-io-order/file", "ok").then(() => {
  console.log("IO completed");
  setTimeout(() => console.log("timer"), 0);
  Promise.resolve().then(() => console.log("promise"));
});
