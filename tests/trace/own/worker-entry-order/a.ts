import { x } from "./b.js";
try {
  console.log("a reads", x);
} catch (e) {
  console.log("a is early", (e as Error).name);
}
