// Fixture for tool-entry-loader.test.mjs: erasable TS only, run by Node's native stripping.
import { createRequire } from "node:module";
import { sep } from "node:path";

const loaded = Object.keys(createRequire(import.meta.url).cache).some((k) => k.includes(`${sep}typescript${sep}`));
const x: number = 1;
console.log(`ts-loaded:${loaded} x:${x}`);
