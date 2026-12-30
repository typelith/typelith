// @deviation: R18 — a signal runs its own listeners before the signals that follow it
const log: string[] = [];
const controller = new AbortController();
const request = new Request("http://x.example/", { signal: controller.signal });
request.signal.addEventListener("abort", () => log.push("request"));
AbortSignal.any([controller.signal]).addEventListener("abort", () => log.push("any"));
controller.signal.addEventListener("abort", () => log.push("controller"));
controller.abort();
console.log(log.join());
