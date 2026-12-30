// A JSON file is no module of the program.
import data from "./data.json" with { type: "json" };
const later = await import("./data.json");
export { default as again } from "./data.json" with { type: "json" };
console.log(data.a, later.default.a);
