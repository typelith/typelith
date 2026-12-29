// One process per reference. Leave Node running until the event loop drains:
// a late throw, rejection, second PASS or live interval belongs to this case.
import { pathToFileURL } from "node:url";
if (process.version !== "v26.12.1") throw Error("Node 26.12.1 required");
const timer = setTimeout(() => { console.error("Node timeout"); process.exit(2); }, 5000);
try {
  await import(pathToFileURL(process.argv[2]));
} finally {
  clearTimeout(timer);
}
