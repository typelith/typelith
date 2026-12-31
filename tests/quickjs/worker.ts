import { QuickJS } from "lith:quickjs";
import { parentPort } from "lith:worker";

// Not closed: the end of the worker frees it
const js = new QuickJS();
js.set("six", (): number => 6);
parentPort!.postMessage(js.evaluate<number>("six() * 7"));
